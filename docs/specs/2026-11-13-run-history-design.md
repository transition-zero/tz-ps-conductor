# Keep and read the runs of a workflow for one month

Owner: @thomaschristopherking. Epic #1443, milestone 9 of #817.

**Every decision in this document was answered by Claude on the owner's instruction of
2026-11-13, not by the owner.** The ledger of those answers is
`.context/super-epic-817/epic-1443-ledger.md` in the owner's checkout, and a copy of it is
a comment on #1443.

## Why

The service keeps every workflow run for ever. A hosted server therefore grows without
limit, and the operator has no way to choose how much history a server keeps.

#817 asks for two rules:

- the service keeps runs for one month;
- a server keeps either only the latest run of a workflow or every run of it, as its
  config says.

## Goals

- **A server knows which runs it keeps,** and each rule is one table in code.
- **A sweep deletes each workflow run the server does not keep,** with everything that
  the run owns, and never deletes a live run.
- **The modeller can see the limit before a run goes:** the `run_history` capability gives
  the rule, and each ended run gives the date it is kept until.
- **A saved network version always stays.** A saved output belongs to the warehouse, not to
  the run that wrote it.

## Non-goals

- **No users, accounts or organisations.** The backend has none, so one server has one
  rule.
- **No rule for each project, and no billing service.** The sweep takes a `RunRetention`
  value, so a later source changes only the composition root.
- **No deletion of a network run.** A network run keeps its results on the version it
  wrote.
- **No deletion of a code object.** A code object is a few kilobytes, and the launch writes
  it before the record, so a sweep that deleted one could delete the code of a new run.
- **No tombstone for a deleted run.** A reader gets the answer for a run that never
  existed.

## Which runs are kept, in the config

One key, `run_history`:

```json
{"run_history": {"kept_runs": "every"}}
```

- `kept_runs` is `latest` or `every`. A server with no `run_history` key keeps only the
  latest run of each workflow.
- `sweep_seconds` sets the time between two sweeps. It defaults to 3600.

Each rule is one table in `tz_ps_conductor/run_history.py`:

```python
RETENTION_BY_KEPT_RUNS: Final[Mapping[KeptRuns, RunRetention]] = {
    KeptRuns.LATEST: RunRetention(kept_for=timedelta(days=30), keeps_earlier_runs=False),
    KeptRuns.EVERY: RunRetention(kept_for=timedelta(days=30), keeps_earlier_runs=True),
}
```

**A missing key keeps only the latest run, so the first sweep after an upgrade deletes
every earlier run of each workflow, and each run older than 30 days.** That covers the
desktop app and every source checkout.

This is the cost of the default, and it is deliberate: a key an operator forgets must not
keep more than the operator chose. Two things soften it, and neither delays the first
sweep:

- each sweep that deletes a run logs how many it deleted, so an operator sees it in the
  service log;
- `GET /api/capabilities` answers `run_history` from the moment the server starts, and the
  runs page shows its `detail`, so a modeller who opens the page before the first sweep
  reads the rule.

An operator who wants the earlier runs kept sets `run_history.kept_runs` to `every`
before the upgrade. A release note is the place to say so; this document does not hold one.

## Which runs a server does not keep

`WorkflowRunStore.list_expired_runs(retention, now)` answers the id of each run that the
retention does not keep, oldest first.

- A run is past its age when its `finished_at` is at or before `now - retention.kept_for`.
- With `keeps_earlier_runs` False, an ended run is also answered when a run of the same
  project and workflow name ended later.
- A queued or running run is never answered, however old. A live run has no `finished_at`,
  so it never ages.
- A run that names no workflow name belongs to no workflow, so the age rule alone applies
  to it.

**An ended run whose solve is still running is kept until that solve ends.** A cancelled
run is the case: "A step that runs when the cancel comes, such as a solve, runs to its
end" (`backend/CLAUDE.md`), so the run records its end while its solve runs on. Deleting
the run then would delete the rows that the running solve records its outcome into. The
deletion skips such a run, and the next sweep takes it.

The sweep takes `now` as an argument. The composition root passes `datetime.now(UTC)`, and
a test passes a later time and patches nothing. The store writes `finished_at` from the
wall clock, so a test cannot make a month-old run through the port.

## What a deletion removes, and in which order

One workflow run owns data in five places. The deletion removes all of it, in this order:

1. each solve run of the run, with its jobs, its log lines, its log restarts and the DBOS
   workflow of each job;
2. the DBOS rows of the run's own workflow, `workflow-run:<run_id>`;
3. every object under `workflow-run/<run_id>/`: the step outputs and the solve handovers;
4. the record in `workflow_runs`, and its rows in `workflow_steps`, last.

**The record goes last, so the record drives the retry.** Each step is safe to do again.
After a crash the record is still there and still expired, so the next sweep deletes the
run again from the start. No orphan sweep and no `expiring` status is necessary. While a
deletion runs, a reader can see the run with some outputs gone.

A network version that the run saved stays, with its `authoring_step`. A git commit trailer
cannot change, so a version always names the run that wrote it, even once that run is gone.

## How a solve names its workflow run

The `runs` table gets a `workflow_run_id` column, nullable, with an index. `Run` and
`RunFilter` get the field, and `RunStore.submit` takes it as an argument beside
`idempotency_key`. The workflow engine's solve step sends the id; a network run sends none.

**It is not a field of `RunRequest`.** A `RunRequest` is what a solve was asked to do, and
a replayed idempotency key is compared against it whole. The workflow run is a label, not
part of the ask. Two things follow, and both are tested:

- A solve claimed before this change stores no workflow run. When the engine replays that
  step after an upgrade, it submits the same key and now sends the id. The comparison still
  matches, so the step does not fail and the run resumes.
- A replay never changes the workflow run of the run it answers.

The idempotency key of a workflow solve is `workflow:<run_id>:<step key>`, and at run time
it is not a safe link: a client can send any idempotency key on `POST /runs`, so a sweep
that read the key would delete a network run. The `run_id` inside a recorded `SolveResult`
is not safe either: a crashed solve records no output, and milestone 7 deletes a step
output after 7 days.

### The solves written before the column

The two revisions fill the column in, so the sweep can find the solves of a workflow run
that ran before the upgrade. Without that, a deleted run would leave its solve runs, its
log lines and its DBOS workflows behind for ever.

A row is filled in when all three hold:

- its idempotency key starts `workflow:`, and names a run between the first and the second
  colon;
- its input is a handover;
- its target is a handover.

The three together cannot be met by a client. `POST /runs` always builds a stored-version
input and a new-version target through `Network.solve`, so no client can create a run that
reads a handover and writes one. Only `Network.solve_into_handover` does, and only the
workflow engine calls it. A notebook that calls `solve_into_handover` with a forged
`workflow:` key could mislabel its own run; that is the one gap, and it needs the caller to
work against themselves.

## Where the sweep runs

A loop on a daemon thread, started by the composition root, with a sweep at once and then
every `run_history.sweep_seconds`. It is the shape of the take-over loop.

**Only the process that holds the root lock starts it.** The HTTP lifespan starts it after
`start_root_lock()`, and the shutdown stops it. A notebook does not hold the root, so a
notebook never deletes a run record under its own config.

The existing `ScheduledJobs` port is not used. It is for "the jobs a storage backend needs
run on a schedule", only the PostgreSQL backend answers one, and its schedules run as DBOS
workflows in every process that starts DBOS, a notebook included.

## What the modeller reads

- **`GET /api/capabilities` answers `run_history`,** with the new reasons
  `latest-run-only` and `every-run`. Where only the latest run is kept `is_available` is
  false, because earlier runs are not kept.
  The `detail` gives the rule in words, with the number of days.
- **An ended workflow run answers `expires_at`,** its `finished_at` plus the time the
  server keeps a run. A live run answers none. Where only the latest run is kept a later
  run can delete the run
  before that time, and the capability says so.
- **A deleted run answers 404 `workflow-run-not-found`,** the answer for a run that never
  existed.

The frontend changes ship with no beta gate. This epic adds no page and no route: it adds a
note and a date to the project workflow runs page and the workflow run page, which both
ship today.

## What this leaves to a later part

**An output that a later run reuses from an earlier run must stay while the later run names
it.** Milestone 2 (#1436) adds the run from a step, which "uses the saved outputs of the
earlier steps as they are". When it lands, the sweep must keep each object that a kept run
names, and must delete that object only when the last kept run that names it goes. It must
delete the object before that run's record, so a crash leaves the next sweep to finish.

**This part does not build that rule.** No run reads the objects of another run today:
`StepOutputs` writes and reads under the prefix of its own run alone, and `StepRecord` has
no field that names another run. A reference count with no reference to count could not be
tested at a public boundary.

### The proving notebook

**The milestone's proving workflow runs in the service, and nothing can run it there yet.**
Sub-issue #1985 asks for a notebook that saves the workflow `raise-gas` in the project
`Demo`, runs it twice over the HTTP API keeping the latest run, and compares the kept run's saved
version with plain PyPSA. Two things it needs do not exist:

- **A project stores no workflow.** The warehouse has a `workflow_run_store`, which holds
  runs, and no store for a workflow. Milestone 4 (#1438) adds one.
- **No route starts a workflow run.** The contract has no `POST` under `workflow-runs` or
  `workflows`, and a run starts only from Python, through `Workflow.run`. Milestone 5
  (#1439) adds `POST /api/projects/{project}/workflows/{name}/runs`.

Both rules of #817 are proved without the notebook, in
`backend/tests/features/run_history.feature`, through the same HTTP API that the notebook
would use. What the notebook adds is the comparison with plain PyPSA, under decision 30 of
#956. When milestones 4 and 5 land, #1985 builds it.

## Build order

| Rung | Issue | What |
| --- | --- | --- |
| 1 | #1978 | `workflow_run_id` on a solve, and this document |
| 2 | #1979 | `RunStore.delete`, `WorkflowRunStore.delete` and `list_expired_runs` |
| 3 | #1980 | the kept runs in the config, and the `run_history` capability |
| 4 | #1981 | the engine deletes a run with everything it owns |
| 5 | #1982 | the sweep in the server |
| 6 | #1983 | `expires_at`, and the note on the runs page |
| 7 | #1984 | the proving scenarios |
| 8 | #1985 | the proving notebook, blocked on milestones 4 and 5 |
