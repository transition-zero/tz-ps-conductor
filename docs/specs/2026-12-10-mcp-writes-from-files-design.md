# MCP writes series and components from files and patterns

The decisions this spec cites by number are in the `## Decisions` section of epic #3414.

## Goal and scope

Building a network through the MCP server is slow because the client writes every value
inline. On 2026-12-10, a 14-bus PyPSA network with 130 components and 336 hourly
timesteps took 7.5 minutes from `create_project` to `solve_network`. The server spent
under 2 s of that saving the seven versions, and each save took 0.10–0.43 s. The gaps
between calls were 63 s for `add_components` and 65–136 s for each of four
`write_series` calls. That is the time the client spent writing values out as JSON tokens.

The feature takes the values out of the conversation:

- **`write_series` reads series from files** in the MCP import folder. Two formats are
  read:
  - the UI's wide CSV: a `timestep` column, then one column per component;
  - a Parquet file of the same shape.
- **`write_series` takes a pattern.** An entry may give `pattern` and an optional
  `scale` instead of `values`. The pattern is repeated across the time axis and
  multiplied by `scale`.
- **`add_components` reads components from files.** Each file is a CSV of one type, with
  one row per component and one column per attribute.
- **The tool descriptions, the server instructions and the `build_network_from_csvs`
  prompt say how to use them:** write the files with a script when the client can, or
  pass the user's own file as it stands when it already has the wide shape, and otherwise
  send the values inline. A pattern is for values that truly repeat, such as a daily
  profile or a constant.

Each call still saves one version and still takes `expected_version_id`. Decision 15
settles how the files are named in a call, and how a call that mixes files and inline
entries is read.

Left out:

- **The HTTP API, the OpenAPI contract, the SDK and the frontend do not change.** Patterns
  stay MCP-only (decision 14).
- **No file is read from anywhere but the import folder.** This is already the rule for
  every MCP file read (`docs/specs/2026-11-03-mcp-server-design.md:399-411`).
- **A series still goes through `write_series`,** never through a component file.
- **The stored format does not change.**

## Why this is not trivial

**The MCP tool sends Python floats today, so a file read needs another path.**
- `SeriesToWrite` is `{type, attribute, component, values}`
  (`backend/libs/tz_ps_http/src/tz_ps_http/mcp/server.py:198-202`).
- `_build_series_patch` nests the entries into a dict (`server.py:797-811`).
- `Project.write_series` takes `Iterable[bytes] | SeriesPatch`
  (`backend/src/tz_ps_conductor/project.py:1277-1296`). A mapping is dumped to one JSON
  chunk (`series_patch.py:303-307`), so every value has already been a Python float. A
  year of series for thousands of components read from a file must not take that path
  (`backend/CLAUDE.md`, "Handover & object store").

**The series write path is fed through one staging step, which reads JSON alone.**
`Project.write_series` calls `build_series_change(key, staging, content, item)`
(`project.py:1336-1339`), which stages a mapping or a JSON byte stream
(`series_patch.py:180-210`). Every inline series and every file in one call must go
through that one staging step, so the step needs a second kind of input (decision 16).
Staging refuses a change that names no series (`series_patch.py:350-351`).

**One JSON body cannot be fed in pieces.**
`iterate_series_lines` needs one object of the shape `{url_token: {attribute:
{component: [...]}}}` (`series_patch_lines.py:61-91`). It refuses anything after that
object: `validate_end`, `series_patch_lines.py:222-224`. A file has to reach DuckDB as
staged series lines, or as one well-formed body, but not as bodies joined end to end.

**DuckDB does not keep a CSV's row order.**
- Every connection sets `preserve_insertion_order=false`
  (`backend/libs/tz_ps_duckdb_filesystem/src/tz_ps_duckdb_filesystem/connection_settings.py:11`).
  So "the rows are the axis, in order" cannot rest on the order `read_csv` returns.
- Parquet has `file_row_number`.
- A join from each label to its axis position writes the right values, but it cannot
  see a file whose rows are out of order. Checking the order needs each row's position in
  the file (decision 8).

**DuckDB matches column names without regard to case.** A file read with its first row as
the header could therefore mix up `Load` and `load`. The reader avoids this (decision 9):
it reads the header with Python's `csv` from its own copy of the file, DuckDB skips that
row, and each name is kept by its column position.

**A wide file runs the other way from a series.** A wide file holds one row per
timestep, and a series line holds one series. Turning one into the other in Python holds
every cell, which argues for DuckDB's `UNPIVOT`.

**DuckDB's memory limit is the conductor's.**
- Every DuckDB connection opens through `open_limited_connection(limits)`
  (`series_patch.py:309-328`).
- Its `DuckdbLimits` arrive on `SeriesChangeStaging` (`series_patch.py:150-160`), which
  the root builds (`dependencies.py:398-399`).
- `tz_ps_http` holds no limits, and does not import duckdb
  (`libs/tz_ps_http/pyproject.toml:6-20`).
- The transport must never see parquet (`series_patch.py:5-7`).

**A file the UI exports may not read back as it stands.**
- Its headers and labels may carry a leading `'`, the formula guard
  (`series_csv.py:33,85-95`).
- Its template file has empty cells (`series_csv.py:110-113`).
- Its headers carry a ` [unit]` suffix (`series_csv.py:98-99`).

**No backend code converts a text cell to an attribute's declared type.**
- The frontend does it, in `readCell` (`frontend/src/features/components/import-plan.ts:384-425`)
  and `parseValue` (`frontend/src/features/components/utils.ts:1087-1132`).
- The backend has `ValueType` (BOOL/INT/FLOAT/STRING) on `ParameterType`
  (`libs/tz_ps_models/src/tz_ps_models/parameter.py:81-91,209-260`).
- MCP `_build_create` passes `attributes` through as `Any` (`mcp/edit_tools.py:319-331`).

**Nothing caps a series write or a component batch today.**
- The MCP time axis is capped at `MAX_TIMESTEPS = 100_000` (`mcp/time_axis.py:18,161`),
  but a network created over HTTP takes a timestep list with no cap
  (`tz_ps_http/schemas.py:280,319`). So the axis length does not bound a series file on
  every network.
- The MCP response cap (`mcp/config.py:19,45`) is the only other cap.
- The UI's `MAX_ROWS = 5000` is a frontend constant (`import-plan.ts:43`).

**The number test the series write uses reads JSON values, not text.** `_NUMBER_OF_VALUE`
(`series_patch.py:99-102`) tells a JSON number from a JSON string, and takes three string
sentinels. A CSV cell read as `VARCHAR` needs its own rule for the numbers, the sentinels
and the blanks it accepts. Those rules must accept what the UI writes: `Infinity`,
`-Infinity` and `NaN` (`series_csv.py:71-75`).

**Parquet adds no dependency.**
- DuckDB reads Parquet itself, and `duckdb` is already a runtime dependency of
  `tz-ps-datawarehouse` (`libs/tz_ps_datawarehouse/pyproject.toml:18`).
- pyarrow arrives only through pypsa.

## Changes by package

- `backend/src/tz_ps_conductor`:
  - a wide series file reader, CSV and Parquet, that stages a file's series in DuckDB
    under the conductor's `DuckdbLimits` and feeds `Project.write_series`;
  - a component file reader that converts each cell by its declared type and builds
    `ComponentEdit`s;
  - new error types.
- `backend/libs/tz_ps_http/src/tz_ps_http/mcp`:
  - `write_series` takes `pattern`/`scale` and `files`;
  - `add_components` takes `files`;
  - each file path is checked with `validate_path_in_folder` (`mcp/paths.py:8-16`);
  - the tool descriptions, `_build_instructions` (`server.py:625`) and the
    `build_network_from_csvs` prompt (`mcp/prompts.py:28-50`) are updated;
  - the new conductor errors are added to the refusals (`tool_support.py:74-88`).
- `docs/specs/2026-12-10-mcp-writes-from-files-design.md`: the spec, with rung 1.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A pattern is repeated across the axis and scaled, and one longer than the axis is refused | `libs/tz_ps_http/tests/test_build_networks.py`: `write_series` through the MCP client, then the values read back |
| An entry with both `values` and `pattern` is refused | the same file |
| A wide CSV writes each column as one component's series, in one version | `backend/tests` reader tests, and `tests/features/mcp_server.feature` |
| A Parquet file of the same shape writes the same series | the same scenario, run with Parquet |
| A misaligned timestep, a cell that is not a number, an unknown component or a series named twice is refused, and nothing is written | reader tests, and `test_build_networks.py` through the MCP client |
| A path outside the import folder is refused before the file is read | `test_build_networks.py`, as `test_time_axis.py:184` does for a timestep CSV and `test_build_networks.py:233` for a network file |
| Rows out of order, two headers naming one component, and names differing only by case each behave as decisions 8 and 9 say | reader tests in `backend/tests` |
| A file the UI's `series:csv` read exports reads back as unchanged (decision 11) | `backend/tests`: `read_series_csv`, then the reader writes no version |
| A wide file of about ten million values holds no Python float per value | a memory test like `tests/test_series_patch_memory.py` |
| A component CSV adds its rows in one version with the inline components, and a cell that does not convert is refused, naming its row and column | conductor reader tests, and `test_build_networks.py` |
| A network is built from a component CSV and a series CSV, then solved, and a refused row adds none of the file's components | `tests/features/mcp_server.feature` |
| The instructions and the prompt tell a client to write a file with a script, or pass the user's own file, otherwise send values or components inline, and to use a pattern only for values that repeat | `libs/tz_ps_http/tests/test_mcp_reference.py` and `test_mcp_tools.py` |
