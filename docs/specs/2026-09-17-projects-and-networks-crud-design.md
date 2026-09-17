# Full CRUD for Projects and Networks

Date: 2026-09-17

## Why

The API serves a fraction of what the warehouse can already do. A project can be
created and never listed, read, renamed-in-description or deleted; a network can be
created, listed and read, but never replaced or deleted. The frontend generates its
client from `contracts/openapi/core-api.yaml`, so every gap in the contract is a gap
in the SPA.

The persistence layer needs almost nothing: `ProjectWarehouse` and `NetworkWarehouse`
already implement create, read, update, delete, list and per-version delete. This is
mostly a surfacing exercise, plus two model simplifications that the surfacing makes
unavoidable.

## Scope

In: projects and networks, over HTTP and over the Python API, plus the model changes
that make one honest resource body possible.

Out: component CRUD, runs and solving, project or network rename, paging for
component listings.

## What exists

| Resource | Create | Read | Update | Delete | List |
| --- | --- | --- | --- | --- | --- |
| Project | `POST /projects` | — | — | — | — |
| Network | `POST …/networks` | `GET …/{n}` | — | — | `GET …/networks` |
| Version | side effect of a component write | `?version=` | n/a | — | `GET …/{n}/versions` |

Six defects fall out of that asymmetry, and the design closes all of them:

1. `POST /projects` answers 201 with no `Location`, because there is no
   `GET /projects/{project}` to point at.
2. `list_networks` and `get_network` return the same declared schema at different
   fidelity: `_network_resource` never sets `metadata`, `get_network` does.
3. `routes._created_record` synthesises a `NetworkRecord` that its own docstring
   admits is "only sound for a first version".
4. `get_network` makes two warehouse reads to compose one body.
5. Versions are addressable only through a query parameter.
6. `ProjectHasNetworksError`, `LastVersionError`, `VersionHasDerivedVersionsError`
   and `CurrentVersionCannotBeDeletedError` have no `Problem` mapping. Nothing
   raises them today because no delete route exists; the moment one does they
   become 500s.

## Sequencing

Three pull requests, in order. Each is independently releasable.

1. **Project timestamps.** Model and persistence only, no contract change.
2. **Collapse `NetworkRecord` and `NetworkSummary`.** One contract change: `metadata`
   leaves the network body.
3. **The CRUD surface.** Everything else.

---

# PR 1 — Project timestamps

`ProjectModel` carries `name` and `description` and nothing else. A project listing
in a UI wants to sort by recency, the way the network listing already sorts by
`created_at`.

## ProjectRecord

Mirror `NetworkRecord`: a record type holds the stamps, and `ProjectModel` stays the
write-side document that a caller constructs.

```python
class ProjectRecord(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    project: ProjectModel
    created_at: datetime
    updated_at: datetime
```

`ProjectWarehouse.get` and `.list` change to return `ProjectRecord` and
`list[ProjectRecord]`. They are **changed**, not joined by a `get_record` /
`list_records` pair — a pair would leave four near-duplicate reads on one port, which
is the same smell PR 2 removes from `NetworkWarehouse`. `create` and `update` keep
taking a `ProjectModel`: a caller never mints a timestamp.

The nesting is for the Python side. The HTTP body flattens it, so a client sees
`name` and `description` beside the two stamps rather than a `project` object.

## Where the stamps come from

Each adapter answers the way it already answers `NetworkRecord.created_at`:

- **Git** (`GitJSONProjectWarehouse`) derives both from commit metadata —
  `_git.root_commit_date` for `created_at`, the tip commit's author date for
  `updated_at`. No stored field, nothing to migrate.
- **JSON** (`JsonProjectWarehouse`) stores the project in an envelope alongside the
  document, as `StoredNetwork` does for networks. `create` stamps both; `update`
  moves `updated_at` only.

## Migration

Project files already on disk hold a bare `ProjectModel` with no envelope. The JSON
adapter's read path treats a document with no envelope as a project whose `created_at`
and `updated_at` are both the file's own mtime, and rewrites it into an envelope on
the next `update`. An unreadable mtime is not a corrupt record.

## Tests

- `ProjectWarehouse` contract tests, run against both adapters, covering: create
  stamps both; update moves `updated_at` and not `created_at`; a pre-envelope file
  reads back with stamps rather than raising.

---

# PR 2 — One network record type

## The finding

`NetworkRecord` and `NetworkSummary` look like two types and are very nearly one.

```python
class NetworkRecord(BaseModel):
    key: NetworkKey
    framework_name: str
    created_at: datetime
    current_version: VersionInfo

class NetworkSummary(BaseModel):
    key: NetworkKey
    framework_name: str
    version: VersionInfo
    status: NetworkStatus
    metadata: dict[str, MetadataValue]
```

- `key` and `framework_name` are the same fields, read off the same document.
- `current_version` and `version` are the same type under two names. Whether it holds
  the current version or a requested one is a **parameter**, not a type difference.
- `NetworkSummary.status` is already redundant. `VersionInfo.status` documents itself
  as "the same fact as `NetworkModel.status`, set once, by the adapter storing the
  network, from that network, so the two cannot be written apart", and both adapters
  honour that — `_to_version_info` reads `meta.status`, and the JSON adapter's
  `_version_info(path, created_at, network.status)` takes it from the model. So
  `summary.status == summary.version.status` by construction.

Strip the duplicate and the two types differ by exactly `created_at` and `metadata`.

## The collapse

`metadata` belongs on the network object, not on a record about it. It holds what the
last solve produced, and it is already reachable: `results_of` builds a `RunResult`
from `NetworkModel.metadata`, which is what `GET …/results` reports as `objective`.
Taking it off the record loses nothing over HTTP.

```python
class NetworkRecord(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    key: NetworkKey
    framework_name: str
    created_at: datetime
    """When the record was first written. Never moves."""

    version: VersionInfo
    """The version this record was read at. Carries the status."""
```

Reading at an older `version_id` moves `version` and leaves `created_at` alone: it
belongs to the record, not to whichever version is being looked at.

One port method replaces two:

```python
def get_record(self, key: NetworkKey, *, version_id: VersionId | None = None) -> NetworkRecord
```

Dropping `metadata` is what makes the merge cheaper rather than a compromise.
`get_summary` promised that every fact is read off the stored document and no caller
pays for a `NetworkModel`. `get_record` keeps that promise through `NetworkMetadata`
(`extra="ignore"`, three fields), and `metadata` was the only field that forced a read
past it.

This is the rule `backend/CLAUDE.md` already applies, applied once more. It records
why there is no plain `get`: "it returned a strict subset of `get_version`, so every
implementer carried a method the port did not need." Once `metadata` is off it,
`get_summary` is a strict subset of `get_record` in exactly that sense.

`backend/CLAUDE.md` states the current shape — "`NetworkWarehouse` reads a network
four ways and no more", naming `get_summary` and `NetworkSummary` — so PR 2 updates
that paragraph to three. Leaving it would leave the written architecture describing a
port that no longer exists.

## Removals

| Gone | Replaced by |
| --- | --- |
| `NetworkSummary` | `NetworkRecord` |
| `NetworkSummary.status` | `record.version.status` |
| `NetworkRecord.current_version` | `NetworkRecord.version` |
| `NetworkWarehouse.get_summary` | `get_record(key, version_id=…)` |
| `stored_network.summary_of` | `record_of` |
| `Project.network_summary` | `Project.get_network_record(name, version_id=…)` |
| `Project.network_record` | `Project.get_network_record` (naming rule, below) |
| `Project.network_records` | `Project.list_network_records` (same rule) |
| `routes._created_record` | a real `get_record` after the create |
| two reads in `routes.get_network` | one |
| `ProjectWarehouse.list_networks` | `NetworkWarehouse.list(project)` |
| `Project.list_networks` | `Project.list_network_records()` |

`NetworkWarehouse.list` stays: `JsonProjectWarehouse.delete` uses it to count
remaining networks without decoding them, which is exactly what a key-only listing is
for. `ProjectWarehouse.list_networks` only delegates to it, and `Project.list_networks`
has no caller at all.

## Naming

`backend/CLAUDE.md` now requires a method called with parentheses to carry a verb, and
names this very method as its example: "`Project.get_network_record(name)` says the
read that `Project.network_record(name)` hides." PR 2 is the change that touches both
noun-named reads, so it renames them — `get_network_record` and `list_network_records`
— rather than leaving the merged method under the spelling the rules call out.

## Contract change

`metadata` leaves the `Network` schema. The `api_lifecycle.feature` steps that assert
"status `not_run` and no metadata" lose their second clause.

## Tests

- The `NetworkWarehouse` contract tests currently covering `get_summary` move to
  `get_record(version_id=…)`, keeping the version-selection and `VersionNotFoundError`
  cases.
- One test pinning that `record.version.status` reports what the network was stored
  with, since that is now the only place status is read from.

---

# PR 3 — The CRUD surface

## Resources

```
/projects
/projects/{project}
/projects/{project}/networks
/projects/{project}/networks/{name}
/projects/{project}/networks/{name}/versions
/projects/{project}/networks/{name}/versions/{version_id}
```

The Problems column lists what is specific to each operation. On top of it, any
endpoint that reads a stored record can answer 500 `stored-network-unreadable` for a
`CorruptRecordError`, and any endpoint that touches storage can answer 503
`storage-unavailable`. `api_contract_conformance.feature` checks the published
contract against the app in both directions, so the exact per-route list is settled
when the routes are written, not here.

### Projects

| Method | Path | Success | Problems |
| --- | --- | --- | --- |
| `POST` | `/projects` | 201 + `Location` | 409, 422 |
| `GET` | `/projects` | 200 | — |
| `GET` | `/projects/{project}` | 200 | 404 |
| `PATCH` | `/projects/{project}` | 200 | 404, 422 |
| `DELETE` | `/projects/{project}` | 204 | 404, 409 |

`PATCH`, not `PUT`. The only mutable field is `description` — `ProjectWarehouse.update`
documents rename as out of scope, since the name is the record's identity. A `PUT`
taking `{name, description}` would invite a rename the port cannot honour.

```json
{
  "name": "acme",
  "description": "2030 pathways",
  "created_at": "2026-09-17T09:14:00Z",
  "updated_at": "2026-09-17T11:02:00Z"
}
```

No `network_count`: it would cost a network listing per project on every page of the
project list. A client that wants one calls `GET …/networks?limit=1` and reads `total`.

### Networks

| Method | Path | Success | Problems |
| --- | --- | --- | --- |
| `POST` | `…/networks` | 201 + `Location` + `ETag` | 404, 409, 422 |
| `GET` | `…/networks` | 200 | 404 |
| `GET` | `…/networks/{name}` | 200 + `ETag` | 404 |
| `PUT` | `…/networks/{name}` | 200 + `ETag` | 404, 409, 412, 422 |
| `DELETE` | `…/networks/{name}` | 204 | 404 |

One body, from one `NetworkRecord`, for list, get, create and replace alike:

```json
{
  "project": "acme",
  "name": "baseline",
  "framework": "pypsa",
  "created_at": "2026-09-17T09:20:00Z",
  "version_id": "8f3a1c…",
  "version_number": 7,
  "status": "not_run"
}
```

### Versions

| Method | Path | Success | Problems |
| --- | --- | --- | --- |
| `GET` | `…/versions` | 200 | 404 |
| `GET` | `…/versions/{version_id}` | 200 | 404 |
| `DELETE` | `…/versions/{version_id}` | 204 | 404, 409 |

`GET …/versions` takes the filters `NetworkWarehouse.list_versions` now offers —
`solved`, `status`, `run_id` and `parent_version_id` — as query parameters. The port
and the Python API narrow through one filtered listing rather than a method per
question, and the HTTP surface should not reintroduce the split it removed.

`GET …/versions/{version_id}` returns that version's own `VersionInfo`.
`GET …/networks/{name}?version={id}` returns the *network as of* that version. Two
different resources, so both stay; `?version=` also already serves `/components` and
`/results`, which are out of scope to restructure.

## Replacing a network

```http
PUT /projects/acme/networks/baseline
If-Match: "8f3a1c…"
Content-Type: application/json

{
  "title": "rebalance the north zone",
  "description": "",
  "timesteps": ["now", "later"],
  "components": {
    "buses": [{"component_type": "Bus", "name": "zone_1"}],
    "generators": [{"component_type": "Generator", "name": "gas", "bus": "zone_1"}]
  }
}
```

- `components` is keyed by url token, the shape `GET …/components` already returns, so
  a client round-trips get, edit, put.
- A replace: anything absent from the body is absent from the new version.
- `framework`, `status` and `metadata` are refused (`extra="forbid"`). The first is
  fixed at create; the other two are solve output, refused for the same reason
  `ComponentCreate` refuses `unmapped`.
- 404 when the network does not exist. Creation stays with `POST`, which is where the
  framework is validated and where `NetworkAlreadyExistsError` belongs.
- An empty diff writes nothing and answers 200 with the current version. The client
  sees the `version_id` it sent as `If-Match`.
- `title` defaults to `"update network"`; `description` defaults to the correlation
  note every other write records.

## Optimistic concurrency

`If-Match` carries a `version_id`. A mismatch is 412 `precondition-failed`.

**It cannot be implemented by passing `parent_version_id` through.** The port
documents that "a save that names an older parent still becomes the current version",
so a stale parent branches rather than conflicts. The route therefore:

1. reads `get_record(key).version.version_id`,
2. answers 412 when `If-Match` disagrees with it,
3. writes with that id as `parent_version_id`.

The remaining read-to-write window is covered by the warehouse's own guard, which
surfaces as the existing 409 `version-conflict`. No warehouse change.

`If-Match` on `PUT` only. `networks.delete` takes no version guard, so a conditional
DELETE would be a promise the storage cannot keep.

A successful solve now advances `current` when it wins the race for the tip, so a
network's `version_id` moves without anyone editing it. That is the second reason for
the precondition, and the first one a user will actually meet: a client holding a
version from before a run finished is stale through no fault of its own. On the Python
side the answer to a conflict is `Network.get_latest`, which rebinds rather than
mutating; over HTTP it is a re-`GET`.

`PATCH /projects/{project}` carries no precondition, deliberately.
`ProjectWarehouse.update` is documented as unguarded on both adapters — an in-place
write with no version for a caller to hold — so an `If-Match` there would be a
guarantee only one backend could keep.

### What the generated client can reach

Two properties of the frontend SDK shape how this is used, and neither is a reason to
change the design:

- **The `ETag` response header is unreadable from the SDK.** `orval.config.ts` sets
  `includeHttpResponseReturnType: false`, so `customFetch` returns a parsed body and
  nothing else. The client therefore takes its `If-Match` value from the body's
  `version_id`, which every network response carries. The `ETag` header is for HTTP
  caches and hand-written clients.
- **Orval does not turn a declared header parameter into a function argument.**
  `create_run` declares `Idempotency-Key` and the generated `createRun(project, name,
  options?)` has no argument for it. A header is sent through the generated hook's
  `request` option — `useReplaceNetwork({ request: { headers: { "If-Match": id } } })`
  — which is orval's sanctioned channel (`SecondParameter<typeof customFetch>`), not
  the hand-written request that `frontend/CLAUDE.md` forbids.

## Paging

`?limit=` (default 50, maximum 200) and `?offset=` (default 0) on `/projects`,
`…/networks` and `…/versions`. Each page body gains three members:

```json
{ "items": [], "total": 17, "limit": 50, "offset": 0 }
```

Sort orders are the ones already in place: projects by name, networks newest first
with `key` as the tiebreak, versions oldest first. Offset paging over a stable sort.

`ComponentPage` keeps its shape and its misleading name; renaming it is component work.

## Problem types

Four of these are already-raised errors that would otherwise surface as 500s.

| Slug | Status | Raised by |
| --- | --- | --- |
| `project-has-networks` | 409 | `ProjectHasNetworksError` |
| `version-has-derived-versions` | 409 | `VersionHasDerivedVersionsError` |
| `current-version` | 409 | `CurrentVersionCannotBeDeletedError` |
| `last-version` | 409 | `LastVersionError` |
| `precondition-failed` | 412 | `PreconditionFailedError` (new, in `tz_ps_http`) |

`DELETE /projects/{project}` does not cascade. A project holding networks is 409
`project-has-networks`, matching the port's own contract; the client deletes the
networks first.

## Python API

Routes stay thin translators. Every operation the API offers, a notebook offers.

```python
ProjectFactory.list() -> list[ProjectRecord]

project.created_at -> datetime
project.updated_at -> datetime
project.update_description(text: str) -> None
project.delete() -> None
project.delete_network(name: str) -> None
project.delete_network_version(name: str, version_id: VersionId) -> None
project.update_network(
    network: Network,
    *,
    title: str,
    description: str = "",
    expected_version_id: VersionId | None = None,
) -> VersionInfo
```

`update_network` is the whole `PUT` in one method: it replaces what is filed under
the network's name, writes nothing and answers with the current version when the diff
is empty, raises `NetworkNotFoundError` when nothing is filed there, and raises
`VersionConflictError` when `expected_version_id` is not the current version.

`save_network` keeps its meaning — append a version from a network already in hand,
parented on `network.version`. `file_network` has exactly one caller
(`Network._store_before_solving`) and becomes `_file_network` rather than standing as
a third public save method.

Both new verbs come off the table in `backend/CLAUDE.md` rather than being coined.
`update_` is "change something that already exists; raises when absent", which is
exactly what each does — so `set_description` is wrong (`set_` is for an in-memory
slot, and the table names storage as what not to use it for), and `replace_network`
would mean adding a `replace_` row to the table to say something `update_` already
says.

## Tests

Following `backend/CLAUDE.md`: interface-level, at the HTTP boundary and the Python
API's public surface, not per function.

- `api_lifecycle.feature` gains scenarios for: a project listed, read, described and
  deleted; a project holding networks refusing deletion with `project-has-networks`;
  a network replaced and read back at its new version; a replace of unchanged content
  answering the same `version_id`; a stale `If-Match` answering 412; a network deleted
  and then 404 on read; a version deleted; the current version refusing deletion.
- `api_contract_conformance.feature` needs no new scenarios — it already checks both
  directions, so the contract and the routes must land together.
- Paging: one scenario per collection asserting `total` against a set larger than
  `limit`.
- Python API: `tests/test_project.py` gains coverage of `update_network`'s three
  outcomes (written, skipped, conflicted) and of the deletes.

## Frontend follow-on

Not part of these three PRs, but the reason for them: `pnpm generate-api` produces the
hooks, the MSW handlers and the faker factories for every endpoint above as soon as
the contract lands, so the SPA's project and network screens can be built and tested
with no backend running.
