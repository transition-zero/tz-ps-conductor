# Discover installed frameworks on the first registry read

Date: 2026-09-28

Part of #280, which makes `tz_ps_composer` straightforward to use from a notebook. This is issue #308, delivered by PR #343.

## Summary

Naming an installed framework is now enough to use it. In a process that never imports `tz_ps_pypsa`, these all find PyPSA and build typed, validated components:

- `Network(name="n", framework="pypsa")`;
- `Framework.get("pypsa")`, and every other read of the framework registry;
- `Network.import_network("pypsa", ...)` and `Network.load_network_file("pypsa", ...)`.

The framework registry in `tz_ps_models` calls a discovery function before every read. `tz_ps_composer` sets that function when it is imported. Loading entry points stays in the composer, so no import-linter contract changes and `tz-ps-pypsa` stays an optional dependency.

## Why

Before this change, a framework registered only when its package was imported:

```python
from tz_ps_composer import Network
net = Network(name="t", framework="pypsa")
net.has_registered_framework                 # False
net.add_component_by_name("Generator", "wind", bus="b0", p_nom=100.0)
# a generic ComponentModel, with no validation and no series capability
```

`tz_ps_pypsa/__init__.py` calls `Framework.register(PyPSAFramework())`, so the framework registers as a side effect of `import tz_ps_pypsa`. `discover_frameworks()` in `tz_ps_composer/dependencies.py` already loads every framework from the `tz_ps_composer.frameworks` entry point group, but it ran only inside `get_runner` and `get_warehouse`. A notebook that never called either got generic components and no error.

Without discovery, `validate_values` also stops checking value kinds, because no component type declares one. The #280 design therefore recommends landing discovery before `Network.validate()`.

## Scope

In:

- discovery before every registry read, with or without a `Network`;
- `Network.import_network` and `Network.load_network_file` given a framework name;
- keeping a bad config from failing a registry read;
- keeping in-process tests as they were.

Out:

- **What happens to a network whose framework is not installed.** #280 defers this decision, and today's behaviour stays: the network builds generic components, and `network.framework` raises `UnknownFrameworkError`.
- **A process that uses `tz_ps_models` without importing `tz_ps_composer`.** It gets no discovery, because nothing sets the discovery function. This is by design: `tz_ps_models` sits below every framework in the import-linter layers.

## The design

### The registry calls a discovery function

`tz_ps_models/framework.py` holds a module-level slot, `_discover`, and `Framework.set_discovery(discover)` replaces it. These reads call `_discover` first when it is set:

- `Framework.get`, and `validate_framework_name` through it;
- `Framework.is_registered`;
- `Framework.list_framework_names` and `Framework.list_frameworks`;
- the module function `get_framework_or_fallback`.

The reads cover every path. `Network.has_registered_framework` goes through `is_registered`, which reads the registry dict directly, so a trigger inside `Framework.get` alone would not reach it. `NetworkModel` also reads the registry itself, with no `Network` involved.

`Framework.register` does not call `_discover`, because discovery registers. A plugin that registers itself during its own import, as `tz_ps_pypsa` does, would otherwise start discovery again.

The contract for a discovery function: every read calls it, so after its first run it must return at once. It must also allow a read made while it runs, from a framework it is loading, and return from that read without starting again.

### The composer sets the function

`tz_ps_composer/dependencies.py` calls `Framework.set_discovery(_discover_on_first_lookup)` when the module is imported. `import tz_ps_composer` imports `dependencies`, so importing the package is enough.

`_discover_on_first_lookup`:

1. returns at once when `_frameworks_discovered` is set, so reads after the first cost one flag check;
2. configures logging from the config, as `get_runner` and `get_warehouse` do, so a framework that fails to load is reported to the configured log sink;
3. runs `discover_frameworks()`.

If reading the config or opening the log file fails, step 2 catches `InvalidConfigError` or `OSError`, logs a warning, and step 3 runs anyway. A registry read therefore never fails on config, and `get_runner` and `get_warehouse` still raise the error. `_read_json_file` also reports a config file that is not valid UTF-8 as `InvalidConfigError`, which it previously let escape as `UnicodeDecodeError`.

```mermaid
sequenceDiagram
    participant C as caller (notebook)
    participant F as tz_ps_models.Framework
    participant D as tz_ps_composer.dependencies
    participant E as importlib.metadata
    C->>F: Framework.get("pypsa")
    F->>D: _discover()
    alt already discovered
        D-->>F: return at once
    else first read in this process
        D->>D: configure logging, or warn if the config is bad
        D->>D: take _lock, set _frameworks_discovering
        D->>E: entry_points(group="tz_ps_composer.frameworks")
        D->>F: Framework.register(each framework)
        D->>D: set _frameworks_discovered, clear _frameworks_discovering
    end
    F-->>C: the PyPSA framework
```

### Once per process, and safe to re-enter

`discover_frameworks` holds `_lock` while it runs. `_lock` is re-entrant, because `get_warehouse` holds it and `build_warehouse` takes it again through `get_config`. That means a registry read made on the discovering thread, by a plugin while it loads, reaches `discover_frameworks` again before `_frameworks_discovered` is set.

An in-progress flag, `_frameworks_discovering`, stops that. It is set under the lock before the loop and cleared in `finally`. A call on the discovering thread returns at once and sees only the frameworks registered so far. A call on another thread waits on the lock, then finds discovery finished.

`_frameworks_discovered` is set only after every plugin has loaded. If `entry_points()` itself raises, the error propagates, the flag stays unset, and the next read tries again. A plugin that fails to load is logged and skipped, as before.

`clear_dependencies` resets `_frameworks_discovered` and leaves the discovery function set.

## What changes for callers

- **Log propagation.** The first registry read in a process configures logging. `configure_logging` stops the `tz_ps_*` loggers propagating, so a notebook's own handlers no longer receive their records. The server is unchanged, because `get_runner` and `get_warehouse` already configured logging first.
- **The config is read on the first registry read.** It is read once for the process.
- **A new public name.** `Framework.set_discovery` is on the `Framework` protocol, so every framework class has it, as every framework class already has `register`.

## Tests

Every behaviour is checked in a fresh child process, in `backend/tests/test_framework_discovery.py`. The pytest process has `tz_ps_pypsa` imported and registered already, so a check about a process that never imported it cannot run in the pytest process.

Each child runs a shared prelude, which lets it replace the `tz_ps_composer.frameworks` entry point group before its first lookup. It leaves every other group real, because logging and `get_file_loader` read their own groups. Every child runs with a 60 second timeout, so a discovery that deadlocks fails the test and does not hang the suite. Where it matters, a child checks that `tz_ps_pypsa` is not in `sys.modules` immediately before its first lookup.

The tests cover:

- typed components and validation for a named framework, with no import;
- `has_registered_framework`, `Framework.get`, `is_registered`, `list_framework_names` and `NetworkModel.framework`, each as the first read in its process;
- `import_network` and `load_network_file` by name. The load case uses a stub file loader that reads with `pypsa` alone, because the real loader imports `tz_ps_pypsa`, which would register the framework without discovery;
- discovery once per process, including after lookups of unknown names;
- a lookup on a second thread that waits for discovery running on the first;
- a plugin that reads the registry while it loads, which must not start discovery again;
- a plugin that fails to load, which is logged to the configured log file and skipped;
- no framework installed: empty entry points and a finder that refuses the three PyPSA packages;
- frameworks registered by hand, beside discovered ones and under the same name;
- four bad configs, each of which must still find PyPSA, log exactly one warning, and leave `get_warehouse` raising;
- today's behaviour for an unknown framework name, `get_warehouse`, `clear_dependencies`, and a search showing that `tz_ps_models` loads no entry points.

### In-process tests

`tz_ps_testing` registers an autouse fixture, `registry_without_discovery`, that unsets the discovery function for every in-process test. Without it:

- tests that patch `tz_ps_models.framework._frameworks` to control which frameworks exist would have the patched dict filled by the first read;
- the first read would configure logging, so `caplog` would stop receiving records.

The fixture uses its own `pytest.MonkeyPatch.context()`, not the test's `monkeypatch`. A test that calls `monkeypatch.undo()` part-way through would otherwise put discovery back for the rest of that test. That happened in `test_git_migration.py`, and it failed two `test_logging` tests, but only when the suite ran in one process, as CI runs it.

## Rejected alternatives

- **Move discovery into `tz_ps_models`.** It would cover every read without a separate function, but it needs a new lock in the lowest layer, moves the entry point group name, and needs a new import-linter contract to stop `tz_ps_models` naming a framework.
- **Trigger discovery only where a `Network` resolves its framework.** It is the smallest change, but it cannot reach the registry reads inside `tz_ps_models` without an upward import, which the layers contract forbids.
- **Discover without configuring logging.** A broken plugin's error would go to stderr in a notebook. Configuring logging first sends it to the configured sink, at the cost of the log propagation change.
- **Let a bad config fail the registry read.** As first built, any invalid config section, or a log file that could not be opened, made every registry read raise, and nothing was discovered, so every later read raised too.
- **Set `_frameworks_discovered` before the loop.** It also stops re-entrance, but a failed `entry_points()` call would never be retried.
- **Use a non-re-entrant lock.** `_lock` is shared with `get_warehouse`, which relies on re-entrance.
- **Unset discovery in each test fixture that patches the registry.** About 21 sites do, and it would not fix the tests that fail through logging.

## Deferred work

- **Networks whose framework is not installed.** #280 still has to decide when such a network raises `UnknownFrameworkError`: always, except when loading a saved version, or only when the caller asks.
- **Exotic config failures.** A log path naming an unknown user raises `RuntimeError`, and deeply nested JSON raises `RecursionError`. Both escape a registry read. They fail loudly, and widening the catch to `Exception` would also hide programming errors.
