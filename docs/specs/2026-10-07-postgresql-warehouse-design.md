# The suggested approach: a PostgreSQL warehouse with input lineage

## 1. Goal

A third warehouse backend beside the git and JSON backends. It stores in one PostgreSQL database:

- the projects;
- the networks of each project;
- every version of each network;
- for each version, the network's components and the value of each attribute of each component, including the values the solver produced.

A series is one list of numbers, one number for each timestep of the network. An input series is one a person supplies, such as the hourly demand of a load. An output series is one a solve produces, such as the hourly power of a generator.

Every write is one transaction. SQL can search across networks and across versions. The warehouse ports gain an async form and keep their sync form as a wrapper of it, so the HTTP API, the Python API in `tz_ps_composer` and the OpenAPI contract do not change.

## 2. Decisions

| Decision | Settled as |
|---|---|
| Engine | PostgreSQL only. |
| ACID | A version's metadata, its inputs and its outputs commit or roll back together. |
| CRUD | PostgreSQL only. DuckDB has no part in create, read, update, delete or list. |
| Handovers | Unchanged. See section 3 for what a handover is. |
| History | The backend keeps every version, with its parent, and both parents for a merge. |
| Version key | A network id and a version number that counts up within the network. No uuid. |
| What a save writes | Only the values that changed. An unchanged value writes nothing. |
| Inputs and outputs | One table. An output is a parameter like any other, marked `is_output`. |
| Snapshots | One mechanism for reads. A snapshot lists the live rows of one version. Each network has one current snapshot, updated in place, and keyframes, which are immutable copies of it taken every N changes. |
| Merge | Computed in the application layer, outside any transaction; the warehouse records the two parents. Needed for CFE and workflows, so it is a later part. |
| Search | Across networks and across versions, for the searches tz-core serves today. |
| Series rows | Arrays in PostgreSQL. Parquet in the object store through pg_lake is recorded in section 11 as a possible later move. |
| Archive | By last access, not by age. |
| Driver | asyncpg, through SQLAlchemy's async engine. The warehouse ports gain an async form; the sync form stays, as a wrapper. |
| Run store | Moves to the same PostgreSQL database, in one Alembic environment with the warehouse. The git and JSON warehouses keep their SQLite run store. |
| CI | An embedded PostgreSQL package on every runner, Linux and Windows alike. |

## 3. Terminology

**Handover.** How two decoupled components exchange a network without a shared Python object. The two components are the warehouse (`tz_ps_datawarehouse`) and the solver (`tz_ps_runner` with `tz_ps_solver_pypsa`). Neither imports the other. A handover is two objects in the object store, under one key prefix: `topology.json`, the network document with every series taken out, and `series.parquet`, one long table with one row for each number. There are three handovers in the system:

| Handover | Written by | Read by | Port call |
|---|---|---|---|
| The input of a solve | the warehouse | the solver | `NetworkWarehouse.write_handover` |
| The output of a solve | the solver | the warehouse | `NetworkWarehouse.update` with a `SolveResult` |
| A person's series write | `tz_ps_composer.series_patch` | the warehouse | `NetworkWarehouse.update` with a `SeriesChange` |

The modules on both sides read and write the parquet with DuckDB, because DuckDB reads and writes parquet well and keeps the numbers out of Python. That stays. For this backend, the same DuckDB session also reads and writes the PostgreSQL tables directly, through DuckDB's `postgres` extension. So a handover goes from parquet to PostgreSQL, or back, with no Python object for any number. Section 8 gives the detail.

**Version.** One saved state of a network. A person's save, a run's save and a merge each create one. A version is identified by its network and a version number, an integer that counts up from 1 within the network. The contract's `VersionId` is that number as text, so a URL shows `7` and not a uuid. A version names its parent. A branch starts when a save names an older parent. A merge version names two parents: the target branch it lands on, and the source branch it brings in. So the versions of a network form a graph that branches and joins and never loops.

**Ancestor list.** One array column on the version row, `ancestors int[]`. It holds the version's own number, then its parent's, then the grandparent's, to version 1 of the network. For example, version 7 saved on version 5, which was saved on version 2, which was the first version: `{7, 5, 2, 1}`. Every ancestor is in the same network, so the numbers need no network id beside them. The code writes the list once, when it creates the version, by putting the new number in front of the parent's list. A merge version's list is its target parent's list with the new number in front; section 6.6 says why the source's list does not join it. A parent never changes, so the list never changes. One entry is 4 bytes. A version with 500 ancestors holds 2 KB. One column rather than one row for each pair, because a read of the version gets the whole list at once, and a GIN index on the column answers "which versions have X in their list".

**Component row.** One row that says "this component exists", with the version that added it: the network, the component type, the name.

**Value row.** One row that holds the value of one attribute of one component. The row names the component and the attribute, and then holds the value. An attribute's value is one of four kinds, and the row has a column for each kind:

| Kind | What the value is | Column that holds it | Example |
|---|---|---|---|
| scalar | one number, one text or one boolean | `number_value`, `text_value` or `boolean_value` | `gas.p_nom` = 500 |
| constant | one number that applies to every timestep | `number_value` | `gas.marginal_cost` = 30 |
| curve | pairs of x and y that make a piecewise line | `curve_x` and `values`, two arrays of the same length | `gas.efficiency`: x `{0, 0.5, 1}`, y `{0.3, 0.4, 0.45}` |
| series | one number for each timestep | `values`, an array as long as the timesteps | `city.p_set`: 8,760 numbers |

`value_kind` says which columns are filled. A change to a value is a new row. The old row stays, for the versions that still hold it.

An output is a value row like any other, with `is_output` true. The framework registry says which attributes are outputs. Inputs and outputs follow the same lineage rules, which the next two entries define. What differs is who writes them: a solve adds its outputs and removes the parent's; an edit removes the parent's outputs, because the model clears results on every edit; and an unedited copy of a solved version keeps them, which the contract requires, and writes nothing for them.

**Removal row.** One row that says "version X removed row R". It is a row and not a column on R, because of branches. Take the example of section 5: version 3 and version 4 both branch from version 2, and both remove `city`. One `removed_in` column on the `city` row can hold version 3 or version 4, not both. Two removal rows hold both: `(city, removed in 3)` and `(city, removed in 4)`.

**Snapshot.** The full list of the row ids live in one version of a network: one row for each live component row and one for each live value row, keyed by a snapshot id. A snapshot is exact for one version, which it names. There are two kinds, and one read mechanism serves both.

**Current snapshot.** One for each network, exact for the network's current version. Every save that makes a version current updates it in place, in the same transaction, so it cannot drift: two row changes for each value the save changed. A read of the current version takes its rows and runs no lineage query. It is the denormalised copy that keeps the latest version ready.

**Keyframe.** An immutable snapshot. An optimisation: it changes no answer. Without it, a read of an old version visits every row an ancestor added, including rows a later ancestor replaced, so a long history makes such reads slow. The code writes a keyframe every N changes by copying the current snapshot. A read of any version other than the current one starts from the nearest keyframe on its ancestor list and applies only the changes since. Nothing updates a keyframe; the code and its tests hold that rule, because the schema cannot.

**asyncpg.** The PostgreSQL driver for Python that this backend uses: the library that opens a connection to a PostgreSQL server, sends it SQL, and receives the rows. SQLAlchemy, which the run store already uses, does not talk to a database itself; it hands each statement to a driver for that engine. Python ships a driver for SQLite in its standard library, `sqlite3`, which is why the run store needed no extra package. Python ships no driver for PostgreSQL, so this backend adds one. asyncpg is the fastest of the PostgreSQL drivers, and it is async only, so the warehouse ports gain an async form, and the sync form that the contract suites and the Python API call is a wrapper that runs the coroutine. psycopg 3 also has an async mode under SQLAlchemy; asyncpg is chosen for speed. The database URL names the driver after the plus sign: `postgresql+asyncpg://host/warehouse`. DuckDB does not use it; DuckDB's `postgres` extension carries its own connection, which is why section 8 has a staging table.

## 4. The schema

```mermaid
erDiagram
    PROJECT ||--o{ NETWORK : "files"
    PROJECT ||..o{ PROJECT_ALIAS : "old names of"
    NETWORK ||--o{ VERSION : "has"
    NETWORK |o--o| VERSION : "current version"
    VERSION |o--o{ VERSION : "parent of"
    VERSION |o--o{ VERSION : "merge parent of"
    VERSION ||--o{ COMPONENT : "added"
    COMPONENT ||--o{ COMPONENT_REMOVAL : "removed by"
    VERSION ||--o{ COMPONENT_REMOVAL : "removed"
    VERSION ||--o{ VALUE : "added"
    VALUE ||--o{ VALUE_REMOVAL : "removed by"
    VERSION ||--o{ VALUE_REMOVAL : "removed"
    NETWORK ||--o{ SNAPSHOT : "has"
    NETWORK |o--o| SNAPSHOT : "current snapshot"
    VERSION }o--|| SNAPSHOT : "nearest keyframe"
    SNAPSHOT ||--o{ SNAPSHOT_COMPONENT : "lists live"
    SNAPSHOT ||--o{ SNAPSHOT_VALUE : "lists live"

    PROJECT {
        bigint project_id PK
        text name UK "empty string is the unassigned project"
        text description
        timestamptz created_at
        timestamptz updated_at
    }
    PROJECT_ALIAS {
        text old_name PK
        timestamptz renamed_at PK
        text new_name
    }
    NETWORK {
        bigint network_id PK
        bigint project_id FK
        text name "unique within the project"
        timestamptz created_at
        int current_version_number
        bigint current_snapshot_id FK
    }
    VERSION {
        bigint network_id PK, FK
        int version_number PK "counts up from 1 within the network"
        int parent_version_number FK
        int merge_parent_version_number FK "the source of a merge, else null"
        int[] ancestors "self first, root last"
        bigint keyframe_snapshot_id FK "nearest keyframe on the ancestor list, self included"
        int changes_since_keyframe
        bytea bus_set_hash "sha256 of the sorted Bus names"
        text title
        text description
        timestamptz created_at
        timestamptz last_accessed_at "set by a content read, at most once a day"
        text authoring_run_id "null for a person's save"
        text authoring_attempt_id UK
        text status
        text framework_name
        text network_description
        jsonb metadata
        text[] timesteps
    }
    COMPONENT {
        bigint row_id PK
        bigint network_id FK
        text component_type
        text name
        int added_in FK "version number"
    }
    COMPONENT_REMOVAL {
        bigint row_id PK, FK
        int removed_in PK, FK "version number"
        bigint network_id FK
    }
    VALUE {
        bigint row_id PK
        bigint network_id FK
        text component_type
        text component_name
        text attribute
        boolean is_output "from the framework registry"
        text value_kind "scalar, constant, curve or series"
        float8 number_value
        text text_value
        boolean boolean_value
        float8[] curve_x
        float8[] values "one number for each timestep"
        float8 total "series only"
        float8 minimum "series only"
        float8 maximum "series only"
        int added_in FK "version number"
    }
    VALUE_REMOVAL {
        bigint row_id PK, FK
        int removed_in PK, FK "version number"
        bigint network_id FK
    }
    SNAPSHOT {
        bigint snapshot_id PK
        bigint network_id FK
        int version_number "the version it is exact for"
    }
    SNAPSHOT_COMPONENT {
        bigint snapshot_id PK, FK
        bigint row_id PK, FK
    }
    SNAPSHOT_VALUE {
        bigint snapshot_id PK, FK
        bigint row_id PK, FK
    }
```

### 4.1 Projects, networks and versions

```sql
CREATE TABLE project (
  project_id   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name         text NOT NULL UNIQUE,      -- '' is the reserved unassigned project
  description  text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL,
  updated_at   timestamptz NOT NULL
);

CREATE TABLE project_alias (
  old_name    text NOT NULL,
  new_name    text NOT NULL,
  renamed_at  timestamptz NOT NULL,
  PRIMARY KEY (old_name, renamed_at)
);

CREATE TABLE network (
  network_id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id              bigint NOT NULL REFERENCES project,
  name                    text NOT NULL,
  created_at              timestamptz NOT NULL,
  current_version_number  int,
  current_snapshot_id     bigint,                 -- section 4.3
  UNIQUE (project_id, name)
);

CREATE TABLE version (
  network_id                   bigint NOT NULL REFERENCES network ON DELETE CASCADE,
  version_number               int NOT NULL,
  parent_version_number        int,
  merge_parent_version_number  int,
  ancestors                    int[] NOT NULL,
  keyframe_snapshot_id         bigint NOT NULL,    -- section 4.3
  changes_since_keyframe       int NOT NULL,
  bus_set_hash                 bytea NOT NULL,
  title                        text NOT NULL,
  description                  text NOT NULL DEFAULT '',
  created_at                   timestamptz NOT NULL,
  last_accessed_at             timestamptz NOT NULL,
  authoring_run_id             text,
  authoring_attempt_id         text UNIQUE,
  status                       text NOT NULL,
  framework_name               text NOT NULL,
  network_description          text NOT NULL,
  metadata                     jsonb NOT NULL,
  timesteps                    text[] NOT NULL,
  PRIMARY KEY (network_id, version_number),
  FOREIGN KEY (network_id, parent_version_number) REFERENCES version ON DELETE RESTRICT,
  FOREIGN KEY (network_id, merge_parent_version_number) REFERENCES version ON DELETE RESTRICT
);
CREATE INDEX ON version USING gin (ancestors);
```

### 4.2 Components and values, with lineage

```sql
CREATE TABLE component (
  row_id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  network_id      bigint NOT NULL,
  component_type  text NOT NULL,
  name            text NOT NULL,
  added_in        int NOT NULL,
  FOREIGN KEY (network_id, added_in) REFERENCES version ON DELETE CASCADE
);
CREATE INDEX ON component (network_id, added_in);
CREATE INDEX ON component (network_id, component_type, name);

CREATE TABLE component_removal (
  row_id      bigint NOT NULL REFERENCES component ON DELETE CASCADE,
  network_id  bigint NOT NULL,
  removed_in  int NOT NULL,
  PRIMARY KEY (row_id, removed_in),
  FOREIGN KEY (network_id, removed_in) REFERENCES version ON DELETE CASCADE
);

CREATE TABLE value (
  row_id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  network_id      bigint NOT NULL,
  component_type  text NOT NULL,
  component_name  text NOT NULL,
  attribute       text NOT NULL,
  is_output       boolean NOT NULL,           -- from the framework registry
  value_kind      text NOT NULL,              -- scalar, constant, curve, series
  number_value    float8,
  text_value      text,
  boolean_value   boolean,
  curve_x         float8[],
  values          float8[],
  total           float8,                     -- series only, computed in the INSERT
  minimum         float8,
  maximum         float8,
  added_in        int NOT NULL,
  FOREIGN KEY (network_id, added_in) REFERENCES version ON DELETE CASCADE
);
CREATE INDEX ON value (network_id, added_in);
CREATE INDEX ON value (network_id, component_type, component_name, attribute);
CREATE INDEX ON value (attribute, number_value);   -- "p_nom above 500", any network, any version
CREATE INDEX ON value (attribute, maximum);        -- "a load peak above 10 GW"

CREATE TABLE value_removal (
  row_id      bigint NOT NULL REFERENCES value ON DELETE CASCADE,
  network_id  bigint NOT NULL,
  removed_in  int NOT NULL,
  PRIMARY KEY (row_id, removed_in),
  FOREIGN KEY (network_id, removed_in) REFERENCES version ON DELETE CASCADE
);
```

A value row holds one attribute, so a change to `p_nom` writes one row and not the component's whole body. Every series is a value row, short or long. The 512-value limit, `max_inline_series_length`, exists for JSON files, and this backend does not apply it. An output row is the same shape with `is_output` true, so the indexes serve a search on an output scalar such as `p_nom_opt` the same way they serve an input.

A removal row carries `network_id` only so that its foreign key can name the version that removed the row; the version's key is the network and the number together.

### 4.3 Snapshots

```sql
CREATE TABLE snapshot (
  snapshot_id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  network_id      bigint NOT NULL REFERENCES network ON DELETE CASCADE,
  version_number  int NOT NULL,               -- the version this snapshot is exact for
  UNIQUE (snapshot_id, network_id)
);

ALTER TABLE network ADD FOREIGN KEY (current_snapshot_id, network_id)
  REFERENCES snapshot (snapshot_id, network_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE version ADD FOREIGN KEY (keyframe_snapshot_id, network_id)
  REFERENCES snapshot (snapshot_id, network_id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE snapshot_component (
  snapshot_id  bigint NOT NULL REFERENCES snapshot ON DELETE CASCADE,
  row_id       bigint NOT NULL REFERENCES component ON DELETE CASCADE,
  PRIMARY KEY (snapshot_id, row_id)
);

CREATE TABLE snapshot_value (
  snapshot_id  bigint NOT NULL REFERENCES snapshot ON DELETE CASCADE,
  row_id       bigint NOT NULL REFERENCES value ON DELETE CASCADE,
  PRIMARY KEY (snapshot_id, row_id)
);
```

Two kinds of snapshot share these tables:

- **The current snapshot**, the one `network.current_snapshot_id` names. A save that makes a version current updates its rows in place and sets its `version_number` to the new number. It is the only snapshot that is ever updated.
- **A keyframe**, which `version.keyframe_snapshot_id` names: the nearest keyframe on the version's ancestor list, the version's own if it has one. A keyframe is written by copying the current snapshot's rows under a new snapshot id, and never changes after that.

`network` and `version` each point at a snapshot, and `snapshot` points at `network`, so the two pointers get their foreign keys after `snapshot` exists. Each key pairs the snapshot with the network, so a pointer cannot name a missing snapshot or a snapshot of another network. PostgreSQL checks both at commit, because a network delete, and `delete_version` of a version that owns a keyframe, remove a snapshot and the row that points at it in one transaction.

`snapshot.version_number` has no foreign key to `version`, because the current snapshot's number moves with every save. The immutability of a keyframe is a rule of the code, pinned by the tests of section 13, and not a constraint the schema can state.

The first version of a network creates both: the current snapshot, and a keyframe copied from it. A later version gets a keyframe when `changes_since_keyframe` plus the changes of its own save pass N. N is a config value, 50 by default, and section 13 has the test that tunes it. Removals of outputs count as changes, so a run of solves reaches a keyframe as a run of edits does. A snapshot of 10,000 components with 20 attributes each is about 210,000 small rows.

A snapshot lists row ids and not a flag on the value rows, because an `UPDATE` of a value row makes a new copy of a row that can carry a 70 KB array, and a flag would flip on every save.

## 5. Reading a version

A worked example first. One network, four versions. Version 4 branches off version 2.

```
1 (person: creates generator gas at 100 MW, and load city)
└── 2 (solve)
    ├── 3 (person: sets gas to 200 MW)
    └── 4 (person: removes city)
```

The `p_nom` value rows of `gas`, the component row of `city`, and the output row `gas.p` after the four saves:

| Row | What it is | Added in | Removal rows |
|---|---|---|---|
| A | `gas.p_nom` = 100 | 1 | (A, removed in 3) |
| B | component `city` | 1 | (B, removed in 4) |
| C | `gas.p_nom` = 200 | 3 | none |
| D | `gas.p`, an output series | 2 | (D, removed in 3), (D, removed in 4) |

Version 2, the solve, wrote no input row; it wrote its output rows, such as D. Versions 3 and 4 are edits, so each removed D. Version 3's ancestor list is `{3, 2, 1}`. A read of version 3 asks two questions of each row: was it added in 3, 2 or 1, and was it removed in 3, 2 or 1? Row A: added in 1, removed in 3, so hidden. Row B: added in 1, its removal is in 4, which is not an ancestor of 3, so shown. Row C: added in 3, shown. Row D: added in 2, removed in 3, hidden. Version 3 holds `gas` at 200 MW and `city`, and no results. The same two questions give version 4 `gas` at 100 MW, no `city` and no results, and version 2 `gas` at 100 MW, `city` and the results.

A real read does not start from the root. It starts from a snapshot and applies a segment of changes. One small query picks them:

| Version read | Snapshot | Segment |
|---|---|---|
| The current version | The current snapshot | Empty |
| Any other version `V` | `V`'s keyframe | Every ancestor of `V` that is not an ancestor of the keyframe's version |

```sql
SELECT CASE WHEN v.version_number = n.current_version_number
            THEN n.current_snapshot_id ELSE v.keyframe_snapshot_id END AS snapshot_id,
       CASE WHEN v.version_number = n.current_version_number
            THEN ARRAY[]::int[]
            ELSE ARRAY(SELECT a FROM unnest(v.ancestors) a WHERE a <> ALL(kv.ancestors)) END AS segment
FROM version v
JOIN network n   ON n.network_id = v.network_id
JOIN snapshot k  ON k.snapshot_id = v.keyframe_snapshot_id
JOIN version kv  ON kv.network_id = v.network_id AND kv.version_number = k.version_number
WHERE v.network_id = :network AND v.version_number = :v;
```

One query then reads the rows, whichever kind of snapshot it was given. It takes the snapshot's rows, adds the rows added on the segment, and drops the rows removed on the segment:

```sql
SELECT x.*
FROM value x
WHERE x.network_id = :network
  AND (x.row_id IN (SELECT row_id FROM snapshot_value s WHERE s.snapshot_id = :snapshot_id)
       OR x.added_in = ANY(:segment))
  AND NOT EXISTS (
    SELECT 1 FROM value_removal r
    WHERE r.row_id = x.row_id AND r.removed_in = ANY(:segment)
  );
```

The same query, on `component` and `snapshot_component`, gives the live components. For the current version the segment is empty, so the two conditions on it match nothing, and the rows visited are the live rows and nothing else. For any other version the rows visited are the keyframe's live rows plus at most N changes. Nothing walks up the history: the segment is a constant array, and PostgreSQL tests `= ANY` against a hash set. `is_output` plays no part in the read; a caller that wants inputs only adds `AND NOT x.is_output`.

`get_version` reads the components and values this way and rebuilds the document that `NetworkModel` parses. That rebuild must produce the same document the model serialises, and the contract suite's save-then-load tests hold it to that. `get_record`, `list_versions` and `list_records` read `version` and `network` only.

`get_version` and `write_handover` also set `last_accessed_at` to the current time when the stored value is more than a day old. That is at most one small `UPDATE` a day for each version that is read, and it is what the archive policy of section 10 reads. A metadata read is not an access.

## 6. Writing

### 6.1 A person's save (`add`, or `update` with a `NetworkModel`)

1. Lock the network row with `SELECT ... FOR UPDATE`, so two saves on one network take their version numbers in turn. The same statement reads `current_version_number`.
2. Read the parent version's live components and values, as in section 5.
3. Diff the submitted model against them, value by value. `_diffing.py` diffs components today; the value-level diff is new code.
4. Insert the version row: `version_number` = the network's highest plus one, `ancestors` = the new number in front of the parent's list, `keyframe_snapshot_id` and `changes_since_keyframe` carried from the parent plus the count of changes the diff found, `bus_set_hash` recomputed when a `Bus` changed, `last_accessed_at` = `created_at`. It goes in before the rows of steps 5 and 6, because their foreign keys on `added_in` and `removed_in` name it.
5. For each added or changed value, insert one value row with `added_in` = the new version number. For each added component, one component row.
6. For each removed or changed value, insert one removal row. For each removed component, one component removal row and one removal row for each of its values.
7. Run the guard: `UPDATE network SET current_version_number = :new WHERE network_id = :id AND current_version_number = :expected`. `:expected` is the version number that `expected_version_id` names, when the caller gives one. An id that is not the exact text of a version number, such as `01` or `v1`, names no version, so `:expected` is 0, which no version holds, and the guard raises `VersionConflictError`. When the caller gives none, `:expected` is the current version that step 1 read under the lock, so the guard passes. Zero rows raises `VersionConflictError`, and the rollback removes everything above.
8. Bring the current snapshot in step, and set its `version_number` to the new number. In the common case the parent was the current version: delete the removed row ids and insert the added ones. When the parent was an older version, so that this save made a branch current, replace the snapshot's rows with the section 5 read of the new version.
9. If the count passed N, insert a `snapshot` row for the new version, copy the current snapshot's rows into it, and set the version row's `keyframe_snapshot_id` to it and `changes_since_keyframe` to zero.

`add` takes none of steps 1, 2, 3 and 7. It inserts the network row with `current_version_number` = 1, so a committed network always has a current version, and the guard never compares against `NULL`. `UNIQUE (project_id, name)` refuses a second network of the same name, and the save raises `NetworkAlreadyExistsError`. Steps 4 to 6 then write version 1 with every value added, and version 1 gets both snapshots, as section 4.3 says.

Outputs need no special step. The model clears its results on every edit, so a submitted model after an edit holds no outputs, and step 6 writes one removal row for each of the parent's live output rows. An unedited copy of a solved version still holds the parent's outputs, so the diff finds them unchanged and writes nothing for them. A model that brings its own outputs, such as an imported solved network, adds them in step 5 like any other value.

A save that changes one attribute of one component of an unsolved network writes one value row, one removal row and one version row, and one delete and one insert in the current snapshot.

### 6.2 A run's save (`update` with a `SolveResult`)

1. Lock the network row, as in 6.1.
2. Insert the version row. `keyframe_snapshot_id` is the parent's; `changes_since_keyframe` grows by the output rows removed and added.
3. Insert one removal row for each of the parent's live output rows. This is "the parent with its outputs dropped" from the contract.
4. Insert the output rows from the output handover, as section 8 describes, with `is_output` true.
5. Run the same `UPDATE`, with the parent as `:expected`. Zero rows is not an error: the version stays in history, and the current version stays where the other writer put it.
6. If the `UPDATE` changed the row, steps 8 and 9 of 6.1. If it changed no row, the current snapshot stays as it is, because the current version did not change, and the version gets no keyframe of its own; the next save on its branch that becomes current writes one when the count has passed N.

### 6.3 A person's series write (`update` with a `SeriesChange`)

Steps 1 and 4 of 6.1 come first: the lock, then the version row. Then one value row for each series the change names, from the staged parquet as section 8 describes, one removal row for each series it replaces or removes, and one removal row for each of the parent's live output rows, because a series change is an edit. Then steps 7 to 9 of 6.1.

### 6.4 A slice of the time axis (`update` with a `TimestepsChange`)

A slice keeps the parent's timesteps at `keep_indices` and cuts every series to match. The series are arrays in PostgreSQL, so the cut happens there, and no number goes through Python or parquet.

1. Lock the network row and read the parent, as steps 1 and 2 of 6.1 do.
2. Check `keep_indices` against the parent's `timesteps`. An empty list, a list that is not strictly increasing, or an index past the end raises `ValueError`. Nothing is written before this check.
3. Insert the version row, as step 4 of 6.1 does. `timesteps` holds the parent's labels at the kept indexes. `status` is the caller's, or not run, and `metadata` is empty, because a slice is an edit.
4. For each of the parent's live input series, insert one value row that holds the kept values, and one removal row for the old row. `total`, `minimum` and `maximum` are computed again from the kept values.
5. Insert one removal row for each of the parent's live output rows.
6. Steps 7 to 9 of 6.1.

A scalar, a constant and a curve have no time axis, so a slice writes no row for them. An array has no index column, so building the new array renumbers the kept values from 0:

```sql
ARRAY(SELECT x.values[k.i + 1]
      FROM unnest(:keep_indices::int[]) WITH ORDINALITY AS k(i, n)
      ORDER BY k.n)
```

A PostgreSQL array counts from 1 and `keep_indices` counts from 0, so the expression adds 1.

### 6.5 Deletes

- `delete_version(V)`: `V` has no children, because `ON DELETE RESTRICT` on both parent columns refuses otherwise, and `V` is not current, because the contract refuses that while other versions exist. `ON DELETE CASCADE` from `version` removes the rows `V` added and the removals `V` made. The code also deletes the keyframe that is exact for `V`, if there is one: no other version points at it, because `V` has no children. There is no garbage job.
- `delete(network)`, and a project delete with `cascade`: `ON DELETE CASCADE` from `network`, in one transaction. The snapshots reference `network` with `ON DELETE CASCADE`, so the delete clears them.

### 6.6 A merge

Merging is needed for CFE and workflows, so it is a later part. This section records what the schema holds for it, so that no earlier part blocks it.

A merge is computed in the application layer, in `tz_ps_composer`, and not in the warehouse. The code reads the target branch's tip, the source branch's tip and their nearest common ancestor through `get_version`, outside any transaction. The nearest common ancestor is the first number in the target's ancestor list that is also in the source's. The code merges value by value, which gives the three-way result wherever the two branches do not clash, and applies the caller's rule to the two clashes:

| Clash | What the code decides |
|---|---|
| Both branches changed the same value | Which of the two values the merge keeps |
| One branch removed a component, the other changed a value of it | Whether the component stays removed or comes back with the change |

The code then saves the merged model as one write: `update(key, merged, parent_version_id=target_tip, merge_parent_version_id=source_tip, expected_version_id=target_tip)`. The warehouse treats it as a person's save on the target, as 6.1 describes, and records `merge_parent_version_number` on the version row. `VersionInfo` carries the second parent too. If the target's tip moved while the code computed, the guard of section 7 raises `VersionConflictError` and the caller merges again. No transaction stays open during the computation.

The merge version's ancestor list is the target's list with the new number in front. The source's list does not join it: the save already wrote the source's changes as rows of the merge version, and a union would make them live twice. The second parent is history, for `list_versions` and the version graph, and `ON DELETE RESTRICT` on both parent columns makes `delete_version` count a merge child as a derived version.

## 7. The contract's concurrency rules, and how the schema holds them

The ports in `warehouse.py` make promises about concurrent writers. The git backend keeps them with per-file locks. Here, each one is a property of the SQL.

**A save with `If-Match` lands only if the version the client saw is still the current one.** A client reads version 5, edits, and sends its save with `expected_version_id = 5`. If another person saved version 6 in between, this save must fail with `VersionConflictError`, not overwrite. Checking "is 5 current?" and then writing, as two statements, leaves a gap where version 6 slips in. So the check and the write are one statement: `UPDATE network SET current_version_number = :new WHERE network_id = :id AND current_version_number = :expected`. PostgreSQL evaluates the `WHERE` and the write under one row lock. Zero updated rows means the gap was taken, and the transaction rolls back the version it wrote. A save without `If-Match` binds the current version that it read under the lock, so its guard passes.

**A run's save never fails on a conflict.** A solve took an hour. Meanwhile a person saved an edit. The solve still produced results, so its version must enter history; but it must not become the current version, because the person's edit is newer. The same `UPDATE` runs with the parent as `:expected`, and zero rows is not an error.

**A replayed publish writes no second version.** The runner can crash after it wrote a version and before it recorded that it did, and then publish again. `UNIQUE (authoring_attempt_id)` refuses the second insert, and the code answers with the version the first insert wrote.

**Two saves on one network never take the same version number.** Each save locks the network row first, so the second waits for the first to commit and then reads the new highest number. The primary key `(network_id, version_number)` refuses a duplicate in any case.

**Creating a network and deleting its project cannot cross.** Without protection, `add` checks that the project exists, the delete sees no networks and removes the project, and then `add` writes a network under a project that is gone. Here, the insert into `network` references the project row, so PostgreSQL takes a lock on that row. A concurrent `DELETE` of the project waits for the insert to commit, and then fails because the project holds a network.

**A project rename keeps every version number.** A run stores the version it wrote as `output_version_id`. After a rename, that id must still name the same version. Networks reference `project_id`, not the name, so a rename is `UPDATE project SET name = :new` plus one alias row, and no version row moves.

**Metadata reads never pay for series.** `get_record`, `list_versions` and `list_records` must answer a status or a title without loading numbers. They read `version` and `network` only. The value table is not in those queries.

**A name is stored exactly as given.** The columns are `text`, with no folding or normalisation. The lossy slug the file backends use for a path has no equivalent here.

## 8. Handovers between PostgreSQL and parquet

Section 3 names the three handovers. Each one crosses between parquet in the object store and rows in PostgreSQL. In every case DuckDB does the crossing, in a session that holds both the parquet and the attached PostgreSQL database:

| Handover | Statement, in DuckDB |
|---|---|
| The input of a solve, `write_handover` | `COPY (SELECT ... FROM pg.value ...) TO 'series.parquet'`, with the live-row conditions of section 5, plus the topology JSON built from the component rows and the scalar values. |
| The output of a solve | `INSERT INTO pg.staging_value SELECT ..., list(value ORDER BY timestep_index), sum(value), min(value), max(value) FROM read_parquet('series.parquet') GROUP BY component_type, component_name, attribute` |
| A person's series write | The same, from the staged parquet. |

The application talks to PostgreSQL through asyncpg, the driver of section 3, and DuckDB talks to it through its own connection. Two connections cannot share one transaction, so the two parquet-to-PostgreSQL crossings go through a staging table. DuckDB loads the rows into `staging_value`, keyed by the attempt id or the staging id, in its own transaction. The application's transaction then moves them with `INSERT ... SELECT` beside the version row and the guard of section 7. A killed process leaves stale staging rows, and the next save for the same key removes them first.

## 9. Search

### 9.1 The searches tz-core serves

tz-core, the product this replaces, serves these searches through its HTTP routes. In the new model a scenario is a network version, a node is a `Bus`, an edge is a `Line`, `Link` or `Transformer` with `bus0` and `bus1`, a technology is a component type with its `carrier`, and years and day parts are the version's `timesteps`. Rollup and rolldown, geographies, owners, published state and operating modes have no equivalent in the new model, and this design leaves them out.

| tz-core route | The search in the new model |
|---|---|
| `parameters/{record_type}`, `template`, `template/schema` | The components of one type in one version, filtered by name and carrier, paged, counted, with their values. |
| `map` | The buses and edges of one version. |
| `edges/custom_search` | The edges whose `bus0` and `bus1` are both in a given set of buses. |
| `calibrated`, `options`, `resolve-from-options` | Versions, across every network, by project, framework, time span, and the exact set of buses. |
| `results/.../chart` | One output attribute of one version, filtered by component and carrier, cut to a time range, summed by carrier. |
| `parameters` with `Accept: parquet` | The values of one version as a parquet file. |

The design serves each of these over all versions, not only the current ones.

### 9.2 How each is served, and what its query time grows with

Each entry below names the query and says what its time to answer grows with. The time to answer a query grows with the number of rows the database visits, so each entry states that count. Storage is in section 14.

**The components of one version, filtered and paged.** The read of section 5, with `WHERE component_type = :type`, `ORDER BY name`, `LIMIT` and `OFFSET`. For the current version the rows visited are the live rows of that type. For an older version they are the keyframe's live rows plus at most N changes. In neither case does the time to answer grow with the age of the version or the length of its history.

**The edges between given buses.** The `bus0` and `bus1` value rows with `text_value = ANY(:buses)`, joined to each other on the component. The rows visited are the edges that touch the given buses.

**Versions by project, framework and time span.** Indexed columns on `version` and `network`. The rows visited are the matches.

**Versions by an exact bus set.** One index lookup on `bus_set_hash`.

**Which versions hold a value matching a predicate, across every network and version.** A predicate is a condition on one attribute's value, such as `p_nom > 500` or `carrier = 'gas'`. Section 4.2 gives each attribute value its own row with the value in a typed column, so a predicate is an index condition on that column and not a scan of a JSON document for each component. This is the search that the lineage makes cheap. The predicate runs on the value rows, through the `(attribute, number_value)` index, and finds each distinct row once. A value that changed 300 times is 300 rows. Then the GIN index on `ancestors` maps each row to the versions that hold it: every version of the same network that descends from the version that added it, minus every version that descends from one of its removals.

```sql
-- every version, in every network, with a generator above 500 MW
SELECT DISTINCT v.network_id, v.version_number
FROM value x
JOIN version v ON v.network_id = x.network_id AND v.ancestors @> ARRAY[x.added_in]
WHERE x.attribute = 'p_nom' AND x.component_type = 'Generator' AND x.number_value > 500
  AND NOT EXISTS (
    SELECT 1 FROM value_removal r
    WHERE r.row_id = x.row_id AND v.ancestors @> ARRAY[r.removed_in]
  );
```

The rows visited are the distinct rows that match the predicate, plus one index lookup for each version in the answer. The time to answer does not grow with the number of versions that exist. A backend that copied every value for each version would run the predicate once for each copy, so there the rows visited would be versions times values. The same query with `attribute = 'p_nom_opt'` searches an output scalar; an output row is a value row.

**A series above a threshold, any version.** The same, through the `(attribute, maximum)` index and the `total`, `minimum` and `maximum` columns. No array is opened.

**A chart of one version with a time range.** `values[start:end]` slices each array, then `unnest` and `sum` by carrier. Here the time to answer grows with the numbers summed, not the rows visited: the components times the timesteps in the range. One week of 1,000 generators is 168,000 numbers, well under a second.

**A full-year comparison across many versions.** The same query without the slice. The numbers summed are versions times components times timesteps: 50 versions of 1,000 generators is 438 million numbers, and arrays cannot do that quickly. This is the one search that section 11 is about.

**Parquet out.** The same statement as the solve's input handover, with the caller's filters in the `WHERE`.

## 10. Archive

**Why.** Output rows are the bulk of the database. At the sizes of section 14, 100 solved versions of one network hold 56 GB of outputs and a few hundred MB of everything else. PostgreSQL storage costs more than object storage, and every backup, vacuum and restore pays for the size. Old results are rarely read, but a version keeps them. The requirement: series can move to cheaper storage and back, with no change to the version that owns them.

**When.** A policy, not a request. An output row moves when every version that holds it is not current, has not been read for the configured period, which `last_accessed_at` records, and is not the most recent successful solve of its network, because a results read searches for that one. The section 9 search answers which versions hold a row. A scheduled job applies the policy.

**How.**

1. `COPY (SELECT ... FROM value WHERE is_output AND row_id = ANY(:rows)) TO 'gs://bucket/archive/<batch>.parquet'`, through pg_parquet or through DuckDB as in section 8.
2. One transaction: null the `values` column of those rows and set `archived_in` to the batch name on each. The row stays, so its lineage and its summary columns still answer searches.
3. A read of one version whose rows are archived restores them with the reverse `COPY` before it answers, and sets `last_accessed_at`, so a version that is read again stays restored. A search never restores: one that needs the numbers of an archived row raises an error that names the archived versions, and the caller restores them first. The HTTP mapping of that error belongs to the part that first reaches the HTTP layer.

Step 1 is outside the transaction, on purpose. A failure between 1 and 2 leaves one unused object, which the next run of the job overwrites.

**What works on an archived row, and what does not.** An archived row keeps every column except `values`. No query reads the archive object itself; the only way back is the restore in step 3.

| Query | On archived rows |
|---|---|
| Which versions hold the row: the lineage search of section 9 | Works. The lineage columns are untouched. |
| A predicate on a scalar, such as `p_nom_opt > 500` | Works. A scalar is never archived; only a series loses its numbers. |
| A threshold on a series through `total`, `minimum` or `maximum` | Works. The summary columns stay. |
| `get_version`, `write_handover`, parquet out, a chart, a full-year comparison | Does not work until the rows are restored. A read of one version restores; a search raises. |

## 11. Series rows: arrays in PostgreSQL now, parquet as a possible later move

A series row is a value row with `value_kind = 'series'`: its `values` column holds one number for each timestep, 8,760 numbers for an hourly year, about 70 KB. Every other value row holds a scalar, a constant or a curve, and is about 100 bytes. The series rows are therefore almost all of the bytes, and they are the only rows that the full-year comparison, the parquet export and the handovers read in bulk. Where the series rows live is the one storage choice with a real alternative. The decision is option A below, arrays in PostgreSQL. Option B, parquet in the object store through pg_lake, is recorded here as a possible later move, not a planned one: the design allows it, and pg_lake does not look mature yet. The choice applies to input series and output series alike, because the deciding fact is the size of the row, not who wrote it.

The two options:

- **Option A, arrays in PostgreSQL.** Section 4.2 as written: one `value` table, with every series in a `float8[]` column.
- **Option B, parquet in the object store through pg_lake.** The series rows move to a second physical table with the same columns, `USING iceberg WITH (partition_by = 'network_id, added_in')`. Its data is parquet files in the bucket, one set for each version that added series; PostgreSQL holds the catalog. The scalar, constant and curve rows stay in the heap table. A view over both presents the one logical `value` table of section 4.2.

Under both options, sections 4 to 10 hold as written. Only the physical home of the series rows changes.

Input and output series differ in volume, not in treatment. An input series is shared across versions through lineage, so a network's input series are stored once until someone changes them: 140 MB at the sizes of section 14, once. An output series is written by every solve: 560 MB for each solved version. Option B moves both, and the saving is almost all outputs.

| | Option A, arrays in PostgreSQL | Option B, parquet through pg_lake |
|---|---|---|
| What it needs | Nothing beyond PostgreSQL. | A self-managed PostgreSQL built with the pg_lake extensions, the `pgduck_server` sidecar process, and an S3-compatible store in every environment, including each developer's machine and CI. Cloud SQL cannot run it. |
| A run's save, and a person's series write | DuckDB reads the handover parquet and inserts array rows: 8,000 rows and 560 MB for a solve, at the sizes of section 14. | One `INSERT ... SELECT` from the handover object, file to file, inside PostgreSQL. |
| `write_handover` and parquet out | DuckDB reads the arrays over the wire and writes the parquet. | One `COPY ... TO`, file to file. |
| A chart with a time range | Fast. Sliced arrays. | Fast. |
| A full-year comparison across many versions | Slow. 438 million numbers unnested for 50 versions. | Fast. DuckDB reads only the columns and the version partitions it needs. |
| A threshold search on `total`, `minimum` or `maximum` | An index lookup; the rows visited are the matches. | A column scan of every series row, because an Iceberg table has no B-tree index. Columnar, so fast enough, but the rows visited are all series rows. |
| Storage | 560 MB for each solved version as raw floats; PostgreSQL compresses floats poorly. | Parquet compresses smooth series about three to five times. |
| Archive | Section 10: a job exports and nulls. A search on the numbers of an archived series raises until a restore. | A bucket lifecycle rule moves old files to a colder storage class at the same path. No job, no catalog change. Every query still works on the moved files, slower and with the storage class's retrieval fee. |
| ACID | One table, one transaction, foreign keys throughout. | One transaction, as pg_lake documents: the Iceberg metadata and the catalog commit together, and an abort leaves the new files unreferenced. No foreign key from an Iceberg table, so the code removes a version's series rows in the same transaction as the version. |
| Risk | None new. | pg_lake has been open source since November 2025, from Crunchy Data's older product. Two processes to operate. The hosting decision in #458 must allow a self-managed PostgreSQL. |

Option A is the decision. It needs nothing beyond PostgreSQL, and the hosting decision in #458 is still open, so nothing yet justifies a custom PostgreSQL in every environment.

Option B stays recorded as a possible later move, not a planned one. pg_lake has been open source only since November 2025 and does not look mature yet. It buys one search, the full-year comparison across many versions, plus cheaper storage, file-to-file handovers and a free archive. It costs the operation of the pg_lake extensions and the `pgduck_server` sidecar everywhere, and a hosting choice that allows them. The move changes this section only: the series rows go to the second physical table, the view keeps the logical `value` table, and sections 4 to 10 hold as written. Two events would reopen the choice: the full-year comparison across many versions becomes a requirement, or the volume of output series makes PostgreSQL storage the main running cost.

## 12. Configuration, dependencies, migrations

- `WarehouseKind.POSTGRESQL`, and `StorageConfig.warehouse_url` for the `postgresql+asyncpg://` URL. The part after the plus sign names the driver.
- The contract's `VersionId` for this backend is the version number as text: `"7"`. It is unique within a network, which is all `get_version` and the run store need, because both key a version by its network as well.
- New dependency: `asyncpg`, the PostgreSQL driver for Python that section 3 defines. SQLAlchemy needs a driver for each engine; Python's standard library has one for SQLite and none for PostgreSQL. SQLAlchemy and Alembic are already in the `sqlite` extra. A new extra, `postgresql`, holds all three. DuckDB's `postgres` extension downloads on first `INSTALL`, so the release image must bundle it.
- One Alembic environment serves the warehouse and the run store, because both live in this database once part 8 of section 15 moves the run store. Only migrations create and change the schema.
- The run store moves to the same PostgreSQL database, in part 8 of section 15. For the git and JSON warehouses it stays on SQLite, and `build_run_store` chooses by the warehouse kind.

## 13. Tests

**Contract.** The suites run against PostgreSQL through the `_both_warehouses` fixture, with `keeps_every_version=True`, through the sync wrappers of the async ports. CI runs an embedded PostgreSQL package on every runner, Linux and Windows alike; part 2 of section 15 chooses the package. One async smoke test for each backend calls the async form directly. The suites include `test_warehouse_series_change.py` and `test_warehouse_timesteps_change.py`, so a slice is refused, cut and renumbered as the other adapters do it.

**Lineage.** A read on each branch after a removal on one branch. The same row removed on two branches. A keyframe boundary: the version before, the keyframe, and the version after read the same live set. `delete_version` of a version that owns a keyframe. The search of section 9 across branches. A save that changes one attribute of an unsolved network writes exactly three rows. An unedited copy of a solved version writes one version row and nothing else, and reads back with the results. A solve writes one removal row for each of the parent's outputs. Two networks with the same version numbers never see each other's rows.

**Snapshots.** After every kind of save, the current snapshot equals the lineage read from the nearest keyframe on the current version. A save that makes an older branch current rebuilds it. A run's save that lost the race leaves it unchanged and writes no keyframe. A keyframe written by a save equals the current snapshot at that moment, and a keyframe never changes afterwards: after a thousand later saves, every keyframe still equals the lineage read of the version it is exact for.

**Merge.** In the later part that builds it: each clash of 6.6 is detected and resolved in the application layer; a merge whose target tip moved during the computation raises `VersionConflictError`; `delete_version` refuses either parent of a merge; `list_versions` reports the second parent.

**Archive.** A content read sets `last_accessed_at` at most once a day, and a metadata read never does. The policy picks only rows whose every holding version is past the period. A read of an archived version restores and answers. A search that needs archived numbers raises and names the versions.

**Concurrency.** `test_concurrent_writes.py` runs as is, against real concurrent transactions. Two new tests: a run's save and a person's save that race on the same parent; and two saves that race for the next version number.

**Performance.** These assert on scaling, not on milliseconds, so they pass on any machine. Each builds a network of 1,000 components with 2,000 series, then measures:

| Test | Asserts |
|---|---|
| A read of the current version after 10 versions and after 1,000 versions of one-attribute edits | The second takes at most twice the first. |
| A read of version 10 after 1,000 later versions | The same bound. An old version does not get slower as history grows. This is the keyframe test, and it tunes N. |
| The section 9 search with 1 network and with 100 networks of 100 versions each | Grows with the matches, not with the versions: at most ten times, for a hundred times the versions. |
| A person's save of one attribute, against a network with 10 versions and with 1,000 | Flat. |
| A run's save of 8,000 output series | Under a fixed budget, measured on the CI runner and recorded in the test. |
| A time-range chart query of one week against a full-year one | At most one fiftieth of the full year's time. |
| Database size after 100 solved versions, from `pg_total_relation_size` | Inputs stay under 10 MB; outputs grow linearly and nothing else does. |

They run in a separate job that is not part of the draft guard, because each takes minutes.

## 14. Sizes

The numbers in this document rest on these estimates, not yet confirmed against a real network: 10,000 components with about 20 explicit attributes each, 2,000 input series and 8,000 output series of 8,760 values, and hundreds of versions for each network. The ratio of input to output series follows the PyPSA registry, where 59 input attributes and 81 output attributes can carry a series, and a solve fills most output series of every component.

| Operation | Rows written or visited |
|---|---|
| A person's save of one attribute, unsolved network | 3 rows, plus one delete and one insert in the current snapshot |
| A person's edit of a solved network | 3 rows, plus one removal row for each of the parent's 8,000 outputs |
| A slice of the time axis | One value row and one removal row for each of the 2,000 input series, and one removal row for each of the parent's 8,000 outputs |
| A bulk save that changes every value of 10,000 components | About 200,000 rows, and a keyframe of the same size |
| A run's save | The version row, 8,000 removal rows for the parent's outputs, and 8,000 output rows, 560 MB as raw floats |
| A merge | As a person's save: the values the merge took from the source, the values it dropped, and one removal row for each live output |
| A read of the current version | Its live rows, about 200,000, through the current snapshot |
| A read of any other version | About 200,000 keyframe rows plus at most N changes |
| 100 solved versions | 56 GB of outputs as arrays; inputs shared, a few hundred MB |

## 15. Build order, for the epic

1. Async forms of the warehouse ports and the run store port, with the sync forms as wrappers, and async wrappers over the git, JSON and SQLite adapters.
2. The spine, config, migrations, the driver, the embedded PostgreSQL for tests, and `ProjectWarehouse` on PostgreSQL through the contract suite.
3. `NetworkWarehouse` with lineage reads, the current snapshot and a person's save; no series.
4. Value rows for series, the handover crossings, a run's save, `write_handover`, `SeriesChange` and `TimestepsChange`.
5. Keyframes, `delete_version` and the performance tests.
6. The search queries behind a port, with the summary columns and `bus_set_hash`.
7. The archive job.
8. The run store on PostgreSQL, in the same database and the same Alembic environment.
9. A merge, when CFE and workflows need it.
