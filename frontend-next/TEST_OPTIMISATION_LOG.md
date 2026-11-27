# Test optimisation log: frontend-next

## Cumulative summary

Full Vitest suite, same machine and configuration as the baseline (see Benchmark
conditions). CPU is `user + sys` from `/usr/bin/time`, the measure of work done; wall
time depends on the 15 workers.

| Checkpoint | Tests | Wall | CPU | Sum of test durations |
| --- | --- | --- | --- | --- |
| Baseline (median of 3) | 4335 pass | 221.9 s | 2814 s | 2810 s (run 1) |
| After iteration 1 | 4335 pass | 123.7 s (-44%) | 1605 s (-43%) | 1529 s |

## Benchmark conditions

- Apple M5 Pro, 15 cores, 48 GB, macOS (Darwin 25.6). Node 26.12.1, pnpm 11.24.0.
- Vitest 5.1.0, jsdom 31, `maxWorkers: "100%"` (15), `testTimeout: 15_000`, no
  coverage. Command: `/usr/bin/time -p pnpm exec vitest run --reporter=default
  --reporter=json`, run from `frontend-next/` with nothing else running.
- Vite's transform cache warm (the first run after install is the cold one, and is
  run 1 below; it differs from the warm runs by 3%).
- No coverage provider is installed or configured, so there are no coverage metrics.

## Architecture

- **Vitest, one project, jsdom for every file.** 126 files, 4335 tests, none
  skipped, todo or `.only`. 120 of the files are under `src/` beside the code; 3 in
  `scripts/` test the lint rules, the dependency ranges and the audit's report.
- **Almost every test is a screen test.** 1127 calls to `renderWithRouter` mount the
  whole app under its real router, and MSW answers the API; 101 calls to
  `renderWithQuery` mount one component. There is no separate unit or integration layer.
- **`src/test/setup.ts`** runs per file: MSW's server, a fake IndexedDB, the AG Grid
  modules, a map double, and an `afterEach` that waits a turn and fails the test on a
  request no handler answered.
- **Playwright, 12 spec files, 44 tests, one worker, Chromium,** against `vite preview`
  and a real backend. `make e2e`.
- **CI.** `frontend-next.yml` runs the Vitest suite in three shards on two-core
  runners. Recent runs on `main`: 8 to 28 minutes a shard, about 45 minutes summed.
  `frontend-next-e2e.yml` runs the journeys in 2.7 minutes (43 passed, 1 flaky that
  passed on retry).

## Baseline

| Run | Wall | user | sys | Result |
| --- | --- | --- | --- | --- |
| 1 (cold transform cache) | 230.8 s | 2669 s | 95 s | 126 files, 4335 passed |
| 2 | 222.6 s | 2722 s | 92 s | same |
| 3 | 221.3 s | 2735 s | 97 s | same |

Variance: wall ±2%, CPU ±1.3%. A change under 3% is noise.

Vitest's own split of run 1: tests 92%, setup 5%, environment 1%, transform 1%. No
failures, skips or retries.

Slowest files in run 1 (sum of test durations under 15 workers, so inflated by
contention against a file run alone):

| File | Tests | Sum | Mean |
| --- | --- | --- | --- |
| `features/drafts/save-version-dialog.test.tsx` | 135 | 217 s | 1.6 s |
| `features/drafts/reapply-draft-dialog.test.tsx` | 100 | 216 s | 2.2 s |
| `features/components/component-add-panel.test.tsx` | 120 | 216 s | 1.8 s |
| `features/components/component-range.test.tsx` | 137 | 202 s | 1.5 s |
| `features/components/component-rename.test.tsx` | 107 | 201 s | 1.9 s |
| `features/components/component-delete.test.tsx` | 105 | 161 s | 1.5 s |
| `features/components/component-editing.test.tsx` | 109 | 152 s | 1.4 s |
| `features/components/statistic-columns.test.tsx` | 63 | 118 s | 1.9 s |
| `features/map/map-split.test.tsx` | 62 | 104 s | 1.7 s |
| `features/components/component-import.test.tsx` | 78 | 104 s | 1.3 s |
| `features/solve/solver-log.test.tsx` | 30 | 103 s | 3.4 s |

The first ten all mount the component grid. The cost is spread: 1150 tests between
1 and 5 s hold 71% of the time, and only 7 tests take over 5 s (three in
`solver-log.test.tsx`: 53 s, 25 s, 19 s).

**The end-to-end suite has no local baseline.** Port 8765, which
`playwright.config.ts` fixes for the backend, was held by another process on this
machine, so `make e2e` could not start. Its CI time above is the only figure, and it is
6% of the Vitest suite's.

## Iterations

### 1. Let AG Grid's scrollbar measurement settle (accepted)

- **Hypothesis.** The grid tests spend most of their CPU in jsdom's style resolver, not
  in the app, and one repeated measurement causes most of it.
- **Root cause.** A CPU profile of `component-rename.test.tsx` put 56% of the worker's
  time in jsdom resolving computed styles, 30% of the total under AG Grid's
  `measureScrollbar`. AG Grid appends a probe, reads its `offsetWidth` and `clientWidth`
  and its computed border, and takes a probe 0 wide for a grid not laid out yet. jsdom
  has no layout, so the probe is always 0 wide, the answer is never cached, and every
  grid refresh measures again. Each measurement walks the whole AG Grid theme
  stylesheet.
- **Change.** `configureGridForTests` reports the probe 15px wide, a classic
  scrollbar. The grid measures once per instance.
- **Files.** `src/components/data-grid/testing.ts`.
- **Targeted benchmark,** `component-rename.test.tsx` alone: 79.2 s wall, 93 s CPU
  before; 35.2 s wall, 43.5 s CPU after (-56%).
- **Full suite.** 221.9 s to 123.7 s wall (-44%), 2814 s to 1605 s CPU (-43%).
- **Coverage.** No test or assertion changed; 4335 pass before and after. The grid now
  takes the path a browser with classic scrollbars takes, where before it took the
  not-yet-laid-out path that no browser stays on.
- **Risk.** A test that depended on the unmeasured path would have failed; none did.

### 2. Advance the clock by the tray's poll, not the dialog's (accepted)

- **Hypothesis.** Five tests near 5 s each are waiting in real time for a timer.
- **Root cause.** Each sends an import to the background, where the tray polls every
  5 s (`RUN_POLL_MS`), then advanced the fake clock by the dialog's 1 s poll. With
  `shouldAdvanceTime` the remaining 4 s passed in real time inside `findByText`.
- **Change.** Those tests advance 5 s, as the file's `trayPoll` already does elsewhere.
- **Files.** `src/features/networks/import-network-panel.test.tsx` (4 tests),
  `src/routes/_shell/projects/$project/-index.test.tsx` (1 test).
- **Targeted benchmark,** each file alone: 41.2 s to 24.3 s, and 26.5 s to 20.4 s, of
  summed test time. This is idle time, so CPU does not change, and the full suite's
  wall time does not either while a longer file sets it.
- **Coverage.** No assertion changed. With the tray's poll turned off in
  `import-network-panel.tsx`, all five tests fail.
- **Left alone.** "Escape during an import closes the dialog" still takes 5.8 s: the
  dialog is gone only 5 s of clock after Escape, in the `waitFor` before the poll. That
  is the app's behaviour under jsdom, not a wait the test adds, and may be worth a
  person's look in a browser.

### 3. Memoise a solver log line (accepted; production change, approved by the owner)

- **Hypothesis.** The three slowest tests are slow because the page is, not the tests.
- **Root cause.** They feed the log 2,000 one-line pages. A profile put 79% of the time
  in React rendering and 29% in `SolverLogLine`: every 2 s poll rendered every line
  already shown, so the work grew with the square of the lines. A user watching a long
  live log pays the same.
- **Change.** `SolverLogLine` is wrapped in `memo`. A line's props do not change once
  it is shown, and it still reads the locale from Lingui's context.
- **Files.** `src/features/solve/solver-log.tsx`.
- **Targeted benchmark,** `solver-log.test.tsx` alone: 45.2 s to 21.0 s of test time
  (46.7 s to about 22 s wall); the two 2,000-page tests 18.3 s to 6.2 s each.
- **Coverage.** No test changed; the 171 tests under `src/features/solve` pass.
- **Risk.** A prop added later that changes on every render would undo the gain, not
  break the log.
