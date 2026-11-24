# 0004 Component columns and values

Status: accepted, recorded 2026-11-24 from the code as built

How the Components grid in `src/features/components/` reads, shows, sorts and stores
its columns.

## Rows and series are one version's pair

The series are read at the version the rows answered with
(`componentSeriesQueryOptions`). A version landing between the two reads cannot then
pair one version's rows with another's series. The page keeps the last pair while a
newer one is read, so the grid keeps its sort, filters and widths.

## No value

A number field's `"NaN"` is the framework's word for no value. A text field's `"NaN"`
is text, and its empty string is no value.

## Sort and filter take what the cell shows

Sort and the column filter take the number a numeric cell shows and the text any other
cell shows. A series, a dash or a numeric field's curve counts as no value, because a
text among the numbers would break the sort.

## Typed numbers

- Commas are thousands separators only where they group digits in threes.
- A number is matched against a decimal pattern before `Number` reads it: `Number`
  alone would also read hex, binary and octal.
- A float takes `Infinity`, `-Infinity` and `NaN` only when its default is one of them,
  which is how the contract marks an `ExtendedFloat`.

## The column choice shares `frontend/`'s storage

A person's chosen columns are stored under `conductor.columns.<framework>/<type>`, the
key `frontend/` uses, so a choice carries over when this app replaces it.

- The stored choice stays the plain list `frontend/` reads. Whether it was made with
  the outputs in view is a mark beside it, under the same key with `#outputs`.
- `frontend/` always lists outputs, so a choice that names one was made with them in
  view.
- `frontend/`'s solved grid once kept its own choice under `#solved`. Its outputs join
  the type's one choice, and its inputs only where the type had no choice of its own,
  as `frontend/` merges it.

Remove the `#solved` merge and the shared key's constraints when `frontend/` is removed.
