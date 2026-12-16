# A series save writes one file, and carries the rest

Issue #2969. The owner decided the three questions in that issue on 2026-12-02, and this
document records what the decisions mean in the code.

## What is wrong today

A save of a timeseries change rewrites every stored series file of the network. On the
PyPSA-Eur network, a change of three hours in one generator's `p_max_pu` takes 20 s to
27 s, and each save adds 900 MiB to the git store.

A component save does not pay this. `_can_keep_parent_partitions` answers True for it, and
`write_network_tree_over_partitions` then carries each partition by its blob sha. A series
save always answers False, so it extracts, writes and hashes every partition.

## The unit of work

This change makes **one file of one partition** the unit a save writes or carries. A
partition is a directory, `component_type=Generator/attribute=p_max_pu/`, and it holds one
file for each group of its series.

- **Part 1** carries a whole partition that holds no changed series.
- **Part 2** splits a large partition into files, so a save carries every file of the
  partition but the one that holds the changed series.

Both parts are the same rule: a save writes the files that hold a changed series, and
carries every other file by its blob sha.

## Which group a series goes in

A series goes in a group of its partition. The group is the first eight bytes of the
md5 digest of the component name, read as a big-endian integer, modulo `group_count`. A
component keeps its group when another component is added or renamed, while `group_count`
stays the same, which is why the owner chose a hash over a name order (decision 2 of the
issue).

`group_count` comes from the partition's size, so each group holds about
`TARGET_FILE_BYTES`:

```
group_count = clamp(ceil(value_count * BYTES_PER_VALUE / TARGET_FILE_BYTES), 1, series_count)
```

`BYTES_PER_VALUE` is 8, the width of one float64 value, so the target counts value bytes
and not stored bytes. `TARGET_FILE_BYTES` was 32 MB, the middle of the 16 MB to 64 MB the
owner asked for. #3082 lowered it to 6 MB, and
`docs/specs/2026-12-06-smaller-series-files-design.md` says why.

`group_count` is a function of the partition's series count and its value count. A
partition that holds the same series, each of the same length, therefore keeps its count. A
save that adds a series, removes one, moves one between the document and parquet, or writes
a series of another length can move every series of the partition to another file. The save
writes such a partition whole, and does not first ask whether the count moved: the carry
reads the document, where a length is cheap to compare, and not the stored files.

## The file name

A group's file is `group_{group}_of_{count}_{part}.parquet`, beside the partition's other
files. The part number is there because a write that copies nothing, such as an import,
holds one part of `PART_VALUE_COUNT` values and writes a file for each part. At the 32 MB
target of #2969 an import wrote a group as about four files, and the group, not the file,
was the 16 MB to 64 MB unit the owner asked for. #3082 lowered the target below one part,
so an import now writes a group of about the mean size as one file. A save copies the
unchanged series of each group it rewrites through one partitioned `COPY`, which holds a
writer open for each file that plan asks for, so each group is one file (#3155). A plan
above the process's descriptor budget keeps the budget, and some of its groups are then
more than one file. The group is what a save carries or writes again, whichever it is.
The count is there because two counts give the same groups for different series: a file
written under one count holds other rows than the same group under another count, so a save
reads the count from the name and carries no file of another count.

The name is new. An older file is `data_{part}.parquet`, and a partition holding one is
read exactly as before, because every reader takes `{partition}/**/*.parquet` and reads
file by file. A save that changes a series of such a partition writes the whole partition
again, under the new names, which is the owner's decision 3: a partition is split at
import, and at the first series save of a partition that is still unsplit. A save that
changes no series of it carries its files as they are.

## Which files a save carries

A save carries a parent file when all of these hold.

1. The new document and the parent document name the same parquet series in that
   partition, each of the same length. A partition that gained, lost or renamed a series,
   or that holds one of another length, is written whole.
2. The parent's files for that partition are named
   `group_{group}_of_{count}_{part}.parquet`, their count is the count the new document
   asks for, and their groups are exactly the groups the new document's series fall in. A
   hash leaves some groups empty, so the rule takes the groups the plan assigns, not `0`
   to `n-1`.
3. No series of that file is in `comparison.changed`.

A partition the parent stored before this layout is one carry group of its own: its files
hold no group, so the save carries them all or writes the partition whole, which splits
it.

Rule 1 is what makes the carry safe. It is stricter than "no series of this partition
changed": it also rejects a partition whose series moved between the document and parquet,
and one a components change rewrote.

## Where each part of the change sits

- `_series_files.py` (new): the group count, the group of a component, the file name, and
  whether a partition's files are laid out in groups.
- `_series_view.write_partitions`: writes the files of one group, not one file for each
  part of the whole partition's values.
- `StoredSeries.write`: takes the group of each series, adds it as a third `PARTITION_BY`
  column, and renames each `series_group=N/data_K.parquet` to `group_N_of_C_K.parquet`. The
  caller narrows `series_values` and the copies to the series the save writes, so only
  those files are written.
- `_git.extract_series`: takes the file names to extract, and extracts them all with one
  `git cat-file --batch` process. #2625 measured about 14 ms to start a git process, so one
  process for each of 32 files would add about 0.45 s to each partition a read extracts.
- `_git.write_network_tree`: takes the carried files as blob shas, and mixes them with the
  blobs it writes.
- `GitJsonNetworkWarehouse`: builds the carry plan for a series save, and extracts only the
  files that plan needs.
- The mirror: `save_network_over_carried_partitions` links the carried files into the fresh
  series directory and copies the written ones, so it copies only what changed. It runs
  only while the mirror holds the parent version, as `save_network_onto_held_partitions`
  does; otherwise the whole commit is published, as before. Two rules keep that safe. The
  mirror record must hold the parent commit's layout, which is its file names and its
  parquet series by their lengths; a record that holds a series inline where the commit
  holds it in parquet has no row for it under the same file name. A publish of a whole
  version copies the commit's files and never writes the rows again, because a second
  write splits a group into a different number of files, after which no save could carry
  any of them.

## Which files a read opens

Issue #3001. A read that names its series opens only the files of their groups: a series
read, a series aggregate, and a formula aggregate over the components its plan names. Each
file's name gives the count its partition was split into, so the read hashes the wanted
component names under that count and needs nothing more from the document. A partition
holding a file not named `group_{group}_of_{count}_{part}.parquet`, or files of two
counts, is read whole. A read from disk also opens each file outside the hive layout,
because no partition names it.

A read checks the narrowed files before it trusts them. For each wanted series, they must
hold as many rows with a value as the length the document gives, under as many indexes,
from index 0 to that length less one, and no index that is not a whole number. Those five
numbers prove that the narrowed files hold every index of the series. If they do not match,
that partition's read goes to every file of the partition. The check reads the name, index
and value columns of the narrowed files.

The distinct count holds every index of every wanted series, so a small memory limit can
refuse it where the read itself fits. A check that outgrows its memory limit sends every
narrowed partition of that read to the whole partition, so the read answers as it does
today and never from files it could not prove. Measured on 20 million values: the check
runs in about 2 seconds at a limit of 128 MB, and fails at 64 MB.

The check does not open the other groups' files, so it does not find a second copy of a
series in another group's file, which no writer makes.

When a formula wants most groups of a partition, the check and the read each open those
files, so the read can cost almost two passes of the partition.

The git backend narrows by file name before it extracts a version's files from a commit.
It extracts the rest of a partition only when that check fails. It extracts no file
outside the hive layout, as before this change.

## What this leaves out

- The git store still grows by each rewritten file whose bytes are new, because that file
  is a new blob. Part 2 makes that file small.
- The time to read a series. #2941 covers it.
- An imported group of more than `PART_VALUE_COUNT` values is more than one file, because
  a part bounds what a write holds in memory. Under #2969's 32 MB target that made a file
  about 8 MB and a group about four files. #3082 lowered the target below one part instead
  of changing the write.
