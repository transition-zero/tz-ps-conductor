# Full CRUD for Networks

Date: 2026-09-21

Stage 2. Stage 1 is `2026-09-21-projects-crud-design.md`, which lands first and
establishes the page envelope and the `_unassigned` path token this design assumes.

## Why

A network can be created, listed and read, but never replaced or deleted, and a
version can be listed but never addressed or removed. The frontend generates its
client from `contracts/openapi/core-api.yaml`, so every gap in the contract is a gap
in the SPA.

`NetworkWarehouse` already implements create, read, update, delete, list and
per-version delete. This is mostly a surfacing exercise, plus one model simplification
that the surfacing makes unavoidable.

## Scope

In: networks and their versions, over HTTP and over the Python API, plus the model
change that makes one honest resource body possible.

Out: component CRUD, runs and solving, network rename, paging for component listings.

## What exists

| Resource | Create | Read | Update | Delete | List |
| --- | --- | --- | --- | --- | --- |
| Network | `POST …/networks` | `GET …/{n}` | — | — | `GET …/networks` |
| Version | side effect of a component write | `?version=` | n/a | — | `GET …/{n}/versions` |

Five defects fall out of that asymmetry, and this design closes all of them:

1. `list_networks` and `get_network` return the same declared schema at different
   fidelity: `_build_network_resource` never sets `metadata`, `get_network` does.
2. `routes._build_created_record` synthesises a `NetworkRecord` that its own docstring
   admits is "only sound for a first version".
3. `get_network` makes two warehouse reads to compose one body.
4. Versions are addressable only through a query parameter.
5. `LastVersionError`, `VersionHasDerivedVersionsError` and
   `CurrentVersionCannotBeDeletedError` have no `Problem` mapping. Nothing raises them
   today because no delete route exists; the moment one does they become 500s.

## Sequencing

Two pull requests, in order, following PR A and PR B of the projects stage. Each is
independently releasable.

- **PR C — collapse `NetworkRecord` and `NetworkSummary`.** One contract change: the
  network body reports `metadata` at every fidelity, where the listing omitted it.
- **PR D — the CRUD surface.** Everything else.

PR C is no longer a pull request of its own. `2026-09-25-python-api-objects-by-default-design.md`
delivers it: the `Project.list_networks` removal as its step 2, and the rest of the
collapse as its step 5. The `expected_version_id` contract test moves to PR D, which
adds the write that takes the parameter.

---

# PR C — One network record type

Delivered by `2026-09-25-python-api-objects-by-default-design.md`, steps 2 and 5, which
point back here for the reasoning. The `expected_version_id` test under **Tests** below
belongs to PR D.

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
  honour that — `_build_version_info_from_commit` reads `metadata.status`, and the JSON
  adapter's `_build_version_info(path, created_at, network.status)` takes it from the
  model. So
  `summary.status == summary.version.status` by construction.

Strip the duplicate and the two types differ by exactly `created_at` and `metadata`.

## The collapse

`metadata` **stays**. Taking it off the record was the obvious saving, and it is the
one thing the collapse cannot afford: it is reachable nowhere else.
`NetworkModel.metadata` is where a solver's attributes are stored — the PyPSA solver
emits `objective` and `solve_time` — and `fold.build_run_result` only *reads* it, narrowing to
a `RunResult` and dropping every non-numeric value, which is why `NetworkResults`
publishes `objective` alone. Dropping it from the response would make every other
attribute unreachable over HTTP.

So the merge keeps `metadata`, and `get_record` fills it the way `get_summary` fills it
today: off the stored document, where `stored_network.build_summary` reads it, with no
`NetworkModel` built and no partition touched. `backend/CLAUDE.md`'s rule for
`get_summary` — "an implementer may not build a `NetworkModel` or touch a partition to
answer it" — carries over to `get_record` unchanged. The JSON adapter's `_read_record`
already reads off the summary rather than the model for exactly this reason, so a
listing of solved networks costs one document per record before and after the
collapse, and paging that listing in the route (**Paging** below) is the same trade
`/projects` makes: a page is not cheaper than the registry to serve, and paging at the
port is a port change deferred until a registry needs it.

```python
class NetworkRecord(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    key: NetworkKey
    framework_name: str
    created_at: datetime
    """When the record was first written. Never moves."""

    metadata: dict[str, MetadataValue]
    """What the solve that produced this version left, keyed by the solver's own
    attribute names, and empty for a version no solve produced. Read at
    ``version_id``, like ``version`` and unlike ``created_at``: reading an older
    version reports that version's numbers, not the current one's."""

    version: VersionInfo
    """The version this record was read at. Carries the status."""
```

Reading at an older `version_id` moves `version` and leaves `created_at` alone: it
belongs to the record, not to whichever version is being looked at.

One port method replaces two:

```python
def get_record(self, key: NetworkKey, *, version_id: VersionId | None = None) -> NetworkRecord
```

This is the rule `backend/CLAUDE.md` already applies, applied once more. It records
why there is no plain `get`: "it returned a strict subset of `get_version`, so every
implementer carried a method the port did not need." `get_summary` is a strict subset
of `get_record` in exactly that sense — the same fields, read at whichever version is
asked for.

`backend/CLAUDE.md` states the current shape — "`NetworkWarehouse` reads a network
four ways and no more", naming `get_summary` and `NetworkSummary` — so PR C updates
that paragraph to three. Leaving it would leave the written architecture describing a
port that no longer exists.

## Removals

| Gone | Replaced by |
| --- | --- |
| `NetworkSummary` | `NetworkRecord` |
| `NetworkSummary.status` | `record.version.status` |
| `NetworkRecord.current_version` | `NetworkRecord.version` |
| `NetworkWarehouse.get_summary` | `get_record(key, version_id=…)` |
| `stored_network.build_summary` | `build_record` |
| `Project.get_network_summary` | `Project.get_network_record(name, version_id=…)` |
| `routes._build_created_record` | a real `get_record` after the create |
| two reads in `routes.get_network` | one |
| `ProjectWarehouse.list_networks` | `ProjectWarehouse.list_network_records` |
| `Project.list_networks` | `Project.list_network_records()` |
| `tests/test_project.py:39`, `:44` | the same, reading `record.key` |
| `docs/examples/pypsa/example-3/import_a_preconstructed_model.ipynb:308` | the same |

One record-bearing listing per level, by the rule this design applies to
`NetworkSummary`: a key is `record.key`, so a key-only listing beside a record-bearing
one on the same port is the same strict-subset smell.

The replacement is `ProjectWarehouse.list_network_records`, **not**
`NetworkWarehouse.list(project)`. `list_networks` does not only delegate — it calls
`get_existing_project_name` first, and the port documents the `ProjectNotFoundError` that
raises. `NetworkWarehouse.list` enforces nothing, so swapping to it would turn that
error into an empty list. Three tests pin the current behaviour and would have caught
it: `test_unknown_project_raises`, `test_list_networks_unknown_project_raises` and
`test_list_networks_unknown_project_logs_warning`.

`NetworkWarehouse.list` stays, as an internal cheap count rather than a public
replacement: `JsonProjectWarehouse.delete` uses it to count remaining networks without
decoding them, which is the one thing a key-only listing is still for.

`Project.list_networks` has three callers, not none, and one of them is a committed
notebook that `tests/test_examples_notebooks.py` runs — so removing it without them
breaks CI. They move in the same pull request; the notebook's membership test becomes
`any(record.key == key for record in project.list_network_records())`.

`NetworkWarehouse.list` is key-only, so it is not what serves a listing:
`Project.list_network_records()` reads through `ProjectWarehouse.list_network_records`,
which already returns full `NetworkRecord` bodies. `GET …/networks` pages that listing
under the rules in **Paging** below — `limit`, `offset`, newest first with `key` as the
tiebreak.

## Contract change

`metadata` stays in the `Network` schema and is now populated at every fidelity:
`_build_network_resource` never set it, so the listing and the detail read disagreed about
the same declared schema. Closing that is the contract change — a field a client could
already see on one route appears on the others.

## Tests

- The `NetworkWarehouse` contract tests currently covering `get_summary` move to
  `get_record(version_id=…)`, keeping the version-selection and `VersionNotFoundError`
  cases.
- A `NetworkWarehouse` contract test for `expected_version_id`, since a 412 is only
  worth having if the swap under it is atomic: a write naming a version that another
  write has already displaced raises `VersionConflictError`, and the displacing write
  survives. Run against both adapters, with `NON_VERSIONED` asserted to raise rather
  than accept the parameter.
- One test pinning that `record.version.status` reports what the network was stored
  with, since that is now the only place status is read from.
- One pinning that `metadata` is read at the version asked for: two versions whose
  solves left different numbers, each reporting its own, and `created_at` unmoved
  across both.

---

# PR D — The CRUD surface

## Resources

```
/projects/{project}/networks
/projects/{project}/networks/{name}
/projects/{project}/networks/{name}/versions
/projects/{project}/networks/{name}/versions/{version_id}
```

`{project}` resolves through the token dependency the projects stage installed, so
`/projects/_unassigned/networks/{name}` addresses a network filed under the reserved
unassigned project.

The Problems column lists what is specific to each operation. On top of it, any
endpoint that reads a stored record can answer 500 `stored-network-unreadable` for a
`CorruptRecordError`, and any endpoint that touches storage can answer 503
`storage-unavailable`. `api_contract_conformance.feature` checks the published
contract against the app in both directions, so the exact per-route list is settled
when the routes are written, not here.

### Networks

| Method | Path | Success | Problems |
| --- | --- | --- | --- |
| `POST` | `…/networks` | 201 + `Location` + `ETag` | 404, 409, 422 |
| `GET` | `…/networks` | 200 | 404 |
| `GET` | `…/networks/{name}` | 200 + `ETag` | 404 |
| `PUT` | `…/networks/{name}` | 200 + `ETag` | 404, 409, 412, 422, 501 |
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
  "status": "not_run",
  "metadata": {"objective": 12345.6, "solve_time": 4.2}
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
- The version a replacement writes therefore reports `status` `not_run` and an empty
  `metadata`, whatever the version it replaced held. This is not a rule the replace
  invents: `NetworkModel.clear_results` is called by every edit a network owns, so
  that "a model can never be stored claiming results for inputs it no longer has",
  and a replacement is the largest edit there is. A client that wants the old numbers
  reads the version that holds them.
- 404 when the network does not exist. Creation stays with `POST`, which is where the
  framework is validated and where `NetworkAlreadyExistsError` belongs.
- An empty diff writes nothing and answers 200 with the current version. The client
  sees the `version_id` it sent as `If-Match`.
- `title` defaults to `"update network"`; `description` defaults to the correlation
  note every other write records.

## Optimistic concurrency

`If-Match` carries a `version_id`. A mismatch is 412 `precondition-failed`.

**It cannot be implemented by passing `parent_version_id` through, and it cannot be
implemented in the route either.** The port documents that "a save that names an older
parent still becomes the current version", so a stale parent branches rather than
conflicts. A route that read the current version, compared it, and then wrote would be
worse than useless: `warehouse.py:233-234` already rules that shape out — "checking the
version and then writing it is last-write-wins however each half is locked".

The compare-and-swap that would do the job exists and compares the wrong value. The git
adapter's `_build_tip_guard` resolves the network's `current` ref **inside** `update`, so
the swap covers the window from its own read to the write, not from the caller's read.
A version B written between the route's read and the call is what the swap then expects
and finds, so it succeeds, the replacement's parent becomes current, B is displaced, and
no 409 is raised. B survives in history; the edit a client made against it does not. A
`NON_VERSIONED` adapter runs no comparison at all.

So `expected_version_id` goes down to `NetworkWarehouse.update`, and the swap tests it
instead of the tip the adapter read for itself:

```python
def update(
    self,
    key: NetworkKey,
    content: NetworkModel | NetworkHandover | None,
    title: str,
    *,
    status: NetworkStatus | None = None,
    description: str = "",
    parent_version_id: VersionId = VersionId.LATEST,
    expected_version_id: VersionId | None = None,
    authored_by: RunAttempt | None = None,
) -> VersionInfo
```

Left `None` — every caller that exists today — nothing changes. Given a version, the
write lands only while that version is still current, and raises `VersionConflictError`
otherwise. The route answers 412 for it; `Project.update_network` already promises the
same error for the same reason.

`expected_version_id` and `parent_version_id` answer different questions and are
deliberately allowed to differ. `parent_version_id` chooses lineage — which version the
new one descends from — and `expected_version_id` guards the tip. Given both, the write
means "descend from X, but only while the tip is still Y", which is coherent: the port
already documents that a save naming an older parent becomes current, so displacing Y
with a child of X is a thing a caller can intend. The route never uses that freedom —
it writes the version it checked, so the two are equal on every `PUT` — but the port
keeps it, because a run authoring from the version it read has exactly this shape.
A contract test covers the mismatched pair: the write lands while the tip is Y, and
raises once the tip has moved, whatever `parent_version_id` names.

An adapter with no version genealogy cannot honour it. `NON_VERSIONED` raises
`PreconditionUnsupportedError` (new, in `tz_ps_datawarehouse`) rather than accepting a
guarantee it will not keep: a silent downgrade would leave the 412 reading as a
concurrency check on a backend where it is not one, which is the defect this replaces.

Over HTTP that is **501 `precondition-unsupported`**, not 412. The two say different
things and a client acts on them differently: 412 means the network moved, so re-read
and retry; 501 means this deployment cannot answer the question at all, so stop sending
the header. A route test pins it, because the alternative — an unmapped error — is the
500 this whole section exists to avoid.

`If-Match` on `PUT` only. `networks.delete` takes no version guard, so a conditional
DELETE would be a promise the storage cannot keep.

A successful solve now advances `current` when it wins the race for the tip, so a
network's `version_id` moves without anyone editing it. That is the second reason for
the precondition, and the first one a user will actually meet: a client holding a
version from before a run finished is stale through no fault of its own. On the Python
side the answer to a conflict is `Network.load_current_network`, which rebinds rather than
mutating; over HTTP it is a re-`GET`.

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
  `request` option — ``useReplaceNetwork({ request: { headers: { "If-Match": `"${id}"` } } })``
  — which is orval's sanctioned channel (`SecondParameter<typeof customFetch>`), not
  the hand-written request that `frontend/CLAUDE.md` forbids. The quotes around the id
  are part of the entity-tag; the body's bare `version_id` does not carry them.

## Paging

`?limit=` (1 to 200, default 50) and `?offset=` (0 or more, default 0) on `…/networks`
and `…/versions`, bringing both collections onto the envelope `/projects` already
carries — a value outside those bounds is 422 `validation-failed`, declared on the route
and in the contract, as it is there:

```json
{ "items": [], "total": 17, "limit": 50, "offset": 0 }
```

Sort orders are the ones already in place: networks newest first with `key` as the
tiebreak, versions oldest first. Offset paging over a stable sort.

`ComponentPage` keeps its shape and its misleading name; renaming it is component work.

## Problem types

Three of these are already-raised errors that would otherwise surface as 500s.

| Slug | Status | Raised by |
| --- | --- | --- |
| `version-has-derived-versions` | 409 | `VersionHasDerivedVersionsError` |
| `current-version` | 409 | `CurrentVersionCannotBeDeletedError` |
| `last-version` | 409 | `LastVersionError` |
| `precondition-failed` | 412 | `PreconditionFailedError` (new, in `tz_ps_http`) |
| `precondition-unsupported` | 501 | `PreconditionUnsupportedError` (new, in `tz_ps_datawarehouse`) |

## Python API

Routes stay thin translators. Every operation the API offers, a notebook offers.

```python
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
parented on `network.version`. `save_network_version` has exactly one caller
(`Network._save_before_solving`) and becomes `_save_network_version` rather than
standing as a third public save method.

`update_network` comes off the verb table in `backend/CLAUDE.md` rather than being
coined. `update_` is "change something that already exists; raises when absent", which
is exactly what it does — so `replace_network` would mean adding a `replace_` row to
the table to say something `update_` already says.

## Tests

Following `backend/CLAUDE.md`: interface-level, at the HTTP boundary and the Python
API's public surface, not per function.

- `api_lifecycle.feature` gains scenarios for: a network replaced and read back at its
  new version, reporting `not_run` and empty `metadata` where the version it replaced
  was solved; a replace of unchanged content answering the same `version_id`; a stale
  `If-Match` answering 412; a network deleted and then 404 on read; a version deleted;
  the current version refusing deletion.
- `api_contract_conformance.feature` needs no new scenarios — it already checks both
  directions, so the contract and the routes must land together.
- Paging: one scenario per collection asserting `total` against a set larger than
  `limit`.
- Python API: `tests/test_project.py` gains coverage of `update_network`'s three
  outcomes (written, skipped, conflicted) and of the deletes.

## Frontend follow-on

Not part of these two PRs, but the reason for them: `pnpm generate-api` produces the
hooks, the MSW handlers and the faker factories for every endpoint above as soon as
the contract lands, so the SPA's network screens can be built and tested with no
backend running.
