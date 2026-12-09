# Add custom constraints and custom loop tests to a workflow (milestone 1c of #817)

Owner: @thomaschristopherking

This epic is milestone 1c of the super epic #817.

- The build order is 1, 1b, 1c, 4, 5, 8, 2, 3, 6, 7, 9. The numbers of the milestones are names, not the order.
- The epic before it in the build order: #1458 (milestone 1b).
- The epic after it in the build order: #1438 (milestone 4).
- All the epics, in build order: 1 #956, 1b #1458, 1c (this epic), 4 #1438, 5 #1439, 8 #1442, 2 #1436, 3 #1437, 6 #1440, 7 #1441, 9 #1443.

This epic holds the design. It is the source of the design until the first sub-issue's PR
commits it to `docs/specs/2026-11-09-workflow-expressions-design.md`; after that the spec
is, and this body links to it.

The owner answered every decision on 2026-11-09. Approval is the owner's `epic:approved`
label.

## Milestone 1c, from the owner's request of 2026-11-04

The owner asked on 2026-11-04: "do any of these epics have custom constraints, for example
custom constraints on loop termination? If not, we need to add that in." This section is in
the style of #817, so that it can go into #817. Milestone 1c builds after milestones 1 and
1b, and before milestone 4.

**Capabilities:**

- A **calculate** step works out one number from a solved network with an expression in
  the language of #1197, for example `sum(Generator[carrier="wind"].p_nom)`. Later steps,
  conditions and loop tests read the number.
- A loop test can compare a pass with the pass before it, for example "stop when the
  objective changes by less than 0.1%". In pass 1 there is no pass before, so such a test
  does not hold.
- A loop test can read the pass number, so a loop can run a fixed number of passes and
  succeed.
- Steps: **add**, **change** and **remove** a custom constraint of a network. A change can
  set, add to or scale the number on the right side of a constraint, from a variable or a
  step output.
- A solve in a workflow applies the network's custom constraints, as a network run does.
- An expression with a syntax error, or one that does not give one number, fails when its
  step joins the workflow, before any solve.

**Proving workflow:** one bus, 24 hours, a flat load of 100 MW, a gas generator of 150 MW
at 60 EUR/MWh, and wind that the solve can build. The wind profile is above zero in each
hour.

1. Load the network, and add the custom constraint `gas-cap`:
   `sum(Generator[carrier="gas"].p) <= 1800`.
2. In a loop, with a pass limit (a variable, 10):
   - solve;
   - calculate the built wind capacity, `sum(Generator[carrier="wind"].p_nom)`;
   - stop when the wind capacity changes by less than 1% from the pass before (a variable,
     0.01);
   - scale the bound of `gas-cap` by a factor (a variable, 0.5).
3. Calculate the gas share of the load,
   `sum(Generator[carrier="gas"].p) / sum(Load.p_set)`. If it is below 5%, save the network
   as a new version. If not, remove `gas-cap`, and save the network as a new version.

**Done when:**

- Each pass shows its bound of `gas-cap`: 1800, 900, 450 and so on. The objective and the
  wind capacity of each pass are equal to the same loop in plain PyPSA.
- The loop stops at the same pass as the plain PyPSA loop. Pass 1 does not stop, because it
  has no pass before it.
- With a tolerance of 0, the loop ends as "completed, not converged" at its pass limit, and
  keeps its last pass.
- A solve in the workflow applies `gas-cap`. Without the add step, the first pass is equal
  to plain PyPSA with no cap.
- The condition takes the path that plain PyPSA gives. When it takes the other path, the
  saved version has no `gas-cap`.
- An expression with a syntax error fails when its step joins the workflow, and no solve
  runs.

## Goal and scope

A modeller writes a custom test and a custom constraint into a workflow, in the expression
language of #1197. These words have one meaning in this epic:

- **A custom constraint** is a named linear constraint that a network holds, for example
  `sum(Generator[carrier="gas"].p) <= 1800`. A solve adds it to the model. It is a
  `CustomConstraint` with a name, an expression and a description
  (`backend/libs/tz_ps_models/src/tz_ps_models/constraints.py:15-19`).
- **An expression** is a text in the language of #1197. In this epic it is in the
  "derived value" mode: a formula over a solved network.
- **The bound** of a constraint is the number alone on one side, for example `1800`.
- **A loop test** is the condition of `set_finished_when` (#956 decision 23).
- **A network variable** is a workflow variable that names a stored network. It always
  names its framework, for example `pypsa` (decision 9).
- **No value** is what `Previous(ref)` holds in pass 1 (decision 6b).

In scope:

- network variables with a framework: `add_network_variable`, and `add_variable` refuses
  `NetworkRef` (decision 9);
- a built-in `calculate` step: one number from an expression over a solved network, checked
  in full at `add_step`;
- measures in a workflow solve (decision 5);
- loop tests that read the pass number, `Previous(ref)`, and the arithmetic `-`, `/` and
  `abs` in a condition;
- built-in steps that add, change and remove a custom constraint;
- a test that a solve in a workflow applies the network's custom constraints;
- the forms of the new references and variables in the generated code, the parser, the JSON
  form of milestone 1b, and the run page of milestone 1b;
- the proving workflow, its notebook in `docs/examples/workflow/`, and its test against plain
  PyPSA.

Each page, link and control that this epic adds to the frontend is a beta feature. It
shows only while beta mode is on (the milestone 1b epic, decisions 15 to 20).

Out of scope, and the milestone that adds it:

- the JSON form in the write direction, and saves through the HTTP API: milestone 4. It adds
  the references and variables of this milestone;
- runs in the service: milestone 5. Milestone 1c builds before it, so its proving workflow
  runs from a notebook only;
- the editor: milestone 8. It adds the steps, references and variables of this milestone;
- an expression that gives a series or a value for each component, and an hourly series as a
  step output: milestone 6. This milestone takes one number only (decision 3);
- the supply steps of the hourly supply study: milestone 6;
- damping in a loop: "Later" in #817;
- arithmetic in a condition other than `-`, `/` and `abs` (decision 6c);
- a step that makes a network from no network, such as a file import. The rule for its
  framework is in decision 9, and no such step exists yet;
- the check over the version in `Project.calculate_derived_values`. Decision 4c puts the
  editor's check in `Network.calculate_derived_value`, which the `calculate` step and a
  notebook call reach. An expression passed to `Project.calculate_derived_values` in
  `derived_values=` is still calculated with no such check, so it gives `0` for a Calliope
  input held for each label. That path serves the derived value editor, which makes the
  same check itself before it asks for a number, and a save refuses such a derived value,
  so no saved network reaches it. Work it with the HTTP layer that first needs it.

## Sample code

### The proving workflow in the fluent API

```python
from tz_ps_workflow import (
    Branch,
    LoopBody,
    LoopInput,
    Output,
    Previous,               # this milestone, decision 6
    Var,
    Workflow,
)
from tz_ps_workflow.steps import (
    Scale,
    add_constraint,     # this milestone
    calculate,          # this milestone
    load,
    remove_constraint,  # this milestone
    save,
    solve,
    update_constraint,  # this milestone
)

WIND_MW = 'sum(Generator[carrier="wind"].p_nom)'
GAS_SHARE = 'sum(Generator[carrier="gas"].p) / sum(Load.p_set)'
wind_change = abs(Output("wind-mw") - Previous(Output("wind-mw"))) / Previous(Output("wind-mw"))

wf = (
    Workflow("cut-gas")
    .add_network_variable("base", framework="pypsa")     # this milestone, decision 9
    .add_variable("cut", float, default=0.5)
    .add_variable("tolerance", float, default=0.01)
    .add_variable("max_passes", int, default=10)
    .add_variable("share_limit", float, default=0.05)
    .add_step("load", load, Var("base"))
    .add_step(
        "add-cap",
        add_constraint,
        name="gas-cap",
        expression='sum(Generator[carrier="gas"].p) <= 1800',
    )
    .add_loop_until(
        "cut-loop",
        max_passes=Var("max_passes"),
        body=(
            LoopBody()
            .add_step("solve", solve)
            .add_step("wind-mw", calculate, Output("solve").network, expression=WIND_MW)
            .set_finished_when(wind_change < Var("tolerance"), value=Output("solve").network)
            .add_step("lower", update_constraint, LoopInput(), name="gas-cap", bound=Scale(Var("cut")))
        ),
    )
    .add_step("gas-share", calculate, Output("cut-loop"), expression=GAS_SHARE)
    .add_condition(
        "if-clean",
        Output("gas-share") < Var("share_limit"),
        then=Branch().add_step("save", save, Output("cut-loop"), as_new_version_of=Var("base")),
        otherwise=(
            Branch()
            .add_step("uncap", remove_constraint, Output("cut-loop"), name="gas-cap")
            .add_step("save-uncapped", save, as_new_version_of=Var("base"))
        ),
    )
    .write("cut_gas.py")
)
```

Each pass solves the network that it starts from, and calculates the built wind capacity.
The loop stops after the first pass whose wind capacity is within 1% of the pass before, and
gives that solved network. Otherwise `lower` halves the bound of `gas-cap` in the unsolved
network, and that network starts the next pass.

The builder knows that `base` is a PyPSA network. A step that takes a network and gives a
network keeps its framework, so `add_step` checks `WIND_MW` and `GAS_SHARE` in full against
PyPSA, before any run.

### The module that the fluent API generates

```python
# cut_gas.py, generated by tz_ps_workflow
from typing import Annotated

from tz_ps_conductor import Network
from tz_ps_models import NetworkRef
from tz_ps_workflow import Finished, LoopPass, NextPass, OfFramework, loop_until
from tz_ps_workflow.steps import (
    Scale,
    add_constraint,
    calculate,
    load,
    remove_constraint,
    save,
    solve,
    update_constraint,
)


def cut_gas(
    base: Annotated[NetworkRef, OfFramework("pypsa")],
    cut: float = 0.5,
    tolerance: float = 0.01,
    max_passes: int = 10,
    share_limit: float = 0.05,
) -> None:
    load_output = load(base, id="load")
    add_cap_output = add_constraint(
        load_output,
        name="gas-cap",
        expression='sum(Generator[carrier="gas"].p) <= 1800',
        id="add-cap",
    )
    cut_loop_output = loop_until(
        cut_loop_pass,
        start=add_cap_output,
        max_passes=max_passes,
        id="cut-loop",
        cut=cut,
        tolerance=tolerance,
    )
    gas_share_output = calculate(
        cut_loop_output,
        expression='sum(Generator[carrier="gas"].p) / sum(Load.p_set)',
        id="gas-share",
    )
    if gas_share_output < share_limit:
        save(cut_loop_output, as_new_version_of=base, id="save")
    else:
        uncap_output = remove_constraint(cut_loop_output, name="gas-cap", id="uncap")
        save(uncap_output, as_new_version_of=base, id="save-uncapped")


def cut_loop_pass(
    loop_input: Network, current_pass: LoopPass, cut: float, tolerance: float
) -> Finished[Network] | NextPass[Network]:
    solve_output = solve(loop_input, id="solve")
    wind_mw_output = calculate(
        solve_output.network,
        expression='sum(Generator[carrier="wind"].p_nom)',
        id="wind-mw",
    )
    previous_wind_mw = current_pass.previous("wind-mw")
    if abs(wind_mw_output - previous_wind_mw) / previous_wind_mw < tolerance:
        return Finished(solve_output.network)
    lower_output = update_constraint(loop_input, name="gas-cap", bound=Scale(cut), id="lower")
    return NextPass(lower_output)
```

A pass function gets `current_pass` only when its body reads `PassNumber()` or
`Previous(...)`, so the code of milestone 1 does not change.

`current_pass.previous("wind-mw")` gives the recorded output of `wind-mw` in the pass
before. In pass 1 it gives no value (decision 6b). Arithmetic on no value gives no value,
and a comparison with no value gives "unknown". A test holds only when it is true, so pass 1
does not stop. Python's `not`, `and` and `or` cannot give a third value. So in a test that
reads `Previous(...)`, the generator writes `Not`, `All` and `Any` as calls of three-valued
functions (decision 6e). A division by zero in a condition fails the run with an error that
names the test (decision 6d).

`All` and `Any` take each condition as a `lambda`, and stop at the first condition that
decides the test, as `and` and `or` do. So a guard can keep a division from running:

```python
    previous_wind_mw = current_pass.previous("wind-mw")
    if All(
        lambda: previous_wind_mw != 0.0,
        lambda: abs(wind_mw_output - previous_wind_mw) / previous_wind_mw < tolerance,
    ):
        return Finished(solve_output.network)
```

### A loop of a fixed number of passes

```python
LoopBody()
    .add_step("solve", solve)
    .set_finished_when(PassNumber() >= Var("passes"), value=Output("solve").network)
    .add_step("next", update_constraint, LoopInput(), name="gas-cap", bound=Add(-100.0))
```

```python
    if current_pass.number >= passes:
        return Finished(solve_output.network)
```

### Errors at `add_step`

```python
.add_variable("base", NetworkRef)
# the variable 'base' names a network; add it with add_network_variable

.add_step("load", load, NetworkRef(project="Demo", name="one-bus", version_id="v3"))
# the step 'load' reads its network from a network variable; add one with add_network_variable

.add_step("x", calculate, Output("solve").network, expression='sum(Generator.p_nom')
# a syntax error at position 20

.add_step("x", calculate, Output("solve").network, expression='Generator["gas"].p')
# 'Generator["gas"].p' gives one value for each hour on pypsa, not one number

.add_step("x", calculate, Output("solve").network, expression='sum(Generator.p_nmo)')
# pypsa's Generator has no attribute 'p_nmo'
```

A network variable can hold a fixed version as its default:

```python
.add_network_variable(
    "base", framework="pypsa", default=NetworkRef(project="Demo", name="one-bus", version_id="v3")
)
```

When a run starts, it pins each network variable to a version, and refuses a network of
another framework:

```
the variable 'base' must be a pypsa network; 'one-bus' is calliope
```

### The JSON form

Milestone 1b reads stored code into the JSON form, and milestone 4 writes it back. The new
forms follow the `$` markers of the milestone 1b epic, decision 3. An expression is a plain
string.

```json
{"variables": [{"name": "base", "type": "NetworkRef", "framework": "pypsa"}]}

{"kind": "finished_when",
 "condition": {"$compare": {
   "left": {"$divide": [
     {"$abs": {"$subtract": [{"$output": "wind-mw"}, {"$previous": {"$output": "wind-mw"}}]}},
     {"$previous": {"$output": "wind-mw"}}]},
   "operator": "<", "right": {"$var": "tolerance"}}},
 "value": {"$output": "solve", "attributes": ["network"]}}

{"kind": "step", "id": "lower", "step": "workflow.update_constraint",
 "input": {"$loop_input": {}},
 "keywords": {"name": "gas-cap", "bound": {"$scale": {"$var": "cut"}}}}
```

`PassNumber()` is `{"$pass_number": {}}`.

### The notebook

```python
from tz_ps_conductor import Project

run = wf.run(base=Project.get("Demo").get_network("one-bus-wind"))
await run
for status in run.list_step_statuses():
    print(status.step_key, status.status)      # for example "cut-loop/3/wind-mw succeeded"
print(run.get_step_output("cut-loop/3/wind-mw"))   # the built wind capacity of pass 3, in MW
print(run.get_step_output("gas-share"))
```

## Why this is not trivial

- **A solve in a workflow carries the network's custom constraints, but no test shows it.**
  The constraints are a field of the network model. `Network.write_handover` writes the
  whole model into the input handover (`backend/src/tz_ps_conductor/network.py:1198`), and
  `solve_into_handover` calls it before it submits the run (`network.py:1177`). The PyPSA
  solver compiles `read.model.constraints`
  (`backend/libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/solve.py:55`), and adds them in
  `extra_functionality` (`solve.py:196`). No test in `libs/tz_ps_workflow/tests`,
  `libs/tz_ps_runner/tests` or `tests/features` solves a workflow network with a constraint.
- **A change of the constraints removes the results.** The setter of `Network.constraints`
  clears the results when the list changes (`backend/src/tz_ps_conductor/network.py:496-503`).
  So the loop must give the solved network from its loop test, before a step changes a
  constraint.
- **The builder does not know a network's framework today.** `NetworkRef` holds a project, a
  name and a version only (`backend/libs/tz_ps_models/src/tz_ps_models/run.py:23-28`). The
  #1197 shape check needs the framework, because only the framework says if an attribute has
  a value for each hour (`build_derived_shape`,
  `backend/libs/tz_ps_expressions/src/tz_ps_expressions/_checks.py:95`). Frameworks are
  plugins that the server finds at start-up (`backend/src/tz_ps_conductor/dependencies.py:175`),
  so the core packages must not list them. Today every `NetworkRef` variable in tests,
  notebooks and the frontend is plain: about 119 places in 28 files.
- **A loop body cannot read the pass before.** A loop body reads only its own steps,
  `LoopInput()` and the variables (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_scopes.py:21`).
  The pass function gets one value from the pass before, and `loop_until` does not give it
  the pass number (`_loop_until.py:49-57`).
- **A condition does no arithmetic.** A comparison holds a left side, an operator and a right
  side (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_comparisons.py:44-56`), and the
  generator writes it as one Python operator (`_condition_code.py:12-21`).
- **"No value" is not NaN.** `NaN < x` is false, but `NaN != x` is true, so a test with `!=`
  stops in pass 1. And Python's `not`, `and` and `or` cannot give a third value. So the
  generated code for a test that reads `Previous(...)` needs its own type and functions.
- **The evaluator reads a stored version.** `calculate_derived_value(expression, source,
  framework)` reads through the `ValueSource` protocol
  (`backend/libs/tz_ps_expressions/src/tz_ps_expressions/evaluation.py:94-131`). Its only
  source is `VersionValues`
  (`backend/libs/tz_ps_expressions/src/tz_ps_expressions/version_values.py`), which
  `Project` builds from a stored version (`backend/src/tz_ps_conductor/project.py:495-509`).
  A workflow solve writes a handover and no version (#956 decision 9). `VersionValues` takes
  its series and run values through two reader functions, so a source over a `Network` in
  memory can give it readers of its own.
- **A workflow solve keeps no run values.** `HandoverKeys.run_values` exists and is optional
  (`backend/libs/tz_ps_models/src/tz_ps_models/run.py:39`). A run's output handover sets it
  (`backend/libs/tz_ps_runner/src/tz_ps_runner/handover.py:63-68`), but a workflow solve's
  target does not (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_step_objects.py:19-22`).
  So a measure such as `supply()` has nothing to read in a workflow until decision 5 is
  built.
- **`APPLICATION_VERSION` has rules.** It is `"13"` on `main`
  (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/runtime.py:71`). A change of a
  type that a durable step records needs the next version (`backend/CLAUDE.md:495-507`).
- **#1197 is merged.** The evaluator, the measures, `objective()` and the run-values file are
  on `main`, so no sub-issue waits for #1197. Milestone 1b (#1458) is not merged: its stack
  ends at #1540, and this epic builds on it (decision 10).

## Decisions

The owner answered each decision on 2026-11-09. The answers are recorded in
https://github.com/transition-zero/tz-ps-composer/issues/1459#issuecomment-6750036814.

### 1. What a step that calculates a number is: **Decided**

#817 milestone 6 asks for "a **measure** step [that] calculates a number that later steps
and loop tests read". A step can already return a plain value (#956 decision 26), and a
condition compares a reference with a number (#956 decision 22).

- **Option A: a built-in step `calculate(net, expression)` that answers a `float`.** It is a
  RECORD step, so a run from a step finds its value, and the pass before can be read
  (decision 6). The expression is a plain string. A modeller in the browser can use it.
- **Option B: an expression reference inside a condition.** The value has no step, no
  status and no record, so a modeller cannot see it, and decision 6 cannot read it in the
  pass before.
- **Option C: a convention only.** A step of a library returns a number. A modeller in the
  browser cannot calculate anything.

**Recommendation:** A.

**Decided:** A, by @thomaschristopherking.

### 2. The word for a step that calculates a number: **Decided**

#817 says "measure step". #1197 uses "measure" for a stored result function, such as
`supply()`. The verb table has `calculate_` for "work a number out by arithmetic"
(`backend/CLAUDE.md:913`).

- **Option A: "measure" for both.** One word has two meanings, and the verb table needs a
  `measure_` row.
- **Option B: "measure" for #1197 only.** The step is `calculate`, registered as
  `workflow.calculate`, with the label and the group "Calculate". The spec says that #817's
  "measure step" is a calculate step.
- **Option C: add `measure_` as a domain verb.**

**Recommendation:** B.

**Decided:** B, by @thomaschristopherking.

### 3. What shape an expression in a workflow can have: **Decided**

The evaluator gives `Cells`: a row for each component, or one row, and a column for each
hour, or one column (`evaluation.py:59-71`). `sum` with no `over=` gives one number
(`_checks.py:217-221`). A gap is a cell that holds no value, for example after a division
by zero.

- **Option A: one number only.** `add_step` refuses any other shape with a typed error. A
  gap fails the step with a typed error that names the expression. The step answers `float`.
- **Option B: any shape.** This needs the series type of milestone 6 now.
- **Option C: one number, and a gap is `None`.** Each comparison then needs a rule for
  `None`, and a division by zero can hide.

**Recommendation:** A.

**Decided:** A, by @thomaschristopherking.

### 4. How the `calculate` step reads a solved network: **Decided**

- **Option A: a `ValueSource` over a `Network` in memory.**
  `Network.calculate_derived_value(expression)` is its public call. It reads no warehouse.
- **Option B: save the solved network as a hidden version.** Each pass then writes a
  version, which #956 decision 9 chose against.
- **Option C: evaluate in the worker, at solve time.** A `calculate` on a network that a
  step changed after the solve is then not possible.

**Recommendation:** A.

**Decided:** A, by @thomaschristopherking.

### 4b. What `calculate` reads on a network with no successful solve: **Decided**

Every edit of a network clears its results and sets its status to `not_run`. So a rule
that reads nothing but a solved network stops a `calculate` after `update_constraint` or
`update_component`, which is the limit decision 4 rejected option C for.

- **Option A: inputs on any status.** An expression of input attributes alone is
  calculated whatever the status. An expression that reads a measure, the objective, or an
  attribute the solve sets is refused with `NetworkNotSolvedError`. A capacity such as
  `Generator.p_nom` is a variable, which after a solve reads the capacity the solve chose,
  so it counts as a result.
- **Option B: a successful solve only.** Simpler, but it brings back the limit above.

**Recommendation:** A.

**Decided:** A, by @thomaschristopherking.

### 4c. Which check a `calculate` and a notebook call make: **Open**

Decision 1 says the step gives the number that `Project.calculate_derived_values` gives.
The editor's check, `list_derived_value_problems`, reads the framework's lookup built with
the network, and refuses three things that the calculation alone does not:

- a Calliope input held for each label, such as `Tech.cost_flow_cap[costs=monetary]`, which
  the evaluator reads as its registry default `0` and not as the value the network holds;
- an input with no default that a matched component leaves unset, such as a PyPSA
  `Generator.ramp_limit_up` that one generator holds and another does not;
- a filter on an attribute that holds a value per timestep, such as
  `Generator[p_max_pu > 0.5]`. `add_step` already refuses this one, because the check with
  no network decides it.

- **Option A: the same check as the editor, in `Network.calculate_derived_value`.** The
  step, a notebook call and the editor refuse the same expression. The method no longer
  equals `Project.calculate_derived_values` for these three: that call gives cells where
  this one refuses.
- **Option B: the check in the step alone.** A notebook call to
  `Network.calculate_derived_value` still reads a label-held input as `0`.
- **Option C: refuse the label-held input alone.** `ExpressionProblem` carries no kind, so
  this needs a new field on a type that every framework's check fills.

**Recommendation:** A. A number that the editor refuses to show is not a number a step may
record.

**Decided:** not yet. The branch implements A.

Option A leaves `Project.calculate_derived_values` alone. An expression passed to it in
`derived_values=` is still calculated with no check over the version, so it gives `0` for a
label-held input. A derived value that a network holds cannot reach that path, because the
save refuses it. The "Out of scope" list above records it.

### 5. Whether an expression in a workflow can read a measure: **Decided**

- **Option A: carry the run values.** A workflow solve's target sets
  `HandoverKeys.run_values`, the worker writes the run values there, and the source of
  decision 4 reads them. The field exists on `main`, so the rule of `APPLICATION_VERSION`
  decides if a bump is necessary.
- **Option B: refuse a measure in a workflow expression.**
- **Option C: compute the measure in the `calculate` step.** The engine then depends on
  PyPSA, and the measure code exists twice.

**Recommendation:** A.

**Decided:** A, by @thomaschristopherking.

### 6. How a loop test compares a pass with the pass before it: **Decided**

- **Option A: two new references, `Difference(ref)` and `RelativeDifference(ref)`.**
- **Option B: a reference to the pass before, `Previous(ref)`, and arithmetic in
  conditions.**
- **Option C: `Previous(ref)`, and a built-in step for the difference.**

**Recommendation:** A.

**Decided:** B, by @thomaschristopherking. The test reads:

```python
abs(Output("wind-mw") - Previous(Output("wind-mw"))) / Previous(Output("wind-mw")) < Var("tolerance")
```

`Previous(ref)` is valid only in a loop body. `ref` must be the output of a RECORD step in
the loop body, or a field of one, so that the engine can read the pass before from its
record after a restart.

### 6b. What `Previous(ref)` gives in pass 1: **Decided**

- **Option A: no value.** Arithmetic on no value gives no value, and a comparison with it
  does not hold. It is a type of its own, not NaN, because `NaN != x` is true.
- **Option B: an error.** The modeller must guard the test with `PassNumber() > 1`.
- **Option C: a default that the modeller gives.**

**Recommendation:** A.

**Decided:** A, by @thomaschristopherking.

### 6c. The arithmetic in a condition: **Decided**

- **Option A: `-`, `/` and `abs`.** What a relative change needs.
- **Option B: `+`, `-`, `*`, `/` and `abs`.**
- **Option C: B, and `min` and `max`.**

**Decided:** A, by @thomaschristopherking. Each operator is in the builder, the generator,
the parser, the JSON form and the run page.

### 6d. A division by zero in a condition: **Decided**

- **Option A: the run fails with an error that names the test.** The same rule as a gap in
  decision 3.
- **Option B: no value, so the comparison does not hold.** The loop then runs to its limit
  with no sign of the fault.

**Decided:** A, by @thomaschristopherking.

### 6e. `Not`, `All` and `Any` over no value: **Decided**

A comparison with no value is plain false in a two-valued rule, so `Not(change < tol)` is
true in pass 1, and the loop stops.

- **Option A: three values, as SQL `NULL`.** A comparison with no value is unknown.
  `Not(unknown)` is unknown. `All(false, unknown)` is false, and `Any(true, unknown)` is
  true. A test holds only when it is true.
- **Option B: two values.** `Not` of a test that reads `Previous` holds in pass 1.
- **Option C: refuse `Not` over a test that reads `Previous`.**

**Decided:** A, by @thomaschristopherking.

### 7. How a loop test reads the pass number: **Decided**

- **Option A: a new reference `PassNumber()`.** The generator writes `current_pass.number`.
- **Option B: a new loop, `add_loop(id, passes=..., body=...)`, with no loop test.**
- **Option C: the loop over a list of milestone 2.**

**Recommendation:** A.

**Decided:** A, by @thomaschristopherking.

### 8. How a step changes the number in a constraint: **Decided**

- **Option A: `update_constraint(net, name, bound=Set(v) | Add(v) | Scale(v))`.** The step
  parses the text, changes the number alone on one side, and writes the text again with the
  rest as the modeller wrote it. It refuses a constraint with no side that is one number,
  with a typed error. `Set`, `Add` and `Scale` are the values of the `change` step
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/steps.py:45-62`).
- **Option B: a template with named slots.**
- **Option C: replace the whole text.**

`add_constraint(net, name, expression, description="")` raises for a name that the network
holds, as the `add_` row of the verb table says (`backend/CLAUDE.md:917`).
`remove_constraint(net, name)` raises a typed error for a name that the network does not
hold.

**Recommendation:** A.

**Decided:** A, by @thomaschristopherking.

### 9. How the builder knows the framework of an expression: **Decided**

An expression is wrong in one of three ways: its syntax, its shape, or a name in it. Only
the syntax can be checked from the text alone. The shape and the attribute names need the
framework (`_checks.py:95`), and `add_step` does not know it today.

- **Option A: the syntax and a part of the shape at `add_step`, and the rest when the step
  runs.** An error that needs the framework shows after the steps before it, often after a
  solve.
- **Option B: A, and a full check at the start of the run.**
- **Option C: the syntax only at `add_step`.**
- **Option D (the owner's): every network has a known framework.** `add_variable` refuses
  `NetworkRef`. `add_network_variable(name, framework=...)` makes each network variable,
  and its framework is mandatory. A step that takes a network and gives a network keeps its
  framework, and a loop keeps the framework of its start. A step that makes a network from
  no network must declare its framework, or `add_step` refuses it. So `add_step` checks each
  expression in full: the syntax, the shape and the attribute names. When a run pins a
  network variable, it refuses a network of another framework.

**Decided:** D, by @thomaschristopherking.

No type checker can check the framework's name, because the frameworks come from plug-ins
that register at run time. So `add_network_variable` refuses a name that the process does
not register, with `UnknownFrameworkError`, and the message lists the registered names. The
parser gives the same refusal at the line of the variable. The variable keeps the author's
spelling, so the generated module gives the same text back.

### 9b. How the generated module writes a network variable: **Decided**

- **Option A: `Annotated[NetworkRef, OfFramework("pypsa")]`.** The framework is in the
  parameter's type, in one place. `OfFramework` holds a string, so the core lists no
  framework.
- **Option B: a decorator, `@network_frameworks(base="pypsa")`.** The name is in two places,
  and the parser must check that they agree.
- **Option C: a type alias for each framework, such as `PyPSANetwork`.** `tz_ps_workflow`
  must then list every framework plugin.

**Recommendation:** A.

**Decided:** A, by @thomaschristopherking.

### 9c. A `NetworkRef` written inline into a step: **Decided**

- **Option A: refuse it.** `load` takes a network variable only. A fixed version is the
  default of a network variable.
- **Option B: a `framework` field on `NetworkRef`.** A core type then changes for the HTTP
  API and the run store.

**Recommendation:** A.

**Decided:** A, by @thomaschristopherking.

### 10. What the build waits for: **Decided**

#1197 is merged, so nothing waits for it. The JSON form and the run page are in the
milestone 1b stack, which is not merged.

- **Option A: two stacks.** The sub-issues that touch the JSON form go on top of milestone 1b.
- **Option B: one stack on top of milestone 1b.** Each sub-issue carries its own JSON form
  and run page work. Nothing merges before milestone 1b merges.
- **Option C: one stack from `main`, and one last sub-issue for the JSON form and the run
  page, after milestone 1b merges.**

**Recommendation:** C.

**Decided:** B, by @thomaschristopherking. Sub-issue 1 takes the top of the milestone 1b
stack, #1540 (`issue-1503-browser-journey`), as its parent.

## Changes by package

- `backend/libs/tz_ps_workflow`:
  - `add_network_variable`, and `add_variable` refuses `NetworkRef`;
  - `OfFramework`, and the framework of each network through the graph;
  - the run-start check of a network variable's framework;
  - the steps `calculate`, `add_constraint`, `update_constraint` and `remove_constraint`;
  - the references `PassNumber` and `Previous`, and `-`, `/` and `abs` in a condition;
  - `LoopPass`, the "no value" type, the three-valued `Not`, `All` and `Any`, and
    `current_pass` in `loop_until`;
  - each new form in the generator, the parser, and the JSON form that milestone 1b reads;
  - typed errors for an expression that does not give one number, a gap, a division by
    zero in a condition, and a network of an unknown framework.
  - a dependency on `tz-ps-expressions`.
- `backend/src/tz_ps_conductor`: the `ValueSource` over a `Network` in memory, and
  `Network.calculate_derived_value` (decision 4).
- `backend/libs/tz_ps_runner` and `backend/libs/tz_ps_datawarehouse`: the run values of a
  workflow solve in its target, and the handover read that keeps them with the network
  (decision 5).
- `backend/libs/tz_ps_durable_runner`: the next `APPLICATION_VERSION`, if the rule in
  `backend/CLAUDE.md:495-507` asks for it.
- `frontend`: the run page of milestone 1b shows the framework of a network variable, and a
  test that reads `PassNumber()`, `Previous(...)`, `-`, `/` or `abs`, as text.
- Every workflow, test and notebook with a plain `NetworkRef` variable moves to
  `add_network_variable`.
- `docs/examples/workflow/`: the proving workflow's notebook.
- `backend/tests/features`: scenarios for a solve with a constraint, the constraint steps,
  network variables, the `calculate` step, and loop tests that read the pass number and the
  pass before.

One database revision for each run store: SQLite revision 0025 and PostgreSQL revision
0019. Each adds two nullable columns to the `runs` table, `target_run_values_key` and
`input_run_values_key`. The run store keeps each key of a run's handovers in a column of
its own. Without the target column, the store drops `HandoverKeys.run_values`, so the
worker writes no run values (decision 5). A replay of a workflow solve's idempotency key
also raises `IdempotencyConflictError`. The input column keeps the same key of an input,
which `Network.solve_into_handover` takes from its caller.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Each pass's bound, objective and wind capacity equal the plain PyPSA loop | the notebook, run in CI by `backend/tests/test_examples_notebooks.py` |
| The loop stops at the same pass as plain PyPSA, and pass 1 does not stop | the same notebook; BDD: loop tests |
| With a tolerance of 0, the loop ends "completed, not converged" with its last pass | BDD: loop tests |
| A solve in a workflow applies the network's custom constraints | BDD: a workflow solve of a network with a constraint, against the same network solved by `Network.solve` |
| Without the add step, the first pass equals plain PyPSA with no cap | the notebook |
| The condition takes the path of plain PyPSA, and the other path saves a version with no `gas-cap` | the notebook; BDD: constraint steps |
| `add_variable` refuses `NetworkRef`, and `add_network_variable` refuses a missing framework | builder tests |
| `add_network_variable` and the parser refuse a framework that the process does not register | builder and parser tests |
| `load` refuses a `NetworkRef` written inline | builder tests |
| A run refuses a network of another framework for a network variable, before any step | engine test |
| An expression with a syntax error, a shape other than one number, or an unknown attribute fails at `add_step`, and no solve runs | builder tests |
| A gap fails the `calculate` step with a typed error that names the expression | engine test |
| `add_constraint` refuses a held name, `remove_constraint` refuses a missing name, and `update_constraint` refuses a constraint with no side that is one number | step tests |
| `Scale(Var("cut"))` on a bound of 1800 gives `... <= 900`, and keeps the rest as written | step tests |
| In pass 1, a test that reads `Previous(...)` does not hold, also inside `Not`, `All` and `Any`, and also with `!=` | engine tests |
| A division by zero in a condition fails the run with an error that names the test | engine test |
| `Previous(...)` reads the pass before from its record after a restart | durable test, killed in pass 3 |
| A loop with `PassNumber() >= Var("passes")` runs that many passes, and ends "succeeded" | BDD: loop tests |
| Generated code with each new form parses back, and generates the same file | round-trip tests |
| The JSON form of milestone 1b reads each new form | JSON form tests |
| The run page of milestone 1b shows a network variable's framework, and a test with `Previous(...)`, `-`, `/`, `abs` and `PassNumber()`, as text | Vitest component tests of the run graph |
| `calculate` on a network in memory equals `Project.calculate_derived_values` on the same network saved | `tz_ps_conductor` test |
| `calculate` reads a measure after a workflow solve | engine test |
| With beta mode off, the frontend shows none of the pages, links and controls of this epic | Vitest tests of each beta gate |
