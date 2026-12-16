# Put every series in parquet

Issue 2941, part 6. The design of the timestep window is
`2026-12-02-timestep-window-design.md`, and of the conditional read
`2026-12-02-series-read-revalidation-design.md`.

## What is wrong today

A stored network is one JSON document. A series of 512 numbers or fewer stays inside that
document, and a longer one goes to a parquet file beside it.
`storage.max_inline_series_length` is the limit, and 512 was the default.

Every read of such a network parses the whole document, so it parses every number of every
short series, whichever series the caller asked for. The numbers invert as a result. On
git a read of one series of 500 numbers takes 0.513 s, where a read of one series of 8,760
numbers takes 0.139 s: seventeen times fewer numbers for four times the time. The
difference is the document. The first network's document is 38 MB and a bare `json.loads`
of it takes 0.180 s; the second's is 613 KB and parses in 0.0014 s.

PostgreSQL does not have this problem. It keeps one row for each series, however short.

## The change the owner ruled

On 2026-12-01 the owner chose the third of the three options issue 2798 offered: put every
series in parquet, and leave the document the topology. Not a lower limit, and not an index
file beside the document.

`DEFAULT_MAX_INLINE_SERIES_LENGTH` is therefore 0. A constant and a curve are not series,
so both stay in the document whatever their length, and a series of no values has nothing
to take out. The limit remains a config key, so a deployment that wants a short series in
the document can still ask for one.

## Nothing already stored moves

The limit is read when a network is saved, never when one is read. Each stored series
carries the form it took, so a reader takes either form and a root written under the old
default reads as it did. A series takes the new form the next time its network is written.
The desktop app ships the backend, so an older app must read what a newer one wrote: it
reads a series in parquet already, because that is what it did for a long series.

## What this costs

Every save now writes a parquet file, even for a network of three numbers, so a save pays
for a DuckDB connection and a partitioned write that it used to skip.

Measured on 500 generators each holding five series of 500 numbers, on git:

| | before | after |
| --- | --- | --- |
| the stored document | 38,014,756 bytes | 499,756 bytes |
| a read of one 500-value series | 0.253 s | 0.092 s |
| a save of a three-value series | 0.143 s | 0.167 s |

The last row is the price, and the owner's ruling accepts it.

## A guard that moved, and had to be put back

A handover is what a solve hands the warehouse: a document and a parquet file of the
numbers. A series in it that holds a NULL value must never be published, because the count
of rows includes the NULL and a read of the values skips it, so the version would store a
length that its numbers do not fill.

That guard ran only where a short series came back into the document. With every series in
parquet, that path no longer runs, and such a series would have been published and found
short on a later read. `ParquetSeriesReader.read_incomplete_series` now counts the rows
holding a number, in the query `read_lengths` already runs, and
`_validate_every_series_is_whole` refuses the series from what it answers, under
`build_version_with_incoming_series`. The guard therefore covers both forms and costs
nothing.

## What the tests had to say instead

Many tests spelled a length as `DEFAULT_MAX_INLINE_SERIES_LENGTH + 1`, meaning "long
enough to leave the document". With the limit at 0 that spelling means 1, which tests
nothing. Those tests now name their own length. The tests whose subject is the inline form
set the limit they need, and a new one asserts that the default keeps no series in the
document.

The warehouse contract suite already had a flag for a backend whose document holds every
series apart, because PostgreSQL has always done that. The file backends now set it too.

## One mismatch this change shows up

A git warehouse imports a record written under the unversioned backend when it opens the
storage root. That import splits the record's series by the default limit rather than by
the limit the warehouse itself was built with, so a deployment that raises the limit gets
one split on a saved version and another on an imported one. Both forms read back the same
numbers, so nothing is lost. It was invisible while the two limits agreed.
`test_older_spellings` now states the behaviour rather than assuming the old one. Threading
the warehouse's own limit through to the import touches six signatures across three
classes, so it is left for the owner to call.

## What this part leaves undone

- The metadata-only warehouse read a series read wants for a network's framework name. This
  change shrinks the document that read parses by 76 times, so the gain from a new port
  method needs measuring again before it is built.
