# tz_ps_datawarehouse

Rules that only a change inside this package can break. `backend/CLAUDE.md` holds the
storage rules other packages can break.

## Layout

- **The root `tz_ps_datawarehouse` exports contracts, config, errors a caller can act on
  and the factories, never an adapter or a wrapper.** A backend imports its adapters
  inside each method body; that is the one late import, with no lazy attribute
  machinery. The exception is the module of its `settings_type`, which the class needs at
  import, so that module must import no driver. A test whose subject is a backend imports
  it at its full path; shipped code does not.
- **A kind of warehouse is a `WarehouseBackend` announced under the
  `tz_ps_datawarehouse.warehouses` entry point, and its class declares the `kind`.**
  `factories.py` and `config.py` name no kind and no adapter: each asks
  `backends.get_backend(storage.warehouse_kind)`. A key that only one kind reads goes in
  its backend's `settings_type`, which parses `storage.warehouse_settings` and refuses a
  key it does not declare.
- **`adapters/outbound/` has one folder for each database kind:** `git_document_store/`,
  `postgresql/` and `sqlite/`. A SQL kind keeps its Alembic revisions in its own
  `_migrations/`. A module that more than one kind imports stays in `adapters/outbound/`.
  A module in a kind folder does not repeat the kind in its name.

## Contracts and config

- **A `Threaded…` wrapper runs each call whole in one worker thread,** so the per-record
  locks, which are held per thread, still hold. Never split a call across threads where
  the work takes a lock. `_git.write_objects_from_files` is the one split: it hashes a
  version's files over a pool, and each worker only starts `git hash-object`, which takes
  no lock of ours.
- `EventLoopThread.run_until_complete` keeps asyncio's own name.
- A `TimestepsChange` keeps each series in the form it had, so a sliced parquet series
  can be shorter than the inline limit.
- `StorageConfig.warehouse_kind` sits beside `kind` rather than extending it: a git
  warehouse is still a local root, and `jobs_url` still puts the runs database under it.
- **A new version copies its parent's parquet series by name (`SeriesToCopy`), never the
  parent's directory whole,** which holds the parent's results.

## Figures

Design: `docs/specs/2026-12-07-faster-many-component-edit-design.md`.

- **Every adapter reads one `ChangedInputs`, from `build_changed_inputs`.** Two adapters
  that each read the change their own way can name different types for one change, and one
  that names fewer types than the change wrote stores a stale number.

## The JSON adapters

- **A version's parquet stays on local disk** (`StoredSeries.location: Path`). The
  object store is the wire between warehouse and solver, not where a version lives.
- **A write that keeps the parent's partitions must leave no row in them that its
  document does not name,** because `write_handover` copies every row of every partition
  file. A change of components keeps them only when `is_kept_in_place` says so: it
  renames no series held in parquet, and drops none from a partition it still names.
- **A save's partitioned `COPY` sets `partitioned_write_max_open_files`, from
  `_series_codec._calculate_open_files`.** Left at DuckDB's default of 100, a save over
  more groups than that writes a second file for a group it comes back to, and no later
  save joins the two back.
- **Do not add an `ORDER BY` to make stored parquet byte-stable:** it costs the write its
  parallel speed.
- **The record lock guards one call, never two.** `_paths.record_lock` makes one call's
  read-then-write atomic and nothing above that call. It is exclusive: do not swap in
  filelock's `ReadWriteLock`, which counts its level per instance, so a reader thread
  makes a writer thread in the same process raise `RuntimeError`.
- **The lock order: a project before its networks, and a workflow record last.** A rename
  takes both project locks sorted by path, then the old project's network locks sorted by
  path, then the alias lock, then one workflow record lock at a time. A workflow write
  takes the project lock and then its own record lock. Where two workflow record locks are
  held, a rename of one workflow to another name or a save that moves one there, they go
  sorted by path. Anything that
  nests locks takes them in this order, the PostgreSQL row locks included.

## The git adapter

- **Start git through `_git._build_git_command`, never as `["git", ...]`,** so every
  call runs the binary `git --exec-path` names.
- **A warehouse's reads go through the `GitReader` its `CachedReads` holds** (owner,
  2026-12-03; `docs/specs/2026-12-03-long-lived-git-reader-design.md`). The network
  warehouse owns it and stops it in `stop`, which `GitBackend` hands to `Warehouse.stop`
  and so to `Persistence.stop`. A helper takes the warehouse's `CachedReads` or reader,
  never one of its own, and no module keeps a registry of readers. Pass it as `reader=` to
  every `_git` read that takes one: a read without it starts a process, which is correct
  but slow.
- **`warehouse_settings.long_lived_reader` is the reader's off switch,** read only by
  `GitBackend` and passed to the network warehouse. Off, `CachedReads.reader` is None and
  every read goes through `_run_git`. Remove it once the reader has shipped cleanly.
- **A warehouse's object and ref writes go through the `GitWriter` its `CachedReads`
  holds,** passed as `writer=` like the reader; `warehouse_settings.in_process_writes` is
  its off switch (owner, 2026-12-04; `docs/specs/2026-12-04-long-lived-git-writes-design.md`).
- **A long-lived read catalog belongs to the adapter that reads through it** (owner,
  2026-12-07; `docs/specs/2026-12-07-read-catalog-design.md`). The adapter creates it on a
  read, keeps a named number of them at most, keys each by files that never change, and
  stops every one in its own `stop`.
- **A network save commits outside the record lock.** `_write_version` takes the lock only
  around the ref transaction and the mirror publish, because a solve's publish may be
  committing a year of hourly results. A workflow save commits under the record lock, where
  the text is one module.
- **A commit's document is parsed once, and a reader that finds that parse shares it**
  (`CachedReads.read_document_at_path`). A commit names one tree of one content, so nothing
  invalidates it. One save reads the version it writes onto six times, so a network of
  43,788 components paid six parses of 21 MB for one attribute each time. The read runs
  outside the cache's lock, so two readers that miss the same entry at once each parse, and
  the first to finish is the one that is held.
- **What a reader of a held document owns, and what it must not change, is
  `_git.build_unshared_document`'s docstring and `_git._SharedMapping`'s.** Read both
  before changing either: a reader owns the top level and each list in it, and a list
  inside a component body is the cache's own. `GitSettings.parsed_document_bytes` bounds
  what is held, counted in the JSON a held document was parsed from; a parsed document
  costs about three times that in memory. It bounds the commit documents and the kept
  mirror records (`MirrorRecordCache`) each on its own, so a warehouse can hold twice it.
- **A write that holds a record's payload passes it on rather than parsing the record
  again** (`StoredNetwork.parse_created_at`, `_write_document_onto_held_partitions`). The
  mirror and the non-versioned replacement path each paid a second parse of the whole
  record for a creation date and a directory name.
- **A `delete()` that raises `NetworkNotFoundError` or `ProjectNotFoundError` deletes
  nothing,** not even a mirror file that git holds no ref for. The mirror itself is
  documented where it runs: `_json_mirror.py`, `_mirrored_series.py`,
  `_git.MirrorPublish`, `_git._migrate_network_file` and
  `GitJsonNetworkWarehouse._reconcile_a_missing_mirror`.

## The PostgreSQL warehouse

The design is `docs/specs/2026-10-07-postgresql-warehouse-design.md`.

- **One Alembic environment holds the warehouse's tables and those of every store,** under
  one `alembic_version`. Every factory of any of them migrates to head
  before it answers.
- **A PostgreSQL test that saves a run's version records the run first.** The foreign key
  refuses a run the database does not hold. The contract suites call `record_run`, which
  does nothing on git and JSON; a PostgreSQL-only module calls `record_postgresql_run`.
  Both write the row with SQL, so a test keeps the run id it names.
- **Every read of a version's rows goes through `postgresql._lineage.build_rows_in_version_query`,**
  a record's component counts included (`VERSION_ROW_LINEAGE`). Do not write a second
  query for the rows in a version, or the counts and the rows can disagree.
- **An integer is stored in `integer_value` as well as `number_value`,** because a float
  rounds past 2**53.
- **Only `get_version` and a whole `NetworkModel` save read a series' numbers,** as the
  bytes `array_send` gives (`postgresql._array_series`), and never as `values`, which
  asyncpg would answer as a Python float for each number. Any other read takes
  `build_values_in_version_without_series_query` or `read_version_keys`, and the
  `answered_numbers` fixture fails a test whose statement answers either form.
- **A handover crosses through DuckDB, never through Python** (design section 8).
  `postgresql._crossings` opens one DuckDB session that holds the parquet object and the
  database, attached through DuckDB's `postgres` extension. That session writes through a
  connection of its own, so a solve's or a person's parquet goes to `staging_value` first,
  and the save's transaction moves the rows beside the version row. The save's `finally`
  deletes what a failed save left. A solve stages under its network and attempt, so a
  replay clears what a killed process left, and calls that publish one attempt hold an
  advisory lock on that key for the whole call, so they never replace or delete each other's
  rows. A person's change stages under a fresh key, and
  a killed process leaves its rows until a sweep exists. `write_handover` and
  `write_input_series` copy rows out by row id through `postgres_query`.
- **DuckDB downloads the `postgres` extension the first time a machine runs `INSTALL`,**
  into `~/.duckdb/extensions`, and a later `INSTALL` reads nothing from the network. The CI
  runners download it; the release image installs it at build time for the serving user,
  and the desktop payload carries it (`postgresql.bundled_extension`).
  The session connects with the warehouse URL less its driver (`PostgresqlAttachment`), so
  a query option only asyncpg reads would fail the attach.
- **A version takes a keyframe when its save brings `changes_since_keyframe` to
  `PostgresqlSettings.keyframe_interval` (N, 50 by default) or more,** whether or not it
  becomes current, so a run's version that lost its race gets one too. The count is the
  rows added and removed since the nearest keyframe on its ancestor list, so a read of
  any version applies at most N changes past its keyframe. The keyframe is the version's
  lineage read (`postgresql._keyframes.write_keyframe`), written in the save's
  transaction.
- **`delete_version` locks the network row,** so no save adds a child while it checks. It
  refuses, in this order, an unknown version, the last version, the current version and a
  version that either parent column names. Deleting the version row removes, through the
  foreign keys, the rows it added and the removals it made; the code then deletes the
  keyframe that is exact for it. **A version number is never given twice:** a save takes
  `network.last_version_number` plus one, so a run that stored a deleted version's id
  never reads another version through it.
- **A copy out to parquet checks that its version is still there after the copy**
  (`_validate_still_held`). `write_handover` and `write_input_series` read the row ids in
  one transaction and copy them through DuckDB after it ends, so a delete in between would
  leave a short parquet. A version deleted meanwhile raises `VersionNotFoundError`, and
  the objects are discarded.
- **One version per attempt within a network.** `(network_id, authoring_attempt_id)` is
  unique, because a replay is looked up within one network.
- **`test_concurrent_writes.py` holds a PostgreSQL write once it has run**
  (`_the_first_sql_write_held`), and its races run on git and PostgreSQL through the
  `racing` fixture. A writer there names the version it read as `expected_version_id`:
  PostgreSQL reads the current version under the network lock, so a save with no guard
  never conflicts, where git can.

## The SQL adapters

- **A SQL adapter changes a record with one statement whose WHERE clause carries the
  precondition,** never a read and then a write, and reads back only to report. In
  SQLite a SELECT inside `engine.begin()` runs outside the transaction.
- **`run_log_lines.seq` is one sequence over the whole table, never one per attempt,** so
  the `after` cursor of `GET /runs/{id}/log` runs on across a restart and a new attempt.
- **The warehouse kind chooses the run store.** `build_run_store` answers a
  `PostgresqlRunStore` in the warehouse's own database for a `POSTGRESQL` warehouse, and a
  `SqliteRunStore` under the storage root for every other kind. Both read their statements
  from `_run_statements.RunStatements` and the solver log's from
  `_run_log_statements.RunLogStatements`, and build their models in `_run_records`, so the
  two cannot answer differently. Only the time columns differ: text on SQLite, `timestamptz`
  on PostgreSQL.
- **The PostgreSQL run store stops with the persistence that built it.** In
  `build_persistence` it runs on the warehouse's engine and loop thread, and
  `Persistence.stop` ends both. `build_run_store` alone starts an engine of its own, which
  ends with the process, because the `DurableRunStore` port has no `stop`. A test that
  must close its connections builds `PostgresqlRunStore` on a loop it owns, as the
  contract suite does.
- **The warehouse kind chooses the import store as it does the run store:**
  `PostgresqlImportStore` in a `POSTGRESQL` warehouse's database, and `SqliteImportStore`
  in `jobs.sqlite` for every other kind. Both read their statements from
  `_import_statements.ImportStatements` and build their models in `_import_records`. On
  PostgreSQL its `warnings` and `problems` columns are JSON text, as on SQLite.
  The export store follows the same shape (`_export_statements`, `_export_records`), and
  both statement classes take their claim, start and guard from
  `_job_statements.JobStatements`.
- **A job's located problems go through the one codec in `_located_messages`.** The
  import store and the export store keep the same list in the same JSON text, so a
  second codec would let the two read one column two ways.
- **The warehouse kind chooses the workflow run store and the heartbeat store in the same
  way.** Both kinds read their statements from `_workflow_run_statements.WorkflowRunStatements`
  and build their models in `_workflow_run_records`; each passes in its own dialect's
  `insert`, which carries the upsert.
- **A job names its run with no foreign key, on either database,** and the contract suite
  creates a job for a run no store holds.
- **On PostgreSQL, `run_log_lines.seq` is `GENERATED BY DEFAULT`, not `ALWAYS`,** because
  the drop marker is written with the `seq` of the first line it drops. `append_log` and
  `restart_log` lock the job row `FOR UPDATE`, so two writes to one attempt run one after
  the other, and `append_log` reads the job's status under that lock; SQLite's single
  writer gives that with no lock.
