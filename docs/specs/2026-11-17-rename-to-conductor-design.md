# Rename the app from Composer to Conductor

Date: 2026-11-17
Issue: 2221

The decisions (1–20) are recorded on epic #2221.

The owner dropped the PostgreSQL migration on 2026-11-18, because no deployment uses
PostgreSQL yet (decisions 4 and 19, as amended).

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
   metadata key. Each has its own migration, set out under Decisions on epic #2221.

**Out of scope:** renaming the GitHub repository. That comes later, and with it the update
check's `REPOSITORY` (`backend/src/tz_ps_composer/update_check.py:23`), electron-builder's
publish `repo` (`desktop/electron-builder.yml:16`), the Pages base path
(`.github/workflows/deploy-pages.yml:57`) and the issue and wiki links.

Only nightly builds (`v0.0.1-nightly.*`) have been released, so a clean break costs
little. Where a break would lose a user's data, the design migrates it.

## Why this is not trivial

"Composer" appears about 4,400 times. Most of that is mechanical, but these places are not:

- **The durable runner refuses to start under a new app name.** DBOS 3.5 records which
  app owns each queue, schedule and workflow (`dbos/_migration.py:1020-1038`).
  `register_queue` raises when another app owns the name (`dbos/_sys_db.py:1313-1345`).
  We register our queues at every start (`tz_ps_durable_runner/runtime.py:221-228,274-286`),
  so changing `APP_NAME` (`runtime.py:60`) alone stops every existing root from starting.
  DBOS provides `rename_application` (`dbos/_client.py:2011`), which has to run before
  `DBOS.launch()`, with nothing else using the database. Only SQLite renames: a PostgreSQL
  deployment starts fresh under the new name.
- **Stored workflow runs hold the package name.** The generator writes
  `from tz_ps_composer import Network` (`tz_ps_workflow/_imports.py:53,69`) into code kept in
  the object store. A read back requires byte-for-byte equality with today's output
  (`_module_parser.py:45-48`), and the import allow list names `tz_ps_composer`
  (`_import_parser.py:36`). Every stored run would become unreadable.
- **The root lock is a file name.** `<root>/state/composer.lock` (`root_lock.py:8`). If the
  name changes, an old backend and a new one hold different locks and can both write to
  one root.
- **The desktop app's data folder is named after `productName`**
  (`desktop/package.json:3`). Renaming the product moves `preferences.json`,
  `login-path.json`, `backend.json` (`desktop/src/main.ts:77,90,126`) and the Chromium
  profile that holds the frontend's browser storage.
- **The default root is decided in three places, in two languages:**
  `tz_ps_datawarehouse/config.py:27`, `dependencies.py:82` and
  `desktop/src/config-document.ts:15`. The desktop reads `<root>/config.json` itself before
  it starts the backend (`main.ts:66-80`), so a move done by the backend alone is too late.
- **Unsaved component drafts are in an IndexedDB database named `composer`**
  (`frontend/src/features/components/draft/store.ts:24`), not only in localStorage.
- **On Windows a new `appId` installs a second app** beside the old one. The NSIS GUID
  derives from it (app-builder-lib `NsisTarget.js:157`).
- **CI runs all 45 example notebooks** (`backend/tests/test_examples_notebooks.py`), and
  each imports `tz_ps_composer`, so they change with the package.
- **Changing the contract's title regenerates the header of 290 SDK files**
  (`frontend-sdk/src/generated/*`).

## Changes by package

- `frontend/`, `frontend-next/`: visible strings and titles (`shell-layout.tsx:20`,
  `update-banner.tsx:42`, `top-bar.tsx:37` with a `.po` re-extract, both `index.html`); SDK
  imports (~1,000 lines); the localStorage migration in `main.tsx`; the BroadcastChannel;
  `solver-output.tsx:109`; `upgrade-command.ts:8`; both `biome.json` files (~50 globs); the
  lockfiles.
- `frontend-sdk/`: the package name; regenerated from the contract (title and log source).
- `contracts/`: the title and description; the `LogSource` enum.
- `backend/src/tz_ps_composer` → `backend/src/tz_ps_conductor`: the package, the class
  names, the default config directory, `StorageRootInUseError` handling for the move,
  telemetry.
- `backend/libs/*`: imports; entry-point groups in every `pyproject.toml`; `APP_NAME`,
  `APPLICATION_VERSION` and the DBOS rename in `tz_ps_durable_runner`; the default root in
  `tz_ps_datawarehouse`; the git commit author (`_git.py:491`); `LogSource`; the `.nc` key;
  the workflow import rewrite; the PyPSA solve's constraint names
  (`solver_pypsa/_custom_constraints.py:69`); `tz_ps_app`'s CLI name. The Calliope file's
  `composer` attribute and its `composer_constraints` (`calliope/rules.py:33`) and
  `composer_{index}` (`tz_ps_files_calliope/custom_constraints.py:108`) maths names stay in
  this rung; decision 22 on epic #2221 places them.
- `backend/` config: `pyproject.toml` (the distribution, import-linter), `mutation.toml`,
  `release/pyproject.toml` and its generator, `ci_scripts/*`, `uv.lock`,
  `tests/function_verbs_allow_list.txt`.
- `desktop/`: appId, productName, the pinned userData folder and its copy, `nsis.guid`,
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
| A root whose DBOS rows belong to `tz-ps-composer` starts under the new name, and recovers a pending import | A test that launches the durable runtime on a SQLite system database seeded under the old name, and one restarted after a rename stopped part way |
| A workflow run stored before the rename still shows its graph and code, and recovers | A `tz_ps_workflow` test that stores a module generated with the old import line, reads its graph, and recovers and runs it to its end |
| Only `~/tz-ps-composer` exists → it moves, and `config.json` keeps its settings | A BDD scenario with `HOME` redirected; one case each for both folders existing, the old root locked, a `root_path` naming the old default, `--root` given, two migrators at once, and a crash between the config rewrite and the rename |
| The desktop copies old userData, skipping `Singleton*`, and keeps its port | `desktop/tests` against a fake appData folder, including an interrupted copy |
| The desktop refuses to copy while the old app runs | A `desktop/tests` case with a live old single-instance lock |
| A packaged app keeps the old app's drafts and remembered columns | The packaged desktop check in `desktop.yml`, seeded with an old profile |
| A Windows install upgrades the old app in place | A `desktop/tests` check that `nsis.guid` is the GUID electron-builder derived from the old appId (owner, 2026-11-18: no packaged test) |
| Stored run log lines with source `composer` read back as `conductor` | A run store contract test on SQLite and PostgreSQL |
| An `.nc` file exported before the rename keeps its constraints and timestep flag on import | An import test with a fixture file carrying the `composer` meta key, and one carrying both keys |
| A new backend and an old one cannot both hold one root, whichever starts first | Child-process tests: an old-style holder of `composer.lock` refuses a new start; a new holder refuses an old-style start; a failed second lock releases the first |
| Drafts saved in the `composer` database are offered after the rename, and the old database is emptied and closed to old builds | Frontend tests: a seeded old database at versions 1–3 with both stores; an old tab open during the migration; two new tabs migrating at once; a copy that aborts part way; the e2e draft journey |
| Remembered columns and costs survive the first load after the rename | A frontend test that seeds `composer.*` keys and reads them through the column chooser and the cost calculator |
| No `composer` remains outside the allowed places | A grep check in CI, added by the last rung, listing what may keep the old name: `docs/specs/`; the `composer.draft.*` read; the read-old aliases and their test fixtures; the old lock file (decision 10); the old drafts database (decision 14); the old userData and root folder names the migrations read; and the repository URLs and Pages path, until the repository is renamed |

## Left for later

- **A packaged Windows upgrade test.** The in-place upgrade is pinned by the GUID only:
  sub-issue 6 (#2227) tests that `nsis.guid` is the one electron-builder derived from the
  old appId, and no packaged test installs the renamed app over the old one, by hand or
  through electron-updater (owner, 2026-11-18).
