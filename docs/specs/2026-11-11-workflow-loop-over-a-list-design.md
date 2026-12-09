# Solve a study one year at a time, and run a workflow up to a step or from a step (milestone 2 of #817)

Owner: @thomaschristopherking

This epic is milestone 2 of the super epic #817.

- The build order is 1, 1b, 1c, 4, 5, 8, 2, 3, 6, 7, 9. The numbers of the milestones are names, not the order.
- The epic before it in the build order: #1442 (milestone 8).
- The epic after it in the build order: #1437 (milestone 3).
- All the epics, in build order: 1 #956, 1b #1458, 1c #1459, 4 #1438, 5 #1439, 8 #1442, 2 (this epic), 3 #1437, 6 #1440, 7 #1441, 9 #1443.

This epic holds the design. It is the source of the design until the first sub-issue's PR
commits it to `docs/specs/<YYYY-MM-DD>-workflow-loop-over-a-list-design.md`; after that the
spec is, and this body links to it.

The owner answered every decision on 2026-11-10. Five answers are not the first
recommendation: decisions 2, 4, 5 and 6, and a new follow-up to decision 3. Decision 2
raised decision 15. The `hold` label keeps the nightly routine away from this epic.

The owner changed the build order on 2026-11-04. The order is now 1, 1b, 1c, 4, 5, 8, 2, 3,
6, 7, 9, and the milestone numbers do not change. So milestone 2 builds after the JSON form
of a workflow, the HTTP API, the runs in the service and the editor. This epic adds the loop
over a list to each of them. Its proving workflow also saves through the HTTP API and runs in
the service, as #817 asks of each proving workflow from milestone 5 on.

## Milestone 2, from #817

This text is a copy of milestone 2 in #817. If the two disagree, #817 is correct.

**Capabilities:**

- A **loop over a list**, which gives each pass the output of the pass before it.
- A change step that slices the time axis to one year, and one that carries the built
  assets into the next year. Each asset keeps its build year and its lifetime.
- The engine logs the progress of each pass, so that a modeller can find where a long run
  failed.
- A modeller runs all the steps, runs up to a step, or runs from a step. A run from a step
  uses the saved outputs of the earlier steps as they are, even when an earlier step
  changed.

**Proving workflow:** the Seville data centre (`docs/examples/pypsa/example-3/`) over ten
years, with load growth from a variable. A loop over the years. Each pass:

- slices out its year;
- carries the solar and the batteries that earlier years built, each with its build year
  and its lifetime;
- solves.

An asset is available in a year when `build_year <= year < build_year + lifetime`. The
battery lifetime is 5 years, so that the test sees an asset retire.

**Done when:**

- A battery built in year 1 is available in years 1 to 5, and is gone in year 6.
- Each year is equal to the same loop written by hand in PyPSA.
- A run started from year 8 after a change to the load of year 8 solves only years 8 to 10.
  Years 1 to 7 show "reused from an earlier output".
- The workflow saves through the HTTP API and runs in the service, with the same results
  as the run from the notebook.
- The service stops during year 5 of the ten-year workflow. After the restart, the run
  continues at year 5, and does not solve years 1 to 4 again.

## Goal and scope

A modeller solves a long study one year at a time. The workflow loops over a list of
years. Each pass cuts the network to its year, solves it, and carries the assets that the
solve built into the network of the later years. A modeller can stop a run after a step,
and can start a new run from a step. The new run reuses the saved outputs of an earlier run
for each RECORD step before the start, and for each pass and each loop that ends before it. A
RECOMPUTE step before the start runs again (decision 8).

This epic builds on the decided decisions of #956 and on the milestone 1 spec. It assumes
that milestone 1 merges as the stack of #1169 holds it. Milestones 1b, 1c, 4, 5 and 8 also
build before this epic, and their decisions are Open. This epic makes these assumptions:

- The JSON form of a workflow is a tree of nodes, each with a `kind`, and a value is plain
  JSON with `$` references. This assumes options A of decisions 2 and 3 of the milestone 1b
  epic. Milestone 4 reads that form back into builder calls, as decisions 1 and 2 of the
  milestone 4 epic recommend.
- One function answers a status for each node and each pass, and a loop's node shows a strip
  of its passes. This assumes options A of decisions 10 and 11 of the milestone 1b epic.
- A client pages the steps of a run at `GET /api/workflow-runs/{id}/steps`, as decision 8 of
  the milestone 1b epic recommends.
- A run of a stored workflow starts at `POST /api/projects/{project}/workflows/{name}/runs`,
  and the service has only the steps that its image installs. This assumes the start route of
  the milestone 5 epic and option A of its decision 7.
- The editor edits the node kinds of milestones 1 and 1c, and shows any other kind
  read-only (the scope of the milestone 8 epic). So this epic adds the loop over a list to
  the editor.
- A loop over a list has no stop test, so this epic uses nothing of milestone 1c.

In scope:

- `for_each` in the fluent API, the generator, the parser and the engine;
- the step key of a pass of a loop over a list, and a status row for each pass;
- a step that lists the years of a network's time axis (decision 2);
- two built-in change steps: one cuts the time axis to one year, and one carries the built
  assets. Each reaches the PyPSA rules through the `Framework` port (decision 4);
- a log line for the progress of each pass and each recorded step;
- a run up to a step, and a run from a step that reuses an earlier run's outputs;
- the statuses "reused from an earlier output" and "stopped";
- the kind `for_each` and the reference `LoopItem()` in the JSON form, in both directions,
  in the graph view and in the editor;
- a run up to a step and a run from a step through the HTTP API, which moved here from the
  milestone 5 epic, because milestone 5 now builds first;
- the proving workflow of milestone 2, with its notebook and its test against plain PyPSA.
  It also saves through the HTTP API and runs in the service. It also checks the restart in
  year 5 that #817 names under milestone 5, because milestone 5 now builds before the
  ten-year workflow exists.

Each page, link and control that this epic adds to the frontend is a beta feature. It
shows only while beta mode is on (the milestone 1b epic, decisions 15 to 20).

Out of scope, and the milestone that adds it:

- branches, and a step that collects the outputs of passes into a report: milestone 3;
- an HTTP read of the progress log: no milestone yet. Decision 12 writes the log to the
  process log file only;
- a control on a node of the graph that starts a run from that node: no milestone yet. It is
  one button and one call of the run route, size S;
- the deletion of step outputs after the cache time: milestone 7. Decision 9 gives the
  rule that it must keep;
- run retention by plan: milestone 9. Decision 9 gives the rule that it must keep;
- a variable that holds a list: "Later" in #817. Decision 2 reads the years from the
  network instead;
- snapshot weightings: the gap "A network does not keep its snapshot weightings" in #817,
  and #1025. The proving workflow cuts whole hourly years, so every weighting is 1;
- PyPSA's own multi-period solve (`multi_investment_periods`): #1413. A multi-period solve
  is one solve, and #817 keeps it out of workflows.

## Sample code

This sample shows the decided options of decisions 1 to 15.

### The proving workflow in the fluent API

`LoopItem()` is the item of the pass, here the year (decision 1). `LoopInput()` is the
network that the pass starts from: the loop's start in pass 1, then the output of the pass
before. The network holds all ten years, so a pass reads its year from its own input. The
step `years-of-base` reads the list of years from the network's time axis (decision 2).

```python
from tz_ps_composer import Project
from tz_ps_workflow import LoopBody, LoopInput, LoopItem, Output, Var, Workflow
from tz_ps_workflow.steps import (
    Scale,
    add_built_assets,
    list_years,
    load,
    slice_year,
    solve,
    update_component,
)

wf = (
    Workflow("ten-years")
    .add_network_variable("base", framework="pypsa")
    .add_variable("load_growth", float, default=1.05)
    .add_step("load", load, Var("base"))
    .add_step("years-of-base", list_years, Output("load"))
    .add_for_each(
        "years",
        start=Output("load"),
        items=Output("years-of-base"),
        body=(
            LoopBody()
            .add_step("cut-year", slice_year, LoopInput(), year=LoopItem())
            .add_step("solve", solve)
            .add_step(
                "carry", add_built_assets, LoopInput(), Output("solve").network, year=LoopItem()
            )
            .add_step("grow-load", update_component, "Load", "demand", p_set=Scale(Var("load_growth")))
        ),
    )
    .write("ten_years.py")
)
```

In each pass:

1. `cut-year` keeps the timesteps of the year, and removes each asset that is not available
   in the year (decision 5).
2. `solve` solves the one-year network.
3. `carry` adds a fixed copy of each asset that the solve built, for example
   `battery-2025`, to the ten-year network of the pass input.
4. `grow-load` multiplies the load by 1.05. Its output is the input of the next pass, so
   year `k` has a load of `100 * 1.05 ** (k - 1)` MW.

### The module that the fluent API generates

```python
# ten_years.py, generated by tz_ps_workflow
from tz_ps_composer import Network
from tz_ps_models import NetworkRef
from tz_ps_workflow import for_each
from tz_ps_workflow.steps import (
    Scale,
    add_built_assets,
    list_years,
    load,
    slice_year,
    solve,
    update_component,
)


def ten_years(base: NetworkRef, load_growth: float = 1.05) -> None:
    load_output = load(base, id="load")
    years_of_base_output = list_years(load_output, id="years-of-base")
    for_each(
        years_pass,
        start=load_output,
        items=years_of_base_output,
        id="years",
        load_growth=load_growth,
    )


def years_pass(loop_input: Network, loop_item: int, load_growth: float) -> Network:
    cut_year_output = slice_year(loop_input, year=loop_item, id="cut-year")
    solve_output = solve(cut_year_output, id="solve")
    carry_output = add_built_assets(loop_input, solve_output.network, year=loop_item, id="carry")
    grow_load_output = update_component(
        carry_output,
        "Load",
        "demand",
        p_set=Scale(load_growth),
        id="grow-load",
    )
    return grow_load_output
```

A pass function of `for_each` returns the output of its last step. That output is the input
of the next pass, and the output of the last pass is the output of the loop.

### Run all the steps, and read each year

```python
run = wf.run(project="Demo", base=Project.get("Demo").get_network("seville-ten-years"))
await run
for status in run.list_step_statuses():
    print(status.step_key, status.status, status.item)
# load succeeded None
# years-of-base succeeded None
# years succeeded None            (the loop's own row)
# years/1 succeeded 2025          (one row for each pass, decision 3)
# years/1/cut-year succeeded None
# years/1/solve succeeded None
# ...
# years/10 succeeded 2034

year_6 = run.get_step_output("years/6/solve").network
print(year_6.find_component("StorageUnit", "battery-2025"))   # None: it retired after 2029
```

### Run up to a step

```python
first_part = wf.run(
    project="Demo", base=Project.get("Demo").get_network("seville-ten-years"), up_to="years/7"
)
await first_part
print(first_part.get_status())   # stopped, after 'years/7'
```

The run ends after pass 7. The loop row and the run show `stopped` (decision 11).

### Change the load of year 8, and run from year 8

The modeller adds a condition after the cut. It raises the load of the 2032 solve alone.
`update_component` changes the network that it gets, so the raise changes the cut network,
and not `loop_input`, which `carry` reads. The hand edit stays inside the grammar, so
`Workflow.load_module` reads it (#956 decision 24).

```python
def years_pass(loop_input: Network, loop_item: int, load_growth: float) -> Network:
    cut_year_output = slice_year(loop_input, year=loop_item, id="cut-year")
    if loop_item == 2032:
        if_2032_output = update_component(
            cut_year_output,
            "Load",
            "demand",
            p_set=Scale(1.2),
            id="raise-2032",
        )
    else:
        if_2032_output = cut_year_output
    solve_output = solve(if_2032_output, id="solve")
    ...
```

```python
changed = Workflow.load_module("ten_years.py")
again = changed.run_from(run, "years/8")    # the project and each value come from run
await again
for status in again.list_step_statuses():
    print(status.step_key, status.status)
# load reused
# years-of-base succeeded          (RECOMPUTE: it runs again, on the reused load)
# years succeeded
# years/1 reused
# ...
# years/7 reused
# years/8 succeeded
# years/8/cut-year succeeded
# years/8/raise-2032 succeeded
# years/8/solve succeeded
# ...
# years/10 succeeded
```

Passes 1 to 7 run no step. The engine reads the recorded output of pass 7 as the input of
pass 8 (decision 8). The new run names the earlier run's objects, and copies none
(decision 9).

### Save the workflow, and run it in the service

The save is the route of milestone 4, and the start is the route of milestone 5. This epic
adds the node kind `for_each` and the reference `{"$loop_item": {}}` to the JSON form. The
items are a reference to the output of `years-of-base`.

```http
POST /api/projects/Demo/workflows
Content-Type: application/json

{
  "title": "Seville over ten years",
  "workflow": {
    "name": "ten-years",
    "variables": [
      {"name": "base", "type": "NetworkRef", "framework": "pypsa"},
      {"name": "load_growth", "type": "float", "default": 1.05}
    ],
    "steps": [
      {"kind": "step", "id": "load", "step": "workflow.load",
       "input": {"$var": "base"}},
      {"kind": "step", "id": "years-of-base", "step": "workflow.list_years",
       "input": {"$output": "load"}},
      {"kind": "for_each", "id": "years",
       "start": {"$output": "load"},
       "items": {"$output": "years-of-base"},
       "body": [
         {"kind": "step", "id": "cut-year", "step": "workflow.slice_year",
          "input": {"$loop_input": {}}, "keywords": {"year": {"$loop_item": {}}}},
         {"kind": "step", "id": "solve", "step": "workflow.solve"},
         {"kind": "step", "id": "carry", "step": "workflow.add_built_assets",
          "input": {"$loop_input": {}},
          "keywords": {"solved": {"$output": "solve", "attributes": ["network"]},
                       "year": {"$loop_item": {}}}},
         {"kind": "step", "id": "grow-load", "step": "workflow.change",
          "keywords": {"component_type": "Load", "name": "demand",
                       "p_set": {"$scale": {"$var": "load_growth"}}}}
       ]}
    ]
  }
}
```

A run up to a step, and a run from a step, take optional fields in the body of the run route
(decision 7). A value that the body leaves out takes the earlier run's value (decision 10).

```http
POST /api/projects/Demo/workflows/ten-years/runs
Idempotency-Key: 5c1e9d7a-run-2
If-Match: "e72b40"
Content-Type: application/json

{
  "from_run_id": "3f2a9c0d5e",
  "from_step_key": "years/8"
}
```

```http
POST /api/projects/Demo/workflows/ten-years/runs
Idempotency-Key: 5c1e9d7a-run-3
If-Match: "e72b40"
Content-Type: application/json

{
  "values": {"base": {"project": "Demo", "name": "seville-ten-years"}},
  "up_to": "years/7"
}
```

The graph view of milestone 1b draws the loop over a list as one node with a strip of ten
passes. Each pass shows its item, and a reused pass shows the colour of `reused`. The count
of passes is known only when the loop starts (decision 2), so the strip fills in as the
passes start.

## Why this is not trivial

- **A loop body cannot read an output from before its loop.** A body reads only its own
  steps, `LoopInput()` and the variables
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_scopes.py:18-21`, `:31-33`) (milestone 1
  stack, #1169). So a pass cannot read the ten-year base network from the `load` step. The
  proving workflow carries the whole ten-year network from pass to pass, and each pass cuts
  its year from its own input.
- **The parser accepts only a step or `loop_until` as a call.**
  `_statement_parser.py:145-152` refuses any other call, and `_import_parser.py:29-43` knows
  only `Finished`, `NextPass` and `loop_until` from `tz_ps_workflow` (milestone 1 stack,
  #1169). `for_each` and `LoopItem` touch the builder, the scope check, the generator, the
  parser and the runtime.
- **A pass key is a context variable, and a step key has one part for each loop.**
  `build_step_key` and `set_pass_key` build `<loop key>/<pass>/<step id>`
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_engine.py:216`, `:239-251`) (milestone 1
  stack, #1169). `list_pass_statuses` (#1517) works out the status of a pass from the rows of
  its steps (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_pass_statuses.py:40-55`). A
  reused pass runs no step, so it would show `not_started`.
- **A recorded output finds its type from the last part of its key.**
  `StepOutputs.load_output` reads `self._output_types[step_key.rsplit("/", 1)[-1]]`
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_step_outputs.py:60-65`) (milestone 1
  stack, #1169). An output recorded under a pass key, such as `years/7`, has no step id in
  that place.
- **A RECOMPUTE step keeps no output.** Only a RECORD step goes through the recorder, and a
  RECOMPUTE step runs again on a replay (`_engine.py:125-139`) (milestone 1 stack, #1169).
  `slice_year`, `add_built_assets` and `update_component` are cheap, so they are
  RECOMPUTE, and the input of pass 8 is the output of a RECOMPUTE step.
- **DBOS checks the name of each recorded step on a replay.** `DbosStepRecorder` passes
  `StepOptions(name=<step key>)`, so a replay that meets another step at a recorded place
  raises (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/step_recorder.py:8-15`)
  (milestone 1 stack, #1169). A new recorded step in the engine changes what a replay meets,
  so it needs a new `APPLICATION_VERSION`
  (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/runtime.py:60-70`)
  (milestone 1 stack, #1169).
- **DBOS can fork a workflow, but not onto changed code.** dbos 3.3.0, the version in
  `backend/uv.lock:666`, has `DBOS.fork_workflow(workflow_id, start_step)`
  (`dbos/_dbos.py:2533-2544` at tag 3.3.0). It takes a step position, not a step key, and
  it keeps the workflow's inputs. A workflow run's only input is its run id
  (`runtime.py:449-453`) (milestone 1 stack, #1169), and the run id names the old code.
- **A variable cannot hold a list.** A variable holds a `NetworkRef`, `bool`, `int`,
  `float`, `str` or an `Enum` of a step module
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_types.py:16-25`) (milestone 1 stack,
  #1169). Decision 2 reads the years from the network, so no variable holds them.
- **A loop's first pass reads the output of the step before the loop.** `add_loop_until`
  takes no start (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_blocks.py:49-62`). With
  the years from a step (decision 2), the step before the loop gives the list of years, not
  the network. Decision 15 settles how the loop names its start.
- **No existing PyPSA package can hold a step.** A step module imports `step` from
  `tz_ps_workflow` and `Network` from `tz_ps_composer`
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/steps.py:23`, `:29`). `tz_ps_pypsa`,
  `tz_ps_reader_pypsa` and `tz_ps_solver_pypsa` sit below both in the layers contract
  (`backend/pyproject.toml:298-310`). The PyPSA rules need only `NetworkModel` and the PyPSA
  field names, which `tz_ps_pypsa` can reach.
- **A cut of the time axis exists.** `Network.slice_timesteps` cuts every series in memory,
  with no Python object for each number (`backend/src/tz_ps_composer/network.py:1084-1106`).
  `Project.slice_timesteps` cuts a stored network without a read
  (`backend/src/tz_ps_composer/project.py:799-833`). The `timesteps` setter refuses any
  change while a series is held (`network.py:1062-1082`).
- **A timestep is a text label.** `NetworkModel.timesteps` is `tuple[str, ...]`
  (`backend/libs/tz_ps_models/src/tz_ps_models/network.py:230`), and a datetime becomes its
  `isoformat` (`network.py:1063-1073`). A cut by calendar year must parse each label.
- **Composer keeps no snapshot weightings.** The reader leaves them out with a warning
  (`backend/libs/tz_ps_reader_pypsa/src/tz_ps_reader_pypsa/_projection.py:105-118`), and the
  solver sets only the snapshots
  (`backend/libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/statics.py:36-39`). A cut to a
  whole hourly year is correct. A cut to part of a year would weigh an annual capital cost
  against part of a year of operating cost.
- **No solve uses `build_year` or `lifetime`.** The PyPSA solve passes only five keyword
  options, and `multi_investment_periods` is not one
  (`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/solve_options.py:19-25`). So a step must remove
  a retired asset itself.
- **An unset `build_year` reads as PyPSA's 0.** The field defaults to `None` with the
  registry default 0, and `lifetime` to infinity
  (`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/models/generator.py:198-206`,
  `storage_unit.py:235-244`). The availability rule, applied to the extendable `battery`
  with a lifetime of 5, removes it from every year after year 5 of the calendar. So the rule
  must not apply to an extendable asset as it stands.
- **Every edit of a network drops its results, `p_nom_opt` included.** `add_or_replace`
  calls `clear_results_including` (`backend/libs/tz_ps_models/src/tz_ps_models/network.py:562-577`).
  `p_nom_opt` is an output field
  (`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/models/__init__.py:1052-1057`), and the solved
  handover carries it
  (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/_solved_document.py:30-49`)
  (milestone 1 stack, #1169). So `add_built_assets` reads every `p_nom_opt` from the solved
  network, and writes only into the other network.
- **`update_component` refuses a series.** It changes static values only
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/steps.py:100-114`, `:199-203`) (milestone
  1 stack, #1169). The example's load is the scalar `p_set=100`
  (`docs/examples/pypsa/example-3/build_the_data_centre_network.ipynb:106`), so `Scale`
  grows it with no new step.
- **The example's battery is not built with a lifetime of 5 years.** The battery costs
  770,000 EUR for each MW (`build_the_data_centre_network.ipynb:110-113`). At 5% over 5
  years, its annuity is 0.2310, so it costs about 177,900 EUR for each MW and year. One
  daily cycle of 4 MWh at 90% round trip replaces grid energy at 120 EUR/MWh. It saves at
  most 4 × 0.9 × 365 × 120 = 157,680 EUR for each MW and year. So year 1 builds no
  battery, and the first item of "Done when" cannot pass without a change (decision 14).
- **The grid import is fixed at 100 MW, and the load grows.** The grid has `p_nom=100`
  (`build_the_data_centre_network.ipynb:107`), and the load is 100 MW. With 5% growth, the
  load passes the grid's limit in year 2, and the solar profile is zero at night. So from
  year 2 the night load needs a battery, whatever its cost.
- **The example has one year, 2011.** The fixture script makes 8,760 hourly timesteps of
  2011 and a solar profile from a formula (`backend/ci_scripts/build_example_3_fixture.py:40-48`).
  Ten years from 2025 have 87,672 hours, because 2028 and 2032 are leap years.
- **Process logs in a notebook show WARNING and above only.** The console level defaults to
  `WARNING` (`backend/src/tz_ps_composer/logging_config.py:110`), and INFO goes to the file.
  The engine logs nothing for each step or pass today, only the end of a run
  (`_engine.py:294-309`) (milestone 1 stack, #1169). The log context holds `request`, `run`
  and `job` (`backend/libs/tz_ps_ports/src/tz_ps_ports/log_context.py:13-27`). A solve inside
  a workflow sets `run` to the solve's run id
  (`backend/libs/tz_ps_runner/src/tz_ps_runner/worker.py:259`).
- **The JSON form, the graph view and the editor know only the earlier kinds.** The JSON
  form has the kinds `step`, `condition`, `loop_until` and `finished_when` (the milestone 1b
  epic, decision 2), and milestone 1c adds its own. Each kind has a reader, a writer in
  milestone 4, a node in the graph view and a block in the editor. A `for_each` must reach all
  four, or a saved ten-year workflow cannot open in the browser.
- **The status function of milestone 1b knows no `reused` and no `stopped`.** It answers
  `not_started`, `skipped` and the status of each row (the milestone 1b epic, decision 10).
  Each new status reaches it, the enum of the contract and the colours of the graph.
- **The service installs the release wheel alone.** The image installs one wheel
  (`Dockerfile:61-66`). The release manifest lists each package and each entry point of that
  wheel (`backend/release/pyproject.toml:66-70`, `:95`) (milestone 1 stack, #1169). A new step
  package that is not in it is not in the service, and the run route refuses the workflow
  (the milestone 5 epic, decision 7).
- **The object store has no copy.** `ObjectStore` reads, writes, checks, discards and lists
  keys (`backend/libs/tz_ps_ports/src/tz_ps_ports/object_store.py:12-47`). A copy of a step
  output reads and writes each byte.
- **The notebooks in `docs/examples` run in CI.** The test finds every notebook, runs each
  cell with a limit of 900 seconds, and fails on an error output
  (`backend/tests/test_examples_notebooks.py:23-28`, `:100-118`). A notebook under
  `docs/examples/workflow/` gets no marker, so it runs on every pull request
  (`test_examples_notebooks.py:58-61`).

## Decisions

### 1. How a modeller writes a loop over a list: **Decided**

#956 decision 2 settles that a loop is one library call, with its body as its own
function. This decision settles the calls of the builder and the shape of the pass
function.

- **Option A: `add_for_each` with `LoopBody`, and `LoopItem()`.** The builder call is
  `add_for_each(id, items=..., body=LoopBody()...)`. The generated call is
  `for_each(<id>_pass, start=..., items=..., id=..., <variables>)`. The pass function takes
  `loop_input`, then `loop_item`, then the variables that it reads. It returns the output
  of its last step. `add_for_each` refuses a body that holds `set_finished_when`, and refuses
  an empty body.
  - The generator gains a second form of `_build_pass_function_lines` and
    `_build_loop_items` (`_generator.py:98-112`, `:151-164`) (milestone 1 stack, #1169).
  - `Scope` gains the item type beside `loop_input_type` (`_scopes.py:31-33`).
  - `for_each` needs a line under "The exceptions to every rule above" in
    `backend/CLAUDE.md`, as `loop_until` has, because it does not lead with a verb.
- **Option B: a separate body class, `ForEachBody`.** As A, but a type checker refuses
  `set_finished_when` in the body before a run. The modeller learns two body classes with
  the same calls.
- **Option C: one loop kind, `add_loop_until(..., items=...)`.** A loop over a list gets a
  `set_finished_when` that never holds, and its pass returns `Finished | NextPass`. The
  generated code says "until" for a loop that has no test. `on_limit` has no meaning for it.

**Recommendation:** A. One body class serves both loops, and the refusal of
`set_finished_when` is one check at `add_for_each`.

**Decided:** A, by @thomaschristopherking on 2026-11-10, in a design session.

### 2. Where the list of a loop comes from: **Decided**

- **Option A: a plain tuple in the code.** `items=(2025, ..., 2034)`. A plain value can
  already be a tuple (#956 decision 21). The items must be a non-empty tuple of one type of
  plain value that is not a collection. That type is the type of `LoopItem()`. A change
  to the years is a change to the code, so it makes a new code hash.
- **Option B: a variable that holds a tuple.** `add_variable("years", tuple[int, ...])`.
  `_types.py:16-25` gains a tuple of a variable type. Run values are JSON already, so the
  store needs no change. #817 lists "Variables that hold a list or an object" under "Later",
  so this brings a later item into milestone 2.
- **Option C: a range from two `int` variables.** `items=Range(Var("first_year"),
  Var("year_count"))`, generated as `items=range(first_year, first_year + year_count)`. The
  parser gains `range` and `+`, which no other part of the grammar needs.

- **Option D: a step reads the years from the network.** A built-in step
  `list_years(net) -> tuple[int, ...]` answers each calendar year of the network's time
  axis, in order. It parses each label as an ISO 8601 date, as `slice_year` does. The loop
  takes `items=Output("years-of-base")`, and `LoopItem()` takes the item type of that
  step's return type. A step can already return a tuple
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_outputs.py:40-45`), and the JSON form
  already has `$output`.
  - The list cannot disagree with the network. With A, B or C, a year that the network does
    not hold fails only at its own pass, after the earlier passes solve.
  - A change of `base` to a network of other years needs no edit. A network that holds only
    2025, 2030 and 2035 gives a five-year step.
  - The count of passes is known only when the loop starts. The graph view fills in the
    strip as the passes start, and a pass number beyond the list is refused only then.

**Recommendation:** A. The proving workflow fixes its years, and B stays the "Later" item
of #817.

**Decided:** D, by @thomaschristopherking on 2026-11-10, in a design session. The loop refuses an empty list with a typed error when it starts.

### 3. How a step key names a pass of a loop over a list: **Decided**

- **Option A: the pass number.** `years/8/solve`, as a pass of `loop_until`
  (`_engine.py:239-251`). The item is not in the key, so a modeller maps 8 to 2032.
- **Option B: the item.** `years/2032/solve`. The key is easier to read. The builder must
  refuse two equal items, and an item whose text holds `/`. A float item such as `0.1`
  makes a key part that differs from what a modeller types.
- **Option C: the pass number, and one row for each pass.** As A. Also, the engine writes a
  row for each pass, `years/8`, with its status and a new field `StepRecord.item` that holds
  the item as JSON. The row of a pass is `succeeded`, `failed`, `cancelled`, `stopped` or
  `reused`. It also applies to a pass of `loop_until`, with no item, so one rule holds for
  every pass. The milestone 1 scenarios that list statuses gain one row for each pass.

With option C, the strip of passes of the milestone 1b epic, decision 11, labels each pass
with its item from the pass row. With A or B, the graph has no item to show.

**Recommendation:** C. A run from a step and a run up to a step name a pass by its key. The
pass row shows "years 1 to 7 reused".

**Decided:** C, by @thomaschristopherking on 2026-11-10, in a design session.

#### 3a. Where the status of a pass comes from: **Decided**

`list_pass_statuses` (#1517) works out the status of a pass from the rows of its steps
(`_pass_statuses.py:40-55`). With decision 8 B, a reused pass runs no step, so it has no
step rows. The save of a pass's output writes the pass row anyway.

- **Option X: the pass row gives the item, `reused` and `stopped`, and the rest is worked
  out as today.** The row of a pass that ran keeps `succeeded`. For a pass whose solve is
  infeasible under `OnInfeasible.CONTINUE`, `list_step_statuses()` then shows the pass row
  `succeeded`, and `list_pass_statuses()` shows `infeasible`.
- **Option Y: the engine writes the final status of each pass in its row.** It writes
  `running` when the pass starts. When the pass ends, it applies the rules of
  `_pass_statuses.py` to what it recorded for the steps of the pass, and writes the result.
  The engine already records an infeasible step itself (`_engine.py:122-126`).
  `list_pass_statuses` reads the row. The rules move into the engine, and the code and the
  tests of #1517 change.

**Decided:** Y, by @thomaschristopherking on 2026-11-10, in a design session. The stored rows and the pass statuses then give one answer.

### 4. Where the two change steps live: **Decided**

`build_year`, `lifetime`, `p_nom_extendable` and `p_nom_opt` are PyPSA attributes. An
import contract in `backend/pyproject.toml` keeps `tz_ps_composer` free of every framework.
No contract stops `tz_ps_workflow` from naming one.

- **Option A: a new package, `tz_ps_workflow_pypsa`.** It holds a step module that the
  `tz_ps_workflow.steps` entry point announces, as a modeller's step library does (#956
  decision 4). It depends on `tz_ps_workflow` and `tz_ps_pypsa`, and can read the typed
  models. It needs a row in the layers contract above `tz_ps_workflow`, a `root_packages`
  entry, a coverage source, and its package and its entry point in the release manifest. The
  service has its steps only through that manifest (`Dockerfile:61-66`). A deployment with no
  PyPSA does not install it.
- **Option B: built-in steps in `tz_ps_workflow.steps`.** The steps name the PyPSA
  attributes as text, and refuse a network of another framework with a typed error. No new
  package. The built-in step module then holds one framework's rules.
- **Option C: the framework declares its build attributes.** A framework plug-in says which
  attributes hold the build year, the lifetime, the extendable flag and the optimised
  capacity of each component type. The steps stay built-in and work for any framework that
  declares them. This adds to the plug-in contract, in the direction of #1133.

- **Option D: the rules in `tz_ps_pypsa` behind the `Framework` port, and built-in steps.**
  No existing PyPSA package can hold a step (see "Why this is not trivial"). The port
  (`backend/libs/tz_ps_models/src/tz_ps_models/framework.py`) gains `supports_build_years`,
  `False` by default, `list_retired_assets(network, year)` and
  `build_carried_assets(solved, year)`, as `supports_constraints` and `check_constraints`
  are (`framework.py:220-273`). `tz_ps_pypsa` implements them with its typed models.
  - `slice_year`, `add_built_assets` and `list_years` are built-in steps in
    `tz_ps_workflow.steps`, named `workflow.*`. They ask `net.framework`, and refuse a
    framework whose `supports_build_years` is `False` with a typed error.
  - No new package and no release manifest entry. `tz_ps_workflow` imports no framework.
  - When Calliope implements the members, the steps and every saved workflow stay as they
    are.

**Recommendation:** A. It keeps the framework rule out of the built-in steps with no new
plug-in contract, and C stays open for a second framework.

**Decided:** D, by @thomaschristopherking on 2026-11-10, in a design session.

### 5. What the two change steps do: **Decided**

- **Option A: the cut also retires assets, and the carry only adds.**
  - `slice_year(net, year)` keeps each timestep whose label is in the calendar year `year`.
    It parses each label as an ISO 8601 date. It raises a typed error for a label that is
    not a date, and for a year with no timestep. It cuts through `Network.slice_timesteps`
    (`network.py:1084-1106`).
  - It answers a new network, and leaves `net` as it is. `Network.slice_timesteps` changes
    the network that it cuts, and the carry reads the uncut `net` of the pass.
  - It removes each non-extendable asset that is not available in `year`, by the rule of
    #817. An unset `build_year` reads as 0, and an unset `lifetime` as infinity.
  - It sets `build_year = year` on each extendable asset, so the rule never removes one.
  - `carry_built_assets(net, solved, year)` reads, from `solved`, each extendable asset
    with `p_nom_opt` above zero (`e_nom_opt` for a `Store`).
  - For each, it adds to `net` a copy of the same asset of `net`, named `<name>-<year>`.
    For a `Store`, the copy has `e_nom = e_nom_opt` and `e_nom_extendable = False`. For
    each other asset, it has `p_nom = p_nom_opt` and `p_nom_extendable = False`. Each copy
    has `build_year = year` and the asset's own `lifetime`.
  - The copy takes its series, for example `p_max_pu`, from `net`, so each series has one
    value for each timestep of the ten-year axis.
- **Option B: the carry also retires assets.** `carry_built_assets` removes each asset
  whose life ends before the next year. A pass does not know the next item, so the step
  takes `next_year` too, or assumes that the years follow each other. The cut is then a cut
  of the time axis alone.
- **Option C: a year by its position.** `slice_year(net, index)` keeps timesteps
  `[index * 8760, (index + 1) * 8760)`. It parses no label. A leap year moves every later
  year by 24 hours, and 2028 and 2032 are leap years.

**Recommendation:** A. The cut sees the year that it solves, so retirement needs no
knowledge of the next item.

**Decided:** A, with one change, by @thomaschristopherking on 2026-11-10, in a design session. The availability rule skips each extendable asset, and
`slice_year` writes no `build_year`. So the cut changes no value of an asset.

### 6. The names of the two steps: **Decided**

`tests/test_function_verbs.py` refuses a function that leads with a verb outside the table.
The step verbs are `check` and `tally` (`backend/CLAUDE.md`, "Step verbs") (milestone 1
stack, #1169).

- **Option A: verbs of the table.** `remove_other_years(net, year)` and
  `add_built_assets(net, solved, year)`. `add_` fits the carry. `remove_` says "take a
  member out", which describes only half of the cut.
- **Option B: two new step verbs, `slice` and `carry`.** `slice_year` and
  `carry_built_assets`, with the step names `pypsa.slice_year` and
  `pypsa.carry_built_assets`. These are the words of #817. Each new verb gets its row under
  "Step verbs", with the verb that it rejects.

- **Option C: one new step verb, `slice`, and `add_` from the table.** `slice_year(net,
  year)` and `add_built_assets(net, solved, year)`, with the step names
  `workflow.slice_year` and `workflow.add_built_assets` (decision 4). `add_` already means
  "attach a new member to a container that exists, and raise on a duplicate", which is what
  the carry does. `slice_` is not in the table: `Network.slice_timesteps` passes only through
  `backend/tests/function_verbs_allow_list.txt:40`.

**Recommendation:** B. The names use the words of #817, and a step verb binds only a
function with `@step`.

**Decided:** C, by @thomaschristopherking on 2026-11-10, in a design session. `list_years` takes the `list_` row of the table.

### 7. How a modeller asks for a run up to a step, or from a step: **Decided**

In each option, a key is a step key or a pass key. `Workflow.run` refuses, before anything
runs, a key whose step id is not in the workflow, and a pass number outside a list of
items.

- **Option A: three keywords of `Workflow.run`.** `up_to=`, `start_from=` and `reusing=`.
  Each one is a reserved name, so a variable cannot use it, as `solve_params` is (decision
  32 of the milestone 1 spec). A run with `start_from` and no `reusing` is refused only when
  it runs.
- **Option B: `up_to=` on `Workflow.run`, and a method `Workflow.run_from`.**
  `wf.run_from(earlier, "years/8", /, *, up_to=None, solve_params=None, **values)`. The
  earlier run is a required argument. Positional-only parameters reserve no name, so only
  `up_to` becomes reserved.
- **Option C: one keyword with an object.**
  `wf.run(part=RunPart(start="years/8", reusing=earlier, up_to=None))`. One reserved name.
  A modeller imports one more class.

In each option, the run route of the HTTP API takes the same three optional fields:
`up_to`, and `from_run_id` with `from_step_key`. The route refuses:

- a key that is not in the workflow, with 422 `step-key-not-found`;
- an earlier run of another stored workflow, with 422 `earlier-run-of-another-workflow`;
- an earlier run that has not ended, with 409 `earlier-run-not-ended`;
- an earlier run with no output that the start needs, with 422 `earlier-output-not-found`;
- an earlier run of a builder that no project stores, with 422 `earlier-run-not-stored`.
  A builder's code is in a notebook, so no stored version holds it, and
  `earlier-run-of-another-workflow` would send a reader to look for a workflow that is not
  there.

Each slug is a contract change. The capability of the milestone 5 epic for a start of a run
covers these fields, so this epic adds no capability.

**Recommendation:** B. A run from a step cannot exist without an earlier run, and the
signature says so.

**Decided:** B, by @thomaschristopherking on 2026-11-10, in a design session. `run_from` takes the project from the earlier run. With decision 2 D, the
count of passes is known only when the loop starts, so the engine refuses a pass number
beyond the list then, not before the run.

### 8. What a run from a step does with the steps before the start: **Decided**

In each option, `run_from` refuses an earlier run that has not ended, with a typed error.

- **Option A: a replay, as recovery does.** The engine runs the new module from the first
  step. Each RECORD step before the start answers the earlier run's output, with no call,
  and shows `reused`. Each RECOMPUTE step before the start runs again on the new code, and
  shows `succeeded`. No new record. In the proving workflow, years 1 to 7 show `cut-year`,
  `carry` and `grow-load` as `succeeded`. A RECOMPUTE step that changed gives a new
  output, which #817 says a run from a step must not use.
- **Option B: A, and each pass and each loop keeps its output.** The engine records the
  output of each pass under the pass key, and of each loop under the loop key.
  - A pass or a loop that ends before the start is reused whole. The engine does not call
    the pass function, reads the recorded output, and shows the row `reused`.
  - A start inside a pass, such as `years/8/solve`, replays the steps of pass 8 before it,
    as A does.
  - `run_from` refuses, before anything runs, an earlier run that holds no ended row for a
    pass or a RECORD step that the start needs.
  - Each pass writes one more output. In the proving workflow that is one ten-year network
    for each pass.
  - `StepOutputs.load_output` needs a type for a pass key and a loop key (`_step_outputs.py:60-65`).
  - The new recorded writes need the next `APPLICATION_VERSION` (`runtime.py:60-70`). It
    holds the record of each pass's and each loop's output, which a replay now meets.
- **Option C: DBOS's `fork_workflow`.** It forks the earlier run's durable workflow from a
  step position (`dbos/_dbos.py:2533-2544` at tag 3.3.0). It keeps the inputs, which are
  the old run id and so the old code. A step key is not a position, and a RECOMPUTE step
  has no position. It cannot meet "even when an earlier step changed".

**Recommendation:** B. Each pass and each loop that ends before the start, and each RECORD
step before it, then gives a saved output. A RECOMPUTE step before the start runs again, as in
A. The status rows show "years 1 to 7 reused", and no step of those passes runs again.

**Decided:** B, by @thomaschristopherking on 2026-11-10, in a design session.

### 9. Where a reused output lives: **Decided**

- **Option A: the new run names the earlier run's objects.** A reused record is the
  earlier run's JSON record, which names the earlier handover keys
  (`_step_outputs.py:101-105`). Nothing is copied. Milestone 7 deletes step outputs after
  the cache time, and milestone 9 keeps only the latest run on the free plan. Both must
  keep an output while a run names it, as #956 decision 11 keeps a code object while a run
  names its hash.
- **Option B: a copy into the new run.** The engine copies each reused output under the
  new run's prefix. `ObjectStore` has no copy (`object_store.py:12-47`), so each copy reads
  and writes each byte. A run from year 8 of the proving workflow copies seven ten-year
  networks. Each run then stands alone, and deletion needs no rule.

**Recommendation:** A. A run from a step is a frequent action, and A makes it cost no
storage. The rule for milestones 7 and 9 is one sentence.

**Decided:** A, by @thomaschristopherking on 2026-11-10, in a design session.

### 10. The values of a run from a step: **Decided**

The rule of #817 (2026-10-19) and #956 decision 14 is: "A run gives the values of the
workflow's variables. A variable with no value takes the default from the workflow's
code."

- **Option A: the same rule.** The modeller gives `base` again. A `NetworkRef` with no
  version pins to the version that is current now, which can differ from the version that
  the reused outputs read. A later `save(as_new_version_of=base)` then names a parent that
  the reused steps never read.
- **Option B: the earlier run's value for each variable with no value.** This refines #956
  decision 14 for a run from a step only. The new run reads the earlier values with
  `parse_run_values` (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_stored_runs.py:39-45`)
  (milestone 1 stack, #1169). A variable that the new code adds takes its default. A variable
  that the new code removes is left out.

Through the HTTP API, a value that the body of the run route leaves out follows the same
option.

**Recommendation:** B. The steps after the start then read the same values as the reused
steps, unless the modeller changes one by name.

**Decided:** B, by @thomaschristopherking on 2026-11-10, in a design session.

The run record keeps the names that the body gave a value for, in
`WorkflowRunRequest.given_variable_names`. A retry under one idempotency key compares those
names. A body that names a network takes the version that is current now. A body that
leaves the network out keeps the version that the earlier run pinned. So two requests that
differ only in that name ask for two versions, and the comparison must see the difference.
A run that the store held before it recorded the names is refused, because the store cannot
tell a given value from an inherited one.

### 11. The new statuses: **Decided**

#817 lists "reused from an earlier output". In each option `StepStatus` gains `reused`, and
a reused row names the earlier run in a new field, `StepRecord.reused_from_run_id`. This
decision settles how a run up to a step ends.

- **Option A: the run ends `succeeded`, with a note.** `get_status()` reads `succeeded,
  stopped after 'years/7'`. A loop that holds the stop ends `succeeded` too, although it ran
  7 of 10 passes. No new run status, so the graph view and the editor show one fewer.
- **Option B: a new status `stopped`.** `WorkflowRunStatus` and `StepStatus` gain
  `stopped`. The run and each loop around the stop end `stopped`. `stopped` is an end, so
  `is_terminal` is true (`backend/libs/tz_ps_models/src/tz_ps_models/workflow_run.py:15-25`).
  The graph view of milestone 1b and the editor of milestone 8, which build first, show one
  more status.

In each option, each new status reaches the status function of the milestone 1b epic,
decision 10, the enum in `contracts/openapi/core-api.yaml` and the colours of the graph view.

**Recommendation:** B. A loop that ran 7 of 10 passes must not read as `succeeded`.

**Decided:** B, by @thomaschristopherking on 2026-11-10, in a design session.

### 12. How the engine logs the progress of each pass: **Decided**

- **Option A: the process log, with two new context ids.** `set_log_context` gains
  `workflow_run` and `step` (`log_context.py:13-27`), and the format prints them
  (`logging_config.py:77`). The `run` id stays the solve's run id. The engine logs, at INFO,
  the start and the end of each pass with its item and seconds, and the end of each RECORD
  step. The end of a failed run, already a WARNING (`_engine.py:306-308`), names the step
  key and the item that failed. These lines go to the file. In a notebook only the WARNING
  shows, unless the modeller sets `logging.console_level` to `INFO`.
- **Option B: a log of the workflow run in the workflow run store.** A new table, as
  `run_log_lines` is for a solve, and `WorkflowRun.read_log()`. The service, which
  milestone 5 builds first, can show it through one more route. It holds what the status
  rows already hold, with times.
- **Option C: A and B.**

**Recommendation:** A. The status rows already show where a run failed, in a notebook and
in the service. The log serves the person who reads the file, with the same ids.

**Decided:** A, by @thomaschristopherking on 2026-11-10, in a design session.

### 13. What "equal to PyPSA" compares for each year: **Decided**

#956 decision 30 settled this for milestone 1. #817 says that the check does not compare
every dispatch value when the optimum is not unique. A battery's hourly dispatch is often
not unique.

- **Option A: the build, not the dispatch.** The check compares these for each year:
  - the objective, within 0.01 EUR;
  - the `p_nom_opt` of `solar` and `battery`, within 1e-6 MW;
  - the list of assets in the year's network: each name, `p_nom` within 1e-6 MW, and
    `build_year` and `lifetime` exactly.

  Results are matched by name.
- **Option B: A, and the hourly dispatch.** As A, and the dispatch of `grid` and `solar` in
  each hour, matched by time label, within 1e-6 MW. A tie between grid and battery in one
  hour fails the check with no fault in the workflow.

**Recommendation:** A. It checks what the milestone adds, the build and the retirement,
and leaves out values that a tie can move.

**Decided:** A, by @thomaschristopherking on 2026-11-10, in a design session.

### 14. How year 1 builds a battery with a lifetime of 5 years: **Decided**

With the example's costs, a battery with a lifetime of 5 years is never built (see "Why
this is not trivial"). So "a battery built in year 1" needs a change to the data.

- **Option A: a lower battery cost.** The proving network sets the battery's
  `overnight_cost` to, for example, 400,000 EUR for each MW. The annuity over 5 years is
  then about 92,400 EUR for each MW and year, below the value of a daily cycle. The other
  costs stay as in example-3.
- **Option B: a higher grid price.** The grid's `marginal_cost` goes from 120 to 200
  EUR/MWh. A daily cycle then saves up to 262,800 EUR for each MW and year. Every year
  builds more solar too, so the study is less like example-3.
- **Option C: a capital cost from 25 years, and a lifetime of 5 years for retirement.** The
  network gives `capital_cost` from the 25-year annuity, as the fixture script does
  (`build_example_3_fixture.py:57-59`), and `lifetime = 5`. The battery is then cheap for
  its short life, so the economics are not consistent.

- **Option D: a grid import below the load in year 1.** The grid's `p_nom` goes from 100
  to 90 MW. The night load of year 1 then needs at least 10 MW from the battery, for about
  13 hours. Every cost stays as in example-3, and the battery is built for its capacity in
  every year.

In each option, the notebook asserts that year 1 builds a battery above 1 MW, before it
checks the retirement.

**Recommendation:** D. It changes one number, keeps every cost of example-3, and makes the
battery necessary, so the result does not depend on a cost balance.

**Decided:** D, by @thomaschristopherking on 2026-11-10, in a design session.

### 15. How a loop over a list names its start: **Decided**

Raised on 2026-11-10 by decision 2 D. `add_loop_until` takes no start: its first pass reads
the output of the step before the loop (`_blocks.py:49-62`). In the proving workflow, the
step before the loop is `years-of-base`, whose output is the list of years, not the network.

- **Option A: an optional `start=` on `add_for_each`.** `add_for_each("years",
  start=Output("load"), items=Output("years-of-base"), body=...)`. With no `start`, the
  first pass reads the output of the step before the loop, as `add_loop_until` does. The
  generated `for_each` call already names `start=`, so the generated code does not change.
  The two loop kinds differ by one keyword until `add_loop_until` gets it too.
- **Option B: `list_years` takes a `NetworkRef`, and runs before `load`.**
  `.add_step("years-of-base", list_years, Var("base"))`, then `load`, then the loop. No
  new keyword. The years then come from the stored network, not from the network that the
  loop starts from, so a step before the loop that changes the time axis is not seen.

**Recommendation:** A. The list and the start then come from the same network.

**Decided:** A, by @thomaschristopherking on 2026-11-10, in a design session.

## Changes by package

- `backend/libs/tz_ps_workflow`:
  - `add_for_each`, `LoopItem` and `for_each`, in the builder, the scope check, the
    generator and the parser, with the items from a step output and the start of decision
    15;
  - the built-in steps `list_years`, `slice_year` and `add_built_assets`;
  - a row for each pass, whose final status the engine writes (decision 3a). The rules of
    `_pass_statuses.py` move into the engine, and `list_pass_statuses` reads the row. A run
    from a step writes no row for a pass of a loop it reuses whole, so the node and the pass
    reads take the count of those passes, and the item of each one, from the run that
    recorded them;
  - the log lines with their context;
  - `Workflow.run(up_to=...)` and `Workflow.run_from(...)`;
  - the engine stops after a step, reuses the earlier run's outputs, and records the output
    of each pass and each loop;
  - `StepOutputs` reads a record of another run, and the output of a pass key.
- `backend/libs/tz_ps_models`, the `Framework` port: `supports_build_years`,
  `list_retired_assets` and `build_carried_assets`, with defaults, as
  `check_constraints` has.
- `backend/libs/tz_ps_pypsa`: the PyPSA form of the three members, with the availability
  rule and the copy of each built asset.
- `backend/libs/tz_ps_models`: `StepStatus.REUSED` and `StepStatus.STOPPED`;
  `WorkflowRunStatus.STOPPED`; `StepRecord.item` and `StepRecord.reused_from_run_id`;
  `WorkflowRunRequest` gains `up_to_step_key`, `from_run_id` and `from_step_key`.
- `backend/libs/tz_ps_ports`: the `workflow_run` and `step` ids in the log context.
- `backend/libs/tz_ps_workflow`, for the JSON form: the kind `for_each` and the reference
  `$loop_item`, in the read of the milestone 1b epic and the write of the milestone 4 epic;
  the item of each pass and the new statuses in the status of each node.
- `backend/libs/tz_ps_datawarehouse`: the new columns of `workflow_runs` and
  `workflow_steps`, each field its own column. The next SQLite revision and the next
  PostgreSQL revision hold them: `up_to_step_key`, `from_run_id` and `from_step_key` on
  `workflow_runs`, and `item` and `reused_from_run_id` on `workflow_steps`. The rung that
  merges takes the next free number, because other stacks take revisions too.
- `backend/libs/tz_ps_http`: the fields `up_to`, `from_run_id` and `from_step_key` of the
  run route, the four problem types of decision 7, and `item` and `reused_from_run_id` in
  each item of the paged list of steps.
- `contracts/openapi/core-api.yaml`: the kind `for_each`, the reference `$loop_item`, the
  statuses `reused` and `stopped`, the new fields and the four problem types.
- `frontend`: the node of a loop over a list in the graph view, with the item on each pass of
  its strip; the colours of `reused` and `stopped`; the block of a loop over a list and the
  choice of `LoopItem()` in the editor.
- `backend/libs/tz_ps_durable_runner`: the next `APPLICATION_VERSION`. It holds the new
  recorded step for the output of each pass and each loop. PR #1227 of #1197 already takes
  12, so the rung that merges takes the next free number.
- `backend/src/tz_ps_composer`: the log format prints the two new ids.
- `backend/CLAUDE.md`: `for_each` under "The exceptions to every rule above"; the step
  verb `slice`; the rules of a run from a step under "Workflow runs".
- `docs/examples/workflow/`: the proving workflow's notebook.
- `backend/tests/features`: the scenarios of a loop over a list, a run up to a step and a
  run from a step.
- `backend/tests/test_examples_notebooks.py`: the tolerances of decision 13 for the new
  notebook.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| `add_for_each` generates the expected module, and the module reads back into the same graph and generates the same file | round-trip tests for the proving workflow, through `Workflow.write` and `Workflow.load_module` |
| Generated code passes `ruff format --check` and `ruff check --select I` | generator tests |
| `add_for_each` refuses a list of two types, a body with `set_finished_when` and `LoopItem()` outside a loop over a list | builder tests |
| A pass reads its item and the output of the pass before it, and the loop's output is the last pass's output | BDD: a loop over a list |
| Each pass has a row with its item and its final status, and each step key holds the pass number | the same |
| A loop over a list refuses an empty list with a typed error when it starts | engine tests |
| A pass whose solve is infeasible under `OnInfeasible.CONTINUE` has the row `infeasible`, and `list_pass_statuses` answers the same | engine tests |
| A run from a step after a loop shows each pass of that loop, as `reused`, with the item the earlier run recorded | engine tests, and BDD: the nodes of a run from a step |
| `list_years` answers the years of the time axis in order, and refuses a label that is not a date | step tests through the plain call of the step |
| `slice_year` keeps the 8,784 timesteps of 2028 in a new network, leaves its input as it is, and refuses a label that is not a date | the same |
| `slice_year` removes a non-extendable asset outside its life, and keeps each extendable asset | the same |
| `add_built_assets` adds `<name>-<year>` with `p_nom_opt` (`e_nom_opt` for a `Store`), the year and the lifetime, skips an asset with no capacity, and raises when the name exists | the same |
| Each of the three steps refuses a network whose framework does not support build years, with a typed error | the same, with a Calliope network |
| A battery built in year 1 is available in years 1 to 5, and is gone in year 6 | BDD: a loop over a list; and the notebook |
| Each year is equal to the same loop written by hand in PyPSA (decision 13) | the notebook, run in CI by `backend/tests/test_examples_notebooks.py` |
| A run up to `years/7` ends `stopped` after pass 7, with the loop row `stopped`, and runs no step of pass 8 | BDD: run up to a step and from a step |
| A run started from year 8 after a change to the load of year 8 solves only years 8 to 10 | the same, which counts the solve runs in the run store; and the notebook |
| Years 1 to 7 show "reused from an earlier output", and each reused row names the earlier run | the same |
| A run from a step reads its reused outputs from the earlier run's objects, and writes no copy | engine tests that list the keys under `workflow-run/<new run id>/` |
| A variable with no value in a run from a step takes the earlier run's value | engine tests |
| `run_from` refuses an earlier run that has not ended, and one that holds no output that the start needs | the same |
| `up_to` and `run_from` refuse a key that is not in the workflow, before anything runs | the same |
| A pass number beyond the list is refused when the loop starts | the same |
| A run from a step that is killed during pass 9 continues after a restart, and solves no pass again | durable tests, in a child process that is killed and started again |
| The log file holds a line for the start and the end of each pass, with the workflow run id, the step key and the item | engine tests with a log capture |
| A `for_each` with `LoopItem()` reads into the JSON form, and the JSON form writes back the same generated module | round-trip tests through the read of the milestone 1b epic and the write of the milestone 4 epic |
| The graph view draws a loop over a list with one pass for each item, and shows `reused` and `stopped` | frontend component tests, and an end-to-end test that opens the proving run |
| The editor adds a loop over a list that reads `LoopItem()`, and its save stores the code that the fluent API makes | frontend end-to-end test, compared with `Workflow.write` |
| The run route takes `up_to`, `from_run_id` and `from_step_key`, and answers each problem type of decision 7 | BDD HTTP scenarios |
| The proving workflow, saved through the HTTP API, reads back as the code that the fluent API makes | the same |
| The proving workflow, run in the service, gives the same results as the run from the notebook | BDD HTTP scenario, and the notebook of the proving workflow |
| The service stops during year 5 of the ten-year workflow; after the restart, the run continues at year 5, and does not solve years 1 to 4 again (#817, milestone 5) | a test that runs `tz-ps-composer serve` in a child process, stops it while `years/5/solve` runs, and starts it again, as decision 10 of the milestone 5 epic recommends |
| With beta mode off, the frontend shows none of the pages, links and controls of this epic | Vitest tests of each beta gate |
