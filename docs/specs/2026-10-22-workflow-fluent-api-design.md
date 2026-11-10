# Build and run a workflow in Python with a fluent API (milestone 1 of #817)

Owner: @thomaschristopherking

This epic holds the design of milestone 1 of #817. It is the source of the design until the
first sub-issue's PR commits it to `docs/specs/<YYYY-MM-DD>-workflow-fluent-api-design.md`;
after that the spec is, and this body links to it.

The owner decided decisions 1 to 18 on 2026-10-19, and decisions 19 to 30 on 2026-10-21 and
2026-10-22, in design sessions. Each sub-issue's body records the options of its own
decisions from the second session. The `hold` label keeps the nightly routine away from
this epic.

## Milestone 1, from #817

This text is a copy of milestone 1 in #817. If the two disagree, #817 is correct.

**Capabilities:**

- A modeller builds a workflow in Python, with a fluent API, as they build a network today
  (#280).
- They add steps, and connect each step to the outputs of earlier steps.
- The workflow declares its variables. The value of a variable is a network version or a
  simple value, such as a number or a year.
- Steps: **load** a network version, **check** a network and fail early, **change** a value,
  **solve**, and **save** as a new network or a new version.
- An infeasible solve is a result, not an error. The modeller chooses if the step fails or
  the workflow continues.
- A **condition** runs one path of steps and skips the other.
- A **loop until a test passes**, with a pass limit. At the limit, the loop ends as
  "completed, not converged" and keeps its last pass.
- The modeller runs the workflow from a Jupyter notebook, and reads the status and the
  output of each step and each pass.

**Proving workflow:** one bus, 24 hours, a load that peaks at 100 MW, and one gas generator
of 30 MW, so the first solve is infeasible.

1. Load the network, and check that it has a generator called `gas`.
2. In a loop:
   - solve;
   - if the solve is infeasible, raise the gas capacity by a step (a variable, 20 MW);
   - stop at the first feasible solve, or at the pass limit (a variable, 10).
3. Save the feasible network as a new version.

**Done when:**

- The passes show infeasible at 30, 50, 70 and 90 MW, then feasible at 110 MW.
- Each infeasible pass shows its reason, and keeps its diagnostic output. No later step
  changes its status.
- With a pass limit of 3, the loop ends as "completed, not converged", and keeps its last
  pass.
- A network with no `gas` generator fails at the check, before the first solve.
- The saved version has 110 MW of gas, and is equal to the same loop in plain PyPSA.

## Goal and scope

A modeller builds a workflow in a notebook with a fluent API. The API generates a Python
module, and that module is the source of truth for the workflow. The engine runs the module,
records the steps that need it, and continues a run after the process restarts. A modeller
can install a package of steps of their own, and use those steps in the fluent API in the
same way as the built-in steps.

In scope:

- the fluent API, the code generator and the parser that reads generated code back;
- the step decorator, the step registry and the built-in steps;
- runs in the notebook's process, with recovery after a restart;
- solves of handovers through the existing runner;
- the workflow run store, and the status of each step and each pass;
- the proving workflow of milestone 1.

Out of scope, and the milestone that adds it:

- `for_each`, and a run from a step or up to a step: milestone 2;
- branches in parallel: milestone 3;
- stored workflow versions, and the HTTP API: milestone 4;
- runs in the service, and "two runs of one workflow cannot run at the same time":
  milestone 5. Milestone 1 has no stored workflow identity, so it cannot check that rule;
- previews, and the deletion of step outputs: milestone 7;
- the editor in the frontend: milestone 8.
- a transformation language for the hosted GUI, raised in review on 2026-10-19: the grammar of
  #913 with assignment, for example `Generator[carrier="gas"].p_nom += 20`, used by a built-in
  `transform` step. A person in the browser cannot install a step library, and the HTTP API
  does not accept Python, so this is how such a person would change a network beyond what
  `update_component` can do. The built-in `update_component` step, with `Set`, `Add` and
  `Scale`, is the first
  form of it. Not needed until the GUI is hosted.
  (Note, 2026-11-08: the example uses the expression language's current spelling, with the
  filter in a selection before the attribute; it was written as
  `Generator.p_nom[carrier="gas"] += 20`, the spelling of the time.)
- two servers on one storage root: milestone 5. Decision 29 makes the take-over of work
  ready for it, but the run store and the DBOS database must first move to PostgreSQL, and
  the object store to S3 or GCS;
- a cancel that stops a solve in progress: no milestone yet. It needs `Runner.cancel`, a
  way to stop each solver and a new outcome;
- dates, times and Pydantic models as plain values, and a `DataFrame` as a step output: no
  milestone yet. Decisions 21 and 26 keep closed lists that a later change can extend.

## Sample code

### A workflow in the fluent API

Each call changes the workflow in place and returns it, so the calls chain (decision 21).
A step reads the output of the step before it, unless it names another input:
`Var("base")` is a variable, `Output("solve")` is the output of the step with that id, and
`LoopInput()` is the network that a pass starts from.

```python
from tz_ps_composer import Project
from tz_ps_models import NetworkRef
from tz_ps_workflow import LoopBody, LoopInput, Output, Var, Workflow
from tz_ps_workflow.steps import (
    Add,
    OnInfeasible,
    check_predicate,
    load,
    save,
    solve,
    update_component,
)

wf = (
    Workflow("raise-gas")
    .add_variable("base", NetworkRef)
    .add_variable("step_mw", float, default=20.0)
    .add_variable("max_passes", int, default=10)
    .add_step("load", load, Var("base"))
    .add_step("check-gas", check_predicate, has_component=("Generator", "gas"))
    .add_loop_until(
        "raise-loop",
        max_passes=Var("max_passes"),
        body=(
            LoopBody()
            .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
            .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
            .add_step(
                "raise", update_component, LoopInput(), "Generator", "gas", p_nom=Add(Var("step_mw"))
            )
        ),
    )
    .add_step("save", save, as_new_version_of=Var("base"))
    .write("raise_gas.py")
)

run = wf.run(base=Project.get("Demo").get_network("short-of-supply"), step_mw=20.0)
await run
print(run.get_status())
for status in run.list_step_statuses():
    print(status.step_key, status.status)       # for example "raise-loop/3/solve infeasible"
print(run.get_step_output("raise-loop/3/solve").detail)
```

*Superseded by #1492:* the check takes
`has_component=ComponentId(component_type="Generator", name="gas")`, not a tuple (decision 3 of
`docs/specs/2026-11-04-watch-a-workflow-run-design.md`).

*Superseded by #1494:* the run also names its project, `wf.run(project="Demo", ...)`
(decision 24 of `docs/specs/2026-11-04-watch-a-workflow-run-design.md`).

In a loop body, the output of the last step is the input of the next pass. When the
condition of `set_finished_when` holds, the loop stops, and its output is `value`. A loop
that reaches `max_passes` ends the run as `not_converged` by default (decision 23).

### The module that the fluent API generates

```python
# raise_gas.py, generated by tz_ps_workflow
from tz_ps_composer import Network
from tz_ps_models import NetworkRef
from tz_ps_workflow import Finished, NextPass, loop_until
from tz_ps_workflow.steps import (
    Add,
    OnInfeasible,
    check_predicate,
    load,
    save,
    solve,
    update_component,
)


def raise_gas(base: NetworkRef, step_mw: float = 20.0, max_passes: int = 10) -> None:
    load_output = load(base, id="load")
    check_gas_output = check_predicate(
        load_output,
        has_component=("Generator", "gas"),
        id="check-gas",
    )
    raise_loop_output = loop_until(
        raise_loop_pass,
        start=check_gas_output,
        max_passes=max_passes,
        id="raise-loop",
        step_mw=step_mw,
    )
    save(raise_loop_output, as_new_version_of=base, id="save")


def raise_loop_pass(loop_input: Network, step_mw: float) -> Finished[Network] | NextPass[Network]:
    solve_output = solve(loop_input, on_infeasible=OnInfeasible.CONTINUE, id="solve")
    if solve_output.is_feasible:
        return Finished(solve_output.network)
    raise_output = update_component(loop_input, "Generator", "gas", p_nom=Add(step_mw), id="raise")
    return NextPass(raise_output)
```

*Superseded by #1492:* the module writes
`has_component=ComponentId(component_type="Generator", name="gas")`, and imports `ComponentId`
(decision 3 of `docs/specs/2026-11-04-watch-a-workflow-run-design.md`).

A modeller opens it again with `Workflow.load_module("raise_gas.py")`, changes it through the
fluent API or by hand inside the grammar (decision 24), and writes it again.

### A step library of the modeller's own

```python
# my_cost_steps/steps.py, in a package that the modeller installs
from tz_ps_composer import Network
from tz_ps_pypsa.models import Generator
from tz_ps_workflow import Recovery, step


@step(
    name="costs.set_fuel_cost",
    version=1,
    recovery=Recovery.RECOMPUTE,
    label="Set fuel cost",
    group="Costs",
)
def set_fuel_cost(net: Network, carrier: str, cost_per_mwh: float) -> Network:
    """Set the marginal cost of every generator of one carrier."""
    for generator in net.list_components(Generator):
        if generator.carrier == carrier:
            net.update_component("Generator", generator.name, set={"marginal_cost": cost_per_mwh})
    return net
```

```toml
# my_cost_steps/pyproject.toml
[project.entry-points."tz_ps_workflow.steps"]
costs = "my_cost_steps.steps"
```

### That step in the fluent API

```python
from my_cost_steps.steps import set_fuel_cost

(
    Workflow("cheap-gas")
    .add_variable("base", NetworkRef)
    .add_step("load", load, Var("base"))
    .add_step("cheap-gas", set_fuel_cost, carrier="gas", cost_per_mwh=35.0)
    .add_step("solve", solve)
    .write("cheap_gas.py")
)
```

The fluent API generates this module. It imports the modeller's step from its package, and
calls it as it calls a built-in step:

```python
# cheap_gas.py, generated by tz_ps_workflow
from my_cost_steps.steps import set_fuel_cost
from tz_ps_models import NetworkRef
from tz_ps_workflow.steps import load, solve


def cheap_gas(base: NetworkRef) -> None:
    load_output = load(base, id="load")
    cheap_gas_output = set_fuel_cost(load_output, carrier="gas", cost_per_mwh=35.0, id="cheap-gas")
    solve(cheap_gas_output, id="solve")
```

Each `add_step` becomes one call, with its id as `id=`. Each `add_variable` becomes a
parameter of the entry function, with its default. A step output that a later step reads
gets the name `<id>_output` (decision 20). A step that names no input gets the output of
the step before it as its first argument.

The registry lists it with the built-in steps, so the HTTP API and the editor can find it in
later milestones:

```python
from tz_ps_workflow import list_steps

for description in list_steps():
    print(description.name, description.version, description.label, description.group)
# costs.set_fuel_cost 1 Set fuel cost Costs
# workflow.solve 1 Solve Model
# ...
```

### A condition

```python
(
    Workflow("price-check")
    .add_variable("base", NetworkRef)
    .add_variable("gas_price", float)
    .add_step("load", load, Var("base"))
    .add_condition(
        "if-expensive",
        Var("gas_price") > 50.0,
        then=Branch().add_step("cap-gas", set_fuel_cost, carrier="gas", cost_per_mwh=50.0),
        otherwise=Branch(),
    )
    .add_step("solve", solve)
)
```

```python
def price_check(base: NetworkRef, gas_price: float) -> None:
    load_output = load(base, id="load")
    if gas_price > 50.0:
        if_expensive_output = set_fuel_cost(
            load_output,
            carrier="gas",
            cost_per_mwh=50.0,
            id="cap-gas",
        )
    else:
        if_expensive_output = load_output
    solve(if_expensive_output, id="solve")
```

The condition's output is the output of the branch that ran. An empty branch passes on the
output of the step before the condition (decision 22).

The design session of 2026-10-21 and 2026-10-22 settled the names in these samples. `Var`
keeps its short name, as a listed exception to the naming rules (decision 25).

## Why this is not trivial

- **A solve can read only a stored version.** `Network.solve` saves first when the network
  changed (`backend/src/tz_ps_composer/network.py:1078-1079`, `:1086-1098`). The worker reads
  the stored version and copies it into the input handover
  (`backend/libs/tz_ps_runner/src/tz_ps_runner/worker.py:236-264`). The publish writes a new
  version (`worker.py:268-278`). So each solve of a changed network writes two versions, and
  the five passes of milestone 1 would write about ten.
- **A run must name a pinned version.** `RunStore.submit` refuses a network with no
  `version_id` (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/run_store.py:63-69`).
  The executor port takes a `NetworkRef` (`backend/libs/tz_ps_ports/src/tz_ps_ports/executor.py:17-24`).
- **The runner deletes a job's handovers when it records the outcome**
  (`worker.py:339-350`), and a sweep at start-up deletes handovers whose job is gone
  (`backend/libs/tz_ps_runner/src/tz_ps_runner/handover.py:68`). A step output must live
  outside `handover/`, or the runner deletes it.
- **DBOS replays a workflow by the position of its steps.** A change to the steps of
  `solve_durably` needs a new `APPLICATION_VERSION`
  (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/runtime.py:39-49`). A
  `@DBOS.workflow()` must be a module-level function, registered before launch
  (`runtime.py:75-77`). So each modeller's workflow cannot be its own DBOS workflow.
- **DBOS is in one package only.** `tz_ps_durable_runner` is "the only package that declares
  dbos" (`backend/libs/tz_ps_durable_runner/pyproject.toml:5`). It sits below
  `tz_ps_composer` in the layers contract (`backend/pyproject.toml:251-264`), so it cannot
  import the engine. The import job already solves this: `import_durably` calls an injected
  `ImportSteps` port (`runtime.py:157-161`).
- **DBOS can record any function as a step.** DBOS 3.2.0, the pinned version, has
  `DBOS.run_step(options, func, *args, **kwargs)` (`dbos/_dbos.py:1425-1438` at tag 3.2.0).
  So the step library needs no DBOS code.
- **The handover's recorded form is in the wrong layer for a run.** `NetworkHandoverRecord`
  holds two `ObjectKey`s (`backend/libs/tz_ps_ports/src/tz_ps_ports/network_handover.py:19-24`),
  but `Run` is in `tz_ps_models`, below `tz_ps_ports`.
- **The HTTP run body already allows no network.** `network` is optional
  (`backend/libs/tz_ps_http/src/tz_ps_http/schemas.py:646`), so a workflow solve needs no
  change to the run body. Its results read is a new 409 (decision 19).
- **The notebooks in `docs/examples` already run in CI**
  (`backend/tests/test_examples_notebooks.py:71-94`).

## Decisions

### 1. How a modeller writes a workflow: **Decided**

Options considered: builder calls on a `Workflow` object; decorated functions with stable
ids; a traced workflow function.

**Decided:** builder calls on a `Workflow` object. The builder makes a graph in memory, and
the graph generates a Python module. The engine runs the generated module, not the builder
calls. By @thomaschristopherking on 2026-10-19.

### 2. The shape of the generated code: **Decided**

Options considered: (A) plain Python with `for`, `break` and `else`, and a pass number on
each step call; (B) a declarative graph module; (F) A, with each loop as one library call
whose body is its own generated function. Enso and Dagster were read for ideas: Enso derives
its graph from the code and keeps control flow inside functions, and Dagster has no loops.

**Decided:** F. A loop is one call, for example `loop_until(raise_loop_pass, ...)`. The
library numbers the passes. A condition is a plain `if` on a step's result. By
@thomaschristopherking on 2026-10-19.

### 3. Reading generated code back: **Decided**

**Decided:** milestone 1 includes the parser. A test generates, parses and generates again
for each proving workflow, and the two files must be equal. By @thomaschristopherking on
2026-10-19.

### 4. Step libraries: **Decided**

**Decided:** a step is a plain Python function with `@step(name, version, ...)` from
`tz_ps_workflow`. A package announces its steps through the `tz_ps_workflow.steps` entry
point, and the engine discovers them, as frameworks are discovered today. The built-in steps
use the same entry point. A step must live in an installed package, not in a notebook cell,
because recovery can run in a new process. This replaces the meeting's deferral of step
libraries in #817. By @thomaschristopherking on 2026-10-19.

### 5. What a step receives: **Decided**

Options considered: Composer's `Network`; the framework's own object, for example
`pypsa.Network`; either, chosen by the type hint.

**Decided:** Composer's `Network` only. By @thomaschristopherking on 2026-10-19.

### 6. How a step becomes durable: **Decided**

Options considered: a port with a DBOS adapter; the engine's own records, with DBOS only to
restart a run; steps written as DBOS steps.

**Decided:** a `StepRecorder` port in `tz_ps_ports`. The DBOS adapter calls
`DBOS.run_step`. An in-process adapter only calls the function. The step library and the
generated code hold no DBOS code. By @thomaschristopherking on 2026-10-19.

### 7. Which steps are recorded: **Decided**

Options considered: record only the steps that need it; record every step; group the cheap
steps into one record.

**Decided:** a step declares `recovery=Recovery.RECORD`, which is the default, or
`recovery=Recovery.RECOMPUTE`. After a restart, a RECORD step returns its recorded result,
and a RECOMPUTE step runs again. A step that writes outside the run, reads something that
can change, or takes long, must be RECORD. By @thomaschristopherking on 2026-10-19.

### 8. A run after a restart: **Decided**

**Decided:** an interrupted run continues by itself, from its own records. A modeller who
wants newer data cancels it and starts a new run. By @thomaschristopherking on 2026-10-19.

### 9. Where a step's output network lives: **Decided**

Options considered: handovers in the object store; a warehouse version for every step; a
hidden scratch network for each run.

**Decided:** handovers, through the `ObjectStore` port, so an S3 or GCS adapter later needs no
change here. Each recorded step's output lives under `workflow-run/<run_id>/<step key>/`.
The key comes from the run id and the step key alone, so a replay finds the same objects.
By @thomaschristopherking on 2026-10-19.

### 10. How a workflow solves a handover: **Decided**

Options considered: widen the existing run; call the solver port directly from the step; a
second solve path in the runner.

**Decided:** widen the existing run. A run gets a `RunInput` (a stored version or a
handover) and a `RunTarget` (a new version or a handover). A workflow solve then keeps the
solver log, the check of solve options, the solve queue's limit and the run record. By
@thomaschristopherking on 2026-10-19.

```python
# tz_ps_models/run.py
class HandoverKeys(BaseModel):          # moved down from tz_ps_ports' NetworkHandoverRecord
    topology: ObjectKey
    series: ObjectKey

class StoredVersionInput(BaseModel):
    kind: Literal["stored-version"] = "stored-version"
    network: NetworkRef                 # pinned to a version, as today

class HandoverInput(BaseModel):
    kind: Literal["handover"] = "handover"
    framework: str
    keys: HandoverKeys

RunInput = Annotated[StoredVersionInput | HandoverInput, Field(discriminator="kind")]

class NewVersionTarget(BaseModel):
    kind: Literal["new-version"] = "new-version"

class HandoverTarget(BaseModel):        # the workflow owns these keys; the runner never deletes them
    kind: Literal["handover"] = "handover"
    keys: HandoverKeys

RunTarget = Annotated[NewVersionTarget | HandoverTarget, Field(discriminator="kind")]
```

`Run`, `RunRequest`, `SolveTask` and `Executor.submit_solve` take the input and the target in
place of `network`. The worker reads a `HandoverInput` in place and writes a `HandoverTarget`
with no version. `solve_durably` takes the new request, so `APPLICATION_VERSION` goes from 10
to 11. `Runner.get_result` raises a new typed error for a run with a `HandoverTarget`.

### 11. Where the run's code is stored: **Decided**

**Decided:** when a run starts, the engine writes the generated module to the object store
under the hash of its content, and the run records the hash. Recovery loads the module by
hash. Before it runs the module, recovery parses it, and accepts it only as generated code.
So the engine never runs arbitrary Python from storage. By @thomaschristopherking on
2026-10-19.

How this changes later:

- **Milestone 4:** a workflow version is its title, its author, its time and the hash of its
  code. The code objects stay the ones that milestone 1 writes. A run records the workflow
  version, and still the hash, so recovery does not change.
- **Deletion:** a code object stays while a run or a version names its hash. Milestone 9 adds
  retention by plan, under that rule.

### 12. Package layout: **Decided**

**Decided:** a new package, `tz_ps_workflow`, above `tz_ps_composer` in the layers contract.
The `StepRecorder` and `WorkflowRuns` ports go in `tz_ps_ports`. `tz_ps_durable_runner` holds
`DbosStepRecorder` and the one DBOS workflow, `run_workflow_durably(run_id)`, which calls the
injected `WorkflowRuns` port, as `import_durably` calls `ImportSteps`. By
@thomaschristopherking on 2026-10-19.

### 13. Where a workflow run is recorded: **Decided**

Options considered: a workflow run store beside the run store; inside the `RunStore`; JSON
files in the object store.

**Decided:** a `WorkflowRunStore` port in `tz_ps_datawarehouse`, with a SQLite adapter in
`jobs.sqlite` and an Alembic revision. A `POSTGRESQL` warehouse keeps the same tables in its
own database, as it keeps its runs (owner, 2026-11-02). It holds the run id, the code hash, the values of the
variables, the run's status and the status of each step and each pass. Step statuses are
written in batches. By @thomaschristopherking on 2026-10-19.

### 14. The values of variables: **Decided**

**Decided:** the run gives the values, for example `wf.run(base=..., step_mw=25)`. A variable
with no value takes its default from the generated function's signature. The engine checks
each value against its type before the first step, and the workflow run record keeps the
values. This answers open question 1 of #817. By @thomaschristopherking on 2026-10-19.

*Superseded by #1494:* the run also names its project, for example
`wf.run(project="Demo", base=..., step_mw=25)`, so no variable can take the name `project`
(decisions 23 and 24 of `docs/specs/2026-11-04-watch-a-workflow-run-design.md`).

### 15. The built-in steps: **Decided**

**Decided:**

| Step | Recovery | What it does |
| --- | --- | --- |
| `load(version)` | RECORD | Reads a network version, and records which version it read. |
| `check_predicate(net, has_component=(type, name))` | RECOMPUTE | Fails the run before any solve, and passes its network on unchanged. |
| `update_component(net, type, name, attribute=Set(v) \| Add(v) \| Scale(v))` | RECOMPUTE | Changes one static value of one component. |
| `solve(net, on_infeasible=OnInfeasible.FAIL \| OnInfeasible.CONTINUE)` | RECORD | A run with a `HandoverInput` and a `HandoverTarget`. |
| `save(net, as_new_version_of=... \| as_new_network=...)` | RECORD | Writes a warehouse version. |
| `loop_until(body, start, max_passes)` | (a loop) | Calls `body` once per pass, until it returns `Finished`, or until the limit. |

A plain `if` on a step's result is the condition. By @thomaschristopherking on 2026-10-19.

*Superseded by #1492:* `check_predicate` takes `has_component: ComponentId`, not a tuple
(decision 3 of `docs/specs/2026-11-04-watch-a-workflow-run-design.md`).

### 16. How a notebook starts and follows a run: **Decided**

**Decided:** `run = wf.run(...)` returns a `WorkflowRun` handle at once, as `net.solve()`
returns a `SolveRun`. `await run` waits for the end. `run.get_status()` and
`run.list_step_statuses()` read the workflow run store. `run.cancel()` cancels. By
@thomaschristopherking on 2026-10-19.

### 17. How long step outputs stay: **Decided**

**Decided:** milestone 1 deletes no step output, so storage grows with each run. Milestone 7
adds the deletion rule. By @thomaschristopherking on 2026-10-19.

### 18. Tests: **Decided**

**Decided:** the proving workflow is compared with a plain PyPSA script, under the "equal to
PyPSA" rule of #817. Our own BDD scenarios cover loops and conditions, infeasibility
diagnostics and a single solve. The board's feature files are not used. By
@thomaschristopherking on 2026-10-19.

### 19. Runs, inputs and targets: **Decided**

**Decided** with @thomaschristopherking on 2026-10-21. This refines decision 10. Each
sub-issue's body holds the options that were considered.

- The run store's database change, `0011` on SQLite and `0002` on PostgreSQL, deletes each old run
  with no network, with its jobs and log lines. `Run.input` is required. Such a run had no readable result.
- `RunStore.submit` keeps the check for a pinned version, and raises `UnpinnedNetworkError`.
- #958 adds all four kinds of input and target, and every column, in that one change on each database.
  Each field is its own column, not JSON, as the `runs` table already requires.
- A solver writes its raw output to a scratch handover, as today. The worker then merges
  the input and that output into the `HandoverTarget`, so a target holds the whole solved
  network, in the format of an input handover. The merge is a public function of
  `tz_ps_datawarehouse`, which the warehouse also uses.
- A failed handover solve leaves the input network in the target, with its outputs removed
  and the status of the outcome, as a failed solve of a stored version does today.
- `Runner.get_result` raises `ResultNotStoredError` for a run with a `HandoverTarget`.
  HTTP maps it to 409 `result-not-stored`, and the contract's 409 text gains one sentence.
- `Runner.solve` raises `HandoverKeyReservedError` for input or target keys under
  `handover/`, before it records the run.

### 20. Names and layout of generated code: **Decided**

**Decided** with @thomaschristopherking on 2026-10-21.

- A workflow name and a step id match `[a-z][a-z0-9]*(-[a-z0-9]+)*`. A variable name
  matches `[a-z][a-z0-9]*(_[a-z0-9]+)*`. The generator changes `-` to `_`. A name that
  becomes a keyword, or the name of an imported step, fails.
- A step output that a later step reads is named `<id>_output`. Other outputs get no name.
- A loop body is the function `<loop id>_pass`. Its first parameter is `loop_input`.
- The generator has a fixed layout of its own: one line when a statement fits in 100
  columns, else one argument per line with a trailing comma. A test checks it with
  `ruff format --check` and `ruff check --select I`. ruff stays a dev dependency.

### 21. The builder: **Decided**

**Decided** with @thomaschristopherking on 2026-10-21.

- Each builder call changes the `Workflow` in place and returns it, as the network builder
  of #280 does. `Workflow.copy()` makes a separate copy. (The owner first chose frozen
  copies, then changed to this answer in the same session.)
- A network variable has the type `tz_ps_models.NetworkRef`. There is no
  `tz_ps_workflow.NetworkVersion`.
- `@step` and `Recovery` come with the builder, in #960. `add_step` refuses a function
  with no `@step`, a function in `__main__` and a nested function.
- `add_step` binds the arguments to the step's signature, checks each plain value with
  Pydantic's `TypeAdapter`, and checks each reference's type. `@step` refuses a function
  with a missing annotation, or with a parameter called `id`.
- A plain value is `None`, `bool`, `int`, `float`, `str`, a tuple, list or dict of these, a
  member of an `Enum` that a step module defines, or `Set`, `Add` or `Scale`. A network and
  its time series go from step to step as references, never as plain values. Enso, which
  allows any expression, was read for comparison.
  *Superseded by #1492:* a plain value holds no tuple, and a Pydantic model that a step module
  defines is a plain value (decision 3 of
  `docs/specs/2026-11-04-watch-a-workflow-run-design.md`).

### 22. Conditions: **Decided**

**Decided** with @thomaschristopherking on 2026-10-21.

- A condition is a `bool` reference, a comparison, or these joined with `All(...)`,
  `Any(...)` and `Not(...)`. A comparison compares a reference with a plain value or with
  another reference.
- `<`, `<=`, `>` and `>=` are operators on reference objects. Equality is `Equal(a, b)` and
  `NotEqual(a, b)`, so `==` keeps its normal meaning.
- A general condition is `add_condition(id, condition, then=Branch()..., otherwise=Branch()...)`.
  It has one output: the output of the branch that ran, or the output of the step before it
  if that branch is empty. Both branches must give the same type.
- Loops and conditions nest to any depth. A step key has one part for each level.

### 23. Loops: **Decided**

**Decided** with @thomaschristopherking on 2026-10-21.

- A loop body holds exactly one `set_finished_when`.
- `add_loop_until` takes `on_limit=OnLimit.STOP`, the default, or `OnLimit.CONTINUE`. With
  `STOP`, a loop at its limit ends the run as `not_converged`, and the loop's output is the
  `Finished` value. With `CONTINUE`, the loop's output is `LoopResult[T]`, with `value` and
  `is_converged`, and the steps after it run.

### 24. Reading code back: **Decided**

**Decided** with @thomaschristopherking on 2026-10-21 and 2026-10-22. This refines
decisions 3 and 11.

- `Workflow.load_module` accepts any layout of the grammar, so a hand edit inside the
  grammar works. It warns about each comment other than the header, because the next
  `write` removes them.
- Recovery is strict: it requires the stored module to equal the generated text, byte for
  byte.
- The parser refuses an import that no `tz_ps_workflow.steps` entry point announces, before
  it imports any module. So #962 depends on #963.

### 25. `Var`: **Decided**

**Decided** with @thomaschristopherking on 2026-10-21. `Var` keeps its short name, as an
exception to "A name must not abbreviate". #960's PR lists it under "The exceptions to every
rule above" in `backend/CLAUDE.md`.

### 26. The step registry and step outputs: **Decided**

**Decided** with @thomaschristopherking on 2026-10-22. This refines decision 4.

- An entry point names a module. The registry collects each top-level `@step` function in it.
- Discovery logs a step module that fails to import, and goes on. A later use of a step from
  it raises `StepPackageBrokenError` with the cause. Two packages that announce one step
  name make both unusable.
- A step returns a `Network`, a plain value, or a frozen Pydantic model of these, for
  example `SolveResult`. A recorded output keeps each `Network` as a handover and the rest
  as JSON. Nothing is pickled.
- A step can be `def` or `async def`. The engine runs its own event loop in a worker thread.

### 27. The built-in steps, in detail: **Decided**

**Decided** with @thomaschristopherking on 2026-10-22. This refines decisions 14 and 15.

- A `NetworkRef` variable takes a `NetworkRef` or a saved `Network`. An unpinned
  `NetworkRef` is pinned when the run starts. A `Network` with unsaved changes is refused.
- `update_component` refuses an attribute that holds a time series, and refuses `Add` or
  `Scale` on an unset attribute.
- The Python name of each step follows the verb table of `backend/CLAUDE.md` and its step
  verbs, so the steps are `update_component` and `check_predicate`. Their registered names
  stay `workflow.change` and `workflow.check`. By @thomaschristopherking on 2026-10-29.
- `save(as_new_version_of=...)` follows the rule of a run's save: the version is a child of
  the pinned version, becomes current only if current did not move, and never raises a
  version conflict. The version records the workflow run id and the step key.
- `save(as_new_network=NetworkRef(...))` writes into any project, through a new
  `Project.save_network_as`. It refuses a name that another writer holds.
- `solve` takes `params`, checked as `Network.solve` checks them. `OnInfeasible.CONTINUE`
  covers `INFEASIBLE` only.
- `SolveResult` holds `is_feasible`, `detail`, `objective`, `run_id` and `network`. The
  solver log stays in the run store.
- The handover codec for a `NetworkModel` is public in `tz_ps_datawarehouse`.

### 28. Statuses and outputs: **Decided**

**Decided** with @thomaschristopherking on 2026-10-22. This refines decisions 13 and 16.

- `WorkflowRunStatus` is `queued`, `running`, `succeeded`, `not_converged`, `failed` or
  `cancelled`. `StepStatus` is `running`, `succeeded`, `infeasible`, `not_converged` (a
  loop's own row), `failed` or `cancelled`. `JobStatus` does not change.
- The engine writes the buffered step statuses when a RECORD step starts, when it ends, and
  when the run ends.
- `run.get_step_output(step_key)` reads a RECORD step's output. A RECOMPUTE step raises
  `StepOutputNotRecordedError`.

### 29. Durability with more than one process: **Decided**

**Decided** with @thomaschristopherking on 2026-10-22. This refines decisions 8 and 12.

- Each process makes a new random executor id when it starts, and writes a heartbeat row in
  the jobs database every 10 seconds.
- A live process takes over the unfinished workflows of each executor whose heartbeat is
  older than 5 minutes. Both times are defaults in `DurableConfig`.
- The same code serves two servers once the run store and the DBOS database move to
  PostgreSQL and the object store to S3 or GCS, in milestone 5.
- A notebook starts the runtime on first use, as today.
- A fault in the stored code fails the run. A missing step package makes a process leave the
  run for a process that has the package, and `get_status()` says what the run waits for.
- A cancel during a solve lets the solve finish and keeps its result. Then the run stops.

### 30. Equal to PyPSA: **Decided**

**Decided** with @thomaschristopherking on 2026-10-22. This refines decision 18. The
proving notebook compares the objective within 0.01 EUR, the gas `p_nom` within 1e-6 MW,
and the gas dispatch in each hour, matched by time label, within 1e-6 MW.

### 31. The error for a hand edit that breaks a rule of the builder: **Decided**

Raised by #962 (PRs #1091 and #1092) on 2026-10-23. A hand edit can stay inside the grammar
but break a rule of the builder. For example, `cost_per_mwh="35"` where the step wants a
`float`, or one step id that is used two times. Options considered:

- (A) `Workflow.load_module` raises the builder's own typed error, for example
  `TypeMismatchError`, with no line and no column.
- (B) `Workflow.load_module` raises `NotGeneratedCodeError` at the line and the column of
  the call, with the builder's error as its cause.

The comment of 2026-10-23 on this issue gives the cost of each option.

**Decided:** B. `Workflow.load_module` and the strict check of recovery raise
`NotGeneratedCodeError` at the line and the column of the part that the builder refused, with
the builder's error as its cause. So every refused file gives one error type with a position.
By @thomaschristopherking on 2026-10-23, in the build session.

### 32. Solve params for the whole run: **Decided**

Raised by #964 on 2026-11-02. Some solve options control the machine and not the model, for
example `threads`. A workflow author must not have to set them on each `solve` step. The
person who starts the run knows the machine, so the run must give them.

**Decided** with @thomaschristopherking on 2026-11-02, in the build session:

- `Workflow.run` takes `solve_params`, a mapping from a framework name to that framework's
  solve params: `wf.run(base=..., solve_params={"PyPSA": {"threads": 8}})`. The names of the
  options are not the same in each framework, and a solve step learns its framework only when
  it runs, so the key is the framework.
  *Superseded by #1494:* the run also names its project, `wf.run(project="Demo", ...)`
  (decision 24 of `docs/specs/2026-11-04-watch-a-workflow-run-design.md`).
- Every option can be a default of the run. A step can set any option, `threads` included, and
  its value wins.
- An option that a step leaves out, or sets to `None`, takes the run's value. A mapping, such
  as `solver_options`, merges key by key, so a step can set `presolve` and keep the run's
  `parallel`.
- A run's value whose `applies_when` fails on the merged params is left out. For example, the
  run's `threads` does not go to a step that chooses another solver. A step's own value stays,
  so the check refuses it.
- `Workflow.run` checks each framework's params against that framework's options before
  anything runs, and raises `InvalidSolveParamsError` at `<framework>.<option>`. A framework
  that nothing registers raises `UnknownFrameworkError`. Two keys that name one framework, in
  another case, are refused.
- The run keys the params by the registered framework name, because a stored network can spell
  its framework in another case.
- `solve_params` is a keyword of `Workflow.run`, so no variable can take that name
  (`ReservedNameError`).
- `WorkflowRun.solve_params` answers the params that the run started with.
- The run store keeps `solve_params` in the run's request (`WorkflowRunRequest.solve_params`),
  beside the values of its variables, so that a recovered run merges the same params.

Choice by the builder: a step cannot ask for the solver's own default of an option that the
run sets, because `None` means "take the run's value".

### 33. How the composition root reaches the workflow engine: **Decided**

Raised by #966 on 2026-10-23. The durable workflow `run_workflow_durably` must call the
engine. The engine implements the `WorkflowRuns` port and lives in `tz_ps_workflow`. The
layers contract puts `tz_ps_workflow` above `tz_ps_composer`, so the composition root cannot
import it. Decision 12 and "Changes by package" say that the composition root binds
`WorkflowRuns`, but not how. Options considered:

- (A) `tz_ps_workflow` announces its engine in a new entry point group, for example
  `tz_ps_composer.workflow_runs`, and `get_runner()` loads it. Every process that has
  `tz-ps-workflow` installed binds the engine, so `tz-ps-composer serve` also takes over the
  runs of a dead process when it has their step packages.
- (B) `tz_ps_workflow` sets `dependencies.set_workflow_runs(...)` when it is imported. Only a
  process that imported `tz_ps_workflow` runs a workflow, so the server never does in
  milestone 1.

The comment of 2026-10-23 on this issue gives the cost of each option.

**Decided:** A, by @thomaschristopherking on 2026-10-26. `tz_ps_workflow` announces its engine
in the entry point group `tz_ps_composer.workflow_runs`, and `get_runner()` loads it, as the
composer loads frameworks and solve runtimes. So every process that has `tz-ps-workflow`
installed binds the engine, and can take over a run when it has the run's step packages.

### 34. How a recovered run reaches only a process that has its step packages: **Decided**

Raised by #966 on 2026-10-23. Decision 1 of #966 recovers the runs of a dead process with
`DBOS._recover_pending_workflows`. Decision 29 and decision 4 of #966 say that a process
without a step package leaves the run for a process that has it. In DBOS 3.2.0 the recover
call only puts each run back on its queue, and every process takes work from every queue,
so a process without the package can take the run and cannot give it back. So the recover
call alone cannot meet decision 4. Options considered:

- (A) The recover call alone, for solves, imports and workflow runs. Decision 4 is not met:
  a process without the package fails the run, or holds it until that process stops.
- (B) The recover call for solves and imports, as decided. Each process takes workflow runs
  only from a run queue of its own (`DBOS.listen_queues`). A recovered run goes back to the
  dead process's run queue, where no process takes it. A process with every package claims
  the run with a guarded write in the workflow run store, and moves it to its own queue with
  `DBOS.resume_workflow(id, queue_name=...)`. A process without the package writes the
  "waiting for a process with step package" note and leaves the run.
- (C) The recover call alone, and a process without the package puts the run back with a
  delay (`DBOS.set_workflow_delay`). The run can pass between processes with no end.

The comment of 2026-10-23 on this issue gives the cost of each option.

**Decided:** B, by @thomaschristopherking on 2026-10-26. Two rules settle the details:

- Each take-over cycle checks every live run whose owner is dead, not only the runs of an
  executor whose heartbeat has just gone stale. So a process that starts later, with the
  packages, still claims a run that another process left waiting.
- A process has a run's step package when an entry point announces each step module that the
  stored code imports, the module imports cleanly, and each step's installed version is the
  recorded version or newer. A newer version of a step counts as present, not missing.

## Changes by package

- New `backend/libs/tz_ps_workflow`: the `Workflow` builder, the graph, the code generator,
  the parser, `@step`, `Recovery`, the step registry, the built-in steps, `loop_until`,
  `Finished`, `NextPass`, `LoopResult`, `OnLimit`, the conditions, `WorkflowRun`, and the
  engine that satisfies `WorkflowRuns`, announced in the `tz_ps_composer.workflow_runs` entry
  point group (decision 33). A row in the layers contract above `tz_ps_composer`,
  a `root_packages` entry and a release manifest entry.
- `backend/libs/tz_ps_models`: `HandoverKeys`, `RunInput`, `RunTarget`, and `Run` with an
  input and a target; `WorkflowRunStatus` and `StepStatus`; `SolveOptions.build_merged_params`.
- `backend/libs/tz_ps_ports`: `NetworkHandoverRecord` replaced by `HandoverKeys`;
  `Executor.submit_solve` and `SolveTask` with the new request; the `StepRecorder` and
  `WorkflowRuns` ports.
- `backend/libs/tz_ps_datawarehouse`: `RunRequest` with an input and a target; the run
  store's change (`0011` on SQLite, `0002` on PostgreSQL), which deletes old runs with no network; the public merge of a
  solve's output into a handover; the public handover codec for a `NetworkModel`; a way for
  `NetworkWarehouse.update` to write a whole `NetworkModel` under the rule of a run's save,
  with the workflow run id and step key on the version (git: a new trailer); the
  `WorkflowRunStore` port with its SQLite and PostgreSQL adapters and revisions; the
  heartbeat table on both; the run's executor and the versions of its steps, and the guarded
  write that takes a run over (decision 34).
- `backend/libs/tz_ps_runner`: `Runner.solve` takes a `RunRequest` and refuses keys under
  `handover/`; the worker reads a `HandoverInput` in place, merges into a `HandoverTarget`
  and publishes no version for it; `ResultNotStoredError`.
- `backend/libs/tz_ps_durable_runner`: `solve_durably` with the new request,
  `APPLICATION_VERSION` 11, `DbosStepRecorder`, `run_workflow_durably`, a random executor
  id for each process, the heartbeat and the take-over of a dead executor's workflows; a run
  queue for each executor, and the claim of a run with a guarded write in the workflow run
  store (decision 34).
- `backend/src/tz_ps_composer`: `Network.solve` builds a `RunRequest`; `Project.save_network_as`;
  the `Network` wrapper of the handover codec; the composition root builds the workflow run
  store and binds the `WorkflowRuns` that the `tz_ps_composer.workflow_runs` entry point group
  announces (decision 33).
- `backend/libs/tz_ps_http`: the run route builds a `RunRequest`; 409 `result-not-stored`.
- `contracts/openapi/core-api.yaml`: one sentence in the 409 text of `GET /runs/{id}/results`.
- `backend/CLAUDE.md`: `Var` under "The exceptions to every rule above".
- `docs/examples`: the proving workflow's notebook.
- `backend/tests/features`: the workflow scenarios.

## What each part leaves to a later part

Each note names a fault that a part found in a package that no open sub-issue reaches.

- **#964: a PyPSA solve stopped by its time limit counts as a success.** HiGHS answers
  `('ok', 'time_limit')` when it reaches `time_limit`. `tz_ps_solver_pypsa/solve.py`
  checks the status alone (`status != _OPTIMAL_STATUS`), so it never reaches
  `_as_failure_reason`, and the run records a success. So a `solve` step with
  `OnInfeasible.CONTINUE` answers such a solve as feasible, against #964 decision 2. The fix
  must also check the termination condition. The test of a `TIMED_OUT` solve uses a stand-in
  solver for this reason.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A solve reads a handover and writes a handover, and writes no warehouse version | runner tests through `Runner.solve` with a `HandoverInput` and a `HandoverTarget` |
| `record_outcome` keeps a `HandoverTarget`'s objects | the same |
| A stored run from before the change reads back as a stored version with a new version target | run store migration tests |
| An old run with no network is deleted, with its jobs and log lines | the same |
| A failed handover solve leaves the input network in the target, with the failure status | runner tests |
| `Runner.solve` refuses input or target keys under `handover/`, and records no run | runner tests |
| `GET /runs/{id}/results` answers 409 `result-not-stored` for a handover run | HTTP scenario |
| Generated code parses back into the same graph, and generates the same file again | round-trip tests for each proving workflow |
| Generated code passes `ruff format --check` and `ruff check --select I` | generator tests |
| `add_step` refuses a missing or unknown argument, a wrong type and a function with no `@step` | builder tests |
| Conditions with comparisons, `All`, `Any` and `Not`, and loops nested to any depth, generate the expected code | generator tests |
| `load_module` reads a hand edit inside the grammar, and the parser refuses an import that no entry point announces | parser tests |
| A step from an installed package is listed, and runs in a workflow | registry tests with a test package that declares the entry point |
| A step module that fails to import stops only the workflows that use it, with `StepPackageBrokenError` | the same |
| A save after another save of `base` keeps both versions, and current stays at the other | engine tests |
| The passes show infeasible at 30, 50, 70 and 90 MW, then feasible at 110 MW | BDD: loops and conditions |
| With a pass limit of 3, the loop ends "completed, not converged" with its last pass | the same |
| An infeasible pass keeps its reason and its diagnostic output | BDD: infeasibility diagnostics |
| A network with no `gas` generator fails at the check, before any solve | BDD: loops and conditions |
| A workflow with one load, one solve and one save runs | BDD: a single solve |
| A solve takes the run's solve params for its framework, and its own params win | `backend/tests/test_workflow_solve.py` |
| A run refuses solve params that its framework does not offer, before it starts | the same |
| A merge leaves out a run's value where its condition fails | `tz_ps_models` solve options tests |
| A run killed during the solve of pass 3 continues after a restart, and solves no pass again | durable tests, in a child process that is killed and started again |
| A recovered RECOMPUTE step runs again, and a recorded step does not | the same, counting the calls to each step |
| Recovery refuses stored code that does not parse as generated code | engine tests |
| A cancelled run stops at the next step, and a solve in progress keeps its result | engine tests |
| `list_step_statuses` shows a running solve, and `get_step_output` reads a pass's `SolveResult` | engine tests |
| Two processes on one root never run one step at the same time, and a live process takes over a dead one's run | durable tests, in child processes |
| A process without a step package leaves a run for a process that has it | the same |
| The saved version has 110 MW of gas, and its objective and hourly gas dispatch equal plain PyPSA (decision 30) | the notebook, run in CI by `backend/tests/test_examples_notebooks.py` |
