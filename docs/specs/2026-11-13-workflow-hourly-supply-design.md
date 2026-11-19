# Run an hourly supply study

Milestone 6 of the super epic #817. The epic is #1440, and this document is the design of
record for it.

> **Who answered the decisions.** Every decision below was answered by Claude, not by the
> owner, on the owner's instruction of 2026-11-13 to build the super epic unattended and
> to decide on the owner's behalf. The ledger
> `.context/super-epic-817/epic-1440-ledger.md`, outside the repository, holds each
> option rejected and how to reverse each decision.

## Words

- **The consumer** is an electricity consumer that contracts its own supply, for example a
  data centre. It has its own bus, its own load, and its own contracted generators and
  storage.
- **The contracted supply** is the set of generators and storage that the consumer builds
  and pays for.
- **The counted carriers** are the carriers whose output the study counts towards the
  target, named by the `counted_carriers` argument of `calculate_import_share`.
  `other_carriers` names the rest. Which carriers go in each set is the
  modeller's choice and the study makes no claim about it.
- **The supply target** is the share of the consumer's load, over the whole horizon, that
  counted supply must meet, for example 0.9. It is not a bound on each hour on its own:
  the constraint is one sum over the horizon. What makes the study hourly is that each
  hour's import counts only at that hour's grid import share, so counted supply in an hour
  when the grid's own supply is not counted is worth more than in an hour when it is.
- **The grid import share** is the share of each hour's grid import that comes from the
  generators the study counts. A solve gives it, one number for each hour, and the next
  pass uses it.

## What a modeller does

The modeller loads a fixed network version and solves it once as the base. Then each branch
adds the consumer for one supply target and loops a fixed number of passes. Each pass
solves and calculates the grid import share for the next pass. A report collects one row
for each branch. The engine never changes the base network.

## The parts

| Part | Where | Sub-issue |
| --- | --- | --- |
| `HourlySeries`, a step output of one value for each hour | `tz_ps_workflow` | 1 (#2029) |
| A loop of fixed passes inside each branch, and field reads on `BranchInput()` | `tz_ps_workflow` | 2 (#2030) |
| `add_consumer`, `set_import_share`, `Technology` | `tz_ps_workflow_supply` | 3 (#2032) |
| `calculate_import_share`, `calculate_consumer_results` | `tz_ps_workflow_supply` | 4 (#2033) |
| The refusal of a save inside a workflow step | `tz_ps_conductor` | 5 (#2034) |
| The node kinds in the JSON form, the graph view and the editor | `tz_ps_workflow`, `frontend` | 6 (#2035) |
| The input network, the oracle and the notebook | `docs/examples/workflow/` | 7 (#2036) |

Sub-issues 2 and 6 wait for other milestones. "What waits" below says what.

## 1. An hourly series between two steps

The `calculate` step of milestone 1c answers one number, so it cannot give the grid import
share, which has one value for each hour.

`HourlySeries` is a frozen pydantic model in `tz_ps_workflow`, with
`timesteps: tuple[str, ...]` and `values: tuple[float, ...]`. A step may return one, and a
step may take one, because `is_step_output_type` already admits a frozen model whose
fields are output types
(`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_outputs.py:20-23`, `:60-65`). The
recorder writes it as JSON and reads it back with `model_construct`
(`_step_outputs.py:153-158`, `:248-262`), so the engine needs no change.

`HourlySeries.validate_timesteps(timesteps)` raises `TimestepsMismatchError` when the
series holds the wrong count of values, or when the count of labels or any label differs
from the ones it is read against. A step that reads a series calls it before it writes
anything. The guard holds all three, rather than a pydantic validator, because
`model_construct` builds a recorded series without running one
(`_step_outputs.py:248-262`), so a validator would fire on the write path alone.

A time label is stored text, so a `field_validator` runs `validate_storable_text` over the
labels and refuses the NUL character. The annotation stays a plain `str`:
`is_step_output_type` does not strip an `Annotated` (`_outputs.py:40-52`), so
`StorableText` would stop a step from returning this type.

The labels must match in order. Nothing in the composer sorts timesteps or a series, and
both are positional (`backend/CLAUDE.md`, "Keep the component sort in
`NetworkModel.components`"), so a series in another order is a fault and not something to
repair.

`HourlySeries` lives in a module that defines no step. `validate_plain_value` admits a
model only when its module holds a step (`_values.py:118-139`,
`_step_definition.py:59-67`), so a workflow cannot hold a written `HourlySeries` argument.
A year of hours would otherwise put 8,760 numbers in one call of the generated module. A
workflow passes a series only as `Output("share")`.

## 2. The certificate bus

A solver-side formulation would add the supply target as a constraint built in Python.
Composer's solver has no Python callback, and the HTTP API accepts no Python. So
`add_consumer` builds the same mathematics from plain components.

The target, with every snapshot weight 1:

```
sum over t of [ counted contracted generation
              + battery discharge * its efficiency
              - battery charge
              - export
              + import * its efficiency * the grid import share of hour t ]
  >= target * sum over t of the consumer's load
```

A PyPSA bus balances each hour, and this is one sum over the horizon. The certificate bus
carries three components that make the two the same:

| Component on `<consumer> certificates` | Why |
| --- | --- |
| `Load <consumer> certificate target`, `p_set` = target times the consumer's load | the right side |
| `Store <consumer> certificate balance`, `e_cyclic=True`, `e_min_pu=-1`, extendable at no cost | moves energy freely between hours, so only the sum over the horizon binds |
| `Generator <consumer> certificate sink`, `p_max_pu=0`, `p_min_pu=-1`, extendable at no cost | absorbs any surplus, so the balance reads `>=` and not `=` |

The store is what makes the bus balance the horizon rather than each hour, so a consumer
may cover an hour of no counted supply with a surplus from another hour. A target that
bound each hour on its own would be a different study.

Both carry a cost of zero, so the objective holds no term in either size and the solve
stays bounded: an unbounded **objective** is what the PyPSA solver maps to `INFEASIBLE`
(`backend/libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/solve.py:175-181`), and a
variable with no cost does not make one. A fixed size was tried first and dropped: no
bound on the hourly surplus can be worked out in advance, because the surplus depends on
the contracted capacity that the solve chooses, and a bound that binds would silently
change the answer.

Each inflow reaches the bus as the third port of a link, which `Link` accepts today
(`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/models/link.py:60-90`):

| Link | `bus2` | `efficiency2` |
| --- | --- | --- |
| `<consumer> contracted` | the certificate bus | `1` |
| `<consumer> battery discharger` | the certificate bus | its discharge efficiency |
| `<consumer> battery charger` | the certificate bus | `-1` |
| `<consumer> export` | the certificate bus | `-1` |
| `<consumer> import` | the certificate bus | the hourly grid import share |

`add_consumer` builds the import link lossless, with `efficiency` of 1, so
`set_import_share` writes the hourly grid import share into `efficiency2` as it stands. A
link built with a loss would have to carry that factor in `efficiency2` as well, because
the term in the sum is the import times both.

A series `efficiency2` reads back as `1.0` from its static slot (#478, finding 7), so
every supply step reads the series through `ComponentHandle.find_value`
(`backend/src/tz_ps_conductor/component_handle.py:171-173`) and never the static slot.

The excess cap and the contracted cap are custom constraints in the grammar
(`contracts/grammar/Expression.g4`), which `add_consumer` writes into the network.

## 3. The step library

The four steps live in a new workspace member, `backend/libs/tz_ps_workflow_supply`, which
announces its module under the `tz_ps_workflow.steps` entry point. It takes a row above
`tz_ps_workflow` in the layers contract, a `root_packages` entry, and a release manifest
entry. The engine package then holds no study code, and the service image carries the
steps.

```python
class Technology(StrEnum):
    ONWIND = "onwind"
    SOLAR = "solar"
    BATTERY = "battery"


@step(name="supply.add_consumer", version=1, label="Add the consumer", group="Supply")
def add_consumer(
    net: Network,
    node: str,
    consumer: str,
    load_mw: float,
    target: float,
    technologies: list[Technology],
    contracted_cap_mw: float | None = None,
) -> Network: ...


@step(name="supply.set_import_share", version=1, label="Set the grid import share", group="Supply")
def set_import_share(net: Network, consumer: str, share: HourlySeries) -> Network: ...


@step(name="supply.calculate_import_share", version=1, label="Grid import share", group="Calculate")
def calculate_import_share(
    solved: Network,
    node: str,
    consumer: str,
    counted_carriers: list[str],
    other_carriers: list[str],
) -> HourlySeries: ...


@step(name="supply.calculate_consumer_results", version=1, label="Consumer results", group="Calculate")
def calculate_consumer_results(
    solved: Network, base_objective: float | None, consumer: str
) -> dict[str, float]: ...
```

`technologies` is a `list`, not a `tuple`. A `tuple` is no longer a plain value, and a
`list` of members of a step Enum still is
(`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_values.py:26-35`, `:151-152`,
`:172-181`).

A step that fixes the existing plant, which #817 names under "Later", is not built. The
input network holds its existing plant as not extendable, so there is nothing for such a
step to do here.

## 4. What the report holds

`calculate_consumer_results` answers one `dict[str, float]`, because the report step of
milestone 3 makes one column for each key of a branch's output. The keys are the built
capacity of each technology and `premium_eur_per_mwh`.

The cost premium is the objective of the branch, less the objective of the base solve,
over the consumer's demand over the horizon. The base and each branch carry the same total
load, because `add_consumer` takes the consumer's load out of the node's load. A plain
PyPSA run reaches the same number from `n.objective`, so the step and the oracle cannot
disagree by arithmetic.

An average cost for the consumer is not reported. It would need the bus marginal prices
and many cost terms, each of which the oracle would have to repeat exactly for the
comparison to mean anything.

## 5. The base network stays the same

A library step receives a Composer `Network`, and `Network.save` writes a new version
(`backend/src/tz_ps_conductor/network.py:315-332`). The hackathon of #478 saw a second run
start from the output of the first run (#478, finding 8).

`tz_ps_conductor` owns one context variable that holds the reason a save is refused, set
through one context manager. Every `Project` call that writes a version reads it and
raises a typed error while it is set: the three save paths, and `restore_version`,
`update_components`, `write_series`, `update_constraints`, `update_derived_values` and
`slice_timesteps`. A step reaches all of them through `net.project`, so guarding the save
paths alone would leave six ways through. `restore_version` takes the guard after its
current-version early return, because restoring the current version writes nothing.

The workflow engine enters the refusal around each step call, and the built-in `save` step
clears it around its own write.

A flag on the `Network` object will not do: `load` builds its own `Network` inside the
step (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/steps.py:106-112`), so the engine
cannot mark every network a step holds. The composer cannot ask `tz_ps_workflow` instead,
because the workflow sits above it in the layers contract.

**This stops an accidental write, not a deliberate one,** and there are two ways past it.
The slot is a context variable, so it reaches an `asyncio.to_thread` call and not a bare
`threading.Thread` that a step starts. And `set_save_refusal` is public, so a step can
clear it around a write of its own; a private token would not close that, because step
code can read whatever token the module holds. A step library must do neither.

A run in the notebook may name any `version_id`; the service takes the current version
only, which milestone 5 builds. The refusal stops a *step* from moving the base version.
It does not make a version current for good: a `save` step, a person, or another client can
still write a new version of the base between two runs. So two runs give the same answer
only when they name the same version, which a run of the proving workflow does because it
pins the version it read when it started.

## 6. The input network and the oracle

The input network has two zones: the consumer's node and one neighbour, a gas plant, wind,
solar, and a line between them, on 48 hourly snapshots of weight 1. The notebook builds and
saves it with the network fluent API, so it needs no data file.

48 hours, not a year: the notebooks run in CI under a 900-second cap
(`backend/tests/test_examples_notebooks.py:25`), and each pass is a solve. The agreement
with the oracle holds on whatever axis both use, and the horizon is one constant that the
notebook and the oracle share.

The oracle is the same loop run by hand
(`backend/libs/tz_ps_testing/src/tz_ps_testing/reference_loop.py` and the notebook's last
section). It builds the consumer with the same steps, then drives the passes in plain
Python: solve, read the grid import share of each hour, write it into a network built
again from the start, solve that. `reference_loop.calculate_grid_supply` is a second
implementation of the share itself, which reads none of `calculate_import_share`.

What the agreement proves is that **the engine carries each pass's measurement into the
pass after it**. It is not a check of the model: the step library's own tests cover that.
One implementation asserting its own output would prove nothing.

The tolerances are split, and the test says why. The objective and the premium are
determinate and hold to 1%. The built battery holds to 5%, because it takes what the wind
and solar split leaves it, and this study's dispatch is degenerate: the consumer's wind and
the node's wind carry the same cost and the same profile, so swapping their output is free,
and the share that pass 2 starts from moves with the dispatch the solver happens to pick.
One tolerance over all four numbers would either fail on the battery or claim less than is
true of the premium.

## 7. What a branch body reads

A branch body reads `BranchInput().network` and `BranchInput().objective`, the fields of
the output that the branches start from, as `Output("solve").network` reads a field today.
It reads no other output from before the branches, so the rule is the same as the rule of a
loop body (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_scopes.py`). A study that needs
two earlier outputs joins them in one step before the branches.

## What waits

| Part | Waits for |
| --- | --- |
| A loop inside each branch, and field reads on `BranchInput()` | milestone 3 (#1437), which owns `add_branches`, `BranchBody`, `BranchInput`, `BranchValue` and `run_branches` |
| The node kinds in the JSON form, the graph view and the editor | milestones 1b (#1458), 4 (#1438) and 8 (#1442) |
| The whole proving workflow, its notebook, its save through the HTTP API and its run in the service | milestones 3 (#1437), 4 (#1438) and 5 (#1439) |

No database revision and no new `APPLICATION_VERSION`.
