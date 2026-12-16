# SBOM for each release

Issue #3169. Each release and each nightly pre-release publishes a software bill of
materials (SBOM) for the wheel and for each desktop installer, so a reader can list what a
release contains, and check it against a new vulnerability, without rebuilding it.

## Decisions

The owner made these decisions on 2026-12-09.

1. **The format is CycloneDX JSON, spec version 1.5.** uv exports only CycloneDX, and 1.5
   is the version uv writes. pnpm is asked for 1.5 too, so every input and output has
   one version.
2. **The tools are the ones the build already has, plus one script of our own.**
   `uv export --format cyclonedx1.5` reads `backend/uv.lock`, `pnpm sbom --prod` reads
   each npm lock, and `backend/ci_scripts/sbom.py` merges them and writes the file. No new
   dependency or action is added. Syft, cdxgen and cyclonedx-py were considered. Each
   needs a merge step of its own for the npm packages, CPython and Electron, and each
   adds a tool to install and keep up to date.
3. **Nightlies get SBOMs as well as releases.** `SECURITY.md` names the newest nightly as a
   supported version, and the nightly runs the SBOM steps and their check every day.

## What each SBOM lists

| SBOM | Source | Lists |
| --- | --- | --- |
| `<wheel>.cdx.json` | `make -C backend release-sbom` in `build-wheel.yml` | the packages `uv.lock` pins for the released members and the `postgresql` extra; the production npm packages of `frontend/`, which the wheel bundles |
| `<installer>.cdx.json` | the `Write an SBOM for each installer` step of `.github/actions/desktop-build` | every Python distribution installed in the payload; CPython; the production npm packages of `frontend/` and `desktop/`; Electron |

- **An installer's SBOM reads the payload, not the lock.** The payload replaces upstream
  `highspy` and `highspy-extras` with the TZ-HiGHS wheels
  (`desktop/scripts/payload.ts`, step 3b), so the lock names packages the installer does
  not carry. The script runs with the payload's own Python and reads what it has
  installed.
- **TZ-HiGHS is named for where it comes from.** Its wheels come from the TZ-HiGHS
  GitHub release, not from PyPI, so each gets the purl
  `pkg:generic/transition-zero/<name>@<version>`, TransitionZero as supplier, and a `vcs`
  reference to the repository. The upstream package it replaces, `highspy` or
  `highspy-extras` at the HiGHS release that the local version label names
  (`1.0.0+highs1.16.0`), is a nested component, which Dependency-Track matches advisories
  against, and the `pedigree.ancestors` entry. The script fails when the version names no
  HiGHS release.
- **The repository's own packages are left out.** The SBOM's `metadata.component` stands
  for them: the `tz-ps-*` Python distributions, and an npm package that pnpm reports
  with a `file:`, `link:` or `workspace:` version.
- **Each component carries its type, name, version and purl, and a `bom-ref` equal to
  its purl.** A TZ-HiGHS component also carries the fields above. The dependency graph
  is not kept. uv and pnpm each write one, but the two graphs do not join, and the issue
  asks only for each locked dependency's version.
- **The npm lists follow each `package.json`'s `dependencies`, as installed on the
  build machine.** So a list can name a build tool that the bundle does not contain, and
  names only the platform packages that the machine installed. `--lockfile-only` would
  instead list every platform's packages.
- **The DuckDB `postgres` extension is not listed.** It is not a Python or npm package,
  and the signed Mac build leaves it out.
- **The macOS zip gets no SBOM of its own.** It holds the same app as the dmg, and
  `fixed_name_installers.py` likewise counts only `.exe`, `.dmg` and `.AppImage` as
  installers.

## Checks

- `sbom.py` fails when a tool's output is not CycloneDX JSON, lists no component, or
  names a component without a version or a purl. uv marks its CycloneDX export as
  experimental and CI does not pin uv, so a change to that output fails the build
  instead of shipping a wrong SBOM.
- `sbom.py check` runs in the publishing job of `release.yml` and `nightly-release.yml`,
  before `gh release create`. It fails when a wheel or an installer has no
  `<name>.cdx.json` beside it, or when that SBOM fails the rules above.
- `backend/tests/test_sbom.py` runs the script with a fake `uv` and `pnpm` on `PATH`.
  `backend/tests/test_release_workflow.py` checks that the workflows run each step in
  order and upload the SBOMs.
