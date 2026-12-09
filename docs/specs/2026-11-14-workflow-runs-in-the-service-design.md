# Workflow runs in the service

Milestone 5 of the super epic #817, designed in epic #1439. A modeller starts a run of a
stored workflow through the HTTP API, polls it, cancels it, and the run continues after the
service restarts.

Each decision below was answered by Claude on 2026-11-13, on the owner's instruction to
build #817 unattended and to decide on their behalf. The ledger that lets the owner reverse
any one of them is `.context/super-epic-817/epic-1439-ledger.md`, outside this repository,
and is mirrored as a comment on #1439.

## Milestone 5, from #817

This text is a copy of milestone 5 in #817. If the two disagree, #817 is correct.

**Capabilities:**

- A modeller starts a run of the current version of a workflow through the HTTP API, and
  gives the values of its variables.
- A run continues after the service restarts. It does not run a finished step again.
- A modeller can cancel a run. The run stops at the next step boundary.
- The modeller polls for the status of each step and each pass.
- Two runs of one workflow cannot run at the same time.
- A modeller can edit a workflow during a run. The edit makes a new version, and the run
  continues on the version that it started with.

**Proving workflow:** the workflow of milestone 1, run in the service.

**Done when:**

- Each run gives the same results as the run from the notebook.
- The service stops during the solve of pass 3. After the restart, the run continues at
  pass 3, and does not solve passes 1 and 2 again.
- A restart does not repeat a save. The run of milestone 1 makes exactly one new version.
- An edit during a run makes a new version, and the run finishes on the old version.

## Goal and scope

A modeller starts a run of a stored workflow through the HTTP API. They give the values of
its variables and the solve params of the run. The service runs the current version of the
workflow. The modeller polls the run, its steps and its passes with the read routes that
milestone 1b built. The modeller can cancel the run. A restart of the service does not lose
the run, and does not repeat a step that ended. The HTTP API accepts no Python. It runs only
the code of a version that milestone 4 stored.

The HTTP API translates each request into a call to the fluent API. So a notebook can start
the same run of a stored workflow with the same rules, and the guard of "one live run for
each stored workflow" holds for both.

In scope:

- a Python call, `StoredWorkflow.run`, that starts a run of the version a `StoredWorkflow`
  handle holds;
- the start of a run over HTTP, `POST /api/projects/{project}/workflows/{name}/runs`, with
  `Idempotency-Key` and `If-Match`, and the cancel,
  `POST /api/workflow-runs/{id}/cancel`;
- the filter `workflow` on `GET /api/projects/{project}/workflow-runs`, the run listing that
  milestone 1b built;
- the workflow's version id on each workflow run record, and the fields
  `workflow_version_id` and `is_cancel_requested` on the run resource;
- the guard that refuses a second live run of one stored workflow;
- a cancel of a run that no live process holds, which ends the run at once;
- a cancel that also stops the network run of the solve in progress;
- a restart of the service that continues each run at once, and not after the take-over time;
- the capability `workflow_runs`, which milestone 1b designed and did not build;
- what the service does with a step package that it does not have;
- the proving workflow of milestone 1, run in the service.

Out of scope, and the milestone that adds it:

- the read routes of a workflow run (the list, one run, and the paged list of its steps and
  its nodes): milestone 1b built them. This milestone adds one filter and two fields;
- the run of an earlier version of a workflow: not planned. #817 runs the version the handle
  holds, which over HTTP is the current version; a modeller restores an earlier version
  first (milestone 4);
- the body fields `up_to`, `from_run_id` and `from_step_key`, and the problem types 422
  `step-key-not-found`, 422 `earlier-run-of-another-workflow`, 409 `earlier-run-not-ended`,
  422 `earlier-output-not-found` and 422 `earlier-run-not-stored`: milestone 2 (#1847),
  which owns the Python API behind them. Decision 11 settles their names and their place
  now;
- a restart in year 5 of the ten-year workflow, and the results of the ten-year workflow in
  the service: milestone 2. Its epic proves them through this milestone's route;
- the results of the grid price sweep in the service: milestone 3;
- the read of a report through the HTTP API: milestone 3;
- the editor and the list of available steps for the frontend: milestone 8. This milestone
  regenerates the frontend's client from the contract, and adds no page;
- previews of step outputs, the save of a step output, and the versions that the runs of a
  workflow saved: milestone 7;
- run history by plan: milestone 9;
- two servers on one PostgreSQL database and one object store, and the object store adapter
  that needs: decision 9 defers it to an issue of its own;
- the log of a run's progress through the HTTP API: no milestone yet;
- WebSockets: not planned. The meeting of 2026-10-14 chose polling;
- a read that fails after `Runner.cancel` recorded its cancel: no milestone yet.
  `Runner.cancel` reads the job to free the waiter before it stops the work
  (`backend/libs/tz_ps_runner/src/tz_ps_runner/runner.py:286`), so a failure of that read
  leaves the executor's cancel and the handover discard undone. The solve step logs the
  failure and keeps the solve, and its next poll asks for the cancel again, which
  completes both. The solve keeps running until one of those asks succeeds. The fix that
  makes the runner's own call whole belongs to `tz_ps_runner`, which no part of this
  milestone changes.

### What this epic takes from other milestones

- **Milestone 1b, built.** The read routes are on this base:
  `GET /api/projects/{project}/workflow-runs` (`contracts/openapi/core-api.yaml:7844-7869`),
  `GET /api/workflow-runs/{id}` (`:8137-8155`), the paged
  `GET /api/workflow-runs/{id}/steps` (`:8156-8202`),
  `GET /api/workflow-runs/{id}/graph` (`:8203-8237`) and
  `GET /api/workflow-runs/{id}/nodes` (`:8238-8286`), with the problem type 404
  `workflow-run-not-found` (`backend/libs/tz_ps_http/src/tz_ps_http/app.py:464`). The
  capability `workflow_runs` of its decision 12 was **not** built: `Capabilities` holds
  `network_history` and `run_measures` alone
  (`backend/src/tz_ps_composer/capabilities.py:23-27`,
  `contracts/openapi/core-api.yaml:626-642`). This milestone builds it, as decision 8 says.
- **Milestone 4, built on this base.** `ProjectWorkflows` and `StoredWorkflow` are in
  `backend/libs/tz_ps_workflow/src/tz_ps_workflow/_project_workflows.py:36-46`, `:48-57`, and
  the HTTP routes in `backend/libs/tz_ps_http/src/tz_ps_http/workflow_routes.py`.
  `ProjectWorkflows.open(name)` answers a `StoredWorkflow` at a version (`:96-108`), and
  `WorkflowKey(project, name)` is its key. A version names its code by hash, and a run of the
  same workflow writes the same text, so a run and a version share one code object
  (`_project_workflows.py:183-188`).
- **Milestone 1c, not built.** It adds custom constraints and custom loop tests. This epic
  needs nothing from it, and the guard and the start apply to its workflows too.
- **Milestone 2 (#1436), built and not merged.** Its rungs #1936 and #1938 wait on this
  milestone's route. Decision 11 names exactly what they add and where.

## Sample code

### The stored workflow

The workflow of milestone 1, `raise-gas`, is stored in the project `Demo` by milestone 4. Its
current version is `c41d07`.

### Start a run through the HTTP API

The server serves each path under `/api`
(`backend/libs/tz_ps_http/src/tz_ps_http/routes.py:345`).

```http
POST /api/projects/Demo/workflows/raise-gas/runs
Idempotency-Key: 0b7e2f4a-run-1
If-Match: "c41d07"
Content-Type: application/json

{
  "values": {
    "base": {"project": "Demo", "name": "short-of-supply"},
    "step_mw": 20.0
  },
  "solve_params": {"PyPSA": {"threads": 4}}
}
```

```http
HTTP/1.1 202 Accepted
Location: /api/workflow-runs/3f2a9c0d5e
Content-Type: application/json

{
  "id": "3f2a9c0d5e",
  "name": "raise-gas",
  "project": "Demo",
  "workflow_version_id": "c41d07",
  "status": "queued",
  "note": null,
  "is_cancel_requested": false,
  "submitted_at": "2026-11-20T09:00:00Z",
  "started_at": null,
  "finished_at": null
}
```

The `If-Match` names the workflow version that the modeller saw. If the workflow has a newer
version, the answer is 412 and nothing starts. The body is the run resource that milestone 1b
built, with the two fields that decision 12 adds.

### Refused requests

```http
HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{
  "type": "/problems/workflow-run-in-progress",
  "title": "Workflow has a run in progress",
  "status": 409,
  "detail": "The workflow 'raise-gas' of the project 'Demo' has the run '3f2a9c0d5e' in progress. Wait for it to end, or cancel it.",
  "run_id": "3f2a9c0d5e"
}
```

```http
HTTP/1.1 422 Unprocessable Content
Content-Type: application/problem+json

{
  "type": "/problems/invalid-workflow-values",
  "title": "Invalid workflow values",
  "status": 422,
  "errors": [
    {"location": "body.values.step_mw", "message": "holds 'twenty', which is not float"},
    {"location": "body.values.base", "message": "names the version '77b0c2', which is not the current version of the network 'short-of-supply'"}
  ]
}
```

```http
HTTP/1.1 422 Unprocessable Content
Content-Type: application/problem+json

{
  "type": "/problems/step-not-available",
  "title": "Step not available on this server",
  "status": 422,
  "detail": "the step 'set_fuel_cost' comes from the module 'my_cost_steps.costs', which no tz_ps_workflow.steps entry point announces; a run uses only the steps of an installed package that announces them"
}
```

### List the runs of one workflow, and poll a run

The list, the run, its steps and its nodes are milestone 1b's routes. This milestone adds the
one filter.

```http
GET /api/projects/Demo/workflow-runs?workflow=raise-gas&limit=20&offset=0
GET /api/workflow-runs/3f2a9c0d5e
GET /api/workflow-runs/3f2a9c0d5e/steps?limit=100&offset=0
GET /api/workflow-runs/3f2a9c0d5e/nodes
```

### Cancel

```http
POST /api/workflow-runs/3f2a9c0d5e/cancel
```

```http
HTTP/1.1 202 Accepted
Content-Type: application/json

{"id": "3f2a9c0d5e", "status": "running", "is_cancel_requested": true, "note": "cancel requested", ...}
```

The solve in progress stops when its solver next reads the cancel. The run then reads
`cancelled`, and the solve step reads `cancelled`.

### The same run in Python

The route calls the fluent API. `ProjectWorkflows` and `StoredWorkflow` are milestone 4's.
This milestone adds `StoredWorkflow.run`.

```python
from tz_ps_models import NetworkRef
from tz_ps_workflow import ProjectWorkflows

stored = ProjectWorkflows.get("Demo").open("raise-gas")       # a StoredWorkflow
run = stored.run(
    base=NetworkRef(project="Demo", name="short-of-supply"),
    step_mw=20.0,
    solve_params={"PyPSA": {"threads": 4}},
)
print(stored.version.version_id)
# 'c41d07'
await run
```

A second `stored.run(...)` while this run is live raises `WorkflowRunInProgressError`, the
error that the HTTP route maps to 409.

### The capability

The capability is available when the server binds a workflow engine.

```json
{
  "network_history": {"is_available": true, "reason": "configured", "detail": "This storage keeps every version of each network."},
  "run_measures": {"is_available": true, "reason": "configured", "detail": "This storage keeps the measures each run computes."},
  "workflow_runs": {"is_available": true, "reason": "configured", "detail": "This server shows workflow runs, and starts them with the steps that it installs."}
}
```

### A step package in the service image

An operator who needs a step package that the image does not install builds an image from the
service image.

```dockerfile
FROM tz-ps-composer:<version>
USER root
RUN pip install --no-cache-dir my-cost-steps==1.2.0
USER 10001:10001
```

### The proving notebook

The notebook starts a server in a child process, and calls the HTTP API as a modeller does.

```python
import json
import subprocess
import time
from pathlib import Path

import httpx

root = Path("service-root")

server = subprocess.Popen(
    ["tz-ps-composer", "serve", "--no-open", "--root", str(root), "--port", "8765"],
    stdout=subprocess.PIPE,
    text=True,
)
url = json.loads(server.stdout.readline())["url"]
api = httpx.Client(base_url=f"{url}/api")

started = api.post(
    "/projects/Demo/workflows/raise-gas/runs",
    json={"values": {"base": {"project": "Demo", "name": "short-of-supply"}}},
).json()
run_url = f"/workflow-runs/{started['id']}"
while api.get(run_url).json()["status"] in {"queued", "running"}:
    time.sleep(1)
steps = api.get(f"{run_url}/steps", params={"limit": 100}).json()["items"]
```

## Why this is not trivial

- **A workflow run names its workflow, but not the version.** `WorkflowRunRequest` holds
  `project` and `workflow_name`
  (`backend/libs/tz_ps_models/src/tz_ps_models/workflow_run.py:129-130`), and SQLite revision
  0016 and PostgreSQL revision 0006 hold both columns. Neither holds the version id, so
  nothing can say which version a live run started with, and nothing can show that an edit
  during a run left the run on the old version.
- **Nothing refuses a second live run.** `WorkflowRunStore.create` raises only
  `WorkflowRunAlreadyExistsError`, for a run id the store holds
  (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/workflow_run_store.py:30-38`,
  `adapters/outbound/sqlite/workflow_run_store.py:58-77`).
- **DBOS cannot hold "one live run for each workflow".** Each process takes workflow runs
  only from a run queue of its own
  (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/runtime.py:210`,
  `:221-227`). DBOS 3.4.0, the locked version (`backend/uv.lock:665-666`), makes a
  deduplication id unique within one queue only, and refuses deduplication on a partitioned
  queue.
- **A restarted service waits five minutes before it continues a run.** Each launch makes a
  new random executor id
  (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/runtime.py:158`). A process
  takes over the runs of an executor whose last beat is older than `takeover_seconds`
  (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/takeover.py:44-49`), 300
  seconds by default
  (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/config.py:56`). A clean
  stop leaves its beat in the table: `stop_durable_runtime` stops the take-over loop and
  destroys DBOS, and writes nothing
  (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/runtime.py:229-241`), and
  `ExecutorHeartbeatStore` has no call that removes one beat
  (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/heartbeat_store.py:6-24`).
- **A cancel only marks the run.** `record_cancel_request` sets a flag
  (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/workflow_run_store.py:77-80`),
  and the engine reads it before each step
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_engine.py:108-112`). A run that waits for
  a process with its step package never runs a step
  (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/takeover.py:77-81`,
  `:118-125`). With the guard of this milestone, such a run would block its workflow for good.
- **A cancel does not stop a solve today, but the runner can.** Decision 29 of #956 lets a
  solve in progress run to its end, and `backend/CLAUDE.md` records that rule.
  `Runner.cancel` already stops a solve when its solver next reads
  `SolveRequest.cancellation`
  (`backend/libs/tz_ps_runner/src/tz_ps_runner/runner.py:248-263`). The solve step holds the
  network run it awaits (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/steps.py:170-178`),
  so the step itself is where a cancel can reach it.
- **A save and a solve are already safe on a replay.** `save_step_version` answers the
  version that an earlier call of the same step saved
  (`backend/src/tz_ps_composer/project.py`), and the warehouse writes one version for each
  `StepSave.authored_by`. A replayed solve step sends the idempotency key
  `workflow:<run id>:<step key>`
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_solve_handovers.py:24`), so it gets the
  same network run. The restart tests of this milestone check this in the service. They need
  no new code for it.
- **An edit cannot change a live run's code.** A run writes its module under the hash of its
  text and records the hash
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_launch.py:50-58`). Recovery reads the
  module by that hash.
- **A stored workflow regenerates to the same text.** `ProjectWorkflows.open` parses the
  stored module with `parse_generated_text`
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_project_workflows.py:106`), which refuses
  any text that is not the exact generated text. So `run_workflow` writing the module again
  gives the same hash as the version's `code_hash`, and the run reads the version's own code.
- **The service refuses an absent step package before anything runs.**
  `StepRegistry.validate_usable_step` raises `UnknownStepError` for a step of a module that no
  `tz_ps_workflow.steps` entry point announces
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_registry.py:97-113`), and
  `run_workflow` calls it for each step before it records the run
  (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_launch.py:98-105`). The parser refuses the
  same modules, so the server never imports a module that it does not install.
- **The image installs the release wheel alone** (`Dockerfile:63-68`). The wheel folds in each
  workspace member that `_NOT_RELEASED` does not name
  (`backend/ci_scripts/generate_release_manifest.py:35-41`), so it carries `tz_ps_workflow`
  and its steps.
- **The network run is the pattern for the start.** `POST …/runs` takes an `Idempotency-Key`
  and an `If-Match`, and answers 202 with a `Location`
  (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py:3602-3637`).
- **One process runs at most `worker_concurrency` workflow runs.** The run queue takes that
  limit (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/runtime.py:269-271`), 2
  by default (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/config.py:34`). A
  third run stays `queued`.
- **Two servers need an object store that both can read.** `StorageConfig.kind` takes
  `"local"` alone
  (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/config.py:45`), and the
  composition root builds a `LocalObjectStore`
  (`backend/src/tz_ps_composer/dependencies.py:410`). An import also stages its file under
  the local storage root. Decision 9 defers that work.

## Decisions

Every decision is **Decided** by Claude, under the owner's instruction of 2026-11-13. Each
links to the ledger entry that says how to reverse it.

### 1. What a network variable takes through the HTTP API — **Decided**

A variable of type `NetworkRef` takes any pinned version in the notebook, and an unpinned one
is pinned when the run starts (decision 27 of #956;
`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_run_values.py:92-97`). The meeting of
2026-10-14 says that the service runs only the current version of a network.

- **Option A: any version, as the notebook takes it.** The service then runs earlier versions
  of a network, against the meeting's rule.
- **Option B: project and name only.** The run pins the current version, and refuses a
  `version_id`. The modeller can see a version and get another one, if a save comes between.
- **Option C: a `version_id` only while it is current.** The run refuses a version that is not
  current, naming the variable, so the modeller reloads. It is the rule that `If-Match` gives
  a network run (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py:3628`).

**Decided:** C, by Claude. It keeps the meeting's rule, and the modeller runs the version that
they saw. The refusal is an entry of `invalid-workflow-values` at `body.values.<name>`, so a
form shows it beside the other refused variables.

### 2. How the run route reports values that it refuses — **Decided**

`build_run_values` raises the first error that it finds, as `MissingArgumentError` or
`TypeMismatchError` (`backend/libs/tz_ps_workflow/src/tz_ps_workflow/_run_values.py:20-25`, `:56-64`, `:66-89`).

- **Option A: one problem, `invalid-workflow-values`, with one entry for each refused
  variable.** Each entry is at `body.values.<name>`. The start collects every failure into one
  `InvalidRunValuesError`. This is the shape of `invalid-solve-params`
  (`backend/libs/tz_ps_http/src/tz_ps_http/app.py:615-622`).
- **Option B: one problem for each typed error.** `missing-argument`, `type-mismatch` and
  `unsaved-network`, each with one failure. A form sees one refused field for each request.

**Decided:** A, by Claude. A form shows every refused field at once, as it does for solve
params. The typed errors stay, and the new error gathers them: `build_run_values` keeps
raising the first one, and a second call, `build_run_value_failures`, collects every failure
for the start to raise as one.

### 3. What a second start of one workflow gets — **Decided**

#817 says "two runs of one workflow cannot run at the same time". It does not say what the
second start gets.

- **Option A: 409 `workflow-run-in-progress`, with the id of the live run.** Nothing starts.
  The modeller waits, or cancels the live run and starts again. A retry with the same
  `Idempotency-Key` gets the first run, as a network run does.
- **Option B: the second run waits as `queued`, and starts when the first ends.** DBOS cannot
  hold the wait (decision 4, option D), so the engine needs a queue of its own for each
  workflow. A modeller who starts twice by mistake runs twice.
- **Option C: the second start cancels the first.** A click can stop an hour of solves.

**Decided:** A, by Claude. It is the simplest rule, and the modeller sees the live run.

### 4. What holds "one live run for each workflow" — **Decided**

The run record gains the workflow's version id (sub-issue 1). The question is which mechanism
refuses the second live run.

- **Option A: a partial unique index in the workflow run store.** The index holds `(project,
  workflow_name)` of each run whose status is `queued` or `running` and that names a workflow
  version. SQLite and PostgreSQL both have partial indexes, and a unique index treats NULLs as
  distinct on both. `create` turns the violation into `WorkflowRunInProgressError`. A run frees
  the key in the write that ends it.
- **Option B: one guarded insert, `INSERT … SELECT … WHERE NOT EXISTS`.** It follows the rule
  for a SQL write (`backend/libs/tz_ps_datawarehouse/CLAUDE.md`). But under PostgreSQL's
  default isolation, two inserts at the same time each see no live run, and both write.
- **Option C: lock milestone 4's workflow row, then insert.** This needs the workflow store
  and the run store in one database and one transaction. On a `GIT` warehouse the runs live in
  SQLite and the workflows in git, so this cannot hold on every warehouse kind.
- **Option D: DBOS deduplication or a partitioned queue.** Not possible with a run queue for
  each process (see "Why this is not trivial").

**Decided:** A, by Claude. The database refuses the second run on both kinds, with no race.

**What the index covers.** The index covers a run that names a workflow version, which is a
run of a *stored* workflow. A plain `Workflow.run(project=…)` from a notebook records no
version, so it takes no guard: an ad-hoc builder that happens to share a stored workflow's
name is not that workflow. A `StoredWorkflow.run` from a notebook does record one, so the rule
holds for a notebook and for the service alike, which is what "Goal and scope" above promises.

### 5. How soon a restarted service continues a run — **Decided**

This refines decision 29 of #956.

- **Option A: as decided.** After any restart, a run waits until the old beat is older than
  `takeover_seconds`, 300 seconds by default. A test sets a short time.
- **Option B: a clean stop stops its runs, then removes its beat.** `stop_durable_runtime`
  asks the engine to stop each run of this process (`WorkflowRuns.stop_runs`). The engine
  cancels the wait of each step that runs on its loop, such as a solve, and records no end and
  no step outcome, so another process continues the run from the records it has. The stop then
  removes the beat of its executor, through a new `ExecutorHeartbeatStore.discard_beat`, and
  the next process takes the runs in its first cycle, which runs at once
  (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/takeover.py:157-163`). A
  container stop sends SIGTERM to the server (`deploy/entrypoint.sh:23-27`), and the lifespan
  stops the runner. A crash still waits `takeover_seconds`.

  Nothing can end work that runs in a thread: `DBOS.destroy()` leaves it, and a cancel of the
  wait on it would leave it running. So the engine counts the threads of each run, a step and
  the write of its output included, and cancels no run that holds one. The stop waits a short
  time for such a run, and keeps its beat when the run outlives that wait, so the next process
  waits `takeover_seconds` for it, as it does after a crash.

  The count covers every thread the engine starts, and the `@step` contract makes a step's own
  thread work go through the public `run_in_a_thread`, which counts it too. A thread a step
  starts by any other means is not counted, so the stop reports that run as stopped and the
  next process replays its step while that thread still runs here. A step of this repository
  starts no such thread, and a counting executor on the engine's loop would not catch one
  either, because a step may start a thread without the loop.

  The beat answers for every workflow of the executor, not for its runs alone: the take-over
  recovers each PENDING workflow of an executor whose beat has gone. A solve, an import, an
  export and a figures backfill all outlive `DBOS.destroy()`, and this part stops none of them,
  so the stop keeps the beat while this process still runs one of them. A later part can stop
  them as this part stops a run; until then, a stop during a solve costs each run of that
  process the take-over limit.
- **Option C: the holder of the root lock takes every run at start.** A notebook on the same
  root takes no root lock, so the server would take a run that a live notebook runs, and two
  processes would run its steps.
- **Option D: a fixed executor id for each server, from the config.** Two processes with one
  id, by mistake, run one run two times.

**Decided:** B, by Claude, and the stop of each run by the owner (2026-12-04). The beat alone
was not safe: the step of a run went on here while the next process replayed it. A deploy
continues each run at once, and the beat stays while work that this part cannot stop still runs
here, so no workflow has two processes for `takeover_seconds` after the last beat. Nothing writes
the beat after the stop, and another process deletes a beat older than that limit. A solve that
outlives the limit loses the guarantee: the next process replays the step while the solve still
runs here. `discard_beat` is named by the verb table's `discard_`
row: absence is not a fault, so a second stop is not an error.

**Amended 2026-12-08, by the owner: recover at start-up (#3250).** Two cases still cost a run
the take-over limit: a stop during a solve, and a server that ends without its stop, such as a
kill. Each now continues in the first cycle of the next server.

- **A stop ends each solve process, then removes its beat.** This is the later part that
  option B names, for a solve alone. `stop_durable_runner` calls `stop_solves_in_this_process`
  (`tz_ps_runner`) before `stop_durable_runtime`. Each solve kills its process and raises
  `SolveStoppedError` (`tz_ps_ports`), which is not an `Exception`, for the reason
  `WorkflowRunStoppedError` is not: the worker records no outcome, DBOS records no end, and the
  workflow leaves this process as PENDING. The worker holds the solve step of a job from its
  start, so the stop also waits, 5 seconds at most, for a step that has not reached its solver
  yet, and the solver then refuses it. The stop then finds no solve here and removes the beat.
  An import, an export, a measures backfill and a figures backfill still outlive the stop, and
  each still keeps the beat. So does the publish of a solve, which runs in a thread.
- **The server writes its executor id into `conductor.lock`, and the next holder of the lock
  removes the beat of that executor.** The lock is an OS lock on an open file, so the process
  that gets it knows that the holder before it has ended, and each of its threads with it. The
  parent watch of a solve process ends that process when its parent ends. `RootLock.stop`
  empties the file, so the next holder reads an id only when the holder before it ended
  without its stop. A stop that keeps its beat is not such an end: the process can go on, with
  the work that kept the beat, and take the lock again. The durable runtime reads the id
  through `ExecutorMark`, removes that one beat before its first take-over cycle, and writes
  its own id.

This is not option C. The server takes no run at its start: it removes the beat of one
executor, the one that held the same lock and has ended. A notebook takes no root lock, so it
writes no id and no server removes its beat, and the run of a live notebook stays with it. The
run of a killed notebook still waits `takeover_seconds`, and so does the run of a killed server
whose root no server takes again.

### 6. What a cancel stops — **Decided**

This refines decision 29 of #956, which lets a solve in progress run to its end. In each
option, a cancel of a run that no live process holds ends it as `cancelled` at once, with a
write guarded on its executor. Without that, a run that waits for a step package blocks its
workflow for good.

- **Option A: as decided.** The solve in progress runs to its end, and keeps its result. The
  run stops before the next step. A run with a one-hour solve stops up to an hour after the
  cancel.
- **Option B: the cancel also cancels the network run of the solve in progress.** The solve
  step watches the run's cancel mark while it waits for its network run, and calls
  `Runner.cancel` (`backend/libs/tz_ps_runner/src/tz_ps_runner/runner.py:248-263`) when the
  mark is set. The solver stops when it next reads the cancel. The solve step and the run read
  `cancelled`. A solve that began to write its result (`RunWritingResultsError`) runs to its
  end, as in option A.

**Decided:** B, by Claude. A modeller in the service expects a cancel to stop the work, and
the runner already does it for a network run. `backend/CLAUDE.md` records the old rule under
**Workflow runs**, and this milestone rewrites that sentence.

A cancel can also land after the engine read the mark, and it then ends a run that this
process still runs. So `record_steps` answers `CONFLICT` for a run that ended, and the
engine runs no step whose write gets that answer. Without the answer, a process that
stalled past its beat would run its next step beside the process that holds the run now,
and a `workflow.save` step would write a version of a network minutes after the modeller
read the run as `cancelled`. A run that another process took over but did not end is live,
so the answer is `APPLIED` and this guard does not reach it; the guard for that is the
executor's own id on each step write, which no part of this milestone builds.

### 7. How the service gets a step package — **Decided**

A person in the browser cannot install a step library (#956, "Goal and scope"). The image
installs the release wheel alone (`Dockerfile:63-68`).

- **Option A: only the steps that the image installs.** An operator who needs another package
  builds an image from the service image. The start refuses a workflow whose code calls a step
  that the server does not have, with 422 `step-not-available`, before anything runs.
- **Option B: a build argument, `STEP_PACKAGES`, in the `Dockerfile`.** The build installs the
  named packages, as `DATABASE` chooses the driver today (`Dockerfile:40-46`). The refusal of
  option A stays.
- **Option C: a config key that names packages for the server to install at start.** Each
  start then needs the package index, and a config file can run any code that the index holds.

**Decided:** A, by Claude. It needs no change to the image, and option B can come later with
no change to the API. `deploy/` gains a note with the `FROM` recipe above.

### 8. How the capability covers the start of a run — **Decided**

The capability `workflow_runs` that milestone 1b's decision 12 designed was not built.

- **Option A: one capability, `workflow_runs`, covering the read and the start.** It is
  available when the server binds a workflow engine
  (`backend/src/tz_ps_composer/dependencies.py:196-216`), which is what both need. One new
  `CapabilityReason`, `workflow-engine-not-installed`, as milestone 1b's decision 12 named it.
- **Option B: two capabilities, `workflow_runs` and `workflow_run_start`.** A page asks two.
  No server today can show a run and not start one, so the two always give the same answer.

**Decided:** A, by Claude. One capability holds while the two answers are always equal, and
option B can come when a server first differs. This milestone builds the capability whole,
because milestone 1b did not.

### 9. Which object store lets two servers share one storage — **Decided**

Decision 29 of #956 puts two servers in this milestone, once the stores move to PostgreSQL and
the object store to S3 or GCS. The stores have moved.

- **Option A: one server in this milestone, and an issue of its own for the second.** The
  two-server work moves out, against the plan of decision 29.
- **Option B: `tz_ps_s3_objectstore`, on the S3 API.** One adapter reaches AWS, MinIO for CI
  and the desktop, and GCS through its XML API with HMAC keys.
- **Option C: `tz_ps_gcs_objectstore`, on the GCS API.** It fits a service on Google Cloud
  only. CI needs a GCS emulator.

Size of B or C: one new package of about 300 lines, a config change, the move of import
staging into the object store, a MinIO or emulator service in CI, and a test with two servers.

**Decided:** A, by Claude, and this is the decision the owner should look at first.
`backend/CLAUDE.md` says "**Confirm a new runtime dependency, or a change to wheel or
packaging config, with the user first**", and the root `CLAUDE.md` says a concrete technology
is asked for, not chosen. Claude cannot satisfy either rule unattended, and an S3 client is
both. **Option B would have been right if the owner had named the client library and agreed to
a MinIO service in CI.** Nothing else in this milestone depends on it: every "Done when" line
of #817 is met with one server. The work moves to an issue of its own, which this epic opens,
and milestone 6 or a later one can take it.

### 10. How CI proves a run in the service — **Decided**

- **Option A: three parts.** BDD HTTP scenarios in the test process for the API. One test that
  runs `tz-ps-composer serve` in a child process, stops it during the solve of pass 3 of the
  workflow of milestone 1, and starts it again. A notebook in `docs/examples/workflow` that
  starts a server in a child process and calls the HTTP API. `serve` writes its URL on one
  line, and CI runs each notebook
  (`backend/tests/test_examples_notebooks.py`).
- **Option B: option A without the notebook.** #817 asks for a published notebook for each
  proving workflow, and this one would show no HTTP call.
- **Option C: build the image in CI, and drive the container.** It tests the image and the
  entry point too. Each run of CI builds the frontend and the wheel, which takes several
  minutes.

**Decided:** A, by Claude. It tests a real restart, and shows a modeller the HTTP calls.
Milestones 2 and 3 can reuse the child-process test for their own workflows.

### 11. What milestone 2 adds to the run route, and under which names — **Decided**

This decision is new. Milestone 2's rungs #1936 and #1938 are written against a route that
this milestone builds, and #1936 leaves three request fields and four problem types to it. The
Python API behind them, `Workflow.run(up_to=…)` and `Workflow.run_from`, is on milestone 2's
own stack and **not** on this base: `up_to`, `run_from`, `StepKeyNotFoundError`,
`EarlierRunNotEndedError` and `EarlierOutputNotFoundError` appear nowhere under
`backend/libs/tz_ps_workflow/src`, `backend/libs/tz_ps_models/src`,
`backend/libs/tz_ps_http/src` or `backend/src`.

- **Option A: this milestone builds the route and names what milestone 2 adds.** The request
  body is `WorkflowRunCreate`, with `values` and `solve_params`. Milestone 2 adds three
  optional fields to it, and four problem types, in the rung that first raises them.
- **Option B: this milestone builds milestone 2's rungs 5 and 6 as well.** Two epics' work in
  one, and milestone 2's decisions are not this epic's to make.
- **Option C: this milestone publishes the three fields now and refuses them.** A contract
  that names a field the server refuses is worse than one that does not name it.

**Decided:** A, by Claude. The names below are fixed now, so milestone 2 adds them and nothing
is renamed:

| What milestone 2 adds | Where |
| --- | --- |
| `up_to` | a field of `WorkflowRunCreate`, the step key to stop after |
| `from_run_id` | a field of `WorkflowRunCreate`, the earlier run to reuse outputs from |
| `from_step_key` | a field of `WorkflowRunCreate`, the step of that run to start at |
| 422 `step-key-not-found` | a problem type, from `StepKeyNotFoundError` |
| 422 `earlier-run-of-another-workflow` | a problem type |
| 409 `earlier-run-not-ended` | a problem type, from `EarlierRunNotEndedError` |
| 422 `earlier-output-not-found` | a problem type, from `EarlierOutputNotFoundError` |
| 422 `earlier-run-not-stored` | a problem type, from `EarlierRunNotStoredError` |

The stored record takes its own three names, and `up_to` is the one that differs from the
wire. A field named `up_to` on the record would read as a step key on a model whose other
keys say so:

| What milestone 2 adds to `WorkflowRunRequest` | The wire field it carries |
| --- | --- |
| `up_to_step_key` | `up_to` |
| `from_run_id` | `from_run_id` |
| `from_step_key` | `from_step_key` |

The route's path, `POST /api/projects/{project}/workflows/{name}/runs`, and its two headers,
`Idempotency-Key` and `If-Match`, are exactly what #1936 and #1938 name. `WorkflowRunCreate`
is not `additionalProperties: false`-closed against growth: three optional fields are a
compatible addition.

### 12. What the run resource answers that it does not today — **Decided**

Milestone 1b's `WorkflowRun` answers `id`, `name`, `project`, `status`, `note`, `submitted_at`,
`started_at` and `finished_at` (`contracts/openapi/core-api.yaml:3126-3160`).

- **Option A: add `workflow_version_id` and `is_cancel_requested`.** The first shows that an
  edit during a run left the run on the old version, which is a "Done when" line of #817. The
  second is what a cancel's 202 answers, so a poll after a cancel is meaningful.
- **Option B: add those two, and `values` and `solve_params` as well.** The draft of this epic
  showed them on the resource. `GET /api/workflow-runs/{id}/graph` already answers the value of
  each variable (`contracts/openapi/core-api.yaml:8203-8237`), so the list route would carry
  every value of every run on every page.
- **Option C: a sub-resource, `GET /api/workflow-runs/{id}/values`.** A third route for what
  the graph route already answers.

**Decided:** A, by Claude. Two fields, both needed by a "Done when" line or by the cancel.
`values` and `solve_params` stay on the graph route, where a client reads them once.

### 13. Where the two new routes live, and which file holds each — **Decided**

- **Option A: the start in `workflow_routes.py`, the cancel in `routes.py`.** The start's path
  is `/projects/{project}/workflows/{name}/runs`, under milestone 4's workflow paths, and that
  file's rule is that each route calls a `ProjectWorkflows` method and reaches no warehouse
  (`backend/libs/tz_ps_http/src/tz_ps_http/workflow_routes.py:1-12`). The cancel's path is
  `/workflow-runs/{id}/cancel`, beside the four workflow-run reads in `routes.py:3976-4110`.
- **Option B: both in `routes.py`.** The start would then sit away from the other routes of
  its path, and `routes.py` is already 4,200 lines.
- **Option C: a third file for both.** A reader looking for a `/workflow-runs/` route would
  have two files to check.

**Decided:** A, by Claude. Each route sits with the routes of its own path.

### 14. How the run record names the workflow version — **Decided**

The draft of this epic proposed `WorkflowVersionRef`, with `key: WorkflowKey` and
`version_id: str`, on `WorkflowRunRequest`.

- **Option A: one flat field, `workflow_version_id: StorableText | None`.**
  `WorkflowRunRequest` already holds `project` and `workflow_name`
  (`workflow_run.py:129-130`), which are the two halves of a `WorkflowKey`, so a nested ref
  would hold them a second time. One column on each database, and the guard's index reads the
  columns that are already there.
- **Option B: `WorkflowVersionRef` as the draft proposed.** The record would then hold the
  project and the name twice, and a reader would have to know which copy the store's filter
  reads.

**Decided:** A, by Claude. `None` for a run that names no stored version, which is every
`Workflow.run` from a notebook and every run the store held before this milestone.

## Changes by package

- `backend/libs/tz_ps_models`: `WorkflowRunRequest.workflow_version_id` (decision 14).
- `backend/libs/tz_ps_datawarehouse`: `WorkflowRunFilter.workflow_name`;
  `WorkflowRunStore.create` refuses a second live run of one stored workflow with
  `WorkflowRunInProgressError`, which lives here because the store contract documents it as
  raised; `ExecutorHeartbeatStore.discard_beat` and its async form (decision 5); SQLite
  revision 0026 and PostgreSQL revision 0021, which add the `workflow_version_id` column and
  the partial unique index of decision 4. No new `APPLICATION_VERSION`, because no step of a
  DBOS workflow changes.
- `backend/libs/tz_ps_durable_runner`: a clean stop discards its beat (decision 5);
  `ExecutorMark` and `DurableRuntime.executor_mark`, and a start that discards the beat of the
  executor the mark names (decision 5, amended).
- `backend/libs/tz_ps_ports`: `SolveStoppedError` (decision 5, amended).
- `backend/libs/tz_ps_runner`: `stop_solves_in_this_process` and
  `start_solves_in_this_process`; `LocalSolveWorker.solve` holds its step for the stop, and
  `LocalProcessSolver.solve` kills its process at the stop (decision 5, amended). No new `APPLICATION_VERSION`, because no step, parameter or type a
  step returns changes.
- `backend/src/tz_ps_conductor`: `RootLock` holds the executor id of its holder;
  `stop_durable_runner` stops the solves first (decision 5, amended).
- `backend/libs/tz_ps_workflow`: `StoredWorkflow.run`; `build_run_value_failures` and
  `InvalidRunValuesError` (decision 2); a network variable pinned to the current version and a
  stale one refused (decision 1); `WorkflowRun.cancel` ends a run that no live process holds
  (decision 6); the solve step stops its network run on a cancel (decision 6).
- `backend/libs/tz_ps_http`: the start route in `workflow_routes.py` and the cancel route in
  `routes.py` (decision 13); the filter `workflow` on the run listing; the fields
  `workflow_version_id` and `is_cancel_requested` on the run resource (decision 12); the
  problems `workflow-run-in-progress`, `invalid-workflow-values` and `step-not-available`; the
  capability `workflow_runs` on the capabilities body (decision 8).
- `contracts/openapi/core-api.yaml`: the two routes, `WorkflowRunCreate`, the two fields on
  `WorkflowRun`, the query parameter, the three problems and the capability.
- `frontend-sdk/src/generated` and `frontend/src/sdk`: regenerated from the contract. No page.
- `backend/src/tz_ps_composer`: `Capabilities.workflow_runs`, `build_workflow_runs` and the
  reason `workflow-engine-not-installed` (decision 8).
- `backend/CLAUDE.md`: the sentence under **Workflow runs** that says a solve in progress runs
  to its end is rewritten for decision 6; the guard, the version id and the clean stop are
  added.
- `backend/README.md`: a note on an image with a step package (decision 7), beside the image's
  other build notes.
- `docs/examples/workflow`: the notebook that runs the workflow of milestone 1 in the service.
- `backend/tests/features`: the workflow run start and cancel scenarios over HTTP.
- `docs/specs/2026-11-14-workflow-runs-in-the-service-design.md`: this design, committed by
  rung 1.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Each run gives the same results as the run from the notebook (the workflow of milestone 1) | BDD HTTP scenario: the run through HTTP and the run through `Workflow.run` on one storage give an equal saved version and an equal objective |
| The service stops during the solve of pass 3; after the restart, the run continues at pass 3, and does not solve passes 1 and 2 again | child-process test: `serve` is stopped while `raise-loop/3/solve` runs, and started again; passes 1 and 2 keep their first `started_at`, and each of their network runs holds one job |
| A restart does not repeat a save; the run of milestone 1 makes exactly one new version | network warehouse contract test `test_a_replayed_save_answers_the_version_the_first_call_wrote`: a replayed step save answers the version the first call wrote and adds no version. No child-process test: the save is the last step, so the window between its end and the run's end is a few milliseconds wide, and the HTTP API offers no hold on it |
| An edit during a run makes a new version, and the run finishes on the old version | BDD HTTP scenario: a save of the workflow during the run makes a new current version; the run's `workflow_version_id` is the first one, and its steps are those of the old code |
| A second start of a live workflow answers 409 `workflow-run-in-progress` with the live run's id | BDD HTTP scenario |
| Two starts at the same time make one run | workflow run store contract test, on SQLite and PostgreSQL, with two threads |
| A run that names no workflow version takes no guard | workflow run store contract test |
| A retry with the same `Idempotency-Key` answers the first run | BDD HTTP scenario |
| A start with a stale `If-Match` answers 412, and starts nothing | BDD HTTP scenario |
| A start with no `If-Match` starts a run of the current version | BDD HTTP scenario |
| Refused values answer 422 `invalid-workflow-values`, one entry for each variable | BDD HTTP scenario |
| A network variable with a version that is not current is refused | BDD HTTP scenario |
| A step that the server does not install answers 422 `step-not-available` | BDD HTTP scenario with a stored module that calls a step module that no entry point of the server announces |
| The run listing with `workflow` holds only the runs of that workflow | BDD HTTP scenario |
| A cancel stops the solve in progress, and the run and the step read `cancelled` | workflow test with a stand-in solver that reads the cancel |
| A cancel of a run that waits for a step package ends it, and frees its workflow | workflow test, and a BDD HTTP scenario |
| A cancel of an ended run changes nothing | BDD HTTP scenario |
| A cancel of an unknown run id answers 404 `workflow-run-not-found` | BDD HTTP scenario |
| A clean stop lets the next process continue the run at once | durable test in child processes, with the default `takeover_seconds` |
| A crash still waits `takeover_seconds` | heartbeat store contract test, on both databases |
| A server that stops during a solve lets the next server continue the solve at once | child-process test `backend/tests/test_server_stop_during_solve.py`: `serve` gets SIGTERM, or the close of its input, during a real solve, with the default `takeover_seconds` |
| A killed server lets the next server on its root continue the solve at once | the same test, with a kill |
| `GET /api/capabilities` says that the server starts workflow runs | BDD HTTP scenario |
| The proving notebook runs in the service | the notebook, run in CI by `backend/tests/test_examples_notebooks.py` |

## Sub-issues

Build order is the order below. Each rung opens a draft pull request onto the branch of the
rung below it; rung 1 opens onto `issue-2003-proving-workflow`, milestone 4's top rung.

1. #2064 — Name the workflow version on a run, and refuse a second live run, with the spec (M)
2. #2065 — Start a run of a stored workflow version from Python (M)
3. #2066 — Start a workflow run, and list the runs of one workflow, through the HTTP API (M)
4. #2067 — Cancel a workflow run through the HTTP API, and stop its solve (M)
5. #2068 — Continue a workflow run at once after a clean restart (S)
6. #2069 — The workflow_runs capability, and the proving workflow of milestone 1 in the service (M)
