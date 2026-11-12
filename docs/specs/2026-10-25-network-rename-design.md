# Rename a network

Date: 2026-10-25

Issue #1134. Builds on the project rename design (`2026-09-28-rename-project-design.md`),
whose shape it follows: the record moves in place, runs keep the names they were
submitted under, and an alias in the warehouse says where those names went.

## Goal and scope

A modeller renames a network within its project. The network keeps its `created_at`,
every version and version id, its results and its series. Runs solved before the rename
still report their results, a solve in flight lands on the renamed network, and the runs
listing of the renamed network still shows them.

In: `NetworkWarehouse.rename` and `list_aliases`, `ProjectWarehouse.list_aliases`, the
JSON and git adapters and the JSON mirror, the PostgreSQL refusal, the runner's key
resolution and runs listing, `Project.rename_network`, `PATCH
/projects/{project}/networks/{name}` and the contract, and the frontend's "Rename
network…" item.

Out: moving a network to another project; redirects from old URLs; a PostgreSQL rename.

## Decisions (owner, 2026-10-25)

1. **API.** `PATCH /projects/{project}/networks/{name}` takes an optional `name` beside
   an optional `description`; the body names at least one, as `ProjectUpdate` does. A
   name another network of the project holds is `409 network-exists`, the slug creating
   a duplicate network already answers. A rename sets `Content-Location` to the new
   path, as `update_project` does. A name differing only in case is refused by the
   frontend, over the names it lists, as a project name is; the backend compares names
   exactly, as it does for every name.
2. **Within the project.** Every version, its id and `created_at`, its results and its
   series move with it. The rename records `NetworkAlias(project, old_name, new_name,
   renamed_at)` in `tz_ps_models`, beside `ProjectAlias`.
3. **Warehouses.** JSON and git mirror the project rename: an intent written first, so
   a stop rolls forward; one ref transaction on git; the aliases in a ref on git
   (`refs/tz-ps-warehouse/network-aliases`) and a file on JSON
   (`<root>/projects/_network_aliases.json`). PostgreSQL refuses a rename for now with
   `NetworkRenameNotSupportedError`, answered as `501 network-rename-not-supported`.
4. **Runs follow a rename in listings too**, for a project rename and a network rename.
   `GET /runs?project=&network=`, and its `total`, also match each earlier name the
   alias records, for runs submitted before that rename. Run records stay as submitted.
5. **In-flight solves and results follow a network rename.** `read_current_key`
   resolves the project aliases and the network aliases together.
6. **Frontend.** "Rename network…" in the network's `⋯` menu reuses the New network
   dialog's name field, as "Rename project…" reuses `NewProjectDialog`. On success the
   page moves to the new name, and the rail, breadcrumbs and caches follow.

## One timeline of renames

A run applies, in order, each rename recorded after it was submitted. Project aliases
and network aliases are read as one timeline (`tz_ps_datawarehouse.renames`), because a
network alias names its project as the project was called when the network was renamed,
and a later project rename does not rewrite it. Resolving the project and then the
network would miss a network rename made before a project rename; resolving the other
way round would miss the reverse order.

- **`find_current_key(project_aliases, network_aliases, key, as_of)`** walks forward
  from `key` at a run's `created_at`, taking at each step the earliest rename after the
  last one that moves the current name. `read_current_key` in the worker calls it for
  the publish, the measurements and, now, for the solve's own read, so a solve queued
  before a rename reads the renamed network.
- **`list_name_spans(project_aliases, network_aliases, project, network)`** walks the
  same timeline backwards from the name a listing asks for. A rename into a tracked name
  adds its source, bounded above by the rename's time; a rename out of a tracked name
  bounds that name below. Each result is a `RunNameSpan(project, network, created_from,
  created_before)`: the runs submitted under that name in that window are the ones
  `find_current_key` brings to the name asked for. A later network that reuses an old
  name is bounded below by the rename that freed it, so it does not claim the earlier
  runs, and a run of the old network does not appear under the reused name.

`RunFilter` gains `spans`. `Runner.list_runs` and `read_run_count` replace a filter's
`project` and `network` with the spans, and the SQLite store ORs them, each bounded on
`created_at`. A listing by project alone follows project renames the same way.

## The adapters

**JSON (NON_VERSIONED).** The rename holds the project lock, then both network locks
ordered by record path, then the network alias lock. It writes an intent under
`<root>/projects/_network_renames/<project>/<old>.json`, moves the document and its
series directory with the document's mtime kept (it is the version id of a record
written before version tokens), records the alias and removes the intent. Construction,
and the next `add` or `rename` in the project, roll a pending intent forward. No version
is written: this backend keeps one.

**Git.** Under the same locks the rename commits the tip's tree with the document entry
renamed and its `name` changed, titled "Rename network", as a project rename commits
"Rename project". It writes an intent ref under `refs/tz-ps-warehouse/network-renames/`,
moves the mirror through the JSON steps, then one `update-ref --stdin` transaction
creates the new `current` and `versions/*` refs, carries the mirror marker, deletes the
old refs, appends the alias and deletes the intent ref. A stop before the transaction
leaves the intent ref, which construction (before its mirror scan), the next write
naming the network, and the next `add` or `rename` in the project finish.

A version written before the rename holds its document under the old name's entry, and
a version's id is its commit, so it cannot be rewritten. A document read whose entry is
missing reads the commit's one top-level document instead (`_git._read_document_blob`).

`renamed_at` is taken under the locks before the mirror moves. A git read takes no
lock, so a run that reads the old name in the window up to the ref transaction is
submitted after that stamp. As a project rename does, a rename that starts keeps its
intent ref through the transaction, records a `restamped_at` in it, and then rewrites the
alias with that stamp, the mirror's copy first, in a second transaction that deletes the
intent ref. A stop before the restamp was recorded keeps the first stamp; one after it
is finished with the recorded stamp. JSON reads take the record lock the stamp is taken
under, so the JSON adapter does not restamp, as a project rename's does not.

A network renamed while the root ran as NON_VERSIONED reaches git on the next
construction as the mirror scan reads it: the old network deleted and a new one
imported, without its history. Its alias is imported from the mirror's file, so runs
still follow it.

**PostgreSQL** answers `NetworkNotFoundError` for an absent network and
`NetworkRenameNotSupportedError` otherwise. It records no network alias, and
`ProjectWarehouse.list_aliases` reads its `project_alias` table.

## Contract

- `NetworkUpdate` takes optional `name` (an addressable name, trimmed) and `description`.
- `update_network` answers `Content-Location` on a rename, and gains `501` for
  `network-rename-not-supported`. A description and a name in one request rename first,
  under `If-Match`, then save the description, guarded on the renamed version when
  `If-Match` was sent, so a
  refused rename (a taken name, PostgreSQL's 501) saves no description either.
- `list_runs`' description says a run is listed under its network's current names.

## What this leaves to a later part

- A capability, such as `network_rename`, so the frontend hides the item on a server
  that refuses it, rather than answering the refusal with a toast.
- `Network.rename` on the Python API, over `Project.rename_network`.
- A PostgreSQL rename, with its saves.
