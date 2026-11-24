# 0007 Saving a draft as a version

Status: accepted, recorded 2026-11-24 from the code as built

`save-version-dialog.tsx`, `series-read.ts` and `utils.ts` in `src/features/drafts/`,
and `toBatch` in `draft.ts`.

## The batch's order

`toBatch` puts name-only operations first, so the server's rename cascade runs over the
saved rows and every other patch lands under the new names. Deletes go last, when the
server checks referrers.

## A draft of series alone goes by the series route

A batch holds at least one operation. A draft with no component edits is written by the
series route, with the title and description the batch would have carried.

The series route can refuse a series for a component a newer version no longer holds,
rather than answer the `If-Match` as stale. On that refusal the dialog checks whether
the network has moved on, and reports the save as stale if it has.

## A series is sent whole, over freshly read values

A series write replaces a series whole. `draftPatch` sends each edited series in full:
the values held at the draft's base, or the component's fallback where it holds none,
with the draft's cells over them. A series the edits leave as held is not sent.

The held values are read afresh. A cached copy can predate the base, and the `If-Match`
would not catch it.

## A series read is cut into parts

`readAttributeSeries` cuts a read into parts, one request each:

- A part's component names stay within `READ_BUDGET`, 6,000 characters of the query,
  under common proxy limits.
- A part's values stay within `PART_VALUES`, 2,000,000. The server's DuckDB memory
  grows with a read's values, and its default limit is 1 GiB. Measured: 2,000,000
  values read within 192 MiB, 4.4 million failed at 256 MiB, and 17 million in one read
  ran out at 1 GiB.
- A single series longer than `PART_VALUES` is read in windows of that many steps. The
  window is sized from the axis the part was sized from: the latest version's axis can
  be longer, and an unwindowed read would take all of it.
- Values are appended in a loop. A spread into `push` puts every element on the stack,
  which a window overflows.

## What the answer means

The current version back means the save changed nothing. A newer version that this save
did not write means another writer already made the change.

## What the dialog does not wait for

- It does not await the invalidation after a save. That waits on every active query
  under the network, and the draft is already cleared.
- It does not await the read of the new version's number, which is only for the toast.
  A solve after the save must not wait on it.
- It keeps the version the network was at when the save was sent, and reads the new
  one once. A second reader unmounting would cancel that read.
- It writes the new version into the network's cache only after that read has begun. A
  read of the network's current version would otherwise cancel it.

## Save checks it is still on its network

The shell stays mounted, so Back can leave the network the draft belongs to while the
dialog is open. Save would then write to a network no longer shown, so the dialog and
the Discard dialog check where the route is.
