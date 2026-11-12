# The suggested approach: a PostgreSQL warehouse with input lineage

## 1. Goal

A third warehouse backend beside the git and JSON backends. It stores in one PostgreSQL database:

- the projects;
- the networks of each project;
- every version of each network;
- for each version, the network's components and the value of each attribute of each component, including the values the solver produced.

A series is one list of numbers, one number for each timestep of the network. An input series is one a person supplies, such as the hourly demand of a load. An output series is one a solve produces, such as the hourly power of a generator.

Every write is one transaction. The schema lets SQL search across networks and across versions, and section 9 designs that search for a later part. The warehouse ports gain an async form and keep their sync form as a wrapper of it, so the HTTP API, the Python API in `tz_ps_composer` and the OpenAPI contract do not change.

## 2. Decisions

| Decision | Settled as |
|---|---|
| Engine | PostgreSQL only. |
| ACID | A version's metadata, its inputs and its outputs commit or roll back together. |
| CRUD | PostgreSQL only. DuckDB has no part in create, read, update, delete or list. |
| Handovers | Unchanged. See section 3 for what a handover is. |
| History | The backend keeps every version, with its parent. |
| Version key | A network id and a version number that counts up within the network. No uuid. |
| What a save writes | Only the values that changed. An unchanged value writes nothing. |
| Inputs and outputs | One table. An output is a parameter like any other, marked `is_output`. |
| Keyframes | One mechanism for reads. A keyframe lists the rows in one version and never changes. A save writes one every N changes. There is no current keyframe; section 4.3 says why. |
| Search | None in this epic. Section 9 designs one search, across networks and across versions: which versions hold a value. A later part builds it when a route needs it. Parity with the searches tz-core serves is not a goal. |
| Series rows | Arrays in PostgreSQL. Parquet in the object store through pg_lake is recorded in section 10 as a possible later move. |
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

**Version.** One saved state of a network. A person's save and a run's save each create one. A version is identified by its network and a version number, an integer that counts up from 1 within the network. The contract's `VersionId` is that number as text, so a URL shows `7` and not a uuid. A version names its parent. A branch starts when a save names an older parent. So the versions of a network form a tree.

**Ancestor list.** One array column on the version row, `ancestors int[]`. It holds the version's own number, then its parent's, then the grandparent's, to version 1 of the network. For example, version 7 saved on version 5, which was saved on version 2, which was the first version: `{7, 5, 2, 1}`. Every ancestor is in the same network, so the numbers need no network id beside them. The code writes the list once, when it creates the version, by putting the new number in front of the parent's list. A parent never changes, so the list never changes. One entry is 4 bytes. A version with 500 ancestors holds 2 KB. One column rather than one row for each pair, because a read of the version gets the whole list at once, and a GIN index on the column answers "which versions have X in their list".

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

**Rows in a version.** The component rows and value rows that make up one version of a network: the rows that the version or an ancestor added, less the rows that the version or an ancestor removed. Nothing stores them as a set; the section 5 read computes them.

**Keyframe.** The full list of the row ids in one version of a network: one row for each component row and one for each value row in the version, keyed by a keyframe id. A keyframe is exact for one version, which it names. It is never called a snapshot, because a snapshot is a point on the time axis. A keyframe is an optimisation: it changes no answer. Without it, a read of an old version visits every row an ancestor added, including rows a later ancestor replaced, so a long history makes such reads slow. A save writes a keyframe when the changes since the nearest keyframe reach N, from the section 5 read of the new version. A read of any version, the current one included, starts from the nearest keyframe on its ancestor list and applies only the changes since. Nothing updates a keyframe; the code and its tests hold that rule, because the schema cannot.

**asyncpg.** The PostgreSQL driver for Python that this backend uses: the library that opens a connection to a PostgreSQL server, sends it SQL, and receives the rows. SQLAlchemy, which the run store already uses, does not talk to a database itself; it hands each statement to a driver for that engine. Python ships a driver for SQLite in its standard library, `sqlite3`, which is why the run store needed no extra package. Python ships no driver for PostgreSQL, so this backend adds one. asyncpg is the fastest of the PostgreSQL drivers, and it is async only, so the warehouse ports gain an async form, and the sync form that the contract suites and the Python API call is a wrapper that runs the coroutine. psycopg 3 also has an async mode under SQLAlchemy; asyncpg is chosen for speed. The database URL names the driver after the plus sign: `postgresql+asyncpg://host/warehouse`. DuckDB does not use it; DuckDB's `postgres` extension carries its own connection, which is why section 8 has a staging table.

## 4. The schema

```mermaid
erDiagram
    PROJECT ||--o{ NETWORK : "files"
    PROJECT ||..o{ PROJECT_ALIAS : "old names of"
    NETWORK ||--o{ VERSION : "has"
    NETWORK |o--o| VERSION : "current version"
    VERSION |o--o{ VERSION : "parent of"
    VERSION ||--o{ COMPONENT : "added"
    COMPONENT ||--o{ COMPONENT_REMOVAL : "removed by"
    VERSION ||--o{ COMPONENT_REMOVAL : "removed"
    VERSION ||--o{ VALUE : "added"
    VALUE ||--o{ VALUE_REMOVAL : "removed by"
    VERSION ||--o{ VALUE_REMOVAL : "removed"
    NETWORK ||--o{ KEYFRAME : "has"
    VERSION }o--|| KEYFRAME : "nearest keyframe"
    VERSION ||--o| KEYFRAME : "keyframe exact for"
    KEYFRAME ||--o{ KEYFRAME_COMPONENT : "lists"
    KEYFRAME ||--o{ KEYFRAME_VALUE : "lists"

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
    }
    VERSION {
        bigint network_id PK, FK
        int version_number PK "counts up from 1 within the network"
        int parent_version_number FK
        int[] ancestors "self first, root last"
        bigint keyframe_id FK "nearest keyframe on the ancestor list, self included"
        int changes_since_keyframe
        text title
        text description
        timestamptz created_at
        timestamptz last_accessed_at
        text authoring_run_id "null for a person's save"
        text authoring_attempt_id UK
        text restored_from "the version a restore wrote back, as given"
        text copied_from_project "with the two below, the source of a copy"
        text copied_from_network
        text copied_from_version_id
        text authoring_import_id "the import that wrote a first version"
        text authoring_workflow_run_id "with the one below, the workflow step that saved it"
        text authoring_step_key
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
        boolean is_unmapped "an entry of the component's unmapped"
        boolean is_output "from the framework registry"
        text value_kind "scalar, constant, curve or series"
        float8 number_value
        bigint integer_value "an integer, beside number_value"
        text text_value
        boolean boolean_value
        float8[] curve_x
        float8[] values "one number for each timestep"
        int length "a series' count of values"
        int added_in FK "version number"
    }
    VALUE_REMOVAL {
        bigint row_id PK, FK
        int removed_in PK, FK "version number"
        bigint network_id FK
    }
    KEYFRAME {
        bigint keyframe_id PK
        bigint network_id FK
        int version_number FK "the version it is exact for"
    }
    KEYFRAME_COMPONENT {
        bigint keyframe_id PK, FK
        bigint row_id PK, FK
        bigint network_id FK
    }
    KEYFRAME_VALUE {
        bigint keyframe_id PK, FK
        bigint row_id PK, FK
        bigint network_id FK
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
  current_version_number  int NOT NULL,
  UNIQUE (project_id, name)
);

CREATE TABLE version (
  network_id                   bigint NOT NULL REFERENCES network ON DELETE CASCADE,
  version_number               int NOT NULL,
  parent_version_number        int,
  ancestors                    int[] NOT NULL,
  keyframe_id                  bigint NOT NULL,    -- section 4.3
  changes_since_keyframe       int NOT NULL,
  title                        text NOT NULL,
  description                  text NOT NULL DEFAULT '',
  created_at                   timestamptz NOT NULL,
  last_accessed_at             timestamptz NOT NULL,
  authoring_run_id             text,
  authoring_attempt_id         text UNIQUE,
  restored_from                text,
  copied_from_project          text,
  copied_from_network          text,
  copied_from_version_id       text,
  authoring_import_id          text,
  authoring_workflow_run_id    text,
  authoring_step_key           text,
  status                       text NOT NULL,
  framework_name               text NOT NULL,
  network_description          text NOT NULL,
  metadata                     jsonb NOT NULL,
  timesteps                    text[] NOT NULL,
  constraints                  jsonb NOT NULL,
  PRIMARY KEY (network_id, version_number),
  FOREIGN KEY (network_id, parent_version_number) REFERENCES version ON DELETE RESTRICT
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
  UNIQUE (row_id, network_id),
  FOREIGN KEY (network_id, added_in) REFERENCES version ON DELETE CASCADE
);
CREATE INDEX ON component (network_id, added_in);
CREATE INDEX ON component (network_id, component_type, name);

CREATE TABLE component_removal (
  row_id      bigint NOT NULL,
  network_id  bigint NOT NULL,
  removed_in  int NOT NULL,
  PRIMARY KEY (row_id, removed_in),
  FOREIGN KEY (row_id, network_id) REFERENCES component (row_id, network_id) ON DELETE CASCADE,
  FOREIGN KEY (network_id, removed_in) REFERENCES version ON DELETE CASCADE
);

CREATE TABLE value (
  row_id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  network_id      bigint NOT NULL,
  component_type  text NOT NULL,
  component_name  text NOT NULL,
  attribute       text NOT NULL,
  is_unmapped     boolean NOT NULL,           -- an entry of the component's unmapped
  is_output       boolean NOT NULL,           -- from the framework registry
  value_kind      text NOT NULL,              -- scalar, constant, curve, series
  number_value    float8,
  integer_value   bigint,                     -- an integer, beside number_value
  text_value      text,
  boolean_value   boolean,
  curve_x         float8[],
  values          float8[],
  length          int,                        -- a series' count of values
  added_in        int NOT NULL,
  UNIQUE (row_id, network_id),
  FOREIGN KEY (network_id, added_in) REFERENCES version ON DELETE CASCADE,
  CONSTRAINT ck_value_value_kind CHECK (CASE value_kind
    WHEN 'scalar' THEN num_nonnulls(number_value, text_value, boolean_value) = 1
      AND (integer_value IS NULL OR number_value IS NOT NULL)
      AND num_nonnulls(curve_x, "values") = 0
    WHEN 'constant' THEN number_value IS NOT NULL
      AND num_nonnulls(integer_value, text_value, boolean_value, curve_x, "values") = 0
    WHEN 'curve' THEN num_nonnulls(curve_x, "values") = 2
      AND num_nonnulls(number_value, integer_value, text_value, boolean_value) = 0
    WHEN 'series' THEN "values" IS NOT NULL
      AND num_nonnulls(number_value, integer_value, text_value, boolean_value, curve_x) = 0
    ELSE false END),
  CONSTRAINT ck_value_length CHECK (length IS NOT DISTINCT FROM
    CASE value_kind WHEN 'series' THEN cardinality("values") END)
);
CREATE INDEX ON value (network_id, added_in);
CREATE INDEX ON value (network_id, component_type, component_name, attribute);
CREATE INDEX ON value (attribute, number_value);   -- "p_nom above 500", any network, any version
CREATE INDEX ON value (attribute, text_value);     -- "carrier = 'gas'", any network, any version

CREATE TABLE value_removal (
  row_id      bigint NOT NULL,
  network_id  bigint NOT NULL,
  removed_in  int NOT NULL,
  PRIMARY KEY (row_id, removed_in),
  FOREIGN KEY (row_id, network_id) REFERENCES value (row_id, network_id) ON DELETE CASCADE,
  FOREIGN KEY (network_id, removed_in) REFERENCES version ON DELETE CASCADE
);
```

A value row holds one attribute, so a change to `p_nom` writes one row and not the component's whole body. Every series is a value row, short or long. The 512-value limit, `max_inline_series_length`, exists for JSON files, and this backend does not apply it. An output row is the same shape with `is_output` true, so the indexes serve a search on an output scalar such as `p_nom_opt` the same way they serve an input.

A series row also holds its `length`. PostgreSQL keeps a long array in TOAST, its separate storage for large values, and `cardinality("values")` must load the whole array from there to count it. A read that needs only the length, such as the series index, reads `length` and leaves the numbers in TOAST. The check `ck_value_length` keeps the two in agreement.

A removal row carries `network_id` so that its foreign keys can name the version that removed the row and a row of the same network; the version's key is the network and the number together. A keyframe row carries it for the same reason, so that a keyframe lists only rows of its own network. The two keys cost about 0.2 s on a bulk save of 200,000 values, and about 1 s on each keyframe of 200,000 rows.

### 4.3 Keyframes

```sql
CREATE TABLE keyframe (
  keyframe_id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  network_id      bigint NOT NULL REFERENCES network ON DELETE CASCADE,
  version_number  int NOT NULL,               -- the version this keyframe is exact for
  UNIQUE (keyframe_id, network_id),
  UNIQUE (network_id, version_number),
  FOREIGN KEY (network_id, version_number) REFERENCES version
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

ALTER TABLE version ADD FOREIGN KEY (keyframe_id, network_id)
  REFERENCES keyframe (keyframe_id, network_id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE keyframe_component (
  keyframe_id  bigint NOT NULL,
  row_id       bigint NOT NULL,
  network_id   bigint NOT NULL,
  PRIMARY KEY (keyframe_id, row_id),
  FOREIGN KEY (keyframe_id, network_id) REFERENCES keyframe (keyframe_id, network_id)
    ON DELETE CASCADE,
  FOREIGN KEY (row_id, network_id) REFERENCES component (row_id, network_id) ON DELETE CASCADE
);

CREATE TABLE keyframe_value (
  keyframe_id  bigint NOT NULL,
  row_id       bigint NOT NULL,
  network_id   bigint NOT NULL,
  PRIMARY KEY (keyframe_id, row_id),
  FOREIGN KEY (keyframe_id, network_id) REFERENCES keyframe (keyframe_id, network_id)
    ON DELETE CASCADE,
  FOREIGN KEY (row_id, network_id) REFERENCES value (row_id, network_id) ON DELETE CASCADE
);
```

`version.keyframe_id` names the nearest keyframe on the version's ancestor list, the version's own if it has one. A keyframe is written once, under a new keyframe id, and never changes after that.

`version` points at a keyframe, and `keyframe` points at `network`, so the pointer gets its foreign key after `keyframe` exists. The key pairs the keyframe with the network, so a version cannot name a missing keyframe or a keyframe of another network. PostgreSQL checks it at commit, because a network delete, and `delete_version` of a version that owns a keyframe, remove a keyframe and the row that points at it in one transaction.

`keyframe.version_number` names the version a keyframe is exact for. A version has at most one keyframe, and its foreign key to `version` refuses a keyframe for a version that does not exist. PostgreSQL checks that key at commit too, because the first version's keyframe is written before the version row that points at it. A delete of the version deletes its keyframe. The immutability of a keyframe is a rule of the code, pinned by the tests of section 12, and not a constraint the schema can state.

The first version of a network gets a keyframe. A later version gets one when `changes_since_keyframe` plus the changes of its own save reach N, whether or not the version becomes current. N is a config value, 50 by default, and section 12 has the test that tunes it. Removals of outputs count as changes, so a run of solves reaches a keyframe as a run of edits does. A keyframe of 10,000 components with 20 attributes each is about 210,000 small rows.

A keyframe lists row ids and not a flag on the value rows, because an `UPDATE` of a value row makes a new copy of a row that can carry a 70 KB array, and a flag would flip on every save.

**Why there is no current list.** An earlier form of this design kept one more list of row ids for each network: a current list, exact for the current version and updated in place by every save that made a version current. Unlike a keyframe, it changed. It was dropped for these reasons:

- It was the one list of row ids that changed. Every save had to keep it in step row by row, and a save that made an older branch current had to rebuild it whole.
- It duplicated the newest keyframe on a solved network. A save of a solved network changes thousands of rows, so nearly every such save reaches N and writes a keyframe, and the current list was then a second copy of the same 200,000 row ids.
- It decided which versions could get a keyframe. A keyframe was copied from the current list, so a run's save that lost the race to an edit got none.

The cost is that a read of the current version now applies up to N changes past its keyframe, where it applied none. A read visits about 200,000 rows and builds the model in Python, so N more rows is small; the read tests of section 12 hold it to that.

One alternative was considered and rejected: a keyframe for every version that becomes current, with a periodic job that deletes the keyframes no longer needed. That writes a full copy of the row ids in the version on every save, a one-attribute edit included, deletes most of them again later, and needs a second scheduled job with its own locking.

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

A real read does not start from the root. It starts from the version's keyframe and applies a segment of changes: every ancestor of the version that is not an ancestor of the keyframe's version. For a version that owns its keyframe the segment is empty. One small query picks both:

```sql
SELECT v.keyframe_id,
       ARRAY(SELECT a FROM unnest(v.ancestors) a WHERE a <> ALL(kv.ancestors)) AS segment
FROM version v
JOIN keyframe k  ON k.keyframe_id = v.keyframe_id
JOIN version kv  ON kv.network_id = v.network_id AND kv.version_number = k.version_number
WHERE v.network_id = :network AND v.version_number = :v;
```

One query then reads the rows. It takes the keyframe's rows, adds the rows added on the segment, and drops the rows removed on the segment:

```sql
SELECT x.*
FROM value x
WHERE x.network_id = :network
  AND (x.row_id IN (SELECT row_id FROM keyframe_value s WHERE s.keyframe_id = :keyframe_id)
       OR x.added_in = ANY(:segment))
  AND NOT EXISTS (
    SELECT 1 FROM value_removal r
    WHERE r.row_id = x.row_id AND r.removed_in = ANY(:segment)
  );
```

The same query, on `component` and `keyframe_component`, gives the components in the version. For a version that owns its keyframe the segment is empty, so the two conditions on it match nothing, and the rows visited are the rows in the version and nothing else. For any other version, the current one included, the rows visited are the keyframe's rows plus at most N changes. Nothing walks up the history: the segment is a constant array, and PostgreSQL tests `= ANY` against a hash set. `is_output` plays no part in the read; a caller that wants inputs only adds `AND NOT x.is_output`.

`get_version` reads the components and values this way, with each series named by its length and not by its numbers, and rebuilds the document that `NetworkModel` parses. That rebuild must produce the same document the model serialises, and the contract suite's save-then-load tests hold it to that. Then it reads the numbers of each series by row id, in parts of about one million numbers, after the network lock is released. Each number comes as the bytes that `array_send` gives, and numpy parses them. The model copies each part before the next part is read. So no number becomes a Python object, and the read holds one part beside the model's own copy. A version's rows do not change while the version exists, so only a delete of the version can remove a row during the read. A read that finds a row missing therefore checks that the version is still there. `get_record`, `list_versions` and `list_records` read `version` and `network` only. `get_document` reads the rows in the version as `get_version` does, but it answers each series by its length and never reads `values`.

## 6. Writing

### 6.1 A person's save (`add`, or `update` with a `NetworkModel`)

Steps 2 and 3 come first, with no lock on the network row, so that no read and no other save waits for them. Before them, a short transaction reads the parent and refuses a save whose `expected_version_id` is no longer the current version.

1. Lock the network row with `SELECT ... FOR UPDATE`, so two saves on one network take their version numbers in turn. The same statement reads `current_version_number`. Then read the parent again. If the parent is not the version that steps 2 and 3 read, do steps 2 and 3 again, under the lock. This occurs only when the caller names no parent and another save changed the current version meanwhile.
2. Read the components and values in the parent version, as in section 5, with each series named by its length. A version's rows do not change while it exists, so this read needs no lock.
3. Diff the submitted model against them, value by value. A scalar, a constant and a curve are compared in Python. A series of the same length is compared as numbers: its parent's numbers come in parts as section 5 reads them, and numpy compares them, with NaN equal to NaN and -0.0 equal to 0.0.
4. Insert the version row: `version_number` = the network's highest plus one, `ancestors` = the new number in front of the parent's list, `keyframe_id` and `changes_since_keyframe` carried from the parent plus the count of changes the diff found, `last_accessed_at` = `created_at`, `constraints` = the custom constraints of the submitted model. It goes in before the rows of steps 5 and 6, because their foreign keys on `added_in` and `removed_in` name it.
5. For each added or changed value, insert one value row with `added_in` = the new version number. A series goes through one binary `COPY` from the model's own arrays, so no number becomes a Python object. For each added component, one component row.
6. For each removed or changed value, insert one removal row. For each removed component, one component removal row and one removal row for each of its values.
7. Run the guard: `UPDATE network SET current_version_number = :new WHERE network_id = :id AND current_version_number = :expected`. `:expected` is the version number that `expected_version_id` names, when the caller gives one. An id that is not the exact text of a version number, such as `01` or `v1`, names no version, so `:expected` is 0, which no version holds, and the guard raises `VersionConflictError`. When the caller gives none, `:expected` is the current version that step 1 read under the lock, so the guard passes. Zero rows raises `VersionConflictError`, and the rollback removes everything above.
8. If the count reached N, insert a `keyframe` row for the new version, insert into it the row ids of the section 5 read of the new version, and set the version row's `keyframe_id` to it and `changes_since_keyframe` to zero. This holds whether or not step 7 made the version current.

`restored_from` and `copied_from` go on the version row as text, as the caller gives them, with no foreign key: the version a restore names, or the network a copy came from, can be deleted or renamed later. `add` takes none of steps 1, 2, 3 and 7. It inserts the network row with `current_version_number` = 1, so a committed network always has a current version, and the guard never compares against `NULL`. `UNIQUE (project_id, name)` refuses a second network of the same name, and the save raises `NetworkAlreadyExistsError`. Steps 4 to 6 then write version 1 with every value added, and version 1 gets a keyframe, as section 4.3 says.

Outputs need no special step. The model clears its results on every edit, so a submitted model after an edit holds no outputs, and step 6 writes one removal row for each output row in the parent. An unedited copy of a solved version still holds the parent's outputs, so the diff finds them unchanged and writes nothing for them. A model that brings its own outputs, such as an imported solved network, adds them in step 5 like any other value.

A save that changes one attribute of one component of an unsolved network writes one value row, one removal row and one version row, and no keyframe row until the count reaches N.

### 6.2 A run's save (`update` with a `SolveResult`)

1. Lock the network row, as in 6.1.
2. Insert the version row. `keyframe_id` is the parent's; `changes_since_keyframe` grows by the output rows removed and added.
3. Insert one removal row for each output row in the parent. This is "the parent with its outputs dropped" from the contract.
4. Insert the output rows from the output handover, as section 8 describes, with `is_output` true.
5. Run the same `UPDATE`, with the parent as `:expected`. Zero rows is not an error: the version stays in history, and the current version stays where the other writer put it.
6. Step 8 of 6.1, whether or not the `UPDATE` changed the row. A run's save that lost the race still gets a keyframe when its count reaches N.

### 6.3 A person's series write (`update` with a `SeriesChange`)

Steps 1 and 4 of 6.1 come first: the lock, then the version row. Then one value row for each series the change names, from the staged parquet as section 8 describes, one removal row for each series it replaces or removes, and one removal row for each output row in the parent, because a series change is an edit. Then steps 7 and 8 of 6.1.

### 6.4 A slice of the time axis (`update` with a `TimestepsChange`)

A slice keeps the parent's timesteps at `keep_indices` and cuts every series to match. The series are arrays in PostgreSQL, so the cut happens there, and no number goes through Python or parquet.

1. Lock the network row and read the parent, as steps 1 and 2 of 6.1 do.
2. Check `keep_indices` against the parent's `timesteps`. An empty list, a list that is not strictly increasing, or an index past the end raises `ValueError`. Nothing is written before this check.
3. Insert the version row, as step 4 of 6.1 does. `timesteps` holds the parent's labels at the kept indexes. `status` is the caller's, or not run, and `metadata` is empty, because a slice is an edit.
4. For each input series in the parent, insert one value row that holds the kept values, and one removal row for the old row.
5. Insert one removal row for each output row in the parent.
6. Steps 7 and 8 of 6.1.

A scalar, a constant and a curve have no time axis, so a slice writes no row for them. An array has no index column, so building the new array renumbers the kept values from 0:

```sql
ARRAY(SELECT x.values[k.i + 1]
      FROM unnest(:keep_indices::int[]) WITH ORDINALITY AS k(i, n)
      ORDER BY k.n)
```

A PostgreSQL array counts from 1 and `keep_indices` counts from 0, so the expression adds 1.

### 6.5 A change of components (`update` with a `ComponentsChange`)

A change of components is the parent with its outputs dropped, the components it removes taken out, and each component it puts written in place of any the parent holds under that key. No number of a series is read.

1. Lock the network row and read the keys of the parent's rows, as `read_version_keys` reads them. Then read the value rows of the put components, each series named by its length.
2. Refuse, with `ComponentsChangeRefusedError` and before anything is written, a change that does not fit the parent. The error names each reason: for example, a change that removes a component the parent does not hold, or keeps a series that the parent does not hold as an input.
3. Insert the version row, as step 4 of 6.1 does. `status` is the caller's, or not run, and `metadata` is empty, because a change of components is an edit.
4. For each put component that the parent does not hold, insert one component row. For each value of a put component that differs from the parent's, insert one value row and one removal row for the old one.
5. Insert one removal row for each output row in the parent, for each row of a removed component, and for each input series of a put component's key that the put component does not keep.
6. For each kept series of another component, which is a renamed component's, copy its row under the put component's name. The copy runs inside the database.
7. Steps 7 and 8 of 6.1.

### 6.6 Deletes

- `delete_version(V)`: `V` has no children, because `ON DELETE RESTRICT` on the parent column refuses otherwise, and `V` is not current, because the contract refuses that while other versions exist. `ON DELETE CASCADE` from `version` removes the rows `V` added and the removals `V` made. The cascade also deletes the keyframe that is exact for `V`, if there is one: no other version points at it, because `V` has no children. There is no garbage job.
- `delete(network)`, and a project delete with `cascade`: `ON DELETE CASCADE` from `network`, in one transaction. The keyframes reference `network` with `ON DELETE CASCADE`, so the delete clears them.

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
| The input of a solve, `write_handover` | `COPY (SELECT ... FROM pg.value ...) TO 'series.parquet'`, with the conditions of section 5 for the rows in a version, plus the topology JSON built from the component rows and the scalar values. |
| The output of a solve | `INSERT INTO pg.staging_value SELECT ..., list(value ORDER BY timestep_index) FROM read_parquet('series.parquet') GROUP BY component_type, component_name, attribute` |
| A person's series write | The same, from the staged parquet. |

The application talks to PostgreSQL through asyncpg, the driver of section 3, and DuckDB talks to it through its own connection. Two connections cannot share one transaction, so the two parquet-to-PostgreSQL crossings go through a staging table. DuckDB loads the rows into `staging_value`, keyed by the attempt id or the staging id, in its own transaction. The application's transaction then moves them with `INSERT ... SELECT` beside the version row and the guard of section 7. A killed process leaves stale staging rows, and the next save for the same key removes them first.

## 9. Search

This epic builds no search. This section designs one search for a later part, which builds it when a route needs it: which versions, in any network, hold a value that matches a condition. That part also tests the search across branches. Parity with the searches tz-core serves is not a goal of this epic. A later part adds each of those searches when a route needs it.

A condition applies to one attribute's value, such as `p_nom > 500` or `carrier = 'gas'`. Section 4.2 gives each attribute value its own row with the value in a typed column, so a condition is an index condition on that column and not a scan of a JSON document for each component. The condition runs on the value rows and finds each distinct row once. A condition on a number reads the `(attribute, number_value)` index, and a condition on a text reads the `(attribute, text_value)` index. A condition on a boolean reads the rows of its attribute through the first column of either index. A value that changed 300 times is 300 rows. Then the GIN index on `ancestors` maps each row to the versions that hold it: every version of the same network that descends from the version that added it, minus every version that descends from one of its removals.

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

The rows visited are the distinct rows that match the condition, plus one index lookup for each version in the answer. The time to answer does not grow with the number of versions that exist. A backend that copied every value for each version would test the condition once for each copy, so there the rows visited would be versions times values. The same query with `attribute = 'p_nom_opt'` searches an output scalar; an output row is a value row.

## 10. Series rows: arrays in PostgreSQL now, parquet as a possible later move

A series row is a value row with `value_kind = 'series'`: its `values` column holds one number for each timestep, 8,760 numbers for an hourly year, about 70 KB. Every other value row holds a scalar, a constant or a curve, and is about 100 bytes. The series rows are therefore almost all of the bytes, and they are the only rows that the handovers read in bulk. Where the series rows live is the one storage choice with a real alternative. The decision is option A below, arrays in PostgreSQL. Option B, parquet in the object store through pg_lake, is recorded here as a possible later move, not a planned one: the design allows it, and pg_lake does not look mature yet. The choice applies to input series and output series alike, because the deciding fact is the size of the row, not who wrote it.

The two options:

- **Option A, arrays in PostgreSQL.** Section 4.2 as written: one `value` table, with every series in a `float8[]` column.
- **Option B, parquet in the object store through pg_lake.** The series rows move to a second physical table with the same columns, `USING iceberg WITH (partition_by = 'network_id, added_in')`. Its data is parquet files in the bucket, one set for each version that added series; PostgreSQL holds the catalog. The scalar, constant and curve rows stay in the heap table. A view over both presents the one logical `value` table of section 4.2.

Under both options, sections 4 to 9 hold as written. Only the physical home of the series rows changes.

Input and output series differ in volume, not in treatment. An input series is shared across versions through lineage, so a network's input series are stored once until someone changes them: 140 MB at the sizes of section 13, once. An output series is written by every solve: 560 MB for each solved version. Option B moves both, and the saving is almost all outputs.

| | Option A, arrays in PostgreSQL | Option B, parquet through pg_lake |
|---|---|---|
| What it needs | Nothing beyond PostgreSQL. | A self-managed PostgreSQL built with the pg_lake extensions, the `pgduck_server` sidecar process, and an S3-compatible store in every environment, including each developer's machine and CI. Cloud SQL cannot run it. |
| A run's save, and a person's series write | DuckDB reads the handover parquet and inserts array rows: 8,000 rows and 560 MB for a solve, at the sizes of section 13. | One `INSERT ... SELECT` from the handover object, file to file, inside PostgreSQL. |
| `write_handover` | DuckDB reads the arrays over the wire and writes the parquet. | One `COPY ... TO`, file to file. |
| A read of the series of many versions at once | Slow. 50 versions of 1,000 hourly series unnest 438 million numbers. | Fast. DuckDB reads only the columns and the version partitions it needs. |
| Storage | 560 MB for each solved version as raw floats; PostgreSQL compresses floats poorly. | Parquet compresses smooth series about three to five times. |
| ACID | One table, one transaction, foreign keys throughout. | One transaction, as pg_lake documents: the Iceberg metadata and the catalog commit together, and an abort leaves the new files unreferenced. No foreign key from an Iceberg table, so the code removes a version's series rows in the same transaction as the version. |
| Risk | None new. | pg_lake has been open source since November 2025, from Crunchy Data's older product. Two processes to operate. The hosting decision in #458 must allow a self-managed PostgreSQL. |

Option A is the decision. It needs nothing beyond PostgreSQL, and the hosting decision in #458 is still open, so nothing yet justifies a custom PostgreSQL in every environment.

Option B stays recorded as a possible later move, not a planned one. pg_lake has been open source only since November 2025 and does not look mature yet. It buys cheaper storage, file-to-file handovers, and fast reads of the series of many versions at once. It costs the operation of the pg_lake extensions and the `pgduck_server` sidecar everywhere, and a hosting choice that allows them. The move changes this section only: the series rows go to the second physical table, the view keeps the logical `value` table, and sections 4 to 9 hold as written. Two events would reopen the choice: a search that reads the series of many versions at once becomes a requirement, or the volume of output series makes PostgreSQL storage the main running cost.

## 11. Configuration, dependencies, migrations

- `WarehouseKind.POSTGRESQL`, and `StorageConfig.warehouse_url` for the `postgresql+asyncpg://` URL. The part after the plus sign names the driver.
- The contract's `VersionId` for this backend is the version number as text: `"7"`. It is unique within a network, which is all `get_version` and the run store need, because both key a version by its network as well.
- New dependency: `asyncpg`, the PostgreSQL driver for Python that section 3 defines. SQLAlchemy needs a driver for each engine; Python's standard library has one for SQLite and none for PostgreSQL. SQLAlchemy and Alembic are already in the `sqlite` extra. A new extra, `postgresql`, holds all three. DuckDB's `postgres` extension downloads on first `INSTALL`, so the release image must bundle it.
- One Alembic environment serves the warehouse and the run store, because both live in this database once part 7 of section 14 moves the run store. Only migrations create and change the schema.
- The run store moves to the same PostgreSQL database, in part 7 of section 14. For the git and JSON warehouses it stays on SQLite, and `build_run_store` chooses by the warehouse kind.

### 11.1 The engine's settings

`build_engine` sets these values. Each value except `pool_pre_ping` is a key of the `storage.postgresql_limits` group in the config document, and the table gives its default. `StorageConfig` refuses the group unless `warehouse_kind` is `POSTGRESQL`.

```json
{
  "storage": {
    "warehouse_kind": "POSTGRESQL",
    "warehouse_url": "postgresql+asyncpg://db.internal/composer",
    "postgresql_limits": {"pool_size": 20, "command_timeout_seconds": 120}
  }
}
```

| Key | Default | Reason |
|---|---|---|
| (`pool_pre_ping`, not configurable) | on | The pool tests a connection before it gives it to a call. A restart or a failover closes each pooled connection, and the test replaces it at its next checkout, so an idle stale connection fails no request. A call already running when the server restarts still fails. The cost is one round trip for each checkout. |
| `pool_size` | 10 | The connections that stay open while idle. Several processes fit under the default `max_connections` of 100. |
| `max_overflow` | 40 | The pool holds 50 connections in a burst: one for each of the 40 AnyIO worker threads, and 10 for the runner's workers. |
| `connect_timeout_seconds` (asyncpg `timeout`) | 10 seconds | A server that does not answer in this time is down or cut off. The asyncpg default is 60 seconds. The migration at start obeys it too. |
| `command_timeout_seconds` (asyncpg `command_timeout`) | 60 seconds | Longer than one statement of a call. It ends a statement that waits on a lock or on a lost server. The test before use obeys it too. |
| `call_timeout_seconds` (one call of the sync form) | 300 seconds | `EventLoopThread` cancels a call that runs longer. It ends a call that waits on something the driver's limits do not cover. |

The warehouse, the run store and the import store that `build_persistence` builds share one engine, so these values size one pool for the process. `build_warehouse`, `build_run_store` and `build_import_store` called alone each start an engine of their own.

A solve's publish holds the advisory lock on its attempt for the whole call. It holds that lock on a connection that a second engine opens outside the pool, with the same connect and command timeouts. The second engine starts and stops with the first. A publish therefore needs one pooled connection, and a pool of one still serves it. The server needs one more connection for each publish that runs.

When a call of the sync form passes a limit, it raises `StorageTimeoutError`, a subclass of `TimeoutError`. The cause holds the timeout that the driver or the wait raised.

This part leaves three items to a later part:

- The async form raises the builtin `TimeoutError`, because only `EventLoopThread` changes the type. No caller uses the async form yet.
- A wait for a pooled connection that passes SQLAlchemy's `pool_timeout` of 30 seconds raises `sqlalchemy.exc.TimeoutError`. The pool of 50 makes this wait rare.
- `tz_ps_http` maps no status to `StorageTimeoutError`, so a route answers 500. A 503 with a `Retry-After` header is the likely mapping.

## 12. Tests

**Contract.** The suites run against PostgreSQL through the `_both_warehouses` fixture, with `keeps_every_version=True`, through the sync wrappers of the async ports. CI runs an embedded PostgreSQL package on every runner, Linux and Windows alike; part 2 of section 14 chooses the package. One async smoke test for each backend calls the async form directly. The suites include `test_warehouse_series_change.py` and `test_warehouse_timesteps_change.py`, so a slice is refused, cut and renumbered as the other adapters do it.

**Lineage.** A read on each branch after a removal on one branch. The same row removed on two branches. A keyframe boundary: the version before, the keyframe, and the version after read the same rows. `delete_version` of a version that owns a keyframe. A save that changes one attribute of an unsolved network writes exactly three rows. An unedited copy of a solved version writes one version row and nothing else, and reads back with the results. A solve writes one removal row for each of the parent's outputs. Two networks with the same version numbers never see each other's rows.

**Keyframes.** Every keyframe equals the lineage read from the root of the version it is exact for, after every kind of save, and still does after a thousand later saves. The first version gets a keyframe. A save whose count reaches N writes one, a run's save that lost the race included. A read of the current version equals its lineage read from the root.

**Concurrency.** `test_concurrent_writes.py` runs as is, against real concurrent transactions. Two new tests: a run's save and a person's save that race on the same parent; and two saves that race for the next version number.

**Performance.** These assert on scaling, not on milliseconds, so they pass on any machine. Each builds a network of 1,000 components with 2,000 series, then measures:

| Test | Asserts |
|---|---|
| A read of the current version after 10 versions and after 1,000 versions of one-attribute edits | The second takes at most twice the first. |
| A read of version 10 after 1,000 later versions | The same bound. An old version does not get slower as history grows. This is the keyframe test, and it tunes N. |
| The section 9 search, once a part builds it, with 1 network and with 100 networks of 100 versions each | Grows with the matches, not with the versions: at most ten times, for a hundred times the versions. |
| A person's save of one attribute, against a network with 10 versions and with 1,000 | Flat. |
| A run's save of 8,000 output series | Under a fixed budget, measured on the CI runner and recorded in the test. |
| Database size after 100 solved versions, from `pg_total_relation_size` | Inputs stay under 10 MB; outputs grow linearly and nothing else does. |

No part of this epic adds them. A nightly job will run them later, because each takes minutes.

## 13. Sizes

The numbers in this document rest on these estimates, not yet confirmed against a real network: 10,000 components with about 20 explicit attributes each, 2,000 input series and 8,000 output series of 8,760 values, and hundreds of versions for each network. The ratio of input to output series follows the PyPSA registry, where 59 input attributes and 81 output attributes can carry a series, and a solve fills most output series of every component.

| Operation | Rows written or visited |
|---|---|
| A person's save of one attribute, unsolved network | 3 rows, and a keyframe once every N changes |
| A person's edit of a solved network | 3 rows, plus one removal row for each of the parent's 8,000 outputs |
| A slice of the time axis | One value row and one removal row for each of the 2,000 input series, and one removal row for each of the parent's 8,000 outputs |
| A bulk save that changes every value of 10,000 components | About 200,000 rows, and a keyframe of the same size |
| A run's save | The version row, 8,000 removal rows for the parent's outputs, and 8,000 output rows, 560 MB as raw floats |
| A read of any version, the current one included | About 200,000 keyframe rows plus at most N changes |
| 100 solved versions | 56 GB of outputs as arrays; inputs shared, a few hundred MB |

## 14. Build order, for the epic

1. Async forms of the warehouse ports and the run store port, with the sync forms as wrappers, and async wrappers over the git, JSON and SQLite adapters.
2. The spine, config, migrations, the driver, the embedded PostgreSQL for tests, and `ProjectWarehouse` on PostgreSQL through the contract suite.
   - Then the engine's settings of section 11.1 (#847): test a pooled connection before use, so a connection a restart left stale costs no request; limit the time to connect, the time of one command and the time of one call; and size the pool for the 40 AnyIO worker threads.
3. `NetworkWarehouse` with lineage reads, the first keyframe and a person's save; no series.
4. Value rows for series, the handover crossings, a run's save, `write_handover`, `SeriesChange` and `TimestepsChange`.
5. Keyframes and `delete_version`. The performance tests of section 12 are left to a later nightly job.
6. Not built in this epic: the search of section 9, behind a port. A later part builds it when a route needs it.
7. The run store on PostgreSQL, in the same database and the same Alembic environment.
