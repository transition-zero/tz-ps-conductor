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

1. **What a catalog is.** The files that a read of one version opens
   (`_read_catalogs.ReadCatalog`). It holds no DuckDB database. It holds:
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
   recently used one. The bound limits the disk that the extracted files of the commit
   path use.
5. **Close.** A catalog that is taken out of the collection stops when the last read that
   holds it ends. Its stop removes its scratch directory. The collection does the stop
   outside its lock, because the removal of a large scratch directory takes time that no
   other read must wait for.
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
9. **Concurrency.** Each read opens a DuckDB database of its own, with the limits of the
   storage config (`storage.duckdb_memory_limit_bytes`), and closes it after the read. All
   cursors of one database share one memory cap. Up to six charts of a dashboard read at
   once, and `ReadBudget` reserves a full cap for each read. A review measured six reads of
   one formula over two hourly series (200 generators, 8,760 snapshots) on one shared
   database: 5 of 6 were refused as `query-too-large` in each round. With a database for
   each read, 6 of 6 answered. A lock in each catalog serialises the extraction of files.
   The collection's lock protects the map of catalogs and the count of reads that hold each
   catalog. The collection builds a catalog outside its lock. If two reads build a catalog
   for the same key at the same time, the collection keeps the first and stops the second.
10. **The mirror marker is read through the warehouse's `GitReader`.** The warehouse's
    `MirrorReads` reads it, for all four mirror reads of the git warehouse. Before, each
    check started two `git` processes. Now it is one request to the long-lived reader
    (about 0.2 ms). `MirrorReads` also keeps the parsed mirror record and the commit's file
    listing, so a catalog built after a miss does not parse the record again.

## What a catalog holds between reads, and what it does not

A catalog holds the checked mirror, the extracted files and the paths of the aggregates
file and the run values file. A read still opens its own database and makes its own
tables, because the tables depend on the plan.

A database shared between reads did not make the aggregate faster, and DuckDB's own
caches did not either. Measured on the network above, in one process, with five to ten
reads of the "availability" card for each setting and run. Each cell gives the fastest
read and the slowest median of all runs of that setting:

| Catalog setting | Aggregate | Load average |
| --- | --- | --- |
| `parquet_metadata_cache = true` | 1.57–3.20 s | 13 |
| DuckDB defaults | 0.81–1.39 s | 13–24 |
| `enable_external_file_cache = false` | 0.73–1.52 s | 13–26 |
| A new connection for each read (the rule now) | 0.88–1.33 s | 13–24 |

The metadata cache made the aggregate about two times slower. The other settings, and a
new connection for each read, did not differ more than the noise of a machine at a load
average of 15 to 24. Thus a read opens a new database with DuckDB's defaults, and the
catalog holds no view over every partition file of the version.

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

Each read has a memory cap of its own, as before the catalog, so the memory that reads
at the same time use is the sum of their caps, which `ReadBudget` bounds. A catalog holds
no DuckDB buffers between reads. A catalog's mirror document shares its parse with the
record `MirrorRecordCache` keeps, which is 35.9 MiB for the 16.1 MiB of JSON of the
benchmark network.

## What this change leaves to a later part

- The NON_VERSIONED JSON adapter keeps one connection for each read.
- The series aggregates read, the series write and the handover do not use a catalog.
- Two reads that miss the same key at the same time both build a catalog, and one is
  stopped.
