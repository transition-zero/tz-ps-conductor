# Git warehouse writes without a process for each (step 2)

## Problem

Step 1 (`2026-12-03-long-lived-git-reader-design.md`) moved the 10 reads of a component
save onto one long-lived `git cat-file --batch-command`. The save still starts 7 processes,
and on Windows each costs 30–100 ms, more under load:

| Process | What it writes |
| --- | --- |
| `hash-object -w --stdin` | the network document (`write_object`) |
| `update-index -z --index-info` + `write-tree` | the version's tree, through a scratch index (`write_tree`) |
| `commit-tree` | the commit (`_commit_tree`) |
| `update-ref --stdin` ×2 | the version and current refs, then the mirror marker (`_run_ref_transaction`) |
| `hash-object -w --stdin-paths` | partition files, only when a save writes series (`write_objects_from_files`) |

This step takes a save that writes no series to no process at all, once the warehouse's
`update-ref` is running, in a repository and with a commit the writer takes (decision 6).
The first save after a start or a `gc` starts that `update-ref` again.

## Decisions (owner, 2026-12-04)

1. **Objects are written by Python; refs by one long-lived `update-ref --stdin`.** A blob,
   a tree and a commit are each `<kind> <size>\0<content>`, named by the SHA-1 of those bytes
   and stored zlib-compressed at `objects/<2 hex>/<38 hex>`. `_git_objects.py` writes them:
   the compressed bytes go to a temporary file in `objects/`, which is renamed into place,
   and an object already present is left alone but for its modified time, which git bumps
   so that a gc beside the write does not prune it. That replaces
   `hash-object --stdin`, `update-index` + `write-tree`, `mktree` and `commit-tree`.
   Ref transactions go through one `git update-ref --stdin` per warehouse
   (`_git_writer.py`), sending `start`, the `update`/`delete` lines, `prepare` and
   `commit`, and reading each `<command>: ok` reply. Every update keeps its expected old
   value, so a ref another writer moved still fails the transaction. `git fast-import` was
   ruled out: its objects are invisible to other processes, the reader among them, until a
   `checkpoint`, and a checkpoint for each save writes a pack for each save.
2. **Partition files stay a process.** `write_objects_from_files` keeps
   `hash-object --stdin-paths`, uncompressed: it runs only when a save writes series, and git
   streams a file over `core.bigFileThreshold` straight into a pack, which a Python loose
   object would not.
3. **Commit dates are written in UTC.** The author and committer lines carry
   `<seconds> +0000`. `commit-tree` with no pinned date wrote the machine's offset; every
   read already turns the date to UTC, so no reader sees a difference.
4. **Off switch.** `storage.warehouse_settings.in_process_writes` (`GitSettings`), true by
   default, beside `long_lived_reader`. Off, every write goes through `_run_git` as before.
   Like the reader's switch, it is meant to go once the writes have shipped cleanly.
5. **Ownership and failure, as the reader's.** The network warehouse owns the ref writer,
   holds it in its `CachedReads` beside the reader, and stops it in `stop` and around `gc`.
   One transaction runs at a time under a leaf lock. `update-ref --stdin` exits on a failed
   transaction, a moved ref included: the writer reads that as the failure, raises
   `GitCommandError` as the process for each transaction did, and the next transaction
   starts a fresh process. A reply that breaks ends the process the same way. Git's stderr
   goes to a file the writer empties at the start of each transaction, so a long-lived
   process holds only the last transaction's. Git keeps
   `packed-refs` until its size or modified time changes, as the reader found, so the
   writer starts a fresh process when `packed-refs` changed since its last transaction, its
   file identity included, since `pack-refs` replaces it by a rename. When it changed across
   `prepare`, the writer runs the transaction once more in a fresh process: after sending
   `abort` if the prepare succeeded, and in place of raising if it failed. Closing git's
   input aborts an open transaction and removes its locks, but only once a `prepare` waiting
   on `packed-refs.lock` returns, so the writer waits longer than `core.packedRefsTimeout`
   before it kills git.
6. **What the Python writer refuses.** A git older than 2.36, or one whose version cannot be
   read, writes through `_run_git`, as it reads for the reader. So does a repository whose
   object format, as `git rev-parse --show-object-format` answers it, is not SHA-1, which
   the warehouse never creates, or whose `.git` is a file. So does one whose git config
   sets `i18n.commitEncoding` to anything but UTF-8, under which `commit-tree` writes an
   `encoding` header the Python writer leaves out; sets `extensions.compatObjectFormat`,
   whose map of each object to a second hash a Python object would miss; or sets
   `core.fsync`, `core.fsyncObjectFiles` or `core.sharedRepository`, since the writer syncs
   and shares objects only as git does by default; or sets a relative `core.hooksPath`,
   which names no hook from the directory outside the repository where the writer runs
   `update-ref`. Each is checked once per warehouse, as
   the git version is for the reader, and the config in one `git config` call made without
   `GIT_CONFIG`, which `commit-tree` ignores. So is any write while the off switch is off. A commit still goes through `commit-tree` when its message holds a NUL, when the
   environment holds `GIT_AUTHOR_DATE` or `GIT_COMMITTER_DATE` and no date is pinned, or
   when git would trim the identity.
7. **Durability as git's default.** Git's default `core.fsync` leaves loose objects
   unsynced, so the Python writer writes and renames without an `fsync`. A ref transaction
   still syncs as git does, because git writes the refs.
8. **Proof.** A test writes the same blob, nested tree and commit through the Python writer
   and through git's own commands, and requires the same ids and a clean `git fsck`. A save
   that writes no series, after one that started the warehouse's `update-ref`, in a
   repository the writer takes and with a commit `commit-tree` need not write (decision 6),
   starts no git process. `backend/ci_scripts/measure_git_reader.py` also times saves with
   the new switch on and off, and the Windows numbers go in the pull request.

## Formats the Python writer must match

- **Tree.** Each entry is `<mode> <name>\0<20-byte id>`, mode `100644` for a file and
  `40000` for a directory. Entries sort by name, with a directory's name compared as if it
  ended in `/`. A path with `/` in `write_tree`'s entries becomes nested trees, as the
  scratch index made them.
- **Commit.** `tree <id>\n`, `parent <id>\n` when there is one, `author <name> <<email>>
  <seconds> +0000\n`, `committer` the same, a blank line, then the message bytes exactly as
  `commit-tree` was given them.
- **Blob.** The bytes as given: `write_object` passed `--stdin` with no path, so git applied
  no filter.

## Left to later steps

- `write_objects_from_files` (decision 2), `pack-refs` and `gc`.
- The workflow warehouse, and the rename paths that write with a bare `root`.
