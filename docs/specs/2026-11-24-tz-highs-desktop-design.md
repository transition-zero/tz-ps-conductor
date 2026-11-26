# TZ-HiGHS in the desktop app

## Intent

Every desktop build (nightly, release, PR and local) ships TZ-HiGHS, TransitionZero's
fork of HiGHS, in place of upstream HiGHS, so desktop users get its HiPO and crossover
speed-ups. TZ-HiGHS and Conductor go public together; until then the TZ-HiGHS release
lives in the private `transition-zero/TZ-HiGHS-prep`.

## Goals, non-goals, anti-goals

- Goal: the payload's `highspy` is `tz-highspy` 1.0.0 (HiGHS 1.16.0) with
  `tz-highspy-extras`, on macOS arm64, Linux x64 and Windows x64.
- Goal: switching to the public `TZ-HiGHS` repo at launch is a change of repo name in
  the pins and the removal of the token.
- Non-goal: the server, the Docker image and the backend's uv lock. They keep upstream
  `highspy`; `serve.sh`'s `TZ_HIGHSPY=1` stays the developer route. Locking TZ-HiGHS
  for everything is follow-up work after launch.
- Non-goal: Gurobi, designed separately.
- Anti-goal: a build that silently ships upstream HiGHS. A missing token or asset fails
  the build.

## Approaches

- **A. Pinned GitHub release assets, downloaded with a token until launch (chosen).**
  Pins sit beside the Python pins in `payload.ts`; the hashes survive the move to the
  public repo. Costs a CI secret and repo access for local builders until launch.
- B. The Artifact Registry index `serve.sh` uses. Rejected: needs GCP sign-in in CI and
  ties the public repo to TZ's GCP project.
- C. TZ-HiGHS as the locked `highspy` in `backend/uv.lock`. Rejected for now: every
  `uv sync` would resolve a private URL. Revisit after launch.

## Design

1. `desktop/scripts/payload.ts` gains a TZ-HiGHS pin per payload key: the release repo,
   the tag `v1.0.0`, and each wheel's asset name and SHA-256 (from the release's asset
   digests).
2. A pinned asset downloads through the GitHub API asset endpoint
   (`Accept: application/octet-stream`) with `Authorization: Bearer $GH_TOKEN` when
   `GH_TOKEN` is set, and anonymously otherwise. It lands in the same download cache and
   passes the same hash check as `fetchPinned`. A local build sets the token with
   `GH_TOKEN=$(gh auth token) make -C desktop package`.
3. After the locked requirements and the workspace wheels install: uninstall
   `highspy` and `highspy-extras` from the payload's Python, then install the two
   TZ-HiGHS wheels with `--no-deps`.
4. A check after the install fails the build unless `importlib.metadata` finds the
   `tz-highspy` distribution and neither upstream distribution, and `highspy.Highs()`
   accepts `solver=hipo`.
5. TZ-HiGHS's `LICENSE.txt` and `THIRD_PARTY_NOTICES.md` ship inside its wheels'
   `dist-info`, which the payload keeps. If a wheel lacks them, the builder raises it as
   an open item rather than fetching them from the source tree.
6. CI: a fine-grained personal access token with read-only **Contents** access to
   `transition-zero/TZ-HiGHS-prep`, stored as the repository secret `TZ_HIGHS_TOKEN`
   (and as a Dependabot secret of the same name, so Dependabot PRs still build), passed
   as `GH_TOKEN` to the payload step of `.github/workflows/desktop.yml`. The owner
   creates the token.
7. Tests: `desktop/tests/payload.spec.ts` covers the authenticated download (header sent
   when the token is set, not sent otherwise) and a hash mismatch, at the module's
   exported boundary, as it does for `fetchPinned`.
8. `desktop/CLAUDE.md` gains a trap: until launch, a payload build needs `GH_TOKEN` with
   access to `TZ-HiGHS-prep`.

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

## At launch

Change the pins' repo to `transition-zero/TZ-HiGHS`, delete `TZ_HIGHS_TOKEN` and the
`GH_TOKEN` wiring, and remove the `desktop/CLAUDE.md` trap.
