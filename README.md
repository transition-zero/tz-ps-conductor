<img src="frontend/public/favicon.svg" alt="Conductor logo" width="80">

# Conductor

[![Backend](https://github.com/transition-zero/tz-ps-conductor/actions/workflows/backend-main.yml/badge.svg?branch=main)](https://github.com/transition-zero/tz-ps-conductor/actions/workflows/backend-main.yml?query=branch%3Amain)
[![Frontend](https://github.com/transition-zero/tz-ps-conductor/actions/workflows/frontend.yml/badge.svg?branch=main)](https://github.com/transition-zero/tz-ps-conductor/actions/workflows/frontend.yml?query=branch%3Amain)
[![Lint](https://github.com/transition-zero/tz-ps-conductor/actions/workflows/lint.yml/badge.svg?branch=main)](https://github.com/transition-zero/tz-ps-conductor/actions/workflows/lint.yml?query=branch%3Amain)

**Conductor is a desktop and web app for building models of power systems, solving them
with [PyPSA](https://pypsa.org), and keeping every version.**

![Opening a network, solving it, and reading the results as charts and on a map](docs/images/demo.gif)

## Download

| Windows | macOS (Apple silicon) | Linux |
| --- | --- | --- |
| [Installer (`.exe`)](https://github.com/transition-zero/tz-ps-conductor/releases/download/v1.0.0-rc.2/tz-ps-conductor-1.0.0-rc.2-win-x64.exe) | [Disk image (`.dmg`)](https://github.com/transition-zero/tz-ps-conductor/releases/download/v1.0.0-rc.2/tz-ps-conductor-1.0.0-rc.2-mac-arm64.dmg) | [AppImage](https://github.com/transition-zero/tz-ps-conductor/releases/download/v1.0.0-rc.2/tz-ps-conductor-1.0.0-rc.2-linux-x86_64.AppImage) |

These are version 1.0.0-rc.2. Every version, and the Python wheel, is on the
[Releases page](https://github.com/transition-zero/tz-ps-conductor/releases).

Each installer carries its own Python. Install [git](https://git-scm.com) too, or each
network keeps only its latest version. The installers are unsigned, so Windows and macOS
warn on the first open; [Installing](desktop/README.md#installing) says how to get past
that, and how updates work.

## Quickstart

1. Install and open Conductor. The first start writes a project named `Demo`.
2. On **Home**, open the **dispatch** network: wind and diesel meeting a day's demand.
3. Select **Solve**, then **Solve** in the dialog. It takes a few seconds.
4. Select **View results**, then **Visualisation** for the dispatch and prices as charts.

[The demo project](backend/README.md#the-demo-project) describes both demo networks. To
bring in a PyPSA network of your own, select **New network**, then **Load a model**, and
choose its `.nc` file.

Without the desktop app, install the wheel with
[uv](https://docs.astral.sh/uv/getting-started/installation/):

```bash
curl -LO https://github.com/transition-zero/tz-ps-conductor/releases/download/vX.Y.Z/tz_ps_conductor-X.Y.Z-py3-none-any.whl
uv tool install ./tz_ps_conductor-X.Y.Z-py3-none-any.whl
tz-ps-conductor serve
```

`vX.Y.Z` is the release's tag. A pre-release's wheel spells its version as Python does, so
`v1.0.0-rc.2` ships `tz_ps_conductor-1.0.0rc2-py3-none-any.whl`.

It opens http://127.0.0.1:8080/ and keeps its data under `~/tz-ps-conductor`.
[Running a release](backend/README.md#running-a-release) has the flags, the storage
layout, nightly builds and PostgreSQL; [Run it in Docker](backend/README.md#run-it-in-docker)
builds and runs the image.

## What it does

- **Build a network.** A network describes a power system: its buses, generators, loads,
  lines, storage and the hours it runs over. Build it in the app, import a PyPSA file, or
  write it from Python.
- **Solve it.** Conductor hands the network to [PyPSA](https://pypsa.org), which works out
  the cheapest way to run the system, or to build and run it. Read the results in tables,
  charts and on a map.
- **Keep every version.** Each saved change and each solve is a numbered version, so any
  earlier state of a network can be opened, copied or solved again.

It runs on one laptop with no other service, and the same code runs against a cloud
database and object store.

![PyPSA's SciGRID model of the German grid on the map: 585 buses, clustered where they are close](docs/images/map.png)

| Results as charts | Components and their time series | Constraints as expressions |
| --- | --- | --- |
| ![The results of a solve: the objective, curtailment and dispatch over a year](docs/images/results.png) | ![The components table, with a bus's hourly price in the side panel](docs/images/components.png) | ![Three custom constraints, each written as an expression](docs/images/constraints.png) |

## Documentation

The [wiki](https://github.com/transition-zero/tz-ps-conductor/wiki) holds:

- [Walkthroughs](https://github.com/transition-zero/tz-ps-conductor/wiki/Walkthroughs):
  PyPSA's examples built and solved step by step in the app, from a two-zone market to
  capacity expansion and unit commitment.
- [A glossary](https://github.com/transition-zero/tz-ps-conductor/wiki/Glossary) of the
  power system and PyPSA terms they use.
- [The expression language](https://github.com/transition-zero/tz-ps-conductor/wiki/Expression-Language)
  for custom constraints and statistics.
- [How Conductor is built](https://github.com/transition-zero/tz-ps-conductor/wiki/Architecture).

Example notebooks for the Python library are in [`docs/examples/`](docs/examples/).

## Support

Conductor is beta software, maintained by TransitionZero and provided as is under the
Apache-2.0 licence, with no warranty and no service level. We support the newest release
and the newest nightly build only: a fix goes to `main` and ships in the next of each, and
no older release gets one.

- **A bug or a feature request:** open an
  [issue](https://github.com/transition-zero/tz-ps-conductor/issues), saying which version
  you run and how to reproduce it.
- **A question:** start a
  [discussion](https://github.com/transition-zero/tz-ps-conductor/discussions).
- **A security problem:** report it privately, as [`SECURITY.md`](SECURITY.md) says, and
  never in an issue.

## Develop it

This is a monorepo: a Python `backend/`, a React `frontend/`, the API client it uses in
`frontend-sdk/`, and an Electron `desktop/`. `contracts/` holds the OpenAPI contract both
sides are built from, and `docs/specs/` the committed designs.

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

make install    # every subproject, and the git hooks
make dev        # both dev servers; open http://localhost:5173
make check      # lint, tests, typecheck and build: what every change must pass
```

Run `make install` at the root even to work on one side: the backend's half installs the
git hooks, including the one that adds the `Signed-off-by` trailer every commit needs.

### Where to read more

- [`CONTRIBUTING.md`](CONTRIBUTING.md) — how to set up, what a change needs, every make
  target, CI, secret scanning and releases.
- [`backend/README.md`](backend/README.md) — the server: configuration, storage, the HTTP
  API, Docker and durable jobs.
- [`desktop/README.md`](desktop/README.md) — the desktop app: installing, updates, and
  building it.
- [`GLOSSARY.md`](GLOSSARY.md) — the words the code uses.
- [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) — the Contributor Covenant, and where to
  report a problem.
- [`SECURITY.md`](SECURITY.md) — how to report a vulnerability, and what is in scope.

## Licence

Conductor is licensed under Apache-2.0; see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
Some examples, test data and generated files are adapted from other projects under their
own licences:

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
