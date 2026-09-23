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

Two pull requests, in order. Each is independently releasable.

1. **PR A — project records.** Model and persistence only: no change to the published
   contract. It does change the `ProjectWarehouse` port, so every consumer of
   `get`/`list`/`create`/`update` moves with it in the same PR — `ProjectFactory`
   included — rather than waiting for PR B.
2. **PR B — the CRUD surface.** Routes, contract, Python API.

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
read-after-write in the route. `routes._created_record` avoids one by synthesising a
record from the `VersionInfo` the write returned, and its own docstring gives the price:
that is "only sound for a first version".

The nesting is for the Python side. The HTTP body flattens it, so a client sees
`name` and `description` beside the two stamps rather than a `project` object.

## Where the stamps come from

Each adapter answers the way it already answers `NetworkRecord.created_at`:

- **Git** (`GitJSONProjectWarehouse`) derives both from commit metadata —
  `_git.root_commit_date` for `created_at`, the tip commit's author date for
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
one second reports equal stamps — natively, not only after a migration, since
`_record_at` reads the same dates either way. That is the invariant rather than a defect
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

## ReservedProjectError

A new error in `tz_ps_datawarehouse.errors`, raised by **both** adapters from `create`,
`update` and `delete` when the name is `""`.

It belongs in the port rather than in the route. `NetworkWarehouse.add` documents that
"an empty `network.project` is the reserved unassigned project and always exists", so an
adapter that lets a caller delete it contradicts the port's own guarantee — and `project.delete()` from a notebook has to refuse for the same
reason a request does. `update` is refused with it: the reserved project is not a
record a user owns, so it has no description to set. `create` is refused for the same
reason and one more — it exists by definition, so there is nothing to create, and a
description written onto it that way could never afterwards be changed or removed.

`ProjectWarehouse.delete` and `.update` gain the raise to their docstrings.

The guard sits on the **public** methods only. `_json_mirror.ProjectMirror.put`
publishes a git write into the JSON layout by calling `JsonProjectWarehouse.create`
and falling back to `.update` — and the git adapter materializes the reserved project
through that same path, so a guard inside the shared write would refuse the write that
brings the reserved project into existence. The mirror is an adapter-internal
collaborator rather than a port consumer, so it writes through an internal method that
the guard does not cover.

That internal method is also where the mirror's stamps come from. `ProjectMirror.put`
currently re-creates the record through the public API, which would stamp it with the
mirror write's own clock rather than the commit dates git derives its answer from —
so the same project read back through the JSON adapter would report different times
than through the git one. The mirror passes the stamps it is publishing.

## Tests

`ProjectWarehouse` contract tests, run against both adapters, covering:

- create stamps both; update moves `updated_at` and not `created_at`;
- a pre-envelope file reads back with stamps rather than raising;
- `delete("")` and `update("")` raise `ReservedProjectError`;
- `ProjectModel(name="_unassigned")` raises.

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
| `GET` | `/projects` | 200 | 503 |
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
  `_unassigned` to `""` and passing every other name through;
- an outbound function naming a record, mapping `""` to `_unassigned` wherever a project
  name reaches a response — not only in `schemas.Project`. `schemas.Network.project`,
  `schemas.Run.network.project` and both `Location` headers carry one too, and a header
  reporting the stored name would hand a client the doubled-slash URL this design
  rejects. The rule is that no response emits the stored name, in a body or a header.

Because the body's `name` is always the path segment it was reached by, a client can
rebuild an item's URL from a list entry without special-casing anything — which is the
reason the translation is not simply "filter it out of the listing".

The inbound dependency replaces the bare `project: str` on **every** route carrying a
`{project}` segment — networks, components, results and runs — because reaching the
networks filed under the unassigned project is the point of addressing it at all. That
touches routes outside this design's scope, but mechanically: no schema changes, no
behaviour change beyond the token now resolving.

The project appears in `GET /projects` like any other, sorted under its HTTP name.

That is a promise about a record, and the reserved project is the one project that
exists before anything writes it: both adapters answer `exists("")` from the definition
rather than from storage, while `list()` reads the files or refs that are actually
there. So **`list()` materialises it when absent**, the way `get("")` already does. A
listing therefore writes, once, on a warehouse nothing has read it from — which is the
price of the collection and the item route agreeing, and of `ProjectFactory.list()`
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

Routes stay thin translators. Every operation the API offers, a notebook offers.

```python
ProjectFactory.list() -> list[ProjectRecord]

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

`ProjectFactory.list()` returns the reserved project too, materialising it on the same
terms as the route above — the behaviour is the port's, so HTTP and a notebook cannot
disagree about whether it is there. The filtering question does not arise here: a
notebook addresses it as `""`, which is the name it is stored under, and only HTTP needs
a token because only HTTP needs a path segment.

`list()` answers with records, not `Project` handles: a listing is a read, and building
a handle per row would cost a wrapper for every project a caller only wanted to display.
`update_description` and `delete` are methods on `Project`, so acting on a row means
`Project.using(warehouse).get(record.project.name)` first. That is the same shape as the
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
