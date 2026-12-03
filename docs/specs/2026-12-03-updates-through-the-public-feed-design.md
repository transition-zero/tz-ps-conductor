# Updates through the public feed: deltas everywhere, and the Mac updates in place

**What**: the macOS app updates itself in place, as the Windows and Linux apps do, and all three take a delta (differential) download. Nothing in Conductor reaches GitHub through `gh` any more.

**Why**:
- The repository is public. The update checks, in the backend and the desktop app, still ask the user's `gh` login for a token, and a token sends the desktop app through electron-updater's private GitHub provider. That provider builds its blockmap URLs from `…/releases/assets/<id>`, which holds no file name or version, so a Windows update is a full download (about 425 MB). Measured on Linux, the private feed also downloaded the whole AppImage, though an AppImage reads its old blockmap from itself.
- Since #2440, a release's macOS app is signed and notarized. It still updates by download: Conductor opens the release page and the user replaces the app by hand. electron-updater's `MacUpdater` needs a signed app, so that blocker has gone.

## Decisions

### 1. Deltas come from the public feed, not a fixed private provider. **Decided**

The first draft of this epic overrode `PrivateChannelProvider.getBlockMapFiles`. With the repository public, the public provider downloads from `…/releases/download/<tag>/<name>`, and `Provider.getBlockMapFiles` (electron-updater 6.8.11) finds the old blockmap by swapping the version in that path: `v1.0.0-rc.2/tz-ps-conductor-1.0.0-rc.2-win-x64.exe` gives `v1.0.0-rc.1/tz-ps-conductor-1.0.0-rc.1-win-x64.exe.blockmap`, an asset that exists. Measured without a token on 2026-12-03:

| Request to `…/releases/download/v1.0.0-rc.1/…-win-x64.exe` | Result |
|---|---|
| `Range: bytes=0-99` | `206`, 100 bytes |
| `….exe.blockmap` | `200`, 456,712 bytes |
| Two ranges in one request | `501`. `BaseGitHubProvider` already asks for one range per request |

So the private provider, the `gh` token and every message about `gh auth login` go, and no override is needed.

### 2. The backend's release lookup reads GitHub's REST API without a token. **Decided**

`update_check.py` tried `gh api` first. Unauthenticated REST allows 60 requests an hour per address; the lookup is cached for an hour (`FOUND_CACHE_SECONDS`), so one process makes about one an hour.

### 3. The signing account. **Decided: ship on the personal account**

#2440 signs with a personal Apple developer account. Squirrel.Mac's signature check includes the team ID, so when a TransitionZero account replaces it later, every Mac user downloads by hand once more (screen B). The owner accepts that cost.

### 4. The feedback forms keep their prefilled links. **Decided**

`frontend/src/features/shell/feedback-link.ts` opens GitHub's new-issue and new-discussion pages, prefilled, and never used `gh`. Public, they work for anyone signed in to GitHub. Posting from inside the app would need its own GitHub sign-in, and is not in this epic.

### 5. The release lookups stay tokenless. **Decided**

The desktop app runs the backend, so each install makes about one backend lookup an hour and one desktop check every four hours, against 60 unauthenticated requests an hour per address. Behind one shared address, about 40 installs exhaust it, and checks then fail quietly until the hour resets. An optional token is the fallback, added only if someone reports it.

### 6. A signed build is marked at build time. **Decided**

A value baked in when the app is built (electron-builder `extraMetadata` or a generated constant), set only by `release.yml` and `nightly-release.yml`. Not a runtime check of the app's own signature, which is slower and harder to test.

### 7. Screens A to C ship with the text drawn below. **Decided**

### 8. The first Mac update after a dmg install is a full download. **Decided**

A dmg install leaves no cached `update.zip`, so deltas start from the second update. Shipping the zip instead of the dmg would change how people install.

## The Mac updates in place

1. `electron-builder.yml`: add the `zip` target (arm64) next to the dmg. electron-builder writes its `.zip.blockmap`. Remove the comment that says the zip is not needed.
2. `release.yml` and `nightly-release.yml` attach the zip, its blockmap and the `*-mac.yml` metadata.
3. `createUpdater()` in `desktop/src/main.ts` returns a `MacUpdater` on darwin, but only for a signed build. A push or pull request build is signed ad hoc and keeps the download flow, so this needs a flag set at build time.
4. `UpdateController` sends darwin through `#checkFeed`, as Windows and Linux are. `#checkReleases`, the `Download X…` menu item and `offerDownload` stay only for a build that cannot update itself.
5. Edge cases, all new (screens A, B and C below):
   - Running from the disk image: Squirrel.Mac cannot replace an app on a read-only volume. Offer `app.moveToApplicationsFolder()`.
   - An unsigned install: Squirrel.Mac installs only an update whose signature matches the running app's. Users on an ad-hoc build download the signed app by hand once.
   - macOS refuses the update: fall back to the download page, and point to the log.

The first update after a dmg install is a full download, and later ones are deltas while the release they update from still holds its blockmap; a pruned nightly's is gone. `MacUpdater` takes a delta only from a cached `update.zip`, which it saves after each download, and a dmg install leaves none. Windows has no such gap, as its installer leaves a copy of itself in the updater's cache.

## Mock-ups

Version 1.4.0 is an example, and the app window behind each dialog is a placeholder.

**Today**: a signed Mac still downloads every update.

<img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/issue-2452/Main.png?raw=true" width="560" alt="Dialog: Conductor 1.4.0 is available. This Mac cannot install it in place. Buttons: Open the download page, Later">

**Proposed**: these screens use the text Windows and Linux show today.

| 1 · Check for Updates while it downloads | 2 · Downloaded: notification |
|---|---|
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/issue-2452/Downloading.png?raw=true" width="420" alt="Dialog: Conductor 1.4.0 is downloading. It installs when you quit Conductor once the download is done. Button: Close"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/issue-2452/Ready.png?raw=true" width="420" alt="Notification: Conductor 1.4.0 is ready. It installs when you quit Conductor."> |
| **3 · Help › Restart to Install** | **4 · Restart refused during a run** |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/issue-2452/RestartMenu.png?raw=true" width="420" alt="Help menu: Check for Updates, Restart to Install 1.4.0 highlighted, Update Channel, Releases Page, Open Logs"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/issue-2452/RunInProgress.png?raw=true" width="420" alt="Dialog: A run is in progress. Conductor 1.4.0 installs when you quit with no run in progress. Button: Close"> |

**Edge cases**: new screens, with draft text.

| A · Running from the disk image | B · Unsigned install, one last download | C · macOS refused the update |
|---|---|---|
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/issue-2452/MoveToApplications.png?raw=true" width="280" alt="Dialog: Move Conductor to Applications? Conductor is running from its disk image, where it cannot install updates. Buttons: Move to Applications, Not Now"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/issue-2452/OneTimeDownload.png?raw=true" width="280" alt="Dialog: Conductor 1.4.0 is available. This copy of Conductor is unsigned, so it cannot install updates. Download 1.4.0 once and replace the app. Later versions install themselves. Buttons: Open the download page, Later"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/issue-2452/InstallFailed.png?raw=true" width="280" alt="Dialog: Conductor 1.4.0 did not install. macOS refused the update. Download it from its release page, then replace the app. The log has the details. Buttons: Open the download page, Open Logs, Close"> |


## To check while building

- **The rate limit.** The release list is one unauthenticated API request per page (60 an hour per address). A download goes to `github.com/…/releases/download`, which the API limit does not count. Log the request count in the `update` test.
- **Inside Electron.** The table above was measured with curl. The `update` Playwright project's stand-in GitHub serves assets from `…/releases/download/<tag>/<name>`, by a redirect as GitHub does, and honours a single `Range`.
- **The first signed release.** Before the Mac rung builds on it, check that its macOS leg passed `stapler validate` and `spctl --assess`.

## Sub-issues

Built in this order, each onto the one before:

1. #3045 Reach GitHub without `gh`
2. #3043 Publish the Mac's update zip
3. #3044 The Mac updates in place
