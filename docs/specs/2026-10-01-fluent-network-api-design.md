Owner: @jed72

## Goal

Make `tz_ps_composer` straightforward to use from a notebook.

A modeller must be able to build, update, validate, solve and inspect a network without:

- importing `Parameter` from `tz_ps_models`;
- importing a framework package just to register it;
- converting pandas data by hand;
- adding type-checker suppressions for supported features.

The API must support this style:

```python
from tz_ps_composer import Network

net = Network.load_network_file("pypsa", "model.nc")

(net.add_component("Generator", "wind", bus="a", p_nom=100.0, p_max_pu=[0.1, 0.4, 0.9])
    .add_component("Link", "three_port", bus0="a", bus1="b", bus2="c", efficiency2=[0.9, 0.9, 0.9]))

(net.get_component_handle("Generator", "wind")
    .set(p_nom=120.0)
    .set_curve(capital_cost={0.0: 0.0, 500.0: 400.0})
    .clear("p_max_pu"))

net.validate()
net.save(title="two components")
```

Writing acceptance scenarios for the PyPSA component registry (#207) found these problems. Each example of current behaviour below was run against the code.

## Proposed API

### One name for each component operation

The `_by_name` methods merge into the method they pair with. Each takes either a type and a name, or a built model:

```python
net.add_component("Generator", "wind", bus="a", p_nom=100.0)
net.add_component(Generator(name="wind", bus="a", p_nom=100.0))
```

The same applies to `add_or_replace_component`, `remove_component` and `remove_component_if_present`. The `_by_name` names are removed, with no deprecated aliases. The type, name and model are positional-only. The model form raises `TypeError` when given keyword attributes, so an attribute cannot be dropped silently.

### Building methods return the network

`add_component`, `add_or_replace_component` and `set_timesteps` return the `Network`, so a chain continues on the network:

```python
net.set_timesteps(index).add_component("Bus", "a").add_component("Generator", "wind", bus="a")
```

These operations change the network in place, as the rest of `Network` already does: `timesteps`, `components`, `name`, `framework` and `project` are all settable.

A chain needs no terminator. `save()` returns `VersionInfo`, which carries the version id.

### A component handle edits a component that exists

`Network.get_component_handle(component_type, name)` returns a `ComponentHandle`. It raises `ComponentNotFoundError` when the network has no such component. `find_component` is unchanged and returns the model or `None`.

The handle has component operations only. It does not forward `Network` methods.

```python
handle.component                     # the model, typed by its class
handle.set(**attributes)             # constants and series
handle.set_curve(**curves)           # piecewise curves
handle.clear(*attributes)            # empty attributes
handle.find_value(attribute)         # a constant, a series or None
handle.find_curve(attribute)         # a curve or None
```

`set`, `set_curve` and `clear` return the handle, so edits can chain.

`find_curve` exists because a curve does not read back from its field. A curve written today as `capital_cost={0.0: 0.0, 500.0: 400.0}` reads back as `component.capital_cost is None`, because a curve is stored as a `Parameter`, not on the field. `find_parameter("capital_cost")` returns it, so nothing is lost, but a notebook user is likely to hit this first. `find_value` keeps the meaning it has on `ComponentModel`: the value in force, which a curve does not have, so it answers `None` for one.

The handle holds the network and the component it found. Each call checks that the network still holds that object under its key, so a handle to a component that was removed or replaced raises `ComponentNotFoundError`. `set` assigns a scalar on the component after that check, because a `Parameter` holds only numbers. Series and curves go through `Network.set_parameter`.

- `set` refuses a mapping. A curve on a handle must go through `set_curve`.
- `set` over an attribute that holds a curve replaces the curve.
- `clear` raises for an attribute the component type does not declare.

### The keyword form stays

The compact form of `add_component` must keep working:

```python
net.add_component("Generator", "wind", bus="a", p_nom=100.0, p_max_pu=[0.1, 0.4, 0.9])
net.add_component("Link", "l3", bus0="a", bus1="b", bus2="c", efficiency2=[0.9, 0.9, 0.9])
```

Value shapes keep their meanings:

- a scalar is a constant;
- a sequence or a pandas `Series` is a time series;
- an expanded port takes either of these.

The keyword form refuses a mapping, and the error names `set_curve`. A curve is added in a second step:

```python
net.add_component("Generator", "g", bus="a")
net.get_component_handle("Generator", "g").set_curve(capital_cost={0.0: 0.0, 500.0: 400.0})
```

A dictionary is then never read as a curve unless the caller says so. Today a dictionary made from a pandas `Series` is stored as a curve, because its keys are its positions (see "A value's shape can be misread" below).

### Listing components

`list_components(component_type)` replaces `list_components_of_type`. The type is required: `net.components` already answers all of them. It keeps today's overloads, so `list_components(Generator)` returns `list[Generator]`. `NetworkModel` gets the same rename.

### Reads stay properties

`net.timesteps`, `net.components`, `net.framework` and `net.version` stay properties. Direct assignment to `net.timesteps` must keep working.

`set_timesteps(index)` is the chaining form. A property cannot also be the chaining method, so it needs its own name. It takes `Iterable[object]`, so a `DatetimeIndex` passes mypy strict; `Sequence[object]` refuses one.

`get_results()` stays a method, because it reads the warehouse. `get_current_network()` becomes `load_current_network()`.

### Other renames

`Project.create_project` and `Project.get_project` become `Project.create` and `Project.get`, as the `project.py` module docstring already names them.

### Required fields stay on `add_component`

This is existing behaviour and must not change. A component is structurally valid from the moment it exists, so its required fields go to `add_component`.

`net.add_component_by_name("Transformer", "t1")` is refused today, naming `bus0`. This is accepted before either bus exists:

```python
net.add_component_by_name("Transformer", "t1", bus0="zone_1", bus1="zone_2")
```

A required reference must be present, but it does not need to resolve yet. This lets a network be built in any order.

## Current behaviour

### An unimported framework gives generic components without an error

```python
from tz_ps_composer import Network
net = Network(name="t", framework="pypsa")
net.has_registered_framework                 # False
net.add_component_by_name("Generator", "wind", p_nom=100.0)   # a generic ComponentModel, no error
```

`tz_ps_pypsa/__init__.py:49` calls `Framework.register(PyPSAFramework())`, so a framework registers only when its package is imported. Without `import tz_ps_pypsa`, naming `"pypsa"` gives components with no typed fields, no validation and no series capability. With the import, the same call returns a `Generator`.

A framework name that nothing registers, such as `"nosuch"`, also gives generic components with no error. `Framework.get` already raises `UnknownFrameworkError` for it (`backend/libs/tz_ps_models/src/tz_ps_models/framework.py:73-82`), but `Network` does not call it.

### A series of the wrong length fails only at the solve

```python
net.add_component_by_name("Generator", "solar", bus="a", p_max_pu=[0.1, 0.4])   # accepted
net.timesteps = ("t0", "t1", "t2")
await net.solve()   # ValueCountError: holds 2 values for 'p_max_pu', network has 3 timesteps
```

The error names the component, the attribute and both counts, but it points at the solve and not at the line that caused it.

### A pandas `Series` is refused

`Network.timesteps` accepts a `DatetimeIndex`, but `add_component_by_name` refuses a `Series`:

```
Value for p_max_pu is not of a currently supported metadata type (<class 'pandas.Series'>)
```

The caller then writes `solar.tolist()`, which discards the index, so nothing can check the values against the network's timesteps.

### A value's shape can be misread

- `capital_cost=pd.Series([10, 20, 30]).to_dict()` is stored as a curve with x values `[0.0, 1.0, 2.0]`, with no warning.
- `p_max_pu=(0.5,)` is stored as a one-value series, not a constant.

### Nothing checks that a reference resolves

```python
net.add_component_by_name("Generator", "wind", bus="ghost", p_nom=100.0)   # accepted
net.model.validate_values()                              # passes
```

PyPSA's `consistency_check()` does not raise on it either, so the bad reference reaches the solve.

### Results are hard to read

The PyPSA notebook reads `n.generators.p_nom_opt`. Ours needs:

```python
results = net.get_results()
[(c.name, getattr(c, "p_nom_opt", None)) for c in results.list_components_of_type("Generator")]
```

- There is no tabular read.
- The objective is not on the network. It is written into the run result under `OBJECTIVE` (`libs/tz_ps_models/src/tz_ps_models/run_result.py:17`).
- Solved outputs such as `p_nom_opt` have no type. The generated models cover input fields only.

### Three type-checker suppressions on supported calls

- A three-port `Link` needs `# type: ignore[call-arg]`, because `Link` sets `extra="allow"` (`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/models/link.py:21`) and an expanded port has no annotation.
- A curve with string keys needs `# type: ignore[dict-item]`.
- `ValueKind` is not exported from `tz_ps_models`, although `ValueKindError` (line 85) and `ValueType` (line 89) are.

## Validation

### Series are checked at the call that sets them

`add_component`, `add_or_replace_component` and `ComponentHandle.set` must accept a pandas `Series`.

When the network already has timesteps, these calls must:

- check that the number of values matches;
- check a `Series` index against the network timesteps;
- raise at the call that introduced the mismatch, naming it.

A list or tuple set before the timesteps are known must stay valid. A pandas `Series` set before the timesteps are known raises, because there is no index to check it against.

### `Network.validate()`

`net.validate()` must check:

- references to components that do not exist;
- time-series length errors;
- invalid value kinds, as `validate_values` already checks.

It raises one error that lists every problem. `validate_values` stops at the first, so a modeller fixing a network sees one error per run.

`save` and `solve` call `validate()`, which includes the checks `validate_values` does now.

Unresolved references stay legal while building. `validate()` is how a caller asks whether the finished network is consistent before solving it.

`validate()` stays a method, not an `is_valid` property. It walks every component and parameter, and a `bool` would discard the reasons.

## Framework discovery

Installed frameworks must be discovered through entry points, so this works without `import tz_ps_pypsa`:

```python
net = Network(name="example", framework="pypsa")
```

`Framework.get(name)` discovers entry points on first use, so an installed framework is always registered by the time a network uses it.

What happens to a network whose framework is not installed or registered is decided under "Unregistered frameworks" below.

Without discovery, `validate_values` stops checking value kinds, because nothing declares one. So discovery should land before `validate()`, or `validate()` passes a network it has not checked.

`tz-ps-pypsa` must stay an optional dependency (`backend/pyproject.toml:29-35`). A host that only validates uploaded data installs neither a framework nor a solver, so the composer must not import it.

## Reading results

```python
results = net.get_results()
generators = results.build_frame("Generator")
objective = results.objective
```

`build_frame(component_type)` returns a table indexed by component name. `objective` raises `NetworkNotSolvedError` on a network that has not been solved. An API as large as PyPSA's `statistics` accessor is not part of this issue.

## Typing

Supported calls must not need `# type: ignore`:

- generated component models must accept expanded ports such as `bus2` and `efficiency2`;
- `set_curve`, and every generated field that accepts a curve, must accept `CurvePoints = Mapping[float, float] | Mapping[int, float] | Mapping[str, float]`;
- `ValueKind` must be exported from `tz_ps_models`.

`Mapping[float | str, float]` does not work: a mapping's key type is invariant, so mypy strict refuses a `dict[float, float]` for it. It also refuses `{0: 0.0, 500: 400.0}`, which mypy infers as `dict[int, float]`, hence the `int` form.

String curve keys must stay supported. `"0"` and `"0.0"` name the same breakpoint, and float keys would merge them before the write can detect the duplicate.

## Worked example: PyPSA's quickstart 3

PyPSA's [investments and storage quickstart](https://github.com/PyPSA/PyPSA/blob/master/docs/examples/example-3.ipynb) sizes solar and a battery against a constant 100 MW data-centre demand in Seville. `TIME_SERIES_URL` is the capacity factor CSV that notebook reads.

This must work without importing PyPSA or calculating annuities in the notebook:

```python
import pandas as pd
from numpy import sqrt

from tz_ps_composer import Network

solar = pd.read_csv(TIME_SERIES_URL, index_col=0, parse_dates=True)["solar"]

net = Network(name="data-centre", framework="pypsa")

(net.set_timesteps(solar.index)
    .add_component("Bus", "seville")
    .add_component("Load", "demand", bus="seville", p_set=100)
    .add_component("Generator", "grid", bus="seville", p_nom=100, marginal_cost=120, carrier="grid")
    .add_component("Generator", "solar", bus="seville", carrier="solar", p_nom_extendable=True,
                   overnight_cost=400_000, discount_rate=0.05, lifetime=25, p_max_pu=solar)
    .add_component("StorageUnit", "battery", bus="seville", carrier="battery",
                   p_nom_extendable=True, max_hours=4,
                   efficiency_store=sqrt(0.9), efficiency_dispatch=sqrt(0.9),
                   overnight_cost=170_000 + 4 * 150_000, discount_rate=0.05, lifetime=25))

net.validate()
await net.solve()

results = net.get_results()
capacities = results.build_frame("Generator")["p_nom_opt"]
objective = results.objective
```

`overnight_cost`, `discount_rate` and `lifetime` are registry fields on every buildable type: `Generator`, `StorageUnit`, `Store`, `Link` and `Line`. PyPSA calculates the annuity from them, and `overnight_cost` takes precedence over `capital_cost` (`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/models/generator.py:214-230`).

Do not add a public annuity helper. `pypsa.costs.annuity` has four special cases, and a copy of ours would have to match them and keep matching them:

- a zero discount rate returns `1/lifetime`;
- an infinite lifetime with `r > 0` returns the rate;
- an infinite lifetime with `r <= 0` returns zero;
- a negative rate is allowed.

The example differs from the notebook in one place. The notebook costs the battery as an inverter over 10 years plus storage over 25 years. A component has one `lifetime`, so the example puts the combined overnight cost on a single 25-year life. A caller who needs the two lifetimes can:

- do that calculation themselves, as the notebook does;
- model the battery as a `Store` and a `Link`, which each have their own three cost fields.

## Sub-issues

This issue is the design. The work ships in these sub-issues, in build order:

- [x] #307 Rename Network and Project methods to the naming vocabulary
- [x] #308 Discover installed frameworks through entry points
- [x] #309 Add build_frame and objective to network results
- [ ] #434 Merge the _by_name component methods into overloads
- [ ] #435 Add ComponentHandle for editing an existing component
- [ ] #436 Accept pandas Series values and check series where they are set
- [ ] #310 Type expanded ports and curve fields in generated models (expanded ports and `ValueKind` done in #403; the curve fields branch from #435 and land before #437)
- [ ] #438 Raise UnknownFrameworkError when a network is built with an unregistered framework
- [ ] #437 Add Network.validate() listing every consistency problem
- [ ] #439 Run the worked example as an end-to-end test

#434, #435, #436 and #437 share the add path and the value-shape rules in `tz_ps_models.values`, so they are built together on one branch, with each part's commits kept separate, and land as a stack.

This issue is done when every sub-issue is closed. The last one runs the worked example as written.

## Implementation notes

- `Network.set_parameter` (`backend/src/tz_ps_composer/network.py:442-460`) already works out whether an attribute accepts a series, and checks that the component belongs to the network. The handle must use it.
- Changing what an add returns is the main breaking change. Two production callers read the return value of `add_component_by_name`: `backend/libs/tz_ps_http/src/tz_ps_http/routes.py:417` and `backend/libs/tz_ps_app/src/tz_ps_app/seed.py:37`. 18 test call sites also read it. Each becomes a `find_component` or `get_component_handle(...).component` call.
- The value-shape checks belong in `tz_ps_models.values`, next to `is_series_value`, `is_curve_value`, `normalise_curve` and `normalise_series`. Framework-generated models need the same rules and cannot import the composer.
- The expanded-port types and the curve mapping type both come from `backend/ci_scripts/generate_pydantic_models.py`, which generates the models from the registry.

## Unregistered frameworks

**Decided: raise `UnknownFrameworkError` when a network is built by hand or imported, and never when a saved version is loaded.** #438 implements it, before #437.

Today a network with an unregistered framework never raises and gives generic, unvalidated components. There are three cases:

- building a network by hand, `Network(name="n", framework="nosuch")`;
- importing a file, such as `Network.load_network_file(...)`;
- loading a version already saved in a project.

Importing a file already raises today, because `Network.import_network` calls `Framework.get` (`backend/src/tz_ps_composer/network.py:121`). So the decision is about the other two cases.

The options were to raise in every case, to raise except when loading a saved version, or to raise unless the caller passes an explicit argument. Raising except on load was chosen because:

- a typo in a notebook is caught where the network is built;
- a saved network stays readable on a host that does not have its framework. The warehouse already reads it through `get_framework_or_fallback`, and the HTTP read and list routes already return it;
- raising in every case would make those reads fail;
- an explicit argument would add a public parameter that only the tests need. A placeholder framework name in a test can register a stub framework instead.

The HTTP API already behaves this way: creating a network checks the framework name, and the component routes answer 422 `unknown-framework`.

For a loaded network whose framework is not registered, `validate()` checks series lengths and constant counts, and passes the rest. A host that only checks uploaded data reads it with `Network.parse_model`, which stays lenient. #437 implements both.

Raising when a network is built by hand breaks 44 of the 627 tests in `backend/tests/`, found by patching `Network` to raise and running the suite:

- 9 test the generic fallback itself, and must change to expect the error;
- 35 use `"acme-fw"` or `"osemosys"` as a placeholder name, mostly through shared fixtures, and need a registered fake framework instead.

## Decisions left to the implementer

- **Whether solved outputs get generated types.** Typing `p_nom_opt` means generating an output model per component type. That is a larger change, and `results.build_frame()` makes the values readable without it.

## Out of scope

- Public `Series` and `PiecewiseCurve` value types. `set_curve` removes the curve misread without them.
- A predicate argument on `list_components`. A comprehension over its result does the same.

These are limitations of `pypsa.Network.add`, not of our API:

- It is typed with one parameter per attribute, so a mapping cannot be unpacked into it. A caller choosing an attribute at runtime must use an untyped alias.
- A second call that sets an attribute with a different type from the first call drops the second value, with no error or warning.
- It cannot attach a component type that the installed `pypsa.Network` does not know (`AttributeError: Network has no components '...'`).

The curve rules in `tz_ps_models/network.py` need their own issue. They refuse a save, and no scenario covers them. The rules are:

- a curve starts at zero;
- a curve keeps one sign;
- a curve reaches the full capacity;
- the curve's capacity is fixed.
