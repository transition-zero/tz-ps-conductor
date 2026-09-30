# Rename a project

Date: 2026-09-28

Builds on the projects CRUD design (`2026-09-21-projects-crud-design.md`), the networks
CRUD design (`2026-09-21-networks-crud-design.md`) and the frontend project-management
design (`2026-09-26-frontend-project-management-design.md`), all of which rule rename out.

## Goal and scope

A modeller renames a project. The project keeps its description, its `created_at`, its
networks and every version of them; `updated_at` moves. Runs solved before the rename
still report their results.

In: `ProjectWarehouse` and both adapters, the JSON mirror, a project alias for runs, the
composer's `Project`, `PATCH /projects/{project}` and the contract, the runner's result
read and the worker's publish, and the frontend's project title.

Out: renaming a network; redirects from old URLs (**Decision 3**); a Playwright journey
(see **What this leaves to a later part**).

## Why it is not a field edit

The name is the key everything hangs off:

- **Paths and locks.** A JSON project lives at `<root>/projects/<segment>/project.json`,
  each network at `<root>/projects/<segment>/networks/<segment>/network.json`, with the
  lock files beside them (`_paths.py:80-93`, `_paths.py:272-273`). The git adapter shares
  those lock files through the mirror (`_json_mirror.py:58-67`, `108-112`).
- **Git refs and trees.** A project's ref is `refs/tz-ps-warehouse/projects/<segment>/current`
  and its commit tree holds `<segment>.json` (`git_json_project_warehouse.py:174-178`), so
  a ref moved to the new segment points at a tree the reader cannot find
  (`git_json_project_warehouse.py:264-266`). A network's refs sit under
  `refs/tz-ps-warehouse/networks/<project-segment>/<name-segment>/` (`current`,
  `mirror`, `versions/<sha>`; `git_json_network_warehouse.py:334-356`).
- **Stored documents.** Every network document carries `project_name`, and both adapters
  read a network's key from it: JSON at `json_network_warehouse.py:135-140`, git from
  the tip at `git_json_network_warehouse.py:995-1004`.
- **The JSON version id is the document's mtime** (`json_network_warehouse.py:157-160`),
  and `Run.output_version_id` holds that value, so rewriting a document without keeping
  its mtime makes every earlier result unreadable.
- **Runs** record `network_project` in SQLite (`_sqlite_schema.py:24-26`). The worker
  reads it at publish (`worker.py:206-218`) and the runner reads it for results
  (`runner.py:133-149`).
- **URLs.** Everything under `/projects/{project}`.
- **The reserved project.** `""`, addressed as `_unassigned`, is refused on both sides.

## Decisions

### 1. Rename in place — **Decided**

Records and refs move under the new name. The project keeps its identity: the same
`created_at`, the same network version ids, the same git history. Rejected: create the
new project, move each network across, delete the old. That would restamp `created_at`,
mint new version ids that orphan every run, and depend on #326's network delete.

"In place" means the record moves, not the directory. **The JSON rename does not
`rename(2)` a project directory.** The record locks it must hold while it moves live as
files inside that directory (`_paths.py:201-203`, `272-273`), and Windows refuses to
rename a directory with a handle open inside it. The rename writes the records under
the new segment and leaves the old directories holding only lock files, as delete does
already (`json_project_warehouse.py:166`, `json_network_warehouse.py:403-406`).

### 2. Runs keep the old name, resolved through an alias — **Decided**

Runs are not rewritten. `runs.network_project` keeps the name the run was solved under,
so a run stays traceable to what it answered for. A lookup that needs the network now
resolves that name through a project alias.

**2a. The alias lives in the warehouse — Decided.** On git it is written in the rename's
own `update-ref --stdin` transaction (`_git.py:184-200`). On JSON it is written under the
rename's locks. Neither needs a migration. `Runner` holds only `networks` today
(`runner.py:52-61`), so it gains `projects` in order to read the alias.

Rejected: a table in the RunStore's SQLite, added by migration `0004`. The alias and the
move would sit in two stores. A crash between the warehouse move and the SQLite insert
would leave old runs unresolvable, and nothing could repair that later, because the
RunStore never sees the warehouse.

**The shape.** One list per warehouse. Each entry is
`ProjectAlias(old_name, new_name, renamed_at)`, where `renamed_at` is a full-precision UTC
timestamp written by the rename. It is not the commit date, which git holds only to the
whole second. It is taken once no read can reach the old name, and before the rename's
locks let a new project take it, so every run that read the old name was created before
it and every run of a later project under that name after it. JSON takes it once every
network lock is held, since a JSON read takes its network's lock. A git read takes no
lock, so git restamps the alias right after its ref transaction, still under the locks.

- Git: the ref `refs/tz-ps-warehouse/project-aliases` points at a JSON blob holding the
  list. The rename rewrites it in its ref transaction, guarded on the old sha.
- JSON: `<root>/projects/_aliases.json`, written with `write_atomically` under its own
  record lock. `_aliases` is out of the encoder's range, as `_unassigned` is
  (`_paths.py:205-210`), and `list_project_record_paths` skips it because it holds no
  `project.json` (`_paths.py:129-139`).

**Resolution.** `ProjectWarehouse.find_renamed_project(name, *, as_of) -> str | None`
answers the name the project goes by now, or `None` when no rename applies. `as_of` is
`Run.created_at` (`run.py:41`). The walk starts at `(name, as_of)`. At each step it takes
the earliest entry with `old_name == name` and `renamed_at > as_of`, then continues from
`(new_name, renamed_at)`. It stops when no entry applies.

- **Chained renames (A→B→C).** A run solved under A walks A→B at t1, then B→C at t2 > t1,
  and answers C. `as_of` rises at every step, so the walk cannot loop, even on A→B
  followed by B→A.
- **A new project later takes an old name.** A is renamed to B at t1, and a new A is
  created at t3. A run solved under the old A before t1 resolves to B. A run solved under
  the new A after t3 has `created_at > t1`, so no entry applies and it resolves to A. Each
  run lands on the project it was solved in. **This is why the entry carries a time.** An
  alias keyed on the name alone would send the old runs to the new A.
- **A renamed project later deleted.** The walk ends on a name that is gone, and the read
  answers as it does today for a deleted network: 409 `results-expired`
  (`runner.py:146-148`). If a later project takes that name, the stored version id
  (a git sha, or a JSON mtime in nanoseconds) will not match, so the read still answers
  `results-expired` rather than another project's numbers.

**Where it is used.**

- `Runner.get_result` builds its key from the resolved name (`runner.py:141`).
- The worker's publish builds `_AuthoredVersion` from the resolved name (`worker.py:216-218`).
  Without this, a publish that lands after a rename raises `NetworkNotFoundError`, which
  `worker.py:225-230` turns into "no version written" while the outcome stays succeeded.
  The solve's results would be lost silently.
- **HTTP routes never consult the alias** (**Decision 3**). The `Run` body still reports the
  recorded `network.project` (`routes.py:498-511`).

### 3. Old URLs answer 404 — **Decided**

After a rename, `/projects/{old}` and everything under it answer 404 `project-not-found`,
which the frontend already renders as "Project not found" (`shell-not-found.tsx:34-47`).
The HTTP layer has no redirect or alias concept today: no route or middleware in
`routes.py` or `app.py` issues a 3xx. **The alias of Decision 2 is for runs, not for
routes.** No route resolves a path through it. Rejected: a 301 for a period. It would need
a route-level lookup on every `{project}` segment, and a name reused later would
redirect to the wrong project.

### 4. Git history travels, and the rename is a commit — **Decided**

**The project.** `_commit_project` is the one write path (`git_json_project_warehouse.py:159-187`).
The rename commits through the same helpers:

- the tree is `{<new segment>.json: <new body>}`;
- the parent is the old tip;
- the title is `Rename project`, and the description is `from '<old>' to '<new>'`
  (`_git.commit_tree`, `_git.py:129-150`, puts both in the message);
- the version number is the parent's plus one (`git_json_project_warehouse.py:189-194`).

`created_at` does not move, because it is read from the root commit
(`git_json_project_warehouse.py:268-273`), and that commit stays reachable. `updated_at` is
the rename commit's date.

**Each network.** Moving the refs keeps every version sha, so version ids, `versions/<sha>`
refs and runs' `output_version_id` stay valid. Attempt refs are keyed by attempt id, not
path (`git_json_network_warehouse.py:186-197`), so they need no change. But the listing
reads the key from the tip document (`git_json_network_warehouse.py:995-1004`), so each
network also gains one commit:

- the parent is its current version;
- the title is `Rename project`;
- the document is the parent's with `project_name` rewritten;
- every other tree entry is reused from the parent's tree by blob sha, so no parquet is
  extracted. The tree entry `<name segment>.json` does not name the project
  (`_git.py:321`).

That is one more version in each network's list. It has an honest title, and it becomes
current.

Older versions still carry the old `project_name`. **Both adapters stamp the requested
key onto what `get_version` and `get_record` answer**, the read-side twin of
`build_network_as_written` (`warehouse.py:68-82`). Without this, `GET …?version=<old sha>`
reports the old project in its body. The composer already does the same for its own
reads (`project.py:132-138`).

**The JSON backend** keeps no history, so it records nothing beyond `updated_at` moving on
the project. Each network document is rewritten with the new `project_name` and **its
mtime restored** (`os.utime(path, ns=…)`), so the version id and every
`output_version_id` survive.

### 5. `PATCH /projects/{project}` accepts `name` — **Decided**

`ProjectUpdate` becomes `{name?: ProjectName, description?: string}`, with
`additionalProperties: false` and `minProperties: 1`. `name` takes the same rules as
`ProjectCreate.name` (`schemas.py:92-104`): trimmed, addressable, and not `_unassigned`.

- **Both fields.** Applied as one write. `ProjectWarehouse.rename` takes the new
  description as an optional argument, so the rename commit (or the JSON record) holds the
  new name and the new description together. A body carrying both never leaves half of it applied.
- **The current name.** A no-op for the name. With a description, it is today's
  description update. With the name alone, or with the description it already holds, it
  answers 200 with the current record and writes nothing.
- **The stored description alone.** A PATCH whose description is the one already stored
  writes nothing, and `updated_at` stays the same, matching the same-name case.
- **The response.** 200 with the `Project` body under its new name. On a rename,
  `Content-Location: /projects/{new}` is set, built with `_build_path` (`routes.py:545-548`).
  RFC 9110 has `Content-Location` identify the representation's resource, while
  `Location` on a 2xx means a created resource. There is no `ETag` and no `If-Match`: the
  project write stays unguarded, as the projects design rules.
- **Problems.** 404 `project-not-found` when the old name is absent. 409 `project-exists`
  when the new name is taken, compared exactly as the API does elsewhere. 409
  `reserved-project` when the old name is the reserved project. 422 `validation-failed`
  for a new name that is `_unassigned`, blank, untrimmed or unaddressable, and for an
  empty body. 503 `storage-unavailable`. All four slugs exist already (`app.py:210-219`).
- **The SDK** keeps one hook, `useUpdateProject`. Its `data` gains an optional `name`.
  Rejected: `POST /projects/{project}/rename`, which would add a second hook and an
  operation id for one field.

### 6. Concurrency and lock order — **Decided: Option A, with an alias-aware publish retry**

What exists now:

- **The record lock.** `_paths.record_lock` (`_paths.py:310-338`) is used by both adapters
  through the same files.
- **The lock order.** The only nesting in use takes the project lock, then the network
  lock (`json_network_warehouse.py:222` then `241`; `git_json_network_warehouse.py:494`
  then `367`; the rule is written at `json_project_warehouse.py:158-161`). Nothing takes
  two network locks today.
- **A person's save** takes its network lock alone (`json_network_warehouse.py:270`;
  `git_json_network_warehouse.py:367`). On git its ref move is guarded on the expected tip
  (`git_json_network_warehouse.py:405-465`).
- **A solve's publish** reads the run before taking any lock (`worker.py:208`), then saves
  under its network lock. On git it rechecks that the network exists
  (`git_json_network_warehouse.py:557`, `398-400`).

**Option A: every lock, held for the whole rename.**

- **Order.** Both project locks, old and new, ordered by record path so that a
  concurrent A→B and B→A cannot deadlock. Then every network lock of the old project,
  sorted by path. Then the alias record's lock. Networks are listed only once the old
  project lock is held, so a concurrent add is either seen or refused.
- **Git.** Build the rename commits before taking the locks, as `_write_version` does
  (`git_json_network_warehouse.py:364`). Under the locks, one ref transaction carries
  each network's expected tip. A save can move a tip only before the rename holds its
  locks, so the rename rebuilds its commits under the locks when a tip moved while it
  waited. No writer that takes the locks can then move a tip, so there is no 409: a
  transaction that still fails raises `GitCommandError` and leaves the intent for the
  roll-forward.
- **(a) A network save.** A save that runs first travels with the rename. A save that runs
  during it waits, then gets 404 `network-not-found` (JSON: `record_lock_if_present`
  answers False, `_paths.py:341-355`; git: the tip guard fails, 404 or 409). The save
  is refused, never lost silently, and the rename is never lost.
- **(b) A solve's publish.** A publish that runs first travels with the rename. A publish
  that runs after it resolves the alias (**Decision 2**) and lands under the new key. On
  git it goes into history without becoming current, because the rename commit moved the
  tip (`git_json_network_warehouse.py:594-605`, `411-417`). On JSON it lands last-write-wins.
  A publish that resolved the alias before the rename and saves after it gets
  `NetworkNotFoundError`. The publish then reads the run again, resolves again, and
  retries once when the name changed.
- **Cost.** JSON takes N + 3 lock files and writes N network documents. Git takes the same
  locks, runs one ref transaction and publishes N mirror records. Saves to every network
  of the project wait for as long as the rename runs.

**The consequence, accepted by the owner.** A publish that lands after a rename behaves
differently on the two backends:

- **Git:** the solve's version lands in the network's history under the new name, but does
  not become current. The rename commit moved the tip, so the run's tip guard does not
  advance (`git_json_network_warehouse.py:594-605`, `411-417`). The results still answer
  through `get_results`, which searches for the newest successful version
  (`project.py:140-168`), and through the run's `output_version_id`.
- **JSON:** the last write wins, and the version becomes current.

**The two traps this option carries**, both part of the design above:

- **The JSON rename moves no directory** (**Decision 1**). Moving it would move the lock
  files it holds, and fails on Windows.
- **The JSON rename keeps each document's mtime** (**Decision 4**). The mtime is the
  version id (`json_network_warehouse.py:157-160`).

**The silent loss this fixes.** Today, `worker.py:225-230` treats a network that has gone
as "no version written" and leaves the outcome succeeded. After a rename, that would drop
a solve's results with no error. The alias-aware retry turns that case into a write under
the new name. The fix belongs to the runner sub-issue.

**Rejected.**

- **B: the project lock only, plus guarded ref moves.** A save's mirror publish runs under
  a network lock the rename does not hold. A late save can therefore write the old mirror
  path, which the forward scan (`_git._migrate_network_file`) then imports as a new record
  under the old name. JSON has no guard at all (NON_VERSIONED is last-write-wins), so a
  racing save is lost or duplicated.
- **C: Option A, plus 409 `project-has-active-runs` while a run is in flight.** It closes
  the publish race without the retry. But a rename would then wait out solves that can run
  for hours, and the option adds a problem type and a RunStore dependency on the rename
  path.

**The test that pins it.** A pause seam inside the rename, after the locks are taken. A
save from a second thread blocks, then raises `NetworkNotFoundError`, and the renamed
network holds the content from before the save. The reverse case: a save paused inside
its network lock makes the rename wait, and the renamed network then holds the saved
content. A publish case: a run solved before the rename publishes after it, and
`get_result` answers. All three run on both adapters through the `projects`/`networks`
fixtures. To prove the test, drop the network locks from the rename and watch the first
case fail.

### 7. The method's name: `rename`, a new row in the verb table — **Decided**

`rename` is not in the verb table (`backend/CLAUDE.md`, **Naming → The verbs**), and the
table requires a verb to be added in the first PR that uses it. That PR is #372,
which adds this row:

| `rename_` | Give a stored record a new identity, keeping its history | raises when absent | an in-memory relabel |

The methods are `ProjectWarehouse.rename(old, new_name, *, description=None)` and
`Project.rename(new, *, description=None)`.

Rejected: `update_name`, beside `update_description`. A rename moves every record and ref
under the project, so it is not a field edit, and the name should not make it read like
one.

## Changes, by package

### Warehouse port and both adapters (`tz_ps_datawarehouse`)

- `ProjectWarehouse.rename(old: str, new_name: str, *, description: str | None = None)
  -> ProjectRecord` moves the record, its networks and their history to `new_name`.
  `description=None` keeps the current description; a string replaces it in the same
  write, so a PATCH carrying both fields is one write. It takes a name rather than a
  `ProjectModel` because a model always carries a description (default `""`), so it
  could not say "keep it". `new_name` is checked against the rules `ProjectModel`
  enforces.
  - Raises `ProjectNotFoundError` when `old` is absent, before `new_name` is checked.
  - Raises `ProjectAlreadyExistsError` when `new_name` is taken.
  - Raises `ReservedProjectError` when `old` is `""`, and when `new_name` is `""`.
  - Raises `ValueError`, as `ProjectModel` does, for `_unassigned` or an unaddressable
    `new_name`.
  - An `old` equal to `new_name` is an `update` of the description, or a no-op without
    one or with the one it holds.

  Update the `update` docstring (`warehouse.py:123-135`), which calls rename out of scope.
- `ProjectWarehouse.find_renamed_project(name, *, as_of) -> str | None`, and
  `ProjectAlias` in `tz_ps_models` beside `ProjectRecord`.
- **A rename intent, written first and cleared last.** Neither backend can move several
  records in one step: the JSON records are separate files, and git's mirror sits
  outside its transaction. So the rename first writes an intent
  (`{old, new, description, renamed_at}`, where a null `description` keeps the current one,
  so a rename finished on construction still writes the description its caller asked for).
  Git keeps it at `refs/tz-ps-warehouse/renames/<old segment>`, JSON at
  `<root>/projects/_renames/<old segment>.json`. Construction finishes a pending intent
  before any mirror scan, rolling forward. Without that, the git forward scan imports the
  half-moved mirror files as new records. A `create`, `update`, `rename` or `delete` that names a
  pending intent's old or new project, and a network `add` into either, first finishes that
  intent under the same locks, so
  a process that never constructed after the crash cannot put a record where the
  roll-forward will later move one.
- **JSON (`JsonProjectWarehouse.rename`).** Under the Decision 6 locks:
  1. write the intent;
  2. for each network, `os.replace` its partition directory into the new network
     directory, then write the document with the new `project_name`, restore its mtime,
     and unlink the old document;
  3. write the new project envelope, carrying `created_at` and moving `updated_at`, and
     unlink the old one;
  4. append the alias;
  5. clear the intent.
  The module docstring's `<root>/projects/<name-slug>.json` (`json_project_warehouse.py:1-6`)
  is wrong today and is corrected here.
- **Git (`GitJsonProjectWarehouse.rename`).** Build the project and network rename commits
  (Decision 4). Under the locks:
  1. write the intent ref;
  2. rename the mirror records with the JSON routine above;
  3. run one transaction that creates every new `current`, `versions/*` and `mirror` ref
     (expected `UNBORN`), deletes every old one (expected their old values), rewrites the
     alias ref (expected its old sha). The new mirror markers
     go in the same transaction, so no marker names a ref the rename has not moved. Each
     network's marker keeps its mtime, which the move preserves. The project's marker
     takes the mtime of the mirror write, and a roll-forward that did not write the mirror
     file uses an mtime of 0, so the scan compares the content;
  4. record the restamp time in the intent ref, then restamp the alias with it, the
     mirror's copy first, then git's in a transaction that also deletes the intent ref.
     The intent outlives step 3, so a rename that stops before git's restamp is rolled
     forward to it: the old `current` gone, the new one present and git's alias still
     unrestamped mean only the restamp is left. The roll-forward writes the recorded
     time, never its own, since the locks were released meanwhile and NON_VERSIONED may
     have made a project under the old name. With no time recorded, and for a rename
     finished from before step 3, it keeps the first stamp, deleting the intent ref in
     step 3's transaction.

  A rename that stops before step 3 leaves the old refs beside a moved mirror. A network
  save that then finds the old project's intent ref under its network lock releases the
  lock, finishes the rename, and starts the write again from its parent lookup. It is
  then refused as in **Decision 6** (a), and does not recreate the old mirror record. It
  never finishes a rename while it holds a network lock, because finishing takes the
  project locks first.

  A rename can stop before its mirror step, and NON_VERSIONED can then rename or delete
  the old project. In that case the roll-forward discards the intent rather than finish
  it. It tells this apart from a mirror that was never written by state git already
  holds: neither side's mirror record is there, but the old project has a publish
  marker. The scans then carry the newer edit into git, as they do for any record changed
  outside git. A missing mirror root decides nothing, as in the reverse pass.
- **Both network adapters** stamp the requested key on `get_version` and `get_record`.

### The composer's Python API (`tz_ps_composer`)

- `Project.rename(new: str, *, description: str | None = None) -> None` rebinds
  `_record` to the record the port answers, as `update_description` does (`project.py:77-82`).
  `name` then reads the new name.
- `ProjectFactory` is unchanged.

### HTTP and the contract (`tz_ps_http`, `contracts/openapi/core-api.yaml`)

- `schemas.ProjectUpdate`: `name: ProjectName | None = None`, `description: str | None = None`,
  with a model validator refusing an empty body. Mirror it in the contract, with
  `minProperties: 1`.
- `update_project` (`routes.py:130-143`) resolves the combination as **Decision 5** says,
  and sets `Content-Location` on a rename. Its description, and the contract's
  (`core-api.yaml:526-563`), drop "cannot change". The contract's 409 lists
  `project-exists` and `reserved-project`.
- The SDK is regenerated (`pnpm generate-api`) in the same PR, because `frontend.yml`
  fails on drift.

### Runs (`tz_ps_runner`)

- `Runner` takes `projects: ProjectWarehouse` (`runner.py:52-61`), and the composition
  root passes it (`dependencies.py`).
- `Runner.get_result` and `_authored` use the resolved key (`runner.py:141-155`).
- `LocalSolveWorker.publish` resolves the key and retries once on `NetworkNotFoundError`
  when a fresh read of the run resolves differently (`worker.py:206-237`).
- `RunStore` and its schema are unchanged. `RunStore.list(network)` filters on the
  recorded name (`sqlite_run_store.py:200-207`), and no route calls it with a filter
  today (`routes.py:457-459`).

### Frontend

- The project page title becomes an `EditableText` (`project-page.tsx:84` today), except
  for the reserved project.
- The same client-side rules as New project: `projectNameProblem`, and `nameInUse`
  against the listed projects excluding this one (`names.ts:25`, `48`). That keeps a
  case-only rename possible.
- On success:
  - `setQueryData` under the new project's key;
  - remove the old name's project and network queries;
  - invalidate `getListProjectsQueryKey()`, which refreshes the explorer and the listing
    together (`frontend/CLAUDE.md`, **Data loading**);
  - `navigate({ to: "/projects/$project", params: { project: new }, replace: true })`.
- A refusal toasts the problem's `detail` and throws, so the control reverts, as the
  description does (`project-page.tsx:62-78`).
- Screenshots in the PR.

## Test plan

| Acceptance criterion | Test |
| --- | --- |
| A rename through the Python API, HTTP and the UI keeps the description, `created_at`, networks and their history, and moves `updated_at`, on both backends; the contract suite pins it | `test_project_warehouse_contract.py`, both adapters: after `rename`, `get(new)` has the description and the same `created_at`, with a later `updated_at` (sleep 1.1 s for git's whole seconds); `get(old)` raises; `list_network_records(new)` has every network; each network's `list_versions` keeps every earlier version id and, on git, gains one titled `Rename project`; `get_version(new key, version_id=<an earlier id>)` answers, with the new project in its key. `test_json_git_interop.py`: a git rename reads back through `JsonProjectWarehouse`. Construction with a pending intent finishes the rename. `tests/test_project.py`: `Project.rename`. `api_lifecycle.feature`: rename, then read under the new name; the old name answers 404. `project-page.test.tsx`: the rename. |
| A taken name answers 409 `project-exists`; the reserved project or `_unassigned` answers 409 `reserved-project` or 422; nothing moves on refusal | Contract suite: each refusal leaves `list()` and every network key unchanged. `api_problem_documents.feature`: the three slugs and the 422, against both backends. |
| Runs and results still resolve after the rename | `tests/test_runner.py` (or the durable suite): solve, rename, `get_result` answers; A→B→C answers; A→B then a new A: an old run answers B, a new run answers A. BDD: `GET /runs/{id}/results` after a rename. |
| A rename interleaved with a network save loses neither; a test pins the lock order | The three cases in **Decision 6**, on both adapters. |
| The frontend renames from the title, lands on the new URL, and the tree and listing show it at once | `project-page.test.tsx` through `renderWithRouter`: commit a new name; assert the location, the heading, the explorer entry and the listing; a 409 toasts and reverts. Screenshots in the PR. |

## What this leaves to a later part

- A Playwright rename journey, under #335.
- A git rename that stops before recording its restamp keeps its first stamp, so a run
  that read the old name during that rename writes no version.
- A run queued before a rename and executed after it fails with "no longer stored": the
  worker's solve reads the network under the recorded name, with no alias lookup.
- A tombstone alias when a renamed project is deleted, if a reused name ever needs a
  better answer than `results-expired`.
- The recorded and current project both on the `Run` body, if a client needs to link a
  run to where its network is now.
- `Idempotency-Key` replays compare the whole `RunRequest` (`sqlite_run_store.py:79-94`).
  A client that replays a pre-rename submission under the new name gets 409. That
  matches what a replay means today, and is recorded here only so it is not rediscovered.

## Related work

- **#326** (network update and delete, open). Rename in place does not reuse it. #326's
  `PUT` with `If-Match` meets a rename as a 412 or 404, the same as a save does under
  **Decision 6**. Its network delete takes one network lock, which fits the lock order.
- **#307** (naming vocabulary renames, open). It renames `Project.create_project` and
  `get_project` to `create` and `get`. It does not touch `update_description`, so it does
  not settle **Decision 7**. Whichever lands second rebases.
