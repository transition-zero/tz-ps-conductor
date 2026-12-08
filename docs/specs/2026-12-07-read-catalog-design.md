# A read catalog for formula reads on the git warehouse

## Problem

A dashboard card asks the git warehouse for one formula over one version
(`GitJsonNetworkWarehouse.read_expression_aggregate`). Before this change, each request
did all of its setup again:

- It found the mirror again. That read the mirror's 16 MB record, listed the commit's
  series files with `git ls-tree`, and read the publish marker with two more `git`
  processes.
- It opened a new DuckDB database, and it built the series view, the key tables and the
  measures view in that database.
- On the commit path, it extracted the files it needed into a new temporary directory, and
  removed them after the read.

On the PyPSA-EUR network of 26,803 generators and 8,760 hourly snapshots, the
"availability" card spent about 0.17 s to find the mirror and about 0.05 s to read the
marker again after the read, around an aggregate of about 0.7 s.

## Decisions

1. **What a catalog is.** One open in-memory DuckDB database for one version, with the
   files that a read of that version opens (`_read_catalogs.ReadCatalog`):
   - On the mirror path, the `MirroredFiles` that were found and checked: the mirror's
     series directory, its aggregates file, the commit's file list and the partitions the
     mirror's document names. A catalog keeps no parsed document. Each read takes the
     mirror's document from the warehouse's record cache, so a document larger than
     `parsed_document_bytes` is parsed on every read, as the setting says.
   - On the commit path, a scratch directory that the catalog owns. A read extracts only
     the files that hold the series it wants and that the catalog does not hold yet. Each
     file is extracted into a staging directory and then renamed into place, so a read
     that lists the directory never sees part of a file.
   - The run values file, extracted once, when the first read that reads a measure asks
     for it.
2. **Owner.** The git network warehouse owns its catalogs (`ReadCatalogs`), as it owns its
   `GitReader`. It creates a catalog on the first read that needs one.
   `GitJsonNetworkWarehouse.stop` stops every catalog. `GitBackend` already gives that
   `stop` to `Warehouse.stop`, and so to `Persistence.stop`. No module keeps a registry of
   catalogs.
3. **Key.** `CatalogKey` holds the commit sha, the run values blob sha, and the source
   (`MIRROR` or `COMMIT`). A commit's tree never changes. A measure backfill writes a new
   run values blob under a ref beside the commit, so the blob sha changes and the key
   changes with it. Thus each key names a fixed set of files.
4. **Bound.** At most `READ_CATALOG_LIMIT` (2) catalogs. A third catalog stops the least
   recently used one. Each catalog keeps the DuckDB memory cap of the storage config
   (`storage.duckdb_memory_limit_bytes`).
5. **Close.** A catalog that is taken out of the collection stops when the last read that
   holds it ends. Its stop closes the database, removes its spill directory and removes its
   scratch directory. The collection does the stop outside its lock, because the removal of
   a large scratch directory takes time that no other read must wait for.
6. **A republished mirror.** The mirror's files are not fixed: a publish writes a new
   series directory and removes the old one. Before each use, the collection asks the
   catalog `is_current`, which is `MirroredFiles.is_still_published`. If the answer is no,
   the collection removes the catalog and builds a new one. The read also keeps the check
   after the read (`find_the_mirrors_answer`), because a publish can occur during the read.
   If the mirror no longer holds the commit, the read uses the commit path.
7. **A backfill.** A backfill of run values changes the key (decision 3), so the next read
   opens a new catalog. A backfill of the current version also publishes the mirror again,
   so decision 6 removes the old mirror catalog too.
8. **A save.** A save needs no eviction for correctness. A save makes a new commit, and
   thus a new key. The old catalog still names the old commit's files, which are still
   correct for the old version. The bound removes it later.
9. **Concurrency.** A DuckDB connection is not safe across threads. Each read takes its own
   `cursor()` of the catalog's connection and closes it after the read. Every table and
   view that a read makes is `TEMP`, so it is local to that cursor, and two reads at the
   same time cannot see the tables of each other. A lock in each catalog serialises the
   extraction of files. The collection's lock protects the map of catalogs and the count
   of reads that hold each catalog. The collection builds a catalog outside its lock. If
   two reads build a catalog for the same key at the same time, the collection keeps the
   first and stops the second.
10. **The mirror marker is read through the warehouse's `GitReader`.** The warehouse's
    `MirrorReads` reads it, for all four mirror reads of the git warehouse. Before, each
    check started two `git` processes. Now it is one request to the long-lived reader
    (about 0.2 ms). `MirrorReads` also keeps the parsed mirror record and the commit's file
    listing, so a catalog built after a miss does not parse the record again.

## What a catalog holds between reads, and what it does not

A catalog holds the database instance, the checked mirror, the extracted files and the
paths of the aggregates file and the run values file. A read still makes its own tables,
because they depend on the plan.

DuckDB's own caches did not make the aggregate faster. Measured on the network above, in
one process, with five to ten reads of the "availability" card for each setting and run.
Each cell gives the fastest read and the slowest median of all runs of that setting:

| Catalog setting | Aggregate | Load average |
| --- | --- | --- |
| `parquet_metadata_cache = true` | 1.57–3.20 s | 13 |
| DuckDB defaults | 0.81–1.39 s | 13–24 |
| `enable_external_file_cache = false` | 0.73–1.52 s | 13–26 |
| A new connection for each read (before) | 0.88–1.33 s | 13–24 |

The metadata cache made the aggregate about two times slower, so it is off. The other
settings did not differ more than the noise of a machine at a load average of 15 to 24, so
the catalog keeps DuckDB's defaults. For the same reason, the catalog holds no view over
every partition file of the version: such a view would keep no data warm that a cache
does not.

## What it saves

The ten dashboard cards of `bench.py`, best of three for each card, in process:

| State | Ten cards | Availability | Aggregate | Load average |
| --- | --- | --- | --- | --- |
| Before (plans kept per version) | 3.83 s | 1.68 s | 0.75 s | 10.4 |
| After the stored timestep proof | 2.75 s | 1.17 s | 0.79 s | 8.8 |
| After the read catalog | 2.13 s | 0.87 s | 0.74 s | 7.8 |

With the catalog, all the work of the availability card except the aggregate takes about
0.12 s: the mirror check 0.02 s, the stored proof 0.01 s, the views 0.01 s and the rest in
the plan and the document.

## Memory

Two catalogs can each hold up to the memory cap in their buffers. A catalog's mirror
document shares its parse with the record `MirrorRecordCache` keeps, which is 35.9 MiB for
the 16.1 MiB of JSON of the benchmark network. Two reads of one version at the same time
now share one cap, where before each read had a cap of its own. When their work together
outgrows that cap, one of them is refused as `query-too-large`, though it would fit alone.

## What this change leaves to a later part

- The NON_VERSIONED JSON adapter keeps one connection for each read.
- The series aggregates read, the series write and the handover do not use a catalog.
- Two reads that miss the same key at the same time both build a catalog, and one is
  stopped.
