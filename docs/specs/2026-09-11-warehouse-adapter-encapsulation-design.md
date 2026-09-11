# The warehouse adapters stop leaving the library

Date: 2026-09-11

## The problem

`tz_ps_datawarehouse` owns the storage contracts *and* the adapters implementing
them, and the contracts are the only half anything above it should see. Today the
adapters are one import away from everywhere:

```python
# tz_ps_datawarehouse/__init__.py re-exports all four concrete warehouses
from tz_ps_datawarehouse import JsonNetworkWarehouse, GitJSONNetworkWarehouse
```

Which is exactly what happened.

1. **The composition root chooses the backend.**
   `backend/src/tz_ps_composer/dependencies.py:223-239` branches on
   `WarehouseKind` and names all four classes; line 217 names `SqliteRunStore` by
   its full adapter path. `WarehouseKind` lives in the warehouse library, and so
   does every class the branch can yield — only the branch itself sits outside.

2. **The composer owns the pair type.** `ComposerWarehouse` (networks + projects)
   is defined in `dependencies.py`, so the library has no type to hand a built
   warehouse back as, and 8 modules across three packages import a storage
   grouping from the application package.

3. **The shipped fixture plugin leaks too.**
   `libs/tz_ps_testing/src/tz_ps_testing/fixtures.py:35-40` types its `run_store`
   fixture as `SqliteRunStore`, so every suite in the workspace inherits a fixture
   named after a driver.

4. **Git vocabulary is published for nobody.** `GitCommandError` and
   `GitNotInstalledError` are in the package's `__all__`, but the only consumer
   that maps storage errors — `tz_ps_http/app.py` — maps `CorruptRecordError` and
   `StorageUnwritableError` and neither of these. They are exported and unused.

5. **The Protocol docstrings name the adapters.** `warehouse.py:11-13` and `:161`
   describe the contract in terms of `JsonNetworkWarehouse` and
   `GitJSONNetworkWarehouse`, so a reader of the contract learns the backends.

6. **Nothing enforces any of it.** There is no import-linter contract over
   `tz_ps_datawarehouse.adapters`, and `backend/CLAUDE.md` currently records the
   leak as the convention: *"A composition root naming an adapter by its full path
   is normal."*

The cost is not hypothetical. `WarehouseKind` gaining a third member today means
editing the application package; a backend changing its constructor signature is a
change to `tz_ps_composer`.

## What this changes

The library builds its own adapters. Nothing above it names one.

### The construction surface

`warehouse.py` gains the pair type, beside the two Protocols it names:

```python
@dataclass(frozen=True)
class Warehouse:
    networks: NetworkWarehouse
    projects: ProjectWarehouse
```

A new `tz_ps_datawarehouse/factories.py` gains the two builders:

```python
def build_warehouse(storage: StorageConfig) -> Warehouse: ...
def build_run_store(storage: StorageConfig) -> DurableRunStore: ...
```

`build_warehouse` branches on `storage.warehouse_kind` and imports the adapter
module **inside** each branch; `build_run_store` imports `sqlite_run_store` inside
its body. Function-body imports rather than module-level ones, because
`test_import_isolation.py` requires `import tz_ps_datawarehouse` to load no
sqlalchemy and `build_run_store` needs the `sqlite` extra. This is the pattern
`tz_ps_testing/fixtures.py` already uses for the same reason; it is not new
machinery, and there is still no lazy attribute access.

`__init__.py` adds `Warehouse`, `build_warehouse` and `build_run_store`, and
removes six names from its imports and `__all__`:

| Removed | Still reachable at |
| --- | --- |
| `GitJSONNetworkWarehouse` | `…adapters.outbound.git_json_network_warehouse` |
| `GitJSONProjectWarehouse` | `…adapters.outbound.git_json_project_warehouse` |
| `JsonNetworkWarehouse` | `…adapters.outbound.json_network_warehouse` |
| `JsonProjectWarehouse` | `…adapters.outbound.json_project_warehouse` |
| `GitCommandError` | `tz_ps_datawarehouse.errors` |
| `GitNotInstalledError` | `tz_ps_datawarehouse.errors` |

`GitNotInstalledError` keeps reaching an operator exactly as it does now — through
the unmapped-exception handler at start-up — because nothing catches it by name
today.

### The composition root

`dependencies.py` loses `ComposerWarehouse`, `_build_git_warehouse`,
`_build_non_versioned_warehouse` and the `WarehouseKind` branch. Its own
`build_run_store` goes too — `build_runner` was its only caller and now reaches the
library directly — leaving one builder, which stays zero-argument because
`get_warehouse` calls it and `tests/test_dependencies.py` monkeypatches it by name:

```python
def build_warehouse() -> Warehouse:
    configure_logging(get_config(LoggingConfig))
    return datawarehouse.build_warehouse(get_config(StorageConfig))
```

`ComposerWarehouse` is renamed to `Warehouse` and imported from
`tz_ps_datawarehouse` at its other 6 sites: `network.py`, `project.py`,
`tz_ps_http/routes.py`, and three test modules. It
leaves `tz_ps_composer.__all__` rather than being re-exported — `backend/CLAUDE.md`
already states a contract is reached by depending on the storage package, never by
re-export through a consumer.

### The shared fixtures

`tz_ps_testing/fixtures.py`:

- `run_store` returns `DurableRunStore`, built by
  `build_run_store(StorageConfig(root_path=str(tmp_path)))`.
- `build_durable_runner` builds its store the same way.
- New `networks` and `projects` fixtures, typed `NetworkWarehouse` and
  `ProjectWarehouse`, both derived from a private `_tmp_warehouse` fixture that
  calls `build_warehouse` with `NON_VERSIONED` so the pair shares one root.

  The pair fixture is private deliberately. `libs/tz_ps_http/tests/conftest.py:16`
  already defines a `warehouse` fixture returning the *process* warehouse, because
  a run authors a version of the network it read and the runner and the test must
  see the same one. A shared fixture of that name would be shadowed there and mean
  something different everywhere else.
- `database_url` stays. A member test that deliberately subclasses an adapter to
  inject a failure still needs a raw URL.

`libs/tz_ps_runner/tests/conftest.py` and `libs/tz_ps_http/tests/test_runs.py`
then take the shared fixtures instead of constructing a JSON backend.

`libs/tz_ps_datawarehouse/tests/conftest.py` already defines `networks`,
`projects` and `run_store`, parametrised over both backends. A local conftest wins
over a `pytest11` plugin, so those keep their meaning — this is verified by running
that suite first, not last.

### What still names a backend

A test whose subject *is* a backend keeps naming it, by full adapter path:

- `tests/steps/api_problem_documents.py:347` — the git-backed problem-document
  scenario, which exists to exercise the git adapter's error paths.
- the failure-injecting subclasses in `libs/tz_ps_durable_runner/tests/` (3 files)
  and `libs/tz_ps_runner/tests/`.
- every test under `libs/tz_ps_datawarehouse/tests/`.

The line is *shipped code*, which is what the enforcement can reach.

### Vocabulary and docs

- `warehouse.py:11-13` and `:161` — describe the backends by what they guarantee
  (one keeps every version, one keeps only the current one), not by class name.
- `tz_ps_http/app.py:273, 280-282` — "the git backend opens its repository here"
  becomes the versioned backend opening its storage. The sentence after it, "the
  default backend touches no file until a request", is also wrong now that `GIT`
  is the default, and goes.
- `backend/CLAUDE.md` — the "Contracts at the package root, driver-backed adapters
  at their module path" bullet is rewritten: the composition root asks the library
  to build and never names an adapter, held by the import-linter contract below.
- `README.md:67` and `backend/CLAUDE.md:795` — both say `warehouse_kind` defaults
  to `NON_VERSIONED`; `config.py:40` has defaulted it to `GIT` since the runner
  started authoring versions. The docs are wrong and are corrected.
- `backend/pyproject.toml:9-11` — the comment justifying the `[sqlite,parquet]`
  extras names `build_result_warehouse`, which no longer exists.

### Enforcement

A new import-linter `forbidden` contract:

```toml
[[tool.importlinter.contracts]]
name = "only the warehouse library names a storage adapter"
type = "forbidden"
source_modules = [
    "tz_ps_composer", "tz_ps_http", "tz_ps_runner", "tz_ps_durable_runner",
    "tz_ps_testing", "tz_ps_solver_pypsa", "tz_ps_reader_pypsa",
]
forbidden_modules = ["tz_ps_datawarehouse.adapters"]
```

Every package the layers contract lets reach `tz_ps_datawarehouse` is listed —
including `tz_ps_solver_pypsa` and `tz_ps_reader_pypsa`, which do not depend on it
today and so are cheap to hold there. `tz_ps_models`, `tz_ps_ports` and
`tz_ps_pypsa` are absent because the layers contract already stops them importing
it at all.

import-linter analyses imports statically, so it catches the function-body import
in `fixtures.py` — which is the one the leak hides in today. It covers shipped
modules only; member test suites are out of its reach, which is why the list above
is allowed to keep naming backends.

`test_import_isolation.py` gains a case: importing and calling `build_warehouse`
loads no sqlalchemy.

## Testing

The change is structural, so the existing suites are the regression net — every
behaviour assertion that passes today must pass unchanged.

One new test module, `libs/tz_ps_datawarehouse/tests/test_factories.py`: each
`WarehouseKind` builds the matching backend, and `build_run_store` builds a store
against the config's jobs URL. The equivalent assertions at
`tests/test_dependencies.py:319-340` move down to it, since the decision has moved
down; `test_dependencies` keeps only that a warehouse is built and cached.

## What this does not change

- `WarehouseKind` keeps its `GIT` / `NON_VERSIONED` spelling. Renaming `GIT` to
  name the guarantee rather than the technology would break any deployment whose
  `config.json` sets it, for no gain to the encapsulation.
- No entry-point discovery for backends. Two in-tree backends do not need a plugin
  layer.
- The `sqlite` and `parquet` extras stay exactly as they are, and the composer
  keeps depending on `tz-ps-datawarehouse[sqlite,parquet]` — it still reaches code
  that needs both drivers, just through a factory rather than a constructor.
