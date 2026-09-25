# Full CRUD for Projects

Date: 2026-09-21

## Why

The API serves a fraction of what the warehouse can already do. A project can be
created and never listed, read, described or deleted. The frontend generates its
client from `contracts/openapi/core-api.yaml`, so every gap in the contract is a gap
in the SPA.

The persistence layer needs almost nothing: `ProjectWarehouse` already implements
create, read, update, delete, exists and list. This is mostly a surfacing exercise,
plus the record type the surfacing makes unavoidable and two holes it exposes.

## Scope

In: projects, over HTTP and over the Python API, plus the model change that makes one
honest resource body possible, and addressing the reserved unassigned project.

Out, and deferred to a stage-2 networks design: the `NetworkRecord` / `NetworkSummary`
collapse, `PUT …/networks/{name}`, `If-Match` preconditions, network and version
deletes, and paging on the network and version collections. Also out: component CRUD,
runs and solving, and project rename.

## What exists

| Resource | Create | Read | Update | Delete | List |
| --- | --- | --- | --- | --- | --- |
| Project | `POST /projects` | — | — | — | — |

Four defects fall out of that asymmetry, and this design closes all of them:

1. `POST /projects` answers 201 with no `Location`, because there is no
   `GET /projects/{project}` to point at.
2. `ProjectHasNetworksError` has no `Problem` mapping. Both adapters raise it from
   `delete` already, so a notebook reaching `get_warehouse().projects.delete(name)` sees
   it; what no request can do yet is turn it into a 500, because no route and no
   `Project` method reaches it.
3. Neither adapter refuses `delete("")`. `JsonProjectWarehouse.delete` would unlink the
   materialized file while its own `exists("")` kept returning `True`, so the record
   would silently reappear on the next read. `update("")` is unguarded for the same
   reason.
4. The reserved unassigned project has no HTTP identity at all: its name is the empty
   string, which no path segment can carry, so the networks filed under it are
   unreachable from a generated client.

A project also carries no timestamps, so a project listing has nothing to sort by but
name — where the network listing already sorts by `created_at`.

## Sequencing

Three stages, stacked, each independently releasable. A stage is one pull request or a
run of them, one on the next, so a reviewer reads one change at a time.

1. **#288 — the CRUD surface on today's storage.** Landed first, out of the order this
   design was written in: `Project` on `main` is already `{name, description}`, so list,
   read, patch and delete needed no model or warehouse change. It serves the body
   without stamps and knows nothing of the reserved project. Before anything stacks on
   it, it rebases onto this branch and takes the vocabulary names `main` now uses
   (`Project.build_factory(...).get_project(...)`, `_build_path`,
   `build_problem_responses`).
2. **PR A — project records.** Model and persistence, plus the reserved-project guards:
   no change to the published contract. Six pull requests, one per step of **Steps**
   below (#291 → #292 → #294 → #295 → #296 → #297). The port change (step 3) moves
   every consumer of `get`/`list`/`create`/`update` with it in the same PR —
   `ProjectFactory` and #288's routes included.
3. **PR B — surface the records.** Four pull requests: the stamps in the body (#298);
   the `_unassigned` token and the `reserved-project` problem (#299); the listing that
   materialises the reserved project (#300); the token refused at validation on
   `POST /projects` (#301).

---

# PR A — Project records

## ProjectRecord

`ProjectModel` carries `name` and `description` and nothing else. Mirror
`NetworkRecord`: a record type holds the stamps, and `ProjectModel` stays the
write-side document that a caller constructs.

```python
class ProjectRecord(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    project: ProjectModel
    created_at: datetime
    updated_at: datetime
```

It lives in `tz_ps_models`, beside `ProjectModel`.

`ProjectWarehouse.get` and `.list` change to return `ProjectRecord` and
`list[ProjectRecord]`. They are **changed**, not joined by a `get_record` /
`list_records` pair — a pair would leave four near-duplicate reads on one port, which
is the smell `backend/CLAUDE.md` records as the reason there is no plain
`NetworkWarehouse.get`.

`create` and `update` keep taking a `ProjectModel` — a caller never mints a timestamp
— and **return the `ProjectRecord` they wrote** rather than `None`. `POST /projects`
has to answer with both stamps, and `NetworkWarehouse.add` already sets the precedent
that a write returns the record-level fact it minted. The alternative is a
read-after-write in the route. `routes._build_created_record` avoids one by synthesising a
record from the `VersionInfo` the write returned, and its own docstring gives the price:
that is "only sound for a first version".

The nesting is for the Python side. The HTTP body flattens it, so a client sees
`name` and `description` beside the two stamps rather than a `project` object.

## Where the stamps come from

Each adapter answers the way it already answers `NetworkRecord.created_at`:

- **Git** (`GitJsonProjectWarehouse`) derives both from commit metadata —
  `_git.read_root_commit_date` for `created_at`, the tip commit's author date for
  `updated_at`. Nothing is stored, so a project born in git needs no migration. A
  project *imported* from a JSON warehouse does: its envelope carries both stamps, and
  `_git._migrate_project_file` must preserve them or every imported project reports its
  import as its creation. It reads both from the envelope, falls back to the file's
  mtime for a pre-envelope file, and commits the project twice when the two differ — the
  second commit existing only to carry `updated_at` onto the tip, and skipped when both
  fall in the same second. A project exposes no history, so that second commit is an
  audit record rather than a version a client can reach.
- **JSON** (`JsonProjectWarehouse`) stores the project in an envelope alongside the
  document, as `StoredNetwork` does for networks. `create` stamps both; `update`
  moves `updated_at` only.

**Project timestamps are whole seconds on the git adapter.** Both come from commit
author dates, which git holds to the second, so a project created and described within
one second reports equal stamps — natively, not only after a migration, since the record
read step 3 adds (`GitJsonProjectWarehouse._read_record_at_commit`, mirroring the
network adapter's method of that name) takes both stamps from commit author dates
either way. That is the invariant rather than a defect
of the import: a JSON envelope's sub-second precision survives on the JSON adapter and is
truncated on the git one, which is why the migration test asserts to whole-second
precision. Deriving project stamps from the commit's sub-second `written_at` instead was
rejected: it exists to order a network's versions, a project has none to order, and it
reports when a commit was written rather than the date it carries — which for an import
is the import.


## Migration

Project files already on disk hold a bare `ProjectModel` with no envelope. The JSON
adapter's read path treats a document with no envelope as a project whose `created_at`
and `updated_at` are both the file's own mtime, and rewrites it into an envelope on
the next `update`. A file the adapter cannot read at all — `read_text` or the mtime
`stat` failing — is a `CorruptRecordError` like any other unreadable record, not a
project stamped with a fallback: the two adapters must not disagree about what an
unreadable file raises.

## The reserved name

`ProjectModel` refuses `_unassigned`, alongside the empty-name exception already
documented on its `name` validator. That is what makes the HTTP token translation in
PR B total and unambiguous: exactly one project answers to `_unassigned`, and it is
the one stored under `""`.

Existing data cannot collide. `_paths.encode_segment` always ends a segment with `-`
followed by hex, so no stored project directory is named `_unassigned` — which is
precisely why `_paths._UNASSIGNED_PROJECT_SEGMENT` could take that spelling on disk.

A record already *named* `_unassigned` is another matter: `ProjectModel` accepts the name
today, so a warehouse can hold one, and after the reservation its file fails validation
on read — which `JsonProjectWarehouse._read` reports as `CorruptRecordError`, so
`list()` fails as a whole, and `_git._migrate_project_file` stops the import the same
way. There is no migration for it. Nothing is released, so only a local warehouse can
hold such a record, and the owner of one deletes or renames the file by hand; a rename
on read would be code for a case that cannot occur in production.

## ReservedProjectError

A new error in `tz_ps_datawarehouse.errors`, raised by **both** adapters from `create`,
`update` and `delete` when the name is `""`.

It belongs in the port rather than in the route. `NetworkWarehouse.add` documents that
"an empty `network.project` is the reserved unassigned project and always exists", so an
adapter that lets a caller delete it contradicts the port's own guarantee — and `project.delete()` from a notebook has to refuse for the same
reason a request does. `update` is refused with it: the reserved project is not a
record a user owns, so it has no description to set. `create` is refused with it too:
the reserved project exists by definition, so there is nothing for a caller to create,
and a description written onto it that way could never be changed or removed. Over HTTP
the empty name never reaches the port — `schemas.ProjectCreate.name` is an
`AddressableName`, `min_length=1`, so `POST /projects` refuses it at validation — which
makes the guard on `create` a rule for the Python API and for the port's own contract.

`ProjectWarehouse.create`, `.update` and `.delete` gain the raise to their docstrings.

The guard sits on the **public** methods only. `_json_mirror.ProjectMirror.save_project`
publishes a git write into the JSON layout by calling `JsonProjectWarehouse.create`
and falling back to `.update` — and the git adapter materializes the reserved project
through that same path, so a guard inside the shared write would refuse the write that
brings the reserved project into existence. The mirror is an adapter-internal
collaborator rather than a port consumer, so it writes through an internal method that
the guard does not cover.

That internal method is also where the mirror's stamps come from. `ProjectMirror.save_project`
currently re-creates the record through the public API, which would stamp it with the
mirror write's own clock rather than the commit dates git derives its answer from —
so the same project read back through the JSON adapter would report different times
than through the git one. The mirror passes the stamps it is publishing.

## Steps

Six pull requests, one per step, each based on the one before. Every step writes
its tests first, then the change, then the callers that must move for `make -C backend
lint` and `make -C backend test` to pass again — and each step passes both on its own,
except where step 3 says otherwise. Names come from
the verb table in `backend/CLAUDE.md`; the reference implementation in #279 has all of
this working under the names it had before the vocabulary landed, so lift the bodies
from there and rename as you go. `#288` is the base, rebased and renamed as
**Sequencing** says.

### Step 1 — `ProjectRecord`, and the name the token reserves

Test first, in the existing `backend/libs/tz_ps_models/tests/test_project.py`, which
already pins that `ProjectModel(name="")` is legal:

- a `ProjectRecord` carries the project and both stamps;
- `ProjectModel(name="_unassigned")` raises `ValidationError`.

Change, in `backend/libs/tz_ps_models/src/tz_ps_models/project.py`:

- `UNASSIGNED_PROJECT_TOKEN = "_unassigned"`, with a one-line docstring saying it is the
  name HTTP addresses the reserved project by and is refused so exactly one project
  answers to it. PR B imports it from here rather than spelling the string again.
- `_validate_name` refuses `UNASSIGNED_PROJECT_TOKEN` before `validate_addressable_name`.
- `class ProjectRecord(BaseModel)` — frozen, `extra="forbid"`, fields `project:
  ProjectModel`, `created_at: datetime`, `updated_at: datetime`, exactly as
  **ProjectRecord** above shows it.
- Both exported from `tz_ps_models/__init__.py`.

Sweep — three tests exist only to prove a project *can* be named `_unassigned`, and
now assert the opposite of the model:

- `libs/tz_ps_datawarehouse/tests/test_json_warehouse.py`
  `TestProjectCreate.test_a_name_resembling_the_reserved_segment_is_an_ordinary_project`
  — delete;
- `libs/tz_ps_datawarehouse/tests/test_warehouse_names.py`
  `TestReservedAndColliding.test_the_unassigned_project_is_distinct_from_one_named_after_its_segment`
  and `test_creating_a_project_named_after_the_reserved_segment_is_not_a_conflict` —
  delete, and drop "the reserved unassigned project's own segment" from the module
  docstring;
- `test_paths.py` keeps `encode_project_segment("_unassigned") != "_unassigned"`: that
  is a fact about the encoder, and still true.
- No migration for a record already named `_unassigned`: **The reserved name** says why.
- `backend/CLAUDE.md`, the paragraph on the `_unassigned` segment (under the storage
  rules, "every other name goes through the digest, so a project actually named
  `_unassigned` cannot collide with it"): now says `ProjectModel` refuses the name, so
  nothing can be stored under one that collides with it.

Commit: *Add ProjectRecord, and refuse the reserved token as a project name*.

### Step 2 — The JSON adapter stores an envelope

The port is unchanged here: the adapter still answers a `ProjectModel`, so step 3 then
only has to *expose* what the file already holds. One reader outside the adapter sees
the new file shape, and moves with it: the git adapter's mirror publishes through
`JsonProjectWarehouse`, and `_git._migrate_project_file` reads that layout back on
construction, so an import that still parses a bare model would report every project
the mirror wrote as `CorruptRecordError`.

Test first, in `libs/tz_ps_datawarehouse/tests/test_json_warehouse.py`, reading the
file with `json.loads` rather than through the adapter:

- after `create`, the record file holds the keys `created_at`, `updated_at` and
  `project`, and `project` holds `{name, description}`;
- after `update`, `updated_at` has moved and `created_at` has not;
- a pre-envelope file — a bare `ProjectModel.model_dump_json()` written straight to
  `build_project_record_path(root, "acme")` — reads back through `get` without raising,
  and an `update` rewrites it into an envelope;
- `TestACorruptProjectRecord` gains `test_get_raises_on_a_file_it_cannot_open`: a
  *directory* standing where the record file should be is a `CorruptRecordError`, not
  an `OSError`. A directory, not a `chmod(0o000)`: on Windows `chmod` only sets the
  read-only flag and the file stays readable, so a mode-based test cannot fail there,
  while opening a directory raises `OSError` on every platform. The existing not-UTF-8
  and not-JSON cases keep passing.

Change, in `adapters/outbound/json_project_warehouse.py`:

- `_write_record(self, project: ProjectModel, *, created_at: datetime, updated_at:
  datetime) -> ProjectRecord` — the one envelope write: `{"created_at": …isoformat(),
  "updated_at": …isoformat(), "project": project.model_dump(mode="json")}` through
  `write_atomically`, answering the record it wrote. Its docstring carries the
  constraint from **ReservedProjectError** above: no reserved-project guard here,
  because the mirror publishes the materialise through it.
- `_read(self, path) -> ProjectRecord` — parses the envelope; a document with no
  `project` key is a pre-envelope file whose two stamps are both the file's mtime
  (`datetime.fromtimestamp(path.stat().st_mtime, tz=UTC)`). `OSError` joins the
  exceptions folded into `CorruptRecordError`, since the mtime read can now fail;
  `json.JSONDecodeError` and `UnicodeDecodeError` are both `ValueError`, which is
  already caught.
- `create` stamps both with one `datetime.now(UTC)`; `update` reads the existing record
  first and carries its `created_at` forward; `_create_unassigned_project` stamps both.
  All three write through `_write_record`. For this step their public return types
  stay as the port declares them — `get` and `list` answer `_read(path).project`.

And in `adapters/outbound/_git.py` `_migrate_project_file`: parse the file with
`json.loads`; an envelope (a dict holding `project`) gives the model under `project`, a
bare document *is* the model. Only the model is taken here — the stamps come through in
step 4. `KeyError`, `TypeError` and `ValueError` (which covers `json.JSONDecodeError`)
join the exceptions that become `CorruptRecordError`. The existing `test_git_migration.py` and
`test_json_git_interop.py` suites pin this: they fail without it.

Commit: *Store a project's stamps in an envelope on the JSON adapter*.

### Step 3 — The port answers records, on both adapters

The port change makes both adapters non-conforming at once, and the composer's
`ProjectFactory` and every test that reads `.description` off a `get` move with them.
That cannot be split into green commits: mypy rejects an adapter whose `get` answers a
`ProjectRecord` while the port still says `ProjectModel`, and rejects the port change
until both adapters follow. **This is the one step that lands as a single commit**,
and the one to write the contract tests for before touching anything.

Test first, in a new `libs/tz_ps_datawarehouse/tests/test_project_warehouse_contract.py`
against the existing `projects` fixture in `conftest.py`, which already runs each test
against both adapters:

- `create` answers a record whose two stamps are equal;
- `update` moves `updated_at` and not `created_at`, and answers the new description
  (sleep 1.1 s between the two writes — git dates a commit to the whole second, which
  is the invariant **Where the stamps come from** records);
- `get` reads back the record `create` answered, `project` and `created_at` alike;
- `get` of an absent name raises `ProjectNotFoundError`;
- `list` answers records sorted by name, carrying each one's `created_at`.

Two adapter-specific tests beside it:

- `test_git_json_warehouse.py`: the record's `created_at` and `updated_at` both derive
  from commits — after a create and, one second later, an update, `created_at` is
  unmoved and `updated_at` is later;
- `test_json_git_interop.py`: a project written through the git adapter reads the same
  two stamps back through a `JsonProjectWarehouse` on the same root — the mirror passes
  the stamps rather than minting its own, as **ReservedProjectError** above requires.

Change:

- `warehouse.py` — `ProjectWarehouse.create` and `.update` return `ProjectRecord`
  ("answering with the record written"; `created_at` does not move on update); `get`
  and `list` return `ProjectRecord` / `list[ProjectRecord]`, `list` "sorted by name".
- `json_project_warehouse.py` — `create`, `update`, `get`, `_create_unassigned_project`
  answer the record `_write_record` / `_read` gives them; `list` answers records.
- `git_json_project_warehouse.py` — `_read_record_at_commit(self, segment, commit_sha)
  -> ProjectRecord`: `project` from `_read_project_at_commit`, `created_at` from
  `_git.read_root_commit_date(root, commit_sha)`, `updated_at` from
  `_git.read_commit_metadata(root, commit_sha).created_at`. `_commit_project` answers
  it, so `create`, `update` and the materialise in `get` do too; `get` and `list` read
  through it; `_publish` (the reconcile path) hands it to the mirror.
- `_json_mirror.py` — `ProjectMirror.save_project(self, record: ProjectRecord) -> int`
  calls `JsonProjectWarehouse._write_record(record.project, created_at=…,
  updated_at=…)` in place of the public `create`-then-`update`; the docstring says
  why (the reserved project's materialise publishes through here, and the public
  methods will refuse it from step 6). `ProjectAlreadyExistsError` import goes.
- `backend/src/tz_ps_composer/project.py` — `Project` holds `_record: ProjectRecord`;
  `name` and `description` read through `_record.project`; `ProjectFactory.create_project`
  and `get_project` pass the record the port answers into `Project(record, warehouse)`;
  `update_description` rebinds `_record` to the record `projects.update(...)` answers,
  since a model of its own no longer type-checks. `list_projects()` keeps answering
  `list[ProjectModel]` for now. Nothing new is exposed yet — step 5 does that.

Sweep, mechanical — every `.get(name).description` becomes
`.get(name).project.description`, every `.get(name).name` becomes `.project.name`,
and every `[p.name for p in ….list()]` becomes `[r.project.name for r in ….list()]`:

- `test_json_warehouse.py` (`TestProjectCreate`, `TestCaseSensitivity`,
  `TestProjectUpdate`, `TestProjectGet` — where `test_get_returns_the_record` compares
  `.project` to the model — `TestProjectListing`, `TestPersistsAcrossInstances`,
  `TestReferentialIntegrity`);
- `test_git_json_warehouse.py` (`TestProjectConstruction`, `TestProjectCreate`,
  `TestProjectUpdate`, `TestProjectGet`, `TestProjectListing`);
- `test_json_git_interop.py` (eight asserts, all `.description` reads and one listing);
- `test_git_migration.py` (three `.description` reads and the listing in
  `TestNothingToDo`);
- `test_concurrent_writes.py` `_read_a_project`;
- `test_warehouse_names.py` `TestAwkwardNames.test_a_project_round_trips` and
  `TestReservedAndColliding.test_case_only_project_names_stay_separate`;
- `backend/tests/test_dependencies.py` is untouched: `list()` on an untouched root
  is still `[]` after this PR, because the reserved project is materialised in `list`
  by PR B, not here.

Commit: *Answer a ProjectRecord from the project warehouse, on both adapters*.

### Step 4 — The git import keeps an envelope's stamps

Test first, in `libs/tz_ps_datawarehouse/tests/test_git_migration.py`
`TestMigratesUnderTheOriginalNames`:

- a JSON record whose envelope says `created_at` 2024-01-01 and `updated_at`
  2024-01-02, imported by constructing `GitJsonProjectWarehouse` over the root, reads
  back with exactly those two stamps — not the file's mtime — asserted to the whole
  second;
- the same with a *naive* `updated_at` of `2024-01-01T09:00:00`, run with the process
  timezone pinned east of UTC (monkeypatch `TZ=Asia/Tokyo`, `time.tzset()`): it reads
  back as 09:00 UTC. This pins the trap **Where the stamps come from** describes — the
  import skips the second commit when the two stamps fall in the same second, and
  `datetime.timestamp()` reads a naive stamp as local time, so nine hours east a naive
  09:00 compares equal to an aware 00:00Z and the update is lost.

Change, in `adapters/outbound/_git.py` `_migrate_project_file`:

- the envelope parse step 2 added now takes the stamps too: an envelope gives both
  from its `created_at` and `updated_at`, a bare document gives the file's mtime for
  both, as `JsonProjectWarehouse._read` does. `OSError` joins the exceptions folded
  into `CorruptRecordError`, as it does there: a file the import cannot open or `stat`
  must raise what the JSON adapter raises for the same file, not escape from the
  warehouse constructor as an `OSError`.
- when no ref exists yet, the first commit takes `author_date=created_at`; when
  `_whole_second(updated_at) != _whole_second(created_at)` a second commit follows,
  parented on the first, at `author_date=updated_at` and
  `version_number=_MIGRATED_VERSION_NUMBER + 1`, so the tip carries `updated_at`.
- when a ref exists and the file differs from its tip — a project described outside
  git, by a `NON_VERSIONED` write — the reconciliation commit takes
  `author_date=updated_at` from the envelope too. Dated at the import instead, the
  project would report the import as its last update.
- `_whole_second(value: datetime) -> int` reads a naive stamp as UTC
  (`value.replace(tzinfo=value.tzinfo or UTC).timestamp()`), with a docstring naming
  the `datetime.timestamp` trap above — that is the one comment this step earns.

Commit: *Carry a project's stamps through the git import*.

### Step 5 — The Python API, and #288's routes, read the record

Test first, in `backend/tests/test_project.py`:

- `TestStamps`: a new project's `created_at` equals its `updated_at`;
- `TestUpdateDescription`: it changes the description, keeps `created_at`, and
  `Project.get_project("acme").description` sees the change;
- `TestList`: `Project.build_factory(get_warehouse()).list_projects()` answers records,
  by name.

Change, in `backend/src/tz_ps_composer/project.py`:

- `Project.created_at` and `Project.updated_at` properties, reading `_record`;
- `ProjectFactory.list_projects(self) -> list[ProjectRecord]` — the return type moves
  from the models #288 answered to the records the port now answers.

Sweep, in `backend/libs/tz_ps_http/src/tz_ps_http/routes.py` (#288's routes):

- `list_projects` calls `list_projects()` and builds each item from
  `each.project.name` / `each.project.description`;
- `_build_project_resource` is unchanged: the body stays `{name, description}` until
  PR B, and `api_contract_conformance.feature` keeps proving the contract has not
  moved.

Commit: *Expose a project's stamps on the Python API*.

### Step 6 — `ReservedProjectError`

Test first:

- `libs/tz_ps_datawarehouse/tests/test_errors.py`: the error names the project and is
  a `RuntimeError` (present, refused for what it is — not a `KeyError`);
- `test_project_warehouse_contract.py`: `create(ProjectModel(name=""))`, `update` of
  the reserved project and `delete("")` each raise `ReservedProjectError`, and the
  project is still there after the refused delete;
- `backend/tests/test_project.py`: `Project.get_project("").update_description(...)` and
  `.delete()` raise it.

Change:

- `errors.py` — `class ReservedProjectError(RuntimeError)` taking `name`, exported from
  `tz_ps_datawarehouse/__init__.py`;
- `warehouse.py` — the raise on `create`, `update` and `delete`, worded as
  **ReservedProjectError** above argues each one;
- both adapters — `if name == "": raise_logged(logger, ReservedProjectError(name))` as
  the first line of `create`, `update` and `delete`. The guard sits on the public
  methods only; `_write_record` and the git `_commit_project` stay unguarded, which is
  what lets `get("")` and the mirror materialise it;
- `backend/src/tz_ps_composer/project.py` — `update_description` and `delete` name the
  error in their docstrings.

Sweep — two tests assert the reserved project *can* be created explicitly, and one
seeds it that way:

- `test_json_warehouse.py` and `test_git_json_warehouse.py`
  `test_allows_creating_the_unassigned_project_explicitly` become
  `test_refuses_creating_the_unassigned_project_explicitly`, asserting the raise and
  that `get("")` still answers an empty description;
- `test_json_warehouse.py`
  `test_a_create_that_lands_first_is_not_overwritten_by_the_read_that_missed_it` seeds
  through `_write_record` instead of the public `create`, since that is now the only
  write that reaches the reserved project.

The HTTP mapping to 409 `reserved-project` is PR B's: no route can reach the reserved
project until the token exists, so nothing can raise it over HTTP yet.

Commit: *Refuse to create, update or delete the reserved project*.

### What PR A leaves to PR B

- The stamps in the HTTP body, and the two page shapes.
- The `_unassigned` token, inbound and outbound, imported from
  `UNASSIGNED_PROJECT_TOKEN`.
- `ReservedProjectError` → 409 `reserved-project` in `_PROBLEM_BY_ERROR`.
- `list()` materialising the reserved project, on both adapters and in
  `ProjectFactory.list_projects()`: the collection and the item route must agree, and
  only PR B has an item route that can name it.

---

# PR B — The CRUD surface

## Resources

```
/projects
/projects/{project}
```

On top of the per-operation problems below, any endpoint that touches storage can
answer 503 `storage-unavailable`, and any endpoint that reads a stored record can
answer 500 for a `CorruptRecordError` — under the existing `stored-network-unreadable`
slug, because `_PROBLEM_BY_ERROR` is keyed by exception type and so that error has one
mapping for every record kind. The slug then under-describes what it covers. Renaming
it is a breaking contract change on endpoints this design does not touch, so it stays
as it is and the stage-2 networks work, which rewrites those endpoints, is where it
should be reconsidered. `api_contract_conformance.feature` checks the published
contract against the app in both directions, so the exact per-route list is settled
when the routes are written, not here.

| Method | Path | Success | Problems |
| --- | --- | --- | --- |
| `POST` | `/projects` | 201 + `Location` | 409 `project-exists`, 422, 503 |
| `GET` | `/projects` | 200 | 422, 503 |
| `GET` | `/projects/{project}` | 200 | 404, 503 |
| `PATCH` | `/projects/{project}` | 200 | 404, 409 `reserved-project`, 422, 503 |
| `DELETE` | `/projects/{project}` | 204 | 404, 409 `project-has-networks`, 409 `reserved-project`, 503 |

## The body

```json
{
  "name": "acme",
  "description": "2030 pathways",
  "created_at": "2026-09-21T09:14:00Z",
  "updated_at": "2026-09-21T11:02:00Z"
}
```

Flat: the nesting in `ProjectRecord` is for the Python side, and a client that had to
reach through `project.name` would be reading the storage layout rather than a
resource.

No `network_count`: it would cost a network listing per project on every page of the
project list. A client that wants one calls `GET …/networks` and counts.

`PATCH`, not `PUT`. The only mutable field is `description` — `ProjectWarehouse.update`
documents rename as out of scope, since the name is the record's identity. A `PUT`
taking `{name, description}` would invite a rename the port cannot honour.

```json
{ "description": "2035 pathways" }
```

`description` is **required** in the `PATCH` body. With a single mutable field, making
it optional buys only a no-op request and a second code path through the route.

`PATCH` carries no precondition, deliberately. `ProjectWarehouse.update` is documented
as unguarded on both adapters — an in-place write with no version for a caller to hold
— so an `If-Match` there would be a guarantee only one backend could keep.

## Paging

`?limit=` (1 to 200, default 50) and `?offset=` (0 or more, default 0) on `/projects`.
A value outside those bounds is 422 `validation-failed`, declared on the route and in
the contract — the conformance suite compares the contract against the app's own
description, so a status missing from both would pass unnoticed. The
page body:

```json
{ "items": [], "total": 17, "limit": 50, "offset": 0 }
```

Sorted by name, which is the order `ProjectWarehouse.list` already returns. Offset
paging over a stable sort.

The slice is taken in the route, over the full listing the port already returns, so
`total` is exact and the port does not change. That also means a page is not cheaper
than the whole registry to serve; a `limit`/`offset` that reaches storage is a port
change, and belongs with whichever stage first has a registry large enough to need it.

`NetworkPage` and `NetworkVersionPage` keep their `{ items }` shape this stage. The
contract therefore carries two page shapes until the stage-2 networks work, which
rewrites those routes anyway and picks the envelope up for free.

## Addressing the unassigned project

`_unassigned` is the reserved project's identity over HTTP:

```
GET    /projects/_unassigned
GET    /projects/_unassigned/networks
GET    /projects/_unassigned/networks/{name}
```

Two helpers in `routes.py` carry the translation, one per direction:

- an inbound FastAPI dependency resolving the `{project}` path parameter, mapping
  `_unassigned` to `""` and passing every other name through. `POST /projects` is the
  one place the token arrives in a body rather than a path, and it is refused there
  at validation — 422 `validation-failed`, as the empty name already is — because
  `ProjectModel` refuses it and a refusal that reached the model would be a 500;
- an outbound function naming a record, mapping `""` to `_unassigned` wherever a project
  name reaches a response — not only in `schemas.Project`. `schemas.Network.project`,
  `schemas.Run.network.project` and every `Location` header carry one too — the
  project's, the network's and the component's — and a header reporting the stored
  name would hand a client the doubled-slash URL this design rejects. The rule is that
  no response emits the stored name in a field or a header. Problem `detail` prose is
  outside it: a message a lower layer composes (`network-not-found` under the reserved
  project, say) may still print the empty name, and rewriting prose from the route
  would be guessing at every message's shape. The fields and headers are the guarantee.

Because the body's `name` is always the path segment it was reached by, a client can
rebuild an item's URL from a list entry without special-casing anything — which is the
reason the translation is not simply "filter it out of the listing".

The inbound dependency replaces the bare `project: str` on **every** route carrying a
`{project}` segment — networks, components, results and runs — because reaching the
networks filed under the unassigned project is the point of addressing it at all. That
touches routes outside this design's scope, but mechanically: no schema changes, no
behaviour change beyond the token now resolving.

The project appears in `GET /projects` like any other, sorted under its HTTP name.
The route translates every name first, sorts by the translated name, and only then
applies `offset` and `limit`: the port sorts by stored name and puts `""` first, where
a digit-led name such as `1` sorts before `_unassigned`, so sorting or slicing before
the translation would move a page boundary.

That is a promise about a record, and the reserved project is the one project that
exists before anything writes it: both adapters answer `exists("")` from the definition
rather than from storage, while `list()` reads the files or refs that are actually
there. So **`list()` materialises it when absent**, the way `get("")` already does. A
listing therefore writes, once, on a warehouse nothing has read it from — which is the
price of the collection and the item route agreeing, and of `ProjectFactory.list_projects()`
answering with the same set as `GET /projects`.

The alternative was to synthesise an entry that no adapter stores. That is cheaper and
worse: `ProjectRecord` requires both stamps, there is no true answer for when a project
that exists by definition was created, and a synthesised sentinel would have to be
tolerated by every client and both adapters forever. Materialising makes the stamps
honest — both hold the moment the record was first written, exactly as they do for
every other project.

`PATCH` and `DELETE` on it answer 409 `reserved-project`, from the
`ReservedProjectError` PR A puts in the port.

The empty path segment — `/projects//networks` — was considered and rejected. Starlette
does not match it: a path parameter compiles to `[^/]+`, which cannot match an empty
string, so the request 404s before reaching a handler. Making it match would need a
custom path convertor, and even then proxies and clients normalise a doubled slash, so
it is not a shape the contract can publish.

## Problem types

| Slug | Status | Raised by |
| --- | --- | --- |
| `project-has-networks` | 409 | `ProjectHasNetworksError` |
| `reserved-project` | 409 | `ReservedProjectError` |

`DELETE /projects/{project}` does not cascade. A project holding networks is 409
`project-has-networks`, matching the port's own contract; the client deletes the
networks first.

The reserved-project guard comes first. Deleting the unassigned project while it
holds networks is 409 `reserved-project`, not `project-has-networks`: it is refused
for what it is, and emptying it would not make the delete succeed.

## Python API

Routes stay thin translators. Every operation the API offers, a notebook offers. PR A
(step 5) lands this surface; PR B changes only what `list_projects()` answers, once the
reserved project is materialised.

```python
ProjectFactory.list_projects() -> list[ProjectRecord]

project.created_at -> datetime
project.updated_at -> datetime
project.update_description(text: str) -> None
project.delete() -> None
```

`Project` holds a `ProjectRecord` rather than a `ProjectModel`; `name` and
`description` read through it, and `update_description` rebinds it to the record the
port returns.

`update_description` takes its verb from the table in `backend/CLAUDE.md`: `update_`
is "change something that already exists; raises when absent", which is exactly what
it does. `set_description` would be wrong — `set_` is for an in-memory slot, and the
table names storage as what not to use it for.

`ProjectFactory.list_projects()` returns the reserved project too, materialising it on the same
terms as the route above — the behaviour is the port's, so HTTP and a notebook cannot
disagree about whether it is there. The filtering question does not arise here: a
notebook addresses it as `""`, which is the name it is stored under, and only HTTP needs
a token because only HTTP needs a path segment.

`list_projects()` answers with records, not `Project` handles: a listing is a read, and building
a handle per row would cost a wrapper for every project a caller only wanted to display.
`update_description` and `delete` are methods on `Project`, so acting on a row means
`Project.build_factory(warehouse).get_project(record.project.name)` first. That is the same shape as the
network side, where `list_network_records` answers with records and `load_network` is
what hands back something you can save.

## Tests

Following `backend/CLAUDE.md`: interface-level, at the HTTP boundary and the Python
API's public surface, not per function.

- `api_lifecycle.feature` gains scenarios for: a project created, listed, read,
  described and deleted; a project holding networks refusing deletion with
  `project-has-networks`; a project deleted and then 404 on read;
  `GET /projects/_unassigned` answering, with a network listed under it; `PATCH` and
  `DELETE` on `_unassigned` answering 409 `reserved-project`.
- Paging: one scenario asserting `total` against a set larger than `limit`.
- One scenario for the promise above: `GET /projects` on a warehouse nothing has
  touched lists the reserved project, and `GET /projects/_unassigned` answers for the
  same record.
- `api_contract_conformance.feature` needs no new scenarios — it already checks both
  directions, so the contract and the routes must land together.
- Python API: `tests/test_project.py` gains coverage of `update_description`, `delete`
  and the stamps.

## Frontend follow-on

Not part of these two PRs, but the reason for them: `pnpm generate-api` produces the
hooks, the MSW handlers and the faker factories for every endpoint above as soon as
the contract lands, so the SPA's project screens can be built and tested with no
backend running.
