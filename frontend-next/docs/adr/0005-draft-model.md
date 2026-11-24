# 0005 The draft model

Status: accepted, recorded 2026-11-24 from the code as built

A draft (`src/features/drafts/draft.ts`, `record.ts`, `series-draft.ts`) is a list of
create, update and delete entries over a base version, with series edits beside it.

## A create carries an id

A create keeps its `id` through every rename, so it is told from another create renamed
onto its old name. Another tab can rename a create away and give its name to another,
and only the id tells the two apart.

A record `frontend/` wrote has no id. Such a create is matched by its name, or through
a rename by its `body` object, which a rename keeps. Only the record the draft was
built from holds that object: a stored copy holds another.

## Type names are matched as the backend matches them

A type name is trimmed and lower-cased before it is compared, so a `type_from_field`
written ` bus ` names `Bus`. A change only of case or spaces is not a retype.

## A rename follows references inside the draft only

A reference to the old name inside another draft entry follows the rename. The server
rewrites the saved components itself when the batch lands.

`followRenames` shows what that cascade will do, as the server's `list_referrers` finds
referrers: it reaches only a field the patch does not set, and a typed reference by the
type its saved row holds. The draft's renames run in its order.

## A retyped row holds its typed references

The server's cascade follows the saved type. Where a patch retypes a row, the draft
therefore holds each typed reference of that row, even at its saved text.

## A record keyed by a user's name is read and built safely

A component may be named `constructor` or `__proto__`.

- Read such a record with `own()` from `src/lib/own.ts`. `record[key]` would read the
  prototype's member where the record holds none of its own.
- Build one with `Object.fromEntries`. An assignment, a spread or `Object.assign` to a
  key named `__proto__` sets the prototype instead. A spread per item is also quadratic.
