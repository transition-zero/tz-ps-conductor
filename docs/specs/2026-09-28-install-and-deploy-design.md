# Install and deploy: one package, one process, previews on demand

Date: 2026-09-28

Builds on the HTTP API (`tz_ps_http`), the composition root
(`tz_ps_composer.dependencies`), the config document, and the frontend SPA as it stands
after the project-management stack (#328 → #332).

## Why

Today the only way to run Composer is a checkout: `make install` needs uv, Node, pnpm
and git, and `make dev` runs two servers on two ports. There is no published package,
the backend wheel carries no frontend, port 8080 serves no app, and the only deployment
artifact is a backend-only Dockerfile that nothing builds or runs. A modeller cannot
install Composer, and a reviewer cannot open a branch's frontend without checking it
out.

This design gives three things:

1. **One install.** `uv tool install` or `pip install` of the wheel attached to a
   GitHub release puts the backend, the PyPSA framework and solver, and the built
   frontend on a machine, and `tz-ps-composer serve` runs them as one process on one
   port, with defaults that need no config file.
2. **One preview.** A member of `software-team` comments `/preview` on a pull request
   and it gets its own instance on Cloud Run, seeded with sample data, with the URL
   posted on the PR.
3. **One image for a live release later.** The same image that serves a preview can
   serve a live backend with a persistent git warehouse, with the frontend served by it
   or from GitHub Pages. The knobs both need are built here; the hosting is #458's.

## Scope

In: the published distribution and how it is assembled; the `tz-ps-composer` command
and its defaults; serving the SPA and the API from one origin with the API under
`/api`; the release workflow; the preview workflow and image; the two build-time knobs
and one config key that keep the live shape a workflow away; the tests.

Out, and where it goes:

| Not here | Because | Owner |
| --- | --- | --- |
| Hosting the live release | Needs authentication first; see **A live release** | #458, after the auth decision |
| Authentication and tenancy | The app has neither; a public API with neither is not a product | its own design |
| Per-lib publishing | One distribution is the decision; see **Rulings** | not planned |
| Publishing to PyPI | Publishing there makes the package open source; see **Rulings** | later, as one more step of the release workflow |
| A changelog or release notes | Version is the tag; notes are the GitHub release's default | later, if wanted |
| Persistent preview data | A preview is ephemeral by decision | not planned |

## Rulings

Ruled by the owner during design, in order.

1. **Modellers install from a GitHub Release asset.** The repository is private, and so
   is the package: the release workflow attaches the wheel and sdist to the `vX.Y.Z`
   GitHub release, which only people with access to the repository can see. Publishing
   to PyPI would make the package open source, so it waits; when it comes, it is one
   more step after the smoke test.
2. **The bare minimum of published projects.** One distribution, `tz-ps-composer`, and
   no others. The workspace's libs stay separate for development and are not
   published one by one.
3. **The API moves under `/api`.** The SPA and the API share an origin, and the browser
   route `/projects/{project}` and the API path `/projects/{project}` are the same
   string today, which only works because in-app navigation never requests a page URL.
4. **Previews run on Cloud Run, one per PR, only when a `software-team` member comments
   `/preview`**, ephemeral and seeded on start. A preview is private: IAP on the Cloud Run
   service lets in only the organisation's Google accounts (owner, 2026-10-03).
5. **No git means the non-versioned warehouse**, chosen automatically and announced at
   start, not a hard error.
6. **Releases are a dispatched workflow with a chosen bump** (`major`, `minor`,
   `patch`), which computes the next version from the newest tag, builds and
   smoke-tests the wheel, and only then tags and releases.
7. **The live shape is frontend on GitHub Pages and backend as the image with a git
   warehouse on a persistent disk.** Designed now, built later.

## What ships

One distribution, `tz-ps-composer`, one wheel, one sdist, attached to a GitHub release.
Its one extra, `postgresql`, adds the PostgreSQL driver; the wheel installs the git
database without it. The wheel
holds every shipped import package from the workspace: `tz_ps_composer`,
`tz_ps_models`, `tz_ps_ports`, `tz_ps_datawarehouse`, `tz_ps_duckdb_filesystem`,
`tz_ps_local_objectstore`, `tz_ps_runner`, `tz_ps_durable_runner`, `tz_ps_http`,
`tz_ps_pypsa`, `tz_ps_reader_pypsa`, `tz_ps_solver_pypsa`, and a new package
`tz_ps_app`. `tz_ps_testing` stays out: it is dev-only and import-linter already
forbids shipped code from importing it. PyPSA and HiGHS are plain dependencies, because
"everything a modeller needs" includes solving.

**`tz_ps_app`** is a new workspace member at `backend/libs/tz_ps_app`, distribution
name `tz-ps-app` inside the workspace. It holds the `tz-ps-composer` console script,
the outer ASGI app that mounts the API and serves the frontend, the `seed` command, and
the built frontend under `tz_ps_app/static/`. In the layers contract it sits above
`tz_ps_http` and `tz_ps_composer`, and it is the only package that may import both.
Its `static/` directory is gitignored. `make -C frontend build` followed by the new
root target `make bundle` fills it, so `uv run tz-ps-composer serve` in a checkout
serves whatever was last built. With no build present, `/` answers a one-line page
saying to run `make bundle`, and the API is unaffected.

**The release manifest.** The workspace stays as it is for development, and the wheel
is built from a generated release project. `backend/ci_scripts/generate_release_manifest.py`
reads every member's `pyproject.toml` and writes `backend/release/pyproject.toml`:

- `dependencies` is the union of the members' third-party dependencies, with every
  workspace reference dropped and every member extra the composer path needs folded in
  (`tz-ps-datawarehouse[sqlite]` becomes `sqlalchemy` and `alembic`);
- `[project.entry-points]` is the union of the members' entry points, so frameworks,
  file loaders and solvers are discovered from one wheel exactly as they are from
  many;
- `[project.scripts]` carries `tz-ps-composer` and `tz-ps-http`;
- `[tool.hatch.build.targets.wheel] packages` lists every member's `src/<package>`
  directory, relative to `backend/`;
- there is no `version`. The release workflow stamps it.

`backend/tests/test_release_manifest.py` pins that the committed manifest equals the
generator's output, the same pattern as the registry and OpenAPI drift checks, so a
dependency added to a member without regenerating fails CI rather than shipping a
wheel that cannot import. `make release-manifest` regenerates it and
`make release-manifest-check` is the CI target.

Two things this deliberately does not do. It does not publish the libs individually,
and it does not make `tz-ps-composer-backend` the published name: that project's
dependencies are workspace references that mean nothing outside the checkout.

## The command and its defaults

The console script is `tz-ps-composer`. With no arguments it prints usage. Two
subcommands exist in this design, and the entry point is a plain `argparse` parser so
later ones need no redesign.

**`tz-ps-composer serve [--root PATH] [--port N] [--no-open]`** starts one uvicorn
process serving the API and the frontend, prints the URL, and opens the browser unless
`--no-open` is given. `--root` sets the storage root for that run without writing a
config file, so two datasets can run side by side. `--root` and `--port` are applied
for the run through `TZ_PS_COMPOSER_CONFIG`: laid over `~/tz-ps-composer/config.json`
when that file exists, used alone when it does not, and refused (exit 2) when the
variable is already set, because an explicit deployment document wins over a flag.
Everything else is a default:

| Setting | Default | Today |
| --- | --- | --- |
| Root directory | `~/tz-ps-composer` | `~/tz_ps_composer` |
| Config file | `~/tz-ps-composer/config.json` | `~/tz_ps_composer/config.json` |
| Warehouse | git when `git` is on the path, else non-versioned, announced at start | git, `GitNotInstalledError` without it |
| Log file | `~/tz-ps-composer/logs/tz-ps-composer.log`, INFO, rotated at midnight | none unless configured |
| Console log | WARNING | WARNING |
| Host | `127.0.0.1` | `0.0.0.0` |
| Port | 8080 | 8080 |

The root directory rename is safe now: nobody outside the team holds data in the old
location, and `backend/scripts/serve.sh` already points dev checkouts elsewhere. The
`DEFAULT_ROOT_PATH` and `DEFAULT_CONFIG_DIRECTORY` constants change, and the config
document's structure does not.

The git fallback lives in the composition root and nowhere else. `build_warehouse`
in `dependencies.py` reads `StorageConfig`; when the document names no
`warehouse_kind` and `shutil.which("git")` is `None`, the root passes
`WarehouseKind.NON_VERSIONED` in explicitly and logs one WARNING naming the choice and
the reason. The storage library's rule that construction never guesses is untouched: it
still raises `GitNotInstalledError` when asked for git without git. A document that
names `git` explicitly still gets the error, because the person asked for it.

"Names" is read from `model_fields_set`, never from the value: `StorageConfig`
defaults `warehouse_kind` to `GIT`, so a validated model cannot tell an omitted field
from an explicit `"git"`. `get_config` validates the raw section, which is what keeps
`model_fields_set` to the keys the document gave. Rebuilding the model from a dump
first would lose that. The file log default below reads `file` the same way.

The file log default is resolved in the composition root, not in `LoggingConfig`:
`tz_ps_composer.dependencies.build_logging_config` fills a `FileLoggingConfig` at
`<root>/logs/tz-ps-composer.log`, at INFO, when the document does not name `file`, and a
document that sets `"file": null` turns it off. `LoggingConfig` itself stays free of
storage knowledge, and its `file` field still defaults to `None`. The lifespan already
configures logging before anything else runs, so the file catches startup.

`HttpServerConfig.host` defaults to `127.0.0.1`. The container config file sets
`0.0.0.0` explicitly, as it does now.

**`tz-ps-composer seed`** creates one sample project holding one small solvable PyPSA
network, and does nothing when the project already exists. It is what previews run at
start, and it is useful on a laptop too.

`tz-ps-http`, `backend/scripts/serve.sh` and the root `make dev` stay as they are. A
developer working on the frontend wants Vite's hot reload, not the built bundle.

## One origin, API under `/api`

The contract's server URL becomes `http://localhost:8080/api`. The operation paths do
not change, so `/projects` is still `/projects` in the document, in the generated SDK
and in every problem `type`. On the server, `tz_ps_http.build_app` includes its router
with `prefix="/api"`. `root_path` is not used, because it would change the OpenAPI
document FastAPI generates and break the check that compares it with the contract both
ways. `/api/docs` and `/api/openapi.json` keep the interactive docs reachable.

The generated SDK's default base URL, `VITE_API_BASE_URL` in `client.ts`, changes from
empty to `/api`. Vite's dev proxy forwards `/api` alone, replacing the list derived
from the contract's path roots; `apiPathRoots` in `spec.ts` goes with it, since its
only caller was the proxy.

`tz_ps_app.build_app` takes the API app from `tz_ps_http.build_app` and adds the
frontend to it as plain Starlette routes, after the API's own, so an API path always
matches first and none of them enters the OpenAPI document:

- `static/assets/` is mounted at `/assets` and served at the hashed paths with
  `Cache-Control: public, max-age=31536000, immutable`;
- a catch-all `GET /{path:path}` answers `static/index.html` with
  `Cache-Control: no-cache`, so a reload on `/projects/acme` lands in the router. It
  never matches a path under `/api`, so an unknown API path is the API's own 404
  problem document, a method mismatch stays 405, and a trailing slash still redirects,
  exactly as on the bare API;
- a missing `static/` directory answers the build hint at `/` and a 404 elsewhere.

Those routes live in `tz_ps_app`, so `tz_ps_http` keeps no knowledge of the frontend,
and the API app's own tests keep running against it unchanged apart from the prefix.

## The release workflow

`.github/workflows/release.yml` runs on `workflow_dispatch` from `main` with two inputs:
`bump`, a choice of `major`, `minor` or `patch`, and `dry_run`, a boolean, off by
default. A run that is not a dry run refuses to start from any other branch.

1. **Compute the version.** `backend/ci_scripts/next_version.py` reads the remote's
   `v*` tags and bumps the newest `vX.Y.Z`: `0.1.0` when there is none, whatever the
   bump. A nightly tag (`vX.Y.Z-nightly.YYYYMMDD`) is not a release and is ignored.
2. **Build and smoke-test**, in the reusable `.github/workflows/build-wheel.yml`, which
   takes the version as its one input:
   1. `make -C frontend install`, then `make bundle` builds the frontend and copies
      `frontend/dist/` into `tz_ps_app/static/`.
   2. `make -C backend release-manifest-check`, so a stale manifest stops the release
      before anything is built. Then `make -C backend release VERSION=X.Y.Z` stages the
      release project in `backend/build/release/`: the manifest with the version stamped
      in, every member's `src/` package, and the static bundle. `uv build` there
      produces one wheel and one sdist in `backend/build/release/dist/`. Nothing in the
      repository carries a version.
   3. `make -C backend release-smoke` installs the wheel with `pip` into a fresh
      virtualenv, runs `tz-ps-composer serve --no-open --root <tmp>`, and checks that
      `/` answers the frontend's index (HTML, not the `make bundle` hint) and that
      `/api/projects` lists the reserved project. This is the only test that the wheel
      is complete: a missing entry point, a lost static file or a dependency the
      manifest dropped are invisible to the workspace tests.
   4. The wheel and sdist are uploaded as the workflow artifact
      `tz-ps-composer-X.Y.Z`.
3. **Tag and release.** `gh release create vX.Y.Z` with the wheel and sdist, at the
   commit the workflow ran on, with GitHub's generated notes. The release is created as
   a draft and published once every asset is attached, and a draft makes no tag. A
   failed build, smoke test or upload therefore leaves no tag, and the next attempt
   computes the same number.

With `dry_run`, the workflow stops after step 2, and the artifact is the result. That
is how the workflow itself, and any packaging change, is exercised from a branch without
releasing: a dispatch from a branch runs that branch's copy of the workflow, though
GitHub offers a workflow for dispatch only once it exists on the default branch.

**Installing a release.** The repository is private, so a release asset needs a GitHub
account with read access to the repository. The [GitHub CLI](https://cli.github.com),
logged in with `gh auth login`, downloads it:

```bash
gh release download vX.Y.Z --repo transition-zero/tz-ps-composer --pattern '*.whl'
uv tool install ./tz_ps_composer-X.Y.Z-py3-none-any.whl
```

`uv tool install` puts `tz-ps-composer` on the path in an environment of its own, and
fetches a supported Python when the machine has none. Installing a later wheel the same
way replaces the earlier one. `pip install ./tz_ps_composer-X.Y.Z-py3-none-any.whl` into
a virtualenv works too. A private repository's asset URL
(`https://github.com/.../releases/download/...`) answers 404 even to a request carrying a
token, and the API's asset endpoint needs an `Accept` header no installer sends, so
`uv tool install <URL>` waits for a public home: PyPI, or a public repository.

### Nightly releases

`.github/workflows/nightly-release.yml` runs on a schedule at 03:00 UTC, after the
nightly routine, and on `workflow_dispatch` with one input, `dry_run`, off by default. A
run that is not a dry run refuses to start from any other branch than `main`. It builds
with the same `build-wheel.yml` as a release, so the build and smoke test exist once.

1. **Plan.** The newest release comes from `next_version.py --bump none`, which prints
   the newest plain `vX.Y.Z` itself, or `0.0.0` before the first release.
   `backend/ci_scripts/nightly_release.py` then reads the remote's tags with the commit
   each points at, and prints the plan:
   - the version `X.Y.Z+nightly.YYYYMMDD` and the tag `vX.Y.Z-nightly.YYYYMMDD`, from
     the UTC date. PEP 440 has no nightly segment, so the wheel takes a local version
     and the tag a pre-release suffix. GitHub marks the nightly a pre-release, but the
     wheel's local version sorts after `X.Y.Z`, so pip shown both picks the nightly;
   - `skip`, when the newest nightly (by date) already points at the commit the run is
     on, so a night when `main` has not moved builds, publishes and prunes nothing;
   - `prune`, the nightlies beyond the newest 7, counting tonight's. Only a tag of the
     nightly form can be named, so a plain `vX.Y.Z` is never touched.

   A second nightly for a date that already has one, at another commit, fails the plan.
   That happens only on a dispatch after `main` moved the same day. A dry run passes
   `--dry-run`, which lifts that refusal, since it publishes nothing.
2. **Build and smoke-test** with `build-wheel.yml` and the planned version, as a release
   does. The artifact is `tz-ps-composer-X.Y.Z+nightly.YYYYMMDD`.
3. **Publish.** `gh release create vX.Y.Z-nightly.YYYYMMDD --prerelease` with the wheel
   and sdist, as a release is: no `--draft`, so a failed upload leaves no draft behind
   and no tag. A pre-release is never the repository's latest release, so
   `gh release download` with no tag still answers the newest `vX.Y.Z`.
4. **Prune.** Once tonight's is published, each nightly in `prune` is deleted with
   `gh release delete --cleanup-tag`, which removes its tag too.

With `dry_run`, the workflow stops after step 2. A dry run plans against the commit it
was dispatched from, so a dispatch from a branch builds unless that commit already holds
the newest nightly.

A nightly installs like a release, from its tag:

```bash
gh release download vX.Y.Z-nightly.YYYYMMDD --repo transition-zero/tz-ps-composer --pattern '*.whl'
uv tool install ./tz_ps_composer-X.Y.Z+nightly.YYYYMMDD-py3-none-any.whl
```

## Previews on Cloud Run

A member of the team `software-team` deploys any open pull request, draft or not, by
commenting exactly `/preview` on it, and removes its preview by commenting exactly
`/preview stop`. Closing or merging a PR removes its preview while the PR carries the
`preview` label. `.github/workflows/preview.yml` triggers on `issue_comment` (type
`created`) and `pull_request_target` (type `closed`) only, so a push, a label added by
hand and a draft marked ready start nothing. Both events run the copy of the file on
`main`, never the PR's own.

The workflow has four jobs. `plan` runs `backend/ci_scripts/preview_plan.py` from `main`
with no secret. It reads the PR through the API for its head commit, state and head
repository, because an `issue_comment` payload carries none of them. It maps the comment,
which must be exactly `/preview` or `/preview stop` after trimming ASCII whitespace, or the
close, to `deploy`, `teardown` or `none`, and derives every name below from the PR number
and the head commit. `authorise` is the only job in the environment `preview`, whose
deployment branch policy allows only `main`. It mints a token from an organisation-owned
GitHub App that holds only Members: read, looks up the commenter's membership of
`software-team`, and reacts to the comment with eyes when accepted or thumbs-down when
refused, naming the reason in the run's summary: not a member, not an active member, PR
closed, or PR from a fork. `deploy` and `teardown` hold the Google credentials and add a
rocket reaction when they finish. A deploy that finds its PR closed after adding the label
builds nothing and removes the preview as `teardown` does. It then adds a confused
reaction in place of the rocket, and posts one plain comment: "The preview was not
deployed: this PR closed before the deploy started, so its preview has been removed."
This covers a waiting teardown that a later deploy replaced, because GitHub keeps one
waiting job per queue. If `authorise`, `deploy` or `teardown` fails, its last step posts a
PR comment linking to the run, because a failure in `authorise` leaves the command comment
with no reaction at all. A PR from a fork is never deployed.

The `preview` label is a status the workflow sets: a preview is up or being deployed.
`deploy` adds it before it builds and reads the PR's state again afterwards, so a PR
closed in between deploys nothing. A deploy that fails before the image push begins
removes a label it added. A teardown removes the label after it deletes the service and
images. A close tears down only a PR that carries the label, and a member's
`/preview stop` clears a preview whose label was removed by hand.

**A preview is private** (Ruling 4). The service is deployed with
`--no-allow-unauthenticated --iap`: IAP sits on the Cloud Run service itself, with no
load balancer, and the IAP service agent
`service-PROJECT_NUMBER@gcp-sa-iap.iam.gserviceaccount.com` is the only invoker,
granted `roles/run.invoker` on the service. `roles/iap.httpsResourceAccessor` on the
service goes to `domain:` the repository variable `PREVIEW_ACCESS_DOMAIN`
(`transitionzero.org`), so a reviewer opens the URL in a browser and signs in with a TZ
Google account. The SPA and the API share that one origin, so nothing else is needed.
IAP uses a Google-managed OAuth client, which serves only accounts inside the project's
organisation, so the project must be in it. There is no public opt-in. The plan script
reads the project number from `GCP_WORKLOAD_IDENTITY_PROVIDER`, whose resource name
starts `projects/PROJECT_NUMBER/`, to name the service agent, and refuses a provider
that does not.

**Where previews run.** Previews run in the shared project `model-builder-dev`, in
`europe-west4`, until #648 moves them to a project of their own. The deployer's
project-level `roles/run.admin` and `roles/iap.admin` also reach every other Cloud Run
service and IAP setting in `model-builder-dev`. Only `preview.yml` on
`main` can get those roles, because the provider below admits no other file or ref, and
`.github/CODEOWNERS` gives `preview.yml` and `preview_plan.py` to `@transition-zero/software-team`,
whose review a ruleset on `main` requires. The first step of `deploy` and of `teardown`,
before any PR code runs in that job, rebuilds the action and every name the job acts on
from the event, the command, the PR number and the repository variables, and fails when a
plan output differs.
The project's Terraform, in `transition-zero/scenario-builder-infra`, owns a shared
Workload Identity pool named `github`. Previews use a pool of their own, `tz-ps-composer`,
made by the header's commands and outside that Terraform, whose provider admits only
`preview.yml` on `refs/heads/main`. The setup commands keep their placeholders, so the
move repeats them with the new project and deletes the pool with no change to that
repository.

**Dormant until set up.** The workflow reads five repository variables:
`GCP_PROJECT_ID`, `GCP_REGION`, `GCP_WORKLOAD_IDENTITY_PROVIDER`,
`GCP_SERVICE_ACCOUNT` and `PREVIEW_ACCESS_DOMAIN`. While any is unset, `plan` names the missing ones in its job
summary and succeeds, and no job reaches Google Cloud. The App's client id
(`PREVIEW_APP_CLIENT_ID`) and private key (`PREVIEW_APP_PRIVATE_KEY`) are an
environment variable and secret of `preview`, not repository ones, so a workflow on
another branch cannot read them. Until they are stored, a command fails at the token step
and deploys nothing.

**The image.** A multi-stage `Dockerfile` at the repository root replaces
`backend/Dockerfile`:

1. a Node stage runs `make -C frontend install` and `make -C frontend build`;
2. a uv stage assembles the wheel exactly as the release does, with the version
   `0.0.0+pr<number>.<sha>`;
3. a slim runtime stage installs that wheel and nothing else but `git`, without which a
   config that leaves `warehouse_kind` unset falls back to the non-versioned warehouse
   with only a warning.

`deploy/config.git.json`, moved from `backend/deploy/`, sets host `0.0.0.0`, root `/data`
and `warehouse_kind: GIT`, and the Dockerfile declares `VOLUME ["/data"]`, so one image
is hosted anywhere by mounting storage at `/data` (owner, 2026-10-03). Everything the
app keeps is under that root: the warehouse, the run store, the object store and the
logs. The server runs as an unprivileged user with a fixed UID and GID, `10001:10001`
(owner, 2026-10-03, strict from the start), which owns `/data` in the image, so a named
volume works as it is. A host folder must be owned by, or writable for, UID 10001, or the
container is run with `--user` matching the folder's owner; otherwise start-up stops
with a permission error naming the folder. git trusts `/data` and the directories below
it whoever owns them, and nothing else. It logs to the console at INFO and to
`/data/logs/tz-ps-composer.log`. A preview on Cloud Run runs the same config: git works
on the instance's own disk, and the console log is what Cloud Run collects. The
entrypoint runs `tz-ps-composer seed` before `serve` when `TZ_PS_COMPOSER_SEED` is set;
seeding is safe to repeat, so a scale-to-zero restart, which wipes the disk, comes back
seeded too. Another config, such as the non-versioned warehouse, is a whole document in
`TZ_PS_COMPOSER_CONFIG`. `TZ_PS_COMPOSER_MODE` chooses what the container serves
(owner, 2026-10-03): `app`, the default, runs `tz-ps-composer serve` for the frontend
and its API; `api` runs `tz-ps-http` for the API alone, under the same `/api` paths. The
entrypoint checks the value before it seeds, so a mistyped mode changes nothing.

**On an accepted `/preview`,** for an open PR from a branch in this repository, draft or
not (no pull request event starts the workflow, so there is no draft guard):

1. build the image from the head commit `plan` read at the repository root, with
   `--build-arg VERSION=0.0.0+pr<number>.<short sha>`. The build runs before the job
   authenticates, so no credentials file is in the build context;
2. authenticate through Workload Identity Federation, so GitHub holds no
   service-account key, and push the image to
   `REGION-docker.pkg.dev/PROJECT/tz-ps-composer/tz-ps-composer-pr-<number>`, tagged
   `pr-<number>` and the head commit's SHA. Each PR has its own image name, so a
   teardown deletes every image the PR pushed, including those of earlier commits;
3. deploy the Cloud Run service `tz-ps-composer-pr-<number>` from the SHA tag, running
   as the service account `tz-ps-composer-preview`, which holds no role: maximum one
   instance because the job store and the DBOS database are SQLite, minimum zero,
   4 GiB memory and 1 vCPU, `TZ_PS_COMPOSER_SEED=1`, `--no-allow-unauthenticated
   --iap`, and `--no-cpu-throttling`, which is instance-based billing. A solve runs
   in-process after its `POST` returns, and request-based billing throttles the CPU
   outside requests (#458, R7). The instance still scales to zero when idle;
4. grant the IAP service agent `roles/run.invoker` on the service, and
   `domain:PREVIEW_ACCESS_DOMAIN` `roles/iap.httpsResourceAccessor` on it through
   `gcloud iap web add-iam-policy-binding --resource-type cloud-run`. Both are
   idempotent, so a redeploy repeats them harmlessly;
5. post or update one sticky comment on the PR (`marocchino/sticky-pull-request-comment`,
   header `preview`) with the URL, the SHA it was built from, the domain to sign in
   with, and that data is lost when the instance shuts down.

**Memory, lifetime and cost** (owner, 2026-10-03). Cloud Run's filesystem is in memory,
so everything under `/data` counts against the instance's memory; 4 GiB is the most
1 vCPU allows. Nothing is persistent: the data lives as long as the instance. An
instance with no requests shuts down after up to 15 minutes, which also ends any solve
still running, and the next request starts a fresh, seeded one. At 4 GiB and 1 vCPU
with instance-based billing, a running preview costs roughly $0.09 to $0.12 an hour,
and nothing while scaled to zero.

**On an accepted `/preview stop`, or a close of a PR that carries the label:** delete the
service, delete the PR's image package from the registry, delete the sticky comment and
remove the label. A service or package that does not exist is skipped, and so is a label
the PR does not carry.

The `deploy` and `teardown` jobs of one PR share one concurrency group, so they run one
at a time and a teardown never races a deploy. A running job is never cancelled. Only one
job waits behind it, and a newer one replaces a waiting one. A run that skips both jobs
never joins the group, so it cannot replace a waiting teardown.

**One-off setup in Google Cloud**, recorded command by command in the workflow's header.
PROJECT is the project id, PROJECT_NUMBER its number, REGION the region, and DOMAIN the
Google Workspace domain whose accounts open previews:

1. Enable `run`, `artifactregistry`, `iamcredentials`, `sts` and `iap` on the project,
   and create the IAP service agent (`gcloud beta services identity create --service
   iap.googleapis.com`).
2. Create the Docker repository `tz-ps-composer` in Artifact Registry, in REGION, with
   a cleanup policy: keep each `tz-ps-composer-pr-` package's newest version, which its
   service starts from, and delete other versions older than 7 days. A teardown
   already deletes a closed PR's images; the policy bounds what open PRs accumulate,
   since an image of about 460 MB passes the 0.5 GB free tier.
3. Create the Workload Identity pool `tz-ps-composer` and its OIDC provider
   `tz-ps-composer` for `https://token.actions.githubusercontent.com`, mapping
   `attribute.repository` and accepting only `assertion.repository ==
   'transition-zero/tz-ps-composer'` with an `assertion.job_workflow_ref` that equals
   `transition-zero/tz-ps-composer/.github/workflows/preview.yml@refs/heads/main`.
4. Create two service accounts: `tz-ps-composer-deployer`, which the workflow
   impersonates, and `tz-ps-composer-preview`, which the service runs as and which
   holds no role.
5. Grant the deployer:
   - `roles/iam.workloadIdentityUser` on itself, to the pool's principal set for this
     repository;
   - `roles/run.admin` on the project, which also lets it grant the IAP service agent
     `roles/run.invoker` on each service;
   - `roles/iap.admin` on the project, to set each service's IAP policy. Each deploy
     sets it on a service that did not exist before, so there is no narrower resource
     to grant it on;
   - `roles/artifactregistry.repoAdmin` on the `tz-ps-composer` repository. Writer is
     not enough, because a teardown deletes images;
   - `roles/iam.serviceAccountUser` on `tz-ps-composer-preview`.
6. Set the five repository variables with `gh variable set`, `PREVIEW_ACCESS_DOMAIN`
   to DOMAIN.
7. Create a GitHub App owned by `transition-zero` with no webhook and the one
   organisation permission Members: read, install it on the organisation, create the
   environment `preview` with a deployment branch policy that allows only `main`, and
   store the App's client id as the environment variable `PREVIEW_APP_CLIENT_ID` and its
   private key as the environment secret `PREVIEW_APP_PRIVATE_KEY`.

The `preview` label is in `.claude/skills/nightly/labels.tsv`; `labels.sh ensure`, which
the nightly and the PR steward run, creates it.

## A live release

The live shape is the backend as the release image, with a git-versioned warehouse on a
disk that persists. The frontend reaches the browser one of two ways: from that backend
on one origin, as `tz-ps-composer serve` already does, or as a static site on GitHub
Pages calling the backend cross-origin. Which one, and where the backend runs, is
#458's decision. This epic builds what either needs, and deploys nothing.

- **Frontend on Pages.** `.github/workflows/deploy-pages.yml` builds the SPA with
  `VITE_BASE_PATH=/tz-ps-composer/`, because Pages serves a project site under the
  repository name, and with `VITE_API_BASE_URL` set from the repository variable
  `PAGES_API_BASE_URL`, the API's full base URL with `/api`. `VITE_BASE_PATH` (default
  `/`) is Vite's `base`, and the router's `basepath` reads it back as
  `import.meta.env.BASE_URL`. The job copies `index.html` to `404.html`, so a reload on a
  deep route lands in the router, and publishes with the official Pages actions.
  - It runs as the `deploy-pages` job of `release.yml`, which `needs: release`, so a dry
    run deploys nothing. A person can also dispatch it to redeploy. A nightly does not
    deploy Pages: there is one site, and a nightly would replace the released frontend
    every night with code ahead of the live backend.
  - **It is dormant while `PAGES_API_BASE_URL` is unset.** It builds the site, keeps it
    as the `github-pages` artifact, says in the job summary why nothing was deployed,
    and succeeds. The variable stays unset until the backend is hosted behind
    authentication, because a Pages site from a private repository on GitHub's Team
    plan is public: access-controlled Pages needs Enterprise Cloud.
  - One manual step comes before the first deploy, and the workflow's header records
    it: enable Pages for the repository with "GitHub Actions" as the source.
- **Backend as the image.** The release workflow can push the image tagged with the
  release version too, so a live backend is a version pin rather than a separate
  build. For a Pages frontend the calls are cross-origin, so `HttpServerConfig` has
  `allowed_origins`, an empty list by default, and only a non-empty list adds CORS
  middleware in `tz_ps_http.build_app`. A live backend behind Pages names
  `https://transition-zero.github.io` there. Local, preview and same-origin live
  deployments leave it empty.
- **Same origin is the simpler live shape.** The backend already serves the SPA and the
  API from one process, so one authentication layer covers both and no CORS is needed.
  A cross-origin SPA behind an identity-aware proxy needs the proxy's session cookie sent
  cross-site, preflight requests let through the proxy, and a way to follow the proxy's
  sign-in redirect, which a `fetch` cannot. #458's research recommends this shape for the
  first live release, with the Pages deploy left dormant.
- **Where it runs.** A git warehouse needs a real filesystem with working file locks and
  a local disk for the SQLite stores, and exactly one process. #458 weighs the hosts.
  Two points from its research correct an earlier draft of this section:
  - Compute Engine's "declared container" (`create-with-container`, konlet) shut down on
    2026-07-31. A VM runs the image from cloud-init or a startup script instead.
  - Cloud Run with a Filestore volume is not safe as the code stands. Cloud Run mounts
    NFS without locks, SQLite does not support WAL on a network filesystem, and during
    a rollout old and new revisions run side by side.
- **What must land first.** The backend has no authentication and no tenancy, so a
  public site talking to a public API lets anyone create, solve and delete. The live
  release has a hard prerequisite of an identity-aware proxy in front of the host or
  authentication in the app. That decision is its own design.

## Tests

- **Manifest drift:** `test_release_manifest.py` pins the committed manifest against
  the generator, like the registry checks.
- **The outer app**, in `backend/libs/tz_ps_app/tests`: `/` serves the index; an
  unknown path serves the index; an asset path serves the asset with the immutable
  cache header; `/api/projects` reaches the API; a missing `static/` serves the build
  hint at `/`; a POST-only API route answers 405 to GET and a trailing-slash API path
  redirects, under the outer app.
- **Defaults**, in `backend/tests/test_dependencies.py`: the root path and config path
  constants; the log file location; the warehouse kind chosen with and without `git`,
  by monkeypatching `shutil.which`; an explicit `git` in the document still raises
  without git.
- **The prefix:** the BDD HTTP scenarios and `tests/steps/api_client.py` move to
  `/api` paths; the contract check keeps comparing the app's document with the contract
  both ways.
- **The CLI:** `serve --no-open` starts and answers `/`; `seed` twice leaves one
  project.
- **The wheel:** the release workflow's smoke step and the dry run, since only an
  installed wheel proves it is complete.
- **The release workflow:** `backend/tests/test_next_version.py` runs the version script
  over sets of tags, and `backend/tests/test_release_workflow.py` pins that nothing is
  released before the build and smoke test pass, nor on a dry run, nor off `main`.
- **The nightly:** `backend/tests/test_nightly_release.py` runs the plan script over sets
  of tags (the version, the skip, keeping exactly 7, never pruning a release), and
  `test_release_workflow.py` pins the same release guarantees for
  `nightly-release.yml`, plus the skip, the pre-release and pruning only after
  publishing.
- **The live-release knobs:** `frontend/src/router.test.tsx` renders the app under a
  base path; `libs/tz_ps_http/tests/test_cors.py` pins that no origin gets CORS headers
  by default and only a listed one does; the entry-point tests pin that both
  `__main__`s pass the configured list; `test_release_workflow.py` pins that
  `deploy-pages` follows a published release, never a nightly, builds under
  `/tz-ps-composer/` with `404.html`, and deploys nothing while `PAGES_API_BASE_URL`
  is unset. The deploy itself is exercised by a dispatch once it is on `main`.
- **The preview:** `backend/tests/test_preview_plan.py` runs the plan script over events,
  PR numbers, SHAs and unset variables, and `test_release_workflow.py` checks
  `preview.yml`'s structure: the two triggers, the comment filter, the membership check,
  nothing reaching Google Cloud while unconfigured, no draft guard, the label added before
  the build, credentials only through Workload Identity Federation and only after the
  build, the deploy flags, sign-in through IAP
  with only the IAP service agent as invoker and only the access domain let through, no
  public access anywhere, one sticky comment posted and deleted, and the teardown. The live
  behaviour is exercised by the first `/preview` comment from a member once the setup is
  done.

## The work, in order

1. **Record this design** in `docs/specs/2026-09-28-install-and-deploy-design.md`.
2. **API under `/api`:** contract server URL, router prefix, SDK base URL, Vite proxy,
   BDD steps. Contract change, both packages.
3. **`tz_ps_app` and the outer app:** the workspace member, the static handler, the
   build hint, the layers row, `make bundle`.
4. **`tz-ps-composer serve` and the defaults:** the console script, the root rename,
   host, the git fallback, the file log default, `--root`, `--no-open`.
5. **`tz-ps-composer seed`.**
6. **The release manifest** generator, the committed manifest and its drift test.
7. **The release workflow** with `bump` and `dry_run`, releasing to GitHub.
8. **The image:** the root Dockerfile, `deploy/config.json`, the seeding entrypoint.
9. **The preview workflow** and the Google Cloud setup.
10. **Live-release preparation:** `VITE_BASE_PATH`, `allowed_origins`, and the dormant
    `deploy-pages` job.
11. **Docs:** the README's getting-started for the installed package, the backend
    README's install and Docker sections, and its out-of-date results paragraph.

Steps 2 to 5 are one stack; 6 and 7 are a second; 8 and 9 depend on 3 and 6; 10 and 11
can follow any of them.

## What this leaves to a later part

- Hosting the live release, and the authentication it needs first.
- Publishing to PyPI: one more step after the smoke test, once the package may be open
  source.
- A `config` subcommand that prints the effective document and paths.
- Windows: the install works, and `git` detection uses the same `shutil.which`; a
  Windows leg for the smoke test is worth adding once the workflow is stable.
- Removing `tz-ps-http` as a second script, once nothing scripts the API alone.
- Windows: two processes logging to one root fight over the midnight rollover. Each
  holds the file open, the rename fails, and every later record prints a logging
  error, so a person running `serve` and a notebook on the same root will see it.
  Retention of rotated files (`backupCount`) is also unset.
- The release manifest (#351) must carry `tz_ps_app`'s hatch `artifacts` entry for
  `static/`, or the wheel ships without a frontend and shows the `make bundle` hint to
  someone who installed a release.
- The container (#353) logs to the console and to `/data/logs`, on the mounted
  storage.
