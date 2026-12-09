# Network summaries: list and sort every network in one pass

Issue: #1745. Status: the owner settled each decision below on 2026-11-10.

## Problem

Home (#1672) lists the networks and the projects that changed last. #1681 answers
`GET /networks` and `GET /projects` from `NetworkWarehouse.list_records`. That method
answers the full record of every network, and the route then sorts and pages in Python.
Home calls both routes, so each load of Home reads every network record two times.

The target is hundreds of projects with hundreds of networks each: 10,000 to 100,000
networks. At that size, a read of every record on each request does not work:

- **Git.** A record read costs a document blob, two commit reads and a
  `rev-list --max-parents=0`. Each is a `git` process. The record cache holds 32 records.
- **PostgreSQL.** One statement, but it joins each network to its current version, sorts
  every row, and counts components through the version lineage once for each network.
- **Both.** Each answer is a full `NetworkRecord`, with its time axis and its metadata. A
  summary needs none of these.

## What a listing needs

| Read | Fields | Order |
| --- | --- | --- |
| `GET /networks` | project, name, framework, created_at, updated_at, version_id, component counts, snapshot count | name (project, then network), or newest first. Ties by project, then name. Paged, with `total`. |
| `GET /projects`, `GET /projects/{project}`, `PATCH /projects/{project}` | for each project: `network_count`, and `last_updated_at`, the later of the project's own `updated_at` and its newest network's `updated_at` | name, or newest first. Hundreds of rows, so the route sorts and pages. |

A network's `updated_at` is when its current version was recorded. On git that is the
author date of the current commit. On PostgreSQL it is `version.created_at`.

The HTTP responses must not change, ties included.

## Measurements

These numbers come from one Mac (Apple silicon) with synthetic data: 400 projects of 250
networks each, 100,000 networks in total. Throwaway scripts built the data, and they are
not committed. The numbers give the shape, not a budget.

**Git 2.54**, one `current` ref and one commit for each network:

| Operation | Loose refs | Packed refs |
| --- | --- | --- |
| `for-each-ref` over every network | 6.40 s | 0.08 s |
| the same, with `%(authordate)` | 6.65 s | 0.40 s |
| `for-each-ref` over one project (250) | 0.05 s | 0.03 s |
| `cat-file --batch`, 100,000 small blobs | | 2.09 s |
| `cat-file --batch`, 100 documents of 2.4 kB | | 0.04 s |

**SQLite 3**, one indexed row for each network:

| Query | Time |
| --- | --- |
| newest 6 | < 0.1 ms |
| newest 50 at offset 90,000 | 2.5 ms |
| by name, first 50 | 0.1 ms |
| `count(*)` | 0.3 ms |
| count and newest, for each project | 6.3 ms |
| read every (key, sha) for a repair | 50 ms |
| upsert one row | < 0.1 ms |

The file is 24 MB at 100,000 networks.

**PostgreSQL 18**, 100,000 networks with 5 versions each:

| Query | Time |
| --- | --- |
| newest 6, joined to the current version and sorted (the shape #1681 reads) | 48 ms |
| newest 6, from an indexed `network.current_created_at` | 0.2 to 0.4 ms |
| newest 50 at offset 90,000, indexed | 54 ms |
| by name, first 50 (`COLLATE "C"` indexes) | 8 ms |
| `count(*)` | 4 ms |
| count and newest, for each project | 12 ms |

The indexed plan is an index scan with an incremental sort for the ties. It reads 7 rows
for a page of 6.

## Decisions

The owner settled each one on 2026-11-10.

| # | Question | Options considered | Choice | Reason |
| --- | --- | --- | --- | --- |
| 1 | How the network listing reads | Add `list_summaries` beside `list_records`; change `list_records` and keep its name; change it and rename it | Change `list_records` and rename it to `list_summaries` | No caller needs the old form after the change (see "Who reads a record listing"). The port does not grow. `get_record` keeps the only full-record shape. |
| 2 | What `list_summaries` answers | A page with `total`; a list and a separate count; a `read_summary_page` | A page with `total` | One read gives items and a total that agree. The verb table gets a note that a paged `list_` answers a page, as the HTTP routes already do. |
| 3 | `ProjectFactory.list_network_records()` | Keep it over the project port; delete it | Delete it | Its only callers are `GET /projects` and `GET /networks`, which move. No notebook calls it. |
| 3a | How `GET /networks` reaches `list_summaries` | A new `ProjectFactory.list_network_summaries`; the route takes `WarehouseDep` | `ProjectFactory.list_network_summaries` | Each route then reaches storage through `ProjectsDep`, as today. |
| 4 | Where the project counts come from | A new `list_project_tallies`; one `list_summaries` call for each project; fields on `ProjectRecord` | Fields on `ProjectRecord`, worked out at read time | The owner prefers the record interface. A read-time count keeps the save path as it is. |
| 4a | The counts on each `ProjectRecord`, also where a route does not show them | Every `ProjectRecord`; a separate `ProjectSummary` that only the project routes read | Every `ProjectRecord` | `ProjectFactory.get` starts almost every network and component route, so each of them counts. Git and PostgreSQL pay almost nothing. NON_VERSIONED parses each network file of the project, and it is the fallback, not the scale target. |
| 5 | Store the project counts on the project | Store them and update them on each save; work them out at read time | Read time | A stored count makes each save in a project take a strong lock on the project row, so saves in one project wait for each other. The read costs 12 ms at 100,000 networks. |
| 6 | How git makes a ref scan fast | `git pack-refs`; reftable; a separate namespace for `current` | `git pack-refs --all` at construction and on a schedule | It works with any git and changes no read path. Reftable needs git 2.45, and the desktop app uses the system git. |
| 7 | How the git jobs run on a schedule | Stack on #1513; a base PR; copy the scheduling part of #1513 | Copy the scheduling part of #1513 into this branch | The owner does not want this branch stacked on #1513. |
| 8 | How long a stale index row keeps a wrong sort place | Until the next construction; a timer in the request path; a scheduled repair | A scheduled repair job | No request waits for it, and the wrong place lasts minutes, not until a restart. |
| 9 | When the index file is built the first time | At construction; in the background | At construction | One code path. The cost is one slower construction after the upgrade. |
| 10 | Which library writes the index file | Python's `sqlite3`; SQLAlchemy | `sqlite3` | The file only ever runs on SQLite. SQLAlchemy would move from the `sqlite` extra into the bare distribution. |
| 11 | Where the index file goes | The top of the storage root; the state folder; a table in `jobs.sqlite` | `<root>/state/warehouse-index.sqlite` | The file stays out of the record layout that git and NON_VERSIONED share, and out of the stores' database. |
| 12 | A summary file in each git commit | No; a `summary.json` in each new commit | No | A rebuild is rare. The stored commit layout stays as it is. |
| 13 | An unreadable network | Leave it out with a warning; fail as today; leave it out and name it in the response | Leave it out with a warning | One bad file must not hide every network or stop the server. A response field would change the HTTP contract. |
| 14 | Component counts and snapshot count on PostgreSQL | Store them on each version at save time; work them out for the page rows at read time | Read time, for the page rows only | The counts cannot drift from the rows, and the cost does not grow with the number of networks. |
| 15 | A failed index write after git has committed | Log and continue; move the write to the end and still fail; keep failing | Log and continue | The index is a cache that git can rebuild, so its failure must not turn a saved change into an error. |
| 16 | When a `Project` reads its record (owner, 2026-11-12, after review) | Keep 4a, so `ProjectFactory.get` counts; a `get` that does not count beside one that does; `ProjectFactory.get` checks `exists` and the `Project` reads its record when first asked for | The `Project` reads its record when first asked for | A route that acts only on a network does not count, and the port does not change. Every record a route answers still carries the counts. |
| 17 | An unreadable network in `GET /projects/{project}/networks` (owner, 2026-11-12, after review) | Leave it out with a warning; fail as before | Leave it out with a warning | The project listings, the network listing and the project's own list then agree. |

### Who reads a record listing

Before this change, six places read `NetworkWarehouse.list_records`, directly or through
`ProjectWarehouse.list_network_records`:

| Caller | What it uses | After |
| --- | --- | --- |
| `GET /projects` (`routes.py`, `list_projects`) | a count and a date for each project | `ProjectRecord` fields |
| `GET /networks` (`list_all_networks`) | the summary fields | `list_summaries` |
| `GET /projects/{project}` (`get_project`) | a count and a date | `ProjectRecord` fields |
| `PATCH /projects/{project}` (`update_project`) | a count and a date, read after the rename | `ProjectRecord` fields, from the record that `rename` answers |
| `GET /projects/{project}/networks` (`list_networks`) | full records | `ProjectWarehouse.list_network_records`, no change |
| `Project.iterate_networks` | the keys | `ProjectWarehouse.list_network_records`, no change |

## Solution

### The contract

New domain models in `tz_ps_models`, beside `NetworkRecord`:

```python
class NetworkOrder(StrEnum):
    NAME = "name"
    LAST_UPDATED_FIRST = "-updated_at"


class NetworkSummary(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    key: NetworkKey
    framework_name: str
    created_at: datetime
    updated_at: datetime
    version_id: VersionId
    status: NetworkStatus              # the current version's last solve
    component_counts: dict[str, int]   # keyed by component_type as stored
    snapshot_count: int


class NetworkSummaryPage(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    items: tuple[NetworkSummary, ...]
    total: int
```

`NetworkWarehouse.list_records` is removed. `list_summaries` takes its place:

```python
def list_summaries(
    self,
    order: NetworkOrder = NetworkOrder.NAME,
    *,
    limit: int,
    offset: int = 0,
) -> NetworkSummaryPage: ...
```

The async form, both wrappers and `test_async_forms.py` change with it.

`ProjectRecord` (`tz_ps_models/project.py`) gets two fields:

```python
class ProjectRecord(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    project: ProjectModel
    created_at: datetime
    updated_at: datetime
    network_count: int
    last_updated_at: datetime
```

`last_updated_at` is the later of `updated_at` and the newest `updated_at` of the
project's networks. A project with no networks has `network_count` 0 and
`last_updated_at` equal to `updated_at`.

Each `ProjectWarehouse` method that answers a `ProjectRecord` fills in both fields:
`create`, `update`, `rename`, `get` and `list`. `create` answers 0 and `updated_at` with no
read. A `Project` object holds its record once read, so its counts do not move after a
network save through it. The docstring of `ProjectRecord` says this.

Almost every network and component route calls `ProjectFactory.get` (34 calls of
`projects.get(project)` in `routes.py`). It checks `ProjectWarehouse.exists` only, and the
`Project` reads its record when something first asks for it (decision 16). So a route that
acts only on a network does not count. A read that counts costs this much:

- On git, this is one query on the index file.
- On PostgreSQL, the count joins the statement that already reads the project row, on
  the `(project_id, current_created_at)` index.
- On NON_VERSIONED, the code parses each network file of the project.

The stored project file does not hold the two new fields. The git and the NON_VERSIONED
adapters parse it with a private model of the stored shape, not with `ProjectRecord`
(today `json_project_warehouse.py` and the project migration in `_git.py` call
`ProjectRecord.model_validate` on the stored file).

**One order on every backend.** Names compare by code point, after
`serialize_project_name`, so the reserved project sorts as `_unassigned`. Python's `str`
order, SQLite's `BINARY` collation and PostgreSQL's `COLLATE "C"` all give that order.
PostgreSQL's default collation does not, because it ignores case and punctuation.

### The routes

- `list_all_networks` makes one call to a new `ProjectFactory.list_network_summaries`,
  which calls `list_summaries`. The route maps `schemas.NetworkSort` to `NetworkOrder`. `_count_components_by_url_token` maps the counts' type names to URL
  tokens, as today.
- `list_projects` reads `ProjectFactory.list_project_records()`, then sorts and pages the
  records in Python. It reads no network.
- `get_project` and `update_project` build the body from the `ProjectRecord` alone.
  `update_project` builds it from the record that the rename answers, so it makes no read
  after the write. This removes the 500 after a saved rename that the #1681 review found.
- `_build_project_resource(record)` takes only the record.
- `ProjectFactory.list_network_records()` (`project.py`) is deleted.
  `ProjectFactory.list_network_summaries(order, *, limit, offset)` takes its place.
- On git and NON_VERSIONED, `ProjectWarehouse.list_network_records` keeps its present work
  through a private method of each network adapter, in place of `list_records`.

### Git: the index file

#### What it stores

The file is `<root>/state/warehouse-index.sqlite`, where `<root>/state` is the folder
that holds `jobs.sqlite`. `_build_git_warehouse` (`factories.py`) gives the git network
warehouse that path as well as the root.

The table `network_summary` holds one row for each network:

| Column | From |
| --- | --- |
| `project_segment`, `name_segment` (primary key) | the ref |
| `project`, `name` | the document |
| `version_sha` | the `current` ref |
| `updated_at` | the author date of the current commit |
| `status` | the `Status` trailer of the current commit |
| `created_at` | the author date of the root commit |
| `framework_name`, `component_counts` (JSON), `snapshot_count` | the document |

It has three indexes: `(updated_at DESC, project, name)`, `(project, name)` and
`(project, updated_at)`. The listings and the project counts read only this file, so
memory does not grow with the number of networks.

The code uses Python's `sqlite3`, with WAL mode and a busy timeout, because a notebook or
`seed` can write to a root that a server also serves. `PRAGMA user_version` holds the
schema version of the file. When the number is not the one the code expects, the code
rebuilds the schema in the same `BEGIN IMMEDIATE` transaction that opened the file. It never
deletes the file, because another process can hold it open. The file has no Alembic revisions.

The file is a cache. Git can build each row again.

A file that SQLite cannot read as a database (`SQLITE_NOTADB` or `SQLITE_CORRUPT`) is moved
aside to `warehouse-index.sqlite.corrupt-<time>`, with a warning, and the code builds a new
file. Where the move fails, construction raises `DamagedIndexFileError`, which names the file
and says that it is safe to delete.

#### How the file stays current

1. **Write-through.** Each call that moves or removes a `current` ref upserts or deletes
   its row. These are the places that publish the JSON mirror today
   (`_git.write_mirror_publish` and `_git.record_mirror_publish` in
   `git_json_network_warehouse.py`, `_git_rename.py` and `_git_network_rename.py`): the
   first version, each form of `update`, `write_series`, a network rename, a project rename
   (one row for each network), a copy and a delete. The upsert runs after the ref
   transaction and under the record lock, as the mirror publish does. The write path
   already holds the document, so the counts cost no read. A run's version that loses its
   race does not move `current`, so it writes no row.
2. **The page check.** Before a page answers, one `for-each-ref` call reads the refs of
   the page's rows. If a row's sha is not the ref's, the code reads that network again
   through `cat-file --batch`, upserts the row, and runs the query again. So a page never
   answers a version that is not current.
3. **The repair.** One `for-each-ref` reads every `current` ref and its sha. The code
   compares the result with `(segment, version_sha)` in the file. It reads each row that
   differs or is missing again, through one `cat-file --batch` process, and deletes each
   row whose ref is gone. The repair runs at construction and as a scheduled job. It
   repairs a process that stopped between its ref transaction and its upsert, and a change
   that git received from outside.

The page check and the repair read the file before the refs. Each of their changes to a
row holds only while that row still has the sha they read. A write-through that ran in
between holds a newer version, so the check or the repair leaves its row as it is.

A row that the repair adds had no row when the repair read the file. A delete that ran
after the repair read the refs found no row to remove. So after its writes, the repair
reads the refs again, and removes each added row whose ref git no longer holds.

#### The refs

The warehouse writes one ref for each version (`networks/<project>/<name>/versions/<sha>`)
and never packs them. A scan of `networks/` then opens each loose ref. The repair, and
the mirror check that already runs at construction (`_reconcile_a_missing_mirror`), both
do this scan.

The warehouse runs `git pack-refs --all` at construction, before both scans, and as a
scheduled job. A save after a pack writes a loose ref, and git reads a loose ref before
its packed copy. A delete rewrites `packed-refs`.

#### The scheduled jobs

This branch copies the scheduling part of #1513 (branch `delete-project-postgresql-faster`),
and nothing else from it:

| Piece | File |
| --- | --- |
| `ScheduledJob`, `ScheduledJobs`, `UnknownScheduledJobError` | `tz_ps_ports/scheduled_jobs.py`, `errors.py`, `__init__.py` |
| `Persistence.scheduled_jobs` | `tz_ps_datawarehouse/persistence.py` |
| the `run_scheduled_job` workflow, its queue `tz-ps-scheduled-job`, `DBOS.apply_schedules`, `MAX_PARTS_PER_SCHEDULED_RUN` | `tz_ps_durable_runner/runtime.py` |
| `APPLICATION_VERSION` from 15 to 16 | `tz_ps_durable_runner/runtime.py` |
| the jobs reach the runtime only in the process that holds the storage root lock | `tz_ps_composer/dependencies.py`, `durability.py` |
| the runner tests | `tz_ps_durable_runner/tests/test_scheduled_jobs.py` |

It does not copy the PostgreSQL delete job, revisions 0007 and 0008, the discovery of
warehouse kinds, or `storage.warehouse_settings`. The branch that merges second resolves
the shared files, and bumps `APPLICATION_VERSION` once more.

`build_persistence` (`factories.py`) gives the git persistence a `GitScheduledJobs` with
two jobs. Each runs in one part, and answers False:

| Job | Cron (seconds first) | What it does |
| --- | --- | --- |
| `pack-warehouse-refs` | `0 0 * * * *`, each hour | `git pack-refs --all` |
| `repair-network-index` | `0 */5 * * * *`, each fifth minute | the repair above |

Each cron is a named constant, not a setting. A process that does not hold the storage
root lock, such as a notebook, runs no job. Construction still packs and repairs for it.

#### The first build

The first construction after the upgrade finds no file, and builds it before the server
answers. It logs its progress, as the mirror migration (`_git._migrate_network_file`)
does. It also builds the file again after the file is lost or its schema version changes.

- `updated_at` and `status` come from one `for-each-ref` with `%(authordate)` and
  `%(contents)`. The code reads the `Status` trailer from the message itself. Git's own
  `%(trailers)` reads the trailers of a migrated commit, whose title is empty, as its title.
- The document fields and `created_at` come from the mirror's `network.json`, where the
  publish marker matches the current sha (`read_published_mirror_markers`). Otherwise they
  come from git, through `cat-file --batch`, and `created_at` from
  `rev-list --max-parents=0` for that network alone.
- A git date has whole seconds, but the mirror's `created_at` can hold microseconds. The
  build cuts the mirror value to whole seconds, so a built row equals a written row.

#### The project counts on git

`GitJsonProjectWarehouse` already holds the network warehouse. It asks the git network
warehouse for the count and the newest `updated_at` of each project, from one
`GROUP BY project` over the index file. This is a method of the git adapter, not of the
port.

### PostgreSQL

One migration, `0012`, after #1513's `0010` and `0011`.

- **`network.current_created_at timestamptz NOT NULL`.** It is the current version's
  `created_at`. Each statement that sets `current_version_number` sets it too, such as
  `update_current_version` (`_saves.py`), under the network row lock that the save
  already holds. The migration fills it from `version`. A hidden network that the cleanup
  job stopped part way through can have no current version row, so the migration then
  takes `network.created_at`.
- **Indexes:** `network (current_created_at DESC, network_id)`,
  `network (project_id, current_created_at)`, `network (project_id, name COLLATE "C")` and
  `project (name COLLATE "C")`. The existing unique indexes use the database's default
  collation.
- **No project row is written by a save.** The save keeps its key-share lock on the
  project row (`share_project_row`).

`list_summaries` is one statement:

1. A subquery picks the page: `network` joined to `project`, `ORDER BY` and
   `LIMIT`/`OFFSET`.
2. Only for the page's rows, it joins the current `version` row by its primary key. It
   reads `framework_name`, `created_at`, `cardinality(timesteps)` and the component counts
   through `_build_component_counts_query`, which goes through
   `build_rows_in_version_query`.

`total` is `count(*)` in the same transaction.

The project counts are one `GROUP BY project_id` over `network`, joined to the project
rows in the statement that reads them.

### NON_VERSIONED

The adapter lists by a directory scan, then sorts and pages in Python. It is the fallback
warehouse, not the scale target. A network's `updated_at` is its `created_at` there,
because it keeps one version. The project counts come from the same scan of the
project's networks.

### An unreadable network

A listing leaves out a network whose stored document does not parse. It logs a warning
that names the stored location. The network is also left out of its project's
`network_count`, so the count and the listing agree.

- On git, a blob that is not valid JSON raises `CorruptRecordError`, as a blob with a
  missing field does today. The first build and the repair leave the network out of the
  index file. They do the same when git cannot read the version's blob or its first
  commit, so one bad object does not make a listing answer 500.
- On NON_VERSIONED, a network deleted during the scan is left out, as `list` already does.
- PostgreSQL stores rows, not documents, so this case does not occur there.

`GET /projects/{project}/networks` answers full records, and it leaves out an unreadable
network with the same warning (decision 17).

## Recorded behaviour: a project rename on git

On git, a project rename writes a new version of each of its networks. So a rename moves
all of them to the top of `GET /networks?sort=-updated_at`. On PostgreSQL they keep their
place. The index file does not change this: the write-through upserts each row with the
new commit's date. Any change to it is a decision for the owner.

## Testing

- **The contract suite**, on git, NON_VERSIONED and PostgreSQL, directly and through both
  wrappers: both orders, ties by project then name, `limit` and `offset`, `total`, the
  `ProjectRecord` counts, and an unreadable network left out. Each case runs after a save,
  a solve, a rename, a copy, a restore and a delete.
- **`last_updated.feature`** passes on the versioned and the unversioned warehouse and
  under `make test-bdd-postgresql`. Its scenario `An unreadable network fails the project
  listing and names the network` changes to leave the network out, by decision 13. A
  scenario covers `PATCH /projects/{project}` after a rename.
- **Git, the cost does not grow with the networks.** A test counts `_run_git` calls for
  one `list_summaries` and one `ProjectWarehouse.list`, with 10 and with 60 networks, and
  requires the same count. The listing must not touch the record cache.
- **Git, the refs are packed.** After construction, no loose ref is left under
  `refs/tz-ps-warehouse/`.
- **Git, the cache can be lost.** Delete the index file. The next construction builds it
  again, and the listings answer the same.
- **Git, a stopped write.** Move a `current` ref without the upsert. The page check
  answers the new version, and the repair job puts the row in its place.
- **Git, the jobs.** `GitScheduledJobs` lists both jobs, and an unknown name raises
  `UnknownScheduledJobError`.
- **PostgreSQL, the plan.** `EXPLAIN` of the newest-first page uses the index on
  `current_created_at`. The statement never selects `values`, through the statement
  capture that the suite already has.
- **The PR gives timings** of `GET /projects` and `GET /networks?sort=-updated_at&limit=6`
  before and after, on git with about 50 networks of many versions each.

## What this leaves

- The per-project `GET /projects/{project}/networks`, which answers full network
  resources, and reads each one.
- Keyset pagination. The contract pages by `offset`.
- Search, or a filter by framework. The index columns allow it later.
- A response field that names an unreadable network (decision 13).
- Stored component counts on PostgreSQL (decision 14), if a measured page is too slow.
- A `summary.json` in each git commit (decision 12), if a rebuild at scale is too slow.

## Left to the builder

- The names of the git index module, its methods and the two job constants.
- The batch size of the `cat-file --batch` reads in the repair and the first build.
- The busy timeout of the index file.
