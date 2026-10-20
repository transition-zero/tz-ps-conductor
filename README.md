## Transition Zero Power System Composer

[![Backend](https://github.com/transition-zero/tz-ps-composer/actions/workflows/backend.yml/badge.svg?branch=main)](https://github.com/transition-zero/tz-ps-composer/actions/workflows/backend.yml?query=branch%3Amain)
[![Frontend](https://github.com/transition-zero/tz-ps-composer/actions/workflows/frontend.yml/badge.svg?branch=main)](https://github.com/transition-zero/tz-ps-composer/actions/workflows/frontend.yml?query=branch%3Amain)
[![Lint](https://github.com/transition-zero/tz-ps-composer/actions/workflows/lint.yml/badge.svg?branch=main)](https://github.com/transition-zero/tz-ps-composer/actions/workflows/lint.yml?query=branch%3Amain)

A data warehouse and orchestration platform for energy-modelling. It allows creating and editing
networks as well as running the model optimisation and analysing the results. Networks and results
are persisted in either a database or object/file store.

It is designed with a modular architecture, allowing it to run on a single laptop with no external
dependencies, through to being configured to use cloud-based databases and object storage with various
options for executing models.

## Goals

- **Make the modelling workflow standardised and reproducible.** Provide a shared way to organise inputs,
  define and run scenarios, track assumptions, and produce comparable results, so that a published study
  can be reproduced or rerun under different assumptions by a third party.
- **Solve orchestration.** Deliver a workflow and framework agnostic orchestration layer that handles
  single-run traceability and multi-run feedback loops.
- **Be PyPSA-native at launch, framework-agnostic by design.** Ship with full PyPSA support. Architect
  components so OSeMOSYS, Sienna, PLEXOS and others can be added with an interopability layer providing
  conversion between models.
- **Run fully locally with no dependency.** A developer can install, run, and complete a full workflow
  on their own machine without cloud resources or any connecting to any other services. The tool should
  work on Windows, ARM Mac and Linux easily.
- **Python native.** All backend code will be developed in Python.
- Has both a CLI (via Python) and UI (React-based front-end).

## Try it

Composer installs as one package, `tz-ps-composer`, that serves the app and its API
from one process. A release is a wheel attached to a GitHub release of this repository.
The repository is private, so downloading one needs a GitHub account with read access
and the [GitHub CLI](https://cli.github.com), logged in with `gh auth login`. Install
it with [uv](https://docs.astral.sh/uv/getting-started/installation/), then serve it:

```bash
gh release list --repo transition-zero/tz-ps-composer          # the versions
gh release download vX.Y.Z --repo transition-zero/tz-ps-composer --pattern '*.whl'
uv tool install ./tz_ps_composer-X.Y.Z-py3-none-any.whl
tz-ps-composer serve
```

`uv tool install` puts `tz-ps-composer` on the path in an environment of its own, and
fetches a supported Python when the machine has none. Installing a later wheel the same
way replaces the earlier one. `pip install ./tz_ps_composer-X.Y.Z-py3-none-any.whl`
into a virtualenv works too.

`tz-ps-composer serve` serves http://127.0.0.1:8080/ and opens it in the browser.
`--no-open` leaves the browser alone, `--port N` takes another port (`--port 0` lets the
OS pick a free one), and `--root PATH` keeps the data somewhere else for that run; neither
flag can be used while `TZ_PS_COMPOSER_CONFIG` is set, so set them in that document
instead. Only one Composer can run on a storage root at a time: a second `serve` on the
same root exits with an error naming it.
`tz-ps-composer seed` adds a `sample` project holding one small network to solve, and
leaves an existing one alone.

Everything is kept under `~/tz-ps-composer`:

| Path | Holds |
| --- | --- |
| `projects/` | The current version of each project and its networks, one directory per record. |
| `.git/` | Every version of each of them. |
| `state/` | The run, job and import records, each run's solver log, and the checkpoints that resume a solve or an import after a restart, when the restarted server runs the same workflow version. |
| `objects/` | What a solve reads and writes while it runs. |
| `solve-spill/` | Scratch space for a running solve, including the solver's log file under `solver-logs/`. See [The solver log](backend/README.md#the-solver-log). |
| `imports/` | Each uploaded network file while its import waits or runs. The file is deleted when the import ends. See [Import a network file](#import-a-network-file). |
| `logs/tz-ps-composer.log` | The log, at INFO, rotated at midnight, with 14 days kept. |
| `config.json` | Optional, and never written by Composer. See [Configuration](backend/README.md#configuration). |

Versions are kept in git when `git` is on the path. Without it, and with
`storage.warehouse_kind` unset, Composer still starts: it keeps one version of each
network, has no `.git/`, and logs a warning saying so. A config that sets
`warehouse_kind` to `GIT` needs git, and Composer will not start without it.
Install git and restart to keep versions from then on; the projects and networks already
stored are taken into git on that start.

**Nightly builds.** When `main` has moved, a nightly pre-release is built from it. It
follows the newest release `X.Y.Z` (`0.0.0` before the first), so its tag is
`vX.Y.(Z+1)-nightly.YYYYMMDD` and its wheel's version is `X.Y.(Z+1).devYYYYMMDD`. The two
spell one version, and both sort after `X.Y.Z` and before `X.Y.(Z+1)`. The newest 7 are
kept. A nightly is never the repository's latest release, and installs from its tag. For
example, for the nightly of 19 October 2026 after release `v1.2.3`:

```bash
gh release download v1.2.4-nightly.20261019 --repo transition-zero/tz-ps-composer --pattern '*.whl'
uv tool install ./tz_ps_composer-1.2.4.dev20261019-py3-none-any.whl
```

A running server says which build it is at `GET /api/version`: `{"version", "channel",
"newer_release"}`, where the channel is `stable` for a release, `nightly` for a nightly
and `dev` for any other build. A source checkout has no installed `tz-ps-composer`
distribution to read, so it reports `0.0.0+dev` on the `dev` channel.

`newer_release` is the newest release on that channel when it is newer than the running
build, otherwise `null`: a stable install is offered releases, a nightly install nightlies
and releases, and a `dev` build nothing. The web app shows it as a banner with the
commands above. The server looks it up through `gh api` when the GitHub CLI is installed
and logged in, otherwise through GitHub's REST API, which finds nothing while the
repository is private. It keeps the answer for an hour, or five minutes after a failed
lookup, and logs one line when a lookup finds nothing because it failed.

## Desktop app

The desktop app is Composer in its own window, with its own Python, so it needs no `uv`
and no wheel. A release carries an installer for each OS. The repository is private, so
downloading one needs `gh` logged in, as for the wheel above. The assets of release
`vX.Y.Z` are named `tz-ps-composer-X.Y.Z-<os>-<arch>.<ext>`:

| OS | Asset | Install |
| --- | --- | --- |
| Windows (x64) | `tz-ps-composer-X.Y.Z-win-x64.exe` | Run it. It installs for your user, with no administrator prompt. |
| macOS (arm64, macOS 14 or later) | `tz-ps-composer-X.Y.Z-mac-arm64.dmg` | Open it and drag the app to Applications. Intel Macs use the wheel. |
| Linux (x64) | `tz-ps-composer-X.Y.Z-linux-x64.AppImage` | `chmod +x` it and run it. |

```bash
gh release download vX.Y.Z --repo transition-zero/tz-ps-composer --pattern '*-mac-arm64.dmg'
```

Use `'*-win-x64.exe'` or `'*-linux-x64.AppImage'` for the other two. A nightly installs the
same way from its tag, such as `v1.2.4-nightly.20261019`; its macOS dmg is built on
Tuesdays only, so most nightlies have none.

The installers are not signed, so the first open of one is warned about:

- **macOS.** Gatekeeper refuses an app downloaded in a browser. Control-click (right-click)
  the app, choose **Open**, then **Open** again. On macOS 15 the first try only
  reports that the app was blocked: open **System Settings**, **Privacy & Security**,
  and select **Open Anyway** beside the app. A file fetched with `gh release download`
  is not quarantined, and opens without the warning.
- **Windows.** SmartScreen shows "Windows protected your PC". Select **More info**, then
  **Run anyway**.
- **Linux.** There is no warning.

The app keeps its data in `~/tz-ps-composer`, the same place as `tz-ps-composer serve`,
so the two share projects, but only one of them can run on that folder at a time. The
app carries no git. It keeps every version in git when `git` is installed, and keeps one
version of each network when it is not. On Windows install
[Git for Windows](https://gitforwindows.org).

**Updates.** The app checks for a new version when it starts and every 4 hours, and
reaches GitHub through your `gh` login while the repository is private. Without `gh`
logged in it cannot check, and says so under **Help**, **Check for Updates…**, which links
to the releases page.

- Windows and the AppImage: the update downloads in the background and installs when you
  quit Composer, or at **Help**, **Restart to Install**. An update waits for any run in
  progress to end. A Linux install that is not an AppImage cannot update itself.
- macOS: the app does not install in place. **Help**, **Download X.Y.Z…** opens the
  release page for the new dmg, which you install over the old app and open as above.

**Channels.** **Help**, **Update Channel** chooses **Stable** or **Nightly**. Until you
choose, a copy installed from a release is on Stable and one installed from a nightly is
on Nightly. Choosing Stable from a nightly takes the newest release, though its number is
lower than the nightly's. A copy on Nightly is offered the newest nightly or release, and
on macOS the newest that carries a dmg. Inside the app, the web app shows no update
banner of its own.

To build and release the desktop app, see [`desktop/README.md`](desktop/README.md).

## Local development

This is a monorepo: a Python `backend/` and a React `frontend/`. Cross-cutting
config (CI, pre-commit, this README) lives at the repo root; stack-specific tooling
lives in each subproject. Two further root directories are shared by both sides:
`docs/` (committed designs under `specs/`, and example notebooks under `examples/`) and
`contracts/` (the OpenAPI contract — see [Generated artefacts](#generated-artefacts)).

### Prerequisites

Install these yourself; everything else the project uses (Python, ruff, mypy, biome,
TruffleHog, the HiGHS solver) is fetched by `make install` or on first use.

- **Git.**
- **GNU Make**, **bash** and **curl.** Every task is a `make` target, the targets and
  the pre-commit hooks are bash scripts, and the secret-scanning hook fetches
  TruffleHog with curl. On macOS and Linux these are present or one package away. On
  Windows, Git for Windows provides bash and curl but not make: install it separately
  (for example `winget install ezwinports.make`) and run `make` from Git Bash, or work
  in WSL.
- [**uv**](https://docs.astral.sh/uv/) — manages the backend's Python version, virtual
  environment, and dependencies. It installs a suitable Python itself (3.12 to 3.13),
  so no separate Python is needed. Install it via uv's
  [installation instructions](https://docs.astral.sh/uv/getting-started/installation/).
- [**Node.js**](https://nodejs.org/) 22.18 or later (23.6 or later on the 23 line; CI
  uses 22) and [**pnpm**](https://pnpm.io/) 12 — the frontend's runtime and package
  manager. The root `make install` and `make dev` need them; only a backend-only
  setup run through `make -C backend` does without.
- [**Docker**](https://www.docker.com/) — optional, only to build and run the
  full-stack image from the root `Dockerfile`.

### Getting started

```bash
git clone https://github.com/transition-zero/tz-ps-composer.git
cd tz-ps-composer

make install    # set up both sides
make dev        # both dev servers; open http://localhost:3000
```

`make install` runs each subproject's install. The backend half runs `uv sync`
(creating `backend/.venv/` with the backend and its dev tools) and installs the
repo-wide pre-commit hook — ruff, mypy, biome, secret scanning, and the GitHub Actions
pin check. The hook then runs on every commit; the first commit also fetches the
TruffleHog binary (see [Secret scanning](#secret-scanning)). The frontend half installs
its packages and generates the API client. Run the whole thing even if you only intend
to work on one side — the backend is what wires up the shared git hook.

`make dev` starts the API on :8080 and the frontend on :3000, and Ctrl-C stops both.
**Use http://localhost:3000** — the frontend proxies the API's paths through to the
backend, so the app and its data share an origin. Port 8080 serves the API alone.
Point the proxy elsewhere with `VITE_API_PROXY_TARGET`.

Common tasks are exposed as make targets. The root ones span both sides; the rest run
from a subproject or with `make -C <subproject> <target>`:

| Command | Description |
| --- | --- |
| `make install` | Set up both subprojects, hook included. |
| `make dev` | Run both dev servers, with PyPSA only. `make dev CALLIOPE=1` also installs the Calliope framework. |
| `make lint` | Run all pre-commit hooks over the repo. |
| `make test` | Run both test suites. |
| `make check` | `lint`, `test`, and the frontend's `typecheck` and `build`. |
| `make -C backend test` | Run the test suite with pytest. |
| `make -C backend coverage` | Run the tests with coverage reporting. |
| `make -C backend maintainability` | Score each source file's maintainability index. |
| `make -C backend registry` | Regenerate the PyPSA component registry. |
| `make -C backend serve` | Start the HTTP API alone, outside Docker. |
| `make -C frontend dev` | Start the frontend dev server alone. |
| `make -C frontend check` | Lint, typecheck, test and build the frontend. |
| `make -C frontend lint` | Biome: lint, format and import order (`lint-fix` applies them). |
| `make -C frontend typecheck` | Typecheck with `tsc`. |
| `make -C frontend test` | Run the test suite with Vitest (`test-watch`, `coverage`). |
| `make -C frontend api` | Regenerate the API client from `contracts/openapi`. |
| `make -C frontend build` | Production build to `frontend/dist/`. |

See [`backend/README.md`](backend/README.md) and [`frontend/README.md`](frontend/README.md)
for each side's layout and details.

### Run it in Docker

The root `Dockerfile` builds the whole app:

```bash
docker build -t tz-ps-composer .
docker run --rm -p 8080:8080 -v tz-ps-data:/data -e TZ_PS_COMPOSER_SEED=1 tz-ps-composer
```

**Storage is whatever you mount at `/data`:** a named volume as above, or a host folder
(`-v "$PWD/data:/data"`). By default the server runs as the unprivileged user
`10001:10001`. A named volume works as it is. A host folder must be writable for UID 10001
(`mkdir data && sudo chown 10001:10001 data`), or run the container as the folder's
owner (`--user "$(id -u):$(id -g)"`, which runs it as root when that owner is root);
otherwise it stops at start with a permission error
naming the folder. It holds the git-versioned warehouse, the run store, the
object store, the uploaded files waiting to be imported (`/data/imports`) and the logs
(`/data/logs`), so a container can be replaced and started
again on the same storage. Without a mount, Docker makes an anonymous volume, which
`--rm` deletes with the container.

**Frontend and API, or the API alone:** by default the container serves the frontend
and its API on one port (`tz-ps-composer serve`). Set `TZ_PS_COMPOSER_MODE=api` to serve
the API alone (`tz-ps-http`), under the same `/api` paths and on the same storage, for
example behind a frontend hosted elsewhere. A frontend on another origin also needs that
origin in `http_server.allowed_origins`, so pass a config that names it. Any other value
of `TZ_PS_COMPOSER_MODE` stops the container before it seeds or serves.

It builds the frontend, assembles the release wheel as `make -C backend release` does
(versioned `0.0.0+local` unless `--build-arg VERSION=…` says otherwise), and installs
that wheel alone, with git, on a slim Python image. `TZ_PS_COMPOSER_SEED` set to
anything non-empty runs `tz-ps-composer seed` before `serve`; seeding is safe to repeat
on the same storage. The image ships its own config, `deploy/config.json`: storage under
`/data` with every version kept in git, listening on `0.0.0.0:8080`, and logs to the
console and to `/data/logs/tz-ps-composer.log`. The solver's output also reaches the
console, so `docker logs` shows it; each run's own copy is on its page's Log tab. To
change the config, for example to the
non-versioned warehouse, mount a replacement and point `TZ_PS_COMPOSER_CONFIG` at it
(`-v ./my-config.json:/app/my-config.json -e TZ_PS_COMPOSER_CONFIG=/app/my-config.json`),
or pass the JSON itself in that variable.

### Import a network file

To load a PyPSA NetCDF (`.nc`) file, open a project, select **New network**, then
**Load a model**. Choose the file, set the name and the framework, and select **Import
model**. The network opens with an **Imported** summary: the component counts, the time
axis, and any warnings from the reader. The file becomes version 1 of a new network.

An import is a job. The API accepts the file, stores it in the `imports/` directory
under the storage root (`/data/imports/` in Docker), and answers before it reads the
file. The import then runs in the background. If you close the dialog, the import
continues, and a message tells you when it ends. If the server stops, the import
starts again from the stored file when the server starts again, as long as the new
server runs the same workflow version (`APPLICATION_VERSION`). After an upgrade that
changes it, the import runs again from the stored file when the server starts. The file is deleted when
the import ends, whether it succeeded or failed, unless the server stops between
recording the outcome and deleting the file, which leaves the file in `imports/`.

The server refuses a file larger than `http_server.max_import_bytes`, with 413
`file-too-large`. The default is 1 GiB (1073741824 bytes). To change the limit, set it in
the config, for example `{"http_server": {"max_import_bytes": 2147483648}}`. The app does
not send a file larger than 1 GiB, whatever the server's limit is, so a larger file goes
through the API only.

The same import through the API, with the container above and its `sample` project:

```bash
curl -s -F file=@backend/tests/fixtures/example_3.nc \
  'localhost:8080/api/projects/sample/networks:import?name=example_3&framework=pypsa'
curl -s localhost:8080/api/imports/<id>    # repeat until "status" is "succeeded" or "failed"
```

The upload answers 202 with the import's `id`, and a `Location` header that points to
`/api/imports/<id>`. The project, the name and the framework are checked before the file
is stored: a missing project is 404, a name that is in use is 409, and a framework that
cannot read files is 422. A file that the framework cannot read does not fail the
upload. The import fails, and `GET /api/imports/<id>` gives `failure_reason`
`network-file-unreadable` with the reader's `error`. When the import succeeds,
`network` holds the new network and `warnings` holds the reader's warnings.

## Previews

A member of the `software-team` team comments exactly `/preview` on a pull request to
deploy it to its own Cloud Run service. The PR gets one comment with the preview's URL and
the commit it was built from. A push does not redeploy it: comment `/preview` again.
Comment `/preview stop` to delete the preview. Closing or merging the PR also deletes it
while the PR carries the `preview` label, which the workflow sets when a deploy starts.
The workflow reacts to the comment: eyes when it accepts the command, a rocket when it
finishes, and a thumbs-down when it refuses, with the reason in the run's summary. If the
PR closes before the deploy starts, nothing is deployed, the comment gets a confused
reaction, and the workflow posts a comment saying so. If a run fails, the workflow posts a
comment linking to it. A draft is deployed like any other open PR, and a PR from a fork is
not.

Open the URL in a browser and sign in with your TZ Google account. No other account can
open a preview.

A preview starts with the sample project and keeps nothing. When it has no requests for
up to 15 minutes, the instance shuts down: its data is lost, and a solve still running
stops. The next visit starts a fresh, seeded instance.

The one-off Google Cloud setup and the repository variables are in the header of
`.github/workflows/preview.yml`.

## Generated artefacts

These are generated, committed, and never hand-edited:

- **`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/registry/pypsa.gen.json`** — the component registry:
  every PyPSA component type with its fields, types, units, defaults, and
  input/output status. Generated by `make -C backend registry`, which reads the
  pinned PyPSA version from the `registry` dependency-group in
  `backend/pyproject.toml` and fetches the component definition CSVs from the
  PyPSA repository at that tag. PyPSA itself is never installed — the pin exists
  so Dependabot proposes version bumps. It carries a content hash and its source
  tag, so a PyPSA version bump becomes a reviewable diff: bump the pin, run
  `make -C backend registry`, and commit the change. `make -C backend registry-check`
  regenerates it and fails on any difference, so drift is caught rather than trusted.
- **`frontend/src/sdk/generated/`** — the typed HTTP client, TanStack Query hooks, MSW
  handlers and faker factories that Orval projects from `contracts/openapi`. Generated
  by `make -C frontend api`. The `Frontend` workflow regenerates it and fails on any
  difference, so it cannot drift from the contract.

Because the contract is the single source for both sides, a backend change that alters
it flows to the frontend by regenerating rather than by hand-editing a client.

## Secret scanning

Secrets are scanned in two places, both using
[TruffleHog](https://github.com/trufflesecurity/trufflehog) in strict mode (any
detected secret-shaped string is flagged, whether or not it can be verified):

- a **local pre-commit hook** that blocks a secret before it is ever committed
  (installed by `make -C backend install`; the TruffleHog binary is fetched on
  first use), and
- a **CI check** on every PR and push to `main`.

If a scan flags something that is genuinely **not** a secret, suppress it in a
way a reviewer can see:

- **Single line** — add a `trufflehog:ignore` comment on that line:

  ```py
  EXAMPLE_TOKEN = "AKIA...not-a-real-key..."  # trufflehog:ignore
  ```

- **A whole file or directory** (test fixtures, sample data) — add a
  repo-relative regex to [`.trufflehogignore`](.trufflehogignore) at the repo root.

If the flagged value is a **real** credential, do **not** suppress it: rotate or
revoke it immediately (if pushed, it has already reached GitHub), then remove it
from the code — deleting the line is not enough once it is in history.

To bypass the local hook for a single commit (use sparingly, e.g. an offline
commit): `SKIP=trufflehog git commit ...`.
