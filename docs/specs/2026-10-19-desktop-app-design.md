# Desktop app design

## Goal and scope

Composer as a desktop app: an Electron shell that starts the Composer backend locally and
shows the web app, shipped as a **Windows installer**, a **macOS dmg** and a **Linux
AppImage**. It keeps itself up to date with the **standard Electron auto-update pattern**
(check, download in the background, install on quit), using **delta (differential)
downloads**, on a stable or a nightly channel. The **web app** also learns its own version
and tells a user when a newer release or nightly exists; inside the desktop app it defers
to the native updater.

Left out: code signing and notarization (decision 5: unsigned for now, so macOS checks for updates but does not install them in place), Intel Macs (decision 8: arm64 only), store distribution (Mac App Store,
Microsoft Store, Snap, Flatpak), deb/rpm packages, auto-update for a `pip`/`uv` wheel
install (the web app only tells that user what to run), and payload trimming beyond
measuring it (decision 14).

## Why this is not trivial

- **The backend is a large native Python payload.** The released wheel is pure Python and
  1.3 MB, but installing the 2026-10-18 nightly gives **842 MB of site-packages across 86
  distributions, with 365 native `.so`/`.dylib` files** (measured, macOS arm64). The
  largest are polars' runtime 161 MB (from linopy), pyarrow 123 MB, pyogrio 76 MB,
  scipy 71 MB and duckdb 44 MB. An installed app is likely about 1.1–1.3 GB, and each
  installer about 300–450 MB compressed (estimate). Dependencies are at
  `backend/release/pyproject.toml:15-36`.
- **macOS will not auto-update an unsigned app.** electron-updater's `MacUpdater` updates
  from a **zip, never the dmg**; it throws `ERR_UPDATER_ZIP_FILE_NOT_FOUND` without one
  (https://www.electron.build/docs/features/auto-update). Notarization needs every nested
  Mach-O signed with hardened runtime, which here means 365 Python extension files.
- **The repo is private.** GitHub release asset URLs answer 404 to an unauthenticated
  client (`docs/specs/2026-09-28-install-and-deploy-design.md:251-266`), and
  `PrivateGitHubProvider` would ship an extractable token in every copy
  (https://www.electron.build/docs/publish). #458 is still deciding where releases live.
- **Nightly versions sort between two releases.** A nightly is tagged
  `vX.Y.(Z+1)-nightly.YYYYMMDD` from the newest release `vX.Y.Z`
  (`backend/ci_scripts/nightly_release.py:70-72`), so in semver it is newer than `vX.Y.Z`
  and older than `vX.Y.(Z+1)`. A channel-aware updater would offer a stable user the
  nightly as an upgrade, and would offer a nightly user the next stable only once it ships.
- **Before this epic, nothing knew its version at runtime.** `tz_ps_composer.__version__ = "0.1.0"` was
  hard-coded (`backend/src/tz_ps_composer/__init__.py:59`), as was FastAPI's
  (`backend/libs/tz_ps_http/src/tz_ps_http/app.py:645`), the frontend had no version, and
  telemetry looked up a distribution the wheel does not have
  (`backend/src/tz_ps_composer/telemetry.py:340`, `tz-ps-composer-backend`).
- **The backend is not yet embeddable.**
  - `--port 0` is refused (`backend/libs/tz_ps_http/src/tz_ps_http/config.py:8-19`,
    `ge=1`), and `serve` prints its URL before it has bound
    (`backend/libs/tz_ps_app/src/tz_ps_app/__main__.py:110`).
  - A second `serve` on the same root starts without complaint (checked), although
    `<root>/state/` holds a SQLite job store and DBOS checkpoints that assume one writer.
  - Start-up recovers DBOS work before serving (`tz_ps_http/app.py:588-613`): 17.5 s to
    the first answer on a cold root, 2.6 s warm (macOS, measured).
- **An update can strand a running solve.** DBOS recovers a workflow only while
  `APPLICATION_VERSION` matches
  (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/runtime.py:47`,
  `sweep.py:76-87`), so installing an update mid-solve can fail it.
- **Git.** The default GIT warehouse needs a `git` binary; without one the warehouse falls
  back to NON_VERSIONED and history is lost (`backend/src/tz_ps_composer/dependencies.py:356-371`).
  On a Mac without the Command Line Tools, `/usr/bin/git` is a stub that prompts to install
  them, and `_git.py:328` probes it with `git --exec-path`.

## Decisions

### 1. Which packager and updater? — **Decided**

- **Option A: electron-builder + electron-updater.** Builds NSIS, dmg (+ zip) and AppImage;
  electron-updater does blockmap **differential downloads on NSIS and AppImage by default**
  and on the mac zip (`NsisUpdater.ts`, `AppImageUpdater.ts`, `MacUpdater.ts` in
  electron-builder's `packages/electron-updater`); supports channels and generic, S3 and
  GitHub feeds. Current: electron-builder 26.15.3, electron-updater 6.8.9.
- **Option B: Electron Forge + `update-electron-app`.** Forge has **no NSIS and no AppImage
  maker** (https://www.electronforge.io/llms.txt); update.electronjs.org needs a **public**
  repo and covers macOS and Windows only.
- **Option C: Forge to build, electron-updater bolted on.** Not a supported pairing, and it
  still lacks NSIS and AppImage.

**Recommendation:** A. It is the only toolchain that produces all three formats and gives
deltas on all three.

**Decided:** electron-builder + electron-updater. By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430).

### 2. How does the backend run inside the app? — **Decided**

- **Option A: python-build-standalone with the locked environment installed at build
  time**, shipped in `extraResources` and started as a child process. Offline, reproducible
  from `uv.lock`, a plain file tree to sign and debug. Precedent: Datasette Desktop
  (https://til.simonwillison.net/electron/python-inside-electron).
- **Option B: a PyInstaller one-folder build.** Similar size; one-file mode would extract
  on every launch (https://pyinstaller.org/en/stable/operating-mode.html) and draws
  antivirus false positives; a frozen tree is harder to debug.
- **Option C: ship `uv` and build the environment on first run.** Small installer, but the
  first launch needs the network and PyPI, and an update can break on a resolver change.

Every option needs native build runners per OS and architecture, since the wheels cannot be
cross-built.

**Recommendation:** A. It is offline, reproducible from the lock file, and the easiest tree
to sign.

**Decided:** python-build-standalone with the locked environment installed at build time, run as a child process. By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430).

### 3. Is Calliope in the desktop app? — **Decided**

- **Option A: out**, matching the wheel, which excludes the three Calliope packages
  (`backend/ci_scripts/generate_release_manifest.py:33-37`).
- **Option B: in, as a desktop-only extra.** Adds `calliope==0.7.0`
  (`backend/libs/tz_ps_solver_calliope/pyproject.toml:15`) and its dependencies (size not
  measured), and the desktop's payload diverges from the wheel's.

**Recommendation:** A, until the wheel's Calliope decision changes, so there is one payload
definition.

**Decided:** in, desktop only. The desktop payload is built from the workspace lock with the three Calliope packages; the wheel keeps them out. By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430).

### 4. Is git bundled? — **Decided (changed)**

- **Option A: bundle dugite-native** (GitHub Desktop's portable git, GPL-2.0), about
  30–45 MB per OS (https://github.com/desktop/dugite-native/releases/latest), and point the
  warehouse at it. Keeps version history everywhere and avoids the macOS
  Command Line Tools prompt. Needs the GPL notices and a legal check on redistribution.
- **Option B: no git**; desktop users run NON_VERSIONED. No history, which
  `/api/capabilities` reports (`dependencies.py:374-382`); the Mac prompt risk remains
  unless the probe is skipped.
- **Option C: bundle on Windows and macOS, use the system git on Linux.**

**Recommendation:** A. Version history is a headline feature, and A also removes the macOS
prompt.

**Decided:** use the system git if it is installed, and bundle none. By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6277383201). This changes the earlier decision, to bundle dugite-native with its GPL notices (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430): dugite-native measured 155 MB per install, not 30–45 MB, because it carries Git Credential Manager and git-lfs, and bundling it leaves the GPL source offer open.

- With a git that runs, the warehouse keeps history (GIT). Without one it falls back to
  NON_VERSIONED, and `/api/capabilities` reports `network_history` unavailable with reason
  `git-not-installed`, which the UI shows.
- macOS: the backend trusts `/usr/bin/git` only when the Command Line Tools are
  installed, so the stub's install prompt never appears (#969). An app opened from Finder
  inherits launchd's PATH, so the desktop app reads the login shell's PATH at start-up and
  gives it to the backend, and Homebrew's git is found.
- Windows needs Git for Windows; Linux almost always has git.
- `storage.git_path` stays an optional setting for a user who wants to name a git.

### 5. Who signs each platform, and who holds the certificates? — **Decided**

- **macOS — A: TransitionZero's Apple Developer ID**, notarized with `notarytool` in CI
  ($99 a year, organisation enrolment). **B: unsigned**, which means **no auto-update on
  macOS at all** and a Gatekeeper warning.
- **Windows — A: Azure Artifact Signing** (formerly Trusted Signing; organisation
  validation of 1–20 business days, about $10 a month, unverified;
  https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart), wired in through
  `win.azureSignOptions`. **B: an OV certificate on a cloud HSM.** **C: unsigned**:
  SmartScreen warnings, and electron-updater skips verifying the update, which v28 will
  refuse (`NsisUpdater.ts`, `publisherName`).
- **Linux:** no signing.

**Recommendation:** Developer ID and Artifact Signing, owned by TZ's operations team, with
the secrets in a protected GitHub environment. Auto-update makes both mandatory.

**Decided:** unsigned for now on every platform, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273079233). macOS builds are ad-hoc signed only; the macOS app checks the feed and offers the new dmg rather than installing in place. Windows updates install in place without publisher verification, so electron-updater is pinned to 6.x. Gatekeeper and SmartScreen warn on first open. Signing is a follow-up epic.

### 6. Where is the update feed hosted, and how is it reached? — **Decided**

Ties to #458 ("where to host the current release"), whose working ruling is that nothing
is public. A differential download needs a host that answers HTTP Range requests
(`DifferentialDownloader.ts`).

- **Option A: the GitHub provider on this private repo.** Needs a token in every copy of
  the app, which is extractable, rate-limited and grants read access to the repo.
- **Option B: a separate public, releases-only repo** holding only the desktop artifacts.
  Free and simple, but the binaries become public, against #458.
- **Option C: the generic provider on a cloud bucket** in the #458 project: public-read, or
  behind a signed-URL or IAP proxy (cost and Range behaviour not yet verified).
- **Option D: no auto-update** until #458 settles; users download installers by hand.

**Recommendation:** C, or B if public binaries are acceptable. Settle it together with
#458.

**Decided:** GitHub Releases on this repo, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273133693). While the repo is private, both checks go through the user's own `gh` login: the backend runs `gh api …/releases` when `gh` is on PATH and logged in, and the desktop app reads a token with `gh auth token` at run time for electron-updater's private GitHub provider. No token is shipped. Once the repo is public, plain unauthenticated requests and the standard GitHub provider; `gh` stays first when present. With no `gh` (or not logged in) while private, the check finds nothing, shows nothing and logs once. Whether differential (Range) downloads work through the private provider is verified in sub-issue 7; a full download is the fallback.

### 7. What are the stable and nightly channels, and how does a user switch? — **Decided**

electron-updater takes the channel from the tag's pre-release identifier (`-nightly.D` →
`nightly.yml`), and setting `channel` turns on `allowDowngrade` (`GitHubProvider.ts`,
`AppUpdater.ts`).

- **Versioning — A: nightlies build as `X.Y.(Z+1)-nightly.YYYYMMDD`**, so a nightly sorts
  above the release it follows. Changes `nightly_release.py:69` and the wheel's local
  version (`X.Y.Z+nightly.D` today). No stable release exists yet, so this costs nothing
  now. **B: keep the scheme**, and have the desktop map its own version from build
  metadata.
- **Switching — i: one app with a Settings toggle** that sets `autoUpdater.channel` and
  `allowPrerelease`. **ii: a separate nightly app** with its own app id, installed side by
  side.

**Recommendation:** A with i: one app, and versions that order correctly.

**Decided:** nightlies build as `X.Y.(Z+1)-nightly.YYYYMMDD` (A), and one app switches channel (i): Help → Update Channel in the desktop app, kept in `preferences.json` under Electron's `userData`, and `window.desktop.updates.setChannel`. The web app has no toggle of its own. By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430).

### 8. Which macOS artifacts? — **Decided**

- **Option A: separate arm64 and x64 dmg + zip**, listed in one `latest-mac.yml`
  (`MacUpdater.ts` prefers arm64 on Apple silicon).
- **Option B: a universal build.** Doubles an already ~1 GB payload.
- **Option C: arm64 only.** Halves the macOS build cost, and drops Intel Macs.

Also to confirm: netCDF4's macOS wheels are tagged `macosx_15_0`, which may set a
macOS 15 minimum.

**Recommendation:** A if Intel Macs are a target, else C. That is the owner's call on the
audience.

**Decided:** arm64 only (C). Intel Macs use the wheel install. By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430).

### 9. Which Windows installer type? — **Decided**

- **Option A: per-user one-click NSIS.** No UAC prompt, and install-on-next-launch works
  (`NsisUpdater.ts`).
- **Option B: per-machine NSIS.** Every update runs through `elevate.exe`, a UAC prompt.
- **Option C: an assisted installer** offering both.

**Recommendation:** A, for silent updates.

**Decided:** per-user one-click NSIS (A). By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430).

### 10. How does the web app check for updates, and what does it tell a non-desktop user? — **Decided**

The version has to be stamped once at build time first (before this epic it was hard-coded).

- **Option A: a backend endpoint**, e.g. `GET /api/version` answering the running version
  and channel and, optionally, the newest one on the feed (checked server-side), shown by a
  frontend banner. A wheel user sees "Version X is available" with the command to upgrade;
  inside the desktop app a preload `contextBridge` (`window.desktop.updates`) is present,
  and the web app shows the native updater's state instead of its own banner.
- **Option B: the browser calls GitHub directly.** Cannot work here: the repo is private,
  and unauthenticated calls are limited to 60 an hour per IP
  (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).
- **Option C: no web-app check;** the desktop app only.

**Recommendation:** A with the bridge: one source of truth, and the backend can reach
whichever feed decision 6 picks.

**Decided:** a backend `GET /api/version` and a banner, deferring to `window.desktop.updates` inside the desktop app (A). A wheel user sees the new version, the release notes link and the upgrade command. By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430).

### 11. Where does desktop data live? — **Decided**

- **Option A: share `~/tz-ps-composer`** with a `serve` install, the current default
  (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/config.py:26`). Users see one
  dataset whichever way they start Composer.
- **Option B: pass `--root` to the OS's per-app data directory** (Electron's `userData`).
  Isolated, but a user who also runs `serve` has two datasets.
- **Option C: share by default, with a setting to open another root.**

Either way the backend needs a single-writer lock on the root (sub-issue 2), since two
processes on one `state/` start today without complaint.

**Recommendation:** A, with the root lock.

**Decided:** share `~/tz-ps-composer` (A), with the single-writer lock. By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430).

### 12. How is the backend process managed? — **Decided**

- **Port — A: the backend accepts `--port 0`** and reports the bound URL once it is
  listening (e.g. one JSON line on stdout). **B: Electron picks a free port** and passes
  it in, which races with anything else binding it.
- **Single instance:** Electron's `app.requestSingleInstanceLock()`, plus the backend's
  root lock.
- **Shutdown:** a graceful stop on quit with a timeout, then a kill. SIGTERM shuts down
  cleanly (checked); Windows has no SIGTERM, so it needs a control endpoint or a stdin
  close.
- **Crash:** restart with backoff, and offer to open `<root>/logs`.
- **Update during a solve:** defer install-on-quit while a run is in progress, since DBOS
  recovers only the same `APPLICATION_VERSION`.

**Recommendation:** port option A, both locks, a stop endpoint for Windows, and the update
deferred while runs are in progress.

**Decided:** `serve --port 0` reporting the bound URL once listening (A); Electron's single-instance lock plus the root lock; a stop endpoint for Windows; restart with backoff; an update downloaded during a run installs on the next quit with no run in progress. By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430).

### 13. Where does the desktop code live, and how is it built in CI? — **Decided**

- **Option A: a new `desktop/` subproject** with its own `CLAUDE.md`, `Makefile` and pnpm
  project, and a `desktop.yml` workflow path-filtered on `desktop/**` (the repo's rule,
  `CLAUDE.md:22-25,36-47`). Built on a matrix of native runners (macOS arm64, macOS x64 if
  kept, Windows, Ubuntu 22.04 for glibc reach), called from `release.yml` and
  `nightly-release.yml` after `build-wheel`.
- **Option B: inside `frontend/`.** Mixes a Node app shell into the SPA's project and its
  boundary rules.

macOS runner minutes cost ten times Linux (`.github/workflows/backend.yml:70-72`), so a
nightly macOS desktop build is a cost choice: every night, or only for releases.

**Recommendation:** A, building the desktop for every release and for nightlies on Windows
and Linux; macOS nightlies on a weekly schedule unless the owner wants nightly.

**Decided:** a new `desktop/` subproject with `desktop.yml` (A). Releases build all three platforms; nightlies build Windows and Linux every night and macOS arm64 weekly. By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430).

### 14. Is the Python payload trimmed? — **Decided**

Candidates: polars' runtime (161 MB), the geopandas and plotting stack PyPSA pulls in
(matplotlib, plotly, pydeck, seaborn), psycopg-binary.

- **Option A: accept the size** for the first version and record it.
- **Option B: exclude unused packages** from the frozen environment. Fragile: a lazy import
  breaks at run time.
- **Option C: upstream or optional-dependency work** to stop pulling them in.

**Recommendation:** A, measuring installer and delta sizes in sub-issue 5.

**Decided:** accept the size for the first version (A), and record installer, installed and delta sizes per OS. By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430).

## Changes by package

- `backend/src/tz_ps_composer`, `backend/libs/tz_ps_http`: the version stamped at build
  time and served at `GET /api/version`, with the newest release on the channel looked up
  through `gh api` or plain REST; telemetry reads the released distribution's version.
- `backend/libs/tz_ps_app`, `backend/libs/tz_ps_http`: `--port 0`, the bound URL reported
  once listening, a stop endpoint (or stdin close) for a supervising process.
- `backend/libs/tz_ps_datawarehouse` / composition root: a single-writer lock on the
  storage root, and an optional explicit git path.
- `backend/ci_scripts/nightly_release.py`: nightly versions as `X.Y.(Z+1)-nightly.D` (if
  decision 7A).
- `contracts/openapi/core-api.yaml`: `/version`.
- `frontend/`: an update banner reading `/api/version`, deferring to `window.desktop`.
- `desktop/` (new): Electron main and preload, the backend supervisor, the updater,
  electron-builder config, `CLAUDE.md`, `Makefile`.
- `.github/workflows/`: `desktop.yml`, plus calls from `release.yml` and
  `nightly-release.yml`. No signing secrets (decision 5).
- `docs/specs/2026-10-19-desktop-app-design.md`, root and `desktop/` READMEs.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The running version and channel are served | BDD scenario on `GET /api/version` against an app built with a stamped version |
| A nightly sorts above the release it follows | test of `nightly_release.py`'s version computation through its CLI entry |
| The backend binds a free port and reports it only once listening | test that runs `tz-ps-composer serve --port 0` as a process and reads the reported URL, then requests it |
| A second process on the same root is refused | test that starts two `serve` processes on one root and asserts the second exits with the lock error |
| The web app shows an available update, and defers inside the desktop app | frontend tests with MSW for `/api/version`, with and without a stubbed `window.desktop` |
| The desktop app starts the backend, shows the UI and stops cleanly | Playwright `_electron` smoke test per OS in `desktop.yml` |
| An installed build updates itself on Windows and Linux, using a delta where one exists | CI job installing version N, publishing N+1 to a test feed, asserting the app reports and installs it; delta bytes recorded |
| An unsigned macOS app runs and offers an update | macOS CI job: the ad-hoc-signed app launches (`codesign --verify` ad-hoc), and with N+1 on a test feed it reports the update and the download link |

## Sub-issues

1. #948 — Stamp the version and serve it
2. #949 — Make the backend embeddable
3. #950 — Show available updates in the web app
4. #951 — Scaffold the desktop app
5. #952 — Build the embedded Python payload
6. #953 — Publish desktop builds with releases and nightlies
7. #954 — Update the desktop app in place
8. #955 — Document installing and updating
