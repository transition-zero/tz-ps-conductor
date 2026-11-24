# 0008 History and compare

Status: accepted, recorded 2026-11-24 from the code as built

`src/features/history/` and its route, `versions/index.tsx`.

## Which pair the URL names

`resolvePair` in `utils.ts` reads the search:

- `from` and `to` win over `version`, and `version` over Current.
- An empty `from` or `to` is a cleared pick. An id not in the list is ignored.
- When `from` or `to` is given and names nothing, the default pair applies, not
  `version`.

The router parses `?from=2` as a number, and a warehouse may number its version ids, so
`readHistorySearch` reads each id back as text.

## The order of picks lives in the history entry

The order the picks were made in is kept in the history entry's state, oldest first, so
each way into the page starts afresh. A pick the URL brought counts as older than any
made on the page, Base first.

## A comparison never goes stale

Two version ids name the same comparison for good, so its query has
`staleTime: "static"`.

## Each version is described by its own framework

A save may change a network's framework, and each version is compared through its own.
A changed type takes its order, glyph, field order and labels from the framework of the
picked version that declares it. A type that neither declares, or whose description is
gone, reads by its token and field names.

A series' type is named from the framework too, but those reads never hold the table
back. Nothing is read when no component type or series changed.

## The table regroups the API's answer

The API groups a type by component, then field. The table groups by field, then
component. Types follow the framework's rank and then their URL token, as the contract
orders a list. Fields follow the framework's field order where it names them, then
first seen.
