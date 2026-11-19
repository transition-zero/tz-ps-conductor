# Test helpers

- **Changing `renderWithQuery` or `renderWithRouter` is a decision, not a fix.** A test
  router comes from the app's `getRouter` with a memory history, never from a
  `createRouter` call of its own, so the options tests run under cannot drift from the
  app's.
- **`server.ts` lists its defaults before the generated handlers,** because MSW answers
  with the first handler that matches. Without the default project listing ahead of
  them, the explorer reads pages until a random `total`, and every test that renders
  the shell hangs.
- **`setup.ts` resets, after each test, every store the app keeps at module level**:
  toasts, the IndexedDB stand-in, the loaded drafts and the folder imports. It waits for
  the drafts' queued writes before it clears the IndexedDB stand-in, or a write lands in
  the next test. The folder imports are forgotten before the Import networks dialog
  closes, since the close would send a running import to a toast. A store left out
  leaks into the next test.
- **`canvas.ts` stands in for the canvas jsdom lacks,** so uPlot paints; it paints in a
  microtask, so a test settles with `act(async () => {})` before it reads `drawnLine()` or
  the chart's `data-points`. A drag needs `movementX` on its `mousemove` and a `mouseup`
  on `document`. `stubChartBox` gives the chart a width.
