# 0011 CSV and spreadsheets

Status: accepted, recorded 2026-11-24 from the code as built

`src/lib/csv.ts`, `src/lib/formula-guard.ts` and the grid's CSV export in
`src/components/data-grid/data-grid.tsx`.

## Exported text is guarded against formulas

A spreadsheet runs a cell that opens with `=`, `+`, `-`, `@`, a tab or a line break as
a formula. The export writes such text with a leading `'`, and `unguardFormula` removes
exactly one on the way back in.

## The delimiter

`parseCsv` detects `,`, `;`, tab or `|` from the rows that are not blank, because blank
rows defeat papaparse's guess.

Papaparse guesses `,` for a file whose every cell holds a decimal comma, such as
`2030-01-01T00:00;1,5`, or whose labels hold commas, such as `Jan, week 1;5`. A file is
therefore read as `;` when both hold:

- every row splits into the same number of cells, two or more, on `;`;
- one of those cells reads as a value.

A text-only file stays on `,`, since a semicolon inside a label is as likely as a
comma. A detected tab or pipe is kept.

## Blank rows

Blank rows at the end are dropped. Blank rows between others are kept, so a caller can
refuse them by their number in the file.

## Values

- `NaN` and the infinities are read in any case, and `inf` as pandas writes it.
- A number past a double's range is refused rather than sent as an infinity nobody
  wrote.
- A decimal comma is read only from a file delimited by `;`, where it cannot split a
  cell.
