# Composer warehouse API: config-driven `Project` and `Network.save()`

Date: 2026-07-29
Status: Approved, pending implementation plan

## Summary

Add a top-level warehouse API to `tz_ps_composer` so callers can create/load
projects and save/load networks without wiring up `tz_ps_datawarehouse`
adapters themselves. The warehouse backend is selected and configured via an
environment variable; today only the JSON-file backend
(`JsonProjectWarehouse`/`JsonNetworkWarehouse`, from a prior iteration) is
supported. A new `Project` class becomes the primary entry point for
create/get/list/load; `Network` gains a `project` property and a `save()`
method that delegates through `Project`.

## Motivation

`tz_ps_composer` currently has no persistence story: a `Network` is a
purely in-memory object (see `network.py`). The JSON warehouse adapters
built in the previous iteration (`tz_ps_datawarehouse.JsonProjectWarehouse`/
`JsonNetworkWarehouse`) exist but require a caller to construct and wire them
up manually, including choosing a root directory. This spec wires that up
behind a small, config-driven top-level API so a consumer of `tz_ps_composer`
gets persistence "for free" using a sensible default location, while still
being overridable via a single environment variable.

## Non-goals

- Any warehouse backend other than JSON (e.g. a future git-backed one) - the
  config schema's `warehouse` field is a closed `Literal["JSON"]` today, but
  designed so a new backend is an additive change to that Literal plus a new
  branch in the resolver, not a breaking one.
- Any change to `tz_ps_datawarehouse` itself - this spec only adds a
  consumer-facing layer in `tz_ps_composer`.
- Concurrent-access safety beyond what the JSON adapters already provide
  (atomic single-file writes; no cross-process locking).

## Configuration

### `TZ_PS_COMPOSER_CONFIG` environment variable

Optional. Governs which warehouse backend `tz_ps_composer` uses and where it
stores data.

- **Unset** -> default config: `{"warehouse": "JSON", "root_path": "~/tz_ps_composer"}`.
- **Set** -> the value is resolved in two steps:
  1. Try `json.loads(value)`. If it parses to a JSON object, use it directly
     as the config.
  2. If step 1 raises `json.JSONDecodeError`, treat `value` as a path to a
     JSON file: read its contents and `json.loads` those instead.
  3. If neither step produces a valid JSON object (bad JSON string *and*
     unreadable/nonexistent path), raise `InvalidWarehouseConfigError`.

### Schema

```python
class _WarehouseConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    warehouse: Literal["JSON"]
    root_path: str
```

- `root_path` is passed through `Path(...).expanduser()` (so both the
  built-in default and a user-supplied `"~/..."` value work).
- Any schema violation (unknown `warehouse` value, missing `root_path`,
  wrong types, unexpected extra keys) raises `InvalidWarehouseConfigError`,
  with the underlying `pydantic.ValidationError` message included.

### Error timing

Config is **never** resolved at import time. `import tz_ps_composer` never
fails because of a bad environment variable. Resolution happens lazily, the
first time code actually touches `warehouse.projects`, `warehouse.networks`,
`Project.create()`/`Project.get()`, or `Network.save()`.

### New exception

`InvalidWarehouseConfigError(ValueError)`, defined in `tz_ps_composer/warehouse.py`.
Raised for every config-loading/validation failure described above. Kept
distinct from the warehouse's own errors (`UnknownProjectError`, etc.) so a
caller can tell "your environment is misconfigured" apart from "that record
doesn't exist."

## Architecture

Three files change or are added, all in `backend/src/tz_ps_composer/`:

```
tz_ps_composer/
  warehouse.py   (new)  - config resolution + ComposerWarehouse singleton
  project.py     (new)  - Project class
  network.py     (edit) - `project` property + `save()` method
  __init__.py    (edit) - export Project, warehouse, InvalidWarehouseConfigError,
                           and the tz_ps_datawarehouse error types
```

No new package dependency: `tz-ps-datawarehouse` is already a dependency of
the `backend` root project (which is where `tz_ps_composer` itself lives).

### `tz_ps_composer/warehouse.py`

```python
class ComposerWarehouse:
    @property
    def networks(self) -> JsonNetworkWarehouse:
        return JsonNetworkWarehouse(_resolve_root())

    @property
    def projects(self) -> JsonProjectWarehouse:
        return JsonProjectWarehouse(_resolve_root(), self.networks)

warehouse = ComposerWarehouse()
```

`_resolve_root() -> Path` implements the config resolution described above.

**Deliberately uncached.** Every access to `.networks`/`.projects`
re-resolves `TZ_PS_COMPOSER_CONFIG` and constructs fresh adapter instances.
This is safe because `JsonNetworkWarehouse`/`JsonProjectWarehouse` carry no
in-memory state - every call reads/writes the filesystem directly - so two
independently-constructed instances pointed at the same root behave
identically. The upside: no `reset()` method is needed (unlike
`tz_ps_runner.runner`, whose in-memory stores require one for tests), and a
test that monkeypatches the env var mid-test is picked up on the very next
access. The cost - re-parsing a small JSON blob on every property access -
is negligible next to the filesystem I/O the adapters themselves do.

### `tz_ps_composer/project.py`

```python
class Project:
    _model: ProjectModel

    def __init__(self, model: ProjectModel) -> None:
        """Internal - use Project.create() or Project.get()."""
        self._model = model

    @classmethod
    def create(cls, name: str, description: str = "") -> Project:
        model = ProjectModel(name=name, description=description)
        warehouse.projects.create(model)
        return cls(model)

    @classmethod
    def get(cls, name: str) -> Project:
        return cls(warehouse.projects.get(name))

    @property
    def name(self) -> str: ...

    @property
    def description(self) -> str: ...

    def list_networks(self) -> list[NetworkKey]:
        return warehouse.projects.list_networks(self.name)

    def load_network(self, name: str, *, version_id: VersionId | None = None) -> Network:
        key = NetworkKey(project=self.name, name=name)
        model = warehouse.networks.get(key, version_id=version_id)
        resolved_id = (
            version_id
            if version_id is not None
            else warehouse.networks.get_history(key)[-1].version_id
        )
        network = Network.load_model(model)
        network.project = self.name
        network._version = resolved_id
        return network

    def save_network(
        self, network: Network, *, title: str, description: str = ""
    ) -> VersionInfo:
        if network.project == "":
            network.project = self.name
        elif network.project != self.name:
            raise ValueError(
                f"network belongs to project {network.project!r}, not {self.name!r}"
            )

        if network.version is None:
            info = warehouse.projects.add_network(
                network._model, title=title, description=description
            )
        else:
            info = warehouse.networks.update(
                network._model,
                title=title,
                description=description,
                parent_version_id=network.version,
            )
        network._version = info.version_id
        return info
```

Construction is "internal-only" by convention (docstring), not hard
enforcement - consistent with how the rest of the codebase favours
documented convention over constructor-blocking tricks.

`list_networks()` returns `list[NetworkKey]` (lightweight - mirrors the
warehouse Protocols directly); a caller loads specific networks via
`load_network(name)`.

`Project` reaches into `Network`'s single-underscore attributes directly
(`network._model`, `network._version`) rather than through public accessors.
This is deliberate, not an oversight: both classes live in the same package,
`Network`'s own classmethods (`load_model`, `import_network`) already do the
same thing to themselves (e.g. `result._model = inner_model`), and a single
leading underscore is Python's "package-internal, not part of the public
API" convention rather than a hard-private one. No new public setter for
`_version` is introduced.

`load_network`'s version-resolution step costs one extra `get_history()`
call (an extra file read, against the current no-history JSON adapter)
whenever the caller wants "latest" rather than a specific version - accepted
as the price of `Network._version` always being accurate afterward, which
`save()`'s create-vs-update inference (below) depends on.

### `tz_ps_composer/network.py` (additions)

```python
@property
def project(self) -> str:
    """The project this network belongs to (empty string if not yet assigned)."""
    return self._model.project

@project.setter
def project(self, project: str) -> None:
    self._model.project = project

def save(self, *, title: str, description: str = "") -> VersionInfo:
    from tz_ps_composer.project import Project  # local import: avoids a
    # project.py <-> network.py import cycle (project.py imports Network
    # for load_network's return type; network.py needs Project here).

    project = Project.get(self.project)
    return project.save_network(self, title=title, description=description)
```

`save()` raises `UnknownProjectError` (propagated from `Project.get()`) if
`self.project` doesn't name an existing, created project - you cannot save
a network into a project that was never created, mirroring
`ProjectWarehouse.add_network`'s own guarantee.

The existing `_version`/`version` stub on `Network` (already present,
uncommitted, before this spec) is the mechanism `save()`/`save_network()`
use to infer create-vs-update: `None` means never persisted (or freshly
constructed) -> first save goes through `ProjectWarehouse.add_network`
(raising `NetworkAlreadyExistsError` if that key already exists); a non-`None`
version means every subsequent `save()` is an `update()` attached to that
version - including the case where a caller loaded an older version
on purpose and now wants to branch from it.

## Error handling summary

No new error-translation layer beyond `InvalidWarehouseConfigError`.
Everything else propagates unwrapped from `tz_ps_datawarehouse`:
`UnknownProjectError`, `ProjectAlreadyExistsError`, `NetworkAlreadyExistsError`,
`UnknownVersionError`, `ProjectHasNetworksError`, `LastVersionError`. A
caller catching `UnknownProjectError` from `Project.get()` gets the exact
same exception type as calling `ProjectWarehouse.get()` directly.
`tz_ps_composer/__init__.py` re-exports these alongside the new names, so a
consumer of `tz_ps_composer` doesn't need to import `tz_ps_datawarehouse`
itself for the common cases.

## Testing plan

All in `backend/tests/` (the existing convention - `tz_ps_composer` is the
top-level app package tested from the repo's own `tests/`, not a workspace
lib with its own `tests/`):

- **`test_warehouse_config.py`** - config resolution: env unset -> home-dir
  default; env set to a JSON object string; env set to a path to a JSON
  file; malformed input that is neither valid JSON nor a readable path ->
  `InvalidWarehouseConfigError`; unknown `"warehouse"` value -> same;
  missing `root_path` -> same.
- **`test_project.py`** - `create`/`get` (including `UnknownProjectError` on
  a missing project), `list_networks`, `load_network` (latest vs. explicit
  `version_id`, and that the returned network's `_version` is accurate so a
  follow-up `save()` performs an `update()` rather than a duplicate
  `add_network`), `save_network`'s project-stamping-when-empty and
  raise-on-mismatch behaviour.
- **`test_network.py`** (extend) - the new `project` property, and `save()`'s
  delegation (first save vs. update; raises when `self.project` names a
  nonexistent project).
- All tests use `monkeypatch.setenv("TZ_PS_COMPOSER_CONFIG", ...)` pointed at
  `tmp_path`, so no test ever touches the real `~/tz_ps_composer`. Per the
  JSON-adapter tests from the prior iteration, an autouse fixture clears
  `tz_ps_models.framework._frameworks` so component round-tripping through
  JSON doesn't depend on whether some other test file already imported
  `tz_ps_pypsa` (a permanent, process-wide import-time side effect).

## Open questions / follow-ups (explicitly out of scope here)

- A git-backed warehouse (mentioned as a future iteration when the JSON
  adapters were built) is not addressed by this spec beyond leaving room for
  it in the config schema.
- `Project.delete()`/`Network` deletion-through-`Project` convenience
  methods were not requested and are not part of this spec; the underlying
  warehouse methods (`ProjectWarehouse.delete`, `NetworkWarehouse.delete`)
  remain directly available for that.
