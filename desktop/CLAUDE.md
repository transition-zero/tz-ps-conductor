# Desktop

## Traps

- **`make smoke` needs `backend/.venv` synced with every package.** `make -C backend
  serve` and the root `make dev` sync only `tz-ps-http` and its extras, which uninstalls
  `tz-ps-app` and its `tz-ps-conductor` script, so `make smoke` then skips every test (and
  fails under `CI`). Sync `uv sync --all-packages --all-extras` in `backend/` before
  `make smoke`. That environment holds Calliope, which the payload leaves out, so a run
  from source cannot check that the packaged app offers PyPSA alone; only a packaged one
  does.
- **Until TZ-HiGHS is public, `make payload` needs `GH_TOKEN` with read access to
  `transition-zero/TZ-HiGHS-prep`:** `GH_TOKEN=$(gh auth token) make -C desktop payload`.
  CI reads it from the `TZ_HIGHS_TOKEN` secret.
- **`supervisor.ts`, `settings.ts`, `updates.ts`, `gurobi.ts` and `desktop-log.ts` import
  nothing from Electron,** so the `node` project's tests run them in plain Node. `main.ts`
  passes in what they need, such as the `PathCache`.
- **`productName` in `package.json` is repeated in `electron-builder.yml`.** Change both
  together. `main.ts` pins the `userData` folder apart from it, so a rename moves nothing;
  never change `USER_DATA_FOLDER`, or every user loses their preferences, port and
  browser storage.
- **`package.json` keeps the version `0.0.0`.** The release workflows stamp the real one
  at packaging; never commit a version.
- **electron-updater's `autoInstallOnAppQuit` stays off.** `before-quit` installs an
  update only when the backend has no run queued or running.
- **The app's tests read the backend's pid** from the main process's stdout line
  `Backend <pid> listening at <url>`. Keep its wording.
- **The app's tests replace `dialog` and `shell` methods through `app.evaluate`.** Call
  them as `dialog.showMessageBox(…)`, never through a destructured copy, or the test
  cannot reach them.
- **On macOS the backend gets the login shell's PATH.** A test that needs a PATH without
  git must set `SHELL` to a stand-in that prints that PATH, as `app.spec.ts` does.

## Conventions

- **The main process logs through `main.ts`'s `log` and `logError`, and the updater
  through `updaterLogger`,** which reach `desktop.log` in the folder **Open Logs** opens.
  A plain `console` call reaches stdout only. Never log a token, a password or the
  updater's proxy path: a backend failure goes to the file as `describeFailure`.

## Dependencies

Pin every package exactly. Add one only when the platform or an existing package cannot
do the job in a few lines, and ask first: `electron-updater` is the one runtime
dependency.
