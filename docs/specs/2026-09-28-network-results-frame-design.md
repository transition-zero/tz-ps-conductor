# Read network results as a table, with the objective

Date: 2026-09-28

Part of #280, which makes `tz_ps_composer` straightforward to use from a notebook. Issue #309. Uses the method names from #307, which renames `list_components_of_type` to `list_components`.

## Summary

`Network` gains two members:

- `build_frame(component_type)` answers a pandas `DataFrame` with one row per component of that type, indexed by component name, with a column per attribute. Inputs and solved outputs, such as `p_nom_opt`, sit side by side.
- `objective` answers the objective the solve recorded. It is an `ExtendedFloat`, and it raises `NetworkNotSolvedError` on a network that holds no solve.

Both members read only the model the `Network` already holds. Stored data changes in one way: a non-finite objective is stored as its sentinel, and a stored objective that is neither a number nor a sentinel is refused. The HTTP API, the OpenAPI contract and the solvers do not change.

## Why

A PyPSA notebook reads solved capacities as a table and the objective as one value:

```python
n.generators.p_nom_opt
n.objective
```

The composer offers neither. A modeller reads a solved capacity with a comprehension, and the objective by indexing the metadata:

```python
results = net.get_results()
[(c.name, getattr(c, "p_nom_opt", None)) for c in results.list_components("Generator")]
results.model.metadata["objective"]
```

The comprehension also misses the value it asks for. A solve stores `p_nom_opt` as a constant parameter, not as a field of the generated `Generator`, so `getattr` answers `None`.

With this design:

```python
results = net.get_results()
generators = results.build_frame("Generator")
generators["p_nom_opt"]
results.objective
```

## Scope

In:

- `Network.build_frame(component_type)` and `Network.objective`;
- pandas as a runtime dependency of `tz-ps-composer-backend`;
- a rule in `NetworkModel`'s metadata validator for the `OBJECTIVE` entry;
- tests in `backend/tests/test_network_results.py`, a shared fixture in `backend/tests/conftest.py`, and one end-to-end test in `backend/tests/test_solve_e2e.py`.

Out:

- An API the size of PyPSA's `statistics` accessor.
- Generated types for solved outputs. `build_frame` makes the values readable without them.
- A time-indexed read of series, as PyPSA's `n.generators_t`. See "Deferred work".
- Any change to `get_results`, which stays a method because it reads the warehouse.

## What exists

| Fact | Where |
|---|---|
| `get_results()` answers a `Network` holding the solved values. | `tz_ps_composer/network.py` |
| A solve writes the objective and the solve time into the solved network's `metadata`, under `OBJECTIVE` and `SOLVE_TIME`. | `tz_ps_solver_pypsa/statics.py`, in the solved document; keys in `tz_ps_models/run_result.py` |
| A solve stores each output, such as `p_nom_opt`, as a `CONSTANT` parameter on its component. The generated models declare no output fields. | `tz_ps_solver_pypsa/statics.py`, the output parameters |
| `component.metadata` holds the scalar attributes a component holds, including text such as `bus`, and excludes identity fields and series. | `tz_ps_models/component.py`, `ComponentModel.metadata` |
| `component.parameters` holds every parameter: constants, series and curves. | `tz_ps_models/component.py`, `ComponentModel.parameters` |
| `component.unmapped` holds values the framework declares nothing about, carried verbatim. A PyPSA import fills it with undeclared columns. `component.metadata` excludes it. | `tz_ps_models/component.py`, `ComponentModel.unmapped`; `tz_ps_pypsa/statics.py` |
| `find_value` answers numbers only, and reads a curve as `None` on purpose. | `tz_ps_models/component.py`, `ComponentModel.find_value` |
| `list_components` given a string checks nothing, and answers `[]` for any unknown name. The class form checks the type. | `tz_ps_models/network.py`, `NetworkModel.list_components` |
| `ExtendedFloat` is `float \| Literal["Infinity", "-Infinity", "NaN"]`, where `"NaN"` means unset. | `tz_ps_models/types.py` |
| A document with status `NOT_RUN` and no metadata has its outputs dropped when read. A succeeded version keeps them. | `tz_ps_models/network.py`, the `NetworkModel` validator |
| `NetworkModel` checks `metadata` on construction and on assignment. Each value must be a `bool`, an `int`, a `float` or a `str`. | `tz_ps_models/network.py`, the metadata validator |
| Both warehouse adapters write a network with `model_dump(mode="json")`, which stores a float `inf` or `nan` as `null`. The stored version then fails to read. | `tz_ps_datawarehouse/adapters/outbound/stored_network.py`, `git_json_network_warehouse.py` |
| pandas is not a dependency of `tz-ps-composer-backend`. It arrives with the `pypsa` and `pypsa-import` extras, which the HTTP image installs. | `backend/pyproject.toml`, `libs/tz_ps_pypsa/pyproject.toml`, `backend/Dockerfile` |

## `build_frame`

```python
def build_frame(self, component_type: str | type[ComponentModel]) -> pandas.DataFrame: ...
```

### The type

`component_type` is a type name, matched as `list_components` matches it (trimmed and lowercased), or a component class. It is not a `ComponentType`: one from another framework makes `list_components` answer `[]` without an error.

On a registered framework, an unknown type name raises `UnknownComponentTypeError`, through the network's existing `validate_component_type`. Without that check, a typo such as `"Generators"` would answer an empty table. On a framework that is not registered, there is no list of types to check against, so an unknown name answers an empty frame.

### Rows and index

The frame has one row per component that `list_components` answers, in that order. The index holds the component names. There is no `name` or `component_type` column.

A results network is a loaded network, and a loaded network's components are sorted by key, so a results frame is in name order.

### Values

A row holds each value as the component holds it, from three parts:

1. `component.metadata`, which gives each scalar attribute the component holds;
2. `component.parameters`, which gives:
   - a constant, such as `p_nom_opt`, as its single value;
   - a series, such as `p_max_pu`, as the tuple of its values, one per timestep;
   - a curve, such as a piecewise `capital_cost`, as a mapping from each x value to its y value;
3. `component.unmapped`, which gives each value the framework declares nothing about, under its own name.

An attribute held as a parameter is never also in `metadata`, because writing a parameter clears the field it replaces (`backend/CLAUDE.md`, one logical slot per attribute). A component built by hand can carry an `unmapped` name that is also declared. The declared value then wins, because it is the one the framework reads. A name that differs from a declared one only by case is a separate column. A PyPSA import warns about such a name.

The frame does not fill in registry defaults. A value no component holds reads as missing, so `pandas.isna` is `True` for it.

A column holding a series or a curve beside scalars, such as `p_max_pu` across two generators, has pandas' `object` dtype. Arithmetic on that column fails. This is the cost of keeping every value in the frame.

### Columns

The columns are the attributes that at least one component of the type holds a value for. A type with no components on the network gives a frame with no rows and no columns. This needs no registry, so a framework that is not registered behaves the same.

### A new table

`build_frame` assembles a new table in memory, as `build_` means in the naming vocabulary. Editing the frame changes nothing on the network. This differs from PyPSA, where assigning into `n.generators` edits the network.

`build_frame` does not require results. On a network that has never been solved, it answers the inputs.

## `objective`

```python
@property
def objective(self) -> ExtendedFloat: ...
```

`objective` is a property, because it reads only the model in memory. A property must not read storage (`backend/CLAUDE.md`, "Properties and lookups").

| The network | `objective` answers |
|---|---|
| Status `SUCCEEDED`, metadata holds a finite `OBJECTIVE` | that float, including `0.0` |
| Status `SUCCEEDED`, metadata holds a non-finite `OBJECTIVE` | `"Infinity"`, `"-Infinity"` or `"NaN"` |
| Status `SUCCEEDED`, metadata holds no `OBJECTIVE` | `"NaN"`, which `ExtendedFloat` defines as unset |
| Any other status | raises `NetworkNotSolvedError`, naming the network and the status: `"unsaved"` with the same remedy as `get_results` when the network has never been saved, and the model's status value otherwise |

### What `metadata` may hold under `OBJECTIVE`

`NetworkModel`'s metadata validator applies one rule to the `OBJECTIVE` entry, on construction and on assignment:

- a finite `float` or an `int` is kept;
- a non-finite float is stored as its `ExtendedFloat` sentinel;
- a sentinel string is kept;
- anything else, including a `bool`, raises `ValidationError`.

The only code that writes the objective is the PyPSA solver, as a float. Other text or a `bool` arrives only from Python code that assigns `network.model.metadata` by hand, and the validator refuses it on that line. Storing the sentinel also stops the warehouse writing a non-finite float as `null`, which cannot be read back.

`objective` therefore reads only a number or a sentinel, and stays exactly `ExtendedFloat`. `tz_ps_models.values` provides the mapping from a non-finite float to its sentinel as `normalise_extended_float`, beside `normalise_series` and `normalise_curve`. `Parameter` values and the metadata validator both use it, so a non-finite value has one spelling everywhere.

The status rule means:

- a network loaded at any succeeded version answers, whether or not `get_results()` produced it;
- a network rebuilt from a dump of a succeeded network answers;
- an edit clears a network's results, including its status and metadata, so an edited results network raises.

The objective is a number a solve wrote, so reading it needs no pandas and no registered framework.

## pandas

pandas is a runtime dependency of `tz-ps-composer-backend`. `build_frame` imports it when called, and `tz_ps_composer/network.py` imports it only for type checking, so a server process that never builds a frame does not load pandas. `build_frame` is typed `pandas.DataFrame`, and mypy strict checks it with `pandas-stubs`, which is already a development dependency.

Every shipped install already carries pandas: the HTTP image through the `pypsa` extra, and the import host through `pypsa-import`. Only a bare install with no framework gains it. `backend/CLAUDE.md` records the choice beside the other dependency rules.

## Tests

The tests are plain pytest. Both members read a model already in memory and cross no component boundary. `backend/CLAUDE.md` keeps BDD for behaviour that crosses components.

A shared fixture in `backend/tests/conftest.py` writes a project "acme" with a network "baseline" on "pypsa":

- a hand-saved version with bus "b0", generator "gas" (`p_nom=100.0`, `marginal_cost=50.0`, `p_max_pu=0.9`) and generator "wind" (`p_nom_extendable=True`, `p_max_pu` as the series `(0.3, 0.7)`);
- a run-authored version with status `SUCCEEDED`, `p_nom_opt` as a constant parameter on each generator, and `metadata = {OBJECTIVE: 1500.0, SOLVE_TIME: 0.25}`.

No solver runs in the fixture. Given the framework "acme-fw", which nothing registers, the same fixture writes one generic generator instead.

The tests check that:

- a frame has one row per component, indexed by name, with `p_nom_opt` read from the parameters;
- inputs and outputs sit side by side, and a value nobody set reads as missing;
- a type name, its other spellings and the component class give the same frame;
- a type with no components gives an empty frame, and an unknown type raises on a registered framework;
- a series sits in its cell as a tuple, and a curve as a mapping from x to y;
- an `unmapped` value appears as a column under its own name, and a declared value of the same name wins;
- a network never solved gives its inputs, and a framework that is not registered still gives a frame;
- editing a frame leaves the network unchanged;
- importing `tz_ps_composer` in a fresh process does not load pandas;
- the objective answers the recorded value, including `0.0`, and each non-finite spelling;
- a succeeded network with no objective answers `"NaN"`, and a network with no solve raises;
- a non-finite objective survives a save and a reload, and assigning an objective that is not a number or a sentinel raises;
- an edit to a results network drops its objective and its outputs;
- a real PyPSA solve, in `test_solve_e2e.py`, reads back as a frame and an objective;
- the existing results tests pass unchanged, and the composer still names no framework package.

## Decisions

| Decision | Choice | Reason |
|---|---|---|
| Is `objective` a property? | Yes. It answers when the status is `SUCCEEDED`. | It reads memory only. |
| How does a series appear? | Its cell holds the tuple of values. | Nothing is dropped. |
| Which columns does a frame have? | The attributes the components hold. | A frame shows what was set or solved, and needs no registry. |
| What does `objective` answer when missing or not finite? | An `ExtendedFloat`: the float, a sentinel, or `"NaN"` when missing. | It is the model's type for a value no float can hold, and its `"NaN"` means unset. |
| Is a frame a view onto the network? | No. It is a new table. | `build_` assembles a new value in memory. |
| Does a frame fill in registry defaults? | No. | No framework default is resolved or stored (`backend/CLAUDE.md`, "Domain model"). |
| Does `build_frame` need results? | No. | It reads memory only, as PyPSA's `n.generators` works before a solve. |
| How does the composer get pandas? | A runtime dependency. | `build_frame` always works, with no error for a missing package, and every shipped install already carries pandas. |
| How does a curve appear? | Its cell holds a mapping from x to y. | One rule for every cell: the value as held. A curve attribute keeps its column. |
| What may `metadata` hold under `OBJECTIVE`? | A finite number or a sentinel. A non-finite float is stored as its sentinel; anything else is refused. | The bad value is refused where it is written, and the warehouse can read back every objective. |
| Do `unmapped` values appear? | Yes, each as a column. A declared value of the same name wins. | A frame shows everything a component holds, as a PyPSA table shows every column of its file. |

## Rejected alternatives

- **Read the objective from the run result.** The solved network already holds it in `metadata`, so a run-result read needs a run id and a warehouse read for a value already in memory.
- **Make `objective` a method that reads storage,** such as `get_objective()` going through `get_results()`. It always answers the solve's objective, but it reads the warehouse on every call, and the issue's `results.objective` reads more naturally.
- **Widen `objective`'s type to `ExtendedFloat | str`.** `str` absorbs the three sentinel literals, so callers could no longer tell "unbounded" from arbitrary text.
- **Let `objective` raise, or answer `"NaN"`, for a stored value that is not a number or a sentinel.** The bad value stays stored and is reported later, away from the line that wrote it.
- **Answer `None`, or raise a new error, for a missing objective.** `ExtendedFloat` already expresses "unset" and "unbounded". A notebook user sees the same spellings the contract uses.
- **Build a row from `find_value` alone.** It answers numbers only, so text attributes such as `bus` would read as missing.
- **Build a row from `component.metadata` alone.** It excludes parameters, so every solved output would be missing.
- **Leave series out of the frame.** Every column would stay numeric, but a series value would need another read.
- **Every declared attribute as a column.** It matches PyPSA's width, but a PyPSA `Generator` declares dozens of attributes, and a framework that is not registered declares none.
- **Make pandas an optional extra.** A bare install stays free of pandas, but `build_frame` gains an error for a missing package, and a child-process test must prove it. No shipped install lacks pandas.
- **Import pandas at module level.** Every process that imports `tz_ps_composer` would load pandas, including a server that never builds a frame.
- **Read a curve as missing, as `find_value` does.** `find_value` answers which value is in force, and a curve has none. A frame answers what a component holds. Reading a curve as missing would also remove the column of an attribute only curves hold.
- **Leave `unmapped` values out.** An imported column the framework does not declare would be readable only from the component.
- **Put the table logic in `tz_ps_models`.** Every framework could use it, but pandas would become a dependency of the lowest layer, which every package imports.

## Deferred work

- **A time-indexed read of series,** such as a frame indexed by timestep with a column per component, as PyPSA's `n.generators_t.p`. A series in a `build_frame` cell is readable, but not convenient to plot or sum.
- **A tidy row projection shared with the solver.** `tz_ps_solver_pypsa` already merges a component's metadata and parameters when it builds a PyPSA network. `build_frame` merges them the same way. A shared function in `tz_ps_models` would keep the two from differing.
