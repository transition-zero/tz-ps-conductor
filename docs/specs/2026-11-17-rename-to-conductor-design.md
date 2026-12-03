# Rename the app from Composer to Conductor

Date: 2026-11-17
Issue: 2221

The decisions (1–20) are recorded on epic #2221.

The code that carried an install from before the rename over to the new names was removed
under #2331, after every install had upgraded. This document keeps the record of the
rename itself.

## Goal and scope

Rename the app from Composer ("TZ Power System Composer") to **Conductor**, in all three
places the name lives:

1. **What a user sees:** page titles, the app shell, the update banner, the desktop app's
   name and dialogs, the API contract's title, the glossary and the READMEs.
2. **Code identifiers:** the Python package `tz_ps_composer` → `tz_ps_conductor`, the
   distributions `tz-ps-composer(-backend)` → `tz-ps-conductor(-backend)`, the CLI
   `tz-ps-composer` → `tz-ps-conductor`, the entry-point groups `tz_ps_composer.*` →
   `tz_ps_conductor.*`, the SDK `@tz-ps-composer/sdk` → `@tz-ps-conductor/sdk`, and class
   names such as `ComposerError` and `ComposerServer`.
3. **Names that are stored or published:** environment variables, the desktop app's
   identity and data folders, the default storage root, the durable runner's app name,
   log file names, browser storage, the run log's source value and the PyPSA file
   metadata key.

**Out of scope:** renaming the GitHub repository. That comes later, and with it the update
check's `REPOSITORY` (`backend/src/tz_ps_composer/update_check.py:23`), electron-builder's
publish `repo` (`desktop/electron-builder.yml:16`), the Pages base path
(`.github/workflows/deploy-pages.yml:57`) and the issue and wiki links.

Only nightly builds (`v0.0.1-nightly.*`) have been released, so a clean break costs
little.

## Why this is not trivial

"Composer" appears about 4,400 times. Most of that is mechanical, but these places are not:

- **The durable runner's app name is stored state.** DBOS 3.5 records which app owns each
  queue, schedule and workflow (`dbos/_migration.py:1020-1038`), and `register_queue`
  raises when another app owns the name (`dbos/_sys_db.py:1313-1345`). A change to
  `APP_NAME` (`runtime.py:60`) is also a change to `APPLICATION_VERSION`.
- **Stored workflow runs hold the package name.** The generator writes
  `from tz_ps_conductor import Network` (`tz_ps_workflow/_imports.py:53,69`) into code kept
  in the object store, and a read back requires byte-for-byte equality with today's output
  (`_module_parser.py:45-48`). Runs stored with `from tz_ps_composer import Network` would
  have become unreadable.
- **The root lock is a file name.** `<root>/state/composer.lock` (`root_lock.py:8`). A
  changed name meant an old backend and a new one held different locks and could both
  write to one root.
- **The desktop app's data folder is named after `productName`**
  (`desktop/package.json:3`), so the folder is pinned apart from it (`desktop/src/main.ts`).
- **The default root is decided in three places, in two languages:**
  `tz_ps_datawarehouse/config.py:27`, `dependencies.py:82` and
  `desktop/src/config-document.ts:15`. The desktop reads `<root>/config.json` itself before
  it starts the backend, so a move of the default root made by the backend alone came too
  late.

The migration that answered the durable runner, stored run, root lock and default root
difficulties was removed under #2331.
- **On Windows a new `appId` installs a second app** beside the old one. The NSIS GUID
  derives from it (app-builder-lib `NsisTarget.js:157`).
- **CI runs all 45 example notebooks** (`backend/tests/test_examples_notebooks.py`), and
  each imports `tz_ps_conductor`, so they change with the package.
- **Changing the contract's title regenerates the header of 290 SDK files**
  (`frontend-sdk/src/generated/*`).

## Changes by package

- `frontend/`, `frontend-next/`: visible strings and titles (`shell-layout.tsx:20`,
  `update-banner.tsx:42`, `top-bar.tsx:37` with a `.po` re-extract, both `index.html`); SDK
  imports (~1,000 lines); the BroadcastChannel;
  `solver-output.tsx:109`; `upgrade-command.ts:8`; both `biome.json` files (~50 globs); the
  lockfiles.
- `frontend-sdk/`: the package name; regenerated from the contract (title and log source).
- `contracts/`: the title and description; the `LogSource` enum.
- `backend/src/tz_ps_composer` → `backend/src/tz_ps_conductor`: the package, the class
  names, the default config directory, telemetry.
- `backend/libs/*`: imports; entry-point groups in every `pyproject.toml`; `APP_NAME` and
  `APPLICATION_VERSION` in `tz_ps_durable_runner`; the default root in
  `tz_ps_datawarehouse`; the git commit author (`_git.py:491`); `LogSource`; the `.nc` key;
  the PyPSA solve's constraint names
  (`solver_pypsa/_custom_constraints.py:69`); `tz_ps_app`'s CLI name. The Calliope file's
  `composer` attribute and its `composer_constraints` and `composer_{index}` maths names
  become `conductor` (decision 22 on epic #2221).
- `backend/` config: `pyproject.toml` (the distribution, import-linter), `mutation.toml`,
  `release/pyproject.toml` and its generator, `ci_scripts/*`, `uv.lock`,
  `tests/function_verbs_allow_list.txt`.
- `desktop/`: appId, productName, the pinned userData folder, `nsis.guid`,
  `DEFAULT_ROOT`, `DEFAULT_BACKEND`, the env vars, dialog text, the `Makefile` comments.
- `docs/examples/`: all 45 notebooks' imports and helper names.
- `Dockerfile`, `deploy/`, `scripts/docker-postgresql.sh`: the image tag, the user, env
  vars, log paths, the dev script's names.
- `.github/`: workflow artifact names, the desktop app paths in `desktop.yml:106,224`,
  `actions/setup-backend`. No required check is named after the app.
- `.claude/skills/`, the `CLAUDE.md` files, `GLOSSARY.md`, the READMEs.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The app shows "Conductor" in the shell, the title and the update banner | Frontend component tests for the shell and banner; `top-bar.test.tsx` |
| `tz-ps-conductor serve` starts and serves the frontend and the API | `make release-smoke` on the renamed wheel; `test_release_manifest.py` |
| A Windows install upgrades the old app in place | A `desktop/tests` check that `nsis.guid` is the GUID electron-builder derived from the old appId (owner, 2026-11-18: no packaged test) |
| No `composer` remains outside the allowed places | A grep check in CI, added by the last rung, listing what may keep the old name: `docs/specs/`; and the repository URLs and Pages path, until the repository is renamed |

## Left for later

- **A packaged Windows upgrade test.** The in-place upgrade is pinned by the GUID only:
  sub-issue 6 (#2227) tests that `nsis.guid` is the one electron-builder derived from the
  old appId, and no packaged test installs the renamed app over the old one, by hand or
  through electron-updater (owner, 2026-11-18).
