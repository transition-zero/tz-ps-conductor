# tz_ps_datawarehouse

Rules that only a change inside this package can break. `backend/CLAUDE.md` holds the
storage rules other packages can break.

## Layout

- **The root `tz_ps_datawarehouse` exports contracts, config, errors a caller can act on
  and the factories, never an adapter or a wrapper.** The factories import their adapters
  inside the function body; that is the one late import, with no lazy attribute
  machinery. A test whose subject is a backend imports it at its full path; shipped code
  does not.
- **`adapters/outbound/` has one folder for each database kind:** `git_document_store/`,
  `postgresql/` and `sqlite/`. A SQL kind keeps its Alembic revisions in its own
  `_migrations/`. A module that more than one kind imports stays in `adapters/outbound/`.
  A module in a kind folder does not repeat the kind in its name.

## Contracts and config

- **A `Threaded…` wrapper runs each call whole in one worker thread,** so the per-record
  locks, which are held per thread, still hold. Never split a call across threads.
- `EventLoopThread.run_until_complete` keeps asyncio's own name.
- A `TimestepsChange` keeps each series in the form it had, so a sliced parquet series
  can be shorter than the inline limit.
- `StorageConfig.warehouse_kind` sits beside `kind` rather than extending it: a git
  warehouse is still a local root, and `jobs_url` still puts the runs database under it.
- **A new version copies its parent's parquet series by name (`SeriesToCopy`), never the
  parent's directory whole,** which holds the parent's results.
- **Every content form but a whole model carries the parent's attachments unread:** git
  by blob sha, JSON by keeping the `attachments-<hex>` directory the record names. A new
  content form, the mirror and a project rename must do the same, or a save drops them.

## The JSON adapters

- **A version's parquet stays on local disk** (`StoredSeries.location: Path`). The
  object store is the wire between warehouse and solver, not where a version lives.
- **Do not add an `ORDER BY` to make stored parquet byte-stable:** it costs the write its
  parallel speed.
- **The record lock guards one call, never two.** `_paths.record_lock` makes one call's
  read-then-write atomic and nothing above that call. It is exclusive: do not swap in
  filelock's `ReadWriteLock`, which counts its level per instance, so a reader thread
  makes a writer thread in the same process raise `RuntimeError`.
- **The lock order: a project before its networks.** A rename takes both project locks
  sorted by path, then the old project's network locks sorted by path, then the alias
  lock. Anything that nests locks takes them in this order, the PostgreSQL row locks
  included.

## The git adapter

- **Start git through `_git._build_git_command`, never as `["git", ...]`,** so every
  call runs the binary `git --exec-path` names.
- **A save commits outside the record lock.** `_write_version` takes the lock only
  around the ref transaction and the mirror publish, because a solve's publish may be
  committing a year of hourly results.
- **A `delete()` that raises `NetworkNotFoundError` or `ProjectNotFoundError` deletes
  nothing,** not even a mirror file that git holds no ref for. The mirror itself is
  documented where it runs: `_json_mirror.py`, `_git.MirrorPublish`,
  `_git._migrate_network_file` and `GitJsonNetworkWarehouse._reconcile_a_missing_mirror`.

## The PostgreSQL warehouse

The design is `docs/specs/2026-10-07-postgresql-warehouse-design.md`.

- **Every read of a version's rows goes through `postgresql._lineage.build_live_rows_query`,**
  a record's component counts included (`VERSION_ROW_LINEAGE`). Do not write a second
  query for the live rows, or the counts and the rows can disagree.
- **An integer is stored in `integer_value` as well as `number_value`,** because a float
  rounds past 2**53.
- **The PostgreSQL warehouse stores no attachments and does not refuse them:** a save
  drops them. A network that needs them, such as a Sienna network, cannot be kept there.

## The SQL adapters

- **A SQL adapter changes a record with one statement whose WHERE clause carries the
  precondition,** never a read and then a write, and reads back only to report. In
  SQLite a SELECT inside `engine.begin()` runs outside the transaction.
- **`run_log_lines.seq` is one sequence over the whole table, never one per attempt,** so
  the `after` cursor of `GET /runs/{id}/log` runs on across a restart and a new attempt.
