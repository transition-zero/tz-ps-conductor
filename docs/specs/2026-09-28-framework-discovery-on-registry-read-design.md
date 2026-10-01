# Discover installed frameworks on the first registry read

Date: 2026-09-28

Part of #280, which makes `tz_ps_composer` straightforward to use from a notebook. Issue #308.

## Summary

This change makes naming an installed framework enough to use it. In a process that never imports `tz_ps_pypsa`, these all find PyPSA and build typed, validated components:

- `Network(name="n", framework="pypsa")`;
- `Framework.get("pypsa")`, and every other read of the framework registry;
- `Network.import_network("pypsa", ...)` and `Network.load_network_file("pypsa", ...)`.

The framework registry in `tz_ps_models` calls a discovery function before every read, and `tz_ps_composer` sets that function when it is imported. Loading entry points stays in the composer, so no import-linter contract changes and `tz-ps-pypsa` stays an optional dependency.

## Why

A framework registers only when its package is imported:

```python
from tz_ps_composer import Network
net = Network(name="t", framework="pypsa")
net.has_registered_framework                 # False
net.add_component_by_name("Generator", "wind", bus="b0", p_nom=100.0)
# a generic ComponentModel, with no validation and no series capability
```

`tz_ps_pypsa/__init__.py` calls `Framework.register(PyPSAFramework())`, so the framework registers as a side effect of `import tz_ps_pypsa`. `discover_frameworks()` in `tz_ps_composer/dependencies.py` loads every framework from the `tz_ps_composer.frameworks` entry point group, but only `get_runner` and `get_warehouse` call it. A notebook that calls neither gets generic components and no error.

Without discovery, `validate_values` also stops checking value kinds, because no component type declares one. The #280 design therefore recommends landing discovery before `Network.validate()`.

## Scope

In:

- discovery before every registry read, with or without a `Network`;
- `Network.import_network` and `Network.load_network_file` given a framework name;
- a registry read that does not fail on a bad config;
- in-process tests that behave as they do without discovery.

Out:

- **A network whose framework is not installed.** #280 defers this decision. Such a network builds generic components, and `network.framework` raises `UnknownFrameworkError`. This change keeps that behaviour.
- **A process that uses `tz_ps_models` without importing `tz_ps_composer`.** It gets no discovery, because nothing sets the discovery function. `tz_ps_models` sits below every framework in the import-linter layers, so it must not load frameworks itself.

## The design

### The registry calls a discovery function

`tz_ps_models/framework.py` holds a module-level slot, `_discover`, and `Framework.set_discovery(discover)` replaces it. These reads call `_discover` first when it is set:

- `Framework.get`, and `validate_framework_name` through it;
- `Framework.is_registered`;
- `Framework.list_framework_names` and `Framework.list_frameworks`;
- the module function `get_framework_or_fallback`.

The reads cover every path to the registry. `Network.has_registered_framework` goes through `is_registered`, which reads the registry dict directly, so a trigger inside `Framework.get` alone does not reach it. `NetworkModel` also reads the registry itself, with no `Network` involved.

`Framework.register` does not call `_discover`, because discovery registers. A plugin that registers itself during its own import, as `tz_ps_pypsa` does, would otherwise start discovery again.

A discovery function must meet this contract:

- Every read calls it, so after its first run it must return at once.
- It must allow a read made while it runs, from a framework it is loading, and return from that read without starting again.

### The composer sets the function

`tz_ps_composer/dependencies.py` calls `Framework.set_discovery(_discover_on_first_lookup)` when the module is imported. `import tz_ps_composer` imports `dependencies`, so importing the package is enough.

`_discover_on_first_lookup`:

1. returns at once when `_frameworks_discovered` is set, so each read after the first costs one flag check;
2. configures logging from the config, as `get_runner` and `get_warehouse` do, so a framework that fails to load is reported to the configured log sink;
3. runs `discover_frameworks()`.

If reading the config or opening the log file fails, step 2 catches `InvalidConfigError` or `OSError` and logs a warning, and step 3 runs anyway. A registry read therefore never fails on config, and `get_runner` and `get_warehouse` still raise the error. `_read_json_file` reports a config file that is not valid UTF-8 as `InvalidConfigError`, not as `UnicodeDecodeError`, so step 2 catches that case too.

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

`discover_frameworks` holds `_lock` while it runs. `_lock` is re-entrant, because `get_warehouse` holds it and `build_warehouse` takes it again through `get_config`. So a registry read made on the discovering thread, by a plugin while it loads, reaches `discover_frameworks` again before `_frameworks_discovered` is set.

An in-progress flag, `_frameworks_discovering`, handles that case:

- It is set under the lock before the loop and cleared in `finally`.
- A call on the discovering thread returns at once and sees only the frameworks registered so far.
- A call on another thread waits on the lock, then finds discovery finished.

`_frameworks_discovered` is set only after every plugin has loaded. If `entry_points()` itself raises, the error propagates, the flag stays unset, and the next read tries again. A plugin that fails to load is logged and skipped.

`clear_dependencies` resets `_frameworks_discovered` and leaves the discovery function set.

## What changes for callers

- **Log propagation.** The first registry read in a process configures logging. `configure_logging` stops the `tz_ps_*` loggers propagating, so a notebook's own handlers do not receive their records. The server is not affected, because `get_runner` and `get_warehouse` configure logging first.
- **Config read.** The first registry read reads the config, once for the process.
- **A new public name.** `Framework.set_discovery` is on the `Framework` protocol, so every framework class has it, as every framework class has `register`.

## Tests

Every behaviour is checked in a fresh child process, in `backend/tests/test_framework_discovery.py`. The pytest process has `tz_ps_pypsa` imported and registered, so a check about a process that never imported it cannot run there.

Each child runs a shared prelude:

- It can replace the `tz_ps_composer.frameworks` entry point group before its first lookup. It leaves every other group real, because logging and `get_file_loader` read their own groups.
- It runs with a 60 second timeout, so a discovery that deadlocks fails the test and does not hang the suite.
- Where it matters, it checks that `tz_ps_pypsa` is not in `sys.modules` immediately before its first lookup.

The tests cover:

- typed components and validation for a named framework, with no import;
- `has_registered_framework`, `Framework.get`, `is_registered`, `list_framework_names` and `NetworkModel.framework`, each as the first read in its process;
- `import_network` and `load_network_file` by name. The load case uses a stub file loader that reads with `pypsa` alone, because the real loader imports `tz_ps_pypsa`, which registers the framework without discovery;
- discovery once per process, including after lookups of unknown names;
- a lookup on a second thread that waits for discovery running on the first;
- a plugin that reads the registry while it loads, which must not start discovery again;
- a plugin that fails to load, which is logged to the configured log file and skipped;
- no framework installed, simulated by empty entry points and a finder that refuses the three PyPSA packages;
- frameworks registered by hand, beside discovered ones and under the same name;
- four bad configs, each of which must still find PyPSA, log exactly one warning, and leave `get_warehouse` raising;
- the unchanged behaviour for an unknown framework name, `get_warehouse` and `clear_dependencies`, and a search showing that `tz_ps_models` loads no entry points.

### In-process tests

`tz_ps_testing` registers an autouse fixture, `registry_without_discovery`, that unsets the discovery function for every in-process test. Without it:

- a test that patches `tz_ps_models.framework._frameworks`, to control which frameworks exist, has the patched dict filled by the first read;
- the first read configures logging, so `caplog` stops receiving records.

The fixture must use its own `pytest.MonkeyPatch.context()`, not the test's `monkeypatch`. A test that calls `monkeypatch.undo()` part-way through, as `test_git_migration.py` does, would otherwise put discovery back for the rest of that test. When the suite runs in one process, as CI runs it, that test then configures logging for every test after it.

## Rejected alternatives

- **Move discovery into `tz_ps_models`.** It covers every read without a separate function. It needs a new lock in the lowest layer, moves the entry point group name, and needs a new import-linter contract to stop `tz_ps_models` naming a framework.
- **Trigger discovery only where a `Network` resolves its framework.** It is the smallest change. It cannot reach the registry reads inside `tz_ps_models` without an upward import, which the layers contract forbids.
- **Discover without configuring logging.** A broken plugin's error goes to stderr in a notebook. Configuring logging first sends it to the configured sink, at the cost of the log propagation change.
- **Let a bad config fail the registry read.** Any invalid config section, or a log file that cannot be opened, makes the read raise. Nothing is discovered, so every later read raises too.
- **Set `_frameworks_discovered` before the loop.** It stops re-entrance, but a failed `entry_points()` call is never retried.
- **Use a non-re-entrant lock.** `_lock` is shared with `get_warehouse`, which needs re-entrance.
- **Unset discovery in each test fixture that patches the registry.** About 21 sites patch it, and the change does not help the tests that fail through logging.

## Deferred work

- **Networks whose framework is not installed.** #280 must decide when such a network raises `UnknownFrameworkError`: always, except when loading a saved version, or only when the caller asks.
- **Uncommon config failures.** A log path naming an unknown user raises `RuntimeError`, and deeply nested JSON raises `RecursionError`. Both escape a registry read. They fail loudly, and widening the catch to `Exception` would also hide programming errors.
