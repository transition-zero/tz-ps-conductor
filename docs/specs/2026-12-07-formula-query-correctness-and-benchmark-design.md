# One catalogue for formula query correctness and the elec-scale benchmark

Issues #3135 and #3136. One branch and one pull request, because the two issues share the
expression catalogue and the coverage inventory.

## Problem

A value query is the request `POST /api/projects/{p}/networks/{n}/values:query`. It takes a
formula text such as `mean(Generator.p_max_pu)`, a list of keys to group by, and a time
window. Two production paths answer it. The warehouse compiles the formula into one
streaming SQL aggregate (`tz_ps_expression_sql`, then `read_expression_aggregate` in each
adapter), or the Python engine reads the cells and works the formula out
(`tz_ps_expressions.calculate_derived_value`). `MAX_EXPRESSION_CELLS` decides which path
answers.

Two gaps follow from that.

**No independent answer exists.** Today's tests compare the two paths against each other,
or against numbers captured from the old engine. A fault both paths share answers the same
wrong number twice, and the suite passes. The faults of #3131 and #3132 were of exactly
this kind: a component that stores no series was left out of a mean, and a weighted mean
divided by the count of cells instead of their weight. Both answer a number that looks
like an availability.

**No repeatable timing run exists.** The release tracker (discussion 2826) names the
benchmark networks and gives manual instructions to read a time in browser developer
tools. Nothing in the repository records a time, splits it by phase, or compares it with
an earlier revision.

## Decisions

1. **The catalogue lives in `tz_ps_testing`** (owner, 1A). `backend/CLAUDE.md` says a
   fixture more than one workspace member needs goes in `libs/tz_ps_testing`. The
   correctness suite is a pytest module under `backend/tests/contract/` and the benchmark
   is a script under `backend/ci_scripts/`, and a script cannot import `tests/`, which is
   not a package.
2. **The inventory comes from the libraries, not from the grammar files** (revised). The
   first proposal read `contracts/grammar/functions.json` and `Expression.g4`. That is the
   wrong source. The vocabulary is already four closed `StrEnum`s and three registry
   reads, which the parsed tree and the frameworks use, so a new atom cannot reach a
   formula without joining one of them.
3. **The reference calculates one cell at a time, and one shared reducer applies the rest**
   (3A). A general evaluator for every formula would become a second engine, as large as
   the thing it tests.
4. **Three OpenTelemetry spans go into `tz_ps_datawarehouse`** (owner, 4A). This adds
   `opentelemetry-api` as a runtime dependency of that package, which the owner approved
   with this ruling. `backend/CLAUDE.md` already states the pattern: a package below the
   conductor takes its tracer from `opentelemetry-api` and declares it in its own
   `pyproject.toml`.
5. **The benchmark network is generated, not downloaded** (owner). No copy of the 898 MB
   `elec.nc` file is needed, and no Google Cloud credentials reach a workflow. A script
   builds a network of the same shape, writes made-up solve results, and the normal
   measures backfill turns those into measure rows.
6. **The timings live in workflow artifacts, and there are three references** (owner). Not
   a committed file and not the Actions cache. The nightly compares each case with last
   week, with last month and with the last release tag. A sliding window alone cannot
   catch a creep that stays below the threshold across the whole window, and a fixed
   reference alone goes stale, so both are needed.
7. **One pytest test runs the benchmark script over a small fixture** (7A). The full run
   stays out of the pull request gate.
8. **A measure is one correctness entry and one benchmark case for each measure** (owner).
   A hand reference for 13 measures over a solved network is more than a reviewer can
   check, and the timing side costs nothing for each added case.
9. **`tz_ps_expressions` exports `list_functions` and `find_function`.** Both sit in the
   private `_functions.py` today. The package already re-exports `list_run_level_built_ins`
   from that module, so this follows the pattern rather than setting one. The catalogue
   then imports no private module across a package boundary.

## The inventory

The inventory lists every supported atom and every supported combination type. It is
derived, never hand-kept, so a newly supported atom becomes a required case with no second
step.

| Group | Entries | Source |
| --- | --- | --- |
| function | 9 | `list_functions` over the function table |
| arithmetic | 5 | `Operator`, plus the `Negation` node for a leading minus |
| comparison | 6 | `Comparator` |
| logical | 3 | `LogicalOperator`, plus the `LogicalNot` node |
| filter | 9 | `FilterOperator` |
| leaf value | 10 | `Framework.component_types`, classified below |
| measure call | 1 | `Framework.measures` |
| built-in call | 1 | `Framework.built_ins` |

That is 44 required correctness entries. The benchmark inventory is the same, except that
each of the 13 measures and the one built-in is a case of its own, which makes 56.

**The leaf entries are kinds of leaf, not attributes.** Four fields of `ParameterType`
classify each of the 60 attributes a `Generator` declares: `kind`, which is `input`,
`variable` or `result`; `series_support`, which says whether the attribute holds one number
for each component or one for each timestep; `default`, the static value a read substitutes
when a component stores nothing; and `references`, which says the value names another
component. The ten entries are the number literal, the reference step, and the eight
combinations of kind and series support that a framework declares. A case covers an entry
by reading any one attribute of that kind.

**The exclusion map names each entry that needs no case, with its reason.** A function only
a constraint may use is the expected kind of entry. Every key of the map must also be in
the derived set, so an exclusion for an atom the language dropped fails the gate rather
than hiding.

### The pull request gate

One pytest test compares the derived inventory with the catalogue, and fails when a
required entry has no case. It names the missing atoms or combination types; it does not
report a count alone. There are two checks, as the issues ask:

- every required entry has at least one correctness case;
- every expression text in the correctness catalogue has a benchmark case.

Both run in the ordinary test job, which is the one required check.

## The catalogue

`libs/tz_ps_testing/src/tz_ps_testing/expression_catalogue.py` holds one frozen dataclass
for each case:

- the case ID, which is stable and is what a report and a stored timing are keyed by;
- the expression text, written once and read by both suites;
- the request shape: the group keys, the reduction over time and the window;
- the inventory entries the case covers;
- the fixture it runs on;
- the reference function, for a correctness case.

The catalogue does not record whether the compiled path can answer a case. The suite asks
`tz_ps_expression_sql._subset.find_unsupported_part`, which already decides that, so the
two cannot disagree. Where the compiled path refuses a case, such as a `where` with its own
`otherwise` value, the suite asserts the refusal on that path and the expected number on
the engine path.

## The correctness suite

The module goes under `backend/tests/contract/`, which `pytest_collect_file` in
`tests/contract/conftest.py` collects. The `--versioned-warehouse=postgresql` option
already switches the versioned backend, so the same module runs on Git and on PostgreSQL
with no new wiring. Each case runs twice on each backend: once with `MAX_EXPRESSION_CELLS`
forced to 1, so only the compiled path can answer, and once unforced.

### How a reference answer is built

A case carries one short function that answers the value of one cell, for one component at
one timestep, from the fixture's declared numbers. One reducer, written once, applies the
selection, the group keys, the time window, the snapshot weights and the reduction. A
weighted mean divides the weighted sum by the weight of the cells it counted, never by
their count. Adding a case is then one expression text and one short function.

The reducer imports nothing from `tz_ps_expression_sql` and nothing from the planner, so a
fault in either cannot reach the expected answer.

### The fixtures

**`small_inputs`** extends the four-generator fixture `tests/contract/values_query.py`
already holds: four snapshots, weights 1, 2, 3 and 2, and three of the four generators
storing an availability series. It adds what #3135 names and that fixture lacks: a series
with a gap, a stored series that is nothing but gaps, and a carrier whose group holds no
value, so an empty group has a case.

**`small_solved`** is the three-node solved network from `tz_ps_testing.three_node`, which
the suite needs for the `variable` and `result` leaf entries, the measure call, the
built-in call and `objective()`. An unsolved network holds no `Generator.p`.

Worked examples on `small_inputs`, each with the wrong answer a real fault gives:

| Expression | Expected | A fault answers |
| --- | --- | --- |
| `mean(Generator.p_max_pu)` | 0.675 | 0.567, dropping the generator with no series; 0.663, dividing by the snapshot count |
| `Generator.p_max_pu` by time and carrier | solar 1.0 | an empty solar group |
| `sum(Generator.marginal_cost * Generator.p_max_pu)` over two snapshots | 178 | 313, the whole year |
| `mean(where(Generator.p_max_pu > 0.4, Generator.marginal_cost / Generator.p_max_pu))` | 17.917 | 13.4375, dividing by every cell |
| `mean(Generator.p_max_pu > 0.4)` | 0.75 | the share of components, not of hours |

## The benchmark network

`ci_scripts/build_elec_scale_fixture.py` writes a storage root holding one network of the
published `elec.nc` shape: 5,392 buses, 26,803 generators, 3,000 loads and 8,760 hourly
snapshots. Nothing is committed, and the script takes the destination as an argument.

**The series come from `ci_scripts/synthetic_inputs.py`,** which already gives `solar`,
`wind` and `load` as deterministic functions of a time index and a seed. Its docstring
states the property the benchmark needs: the same arguments give the same values, so the
script writes the same network each time.

**Only the renewable carriers store an availability series.** The generators on `onwind`,
`offwind`, `solar` and `ror` store an hourly `p_max_pu`; those on `CCGT`, `OCGT`, `coal`,
`lignite`, `nuclear`, `oil` and `biomass` store none, so each read of their availability
substitutes the registry's static default of 1.0. This matters because #3131 and #3132 are
about not expanding those defaults into cells, and a fixture where every generator stores
a series would not show that fault. The script's constants set the split.

**The made-up solve results go in through the production path.** The script writes the
outputs with `tz_ps_testing.solved_handover.write_solved_handover`, which writes the
handover a solver leaves behind without running one, and the warehouse then authors the
version from it. `Generator.p` never exceeds `p_nom_opt` times the availability of the
same cell, so a measure cannot read an impossible network. The script then calls
`dependencies.run_measures_backfill`, so the measure rows the `MEASURES_TABLE` reads are
what production writes, not invented rows.

## The benchmark run

`ci_scripts/measure_value_queries.py`, in the style of `ci_scripts/measure_git_reader.py`:
a module docstring giving the usage, argparse, and one Markdown table on standard output.
It also writes the results as JSON, which the nightly comparison reads.

It runs every case of the catalogue through the normal query path, and the cases #3136
names by hand: the full-year carrier mean of `Generator.p_max_pu`, the scalar
`mean(Generator.p_max_pu)`, and the 24-hour, one-week and full-year hourly availability
charts.

For each case it records the revision, the backend, the DuckDB version, the thread count
and the memory limit, with the default 1 GiB DuckDB limit for the Git baseline. It records
the end-to-end time, whether the request answered or was refused, and the refusal. It runs
each case twice and reports the two times apart, so a first read and a repeat read are
never averaged together. It records the runner identity and class, the OS, the CPU and the
memory.

### The three phase timings

No code emits a timing today. Three spans go in, on the Git path:

| Phase | Where | What it covers |
| --- | --- | --- |
| Git extraction | `_git.extract_series` | copying the parquet blobs out of git onto disk |
| Series validation | `_expression_aggregates._validate_series_shape` | the shape checks before the aggregate |
| Answer SQL | the `connection.execute` of the built statement | DuckDB answering the aggregate |

The benchmark installs its own tracer provider at start and reads the spans in its own
process. It also reads DuckDB's memory and spill metrics, and the Parquet files and row
groups scanned and bytes extracted where the path reports them.

The pytest test that runs the script (decision 7) runs it in a child process. The test
process must never install or replace an OpenTelemetry global provider, which
`backend/CLAUDE.md` states, because `ProxyTracer` caches the first real tracer it resolves.

## The stored timings and the nightly comparison

Every timing lives in a workflow artifact, never in the Actions cache and never in a
committed file. There are two artifacts and three comparisons.

### The history artifact

Each nightly writes one artifact holding the last 30 measurements for each case and runner
class, with today's appended and the oldest dropped. The next nightly reads it and compares
today's measurement with two points in it:

- the median of the newest 7 entries, which catches a step regression with little noise;
- the median of the oldest 7 entries, about a month back, which catches a creep.

The window is the whole history the nightly needs, so losing an older artifact loses
nothing. The artifact takes `retention-days: 90`, because 30 daily entries must outlive the
14 days the workflows that set retention use.

### The release artifact

A second artifact holds the measurement taken on the last release tag. The nightly writes a
new one when it first sees a tag it has not measured, and compares against it every other
night. The reference does not move between releases, so no creep escapes it, however slow.
A release is already a reviewed moment, so this adds no step a person must remember.

The release reference exists because the sliding window alone has a gap. A creep slow
enough to stay below the threshold across the whole window never warns: at 2 percent each
night the ratio against the month-old median sits at about 1.8 for ever. At 5 percent each
night it reaches 2 within a fortnight and does warn.

### How the nightly finds an earlier artifact

`mutation-tests.yml` already carries state from one run to the next, and this copies its
step. It asks `gh api repos/{repo}/actions/artifacts` for the newest unexpired artifact of
one name, prefers this branch and falls back to the default branch, and downloads it with
the pinned `actions/download-artifact` using `run-id` and the repository token. No
third-party action, no branch push, and no cache entry to expire.

### The thresholds

Each of the three comparisons warns at a ratio of 2 or more and below 10, and fails the
nightly at 10 or more. The report gives, for each case, the reference time, the measured
time, the ratio and the runner context, for all three references. Where no comparable
timing exists on a comparable runner, it warns and does not fail.

## What runs where

- **The pull request gate** runs the correctness suite on Git and on PostgreSQL, the two
  inventory checks, and the one test of the benchmark script over a small fixture. It
  builds no large network.
- **The nightly release** calls the benchmark, which builds the elec-scale network, runs
  every case and compares each timing with the three references. A read at least ten times
  slower than a reference stops the release. A warning does not. The benchmark runs on the
  self-hosted macOS ARM64 runner, which `backend-tests.yml` already reaches through its `os`
  input, because the comparison needs a stable machine and a hosted runner's variance would
  make a 2 times warning noise. The generated root stays on that runner under a key
  digesting the script's constants and its revision, and is built again when that key
  changes.
- **On demand**, a `workflow_dispatch` runs the same nightly legs, and the documented
  command runs both scripts on a developer's machine.

## Left to a later part

- The spans cover the Git path. The PostgreSQL path answers through
  `postgresql._crossings`, and its phases differ, so its per-phase timings are their own
  ticket.
- The benchmark reports DuckDB's metrics as DuckDB gives them. No alert reads them.
- The large-model correctness run stays out, as #3135 asks. The elec-scale network is for
  timing only, and no expected answer is calculated over it.
- The gate reads what each case declares it covers, and does not check that declaration
  against the formula. An author who rewrites `sum(-Generator.p_max_pu)` as
  `sum(0 - Generator.p_max_pu)` keeps the expected answer and leaves `covers` naming the
  leading minus, so the gate still reports that atom as covered when no case sends it. The
  check is a walk over the parsed formula that collects the atoms it holds, compared with
  what the case declares, which is about 50 to 70 lines in the catalogue with its own gate
  test.
- A tag is measured again when the machine or the network changed, and not when a case's
  request changed. That case then has no release reference until the next release tag, where
  its week and month references recover after one night. Measuring a tag again costs the one
  self-hosted Mac up to five hours, and an edit to any case's request would trigger it, so
  the cost is paid for every edit rather than for every tag.
- Four measure cases time a read over no components, and the owner has not yet ruled on
  the fixture change that would fill them. The generated network holds buses, carriers,
  generators and loads, and its made-up results hold generator dispatch and reactive
  power. `optimal_energy_capacity` and `installed_energy_capacity` read a `StorageUnit`,
  `congestion_rent` reads a `Line`, and `load_weighted_price` reads a bus price, so each of
  the four answers 0.0 over an empty read and times nothing. Filling them means adding
  storage units, lines and bus prices to the generated network and to its results, which is
  about 150 to 250 lines in `build_elec_scale_fixture.py` and changes the published shape
  the owner ruled on.

## What the build changed

The design above is what was approved. These are the points the implementation had to
settle differently, with the reason for each.

**The leaf entries are 8, not 10, so the counts are 42 and 54.** Three of the nine
combinations of `kind` and `series_support` are ones no `ParameterType` of the framework
carries: an `input` attribute that must hold a series, a `result` attribute that may hold
one, and a `variable` attribute that may hold one. That leaves 6 declared combinations, not
the 8 the inventory table assumes. With the number literal and the reference step that is 8
leaf entries, so the inventory derives 42 required correctness entries and 54 benchmark
entries. The catalogue holds 43 correctness cases and 58 benchmark cases: one atom is
covered twice, the three hourly chart reads cover no atom, and the exclusion map is empty.
The gate compares the derived set with the catalogue, so these numbers are never typed in
again.

**The worked example of `mean(Generator.p_max_pu)` is 0.675 on the fixture of four
generators the earlier draft had, not on the `small_inputs` of seven.** The reference
functions in `tz_ps_testing.expression_cases` calculate every expected answer from the
fixture's declared numbers, so no number in a document is the authority.

**The git extraction span sits on `extract_blobs`, not on `extract_series`.** A value
query reaches the blobs through `extract_series_holding`, which `extract_series` does not
call, and both call `extract_blobs`. A span on `extract_series` would have timed nothing a
value query does.

**`small_solved` is a network of declared results, not a solve of `three_node`.** The
suite writes a handover holding the dispatch, the reactive power, the optimal capacity and
one measure, then publishes it as a run's version. A real solve would make the expected
answers depend on the solver's own numbers, which is what the independent reference exists
to avoid.

**`tz_ps_testing.solved_handover.write_solved_handover` gained `framework_name`.** The
warehouse asks a solved document's framework which of its statics is an output, so a
document naming no framework silently keeps none. Without the new argument no static
output could reach a version through the shared helper, and `sum(Generator.p_nom_opt)`
answered 0.

**The benchmark fixture records a succeeded run, because the backfill lists the runs.**
`run_measures_backfill` works out the measures of each succeeded run the run store holds,
so the builder submits a run, marks it running and records its success around the version
write. Without the run record the backfill finds nothing and every measure read answers
nothing.

**The small fixture holds a seventh generator, and the filter thresholds sit on declared
values.** With costs of 10, 20, 30, 5, 40 and 50, the case reading `capital_cost < 25`
selected the same generators as `<= 25` would, so a planner that answered one filter as the
other passed. The thresholds moved to 30 and 20, which are declared costs. The carrier
`offwind` holds the word `wind` and is not `wind`, so `like '*wind*'` can no longer be
answered by an equality test, and the elec-scale network gained a `wind` carrier so the
equality case selects part of it.

**Four of the 13 measures refuse on this network, and the benchmark records the refusal.**
`optimal_energy_capacity`, `installed_energy_capacity`, `congestion_rent` and
`load_weighted_price` need a component type or a result the network holds none of. A
refusal is a result the table reports, as the design says for a read past the cell limit.

**The release leg measures the tag's libraries with today's scripts.** A tag older than
this work holds no benchmark script, so the leg checks out the tag and then restores
`ci_scripts` and `libs/tz_ps_testing` from the run's own revision. The instrument must not
change with the subject, or two tags are not measured the same way.

**No tag that exists today can be measured, so the release reference starts empty.** The
catalogue imports names the older libraries do not hold, `list_functions` and the three span
names, so the import fails whatever the leg restores. The leg therefore records nothing, the
nightly warns for want of a release reference, and the first tag cut from this work is the
first one measured. Without that the leg would fail every night and alert Slack for a state
the design expects.

**The last release tag excludes the nightly tags.** The nightly release tags main every
night as `v0.0.1-nightly.YYYYMMDD`, so a plain `git describe --tags --abbrev=0` answers last
night's tag. The reference would then move every night, which is the one thing it exists not
to do, and the leg would measure a new tag every night for up to 300 runner minutes.

**The runner keeps two generated roots, not one.** The release leg reads the tag's own
source, so it keys a root of its own, and a sweep down to one root would make each leg build
again every time the other ran.

**The root's key digests every package of the workspace, not the lock file alone.** The
workspace packages are installed as editable at a fixed version, so a change to the
warehouse write path, to the DuckDB bridge's parquet options, to a framework's measure
definitions or to the series script leaves the lock file untouched. A key of the builder and
the lock file alone would read back a root written by code that no longer exists. Every
package is digested rather than a list of the ones that look relevant, because such a list
goes stale without failing. Every file of those packages is digested, not the Python files
alone: the framework's component registry and the expression function table are JSON data
files, so a change to either one changes the root the builder writes while every Python file
stays as it was.

**A reading the reference timed and this run refused fails the comparison.** A comparison
over this run's answered cases alone reported "fail: 0" for a run that answered nothing at
all. The comparison now reads the union of this run's cases and the reference's, and a run
with no answered reading, or with no comparison to make, fails. The refusal is recorded for
each reading, not for the case, because a case whose first read still answers carries a
time, so a per-case refusal let a case whose repeat reads all stopped being answered pass.
A case this run did not run, because the catalogue no longer holds it, is reported as not
compared and fails nothing: a reference keeps a renamed case for up to thirty nights, and
failing on it would fail every one of those nights.

**A run that answered no case writes no release reference.** The comparison refused to write
one, because the workflow takes a tag as measured once the artifact holds its name, so an
empty reference would stop that tag ever being measured again and leave the comparison with
no release leg for good.

**A failed artifact lookup fails its step.** The step read `echo "run-id=$(script)"`, and
`echo` answers 0 whatever the script did, so a `gh api` failure silently became "no
reference" and the nightly passed with no comparison at all. The run id is now assigned
first. `mutation-tests.yml` takes the same shape, since it now calls the same script.

**The whole release leg is best effort, not three steps of it.** The sync against the tag's
own lock file can refuse as readily as the import can, and a step-level guard on the
measuring steps alone left that failure alerting Slack every night.

**The benchmark reads the project once, outside every timed region.** Building the warehouse
is not part of a query, and it landed on the first case's first read.

**The answer's time axis is compared, not only its values.** The suite read the values alone,
so an answer that put the right values on the wrong buckets passed. The bucket case is the
one that could show it.

**The cell-limit refusal is asserted for one grid case, not for each case the compiled path
refuses.** The design asks for the refusal on that path. Of the eight cases the compiled
aggregate refuses, a measure read and a run-level read never reach the cell check, and the
check is one guard, so one case proves it.

**A read that answers no row is recorded as answered, and no comparison fails on it.** The
benchmark compares times, not row counts, so a case that stops selecting any component still
reports a timing. What keeps that from hiding is the fixture: the carrier filters and the
cost filters each select part of the elec-scale generators, not all or none. Making a change
in the row count fail belongs to the correctness suite, not to a timing job.

**Reactive power is stored for every tenth elec-scale generator.** The case that reads
`Generator.q` would otherwise select nothing. Storing it for all 26,803 would add 235
million numbers to a fixture that already holds that many for the dispatch.

**The correctness suite runs on git alone in this part, not on PostgreSQL.** The design's
"What runs where" says both. The PostgreSQL leg runs `tests/test_features.py` and
`tests/acceptance` and reaches no module under `tests/contract/`, so adding the suite there
is a change to that leg, and the PostgreSQL warehouse keeps no run values yet, so every
measure case and every solved case would be a line of
`tests/postgresql_expected_failures.txt`. That list cannot be written without a measured
run, and a line for a test that then passes fails the leg as surely as a missing one. The
work is about 60 lines in that file and one line in the leg's pytest arguments, and it
belongs with the part that gives the PostgreSQL warehouse its run values.

**At the published shape the benchmark cannot time a read the engine answers over a
time-varying attribute, and that is left for the owner to decide on.** A query is held to a
cell count of 25 million (`MAX_EXPRESSION_CELLS`). That count is taken over the network's
whole time axis, whatever window the request names: `value_queries` narrows the values to
the window only where the answer has no time axis (`is_windowed = not shape.has_time and
...`), and the count is given `len(record.timesteps)`. On the published shape one such grid
is 26,803 generators over 8,760 snapshots, or 234.8 million cells, so each of these reads
answers `QueryTooLargeError` every night and carries no timing:

- the hourly availability charts over a day, a week and the whole year;
- the catalogue cases `availability-by-carrier`, `availability-by-time-and-carrier`,
  `availability-in-buckets` and `available-cost-in-a-window`;
- `built-in-curtailment`, which is a scalar: `curtailment` expands to
  `p_max_pu * p_nom_opt - p`, so it reads two of those grids, or 469.6 million cells;
- `scalar-count-available-cells`, the count case: a count reads the components the grid
  holds, so the engine builds the same 234.8 million cell grid for it.

Running `find_unsupported_part` over every case's formula gives the eight the compiled
aggregate cannot answer. Six of them are the catalogue cases above. The other two,
`solved-objective` and `total-timestep-weight`, are run-level reads over no components, so
they count almost nothing and are answered.

The nightly stays green, because a read the reference also refused is reported as not
answered. It is reported, and a read that starts refusing fails, so the nightly does not
hide a change here. What it cannot do is measure the cost of a chart a user
draws over part of the year, which is what #3136 asks for.

Raising the limit would not give a usable measurement: the values the engine evaluates are
not narrowed either, so the engine would hold the whole 234.8 million cell grid. The change
that makes those reads measurable is a change to the product, not to the benchmark: a read
grouped by time must narrow its values to the requested window before it evaluates. That
also settles what `limit` means for such a read, so it is the owner's call. It is about 40
to 80 lines in `value_queries.py` and `grouped_values.py` with its own tests, and it is its
own ticket.

**The measures backfill does not fit the published shape in the runner's memory, and the
owner must choose the fixture's time axis.** The builder calls
`dependencies.run_measures_backfill`, as the design requires, and PyPSA's
`build_measure_values` holds every measure's frame and then calls `pd.concat` over all of
them. A build of 40 generators, 8 loads and 48 snapshots shows what the backfill writes: six
measures hold a row for each generator and snapshot (`opex`, `revenue`, `shut_down_opex`,
`start_up_opex`, `supply`, `withdrawal`), three hold a row for each load and snapshot, three
hold one row for each generator, and each per-snapshot measure adds one total row for each
component.

At the published shape that is 1.49 billion rows. Three of the frame's columns alone are 24
GB at that count: the value as a float64, the timestep index as an int32, and the component
name as an int32 category code over 26,803 names. `pd.concat` copies them, so the peak is
at least 48 GB, against the 36 GiB of the self-hosted Mac. Four measured builds support
that: 245,640 rows peaked at 383 MiB, 975,120 at 526 MiB, 3,885,600 at 707 MiB and
7,771,200 at 776 MiB, a marginal cost settling at about 19 bytes for each row. The
projection to 1.49 billion rows is 190 times beyond the largest shape measured, so it is a
projection and not a measurement; the 24 GB floor is arithmetic over the row count and the
column types, and does not depend on it.

The build therefore fails before the first timing, and the nightly reports that failure. The
component counts are not the cost: 26,803 generators over one month of hourly snapshots is
126 million rows, which fits. The time axis is, and the owner pinned 8,760 hourly snapshots.
The ways out, for the owner to choose between:

- give the fixture a shorter time axis and keep every component. The reads that a whole year
  would make expensive are refused by the cell limit in any case, so no read the benchmark
  can time loses anything;
- ask the backfill for fewer measures. One per-snapshot measure instead of six is 260
  million rows, and twelve of the thirteen measure cases then read no rows;
- make the production backfill write each measure's frame as it builds it, instead of
  concatenating all of them. That is the only option that leaves both the shape and the
  cases whole. It is a change in `tz_ps_solver_pypsa` and the measures write path, about 80
  to 150 lines with its own memory test, and it is its own ticket.

**A reading the reference refused and this run answered is reported as newly answered, and
fails nothing.** An earlier draft of this section said such a reading fails the nightly.
There is no earlier time for it to be slower than, so failing it would fail the night a read
became possible. The verdict tells it apart from a reading no reference ever timed, which
reads as no reference.

**The report gives every comparison, not only the ones outside the threshold.** A reader
watching for creep needs the ratio of a case that is still inside the warning threshold, and
the counts line alone hid it.

**The comparable-runner key holds the runner's physical memory beside its architecture.**
`platform.machine()` answers `arm64` on every Apple Silicon Mac, so the class and the
architecture together did not say which machine ran the read: two Macs of different
generations and the same core count compared, and the step between them would read as a
regression.

**Every chart read #3136 names by hand is a catalogue case.** `mean(Generator.p_max_pu)` is
`scalar-mean-availability` and the whole-year carrier mean is `availability-by-carrier`, so
naming either again would time one request twice. The three hourly windows cover no atom and
carry no reference, and they are cases of the same list: the benchmark then reads one list,
and the gate that keeps a case id unique covers them. Held in the measurement script, as an
earlier round had them, a catalogue case given one of their ids would have replaced their
timing without saying so.

**The `supply` measure rows of `small_solved` are declared numbers, not the reference's
arithmetic.** The fixture wrote each row by calling the same `calculate_supply` the
reference reads, so the case compared a number against itself: dropping the snapshot weight
from that one function moved both sides from 357.0 to 164.5 and the case still passed.
`DeclaredSolvedGenerator` now carries the stored numbers, and `calculate_supply` states the
same numbers as arithmetic over the dispatch and the weights.

**The fixture builder writes its handover through the store on disk.** It used an in-memory
object store, which holds the whole parquet as bytes in the builder's process, and the
dispatch of the published shape is about 258 million rows. The handover is discarded after
the version is written, because the warehouse keeps its own copy and the root is shipped as
a cache artifact.

**A night that measures no new tag uploads the release reference it read.** An artifact
expires 90 days after the run that uploaded it, so a tag that stands for longer than that
lost its reference and was measured again. Re-uploading it each night restarts those 90
days.

**The nightly release calls the benchmark, and only a tenfold regression stops the
release** (owner, 2026-12-08). The design above said the benchmark runs nightly and left the
release out of it. A tenfold regression is a fault large enough to hold the night back, and
a warning is not, so the benchmark is now a leg of `nightly-release.yml`:

- the benchmark workflow has `workflow_call` and `workflow_dispatch` and no schedule of its
  own, because a second run each night would take the self-hosted Mac twice and halve how
  far back the thirty-entry history reaches;
- it answers one output, `regression`, which is `yes` when the comparison script exits
  non-zero and `no` when it exits zero. The compare step records the output before it
  re-exits with the script's status, so a failing step still answers;
- a small `formula-query-regression` job reads that output and fails only when it is
  exactly `yes`. `build` waits on that job, never on the benchmark itself. A skipped need
  skips its dependent job, and GitHub counts a skipped job as passed, so the gate always
  runs and fails conditionally;
- a benchmark that could not run answers no verdict, and the gate then passes. The
  tracking issue and the Slack alert both wait on the benchmark leg, so a night that
  measured nothing is reported rather than held back. This is the shape
  `backend-reads-the-last-release-data.yml` already has, and `backend/tests/test_shards.py`
  pins both.

**The verdict reaches the nightly as an artifact, not as a workflow output.** A reusable
workflow publishes an output from a job that succeeded, and an empty string from a job that
failed. The benchmark job fails on a regression, which is the one verdict the caller must
act on, so an output would reach the gate empty on exactly that night and the release would
go out. The job writes `yes` or `no` to the `formula-query-verdict` artifact instead, and
the gate downloads it from the run. An absent artifact is a benchmark that could not run,
and stops nothing. `backend/tests/test_shards.py` pins that the gate reads the name the
benchmark writes, because the name crosses two workflow files.

**The comparison script's exit code is not its verdict.** The code is 1 for three
different outcomes: a measured read at least ten times slower than a measured reference, a
reading the reference timed and this run refused, and a run that answered no case or made
no comparison. Only the first stops a release, so `--write-verdict` holds `yes` for that
one alone. A refusal is a fault worth a red leg, and it is not the tenfold regression the
owner rules a release back for. Without that split, a night where every read refuses, which
is what the published shape does today, wrote `yes` and held the release while the same run
printed that it proved nothing.

**Measuring the release tag is a workflow of its own, which nothing waits on.** It was one
job of two in the benchmark workflow. `build` waits on the benchmark through the gate, and
a `needs` on a called workflow waits on every job in it, so the night's release waited up
to five hours on a leg that measures a tag and says nothing about tonight's code. It is now
`formula-query-release-reference.yml`.

**That leg waits on the benchmark and on the desktop build, although nothing waits on it.**
Dropping its `needs` is not enough: all three want the one self-hosted Mac, and a job with
no `needs` would queue in front of the two that hold a release up. Waiting on both puts it
last in that queue. `backend/tests/test_shards.py` pins the wait and pins that no job waits
on this leg.

**Every artifact upload of both workflows sets `overwrite: true`.** A re-run keeps the
earlier attempt's artifacts, and each of these names is fixed, so without it the second
attempt's upload fails and the gate reads the first attempt's verdict.

**The benchmark holds the history window a night that cannot measure would lose.** The
thirty-night window reaches the next night as an artifact that expires 90 days after the run
that uploaded it, and only the comparison writes a new one. The downloaded window is now
copied to the upload's path as soon as it is read, so 90 nights that cannot measure lose one
entry each rather than the whole window.

**The Slack alert waits on the benchmark leg, not on the release comparison.** It fires on
any need whose result is a failure, and the release leg is best effort, so listing that leg
would post to Slack on every night it cannot measure its tag. The benchmark job runs the
same scripts, so a real fault in them still alerts.

**The release row of the report names the tag it compared against.** The artifact holds
the last tag that was measured, which is an earlier release than today's until the night
after a tag is cut. A row headed only "last release" reads as today's.

**The week window and the month window do not overlap.** The month was the oldest 7 of the
30 entries and the week the newest 7, so a history of fewer than 14 entries gave both the
same median and the report showed a month-old reference that was this week's. The month now
reads the entries the week leaves, and says it has no reference where there are none.

**The snapshot weights of the small inputs fixture are `(2, 1, 3, 5)`, not `(1, 2, 3, 2)`.**
With the first set, four cases answered the same number whether the weights were applied or
not, `scalar-mean-availability` among them, which is the case that stands for the #3132
fault. Flattening every weighting in the engine left those four passing. The new weights
separate them: the same change now fails each one.

**The correctness suite checks the answer's axes, not only its numbers.** It read the group
labels without reading which key they belong to, and read the first series of an answer that
carried more than one, so an answer with the right numbers on a wrong axis passed. It now
checks that the answer's group keys are the ones the case asked for, that a case with no
time axis is answered with no time starts, that a single-group answer carries one series,
that no two series carry one group label, and that an answer carries one value for each
label.

**Each measure case reads a component type its measure accepts.** Four of the thirteen
named `Generator`, which `optimal_energy_capacity`, `installed_energy_capacity`,
`congestion_rent` and `load_weighted_price` each refuse at the shape check, so those cases
timed a refusal and never read a measure. `MEASURE_COMPONENT_TYPES` names the pair for each
measure, and a gate test fails when one names a type its measure does not accept.

**The suite calls the route's own test for the compiled path rather than copying it.**
`value_queries.is_answerable_in_storage` is the request-shape half of that decision, named
once and called from both sides. The count of cases the compiled aggregate answers is now
exact, 35 of 42, where a floor of 30 let up to twelve move onto the engine unseen.

**Each case is answered twice, with the compiled plan refused rather than with the cell
limit forced to 1.** The design said the second pass forces `MAX_EXPRESSION_CELLS` to 1. A
refused plan is the stronger check: the cell limit makes the engine answer a read the
compiled aggregate would have answered, while refusing the plan makes it answer every case,
and a third test counts the cases the compiled aggregate does answer.

**DuckDB's own memory and spill metrics are not read.** The query runs on a connection the
warehouse opens and closes inside the call, so the benchmark holds no connection to ask,
and a metric read after the call answers for a connection that no longer exists. What is
recorded instead is the memory limit the query ran under, DuckDB's version, the thread
count DuckDB chose, the parquet files, row groups and bytes the root holds, and the bytes
the git extraction span reports for each read. Reading the metrics of the warehouse's own
connection needs a seam in the warehouse, which is about 40 lines there and is its own
ticket.

**The verdict is written before the benchmark measures anything, and the window is held
before it too.** A re-run keeps the earlier attempt's artifacts, and an upload of a fixed
name replaces one only when it has a file to upload. An attempt that failed before the
comparison therefore left the earlier attempt's verdict in place, which the release gate
read as tonight's. The job now writes a verdict of `no` as its first step. The history
download and the copy that re-uploads the window moved above the build and the measurement
for the same reason: a copy taken after the measurement is never made on a night that
cannot measure, and the window then expires 90 days after the last night that could.

**A re-run replaces its own entry in the history and does not compare with it.** The
lookup that finds an earlier run's artifact finds the one this run's earlier attempt
uploaded, so a re-run compared itself with the reading it exists to replace and left two
entries of one night in the window. An entry now carries the workflow run that measured it,
and the comparison drops an entry of the run it is comparing.

**A case whose formula changed is not compared with the formula it replaced.** A case id
names a workload, and an edit to that workload under the same id read as a slowdown, which
could stop a release. An entry now carries the formula each case read, and a reference that
holds another formula for a case is no reference for it.

**The repeat count joins the key a timing is only comparable within,** because the repeat
time is a median of the repeat reads and a run of five repeats compares a different
statistic against a reference of one.

**The small inputs fixture declares three different static numbers for each generator.**
`capital_cost`, `marginal_cost` and `p_nom` all took one declared number, so a read of the
wrong one answered the right number and every cost case passed. Each carrier also holds its
own emissions value, where four of the five held zero. Two gate tests fail when either set
holds a repeat.

**The last release tag is read by version order, not by `git describe`.** Two release tags
on one commit made `git describe` answer the older of them, and the reference then named a
tag that was not the last one.

**`count` needs a case, and a count answers the weight of the cells it counted.** The
exclusion map held `count` under the reason that a formula cannot answer one. That reason
was wrong. The engine answers `count(Generator.p_max_pu > 0.4)`, and only the compiled
aggregate refuses it, as it refuses every root reduction but `sum`, `mean`, `max` and `min`.
The map is now empty and the catalogue holds the case. The engine adds the weight of each
snapshot a counted cell sits in, so over the small inputs fixture, whose weights are 2, 1, 3
and 5, that formula answers 41 for the 15 cells that hold the condition. The independent
reference states that rule, because a count of the cells answers 15 and would read the
engine as wrong.

**The release waits up to five hours for the benchmark, and nobody has measured the build
it waits on.** The gate that can stop the release reads the benchmark's verdict, so the gate
waits for the benchmark job and the release's build waits for the gate. The benchmark builds
the elec-scale root before it measures anything. The root is kept under a key that digests
every file of every workspace package, which is 642 files today, so a change to any one of
them builds the root again, and most nights change one. The build is not measured at the
published shape, because the measures backfill does not fit the runner's memory there, and
the job's own limit of 300 minutes is the only bound on the wait. A shorter wait needs
either a smaller fixture or a gate that reads the verdict of an earlier night, and both are
the owner's call.

**Each attempt of the benchmark writes a verdict of its own.** A re-run keeps the earlier
attempt's artifacts, and the verdict was uploaded under one name for every attempt. An
attempt that loses its runner, or is cancelled, uploads nothing, so the gate read the
earlier attempt's `yes` and stopped a release on a night that measured nothing. The name now
carries `github.run_attempt`, and a gate that finds no artifact of this attempt releases.

**Only the nightly replaces the thirty-entry history.** The benchmark can also be started by
hand, and every run uploaded the history under the one name the next night reads. Seven runs
by hand in a day would have replaced the whole week's median. The upload now takes the
`write_history` input, which only the nightly passes.

**A tag is measured again when the machine changed.** The leg measured a tag once and the
comparison reads a timing of another machine as no reference, so replacing the self-hosted
Mac would have left the release comparison with no reference of any kind until the next
release tag. The benchmark now reports the machine key it measured under, the nightly passes
it to the leg, and the leg measures the tag again when the stored timing carries another
key. A benchmark that could not run reports an empty key, which leaves the tag as measured.

**A timing is comparable only within the network it was taken over.** The entry carries the
component counts and the snapshot count of the network the run read, and a reference of
another shape is no reference. Without that, the first night after the fixture's shape
changes would compare the new shape against thirty nights of the old one, and a bigger
fixture would read as a regression. The history keeps its newest thirty for each machine and
shape together, so a shape change does not drop the old shape's window.

**The word a reading's outcome is spelled with lives in one module.** `answered` is the
contract between the two scripts, and each held its own copy, so a typo in either would make
every reading read as a refusal and the night would report a run that answered nothing.
`ci_scripts/value_query_readings.py` holds it, and both scripts import it.

**A catalogue call that answers a set says `build`, and only a call that answers a list says
`list`.** `list_inventory`, `list_required_entries`, `list_uncovered_entries` and
`list_stale_exclusions` each answer a `frozenset`, which the gate does set algebra over, so
they are `build_inventory`, `build_required_entries`, `build_uncovered_entries` and
`build_stale_exclusions`. `list_cases` and `list_correctness_cases` answer lists.

**The two span attributes are named after the package, as the spans are.** They were
`entries` and `bytes`, and the git extraction span opens outside a formula query, so in a
shared tracing backend those two keys would sit beside every other library's own `bytes`.

**The shape half of the storage test says so in its name.**
`is_shape_answerable_in_storage` answers whether the request's shape admits the compiled
path, and the formula is the other half, which `find_unsupported_part` answers. Under the
shorter name a caller could read it as the whole test.

**Only a real nightly from main replaces the thirty-entry window.** A dry run of the
nightly, from any branch, passed the same input as a real one, and the benchmark's own
dispatch offered the input to a person. Either would take a slot of the thirty the release
gate reads its medians over. The nightly now passes `write_history` only when it is not a
dry run and it runs from main, which is the condition the tracking issue leg already takes,
and the benchmark's dispatch declares no such input at all.

**The release leg measures a tag again when the network changed, as well as the machine.**
The comparison reads a timing over another network as no reference, so a fixture given
another shape would have left the release comparison with no reference of any kind until the
next release tag. The benchmark reports the network it measured over beside the machine key,
and the leg compares both against the stored timing.

**A refusal the release reference carries is read only where the network matches.** The
network decides whether a read is refused at all, because the cell limit counts the cells of
the network. Read across a shape change, a refusal of the bigger network would have made
tonight's answer look like a read that became possible tonight.

**The reference suite's first test takes the in-process client, which that fixture is not
for.** `in_process_client` exists for a test that changes a module global the route reads,
and two of the three tests do. The third, which only asks for the answer, shares the fixture
because splitting it in two would build each fixture network twice.

**The name of each half of the storage test says which half it is.**
`_is_formula_answerable_in_storage` reads the formula and
`is_shape_answerable_in_storage` reads the request's shape. The formula half was
`_is_compiled_only`, which states the opposite of what it answers: every case it admits is
one the engine answers as well.

**The subject a timing is compared within names the scripts that wrote the network, not
only its counts.** The counts alone let another seed, or another carrier storing an
availability series, compare against history taken on numbers the fixture no longer holds.
The shape carries the digest of `build_elec_scale_fixture.py` and `synthetic_inputs.py`.
Those two files alone, never the key `build_benchmark_root.sh` builds its cached root on:
that key covers `src` and `libs/*/src` too, and the release leg restores today's scripts
over a tag's own source, so a subject holding the source would leave every release
reference incomparable.

**A night that answered nothing writes back the history it read.** Such a night holds no
timing, so joining it would take a slot of the seven each end of the window takes a median
over, and thirty of them would evict every timed entry of that machine and network. It
writes the history with its own earlier attempt still in it, because a re-run that answers
nothing would otherwise replace a timed attempt with nothing. The release reference already
had this guard; the history did not.

**A copy of one blob out of a commit is timed under the git extraction phase, as a copy of
several already was.** A measure read copies the version's run values out as one blob, so
that phase said a measure read copied nothing out of git. It is the only copy a read makes
once the JSON mirror serves the series.

**One process reads every case, so the first case pays the parse of the stored document and
the cases after it do not.** A review asked for a warehouse of its own for each case. Each
first read would then pay one parse of the same document, which says nothing about the
formula and costs the run one parse for each of the 58 cases. The order of the cases does
not change, so one night's first read compares with another night's. The script says this
where it says what a first read pays for.

**The window of one case counts only the nights that read that case.** A night that read
neither a timing nor a refusal for it answers no median and tells no refusal, so a slot it
took was a slot the window read as empty.

**A refusal keeps its slot in the window, and no second store holds refusals apart from
timings.** A review asked for one, so that a case refused all week would still read its
week reference from a timing further back, and so that a night which answered nothing
would still leave its refusals behind. Neither is kept, for one reason each.

A case refused for seven nights and answered tonight has no timing from last week, and
saying it has one would label a reading of three weeks ago "last week". The timing behind
it is not lost: it falls into the month window, which is the label that is true of it, and
`test_a_case_refused_all_week_keeps_the_timing_of_the_month_behind_it` holds that.

A night where every case was refused writes nothing, so a case that answers later reports
"no reference" where it could have reported "newly answered". Both are reported, neither
fails the leg, and no ratio exists either way, so the difference is one word of a report.
A second store of refusals would be a second kind of history entry, with its own cap, its
own window and its own merge, for that word.

## What merging `main` changed

This work was written while a value query had two paths: the compiled aggregate in storage
and the Python engine in the service. `main` then took the engine off that route (#3041,
"Work every formula out in SQL"). Storage now answers every value query, either as one
number the compiled aggregate works out, or as one figure for each group that
`_find_grouped_plan` asks for. A formula no plan compiles is refused, where the engine used
to answer it.

Every point below replaces what the sections above say.

**Each case runs once, not twice.** The second pass refused every compiled plan so that the
engine answered the case. With no engine, that pass refuses the request instead. The test
that counts the cases the compiled aggregate answers stays, so the suite still cannot pass
with every case on the other plan.

**The compiled aggregate answers 36 of the 43 correctness cases, not 35.** `main` taught the
SQL subset the run-level built-ins, so `built-in-curtailment` compiles. The seven it still
refuses are `scalar-count-available-cells`, `total-timestep-weight`,
`availability-by-carrier`, `availability-by-time-and-carrier`, `available-cost-in-a-window`,
`availability-in-buckets` and `solved-objective`.

**The request-shape half of the storage test is `is_shape_answerable_as_one_number`.** It
was `is_shape_answerable_in_storage`, which now reads as the whole decision: every shape is
answerable in storage, and this one names the shape the compiled aggregate answers as one
number. Its window clause is gone, because a window over an answer with no time axis reaches
the plan already applied to the values it reads.

**The limit the grouped read is held to is the numbers its answer holds
(`grouped_values.MAX_ANSWER_NUMBERS`), not the cells of a grid
(`MAX_EXPRESSION_CELLS`).** The engine held one number for each component and timestep, and
the cell limit bounded that grid. Storage groups the components inside DuckDB and answers
one row for each group and timestep, so the answer grows with the groups and the horizon,
not with the components. The correctness suite asserts the refusal through the new limit.

**The git extraction phase is absent from a read the JSON mirror serves.** `main` has the
git warehouse read a version's parquet where the mirror holds it, and copy blobs out of the
commit only otherwise (`_read_catalogs`). The benchmark still names all three spans and
records each one it sees, so a mirrored read reports two phases and a read of an older
version reports three.

**Whether the elec-scale chart reads can be timed is now open, and the first nightly
answers it.** The section above says they cannot, because the engine built a grid of 234.8
million cells for each and the cell limit refused it. That grid no longer exists: an hourly
chart over the year asks for one row for each of the 8,760 snapshots. No run at the
published shape has been made since the merge, so this is not measured. The benchmark
reports a refusal as a refusal and a timing as a timing, so the first nightly says which it
is, and neither answer fails the leg.

## What the second merge of `main` changed

`main` moved on again while this work waited for review. Every point below replaces what the
sections above say.

**A version now stores the answer of a value query, and the benchmark still times the read.**
`main` gave each version a store of answers, which the `write-missing-query-answers` job
fills ahead of a page load, and the HTTP route reads before it works a query out
(`Project.find_stored_values`). The benchmark reads through `Project.read_grouped_values`,
which reads no stored answer, so a timing measures the formula and not the store.

**The fixture writes its measures through `run_measures_backfill` at the composition root.**
`main` made the backfill a scheduled job that works for two minutes at a time, and deleted
the call that ran it to its end. That call is back in `dependencies.py`, built on the job, so
the wiring of the warehouse, the solvers and the handover stays in one place. The fixture
reports the measures each solved version holds, because the job answers no list of its own.

**The nightly waits on the frontend, the frontend SDK and the end-to-end suites too.** They
are `main`'s legs, and the formula query gate joins them in the nightly's `build`.

**The nightly's `build` waits on one leg a release does not.** `main` added a test that the
two `build` jobs wait on the same legs, less the one that reads the last release's data. The
formula query gate is the second difference, because a release waits on no benchmark: that
leg holds the one self-hosted Mac for hours. `.github/CLAUDE.md` records it, and
`_NIGHTLY_ONLY_NEEDS` in `tests/test_release_workflow.py` names it.

## What the third merge of `main` changed

`main` moved on again while this work waited for review. Every point below replaces what the
sections above say.

**The measures backfill now fits the runner's memory at the published shape.** The section
above says the backfill holds every measure's frame and peaks at 48 GB or more, so the build
fails before the first timing. That is no longer the write path. `main` writes the measures
one timestep window at a time, and each window to a parquet part on the disk:
`write_measures_of_solved` opens a `RunValueParts`, `write_measure_values` sets one window on
the network and writes the rows of each measure in it, and `build_measure_windows` sizes the
window from the memory limit and the rows each timestep costs. The limit is
`compute.measures_memory_limit_bytes`, the lower of 2 GiB and 80% of the visible memory where
a deployment sets none (owner, 2026-12-10, issue 3387). A process now holds one window of
rows, not 1.49 billion, so the time axis is no longer the owner's to choose for the memory's
sake, and the fixture keeps the published shape.

**The wall-clock cost of the fixture build is still not measured.** The row count did not
change: the backfill still writes about 1.49 billion rows at the published shape, now through
parquet parts. The benchmark job's limit of 300 runner minutes is still the only bound on the
nightly's wait, and the section above on that wait stands apart from its memory sentence. A
night that cannot build the root inside the limit reports the leg and releases, because the
gate passes an absent verdict.

**The reference suite writes its measure rows through `RunValueParts`.** `main` changed
`write_run_values` to take parts rather than a frame and a limit, so the one declared measure
of `tests/contract/formula_reference.py` is written with `open_run_value_parts` and
`parts.write_part`.
