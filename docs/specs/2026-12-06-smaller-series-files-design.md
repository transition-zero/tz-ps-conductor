# A series file holds less, so a sheet import rewrites less

Issue #3082. The owner's recommendation in that issue is option A of decision 1, and this
document records what it means in the code. Option D, which answers a save before the
write to storage finishes, is #3083 and is not part of this change.

Every figure below comes from one of four runs on one machine, an Apple M-series Mac with
other work on it. Each command below is `uv run python ci_scripts/measure_series_save.py
report elec.nc` with the options named.

- The save, import and store figures, and the first read table: `--targets 32,8,6,4,1`.
- The paired read table: `--targets 32,6 --read-repeats 9`.
- The first save after the target changes: `--targets 6 --import-megabytes 32`.
- The memory figures: `test_warehouse_memory.py`, by the steps under **The measurement**
  below.

One MB is 1,048,576 bytes, as in `TARGET_FILE_BYTES`.

## What is wrong today

A save of a timeseries change rewrites, whole, every stored group that holds a changed
series. A series goes in the group its component name hashes to, so a change over more
than a handful of components reaches nearly every group of the partition.

A user meets this with the **Import a sheet** button on the series page of the Components
tab. The dialog sends every series of the sheet in one `PATCH .../series`. On the PyPSA-Eur
network `elec.nc`, 43,788 components and 8,760 timesteps, a sheet of 23 generators writes
258.6 MB of parquet.

#2969 made a save write one group rather than the whole partition, and that fix reaches a
change of one component. It does not reach a change over many components, because the hash
spreads them over every group.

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
That first save is expensive, and **The first save after the upgrade** below measures it.

## Why 6 MB

Decision 2 of #3082 says the number must come from a measurement, and names 4 MB and 1 MB
as the candidates. The measurement rules out 4 MB on the memory a read holds, and 1 MB on
the time a read takes.

**The bound that decides the number is the memory a whole-version read holds.**
`libs/tz_ps_datawarehouse/tests/test_warehouse_memory.py` limits that cost. Every target
from 32 MB down to 5 MB keeps the limit and 4 MB breaks it, so the passing range ends
between those two. Inside the range a smaller target writes fewer bytes for each save, and
6 MB is the smallest target this change takes: it holds 19.2 bytes for each value against
the 24 the test allows, and it sits one measured step above the 27.4 of 4 MB. 5 MB passes
too, at 19.5 bytes, and nothing here measures what its saves write. Taking it would put the
shipped number next to a jump of 8 bytes that nothing explains.

**A second bound is the import's own layout, and it holds only for a write that copies
nothing.** Such a write, which an import is, gives DuckDB `PART_VALUE_COUNT` values at a
time, one million, and writes a file for each part (`_series_view._write_group`). A target
above `PART_VALUE_COUNT * BYTES_PER_VALUE`, which is 8,000,000 bytes, therefore leaves an
imported group of about the mean size in two files, a full one and a small one. A save does
not work this way: it copies the unchanged series of each group it rewrites through a
partitioned `COPY` (`_series_codec.py`), where DuckDB's flushes decide the file count. This
bound is a reason not to go above 8,000,000 bytes. It does not choose 6 MB.

### What each target writes

Each save sends whole series, as the sheet dialog does, and changes three values of each.
Each save is timed once, so a difference of a few hundred milliseconds says more about the
machine's load than about the files.

| Target | Generators in the sheet | Time | Files written | Bytes written | Store growth |
| --- | --- | --- | --- | --- | --- |
| 32 MB | 1 | 2.38 s | 1 | 19.9 MB | 21.2 MB |
| 32 MB | 5 | 3.23 s | 4 | 73.8 MB | 75.2 MB |
| 32 MB | 23 | 6.17 s | 14 | 258.6 MB | 260.0 MB |
| 32 MB | 200 | 6.89 s | 19 | 347.9 MB | 349.4 MB |
| 8 MB | 1 | 2.20 s | 1 | 4.9 MB | 6.2 MB |
| 8 MB | 5 | 2.55 s | 5 | 24.6 MB | 25.9 MB |
| 8 MB | 23 | 3.69 s | 22 | 110.6 MB | 112.0 MB |
| 8 MB | 200 | 6.74 s | 71 | 353.7 MB | 355.2 MB |
| 6 MB | 1 | 2.12 s | 1 | 4.2 MB | 5.5 MB |
| 6 MB | 5 | 2.44 s | 5 | 18.1 MB | 19.4 MB |
| 6 MB | 23 | 3.27 s | 20 | 77.5 MB | 78.9 MB |
| 6 MB | 200 | 6.18 s | 84 | 320.2 MB | 321.7 MB |
| 4 MB | 1 | 2.16 s | 1 | 3.2 MB | 4.6 MB |
| 4 MB | 5 | 2.40 s | 4 | 11.1 MB | 12.4 MB |
| 4 MB | 23 | 3.05 s | 22 | 56.4 MB | 57.7 MB |
| 4 MB | 200 | 5.90 s | 143 | 285.3 MB | 286.8 MB |
| 1 MB | 1 | 2.38 s | 1 | 0.5 MB | 1.8 MB |
| 1 MB | 5 | 2.51 s | 5 | 2.6 MB | 3.9 MB |
| 1 MB | 23 | 2.69 s | 21 | 14.2 MB | 15.5 MB |
| 1 MB | 200 | 4.46 s | 344 | 120.9 MB | 122.3 MB |

The column of files is the count of partition files the save added or changed. A file the
save rewrote with the bytes it already held is not in it, because a tree diff sees the blob
and not the write. A save writes one file for each group it rewrites, until it rewrites
more than about 100 of them; **A save over more than 100 groups** below says what happens
then, and that is why the 4 MB and 1 MB rows at 200 generators hold more files than groups.

The import and the whole store:

| Target | Import | Store after the import | The four saves grew it by |
| --- | --- | --- | --- |
| 32 MB | 8.1 s | 596.6 MB | 705.8 MB |
| 8 MB | 8.8 s | 609.1 MB | 499.3 MB |
| 6 MB | 8.7 s | 611.6 MB | 425.5 MB |
| 4 MB | 9.2 s | 615.5 MB | 361.4 MB |
| 1 MB | 12.6 s | 638.1 MB | 143.5 MB |

### The stored files

Decision 2 of #3082 asks what the stored sizes are, not what the target is. These are the
files the import leaves:

| Target | Partition | Groups | Files | Size | Mean file |
| --- | --- | --- | --- | --- | --- |
| 32 MB | `Generator/p_max_pu` | 19 | 84 | 350.6 MB | 4.2 MB |
| 32 MB | `Load/p_set` | 7 | 29 | 176.9 MB | 6.1 MB |
| 32 MB | `StorageUnit/inflow` | 3 | 11 | 67.5 MB | 6.1 MB |
| 8 MB | `Generator/p_max_pu` | 73 | 121 | 361.2 MB | 3.0 MB |
| 8 MB | `Load/p_set` | 26 | 39 | 178.0 MB | 4.6 MB |
| 8 MB | `StorageUnit/inflow` | 9 | 13 | 68.1 MB | 5.2 MB |
| 6 MB | `Generator/p_max_pu` | 97 | 98 | 364.3 MB | 3.7 MB |
| 6 MB | `Load/p_set` | 34 | 34 | 178.0 MB | 5.2 MB |
| 6 MB | `StorageUnit/inflow` | 12 | 12 | 67.5 MB | 5.6 MB |
| 4 MB | `Generator/p_max_pu` | 145 | 145 | 367.4 MB | 2.5 MB |
| 4 MB | `Load/p_set` | 51 | 51 | 178.2 MB | 3.5 MB |
| 4 MB | `StorageUnit/inflow` | 18 | 18 | 68.2 MB | 3.8 MB |
| 1 MB | `Generator/p_max_pu` | 577 | 577 | 386.9 MB | 0.7 MB |
| 1 MB | `Load/p_set` | 201 | 201 | 179.8 MB | 0.9 MB |
| 1 MB | `StorageUnit/inflow` | 69 | 69 | 69.7 MB | 1.0 MB |

At 6 MB a group of about the mean size is one file. One of the 97 generator groups holds
more series than the mean and goes past one part, so that import leaves 98 files. At 8 MB
the mean group itself goes past one part, which is the second bound above. A smaller file
stores the same values in slightly more bytes, so the partition grows by about 4 percent
between 32 MB and 6 MB.

### What a read holds

On ten million values, a whole-version read holds, for each value:

| Target | GIT | NON_VERSIONED |
| --- | --- | --- |
| 32 MB | 21.5 | 21.5 |
| 16 MB | 18.1 | 18.0 |
| 8 MB | 18.4 | 18.2 |
| 6 MB | 19.2 | 19.0 |
| 5 MB | 19.5 | 19.4 |
| 4 MB | 27.4 | 27.3 |

The limit is 24 bytes on macOS and 16 on every other system, and it is there to catch a
read that holds every value at once. The cost does not move with the target in one
direction: it falls from 32 MB to 16 MB, stays between 18 and 20 bytes from 16 MB down to
5 MB, and then jumps by 8 bytes at 4 MB. 5 MB is measured for that reason, so the jump is
known to sit between 5 MB and 4 MB and not just below 6 MB. Nothing here measures why it
jumps, and these figures are the result, not the explanation.

Three limits of this evidence.

1. These are macOS figures from one machine. No figure exists at any of these targets for
   Linux or for Windows, which take the limit of 16 and which the nightly runs. The last
   pair measured together, before the split into groups, was 18.8 on macOS and 13.5 on
   Linux, so macOS sat 5.3 bytes above Linux. If that difference held, 6 MB would cost
   about 13.9 bytes on Linux. The jump at 4 MB shows the cost does not move the same way at
   every target, so take that as a weak inference from two old figures and not as a
   measurement.
2. The test imports and then reads, so these figures are for the layout an import leaves.
   No figure covers the fragmented layout of the section below.
3. The memory tests run nightly and not on a pull request (owner, 2026-11-05).
   `backend-tests.yml` runs them only for a caller that passes `memory: true`, which the
   nightly does, on Linux, Windows and macOS. This branch's CI therefore does not prove any
   of these figures, and those three nightly jobs are the first that will.

### What each read costs

Each read below is the median of three runs. The chart read is not the grouped chart of the
Visualisation tab: on a year of hourly series for 8,623 generators the engine's cell limit
refuses that one whatever the files hold, so the script sends one number over the whole
partition, which storage works out from every file of it. It stands in for the tab's chart
and reads the same files.

| Read | 32 MB | 8 MB | 6 MB | 4 MB | 1 MB |
| --- | --- | --- | --- | --- | --- |
| One generator's `p_max_pu` | 0.26 s | 0.28 s | 0.26 s | 0.28 s | 0.33 s |
| `GET .../series:index` | 0.02 s | 0.02 s | 0.02 s | 0.02 s | 0.02 s |
| A chart over the whole generator partition | 2.84 s | 2.84 s | 2.94 s | 2.95 s | 3.13 s |
| One generator's `p_max_pu` at the oldest version | 0.16 s | 0.16 s | 0.16 s | 0.16 s | 0.16 s |
| One load's `p_set` | 0.26 s | 0.26 s | 0.27 s | 0.28 s | 0.32 s |
| A chart over the whole load partition | 1.33 s | 1.33 s | 1.35 s | 1.34 s | 1.41 s |

**A read is a few percent slower at 6 MB, and the acceptance of #3082 asks for no
slowdown.** Three runs cannot separate that from the machine's load, so 32 MB and 6 MB were
measured again with nine runs of each read:

| Read | 32 MB median | 32 MB range | 6 MB median | 6 MB range | Change |
| --- | --- | --- | --- | --- | --- |
| One generator's `p_max_pu` | 0.253 s | 0.247 to 0.256 | 0.269 s | 0.261 to 0.284 | 6 percent |
| `GET .../series:index` | 0.017 s | 0.017 to 0.092 | 0.016 s | 0.016 to 0.018 | none |
| A chart over the generator partition | 2.821 s | 2.739 to 2.971 | 2.859 s | 2.846 to 3.015 | 1 percent |
| One generator's `p_max_pu`, oldest version | 0.164 s | 0.161 to 0.249 | 0.163 s | 0.157 to 0.249 | none |
| One load's `p_set` | 0.258 s | 0.255 to 0.332 | 0.281 s | 0.271 to 0.341 | 9 percent |
| A chart over the load partition | 1.355 s | 1.307 to 1.414 | 1.412 s | 1.379 to 1.508 | 4 percent |

The two single-series reads are slower by more than the run-to-run spread: 16 ms on one
generator's series, where the two ranges do not meet at all, and 23 ms on one load's. In
cost for the user that is 0.27 s against 0.25 s. The likely reason, which nothing here
measures, is that the read lists the partition's file names before it narrows to the group
it wants, and the generator partition holds 97 names rather than 19.

The owner therefore has a trade to weigh, not a free win: a sheet of 23 generators writes
77.5 MB rather than 258.6 MB, and a read of one series costs about 6 percent more.

### Why not 8 MB, 4 MB or 1 MB

- **8 MB** keeps the memory limit as 6 MB does, and holds 18.4 bytes for each value where
  6 MB holds 19.2. It writes 110.6 MB for the 23-generator sheet where 6 MB writes 77.5 MB,
  and its four saves grow the store by 499.3 MB where 6 MB grows it by 425.5 MB. The saved
  bytes are what chooses 6 MB over 8 MB, and 0.8 bytes for each value of read memory is
  what that costs.
- **4 MB** writes 56.4 MB for the same sheet, and breaks the read's memory limit at 27.4
  bytes for each value. It needs that limit raised from 24 to at least 28 on macOS, with a
  new Linux measurement. The tables above are what that choice would buy.
- **1 MB** writes 14.2 MB for the same sheet, and the time its reads take rules it out.
  One series takes 0.33 s against 0.26 s at 32 MB, which is a quarter more where 6 MB costs
  a few percent, and its chart read takes 3.13 s against 2.84 s. Its import takes 12.6 s
  against 8.1 s, and it stores the generator partition as 577 groups, over the 100 groups
  a save can write as one file each. Nothing here measures the memory it holds.

### Every target answers the same series

Each target holds 75,537,480 values in 8,623 series, and the chart over every file of the
generator partition answers 4474956405.4780 to 4474956405.4781. The last digits differ
because a sum over more files adds the same numbers in another order.

That is a smoke check and not a proof: a sum reads the same number for two different sets
of values, and it runs on the git backend alone. What proves that a read answers the same
series is the warehouse contract suite, which runs the series reads on every backend, and
`test_series_codec.py`, which pins the file names and the values a write leaves.

## The first save after the target changes

A save carries a parent's file only when the parent's stored group count is the count the
new target asks for (`_series_carry.build_carry_plan`). `calculate_group_count` caps the
count at the partition's series count, so a partition of few long series keeps its count
and carries as before, however large it is. Every partition whose count changes does not,
so the first series save on a network stored under the old target rewrites each of those
whole, once.

Measured by importing `elec.nc` under the old 32 MB target and saving under the new 6 MB
one: a sheet of one generator took 9.66 s, wrote 1,251 files and 647.7 MB, and grew the git
store by 649.4 MB. The three later saves of that run took 2.90 s, 3.67 s and 6.27 s, where
the same saves on a network imported at 6 MB took 2.44 s, 3.27 s and 6.18 s.

## A save over more than 100 groups splits them

DuckDB holds at most `partitioned_write_max_open_files` files open in one partitioned
`COPY`, and that is 100 by default in the pinned DuckDB 1.5.6. Nothing in the repository
sets it. A save writes every group it rewrites in one such `COPY`, so a save over more than
about 100 groups writes several files for some of them. At 200 generators:

| Target | Groups the hash reaches | Files the save wrote |
| --- | --- | --- |
| 32 MB | 19.0 | 19 |
| 8 MB | 68.4 | 71 |
| 6 MB | 84.8 | 84 |
| 4 MB | 108.7 | 143 |
| 1 MB | 169.1 | 344 |

The reached count is `g * (1 - (1 - 1/g)^k)` for `k` changed components over `g` groups. Up
to about 100 groups the save writes one file for each; past it the file count runs away. The
first save after the target changes is the same effect at its worst: it rewrote all 143
groups of the network and wrote 1,251 files.

**This change makes that case reachable where it was not.** At 32 MB `elec.nc` holds 29
groups in all, so no save could pass 100. At 6 MB it holds 143. A sheet over generators and
loads together, or a save that rewrites a whole partition of more than 100 groups, now can.

**A split group stays split.** A save carries a group as it is stored, several files and
all (`is_laid_out_in_groups` accepts them), and only a save that changes one of that group's
series writes it again as one file. A partition nobody edits therefore keeps its split files
for good. After the save measured above, `Load/p_set` holds 1,098 files for 34 groups and
`StorageUnit/inflow` 51 for 12.

A read of such a partition costs about 40 percent more: one load's `p_set` takes 0.37 s
against 0.27 s, and the chart over that partition 1.91 s against 1.35 s.

This change fixes neither case, because neither is a tuning of this constant. Two fixes
exist.

- Set `partitioned_write_max_open_files` above the largest group count a save can reach.
  That is one line beside the flush threshold in `_series_codec.py`, and it costs write
  memory, which `backend/CLAUDE.md` pins on a measurement.
- Write one `COPY` for each group rather than one for the version. That is about 20 lines in
  `StoredSeries.write` plus a test, and it trades the write's parallelism.

Each needs a new run of the memory tests and of this script. Which one to take is the
owner's call, and it is a ticket of its own.

## The measurement

The measurement is a committed script, `backend/ci_scripts/measure_series_save.py`, beside
`measure_import_time.py`, `measure_git_reader.py` and `measure_duals_memory.py`. That is
option A of decision 3, with one difference: option A describes a script that drives a
served app over HTTP, and this one calls the library, so each time it reports leaves out
the HTTP layer.

`report <file>` runs one child process for each candidate target. A child sets the target,
imports the file, saves a sheet of each size, reads the six reads, and reports what the
partitions hold, what each save wrote, and the numbers the reads answer.
`--import-megabytes` imports under one target and saves under another, which is how the
first save after the upgrade is measured.

#2970 asks for one benchmark script that covers import, save, solve and the chart queries.
This script is where that script's save step comes from when it is written.

The memory figures come from `test_warehouse_memory.py` instead, which is where that limit
lives. To measure a target again:

1. Set `TARGET_FILE_BYTES` to that target.
2. Set `_MACOS_READ_BYTES_FOR_EACH_ADDED_VALUE` to 1, so the test reports the figure it
   measured.
3. Run `test_each_value_a_read_adds_holds_a_few_bytes` for the `GIT` and `NON_VERSIONED`
   backends.
4. Put both constants back.

## What this leaves out

- The 2.1 s every series save pays whatever it changes. #3083 covers the wait.
- A save that reaches most groups of a partition. At 200 generators the save writes 99
  percent of the generator partition's bytes at 32 MB, 88 percent at 6 MB and 31 percent at
  1 MB.
- The split files a save over more than 100 groups leaves, which the section above measures
  and sizes.
- A read that is a few percent slower, which **What each read costs** measures.
- The git store still grows by the size of every rewritten file, because a partition is
  stored uncompressed.
- No upper bound on how many groups one partition is split into. The count is bounded only
  by the partition's series count, so a partition ten times the size of this one holds ten
  times the groups. A cap belongs with the first network that needs one.
- A measurement on the `NON_VERSIONED` backend. This script measures the git store, its
  commits and its blob sizes, which that backend has none of. Both backends read the same
  layout, and the warehouse contract suite runs the series reads on both.
- PostgreSQL. It keeps series as rows and reads no `TARGET_FILE_BYTES`.
