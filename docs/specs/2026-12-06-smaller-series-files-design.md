# A series file holds less, so a sheet import rewrites less

Issue #3082. The owner's recommendation in that issue is option A of decision 1, and this
document records what it means in the code. Option D, which answers a save before the
write to storage finishes, is #3083 and is not part of this change.

Every figure below comes from the four commands of the measurement script listed here,
from the memory test at each target, and from the three runs named in **A save holds open
every file it writes**. Those three are one `report elec.nc --targets 6
--import-megabytes 32` with the open-file limit set, the same command with the limit taken
out of the source, and an earlier run of the first. `/usr/bin/time -l` wrapped the first
two. One machine made them all, an Apple M-series Mac with
other work on it. Each script command is `uv run python ci_scripts/measure_series_save.py
report elec.nc` with the options named.

- The save, import, store, file and read figures: `--targets 32,8,6,4,1`.
- The paired read table: `--targets 32,6 --read-repeats 9`.
- The first save after the target changes: `--targets 6 --import-megabytes 32`.
- The grouped chart read, and every other read again, on the committed script:
  `--targets 32,8,6,4,1`. It reached the first four targets before a two-hour limit stopped
  it.

The first three ran a revision of the script that had no grouped chart read, so each of
their read tables holds one read fewer than the committed script measures. The paired table
also leaves out the index read after the saves, which that run measured.

The memory figures come from `test_warehouse_memory.py` instead, at six targets on two
backends, by the steps under **The measurement** below.

One MB is 1,048,576 bytes, as in `TARGET_FILE_BYTES`.

## What is wrong today

A save of a timeseries change rewrites, whole, every stored group that holds a changed
series. A series goes in the group its component name hashes to. A change over more than a
handful of components therefore reaches nearly every group of the partition.

A user meets this with the **Import a sheet** button on the series page of the Components
tab. The dialog sends every series of the sheet in one `PATCH .../series`. On the PyPSA-Eur
network `elec.nc`, 43,788 components and 8,760 timesteps, a sheet of 23 generators writes
258.5 MB of parquet.

#2969 made a save write one group rather than the whole partition, and that fix reaches a
change of one component. It does not reach a change over many components, because the hash
spreads them over every group.

**The 32 MB figures here are smaller than the ones in #3082, and the change is not the
reason.** The issue measured 434 MB of store growth and 10.48 s for that sheet, where this
table measures 260.0 MB and 6.06 s, and a 350.6 MB generator partition against its 556 MB.
Three differences account for it. `8426ce05c` turned on ZSTD for a stored series file on
2026-12-05, one day after the issue, so the same values now store in fewer bytes. The
issue's machine ran under a load average of 8 to 12. The issue measured the dialog's
`PATCH`, and this script calls the library, so no figure here holds the HTTP layer.

## The change

`TARGET_FILE_BYTES` in
`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/_series_files.py`
is the size a group of a partition is aimed at. It was 32 MB. It is now 6 MB.

One other thing changes, the open-file limit a save sets, which **A save holds open every
file it writes** below covers. `calculate_group_count` already takes the group count from
the
partition's size, so a smaller target splits a partition into more groups, each holding
fewer series. A change of `k` components still reaches about `g * (1 - (1 - 1/g)^k)` of the
`g` groups. Each group now holds about a fifth of the series it held. No reader
changes: every reader already takes `{partition}/**/*.parquet`, and a read that names its
series already narrows to the files of their groups by file name.

A partition stored under the old target keeps its files until a series save rewrites it,
which splits it under the new one. That is the rule #2969 already wrote, and no migration
runs. That first save is expensive, and **The first save after the upgrade** below
measures it.

## Why 6 MB

Decision 2 of #3082 says the number must come from a measurement, and names 4 MB and 1 MB
as the candidates. The measurement rules out 4 MB on the memory a read holds, and 1 MB on
the time a read takes.

**The bound that decides the number is the memory a whole-version read holds.**
`libs/tz_ps_datawarehouse/tests/test_warehouse_memory.py` limits that cost. On macOS each
measured target from 32 MB down to 5 MB keeps the limit, and 4 MB is the only measured
target that breaks it. Nothing measures a target between two measured ones, and the cost
does not fall as the target falls, so nothing here says where the limit starts to fail.
Among the measured targets that keep it, a smaller one writes fewer bytes for a sheet that
reaches part of a partition, and 6 MB is the smallest this change takes. 6 MB holds 19.2
bytes for each value against the 24 the test allows. 5 MB passes too, at 19.5 bytes, and
nothing here measures what its saves write. Taking 5 MB would put the shipped number one
measured step from the jump of 8 bytes at 4 MB, which nothing explains.

**A second bound is the import's own layout, and it holds only for a write that copies
nothing.** Such a write, which an import is, gives DuckDB one million values at a time,
`PART_VALUE_COUNT`. It writes a file for each part (`_series_view._write_group`).
`PART_VALUE_COUNT * BYTES_PER_VALUE` is 8,000,000 bytes. A target above that leaves room
for a group of more than one part, and on this network the mean group at 8 MB takes two
files, a full one and a small one. Whether it does depends on the partition: a group count
is rounded up, so a partition can hold groups under one part at any target. A save does
not work this way. It copies the unchanged series of each group it rewrites through one
partitioned `COPY` (`_series_codec.py`), which decides the file count itself. This
bound is a reason not to go above 8,000,000 bytes. It does not choose 6 MB.

### What each target writes

Each save sends whole series, as the sheet dialog does, and changes three values of each.
Each save is timed once, so a difference of a few hundred milliseconds says more about the
machine's load than about the files.

| Target | Generators in the sheet | Time | Groups written | Files written | Parquet bytes added or changed | Store growth |
| --- | --- | --- | --- | --- | --- | --- |
| 32 MB | 1 | 2.34 s | 1 | 1 | 19.8 MB | 21.1 MB |
| 32 MB | 5 | 3.28 s | 4 | 4 | 73.6 MB | 74.9 MB |
| 32 MB | 23 | 6.06 s | 14 | 14 | 258.5 MB | 260.0 MB |
| 32 MB | 200 | 6.96 s | 19 | 19 | 348.1 MB | 349.6 MB |
| 8 MB | 1 | 2.14 s | 1 | 1 | 4.9 MB | 6.2 MB |
| 8 MB | 5 | 2.62 s | 5 | 5 | 24.7 MB | 26.0 MB |
| 8 MB | 23 | 4.63 s | 22 | 22 | 110.7 MB | 112.1 MB |
| 8 MB | 200 | 6.49 s | 71 | 71 | 354.0 MB | 355.5 MB |
| 6 MB | 1 | 2.09 s | 1 | 1 | 4.2 MB | 5.5 MB |
| 6 MB | 5 | 2.49 s | 5 | 5 | 18.1 MB | 19.4 MB |
| 6 MB | 23 | 3.19 s | 20 | 20 | 77.6 MB | 78.9 MB |
| 6 MB | 200 | 6.17 s | 84 | 84 | 320.5 MB | 321.9 MB |
| 4 MB | 1 | 2.12 s | 1 | 1 | 3.2 MB | 4.6 MB |
| 4 MB | 5 | 2.41 s | 4 | 4 | 11.1 MB | 12.5 MB |
| 4 MB | 23 | 3.00 s | 22 | 22 | 56.4 MB | 57.7 MB |
| 4 MB | 200 | 5.88 s | 112 | 136 | 286.4 MB | 287.9 MB |
| 1 MB | 1 | 2.36 s | 1 | 1 | 0.5 MB | 1.8 MB |
| 1 MB | 5 | 2.58 s | 5 | 5 | 2.6 MB | 3.9 MB |
| 1 MB | 23 | 2.73 s | 21 | 21 | 14.2 MB | 15.6 MB |
| 1 MB | 200 | 4.59 s | 170 | 349 | 120.9 MB | 122.3 MB |

The groups, files and parquet bytes come from a tree diff of the two commits, and a file
the save rewrote with the bytes it already held is in none of them. The groups column
counts the distinct groups those files belong to. Store growth is measured apart from
them, as the size of the `.git` directory before and after the save.

**The 4 MB and 1 MB rows of this table are the behaviour before #3155.** The run that
filled it left DuckDB's open-file limit at its default of 100, so the two saves over more
groups than that wrote more files than groups: 136 files for 112 groups at 4 MB, and 349 for
170 at 1 MB. Those two saves also left the layout that every later figure at 4 MB and at 1
MB was measured on, the times, the bytes, the store growth and the reads after the saves
included.
The save now holds open one writer for each file its plan asks for, so each of those groups
is one file. A single-save run at 4 MB measured 112 files for 112 groups, and the paired
runs under **A save holds open every file it writes** measure the same change at 143
groups. Every other cell of this table is a save of 84 groups or fewer, which the default
limit already held, so the limit does not move it. A new run of the whole table needs a
machine with nothing else on it, and nobody has run one.

The import and the whole store:

| Target | Import | Store after the import | The four saves grew it by |
| --- | --- | --- | --- |
| 32 MB | 8.3 s | 596.6 MB | 705.7 MB |
| 8 MB | 8.6 s | 609.1 MB | 499.8 MB |
| 6 MB | 8.6 s | 611.6 MB | 425.7 MB |
| 4 MB | 8.9 s | 615.5 MB | 362.6 MB |
| 1 MB | 12.4 s | 638.1 MB | 143.6 MB |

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
stores the same values in slightly more bytes. Between 32 MB and 6 MB the generator partition
grows by 3.9 percent, the load partition by 0.6 percent, and the storage unit partition not
at all.

### What a read holds

The test writes a synthetic network and reads the whole version back into arrays, twice,
once of 115 series and once of 1,142, each of 8,760 timesteps, in a child process of its
own. Each child takes its baseline RSS after it has built the warehouse, warmed up and
collected garbage, and reports its sampled peak beside it. The test subtracts the small
read's growth from the large read's, divides by the values between them, and reports the
median of three such pairs. The figures are therefore the fixture's own layout at that
target, in bytes for each added value:

| Target | GIT | NON_VERSIONED |
| --- | --- | --- |
| 32 MB | 21.5 | 21.5 |
| 16 MB | 18.1 | 18.0 |
| 8 MB | 18.4 | 18.2 |
| 6 MB | 19.2 | 19.0 |
| 5 MB | 19.5 | 19.4 |
| 4 MB | 27.4 | 27.3 |

The limit is 24 bytes on macOS and 16 on every other system, and the test allows a figure
equal to it. It bounds what a read holds while it keeps every value in arrays. The cost does
not move with the target in one direction. It falls from 32 MB to 16 MB, stays between 18
and 20 bytes from 16 MB down to 5 MB, and is 8 bytes higher at 4 MB. 5 MB is measured for
that reason, so the step up is between 5 MB and 4 MB and not just below 6 MB. Nothing here
measures why it steps up, and these figures are the result, not the explanation.

Four limits of this evidence.

1. These are macOS figures from one machine. No figure exists at any of these targets for
   Linux or for Windows, which take the limit of 16 and which the nightly runs. The
   nightly run 47635723722 ran on this branch's parent commit `0eb799838`, which already
   stores a partition in 32 MB groups. Its Linux and Windows memory jobs passed. That
   layout costs 21.5 bytes on this Mac. On those two systems its median is therefore 16 or
   less, so the gap to this Mac is at least 5.5 bytes. No run measures that gap at 6 MB.
   The jump at 4 MB shows the cost does not move the same way at every target.
2. The test imports and then reads, so these figures are for the layout an import leaves.
   Every save measured here leaves one file for each group, so no figure covers a
   partition of split files.
3. One run of the memory test in a Linux container would add one Linux figure. It costs a
   copy of the repository and a `uv sync` for Linux, which is about 20 minutes, and it
   measures a container's accounting rather than the CI runner's, so it would leave Windows
   and both runners unmeasured. Nobody has run it.
4. The memory tests run nightly and not on a pull request (owner, 2026-11-05).
   `backend-tests.yml` runs them only for a caller that passes `memory: true`, which the
   nightly does, on Linux, Windows and macOS. This branch's CI therefore reads none of
   these figures. The nightly jobs are the first to run the test on the 6 MB layout, and each
   proves only that its own runner keeps the limit on this fixture, never what the figure
   is.

### What each read costs

The four saves change the layout the reads then run on, so each read is timed twice: on the
layout the import left, and again after the saves. **The first table is the one that
compares targets.** At 32 MB the four saves rewrite the generator partition's 84 imported
files as 19, and at 6 MB they take its 98 files to 97. A comparison after the saves
therefore compares two layouts as well as two targets.

Two chart reads are measured, and they take different paths. The first sends one number
over the whole partition, which storage works out from every file of it, with no cell limit.
The second is the Visualisation tab's own shape, grouped by carrier, which the engine
answers on a grid and so keeps a cell limit of 25,000,000 cells. For each reference of the
formula, `cell_counts.py` counts the components it matches once, and once for each timestep
where the value varies over time. The chart multiplies `p_nom`, which does not vary, by
`p_max_pu`, which does, so a carrier of N generators counts N plus N times 8,760 cells. The
script tries each carrier of the generators, the largest first, and takes the first one the
limit allows. On `elec.nc` that is `ror`, whose 1,893 generators count 16,584,573 cells by
that arithmetic, and `onwind`, the next size up at 2,979, counts 26,099,019 and is refused.
The hash spreads the chosen carrier's series over the partition's groups.

On the layout the import left, each read the median of three runs:

| Read | 32 MB | 8 MB | 6 MB | 4 MB | 1 MB |
| --- | --- | --- | --- | --- | --- |
| One generator's `p_max_pu` | 0.24 s | 0.25 s | 0.24 s | 0.25 s | 0.30 s |
| `GET .../series:index` | 0.02 s | 0.02 s | 0.02 s | 0.02 s | 0.02 s |
| A chart over the whole generator partition | 2.81 s | 2.81 s | 2.78 s | 2.78 s | 3.01 s |
| One load's `p_set` | 0.25 s | 0.26 s | 0.25 s | 0.26 s | 0.30 s |
| A chart over the whole load partition | 1.30 s | 1.30 s | 1.29 s | 1.30 s | 1.36 s |

After the four saves:

| Read | 32 MB | 8 MB | 6 MB | 4 MB | 1 MB |
| --- | --- | --- | --- | --- | --- |
| One generator's `p_max_pu` | 0.26 s | 0.26 s | 0.26 s | 0.27 s | 0.33 s |
| `GET .../series:index` | 0.02 s | 0.02 s | 0.02 s | 0.02 s | 0.02 s |
| A chart over the whole generator partition | 2.85 s | 2.89 s | 2.91 s | 2.92 s | 3.26 s |
| One generator's `p_max_pu` at the oldest version | 0.17 s | 0.16 s | 0.16 s | 0.16 s | 0.16 s |
| One load's `p_set` | 0.28 s | 0.27 s | 0.27 s | 0.28 s | 0.33 s |
| A chart over the whole load partition | 1.39 s | 1.37 s | 1.37 s | 1.38 s | 1.39 s |

**The acceptance of #3082 asks for no read slowdown, and three runs cannot separate a few
percent from the machine's load.** So 32 MB and 6 MB were measured again with nine runs of
each read, on both layouts:

| Read | 32 MB median | 32 MB range | 6 MB median | 6 MB range |
| --- | --- | --- | --- | --- |
| One generator's `p_max_pu`, import's layout | 0.245 s | 0.244 to 0.249 | 0.256 s | 0.249 to 0.262 |
| `GET .../series:index`, import's layout | 0.018 s | 0.017 to 0.078 | 0.017 s | 0.017 to 0.075 |
| Generator chart, import's layout | 2.858 s | 2.775 to 2.914 | 2.841 s | 2.767 to 2.950 |
| One load's `p_set`, import's layout | 0.256 s | 0.255 to 0.315 | 0.256 s | 0.253 to 0.315 |
| Load chart, import's layout | 1.324 s | 1.306 to 1.430 | 1.301 s | 1.291 to 1.381 |
| One generator's `p_max_pu`, after the saves | 0.261 s | 0.260 to 0.336 | 0.269 s | 0.263 to 0.275 |
| Generator chart, after the saves | 2.817 s | 2.772 to 2.888 | 2.902 s | 2.831 to 2.978 |
| One generator's `p_max_pu`, oldest version | 0.168 s | 0.164 to 0.251 | 0.163 s | 0.158 to 0.240 |
| One load's `p_set`, after the saves | 0.264 s | 0.259 to 0.340 | 0.270 s | 0.268 to 0.347 |
| Load chart, after the saves | 1.337 s | 1.325 to 1.416 | 1.334 s | 1.317 to 1.422 |

A later command measured 32, 8, 6 and 4 MB again, with the grouped chart, as the median of
three runs:

| Read | 32 MB | 8 MB | 6 MB | 4 MB |
| --- | --- | --- | --- | --- |
| The Visualisation tab's chart, import's layout | 2.729 s | 2.824 s | 2.822 s | 2.761 s |
| The Visualisation tab's chart, after the saves | 3.024 s | 3.044 s | 3.012 s | 2.847 s |
| One generator's `p_max_pu`, import's layout | 0.301 s | 0.288 s | 0.290 s | 0.292 s |
| One generator's `p_max_pu`, after the saves | 0.304 s | 0.288 s | 0.308 s | 0.294 s |

Each read runs three times and reports the median, or nine times in the paired command, so
the first of its runs is its first call in that process and the median is not. Before the
timers that follow the saves, the whole-partition chart and a read of every generator's
values each run once. The grouped chart has one run more than the others on the import's
layout, because the carrier search runs the chosen query there, and none after the saves,
because that search runs once.

**No median in the tables above is more than 93 ms slower at 6 MB than at 32 MB, and that
93 ms is 3 percent of the read.** The two chart reads carry it. Both sides of every pair
below come from one command, so they share this machine and one procedure. A command takes
its targets one after another in a child process each, so nothing holds the machine's load
equal between the two sides, and the layouts differ by the file counts this change is
about. A command also runs its targets in the order it is given, so the first target always
reads a colder page cache and a cooler machine. No run alternates that order, and no figure
here measures what the order is worth. An alternating or random order needs a new loop in
the script, about 40 lines, and a new run of every measurement above.

- The Visualisation tab's grouped chart, read on the layout the import leaves, takes
  2.729 s at 32 MB against 2.822 s at 6 MB. That is the 93 ms. Its three runs on each side
  span 2.694 to 2.778 and 2.747 to 2.847, so the two overlap. After the saves the same read
  is 12 ms faster at 6 MB.
- The chart over the whole generator partition, read after the saves, takes 2.817 s against
  2.902 s in the paired command. That is 85 ms, also 3 percent. The five-target command
  points the same way, 2.85 s against 2.91 s. The paired ranges overlap between 2.831 s and
  2.888 s, so the size of the gap is not settled. On the import's layout the same read is
  17 ms faster at 6 MB.
- Every single-series read moves by 11 ms or less, in both directions. One generator's
  series on the import's layout is 11 ms slower at 6 MB in the paired command, 0.245 s
  against 0.256 s, which is 4.5 percent of that read, and 11 ms faster in the later command,
  0.301 s against 0.290 s. That read at 32 MB measures 0.245 s in the one command and
  0.301 s in the other, and its three runs inside the second figure span 0.279 s to 0.345 s.
  A difference of about 60 ms on it is therefore inside what this machine moves by on its
  own. After the saves it is 8 ms slower at 6 MB in the paired command and 4 ms in the
  later one, and one load's series 6 ms.
- The reads that measure the same or faster at 6 MB, all from the paired command: the index
  read, 0.018 s against 0.017 s; one load's series on the import's layout, 0.256 s on both;
  the chart over the whole load partition, 1.324 s against 1.301 s, so 23 ms faster, and
  1.337 s against 1.334 s after the saves; and one generator's series at the oldest version,
  0.168 s against 0.163 s, which only the reads after the saves cover.

No read at 32 MB or at 6 MB is of a partition the open-file limit split. Every save of
those two targets wrote 84 groups or fewer, under DuckDB's default of 100, and the first
save after the upgrade leaves one file for each group, as **A save holds open every file it
writes** measures. The 6 MB import leaves 98 files for 97 generator groups, because one
group holds more values than one part, and the reads at 4 MB and at 1 MB are of the split
layout the paragraph above describes.

The owner therefore has a trade to weigh: a sheet of 23 generators writes 77.6 MB rather
than 258.5 MB, and two chart reads measure about 3 percent slower.

### Why not 8 MB, 4 MB or 1 MB

- **8 MB** keeps the memory limit as 6 MB does, and holds 18.4 bytes for each value where
  6 MB holds 19.2. It writes 110.7 MB for the 23-generator sheet where 6 MB writes 77.6 MB.
  Its four saves grow the store by 499.8 MB where 6 MB grows it by 425.7 MB. The saved
  bytes are what chooses 6 MB over 8 MB, and 0.8 bytes for each value of read memory is
  what that costs.
- **4 MB** writes 56.4 MB for the same sheet, and breaks the read's memory limit at 27.4
  bytes for each value. It needs that limit raised from 24 to at least 28 on macOS, with a
  new Linux measurement. The tables above are what that choice would buy.
- **1 MB** writes 14.2 MB for the same sheet, and the time its reads take rules it out. On
  every read of both five-target tables but the index read and the oldest version's read,
  1 MB is the slowest target or ties for it, where the other four agree within about 10 ms
  of each other. Its chart over the whole generator partition takes 3.26 s after the saves
  against 2.85 s to 2.92 s at the others, and 3.01 s against 2.78 s to 2.81 s on the
  import's layout. Its import takes 12.4 s against 8.3 s. It stores the generator
  partition as 577 groups, which asks a save for 577 open writers, where a soft limit of 256
  gives a budget of 128. No command that
  measured the grouped chart reached 1 MB inside the two hours a background run is given,
  so that read has no 1 MB figure. Nothing here measures the memory it holds.

### Every target answers the same values

The generator partition holds 75,537,480 values in 8,623 series at every target. The
script reads every one of them back, in the order of the component names, and hashes them.
All five targets answer the same digest, `ea968c1c65206346`, and so does the same import
and the same saves on the `NON_VERSIONED` backend:

| Target | GIT | NON_VERSIONED |
| --- | --- | --- |
| 32 MB | `ea968c1c65206346` | `ea968c1c65206346` |
| 8 MB | `ea968c1c65206346` | `ea968c1c65206346` |
| 6 MB | `ea968c1c65206346` | `ea968c1c65206346` |
| 4 MB | `ea968c1c65206346` | `ea968c1c65206346` |
| 1 MB | `ea968c1c65206346` | `ea968c1c65206346` |

Two digests are comparable when the two runs took the same file and the same sheet
sequence, which is how the upgrade below is compared against this table. A different sheet
sequence stores different values and digests differently. A read therefore answers the
same values for the same series in the same order, at every file count, and on either
backend that stores parquet. Three bounds on that. The digest covers the generator
partition alone. It is taken after the last sheet, so for a value that a sheet wrote it
carries only the last write, and the four sheets write 600 distinct values of the
75,537,480, in 687 assignments. And it compares two runs against each other, not either
run against a value the document states, so it shows that two layouts answer alike and not
that either is right. A chart over the whole partition answers 4474956405.4778 to
4474956405.4781. Those last digits differ because a sum over more files adds the same
numbers in another order. That is why the digest, and not the sum, is the check.

## The first save after the target changes

`_series_carry.build_carry_plan` decides what a save keeps, and a change of the target
reaches one of its checks: a partition laid out in groups carries only when its stored
count is the count the new target asks for, and its stored groups are the groups the new
plan assigns. The plan's other checks do not move with the target. They are the same series
in the partition, each of the same length, and no series of the document long enough to
move into a file.

Two kinds of partition therefore carry through the change. One is a partition already at
the cap `calculate_group_count` puts on the count, its series count, under both targets.
The other is a partition stored before #2969, whose files hold no group in their names:
`holds_no_group_file` makes it one carry unit of its own, so a save that changes none of
its series keeps its files whatever the target says. Every other partition large enough for
more than one group at the new target changes its count and does not carry. The first
series save on a network stored under the old target rewrites each of those whole, once.

Measured by importing `elec.nc` under the old 32 MB target and saving under the new 6 MB
one. A sheet of one generator rewrote all 143 groups as 143 files and 675.5 MB, and grew the
git store by 677.9 MB. The same save on the code before #3155 wrote those 143 groups as
1,236 files. Neither figure holds a time: **A save holds open every file it writes** says
why one timing each separates nothing. That run digests to the same values as every other
target, so for the values no sheet wrote it answers what the same import and saves answer at
every other target. Both digests are taken after the fourth save, so neither is compared
against the version the import left. Two partitions that first save also rewrites, the load
and the storage unit ones, are not digested at all.

## A save holds open every file it writes

`partitioned_write_max_open_files` is where DuckDB looks for an idle writer to close
before it opens another, and that is 100 by default in the pinned DuckDB 1.5.6. A save
writes one partitioned `COPY` for the whole version (`_series_codec.py`), so that 100
counts the groups of every partition the save rewrites, not of one partition. A group whose
writer closes and which the `COPY` comes back to gets a second file, and no later save
joins the two back: a save carries a group as it is stored, several files and all
(`is_laid_out_in_groups` accepts them), so a partition nobody edits would keep its split
files for good.

**The save therefore sets the limit to the number of files its group plan asks for**
(`_calculate_open_files`), which is one writer for each group of each partition the `COPY`
rewrites. #3155 raised this, and this change answers it, because the two belong together:
at the old 32 MB target `elec.nc` holds 29 groups in all, so no save of it could pass 100,
and at 6 MB it holds 143.

The limit is bounded at both ends. Each open writer holds a file descriptor, so a plan
larger than this process's descriptor budget keeps the budget instead and splits some
groups, rather than failing the save. The budget is half of the `RLIMIT_NOFILE` soft limit,
which leaves the rest for the source parquet, the database, git and the files the caller
holds. Measured on macOS under a soft limit of 256: a save of 300 groups raised `IOException
... Too many open files` at a limit of 256, and wrote one file for each group at 248. The
limit also never goes below DuckDB's own 100, so a save is never worse off than it was
without one.

The budget is for each save, not for the process. Two saves of two different networks run
at the same time, because the record lock covers one network, so each one asks for up to
half the soft limit and the two together can take every descriptor. The code before this
change had the same shape at DuckDB's own 100 writers for each save. A budget shared over
the process, a counter every `COPY` takes its writers from, is about 20 lines and a test,
and it chooses a convention, so it belongs to the owner.

What the limit guarantees is narrow. It covers the groups the partitioned `COPY` rewrites.
An import takes the other write path (`_series_view.write_partitions`), which writes one
file for each part of a group, so the 6 MB import of `elec.nc` leaves 98 files for 97
generator groups. A partition an older release split stays split until a save rewrites that
group.

Measured by importing `elec.nc` under the old 32 MB target and saving under the new 6 MB
one, which is the save that rewrites the most groups. Both rows are one command each, run
back to back on this machine, and the second ran with the limit left at DuckDB's default.

| The save | Groups it wrote | Files it wrote | `Load/p_set` after the four saves |
| --- | --- | --- | --- |
| With the limit set | 143 | 143 | 34 files for 34 groups |
| With the default limit | 143 | 1,236 | 1,085 files for 34 groups |

Both runs digest to `ea968c1c65206346`, as every target in **Every target answers the same
values** does, so the limit changes no value. The group and file counts come from a tree
diff of the two commits, so a split shows as a file count above the group count, and a file
the save rewrote with the bytes it already held is in neither count. Neither row carries a
time. The two commands took 9.38 s and 14.83 s, and an earlier run of the same save at the
default limit took 9.78 s, so one timing each separates nothing from the machine.

**Nothing here measures the save's own peak memory.** Peak resident memory over the whole
command, which imports the file and then saves four sheets, was 4.37 GiB with the limit set
and 4.48 GiB with the default, from `/usr/bin/time -l` on the two runs above. The import
sets that peak, not the save, and one run each cannot separate 112 MB from the machine. To
measure the save alone, sample the resident memory of a child process that runs one save,
as `test_warehouse_memory.py` does.

`test_warehouse_memory.py` does not cover this. Its largest case holds 1,142 series of
8,760 values, which is 13 groups at the 6 MB target, so its save never opens more than 13
files and never reaches the limit. The 19.2 bytes for each value that **Why 6 MB** rests on
is therefore unaffected by the limit.

A test reproduces the split. `test_series_codec.py` saves 101 groups of three series each
with DuckDB held to one thread and the flush threshold cut to 32 rows, and counts the files
the save leaves: 101 with the limit set, 104 without it. The one thread is what makes it
small enough to run in a second. Several larger shapes on the default thread count did not
split: 101 groups of 2,000 values, and the same with three hash-scattered series in each
group. The same file also covers the limit the save sets, that a save with no plan sets
none, the file count a plan asks for, the descriptor bound and the floor at DuckDB's own
default.

## The measurement

The measurement is a committed script, `backend/ci_scripts/measure_series_save.py`, beside
`measure_import_time.py`, `measure_git_reader.py` and `measure_duals_memory.py`. That is
option A of decision 3, with one difference. Option A describes a script that drives a
served app over HTTP. This one calls the library, so each time it reports leaves out the
HTTP layer.

`report <file>` runs two child processes for each candidate target, or one with
`--git-only`. The first sets the target and imports the file on the git warehouse. It times
six reads on the layout the import left, saves a sheet of each size, and times seven reads
again. A network where the cell limit allows no carrier gets one read fewer in each pass,
because the grouped chart is then not measured. That child reports what the partitions hold,
what each save wrote, and what a read of every value digests to. The second child runs the
same import and the same saves on the `NON_VERSIONED` backend, for a second digest and
nothing else. `--import-megabytes` imports under one target and saves under another, which
is how the first save after the upgrade is measured.

The reads are timed twice because the saves change the layout they read, as **What each read
costs** above describes. The table on the import's layout is the one that compares targets
alone.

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

- The cost a save pays whatever it changes. The smallest save measured here, one generator
  at 6 MB, took 2.09 s. Nothing here separates that into a fixed part and a part that
  depends on the sheet. #3083 covers the wait.
- A save that reaches most groups of a partition. At 200 generators the save writes 99
  percent of the generator partition's bytes at 32 MB. It writes 88 percent at 6 MB and 31
  percent at 1 MB.
- What a split partition costs a read. A save leaves one only when its plan asks for more
  open writers than the descriptor budget allows, so the question is chiefly about a
  partition an older release split, which this change does not join back.
- A read difference of about 60 ms or less on a single-series read. Two commands measured
  the same such read 56 ms apart, and three runs of it spanned 66 ms, so no table above
  separates a gap that size from the machine.
- The git store still grows by each rewritten file whose bytes are new, because that file
  is a new blob. This change makes the file smaller, not the blob reusable.
- No upper bound on how many groups one partition is split into. The count rises with the
  partition's value count and is bounded only by its series count, so a larger partition
  holds more groups until that cap. A cap of its own belongs with the first network that
  needs one.
- A timed measurement on the `NON_VERSIONED` backend. The digest pass runs the same import
  and the same saves there, so the two backends answer alike for the values it reads.
  Every time, file count and store figure comes from git alone. This script reads them
  from git's commits and blob sizes, which that backend has none of.
- PostgreSQL. It keeps series as rows and reads no `TARGET_FILE_BYTES`.
