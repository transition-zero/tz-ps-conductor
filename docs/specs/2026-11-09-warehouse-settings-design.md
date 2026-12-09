# Warehouse settings: each kind owns its settings

## Intent

A package other than `tz_ps_datawarehouse` must be able to add a kind of warehouse, for
example a MySQL warehouse, with settings of its own. Today it cannot.

Discovery is already open. A package announces a backend under the
`tz_ps_datawarehouse.warehouses` entry point, and `storage.warehouse_kind` selects it by
its `kind` string. `WarehouseKind` names only the kinds that this package ships, and no
code treats it as the full list.

The settings are closed. `StorageConfig` is the one class that reads the `storage`
section of the config file. It lists each key, and its base class `Config` sets
`extra="forbid"`. A setting that only MySQL reads, such as a pool size, cannot go in the
`storage` section unless `tz_ps_datawarehouse` adds a field for it.

## Words

- **Shared settings.** The `storage` keys that the whole app reads for every kind:
  `kind`, `root_path`, `max_inline_series_length`, `duckdb_memory_limit_bytes`, and
  `warehouse_kind`. The root lock, the object store, the log file, the import staging
  folder, the solve process and DuckDB read them.
- **Kind settings.** The keys that only one kind reads. Today: `git_path` (GIT), and
  `warehouse_url`, `keyframe_interval`, `postgresql_limits`, `deleted_networks_cron`
  (POSTGRESQL). NON_VERSIONED has none.
- **Settings model.** A frozen pydantic class that a backend declares for its kind
  settings.

## Goals

- A backend declares its kind settings as a settings model, in its own package.
- The config file keeps the kind settings in one object, `storage.warehouse_settings`,
  which the selected backend's settings model reads.
- A key that the settings model does not know fails at start-up, as a typo does today.
- Kind settings for a kind other than the selected one fail at start-up, as today.
- No code outside a backend reads a kind setting.

## Non-goals

- A MySQL backend. This work makes one possible; it does not build one.
- A change to `warehouse_kind`. It stays a flat, shared key, because the desktop app,
  the deploy files and every user file write it.
- A change to the shared settings.

## Anti-goals

- A plug-in that must change `tz_ps_datawarehouse` to add a setting.
- A user file that starts with a kind setting silently ignored.

## Approaches

Three were considered. The owner chose A.

- **A. A sub-object of `storage`.** The kind settings move into
  `storage.warehouse_settings`, which belongs to the selected backend alone. A future
  shared key can never clash with a plug-in's key. Cost: current files that hold a kind
  setting stop working, so a one-time migration is needed.
- **B. Flat keys that the backend's model reads.** `StorageConfig` keeps the keys it
  knows and gives the rest to the backend's settings model. No file changes. Cost: two
  owners share one level, a later shared key can clash with a plug-in key, and plug-ins
  must prefix their keys by convention.
- **C. A top-level section for each plug-in package**, such as `"mysql": {...}`. It
  splits one warehouse's settings across two sections, and makes a plug-in kind look
  different from GIT and POSTGRESQL, which stay in `storage`. Removed.

## The config file after the change

```json
"storage": {
  "root_path": "/data",
  "warehouse_kind": "POSTGRESQL",
  "warehouse_settings": {
    "url": "postgresql+asyncpg://composer@db-host:5432/composer",
    "keyframe_interval": 50
  }
}
```

```json
"storage": {
  "root_path": "~/tz-ps-composer",
  "warehouse_kind": "GIT",
  "warehouse_settings": {"git_path": "/opt/git/bin/git"}
}
```

`warehouse_settings` is optional. When it is absent, the backend's settings model is
built with no arguments, so a kind whose settings all have defaults needs none. A
POSTGRESQL config with no `warehouse_settings` fails, because `url` is required.

The inner names drop the prefix that only told the kinds apart:

| Old key under `storage` | New key under `storage.warehouse_settings` |
| --- | --- |
| `git_path` | `git_path` |
| `warehouse_url` | `url` |
| `keyframe_interval` | `keyframe_interval` |
| `postgresql_limits` | `limits` |

## The backend contract

`WarehouseBackend` (`tz_ps_datawarehouse/backends.py`) changes:

- `storage_keys` goes. The settings model now says which keys a kind reads.
- `settings_type: type[WarehouseSettings]` is added. `WarehouseSettings` is a new base
  class in `tz_ps_datawarehouse`, frozen, with `extra="forbid"`, exported from the
  package root.
- `validate_storage` goes. Each check it made moves into the settings model as a
  pydantic validator: PostgreSQL's URL scheme and password checks move into
  `PostgresqlSettings`.
- `build_log_location(storage) -> str` is added. It replaces
  `StorageConfig.warehouse_location`: the file kinds answer the root path, and PostgreSQL
  answers its URL without the query string.
- `find_workflows_url(storage) -> str | None` is added. It replaces
  `StorageConfig.warehouse_libpq_url`. PostgreSQL answers its URL without `+asyncpg`; the
  other kinds answer `None`. `tz_ps_durable_runner.storage.build_workflows_url` calls it
  and falls back to SQLite on `None`, as today.
- Callers outside the package reach both methods through two new functions in
  `factories.py`, `build_log_location(storage)` and `find_workflows_url(storage)`, which
  ask `get_backend(storage.warehouse_kind)`, as every other factory does.

`StorageConfig` changes:

- The five kind settings go as fields.
- `warehouse_settings: WarehouseSettings` is added. A `mode="before"` model validator
  reads `warehouse_kind` (default `GIT`), gets its backend, and parses the raw
  `warehouse_settings` mapping with that backend's `settings_type`. The field must
  serialise as the concrete model, not as the empty base.
- `get_warehouse_settings(settings_type: type[T]) -> T` is added. A backend calls it to
  get its own settings, typed. It raises `TypeError` when the held settings are of
  another type, which only a bug can cause.
- `warehouse_location` and `warehouse_libpq_url` go.
- `_validate_keys_of_the_kind` and `_validate_key_is_read_by` go, because a wrong-kind
  setting is now an unknown key of the selected kind's settings model.

The settings models:

- `GitSettings(git_path: str | None = None)`.
- `NonVersionedSettings()`, with no fields.
- `PostgresqlSettings(url: str, keyframe_interval: int = 50, limits: PostgresqlLimits = ...,
  deleted_networks_cron: str = "0 0 * * * *")`, with the defaults and docstrings that the
  fields carry on `StorageConfig` today. The deleted networks job runs each hour by
  default, so an idle process writes 24 DBOS workflows a day, not 288 (owner, 2026-11-11).
  `deleted_networks_cron` is checked with `croniter.is_valid(cron, second_at_beginning=True)`,
  the check DBOS makes, so a bad value fails when the config loads and names the key.
  `croniter` is in the `postgresql` extra of `tz_ps_datawarehouse` (owner, 2026-11-11).

The two file backends no longer share one class for their settings, so
`_FileWarehouseBackend` declares no `settings_type`; each subclass declares its own.

## The old keys

Until 2027-02-11 the backend moves an old key, and the desktop app also writes the moved
file back (owner, 2026-11-11). After that date, issue #1850 removes both moves and refuses
each old key by name again. The two moves fix different readers, so both are needed:

- **The backend move** fixes every reader of the file: the desktop app, `serve` from a
  shell, a notebook and a container. `StorageConfig` moves an old key into
  `storage.warehouse_settings` when the selected kind owns it, and logs "storage.git_path
  moved to storage.warehouse_settings.git_path; the old place is read until 2027-02-11".
  A key already in its new place wins. A null old key set nothing, so it is dropped. An
  old key beside a kind that does not own it is refused, with the message "storage.<old>
  is read only when warehouse_kind is <kind>", because the new place refuses it too.
- **The desktop write-back** fixes the file itself. At each start, `saveMovedConfigFile`
  reads the config file, moves `storage.git_path` with `moveRetiredKeys`, and writes the
  file back when the move changed it. The move keeps any other key that
  `storage.warehouse_settings` already holds. An inline `TZ_PS_COMPOSER_CONFIG` document
  is moved in memory only.

Each backend declares the keys it once read under `storage`, as `retired_keys` on the
`WarehouseBackend` protocol, so `config.py` names no kind:

| Old key | New key | Owner |
|---|---|---|
| `storage.git_path` | `storage.warehouse_settings.git_path` | `GitBackend` |
| `storage.warehouse_url` | `storage.warehouse_settings.url` | `PostgresqlBackend` |
| `storage.keyframe_interval` | `storage.warehouse_settings.keyframe_interval` | `PostgresqlBackend` |
| `storage.postgresql_limits` | `storage.warehouse_settings.limits` | `PostgresqlBackend` |

Every backend must declare `retired_keys`, an empty mapping when it has none. The config
reads it from every discovered backend, so a backend without it stops every config.

The downgrade of PostgreSQL revision 0010 removes the hidden networks with its own SQL, which
names the tables of that revision, and imports nothing from the package. It deletes in the
parts the scheduled job uses, but in the one transaction Alembic gives it.

## Every reader that changes

- The composer's root (`dependencies.py`): the log line reads `build_log_location`.
  The git fallback names no settings type, because the import-linter contract in
  `backend/pyproject.toml` forbids the composer to import an adapter (owner, 2026-11-09):
  - `_is_git_fallback` asks whether the file named `warehouse_kind`, through
    `model_fields_set`, and whether the settings set anything but their defaults, through
    `warehouse_settings.model_dump(exclude_defaults=True)`. Neither names a settings type.
    A file with `"warehouse_settings": {}` or `{"git_path": null}` and no kind therefore
    still falls back (owner, 2026-11-11).
  - `_build_warehouse_storage_config` switches the kind by validating again, not by
    `model_copy`, which runs no validator and would keep GIT settings under a
    NON_VERSIONED kind:
    ```python
    StorageConfig.model_validate(
        storage.model_dump(exclude={"warehouse_settings"})
        | {"warehouse_kind": WarehouseKind.NON_VERSIONED}
    )
    ```
  - `build_capabilities` calls the same `_is_git_fallback`, so it follows.
- `tz_ps_durable_runner/storage.py`: as above.
- `GitBackend.build_warehouse` and every method of `PostgresqlBackend`.
- `scripts/docker-postgresql.sh` and `backend/scripts/serve.sh`: they write the new shape.
- `deploy/config.*.json`: unchanged, because neither holds a kind setting.
- The desktop app (`desktop/src/config-document.ts`, `settings-window/`): the owned key
  `storage.git_path` becomes `storage.warehouse_settings.git_path`. When the user turns
  version history off, the app removes `storage.warehouse_settings`, not
  `storage.git_path`. On read, it moves an old `storage.git_path` (see The old keys). Its
  tests follow.
- `README.md`, `backend/README.md`, `desktop/README.md`: every example and every sentence
  that names a moved key. `backend/CLAUDE.md` and `libs/tz_ps_datawarehouse/CLAUDE.md`:
  the same, and the "Choosing a backend" rule in `backend/CLAUDE.md` names the new
  fallback test (no `warehouse_kind`, and no warehouse setting set).
- Tests: 33 Python test files name a moved key or a removed property.
  `test_storage_config.py` and `test_warehouse_backends.py` gain the tests below.
- `ci_scripts/measure_import_time.py`.
- `GitNotInstalledError` (`tz_ps_datawarehouse/errors.py`): its message names
  `storage.git_path`, and the desktop app shows that text. It must name the new key.
- The comment above `ARG DATABASE` in `Dockerfile`, which names `warehouse_url`.

The specs under `docs/specs/` are records of past designs and do not change.

## Tests to add

- A plug-in kind, announced through the `announce` fixture, reads a setting of its own
  from `storage.warehouse_settings`.
- An unknown key in `warehouse_settings` fails, naming the key.
- `git_path` with `warehouse_kind` `NON_VERSIONED` fails.
- Each old key fails, naming its new place.
- A config with no `warehouse_settings` builds the default settings of a GIT and a
  NON_VERSIONED kind, and fails for POSTGRESQL.
- `build_workflows_url` answers SQLite for a plug-in kind whose `find_workflows_url`
  answers `None`.
- The git fallback gives a `StorageConfig` whose kind is NON_VERSIONED and whose
  settings are the NON_VERSIONED defaults.
- A file with `"warehouse_settings": {}`, no kind, and no git installed does not fall back.
- The desktop app moves an old `storage.git_path` on read, keeps the other keys of
  `storage.warehouse_settings`, and writes the new shape on the next save.

## Left to the builder

- The order of the work across commits.
- The pydantic mechanics of the `mode="before"` validator and of the serialisation of
  `warehouse_settings`.
- Where `GitSettings` and `PostgresqlSettings` live inside their adapter folders.

## Size

- Backend production code: about 10 files, a few hundred lines.
- Tests: 33 Python files, mostly a mechanical change to how a test builds a
  `StorageConfig`.
- Desktop: 4 source files and 5 test files, plus about 30 lines for the move on read.
- Docs and scripts: about 7 files.

A coding agent can do it in about two to three hours.
