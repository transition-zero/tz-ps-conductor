# Watch a workflow run in the browser (milestone 1b of #817)

Owner: @thomaschristopherking

This epic is milestone 1b of the super epic #817.

- The build order is 1, 1b, 1c, 4, 5, 8, 2, 3, 6, 7, 9. The numbers of the milestones are names, not the order.
- The epic before it in the build order: #956 (milestone 1).
- The epic after it in the build order: #1459 (milestone 1c).
- All the epics, in build order: 1 #956, 1b (this epic), 1c #1459, 4 #1438, 5 #1439, 8 #1442, 2 #1436, 3 #1437, 6 #1440, 7 #1441, 9 #1443.

This epic holds the design. It is the source of the design until the first sub-issue's PR
commits it to `docs/specs/2026-11-04-watch-a-workflow-run-design.md`; after that the spec is,
and this body links to it.

The owner decided every decision below on 2026-11-04. Each recommendation is Claude's, and
each **Decided** line is the owner's. The `hold` label keeps the nightly routine away from
this epic.

## Milestone 1b, from the owner's change of 2026-11-04

The owner added this milestone on 2026-11-04. It builds after milestone 1 and before
milestone 1c. The new build order is 1, 1b, 1c, 4, 5, 8, 2, 3, 6, 7, 9.

### Milestone 1b. Watch a workflow run in the browser

**Capabilities:**

- A modeller starts a run of a workflow in a Jupyter notebook, and watches the run in the
  browser.
- The browser shows the workflow of the run as a read-only graph of steps. The server draws
  the graph from the run's stored code.
- The status of each step shows on its node. A loop shows the status of each pass. The page
  polls until the run ends.
- A runs page lists the workflow runs, newest first, with the status of each run.
  (Decision 13: the runs of a project show on the project's page.)
- The server and the notebook use the same storage: the desktop app, or a local `make dev`.
  The hosted service shows no notebook run until milestone 5.
- Every workflow page shows on every server, with no beta mode (decision 27).
- The sidebar shows the workflows of each project under the project, and a click opens the
  latest run (decision 26).

**Proving workflow:** the workflow of milestone 1, started in a notebook and watched in the
browser.

**Done when:**

- The run page shows the graph of the workflow of milestone 1: load, check, the loop with
  solve and change, and save.
- During the run, each node shows its status, and the loop shows each pass when it ends.
- At the end, passes 1 to 4 show infeasible, each with its reason, and pass 5 shows
  succeeded. The save shows succeeded.
- With a pass limit of 3, the loop shows "completed, not converged", and the steps after it
  show not started.
- A network with no `gas` generator shows the check as failed, with its reason, and every
  later step as not started.
- The graph of a run is the same for the same workflow, whatever form its fluent calls took.

If this text and #817 disagree, #817 is correct.

## Goal and scope

A modeller runs a workflow in a notebook, as milestone 1 allows, and names its project. They
open the browser on the same storage, find the run on the project's page, and watch it. The
run page draws the workflow as a graph of steps from the code that the run stored. Each node
shows its status, and each loop shows its passes. The page polls the server until the run
ends. No page in this milestone starts, stops or changes a run or a workflow.

In scope:

- three changes to the code of milestone 1 (decision 25): a grouped step argument is a
  Pydantic model, not a tuple (decision 3); a step takes an optional `description=`
  (decision 4); a run records its project and its workflow name (decisions 9, 23 and 24);
- the public graph types of `tz_ps_workflow`, and the reads `read_run_graph` and
  `bind_arguments` (decision 21);
- a function in `tz_ps_workflow` that answers a status for each node and each pass of a run,
  and the methods `WorkflowRun.list_node_statuses` and `list_pass_statuses` that call it with
  the graph that the run stored (decision 10);
- a module in `tz_ps_http` that turns a workflow graph into its JSON form, in the read
  direction only (decisions 2, 3 and 6);
- the HTTP reads of workflow runs: the runs of a project, one run, the paged list of its steps
  and passes, its graph and the status of each node, with 404 `workflow-run-not-found` and
  409 `workflow-run-unreadable`;
- the frontend: the runs of a project on the project's page, and the read-only graph of one
  run with the status of each node and each pass, and the code beside it, in light and dark;
- the node kinds of milestone 1: a step, a condition, a loop until a test passes, and its
  "finished when" test;
- the proving workflow of milestone 1, started in a notebook and watched in the browser.

Out of scope, and the milestone that adds it:

- the node kinds of custom constraints and custom loop tests: milestone 1c. It adds them to
  the JSON form and to the graph view;
- the write direction of the JSON form (JSON to builder calls), and the save of a workflow:
  milestone 4. It accepts the JSON form that this epic answers;
- a start and a cancel of a run over HTTP, the list of the runs of one stored workflow, and the
  workflow that a run started from: milestone 5. It adds a capability for workflow runs
  (decision 12);
- a workflow that has not run, in the browser: milestone 4, which stores workflows. The
  converter and the graph view of this epic take any workflow graph (decision 22);
- the editor, the step list (`GET /api/workflow-steps`) and the layout that a modeller
  chooses: milestone 8 (decision 4);
- the node kinds of a loop over a list, of branches and of a collect step: milestones 2 and 3.
  Each adds its kinds to the JSON form and to the graph view;
- the preview of a step output: milestone 7;
- the note about the plan on the runs page: milestone 9;
- notebook runs in the hosted service: milestone 5. The hosted service has its own storage.

## Sample code

### Start a run in a notebook

This is the workflow of milestone 1, as its proving notebook builds and runs it
(`docs/examples/workflow/raise_the_gas_until_the_solve_is_feasible.ipynb`, sections 2 and 3,
milestone 1 stack, #1169), with the changes of decisions 3 and 24. The notebook writes to a
temporary storage root, as every example notebook does. To watch its run in the browser,
point the server at that root.

```python
from tz_ps_composer import Project
from tz_ps_models import NetworkRef
from tz_ps_workflow import LoopBody, LoopInput, Output, Var, Workflow
from tz_ps_workflow.steps import (
    Add, ComponentId, OnInfeasible, check_predicate, load, save, solve, update_component,
)

wf = (
    Workflow("raise-gas")
    .add_variable("base", NetworkRef)
    .add_variable("step_mw", float, default=20.0)
    .add_variable("max_passes", int, default=10)
    .add_step("load", load, Var("base"))
    .add_step(
        "check-gas", check_predicate,
        has_component=ComponentId(component_type="Generator", name="gas"),
    )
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
)

run = wf.run(project="Demo", base=Project.get("Demo").get_network("short-of-supply"))
await run   # the run shows on the page of the project Demo
```

`check_predicate` takes a Pydantic model, `ComponentId`, in place of the tuple
`("Generator", "gas")` (decision 3). `project` is a keyword of `Workflow.run`, as
`solve_params` is, so no variable can take that name (decision 24).

### List the runs of a project

This sample shows decisions 7, 9 and 13.

```http
GET /api/projects/Demo/workflow-runs?limit=50&offset=0
```

```json
{
  "items": [
    {
      "id": "3f2a9c0d5e",
      "name": "raise-gas",
      "project": "Demo",
      "status": "running",
      "note": null,
      "submitted_at": "2026-11-20T09:00:00Z",
      "started_at": "2026-11-20T09:00:01Z",
      "finished_at": null
    }
  ],
  "total": 1,
  "limit": 50,
  "offset": 0
}
```

`name` and `project` come from two new columns of the run, `workflow_name` and `project`
(decisions 9 and 23). A run from before them has no name. The page uses `id` in the link to
the run, and shows no run id.

### Read one run, and its graph

This sample shows decisions 2, 3, 4 and 5.

```http
GET /api/workflow-runs/3f2a9c0d5e/graph
```

```json
{
  "id": "3f2a9c0d5e",
  "name": "raise-gas",
  "project": "Demo",
  "code": "# raise_gas.py, generated by tz_ps_workflow\nfrom tz_ps_composer import Network\n...",
  "workflow": {
    "name": "raise-gas",
    "variables": [
      {"name": "base", "type": "NetworkRef"},
      {"name": "step_mw", "type": "float", "default": 20.0},
      {"name": "max_passes", "type": "int", "default": 10}
    ],
    "steps": [
      {"kind": "step", "id": "load", "step": "workflow.load",
       "input": {"$var": "base"}},
      {"kind": "step", "id": "check-gas", "step": "workflow.check",
       "keywords": {"has_component": {"component_type": "Generator", "name": "gas"}}},
      {"kind": "loop_until", "id": "raise-loop",
       "max_passes": {"$var": "max_passes"}, "on_limit": "stop",
       "body": [
         {"kind": "step", "id": "solve", "step": "workflow.solve",
          "keywords": {"on_infeasible": "continue"}},
         {"kind": "finished_when",
          "condition": {"$output": "solve", "attributes": ["is_feasible"]},
          "value": {"$output": "solve", "attributes": ["network"]}},
         {"kind": "step", "id": "raise", "step": "workflow.change",
          "input": {"$loop_input": {}},
          "keywords": {"component_type": "Generator", "name": "gas",
                       "p_nom": {"$add": {"$var": "step_mw"}}}}
       ]},
      {"kind": "step", "id": "save", "step": "workflow.save",
       "keywords": {"as_new_version_of": {"$var": "base"}}}
    ]
  },
  "step_descriptions": {
    "workflow.load": {"version": 1, "label": "Load", "group": "Storage",
                      "description": "<one sentence for the modeller>"},
    "workflow.check": {"version": 1, "label": "Check", "group": "Model", "description": "..."},
    "workflow.solve": {"version": 1, "label": "Solve", "group": "Model", "description": "..."},
    "workflow.change": {"version": 1, "label": "Change", "group": "Model", "description": "..."},
    "workflow.save": {"version": 1, "label": "Save", "group": "Storage", "description": "..."}
  },
  "values": {
    "base": {"project": "Demo", "name": "short-of-supply", "version_id": "9a3f11"},
    "step_mw": 20.0,
    "max_passes": 10
  }
}
```

The `workflow` part is the JSON form that milestone 4 later accepts for a save. A step has
`input` only when it reads something other than the output of the step before it. The
server binds each call to the step's signature, so `component_type` and `name` are keywords
here, although the fluent call gave them by position. A Pydantic model gives its fields as
the keys of an object, and an enum member gives its value (decision 3). A node shows the
step's `label`, or the step name when the label is `None`, and shows `description` when
the pointer is on the step name (decision 4).

A run whose code the server cannot read answers 409 (decision 5):

```json
{
  "type": "workflow-run-unreadable",
  "title": "The server cannot read the code of this run",
  "detail": "no tz_ps_workflow.steps entry point announces the module 'acme_steps' ..."
}
```

### Turn the graph into JSON in the HTTP package

This sample shows decisions 6 and 21. The module in `tz_ps_http` walks the public graph
types of `tz_ps_workflow`. Milestone 4 adds the write direction to the same module, through
the fluent API.

```python
# tz_ps_http/workflow_forms.py
from tz_ps_workflow.graph import ConditionStep, LoopStep, Step, StepCall, WorkflowGraph


def build_workflow_form(graph: WorkflowGraph) -> WorkflowForm:
    return WorkflowForm(
        name=graph.name,
        variables=[build_variable_entry(variable) for variable in graph.variables],
        steps=[build_node(step) for step in graph.steps],
    )


def build_node(step: Step) -> WorkflowNode:
    match step:
        case StepCall():
            return build_step_node(step)
        case LoopStep():
            return build_loop_until_node(step)
        case ConditionStep():
            return build_condition_node(step)
```

### Poll the status of each node

This sample shows decisions 8 and 10.

```http
GET /api/workflow-runs/3f2a9c0d5e/nodes
If-None-Match: "n-41"
```

```json
{
  "status": "running",
  "nodes": [
    {"step_key": "load", "step_id": "load", "passes": [], "status": "succeeded"},
    {"step_key": "check-gas", "step_id": "check-gas", "passes": [], "status": "succeeded"},
    {"step_key": "raise-loop", "step_id": "raise-loop", "passes": [], "status": "running"},
    {"step_key": "raise-loop/1/solve", "step_id": "solve", "passes": [1], "status": "infeasible",
     "detail": "<the reason that the solve gives>"},
    {"step_key": "raise-loop/1/raise", "step_id": "raise", "passes": [1], "status": "succeeded"},
    {"step_key": "raise-loop/2/solve", "step_id": "solve", "passes": [2], "status": "running"},
    {"step_key": "raise-loop/2/raise", "step_id": "raise", "passes": [2], "status": "not_started"},
    {"step_key": "save", "step_id": "save", "passes": [], "status": "not_started"}
  ]
}
```

The rows that the server reads come from the paged listing of decision 8:

```http
GET /api/workflow-runs/3f2a9c0d5e/steps?limit=100&offset=0
```

### What the modeller sees

This sample shows decisions 1, 11 and 13.

The page of the project Demo:

```text
  Demo
  [network icon]    short-of-supply   network
  [network icon]    base-2030         network
  [workflow icon]   raise-gas         workflow run · Running · 20 Nov, 09:00
```

The run page:

```text
  Demo > raise-gas · Running · 0:42

  ( Variables: base = Demo/short-of-supply, step_mw = 20.0, max_passes = 10 )

  [ Load            load      ]  succeeded   <- base
            |
  [ Check           check-gas ]  succeeded
            |
  +-- Loop until    raise-loop ---- pass limit: max_passes ---- passes: (1)(2) ---------+
  |   loop input                                                                       |
  |       |                                                                            |
  |   [ Solve       solve     ]  running                                               |
  |       |  finished when solve.is_feasible, with solve.network                       |
  |   [ Change      raise     ]  not started   <- loop input                           |
  +------------------------------------------------------------------------------------+
            |
  [ Save            save      ]  not started   <- base

  [ Code ]  the stored code, read-only
```

Pass 2 runs, so it is selected, and the body's nodes show the statuses of pass 2. The graph
view takes the JSON form, and the statuses are a layer on it, so milestone 4 draws a stored
workflow with the same view (decision 22).

### The poll in the frontend

The page polls as the run page polls a network run today
(`frontend/src/features/runs/run-page.tsx:80-87`). The feature keeps only its map from a
status to a tone (`frontend/CLAUDE.md:204`, `frontend/src/ui/components/status.tsx:8-23`).

```ts
function nodeStatusesQueryOptions(id: string) {
	return getListWorkflowRunNodesSuspenseQueryOptions(id, {
		query: {
			refetchInterval: ({ state }) =>
				isWorkflowRunInFlight(state.data) ? RUN_POLL_MS : false,
		},
	});
}

const TONE: Record<NodeStatus, Tone> = {
	not_started: "muted",
	running: "active",
	succeeded: "success",
	infeasible: "warning",
	not_converged: "warning",
	failed: "danger",
	cancelled: "neutral",
	skipped: "muted",
};
```

## Why this is not trivial

- **A run does not name its workflow.** `WorkflowRunRequest` holds the code hash, the values,
  the steps and the solve params alone
  (`backend/libs/tz_ps_models/src/tz_ps_models/workflow_run.py:88-101`, milestone 1 stack,
  #1169). The `workflow_runs` table has no name column
  (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/sqlite/_migrations/versions/0012_record_a_workflow_run.py:19-30`,
  milestone 1 stack, #1169). The header of the stored code names the file, which the run
  builds from the workflow name
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_launch.py:36`, milestone 1 stack, #1169).
- **The run store cannot list runs.** `WorkflowRunStore` reads one run, lists one run's steps,
  and lists the unowned live runs, but has no paged list of all runs
  (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/workflow_run_store.py:15-75`,
  milestone 1 stack, #1169). The table has no index on `created_at` (`0012_...py:19-30`).
- **The graph comes from the stored code, by its hash.** A run writes its module under the
  SHA-256 of its text, and records the hash (`_launch.py:36-47`, `_stored_code.py:19-25`,
  milestone 1 stack, #1169). A read checks the hash again (`_stored_code.py:28-41`).
- **A parse imports step modules, and runs no code.** `load_stored_run` reads the text and
  parses it into a graph (`_stored_runs.py:39-46`, milestone 1 stack, #1169). Only
  `load_entry_function` runs the text with `exec` (`_stored_runs.py:57-62`). The parser
  refuses a module that no `tz_ps_workflow.steps` entry point announces
  (`_import_parser.py:81-92`, milestone 1 stack, #1169). So the server can draw a run only
  when it installs the step packages that the notebook used.
- **The graph holds functions, not names.** A `StepCall` holds the Python function and the
  arguments as the fluent call gave them (`_graph.py:27-43`, milestone 1 stack, #1169). The
  registry knows each function's step name, label and group (`_registry.py:23-33`). A read
  can bind a call to its signature (`_arguments.py:60-64`, milestone 1 stack, #1169).
- **Some nodes have no status row.** A condition and a "finished when" test are plain `if`
  statements in the generated code (`_generator.py:115-119`, `:167-173`, milestone 1 stack,
  #1169). The engine records a row for a step and for a loop only (`_engine.py:80-103`,
  `_loop_until.py:59-66`, milestone 1 stack, #1169). `StepStatus` has no "not started" and
  no "skipped" (`workflow_run.py:28-34`, milestone 1 stack, #1169).
- **A cheap step's status arrives late.** The engine writes the buffered statuses only when a
  RECORD step starts or ends, and when the run ends (`_engine.py:80-82`, `:111-114`,
  `_run_report.py:16-18`, milestone 1 stack, #1169). So `check-gas` and `raise` can go from
  "not started" to "succeeded" between two polls.
- **A pass shows only in the step key,** for example `raise-loop/3/solve`
  (`_engine.py:239-251`, milestone 1 stack, #1169).
- **Two processes can share one storage root.** `serve` takes the root lock, and a notebook
  does not (`backend/CLAUDE.md:247-248`, `backend/src/tz_ps_composer/dependencies.py:288-294`).
  The default root of the backend and of the desktop app is the same, `~/tz-ps-composer`
  (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/config.py:26`,
  `desktop/src/config-document.ts:14`). Decision 29 of #956 gives each process its own
  executor id and heartbeat.
- **The server can take over a notebook's run.** The server binds the workflow engine from
  its entry point (`dependencies.py:183-215`, milestone 1 stack, #1169). A live process takes
  over the runs of a process whose heartbeat is older than 300 seconds
  (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/takeover.py:43-50`,
  `config.py:55`, milestone 1 stack, #1169). So when the kernel stops, the run continues in the
  server, and the page shows it.
- **The HTTP package does not depend on `tz-ps-workflow`.** `tz_ps_http`'s dependencies do not
  name it (`backend/libs/tz_ps_http/pyproject.toml`, milestone 1 stack, #1169), although the
  layers contract lets it import `tz_ps_workflow` (`backend/pyproject.toml:296-300`,
  milestone 1 stack, #1169).
- **`GET /capabilities` has one capability,** `network_history`
  (`backend/src/tz_ps_composer/capabilities.py:21-25`, milestone 1 stack, #1169).
- **The frontend has no graph library** (`frontend/package.json:35-59`). A new package needs a
  reason (`frontend/CLAUDE.md:28-33`), and a library that draws UI is fenced to one wrapper
  under `src/lib` (`frontend/CLAUDE.md:68-70`, `frontend/scripts/check-boundaries.ts:51-62`).
- **The theme is moving.** PR #1400 (rung 1 of #1369) is open, and changes every colour token
  in `frontend/src/ui/styles.css`, light and dark.
- **The global navigation shows Projects only.** #1369, decision 7, hides Home, Runs and
  Compare until their pages exist. The global Runs page is #1373, which is open.
- **The journeys drive the real backend** (`frontend/e2e/CLAUDE.md:7-8`), and a journey
  already solves a network with HiGHS (`frontend/e2e/networks.spec.ts:635`). No HTTP route
  starts a workflow run until milestone 5.

## Decisions

### 1. Which library draws the graph: **Decided**

This decision moved from the first draft of the milestone 8 epic (#1442). Milestone 1b draws the
graph first, read-only, and milestone 8 makes it editable.

- **Option A: React Flow (`@xyflow/react` 12, MIT).** A node is a React component, so a node
  and its side panel use Base UI and the tokens of `src/ui/styles.css`. A loop and a
  condition are group nodes that hold their bodies (React Flow sub flows, `parentId`). A
  reference is an edge. React Flow 12 reads its colours from CSS variables and takes a
  `colorMode`, so the wrapper maps the tokens in light and dark. Milestone 1b places each node
  by a rule of its own: each node below the node before it, and a body inside its group. A
  tree needs no layout library. Milestone 8 later keeps the place that a modeller chooses. A
  node can take focus by keyboard. Vitest needs a `ResizeObserver`, which
  `frontend/src/test/setup.ts:29-33` already stubs. Three runtime dependencies (`zustand`,
  `classcat`, `@xyflow/system`), about 1.2 MB unpacked.
- **Option B: Blockly 13 (Apache-2.0),** the library under Scratch (`scratch-blocks`) and
  MakeCode (`pxt-blockly`). Statement order is the code order, a loop is a C-shaped block, and
  a reference is a small block in an input. That matches the grammar of the generated code,
  and the layout is mostly the order. But Blockly draws its own SVG and its own fields, so the
  token theme does not reach a block, and dark mode needs a second Blockly theme. jsdom has no
  SVG text measure, so a Vitest test can check the block model, but not what the modeller
  sees. A block has no place for a strip of passes (decision 11). About 17.6 MB unpacked.
- **Option C: our own renderer in React, with no library.** A vertical list of step cards,
  with a loop or a condition as an indented card. All parts come from `src/ui`, and each test
  goes through Testing Library. Milestone 8 must then write the drag, the keyboard move, the
  pan and the zoom itself, or keep the order as the only layout.

**Recommendation:** A. #817 asks for "a graph of steps" and "the layout that the modeller
chose" in milestone 8, which need a free place for each node, and React Flow keeps the graph
inside the frontend's own components, theme and tests. Scratch and MakeCode stay the design
reference for the look of a nested block.

**Decided:** A, React Flow. By @thomaschristopherking on 2026-11-04.

### 2. The JSON form of a workflow graph: **Decided**

This decision moved from the milestone 4 epic (#1438), decision 1, in the read direction only.
Milestone 4 keeps the write direction (JSON to builder calls) and the save. Milestone 1b fixes
the form, because it answers the form first.

- **Option A: one JSON document, a tree.** The document has the variables and a tree of
  nodes. Each node has a `kind`: `step`, `condition`, `loop_until` and `finished_when` of
  milestone 1. Each step names its registry name, for example `workflow.solve`
  (`_registry.py:23-33`, milestone 1 stack, #1169), its `input` when it reads something other
  than the output of the step before it, and its `keywords`. The server binds each call to the
  step's signature (`_arguments.py:60-64`, milestone 1 stack, #1169), so one workflow has one
  JSON form, whatever form its fluent calls took. Milestone 4 accepts the same form for a save,
  and replays it as builder calls. Milestones 1c, 2 and 3 each add their kinds of node.
- **Option B: nodes and edges for the graph library.** The server answers a flat list of
  nodes with parent ids, and a list of edges, in the shape that React Flow takes. The
  contract then depends on one frontend library, and milestone 4 needs a second form for a
  save, because a save must name the order of the steps in each block.
- **Option C: the code alone.** The frontend parses the Python text. Each rule of the parser
  of milestone 1 then has a second copy in TypeScript.

**Recommendation:** A. One form serves the read of milestone 1b, the save of milestone 4 and
the editor of milestone 8, and it does not depend on a frontend library.

**Decided:** A, one tree. By @thomaschristopherking on 2026-11-04.

### 3. How a value of the builder becomes a JSON value: **Decided**

This decision moved from the milestone 4 epic (#1438), decision 2, in the read direction only.
The builder is strict (`_values.py:48-57`, milestone 1 stack, #1169). JSON has no tuple and no
enum member.

- **Option A: plain JSON, and the step's annotation gives the type back.** A tuple becomes an
  array, an enum member becomes its value, and a number stays a number. A reference and a
  change are objects with a key that starts with `$`: `{"$var": ...}`,
  `{"$output": ..., "attributes": [...]}`, `{"$loop_input": {}}`,
  `{"$set" | "$add" | "$scale": ...}`, and `{"$compare": ...}`, `{"$all": [...]}`,
  `{"$any": [...]}` and `{"$not": ...}` for a condition. In the write direction, milestone 4
  converts each value back by the annotation of its parameter. A plain dict with a key that
  starts with `$` is refused there.
- **Option B: a tag on each value that JSON cannot carry.** For example `{"$tuple": [...]}`,
  `{"$float": 20}` and `{"$enum": "OnInfeasible.CONTINUE"}`. No value is ambiguous, but each
  client must know the Python types, and the JSON form is longer.

**Recommendation:** A. The annotation is already the contract that the builder checks, and
the graph view shows values as a modeller writes them.

**Decided:** A, with one change: the builder refuses a tuple. A step that needs a group of
values takes a Pydantic model, and the fields of the model are the keys of the JSON object.
For example, `workflow.check` takes `has_component: ComponentId`, which reads as
`{"component_type": "Generator", "name": "gas"}`. An enum member is its value, and a float
converts back by the annotation of its parameter. Sub-issue 1 makes this change to the code
of milestone 1 (decision 25). By @thomaschristopherking on 2026-11-04.

### 4. What the graph view needs to draw a step: **Decided**

A node shows the label of its step, for example "Solve", and its group, for example "Model".
The registry holds both (`_registry.py:23-33`, milestone 1 stack, #1169). The milestone 8 epic
(#1442) serves the whole step list for its palette.

- **Option A: the graph read carries the descriptions of the steps that the run uses.** A
  `step_descriptions` map, by step name, holds the version, the label and the group. The
  server reads them from the functions that the parse already found. The step list stays in
  milestone 8, with the parameters and the help text that its palette needs.
- **Option B: milestone 1b serves `GET /api/workflow-steps`,** with the name, the version, the
  label and the group. The graph view reads it once, and milestone 8 adds the parameters and
  the help text. A step that the server no longer installs has no label in the list.
- **Option C: the node shows the step name alone,** for example `workflow.solve`.

**Recommendation:** A. A run's graph then draws with one read, and with the descriptions of
the steps that the run used.

**Decided:** A, with two changes. A step keeps `label`, and a node shows the step name when
`label` is `None`. `@step` takes a new optional `description=`, one sentence for the
modeller, which the node shows when the pointer is on the step name. `step_descriptions`
carries the version, the label, the group and the description. Sub-issue 2 adds
`description=` (decision 25). By @thomaschristopherking on 2026-11-04.

### 5. What the graph read answers when the server cannot read the stored code: **Decided**

The server cannot parse a run whose step package it does not install, or whose stored object
is gone (`_import_parser.py:81-92`, `_stored_code.py:28-41`, milestone 1 stack, #1169). The
run's statuses are still in the run store.

- **Option A: answer the code, with no graph and a reason.** The body has `workflow: null` and
  `unreadable_reason`, the message of the parser's error, for example the package that is
  missing. The run page shows the reason, the code and the list of statuses by step key.
  Decision 11 of the milestone 4 epic applies this rule to a stored workflow.
- **Option B: refuse the read with 409 `workflow-run-unreadable`.** The run page shows the
  reason and the statuses, and no code.

**Recommendation:** A. The code is the source of truth, and the modeller can still read it.

**Decided:** B. The graph read answers 409 `workflow-run-unreadable`, with the reason of the
parser in `detail`, and no code. The run page shows the reason and the statuses by step key
from the listing of decision 8. By @thomaschristopherking on 2026-11-04.

### 6. How the HTTP package reaches the workflow engine's parser: **Decided**

The graph read needs the parser and the registry of `tz_ps_workflow`. This takes the
dependency part of decision 13 of the milestone 4 epic (#1438), because milestone 1b needs it
first.

- **Option A: `tz-ps-http` depends on `tz-ps-workflow` at runtime.** The layers contract
  already allows the import (`backend/pyproject.toml:296-300`, milestone 1 stack, #1169). The
  release wheel already holds `tz_ps_workflow`, so nothing new ships. A new runtime
  dependency needs the owner's confirmation (`backend/CLAUDE.md`, "Dependencies & packaging").
- **Option B: a port method.** `WorkflowRuns` gains `read_graph(run_id)`, and the JSON form
  becomes a model in `tz_ps_models`. The HTTP package reaches it through the engine that the
  composition root binds (`dependencies.py:183-215`, milestone 1 stack, #1169). No new
  dependency, but the JSON form of a workflow, which belongs to the workflow package, moves
  into the domain models.

**Recommendation:** A. The JSON form stays beside the builder that milestone 4 replays it
into.

**Decided:** neither option as written. JSON is a concern of HTTP, so a new module in
`tz_ps_http` owns the JSON form in both directions. In milestone 1b it reads a workflow graph
of Python objects and answers JSON. In milestone 4 it reads JSON and builds the workflow
through the fluent API. `tz-ps-http` declares `tz-ps-workflow` as a runtime dependency, which
the owner confirmed. Decision 21 says how the module reads a graph. By @thomaschristopherking on 2026-11-04.

### 7. Where a workflow run lives in the HTTP API: **Decided**

This decision moved from the first draft of the milestone 5 epic (#1439), the read part. Milestone 5
keeps the start and the cancel, and adds the list of the runs of one stored workflow.

- **Option A: read at `/workflow-runs/{id}`, and list at `/workflow-runs`.**
  `GET /workflow-runs` lists every run in the storage, newest first, with `PageLimit` and
  `PageOffset`. `GET /workflow-runs/{id}`, `GET /workflow-runs/{id}/steps`,
  `GET /workflow-runs/{id}/graph` and `GET /workflow-runs/{id}/nodes` read one run. An unknown
  run id answers 404 `workflow-run-not-found`. This is the shape of network runs
  (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py:2621-2654`, `:2659-2731`). A run id is a
  `uuid4` hex (`_launch.py:40`, milestone 1 stack, #1169), so it is unique without a
  workflow. The run store gains a paged list, newest first. With no index on `created_at`, the
  list reads the whole table, which holds one month of runs from milestone 9.
- **Option B: one `/runs/{id}` for both kinds, with a `kind` field.** The frontend's run pill
  and history read one type. But a network run carries `network`, `objective` and
  `output_version_id` (`backend/libs/tz_ps_http/src/tz_ps_http/schemas.py:680-690`), and a
  workflow run has none of them. Each client must branch on `kind`.
- **Option C: option A, and an index on `created_at`.** The list reads only its page. This
  needs the next SQLite revision and the next PostgreSQL revision, which add the index on
  `created_at`.

**Recommendation:** A. It follows the network run, and a month of runs is a small table.

**Decided:** A, with the list in the project (decision 13).
`GET /projects/{project}/workflow-runs` lists the runs of a project, newest first, with
`PageLimit` and `PageOffset`. `GET /workflow-runs/{id}`, and `/steps`, `/graph` and `/nodes`
below it, read one run. An unknown run id answers 404 `workflow-run-not-found`. No index on
`created_at`. By @thomaschristopherking on 2026-11-04.

### 8. How a client polls the steps and the passes of a run: **Decided**

This decision moved from the first draft of the milestone 5 epic (#1439).

- **Option A: the steps inside the run resource.** One request for each poll. A run of
  milestone 6, with three branches and ten passes, sends more than a hundred step rows on
  each poll, with no way to page them.
- **Option B: a separate listing that pages, with an `ETag`.** `GET
  /workflow-runs/{id}/steps` takes `PageLimit` and `PageOffset`, in the order that the store
  first held each step (`workflow_run_store.py:29-31`, milestone 1 stack, #1169). This is the
  rule for a listing (`backend/CLAUDE.md:328-330`). The `ETag` is a digest of the page, and a
  poll with `If-None-Match` gets 304 while nothing changed.
- **Option C: a listing with a change cursor.** `?changed_after=<time>` sends only the rows
  that changed. A step row is replaced when it ends (`workflow_run_store.py:38-42`), so the
  store must keep a change time for each row.

Each item gives the stored `step_key`, the status, the times, and the reason of a failed or
infeasible step. The graph view polls `nodes` (decision 10), which also answers an `ETag`.

**Recommendation:** B. It follows the listing rule, and a poll of an unchanged run costs one
digest.

**Decided:** B. By @thomaschristopherking on 2026-11-04.

### 9. How the runs page names a run: **Decided**

A run does not name its workflow (see "Why this is not trivial"). Milestone 5 adds the stored
workflow to a run that it starts.

- **Option A: the name from the header of the stored code.** The list reads the first line of
  each run's module, `# raise_gas.py, generated by tz_ps_workflow`, and answers `raise-gas`.
  The object never changes for a hash, so the server can keep the name in memory by hash. No
  database change. A page of 50 runs reads at most 50 small objects the first time.
- **Option B: a `workflow_name` column on the run.** `WorkflowRunRequest` gains the name, and
  the run store a column. A list reads one table. This needs the next SQLite revision and
  the next PostgreSQL revision, which add the column `workflow_name`.
  A run from before the change has no name.
- **Option C: no name.** The list shows the run id and the times. A modeller finds a run by
  the id that the notebook prints.

**Recommendation:** A. The code is the source of truth for the name, and the list needs no
database change.

**Decided:** B, a `workflow_name` column on the run. No workflow table exists to join with
until milestone 4. The list shows no run id. A modeller tells two runs apart by their start
time and their status; Claude proposes their variable values too. Sub-issue 3 adds the column
(decision 25). By @thomaschristopherking on 2026-11-04.

### 10. Where the status of a node with no step record comes from: **Decided**

This decision moved from the first draft of the milestone 8 epic (#1442). The run store holds a row
for each step and each loop that ran, and nothing for a step that did not start, for a path of
a condition that did not run, or for a condition.

- **Option A: a function in `tz_ps_workflow` answers a status for each node.** It reads the
  graph of the run and the run's rows. It answers `not_started` for a step that the run can
  still reach, or that a failed or stopped run did not reach. It answers `skipped` for a step
  in a path of a condition that did not run, and the row's status for each other step, for
  each pass. `GET /api/workflow-runs/{id}/nodes` answers it, with an `ETag`. The notebook
  handle can use the same function.
- **Option B: the frontend computes it** from the graph and the rows of decision 8. The
  notebook and the browser can then show different answers for one run.
- **Option C: the engine writes a row for each skipped step and each condition.**
  `StepStatus` gains `skipped`, which is a contract change, and the generated `if` must report
  the path of the condition that did not run. Milestones 2 and 3, which build later, add more
  members to `StepStatus`.

**Recommendation:** A. One function gives one answer for the notebook and the browser, and the
run store of milestone 1 stays as it is.

**Decided:** A. By @thomaschristopherking on 2026-11-04.

### 11. How the passes of a loop show on the graph: **Decided**

This decision moved from the first draft of the milestone 8 epic (#1442), the read-only part.

- **Option A: a strip of passes on the loop's node.** One dot for each pass, in the colour of
  its status. A selected pass sets the statuses of the body's nodes. While a run is in
  progress, the running pass is selected. A loop inside a loop has a strip for each pass of
  the outer loop that is selected.
- **Option B: the latest pass only.** The loop's node shows "pass 3 of 10", and the body's
  nodes show the statuses of pass 3. An earlier pass's reason is not visible in the graph.
- **Option C: one copy of the body for each pass.** Ten passes give ten copies, and the graph
  changes shape during a run.

**Recommendation:** A. Each pass and its reason stay one click away, and the graph keeps its
shape.

**Decided:** A. By @thomaschristopherking on 2026-11-04.

### 12. What the capabilities endpoint says about workflow runs: **Decided**

This decision moved from the first draft of the milestone 5 epic (#1439), in part. The frontend
learns what the server can do from `GET /capabilities` alone (root `CLAUDE.md`,
"Capabilities"). Milestone 5 extends the capability for the start of a run.

- **Option A: one capability, `workflow_runs`, with a new reason
  `workflow-engine-not-installed`.** It is available when the server binds a workflow engine
  (`dependencies.py:183-215`, milestone 1 stack, #1169). The runs page and its link show only
  when it is available. A new reason is a contract change.
- **Option B: no capability.** The runs page always shows. A server with no engine lists runs
  and statuses, and answers no graph.

**Recommendation:** A. Milestone 5 then reuses the same capability, and a page hides what the
server cannot do before the modeller clicks.

**Decided:** B, no capability in milestone 1b. Decision 6 makes `tz-ps-workflow` a
dependency of `tz-ps-http`, so a server with these routes always installs the engine. It
lacks one only when the engine fails to load, which is a broken install. The runs always
show. Milestone 5 adds a capability when a server can lack the start of
a run. By @thomaschristopherking on 2026-11-04.

### 13. How a modeller reaches the runs page: **Decided**

#1369, decision 7, shows Projects alone in the global navigation, and #1373 builds a global
Runs page for network runs. A workflow run in this milestone belongs to no project.

- **Option A: a "Workflow runs" item in the global navigation,** at
  `/workflow-runs`, shown while the capability of decision 12 is available. This adds an item
  to what #1369, decision 7, decided, so the owner of #1369 must agree.
- **Option B: a section of the global Runs page of #1373.** The two kinds of run share one
  page. Milestone 1b then waits for #1373.
- **Option C: no link.** The modeller opens `/workflow-runs/<id>` from the id that the
  notebook prints.

**Recommendation:** A. It does not wait for another epic, and #1373 can take the item into its
page later.

**Decided:** none of the options as written. A workflow belongs to a project (milestone 4),
so the runs of a project show on the page of the project, beside its networks. Each run has a workflow icon from `@phosphor-icons/react`, so that a modeller
tells it from a network. The global navigation does not change, so #1369, decision 7, stays
as it is. Decision 23 says how a run knows its project. By @thomaschristopherking on 2026-11-04.

### 14. How the end-to-end test starts a run before milestone 5: **Decided**

No HTTP route starts a workflow run until milestone 5. The journeys start one server for each
Playwright worker on a fresh storage root (`frontend/e2e/CLAUDE.md:7-8`).

- **Option A: the journey runs a Python script on the server's root.** A file in
  `frontend/e2e/support` runs `uv run python` in the backend's environment, with
  `TZ_PS_COMPOSER_CONFIG` set to the server's root. The script builds and runs the workflow
  of milestone 1, as a notebook does, and prints the run id. The journey then opens the run
  page. This proves the capability as a modeller uses it: a second process on one root.
- **Option B: a seed command of the backend.** `tz-ps-composer seed` gains a workflow run. The
  seed then holds a workflow and its step package for tests.
- **Option C: wait for milestone 5,** and start the run over HTTP. The proof of milestone 1b
  then comes after milestone 5.

**Recommendation:** A. It tests the two processes that the capability needs, with no test code
in the product.

**Decided:** A. `frontend/e2e/CLAUDE.md` records the exception to "Seed over HTTP" until
milestone 5 adds the start route. The script runs `uv run --no-sync`, as
`support/server.ts` does. By @thomaschristopherking on 2026-11-04.

### 15. The workflow pages are a beta feature: **Reversed by decision 27**

**Decided:** every workflow page and control in the frontend is a beta feature. A modeller
turns on a beta features mode in Settings. The beta setting stays hidden until the modeller
types a special key sequence. Beta mode is off by default on every server, the desktop app
and a local server too, so a user does not get a feature before it is ready. By
@thomaschristopherking on 2026-11-04. Decisions 16 to 20 hold the details. The epics of
milestones 1c, 2, 3, 6, 7, 8 and 9 put their frontend parts behind the same mode.

### 16. What keeps beta mode off for a user: **Reversed by decision 27**

The browser frontend has no Settings page. Its pages are projects, networks and runs
(`frontend/src/routes/_shell/`). The desktop app has its own Settings window, with the tabs
Storage, Solving, Diagnostics and Advanced (`desktop/src/settings-window/index.html:14-19`).
That window writes the server's config document, then stops and starts the backend on it
(`desktop/src/settings-apply.ts:35-64`). Its "Open in editor" button opens that document
(`desktop/src/settings-window/page.ts:385`, `:588`). The server reads one config document. One
environment variable overrides one value of it, `TZ_PS_COMPOSER_CHECK_RELEASES`
(`backend/src/tz_ps_composer/update_check.py:27`, `:46-62`). The service has no users and no
log-in. The Konami code of decision 17 is well known, so a user can find it by chance.

In each option, beta mode is off until a person turns it on, and the beta setting is in a new
Settings dialog of the web frontend, hidden until the Konami code.

- **Option A: one lock, in the browser.** Beta mode is a value in `localStorage`, as the grid
  keeps its visible columns (`frontend/src/features/components/grid/column-chooser.tsx:22-40`).
  No server change. Any user who types the Konami code on the Settings dialog can turn beta
  on, on any server.
- **Option B: two locks, the server's config and the browser.** A new config section
  `{"beta": {"is_allowed": false}}`, with `false` as the default on every server. A new
  capability `beta_features` tells the frontend, as `network_history` does
  (`frontend/src/features/capabilities/capabilities.ts:15-27`). While the server does not
  allow beta, the Konami code shows nothing. A tester allows it in one of two ways:
  - on the desktop app: "Open in editor" in Settings, then add the `beta` section;
  - on a local server or in CI: `TZ_PS_COMPOSER_ALLOW_BETA=1`, which overrides the section, as
    `TZ_PS_COMPOSER_CHECK_RELEASES` does.

  Then each tester turns beta on in their browser. A user who finds the Konami code sees
  nothing on a server that they did not change.
- **Option C: a build that holds no beta code.** The frontend build leaves out every beta part
  unless a build flag, `VITE_BETA=1`, is set. The release image and the desktop installer are
  built without it, so no setting and no sequence can show a workflow page. A tester installs a
  preview build, and turns beta on there with the Konami code. CI builds and tests both forms.

```ts
// Option B: a beta part shows only when the server allows beta and the browser turned it on.
export function isBetaOn(capabilities: Capabilities | undefined): boolean {
	return capabilities?.beta_features.is_available === true && readBetaMode();
}
```

**Recommendation:** B. A user who finds the Konami code still sees nothing, and a tester needs
only one config line or one environment variable, not a second build. C is the strongest lock,
but each preview build doubles the release work.

**Decided:** A, one lock in the browser, because it is simpler. Beta mode is a value in
`localStorage`, off when the browser holds none. The server does not change. By
@thomaschristopherking on 2026-11-04.

### 17. The key sequence, and where it listens: **Reversed by decision 27**

The app has two global key listeners now: the shortcut of the sidebar
(`frontend/src/ui/components/sidebar.tsx:97-110`) and the cell keys of the grid
(`frontend/src/lib/data-grid/use-cell-range.ts:463`).

**Decided:** the Konami code, on the Settings dialog only. By @thomaschristopherking on
2026-11-04. The sequence is these ten keys, in this order, as `KeyboardEvent.key` gives them:

| Key | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Press | ↑ | ↑ | ↓ | ↓ | ← | → | ← | → | B | A |
| `event.key` | `ArrowUp` | `ArrowUp` | `ArrowDown` | `ArrowDown` | `ArrowLeft` | `ArrowRight` | `ArrowLeft` | `ArrowRight` | `b` | `a` |

- `b` and `a` match in upper or lower case.
- The listener keeps the last ten keys. The code matches when those ten keys are the
  sequence, so an extra key before it, such as a third ↑, does no harm.
- The listener runs only while the Settings dialog is open, and ignores a key typed in a text
  field.
- The sequence needs no Enter or Start key at the end.

### 18. What the setting does after the sequence: **Reversed by decision 27**

**Decided:** the setting shows until the dialog closes. While beta mode is on, the setting
stays shown, so a person can always turn beta mode off. When beta mode is off, the next visit
needs the Konami code again. By @thomaschristopherking on 2026-11-04.

### 19. What beta mode hides: **Reversed by decision 27**

**Decided:** the frontend only, with one switch. Each beta page, link and control checks
`isBetaOn`. A list in the frontend, `BETA_FEATURES`, names each beta part, for example
`workflows`, and a test finds the gate of each name. The HTTP routes stay live, so notebooks,
scripts and tests use them as before. By @thomaschristopherking on 2026-11-04.

### 20. When the workflow pages leave beta: **Reversed by decision 27**

**Decided:** when the owner decides. Every workflow part stays under the one name `workflows`.
One later issue removes it. By @thomaschristopherking on 2026-11-04.

### 21. How the HTTP module reads a workflow graph: **Decided**

This decision comes from decision 6. The graph types of `tz_ps_workflow` are private now
(`_graph.py`), and its public API builds a workflow but does not read one.

The owner looked at five options: A, public graph types; B, read-only views of the nodes;
C, a visitor; D, fluent readers that move from step to step; E, one model of node objects for
the read and the write.

**Decided:** A. `tz_ps_workflow` makes its graph types public in one module,
`tz_ps_workflow.graph`: `WorkflowGraph`, `Variable`, `StepCall`, `ConditionStep`,
`LoopStep` and `FinishCheck`, with `read_run_graph(record, object_store)` and
`bind_arguments(step_call)`. The HTTP module walks them with `match`. The graph types become
a contract, and milestones 1c, 2 and 3 add their node types to the module. By @thomaschristopherking on 2026-11-04.

### 22. A workflow that has not run: **Decided**

The server holds no workflow until milestone 4. It holds only the code that each run stores.

**Decided:** milestone 1b shows runs only. The converter takes a `WorkflowGraph`, not a run,
and the graph view takes the JSON form, with the statuses as a layer that can be absent. So
milestone 4 adds stored workflows with no change to either. By @thomaschristopherking on 2026-11-04.

### 23. How a run knows its project: **Decided**

A run of milestone 1 has no project. A project shows only inside the value of a `NetworkRef`
variable, and a workflow can have none, or two from two projects.

The options: A, the project of the network variable; B, every run names its project; C, no
column, and the list reads the values of each run.

**Decided:** B. Every run names its project, and the run stores it in a `project` column
beside `workflow_name`. Each run shows on the page of exactly one project, as a stored
workflow of milestone 4 belongs to one project. By @thomaschristopherking on 2026-11-04.

### 24. How a notebook names the project of a run: **Decided**

`Workflow.run` takes each value as a keyword, and reserves `solve_params`
(`_names.py:12`). `tz_ps_composer`, which holds `Project`, may not import `tz_ps_workflow`,
so `Project.run_workflow(...)` would break the layers contract.

**Decided:** a keyword, `wf.run(project="Demo", ...)`. `project` joins `_RUN_KEYWORDS`, so no
variable can take that name. By @thomaschristopherking on 2026-11-04.

### 25. Where the changes to the code of milestone 1 go: **Decided**

Decisions 3, 4, 9, 23 and 24 change code that milestone 1 wrote. #958 to #960 are merged, and
#961 to #967 are open as a stack.

**Decided:** three new sub-issues at the start of this epic, stacked on #967: sub-issues 1, 2
and 3. Milestone 1 merges as it is. By @thomaschristopherking on 2026-11-04.

### 26. How the sidebar shows the workflows of a project: **Decided**

The owner asked on 2026-11-09 for the workflows of a project under the project in the
sidebar, each with a workflow icon. A click on a workflow opens its latest run. The server
stores no workflow until milestone 4, so a workflow is the name that its runs give it.

- **Option A: a new route, `GET /projects/{project}/workflows`.** It answers each workflow
  name of the runs of the project, with its newest run, newest first. `WorkflowRunFilter`
  gains `is_latest_of_each_workflow`, so the store finds the newest run of each name in its
  query. A run that names no workflow is in no workflow.
- **Option B: no backend change.** The sidebar reads the newest page of runs and groups it by
  name. A workflow whose runs are all older than that page does not show.

**Decided:** A. By @thomaschristopherking on 2026-11-09.

### 27. Beta mode is removed: **Decided**

The owner removed beta mode on 2026-11-09, so decisions 15 to 20 no longer apply. Every
workflow page and link shows on every server. The frontend has no Settings dialog and no key
sequence, and the stack has no part that adds them. By @thomaschristopherking on 2026-11-09.

### 28. How a modeller reads a value that a box cuts: **Decided**

A box is 288 pixels wide, so it cuts a long value, such as the `has_component` of the
check, `{component_type: "Generator", name: "gas"}`, to one row. The owner asked on
2026-11-09 for boxes that expand.

**Decided:** each box and group that has lines has a toggle in its header. An expanded node
shows each name on a row of its own, and its value in full below it, wrapped at a whole
number of characters. The layout counts the rows of each value from its length, so the
graph moves the nodes below to make space, and measures nothing in the browser. A second
press collapses the node. By @thomaschristopherking on 2026-11-09.

## Changes by package

- `backend/libs/tz_ps_workflow`:
  - the builder refuses a tuple, and accepts a Pydantic model as a plain value; the generator
    writes a model as code and the parser reads it back; `workflow.check` takes
    `has_component: ComponentId` (decision 3);
  - `@step` takes an optional `description=`, which `StepDescription` carries (decision 4);
  - `Workflow.run` takes `project=`, which joins `_RUN_KEYWORDS`, and records the project and
    the workflow name (decisions 9, 23 and 24);
  - the public module `tz_ps_workflow.graph`, with the graph types, `read_run_graph` and
    `bind_arguments` (decision 21);
  - a function that answers a status for each node and each pass of a run, and the methods
    `WorkflowRun.list_node_statuses` and `list_pass_statuses` (decision 10).
- `backend/libs/tz_ps_models`: `WorkflowRunRequest` gains the project and the workflow name.
- `backend/libs/tz_ps_datawarehouse`: the columns `project` and `workflow_name`, in the next
  SQLite revision and the next PostgreSQL revision; `WorkflowRunStore` gains a paged list of
  the runs of a project, newest first, in each adapter and its async form (decisions 7 and 9);
  `WorkflowRunFilter.is_latest_of_each_workflow` keeps the newest run of each workflow
  (decision 26).
- `backend/libs/tz_ps_http`:
  - `tz-ps-workflow` as a runtime dependency (decision 6);
  - a module that turns a `WorkflowGraph` into the JSON form (decisions 2, 3 and 6);
  - `GET /projects/{project}/workflows` (decision 26);
  - `GET /projects/{project}/workflow-runs`, `GET /workflow-runs/{id}`,
    `GET /workflow-runs/{id}/steps`, `GET /workflow-runs/{id}/graph` and
    `GET /workflow-runs/{id}/nodes`; 404 `workflow-run-not-found`; 409
    `workflow-run-unreadable` (decisions 5, 7 and 8).
- `contracts/openapi/core-api.yaml`: the new routes, schemas and problem types. No new
  capability (decision 12).
- `frontend/package.json`: `@xyflow/react`, pinned exactly (decision 1).
- `frontend/biome.json`: `@xyflow/*` confined to `src/lib/flow`.
- `frontend/src/lib/flow`: the one wrapper of React Flow: group and step nodes, edges, the
  automatic place of each node, the toggle that expands a node (decision 28), and the map
  from the tokens to React Flow's CSS variables.
- `frontend/src/features/workflow-runs`: the list of the runs of a project, the run page,
  the graph of a run, the code view, the status map and the strip of passes. The graph view
  takes the JSON form, and the statuses are a layer that can be absent (decision 22).
- `frontend/src/routes/_shell/projects/$project/`: the runs of the project on its page, with
  a workflow icon (decision 13).
- `frontend/src/routes/_shell/workflow-runs/`: the run route.
- `frontend/src/features/explorer`: the workflows of each project under the project, with a
  workflow icon, each a link to its latest run (decision 26).
- `frontend/src/sdk/generated`: regenerated with `pnpm generate-api`.
- `frontend/src/test`: workflow run fixtures.
- `frontend/e2e/workflow-runs.spec.ts` and `frontend/e2e/support`: the journey and the script
  that starts a run (decision 14).
- `frontend/e2e/CLAUDE.md`: the exception to "Seed over HTTP" until milestone 5.
- `frontend/CLAUDE.md`: the fence of `@xyflow/*`, and rows in "Shared pieces".
- `docs/examples/workflow`: the proving notebook, with `ComponentId` and `project=`.
- `backend/tests/features`: the HTTP scenarios of the new routes.
- `docs/specs/2026-11-04-watch-a-workflow-run-design.md`: the spec.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The builder refuses a tuple, and accepts a Pydantic model that the generator writes and the parser reads back | `tz_ps_workflow` tests |
| A step's `description` reaches `StepDescription`, and a step with no `label` shows its name | `tz_ps_workflow` tests |
| A run records its project and its workflow name; a variable named `project` is refused | `tz_ps_workflow` tests and store tests on each adapter |
| The list of the runs of a project holds each run of that project, newest first, with its name and status, and pages | HTTP scenario |
| An unknown run id answers 404 `workflow-run-not-found` on each read | HTTP scenario |
| A run started by another process on the same root is in the list | HTTP scenario, with a child process that starts the run |
| The steps listing pages, and a second poll with the `ETag` answers 304 while nothing changed | HTTP scenario |
| The graph read answers the JSON form, the code, the step descriptions and the values of the run | HTTP scenario |
| **The graph of a run is the same for the same workflow, whatever form its fluent calls took** | `tz_ps_http` tests: two runs of one workflow, built with positional and with keyword arguments, give equal JSON forms |
| A Pydantic model, an enum member, a reference and a change read as the JSON form of decision 3 | `tz_ps_http` tests |
| A run whose step package the server does not install answers 409 `workflow-run-unreadable` with the reason | HTTP scenario, with a test step package that the server process does not install |
| A node answers `not_started` before it runs, and `skipped` in a path of a condition that did not run | `tz_ps_workflow` tests and HTTP scenario |
| The page of a project lists its workflow runs with a workflow icon, and opens a run | Vitest, with MSW answers |
| **The run page shows the graph of the workflow of milestone 1: load, check, the loop with solve and change, and save** | Playwright journey |
| **During the run, each node shows its status, and the loop shows each pass when it ends** | Playwright journey: the script starts the run, the page shows the solve as running, then each pass on the loop's strip |
| **At the end, passes 1 to 4 show infeasible with their reason, pass 5 succeeded, and the save succeeded** | Playwright journey |
| **With a pass limit of 3, the loop shows "completed, not converged", and the steps after it show not started** | Playwright journey, and the `tz_ps_workflow` tests of decision 10 |
| **A network with no `gas` generator shows the check as failed, with its reason, and every later step as not started** | Playwright journey |
| Each status takes its tone, and a selected pass sets the statuses of the body's nodes | Vitest |
| The description of a step shows when the pointer is on its name | Vitest |
| The poll stops when the run ends | Vitest |
| The graph looks right in light and dark | Playwright, through `expectScreen` |
| A node can take focus by keyboard | Playwright journey, and `pnpm a11y-audit` |
| The notebook's run saves a version with 110 MW of gas, equal to plain PyPSA in the objective (0.01 EUR), the gas `p_nom` and the hourly gas dispatch (1e-6 MW), and its node statuses read as the browser shows them | the notebook, run in CI by `backend/tests/test_examples_notebooks.py` |
| The sidebar lists the workflows of a project under its networks, each a link to its latest run (decision 26) | Vitest test of the explorer |
| The journey opens the project page and the run | `frontend/e2e/workflow-runs.spec.ts` |
