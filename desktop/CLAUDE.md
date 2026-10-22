# Desktop

An Electron shell that runs `tz-ps-composer serve` from the Python it carries and shows
the web app that serves. The design, and what was built, is
`docs/specs/2026-10-19-desktop-app-design.md`. The targets are in `Makefile`.

## Traps

- **`make smoke` needs `backend/.venv` synced with every package.** `make serve` and the
  root `make dev` sync only `tz-ps-http` and its extras, which uninstalls `tz-ps-app`
  and its `tz-ps-composer` script, so `make smoke` then skips every test (and fails
  under `CI`). A sync of `tz-ps-app` alone leaves out the `calliope` extra, and the
  Calliope test fails. Sync `uv sync --all-packages --all-extras` in `backend/` before
  `make smoke`.
- **`supervisor.ts`, `settings.ts` and `updates.ts` import nothing from Electron,** so
  the `node` project's tests run them in plain Node. `main.ts` passes in what they need,
  such as the `PathCache`.
- **`productName` in `package.json` is repeated in `electron-builder.yml`.** Change both
  together. It also names the `userData` folder, so a new name loses every user's
  preferences, port and cached PATH.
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

## Dependencies

Pin every package exactly. Add one only when the platform or an existing package cannot
do the job in a few lines, and ask first: `electron-updater` is the one runtime
dependency.
