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

## Local development

This is a monorepo: a Python `backend/` and a React `frontend/`. Cross-cutting
config (CI, pre-commit, this README) lives at the repo root; stack-specific tooling
lives in each subproject. Two further root directories are shared by both sides:
`examples/` (input CSVs for sample PyPSA networks, extracted from the PyPSA docs
notebooks) and `contracts/` (the generated OpenAPI schemas — see
[Generated artefacts](#generated-artefacts)).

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
  environment, and dependencies. It installs a suitable Python itself (3.11 to 3.13),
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
| `make dev` | Run both dev servers. |
| `make lint` | Run all pre-commit hooks over the repo. |
| `make test` | Run both test suites. |
| `make check` | `lint`, `test`, and the frontend's `typecheck` and `build`. |
| `make -C backend test` | Run the test suite with pytest. |
| `make -C backend coverage` | Run the tests with coverage reporting. |
| `make -C backend maintainability` | Score each source file's maintainability index. |
| `make -C backend registry` | Regenerate the PyPSA component registry. |
| `make -C backend openapi` | Regenerate the OpenAPI component schemas from the registry. |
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

## Previews

Add the `preview` label to a pull request to deploy it to its own Cloud Run service. The
PR gets one comment with the preview's URL and the commit it was built from. Each push
redeploys it, and removing the label or closing the PR deletes it.

Open the URL in a browser and sign in with your TZ Google account. No other account can
open a preview.

A preview starts with the sample project and keeps nothing. When it has no requests for
up to 15 minutes, the instance shuts down: its data is lost, and a solve still running
stops. The next visit starts a fresh, seeded instance.

A draft PR onto a feature branch is not deployed; mark it ready, or target `main`.

The one-off Google Cloud setup and the repository variables are in the header of
`.github/workflows/preview.yml`.

## Generated artefacts

Two files are generated, committed, and never hand-edited:

- **`backend/src/tz_ps_composer/registry/pypsa.gen.json`** — the component registry:
  every PyPSA component type with its fields, types, units, defaults, and
  input/output status. Generated by `make -C backend registry`, which reads the
  pinned PyPSA version from the `registry` dependency-group in
  `backend/pyproject.toml` and fetches the component definition CSVs from the
  PyPSA repository at that tag. PyPSA itself is never installed — the pin exists
  so Dependabot proposes version bumps.
- **`contracts/openapi/components.gen.yaml`** — per-component-type OpenAPI schemas
  (`BusInput`, `GeneratorUpdate`, …) projected from the registry by
  `make -C backend openapi`. Only input fields are included; components with no
  input fields (e.g. SubNetwork, which PyPSA derives) are omitted.

Both carry a content hash and a provenance header, so a PyPSA version bump becomes a
reviewable diff: bump the pin, run the two make targets, and commit the changes. The
matching `registry-check` / `openapi-check` targets regenerate and fail on any
difference, so drift is caught rather than trusted.

A third is generated and committed on the same terms:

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
