# Desktop

An Electron shell for Composer. The main process starts `tz-ps-composer serve` as a
child process, waits for it to report listening, and shows the web app from the URL it
reports. The UI is the bundled frontend the backend serves; nothing here renders UI of
its own beyond a status line while the backend starts. The design is
`docs/specs/2026-10-19-desktop-app-design.md`.

See the root `CLAUDE.md` for what spans the subprojects: CI layout, pre-commit, secrets,
specs, comments.

## Stack

- Electron, TypeScript compiled by `tsc` to `dist/`. pnpm.
- electron-builder (`electron-builder.yml`) packages a per-user one-click NSIS
  installer, an arm64 dmg and an AppImage, unsigned; the dmg's app is signed ad hoc.
- Biome for lint and format, configured as in `frontend/`.
- Playwright Test for every test: the supervisor's tests run in plain Node against a
  fake backend, and the app's tests drive Electron through `_electron`.
- No runtime dependencies. `electron` and the tooling are devDependencies, pinned
  exactly. Add a package only on the terms `frontend/CLAUDE.md` sets.

## Commands

`Makefile` mirrors the other subprojects' target names. From `desktop/`:

```
make install    # pnpm install
make build      # tsc to dist/
make package    # the installer for this OS, in release/
make start      # build, then run the app
make lint       # biome check
make typecheck  # tsc --noEmit over src/ and tests/
make test       # the supervisor's tests
make smoke      # the app's tests, against a real backend
make check      # lint + typecheck + test + build
```

`make smoke` needs a backend that serves the app: `backend/.venv` synced, and the
frontend copied into it by the root `make bundle`. It uses
`backend/.venv/bin/tz-ps-composer` (`Scripts\tz-ps-composer.exe` on Windows) unless
`TZ_PS_COMPOSER_DESKTOP_BACKEND` names another, and skips when there is none (fails, under `CI`). With
`DESKTOP_APP_EXECUTABLE` set to a packaged app's executable (under `release/*-unpacked/`
or `release/mac-arm64/`) it tests that app instead of `dist/`.

`.github/workflows/desktop.yml` packages and smoke-tests on Windows, Ubuntu 22.04 and
macOS arm64, and keeps the installers as workflow artifacts. It never publishes.

## Layout

```
src/
  main.ts         # the main process: window, single-instance lock, quit, dialogs
  supervisor.ts   # starts, restarts and stops the backend; no Electron imports
  settings.ts     # what the app reads from its environment
  port-memory.ts  # the port the backend last listened on, in userData/backend.json
  preload.cts     # the contextBridge; CommonJS, as a sandboxed preload must be
build/
  icon.png        # the app icon, a copy of frontend/public/icon-512.png; electron-builder's buildResources
tests/
  supervisor.spec.ts      # the supervisor against fixtures/fake-backend.mjs
  app.spec.ts             # the app, through _electron
```

## Conventions

- **The backend contract is the supervisor's.** `serve --no-open --stop-on-stdin-close
  --port <n>`; ready is the stdout line `{"event": "listening", "url": …}`; stop is
  closing stdin, then a kill after a timeout; exit code 2 is a refused
  configuration, reported with the backend's stderr reason, and exit code 4 is a storage
  root another process holds; neither is restarted. Keep `supervisor.ts` free of
  Electron so its tests run in Node.
- **The origin is kept across launches.** Browser storage is per origin, so the
  supervisor asks for the port the backend last listened on (`userData/backend.json`,
  app state, not user preferences), and `0` when there is none or the file is unreadable.
  A remembered port that is taken (exit 3 after asyncio's "error while attempting to
  bind on address" on stderr) is retried once on port `0`.
- **Settings come from the environment** for now: `TZ_PS_COMPOSER_DESKTOP_BACKEND` (the
  `tz-ps-composer` to run; PATH otherwise) and `TZ_PS_COMPOSER_DESKTOP_ROOT` (passed as
  `--root`; otherwise `serve`'s default, `~/tz-ps-composer`, shared with a `serve` run by
  hand).
- **The product name is `productName` in `package.json`,** read by Electron as `app.name`
  and by electron-builder; `electron-builder.yml` repeats it for the installers. It sets
  the `userData` folder (so `~/Library/Application Support/TZ Power System Composer`),
  in `make start` as in a packaged app. An unpackaged run sets the Dock and window icon
  from `build/icon.png` in `main.ts`; its macOS menu-bar title stays "Electron", because
  macOS reads that from the bundle's `Info.plist`, which only a packaged app has set.
- **The window is locked down:** `contextIsolation`, no `nodeIntegration`, `sandbox`.
  Navigation and new windows stay on the backend's origin; any other http, https or
  mailto link goes to the system browser. Every `webContents` gets the same guard, in
  `web-contents-created`.
- **`window.desktop` is the frontend's `DesktopBridge`**
  (`frontend/src/features/updates/desktop-bridge.ts`). Its presence alone hides the web
  app's update banner. Change the two together.
- **The main process logs `Backend <pid> listening at <url>` to stdout.** The app's tests
  read the backend's pid from it.
- A native dialog cannot be driven from a test; the app's tests replace `dialog` and
  `shell` methods through `app.evaluate`, so call them as `dialog.showMessageBox(…)`,
  never through a destructured copy.
