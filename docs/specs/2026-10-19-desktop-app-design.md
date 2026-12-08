# Desktop app design

## Goal and scope

Composer as a desktop app: an Electron shell that starts the Composer backend locally and
shows the web app, shipped as a **Windows installer**, a **macOS dmg** and a **Linux
AppImage**. It keeps itself up to date with the **standard Electron auto-update pattern**
(check, download in the background, install on quit), using **delta (differential)
downloads**, on a stable or a nightly channel. The **web app** also learns its own version
and tells a user when a newer release or nightly exists; inside the desktop app it defers
to the native updater.

Left out: code signing and notarization (decision 5: unsigned at first; a release from `main` is now signed, and a signed Mac installs updates in place), Intel Macs (decision 8: arm64 only), store distribution (Mac App Store,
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
- **The backend was not embeddable.**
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

**As built:** electron-builder 26.15.3 and electron-updater 6.8.10, the newest 6.x, pinned exactly, with Dependabot ignoring electron-updater's majors (decision 5). electron-builder takes no channel from the version for the GitHub provider, so `publish.channel: ${channel}` names the update metadata.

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

**As built:** python-build-standalone `20261003` (CPython 3.13.16, `install_only`), pinned by version and SHA-256 in `desktop/scripts/payload.ts`. The payload installs `uv export --locked` of `tz-ps-app` with `--require-hashes`, then the stamped release wheel with `--no-deps`, so `get_release()` reports the stamped version. Until decision 3 was revised, it also installed the Calliope members' wheels, whose `tz-ps-*` requirements `uv pip check` flagged because the folded wheel provides them under one distribution name. The app starts `python -I -B -m tz_ps_app serve` from `extraResources`, never a launcher script, so that stdin close and a kill reach the real process.

### 3. Is Calliope in the desktop app? — **Decided (changed)**

- **Option A: out**, matching the wheel, which excludes the three Calliope packages
  (`backend/ci_scripts/generate_release_manifest.py:33-37`).
- **Option B: in, as a desktop-only extra.** Adds `calliope==0.7.0`
  (`backend/libs/tz_ps_solver_calliope/pyproject.toml:15`) and its dependencies (size not
  measured), and the desktop's payload diverges from the wheel's.

**Recommendation:** A, until the wheel's Calliope decision changes, so there is one payload
definition.

**Decided:** in, desktop only. The desktop payload is built from the workspace lock with the three Calliope packages; the wheel keeps them out. By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430).

**As built:** the three Calliope packages and what only they pull in (pyomo, the ipykernel stack, jsonschema) are 73.8 MB of the payload (macOS arm64). A Calliope network solves in the packaged app's tests.

**Revised by @jdunkerley (2026-10-26): out, matching the wheel.** The payload installs the
lock export of `tz-ps-app` without the `calliope` extra, then the stamped wheel, so it
holds what the wheel holds.

**As built (revised):** the payload carries no Calliope package, which saves the 73.8 MB
measured above (macOS arm64). The packaged app's tests check that it offers PyPSA as its
only framework. A Calliope network already in a user's store still opens, on the generic
framework, because a load is lenient.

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

**As built:** the app carries no git. `storage.git_path` names a git explicitly and is passed through from `~/tz-ps-composer/config.json`. The backend trusts macOS's `/usr/bin/git` only when `xcode-select -p` finds the Command Line Tools, so the stub's install prompt never appears. The app reads the login shell's PATH on macOS (`$SHELL -ilc`, 15 s limit, falling back to the inherited PATH plus `/opt/homebrew/bin` and `/usr/local/bin`) rather than adding `fix-path`, which would be the app's first runtime dependency. A login shell takes seconds on every start, so the PATH it gives is kept in `userData/login-path.json` for each app version, and read again on a new version or when the kept PATH has no git, which picks up a git installed later at the next start. The fallback PATH is never kept. Without git the warehouse is NON_VERSIONED and `/api/capabilities` gives `network_history` the reason `git-not-installed`.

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

**As built:** Windows is a per-user one-click NSIS installer. A release from `main` signs it through Artifact Signing, in `desktop.yml`'s `sign-windows`, and its `app-update.yml` names `TransitionZero` as the publisher, so a signed install refuses an update another publisher signed. Every other Windows build is unsigned. A release from `main` signs macOS with a Developer ID and notarizes it (#2440); every other macOS build is signed ad hoc with `identity: "-"` and `hardenedRuntime: false`. With `identity: null` the bundle fails `codesign --verify` and Gatekeeper calls a downloaded copy damaged instead of unverified, and the hardened runtime's library validation refuses ad-hoc-signed frameworks. `desktop.yml` runs `codesign --verify --deep --strict`. The user opens an ad-hoc copy past Gatekeeper with System Settings → Privacy & Security → Open Anyway, or `xattr -dr com.apple.quarantine`; on Windows, with SmartScreen's More info → Run anyway. A release also carries a macOS zip and its blockmap, the format electron-updater's `MacUpdater` installs, and `latest-mac.yml` names the zip first. Only a signing build stamps `signed: true` into the packaged `package.json`, which `src/signed-build.ts` reads, so an ad-hoc build reads as unsigned. A signed Mac app updates in place through `MacUpdater` (#3044), which hands the zip to Squirrel.Mac only at install, so a refusal shows then and the app offers the release page and the log, and records a version whose code signature Squirrel.Mac rejected (`SQRLCodeSignatureErrorDomain` -1; not a timeout, a cancelled administrator prompt or another failure, which are retried) so it does not try it again. The quit moves every page to a status page and then counts the runs, before the backend stops, so a page still saving, or a run queued before Restart to Install, calls the quit off instead of stranding a stopped backend, and reopens the window if the last one was closed meanwhile. Once the install starts, any quit goes through and ends that attempt, which the next quit retries (decision 11 of #2452); after 5 minutes the app stops waiting and shows screen C saying the update did not install in time; the next quit tries again only if it did not complete, as Squirrel.Mac can still finish and quit or relaunch the app (decision 11). After a failure on **Restart to Install**, the app relaunches the version it was running (decision 13). A copy that cannot be replaced where it is never installs. An ad-hoc copy keeps the download flow: it offers the page of the newest dmg on its channel, once per version, saying a signed release installs later versions itself. Run from its disk image or a translocated copy (a read-only volume, `EROFS`, or a path under `AppTranslocation`), a signed app offers to move itself to Applications when a check finds an update, and never tries to install there; a folder the user cannot write to (`EACCES`) is not offered the move, and Squirrel.Mac asks for an administrator's authorisation at install, whose cancellation is retried; the move quits without installing.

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

**Decided, until #2452 replaced it below:** GitHub Releases on this repo, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273133693). While the repo is private, both checks go through the user's own `gh` login: the backend runs `gh api …/releases` when `gh` is on PATH and logged in, and the desktop app reads a token with `gh auth token` at run time for electron-updater's private GitHub provider. No token is shipped. Once the repo is public, plain unauthenticated requests and the standard GitHub provider; `gh` stays first when present. With no `gh` (or not logged in) while private, the check finds nothing, shows nothing and logs once. Whether differential (Range) downloads work through the private provider is verified in sub-issue 7; a full download is the fallback.

**As built:** each check ran `gh auth token` (on macOS with the login shell's PATH) and gave the token to electron-updater as `token`, which selected its private GitHub provider. The private provider read only `latest*.yml` from a release, so each nightly also carries copies of its `nightly*.yml` under the `latest*.yml` names (option (a) of the open item recorded in #974), which an app from before #2452 still reads; a stable user never reads them, as GitHub's `/releases/latest` skips pre-releases. And the private provider downloaded the whole installer, not a delta: its blockmap URL and its Range request both fail on the API's asset endpoint. Measured on a Linux arm64 AppImage built without the payload: 386,253 B of 127,070,235 B (0.3 %) through the public feed, 100 % through the private one.

**Corrected by #2452:** the repository is public, and neither check runs `gh`. The backend reads GitHub's REST API without a token, and the desktop app uses the public provider wherever it installs in place (Windows, an AppImage and a signed Mac app), which downloads from `…/releases/download/<tag>/<name>`. On Windows the updater finds the old release's blockmap by swapping the version in that path (an AppImage reads its own, embedded one), and GitHub's download storage answers a single `Range` with `206` (two ranges in one request answer `501`, and the provider asks for one a request), so Windows and Linux take a delta. A check that fails leaves the app running, and the Help menu links to the Releases page. A Mac build that is not signed has no updater and reads the releases itself, also without a token.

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

**Decided:** nightlies build as `X.Y.(Z+1)-nightly.YYYYMMDD` (A), and a Settings toggle switches channel in one app (i). By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430).

**As built:** the channel is chosen in **Help → Update Channel → Stable / Nightly**, not in a Settings page, and kept in `preferences.json` under Electron's `userData`. Until one is chosen it is the running version's, so a nightly build is on Nightly. Nightly sets electron-updater's `channel` to `nightly` and allows pre-releases. Stable sets `latest` and allows the downgrade only when the running version is a nightly. The wheel's version for a nightly is `X.Y.(Z+1).devYYYYMMDD` and the tag and app version are `X.Y.(Z+1)-nightly.YYYYMMDD`; both sort after `X.Y.Z` and before `X.Y.(Z+1)`.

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

**As built:** the dmg and the updater's zip are arm64 only. A signed app installs the zip in place (decision 5). The macOS minimum is 14.0, set as `LSMinimumSystemVersion` from the payload's own binaries: numpy, scipy, netCDF4 and pyproj are built for 14.0, and only debugpy's vendored `attach.dylib` says 15.0, which loads only when a debugger attaches. The netCDF4 question above is settled: 14.0, not 15.

### 9. Which Windows installer type? — **Decided**

- **Option A: per-user one-click NSIS.** No UAC prompt, and install-on-next-launch works
  (`NsisUpdater.ts`).
- **Option B: per-machine NSIS.** Every update runs through `elevate.exe`, a UAC prompt.
- **Option C: an assisted installer** offering both.

**Recommendation:** A, for silent updates.

**Decided:** per-user one-click NSIS (A). By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430).

**As built:** as decided. Because the installer is per user, an update installs with no elevation prompt.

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

**As built:** `GET /api/version` answers `{version, channel, newer_release}`. The backend looks the release up with one unauthenticated REST request (with `gh api` first, before #2452). It keeps the answer for an hour, or five minutes after a failure. A `dev` build is never offered an update. The banner is hidden whenever `window.desktop` exists. The lookup runs on a background thread, so `GET /api/version` never waits for GitHub: the first answer after a start has no `newer_release`, and later ones carry the cached result. A user or launcher can switch the check off with `updates.check_releases: false` or `TZ_PS_COMPOSER_CHECK_RELEASES`, which wins over the document; with it off no request leaves the machine.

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

**As built:** the lock is an OS lock (`flock`, `msvcrt.locking`) on `<root>/state/composer.lock`, taken by `serve` and by the HTTP lifespan. A second `serve` exits with code 4. `seed` and notebooks do not take it.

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

**As built:** three parts of the decision changed. The backend still picks the port on the first launch, but **the app remembers it** (`userData/backend.json`) and asks for the same one on every later launch and crash restart, because browser storage is per origin and a new port each time lost the web app's drafts and settings; a remembered port that is taken (uvicorn's bind error, exit 3) is retried once on port 0. The port travels in `http_server.port` of `TZ_PS_COMPOSER_CONFIG`, or as `--port` when no config document can be read; a document the variable names but the app cannot read gets no flags, so the backend reports the file. There is **no stop endpoint**: `serve --stop-on-stdin-close` shuts down gracefully when its standard input closes, which needs no HTTP surface, works on Windows and stops a backend whose supervisor has died. The supervisor stops it by closing stdin, then kills it after 15 s. Ready is the stdout line `{"event": "listening", "url": …}`, printed once uvicorn is listening. A crashed backend restarts after 1, 2, 4, 8 and 16 s, reset after 60 s up, then the app gives up; exit code 4 is reported as a held root, and exit code 2 as a refused configuration with the backend's reason, and neither is restarted. The update deferral reads `GET /api/runs` (every page) for a `queued` or `running` run when the app quits; a backend that is not up counts as no run in progress. A backend that is up but whose run check fails (a timeout or an error answer) is not taken for one with no run (decision 12 of #2452): a quit installs nothing, on every platform, and **Restart to Install** asks, with **Install anyway** and **Cancel**. Move to Applications does nothing until a check succeeds; for it too, a backend that is not up counts as no run. While settings are being applied, the old backend may still be stopping, so its runs count as unknown. The ready timeout is 180 s. Help → Open Logs opens `<root>/logs` at any time, not only from the crash dialog.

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

**As built:** `desktop.yml` is also a reusable workflow (`workflow_call` with `version`, `wheel_version` and `macos`). `release.yml` builds all three OSes. `nightly-release.yml` builds Windows and Linux every night, and macOS on any night the self-hosted Mac is online as the nightly starts: macOS moved to that Mac, where a build costs no runner minutes, and @jdunkerley chose to build it every night it can (2026-10-24). On a push or pull request, the Windows and Linux jobs also build the next patch's nightly and run the `update` Playwright project, which installs N and updates it to N+1 from a stand-in GitHub; a release or nightly does not run it. The installers, blockmaps and update metadata are attached to the GitHub Release; `release.yml` and `nightly-release.yml` run `gh release create` only after every desktop build has passed.

### 14. Is the Python payload trimmed? — **Decided**

Candidates: polars' runtime (161 MB), the geopandas and plotting stack PyPSA pulls in
(matplotlib, plotly, pydeck, seaborn), psycopg-binary.

- **Option A: accept the size** for the first version and record it.
- **Option B: exclude unused packages** from the frozen environment. Fragile: a lazy import
  breaks at run time.
- **Option C: upstream or optional-dependency work** to stop pulling them in.

**Recommendation:** A, measuring installer and delta sizes in sub-issue 5.

**Decided:** accept the size for the first version (A), and record installer, installed and delta sizes per OS. By @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/947#issuecomment-6273251430).

**As built:** the size was accepted. Measured on macOS arm64: dmg 504.6 MB, above the 300–450 MB estimate, installed app 1.64 GiB, payload Python 1,289 MB. The dmg was 566.5 MB with the bundled git that decision 4 removed. A one-line change between two builds gave a 13.1 MB delta of that dmg (2.3 %), for information only, measured before the Mac updated in place. Windows and Linux installer, installed and payload sizes are written to each `desktop.yml` job's summary. The first start of a freshly built Python tree takes about 12 s on macOS; later starts take about 7 s, of which about 4 s on that machine is the login shell.

## Changes by package

- `backend/src/tz_ps_composer`, `backend/libs/tz_ps_http`: the version stamped at build
  time and served at `GET /api/version`, with the newest release on the channel looked up
  through GitHub's REST API; telemetry reads the released distribution's version.
- `backend/libs/tz_ps_app`, `backend/libs/tz_ps_http`: `--port 0`, the bound URL reported
  once listening, `serve --stop-on-stdin-close` for a supervising process (decision 12).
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
