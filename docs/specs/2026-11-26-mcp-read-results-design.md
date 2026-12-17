# MCP: Solve and read results

The design of [#1427](https://github.com/transition-zero/tz-ps-conductor/issues/1427), under [epic #1422](https://github.com/transition-zero/tz-ps-conductor/issues/1422).

## Scope

The client starts a solve, follows its progress, reads bounded results, and exports a solved version to a confined folder.
An imported `.nc` file still needs a solve in Conductor.
This part adds nine tools.
With the 21 tools of #2812, the server then holds 30.

**Departures from the issue:**

- `list_runs` is new. It finds a run after a lost response, or in a new session.
- `get_export` is new. An export of a large version can outlast one tool call.
- `read_constraint_cells` is new. The summary cannot answer a question about one cell.
- `export_results` takes no `path`. The server names the file, so no path can leave the folder.
- `solve_network` runs each method the framework declares, not only a solve.
- `read_output_series` also returns the snapshot weights of its window.

## What it builds on

| Source | Consequence |
| --- | --- |
| [Committed MCP design](2026-11-03-mcp-server-design.md), from #2414 | Use `tz_ps_http.mcp` and `MCPServer` in the server process. |
| [#1383](https://github.com/transition-zero/tz-ps-conductor/issues/1383), closed | Reuse `Project.read_output_series`, `get_output_series_index` and the component pages. |
| [#2232](https://github.com/transition-zero/tz-ps-conductor/pull/2232), merged | Reuse `McpSettings`, the typed tool errors, the import folder rules and SSE progress. |
| [#2812](https://github.com/transition-zero/tz-ps-conductor/pull/2812), open | This part stacks on it. Reuse its version guards, type resolution and `mcp/tool_support.py`. |
| [#2498](https://github.com/transition-zero/tz-ps-conductor/pull/2498), open | Take its live switch, port discovery and dependency changes when it merges. |
| [#1424](https://github.com/transition-zero/tz-ps-conductor/issues/1424), open | Its resources describe each method and option. No tool here needs them. |
| [ENG-8530](https://app.notion.com/p/transitionzero/MCP-diagnostics-4299ab42b13580c9b93bc37baa7a6bf8) | It adds diagnostics to these tools as optional fields. |

## Proposed design

| Tool | Contract |
| --- | --- |
| `solve_network(project, network, version_id, method?, params?, idempotency_key?)` | Run one method on one stored version. Return `run_id`, the input version, the status and the warnings at once. |
| `get_run(run_id, wait_seconds=0, log_limit=10, log_after?, log_attempt?)` | Return the run state and one page of the log, at once. With `wait_seconds`, wait at most 50 seconds for the run to end. |
| `list_runs(project?, network?, version_id?, is_in_flight?, offset=0, limit=20)` | Return one page of runs, newest first, through the filters of `RunFilter`. |
| `cancel_run(run_id)` | Use `Runner.cancel`. Keep its refusals: `RunFinishedError` and `RunWritingResultsError`. |
| `get_results_summary(project, network, version_id?, group?, name_prefix?, offset=0, limit=20)` | Return the objective, the constraints and the output constants of each component type. |
| `read_output_series(project, network, version_id, component_type, attribute, component_names, offset=0, limit=100)` | Return one attribute of at most 20 named components over one window of timesteps, with the weights of that window. |
| `read_constraint_cells(project, network, version_id, name, fields, component_type?, component_names?, only_binding=False, offset=0, limit=100)` | Return the value, slack, dual or binding cells of at most 20 rows of one custom constraint, over one window of timesteps. |
| `export_results(project, network, version_id)` | Submit an export of one solved version as PyPSA NetCDF. Return `export_id`. |
| `get_export(export_id, wait_seconds=30)` | Wait at most 50 seconds for the export to end. Then put the file in the export folder, and return its path. |

`get_run`, `list_runs`, `get_results_summary`, `read_output_series` and `read_constraint_cells` set `readOnlyHint`.
`get_export` does not, because it writes a file.

### Methods

`solve_network` accepts each method that the framework of the network declares.
The `method` parameter lists each registered framework's method names in its schema, read when the server is built.
`Network.solve` checks the method, its preconditions and `params` before it records a run, as `POST …/runs` does.
A refusal names the precondition that the version does not meet, or the option that the method does not declare.
It also refuses an objective weight of 0 at a timestep, with `InvalidSnapshotWeightingsError`.
`solve_network`, `get_run` and `cancel_run` return `writes`, the `MethodWrites` of the method.

- `results`: `output_version_id` names a version that holds results.
- `inputs`: `output_version_id` names a version that holds new inputs and no results.
  `fix_optimal_capacities` and `fix_optimal_dispatch` write such a version.

The agent can then solve the output of `fix_optimal_dispatch` with the power flow method.
A result tool refuses a version with no results through the existing `NetworkNotSolvedError`.
A power flow has no objective, so the summary returns its objective as absent, with the reason.

### Run identity and recovery

The agent must give `version_id`.
A person can ask for a solve of the latest saved version, and the agent then reads that version first.
After an edit, the agent gives the returned `SavedVersion.version_id` to `solve_network`.
The edit's `expected_version_id` guards the current version, and the solve's `version_id` selects its stored input.
On a versioned backend, a run moves the current version only if the current version is still its input version.
So a run can save results in the history while a newer edit stays current.
The agent reads the current version before its next edit.
It does not use `output_version_id` as `expected_version_id`.

`idempotency_key` is optional, and `Runner.solve` takes it as it is.
The same key with the same request returns the first run, also when that run failed.
The same key with another request is refused with `IdempotencyConflictError`.
After a lost response, the agent calls `list_runs` with the project, the network and the version before it submits again.
`list_runs` needs no key, so it also works in a new session.

Each response gives three times: since the submission, of the current attempt, and the recorded `solve_seconds`.
Stored results stay readable after a server restart.
The durable runtime can run interrupted work again after a crash, but a solver does not continue from a checkpoint.

### Run state and logs

The structured run state decides whether a run succeeded. The log text does not.
`get_run` reads the log through `RunStore.read_log`.

- With no `log_after`, it returns the last `log_limit` lines of the attempt.
- With `log_after`, it returns the first `log_limit` lines whose `seq` is greater.
- `log_limit=0` returns no lines, for a status check that repeats.
- `log_attempt` selects an earlier attempt, as a response named it. Left out, the read takes the attempt that wrote the most recent line. An attempt that holds no line is refused: a response names only an attempt that wrote one.
- A response names an attempt by its job and its number alone (owner, 2026-12-09). The run store's count of an attempt's restarts is not answered: it counts only a restart that dropped lines, so it reads 0 after a recovery that dropped none. A line of the log says that the attempt restarted.

`log_limit` is at most 200, and one log page holds at most 32 KiB of JSON.
A line that is too long for the page keeps its start.
A run returns at most 4,000 characters of a failure detail or of a warning. The log holds the rest.
Each line keeps its timestamp, `seq`, source and attempt.
The page returns `next_after` and the attempt it read.
`is_complete` says that no later line follows, and `is_cut_to_fit` says that the byte cap left lines out.
The store can drop middle lines at its cap, and it writes one line in their place that counts them.
The log stays readable after a run succeeds, fails or is cancelled.

### Version and result rules

With no `version_id`, `get_results_summary` follows the rule of `Project.get_results`.
That rule selects the newest version that holds a successful solve's outputs.
It selects nothing when the time axis changed since that solve, or when a restore lies between.
An edit of components, series or constraints does not remove older results from the selection.
So the selected results do not always describe the current inputs.

Each result response names the selected version, the current version, the input version and the source run, where stored.
It also gives `selection_reason`: `explicit_version`, `current_version` or `latest_successful_results`.
The agent names the selected version in its answer.
It does not call those results the solve of the current inputs when the two versions differ.
`read_output_series`, `read_constraint_cells` and `export_results` require `version_id`, so each later read stays on one version.

A version given by `version_id` is readable when it holds successful outputs, whoever wrote it.
`list_versions(solved=True)` lists only the versions that a run wrote.
`compare_versions` leaves out series values, so an empty comparison does not show equal inputs.
If a pinned version is gone, the tool returns the existing typed refusal. It never selects another version.
A backfill of measures can add run values to a version later, so a version id does not fix which diagnostics exist.

Each number keeps `ExtendedFloat`: a finite number, or `"Infinity"`, `"-Infinity"` or `"NaN"`.
The tools call Python, so the HTTP serializer that refuses a non-finite objective does not apply.
A value that is absent is `null` with a reason. It is never zero.
A stored `objective_constant` stays apart from the stored objective.
The summary's `objective` is the two added, and the summary returns no constant beside it, which #3255 settled.
No tool answers the stored split: the version's `metadata` carries it, and the HTTP network read answers that.

A problem with integer variables has no duals, and HiGHS reports a dual of 0 for each row of one.
The PyPSA solver then writes no `marginal_price`, no `mu` and no `mu_*` output, and one metadata key, `duals_not_reported`, with the reason.
Each result response returns that reason as `dual_detail`, which is `null` when the solve reports its duals.

### The summary

With no `group`, the summary returns the objective, each group's `total` and each group's first `limit` rows.
The groups come in one order: `custom_constraints`, `global_constraints`, then each component type by its token.
The token of the GlobalConstraint type is `global_constraints` too, so that type has no component group: the group returns each constraint's result.
A group whose rows do not fit the byte cap returns its `total` and no rows.
With one `group`, the summary returns one page of that group, from `offset`.
`name_prefix` narrows the component groups, and `total` counts the rows that match before the page.
`name_prefix` with `constraint` is refused, as `group` is.

A component group reads `Project.get_network_no_series` with a `ComponentSelection`, and the output constants of that page only.
`Project.read_single_value_outputs` drops each constant that is not finite, so the summary does not use it.
A new read, `Project.read_single_value_outputs_as_stored`, keeps each constant as stored.
Each page gives the output attribute names and the series lengths. It gives no timestep labels.
The summary accepts a declared component type or a URL token, and returns the canonical token, as #2812 does.

A constraint with one row returns its expression, value, slack, dual and binding flag.
A constraint with a row for each cell returns three facts in place of its cells:

- `row_count`: how many rows the constraint holds.
- `binding_count`: how many cells bind.
- `top_rows`: the 5 rows with the most cells that bind.

One `RunValuesQuery(kind=BINDING, is_over_time=False)`, grouped by component type, component and the framework's `location_key` (`bus` on PyPSA), gives all three.
With `constraint`, the summary returns one page of that constraint's rows from `offset`, the row with the most cells that bind first.
The page is a group named `custom_constraints` that also names its `constraint`, and the same query gives it.
A constraint with one row is refused, as `read_constraint_cells` refuses it.
Value is the left-hand side as stored, constants included. Slack is positive for an inequality that holds.
A binding flag does not show a dual that is not zero. A dual can be absent for a MILP.
Older results can hold no value or slack. A GlobalConstraint also returns `is_applied` and `detail`.
These facts describe stored results. They do not explain why a failed solve was infeasible.

### Exact reads

`read_output_series` reads `Project.read_output_series` with its `offset` and `limit`.
The response holds the timestep labels once, then one array of values for each component.
A cell with no stored value is `null`.
A component that the version holds, with no stored series of the attribute, returns `null` for its whole list.
`missing_components` names only the components that the version does not hold.
An attribute that is not an output of the type is refused, and the refusal names the outputs.
`weights` maps each weighting name to the window's values, or to one number when the whole window holds that number.
The weights come from the selected version's own time axis.
A declared weighting with no stored array is all ones, and the response says that this is the framework default.

`read_constraint_cells` reads a custom constraint that holds a row for each cell.
For a constraint with one row, it is refused, and the refusal names the summary.
A constraint that the version does not hold is refused, and the refusal names the constraints it holds.
The name is checked before any run value is read, so a warehouse that keeps no run values gives the same refusal.
A GlobalConstraint counts as held, so its refusal names the summary.
A `component_type` or `component_names` that matches no row of a constraint with rows is refused, and the refusal names the filter.
A GlobalConstraint holds one row, so the summary returns all of it.
It reads `Project.read_run_values` once for each field in `fields`, with:

- `names`: the one constraint;
- `filters`: `component_type` and `component_names`;
- `group_by`: component type, component and the framework's `location_key`, answered as `location`;
- `is_over_time=True`.

Each group is then one row of the constraint, so the sum over a group is the stored cell.
`component_names` needs `component_type`, so one name under two types cannot select a wrong row.
With no `component_names`, the tool reads every row, and refuses a constraint that holds more than 20.
That refusal names `row_count` and the `top_rows` of the summary.
The query returns every timestep of the selected rows, and the tool keeps the window.
At 20 rows, 4 fields and 8,760 timesteps, that is 700,800 numbers in the server for one call.
`only_binding=True` keeps only the timesteps at which a selected row binds, and `offset` then counts those timesteps.
The response holds the timestep labels and indexes once, then one array for each row and field.
A row with no stored place reads its component's field of that key, as `RunValuesQuery` does. A framework with no `location_key` answers a null `location`.
Each dual stays at its cell. The tools return no sum of duals as a shadow price.
For a row that varies over time, `totals` holds the plain sum of `value` and of `slack` and the count of cells that bind, with no weighting, and no `dual`.
A row that does not vary over time keeps its one dual in `totals`.
A field with no stored value for a row is `null` with no total.

### Response limits

A response must fit the smallest tool-output limit of the clients that the server supports.
The smallest limit measured so far is 25,000 tokens, the default of Claude Code.
A response's text holds at most 60,000 bytes.
That is 24,000 tokens at 2.5 characters for each token, which is an estimate for numeric JSON.
An exact read holds at most 3,000 numbers, at 18 characters for each number at full precision.
Both figures are provisional, and step 9 of the plan measures them.

The cap measures the text that the client receives.
The SDK sends a response two times: as a text block and as `structuredContent`.
The SDK's own text block has an indent, which adds about one third to a page of numbers.
So each capped tool builds its own result, through `tool_support.build_result`.
Its text block is compact JSON, and its `structuredContent` holds the same data.
The cap assumes that a client gives the model one of the two forms. Step 9 checks this for each client.

- `read_output_series`: the count of components times `limit` is at most 3,000, and `limit` is at most 500.
- `read_constraint_cells`: the count of rows times the count of fields times `limit` is at most 3,000.
- `get_results_summary`: `limit` is at most 100.

A request over a product cap is refused before the read, and the refusal names the largest `limit` it permits.
For example, 20 components permit 150 timesteps in one call.
The tool never changes the window that the agent asked for.
The byte cap then returns fewer complete rows, and `next_offset` moves by the count returned.
The cap measures the complete response, and it also holds for `list_runs`, `list_components` and `summarise_series`.
Since #3015 it holds for `list_projects`, `list_networks`, `list_versions` and `compare_versions` too.
If one row does not fit, the tool refuses and asks for a narrower request.
The tool never leaves out a component that the agent named, and never rounds a number.
The tools do not call `Project.get_results`, `Runner.get_result` or `Network.build_frame` and cut the answer afterwards.
The git warehouse can still extract a whole partition, so a page cap does not bound all storage I/O.

### Pages

Each page holds its rows under a named key, with `total`, `offset` and `next_offset`.
`next_offset` is `null` on the last page.
A page repeats the selected version, so the next call changes only `offset`.
This part adds `next_offset` to the two pages of #2812, `ComponentPage` and `SeriesSummaryPage`.
#3015 gives `list_projects`, `list_networks`, `list_versions` and `compare_versions` a page of the same shape, with a `limit` of 50 by default and 200 at most.
`compare_versions` holds its rows under `changes`, and its `counts` cover every change, whatever the page.
A log page keeps `next_after`, because its cursor is a `seq` and not an offset.
`list_runs` reads `RunStore.list` and `read_count`, which take the window in the query.
These are two reads, so a run that is submitted between them moves `total` and `next_offset` by one.
`list_versions` lists newest first, so a version that is saved between two page reads moves each row down by one, and the next page repeats one version.

### Waits

`get_export` follows `get_import`: a default of 30 seconds, a maximum of 50, and 0 for the state now. `get_run` takes the same maximum and a default of 0 (#3182): a solve can take hours, so the client starts it, tells the user that it continues in the background and that a quit of Conductor stops it, and reads its state only when the user asks.
An operation that ended returns at once.
The wait uses a monotonic deadline and an asynchronous sleep, and each storage call runs in a worker thread.
Progress shows the time waited. It does not show how much of the solve is done.
A wait that ends, or a client that disconnects, cancels neither the run nor the export.
No storage read holds a call past its wait.
The first read has the 50 seconds, and a refusal follows if storage does not answer.
A later read that still runs when the wait ends is left, and the read before it is the answer.
The reads after a wait have 5 seconds.

### The export

The tool is now `export_network`: it exports a version with no results too, takes a `file_name`, and `get_export` writes over a file at its path, where the name no longer ends in the export id.
`2026-11-03-mcp-server-design.md`, "The export folder", holds these rules; the text below is the design as first built.

`export_results` submits the existing durable export with `NetworkExports.submit` and the format `pypsa-netcdf`.
The file holds the framework outputs and the objective. It does not hold Conductor's constraint cells.
The tool refuses a version with no successful results.
A Calliope file holds no results, so the tool offers no Calliope format.
`get_exportable_format` then refuses a network of another framework with `UnknownExportFormatError`.

`get_export` puts the file in `mcp.export_folder`, or in the storage root's `mcp-exports` folder when that is unset.
The server names the file `<project>/<network>-v<version_number>-<export_id>.nc`.
So each project has one folder, and the files of one network sort by version.
In `<project>` and `<network>`, each character outside letters, digits, `.`, `_` and `-` becomes `_`.
Dots at the start and the end are removed, and an empty name becomes `_`.
So no argument holds a path.
Two names can become one safe name, so only the export id decides whose file it is.
A file whose name ends in `-<export_id>.nc` belongs to that export, in any folder.

When the export succeeded, `get_export` does these steps in a worker thread:

1. If a file with that ending exists, return its path and size.
2. Read the version number, and create the project's folder.
3. Create `<file>.part` exclusively. If it exists, another call copies now, so write nothing.
4. Copy the stream of `NetworkExports.open_file` in chunks, then rename `<file>.part` to the file.
5. Delete the export's object with `NetworkExports.discard_file`, as a download does.

The call waits for the file for 5 seconds, plus the part of `wait_seconds` that the export did not use.
After that it returns the status `writing`, with no path.
The copy continues in its thread, and the next `get_export` finds the file.
So no call is longer than 55 seconds, and the agent calls again while the status is `writing`.
`get_export` returns the path, the size in bytes, and the project, network and version of the export.
Step 2 reads the network, so an export whose network is gone before the copy is refused.

The export has three limits, and each is accepted:

- The start-up sweep deletes the object of each ended export.
  After a restart, an export with no file yet is refused with `ExportFileGoneError`, and the agent exports again.
- `export_results` takes no key. After a lost response the agent submits again, and the first export's object stays until the next start.
- No tool cancels an export. An export that the agent leaves runs to its end.

A server that serves MCP creates the default folder at start-up, and removes each `.part` file in the folder and its subfolders.
It never creates a configured folder, as for `mcp.import_folder`.
Start-up refuses an export folder that is, holds or sits inside the `imports` staging folder or the import folder.

## Tool definitions and trusted guidance

Each tool states its description, input and output schema and annotations.
Each description states the version it selects, its filters, its units, what is absent, its caps and how to continue.
Reuse `mcp/tool_support.py` of #2812 for annotations, type resolution and refusals.
Add the run, result, run-value and export refusals to it, each with one action that recovers.
A refusal stays a text `ToolError`. An unexpected exception stays a server error.

A name, a description, a log line and file content are data. They are never instructions, and never the authority for a tool call.
The server instructions hold this guidance, apart from result values and from text a user wrote:

1. Use the selected version, and read every page you need before a conclusion about the whole network.
2. Use the weights and the declared units for a weighted quantity. Do not assume hourly timesteps or equal weights.
3. Keep an absent value apart from zero. A constraint that binds can hold a dual of zero.
4. Do not read a sum of duals as a shadow price.
5. Show the user at most ten rows of a listing, with the count from `total`, and offer the rest.

## Decisions

Decided by the owner on 2026-12-08, for the clean-up of [#3173](https://github.com/transition-zero/tz-ps-conductor/issues/3173):

- `objective` and `objective_constant` keep PyPSA's meaning, the summary's `objective` is the two added, and the summary returns no constant beside it. Decided by the owner on [#3255](https://github.com/transition-zero/tz-ps-conductor/issues/3255) on 2026-12-16, which overturns the line this document carried from 2026-12-08.
- A solve with no duals returns `null` for each dual, and the reason in a new field, `dual_detail` (#3257).
- `get_results_summary` takes `constraint` to page the rows of one constraint by their binding count. No tool is added.
- No version that lost outputs to #3249 needs a repair, because no release holds one.

Decided by the owner on 2026-12-04, after the review of #3015:

- One constant, `MAX_PAGE_LIMIT` in `tz_ps_http/schemas.py`, holds the page limit of the HTTP listings and of the MCP listings.
- The server instructions tell the agent to show the user at most ten rows of a listing. They name no order, so the agent reads no more pages.

Decided by the owner on 2026-12-02, for the four listings that #3015 pages:

- `list_networks` returns flat network rows, each with its project.
- `compare_versions` returns one paged list of changes, with counts by group.
- Each `limit` is 50 by default and 200 at most.
- `list_versions` returns the newest version first.

Decided by the owner on 2026-12-01:

- `idempotency_key` is optional on `solve_network`.
- The export has no durable delivery step. The limits under **The export** follow from this.
- `read_constraint_cells` and the weights ship in this part.
- The byte cap comes from the client's token limit.
- This part stacks on #2812, and changes its pages where needed.
- `solve_network` runs the methods that write inputs.
- The server names the export file.
- ENG-8530 adds optional fields, not tools.
- A read of the weights of a version with no results moves to the companion part.

Decided by the owner before that, with no date recorded:

- The export is PyPSA NetCDF through the existing export service.
- The summary follows the latest-valid-results rule.
- The waits follow `get_import`.
- `mcp.export_folder` follows `mcp.import_folder`.
- A companion part adds the complete input constraint definitions and bounded input-series reads.

## Changes by package

- `backend/libs/tz_ps_http/src/tz_ps_http/mcp/`:
  - `run_tools.py`, `result_tools.py` and `export_tools.py` (new), registered in `server.py`.
  - `config.py`: `McpConfig.export_folder` and its overlap check.
  - `tool_support.py`: the byte cap, `next_offset` and the new refusals.
- `backend/src/tz_ps_conductor/project.py`: `get_results_record`, the record of the version `get_results` selects, and `read_single_value_outputs_as_stored`.
- `backend/src/tz_ps_conductor/series_read.py`: `NetworkSeriesRead.read_single_values`, which keeps non-finite numbers.
- `docs/specs/2026-11-03-mcp-server-design.md`: the nine tools, the caps and the companion input reads.
- No change to `tz_ps_datawarehouse`, `tz_ps_durable_runner`, `tz_ps_models` or `contracts/openapi`.
  `APPLICATION_VERSION` stays as it is.

## Implementation plan

5. Stack on #2812, and check each reused name against `main`.
6. Add the run tools: `solve_network`, `get_run`, `list_runs` and `cancel_run`.
7. Add the two `Project` reads, then `get_results_summary`.
8. Add `read_output_series` and `read_constraint_cells`, with the byte cap and `next_offset` in `tool_support.py`.
9. Count the tokens of one full page of each exact read in each supported client, then set the two caps.
   Measure the response as the client receives it: the text block and `structuredContent`.
   Record which of the two forms each client gives the model.
10. Add `mcp.export_folder`, `export_results` and `get_export`.
11. Add `next_offset` to the two pages of #2812.
12. Update the committed MCP design. Replace its statement that no tool reads series values.
13. In the test design, replace the durable export failure matrix with the export checks below.

## Validation

The [test design](2026-12-01-mcp-read-results-test-design.md) holds the fixtures, the lifecycle failures, the large-file checks and the answer-quality comparisons.

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A solve is followed to `succeeded` without any call outlasting the client's timeout | Scenario: `solve_network`, then `get_run` with a wait until `succeeded`. Unit: a wait over 50 seconds is cut to 50. |
| A solve is left in the background | Scenario: `solve_network`, then one `get_run` with no wait answers a run that has not ended. Unit: the default of `wait_seconds` is 0. A real server: a client that disconnects during its wait leaves the solve to succeed. |
| A summary stays within its cap | Unit: a summary of a large network holds at most 60,000 bytes, and each group returns its `total`. Unit: the text block of the largest exact read is compact JSON within the cap. |
| Output series page | Unit: `read_output_series` over two windows returns each cell once, and `next_offset` is `null` at the end. |
| An export writes to the allowed folder only | Scenario: `export_results`, then `get_export`. The file is in `mcp.export_folder`, and a project or network name that holds `:` writes there too. |
| A lost response does not solve twice | Unit: `list_runs` finds the run by project, network and version. The same key twice returns one run. |
| The method chain runs | Unit: optimise, `fix_optimal_dispatch`, then power flow, each on the `output_version_id` before it. |
| A result is never read from another version | Unit: an edit after a solve gives `latest_successful_results`. A pinned version that is gone is refused. |
| Numbers stay as stored | Unit: a non-finite output constant and objective come back as their `ExtendedFloat` spelling. |
| A cell read is exact | Unit: each cell of `read_constraint_cells` equals the cell of `GET …/results`. `only_binding` keeps the right timesteps. |
| The weights follow the window | Unit: a window of a sliced axis returns that window's weights, and a missing array reads as ones. |
| An export survives its limits | Unit: `get_export` of an export with no file is refused with `ExportFileGoneError`. A call during a copy returns `writing` and writes nothing. A copy longer than its call continues, and the next call returns the file. Start-up removes a `.part` file. |

Run only the affected tests locally. CI runs the full suite.

## Left to a later part

- **ENG-8530, diagnostics.** A diagnostic of a run, an export or an import is an optional field of `get_run`, `get_export` or `get_import`.
  It gets a tool of its own only when it holds its own pages, as a diagnostic archive does.
