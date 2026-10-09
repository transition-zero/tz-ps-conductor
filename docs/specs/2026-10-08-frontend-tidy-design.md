# Frontend tidy-up design

## Goal and scope

The frontend grew through several epics in a row: #479, #544, #563, #619 and #633. It now
carries the same pieces, written separately in each feature. This epic makes three changes:

- It gathers those pieces into shared components and helpers.
- It splits the files that grew past what one reader can hold.
- It deletes dead code.

Behaviour does not change. Every existing screen test passes unchanged, except where a
test's own setup moves into a shared helper.

The design comes from a review of `fix/no-ticket-ui-fixes-first-list` (#660). Every
`file:line` below is under `frontend/src` at that branch.

**Out of scope:**

- **Four behaviour bugs the review found.** They are filed separately (decision 2), each branched from `main`: #663, #664, #665 and #666.
  1. A network delete removes a hand-written list of cached keys (#663):
     - `removeNetworkQueries` (`features/networks/delete-network-dialog.tsx`) misses
       `root/components:referrers`, `root/versions/{id}` and `root/versions:compare`.
  2. A project delete removes cached queries only for the networks in the cached listing
     (`features/projects/delete-project-dialog.tsx:56-73`). Unlike the network delete
     (`features/networks/delete-network-dialog.tsx:78-103`), it has no in-flight guard,
     and it does not treat a 404 as already deleted.
  3. A missing framework or component type shows the error page, not "not found":
     - `features/frameworks/framework-page.tsx:21` and `component-type-page.tsx:31` skip
       `notFoundFrom`;
     - `features/runs/run-page.tsx:76-86` hand-rolls the same mapping for a run.
  4. `RebaseDialog` keeps its close button while it applies
     (`features/components/rebase/rebase-dialog.tsx:360`). Save hides it
     (`save-dialog.tsx:242`), which is what the form-dialog rule requires.
- **The route boilerplate** (`pendingComponent` / `errorComponent` /
  `notFoundComponent`). A shared spread object would hide these properties from the
  `autoCodeSplitting` splitter.
- **Shared empty states and dialog footers.** There are too few matching copies to earn
  an extraction.

## Why this is not trivial

- **The same UI is hand-copied across features.** Each item below is a separate copy.
  - The change list: `components/draft-dialogs.tsx:96-118`,
    `components/save/save-dialog.tsx:320-399` and
    `components/rebase/rebase-dialog.tsx:398-434`.
  - Status dots and pills:
    - three `DOT` maps: `networks/network-status.tsx:4`, `networks/latest-run.tsx:34`,
      `runs/run-log.tsx:24`;
    - the `PILL` classes, used five times (`latest-run.tsx:42`);
    - hand-drawn dots at `run-network.tsx:117` and `explorer/network-node.tsx:189`.
  - Tree toggles, counts and notes, written out three times: `explorer/explorer.tsx:147`,
    `explorer/network-node.tsx:61` and `explorer/frameworks-tree.tsx:83`.
  - Breadcrumb pickers, written out three times: `explorer/project-picker.tsx:56`,
    `frameworks/framework-picker.tsx:44` and `shell/section-switcher.tsx:29`.
- **Domain helpers are restated rather than shared.**
  - The type token↔name map is built inline 8 times, for example at
    `components/draft-bar.tsx:68`, `save/save-dialog.tsx:121` and
    `rebase/rebase-dialog.tsx:313`. Two of its comments say "singular name", which is
    wrong.
  - `type.replaceAll("_", " ")` appears 4 times.
  - The "v{n} {title}" version label appears 6 times, for example at
    `networks/network-version.tsx:19` and `runs/run-page.tsx:96`.
  - The entry key appears 4 times (`draft.ts:68`, `draft/rebase.ts:58`,
    `delete/plan.ts:50`, `save-dialog.tsx:437`).
  - There are two `plural` helpers and about 14 inline `=== 1 ?` checks.
  - The same `Intl.NumberFormat` is built 5 times.
- **Shared form and problem helpers live in one feature.** `features/projects/problem.ts`,
  `field-message.tsx`, `names.ts` and `plural.ts` are imported from five other feature
  directories. `frontend/CLAUDE.md`'s Forms section names these paths.
- **Some sibling forms are near copies.**
  - `projects/new-project-dialog.tsx` and `networks/new-network-dialog.tsx` share the
    dialog shell, the refusal state, the suggestion effect and the name field (`:44-213`
    against `:95-286`).
  - "Refusal, else the error if touched" is written out five times.
- **Several files are too large to read in one go.**
  - `versions/compare-page.tsx` is 619 lines. It has three identical row blocks, two
    field tables and three series totals.
  - `components/add/add-component-sheet.tsx` is 631 lines.
  - `components/component-type-grid-page.tsx` is 503 lines and holds a whole delete flow
    at `:204-316`.
  - `runs/run-results.tsx` is 379 lines.
  - `grid/editors.tsx` holds `ReferenceCommand`, which the Add sheet imports
    (`add-component-sheet.tsx:45-50`).
- **`useComponentRows` wraps `useSuspenseQuery` around a query builder.** Its comment
  (`components/rows/component-rows.ts:83`) claims the page reads rows only through it.
  Five other files read `componentRowsQueryOptions` directly.
- **Dead code.**
  - About 140 lines of `ui/styles.css` are unused: `--technology-*`, `--measure-*`,
    `--tz-orange`, `.amp-progress-glow` and `technology-swatch-wave`.
  - About 10 exports are unused outside their own files.
  - `ui/components/app-shell.tsx:2` names the wrong product.
- **The tests repeat their setup.**
  - `DRAFT_KEY` and `storeDraft` are copied into 6 test files.
  - `renderGrid` is copied 6 times.
  - The component reference builder is copied 4 times.
  - `iberiaWithBase` is copied 3 times.

## Decisions

### 1. Where the stack starts — **Decided**

- **Option A: stack on #660.**
  - Rung 1's parent is `fix/no-ticket-ui-fixes-first-list`. The work is against the code
    that was reviewed, including `versions/compare-page.tsx` and `restore-dialog.tsx`,
    which are not on `main`.
  - Every change below #660 (#634→#638) cascades up through `/stack`.
- **Option B: wait for the #633 stack and #660 to merge, then branch from `main`.**
  - There are no cascades, but nothing starts until five PRs land.

**Recommendation:** A. The stack is a queue already, and the rungs that touch
`versions/` cannot be written against `main`.

**Decided:** A, stack on #660, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/662#issuecomment-6064486131).

### 2. Where the four bugs go — **Decided**

- **Option A: separate bug issues, branched from `main`.**
  - All four bugs are on `main` today.
  - Each fix is a small PR with a failing test. It ships without waiting on this stack.
- **Option B: fold them into this epic as rungs.**
  - One place to track everything, but the fixes ride behind a pure refactor.

**Recommendation:** A. They are behaviour fixes that each want a failing test, and they
should not wait on a tidy-up.

**Decided:** A, separate bug issues #663, #664, #665, #666, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/662#issuecomment-6064486131).

### 3. A shared home for the form and problem helpers — **Decided**

- **Option A: `features/forms/`.**
  - Move `problem.ts`, `field-message.tsx` and `names.ts` there.
  - `projectNameProblem` stays in `names.ts`, which imports `isReservedProject` from
    projects. That import is allowed.
  - About 25 imports change, and so does the Forms section of `frontend/CLAUDE.md`.
- **Option B: leave them in `features/projects`.** Nothing moves, but projects stays the
  hidden shared module.

**Recommendation:** A.

**Decided:** A, `features/forms/`, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/662#issuecomment-6064486131).

### 4. A home for number and plural helpers — **Decided**

- **Option A: `src/lib/format-number.ts`, beside `format-date.ts`.**
  - It holds `formatCount(n)`, `formatNumber(n)` (up to 6 decimal places) and
    `plural(count, one, many = one + "s")`, with the count grouped.
  - It replaces `projects/plural.ts`, the local `plural` at `rebase-dialog.tsx:32`, the
    inline checks and the five formatters.
  - One line goes into the Layout section of `frontend/CLAUDE.md`.
- **Option B: `features/forms/` (or a `features/format/`).** It is domain-free code in a
  feature layer, and `src/lib` could not use it.

**Recommendation:** A. It is the same kind of thing as `formatDate`.

**Decided:** A, `src/lib/format-number.ts`, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/662#issuecomment-6064486131).

### 5. Add shadcn `alert` for error callouts — **Decided**

- **Option A: `pnpm dlx shadcn add alert` and use `variant="destructive"`.**
  - It replaces the hand-written banner in `save-dialog.tsx:58` (`Banner`),
    `rebase-dialog.tsx:381` and `versions/restore-dialog.tsx:164`.
  - It adds a CLI file, not a package.
  - The amber warning notes have no matching variant and stay as they are.
- **Option B: a hand-written `ui/components/callout.tsx`.**

**Recommendation:** A. It follows the shadcn-first rule.

**Decided:** A, shadcn `alert`, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/662#issuecomment-6064486131).

### 6. `useComponentRows` — **Decided**

- **Option A: replace it with a plain `draftRows(draft, type, componentType, items)`.**
  Callers call `useSuspenseQuery` and `useDraft` themselves. That matches "don't wrap
  queries in helper hooks", and the same function serves `editors.tsx:250` and `:307`,
  which repeat the overlay today.
- **Option B: keep the hook and delete its false comment.** That is the smallest diff, but
  it keeps the only hook around a query builder.

**Recommendation:** A.

**Decided:** A, a plain `draftRows(...)`, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/662#issuecomment-6064486131).

### 7. Where the status dot and pill live — **Decided**

- **Option A: `ui/components/status.tsx`, hand-written and domain-free.**
  - It exports `StatusDot({ tone, pulse? })` and `StatusPill({ tone, children,
    render? })`, with `Tone = "neutral" | "muted" | "active" | "success" | "warning" |
    "danger"`.
  - Each feature keeps only its status→tone map.
- **Option B: `Badge variant="outline"` with a dot child.** This uses the CLI component
  as it is, but the height changes from h-6 to h-5.
- **Option C: a feature component in `features/runs/`.** Networks and the explorer would
  import it from there.

**Recommendation:** A. It removes the most copies and keeps the current look.

**Decided:** A, `ui/components/status.tsx`, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/662#issuecomment-6064486131).

### 8. What "Review changes" in the draft bar does — **Decided**

`components/draft-bar.tsx:119-135`: "Review changes" and the primary button both call
`setOpen(stale ? "rebase" : "save")`. Only the primary waits for the types to load.

- **Option A: remove "Review changes".**
- **Option B: keep both, and make "Review changes" wait for the types too.**
- **Option C: make "Review changes" open a read-only list of the draft.** That is new
  behaviour, so it would become its own issue.

**Recommendation:** A, unless the two were meant to differ.

**Decided:** A, remove "Review changes", by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/662#issuecomment-6064486131).

### Decided during the build

The stack was built unattended. These five conventions were taken on the owner's behalf
and then confirmed by @jdunkerley
(https://github.com/transition-zero/tz-ps-composer/issues/662#issuecomment-6075638890).

9. **`shortId` lives in `src/lib/short-id.ts` (#678).** No feature owns it: `versions`
   and `runs` both cut an id to its first 8 characters.
10. **`invalidateAll` lives in `src/lib/invalidate-all.ts` (#681).** Components,
    networks and versions all call it, and `src/ui` may not import react-query.
11. **`WRAPPED` and `referencesColumn` live in `features/frameworks/columns.tsx`, and
    `heldTypes` in `components/type-label.ts` (#684).**
12. **`Solved`, `solvedFrom` and `solvedNetworkQueryOptions` live in `runs/solved.ts`
    (#686).** The run page's loader, the results rail and the download all need them,
    without one importing the other's UI.
13. **Decision 6 is met by `overlayRows(draft | undefined, …)` (#685).** Once
    `overlayRows` accepted no draft, a separate `draftRows` would have been the same
    function. No hook wraps a query builder.

## Changes by package

- **`frontend/src/ui`**
  - `styles.css` loses its dead tokens and utilities, and gains a `text-link` utility.
  - New `components/status.tsx` (decision 7) and `components/alert.tsx` (decision 5).
  - `page-header.tsx` gains `PageSection` and `SectionLabel`.
  - The `app-shell.tsx` header is fixed.
- **`frontend/src/lib`**
  - New `format-number.ts` (decision 4).
  - The unused re-exports go from `data-grid/index.ts`.
  - The misplaced comment at `data-grid/data-grid.tsx:144` moves.
- **`frontend/src/features/forms`** (decision 3)
  - New `problem.ts`, `field-message.tsx` and `names.ts`.
  - New helpers `useRefusal`, `shownError(refusal, meta)` and `nameRefusal(...)`.
- **`frontend/src/features/components`**
  - New `change-list.tsx`, with `ChangeList`, `ChangeRow` and `OpBadge`.
  - `type-label.ts` gains `typeMaps`, `typeNameOf` and `typeLabel`.
  - `draft.ts` exports `entryId` and `sameKey`.
  - New `reference-command.tsx`, moved out of `grid/editors.tsx`.
  - New `format-value.ts`.
  - The delete flow leaves `component-type-grid-page.tsx` for `delete/`.
  - The rest of the add sheet, save dialog and rebase dialog splits into
    `add/sheet-field.tsx`, `save/saved-toast.tsx` and `rebase/rebase-flags.tsx`.
  - New `DiscardDraftDialog`.
- **`frontend/src/features/networks`, `runs`, `versions`**
  - Run status pieces (`Elapsed`, `RunPill`, one `RUN_POLL_MS`) move to
    `runs/run-status.tsx`.
  - New `recordStartedRun` and `invalidateAll`.
  - New `versions/version-label.ts` and `VersionName`.
  - `compare-page.tsx` splits into `compare-sections.tsx`, with `ChangeRows<T>` and
    `FieldChanges`.
  - `run-results.tsx` splits into `download-results.tsx` and `solved-components.tsx`.
  - New `RunTrigger`, taken out of `run-network.tsx`.
- **`frontend/src/features/explorer`, `shell`, `frameworks`, `projects`**
  - New `explorer/tree.tsx`, with `TreeToggle`, `TreeCount`, `TreeMessage` and
    `useOpenWhen`.
  - New `shell/crumb-picker.tsx`, which absorbs `crumb-trigger.ts`.
    `explorer/project-picker.tsx` moves to `shell/`.
  - `shell-breadcrumbs.tsx` uses `Crumb` and `PickerCrumb`.
  - The framework pages use `PageBody`, and a shared `referencesColumn`.
  - `allProjectNames` goes into `projects/project-pages.ts`.
- **`frontend/src/test`**
  - New `draft.ts`, with `storeDraft` and `storedDraft`, built on `store.ts`'s exported
    key function.
  - `fixtures.ts` gains `fieldReference`.
  - New `networks.ts`, with `serveIberiaWithBase` and `renderComponentGrid`.
- **`frontend/CLAUDE.md`**: the Forms and Layout paths change, following decisions 3
  and 4.

### As built

The build added these beside the plan above:

- **`src/lib`:** `short-id.ts` and `invalidate-all.ts` (decisions 9 and 10).
- **`features/forms/refusal.ts`:** holds `useRefusal` and `shownError`. `nameRefusal`
  is in `names.ts`.
- **`features/components`:**
  - `change-list.tsx` also holds `changesLabel` and `referrersLabel`.
  - `delete/use-delete-components.ts` holds the delete flow.
  - `grid/draft-edits.ts` holds the grid's edit callbacks.
  - `add/sheet-field.tsx` exports `SheetField`, `NameField`, `SheetSection` and
    `HeldNote`.
  - `defaultPlaceholder` is in `grid/values.ts`.
- **`features/runs`:** `solved.ts` (decision 12) beside `download-results.tsx` and
  `solved-components.tsx`.
- **`features/versions`:** `version-name.tsx` holds `VersionName`.
  `compare-sections.tsx` also holds `seriesChangeCount`, `compareLink` and the section
  components.
- **`features/frameworks/columns.tsx`** (decision 11).
- **`features/networks/run-trigger.tsx`:** holds `RunTrigger`. `recordStartedRun` is in
  `latest-run.tsx`.
- **`features/shell/project-picker.tsx`:** moved from `explorer/`.
- **`src/test`:** `draft.ts` builds on `draftKey`, exported from `draft/store.ts`.
  `draft/store.test.ts` keeps its literal keys, because it pins the stored format.
- **The copies were more than counted above:**
  - seven test files wrote drafts;
  - five built a component reference;
  - five tree counts, not four, used an inline plural.

## Test plan

This is a refactor, so the existing screen tests are the acceptance tests. A rung passes
when `make -C frontend check` is green and no assertion changed.

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Discard, save and rebase list the same rows as before | `save-version.test.tsx`, `rebase-draft.test.tsx`, `delete-components.test.tsx`, unchanged |
| Run and network status read the same | `run-network.test.tsx`, `network-page.test.tsx`, `run-page.test.tsx`, `explorer/network-node.test.tsx`, unchanged |
| New project and new network still refuse, warn and suggest names | `new-project-dialog.test.tsx`, `new-network-dialog.test.tsx`, unchanged |
| The tree, pickers and breadcrumbs still navigate | `explorer.test.tsx`, `project-picker.test.tsx`, `shell-layout.test.tsx`, unchanged |
| Compare and run results render the same sections | `compare-page.test.tsx`, `run-page.test.tsx`, unchanged |
| The grid page edits, deletes and references as before | `component-type-grid-page.test.tsx`, `component-editing.test.tsx`, `add-component.test.tsx`, unchanged |
| Layer rules still hold after the moves | `pnpm check:boundaries` |
| Moved test setup is equivalent | each test file that switches to `src/test` helpers passes with no assertion edits |
| `plural` and `formatCount` group and pluralise correctly | one `format-number.test.ts`. It is logic that warrants pinning, like `formatDate` |

## Sub-issues

1. #677 Delete dead frontend code and commit the tidy-up spec
2. #678 Give the shared form, problem, number and plural helpers a home
3. #679 Share the type maps, entry keys and version labels
4. #680 One change list for discard, save and rebase
5. #681 One status dot and pill, and the run pieces in `features/runs`
6. #682 Share the create-dialog form pieces
7. #683 Tree, picker and breadcrumb pieces for the shell
8. #684 Page sections, links and the framework pages
9. #685 Slim the component grid page and its editors
10. #686 Split the compare page, run results and the add sheet
11. #687 Shared test setup
