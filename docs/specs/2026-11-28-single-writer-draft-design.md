# Single-writer draft

Owner: @jdunkerley

## Goal and scope

One tab edits a network's draft; any number of other tabs read it. A modeller can open further tabs on the same network, or on others, to copy from or refer to, without two live editors racing over one draft.

- **Writer:** the tab that holds the network's draft lock. It edits, saves, discards and re-applies as today.
- **Readers:** every other tab on that network. They show the draft live, and can select, copy cells, open panels and charts, download and move between pages, but make no draft write.
- **Take over:** a reader can take the lock; the old writer becomes a reader.
- **The writer leaves:** when the writer's tab closes or reloads, a visible reader takes the lock at once. A hidden reader holds no request for the lock, and withdraws one it holds when it is hidden; it asks for the lock when it is shown. So a reloaded writer, which is visible, normally gets editing back, and a hidden tab with no visible peer stays a reader until it is shown. A Take over keeps its request while its tab is hidden.
- Electron windows opened from the app count as tabs: they share the session, so they share IndexedDB and the locks (`desktop/src/main.ts:669-675`).
- Out of scope: server-side concurrency (another person, another desktop app or an API client writing a version). The version and `If-Match` checks and Re-apply stay as they are. The server-direct edits that are not drafts (time axis, weightings, name and description) are writer only in this epic (decision 11), but keep their `If-Match` checks.

## Why this is not trivial

Line numbers in this document are those of `main` at 62e7ec62a, before this epic.

- **Today every tab writes the same draft.** There is one IndexedDB record per network, keyed `${project}/${network}` (`frontend/src/features/drafts/store.ts:54-55`). Every tab writes it, and after each stored write a tab posts the key on one `BroadcastChannel("conductor.drafts")` (`store.ts:47`, `:600`). The tabs that receive it re-read the record and rebase onto it (`store.ts:757-773`, `:399-408`). Earlier versions never load the draft (`routes/_shell/projects/$project/networks/$name.tsx:29-33`).
- **Much of the store exists only because two tabs write at once.** It replays this tab's queued edits over another tab's stored record, and redraws when the two diverge (`store.ts:470-601`). It rebuilds Undo over another tab's record (`:557-584`), and keeps create ids stable across replays (`:965-996`). It drops writes under series that the replay meets (`:998-1106`), and re-binds or refuses series writes during a replay (`:1377-1503`). It warns "Another tab changed the draft, so Undo was not applied." (`:1555-1568`). Consumers carry the same logic: `life` tokens (`:79-87`, `use-type-edit-scope.ts:217`), `dropStep` in Undo (`use-draft-undo.ts:54-71`), and constraint refusals such as "It was removed in another tab." (`custom-constraints.tsx:745-770`). Together that is about 450–550 of `store.ts`'s 1868 lines, plus 200–300 in consumers, and about 280 cross-tab assertions in 27 test files. A single writer still reaches most of it, so sub-issue 4's target is about 165 lines of `store.ts`, the code no single-writer sequence reaches.
- **Some of it stays even with one writer.**
  - Readers still need the notice and the re-read (`load`, `onMessage`, `confirm`, `refresh`).
  - Re-apply after a server version change (`rebase.ts`, `read-rebase.ts`).
  - `warnUnstored` for a write the browser refuses (`store.ts:228-238`).
  - The stamp compare-and-set (`store.ts:522-536`), which refuses a write over a record another tab wrote since this tab read it. A steal does not cancel the old writer's IndexedDB transactions that are already queued, so the tab that steals stores a fresh writer token in the `meta` store before it writes, and every write checks that token in its own transaction.
- **There is no single read-only switch.** Component edits go through one choke point: `useTypeEditScope` returns `undefined` on an earlier version (`use-type-edit-scope.ts:65-71`, `:111`). That one return disables the grid, the form panels, the map inspector and the map table. Every other surface checks `version !== undefined` by hand, in about 30 places:
  - the Add menu, import and drop (`components-page.tsx:1266`, `:1272`, `:1281`, `:1422`, `:1525`);
  - the series panel's `earlier` prop (`series-panel.tsx:103`);
  - the series page's `editable` (`series-page.tsx:177`);
  - custom constraints (`custom-constraints.tsx:642`);
  - the draft bar (`network-tabs.tsx:57`, `map-pane.tsx:199`);
  - Save (`save-version-dialog.tsx:237`).

  The only shared hook is `useReadOnlyVersion` (`shell/use-read-only-version.ts:8-15`).
- **The Web Locks API (`navigator.locks`) gives the lock.** It is an exclusive lock per name, freed when its tab closes or crashes, and it takes `steal` for Take over and `ifAvailable` for a try. No dependency is needed. It needs a secure context:
  - Electron is served on loopback, which is secure (`backend/libs/tz_ps_app/src/tz_ps_app/__main__.py:61`).
  - Docker serves plain HTTP on `0.0.0.0:8080` (`deploy/config.git.json:3`), which is insecure from any other host. There the app already depends on `crypto.randomUUID`, which is also secure-context only (`features/drafts/draft.ts:49`, `save-version-dialog.tsx:576`).
- **Tests need a lock double.**
  - jsdom has no `LockManager`, and Node's `navigator.locks` is one manager per process, so neither can stand for two tabs stealing from each other.
  - `src/test/setup.ts` installs a hand-written IndexedDB double (`test/indexed-db.ts`, with `openInAnotherTab` at `:374`). The lock double sits beside it.
  - Playwright runs Chromium only (`frontend/playwright.config.ts:19`). Its second tabs must come from `page.context().newPage()`, as `e2e/series.spec.ts:311-320` already does; a new browser context shares neither IndexedDB nor locks.

## Rename

Only the writer renames a network in place (decision 9). It takes the new name's lock before it sends the rename, not after `moveDraft` as decision 9 words it, so no other tab writes the new name's draft between the server's answer and the move. This is stricter than decision 9's wording, but within it. The writer then moves the draft and posts `renamed`, and its readers follow to the new name.

- If another tab holds the new name's lock, the rename is not sent: "Another tab has a network named X open, so this one was not renamed."
- If the browser will not store the new name's writer token, or this tab still has the new name claimed or held for another rename, the rename is not sent either. A failure during the move itself still renames the network, and the draft stays under the old name with a notice.
- The writer keeps the new name's lock through the rename and the move. The claim that follows the rename adopts it. If no claim does within 10 s of the move, or the person has left the page, the lock is released.
- After the move, an edit still made under the old name is refused with a notice, also where the draft stayed under the old name. A move that lands stores a mark in the `meta` store, so a tab that has not yet heard of the rename has its edit refused there too. A claim of a network made later under the old name clears the mark.
- The server saves a new version for a rename, which differs from the version before it only in the name. The writer reads the version the rename's answer reports, and where its parent is the version a part of the draft rests on, the move puts that part on the rename's version. So the draft is not stale after the rename, in the writer or in a reader that follows it, since the reader reads the moved draft. A draft that was already behind before the rename rests on an earlier version, so it stays stale. Where the read fails, or the answer reports a later save, the draft moves on its own version.
- The hold of the new name clears that name's mark, from an earlier rename away from it. A rename the server refuses, or saves under another name, puts the mark back as it lets the hold go. A tab without Web Locks that missed the notice then still has its edit there refused.
- Without Web Locks, a write that found the mark refuses only the edits made before a claim of a network made later under the old name. An edit made after the claim lands in the write that follows.

## Reader state

`useDraftAccess()` is the one source of the reader state (decision 13). A reader draws every surface as an earlier version does, but shows the draft:

- **Draft edits:** `useTypeEditScope` is undefined in a reader, so the components grid, its panels, the map inspector and the map table take no edit. The Add menu, Add a row, the window drop, the series panel's and page's edits, Import a sheet and the custom constraints' Add, row menu and cells are gone, as on an earlier version. A reader can still tick rows and export them, and copy a range of series values. An open panel, inspector edit, import, Load CSV, delete or Set cells closes when its tab becomes a reader, a custom constraint's edit panel turns to a view, and a series panel opened from an edit panel loses its Back; none comes back when the tab takes the network back. A navigation that "Discard your input?" held goes ahead, as the input it guarded is gone.
- **The draft's own controls:** the draft bar shows the banner (decision 3). The Stale band keeps its message, with Take over in place of Re-apply and Discard; the version chip's menu does the same. The ⋯ menu drops Discard draft.
- **Writes that are not drafts (decision 11):** these need the writer, not merely a tab that is not a reader, so they stay off while the lock is still asked for. The name and description do not open, Snapshots and Weightings open no dialog (an open one closes), Solve, Cancel solve and the Solve page's form are disabled, the ⋯ menu drops Rename, Cancel solve and Delete, and Restore is disabled with Take over beside it. The banner offers Take over on the current version. An open Solve, Cancel solve, Delete or Restore closes when its tab becomes a reader (Cancel solve, which the shell keeps mounted, also once the tab leaves the network), and a name or description being typed is dropped. Every such write runs through `holdHandover`, so a Take over waits for one already sent and refuses one confirmed while the tab hands over; a solve, an import, a cancel and a delete also check, just before they are sent, that the tab still writes the network.
- **Saves are broadcast (decision 12):** every write that makes a version says so (a save, a restore, Import a sheet, the time axis and its slice, the weightings and the description). A rename says `renamed` instead, which readers already follow. A reader re-reads the draft before it reads the new version, as a save clears the edits it sent before it says so, so those never show as stale. A draft that a restore or another server-direct write leaves in place does show as behind the new version. A read that fails is tried three times, 200 ms apart; if none succeeds the reader keeps the old version and its draft, which agree, and an error toast with a Reload action says so. Reload reads the draft again, and on success reads the new version.
- **The network's pages mount once the lock is asked for,** or already held, as after a rename's hold, so a page's first write waits for the answer rather than being refused.

## Writes no claim governs

A tab that is not on a network's pages holds no claim of it: the project's list of networks, Quick look, and a tab opened straight on an earlier version. Its writes on the network run through `holdNetwork`, which takes the network's lock for the write's length and refuses while another tab holds it ("Another tab has X open."). Where this tab does claim the network, `holdNetwork` runs as `holdHandover` does.

- **Rename from the list** holds the old name's lock, fences the draft and takes the new name's lock (the rename's reservation), so the move is checked as a writer's.
- **Delete, from the list or in bulk**, holds each network's lock; a network another tab has open is left, with a notice, and the rest are deleted. No tab is told, since none holds it.
- **Quick look's Snapshots and Weightings**, and **Restore from an earlier version**, hold the lock while they write.
- **A project rename** is refused while another tab has any network of the project open, as the rename would strand it: a tab on a network's pages holds the draft's lock, or, on an earlier version, a presence lock of its own (`conductor.present/<draft key>/<id>`). Otherwise it holds the lock of each network with a draft here while it renames, and moves only those drafts; with Web Locks, a move needs a held lock of its source.
- **A project rename** is also refused when this browser cannot read its stored drafts, as a draft it could not list would be left under the old name, unheld.
- **Take over during such a write**: the holding tab answers `releasing`, as a writer does, and `released` once the write settles, so the taker waits rather than steals. A write whose lock is stolen anyway is reported as it landed.
- **Unapplied input on Take over** (decision 4): a cell's editor is committed; a panel's, the inspector's, the header's and a constraint panel's input is dropped, and its dialog or panel closes. Apply is the person's confirmation of a form, which may be incomplete.

## Changes by package

- `frontend/src/features/drafts/`:
  - a new `draft-lock.ts` for the lock, Take over and handover, and `use-draft-lock.ts`, which takes and frees it with the network layout;
  - a new `use-draft-access.ts`, the one source of the reader state (decision 13), built on a new `use-draft-access-of.ts`, a network's access from the lock, and a new `use-writes-network.ts`;
  - `draft-lock.ts`'s `holdNetwork` and `holdProject` for the writes no claim governs, and `markPresent` for a tab's presence on a network's pages;
  - a new `take-over-button.tsx`, the Take over control the banner, the Stale band, the series panel and Restore share;
  - a new `reader-banner.tsx`, the "Editing in another tab" banner;
  - `store.ts` refuses writes without the lock where Web Locks exists (without it every tab writes, and a write over another tab's is refused), fences by writer token and by stamp, and in sub-issue 4 loses the replay code a single writer no longer reaches;
  - `stale-draft-band.tsx`, `save-version-dialog.tsx`, `reapply-draft-dialog.tsx`, `use-save-shortcut.ts`, `record.ts`, `move-on-rename.ts`.
- `frontend/src/routes/_shell/projects/$project/networks/$name.tsx`: takes and frees the lock with the layout.
- Editing surfaces:
  - `features/components/` (`use-type-edit-scope.ts`, `components-page.tsx`, `component-grid.tsx`, `use-delete-components.ts`);
  - `features/series/` (`series-panel.tsx`, `series-page*.tsx`, `import-sheet-dialog.tsx`);
  - `features/constraints/custom-constraints.tsx`;
  - `features/map/map-pane.tsx` and `features/inspector/component-inspector.tsx`;
  - `features/shell/` (`network-tabs.tsx`, `crumbs.tsx`, `network-menu.tsx`, `restore-version.tsx`);
  - `features/runs/` (`run-controls.tsx`, `cancel-solve.tsx`, `solve-form.tsx`) and `features/solve/run-card.tsx`;
  - `features/networks/` (`overview-header.tsx`, `network-overview.tsx`, `network-menu.tsx`, `network-facts.tsx`, `delete-networks-bar.tsx`, `edit-time-axis-dialog.tsx`, `edit-weightings-dialog.tsx`);
  - `features/projects/` (`project-page.tsx`, `project-menu.tsx`, `use-rename-project.ts`).
- `frontend/src/test/`: a Web Locks double with a holder per "tab", `steal` and `ifAvailable`, installed in `setup.ts`; `other-tabs.ts`, another tab that takes the network over or hears the drafts' channel.
- `frontend/e2e/`: a new `draft-lock.spec.ts`.
- `frontend/src/locales/`: the new strings.
- `docs/specs/`: the design, committed with sub-issue 1. `2026-11-10-one-draft-for-components-and-series-design.md` gets a pointer where it describes syncing every tab.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The first tab on a network is the writer, and a second is a reader | Vitest, network layout with the lock double: two "tabs", their roles |
| A reader makes no draft write, even through the store | Vitest, store API: a write without the lock is refused and stores nothing |
| A reader shows the writer's edits live | Vitest, store + IndexedDB double: a write in tab A is read in tab B; e2e: grid edit in one page appears in another |
| Take over makes the reader the writer and the old writer a reader, with its dialogs closed and its settled edits kept | Vitest, lock + store; e2e journey |
| The old writer's late writes after a steal are refused | Vitest, store: a queued write after steal stores nothing |
| Closing the writer frees the lock; only a visible reader takes it at once | Vitest, lock double: a hidden reader leaves the lock to the reloaded writer, and takes it once shown; e2e: close the page; the other takes the lock |
| Every editing control, and every server-direct write on the network, is read-only in a reader | Vitest per surface: grid, panels, map inspector and table, series panel and page, constraints, draft bar, menus |
| Readers follow a save to the new version | e2e: save in the writer; the reader shows the new version, with no Stale band |
| Without Web Locks, conflicting writes are refused, not merged | Vitest, store with `navigator.locks` absent |
| A rename in place holds the new name first, moves the draft there, and its readers follow | Vitest, lock + store: the hold, its refusals and release, an edit under each name after the move; Overview header: a refused hold sends no rename; a reader follows a rename and back, and reads no further name once it has left; a draft on the renamed version moves onto the rename's version, one behind it stays stale |
| A write no claim governs holds the network's lock, and is refused while another tab holds it | Vitest per surface: the list's rename and delete, bulk delete, Quick look's facts, Restore from an earlier version, project rename (and an earlier-version tab blocking it); lock API: a held write answers Take over, survives a steal, waits for a leaving claim, and refuses a same-tab collision |
| Sub-issue 4 removes 183 lines of `store.ts` and adds 49, against a target of about 165, and changes no single-writer behaviour but the Undo notice below | The suite from sub-issues 1–3 stays green, with the cross-tab replay tests removed |
| Without Web Locks, an edit made before any read succeeded is kept over the first record read, and refused, with the notice, over another tab's write after that read | Vitest, store with `navigator.locks` absent |
| An Undo queued behind this tab's own Discard is dropped without "Another tab changed the draft, so Undo was not applied."; another tab's write still shows it | Vitest, store |

## What sub-issue 1 leaves to later parts

- A Take over that falls back to `steal` while the old writer is saving leaves the saved edits in the new writer's draft, on the old base, so it shows the Stale band.
- A second Take over heard while the writer checks a first taker whose tab has just closed can go unanswered. It then steals after 5 s, and text typed into an open cell editor meanwhile is lost.
- Version skew: a tab built before sub-issue 1 takes no lock, and writes as before. The writer token and the stamp fence limit what it can overwrite.
- A rename whose server answer takes longer than a writer has to settle before a Take over steals (30 s) can lose the lock mid-rename. The draft then stays under the old name, with the notice that says where it is.
- Navigation to the new name slower than the 10 s a claim has to adopt the writer's hold can let a reader take the new name's lock first.
- A rename of the new name made between a reader's last read of it and its page there subscribing is not followed; the reader stays on the name until it reads the network again.
- Without Web Locks, a claim of a network made under a renamed one's old name whose clearing of the mark the browser refuses has each edit refused, with the notice, until the page is reloaded.
- The meta store keeps one `writer/<draft key>/<token>` key for each network a tab has ever taken the lock of; none is deleted when its network goes.

## What sub-issue 2 leaves to later parts

- A tab that opens a network of a project while the project is renamed, between the check and the rename, is left on the old name.
- A project rename moves each draft to its new key without the lock of the new name. A tab that opens a network under the new project name before the move writes under its own lock; if it stores an edit first, the move leaves the draft under the old key, where nothing reaches it.
- A network deleted from the list tells no tab: one open on an earlier version of it learns of it only when it next reads the network.
- A rename from the list holds the new name's lock for the 10 s a claim has to adopt it, though no claim follows on the list.
- A delete whose lock another tab takes over before the server answers leaves the draft, which may be of a network made since under the name. Where none was made, one made later under the name opens with the old draft, shown as behind.
- `useRenameProject` reports a refusal it decided as a returned message, and the server's as a thrown error.
- A rename's hold of its new name answers Take over only while a write runs under it, not in the rest of its 10 s, nor while the draft moves. A Take over of the new name from a tab that opened it once the server answered, while a move takes over 5 s, steals it, and the draft stays under the old name, with the notice that says where it is.
- A tab that opens the old name's pages while a rename from the list of networks is sent claims it as a reader, so the move is refused, and the draft stays under the old name, with the notice that says where it is.
- A draft left behind in this browser for a network deleted elsewhere is still moved, and held, by a project rename, so a fence the browser refuses for it refuses the whole rename.
- Bulk delete's notice names the networks it left without their project.
