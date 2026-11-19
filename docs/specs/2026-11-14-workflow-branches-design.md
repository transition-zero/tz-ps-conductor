# Run branches in parallel and collect their results into a report (milestone 3 of #817)

Owner: @thomaschristopherking

This epic is milestone 3 of the super epic #817.

- The build order is 1, 1b, 1c, 4, 5, 8, 2, 3, 6, 7, 9. The numbers of the milestones are names, not the order.
- The epic before it in the build order: #1436 (milestone 2).
- The epic after it in the build order: #1440 (milestone 6).
- All the epics, in build order: 1 #956, 1b #1458, 1c #1459, 4 #1438, 5 #1439, 8 #1442, 2 #1436, 3 (this epic), 6 #1440, 7 #1441, 9 #1443.

This document is the design. The body of #1437 held it until this pull request committed
it here.

**Every decision below was answered by Claude on the owner's instruction of 2026-11-13,
not by the owner.** The owner's words were: "build the complete super epic unattended...
You will create ALL epic sub-issues (as per the epic skills) and make ALL decisions on my
behalf. You will keep a ledger of ALL decisions made on my behalf so that I can revert
them later if needed." The ledger is
`.context/super-epic-817/epic-1437-ledger.md`, outside the repository, and it is mirrored
as a comment on this issue. Each entry there gives the option taken, the options rejected
with the condition under which each would have been right, the reason, and what it
affects, so that the owner can reverse any one of them alone.

The `hold` label keeps the nightly routine away from this epic.

## Milestone 3, from #817

This text is a copy of milestone 3 in #817. If the two disagree, #817 is correct.

**Capabilities:**

- **Branches:** a modeller runs the same group of steps once for each set of values.
- The branches run in parallel, up to a limit.
- A failed branch does not stop the other branches. The run ends "partially succeeded",
  and the modeller sees the results of the branches that finished.
- The list of branches is fixed before the first branch starts. After a restart, the run
  has the same branches.
- A step **collects** the outputs of the branches or the passes into a report. A report is
  a table for a person to read. It stays with the run, and it is never a network version.
- A report has one row for each branch. A failed branch has a row with its status and its
  reason, and no values. A later step that needs every value fails when a row has none.

**Proving workflow:** the Seville data centre, with one branch for each grid price: 80, 120,
160 and 200 EUR/MWh. Each branch sets the price and solves. The last step collects the
solar MW, the battery MW and the cost of each branch into one table.

**Done when:**

- The branches run in parallel.
- The table has four rows, and each row is equal to PyPSA.
- When one branch fails, the other three finish, and the run ends "partially succeeded".
  The table keeps four rows, and the failed row shows "failed" with its reason.
- The workflow saves through the HTTP API and runs in the service, with the same table
  as the run from the notebook.

## Goal and scope

A modeller adds a group of branches to a workflow with the fluent API. Each branch starts
from the same network, and runs the same steps with its own set of values. The engine runs
the branches in parallel, up to a limit. A failed branch stops only itself. A collect step
makes a report with one row for each branch, and the report stays with the run.

In scope:

- the builder call for branches, its code in the generated module, and the parser that
  reads that code back;
- a run of branches in parallel inside the engine, up to a limit;
- recovery of a run with branches after a restart, with the same branches;
- the run status "partially succeeded", and a status row for each branch;
- a step that reads values from a solve, a collect step, the report type, and the store
  that keeps a report with its run;
- the collect of the passes of a loop over a list: the collect step also reads the output
  that milestone 2 records for each pass, one row for each pass;
- a run from a step at or after a branches step: it reuses every branch whole, as
  milestone 2 reuses a whole pass. A run from a step inside a branch is refused;
- the read of a report over HTTP (decision 14);
- the kind `branches` in the read direction of the JSON form, and the branches group node
  on the read-only run page of milestone 1b (decision 15);
- the proving workflow of milestone 3, built and run in a notebook.

Each page, link and control that this epic adds to the frontend is a beta feature. It
shows only while beta mode is on.

Out of scope, and the milestone that adds it:

- **the save of a workflow with branches through the HTTP API: milestone 4 (#1438), which
  owns the write direction of the JSON form. See decision 16;**
- **the run of a stored workflow with branches in the service: milestone 5 (#1439). See
  decision 16;**
- **the editor block for a branches step: milestone 8 (#1442). See decision 16;**
- a loop inside each branch: milestone 6. Decision 22 of #956 lets loops and conditions
  nest to any depth. This epic keeps that rule for a branches step, so it must not refuse a
  loop inside a branch. The proving test of it is milestone 6's;
- a field read on `BranchStart()`, for example `BranchStart().network`: milestone 6;
- a save of a branch's output by a person after the run, the preview of a step output, and
  the deletion of step outputs after the cache time: milestone 7;
- the retention of reports by plan: milestone 9. A report goes when its run goes;
- branches of one run on more than one process: no milestone yet. Decision 3 keeps all the
  branches of a run in the process that runs the run.

### What the base branch already has

This epic builds on `issue-1849-proving-notebook` at `357745d95`, the top rung of
milestone 2's stack (pull request #1938). The draft of this epic listed eight assumptions
about earlier milestones. Each was re-read against that branch. Five hold and three do
not.

Hold:

1. **Milestone 1, the workflow engine.** `Workflow`, `@step`, `run_to_end`, the DBOS
   recorder and the object store of step outputs are all there.
2. **Milestone 1b, the JSON form and the run page.** The form is
   `backend/libs/tz_ps_http/src/tz_ps_http/workflow_forms.py:56-96`: `WorkflowStepNode`,
   `WorkflowConditionNode`, `WorkflowLoopUntilNode`, `WorkflowForEachNode` and
   `WorkflowFinishedWhenNode`, each with a `kind`. A reference is an object with a key
   that starts with `$` (`workflow_forms.py:43`). The read routes are
   `GET /workflow-runs/{id}/graph` (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py:3653`)
   and `GET /workflow-runs/{id}/nodes` (`routes.py:3675`), which answers a status for each
   node and each pass. The graph view is
   `frontend/src/features/workflow-runs/workflow-graph.tsx`.
3. **Milestone 1c, the measure step.** `calculate(net, expression)` answers one number
   from an expression over a solved network
   (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/steps.py:277-285`).
4. **Milestone 2, the loop over a list.** `for_each`
   (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_for_each.py:17-38`), `ForEachStep`
   (`_graph.py:92-101`), a row for each pass with its item (`StepRecord.item`,
   `backend/libs/tz_ps_models/src/tz_ps_models/workflow_run.py:64`), the status `REUSED`
   (`workflow_run.py:41`), `run(up_to=...)` and `run_from` (`_workflow.py:36`, `:59`).
5. **Milestone 2, the recorded output of each pass.** The engine writes it through
   `LoopRows.record_pass_output` (`_loop_rows.py:77-78`), and
   `WorkflowRun.get_step_output("years/7")` reads it back (`_run.py:88-94`).

Do not hold:

6. **Milestone 4 is not built.** No route stores a workflow. The `list_workflows` route
   says so itself: "The server stores no workflow, so a workflow is the name that its runs
   give it" (`routes.py:3599-3601`). So the **write** direction of the JSON form does not
   exist, and this epic builds only the read direction.
7. **Milestone 5 is not built.** There is no
   `POST /projects/{project}/workflows/{name}/runs`, so a stored workflow cannot be run in
   the service.
8. **Milestone 8 is not built.** `frontend/src/features` holds no editor, so there is no
   block list for this epic to add a branches block to.

Decision 16 records what this epic therefore leaves to #1438, #1439 and #1442.

## Sample code

### A workflow with branches in the fluent API

`BranchStart()` is the network that every branch starts from: the output of the step
before the branches. `BranchValue("price")` is the value of `price` for one branch.

```python
from tz_ps_conductor import Project
from tz_ps_models import NetworkRef
from tz_ps_workflow import BranchBody, BranchStart, BranchValue, Output, Var, Workflow
from tz_ps_workflow.steps import (
    ComponentResult,
    Objective,
    Set,
    build_report,
    load,
    read_results,
    solve,
    update_component,
)

wf = (
    Workflow("grid-price-sweep")
    .add_variable("base", NetworkRef)
    .add_variable("max_parallel", int, default=4)
    .add_step("load", load, Var("base"))
    .add_branches(
        "sweep",
        over={"price": (80.0, 120.0, 160.0, 200.0)},
        max_parallel=Var("max_parallel"),
        body=(
            BranchBody()
            .add_step(
                "set-price",
                update_component,
                BranchStart(),
                "Generator",
                "grid",
                marginal_cost=Set(BranchValue("price")),
            )
            .add_step("solve", solve)
            .add_step(
                "sizes",
                read_results,
                solar_mw=ComponentResult(component_type="Generator", name="solar", attribute="p_nom_opt"),
                battery_mw=ComponentResult(component_type="StorageUnit", name="battery", attribute="p_nom_opt"),
                cost_eur=Objective(),
            )
        ),
    )
    .add_step("table", build_report, Output("sweep"))
    .write("grid_price_sweep.py")
)
```

The output of the last step of a branch is the output of that branch. The output of the
branches step holds one outcome for each branch, in the order of the list.

### The module that the fluent API generates

```python
# grid_price_sweep.py, generated by tz_ps_workflow
from tz_ps_conductor import Network
from tz_ps_models import NetworkRef
from tz_ps_workflow import run_branches
from tz_ps_workflow.steps import (
    ComponentResult,
    Objective,
    Set,
    build_report,
    load,
    read_results,
    solve,
    update_component,
)


def grid_price_sweep(base: NetworkRef, max_parallel: int = 4) -> None:
    load_output = load(base, id="load")
    sweep_output = run_branches(
        sweep_branch,
        over={"price": (80.0, 120.0, 160.0, 200.0)},
        start=load_output,
        max_parallel=max_parallel,
        id="sweep",
    )
    build_report(sweep_output, id="table")


def sweep_branch(branch_start: Network, price: float) -> dict[str, float]:
    set_price_output = update_component(
        branch_start,
        "Generator",
        "grid",
        marginal_cost=Set(price),
        id="set-price",
    )
    solve_output = solve(set_price_output, id="solve")
    sizes_output = read_results(
        solve_output,
        solar_mw=ComponentResult(component_type="Generator", name="solar", attribute="p_nom_opt"),
        battery_mw=ComponentResult(component_type="StorageUnit", name="battery", attribute="p_nom_opt"),
        cost_eur=Objective(),
        id="sizes",
    )
    return sizes_output
```

A branches step is one library call, `run_branches`, and its body is a function of its own,
`<id>_branch`, as decision 2 of #956 requires for a loop. Each branch value is a parameter
of the body function, by its name. A variable that the body reads goes to `run_branches` by
its own name, as it goes to `loop_until` and `for_each` (`_generator.py:231-234`). The
values are a literal tuple in the code, which is what decision 4 relies on: a change to
them makes a new code hash. A loop over a list differs here, because `add_for_each` takes
its `items` as a reference and never as a literal (`_blocks.py:69-83`).

### The run in a notebook

```python
run = wf.run(project="Demo", base=Project.get("Demo").get_network("data-centre"))
await run
print(run.get_status())                     # succeeded, or partially_succeeded
for status in run.list_step_statuses():
    print(status.step_key, status.status)   # for example "sweep/3 failed", "sweep/3/solve failed"

report = run.get_report("table")
print(report.build_frame())
#    branch  price     status  reason  solar_mw  battery_mw  cost_eur
# 0  sweep/1   80.0  succeeded    None     ...         ...        ...
# 1  sweep/2  120.0  succeeded    None     ...         ...        ...
# 2  sweep/3  160.0     failed  the solve run '...' failed as infeasible: ...   NaN  NaN  NaN
# 3  sweep/4  200.0  succeeded    None     ...         ...        ...

costs = report.get_values("cost_eur")       # raises MissingReportValueError: sweep/3 has no value
```

### The branches step in the JSON form

This extends the JSON form of milestone 1b (`workflow_forms.py:56-96`).

```json
{"kind": "branches", "id": "sweep",
 "over": {"price": [80.0, 120.0, 160.0, 200.0]},
 "max_parallel": {"$var": "max_parallel"},
 "body": [
   {"kind": "step", "id": "set-price", "step": "workflow.change",
    "input": {"$branch_start": {}},
    "keywords": {"component_type": "Generator", "name": "grid",
                 "marginal_cost": {"$set": {"$branch_value": "price"}}}},
   {"kind": "step", "id": "solve", "step": "workflow.solve"},
   {"kind": "step", "id": "sizes", "step": "workflow.read_results",
    "keywords": {
      "solar_mw": {"$component_result": {"component_type": "Generator", "name": "solar", "attribute": "p_nom_opt"}},
      "battery_mw": {"$component_result": {"component_type": "StorageUnit", "name": "battery", "attribute": "p_nom_opt"}},
      "cost_eur": {"$objective": {}}}}
 ]},
{"kind": "step", "id": "table", "step": "workflow.collect"}
```

The `table` step has no `input`, because it reads the output of the step before it.

### Read a report through the HTTP API

This shows the chosen option of decision 14.

```http
GET /api/workflow-runs/7d41c2e9a0/report?step=table
```

```json
{
  "step_key": "table",
  "columns": ["price", "solar_mw", "battery_mw", "cost_eur"],
  "rows": [
    {"branch_key": "sweep/1", "status": "succeeded", "reason": null,
     "values": {"price": 80.0, "solar_mw": 0.0, "battery_mw": 0.0, "cost_eur": 0.0}},
    {"branch_key": "sweep/3", "status": "failed",
     "reason": "the solve run '...' failed as infeasible: ...",
     "values": {"price": 160.0, "solar_mw": null, "battery_mw": null, "cost_eur": null}}
  ]
}
```

The sample shows two of the four rows, and its numbers only hold the place of real values.
The step key goes in the query, because a step key holds `/`.

### A branches step on the run page of milestone 1b

```text
  [ Load            load      ]  succeeded   <- base
            |
  +-- Branches      sweep ---- over: price ---- at most: max_parallel ---- (1)(2)(3)(4) ---+
  |   branch start                                                                         |
  |       |                                                                                |
  |   [ Change      set-price ]  succeeded    <- branch start, price                       |
  |   [ Solve       solve     ]  failed: the solve run '...' failed as infeasible: ...     |
  |   [ Read results sizes    ]  not started                                               |
  +----------------------------------------------------------------------------------------+
            |
  [ Collect         table     ]  succeeded   [ Report ]
```

Branch 3 is selected, so the body's nodes show the statuses of branch 3. Each dot of the strip
has the colour of its branch's status. The "Report" button on the collect node opens the
report as a table.

## Why this is not trivial

- **A loop runs its passes one after another, in one thread.** `_ForEachLoop.run_passes`
  calls each pass in a `for` loop (`_for_each.py:62-70`). The whole generated module runs
  in one thread (`_engine.py:444`). Nothing in the engine runs two parts of a module at the
  same time.
- **Each step blocks its module thread on the engine's event loop.** A step goes to the loop
  with `run_coroutine_threadsafe` and waits for it (`_engine.py:100-102`). A sync step, a
  sync recorder call and a replayed read each take a thread from the loop's default pool
  (`_engine.py:299`, `:230`, `:213`). So a branch body that blocks in that pool can take
  every worker, and its own steps then wait for ever. A branch body needs a pool of its own.
- **The step key comes from a context variable.** `build_step_key` puts the pass key from
  `_PASS_KEY` before the step id (`_engine.py:379-381`, `:310`). `set_pass_key` sets it for
  a `with` block (`_engine.py:385-391`). So each branch thread must start from a copy of the
  context with its own key.
- **DBOS records a step at a position, from a counter that the whole workflow shares.** At
  DBOS 3.3.0, the version in `backend/uv.lock`, `snapshot_step_ctx` adds one to
  `function_id` and gives the step that number (`dbos/_context.py:220-221`). `run_step`
  takes it when the step starts (`dbos/_core.py:2405-2408`). A replay that meets another
  step name at a recorded position raises `DBOSUnexpectedStepError`
  (`dbos/_sys_db.py:3007-3013`).
- **The DBOS adapter names each record by its step key.** `DbosStepRecorder` calls
  `DBOS.run_step(StepOptions(name=step_key), ...)`
  (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/step_recorder.py:23`). So two
  branches that start their steps in another order after a restart make the replay raise.
  The `StepRecorder` port promises an answer by step key
  (`backend/libs/tz_ps_ports/src/tz_ps_ports/step_recorder.py:7-10`), but the DBOS adapter
  keeps that promise only when the order is fixed.
- **A step inside a DBOS step is not recorded.** DBOS records a step only when the context
  is a workflow and not a step (`dbos/_core.py:2404-2408`). Otherwise it calls the function
  (`dbos/_core.py:2427-2437`). A step sets a context of its own for its thread
  (`dbos/_context.py:1017-1018`). This is what makes decision 3's option A work.
- **A built-in solve and a built-in save are safe to run again.** A solve uses the
  idempotency key `workflow:<run id>:<step key>` (`_solve_handovers.py:32`), and the runner
  answers the first run for a key that it holds. A save answers the version that it saved
  for the same run and step key. A modeller's own RECORD step has no such promise.
- **The name `Branch` is taken.** It is a path of a condition (`_blocks.py:97-98`), and its
  input is the private sentinel `BRANCH_INPUT` (`_condition_steps.py:15`), which reaches the
  published graph field `ConditionStep.branch_input` (`_graph.py:63`), read by
  `workflow_forms.py:204-205`. Decision 1 keeps every new name clear of it.
- **A step output cannot hold a list of models or networks.** "A tuple, list or dict holds
  plain values alone, never a network or a model" (`_outputs.py:41`). `StepOutputs` writes a
  network inside a model (`_step_outputs.py:216-221`), but not inside a tuple. The branches
  step must give one outcome for each branch, and each can hold a network.
- **A variable cannot hold a list today.** The types are `bool`, `int`, `float`, `str`, an
  `Enum` that a step module defines, and `NetworkRef` through `add_network_variable`
  (`_types.py:16`, `:20-31`). A plain value in a step call can be a tuple, list or dict.
- **The run's end status comes from what escapes the module.** `_run_module` maps
  `PassLimitReachedError`, `RunCancelledError`, `RunStoppedError`,
  `ConditionDivisionByZeroError` and any other error to a status (`_engine.py:441-460`). A
  failed branch must not escape, and the engine must still end the run as "partially
  succeeded".
- **There is no partial status.** `WorkflowRunStatus` and `StepStatus` have no
  "partially succeeded" and no "not started"
  (`backend/libs/tz_ps_models/src/tz_ps_models/workflow_run.py:19-41`). The store keeps a
  status as plain text, so a new value needs no database change. But `record_steps`
  "replaces each step that it holds as running"
  (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/workflow_run_store.py:52-56`),
  so a not-started row would never be replaced.
- **Solves already have a limit of their own.** A solve goes through the solve queue, whose
  limit is `durable.worker_concurrency`, 2 by default. Each solve process gets a share of
  the memory by that number. The engine's own process holds each branch's whole network in
  memory.
- **The grid price is one static value.** The Seville network has a `Generator` called
  `grid` with `p_nom=100` and `marginal_cost=120`
  (`docs/examples/pypsa/example-3/build_the_data_centre_network.ipynb`).
  `update_component` with `Set` changes a static value. The grid's 100 MW equals the load,
  and solar and battery have no upper limit. So every price gives a feasible solve, and the
  failure case needs a cause of its own (decision 13).
- **A solved handover has no version, so `get_results` cannot read it.** A step reads the
  objective from the solved network itself (`steps.py:382-384`). A step that reads
  `p_nom_opt` must do the same.
- **"collect" is not a verb of the repository.** A function name must lead with a verb of
  the table, a domain verb or a step verb (`backend/CLAUDE.md`, "The verbs").
  `loop_until` and `for_each` are listed exceptions
  (`backend/tests/test_function_verbs.py`). Decision 1 avoids a third.
- **The JSON form, the graph view and the run page know only the kinds that exist.** The
  graph has a closed set of kinds: `Step: TypeAlias = StepCall | ConditionStep | LoopStep |
  ForEachStep` (`_graph.py:104`). The JSON form has `step`, `condition`, `loop_until`,
  `for_each` and `finished_when` (`workflow_forms.py:88-96`). A run with a branches step
  must still draw.
- **A step key holds `/`.** A branch step has the key `sweep/3/solve` (decision 6). OpenAPI
  cannot state a path parameter that holds `/`, so a read of a report by its step key puts
  the key in the query (decision 14).

## Decisions

Each decision below was answered by Claude on the owner's instruction, not by the owner.
The ledger holds the full record of each, with the options rejected and how to reverse it.

### 1. The names of branches in the builder and in generated code — **Decided**

`Branch` already names a path of a condition (`_blocks.py:97-98`). The branches step needs
a builder call, a body object, two references, a library call and a body function. The
collect step needs a Python name that the verb rule allows.

- **Option A: `add_branches`, `BranchBody`, `BranchInput`, `BranchValue`, `run_branches`,
  `<id>_branch`, and the step `build_report`.** `run_branches` follows the `run_` row of the
  verb table, so `tests/test_function_verbs.py` needs no new exception. `build_report`
  follows the `build_` row. Its registered name is `workflow.collect` and its label is
  "Collect", as `update_component` is `workflow.change`. Cost: `Branch` and `BranchBody` are
  two different things with near names, and `BranchInput` collides with
  `ConditionStep.branch_input`.
- **Option B: the word "sweep": `add_sweep`, `SweepBody`, `SweepInput`, `SweepValue`,
  `run_sweep`, `<id>_sweep`.** No name is near `Branch`. Cost: #817 says "branches", and
  milestone 6 runs branches for supply targets, which is not a sweep in the usual sense.
- **Option C: Option A, with `collect` as a new step verb.** The step is `collect_report`,
  beside `check`, `tally` and `slice`. Cost: a new row that the table says a verb must earn;
  `build_` already holds the meaning.

**Decided:** Option A, with one amendment: the reference for the network that every branch
starts from is **`BranchStart()`**, not `BranchInput()`, and its generated parameter is
`branch_start`. `branch_input` already names the input of a **condition's** path, on the
published graph field `ConditionStep.branch_input` (`_graph.py:63`), which
`workflow_forms.py:204-205` reads; one spelling must not carry two meanings. `BranchStart`
also says the truth that every branch starts from the same network, unlike `LoopInput`,
where pass 2's input is pass 1's output. Renaming `Branch` to `ConditionPath` would be the
cleaner fix, and it is a change to milestone 1's published fluent API, so it is noted for a
later epic and not made here. By Claude, on the owner's instruction.

### 2. What one branch receives — **Decided**

#817 says "once for each set of values". The proving workflow needs one value, the price.

- **Option A: one value for each branch, from one tuple.** `over=(80.0, 120.0)`, and the
  body reads `BranchValue()`. Cost: a second value for each branch needs a tuple of dicts,
  and a dict entry is not a reference.
- **Option B: named tuples, zipped.** `over={"price": (80.0, 120.0)}`. Branch `n` takes the
  `n`th member of each tuple. Each name is a parameter of the body function, for example
  `price: float`, and a column of the report. Tuples of different lengths fail in the
  builder.
- **Option C: named tuples, one branch for each combination.** `over={"price": ..., "year":
  ...}` makes every pair. Cost: the count of branches grows as a product, and a modeller
  who wants pairs must write them as single values.

Each option reads its tuple from a literal in the code, as milestone 2 does.

**Decided:** Option B. The generated body reads as plain Python with named parameters, and
a set of more than one value needs no change later; milestone 6 sweeps a supply target beside
a price. By Claude, on the owner's instruction.

### 3. How a replay finds the steps of parallel branches — **Decided**

DBOS gives a step the next position when it starts (`dbos/_context.py:220-221`,
`dbos/_core.py:2405-2408`). Parallel branches start their steps in timing order, so a
replay meets other names at the recorded positions and raises
(`dbos/_sys_db.py:3007-3013`). This refines decisions 6 and 7 of #956.

- **Option A: one DBOS record for each branch, started in list order. Inside a branch, a
  RECORD step answers from the output that it wrote under its step key.** The engine starts
  each branch from its own event loop with `recorder.run_async_step(<branch key>, ...)`, in
  list order, so the positions are fixed. A step inside that record is not a DBOS step
  (`dbos/_core.py:2427-2437`). A RECORD step in a branch writes its output under its key, as
  today. After a restart, a finished branch answers from its DBOS record. An unfinished
  branch runs again, and each of its RECORD steps answers from its written output, when one
  exists, and does not run. The branch bodies run in a thread pool of the engine's own, the
  size of the limit. Cost: a RECORD step that stops after its side effect and before its
  output is written runs again. DBOS has the same window today. `APPLICATION_VERSION` does
  not change.
- **Option B: one DBOS child workflow for each branch.** A new `@DBOS.workflow()`
  `run_branch_durably(run_id, branch_key)` loads the run and runs one branch body, with its
  own positions. Cost: a new port method on `WorkflowRuns`, a new DBOS workflow, and the
  next `APPLICATION_VERSION`. The take-over recovers pending children anywhere, so decision
  33 of #956 needs a run queue for children too. A later change can spread children across
  the processes of the service.
- **Option C: every step recorded by its step key in the workflow run store; DBOS only
  restarts the run.** This is the option that decision 6 of #956 did not choose. Cost: a new
  table, and the DBOS adapter no longer records steps.

**Decided:** Option A. It keeps every recorded step from running again once it has written
its output, with no new DBOS workflow, no change to the take-over, and no
`APPLICATION_VERSION` bump. Option B is the one to take when branches must spread over more
than one process, which is out of scope here. By Claude, on the owner's instruction.

### 4. What the engine records before the first branch starts — **Decided**

#817 says that the list of branches is fixed before the first branch starts, and that a
restart has the same branches.

- **Option A: nothing new.** The list comes from a literal in the code. The run record keeps
  the hash of the stored module (`WorkflowRunRequest.code_hash`, `workflow_run.py:143`), so
  the list cannot change after the run starts. The builder refuses a list that comes from a
  step output. Cost: a list that a step computes needs a later change.
- **Option B: one RECORD entry `<id>/branches`, before the first branch.** It holds each
  branch key and its values, and the start network as a handover. A list from a step output
  then replays the same, even from a RECOMPUTE step.

**Decided:** Option A, with the not-started rows of decision 7 written before the first
branch starts, so the modeller sees the whole list at once. Option B was recommended in the
draft only because decision 3's option B needed the start network recorded; decision 3 took
option A, where the start network comes back from the record of the RECORD step before the
branches. The step before a branches step must therefore be a RECORD step: a RECOMPUTE step
keeps no record, and a restart would give an unfinished branch a network that the finished
branches never saw. `over=` reads a literal tuple (decision 2), so there is no list for option B's
record to pin that the code hash does not already pin, and an extra DBOS position with no
reader is a cost with no benefit. By Claude, on the owner's instruction.

### 5. The parallel limit, and the memory of parallel branches — **Decided**

Solves already wait for a slot of the solve queue, `durable.worker_concurrency`, 2 by
default. Each solve process has a memory limit from that number. The engine process holds
the network of each live branch.

- **Option A: `max_parallel` on the branches step, an `int` or a variable, default 4.** It
  limits the branches that run at the same time in one run. Solves keep their own limit.
- **Option B: a run argument, `Workflow.run(..., max_parallel=8)`.** Cost: one limit for
  every branches step of the run, `max_parallel` becomes a reserved name, and the run body
  of milestone 5 gains a field.
- **Option C: a setting in `DurableConfig`, for each process.** Cost: a notebook user cannot
  change it for one run.
- **Option D: Option A, and a process ceiling in `DurableConfig`.** Cost: two numbers that a
  modeller must know about.

**Decided:** Option A. It reads in the generated code like `max_passes`, a run can change it
through a variable, and the solve queue already bounds the memory of the solve processes.
This answers open question 4 of #817: the solve limit bounds the solve memory, and
`max_parallel` bounds the engine's. By Claude, on the owner's instruction.

### 6. The step key of a branch, and the branch's own row — **Decided**

A step in a loop has the key `<loop id>/<pass>/<step id>` (`_step_keys.py:12-24`). A
replayed output finds its type by the last part of the key
(`OutputTypes.get_output_type`, `_step_outputs.py:72-76`).

- **Option A: the branch number, from 1, as a pass: `sweep/3/solve`.** The branch has its
  own row, `sweep/3`, with its status and reason. The report row holds the values. Keys in
  the object store stay plain.
- **Option B: the values in the key: `sweep/price=160.0/solve`.** Cost: the text of a float,
  a string with `/` and a dict all need rules, and the key is a path in the object store.

**Decided:** Option A. It is the form a pass already has, so `is_pass_number`,
`find_pass_number`, `iterate_keys_around` and `OutputTypes.get_output_type` all keep
working, and every key stays a safe path. By Claude, on the owner's instruction.

### 7. Statuses, and when a run ends "partially succeeded" — **Decided**

- **Option A:**
  - `WorkflowRunStatus.PARTIALLY_SUCCEEDED` and `StepStatus.PARTIALLY_SUCCEEDED`
    (`partially_succeeded`), both terminal. `StepStatus.NOT_STARTED` for a branch that waits
    for a slot. `record_steps` also replaces a row that it holds as not started.
  - A branch row is `succeeded`, `failed`, `not_converged`, `cancelled` or `reused`. A
    branch fails when a step in it raises. Its row keeps that step's error type and message
    as its reason.
  - The branches step's own row is `succeeded` when every branch succeeded,
    `partially_succeeded` when one or more did not, and `failed` when none succeeded. In
    each case the steps after it run.
  - The run ends `partially_succeeded` when it reaches its end and one or more branches did
    not succeed. It ends `failed` when no branch succeeded, after the report is made. A
    later step that fails ends the run `failed`, as today.
  - A run started at or after a branches step reuses that step whole: no branch runs, every
    branch row reads `reused`, and the rules above read none of them, so such a run ends
    `succeeded`. The reused `BranchResults` still holds the outcome of each branch, so a
    collect step after it makes the same report. A branches step that ended
    `partially_succeeded` can be reused this way, because it recorded its results. One that
    ended `failed`, where no branch succeeded, cannot: no run continues after a failed row.
  - A cancel starts no new branch. A running branch stops before its next step. The run ends
    `cancelled`.
- **Option B: as A, but when no branch succeeded, the branches step fails at once.** Cost:
  the modeller does not see the reasons in one table when every branch failed.
- **Option C: no new run status; the run ends `succeeded`, and a note says how many branches
  failed.** Cost: against #817, which names "partially succeeded".

**Decided:** Option A, whole. The modeller always gets a report with a row for each branch,
and the run status says whether every branch succeeded. By Claude, on the owner's
instruction.

### 8. The output types of the branches step and of the report — **Decided**

Decision 26 of #956 allows a `Network`, a plain value, or a frozen Pydantic model of these.
A tuple holds plain values only (`_outputs.py:41`). A `DataFrame` is not allowed. This
refines decision 26.

- **Option A: a tuple of frozen models is an output type, and `StepOutputs` writes each
  member.** The branches step gives `BranchResults[T]`, with
  `outcomes: tuple[BranchOutcome[T], ...]`. Each outcome holds `branch_key`, `values`,
  `status`, `reason` and `output: T | None`. A `Report` holds `columns: tuple[str, ...]` and
  `rows: tuple[ReportRow, ...]`. `report.build_frame()` gives a pandas `DataFrame` for
  display only.
- **Option B: column form, plain values only, and no change to decision 26.** Cost:
  `BranchResults` cannot hold a network for each branch, so milestone 7 cannot preview a
  branch's network through it.
- **Option C: a `DataFrame` as a step output, stored as parquet.** Cost: decision 26 says
  nothing is pickled and every output is typed, and a frame has no column type the builder
  can check.

**Decided:** Option A. A report is a typed table, and each branch's network stays readable.
By Claude, on the owner's instruction.

### 9. Where a report is kept — **Decided**

#817 says a report stays with the run, and is never a network version. Milestone 7 deletes a
step output after the cache time.

- **Option A: as the collect step's recorded output.** It is JSON under
  `workflow-run/<run_id>/<step key>/recorded/` (`_step_outputs.py:138-141`). Cost: the HTTP
  read must read the stored module, parse it for the output type and read the object store,
  so it answers 409 `workflow-run-unreadable` for every run whose code this server cannot
  read; and milestone 7's deletion rule must know to keep it.
- **Option B: a `reports` table in the workflow run store.** The engine writes the report
  there when the collect step ends, in the same SQLite and PostgreSQL stores as the run. The
  write is inside the collect step's own recorded step, and the store replaces the row of
  that step key, so a replay that answers the record writes nothing, and a replay after a
  stop before the record completes writes the same row again.
  `run.get_report(step_key)` and `run.list_reports()` read it. The HTTP read of decision 14
  reads it with no object store and no parse. Cost: the next SQLite revision and the next
  PostgreSQL revision, each of which adds the `reports` table.
- **Option C: a parquet file under `workflow-run/<run_id>/reports/`.** Cost: the same as A
  for milestone 7, and a second format for one small table.

**Decided:** Option B. A report is a table of numbers for a person to read, and it must read
without running a Python parser: option A would make the read fail for exactly the runs
whose code this server cannot read, which is the one case where a stored report is most
useful. It also keeps the report with the run record by construction, so no cache rule can
delete it. By Claude, on the owner's instruction.

### 10. How a branch's values become the columns of a report — **Decided**

The proving workflow needs the solar MW, the battery MW and the cost of each branch.
`get_results` cannot read a solved handover.

- **Option A: a built-in step `read_results`, and a generic collect step.** `read_results`
  takes a `SolveResult`, and keyword arguments that each name a quantity:
  `ComponentResult(component_type=…, name=…, attribute=…)` or `Objective()`. It returns
  `dict[str, float]`. The collect step makes one column for each key of each branch's
  output. The builder knows the keys, so the columns are known even when every branch
  failed. `ComponentResult` and `Objective` become plain values, as `Set`, `Add` and `Scale`
  are.
- **Option B: the collect step names the quantities itself.** Cost: collect works only on
  solve results, and the values of the `calculate` step of milestone 1c need a second form.
- **Option C: a step of the modeller's own in each branch returns a frozen model.** Cost: the
  published notebook needs an installed step package, which `docs/examples` does not have.
- **Option D: one `calculate` step of milestone 1c for each column, and a collect step that
  reads the outputs of named steps.** Cost: `calculate` answers one `float`
  (`steps.py:284`), and a branch's output is the output of its last step, so this gives a
  one-column report unless collect joins several step outputs of each branch.

In each option, a later step reads the outputs of the passes of a loop over a list with the
reference `PassOutputs("<loop id>")`. It gives one outcome for each pass, in the same form as
`BranchResults`, from the output that milestone 2 records for each pass. So `build_report`
makes one row for each pass, as it makes one row for each branch.

**Decided:** Option A. Collect stays generic over any output of plain values, and a branch
gives its whole row as one dict. By Claude, on the owner's instruction.

### 11. How a later step that needs every value fails — **Decided**

#817 says a later step that needs every value fails when a row has none.

- **Option A: `Report.get_values(column)` raises `MissingReportValueError`, which names each
  branch with no value.** `Report.list_values(column)` gives `None` for such a row. No
  builder change.
- **Option B: a reference to a column, `Output("table").column("cost_eur")`.** Cost: a new
  reference kind in the builder, the generator and the parser.
- **Option C: a built-in step `check_complete_report` that fails on a gap.** Cost: a modeller
  can forget it, and a step after it still sees `None`.

**Decided:** Option A. The rule lives in one method of the report, and the error names the
branches that caused it. By Claude, on the owner's instruction.

### 12. Which branches save their networks — **Decided**

Today a `save(as_new_network=...)` with one name fails in the second branch. Four
`save(as_new_version_of=base)` calls make four children of one version, and the first to
finish becomes current (decision 27 of #956). So timing would choose the current version.

- **Option A: none in milestone 3.** The builder refuses `save` inside a branch body with
  `SaveInBranchError`. A modeller saves the output of any branch that finished through
  milestone 7.
- **Option B: the branches that finished.** `as_new_network` takes a name with the branch
  values in it, for example `"seville-{price}"`. Cost: a name template is a new kind of
  plain value.
- **Option C: all the branches.** Cost: a version that no solve made, under the name of a
  study result.

**Decided:** Option A. The result of a run must not depend on which branch finished first,
and milestone 7 gives the modeller the choice per branch after the run. This answers open
question 2 of #817. By Claude, on the owner's instruction.

### 13. How the test makes one branch fail — **Decided**

The "Done when" needs one failed branch of four. Every price gives a feasible Seville solve.

- **Option A: a stand-in solver that answers infeasible for one grid price.** It reads the
  grid's `marginal_cost` from its input. With `OnInfeasible.FAIL`, the solve step raises
  "failed as infeasible" (`steps.py:375-377`), and that is the row's reason.
- **Option B: a test step package with a step that raises for one value.** Cost: the reason
  is a test error, not a solve result.
- **Option C: real PyPSA, with a second branch value and a cap on solar and battery.** Cost:
  the base network differs from the PyPSA example.

**Decided:** Option A. The failure goes through the runner and the solve step exactly as a
real infeasible solve does, and the test is fast and fixed. By Claude, on the owner's
instruction.

### 14. How a client reads a report over HTTP — **Decided**

Milestone 1b puts a workflow run at `/workflow-runs/{id}`, with 404
`workflow-run-not-found`. A step key holds `/` (decision 6).

- **Option A: one report by its step key, in the query.**
  `GET /workflow-runs/{id}/report?step=<step key>` answers the columns and one row for each
  branch or pass, with the status and the reason of a failed row. A step that holds no
  report answers 404 `workflow-report-not-found`.
- **Option B: every report of the run in one read.** `GET /workflow-runs/{id}/reports`. Cost:
  a later run with many collect steps sends them all on each read.
- **Option C: the reports inside the run resource.** Cost: each poll of the run sends every
  report again.

In each option the capability `workflow_runs` of milestone 1b covers the read. No new
capability.

**Decided:** Option A. A step key in the query is the one form for every route that names a
step, and a page reads only the report that it shows. By Claude, on the owner's instruction.

### 15. How branches and reports show in the JSON form, the graph view and the editor — **Decided**

The draft of this epic assumed that milestones 4, 5 and 8 build before it. None of the
three is built (see "What the base branch already has"), so this decision is settled against
what exists.

- **Option A: all three, editable.** The JSON form in both directions, the graph view, and an
  editor block for branches.
- **Option B: the JSON form and the graph view, and branches read-only in the editor.** Cost:
  a modeller in the browser cannot change a sweep.
- **Option C: the JSON form alone.** Cost: the modeller cannot see which branch failed on the
  graph.

**Decided:** Option A, reduced to the layers that exist on this base. This epic builds the
kind `branches` in the **read** direction of the JSON form (milestone 1b's
`build_workflow_form`), with the references `$branch_start`, `$branch_value` and
`$pass_outputs` and the plain values `$component_result` and `$objective`; a status for each
branch in `list_node_statuses`, and the tone for `partially_succeeded`; and the branches
group node, its strip of branches and the report table of a collect node on the run page of
milestone 1b. It does **not** build the write direction, which is milestone 4's replay
(#1438), or the editor block, which is milestone 8's (#1442). Decision 16 records both. By
Claude, on the owner's instruction.

### 16. What this epic leaves to #1438, #1439 and #1442 — **Decided**

Milestone 4, milestone 5 and milestone 8 each exist in no branch, and each is owned by
another epic that is being built now. Milestone 2 set the pattern in #1936 and #1938: a
sub-issue whose layer is missing is recorded as blocked on the epic that owns it, and its
pull request names the issue without closing it.

- **Option A: build the missing layers here.** It would make this epic self-contained. Cost:
  two workspaces would write the same code, and the brief forbids it.
- **Option B: leave each out and record it as blocked.** Cost: sub-issues 7 and 8 close only
  once the blocking epic merges, and a later pull request must finish them.
- **Option C: leave them out and say nothing.** Cost: a reader of the epic cannot tell a
  deliberate gap from an oversight.

**Decided:** Option B. The reductions, each named on the sub-issue it affects:

| Left out | Blocked on | Sub-issue |
| --- | --- | --- |
| The `branches` kind in the **write** direction of the JSON form | #1438, milestone 4 | 7 |
| An editor block for a branches step, and the parameter kind of `read_results` | #1442, milestone 8 | 7 |
| The save of the proving workflow through the HTTP API | #1438, milestone 4 | 8 |
| The run of the proving workflow in the service, and the report read from that run | #1439, milestone 5 | 8 |

By Claude, on the owner's instruction.

## Changes by package

- `backend/libs/tz_ps_workflow`: `add_branches`, `BranchBody`, `BranchStart`,
  `BranchValue`; a `BranchesStep` in the graph; the generator and the parser for
  `run_branches` and `<id>_branch`; `run_branches`, with a thread pool of its own, a
  context copy and a branch key for each branch, the limit, and the start of each branch's
  record in list order; the answer from a written output inside a branch (decision 3);
  `BranchResults`, `BranchOutcome`, `Report`, `ReportRow`, `MissingReportValueError`,
  `SaveInBranchError`; the steps `read_results` and `build_report`, with `ComponentResult`
  and `Objective`; `StepOutputs` for a tuple of frozen models; `WorkflowRun.get_report` and
  `list_reports`; the engine's end status for branches; a status for each branch in
  `list_node_statuses`.
- `backend/libs/tz_ps_models`: `WorkflowRunStatus.PARTIALLY_SUCCEEDED`,
  `StepStatus.PARTIALLY_SUCCEEDED`, `StepStatus.NOT_STARTED`; the stored report record.
- `backend/libs/tz_ps_datawarehouse`: `WorkflowRunStore.record_steps` replaces a not
  started row; the report methods of `WorkflowRunStore` and `AsyncWorkflowRunStore`, the
  `reports` table, in the next SQLite revision and the next PostgreSQL revision. Each
  revision adds that table and nothing else.
- `backend/libs/tz_ps_durable_runner`: no change. Decision 3's option A needs no new DBOS
  workflow and no `APPLICATION_VERSION` bump.
- `backend/libs/tz_ps_http`: `GET /workflow-runs/{id}/report?step=<step key>`, its schema,
  and 404 `workflow-report-not-found` (decision 14); the kind `branches`, its references and
  its plain values in the read direction of the JSON form.
- `contracts/openapi/core-api.yaml`: the report route, its schema and problem; the kind
  `branches`, its references and its plain values in the JSON form; the statuses
  `partially_succeeded` and `not_started`.
- `frontend/src/sdk/generated` and `frontend-sdk`: regenerated from the contract.
- `frontend/src/features/workflow-runs`: the branches group node, its strip of branches, the
  tone of `partially_succeeded`, and the report table of a collect node.
- `backend/libs/tz_ps_testing`: a stand-in solver that answers infeasible for one grid
  price, and one that waits until two solves run, for the parallel test.
- `docs/examples/workflow`: the proving workflow's notebook.
- `backend/tests/features`: the branches scenarios.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| `add_branches` refuses a missing body, a duplicate step id, tuples of different lengths and a `save` in a branch | builder tests |
| A workflow with branches generates the expected module, and passes `ruff format --check` and `ruff check --select I` | generator tests |
| Generated code with branches parses back and generates the same file again | round-trip test for the proving workflow |
| `load_module` reads a hand edit of a branches step inside the grammar | parser tests |
| The branches run in parallel | engine test through `Workflow.run`, with a stand-in solver that answers only when two solves run at the same time |
| No more than `max_parallel` branches run at the same time | engine test with a step that waits for no solve slot and counts the branches active at once, because `durable.worker_concurrency` bounds the solves separately |
| Each branch step has the key `<id>/<n>/<step id>`, and each branch has its own row | engine tests through `run.list_step_statuses()` |
| Every branch shows "not started" before its first step | the same |
| When one branch fails, the other three finish, and the run ends "partially succeeded". The table keeps four rows, and the failed row shows "failed" with its reason | BDD: branches, with the stand-in solver of decision 13 |
| When no branch succeeds, the report has a row for each, and the run ends "failed" | the same |
| A cancel starts no new branch, and the run ends "cancelled" | engine tests |
| A run killed during the solve of branch 3 continues after a restart, with the same branches, and solves no finished branch again | durable test, in a child process that is killed and started again |
| A RECORD step that finished inside an unfinished branch does not run again after a restart | the same, counting the calls to each step |
| A step output that holds a tuple of frozen models with networks reads back the same | step output tests |
| A run from the step after the branches shows every branch `reused`, and a run from a step inside a branch is refused | engine tests through `run_from` |
| A report of a loop over a list has one row for each pass | engine tests with `PassOutputs` |
| A report reads back from the store after the process restarts | workflow run store tests on SQLite and PostgreSQL |
| `Report.get_values` raises `MissingReportValueError` for a row with no value, and a step that calls it fails | engine tests with a test step that sums a column |
| The JSON form of the proving workflow reads from its stored code | HTTP scenarios through the graph read |
| `GET /workflow-runs/{id}/report?step=table` answers four rows, and 404 `workflow-report-not-found` for a step with no report | HTTP scenarios |
| The run page draws the branches node with a strip of four branches, and the failed branch shows its reason | frontend tests |
| The table has four rows, and each row is equal to PyPSA: solar MW and battery MW within 1e-6 MW, and cost within 0.01 EUR, matched by price | the notebook, run in CI by `backend/tests/test_examples_notebooks.py` |
| With beta mode off, the frontend shows none of the controls of this epic | Vitest tests of each beta gate |

## Sub-issues

| # | Issue | Depends on | Size |
| --- | --- | --- | --- |
| 1 | #2022 Statuses and step outputs for branches, with the spec | none | S |
| 2 | #2023 Add branches to the fluent API, the generator and the parser | 1 | L |
| 3 | #2024 Run branches in parallel, up to a limit | 2 | L |
| 4 | #2025 Continue a run with branches after a restart | 3 | M |
| 5 | #2026 Read results, and collect them into a report | 3 | L |
| 6 | #2027 Read a report through the HTTP API | 5 | S |
| 7 | #2028 Draw branches and reports on the run page | 2, 6 | M |
| 8 | #2031 The proving workflow of milestone 3 | 4, 5 | M |

Sub-issues 7 and 8 are blocked in part by decision 16. Their pull requests name them
without closing them.

### The detail of each

### 1. (#2022) Statuses and step outputs for branches, with the spec

- **Goal:** add the statuses and the output types that branches need, and commit the spec.
- **Scope:** `PARTIALLY_SUCCEEDED`, `NOT_STARTED` (decision 7); `record_steps` and a not
  started row; a tuple of frozen models as a step output, written and read by
  `StepOutputs` (decision 8); `docs/specs/2026-11-14-workflow-branches-design.md`. Not
  the builder, and not the engine.
- **Acceptance criteria:**
  - A tuple of frozen models with networks writes and reads back the same.
  - A not started row becomes running, then ended.
  - `PARTIALLY_SUCCEEDED` is terminal, and `await run` ends on it.
  - The spec is in `docs/specs`.
- **Depends on:** none in this epic.
- **Size:** S

### 2. (#2023) Add branches to the fluent API, the generator and the parser

- **Goal:** a modeller builds a workflow with branches, writes it, and reads it back.
- **Scope:** `add_branches`, `BranchBody`, `BranchStart`, `BranchValue`, the graph node,
  the type checks, `run_branches` in the generated code, `<id>_branch`, the parser, and the
  refusal of `save` in a branch (decision 12). Not the run.
- **Acceptance criteria:**
  - The proving workflow generates the module of "Sample code".
  - The module parses back and generates the same file again.
  - The builder refuses each case in the first row of the test plan.
- **Depends on:** 1
- **Size:** L

### 3. (#2024) Run branches in parallel, up to a limit

- **Goal:** the engine runs the branches of a run at the same time, and a failed branch
  stops only itself.
- **Scope:** `run_branches` in the engine, the branch thread pool, the branch keys and rows,
  `max_parallel`, `BranchResults`, the end status rules and cancel (decisions 5, 6, 7).
  The in-process recorder only. Not recovery.
- **Acceptance criteria:**
  - The branches run in parallel, and no more than `max_parallel` at the same time.
  - When one branch fails, the other three finish, and the run ends "partially succeeded".
  - When no branch succeeds, the run ends "failed".
  - A cancel starts no new branch.
- **Depends on:** 2
- **Size:** L

### 4. (#2025) Continue a run with branches after a restart

- **Goal:** a run with branches continues after a restart with the same branches, and runs
  no finished work again.
- **Scope:** one DBOS record for each branch in list order, and the answer from a written
  output inside a branch (decision 3). A run from a step at or after a branches step reuses
  every branch whole, and a run from a step inside a branch is refused.
- **Acceptance criteria:**
  - A run killed during the solve of branch 3 continues with the same branches.
  - A run from the step after the branches shows every branch `reused`, and solves nothing.
  - A run from a step inside a branch is refused before anything runs.
  - No finished branch solves again, and no finished RECORD step in branch 3 runs again.
  - The replay raises no `DBOSUnexpectedStepError` for any order in which the branches end.
- **Depends on:** 3
- **Size:** M

### 5. (#2026) Read results, and collect them into a report

- **Goal:** a step reads values from a solve, and a collect step makes a report that stays
  with the run.
- **Scope:** `read_results`, `ComponentResult`, `Objective` (decision 10); `build_report`,
  `Report`, `ReportRow`, `build_frame`, `get_values`, `list_values`,
  `MissingReportValueError` (decisions 8, 11); the `reports` table on SQLite and PostgreSQL,
  `run.get_report` and `run.list_reports` (decision 9), in the next SQLite revision and
  the next PostgreSQL revision, which add the `reports` table; `PassOutputs`, and the
  collect of the passes of a loop over a list (decision 10).
- **Acceptance criteria:**
  - A report has one row for each branch, in list order.
  - A report of a loop over a list has one row for each pass.
  - A failed row holds its status and reason, and no values.
  - A step that needs every value fails on a row with none.
  - A report reads back after a restart, from both stores.
- **Depends on:** 3
- **Size:** L

### 6. (#2027) Read a report through the HTTP API

- **Goal:** a modeller reads the report of a collect step through the HTTP API.
- **Scope:** `GET /workflow-runs/{id}/report?step=<step key>`, its schema, and 404
  `workflow-report-not-found` (decision 14); the contract and the regenerated client. Not a
  page.
- **Acceptance criteria:**
  - The report of the grid price sweep has four rows, equal to `run.get_report` in Python.
  - A failed row has its status and its reason, and no values.
  - A step with no report answers 404 `workflow-report-not-found`, and an unknown run 404
    `workflow-run-not-found`.
  - The contract conformance scenario passes.
- **Depends on:** 5
- **Size:** S

### 7. (#2028) Draw branches and reports on the run page

- **Goal:** a workflow with branches reads into the JSON form and draws on the run page.
- **Scope:** the kind `branches`, its references and its plain values in the **read**
  direction of the JSON form; a status for each branch in `list_node_statuses`; on the run
  page, the branches group node, its strip of branches, the tone of `partially_succeeded`,
  and the report table of a collect node (decision 15). **The write direction is #1438's
  and the editor block is #1442's; decision 16 leaves both out.** This can be two stacked
  PRs, backend and frontend, if it grows past about 800 lines of non-test code.
- **Acceptance criteria:**
  - The JSON form of the proving workflow reads from its stored code.
  - The run page draws a strip of four branches, and the failed branch shows its reason.
  - A collect node that succeeded opens its report as a table.
- **Depends on:** 2, 6
- **Size:** M

### 8. (#2031) The proving workflow of milestone 3

- **Goal:** prove the milestone with the Seville grid price sweep, in a notebook.
- **Scope:** a notebook in `docs/examples/workflow` that builds the Seville network, runs
  the sweep over 80, 120, 160 and 200 EUR/MWh, shows the report, and compares each row
  with the same sweep in plain PyPSA. A BDD scenario with the stand-in solver of decision
  13. **The save through the HTTP API is #1438's and the run in the service is #1439's;
  decision 16 leaves both out.**
- **Acceptance criteria:**
  - The table has four rows, and each row is equal to PyPSA.
  - When one branch fails, the other three finish, and the run ends "partially succeeded".
    The table keeps four rows, and the failed row shows "failed" with its reason.
  - The notebook runs in CI.
- **Depends on:** 4, 5
- **Size:** M
