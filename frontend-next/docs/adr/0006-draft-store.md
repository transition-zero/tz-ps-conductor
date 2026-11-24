# 0006 The draft store

Status: accepted, recorded 2026-11-24 from the code as built

`src/features/drafts/store.ts` keeps each network's draft in the browser and keeps the
tabs of one browser in step.

## IndexedDB, in `frontend/`'s database

A draft can hold a year of edits per column, past localStorage's few megabytes, so it
is stored in IndexedDB.

The database's name, version and stores stay `frontend/`'s, and so does the record's
format, so a draft carries over once the two apps share an origin. `frontend/` reads
the `series-drafts` and `meta` stores without creating them at this version. A stored
record with no stamp is one `frontend/`'s migration wrote, which the store tells from
no record at all.

`moveDraft` follows `frontend/`'s: a draft the new name already holds is kept, and the
old one's then stays put. The draft keeps its base version, so the version a rename
writes leaves it stale.

## A tab holds a base and a log

For each draft a tab keeps the last stored record it knows (its base) and the
operations it made that are not yet known to be stored (its log). The draft shown is
the base with the log applied.

A write reads the stored record, applies every pending operation over it in order and
writes the result. Another tab's write therefore survives. A read that fails writes
nothing and leaves the log to the next write. Reads queue behind writes, so a page
loaded after an edit reads the edit.

## A draft has a life

The life is stored in the record. A draft begun after a Discard, in any tab, has
another life, so a change begun on the old one can tell. An edit that leaves the draft
empty keeps its life. Only a Discard ends it.

## Discard and Undo land only over what they were shown

- A Discard deletes the draft only as it stood at the revision its confirmation showed,
  and only over the record this tab rests on. Otherwise it deletes nothing and answers
  `"changed"`. The draft shows the Discard only once it is stored.
- An Undo of an edit not yet stored takes it out of the log. A stored edit is restored
  only over the record that holds it, so another write since, from this tab or another,
  stays.
- The Undo history counts only while the draft's revision is the one its last recorded
  write left. Any other write moves the revision on. Restoring a step after that would
  silently take the other change back too.

## Identity is kept so a write can be recognised

- A part of the record reads back as the same object for as long as it is unchanged, so
  the Undo history can tell its own write from another's.
- A whole series under the text cells is never cloned. An edit to the cells leaves it
  shared with every Undo snapshot.

## IndexedDB behaviours the store relies on

- A blocked open waits rather than fails, so a draft is not read as absent. It goes on
  once the older tab closes.
- The connection closes on `versionchange`. Without that, a later build's upgrade waits
  until this tab closes.
- A transaction is done only when it completes. A full disk usually shows as an abort
  after the request has succeeded.
- An index finds the record that holds this tab's stamp without reading a record that
  can hold millions of values.
- A `Float64Array` read back can come from another realm, so it is recognised by
  `Object.prototype.toString`, not `instanceof`.
- Leaving the page sets `returnValue` as well as calling `preventDefault`: some
  browsers ask only when it is set.

## The cap

`DRAFT_VALUE_CAP` is 2,000,000 values: about 50 MB of a tab's memory as text cells, or
16 MB as whole series.
