# Expression editor: highlighting and writing aids

The design of epic #1623. Owner: @jdunkerley

> The frontend's expression code, and its `make grammar`, moved from
> `frontend/src/lib/expressions/` to `frontend-sdk/src/expressions/` in #2312. The paths
> below are as they were when this was written.

This document holds the design, and epic #1623 records every decision.

Line numbers are at `origin/main` `c203a49f1`.

## Goal and scope

A modeller writes a custom constraint or a custom statistic in a field that helps them
write it.

1. **Highlighting.** The expression is coloured by five classes (type, function or
   measure, attribute, value, keyword) in the editor and wherever an expression is shown
   read-only.
2. **Every problem at its range.** Each error and warning is underlined from its start to
   its end, and the message of the problem at the caret shows under the field.
3. **Writing aids.** Signature help for the call at the caret, units beside attribute
   offers, functions offered in a constraint, bracket matching and auto-close, an undo
   that keeps a completion as one step, and Alt+Space beside Ctrl+Space.
4. **Instant local checks.** The constraint checks and a port of the derived-value checks
   run in the browser on each keystroke. The server check stays the authority.

The editor stays a native `<textarea>` with an `aria-hidden` overlay (decision 2). It is
built in `frontend/` (decision 1).

### Out of scope

- **The live value of the whole formula** (the design page's phase 5). It is epic #1600's
  rung 10, #1612 (`POST /runs/{id}/derived-values:calculate` with `is_live`), and rung 12,
  #1614 (the side-panel editor beside its value on the Statistics page, #1613). This epic
  builds nothing for it. #1612 answers its problems in `ConstraintCheckProblem`, so it
  gets `end` from sub-issue 2 without further work (`derived_value_results.py:48-51`).
- Checked units. Units stay free text (decision 10; #1600 decision 14).
- Hover tooltips on tokens, indentation, search and folding: they came with CodeMirror 6,
  which decision 2 did not take.
- `frontend-next/`, which ports the editor when its own pages get there.

## Why this is not trivial

- **Positions are code points; the textarea counts UTF-16 units.** The API and both
  parsers count code points, and `utf16Offset` converts
  (`frontend/src/lib/expressions/position.ts:4-17`). The editor's props already say which
  is which (`constraint-editor.tsx:75-78`). Every new offset, `end` included, crosses this
  line once.
- **The overlay must match the textarea exactly.** Today's underline overlay repeats the
  box through one class string (`BOX`, `constraint-editor.tsx:50-52`) and is positioned
  `absolute inset-0 overflow-hidden` above the textarea (`:236-253`). The textarea grows
  with `field-sizing-content` (`frontend/src/ui/components/textarea.tsx:9`), so it has
  no inner scroll today. Its dark background is `dark:bg-input/30`, which tints anything
  drawn under it.
- **A problem has a start and no end.** `ConstraintCheckProblem.position` is the only
  offset, and it is nullable (`contracts/openapi/core-api.yaml:1416-1427`;
  `tz_ps_http/comparisons.py:29-32` sends null). The located save errors carry the same
  `position` (`core-api.yaml:268-275`, `tz_ps_http/app.py:341`). The underline's length
  is a guess from the token at the start (`position.ts:23-37`).
  - The parser's nodes record only a start (`tz_ps_expressions/_parser.py:182-187, 276,
    283-296`), and an operation's or a comparison's position is its operator, not its
    start (`_tree.py:105-112, 127-134`).
  - The offset is carried by `ConstraintSyntaxError` and `ConstraintCheckError`
    (`errors.py:7-24`), `ConstraintProblem` (`tz_ps_models/constraints.py:28-40`), four
    builders of it (`tz_ps_models/constraints.py:106`, `tz_ps_models/derived_values.py:77`,
    `tz_ps_calliope/constraints.py:250`, `tz_ps_calliope/derived_values.py:172`) and the
    HTTP schemas (`tz_ps_http/schemas.py:279-285`, `routes.py:661-663, 705-709`).
- **The shared cases pin whole refusals on both sides.** `contracts/grammar/cases.json`
  holds 51 constraint, 18 derived and 25 check refusals, each `{position, message}`.
  `syntax.test.ts` and `check.test.ts` compare the whole refusal, so adding `end` to the
  cases fails the frontend until its parsers answer `end` too.
- **The derived-value check cases are not shared.** `cases.json`'s `checks` section holds
  constraint cases only (`cases.json:793`). The derived ones are parametrised in Python
  (`backend/libs/tz_ps_expressions/tests/test_derived_values.py:53-150`). A TypeScript port
  has nothing to hold it to the server until they move.
- **Some derived checks need what only the server has.** A measure's availability per
  framework and whether it is priced (`_checks.py:266-276`, `measures.py:30-47`), and the
  alignment of two sides by component name (`ConstraintLookup.list_matches`,
  `_checks.py:46-55`). The frontend's port of the constraint checks already skips the
  alignment.
- **The local checks need attribute facts the editor does not hold.** `checkConstraint`
  takes a synchronous `FindAttribute` giving kind, `overTime` and `references`
  (`frontend/src/lib/expressions/check.ts:24-39, 94-117`). The constraint editor holds the
  vocabulary, which has no time or reference facts (`core-api.yaml:1831-1842`), and reads
  one type's fields at a time, for completion (`constraint-editor.tsx:98-122`).
  `wordsOf` already maps a `FieldDescription` to those facts
  (`features/networks/expression-fields.ts:54-67`).
- **The local syntax check waits for the pause.** Each dialog runs `syntaxRefusal` on the
  debounced text (`derived-value-dialog.tsx:251-264`, `edit-constraint-dialog.tsx:246-254`,
  `CHECK_DELAY_MS` at `constraint-check.ts:18`). Instant checks run on the live text.
- **Function facts are lists of names.** `messages.json` groups the functions
  (`contracts/grammar/messages.json:72-81`). The arity lives in code (`_checks.py:195-196,
  221-222, 233-234, 249-250`) with three messages (`messages.json:56, 69-70`).
  `generate-grammar.ts:43` and `make grammar` / `make grammar-check`
  (`backend/Makefile:102-106`) copy `messages.json` into each side's generated directory.
- **Undo needs `execCommand`, which jsdom lacks.** Accepting a completion sets the value
  through React (`constraint-editor.tsx:165-174`), which drops the step from the undo
  stack. `document.execCommand("insertText")` keeps it, but jsdom 30 has no `execCommand`,
  so the MSW tests take a fallback and undo is proven only in Playwright.
- **Help in the panel is not announced as the caret moves.** The panel is the textarea's
  `aria-describedby` (`derived-value-dialog.tsx:413`, `expression-reference.tsx:38-40`),
  which a screen reader reads when focus enters, not on each change.
- **#1600 changes the same screens.** #1613 replaces the network page's Derived values
  section and the run page's Derived values tab, two of the three read-only lists
  (`network-derived-values.tsx:52-54`, `run-derived-values.tsx:125-127`; the third is
  `network-constraints.tsx:83-85`). #1614 replaces `derived-value-dialog.tsx` with a side
  panel around the same `ConstraintEditor`.

## Decisions

### 1. Which frontend gets the editor — **Decided**

**Decided:** `frontend/`, not `frontend-next/`. By @jdunkerley, 2026-11-07, from the
review of the design page.

### 2. Overlay or CodeMirror 6 — **Decided**

**Decided:** A, an overlay on the native textarea, with no new package. CodeMirror 6 is
not taken. By @jdunkerley, 2026-11-07, from the review of the design page.

### 3. How much colour — **Decided**

**Decided:** five classes: type, function or measure, attribute, value, keyword. Unknown
names take the error colour once the local checks land. By @jdunkerley, 2026-11-07, from
the review of the design page.

### 4. An `end` offset on every problem — **Decided**

**Decided:** yes. It is a contract change: the parser records spans, and `cases.json`
gains the ends. By @jdunkerley, 2026-11-07, from the review of the design page. Its shape
is decision 12.

### 5. Where function signatures live — **Decided**

**Decided:** a table in `contracts/grammar/` for the language's functions, from which the
backend's checks read their arity. Measures gain `arguments` and `description` on
`MeasureDescription`. By @jdunkerley, 2026-11-07, from the review of the design page. The
table's file and schema are decision 13.

### 6. `checkConstraint` — **Decided**

**Decided:** wire it into the editor, and port the derived-value checks. The server check
stays the authority. By @jdunkerley, 2026-11-07, from the review of the design page. What
is ported is decision 14.

### 7. A second completion shortcut — **Decided**

**Decided:** Alt+Space beside Ctrl+Space, named in the field's tooltip. By @jdunkerley,
2026-11-07, from the review of the design page.

### 8. Functions in a constraint's completion — **Decided**

**Decided:** a constraint offers the functions it may use: `sum`, `mean`, `min`, `max`,
`abs`. By @jdunkerley, 2026-11-07, from the review of the design page.

### 9. The read-only lists — **Decided**

**Decided:** highlight them too, through one `<ExpressionText>`. By @jdunkerley,
2026-11-07, from the review of the design page.

### 10. Units and the live value — **Decided**

**Decided:** units stay free text (#1600 decision 14). The live value is #1600's rungs 10
and 12 (#1612, #1614). By @jdunkerley, 2026-11-07, from the review of the design page.

### 11. Where this epic is based, against #1600 — **Decided**

#1600's stack is in flight (#1617 → #1622, rungs 1 to 5). Its rungs 10 to 12
(#1612–#1614) are not built. Of this epic's work, only the read-only lists and the
derived-value dialog meet #1600: #1613 moves two of the three lists, and #1614 replaces
the dialog but keeps `ConstraintEditor`.

- **Option A: build after #1600 lands.** No conflict, and the lists and panel are
  highlighted where they finally live. Nothing starts until 13 rungs merge, and the
  library, contract and backend rungs here never needed to wait.
- **Option B: stack on #1600's top rung.** The rung that matters, #1614, does not exist
  yet, so this means waiting for it anyway. Every cascade of #1600 then cascades this
  stack too.
- **Option C: base on `main` now, independently.** Sub-issues 2, 4 and 7 touch nothing of
  #1600's. Sub-issues 1 and 3 change the three lists and the dialog as they stand on
  `main`. Whichever of this epic and #1613/#1614 is built second carries
  `<ExpressionText>` and the problem underlines into the moved code. Sub-issue 3 puts the
  problem logic in one hook, so #1614's side panel reuses it rather than copying it from
  the dialog.

**Recommended, not taken:** C. Most of the work is independent of #1600, and #1614 is
unbuilt, so building first lets it start from a better editor. A note on #1613 and #1614 says what
they must carry.

**Decided:** B. Stack on #1600's top rung: rung 1 of this epic builds on the top of #1600's stack once #1614 is built, so the lists and the panel are highlighted where they finally live, and every cascade of #1600 cascades this stack too. By @jdunkerley, 2026-11-07.

### 12. The shape of `end` — **Decided**

**(a) Its unit.**

- **Option A: code points, exclusive,** as `position` counts (`core-api.yaml:1423-1427`).
  Python slices with it as is, and the frontend converts both with `utf16Offset`
  (`position.ts:6-17`). Null exactly when `position` is null.
- **Option B: UTF-16 units.** The textarea's unit, but the problem then mixes two units,
  and Python must count UTF-16 itself.
- **Option C: a `length` in code points.** Same information, but every reader adds.

**(b) What `position..end` covers.**

- **Option A: the thing that starts at `position`,** up to its end. A node's whole span
  where the refusal names a node that starts there (a condition, a call, a reference), else
  the token. An operator-anchored refusal (`product`, `divisor`, `intersection`, at
  `_checks.py:160-171`) marks the operator only. `position` keeps its meaning, so no
  existing case changes it.
- **Option B: `start` and `end` of the node at fault, with `position` kept as the anchor.**
  A product underlines the whole `Generator.p * Generator.p_nom`. Two new fields, and each
  case gains two.
- **Option C: move an operator-anchored refusal's `position` to the start of its
  operation.** One new field, but the caret anchor and 5 existing check cases change.

**Recommendation:** (a) A. (b) A: the smallest contract change, `position` unchanged, and
an operator is a precise mark for the refusals anchored on one.

**Decided:** (a) A. (b) A: `end` counts code points, is exclusive, and is null exactly when `position` is null; refusals anchored on an operator mark only the operator. By @jdunkerley, 2026-11-07.

### 13. The signature table's file and schema — **Decided**

**(a) The file.**

- **Option A: a new `contracts/grammar/functions.json`, which takes over `messages.json`'s
  `functions` section.** Facts and wording live apart. Both generators copy one more file
  (`generate-grammar.ts:43`, `backend/ci_scripts/generate_grammar.py`), and
  `grammar-check` covers it.
- **Option B: grow `messages.json`'s `functions` section into the table.** No new file or
  copy step, but signatures and descriptions sit in the messages file.
- **Option C: a new file beside the unchanged group lists.** Two sources for the same
  facts.

**(b) The schema.** One entry per language function, with the measures left to
`MeasureDescription` (decision 5):

```json
{
  "functions": {
    "where": {
      "arguments": ["condition", "value", "otherwise?"],
      "over": false,
      "condition": true,
      "inputs_only": false,
      "elementwise": false,
      "run_level": false,
      "in_constraint": false,
      "description": "The value where the condition holds, else otherwise, else nothing."
    }
  },
  "results": ["optimal_capacity", "…"]
}
```

A trailing `?` marks an optional argument. The checks read the fewest and most arguments
from `arguments`, and the groups `list_functions` reads today (`_messages.py:26-29`) from
the flags. `in_constraint` lists the functions decision 8 names, so completion reads them
from the table.

**(c) The arity messages.**

- **Option A: keep today's three messages,** chosen by the arity the table gives: none is
  `no_arguments`, exactly one is `arguments`, `where` is `where_arguments`. No case's text
  changes.
- **Option B: one message from the signature,** such as "`where` takes (condition, value,
  otherwise?).". A new function needs no message, but every arity case's text changes.

**Recommendation:** (a) A, (b) as drawn, (c) A.

**Decided:** (a) A, (b) as drawn, (c) A: a new `contracts/grammar/functions.json` takes over `messages.json`'s `functions` section; the checks read arity from it and keep today's messages. By @jdunkerley, 2026-11-07.

### 14. Which derived-value checks are ported, and how the cases stay shared — **Decided**

**(a) Which checks.**

- **Option A: every check that needs no server,** which is everything in
  `build_derived_shape` except a measure's availability on the framework (`not_yet`,
  `unavailable`, `no_prices`; `_checks.py:266-276`) and the alignment by component name
  (`intersection` through `list_matches`). The attribute facts come from each named type's
  fields, through `wordsOf`.
- **Option B: also measure availability,** from the framework's measures the editor
  already reads. `MeasureDescription` has no priced flag, so the browser would say
  `unavailable` where the server says `no_prices`, unless a contract change adds one.
- **Option C: structure only:** conditions, arity and `over=`, with no attribute facts.
  No field reads, but `result_of`, `step` and `unknown_attribute` wait for the server.

**(b) The cases.**

- **Option A: move the derived check cases into `cases.json`,** as `checks.derived`, each
  `{text, shape}` or `{text, refusal}`, against the same `attributes` table. Both suites
  read it. The cases that need a framework or a network stay Python-only.
- **Option B: keep two lists,** one per side, which drift.

**Recommendation:** (a) A, (b) A.

**Decided:** (a) A, (b) A: port every derived-value check that needs no server, and move the derived cases into `cases.json` as `checks.derived`. By @jdunkerley, 2026-11-07.

### 15. The syntax colour values — **Decided**

The design page proposes five `--syntax-*` tokens, defined in `:root` and `.dark` and
mapped in `@theme inline` as the other colours are (`frontend/src/ui/styles.css:8-34,
57-82, 103`). Measured (WCAG, sRGB):

| Token | Light | On white / muted | Dark | On field / muted |
| --- | --- | --- | --- | --- |
| type | `oklch(0.47 0.12 150)` | 6.45 / 5.92 | `oklch(0.80 0.14 150)` | 10.30 / 8.53 |
| function | `oklch(0.47 0.21 268)` | 7.29 / 6.69 | `oklch(0.78 0.12 268)` | 8.95 / 7.41 |
| attribute | `oklch(0.47 0.10 215)` | 6.41 / 5.88 | `oklch(0.80 0.10 215)` | 10.07 / 8.34 |
| value | `oklch(0.50 0.13 55)` | 6.27 / 5.75 | `oklch(0.82 0.12 70)` | 10.26 / 8.50 |
| keyword | `oklch(0.47 0.17 330)` | 7.51 / 6.89 | `oklch(0.78 0.14 330)` | 8.58 / 7.11 |

"Field" in dark is the background under `dark:bg-input/30`. Every value passes 4.5:1.

- **Option A: take them as drawn.** The light value is almost the light `--warning`,
  `oklch(0.46 0.115 60)` (`styles.css:24`): ΔE_OK 0.044. A value would read as warning
  text, beside the warning underlines of sub-issue 3.
- **Option B: as drawn, with the light value moved to `oklch(0.47 0.11 100)`.** It is
  6.76:1 on white and 6.20:1 on muted, ΔE_OK 0.078 from the warning and 0.098 from the
  nearest other token. The dark value is already 0.159 from the dark warning.
- **Option C: reuse existing tokens** (`primary`, `accent`, `success`, `chart-*`). No new
  tokens, but `chart-1` and `chart-2` fail 4.5:1 on white, and `success` and the problem
  colours carry meanings of their own.

The nightly accessibility audit checks `color-contrast` in both themes on the pages it
crawls (`.github/workflows/a11y-audit.yml`). The PR gives the numbers.

**Recommendation:** B.

**Decided:** B: keep the design page's colours, with the light value colour moved to `oklch(0.47 0.11 100)` so a value no longer reads as a warning. By @jdunkerley, 2026-11-07.

### 16. How the overlay stays aligned, and the test that pins it — **Decided**

**(a) The layout.**

- **Option A: today's pattern.** The overlay is `absolute inset-0 overflow-hidden` above
  the textarea, with the shared class string. A line the overlay wraps differently is
  clipped, not seen.
- **Option B: one CSS grid cell for both.** The textarea and the overlay sit in the same
  cell, both in flow, sharing one class string for font, size, padding, border, wrap and
  line height. The cell grows with whichever is taller, so a difference shows. The overlay
  sits above with `pointer-events-none`, so the dark `bg-input/30` does not tint the
  colours. The field keeps `field-sizing-content` and takes no maximum height, so there is
  no scroll to keep in step. A host that must cap the height (such as #1614's panel)
  syncs `scrollTop` itself.

**(b) The test.**

- **Option A: one Playwright screenshot,** as the design page suggests, through
  `expectScreen` (`frontend/e2e/support/visual.ts:33-47`) in both themes. It does not catch
  drift: the textarea's own text is transparent, and Playwright hides the caret, so a
  shifted overlay looks right.
- **Option B: a drift check, plus the screenshot.** A Playwright journey types a long
  expression that wraps, with a character outside the BMP. It screenshots the field twice
  in the same run: the textarea's text shown and the overlay hidden, then the textarea's
  text hidden and the overlay shown in one colour. The two images must be equal, at two
  widths. Being compared within one run, it needs no baseline and runs on any host. The
  themed baseline then pins the colours.

**Recommendation:** (a) B. (b) B.

**Decided:** (a) B. (b) B: the textarea and the overlay share one CSS grid cell, overlay on top with `pointer-events-none` and no maximum height, pinned by a Playwright check that compares a textarea-only and an overlay-only screenshot from the same run. By @jdunkerley, 2026-11-07.

## Changes by package

- `contracts/openapi/core-api.yaml`: `end` on `ConstraintCheckProblem` and on the located
  save errors (12); `arguments` and `description` on `MeasureDescription` (5).
- `contracts/grammar/`: the ends in `cases.json` (12); the signature table (13); the
  derived check cases in `cases.json` (14).
- `tz_ps_expressions`: a span per node in `_parser.py` and `_tree.py`; `end` on the
  errors; `_checks.py` reads arity from the table; descriptions in `measures.py`.
- `tz_ps_models`, `tz_ps_calliope`: `end` on `ConstraintProblem` and its builders.
- `tz_ps_http`: `end` on the problem schemas and `PositionedError`; the measures route.
- `frontend/src/lib/expressions`: `highlight()`, `<ExpressionText>`, `end` in
  `syntaxRefusal` and `checkConstraint`, the table read in `completion.ts` and `check.ts`,
  the derived-value checks, signatures and bracket pairs.
- `frontend/src/features/networks`: the overlay, problems at their ranges, the panel's
  signature help, units and functions in offers, auto-close, undo, Alt+Space, local
  checks; the read-only lists.
- `frontend/src/features/runs`: `<ExpressionText>` in the Derived values tab.
- `frontend/src/ui/styles.css`: the `--syntax-*` tokens.
- `frontend/e2e`: the alignment journey and the undo journey.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| An expression shows its five classes in the editor and in each read-only list | MSW tests of the constraint and derived-value dialogs and the three lists |
| The overlay lines up with the textarea over a wrapped line and a non-BMP character | Playwright drift journey (16) |
| The colours hold in both themes | Playwright `expectScreen` baseline |
| A check answers each problem's `end`; a save refusal does too | HTTP scenarios on `constraints:check`, `derived-values:check` and a refused save |
| Both parsers agree on every refusal's `end` | `cases.json` through `test_cases.py`, `syntax.test.ts` and `check.test.ts` |
| Every error and warning is underlined at its range; the caret's problem shows in the panel | MSW tests of both dialogs |
| A function's arity comes from the table | The shared cases on both sides, proven by changing one entry |
| The measures route answers each measure's arguments and description | HTTP scenario on the framework measures |
| The panel shows the signature of the call at the caret | MSW test of the derived-value dialog |
| Attribute offers show the unit; a constraint offers its five functions; Alt+Space opens the list | MSW tests of the editor |
| Brackets pair and auto-close | MSW tests of the editor |
| Undo after accepting a completion removes only that completion | Playwright journey |
| A local check shows its error before the server answers | MSW test with the check handler held |
| The derived checks agree with the server | The shared derived check cases on both sides |

Every test is proven by breaking the code it pins.
