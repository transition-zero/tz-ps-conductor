# PostgreSQL in the desktop app

Epic #1356, owned by @thomaschristopherking. Its first part, #1293, commits this design.
Paths and line numbers are those of `main` on 2026-11-02.

## Goal and scope

A user of the desktop app can keep their projects in a PostgreSQL server. The user sets it up from the Storage tab of the Settings window. The app makes the schema, and an operator gets the SQL that makes the role and the database. PostgreSQL stays usable on a network of real size.

The PostgreSQL warehouse already exists (epic #92, `docs/specs/2026-10-07-postgresql-warehouse-design.md`). This epic adds what a person needs to reach it:

- the driver and DuckDB's `postgres` extension in the desktop installer (#1293);
- a start-up that names what is wrong with the database;
- a Test connection, the fields and the password store in the Settings window (#1294);
- the operator's set-up document;
- the costs of #1308 that commit 3ef9c6b3 did not remove;
- the items that section 11.1 of the warehouse spec leaves to a later part;
- network rename on PostgreSQL.

Out of scope:

- a copy of the projects from a folder to PostgreSQL (decision 9 can change this);
- a PostgreSQL server that the app installs or starts;
- `keyframe_interval` and `postgresql_limits` in the window. The config file still sets them;
- #1190. `NetworkModel` has no `resolution` or `carried` field on `main` (`backend/libs/tz_ps_models/src/tz_ps_models/network.py:153-255`). The fields arrive with the Sienna issues (#991, #993), so #1190 goes to that work.

Related: #92 (the warehouse), #1234 (the Settings window), #1245 (its first part).

## Why this is not trivial

`dw/` below is `backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/`.

- **A packaged app cannot open PostgreSQL today.** The installer's Python exports `tz-ps-app` with no extra (`desktop/scripts/payload.ts:46`). `tz-ps-app` depends on `tz-ps-conductor-backend[pypsa,git]` only (`backend/libs/tz_ps_app/pyproject.toml:5-7`). So the start stops with `PostgresqlDriverNotInstalledError` (`dw/adapters/outbound/postgresql/_engine.py:57-59`).
- **DuckDB downloads its `postgres` extension on first use.** Each handover session runs `INSTALL postgres` (`dw/adapters/outbound/postgresql/_crossings.py:133-134`). The image installs it at build time (`Dockerfile:71-74`). The desktop bundle is read-only or signed, so the backend must load the extension from the bundle and never write there. No code sets `extension_directory`. The place for a DuckDB setting is `DuckdbLimits.settings`, which every connection applies (`dw/duckdb_limits.py:28-33`).
- **The backend makes the schema, but not the database.** `start_migrated_engine` runs `alembic upgrade head` under an advisory lock before it opens the pool (`dw/adapters/outbound/postgresql/_engine.py:62-70`, `:118-132`). DBOS adds a `dbos` schema in the same database (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/storage.py:8-12`). A missing database, an unknown revision or a missing privilege reaches the user as the raw driver or Alembic error. No code catches them.
- **The role needs `CREATE` on the database and on `public`.** PostgreSQL 15 and later give `CREATE` on `public` only to the database owner. `backend/README.md:112-139` says "a role that can create tables and a schema", and no document gives the SQL.
- **The window's rollback message hides the reason.** `describeRollback` names the keys only (`desktop/src/settings-window/controller.ts:456-463`). It does not read the `startup-failed` detail that `BackendStartError` carries (`desktop/src/supervisor.ts:75-83`).
- **A switch back to This computer must remove keys.** The backend refuses `warehouse_url`, `keyframe_interval` and `postgresql_limits` for every kind except `POSTGRESQL` (`dw/config.py:84-100`). The window must never write a document that the backend refuses (`docs/specs/2026-10-28-desktop-settings-design.md:36`).
- **The window knows two kinds only.** `OwnedSettings` holds `"GIT" | "NON_VERSIONED"` and no `warehouse_url` (`desktop/src/config-document.ts:49-65`). The page makes every other kind read-only (`desktop/src/settings-window/page.ts:83-87`).
- **The password must stay out of the config file.** `_validate_postgresql_url` refuses a URL with a password (`dw/config.py:151-160`). The desktop app must give `PGPASSWORD` to each launch (`desktop/src/settings.ts:131-152`). `settings.ts` and `supervisor.ts` import nothing from Electron (`desktop/CLAUDE.md`), so `main.ts` must pass in the password store.
- **Two apps on one database recover each other's solves.** Every process recovers workflows as the same DBOS executor (`backend/README.md:533-536`). The root lock holds only on one machine.
- **One URL reaches three clients.** asyncpg through SQLAlchemy, libpq in DuckDB (`dw/adapters/outbound/postgresql/_crossings.py:59-66`), and psycopg in DBOS (`dw/config.py:115-122`). A query option that one client does not read breaks another.
- **An edit still loads and saves the whole network.** The edit routes do a full load and a whole-model save (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py:1525`, `:1540`). The `update` content has no component change (`dw/warehouse.py:138`). This is culprit 6 of #1308.
- **Smaller costs from #1308 remain.** `list_versions` selects every column of `version` (`dw/adapters/outbound/postgresql/network_warehouse.py:590`), and that includes `timesteps` (`dw/adapters/outbound/postgresql/_schema.py:103`). The delete dialog sends one referrers request for each row (`frontend/src/features/components/delete/plan.ts:2`, `backend/libs/tz_ps_http/src/tz_ps_http/routes.py:1660-1672`).
- **A storage timeout answers 500.** `_PROBLEM_BY_ERROR` has no entry for `StorageTimeoutError` (`backend/libs/tz_ps_http/src/tz_ps_http/app.py:496-537`). Nothing converts the pool's `sqlalchemy.exc.TimeoutError`. Only `EventLoopThread` converts a timeout of the async form (`dw/adapters/outbound/event_loop_thread.py:73-75`).
- **Rename answers 501 on PostgreSQL.** `rename` raises `NetworkRenameNotSupportedError` (`dw/adapters/outbound/postgresql/network_warehouse.py:603-608`). The frontend menu still offers it. `backend/tests/postgresql_expected_failures.txt:5-13` lists the scenarios, against #1134, which is closed.

## Decisions

### 1. Where the Test connection runs: **Decided**

- **Option A: a `tz-ps-conductor check-database` command** in `tz_ps_app`, beside `serve` and `seed` (`backend/libs/tz_ps_app/src/tz_ps_app/__main__.py:50-67`). The main process runs it with the bundled Python and `PGPASSWORD`. It prints one JSON line for each check. It uses the same driver, Alembic revisions and DuckDB as the backend. Each press of the button starts Python once. The settings spec refused a `check-config` command for each Save (`docs/specs/2026-10-28-desktop-settings-design.md:268`). This command runs only on a press of the button.
- **Option B: an HTTP endpoint on the running backend.** That backend runs with the old settings. On a server, the endpoint lets a caller make the server connect to any host.
- **Option C: a Node PostgreSQL client in the main process.** It is a new runtime dependency, which `desktop/CLAUDE.md` puts behind your approval. It cannot read the Alembic revisions or test DuckDB.

**Recommendation:** A. It tests with the code that the backend then runs.

**Decided:** A, a `tz-ps-conductor check-database` command, by @thomaschristopherking ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1356#issuecomment-6575908574)).

### 2. Where the password is kept: **Decided**

- **Option A: Electron `safeStorage`,** in a file in `userData`, keyed by host, port, database and user. The key lets a rollback find the old password. The OS keychain encrypts it on macOS and Windows. On Linux with no keyring, it is not encrypted, and the window must say so. No code uses `safeStorage` yet.
- **Option B: the user's pgpass file** (`~/.pgpass`, or `%APPDATA%\postgresql\pgpass.conf` on Windows). The CLI and `make serve` read the same file. The app writes a file that the user owns and can edit. The file is not encrypted on any OS.

**Recommendation:** A. The password is encrypted on two of three OSs.

**Decided:** A, Electron `safeStorage`, keyed by host, port, database and user, by @thomaschristopherking ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1356#issuecomment-6575908574)).

### 3. When the window offers Create database: **Decided**

- **Option A: only when the role has `CREATEDB`.** The button runs `CREATE DATABASE` as the user, then runs the test again.
- **Option B: never.** The window shows the SQL for an administrator.

**Recommendation:** A. A person with a local server and a superuser role needs no second tool.

**Decided:** A, only when the role has `CREATEDB`, by @thomaschristopherking ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1356#issuecomment-6575908574)).

### 4. How DuckDB finds the bundled `postgres` extension: **Decided**

- **Option A: a folder under `sys.prefix`** that the installer fills. When the folder exists, the backend sets DuckDB's `extension_directory` to it and runs `LOAD` with no `INSTALL`. No config key is added.
- **Option B: a new key, `storage.duckdb_extension_directory`,** that the desktop app adds to its config overlay. A server operator can also set it. `backend/CLAUDE.md` forbids an environment variable that overrides a config key, so an environment variable is not an option.

**Recommendation:** A. Only the bundle has such a folder, and a key adds a setting that nobody else needs.

**Decided:** A, a folder under `sys.prefix`, by @thomaschristopherking ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1356#issuecomment-6575908574)).

### 5. What a switch back to This computer does with the PostgreSQL keys: **Decided**

- **Option A: remove them.** The window removes `warehouse_url`, `keyframe_interval` and `postgresql_limits`, and the stored password stays. A later switch to PostgreSQL fills the fields from the stored password's key, but the two limits are lost.
- **Option B: the backend accepts them for any kind and ignores them.** This changes the rule in `dw/config.py:84-100`. A key that the backend ignores can mislead a person who reads the file.

**Recommendation:** A. #1294 says "the window keeps them". The current backend rule does not permit that.

**Decided:** A, the window removes them, by @thomaschristopherking ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1356#issuecomment-6575908574)).

### 6. Two apps on one database: **Decided**

- **Option A: a session advisory lock for each database.** The backend takes it at start, and a second process stops with the root lock's exit code 4, so the window shows "Another Conductor is using that database". About 80 lines.
- **Option B: a document rule only.** Two apps then recover each other's solves (`backend/README.md:533-536`).

**Recommendation:** A. Two people who share one server will otherwise lose solves.

**Decided:** A, a session advisory lock for each database, by @thomaschristopherking ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1356#issuecomment-6575908574)).

### 7. TLS: **Decided**

- **Option A: a "Require TLS" checkbox** that sets `PGSSLMODE=require` for each launch. libpq, asyncpg and psycopg all read `PGSSLMODE`. This is not checked yet for asyncpg; sub-issue 6 checks it.
- **Option B: full fields** for `sslmode`, the CA file and the client certificate and key.
- **Option C: none in the window.** The config file and the environment set it.

**Recommendation:** A. A managed server needs `require`. Certificate files are rare on a desktop.

**Decided:** A, a "Require TLS" checkbox, by @thomaschristopherking ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1356#issuecomment-6575908574)).

### 8. The HTTP answer to a storage timeout: **Decided**

- **Option A: 503, with problem type `storage-timeout` and a `Retry-After` header.** It matches `storage-unavailable` (`backend/libs/tz_ps_http/src/tz_ps_http/app.py:533`).
- **Option B: 504.** A 504 normally means a gateway in front of the server timed out.

**Recommendation:** A. A new problem type is a contract change in `contracts/`.

**Decided:** A, 503 with problem type `storage-timeout` and `Retry-After`, by @thomaschristopherking ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1356#issuecomment-6575908574)).

### 9. A copy of the projects from a folder to PostgreSQL: **Decided**

- **Option A: out of this epic.** The window says "Your existing projects stay on this computer."
- **Option B: a copy of each network's current version.** A command builds two `Persistence` objects (`dw/factories.py:21`) and copies through the ports. It needs about 200 lines of Python and 100 lines of tests, plus about 100 lines of TypeScript for a button. The history and the runs do not move.
- **Option C: a copy with full history.** It replays each version and copies the runs, because `authoring_run_id` is a foreign key to `runs`. It needs about 800 to 1200 lines.

**Recommendation:** A. Add B as a sub-issue if users must move existing work.

**Decided:** A, out of this epic, by @thomaschristopherking ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1356#issuecomment-6575908574)).

### 10. Network rename on PostgreSQL: **Decided**

- **Option A: build rename** in the PostgreSQL warehouse, and empty the rename part of `backend/tests/postgresql_expected_failures.txt`. About 200 lines.
- **Option B: a `network_rename` capability.** The frontend hides Rename when the capability is not available. About 80 lines, plus a contract change.

**Recommendation:** A. A capability names what a user can do, and PostgreSQL has no reason to refuse a rename.

**Decided:** A, build rename, by @thomaschristopherking ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1356#issuecomment-6575908574)).

## Changes by package

- `backend/libs/tz_ps_app`: a `postgresql` extra; a `check-database` command with a `check-config` mode.
- `backend/libs/tz_ps_datawarehouse`: DuckDB loads the bundled extension; typed errors for a missing database, an unknown revision and a missing privilege; an advisory lock for each database; the pool timeout becomes `StorageTimeoutError`; `list_versions` without `timesteps`; a component change as `update` content on all three backends; rename on PostgreSQL.
- `backend/libs/tz_ps_http` and `contracts/`: `StorageTimeoutError` answers 503; one referrers request for many components; the edit routes send a component change.
- `backend/README.md`: the operator's set-up SQL, TLS, and the fix to `:194-195`, which says PostgreSQL logs only the first version.
- `desktop/scripts/payload.ts`: the `postgresql` extra, the extension folder, and a check with no network.
- `desktop/src`: the `POSTGRESQL` kind and `warehouse_url` in `config-document.ts`, validated by `check-config`; the password store and `PGPASSWORD` in `settings.ts`; the rollback message with the reason; the Storage tab's choice, fields, Test connection and Create database.
- `frontend/src`: the delete dialog sends one referrers request.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A packaged app with a PostgreSQL config starts and lists the projects, on each OS | an `app.spec.ts` journey on the packaged app, against the runner's own PostgreSQL on Linux and Windows; macOS, whose CI builds the app but does not open it, by hand |
| DuckDB loads `postgres` with the network off | the payload check in `payload.ts`, against an unreachable extension repository |
| A missing database, an unknown revision and a missing privilege each stop the start with a named message | `tz_ps_app` start-up tests against the `tz_ps_testing` PostgreSQL server |
| A second process on the same database stops with exit code 4 | a start-up test with two processes |
| Each row of the two check tables in #1294 gives its message | `check-database` tests against the test server, one for each row |
| The window writes no document that the backend refuses | `check-config` tests against `StorageConfig`; controller tests in the `node` project |
| The password is in no config file and no log line | `settings.ts` tests; a log scan in `app.spec.ts` |
| A user moves from This computer to an empty database from the window alone, then makes a project | an `app.spec.ts` journey on the real backend |
| A refused start rolls back and shows the reason | an `app.spec.ts` journey on the fake backend |
| A storage timeout answers 503 with `Retry-After` | an HTTP test with a stalled warehouse |
| An edit of one component writes one change and does not load the series | the contract suite on all three backends; `test_warehouse_memory.py` |
| Rename works on PostgreSQL | the scenarios in `postgresql_expected_failures.txt:5-13` pass and leave the file |

## Sub-issues

1. #1293
2. #1357
3. #1358
4. #1359
5. #1360
6. #1361
7. #1362
8. #1294
9. #1363
10. #1364
11. #1365
12. #1308
13. #1366
