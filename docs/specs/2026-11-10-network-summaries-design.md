# Network summaries: list and sort every network in one pass

Status: draft for the owner. Every decision below is **Open**.

## Problem

Home (#1672) lists the networks and projects that changed last. #1681 answers
`GET /networks` and `GET /projects` by reading every network record and then sorting
and paging in Python. The target is hundreds of projects with hundreds of networks
each: 10,000 to 100,000 networks. At that size, reading every record on each request
does not work on any warehouse:

- **Git.** A record read costs a document blob, two commit reads and a
  `rev-list --max-parents=0`, each a `git` process. The record cache holds 32 records.
- **PostgreSQL.** One statement, but it joins each network to its current version, sorts
  every row, and counts components through the version lineage once per network.
- **Both.** Every record is a full `NetworkRecord`, with its time axis and metadata. A
  summary needs none of these.

## What a listing needs

| Read | Fields | Order |
| --- | --- | --- |
| `GET /networks` | project, name, framework, created_at, updated_at, version_id, component counts, snapshot count | name (project, then network), or newest first. Ties by project, then name. Paged, with `total`. |
| `GET /projects` | per project: network_count and the newest network updated_at | name, or newest first. Hundreds of rows, so the route can sort and page. |

`updated_at` is when the network's current version was recorded. That is the commit's
author date on git, and `version.created_at` on PostgreSQL.

## Measurements

Measured on one Mac (Apple silicon) with synthetic data: 400 projects × 250 networks,
100,000 networks, built by throwaway scripts that are not committed. The numbers give
the shape, not a budget.

**Git 2.54**, one `current` ref and one commit per network:

| Operation | Loose refs | Packed refs |
| --- | --- | --- |
| `for-each-ref` over every network | **6.40 s** | 0.08 s |
| the same, with `%(authordate)` | 6.65 s | 0.40 s |
| `for-each-ref` over one project (250) | 0.05 s | 0.03 s |
| `cat-file --batch`, 100,000 small blobs | | 2.09 s |
| `cat-file --batch`, 100 documents of 2.4 kB | | 0.04 s |

The warehouse never packs refs, and it writes one ref for each version
(`networks/<project>/<name>/versions/<sha>`). So a real warehouse holds several loose
refs per network, and any scan of `networks/` walks all of them. The construction-time
mirror check (`_reconcile_a_missing_mirror`, `read_network_refs`) already does this
scan today.

**SQLite 3**, one row per network, indexed:

| Query | Time |
| --- | --- |
| newest 6 | < 0.1 ms |
| newest 50 at offset 90,000 | 2.5 ms |
| by name, first 50 | 0.1 ms |
| `count(*)` | 0.3 ms |
| per-project count and newest | 6.3 ms |
| read every (key, sha) for a reconcile | 50 ms |
| upsert one row | < 0.1 ms |

The file is 24 MB at 100,000 networks.

**PostgreSQL 18**, 100,000 networks with 5 versions each:

| Query | Time |
| --- | --- |
| newest 6, joined to the current version and sorted (the shape #1681 reads) | 48 ms |
| newest 6, from an indexed `network.current_created_at` | 0.2–0.4 ms |
| newest 50 at offset 90,000, indexed | 54 ms |
| by name, first 50 (`COLLATE "C"` indexes) | 8 ms |
| `count(*)` | 4 ms |
| per-project count and newest | 12 ms |

The indexed plan is an index scan with an incremental sort for the ties, and it reads
7 rows for a page of 6.

## Solution

### The contract (all warehouses)

New domain models in `tz_ps_models`, beside `NetworkRecord`:

```python
class NetworkOrder(StrEnum):
    NAME = "name"
    LAST_UPDATED_FIRST = "-updated_at"


class NetworkSummary(BaseModel, frozen=True):
    key: NetworkKey
    framework_name: str
    created_at: datetime
    updated_at: datetime
    version_id: VersionId
    component_counts: Mapping[str, int]   # by component type name
    snapshot_count: int


class NetworkSummaryPage(BaseModel, frozen=True):
    items: tuple[NetworkSummary, ...]
    total: int


class ProjectTally(BaseModel, frozen=True):
    project: str
    network_count: int
    last_updated_at: datetime   # the newest network's updated_at
```

New methods on `NetworkWarehouse`, and on its async form, the threaded wrappers and
`test_async_forms.py`:

```python
def list_summaries(
    self,
    order: NetworkOrder = NetworkOrder.NAME,
    *,
    project: str | None = None,
    limit: int,
    offset: int = 0,
) -> NetworkSummaryPage: ...

def list_project_tallies(self, project: str | None = None) -> list[ProjectTally]: ...
```

- **One order on every backend.** Names compare by code point, after
  `serialize_project_name`, so the reserved project sorts as `_unassigned`. Python's
  `str` order, SQLite's `BINARY` collation and PostgreSQL's `COLLATE "C"` all give that
  order. PostgreSQL's default collation does not: it ignores case and punctuation.
- **A project with no networks has no tally.** The route reads its
  `last_updated_at` from the project's own `updated_at`, as #1681 does.
- **The routes.** `list_all_networks` becomes one `list_summaries` call. `list_projects`
  joins `ProjectWarehouse.list()` with `list_project_tallies()`, then sorts and pages
  hundreds of rows in Python. `get_project` and `update_project` call
  `list_project_tallies(project)`. `_count_components_by_url_token` maps the counts'
  type names to URL tokens.
- **The contract suite** runs every case on git, NON_VERSIONED and PostgreSQL, directly
  and through both wrappers.

### Git: a summary index beside the repository

#### What is stored

There is one SQLite file under the storage root, `warehouse-index.sqlite`. Its table
`network_summary` holds one row per network:

| Column | From |
| --- | --- |
| `project_segment`, `name_segment` (primary key) | the ref |
| `project`, `name` | the document |
| `version_sha` | the `current` ref |
| `updated_at` | the current commit's author date |
| `created_at` | the root commit's author date |
| `framework_name`, `component_counts` (JSON), `snapshot_count` | the document |

There are three indexes: `(updated_at DESC, project, name)`, `(project, name)` and
`(project, updated_at)`. A query reads only the index file, so memory does not grow with
the number of networks.

The file is a cache. Every row can be built again from git. If the file is missing or
cannot be read, the next construction builds it again.

#### Keeping it current

1. **Write-through.** Each call that moves or removes `current` upserts or deletes its
   row. These are the places that write the mirror today: the first version, `update`
   in each content form, a network rename, a project rename (one row per network), a
   copy and a delete.
   The upsert runs after the ref transaction and under the record lock, as the mirror
   publish does. The write path already holds the document, so counting its components
   and timesteps costs no read. A run's version that loses its race does not move
   `current`, so it writes no row.
2. **Several processes share the file.** A notebook or `seed` that writes to a served
   root upserts the same rows, through WAL mode and a busy timeout, as `jobs.sqlite`
   does. So the index does not depend on the root lock.
3. **Check at construction.** One `for-each-ref` reads every `current` ref and its sha.
   It is diffed against `(segment, version_sha)` from the index, which takes 50 ms at
   100,000. Each row that differs or is missing is read again through one
   `cat-file --batch` process, and each row whose ref has gone is deleted. This repairs a
   process killed between its ref transaction and its upsert, and a change git received
   from outside.
4. **Check the page before answering.** The refs of the page's rows are resolved in one
   `git rev-parse` call, at most `limit` refs. If a row's sha is not the ref's, the row
   is read again and the query runs again. A page never answers a version that is not
   current. The cost of this choice: until the next construction, a stale row can be
   sorted too low (see Decision 4).

#### Making a ref scan cheap

This is needed for step 3, and for the mirror check that already runs at every
construction. Pack the refs: run `git pack-refs --all` at construction, and again when
the loose refs under `refs/tz-ps-warehouse/` pass a threshold. Packed, a scan of 100,000
networks takes 0.08 s, against 6.4 s for loose refs. A later update of a packed ref
writes a loose ref that overrides it, so writes cost what they cost today. A delete
rewrites the packed-refs file, which is tens of milliseconds at this size. Decision 2
lists the alternatives.

#### Building the index the first time

This runs at the first construction after the upgrade, and after the file is lost.

- `updated_at` comes from `for-each-ref` with `%(authordate)`. That is one call, 0.4 s
  packed.
- The document fields come from the mirror's `network.json`, but only where its
  publish marker matches the current sha (`read_published_mirror_markers`, a fixed number
  of git calls). Otherwise they come from git, through `cat-file --batch`.
- `created_at` comes from the mirror document, which already stores it, on the same
  marker check. Otherwise it comes from `rev-list --max-parents=0` for that network
  alone. This is one process per network, so it must stay the exception.

The build reads every document once. That is the one cost here that grows with the
total size of the networks. Decision 3 says when it runs.

### PostgreSQL: columns the save already writes

There is one migration (the next number after the run-methods stack's 0008 and 0009;
renumber at merge).

- **`network.current_created_at timestamptz NOT NULL`.** It is the current version's
  `created_at`, set by the same `UPDATE` that sets `current_version_number`, under the
  network row lock the save already holds. The migration fills it from `version`.
  Indexes: `(current_created_at DESC, network_id)` and
  `(project_id, current_created_at)`.
- **`version.component_counts jsonb` and `version.snapshot_count integer`, nullable.**
  The save calculates them: `snapshot_count` is the length of the version's time axis,
  and `component_counts` is the parent's counts plus the component rows this save adds,
  less the rows it removes. Counts belong to the version, not the network, because a
  save can branch from a parent that is not current. A parent whose counts are null
  (versions from before the migration) is counted once through
  `_lineage.build_rows_in_version_query`, the one place that reads a version's rows. The
  migration counts only the current versions, so it does not read every version's rows.
- **Name order.** Add indexes on `network (project_id, name COLLATE "C")` and
  `project (name COLLATE "C")`, because the existing unique indexes use the database's
  default collation.
- **No project row is written.** The project's newest time comes from
  `GROUP BY project_id` at read time, 12 ms at 100,000. A save that also updated its
  project row would lock the project after the network. That reverses the lock order
  (a project before its networks) and serialises every save in a project.

`list_summaries` is one statement: `network`, joined to `project` and to the current
`version` row by primary key, then `ORDER BY` and `LIMIT/OFFSET`. `total` is `count(*)`
in the same transaction.

### NON_VERSIONED

The NON_VERSIONED adapter lists by a directory scan, then sorts and pages in Python. It
is the fallback warehouse, not the scale target, and its `updated_at` limit is the one
#1681 already records.

## Decisions

1. **The method's verb.** `list_` answers a `list` in the verb table, but a page carries
   a `total`.
   - A: `list_summaries(...) -> NetworkSummaryPage`, and the verb table gains a note that
     a paged `list_` answers a page, as the HTTP routes already do.
   - B: `list_summaries(...) -> list[NetworkSummary]` plus a separate count. `count_` is
     not a verb, so it needs a row, and the count can disagree with the list on a live
     store.
   - C: `read_summary_page(...)`. That is `read_`'s "rows from a named source", but no
     other port reads a page this way.
   - Recommended: A.
2. **The git refs.**
   - A: `git pack-refs --all` at construction and past a threshold of loose refs. This
     works on any git, and the scan takes 0.08 s.
   - B: reftable for new roots (`git init --ref-format=reftable`), plus
     `git refs migrate` for old ones. It needs a newer git than some machines have, and
     the desktop app uses the system git.
   - C: move `current` refs to a namespace of their own, so a scan never walks version
     refs. This is a migration of the ref layout that every git read knows.
   - Recommended: A now. C only if a measured scan of packed refs is still too slow.
3. **When the first build runs.**
   - A: inside construction, as the mirror migration does, logged with progress. Start-up
     after the upgrade is slower, once.
   - B: in the background, and the listings read records until it is done. Start-up is
     fast, but the listings are slow until then, and there is a second code path to test.
   - Recommended: A.
4. **A stale row's place in the order.** After a crash between a ref move and its
   upsert, the row keeps the old `updated_at` until the next construction. The page
   check (step 4) keeps the content right, but not the position.
   - A: accept it until the next construction.
   - B: also check all refs against the index at most every N seconds (one
     `for-each-ref` plus a diff, about 130 ms at 100,000 packed).
   - Recommended: A. The window opens only on a crash mid-write.
5. **A summary blob in each commit.** Write a small `summary.json` beside
   `network.json` in every new commit. Then a rebuild reads 100,000 small blobs in about
   2 s instead of every document.
   - Not taken: it changes the stored commit layout to serve a cache, and old commits
     still need the document path.
   - Recommended: not now. Revisit if a rebuild from the mirror is too slow.
6. **Where the index file lives.** `warehouse-index.sqlite` under the storage root, apart
   from `jobs.sqlite`.
   - Not taken: a table in `jobs.sqlite`. That file belongs to the stores, and a
     warehouse that reached into it would cross the warehouse/store line in
     `backend/CLAUDE.md`.
   - Recommended: its own file.

## Slicing

1. **The contract, with plain implementations everywhere** (the scan #1681 does, moved
   behind `list_summaries` and `list_project_tallies`). The routes switch to it, and the
   contract suite pins the order, the ties, the paging, `total` and the tallies, after a
   save, a solve, a rename, a copy, a restore and a delete. Behaviour is the same as
   #1681's.
2. **PostgreSQL:** the migration, the save's writes and the one-statement reads.
3. **Git, the refs:** pack at construction.
4. **Git, the index:** write-through, the check at construction, the page check and the
   first build.

## Testing

- The contract suite on every backend, as in slice 1.
- **Git, the cost does not grow with the networks.** A test counts `_run_git` calls for
  one `list_summaries` and one `list_project_tallies`, with 10 and with 200 networks,
  and requires the same count. This pins the shape without a slow scale test.
- **Git, the cache can be lost.** Delete the index file: the next construction rebuilds
  it, and the listings answer the same.
- **Git, a crash mid-write.** Move a `current` ref without the upsert: the page check
  answers the new version, and the next construction re-sorts the row.
- **PostgreSQL, the statement count.** One statement per listing, through the
  `answered_numbers`-style statement capture the suite already has. It never selects
  `timesteps` or `values`.
- **A 100,000-network timing,** on demand only, as `make pypsa-coverage` is, recording
  the tables above.

## Out of scope

- The per-project `list_networks`, which answers full network resources.
- Keyset pagination. The contract pages by `offset`, and a page at offset 90,000 costs
  2.5 ms on SQLite and 54 ms on PostgreSQL.
- Search or filter by framework. The index columns allow it later.
