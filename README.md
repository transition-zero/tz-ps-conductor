## Conductor

[![Backend](https://github.com/transition-zero/tz-ps-conductor/actions/workflows/backend-main.yml/badge.svg?branch=main)](https://github.com/transition-zero/tz-ps-conductor/actions/workflows/backend-main.yml?query=branch%3Amain)
[![Frontend](https://github.com/transition-zero/tz-ps-conductor/actions/workflows/frontend.yml/badge.svg?branch=main)](https://github.com/transition-zero/tz-ps-conductor/actions/workflows/frontend.yml?query=branch%3Amain)
[![Lint](https://github.com/transition-zero/tz-ps-conductor/actions/workflows/lint.yml/badge.svg?branch=main)](https://github.com/transition-zero/tz-ps-conductor/actions/workflows/lint.yml?query=branch%3Amain)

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

Conductor installs as one package, `tz-ps-conductor`, that serves the app and its API
from one process. A release is a wheel attached to a GitHub release of this repository.
The repository is private, so downloading one needs a GitHub account with read access
and the [GitHub CLI](https://cli.github.com), logged in with `gh auth login`. Install
it with [uv](https://docs.astral.sh/uv/getting-started/installation/), then serve it:

```bash
gh release list --repo transition-zero/tz-ps-conductor          # the versions
gh release download vX.Y.Z --repo transition-zero/tz-ps-conductor --pattern '*.whl'
uv tool install ./tz_ps_conductor-X.Y.Z-py3-none-any.whl
tz-ps-conductor serve
```

`uv tool install` puts `tz-ps-conductor` on the path in an environment of its own, and
fetches a supported Python when the machine has none. Installing a later wheel the same
way replaces the earlier one. `pip install ./tz_ps_conductor-X.Y.Z-py3-none-any.whl`
into a virtualenv works too.

The wheel keeps its data in git and SQLite. To keep it in PostgreSQL, install the
`postgresql` extra, which adds the driver, and follow
[A PostgreSQL warehouse](backend/README.md#a-postgresql-warehouse):

```bash
uv tool install './tz_ps_conductor-X.Y.Z-py3-none-any.whl[postgresql]'
```

`tz-ps-conductor serve` serves http://127.0.0.1:8080/ and opens it in the browser.
`--no-open` leaves the browser alone, `--port N` takes another port (`--port 0` lets the
OS pick a free one), and `--root PATH` keeps the data somewhere else for that run; neither
flag can be used while `TZ_PS_CONDUCTOR_CONFIG` is set, so set them in that document
instead. Only one Conductor can run on a storage root at a time: a second `serve` on the
same root exits with an error naming it.

The first start on an empty storage root writes a demo project; see
[The demo project](#the-demo-project) below.

Everything is kept under `~/tz-ps-conductor`. Before the rename to Conductor it was
`~/tz-ps-composer`; the first start of a newer version moves that folder, with its
`config.json`, unless `TZ_PS_CONDUCTOR_CONFIG` or `--root` names a root of its own; a
`storage.root_path` in the old folder's own `config.json` moves with it. When both folders
exist, the new one is used and the log says that the old one remains. Nothing moves while
another Conductor runs on the old folder: the start refuses, and the next one moves it.
Close every notebook and every older `serve` before you upgrade: a process that takes no
lock on the folder, as a notebook does not, is not seen, and the move goes ahead under it.


| Path | Holds |
| --- | --- |
| `projects/` | The current version of each project and its networks, one directory per record. |
| `.git/` | Every version of each of them. |
| `state/` | The run, job and import records, each run's solver log, the checkpoints that resume a solve or an import after a restart, when the restarted server runs the same workflow version, and the marker that records that the demo project was written. |
| `objects/` | What a solve reads and writes while it runs. |
| `solve-spill/` | Scratch space for a running solve, including the solver's log file under `solver-logs/`. See [The solver log](backend/README.md#the-solver-log). |
| `imports/` | Each uploaded network file while its import waits or runs. The file is deleted when the import ends. See [Import a network file](#import-a-network-file). |
| `logs/tz-ps-conductor.log` | The log, at INFO, rotated at midnight, with 14 days kept. |
| `config.json` | Optional. Conductor writes it only when it moves `~/tz-ps-composer`, to rewrite a `storage.root_path` or `logging.file.path` under the old folder, through a link if `config.json` is one. See [Configuration](backend/README.md#configuration). |

Versions are kept in git when `git` is on the path. Without it, and with
`storage.warehouse_kind` unset, Conductor still starts: it keeps one version of each
network, has no `.git/`, and logs a warning saying so. A config that sets
`warehouse_kind` to `GIT` needs git, and Conductor will not start without it.
Install git and restart to keep versions from then on; the projects and networks already
stored are taken into git on that start.

**Upgrading from `tz-ps-composer`.** The package was renamed, and both distributions provide `tz-ps-http`, so uv will not
install a `tz_ps_conductor` wheel while the old tool is installed. Remove the old one first:

```bash
uv tool uninstall tz-ps-composer
uv tool install ./tz_ps_conductor-X.Y.Z-py3-none-any.whl
```

The uninstall removes the old tool's PostgreSQL driver too, so a PostgreSQL deployment
installs the new wheel with its extra:
`uv tool install './tz_ps_conductor-X.Y.Z-py3-none-any.whl[postgresql]'`.

The command is now `tz-ps-conductor`. An older update banner still prints
`tz_ps_composer-<version>` as the wheel's file name; the file is named
`tz_ps_conductor-<version>` from the first release under the new name.

In a virtualenv, run `pip uninstall tz-ps-composer` before installing the new wheel, or use a
fresh virtualenv: both distributions install the same module paths, so uninstalling the old one
after the new one is in place deletes the new one's files.

**Nightly builds.** When `main` has moved, a nightly pre-release is built from it. It
follows the newest release `X.Y.Z` (`0.0.0` before the first), so its tag is
`vX.Y.(Z+1)-nightly.YYYYMMDD` and its wheel's version is `X.Y.(Z+1).devYYYYMMDD`. The two
spell one version, and both sort after `X.Y.Z` and before `X.Y.(Z+1)`. The newest 7 are
kept. A nightly is never the repository's latest release, and installs from its tag. For
example, for the nightly of 19 October 2026 after release `v1.2.3`:

```bash
gh release download v1.2.4-nightly.20261019 --repo transition-zero/tz-ps-conductor --pattern '*.whl'
uv tool install ./tz_ps_conductor-1.2.4.dev20261019-py3-none-any.whl
```

A running server says which build it is at `GET /api/version`: `{"version", "channel",
"newer_release"}`, where the channel is `stable` for a release, `rc`, `beta` or `nightly`
for a pre-release with that label, and `dev` for any other build. A source checkout has no installed `tz-ps-conductor`
distribution to read, so it reports `0.0.0+dev` on the `dev` channel.

`newer_release` is the newest release on that channel when it is newer than the running
build, otherwise `null`: a stable install is offered releases, a pre-release install the
pre-releases of its own label and releases, and a `dev` build nothing. The web app shows it as a banner with the
commands above. The server looks it up through `gh api` when the GitHub CLI is installed
and logged in, otherwise through GitHub's REST API, which finds nothing while the
repository is private. The lookup runs in the background, so the first answer after a start
has no `newer_release` and later ones carry it. The server keeps the answer for an hour, or
five minutes after a failed lookup, and logs one line when a lookup finds nothing because it
failed. To switch the check off, see
[Checking for a newer release](backend/README.md#checking-for-a-newer-release).

### The demo project

The first start on an empty storage root writes a project named `Demo`, holding two
networks to solve:

- `dispatch`, a wind farm of 100 MW at 10 EUR/MWh and a diesel unit of 100 MW at 100
  EUR/MWh. An hourly availability gives the wind farm 71 per cent of its 100 MW before
  dawn and 28 per cent in the early afternoon. The diesel unit alone meets the peak, so
  the solve succeeds at the first try. The objective is 74,390 EUR.
- `short-of-supply`, one gas generator of 30 MW at 50 EUR/MWh. 30 MW meets no hour of the
  day, so the solve is infeasible until a person raises the gas; at 110 MW the objective
  is 92,500 EUR. It is the network of
  `docs/examples/workflow/raise_the_gas_until_the_solve_is_feasible.ipynb`.

Both networks run over the 24 hours of 2030-01-01 and carry the same demand: a night
trough of 55 MW, a morning rise, a flat afternoon and an evening peak of 100 MW at 19:00,
1,850 MWh in the day.

Each network has four buses in a ring: `north` for the generators, `south` for the load,
and `west` and `east` between them. Four lines of 200 MW make the ring. The four buses sit
on Burke Island, off the coast of Marie Byrd Land in Antarctica, so the map page draws
each demo as four points and the lines that join them. OpenStreetMap draws Burke Island
with open sea on every side. It joins the other islands of that coast to the ice sheet.
The map page then shows a coast, not an island. A bus with no position reads as
longitude 0, latitude 0. The map page treats that pair as unset and draws no point.

A start writes nothing when the root already holds a project, and nothing when the root
records that the seed ran, so a person who deletes every project keeps an empty app. The
record is a marker file under the root's `state/` directory.

To switch the seed off, put `{"seed": {"demo_data": false}}` in the config, or set the
environment variable `TZ_PS_CONDUCTOR_SEED` to `0`, which replaces that field.

`tz-ps-conductor seed` writes the same project on demand, whenever `Demo` is absent, even
on a root that holds projects of your own. It refuses while a server holds the root.

## Desktop app

Conductor also ships as a desktop app that carries its own Python, so it needs no `uv` or
Python install. It runs the same backend and shows the same web app in a window, on the same
data under `~/tz-ps-conductor`. Each release carries an installer for each OS: a Windows
`.exe`, a macOS `.dmg` for Apple silicon, and a Linux `.AppImage`. They are unsigned, so
Windows and macOS warn on the first open (see below).

Download one from the [Releases page](https://github.com/transition-zero/tz-ps-conductor/releases)
while signed in to GitHub, or with the GitHub CLI after `gh auth login`:

```bash
gh release download vX.Y.Z --repo transition-zero/tz-ps-conductor --pattern '*.exe'       # Windows
gh release download vX.Y.Z --repo transition-zero/tz-ps-conductor --pattern '*.dmg'       # macOS
gh release download vX.Y.Z --repo transition-zero/tz-ps-conductor --pattern '*.AppImage'  # Linux
```

- **Windows.** Run the `.exe`. It installs for your user only, with no administrator
  prompt. SmartScreen shows "Windows protected your PC": select **More info**, then **Run
  anyway**.
- **macOS** (14 or later, Apple silicon only). Open the `.dmg` and drag the app to
  Applications. macOS refuses the first open of an unsigned app. Open it once, then go to
  **System Settings → Privacy & Security**, scroll to the message about "Conductor",
  select **Open Anyway** and confirm. Or clear the quarantine mark from a terminal and
  open the app as usual:

  ```bash
  xattr -dr com.apple.quarantine "/Applications/Conductor.app"
  ```

- **Linux.** Make the file executable and run it: `chmod +x tz-ps-conductor-*.AppImage`,
  then `./tz-ps-conductor-X.Y.Z-linux-x64.AppImage`. An AppImage needs FUSE 2; if it will
  not start, install your distribution's `libfuse2` package.

**Upgrading from TZ Power System Composer.** The desktop app was renamed Conductor. Quit
the old app before you first open Conductor: on that first launch Conductor copies the old
app's settings, port and browser storage, so your remembered columns and unsaved drafts
carry over, and it asks you to quit the old app if it is still open. On Windows the new
installer replaces the old app. On Linux an update from within the app
replaces the AppImage; an AppImage you download yourself sits beside the old one. On
macOS `Conductor.app` installs beside `TZ Power System Composer.app`: once Conductor has
opened and shows your data, delete `TZ Power System Composer.app` from Applications.

**Git.** Conductor keeps every version of a network in git, and the app carries none: it
uses the git you have installed. Windows needs [Git for Windows](https://gitforwindows.org),
and a Linux machine almost always has git. On macOS, `/usr/bin/git` is only a stub until the
Command Line Tools are installed (`xcode-select --install`); the app also reads your login
shell's PATH, so a Homebrew git is found; the first start of a new app version can take a
few seconds longer while it reads that PATH. Without git the app still starts, but each
network keeps a single version and the pages that show history say that git is not on the
path. Install git and restart the app: the app finds it at that start, and the networks
already stored are taken into git.

**Updating.** The app checks for a new version when it starts and every 4 hours. On Windows
and in an AppImage it downloads the update in the background and installs it when you next
quit, unless a run is queued or running; then the download waits for a later quit. macOS
cannot update an unsigned app in place: the app tells you a newer release exists, and
opens its page so you can download the new `.dmg` and replace the app. The repository is
private, so the check uses your own GitHub CLI login (`gh auth login`); the app reads the
token when it checks and never stores it. Without `gh`, or when logged out, the app does not
fail: **Help → Releases Page** opens the releases for a manual download.

**Channels.** The app follows stable releases. To follow a stream of pre-releases too,
choose **Help → Update Channel → Release Candidate**, **Beta** or **Nightly**. Each channel
takes its own pre-releases and the stable releases, never another label's. On choosing a
channel the app offers that channel's newest build, even when it is older than the one you
run. A pre-release build starts on its own channel. The choice is kept by the app, not in
the Conductor config.
A nightly is built for Windows, Linux and macOS each night that `main` has moved and the
backend's tests pass on all three.

Only one Conductor can use `~/tz-ps-conductor` at a time. If `tz-ps-conductor serve` is
running on it, the app says so and quits; close the other one and open the app again. Logs
are in `~/tz-ps-conductor/logs`; **Help → Open Logs** opens that folder, and the app offers
it when the backend stops unexpectedly or fails to start. See [`desktop/README.md`](desktop/README.md) for more, and
for building the app.

## Local development

This is a monorepo: a Python `backend/`, a React `frontend/` and an Electron `desktop/`. Cross-cutting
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
  environment, and dependencies. It installs a suitable Python itself (3.13,
  named in `backend/.python-version`; the backend also runs on 3.14), so no separate
  Python is needed. Install it via uv's
  [installation instructions](https://docs.astral.sh/uv/getting-started/installation/).
- [**Node.js**](https://nodejs.org/) 22.18 or later (23.6 or later on the 23 line; CI
  uses 22) and [**pnpm**](https://pnpm.io/) 12 — the frontend's runtime and package
  manager. The root `make install` and `make dev` need them; only a backend-only
  setup run through `make -C backend` does without.
- [**Docker**](https://www.docker.com/) — optional, only to build and run the
  full-stack image from the root `Dockerfile`.

### Getting started

```bash
git clone https://github.com/transition-zero/tz-ps-conductor.git
cd tz-ps-conductor

make install    # set up both sides
make dev        # both dev servers; open http://localhost:5173
```

`make install` runs each subproject's install. The backend half runs `uv sync`
(creating `backend/.venv/` with the backend and its dev tools) and installs the
repo-wide git hooks — ruff, mypy, biome, secret scanning and the GitHub Actions pin
check on `pre-commit`, and the `Signed-off-by` trailer every commit needs on
`prepare-commit-msg` (see [`CONTRIBUTING.md`](CONTRIBUTING.md)). They then run on every commit; the first commit also fetches the
TruffleHog binary (see [Secret scanning](#secret-scanning)). The frontend half installs
the shared SDK in `frontend-sdk/`, then the app's packages. Run the whole thing even if
you only intend to work on one side — the backend is what wires up the shared git hooks.

`make dev` starts the API on :8080 and the frontend on :5173, and Ctrl-C stops both.
A second `make dev` on the same machine finds those ports taken, so run `make
servers-stop` first: it stops an earlier `make dev` and the `make docker-postgresql`
containers, and leaves a port alone when another program holds it.
**Use http://localhost:5173** — the frontend proxies the API's paths through to the
backend, so the app and its data share an origin. Port 8080 serves the API alone.
Point the proxy elsewhere with `VITE_API_PROXY_TARGET`.

Common tasks are exposed as make targets. The root ones span both sides; the rest run
from a subproject or with `make -C <subproject> <target>`:

| Command | Description |
| --- | --- |
| `make install` | Set up both subprojects, hook included. |
| `make dev` | Run both dev servers, with PyPSA only. `make dev CALLIOPE=1` also installs the Calliope framework. `make dev TZ_HIGHSPY=1` also installs the private `tz-highspy` build. |
| `make servers-stop` | Stop an earlier `make dev` and the `make docker-postgresql` containers, so either can take ports 8080, 3000 and 5173 again. |
| `make lint` | Run all pre-commit hooks over the repo. |
| `make test` | Run both test suites. |
| `make check` | `lint`, `test`, and the frontend's `typecheck` and `build`. |
| `make -C backend test` | Run the test suite with pytest. |
| `make -C backend coverage` | Run the tests with coverage reporting. |
| `make -C backend maintainability` | Score each source file's maintainability index. |
| `make -C backend registry` | Regenerate the PyPSA component registry. |
| `make -C backend serve` | Start the HTTP API alone, outside Docker. |
| `make -C frontend dev` | Start the frontend dev server alone. |
| `make -C frontend check` | Lint, typecheck, test, build and mock-check the frontend. |
| `make -C frontend lint` | Biome: lint, format and import order (`lint-fix` applies them). |
| `make -C frontend typecheck` | Typecheck with `tsc`. |
| `make -C frontend test` | Run the test suite with Vitest (`test-watch`). |
| `make -C frontend-sdk api` | Regenerate the SDK from `contracts/openapi`; refresh the app. |
| `make -C frontend build` | Production build to `frontend/dist/`. |

See [`backend/README.md`](backend/README.md) and [`desktop/README.md`](desktop/README.md)
for each side's layout and details.

### Run it in Docker

The root `Dockerfile` builds the whole app:

```bash
docker build -t tz-ps-conductor .
docker run --rm -p 8080:8080 -v tz-ps-data:/data tz-ps-conductor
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
and its API on one port (`tz-ps-conductor serve`). Set `TZ_PS_CONDUCTOR_MODE=api` to serve
the API alone (`tz-ps-http`), under the same `/api` paths and on the same storage, for
example behind a frontend hosted elsewhere. A frontend on another origin also needs that
origin in `http_server.allowed_origins`, so pass a config that names it. An unset or empty
`TZ_PS_CONDUCTOR_MODE` is `app`, which serves both, and a value other than `app` or `api`
stops the container before it serves.

It builds the frontend, assembles the release wheel as `make -C backend release` does
(versioned `0.0.0+local` unless `--build-arg VERSION=…` says otherwise), and installs
that wheel alone, with git, on a slim Python image. Both modes write the demo project at
their first start on an empty `/data`, and `TZ_PS_CONDUCTOR_SEED=0` switches that off; see
[The demo project](#the-demo-project). The image ships its own config,
`deploy/config.git.json`: storage under
`/data` with every version kept in git, listening on `0.0.0.0:8080`, and logs to the
console and to `/data/logs/tz-ps-conductor.log`. The solver's output also reaches the
console, so `docker logs` shows it; each run's own copy is on its page's Log tab. To
change the config, for example to the
non-versioned warehouse, mount a replacement and point `TZ_PS_CONDUCTOR_CONFIG` at it
(`-v ./my-config.json:/app/my-config.json -e TZ_PS_CONDUCTOR_CONFIG=/app/my-config.json`),
or pass the JSON itself in that variable.

**An image with another step package:** a workflow run uses only the steps the image
installs, which decision 7 of #1439 settled. The image installs the release wheel alone, so
it carries the built-in steps. To add a package of your own, build an image from this one:

```dockerfile
FROM tz-ps-composer:<version>
USER root
RUN pip install --no-cache-dir my-cost-steps==1.2.0
USER 10001:10001
```

A workflow whose code calls a step the server does not install is refused when a run
starts, with 422 `step-not-available`, before anything runs. Such a workflow can only come
from a save in Python, or from an image that lost a package.

**A PostgreSQL image:** `--build-arg DATABASE=postgresql` builds an image without git,
with the PostgreSQL driver and DuckDB's `postgres` extension. Its config,
`deploy/config.postgresql.json`, names no database, so the container stops at start until
you pass a config that names `storage.warehouse_settings.url`, and the password in `PGPASSWORD`
(`-e PGPASSWORD=…`). [A PostgreSQL warehouse](backend/README.md#a-postgresql-warehouse)
lists what the database needs. Any other value of `DATABASE` stops the build.

To try that image on your machine, run `make docker-postgresql`. It starts PostgreSQL 18
in a container named `conductor-db`, builds the image and serves it on
http://localhost:8080/. `POSTGRES_DATA` sets the host folder for the database's files
(default `.context/postgres`), and `POSTGRES_PASSWORD` sets the password (default
`conductor`). Ctrl-C stops the app; the database keeps running.
`make docker-postgresql-stop` removes the database container and keeps its folder.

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

The same import through the API, with the container above and its `Demo` project:

```bash
curl -s -F file=@backend/tests/fixtures/example_3.nc \
  'localhost:8080/api/projects/Demo/networks:import?name=example_3&format=pypsa-netcdf'
curl -s localhost:8080/api/imports/<id>    # repeat until "status" is "succeeded" or "failed"
```

The upload answers 202 with the import's `id`, and a `Location` header that points to
`/api/imports/<id>`. The project, the name and the file format are checked before the
file is stored: a missing project is 404, a name that is in use is 409, and a format that
the server cannot import is 422 `unknown-file-format`. `network_files` in
`GET /api/capabilities` lists the formats. A file that the format cannot read does not fail the
upload. The import fails, and `GET /api/imports/<id>` gives `failure_reason`
`network-file-unreadable` with the reader's `error`. When the import succeeds,
`network` holds the new network and `warnings` holds the reader's warnings.

## Contributing

- [`CONTRIBUTING.md`](CONTRIBUTING.md) — how to get set up, what a change needs, and how
  to get it merged. Every commit needs a `Signed-off-by` trailer, which `make install`
  adds for you.
- [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) — the Contributor Covenant, and where to
  report a problem.
- [`SECURITY.md`](SECURITY.md) — how to report a vulnerability, and what is in scope.
- [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE) — Apache 2.0, and the copyright notice.

## Licence

Conductor is licensed under Apache-2.0. Some examples, test data and generated files are
adapted from other projects under their own licences:

- the notebooks in `docs/examples/pypsa/`, from PyPSA under CC-BY-4.0;
- some test data in `backend/tests/fixtures/`, from PyPSA, SciGRID, OpenStreetMap, AEMO,
  Renewables.ninja and Calliope. Two Renewables.ninja series there are for
  non-commercial use only (CC-BY-NC-4.0);
- the generated PyPSA registry and models in `backend/libs/tz_ps_pypsa/`, from PyPSA
  under MIT, and the generated Calliope registry in `backend/libs/tz_ps_calliope/`, from
  Calliope under Apache-2.0. [`NOTICE`](NOTICE) credits both.

[`REUSE.toml`](REUSE.toml) records the licence of each of these files whose licence we
know, and [`LICENSES/`](LICENSES) holds the licence texts. Files whose rights are not yet
settled have no entry in `REUSE.toml`; #2832 tracks them. The README in each of those
folders names the source of each file and what we changed.

## Continuous integration

A pull request, and a push to `main`, runs the backend's tests on Linux with the oldest
Python the backend supports (3.13), only when it touches `backend/` or `contracts/`. The
Calliope tests run in a shard of their own on that leg alone; every other leg installs no
Calliope. Windows, macOS and the newer Python (3.14) run in the nightly, and gate the
nightly release. A PR from this repository labelled `windows` or `macos` also runs the
backend's tests on Windows or on GitHub's macOS runner, with 3.13 and without Calliope.

A pull request runs the PostgreSQL scenarios only when it changes the warehouse, the
durable runner, the test fixtures or the lock file. It runs the Calliope tests only when it
changes a Calliope file, the lock file or `backend/pyproject.toml`. Label the PR
`postgresql` or `calliope` to run either anyway. The registry, release-manifest and
grammar drift checks run on a PR only when it changes a file they read, and every night
before the nightly release. A push to `main` runs everything. When a newer push arrives,
the older run is cancelled. A failure on `main` opens an issue labelled `main-tests` and
posts to Slack.

## Releases

A release is one run of the **Release** workflow (`release.yml`) from `main`, started by
hand with the part of the version to bump (the first release is `0.1.0`). It computes the
next version from the newest release tag `vX.Y.Z`, builds the wheel, and calls
`desktop.yml` to build the desktop app on Windows, Linux and macOS (Apple silicon). Only
when every build has passed, it creates the release `vX.Y.Z` with all the files at once,
so a failed build leaves no tag. The release then calls the Pages deploy, and deletes the
version's release candidates and betas, with their tags.

**Pre-releases.** The same workflow with `prerelease` set to `rc` or `beta` publishes a
GitHub pre-release on its own update channel, also from `main` only. The bump is still from the
newest release, and the number counts on from the last of that label on that version:
after `v1.2.3`, `bump=minor prerelease=rc` gives `v1.3.0-rc.1`, then `v1.3.0-rc.2`, and a
later `bump=minor` with no pre-release gives `v1.3.0`. The wheel is `1.3.0rc1` (or
`1.3.0b1`). A pre-release deploys no Pages.

```bash
gh workflow run release.yml --ref main -f bump=minor -f prerelease=rc
```

**Signing.** Only the `sign-mac` job in `desktop.yml` signs and notarizes the macOS app,
on the self-hosted Mac. It names the `release` environment, which holds the signing
secrets and admits only `main`. A dry run from `main` signs and notarizes the
macOS app but publishes nothing. A dry run from another branch builds it unsigned on
GitHub's macOS runner.

The **Nightly release** workflow (`nightly-release.yml`) runs at 03:00 UTC, or by hand.
It plans tonight's version from the newest release and skips when `main` has not moved
since the last nightly. It then runs the backend's tests on Linux with every Python the
backend supports (3.13 and 3.14), and on Windows and the self-hosted Mac with 3.13; see
[Continuous integration](#continuous-integration). Only when every one passes does it build
the wheel and the desktop app for Windows, Linux and macOS. A failure, or a Mac that is
offline as the nightly starts, releases nothing that night and opens or updates the issue
labelled `nightly-tests`, which the next passing night closes. A passing night publishes a
pre-release `vX.Y.(Z+1)-nightly.YYYYMMDD`, posts the notes to Slack when
`SLACK_NIGHTLY_WEBHOOK_URL` is set, then deletes the nightlies older than the newest 7,
with their tags.

**What a release carries.** The wheel and the sdist, and for each OS what `desktop.yml`
keeps as the artifact `desktop-app-<OS>`:

| OS | Installer | Blockmap | Update metadata |
| --- | --- | --- | --- |
| Windows | `tz-ps-conductor-X.Y.Z-win-x64.exe` | `….exe.blockmap` | `latest.yml` |
| Linux | `tz-ps-conductor-X.Y.Z-linux-x64.AppImage` | inside the AppImage | `latest-linux.yml` |
| macOS | `tz-ps-conductor-X.Y.Z-mac-arm64.dmg` | `….dmg.blockmap` | `latest-mac.yml` |

The updater in the app reads these files, so the release is the update feed. A
pre-release carries its label's names instead (`rc.yml`, `beta-linux.yml`,
`nightly-mac.yml` and so on), and the app reads those from the release it picks for its
channel. A nightly also carries copies named `latest*.yml` for apps from before the release
candidate and beta channels, which read only those names from the newest pre-release of any
label. A release candidate or a beta never carries them, so such an app never installs one. `desktop.yml` fails a build whose metadata is missing or names another
version.

**Dry run.** Both workflows take `dry_run`, and a dry run may start from any branch. It
builds and smoke-tests the wheel and every desktop target, and creates no release, tag,
Slack post or prune. A nightly dry run runs the backend's tests first and builds only if
they pass, as a scheduled night does, and never touches the `nightly-tests` issue. The installers and
metadata stay as workflow artifacts for 14 days.

```bash
gh workflow run release.yml --ref <branch> -f bump=patch -f dry_run=true
gh workflow run nightly-release.yml --ref <branch> -f dry_run=true
```

**After a release,** check that:

- the release page lists the wheel, the sdist, and the three installers, two blockmaps and
  three `latest*.yml` files above, and is marked Latest;
- `latest.yml` names the version just released;
- an installed app on Windows or Linux finds it under **Help → Check for Updates**, and a
  Mac offers the page of the new `.dmg`.

Every desktop job writes the installer, installed and Python sizes to its job summary.
While the repository is private every in-place update is a full download. Once it is
public, a user who installed a nightly that has since been pruned gets one full download
for their next update, since the updater needs the old release's blockmap for a partial
one.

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
- **`frontend-sdk/src/generated/`** — the typed HTTP client, TanStack Query hooks, MSW
  handlers and faker factories that Orval projects from `contracts/openapi`, compiled
  by the frontend. Generated by `make -C frontend-sdk api`. The `Frontend SDK` workflow
  regenerates it and fails on any difference, so it cannot drift from the contract.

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
