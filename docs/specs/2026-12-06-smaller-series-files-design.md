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
network `elec.nc`, a sheet of 23 generators rewrote 258 MB, and a sheet of 200 generators
rewrote the whole partition.

#2969 made a save write one file rather than the whole partition, and that fix reaches a
change of one component. It does not reach a change over many components, because the
hash spreads them over every file.

## The change

`TARGET_FILE_BYTES` in
`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/_series_files.py`
is the size a group's file is aimed at. It was 32 MB. It is now 8 MB.

Nothing else changes. `calculate_group_count` already takes the group count from the
partition's size, so a smaller target splits a partition into more files, each holding
fewer series. A change of `k` components still reaches about
`g * (1 - (1 - 1/g)^k)` of the `g` files, but each file now costs a quarter of what it
did. No reader changes: every reader already takes `{partition}/**/*.parquet`, and a read
that names its series already narrows to the files of their groups by file name.

A partition stored under the old target keeps its files until its first series save, which
splits it under the new one. That is the rule #2969 already wrote, and no migration runs.

## Why 8 MB

Decision 2 of #2969 says the number must come from a measurement, and decision 2 of #3082
names 4 MB and 1 MB as the candidates. The measurement rules both out, and the reason is a
limit neither issue considered.

The run is `backend/ci_scripts/measure_series_save.py` on `elec.nc`, 43,788 components and
8,760 timesteps, on the git backend. The sheet of 23 generators is the case #3082 names:

| Target | Time | Files rewritten | Bytes rewritten | Store after four saves |
| --- | --- | --- | --- | --- |
| 32 MB | 6.37 s | 50 | 258.1 MB | 1304.2 MB |
| 8 MB | 4.99 s | 33 | 110.2 MB | 1111.2 MB |
| 4 MB | 3.37 s | 22 | 56.5 MB | 981.3 MB |
| 1 MB | 3.65 s | 21 | 14.1 MB | 784.9 MB |

4 MB and 1 MB each write fewer bytes than 8 MB, and each breaks the limit
`libs/tz_ps_datawarehouse/tests/test_warehouse_memory.py` puts on a whole-version read. On
ten million values that read holds, for each value:

| Target | Bytes for each value a read holds |
| --- | --- |
| 32 MB | 21.8 |
| 16 MB | 18.6 |
| 8 MB | 18.7 |
| 4 MB | 27.8 |

The limit is 24 on macOS and 16 on Linux, and it is there to catch a read that holds every
value at once. The cost does not fall as the target falls: 8 MB holds less than 32 MB does,
and 4 MB holds half again as much as 8 MB. At 4 MB a group holds fewer values than the
million-row part a read takes a file in, so each file is read in one part, and DuckDB holds
more over twenty such reads than over ten larger ones. 8 MB is the smallest target measured
that keeps the limit.

8 MB also leaves every read of the acceptance where 32 MB had it or faster, each the median
of three runs:

| Read | 32 MB | 8 MB |
| --- | --- | --- |
| One generator's `p_max_pu` | 0.35 s | 0.33 s |
| `GET .../series:index` | 0.02 s | 0.02 s |
| A chart read over the whole partition | 4.30 s | 4.08 s |
| One generator's `p_max_pu` at the oldest version | 0.22 s | 0.19 s |

**4 MB stays open to the owner.** It writes half the bytes 8 MB writes and takes a second
less, and it needs the read's memory limit raised from 24 to 32 on macOS, with a new Linux
measurement. The numbers above are what that choice costs.

## The measurement

The measurement is a committed script, `backend/ci_scripts/measure_series_save.py`, beside
`measure_import_time.py`, `measure_git_reader.py` and `measure_duals_memory.py`. That is
option A of decision 3.

`report <file>` runs one child process for each candidate target. A child sets the target,
imports the file, saves a sheet of each size, and times the four reads of the acceptance,
each as the median of three runs. It drives the library, not a served app, so each time
leaves out reading the request body off the socket and nothing else.

#2970 asks for one benchmark script that covers import, save, solve and the chart queries.
This script is where that script's save step comes from when it is written.

## What this leaves out

- The 2.5 s every series save pays whatever it changes. #3083 covers the wait.
- A save that reaches every file of a partition. At 200 generators both targets rewrite
  the whole partition, and 8 MB rewrites 354 MB where 32 MB rewrites 348 MB, because
  smaller files store the same values in slightly more bytes.
- The git store still grows by the size of every rewritten file, because a partition is
  stored uncompressed.
- No upper bound on how many files one partition is split into. The count is bounded only
  by the partition's series count, so a partition ten times the size of this one holds ten
  times the files. A cap belongs with the first network that needs one.
- PostgreSQL. It keeps series as rows and reads no `TARGET_FILE_BYTES`.
