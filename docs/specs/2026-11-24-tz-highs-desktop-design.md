# TZ-HiGHS in the desktop app

## Intent

Every desktop build (nightly, release, PR and local) ships TZ-HiGHS, TransitionZero's
fork of HiGHS, in place of upstream HiGHS, so desktop users get its HiPO and crossover
speed-ups. The wheels come from the public `transition-zero/TZ-HiGHS` release, so a
build needs no token.

## Goals, non-goals, anti-goals

- Goal: the payload's `highspy` is `tz-highspy` 1.0.0 (HiGHS 1.16.0) with
  `tz-highspy-extras`, on macOS arm64, Linux x64 and Windows x64.
- Non-goal: the server, the Docker image and the backend's uv lock. They keep upstream
  `highspy`; `serve.sh`'s `TZ_HIGHSPY=1` stays the developer route. Locking TZ-HiGHS
  for everything is follow-up work after launch.
- Non-goal: Gurobi, designed separately.
- Anti-goal: a build that silently ships upstream HiGHS. A missing asset or a hash
  mismatch fails the build.

## Approaches

- **A. Pinned GitHub release assets (chosen).** Pins sit beside the Python pins in
  `payload.ts`.
- B. The Artifact Registry index `serve.sh` uses. Rejected: needs GCP sign-in in CI and
  ties the public repo to TZ's GCP project.
- C. TZ-HiGHS as the locked `highspy` in `backend/uv.lock`. Rejected for now: it
  changes the server and the Docker image too. Revisit after launch.

## Design

1. `desktop/scripts/payload.ts` gains a TZ-HiGHS pin per payload key: each wheel's
   download URL in the `v1.0.0` release and its SHA-256 (from the release's asset
   digests).
2. A pinned wheel downloads with `fetchPinned`, as the Python archive does, into the
   same download cache and through the same hash check.
3. After the locked requirements and the workspace wheels install: uninstall
   `highspy` and `highspy-extras` from the payload's Python, then install the two
   TZ-HiGHS wheels with `--no-deps`.
4. A check after the install fails the build unless `importlib.metadata` finds the
   `tz-highspy` distribution and neither upstream distribution, and `highspy.Highs()`
   accepts `solver=hipo`.
5. TZ-HiGHS's `LICENSE.txt` and `THIRD_PARTY_NOTICES.md` ship inside its wheels'
   `dist-info`, which the payload keeps. If a wheel lacks them, the builder raises it as
   an open item rather than fetching them from the source tree.

## Installer file names

The installers and their update metadata are named `tz-ps-conductor-${version}-${os}-${arch}.${ext}`,
not `tz-ps-composer-…`: `artifactName` in `desktop/electron-builder.yml`, and the README's
download examples and file table. The update metadata names the file it points at, so
installed apps update across the rename. The Linux `executableName`, the `publish` repo
(GitHub redirects the old name) and the NSIS `guid` stay as they are.

## Left to the builder

- Whether the install step uses `uv pip uninstall` or `python -m pip uninstall`, to
  match the rest of `payload.ts`.
- linopy's `package_version("highspy")` raises for the `tz-highspy` distribution, but
  only on the MPS route for CBC and GLPK, which the payload does not ship. Note it in
  the PR; no change.
