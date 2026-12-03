# Preview step outputs, and save them to the warehouse (milestone 7 of #817)

Owner: @thomaschristopherking

This epic is milestone 7 of the super epic #817.

- The build order is 1, 1b, 1c, 4, 5, 8, 2, 3, 6, 7, 9. The numbers of the milestones are names, not the order.
- The epic before it in the build order: #1440 (milestone 6).
- The epic after it in the build order: #1443 (milestone 9).
- All the epics, in build order: 1 #956, 1b #1458, 1c #1459, 4 #1438, 5 #1439, 8 #1442, 2 #1436, 3 #1437, 6 #1440, 7 (this epic), 9 #1443.

This epic holds the design. It is the source of the design until the first sub-issue's PR
commits it to `docs/specs/2026-11-03-workflow-step-previews-design.md`; after that the spec
is, and this body links to it.

**Every decision below is answered, and Claude answered each one, not the owner.** The
owner's instruction of 2026-11-13 was: "build the complete super epic unattended... You
will create ALL epic sub-issues (as per the epic skills) and make ALL decisions on my
behalf. You will keep a ledger of ALL decisions made on my behalf so that I can revert
them later if needed." The ledger is
`.context/super-epic-817/epic-1441-ledger.md`, and the comment thread of this issue holds
a copy. Each **Decided** line names its ledger entry, so the owner can reverse any one of
them alone. The `hold` label keeps the nightly routine away from this epic.

On 2026-11-04 the owner changed the build order to 1, 1b, 1c, 4, 5, 8, 2, 3, 6, 7, 9. So
milestone 7 builds after the editor of milestone 8. The preview in the side panel of a
node moved from milestone 8 into this epic.

## Milestone 7, from #817

This text is a copy of milestone 7 in #817. If the two disagree, #817 is correct.

**Capabilities:**

- A modeller sees a preview of the output of each step while they build or edit a
  workflow.
- A modeller saves a step output to the warehouse, as a new network or as a new version of
  a network. A step output that nobody saves is gone after the cache time.
- A modeller sees the network versions that the runs of a workflow saved, with the run and
  the step that made each one.

**Proving workflow:** the grid price sweep of milestone 3.

**Done when:**

- The modeller previews the solve of the 160 EUR/MWh branch.
- They save it as a new network, and the network shows the run and the step that made it.
- After the cache time, the preview is gone and the saved network stays.

The meeting of 2026-10-14 agreed these rules, which #817 records:

- A solve keeps its full output. Each other step keeps its first 10 rows as a preview, in a
  least-recently-used cache in the object store. A cache entry is deleted after 7 days.
- The cache is only for building and editing workflows. A modeller must save an output to
  the warehouse to keep it.

## Goal and scope

A modeller reads a short preview of each step's output, in a notebook, through HTTP and
in the side panel of a node in the browser. They save the output of a step, for example a solve, to the warehouse after the run. The
saved version records the run and the step. The engine deletes the outputs of a run that
nobody used for 7 days, and never deletes the outputs of a live run. A modeller lists the
network versions that the runs of one workflow saved.

In scope:

- a preview of the output of every step, a RECOMPUTE step included;
- the rule for what a step keeps in full once its run ends;
- the deletion of unused step outputs after 7 days, through the `ObjectStore` port;
- the save of a step output after the run, from a notebook, through HTTP and from the side
  panel of a node;
- the preview in the side panel of a node: in the editor of milestone 8, and on the run
  page of milestone 1b (decision 14);
- the record of each save, and the list of the versions that the runs of a workflow saved;
- the authoring step on a network version in the HTTP contract;
- the proving workflow: the grid price sweep of milestone 3.

Each page, link and control that this epic adds to the frontend is a beta feature. It
shows only while beta mode is on (the milestone 1b epic, decisions 15 to 20).

Out of scope, and the milestone that adds it:

- a run up to a step and a run from a step: milestone 2. This epic uses them;
- branches and the collect step: milestone 3. This epic previews their outputs;
- stored workflows and their versions: milestone 4. This epic lists saves by workflow;
- the HTTP reads of a workflow run, and the run page: milestone 1b. This epic adds routes
  beside them;
- runs in the service: milestone 5. The HTTP routes of this epic read those runs;
- the editor and the side panel of a node: milestone 8. This epic adds the preview to the
  panel;
- the deletion of a run record, after one month or by plan: milestone 9. A deleted run
  record must also delete its outputs, and milestone 9 owns that rule;
- a size limit for the cache: no milestone yet (decision 6);
- a preview of a `DataFrame`, which no step can return yet (decision 26 of #956): no
  milestone yet.

Assumptions about the decisions of earlier milestones. Three of them are now facts on
`main`, and ledger entry C2 records the correction:

- **Milestone 2.** This assumes that `wf.run(..., up_to="<step id>")` runs the steps up to
  that step. It also assumes that a run from a step reads the earlier run's recorded
  outputs, under `workflow-run/<run_id>/<step key>/`, and names that earlier run's objects
  (decision 9 of the milestone 2 epic). It assumes that the engine records the output of
  each pass and each loop (decision 8 of the milestone 2 epic), and the field
  `StepRecord.reused_from_run_id`. Milestone 2 builds after milestone 5, so this assumes
  that it adds `up_to` and the start from a step to the start route of milestone 5.
- **Milestone 3.** This assumes that the branches step of the proving workflow has the id
  `sweep`, and that a branch is numbered from 1, as decision 6 of the milestone 3 epic
  recommends. So the solve of the third branch is `sweep/3/solve`. It also assumes that a
  report is a plain value or a frozen Pydantic model of plain values (decision 26 of #956).
  Milestone 3 builds after milestone 8, so this assumes that it adds a branches node, with
  a strip of its branches, to the graph view and the editor.
- **Milestone 4.** This assumes that a notebook reads a stored workflow with
  `ProjectWorkflows.get(project).get(name)`, which answers a `StoredWorkflow`, as decision 4
  of the milestone 4 epic recommends. It also assumes `WorkflowKey`, and the HTTP resource
  `/projects/{project}/workflows/{name}`.
- **Milestone 1b, no longer an assumption.** The HTTP resource `/workflow-runs/{id}` and
  the node read `GET /workflow-runs/{id}/nodes` are on `main`
  (`contracts/openapi/core-api.yaml:7775`, `:7876`), and so is the run page
  `frontend/src/routes/_shell/workflow-runs/$id.tsx`. The strip of passes on a loop is
  still an assumption (the milestone 1b epic, decision 11).
- **Milestone 5, in part no longer an assumption.** Each workflow run record already names
  the project and the workflow name (`workflow_run.py:129-130`); the version of the
  workflow is still an assumption, and this epic reads none. The start of a run at
  `POST /projects/{project}/workflows/{name}/runs` and the filtered list of runs are still
  assumptions, and sub-issue 8 records "Run up to here" as blocked on them.
- **Milestone 8.** This assumes that the editor has a side panel for the parameters of a
  selected node, and shows the status of each node of the latest run.

## Sample code

### A preview, in a notebook

Milestone 7 adds no call to the fluent API that builds a workflow, and no line to the
generated module. The proving workflow is the module that the proving notebook of
milestone 3 writes. A modeller reads a preview from the `WorkflowRun` handle (decision 16
of #956).

```python
from tz_ps_composer import Project
from tz_ps_models import NetworkRef
from tz_ps_workflow import Workflow

wf = Workflow.load_module("grid_price_sweep.py")    # the proving workflow of milestone 3
base = Project.get("Demo").get_network("data-centre")

# While the modeller builds the sweep, they run it up to the branches (milestone 2).
run = wf.run(base=base, up_to="sweep")
await run

preview = run.get_step_preview("sweep/3/solve")
print(preview.value)
# {'is_feasible': True, 'objective': 41873.2, 'detail': None, 'run_id': '6c1f…'}
for table in preview.tables:
    print(f"{table.name:<22} {len(table.rows):>3} of {table.row_count}")
# Bus                      1 of 1
# Generator                2 of 2
# Generator.p_max_pu      10 of 8760
# Generator.p             10 of 8760
# Load                     1 of 1
# StorageUnit              1 of 1
# StorageUnit.p           10 of 8760
# ...
```

This sample shows the recommended option of decisions 2, 3, 8 and 9. The objective is an
example value.

### Save a step output, in a notebook

```python
saved = run.save_step_output(
    "sweep/3/solve",
    as_new_network=NetworkRef(project="Demo", name="data-centre-160"),
    title="Grid at 160 EUR/MWh",
)

info = Project.get("Demo").get_network("data-centre-160").version_info
print(info.authoring_step)
# workflow_run_id='6c1f…' step_key='sweep/3/solve'
```

`save_step_output` takes `as_new_network` or `as_new_version_of`, as the `save` step does
(decision 27 of #956). The saved version records the run and the step, as a version that
the `save` step writes does. This sample shows the recommended option of decisions 9 and
10.

### The versions that the runs of a workflow saved

```python
from tz_ps_workflow import ProjectWorkflows

for saved in ProjectWorkflows.get("Demo").get("grid-price-sweep").list_saved_versions():
    print(saved.workflow_run_id[:8], saved.step_key, saved.network.name, saved.network.version_id)
# 6c1f2a9e sweep/3/solve data-centre-160 3f2c…
```

This sample shows the recommended option of decision 11.

### After the cache time

```python
run.get_step_preview("sweep/3/solve")
# StepOutputExpiredError: the outputs of the run '6c1f…' were deleted on 2026-11-11,
# 7 days after their last use; save an output to keep it

Project.get("Demo").get_network("data-centre-160")    # the saved network stays
```

This sample shows the recommended option of decisions 5, 6 and 9.

### Through HTTP

```text
GET  /api/workflow-runs/6c1f…/preview?step=sweep/3/solve
200  {"step_key": "sweep/3/solve", "value": {...}, "tables": [...]}

POST /api/workflow-runs/6c1f…:save-step-output
     {"step_key": "sweep/3/solve",
      "as_new_network": {"project": "Demo", "name": "data-centre-160"},
      "title": "Grid at 160 EUR/MWh"}
201  {"project": "Demo", "name": "data-centre-160", "version_id": "3f2c…"}

GET  /api/projects/Demo/workflows/grid-price-sweep/saved-versions
200  {"items": [{"workflow_run_id": "6c1f…", "step_key": "sweep/3/solve",
                 "network": {"project": "Demo", "name": "data-centre-160",
                             "version_id": "3f2c…"}, "saved_at": "…"}], ...}

GET  /api/projects/Demo/networks/data-centre-160/versions
200  {"items": [{"version_id": "3f2c…", ...,
                 "authoring_step": {"workflow_run_id": "6c1f…",
                                    "step_key": "sweep/3/solve"}}], ...}

GET  /api/workflow-runs/6c1f…/preview?step=sweep/3/solve      (8 days later)
410  {"type": "/problems/step-output-expired", ...}
```

This sample shows the recommended option of decision 12. The `/api` prefix is the one
that the samples of the milestone 1b epic use.

### In the side panel of a node

```text
  [ Solve   solve ]  succeeded        Side panel: solve
                                      Run 6c1f2a9e, branch 3 of 4, 2 hours ago
                                      is_feasible  true    objective  41873.2
                                      Generator      2 of 2 rows
                                      Generator.p   10 of 8760 rows
                                      ...
                                      [ Run up to here ]  [ Save output... ]
```

The panel reads the step key of the selected branch from the node read of milestone 1b,
and then reads the preview of that step key. This sample shows the recommended option of
decision 14.

## Why this is not trivial

- **A RECOMPUTE step keeps no output.** Only a RECORD step goes through the recorder and
  writes its output (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_engine.py:125-139`).
  `check_predicate` and `update_component` are RECOMPUTE
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/steps.py:91`, `:99`), and
  `get_step_output` raises for them (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_run.py:79-82`)
  (milestone 1 stack, #1169). So a preview of every step needs a new write.
- **Recovery reads the full output of each RECORD step.** On a replay the engine loads the
  recorded output from the object store (`_engine.py:136-139`, milestone 1 stack, #1169). A
  run can wait for a process with its step package for any time (decision 29 of #956). So
  a deletion by age must never reach a live run.
- **The code already warns against a timer on outputs.** The start-up sweep of handovers
  says "Do not add an age to this test", because a timer would delete a handover that a
  replay needs (`backend/libs/tz_ps_runner/src/tz_ps_runner/handover.py:68-71`). The rule
  "A handover is deleted by an action, never by a clock" is in `backend/CLAUDE.md:577`.
- **A solve writes its network three times.** The solve step writes an input handover and
  a target handover under its prefix
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_solve_handovers.py:18-25`). The record
  of its `SolveResult` then writes the solved network again, under `recorded/value/network`
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_step_outputs.py:106-121`).
- **The `ObjectStore` port knows no time and no size.** It has read, write, `exists`,
  `discard` and `iterate_keys_under`, and nothing else
  (`backend/libs/tz_ps_ports/src/tz_ps_ports/object_store.py:12-53`). The only adapter is
  local disk (`backend/libs/tz_ps_local_objectstore/src/tz_ps_local_objectstore/local_object_store.py:31-48`).
  An S3 or GCS adapter does not exist yet (`backend/libs/tz_ps_local_objectstore/pyproject.toml:5-7`).
  Decision 9 of the milestone 5 epic recommends a new package, `tz_ps_s3_objectstore`.
- **The first 10 rows of a network are not a network.** `Network.validate` checks that each
  reference names a component that the network holds
  (`backend/src/tz_ps_composer/network.py:285-303`). A generator in the first 10 can name a
  bus that is not in the first 10. So a preview cannot be a cut `Network`.
- **A recorded value refuses NaN and infinity, but a network holds them.** The record of a
  plain value raises `UnsupportedValueError` for a number that is not finite
  (`_step_outputs.py:158-165`). The contract spells such a number as a string
  (`backend/libs/tz_ps_models/src/tz_ps_models/float_array.py:17-21`).
- **A read of a deleted output gives a wrong message today.** An absent record raises
  `StepOutputNotRecordedError`, which says that "a RECOMPUTE step keeps none"
  (`_step_outputs.py:82-103`).
- **The `save` step works only inside a run.** It reads the current step for the run id
  and the step key (`steps.py:155-156`), and `get_current_step` raises
  `StepOutsideRunError` outside a run (`_engine.py:264-268`) (milestone 1 stack, #1169).
- **A save of one step output to one network replays.** `save_network_as` answers the
  first version when the holder of the name has the same authoring step
  (`backend/src/tz_ps_composer/project.py:1069-1084`). The PostgreSQL warehouse finds a
  version by its workflow run and step key
  (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/postgresql/network_warehouse.py:888-897`)
  (milestone 1 stack, #1169).
- **No read lists versions by workflow run.** `list_versions` reads one network, and has no
  filter for an authoring step
  (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/warehouse.py:738-765`). A save
  can write into any project (decision 27 of #956).
- **Each backend keeps the authoring step in another way.** git keeps it as two commit
  trailers (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/git_document_store/_git.py:101-105`, `:629-630`).
  PostgreSQL keeps it in two columns with no index
  (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/postgresql/_schema.py:100-101`, `:123-124`).
  A backend with no genealogy keeps it on the first version only
  (`backend/libs/tz_ps_models/src/tz_ps_models/version.py:92-94`) (milestone 1 stack, #1169).
- **A workflow run already names its workflow.** `WorkflowRunRequest` holds `project` and
  `workflow_name`, each `None` only on a run the store held before it recorded them
  (`backend/libs/tz_ps_models/src/tz_ps_models/workflow_run.py:120-136`). The draft of this
  epic said the opposite, and the correction is ledger entry C2: the record of a save needs
  nothing from milestone 5.
- **The engine gets two stores and nothing else.** The composition root builds it through
  an entry point, with the workflow run store and the object store
  (`backend/src/tz_ps_composer/dependencies.py:183-213`). The composer cannot import
  `tz_ps_workflow` (`backend/pyproject.toml:294-301`) (milestone 1 stack, #1169). So a
  setting for the cache cannot reach the engine through its constructor.
- **A step key holds `/`, and no route takes a path parameter that holds `/`.** A step key
  has one part for each loop around the step (`_engine.py:239-241`, milestone 1 stack,
  #1169). The contract percent-encodes the one path value that can hold brackets
  (`contracts/openapi/core-api.yaml:3489-3496`).
- **The HTTP contract shows no authoring step.** `NetworkVersion` has `authoring_run_id`,
  `restored_from` and `copied_from`, and no workflow run or step
  (`contracts/openapi/core-api.yaml:407-440`).
- **Three of the four assumptions about milestone 1b are already facts.** The resource
  `/workflow-runs/{id}` is on `main`, with `/steps`, `/graph` and `/nodes` beside it
  (`contracts/openapi/core-api.yaml:7775`, `:7794`, `:7841`, `:7876`), and so is the run
  page `frontend/src/routes/_shell/workflow-runs/$id.tsx`. So the routes of decision 12 and
  the link of decision 13 wait for nothing. This is ledger entry C2.

## Decisions

### 1. What a step keeps once its run ends: **Superseded**

**Decided on 2026-12-03 by the owner: option B.** The end of a run deletes no network. A
run keeps the recorded network of every step until the sweep of decision 6 deletes the
run, a cache time after its last use. The owner accepts the storage cost that option B
names below.

Option A and decision 9 of
`docs/specs/2026-11-11-workflow-loop-over-a-list-design.md` cannot both hold. Decision 9
says that a run from a step names the objects of the earlier run and copies none. The
first step such a run reuses is often a `load`, which is not a solve, so option A had
already deleted its network when the earlier run ended. A run from a step then failed with
`StepOutputNotKeptError` before it ran anything.

`StepOutputNotKeptError`, and the HTTP problem `step-output-not-kept`, stay. A run that a
release before this one ended kept the network of its solve alone, so a read of another
step of such a run still answers that error.

**The earlier decision, now superseded:** option A. At the end of a run the engine keeps
the network of each solve, and the output of each pass and each loop, and deletes each
other network handover. Every JSON record stays whole. Decided by Claude on the owner's
instruction of 2026-11-13, not by the owner. Ledger entry D1 in
`.context/super-epic-817/epic-1441-ledger.md`.

The meeting rule says that a solve keeps its full output, and each other step keeps a
preview. Recovery needs the full output of each RECORD step while the run is live
(`_engine.py:136-139`, milestone 1 stack, #1169). A run from a step (milestone 2) reads the
outputs of an earlier run after that run ended. This decision refines decisions 9 and 17
of #956.

- **Option A: at the end of a run, keep only the networks that a solve or a later run
  needs.** While a run is live, every RECORD step keeps its full output. When the run
  ends, in any status, the engine keeps the network of each solve, and the output of each
  pass and each loop that milestone 2 records (decision 8 of the milestone 2 epic). It
  deletes each other network handover. The JSON
  record of every step stays whole, so a plain value or a report stays readable in full.
  A step is a solve when its output is a `FeasibilityReport`, which the engine already
  reads for the infeasible status (`_engine.py:119-123`, milestone 1 stack, #1169).
  Consequences:
  - storage after a run holds the networks of solves, passes and loops, the previews and
    the JSON records only;
  - `get_step_output` and `save_step_output` of the network of a `load` step, after the
    run, raise `StepOutputNotKeptError`;
  - a run from a step (milestone 2) whose input is a deleted network must fail with
    `StepOutputNotKeptError`. It must not run that step again, because milestone 2 uses
    earlier outputs "as they are";
  - a process that stops between the end of the run and the deletion leaves the networks.
    The sweep of decision 6 deletes them later.
- **Option B: keep the full output of every RECORD step until the cache deletes it.**
  Each step also gets a preview. A modeller reads the preview; the engine and a save read
  the full output. Consequences:
  - a run from a step can reuse every recorded output for 7 days;
  - storage holds a full network for each `load` step and each custom RECORD step of each
    run, for 7 days. On a network with a year of hourly results, that is about 110 million
    numbers for each copy (`backend/CLAUDE.md:556-569`);
  - this departs from the storage rule of the meeting, so the owner must agree it.

**Recommendation:** A, because it follows the rule of the meeting, and it keeps each
output that a run from a step of milestone 2 reads after a run ends.

### 2. What "the first 10 rows" are, for each kind of output: **Decided**

**Decided:** option A. The first 10 rows of each table, and the full row count of each.
Decided by Claude on the owner's instruction of 2026-11-13, not by the owner. Ledger entry
D2 in `.context/super-epic-817/epic-1441-ledger.md`.

A step can return a `Network`, a plain value, or a frozen Pydantic model of these (decision
26 of #956). A report (milestone 3) is a table.

- **Option A: the first 10 rows of each table, and the size of each table.**
  - A `Network`: one table for each component type, with the first 10 components by name
    and a column for each static attribute. One table for each attribute that holds a
    series, for example `Generator.p_max_pu`, with the first 10 timesteps and a column for
    each component. Each table records its full row count, as `NetworkRecord.component_counts`
    does (`backend/libs/tz_ps_models/src/tz_ps_models/network.py:1448-1450`). A solved
    network includes its output series, for example `Generator.p`.
  - A report: its first 10 rows, and its row count.
  - A plain value: the value, with each list, tuple and dict cut to its first 10 items,
    and a mark when the engine cut it. A number, a `bool` or a `str` stays whole.
  - A model: each plain field as a plain value, and each `Network` field as its tables.

  Consequences: the solve of the Seville data centre previews 1 bus, 2 generators and 10 of
  its 8760 hours. The reads that the HTTP API has today use the same cut: a page of
  components (`contracts/openapi/core-api.yaml:4161-4200`) and a window of timesteps
  (`contracts/openapi/core-api.yaml:3115-3140`). A network with 10,000 components in one
  series table gives a wide preview, because only the rows are cut. A series table names its
  first column `timestep` and each later column for a component, so a component named
  `timestep` gives the table two columns of that name. A reader of a `PreviewTable`, the HTTP
  route of sub-issue 6 and the side panel of sub-issue 8 included, therefore reads a cell by
  its column index, never by its column name.
- **Option B: the component tables only, with no series.** Consequences: the preview is
  small. A modeller does not see a load profile or a dispatch, which is the main output of
  a solve.
- **Option C: counts only.** The number of components of each type and the number of
  timesteps. Consequences: the preview is the smallest. It does not meet "first 10 rows".

**Recommendation:** A, because it is the meeting's "first 10 rows" for every kind of
output, and it shows what a modeller checks first in a solve.

### 3. The form of a stored preview: **Decided**

**Decided:** option A. One JSON document for each step, `preview.json`, as `StepPreview`
and `PreviewTable` in `tz_ps_models`. Decided by Claude on the owner's instruction of
2026-11-13, not by the owner. Ledger entry D3 in
`.context/super-epic-817/epic-1441-ledger.md`.

- **Option A: one JSON document for each step, `preview.json`, as a new model
  `StepPreview` in `tz_ps_models`.** It goes under
  `workflow-run/<run_id>/<step key>/preview.json`, beside the recorded output. A step id
  cannot hold a `.`, so the key cannot clash with a step (decision 20 of #956).

  ```python
  # tz_ps_models/step_preview.py
  class PreviewTable(BaseModel):
      name: str                                  # "Generator", or "Generator.p" for a series
      columns: tuple[str, ...]
      rows: tuple[tuple[JsonValue, ...], ...]    # 10 rows or fewer
      row_count: int                             # the rows of the whole table

  class StepPreview(BaseModel):
      step_key: str
      value: JsonValue                           # plain values and plain fields, cut
      is_cut: bool
      tables: tuple[PreviewTable, ...]
  ```

  Consequences: one read gives the whole preview, to a notebook and to HTTP with no
  conversion. A number that is not finite is spelled as `NON_FINITE_BY_SPELLING` spells it
  (`float_array.py:17-22`). The engine builds it from the output in memory, when the step
  ends, so it reads no stored series.
- **Option B: a cut handover, `topology.json` and `series.parquet`.** Consequences: it
  reuses the handover codec. The cut network fails `Network.validate`
  (`backend/src/tz_ps_composer/network.py:264-278`), so no `Network` read can open it. A
  report and a plain value need a second form.
- **Option C: one parquet object for each table.** Consequences: a preview of a network
  with 30 series attributes is 30 or more objects, and 30 reads for one preview.

**Recommendation:** A, because 10 rows are small, and one model serves the notebook, HTTP
and the editor of milestone 8.

### 4. What a solve keeps in full: **Decided**

**Decided:** option C, narrowed. The solve step deletes its input handover, and the record
of a `Network` names an existing handover in place of a second copy **only when those keys
are under the same step's own prefix**, `workflow-run/<this run id>/<this step key>/`.
Without that rule a run from a step would record its output as a reference into the earlier
run's objects, and the deletion of the earlier run would break it. The step's prefix, and
not the run's, because a step frees objects under its own prefix while the run is live: the
solve step frees its input once the solve has an outcome. Under the run's prefix a later
step could record that input, which is then gone. Decided by Claude on the owner's
instruction of 2026-11-13, not by the owner. Ledger entry D4 in
`.context/super-epic-817/epic-1441-ledger.md`.

**The supersession of decision 1 on 2026-12-03 removes the second reason this rule once
had,** that the end of the run deleted the handover of each step that is not a solve. The
rule stays, for the reason above. Its cost is that a step which records a network it read
from an earlier step of the same run writes a second copy of it.

A solve keeps its input handover, its target handover and a second copy of the solved
network in its record (`_solve_handovers.py:18-25`, `_step_outputs.py:91-105`, milestone 1
stack, #1169).

- **Option A: keep all three, as milestone 1 does.** Consequences: no change. Each solve
  keeps its network about three times for 7 days.
- **Option B: delete the input handover when the solve step ends.** Consequences: two
  copies stay. A replay of the step writes the input again and gets the same run through
  its idempotency key (`_solve_handovers.py:24`), so it needs no input that the step
  deleted.
- **Option C: B, and the record names the target handover in place of a second copy.**
  A `Network` already tells a change by the hash of its content
  (`backend/src/tz_ps_composer/network.py:430-431`, `:1199-1200`, milestone 1 stack, #1169). So
  `Network.load_handover` can keep its keys while that hash stays the same. The record of
  a `Network` that still matches its handover names those keys. Consequences: one copy stays. This refines decision 26 of #956: a recorded
  network is still a handover, but a shared one. A step that changes the network after the
  solve, in place, writes a new handover, as today.

**Recommendation:** C, because a solved network is the largest object that a run keeps,
and C keeps one copy of it with no loss.

**A solve step that reaches no outcome leaves both handovers for the sweep of decision 6.**
The step frees its input once the solve run has an outcome, and its target when the solve
failed. Until the run has an outcome, the solve process may still read the input
(`network.py:1323`), and a replay of the step gets that same solve run through its
idempotency key and writes neither handover again. So a step that a store error or a cancel
stops before the outcome must leave both objects rather than delete what a replay needs.

### 5. What one cache entry is, and what counts as a use: **Decided**

**Decided:** option A. An entry is a run, and the end of the run, a read, a save and the
start of a run from a step each count as a use. Decided by Claude on the owner's
instruction of 2026-11-13, not by the owner. Ledger entry D5 in
`.context/super-epic-817/epic-1441-ledger.md`.

- **Option A: an entry is a run.** All the outputs of one run go together. These are uses:
  the end of the run, a read of a preview or an output, a save of an output, and the start
  of a run from a step that reads the run (milestone 2). The 7 days start again at each
  use. Consequences: one row of the workflow run store holds the time of the last use. A
  run is readable in full or not at all, so a run from a step never finds half a run.
- **Option B: an entry is the output of one step.** Each step output has its own last use.
  Consequences: an index row for each step of each run; a ten-year loop has about 30. A
  read of one preview keeps only that step. A run from a step can find some inputs deleted
  and others kept.
- **Option C: an entry is a run, and only the end of the run counts.** The outputs go 7
  days after the run ends, whatever the modeller reads. Consequences: no write on a read.
  A modeller who edits a workflow for more than 7 days loses the outputs that they read
  each day. It is not "least recently used".

**Recommendation:** A, because a run is the unit that a modeller builds and edits, and
the 7 days then count from the last use, as a least-recently-used cache does.

### 6. How the cache deletes an entry on the `ObjectStore` port: **Decided**

**Decided:** option A. A sweep over an index in the workflow run store, with
`outputs_used_at` and `outputs_deleted_at` on the run record and guarded writes. Decided
by Claude on the owner's instruction of 2026-11-13, not by the owner. Ledger entry D6 in
`.context/super-epic-817/epic-1441-ledger.md`.

- **Option A: a sweep over an index in the workflow run store.** The workflow run record
  gains `outputs_used_at` and `outputs_deleted_at`, in the next SQLite revision and the next
  PostgreSQL revision. The sweep lists each ended run whose last use is older than the
  limit. It marks the run deleted with a write guarded on that last use, then discards
  each key under `workflow-run/<run_id>/`. A read records its use with a write guarded on
  "not deleted", so a read either wins and keeps the run, or raises
  `StepOutputExpiredError`. The sweep keeps a run whose outputs a run that is not deleted
  names, through `StepRecord.reused_from_run_id` of milestone 2. A use of the later run is
  a use of each run that it names. Consequences:
  - it works on the local adapter, and on the S3 adapter that milestone 5 recommends, with
    no port change;
  - the sweep never lists a live run, so it keeps the rule of
    `backend/libs/tz_ps_runner/src/tz_ps_runner/handover.py:68-71`;
  - `backend/CLAUDE.md` gains one line beside the handover rule: a step output is deleted
    by a clock, once its run has ended.
- **Option B: a lifecycle rule of the bucket.** S3 and GCS can delete objects under a
  prefix some days after their creation. Consequences: local disk has no such rule, and
  this epic adds none to the S3 adapter of milestone 5. A rule counts from creation, not from the last use. It would delete the outputs of
  a live run that waits for more than 7 days.
- **Option C: add the time of each object to the `ObjectStore` port.** The port gains a
  method that lists keys with their last write time
  (`backend/libs/tz_ps_ports/src/tz_ps_ports/object_store.py:12-53`). Consequences: every
  adapter must give it. A read writes nothing, so a time of last use needs a second write
  to the object. A sweep must still ask the workflow run store which runs are live.
- **Option D: A, with a size limit in bytes.** When the outputs pass the limit, the sweep
  deletes the least recently used runs first. Consequences: the port must give the size of
  an object, and every adapter must give it. No write measures its bytes today. Nobody has
  given a limit for a deployment.

**Recommendation:** A, because it needs no port change, and the store that knows which
runs are live is the same store that holds the last use.

### 7. Which process runs the deletion, and where its settings come from: **Decided**

**Decided:** option A. `WorkflowRuns.discard_unused_outputs(unused_since)`, called by the
take-over loop once in each `durable.output_sweep_seconds` (default 3600), with
`durable.step_output_days` (default 7). Decided by Claude on the owner's instruction of
2026-11-13, not by the owner. Ledger entry D7 in
`.context/super-epic-817/epic-1441-ledger.md`.

The composer cannot import the engine, and builds it with two stores only
(`backend/src/tz_ps_composer/dependencies.py:183-213`, milestone 1 stack, #1169). Config is
"One JSON document, one top-level key per package", and only the composition root reads it
(`backend/CLAUDE.md:262-288`).

- **Option A: a method on the `WorkflowRuns` port, which the take-over thread calls.**
  `WorkflowRuns.discard_unused_outputs(unused_since: datetime) -> list[str]` answers the
  runs that it deleted. The durable runtime's take-over loop
  (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/takeover.py:132-160`,
  milestone 1 stack, #1169) calls it once in each `durable.output_sweep_seconds` (default
  3600). `DurableConfig` gains `step_output_days` (default 7). Consequences:
  - the key layout of step outputs stays in `tz_ps_workflow`;
  - a test gives `unused_since`, so it needs no clock;
  - each process that runs workflows sweeps, a notebook and the desktop app included. Two
    processes that sweep one run both discard the same keys, and `discard` raises nothing
    for an absent key (`object_store.py:43-45`).
- **Option B: a DBOS scheduled workflow.** `tz_ps_durable_runner` registers a workflow that
  DBOS starts once an hour, across all processes, and it calls the same port method.
  Consequences: one sweep at a time. A new DBOS workflow must be registered before launch
  (decision 12 of #956). The settings are the same as in A.
- **Option C: a sweep at start-up only, as the start-up sweep of handovers does.**
  Consequences: no thread. A server that runs for weeks never deletes an output.
- **Option D: a new top-level key `workflow`.** The settings go under their own key, not
  under `durable`. Consequences: the class that declares the key must live where the
  composition root can import it, so not in `tz_ps_workflow`. It is a second key for the
  durable runtime, against "one top-level key per package".

**Recommendation:** A, because it reuses the thread that already runs on a timer in each
process, and the settings stay with the package that reads them.

### 8. How a modeller gets a preview while they build or edit a workflow: **Decided**

**Decided:** option A. A preview is always the output of a run. Decided by Claude on the
owner's instruction of 2026-11-13, not by the owner. Ledger entry D8 in
`.context/super-epic-817/epic-1441-ledger.md`.

- **Option A: a preview is always the output of a run.** While they build, the modeller
  runs up to the step that they want to see (milestone 2), and reads its preview. After an
  edit, they run from the edited step (milestone 2). The side panel of a node shows the
  preview of the latest run of the workflow (decision 14). Consequences: no second way
  to run a step. A preview has a run id, so a save names its run and step.
- **Option B: a preview run.** A new kind of run that runs the steps so far, keeps no run
  history and cannot save. Consequences: a second kind of run in the workflow run store
  and in the HTTP API. Milestone 9 must leave it out of the run history.
- **Option C: a preview call with no run.** The HTTP request runs the steps and answers the
  preview. Consequences: a solve can take minutes, and an HTTP request cannot wait that
  long. It has no recovery, and its output has no run id for a save.

**Recommendation:** A, because milestone 2 already gives a run up to a step and a run from
a step, and a preview then needs no new kind of run.

### 9. The calls that read a preview and save a step output, and their errors: **Decided**

**Decided:** option A. `WorkflowRun.get_step_preview` and `WorkflowRun.save_step_output`,
with the four new errors in `tz_ps_workflow.errors`. Decided by Claude on the owner's
instruction of 2026-11-13, not by the owner. Ledger entry D9 in
`.context/super-epic-817/epic-1441-ledger.md`.

- **Option A: two methods on `WorkflowRun`.**

  ```python
  def get_step_preview(self, step_key: str) -> StepPreview: ...
  def save_step_output(
      self,
      step_key: str,
      *,
      as_new_version_of: NetworkRef | None = None,
      as_new_network: NetworkRef | None = None,
      title: str = "save from a workflow run",
  ) -> NetworkRef: ...
  ```

  The save takes the output if it is a `Network`, or the one `Network` field of a model,
  for example `SolveResult.network`. Each read and each save records a use (decision 5).
  New errors in `tz_ps_workflow.errors`:
  - `StepOutputExpiredError`: the cache deleted the run's outputs;
  - `StepOutputNotKeptError`: the network of the step is gone, which a run that an
    older release ended answers for every step but its solve (decision 1);
  - `StepPreviewNotFoundError`: the step did not end with an output, for example it
    failed or did not run;
  - `NetworkNotInOutputError`: the output holds no `Network`, or more than one.

  `get_step_output` raises `StepOutputExpiredError` in place of the wrong
  `StepOutputNotRecordedError` (`_step_outputs.py:67-88`, milestone 1 stack, #1169).
  Consequences: the handle that reads the run also saves from it. The modeller cannot give
  a wrong run id or step key.
- **Option B: a method on `Project`.** `Project.save_step_output(run_id, step_key, ...)`.
  Consequences: the composer cannot import `tz_ps_workflow` (`backend/pyproject.toml:294-301`,
  milestone 1 stack, #1169), and the output's key layout lives there. So the method needs
  a new port.
- **Option C: no new save call.** The modeller reads `get_step_output` and calls
  `Project.save_network_as(..., authored_by=AuthoringStep(...))` (`project.py:1069-1084`,
  milestone 1 stack, #1169). Consequences: no new code. A modeller can write any run id and
  step key into a version, so the record of who made a network is not reliable.

**Recommendation:** A, because the run that holds the output is the only object that
knows its run id, its step key and whether its outputs are still kept.

### 10. What a saved version records, and what a second save does: **Decided**

**Decided:** option A. The same `AuthoringStep` as the `save` step writes, with no new
field, and a second save of one output to one name answers the first version. Decided by
Claude on the owner's instruction of 2026-11-13, not by the owner. Ledger entry D10 in
`.context/super-epic-817/epic-1441-ledger.md`.

- **Option A: the same `AuthoringStep` as the `save` step.** The version records the
  workflow run id and the step key of the output
  (`backend/libs/tz_ps_models/src/tz_ps_models/version.py:47-62`, milestone 1 stack, #1169).
  A save as a new version follows the rule of a run's save (decision 27 of #956). An
  unpinned `as_new_version_of` takes the current version as its parent when the save
  starts, so the saved version becomes current. Consequences:
  - no new trailer, column or revision;
  - a second save of one output to one network answers the first version, by the replay
    rule (`project.py:1069-1084`, milestone 1 stack, #1169). A save to another name writes
    another network;
  - a version cannot tell a `save` step from a save by a modeller. The title can;
  - on a backend with no genealogy, a save as a new version keeps no authoring step
    (`version.py:92-94`, milestone 1 stack, #1169). Decision 11 must not depend on it.
- **Option B: `AuthoringStep` gains `is_saved_by_modeller`.** Consequences: a new git
  trailer, a new PostgreSQL column and revision, and a new JSON field. A version can tell
  the two saves apart. The replay rule must then compare the new field too.
- **Option C: a second save always writes a new version.** The save gets its own
  idempotency key, not the authoring step. Consequences: two clicks write two equal
  versions. An HTTP retry after a lost response also writes two.

**Recommendation:** A, because the done-when needs only the run and the step, and the
replay rule makes a repeated save safe.

### 11. How the service lists the versions that the runs of a workflow saved: **Decided**

**Decided:** option B, narrowed. The workflow run store holds a table of saves. The row
names the workflow by the project and the workflow name that the run's own request already
holds (`workflow_run.py:129-130`), not by the `WorkflowKey` of milestone 4, which is on no
branch of `main`. Decided by Claude on the owner's instruction of 2026-11-13, not by the
owner. Ledger entry D11 in `.context/super-epic-817/epic-1441-ledger.md`.

This assumes that milestone 5 records the workflow on each workflow run.

- **Option A: a query of the warehouse.** A new read lists the versions with an authoring
  step in a set of workflow runs, across all networks of all projects. Consequences:
  - PostgreSQL needs an index on `authoring_workflow_run_id`, which it has not
    (`postgresql/_schema.py:100-101`, `:123-124`, milestone 1 stack, #1169);
  - git must read the trailers of every commit of every network
    (`_git.py:629-630`, milestone 1 stack, #1169). The time grows with the whole history;
  - a backend with no genealogy loses the authoring step at the next write (`version.py:92-94`).
- **Option B: the workflow run store records each save.** A new table holds the
  `WorkflowKey` of milestone 4, the run id, the step key, the network's project and name,
  the version id and the time. The `save` step and `save_step_output` write a row after
  the warehouse write. The list reads the rows of the workflow, so a row stays after
  milestone 9 deletes its run. Consequences:
  - one query on every backend, and no change to the warehouse;
  - a process that stops between the two writes leaves no row. A replay of the `save`
    step, or a second `save_step_output`, answers the same version and writes the row
    (decision 10);
  - a rename leaves the row on the old name. The list reads the name through the alias
    that a rename records (`warehouse.py:768-776`). A deleted network leaves its row, and
    a read of it answers `NetworkNotFoundError`.
  - the row's `saved_at` is taken after the warehouse write answers, so a rename that lands
    between the write and the row reads as earlier than the save and does not apply to it.
    The list then answers that one save under the name it had before the rename. This window
    is accepted: it is as long as one row write, and the version's own creation time, which
    would close it, is not on the warehouse's write result.
- **Option C: read the outputs of each `save` step.** A `save` step answers the
  `NetworkRef` that it saved (`steps.py:145-161`, milestone 1 stack, #1169). Consequences:
  no new table. It misses each save by `save_step_output`, and it ends when the cache
  deletes the run's outputs.

**Recommendation:** B, because it is one query on every backend, and the version keeps its
authoring step for the network page as well.

### 12. The HTTP routes for previews, saves and saved versions: **Decided**

**Decided:** option A. The step key goes in the query or the body, and the four problem
types are 410 `step-output-expired`, 409 `step-output-not-kept`, 404
`step-preview-not-found` and 422 `network-not-in-output`. Decided by Claude on the owner's
instruction of 2026-11-13, not by the owner. Ledger entry D12 in
`.context/super-epic-817/epic-1441-ledger.md`.

A step key holds `/` (`_engine.py:239-241`, milestone 1 stack, #1169), and no route of the
contract takes a path parameter that holds `/`. The contract has no `410` today.

- **Option A: the step key in the query or the body.**
  - `GET /workflow-runs/{id}/preview?step=<step key>` answers a `StepPreview`;
  - `POST /workflow-runs/{id}:save-step-output` takes the step key, the target and the
    title, and answers 201 with the saved `NetworkRef`, as `networks/{name}:copy` takes a
    custom method;
  - `GET /projects/{project}/workflows/{name}/saved-versions` answers one page of saves;
  - `NetworkVersion` gains `authoring_step`, `{workflow_run_id, step_key}` or null;
  - problems: 410 `step-output-expired`, 409 `step-output-not-kept`, 404
    `step-preview-not-found`, 422 `network-not-in-output`.

  Consequences: the generated client of the frontend needs no special path. A proxy that
  decodes `%2F` in a path cannot break a request.
- **Option B: the step key as the last part of the path.**
  `GET /workflow-runs/{id}/previews/{step_key:path}`. Consequences: the URL reads well.
  OpenAPI cannot state a path parameter that holds `/`, so the contract and the generated
  client disagree with the server.
- **Option C: A, with 404 in place of 410.** Consequences: no new status for a client. A
  client must read the problem `type` to know that a retry cannot help.

**Recommendation:** A, because it keeps the contract exact, and 410 tells any client that
the output will not come back.

### 13. Does milestone 7 show the run and the step on the network page: **Decided**

**Decided:** option B. `NetworkLineage` shows one line, with the run linked to
`/workflow-runs/$id`, which is already on `main`. Decided by Claude on the owner's
instruction of 2026-11-13, not by the owner. Ledger entry D13 in
`.context/super-epic-817/epic-1441-ledger.md`.

The network page shows "Copied from" for a copy, from the first version's `copied_from`
(`frontend/src/features/networks/network-lineage.tsx:16-26`).

- **Option A: the contract only.** `NetworkVersion.authoring_step` is in the HTTP API, and
  the network page shows nothing new. Consequences: the done-when holds in
  the notebook and through HTTP. A modeller who opens the network in the browser does not
  see where it came from.
- **Option B: one line in `NetworkLineage`.** A version with an authoring step shows
  "Saved from workflow run 6c1f2a9e, step sweep/3/solve". The run links to the run page
  `/workflow-runs/$id` of milestone 1b. Consequences: a small frontend change and one
  test. The line on the first version alone matches "Copied
  from"; a later version that a workflow saved shows the line in the History rail.

**Recommendation:** B, because a modeller sees networks in the browser, and the change is
small.

### 14. What the side panel of a node shows, and what it lets a modeller do: **Decided**

**Decided:** option B, narrowed to what `main` reaches: the panel and the save dialog on
the run page. The editor of milestone 8 and "Run up to here" are blocked, because neither
the editor nor a start route exists. Decided by Claude on the owner's instruction of
2026-11-13, not by the owner. Ledger entry D14 in
`.context/super-epic-817/epic-1441-ledger.md`.

The editor of milestone 8 and the run page of milestone 1b both show a graph of steps. The
node read of milestone 1b gives the step key of each node and pass (the milestone 1b epic,
decision 10). A step id stays the same across an edit (decision 20 of #956).

- **Option A: the preview, read-only.** The panel of a selected node shows the preview of
  that step in the latest run of the workflow. In a loop or a branch, it shows the pass or
  the branch that the strip selects (the milestone 1b epic, decision 11). Consequences:
  - a modeller sees an output in the browser, but starts a run up to a step only from a
    notebook, and saves only from a notebook or through HTTP;
  - a node with no output in the latest run shows why: not run, failed, expired or not in
    that run's version of the workflow.
- **Option B: A, with two actions.** "Run up to here" starts a run of the current version
  with `up_to` set to the node, through the start route of milestone 5. "Save output..."
  opens a dialog for a new network or a new version, and calls the save route of decision
  12. Consequences:
  - the capability "while they build or edit" of #817 holds in the browser too;
  - the dialog follows the form rules of the frontend, and needs a picker of the networks
    of a project for a new version;
  - "Run up to here" needs no other route, because milestone 2 adds `up_to` to the start.
- **Option C: A, on the run page of milestone 1b only.** The editor shows no preview.
  Consequences: a modeller who edits must open the run page to see an output.

In each option, a preview from a run of an earlier version of the workflow shows the
version, so the modeller knows that the step can have changed since that run.

**Recommendation:** B, because the editor is where a modeller builds and edits, and both
actions reuse routes that exist when milestone 7 starts.

## What this epic builds now, and what is blocked

Milestone 1 is merged. Milestones 2 (#1436), 3 (#1437), 4 (#1438), 5 (#1439) and 8
(#1442) are open, and nothing of theirs is on `main`. This epic builds each sub-issue as
far as `main` reaches, and records the rest as blocked in the pull request body, which
then says "#<n>" and not "Closes #<n>". Milestone 2 set that pattern in pull requests
#1936 and #1938. Ledger entry C3 holds the whole split.

| Sub-issue | Built now | Blocked, and by what |
| --- | --- | --- |
| 1 | all of it | nothing |
| 2 | the end-of-run deletion, the solve's input handover, the shared handover, `StepOutputNotKeptError` | the keep rule for a pass and a loop output, and the run from a step: #1436. A loop records no output yet, so the test of a loop whose pass is not a solve waits for #1436; `_Place.holds` already refuses a handover of a pass. |
| 3 | the two columns, the revisions, the guarded writes, the port method, the sweep call, the settings | the rule that keeps an earlier run while a later run names it: `StepRecord.reused_from_run_id` of #1436 |
| 4 | all of it | nothing |
| 5 | the store read of the saves of one workflow | `list_saved_versions` on a `StoredWorkflow`: #1438 |
| 6 | all three routes, `authoring_step`, the four problem types | nothing |
| 7 | all of it | nothing |
| 8 | the panel, the reason for an absent output, the save dialog, on the run page | the same panel in the editor: #1442; "Run up to here": #1436 and #1439 |
| 9 | the preview, the save and the cache time, on a workflow that `main` reaches | the grid price sweep and its 160 EUR/MWh branch: #1437 |

## Changes by package

- `backend/libs/tz_ps_models`: `StepPreview` and `PreviewTable`; `SavedStepOutput` (`WorkflowKey`,
  run id, step key, `NetworkRef`, time); `WorkflowRunRecord` gains `outputs_used_at` and
  `outputs_deleted_at`.
- `backend/libs/tz_ps_ports`: `WorkflowRuns.discard_unused_outputs(unused_since)`.
- `backend/libs/tz_ps_datawarehouse`: `WorkflowRunStore` gains a guarded record of a use, a
  list of ended runs unused since a time, a guarded mark of deletion, a record of a save
  and a list of saves for a set of runs, with the sync and async forms; the next SQLite
  revision and the next PostgreSQL revision, which hold the two cache columns and the
  table of saves (decisions 6 and 11). The milestone needs no new `APPLICATION_VERSION`.
- `backend/libs/tz_ps_workflow`: the preview builder for each kind of output; the engine
  writes a preview when each step ends, a RECOMPUTE step included; the deletion of the
  networks other than those of solves, passes and loops at the end of a run; the solve
  step deletes its
  input handover; the record of a network names its handover when the network has no
  change; `WorkflowRun.get_step_preview` and `save_step_output`; the save record in the
  `save` step; `WorkflowEngine.discard_unused_outputs`; `list_saved_versions` on the
  stored workflow of milestone 4; the four new errors.
- `backend/src/tz_ps_composer`: `Network.load_handover` keeps its keys until the network
  changes (decision 4).
- `backend/libs/tz_ps_durable_runner`: `DurableConfig.step_output_days` and
  `output_sweep_seconds`; the take-over loop calls the sweep.
- `backend/libs/tz_ps_http`: the three routes; `authoring_step` on the version schemas;
  the four problem types.
- `contracts/openapi/core-api.yaml`: the three routes, the `StepPreview`, `SavedStepOutput`
  and `AuthoringStep` schemas, `authoring_step` on `NetworkVersion` and
  `NetworkSeriesWrite`, and the 410 response.
- `frontend/src/features/networks/network-lineage.tsx`: the line "Saved from workflow
  run", with a link to the run page (decision 13, option B only).
- `frontend`: the preview in the side panel of a node, in the editor and on the run page;
  "Run up to here" and the save dialog (decision 14, option B only).
- `backend/CLAUDE.md`: one line beside "A handover is deleted by an action, never by a
  clock": a step output is deleted by a clock once its run has ended.
- `docs/examples/workflow`: the proving notebook.
- `backend/tests/features`: the scenarios for previews, saves and the cache time.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Each step that ends with an output has a preview, a RECOMPUTE step included | engine tests through `WorkflowRun.get_step_preview` |
| A network with 25 generators and 48 timesteps previews 10 of 25 and 10 of 48, with the counts | preview tests through `get_step_preview` |
| A preview spells NaN and infinity as strings, and reads back | the same |
| A report of 12 rows previews 10 rows and a row count of 12 | the same, with the collect step of milestone 3 |
| A list of 8760 numbers previews 10, marked as cut | the same |
| A failed step has no preview, and the read raises `StepPreviewNotFoundError` | the same |
| The end of a run keeps the network of every step, and every JSON record stays whole | engine tests that list keys through `ObjectStore.iterate_keys_under` |
| A run from `years/8` of the ten-year workflow, after the first run ends, reads the output of pass 7 | engine tests through the run from a step of milestone 2 |
| A run killed during a pass, and recovered, reads every recorded output in full | durable tests, in a child process that is killed and started again |
| A solve keeps one copy of its network, and no input handover, when its step ends | engine tests that list keys under the step's prefix |
| The output of a `load` step reads back after the run, and a read of one whose network is gone raises `StepOutputNotKeptError` | engine tests |
| The sweep deletes the outputs of a run 7 days after its last use | engine tests through `WorkflowRuns.discard_unused_outputs` with a given time |
| A read moves the last use, so the outputs stay 7 days more | the same |
| The sweep never deletes the outputs of a live run, of any age | the same, with a run that waits for a step package |
| The sweep keeps an earlier run while a run that is not deleted names it, and a use of the later run is a use of the earlier run | the same, with a run from a step of milestone 2 |
| A read after the deletion raises `StepOutputExpiredError`, also from `get_step_output` | the same |
| A read and a sweep of one run at the same time: the read wins, or it raises `StepOutputExpiredError` | workflow run store contract tests for the guarded writes, on SQLite and PostgreSQL |
| The take-over loop calls the sweep once in each `output_sweep_seconds` | durable runtime tests with a short interval |
| `save_step_output` as a new network records the run and the step on the version | composer and engine tests on each warehouse kind |
| A second save to the same name answers the first version; another holder of the name raises `NetworkAlreadyExistsError` | the same |
| A save as a new version of an unpinned `NetworkRef` becomes the current version | the same |
| Each save, by a `save` step or by `save_step_output`, is in `list_saved_versions` with its run and step | workflow run store contract tests, and engine tests |
| A renamed network stays in the list under its new name | the same |
| A save stays in the list after its run record is deleted | workflow run store contract tests |
| The HTTP routes answer 200, 201, 404, 409, 410 and 422 as decision 12 says | HTTP scenarios |
| `GET .../versions` shows `authoring_step` | HTTP scenario, and the contract check of CI |
| The network page shows "Saved from workflow run" for a saved version, with a link to the run page | a frontend test of `NetworkLineage` (decision 13, option B) |
| The side panel of a node shows the preview of the latest run, for the pass or branch that the strip selects | frontend tests of the side panel, with the generated client mocked (decision 14) |
| A node with no output shows why: not run, failed, expired, or not in that run's version | the same |
| "Run up to here" starts a run with `up_to`, and "Save output..." saves the output | the same, and an end-to-end test in `frontend/e2e` (decision 14, option B) |
| The modeller previews the solve of the 160 EUR/MWh branch | the notebook, run in CI by `backend/tests/test_examples_notebooks.py`, an HTTP scenario, and the end-to-end test in the editor |
| They save it as a new network, and the network shows the run and the step that made it | the same |
| After the cache time, the preview is gone and the saved network stays | the same: the notebook calls the sweep with a time 7 days and 1 second after the last use |
| The saved network is equal to PyPSA at 160 EUR/MWh: solar MW and battery MW within 1e-6 MW, objective within 0.01 EUR | the notebook, against the same network solved in plain PyPSA |
| The proving workflow gives the same preview and the same saved network in the service | an HTTP scenario that runs the workflow through the routes of milestone 5 |
| With beta mode off, the frontend shows none of the pages, links and controls of this epic | Vitest tests of each beta gate |

## Sub-issues

1. #1969: Write a preview of each step's output, with the spec (size M)
2. #1970: Keep only the networks of solves, passes and loops once a run ends (size M)
3. #1971: Delete the outputs of a run that nobody used for 7 days (size L)
4. #1972: Save a step output as a new network or a new version (size M)
5. #1973: List the versions that the runs of a workflow saved (size S)
6. #1974: Previews, saves and saved versions through HTTP (size M)
7. #1975: Show the run and the step on the network page (size S)
8. #1976: Show the preview in the side panel of a node (size M)
9. #1977: The proving workflow of milestone 7 (size M)
