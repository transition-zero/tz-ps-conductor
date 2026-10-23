# Desktop

An Electron shell for Composer. The main process starts `tz-ps-composer serve`, from the
Python the app carries, as a child process, waits for it to report listening, and shows
the web app from the URL it reports. The UI is the bundled frontend the backend serves; nothing here renders UI of
its own beyond a status line while the backend starts. The design is
`docs/specs/2026-10-19-desktop-app-design.md`.

See the root `CLAUDE.md` for what spans the subprojects: CI layout, pre-commit, secrets,
specs, comments.

## Stack

- Electron, TypeScript compiled by `tsc` to `dist/`. pnpm.
- electron-builder (`electron-builder.yml`) packages a per-user one-click NSIS
  installer, an arm64 dmg and an AppImage, unsigned; the dmg's app is signed ad hoc.
- Biome for lint and format, configured as in `frontend/`.
- Playwright Test for every test: the `node` project's tests (the supervisor against a
  fake backend, the settings, the preferences, the updater against a fake
  electron-updater and a stand-in GitHub, the payload script) run in plain Node; the
  `app` project's drive Electron through `_electron`; the `update` project's install
  one packaged version and update it to the next.
- The payload: python-build-standalone with the workspace's locked environment
  installed, downloaded at build time and pinned by version and SHA-256 in
  `scripts/payload.ts`. It is not a package dependency. The app carries no git: history
  uses the git the user has installed, and without one the warehouse keeps one version.
- One runtime dependency, `electron-updater`, held at 6 (Dependabot ignores its
  majors). `electron` and the tooling are devDependencies. Every package is pinned
  exactly; add one only on the terms `frontend/CLAUDE.md` sets.

## Commands

`Makefile` mirrors the other subprojects' target names. From `desktop/`:

```
make install    # pnpm install
make build      # tsc to dist/
make payload    # the embedded Python for this OS, in payload/
make package    # payload, then the installer for this OS, in release/
make start      # build, then run the app
make lint       # biome check
make typecheck  # tsc --noEmit over src/ and tests/
make test       # the node project's tests
make smoke      # the app's tests, against a real backend
make check      # lint + typecheck + test + build
```

`make payload` needs `uv`, and the frontend copied into `tz_ps_app` by the root
`make bundle`. It stages the release wheel (stamped with `VERSION`, `0.0.0+dev` by
default) as `make -C backend release` does, builds the three Calliope members' wheels
beside it, installs `uv export --locked` of `tz-ps-app` and the root project's
`calliope` extra into the standalone Python with `--require-hashes`, then the wheels
with `--no-deps`, and compiles the standard library and site-packages to unchecked-hash bytecode. The work and
the downloads stay in `payload-build/`, with `sizes.json`.

`make smoke` without `DESKTOP_APP_EXECUTABLE` runs `dist/` against
`backend/.venv/bin/tz-ps-composer` (`Scripts\tz-ps-composer.exe` on Windows) unless
`TZ_PS_COMPOSER_DESKTOP_BACKEND` names another, and skips when there is none (fails,
under `CI`); its Calliope test needs that venv synced with the calliope extra. With
`DESKTOP_APP_EXECUTABLE` set to a packaged app's executable (under `release/*-unpacked/`
or `release/mac-arm64/`) it tests that app and the backend it carries.

`.github/workflows/desktop.yml` builds the payload and packages on Windows, Ubuntu 22.04
and macOS arm64, and smoke-tests on Windows and Linux only: macOS runs on a self-hosted
Mac whose runner user is switched out, where Electron opens no window. It writes the
sizes to the job summary, and keeps each OS's installer, its blockmap and the update
metadata as the workflow artifact `desktop-app-<OS>`. It never publishes. `release.yml`
and `nightly-release.yml` call it after `build-wheel` with the version to stamp, and
attach those files to the GitHub Release they create; a dry run builds them and attaches
nothing. A release builds all three OSes; a nightly builds Windows and Linux, and macOS
on Tuesdays (UTC) or when dispatched by hand. On a push or pull request, the Windows and
Linux jobs also build the same app again as the next patch's nightly in `release-next/`,
and run the `update` project: `DESKTOP_UPDATE_FROM` and `DESKTOP_UPDATE_TO` name the two
release directories. It installs N, serves N and N+1 from
`tests/fixtures/fake-github.ts`, lets N update itself through the public and the private
provider, and writes the bytes each download took to the job summary. On Linux it also
quits once during a run, through a stand-in backend, and checks the update waits for the
next quit.

## Layout

```
src/
  main.ts         # the main process: window, single-instance lock, quit, dialogs
  supervisor.ts   # starts, restarts and stops the backend; no Electron imports
  settings.ts     # what the app reads from its environment and its install
  updates.ts      # the update check, download and install-on-quit; no Electron imports
  preferences.ts  # what the user chose, in preferences.json under userData
  port-memory.ts  # the port the backend last listened on, in userData/backend.json
  path-cache.ts   # the login shell's PATH for this app version, in userData/login-path.json
  preload.cts     # the contextBridge; CommonJS, as a sandboxed preload must be
scripts/
  payload.ts            # builds payload/: the pins, the downloads, the install
  latest-metadata.sh    # gives a nightly's update metadata the latest*.yml names too
build/
  icon.png              # the app icon, a copy of frontend/public/icon-512.png; electron-builder's buildResources
tests/
  supervisor.spec.ts      # the supervisor against fixtures/fake-backend.mjs
  settings.spec.ts        # the backend command readSettings builds
  preferences.spec.ts     # the preferences file
  updates.spec.ts         # the update controller, against a fake electron-updater,
                          # the real one, and fixtures/fake-github.ts
  payload.spec.ts         # the payload script's checksum check
  app.spec.ts             # the app, through _electron
  update.spec.ts          # a packaged N updating itself to N+1
```

## Conventions

- **The backend contract is the supervisor's.** `serve --no-open --stop-on-stdin-close`
  on the port the supervisor asks for; ready is the stdout line
  `{"event": "listening", "url": …}`; stop is closing stdin, then a kill after a timeout;
  exit code 2 is a refused configuration, reported with the backend's stderr reason, and
  exit code 4 is a storage root another process holds; neither is restarted. Keep
  `supervisor.ts` free of Electron so its tests run in Node.
- **The origin is kept across launches.** Browser storage is per origin, so the
  supervisor asks for the port the backend last listened on (`userData/backend.json`,
  app state, not user preferences), and `0` when there is none or the file is unreadable.
  A remembered port that is taken (exit 3 after asyncio's "error while attempting to
  bind on address" on stderr) is retried once on port `0`. The supervisor never places
  the port itself: `readSettings` returns a `BackendLaunch`, the command for a given port.
- **The packaged app runs the backend it carries:** `payload/python` (in
  `extraResources`) as `python -I -B -m tz_ps_app serve`, never a launcher script, so
  stdin close and a kill reach the real process. `-B` because a signed bundle must not
  be written to; the payload's bytecode is compiled at build time.
- **Settings come from the environment** for now: `TZ_PS_COMPOSER_DESKTOP_BACKEND` (a
  `tz-ps-composer` to run in place of the bundled one; PATH when there is neither) and
  `TZ_PS_COMPOSER_DESKTOP_ROOT` (the storage root; otherwise `serve`'s default,
  `~/tz-ps-composer`, shared with a `serve` run by hand).
- **The port and the root travel in `TZ_PS_COMPOSER_CONFIG`.** The backend refuses
  `--port` and `--root` beside that document, so the launch builds it from the one
  `serve` would read (the variable, else `~/tz-ps-composer/config.json`) with the app's
  keys, `http_server.port` and `storage.root_path`, laid over it; every other key, a
  user's `storage.git_path` among them, passes through. A document that cannot be read
  is left for the backend to report: one the variable names gets neither flag, and a
  default file goes back to the `--port` and `--root` flags.
- **On macOS the backend gets the login shell's PATH.** An app opened from Finder
  inherits launchd's `/usr/bin:/bin:/usr/sbin:/sbin`, where Homebrew's git is invisible,
  so `readSettings` runs `$SHELL -ilc`, which writes PATH to a temporary file rather
  than a pipe that a background job in the profile could hold open, with a 15 s
  timeout; a shell that fails gets the inherited PATH plus `/opt/homebrew/bin` and
  `/usr/local/bin`, which is not cached. A shell takes seconds to start, so the PATH it
  gives is kept in `userData/login-path.json` as `{"version", "path"}` (app state, like
  `backend.json`; `main.ts` passes `readSettings` the `PathCache`, so `settings.ts` stays
  free of Electron). The cache is used while its version is the running one and its PATH
  holds an executable `git`, looked for in each directory without running it; the one
  in `/usr/bin` counts only when `xcode-select -p` finds the Command Line Tools, as
  `backend/CLAUDE.md` says of the stub. Otherwise the shell is read again and the file
  rewritten, so a git installed later is found at the next start. A missing or corrupt
  file is no cache. This is done here rather than with `fix-path` or `shell-env`, which
  would be the app's first runtime dependency. A test that needs a PATH without git on
  macOS must therefore set `SHELL` to a stand-in that has that PATH, as `app.spec.ts`
  does; the app's tests use a scratch `userData`, so the cache never leaks between runs.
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
- **The version is stamped at packaging, never committed.** `package.json` stays
  `0.0.0`; the release workflows pass the tag's semver (`X.Y.Z`, or
  `X.Y.Z-nightly.YYYYMMDD`) as `-c.extraMetadata.version`, and the payload's wheel gets
  its PEP 440 twin (`X.Y.Z.devYYYYMMDD` for a nightly).
- **The update metadata is named for the version's channel.** `publish.channel` is
  `${channel}`, the version's pre-release id or `latest`, because for the GitHub
  provider electron-builder takes no channel from the version and ignores
  `generateUpdatesFilesForAllChannels` (`computeChannelNames` and
  `getResolvedPublishConfig` in app-builder-lib 26.15.3). A release carries
  `latest.yml`, `latest-linux.yml` and `latest-mac.yml`, a nightly the `nightly*.yml`
  three, each beside its installer and `.blockmap` (the AppImage's blockmap is inside
  it). `desktop.yml` fails a build whose metadata is not for its version's channel.
- **A nightly carries its metadata under the `latest*.yml` names as well.**
  electron-updater 6.8.10's `GitHubProvider` asks a nightly release for `nightly*.yml`
  and falls back to `latest*.yml`, but its `PrivateGitHubProvider` reads only
  `latest*.yml`, from `/releases/latest` (never a pre-release) without pre-releases and
  from the newest pre-release with them. `scripts/latest-metadata.sh` copies them.
- **Updates (`updates.ts`).** Windows (`NsisUpdater`) and an AppImage
  (`AppImageUpdater`) download in the background and install on quit; any other Linux
  build cannot install in place, and says updates are `unavailable`. Each check runs
  `gh auth token` (on macOS with the login shell's PATH) and hands the token to
  electron-updater as `token`, which picks its private GitHub provider; with no token,
  the public one, which works once the repository is public. A check GitHub refuses
  without a token is `unavailable`, logged once, and the Help menu and its dialog link
  to the releases page. With a token, only a 404 means no release on the channel (up to
  date); the private provider gives every other failure, a refused connection or a 401,
  the same code, so `#fail` reads the status from its message and reports those as
  `error`. The token is never stored or logged. Checks run at start and every 4 hours,
  only in a packaged app or with `TZ_PS_COMPOSER_DESKTOP_GITHUB` set.
- **macOS does not install in place** (unsigned, and electron-updater's `MacUpdater`
  needs a signed app and a zip). The app reads the releases itself, with the same
  token, finds the newest one on its channel that carries an arm64 dmg (most nightlies
  carry none), and offers its release page, once per version per launch.
- **An update installs on quit only with no run in progress.** `before-quit` asks the
  backend (`GET /api/runs`, every page, for a `queued` or `running` run) before it stops
  it; with a run, the download is kept for a later quit. electron-updater's own
  `autoInstallOnAppQuit` is off, so nothing else installs it. A backend that cannot be
  asked has no run in progress.
- **The channel is a preference**, `stable` or `nightly` in `preferences.json` under
  `userData`, chosen from Help → Update Channel or `window.desktop.updates.setChannel`.
  Until one is chosen it is the running version's: a nightly build is on `nightly`.
  Nightly sets electron-updater's `channel` to `nightly` and allows pre-releases;
  stable sets `latest`, and allows the downgrade only when the running version is a
  nightly. A switch cancels a download in progress and waits for it to stop, and a
  pre-release that finishes downloading on stable is never offered to install.
- **`TZ_PS_COMPOSER_DESKTOP_GITHUB`** names a stand-in for github.com, served as a
  GitHub Enterprise host (the API under `/api/v3`). The app's tests point it at
  `tests/fixtures/fake-github.ts`, or at the discard port so no test reaches GitHub,
  and set `GH_TOKEN` so `gh` never hands a test the developer's own token.
- **`window.desktop` is the frontend's `DesktopBridge`**
  (`frontend/src/features/updates/desktop-bridge.ts`); `updates` is `DesktopUpdates` in
  `updates.ts`. Its presence alone hides the web app's update banner. Change the two
  together. The main process answers its IPC only from the backend's origin.
- **The main process logs `Backend <pid> listening at <url>` to stdout.** The app's tests
  read the backend's pid from it.
- A native dialog cannot be driven from a test; the app's tests replace `dialog` and
  `shell` methods through `app.evaluate`, so call them as `dialog.showMessageBox(…)`,
  never through a destructured copy.
