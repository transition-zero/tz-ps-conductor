# A series file holds less, so a sheet import rewrites less

Issue #3082. The owner's recommendation in that issue is option A of decision 1, and this
document records what it means in the code. Option D, which answers a save before the
write to storage finishes, is #3083 and is not part of this change.

## What is wrong today

A save of a timeseries change rewrites every stored file that holds a changed series,
whole. The file a series goes in comes from a hash of the component name, so a change over
more than a handful of components reaches nearly every file of the partition.

A user meets this with the **Import a sheet** button on the series page of the Components
tab. The dialog sends every series of the sheet in one `PATCH .../series`. On the PyPSA-Eur
network `elec.nc`, a sheet of 23 generators rewrote 258.6 MB of parquet.

#2969 made a save write one file rather than the whole partition, and that fix reaches a
change of one component. It does not reach a change over many components, because the hash
spreads them over every file.

## The change

`TARGET_FILE_BYTES` in
`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/_series_files.py`
is the size a group of a partition is aimed at. It was 32 MB. It is now 6 MB.

Nothing else changes. `calculate_group_count` already takes the group count from the
partition's size, so a smaller target splits a partition into more groups, each holding
fewer series. A change of `k` components still reaches about `g * (1 - (1 - 1/g)^k)` of the
`g` groups, but each group now holds about a fifth of the series it held. No reader
changes: every reader already takes `{partition}/**/*.parquet`, and a read that names its
series already narrows to the files of their groups by file name.

A partition stored under the old target keeps its files until its first series save, which
splits it under the new one. That is the rule #2969 already wrote, and no migration runs.
The first such save is expensive, and **The first save after the upgrade** below measures
it.

## Why 6 MB

Decision 2 of #3082 says the number must come from a measurement, and names 4 MB and 1 MB
as the candidates. The measurement rules both out. Two limits decide the number, and #3082
considered neither.

**A group of more than one million values is stored as more than one file.** A write gives
DuckDB `PART_VALUE_COUNT` values at a time, one million, and writes one file for each part
(`_series_view._write_group`). A target of 8 MB asks for 1,048,576 values in each group,
just over that bound, so most groups were stored as a full file and a small second one. A
target at or below `PART_VALUE_COUNT * BYTES_PER_VALUE`, which is 8,000,000 bytes, leaves a
group of about the mean size inside one part. `test_series_files.py` holds that bound.

**A smaller target costs a whole-version read more memory for each value.**
`libs/tz_ps_datawarehouse/tests/test_warehouse_memory.py` limits that cost, and 4 MB breaks
it.

1 MB keeps the first bound and its memory cost is not measured. An earlier run of the same
script rules it out on time instead: at 1 MB the import took 18.3 s and the chart read 5.13
s, against 12.0 s and 4.05 s at 32 MB in that same run, and the generator partition was
stored as 766 groups.

### What each target writes

The run is `backend/ci_scripts/measure_series_save.py report` on `elec.nc`, 43,788
components and 8,760 timesteps, on the git backend. Each save sends whole series, as the
sheet dialog does, and changes three values of each. Each save is timed once, so a
difference of a few hundred milliseconds says more about the machine's load than about the
files.

| Target | Generators in the sheet | Time | Files written | Bytes written |
| --- | --- | --- | --- | --- |
| 32 MB | 1 | 2.35 s | 1 | 19.8 MB |
| 32 MB | 5 | 3.24 s | 4 | 73.3 MB |
| 32 MB | 23 | 6.23 s | 14 | 258.6 MB |
| 32 MB | 200 | 6.92 s | 19 | 347.5 MB |
| 6 MB | 1 | 2.13 s | 1 | 4.2 MB |
| 6 MB | 5 | 2.45 s | 5 | 18.1 MB |
| 6 MB | 23 | 3.27 s | 20 | 77.8 MB |
| 6 MB | 200 | 6.19 s | 84 | 321.6 MB |

The four saves above grew the git store by 704.9 MB at 32 MB and by 427.1 MB at 6 MB. The
import itself takes 8.4 s at 32 MB and 8.8 s at 6 MB.

### The stored files

Decision 2 of #3082 asks what the stored sizes are, not what the target is. At 6 MB every
group is one file, which is what the bound above buys:

| Target | Partition | Groups | Files | Size | Mean file |
| --- | --- | --- | --- | --- | --- |
| 32 MB | `component_type=Generator/attribute=p_max_pu` | 19 | 84 | 350.6 MB | 4.2 MB |
| 32 MB | `component_type=Load/attribute=p_set` | 7 | 29 | 176.9 MB | 6.1 MB |
| 32 MB | `component_type=StorageUnit/attribute=inflow` | 3 | 11 | 67.5 MB | 6.1 MB |
| 6 MB | `component_type=Generator/attribute=p_max_pu` | 97 | 98 | 364.3 MB | 3.7 MB |
| 6 MB | `component_type=Load/attribute=p_set` | 34 | 34 | 178.0 MB | 5.2 MB |
| 6 MB | `component_type=StorageUnit/attribute=inflow` | 12 | 12 | 67.5 MB | 5.6 MB |

A smaller file stores the same values in slightly more bytes, so the partition grows by
about 4 percent.

### What a read holds

On ten million values, a whole-version read holds, for each value:

| Target | GIT | NON_VERSIONED |
| --- | --- | --- |
| 32 MB | 21.5 | 21.5 |
| 16 MB | 18.1 | 18.0 |
| 8 MB | 18.4 | 18.2 |
| 6 MB | 19.2 | 19.0 |
| 4 MB | 27.4 | 27.3 |

The limit is 24 bytes on macOS and 16 on Linux, and it is there to catch a read that holds
every value at once. The cost does not fall as the target falls, and nothing here measures
why it rises again at 4 MB; the figures are the result, not an explanation.

Two limits of this evidence. The figures are macOS figures, measured on one machine. No
Linux figure exists at any of these targets, and the last Linux figure on record, 13.5
bytes, predates the split into groups. The memory tests also run nightly and not on a pull
request (`pyproject.toml`, the `memory` marker), so this branch's CI does not prove them.

### What each read costs

Each read is the median of three runs. The differences are inside the noise of a loaded
machine, so the honest claim is that 6 MB leaves each read where 32 MB had it:

| Read | 32 MB | 6 MB |
| --- | --- | --- |
| One generator's `p_max_pu` | 0.28 s | 0.27 s |
| `GET .../series:index` | 0.02 s | 0.02 s |
| A chart read over the whole partition | 2.78 s | 2.90 s |
| One generator's `p_max_pu` at the oldest version | 0.18 s | 0.16 s |

### Every target answers the same values

Both targets hold 75,537,480 values in 8,623 series, and the chart read over every file of
the partition answers 4474956405.4783 at 32 MB and 4474956405.4780 at 6 MB. The two differ
in the twelfth digit because a sum over more files adds the same numbers in another order.

### 4 MB stays open to the owner

4 MB writes fewer bytes again: an earlier run of the same script measured 56.2 MB for the
23-generator sheet, against the 77.8 MB above. It needs the read's memory limit raised from
24 to at least 28 on macOS, with a new Linux measurement. The tables are what that choice
costs.

## The first save after the upgrade

A save carries a parent's file only when the parent's stored group count is the count the
new target asks for (`_series_carry.build_carry_plan`). After a release changes the target,
no partition of an existing network matches, so the first series save on that network
carries nothing and rewrites every series partition whole, once.

Measured by importing `elec.nc` under the old 32 MB target and saving under the new 6 MB
one (`--import-megabytes 32 --targets 6`): a sheet of one generator took 9.60 s, wrote
1,265 files and 647.4 MB, and grew the git store by 649.2 MB. Every later save costs what
the tables above give.

That one save also leaves two partitions stored as many small files: `Load/p_set` as 1,110
files for 34 groups, and `StorageUnit/inflow` as 52 files for 12 groups, where an import
under the same target writes one file for each group. The write that rewrites a partition
whole copies stored rows through a partitioned `COPY`, which writes a file for each flush,
and that path is not this change. It is a note against the first work that reaches the
copy path, and no change here.

## The measurement

The measurement is a committed script, `backend/ci_scripts/measure_series_save.py`, beside
`measure_import_time.py`, `measure_git_reader.py` and `measure_duals_memory.py`. That is
option A of decision 3, with one difference: option A describes a script that drives a
served app over HTTP, and this one calls the library. Each time it reports therefore leaves
out the HTTP layer.

`report <file>` runs one child process for each candidate target. A child sets the target,
imports the file, saves a sheet of each size, reads the four reads of the acceptance, and
reports what the partitions hold, what each save wrote, and the values the reads answer.
`--import-megabytes` imports under one target and saves under another, which is how the
first save after the upgrade is measured.

The memory figures come from `test_warehouse_memory.py` instead, which is where that limit
lives. The procedure is: set `TARGET_FILE_BYTES`, lower
`_MACOS_READ_BYTES_FOR_EACH_ADDED_VALUE` to 1 so the test reports the measured figure, and
run `test_each_value_a_read_adds_holds_a_few_bytes` for the `GIT` and `NON_VERSIONED`
backends.

#2970 asks for one benchmark script that covers import, save, solve and the chart queries.
This script is where that script's save step comes from when it is written.

## What this leaves out

- The 2.1 s every series save pays whatever it changes. #3083 covers the wait.
- A save that reaches every group of a partition. At 200 generators both targets rewrite
  nearly the whole partition.
- The git store still grows by the size of every rewritten file, because a partition is
  stored uncompressed.
- No upper bound on how many groups one partition is split into. The count is bounded only
  by the partition's series count, so a partition ten times the size of this one holds ten
  times the groups. A cap belongs with the first network that needs one.
- A measurement on the `NON_VERSIONED` backend. The script measures the git store, its
  commits and its blob sizes, which that backend has none of. Both backends read the same
  layout, and the warehouse contract suites run the series reads on both.
- PostgreSQL. It keeps series as rows and reads no `TARGET_FILE_BYTES`.
