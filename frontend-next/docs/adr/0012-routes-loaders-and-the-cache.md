# 0012 Routes, loaders and the query cache

Status: accepted, recorded 2026-11-24 from the code as built

`src/routes/` and `src/lib/query-client.ts`. `CLAUDE.md` holds the rules every route
follows. These are the choices particular routes made.

## A version URL is always an earlier version

The network's own URL is the only address of its current version. The version layout's
`beforeLoad` redirects the current id there, so a `versions/$version` URL is always an
earlier, read-only version.

That `beforeLoad` reads the network fresh. A landed run moves the current version, and
a cached network would redirect away from the version asked for.

## History's `beforeLoad` reads fresh and does not retry

- A cached Current or version list from before a run landed would write an old pair to
  the URL, or drop an id the run added.
- A failing read that retried would hold the whole page blank. The page's own reads
  retry behind its loading state.
- The router reuses this match across networks and calls that `"stay"` too. Only the
  page's own writes, which hold ids it has read, skip the check.

## A loader starts what the page can draw without

The Components loader starts the rows' read without awaiting it, and the page draws its
list and card meanwhile. History's loader starts the comparison the same way, and only
for a pair `beforeLoad` checked against the list.

## The not-found page draws the shell again

The router draws a not-found in place of `_shell`'s component, so the
`notFoundComponent` draws the frame around itself.

## Selecting on the map keeps the scroll

The map routes navigate with `resetScroll: false`. Restoring scroll on each selection
would move the table off the row it just revealed.

## Cache entries are addressed by path

Orval's query keys start with the request path, so `invalidatePath` and `removePath`
cover a resource and everything under it with a path prefix.

`removePath` removes only inactive queries. An active read is left for a refresh to
refetch, so a page still showing it learns what changed.
