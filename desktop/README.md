# Conductor desktop app

An Electron app that runs the Conductor backend on your machine and shows the web app in a
window. The installers carry their own Python and Conductor, with PyPSA; like the wheel,
they leave Calliope out. This file says how to install and update it, and how to build it. For how the code is organised,
read [`CLAUDE.md`](CLAUDE.md); the design is
[`docs/specs/2026-10-19-desktop-app-design.md`](../docs/specs/2026-10-19-desktop-app-design.md).

## Using the app

### Installing

Conductor also ships as a desktop app that carries its own Python, so it needs no `uv` or
Python install. It runs the same backend and shows the same web app in a window, on the same
data under `~/tz-ps-conductor`. Each release carries an installer for each OS: a Windows
`.exe`, a macOS `.dmg` for Apple silicon, and a Linux `.AppImage`. A release from `main`
signs the Windows installer, and signs the macOS app with a Developer ID and notarizes it.
A build from any other branch, or from a pull request, is unsigned, and Windows and macOS
warn on its first open (see the steps for each OS below).

Download one from the [Releases page](https://github.com/transition-zero/tz-ps-conductor/releases).

- **Windows.** Run the `.exe`. It installs for your user only, with no administrator
  prompt. SmartScreen shows "Windows protected your PC": select **More info**, then **Run
  anyway**.
- **macOS** (14 or later, Apple silicon only). Open the `.dmg` and drag the app to
  Applications. macOS refuses the first open of an unsigned copy. Open it once, then go to
  **System Settings → Privacy & Security**, scroll to the message about "Conductor",
  select **Open Anyway** and confirm. Or clear the quarantine mark from a terminal and
  open the app as usual:

  ```bash
  xattr -dr com.apple.quarantine "/Applications/Conductor.app"
  ```

- **Linux.** Make the file executable and run it: `chmod +x tz-ps-conductor-*.AppImage`,
  then `./tz-ps-conductor-X.Y.Z-linux-x86_64.AppImage`. An AppImage needs FUSE 2; if it will
  not start, install your distribution's `libfuse2` package.

### Data, config and logs

- The data is `~/tz-ps-conductor`, the same folder `tz-ps-conductor serve` uses. Only one of
  the two can use it at a time. If the other is running, the app shows "Conductor is already
  running" and quits; the backend's exit code for this is 4.
- The app reads `~/tz-ps-conductor/config.json`, or the document that `TZ_PS_CONDUCTOR_CONFIG`
  names, as `serve` does. It overrides the port with the one it remembers in
  `userData/backend.json`, or lets the OS pick a free one when it has none or that one is
  taken, and, if `TZ_PS_CONDUCTOR_DESKTOP_ROOT` is set, the storage root. A `storage.root_path` there moves
  the data and the logs.
- Logs are in `<root>/logs`, normally `~/tz-ps-conductor/logs/tz-ps-conductor.log`. **Help →
  Open Logs** opens the folder, and the app offers to open it in the dialog it shows when
  the backend stops unexpectedly or fails to start.
- The app writes its own messages (such as why an update did not install, at `ERROR`,
  with Squirrel.Mac's error domain and code), the updater's own warnings, the first line
  of an updater error the app does not report itself, and a one-line summary of a backend
  that failed to start to `desktop.log` in the same folder. Each is one line, stamped in
  local time, without URL queries, and an error carries its first line only. It is
  written whether or not the backend writes its own file. The folder follows a
  `logging.file.path` in the config; while that file, the one the running backend was
  started with, or the config file itself takes `desktop.log` or its `.1`, by name or
  through a link, the app's is `conductor-desktop.log`, and a further name such as
  `conductor-desktop-2.log` if that is taken too. At 1 MiB the file moves to
  `<desktop log file>.1`, replacing the copy there. The cap is best effort: while the
  move is blocked, as a Windows lock can block it, the file keeps growing and the move is
  tried again at each line.
- The app keeps its own small files in Electron's `userData` folder, apart from the Conductor
  data: `preferences.json` (your update channel and product tips choice), `backend.json` (the port) and, on macOS,
  `login-path.json` (see Git). The folder is `tz-ps-conductor`, not the app's name, which
  another app could share: `~/Library/Application Support/tz-ps-conductor` on macOS,
  `%APPDATA%\tz-ps-conductor` on Windows and `~/.config/tz-ps-conductor` on Linux.

### Product tips and surveys

A release build can load [Userpilot](https://userpilot.com) to show tips, checklists and
short surveys. It is on unless you turn off **Share usage data with TransitionZero and
our analytics provider**, on the welcome dialog's Data step or in **Settings →
Diagnostics**. Userpilot receives an id for the install, which kind of page you are on,
which actions you take, such as saving a version or starting a run, with counts, the
framework and the kind of component, and what you do in its tips and surveys; never a
project, network or file name, nor any model data. While it is off, the app blocks every
request to a Userpilot host. A local, pull request or nightly build carries no Userpilot
token, so it never loads Userpilot. A release, a release candidate and a beta carry one.

Userpilot is told each page's route pattern, such as `/projects/$project`, never its
address, which holds project and network names; guides target those patterns. The one
address it sees is the one the SDK records as it starts, so it starts only on a page
whose address has no path parameters and no search text, either of which can hold a name,
and a move to a page with either waits until it has started. If it has not started within
five seconds, the app first blocks Userpilot until it restarts, and the move goes ahead
once that has succeeded. Back or Forward to such a page while it is starting turns
Userpilot off until the app restarts, since the window already shows the address; the
move then goes ahead.

### Git

The app carries no git. It runs the backend with your git, and the warehouse keeps every
version of a network. Without a working git, the backend falls back to one version per
network and reports `network_history` unavailable with the reason `git-not-installed`; the
pages that show history say so.

- **macOS:** `/usr/bin/git` counts only when the Command Line Tools are installed
  (`xcode-select --install`), so the stub's install prompt never appears. An app opened from
  Finder or the Dock gets launchd's short PATH, so the app asks your login shell
  (`$SHELL -ilc`, with a 15-second limit) for its PATH and gives that to the backend. A git
  from Homebrew is found that way. If the shell fails, the app adds `/opt/homebrew/bin` and
  `/usr/local/bin` to the PATH it inherited, and does not keep that PATH.
  The app keeps the login shell's PATH in `login-path.json` in `userData`, once for each
  app version, so a later start does not wait for the shell. It reads the shell again after
  an update, and when the kept PATH has no git. So the first start of a version can take a
  few seconds, up to the limit on a slow shell setup, and a git that you install later is
  found at the next start.
- **Windows:** install [Git for Windows](https://gitforwindows.org).
- **Any OS:** to name a git that is not on the PATH, set `git_path` under
  `storage.warehouse_settings` in `~/tz-ps-conductor/config.json`. At start, the app moves
  an old `storage.git_path` there and saves the file. If the same file sets
  `storage.warehouse_kind` to `GIT` and no git runs, the app cannot start and says why.

### Updates

The Help menu holds **Check for Updates…**, **Update Channel** (**Stable**, **Release
Candidate**, **Beta** and **Nightly**)
and **Releases Page**. The app checks when it starts and every 4 hours, but not when run
from a source checkout. On Windows, in an AppImage and in a signed Mac app, an update
downloads in the background and installs when you quit with no run queued or running. If
the backend is up but cannot say whether a run is in progress, a quit installs nothing and
**Restart to Install** asks whether to install anyway. A backend that is not up counts as
no run, except while settings are being applied: the old backend may still be stopping, so
that counts as not knowing.
**Restart to Install** appears in the Help menu when one is ready. A Linux build that is not
an AppImage cannot update itself.

On macOS, an update installs only when the app is signed as the release is:

- Run from its disk image, or from a quarantined download that macOS runs from a read-only
  copy, the app offers to move itself to Applications when it finds an update, and does
  not try to install there.
- In a folder the user cannot write to, the app tries the install, and macOS asks for an
  administrator's password. Cancelling it shows the failure, and the next quit tries
  again.
- An unsigned copy finds the newest release on its channel that carries an arm64 dmg and
  offers its page. Replace the app by hand once with a signed release, and later versions
  install themselves.
- If macOS refuses an update as it installs, the app offers the release's page and the log
  folder instead. A version whose signature macOS rejected is not installed again, and
  **Check for Updates…** offers its page. Any other failure, such as a cancelled
  administrator prompt, is tried again at the next quit. If it has not installed after 5
  minutes, the app says so and tries again at the next quit, as it does after a quit
  during the install. After any of these on **Restart to Install**, the app opens again
  on the version it was running.
- A copy that cannot be replaced where it is installs nothing, and **Restart to Install**
  does not appear.

The feed is the GitHub Releases of this repository, read without a token. A check that
fails does not stop the app: **Check for Updates…** says so and offers the releases page,
and the log notes it.

The app picks the newest release on its channel from the repository's list of releases
(`src/update-providers.ts`), and electron-updater then reads and downloads that release.
An update normally downloads only the blocks that changed, by single-range requests to
`…/releases/download/<tag>/<name>`. On macOS that needs the zip of the previous update in
the updater's cache, so the first update after installing from the dmg is a full download.

### Channels

The app follows stable releases. To follow a stream of pre-releases too,
choose **Help → Update Channel → Release Candidate**, **Beta** or **Nightly**. Each channel
takes its own pre-releases and the stable releases, never another label's. On choosing a
channel the app offers that channel's newest build, even when it is older than the one you
run. A pre-release build starts on its own channel. The choice is kept by the app, not in
the Conductor config.
A nightly is built for Windows, Linux and macOS each night that `main` has moved and every
test leg it waits on passes. [Releases](../CONTRIBUTING.md#releases) in `CONTRIBUTING.md` lists the legs.

## Building the app

You need Node and pnpm as the [root README](../README.md#prerequisites) says, plus `uv`.
From the repository root, `make install` also installs `desktop/`.

```bash
make bundle  # builds the frontend into the backend
make -C desktop install
make -C desktop start       # build, then run the app against the backend on the PATH
make -C desktop check       # lint, typecheck, node tests, build
make -C desktop smoke       # the app's tests, through Electron, against a real backend
make -C desktop package     # payload, then the installer for this OS, in release/
```

`make start` runs `tz-ps-conductor` from the PATH, or the one that
`TZ_PS_CONDUCTOR_DESKTOP_BACKEND` names, for example `"$PWD/backend/.venv/bin/tz-ps-conductor"`.
The path must be absolute: the backend starts in the storage root, so a relative one does
not resolve.
`TZ_PS_CONDUCTOR_DESKTOP_ROOT` sets the storage root, so a trial run need not touch
`~/tz-ps-conductor`. A run from source does not check for updates. On macOS its menu bar
says "Electron", which macOS reads from Electron's own bundle; a packaged app shows
"Conductor" (`productName` in `package.json`, with the icon in `build/icon.png`).

`make package` first runs `make payload`, which builds the standalone Python in `payload/`
for this OS: it downloads python-build-standalone, installs the locked environment and
wheels, and writes `payload-build/sizes.json`. It needs `uv` and the bundled frontend. The
payload and the installer for each OS are built on that OS, as electron-builder cannot
cross-build. Stamp a version with `make -C desktop payload VERSION=1.2.3` and
`pnpm package -c.extraMetadata.version=1.2.3`; the repository's `package.json` stays
`0.0.0`.

To test a packaged app, set `DESKTOP_APP_EXECUTABLE` to its executable (under
`release/*-unpacked/` or `release/mac-arm64/`) and run `make -C desktop smoke`. To try an
update, build N and N+1 into two folders and set `DESKTOP_UPDATE_FROM` and
`DESKTOP_UPDATE_TO` to them for the `update` project; `.github/workflows/desktop.yml` does
this on Windows and Linux. The app tests never reach GitHub: they set
`TZ_PS_CONDUCTOR_DESKTOP_GITHUB` to a stand-in (`tests/fixtures/fake-github.ts`).

### Environment variables

| Variable | Effect |
| --- | --- |
| `TZ_PS_CONDUCTOR_DESKTOP_BACKEND` | A `tz-ps-conductor` to run in place of the bundled Python. |
| `TZ_PS_CONDUCTOR_DESKTOP_ROOT` | The storage root, in place of `~/tz-ps-conductor`. |
| `TZ_PS_CONDUCTOR_CONFIG` | The backend's config document, read as `serve` reads it. |
| `TZ_PS_CONDUCTOR_DESKTOP_GITHUB` | A stand-in for github.com, for tests; it also turns update checks on in an unpackaged app. |
| `DESKTOP_APP_EXECUTABLE` | A packaged app for `make smoke` to test. |
| `DESKTOP_UPDATE_FROM`, `DESKTOP_UPDATE_TO` | The two release folders for the `update` project. |

The release process, and the files each release carries, are in the
[contributing guide](../CONTRIBUTING.md#releases).
