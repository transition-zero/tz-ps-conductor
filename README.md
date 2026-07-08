## Transition Zero Power System Composer

[![Backend](https://github.com/transition-zero/tz-ps-composer/actions/workflows/backend.yml/badge.svg?branch=main)](https://github.com/transition-zero/tz-ps-composer/actions/workflows/backend.yml?query=branch%3Amain)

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

This is a monorepo: a Python `backend/` and a (forthcoming) `frontend/`. Cross-cutting
config (CI, pre-commit, this README) lives at the repo root; stack-specific tooling
lives in each subproject.

### Prerequisites

- [uv](https://docs.astral.sh/uv/) — manages the backend's Python version, virtual
  environment, and dependencies. Install it via uv's
  [installation instructions](https://docs.astral.sh/uv/getting-started/installation/).
- Git.

### Getting started

```bash
git clone https://github.com/transition-zero/tz-ps-composer.git
cd tz-ps-composer

# Backend: install dependencies and wire the git pre-commit hook.
make -C backend install
```

`make -C backend install` runs `uv sync` (creating `backend/.venv/` with the backend
and its dev tools) and installs the repo-wide pre-commit hook — ruff, mypy, secret
scanning, and the GitHub Actions pin check. The hook then runs on every commit; the
first commit also fetches the TruffleHog binary (see [Secret scanning](#secret-scanning)).

Common backend tasks are exposed as make targets — run them from `backend/` or with
`make -C backend <target>`:

| Command | Description |
| --- | --- |
| `make -C backend lint` | Run all pre-commit hooks over the repo. |
| `make -C backend test` | Run the test suite with pytest. |
| `make -C backend coverage` | Run the tests with coverage reporting. |
| `make -C backend maintainability` | Score each source file's maintainability index. |

See [`backend/README.md`](backend/README.md) for the full backend layout and details.

**Frontend** — tooling is not set up yet; setup instructions will be added when the
frontend stack lands.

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
