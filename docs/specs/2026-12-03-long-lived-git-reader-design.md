# A long-lived git reader for the git warehouse (step 1)

## Problem

The git warehouse started one `git` process for every operation (`_git._run_git`). A
component save started 17. On Windows a process start costs 30–100 ms, more under load or
antivirus, so the desktop app and the Windows CI shards paid about 0.5–1.7 s a save to start
processes. A prototype measured a read through a long-lived `git cat-file --batch-command`
at 0.1–0.4 ms, against 200–850 ms for a fresh process on the same laptop.

The 17 processes of a save were 10 reads and 7 writes:

| Reads | | Writes | |
| --- | --- | --- | --- |
| `rev-parse --verify` (`find_ref_sha`) | 3 | `hash-object` | 2 |
| `cat-file -p` (document, commit metadata, mirror marker) | 3 | `update-index` + `write-tree` | 2 |
| `ls-tree` | 2 | `commit-tree` | 1 |
| `for-each-ref` of whole ref names | 2 | `update-ref --stdin` | 2 |

This step moves the 10 reads. The writes stay as they are.

## Decisions

1. **Ownership.** Each git warehouse owns one `GitReader` (`_git_reader.py`), held in its
   `CachedReads`. The network warehouse builds it; the project warehouse shares the network
   warehouse's `CachedReads`, as it already did. `GitJsonNetworkWarehouse.stop` stops it, and
   `GitBackend.build_warehouse` hands that to `Warehouse.stop`, which `Persistence.stop`
   already is for the file backends. A helper that built a `CachedReads(root)` of its own
   (the network and project renames, the migration's tip check) takes the warehouse's
   instead. There is no registry of readers in the module. The reader runs git with
   `GIT_DIR` set and a working directory outside the repository, because Windows cannot
   delete a folder that is a process's working directory.
2. **Concurrency.** One reader per warehouse, behind one lock. The lock is a leaf: nothing
   is locked while it is held. No pool: on the Windows laptop, eight threads reading a
   5.2 MB document through one reader took 6.6 ms a read, as one thread did, so a thread
   waits at most for the reads queued ahead of it, about 50 ms there, against 2 s for one
   fresh `git cat-file -p` of the same document.
3. **Failure.** A reply that breaks, or one an interrupt leaves part read, kills the process
   and raises `GitCommandError`; the next read starts a fresh process. A missing object
   raises `GitCommandError` as the failed `cat-file -p` did, and a missing ref answers
   None as `rev-parse --verify --quiet` did. Every reply is read to its end: an unread
   reply of about 5 KB blocked git on a Windows pipe.
4. **Off switch.** `storage.warehouse_settings.long_lived_reader` (`GitSettings`), true by
   default. Off, a warehouse holds no reader and every read goes through `_run_git` as
   before. The composition root reads it, and the warehouse takes it as a constructor
   argument. It is meant to be removed once the reader has shipped cleanly.
5. **Scope.** The 10 reads of a save. `find_ref_sha` answers with `info <ref>`, and a blob,
   a commit or a mirror marker with `contents <name>`. `ls-tree` is answered by parsing the
   tree `contents` gives (`<mode> <name>\0<20-byte id>` for each entry), recursing for
   `ls-tree -r`. `read_refs` reads each whole ref name with `info`, and only its prefixes
   and globs with `for-each-ref`. A `for-each-ref` of a prefix or a glob, and one that
   formats `%(contents)`, cannot be answered by `cat-file`, and stays.
6. **Proof.** `backend/ci_scripts/measure_git_reader.py` times a component save, a version
   load and a ref lookup with the switch on and off, and counts the processes a save starts.

## Behaviour that differs from the process for each read

- **A whole ref name matches that ref alone.** `for-each-ref refs/a/b` also lists
  `refs/a/b/c`; `info refs/a/b` does not. `list_refs` already documents a pattern as a whole
  ref name or a prefix ending in `/`, and no caller of `_read_refs_of` asks a whole name for
  the refs below it.
- **A ref that names an object git no longer holds reads as absent,** where `rev-parse
  --verify` answered its id. Only a damaged repository holds one.
- **A tree entry's name is the name itself.** `ls-tree` without `-z` quotes a name that is
  not ASCII. Every name the warehouse writes is ASCII, so no caller sees the difference.
- **git 2.36 or later.** `--batch-command` arrived in 2.36. The warehouse asks `git version`
  once per process, and on an older git, or one whose version it cannot read, it logs a
  warning and starts a process for each read, as with the switch off.
- **A rewrite of `packed-refs` git cannot tell apart is caught by the reader.** Git keeps
  `packed-refs` until its size or modified time changes, and Git for Windows keeps that
  time to the second. Before each request the reader compares the file's size and
  time to the nanosecond with what it saw last, and starts a fresh process when they
  differ in a way git would miss.

## Results

The numbers from the Windows laptop are in the pull request that added the reader. A save
started 17 git processes before and starts 7 after; a record read and a version read start
none.

## Left to later steps

- The 7 writes of a save (`hash-object`, `update-index`, `write-tree`, `commit-tree`,
  `update-ref`).
- The workflow warehouse, and the reads the rename paths make with a bare `root`, still
  start a process for each read.
- The migration scan at construction reads through `_run_git`, but for its tip check.
