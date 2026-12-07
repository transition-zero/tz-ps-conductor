# A series file holds less, so a sheet import rewrites less

Issue #3082. The owner's recommendation in that issue is option A of decision 1, and this
document records what it means in the code. Option D, which answers a save before the
write to storage finishes, is #3083 and is not part of this change.

Every figure below comes from four commands of the measurement script and from the memory
test at each target. One machine made them all, an Apple M-series Mac with other work on it.
Each script command is `uv run python ci_scripts/measure_series_save.py report elec.nc` with
the options named.

- The save, import, store, file and read figures: `--targets 32,8,6,4,1`.
- The paired read table: `--targets 32,6 --read-repeats 9`.
- The first save after the target changes: `--targets 6 --import-megabytes 32`.
- The grouped chart read, and every other read again: `--targets 32,8,6,4,1`. It reached
  the first four targets before a two-hour limit stopped it.
- The memory figures come from `test_warehouse_memory.py`, at six targets on two backends,
  by the steps under **The measurement** below.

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
reason.** The issue measured 434 MB and 10.48 s for that sheet, and a 350.6 MB generator
partition against its 556 MB. Three differences account for it. `8426ce05c` turned on ZSTD
for a stored series file on 2026-12-05, one day after the issue, so the same values now
store in fewer bytes. The issue's machine ran under a load average of 8 to 12. The issue
measured the dialog's `PATCH`, and this script calls the library, so no figure here holds
the HTTP layer.

## The change

`TARGET_FILE_BYTES` in
`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/_series_files.py`
is the size a group of a partition is aimed at. It was 32 MB. It is now 6 MB.

Nothing else changes. `calculate_group_count` already takes the group count from the
partition's size, so a smaller target splits a partition into more groups, each holding
fewer series. A change of `k` components still reaches about `g * (1 - (1 - 1/g)^k)` of the
`g` groups. Each group now holds about a fifth of the series it held. No reader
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
`libs/tz_ps_datawarehouse/tests/test_warehouse_memory.py` limits that cost. On macOS each
measured target from 32 MB down to 5 MB keeps the limit, and 4 MB breaks it. Nothing
measures a target between two measured ones, so where the limit starts to fail is known
only to lie between 5 MB and 4 MB. Among the measured targets that keep it, a smaller one
writes fewer bytes for a sheet that reaches part of a partition, and 6 MB is the smallest
this change takes. 6 MB holds 19.2 bytes for each value against the 24 the test allows.
5 MB passes too, at 19.5 bytes, and nothing here measures what its saves write. Taking 5 MB
would put the shipped number one measured step from the jump of 8 bytes at 4 MB, which
nothing explains.

**A second bound is the import's own layout, and it holds only for a write that copies
nothing.** Such a write, which an import is, gives DuckDB one million values at a time,
`PART_VALUE_COUNT`. It writes a file for each part (`_series_view._write_group`).
`PART_VALUE_COUNT * BYTES_PER_VALUE` is 8,000,000 bytes. Above that target, an imported
group of about the mean size lands in two files, a full one and a small one. A save does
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

Every count in the three right-hand columns comes from a tree diff of the two commits. A
file the save rewrote with the bytes it already held is in none of them. The groups column
counts the distinct groups those files belong to. A save writes one file for each group it
rewrites, until it rewrites more than about 100 of them. That is why the 4 MB and 1 MB rows
at 200 generators hold more files than groups. **A save over more than 100 groups splits
them** below measures that.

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

The test reads a whole version twice, once of 115 series and once of 1,142, each of 8,760
timesteps, in a child process of its own. It takes the growth of the peak RSS between the
two and divides it by the added values, and it reports the median of three such pairs. That
figure, in bytes for each added value:

| Target | GIT | NON_VERSIONED |
| --- | --- | --- |
| 32 MB | 21.5 | 21.5 |
| 16 MB | 18.1 | 18.0 |
| 8 MB | 18.4 | 18.2 |
| 6 MB | 19.2 | 19.0 |
| 5 MB | 19.5 | 19.4 |
| 4 MB | 27.4 | 27.3 |

The limit is 24 bytes on macOS and 16 on every other system. It is there to catch a read
that holds every value at once. The cost does not move with the target in one direction. It
falls from 32 MB to 16 MB. It stays between 18 and 20 bytes from 16 MB down to 5 MB. It then
jumps by 8 bytes at 4 MB. 5 MB is measured for that reason, so the jump sits between 5 MB
and 4 MB, and not just below 6 MB. Nothing here measures why it
jumps, and these figures are the result, not the explanation.

Four limits of this evidence.

1. These are macOS figures from one machine. No figure exists at any of these targets for
   Linux or for Windows, which take the limit of 16 and which the nightly runs. The
   nightly run 47635723722 ran on this branch's parent commit `0eb799838`, which already
   stores a partition in 32 MB groups. Its Linux and Windows memory jobs passed. That layout
   costs 21.5 bytes on this Mac. On those two systems it therefore costs under 16, so the
   gap to this Mac is more than 5.5 bytes. No run measures that gap at 6 MB. The jump at
   4 MB shows the cost does not move the same way at every target.
2. The test imports and then reads, so these figures are for the layout an import leaves.
   No figure covers the fragmented layout of the section below.
3. One run of the memory test in a Linux container would close that gap. It costs a copy
   of the repository and a `uv sync` for Linux, which is about 20 minutes, and it measures
   a container's accounting rather than the CI runner's. Nobody has run it.
4. The memory tests run nightly and not on a pull request (owner, 2026-11-05).
   `backend-tests.yml` runs them only for a caller that passes `memory: true`, which the
   nightly does, on Linux, Windows and macOS. This branch's CI therefore reads none of
   these figures. The nightly jobs are the first to run the test on the 6 MB layout, and they
   prove that the limit holds on each system, never what the figure is.

### What each read costs

The four saves change the layout the reads then run on, so each read is timed twice: on the
layout the import left, and again after the saves. **The first table is the one that
compares targets.** At 32 MB the four saves rewrite the generator partition's 84 imported
files as 19, and at 6 MB they take its 98 files to 97. A comparison after the saves
therefore compares two layouts as well as two targets.

Two chart reads are measured, and they take different paths. The first sends one number
over the whole partition, which storage works out from every file of it, with no cell limit.
The second is the Visualisation tab's own shape, grouped by carrier, which the engine
answers on a grid and so keeps a cell limit of 25,000,000 cells. The limit counts, for each
reference of the formula, the components it matches times the timesteps, and adds them up
(`cell_counts.py`), so a carrier above some size is refused. The script tries each carrier
of the generators, the largest first, and takes the first one the limit allows. On
`elec.nc` that is `ror`, 1,893 generators, so every larger carrier of that network is
refused. The hash spreads those generators' series over the partition's groups.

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

No read here is a cold read. Every read runs three times and reports the median, and the
whole-partition chart and a read of every generator's values both run before the timers that
follow the saves. The grouped chart has one run more than the others on the import's layout,
because the carrier search runs the chosen query there. It has none after the saves, because
that search runs once.

**Two chart reads measure about 3 percent slower at 6 MB, and no read measures worse than
that.**

- The chart over the whole generator partition, read after the saves, takes 2.817 s at
  32 MB against 2.902 s at 6 MB in the nine-run pair. The three-run table points the same
  way, 2.85 s rising to 2.91 s. Two commands therefore agree on the direction. The two
  nine-run ranges overlap between 2.831 s and 2.888 s, so the 85 ms itself is not settled.
- The Visualisation tab's grouped chart, read on the import's layout, takes 2.729 s at
  32 MB against 2.822 s at 6 MB. That is 93 ms from one command of three runs each, whose
  ranges, 2.694 to 2.778 and 2.747 to 2.847, also overlap. After the saves the same read is
  12 ms faster at 6 MB.
- One generator's series does not settle. The nine-run pair puts it 11 ms slower at 6 MB,
  0.245 s against 0.256 s. The later command puts it 11 ms faster, 0.290 s against 0.301 s.
  That read at 32 MB measures 0.245 s in the one command and 0.301 s in the other, and its
  three runs inside the second figure span 0.279 s to 0.345 s. This machine therefore does
  not separate a difference of about 60 ms on that read.
- The index read, one load's series, the load chart and the oldest version's read each
  measure within a few milliseconds of 32 MB, in both commands and on both layouts.

1 MB is slower again, and by more: 200 ms on the generator chart on the import's layout and
410 ms after the saves. The section below takes it.

None of this covers the layout the first save after the upgrade leaves. A partition that
save splits reads about 40 percent slower, which **A save over more than 100 groups splits
them** measures.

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
  the import's layout its chart over the whole generator partition takes 3.01 s against
  2.81 s at 32 MB, and one series takes 0.30 s against 0.24 s. Both figures come from the
  one command, and the chart's 200 ms is wider than the 40 ms spread between commands. Its
  import takes 12.4 s against 8.3 s. It stores the generator partition as 577 groups, over
  the 100 a save can write as one file each. No command that measured the grouped chart
  reached 1 MB inside the two hours a background run is given, so that read has no 1 MB
  figure. Nothing here measures the memory it holds.

### Every target answers the same values

Each target holds 75,537,480 values in 8,623 series. The script reads every value of the
generator partition back, in the order of the component names, and hashes them. All five
targets answer the same digest, `ea968c1c65206346`, and so does the same import and the
same saves on the `NON_VERSIONED` backend:

| Target | GIT | NON_VERSIONED |
| --- | --- | --- |
| 32 MB | `ea968c1c65206346` | `ea968c1c65206346` |
| 8 MB | `ea968c1c65206346` | `ea968c1c65206346` |
| 6 MB | `ea968c1c65206346` | `ea968c1c65206346` |
| 4 MB | `ea968c1c65206346` | `ea968c1c65206346` |
| 1 MB | `ea968c1c65206346` | `ea968c1c65206346` |

Two digests are comparable when the two runs took the same file and the same sheet
sequence, which is how the upgrade below is compared against this table. A different sheet
sequence stores different values and digests differently. A read therefore answers the same
values for the same series in the same order, at every file count, and on either backend
that stores parquet. The digest covers the generator partition alone. A chart over the whole
partition answers 4474956405.4778 to 4474956405.4781. Those last digits differ because a sum
over more files adds the same numbers in another order. That is why the digest, and not
the sum, is the check.

## The first save after the target changes

A save carries a parent's file only when the parent's stored group count is the count the
new target asks for (`_series_carry.build_carry_plan`). `calculate_group_count` caps the
count at the partition's series count. A partition of few long series therefore keeps its
count and carries as before, however large it is. Every partition whose count changes does
not carry. The first series save on a network stored under the old target rewrites each of
those whole, once.

Measured by importing `elec.nc` under the old 32 MB target and saving under the new 6 MB
one. A sheet of one generator took 9.78 s. It rewrote all 143 groups as 1,242 files and
647.7 MB, and grew the git store by 649.4 MB. The three later saves of that run took 2.99 s,
3.72 s and 6.84 s. The same saves on a network imported at 6 MB took 2.49 s, 3.19 s and
6.17 s. That run digests to the same values as every other target, so the upgrade leaves
every value of the generator partition as it was. The load and storage unit partitions,
which that first save also rewrites, are not digested.

## A save over more than 100 groups splits them

DuckDB holds at most `partitioned_write_max_open_files` files open in one partitioned
`COPY`, and that is 100 by default in the pinned DuckDB 1.5.6. Nothing in the repository
sets it. A save writes one such `COPY` for the whole version (`_series_codec.py`), so the
100 counts the groups of every partition that save rewrites, not of one partition. A save
over more than about 100 groups therefore writes several files for some of them. At 200
generators:

| Target | Groups the save wrote | Files the save wrote |
| --- | --- | --- |
| 32 MB | 19 | 19 |
| 8 MB | 71 | 71 |
| 6 MB | 84 | 84 |
| 4 MB | 112 | 136 |
| 1 MB | 170 | 349 |

Both counts come from the same tree diff, so the split shows as a file count above the group
count. Up to 84 groups the save writes one file for each. At 112 groups it wrote 136 files,
so the split starts between those two counts, which holds DuckDB's 100. The first save after
the target changes is the same effect at its worst, and the section above measures it.

**On a network of this size the split is certain, not a possibility.** At 32 MB `elec.nc`
holds 29 groups in all, so no save could pass 100. At 6 MB it holds 143, and the first save
after the upgrade rewrites every one of them. That save splits the two partitions it does
not later rewrite. On this network the target counts value bytes, and ZSTD stored a 6 MB
group as about 4.3 MB, so its 100 groups hold about 600 MB of values and about 430 MB of
files. Those two
sizes are not a threshold for another network. A group count is rounded up, capped at the
partition's series count, and the hash leaves some groups empty, so a partition of the same
size can hold a different count. A later save reaches the limit only when one sheet changes
more than 100 groups, and a save that changes a partition's series or their lengths rewrites
that partition whole.

**A save of one partition cannot split it on this network.** At 6 MB the largest partition
holds 97 groups, under DuckDB's 100. Only the first save after the upgrade, which rewrites
every partition whose group count changes, or a sheet that reaches more than 100 groups over
several partitions, passes the limit.

**A split group stays split.** A save carries a group as it is stored, several files and
all (`is_laid_out_in_groups` accepts them). Only a save that changes one of that group's
series writes it again as one file. A partition nobody edits therefore keeps its split files
for good. After the save measured above, `Load/p_set` holds 1,083 files for 34 groups and
`StorageUnit/inflow` 53 for 12.

A read of such a partition costs about 40 percent more: one load's `p_set` takes 0.37 s
against 0.27 s, and the chart over that partition 1.90 s against 1.33 s.

This change fixes neither case, because neither is a tuning of this constant. Two fixes
exist.

- Set `partitioned_write_max_open_files` above the largest group count a save can reach.
  That is one line beside the flush threshold in `_series_codec.py`, and it costs write
  memory, which `backend/CLAUDE.md` pins on a measurement.
- Write one `COPY` for each group rather than one for the version. That is about 20 lines in
  `StoredSeries.write` plus a test, and it trades the write's parallelism.

Each needs a new run of the memory tests and of this script. Which one to take is the
owner's call, and #3155 holds it.

## The measurement

The measurement is a committed script, `backend/ci_scripts/measure_series_save.py`, beside
`measure_import_time.py`, `measure_git_reader.py` and `measure_duals_memory.py`. That is
option A of decision 3, with one difference. Option A describes a script that drives a
served app over HTTP. This one calls the library, so each time it reports leaves out the
HTTP layer.

`report <file>` runs one child process for each candidate target. A child sets the target and
imports the file. It times six reads on the layout the import left, saves a sheet of each
size, and times seven reads again. A network where the cell limit allows no carrier gets
one read fewer in each pass, because the grouped chart is then not measured. The child
reports what the partitions hold, what each save wrote, and what a read of every value
digests to. It then runs the same import and the same saves on the `NON_VERSIONED` backend
for a second digest, which `--git-only` leaves out. `--import-megabytes` imports under one
target and saves under another, which is how the first save after the upgrade is
measured.

The reads are timed twice because the saves change the layout they read. At 32 MB the four
saves rewrite the generator partition's 84 imported files as 19, and at 6 MB they take its
98 files to 97. A comparison of targets after the saves therefore compares two layouts. The
table on the import's layout is the one that compares targets alone.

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
  percent of the generator partition's bytes at 32 MB. It writes 88 percent at 6 MB and 31
  percent at 1 MB.
- The split files a save over more than 100 groups leaves, which the section above measures
  and sizes.
- A read difference under about 40 ms. The spread between two commands of the same read is
  that wide on this machine, so no table above can find a difference smaller than it.
- The git store still grows at every save, because each rewritten file is a new blob. This
  change makes the file smaller, not the blob reusable.
- No upper bound on how many groups one partition is split into. The count is bounded only
  by the partition's series count, so a partition ten times the size of this one holds ten
  times the groups. A cap belongs with the first network that needs one.
- A timed measurement on the `NON_VERSIONED` backend. The digest pass runs the same import
  and the same saves there, so the values are proved on both. Every time, file count and
  store figure comes from git alone. This script reads them from git's commits and blob
  sizes, which that backend has none of.
- PostgreSQL. It keeps series as rows and reads no `TARGET_FILE_BYTES`.
