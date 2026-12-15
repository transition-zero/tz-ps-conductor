# Activity tray: see every solve and import that is in flight

frontend-next only. No contract change. Builds on the import tray
(`2026-11-25-import-tray-design.md`) and replaces its decisions 6, 9, 10, 16 and 20.

## Problem

A user with several solves running cannot see them from where they work. A run shows
in two places only: Home's "Recent runs", which holds the last four, and the Solve tab
of the run's own network. Inside network A nothing says that B and C are still solving,
or that C has just failed.

The top bar already has a tray for imports that run in the background. A solve is the
same kind of work: started, left to run, and looked at when it ends. The tray becomes
one list of both.

## What the API gives

- `GET /runs` lists every run on any network in any project, newest first, with
  `limit` (up to 200) and `offset`. It filters by `project` and `network` but not by
  status.
- A `Run` carries `status` (`queued`, `running`, `succeeded`, `failed`, `cancelled`),
  `submitted_at`, `started_at`, `finished_at`, `failure_reason`, `error`, `warnings`
  and `network` (`project`, `name`; null for a run that reads a handover). It has no
  step and no progress.
- The Solve tab takes a run in its URL
  (`/projects/$project/networks/$name/solve?run=<id>`) and holds the run's log, its
  outcome and Cancel.
- Imports are unchanged: no list endpoint, so the browser keeps the ids it started.

## Decisions

### Scope

1. frontend-next only. `frontend/` is unchanged.
2. One issue, not an epic. This document is committed with the code.
3. Conductor is used by one person at a time, so the tray lists **every** run the
   server holds, with no notion of whose it is.

### What the tray lists

4. **Imports** come from the import tray's store, `use-import-tray.ts`, as today.
5. **Solves come from the server, not from the browser.** One query in the shell reads
   the newest runs (`GET /runs`, `limit` 200) and the tray draws:
   - every run that is `queued` or `running`;
   - every run that finished in the last 24 hours and has not been dismissed.

   No run is copied into localStorage. A run started from another window, the API or a
   notebook therefore shows too.
6. **The query refreshes** every `RUN_POLL_MS` (5 s) while any run it holds is in
   flight. While none is, it refreshes when a solve is submitted (the Solve form
   already invalidates the runs list), when the window regains focus and when the tray
   opens. A run that settles between two reads refreshes what a landing changes, as
   `recentRunsQueryOptions` does.
7. **A finished entry leaves after 24 hours, whatever its outcome,** counted from
   `finished_at`. This holds for imports as well, replacing their 7 days, and is
   applied when the list is drawn, not only on load.
8. **Dismissed runs are remembered in localStorage** under one key
   (`conductor.dismissed-runs`), a list of run ids. It follows the import store's
   rules: the `storage` event keeps tabs in step, every read and write is wrapped in
   try/catch, and memory stands in where storage throws. An id is dropped from the
   list once its run is no longer among the runs the query returns.

### The top-bar button

9. **Always shown,** in the import tray's place between `ThemeToggle` and `SearchPill`.
   It is an icon-only button with the task list icon (Lucide `list-checks`).
10. **A count pill** at its top-right corner holds the number of entries in flight,
    imports and solves together, `queued` included. It reads "99+" above 99 and is
    absent at zero. It replaces the "Importing N" button.
11. **A red dot** in place of the pill when nothing is in flight and a failed entry is
    in the list.
12. **Its accessible name sums up the list:** "Activity: 4 running, 1 failed", or
    "Activity" when neither count applies.

### The popover

13. **A popover, as the import tray is.** A right-hand drawer and a dock rising from
    the bottom were drawn and turned down: the list is glanced at and left, and a dock
    would sit where the Solve tab's logs sheet does.
14. **Header:** "Activity · 4 running · 1 failed".
15. **Order.** Running, then queued, failed and finished, newest first within each
    group. Imports and solves are mixed in one list.
16. **A solve in flight** reads "Solving \<network\>", then "Running · \<elapsed\>" or
    "Queued · \<elapsed\>", then "in \<project\>". Elapsed time counts from
    `started_at`, or from `submitted_at` while queued, with the `Elapsed` component.
    It has no step and no bar, since a run reports neither.
17. **Its one action is View,** which goes to the run on its network's Solve tab and
    closes the popover. Cancel, the log and the outcome stay on that page; the tray
    has no Cancel for a solve.
18. **A finished solve:**
    - Succeeded: "Solved \<network\>", then "Took \<duration\> · \<time ago\>", with
      **Dismiss** and **View**. A power flow that only partly converged adds
      "partly converged" in the warning colour.
    - Failed: "Couldn't solve \<network\>", then the failure's title and meaning from
      `use-failure-words.ts` in the destructive colour, then "in \<project\> ·
      \<time ago\>", with **Dismiss** and **View**.
    - Cancelled: the network's name and "Cancelled", with **Dismiss**.

    **View** and an import's **Open** leave the entry listed. Only its × or the
    24 hours remove it.
19. **A run with no network** (one that reads a handover) reads "Workflow run", as on
    Home, and has no **View**.
20. **When the runs cannot be read.** After 3 failed reads in a row a line under the
    header says "Can't check on solves. Trying again." and the last rows read stay.
    An import that cannot be checked keeps its own row, as today.
21. **Import entries are unchanged:** their steps, Cancel, failure actions, Open and
    "Can't check" row.
22. **Empty.** With no entries the popover still opens and reads "Nothing running",
    with "Imports and solves show here while they run, whichever network you are in."
23. **Footer:** **Clear finished**, shown while something has finished, which removes
    succeeded and cancelled entries and keeps failed ones; and an info button whose
    tooltip reads "Imports and solves carry on if you close this window. Finished ones
    clear after 24 hours."

### Toasts

24. Unchanged. The import toasts and their **Show** open this popover. The solve
    toasts stay as they are, raised by the network's own pages.

### Code

25. The tray moves to `features/shell/activity-tray.tsx`, since it no longer belongs
    to one feature. Import rows stay in `features/networks`, solve rows go in
    `features/runs`, and each feature keeps its own data. The popover's open state
    stays in the import tray's store, which the toasts already use.

## Tests

- **Dismissed runs, unit tests:** dismiss, the sweep of ids no longer returned, the
  `storage` event, the in-memory fallback.
- **Import store:** the sweep at 24 hours in place of 7 days.
- **Tray, component tests** with the SDK's MSW handlers for `/runs` and
  `/imports/{id}`: the button with no entries, a count, "99+" and the red dot; each
  solve row state and its View link; a finished run older than 24 hours left out; a
  dismissed run left out; Clear finished keeping a failure; the empty state; "Can't
  check on solves" after 3 failed reads.
- No new end-to-end test.

## Mockups

| Frame | State |
|---|---|
| 01 | Popover open: three solves and one import in flight, one failed solve, one solved, one imported |
| 02 | The same in dark |
| 03 | The button with nothing running, 1, 3 and over 99 in flight, and a failure; the empty popover |
| 04 | The same in dark |

## Left out

- **An in-flight run beyond the newest 200.** It needs a status filter on `GET /runs`,
  which is a contract change.
- **Progress or a step for a solve.** A `Run` reports neither.
- **Cancelling a solve from the tray.**
- **A toast for a solve that ends on a network whose pages are not open.** The pill
  and the red dot are what show it.
- **Dismissing on the server.** Dismiss and Clear finished only forget an entry in
  this browser.
- **Imports started elsewhere,** as in the import tray's spec.
