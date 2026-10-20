# Desktop app

An Electron shell that starts Composer's backend from the Python it carries and shows the web
app. To install it and update it, see [Desktop app](../README.md#desktop-app) in the root
README. The design is [`docs/specs/2026-10-19-desktop-app-design.md`](../docs/specs/2026-10-19-desktop-app-design.md),
and the code's rules are in [`CLAUDE.md`](CLAUDE.md).

## Build it

Each OS builds its own installer; electron-builder cannot cross-build. From this
directory, with `uv`, Node and pnpm installed, and the frontend bundled into the backend
by the root `make bundle`:

```bash
make install
make package     # the installer for this OS, in release/
make start       # or run it unpackaged, against the tz-ps-composer on PATH
```

`make check` lints, typechecks, tests and builds. `make smoke` runs the app against a real
backend.

## Release it

A release and a nightly carry the desktop installers beside the wheel. There is nothing
extra to run: the workflows build, test and attach them.

- **A release.** Run the `Release` workflow from `main` with a `bump`. It builds the wheel,
  then the Windows, macOS and Linux apps through `desktop.yml`, and creates the release
  `vX.Y.Z` with every asset attached.
- **A nightly.** The `Nightly release` workflow runs on a schedule and on dispatch, and
  publishes the pre-release `vX.Y.(Z+1)-nightly.YYYYMMDD` when `main` has moved. It builds
  Windows and Linux every night and macOS on Tuesdays only. A dispatch builds macOS whatever
  the day.
- **A dry run.** Dispatch either workflow with `dry_run` to build and test everything and
  publish nothing. The installers are the run's `desktop-app-*` artifacts, kept 14 days. A
  real release or nightly refuses to run from another branch than `main`; a dry run may.

A release holds, for version `X.Y.Z`:

| Asset | For |
| --- | --- |
| `tz-ps-composer-X.Y.Z-win-x64.exe` and `.exe.blockmap` | Windows |
| `tz-ps-composer-X.Y.Z-mac-arm64.dmg` and `.dmg.blockmap` | macOS |
| `tz-ps-composer-X.Y.Z-linux-x64.AppImage` | Linux; the blockmap is inside it |
| `latest.yml`, `latest-mac.yml`, `latest-linux.yml` | the update metadata electron-updater reads |

A nightly holds the same, with `nightly.yml`, `nightly-mac.yml` and `nightly-linux.yml` as
well as `latest*.yml` copies of them, because the updater's private GitHub provider reads only
the `latest` names. A nightly without macOS has no dmg and no `*-mac.yml`.

The version is stamped at packaging from the tag; `package.json` stays `0.0.0`.

### Check a release

Before telling anyone, from a machine logged in with `gh`:

1. `gh release view vX.Y.Z --repo transition-zero/tz-ps-composer` lists every asset in the
   table above. A nightly is a pre-release.
2. Install one installer as the root README describes, and open it past the unsigned
   warning. The window shows Composer, and **Help**, **Check for Updates…** says it is up
   to date.
3. To try an update, install the previous release or nightly, publish the next, and use
   **Help**, **Check for Updates…**. Windows and Linux download it and offer **Restart to
   Install**; macOS offers the release page.

### If it goes wrong

- **A build fails after the wheel built.** Nothing is released: the release step needs the
  desktop jobs. Fix it and run the workflow again; the same version is computed again.
- **An asset is wrong in a published release.** Delete the release and its tag (`gh release
  delete vX.Y.Z --cleanup-tag`), then release again. Do not edit assets in place:
  installed apps compare the metadata's SHA-512 and size to the installer.
- **Users on a bad version.** Release the next version; a copy on Stable moves to it at its
  next check. A copy on a nightly moves to the newest nightly or release.

## Unsigned builds

Nothing is signed or notarized yet, on any platform (decision 5 of the design). The macOS app
is signed ad hoc so that it verifies and launches. Users are told how to open an
unsigned build in the root README. The consequences for maintainers:

- macOS cannot install an update in place, so it links to the release page instead.
- Windows installs an update with no check of who published it, so keep electron-updater
  on 6.x. Version 7 will refuse it.
- Signing is a follow-up to this work.
