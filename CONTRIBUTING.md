# Contributing to Conductor

Thanks for your interest in Conductor. This guide says how to get set up, what the project
expects of a change, and how to get that change merged.

When you take part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## What Conductor is, and is not

Conductor is a data warehouse and an orchestration platform for energy modelling. A user
creates and edits a network, runs the optimisation, and reads the results. Conductor keeps
every version of a network, so a study can be reproduced or rerun under other assumptions.
It runs on one laptop with no external dependency, and it runs against a cloud database
and object store with the same code.

Conductor is not a modelling framework and not a solver. PyPSA and Calliope are the
frameworks it drives, and each one keeps its own maths. A change to how a network is
optimised belongs upstream in that framework. A change to how a network is stored,
versioned, composed or orchestrated belongs here.

Conductor is beta. The HTTP contract in `contracts/openapi` and the storage layout still
change between versions, and there is no deprecation window yet.

## Ways to contribute

Code is one way of several. Each of these is useful, and easier to start with:

- Build an example notebook under `docs/examples/`, and say what Conductor could not do.
- Triage an issue: reproduce a report, or cut an input down to the smallest one that still
  shows the problem.
- Improve a README, this guide, or a page under `docs/`.
- Report what happened when you imported a published model file.

## Getting set up

Conductor is a monorepo of five subprojects, each with its own toolchain, its own
`Makefile` and its own gates:

| Subproject | Holds | Toolchain |
| --- | --- | --- |
| `backend/` | The Python service: the API, the warehouse, the solver runners and the CLI. | uv, hatchling |
| `frontend/` | The React app the server and the desktop app serve. | pnpm, Vite, Biome |
| `frontend-sdk/` | The typed API client the frontend uses, generated from the contract. | pnpm, Orval, Biome |
| `desktop/` | The Electron shell that carries its own Python and runs the backend. | pnpm, electron-builder |

Install the prerequisites that [Prerequisites](README.md#prerequisites) in the README
lists: git, GNU Make, bash, curl, uv, Node.js, pnpm, and Docker if you want to build the
image. Then set the whole repository up and start the dev servers:

```bash
git clone https://github.com/transition-zero/tz-ps-conductor.git
cd tz-ps-conductor

make install    # every subproject, and the git hooks
make dev        # the API on :8080, the app on :5173
```

`make dev` starts the API on :8080 and the frontend on :5173, and Ctrl-C stops both.
It keeps its data in the checkout, and takes every other setting from
`~/tz-ps-conductor/config.json`, so `mcp.enabled` there turns MCP on.
[docs/mcp/quickstart.md](docs/mcp/quickstart.md) says how to connect a client.
A second `make dev` on the same machine finds those ports taken, so run `make
servers-stop` first: it stops an earlier `make dev` and the `make docker-postgresql`
containers, and leaves a port alone when another program holds it.
**Use http://localhost:5173** — the frontend proxies the API's paths through to the
backend, so the app and its data share an origin. Port 8080 serves the API alone.
Point the proxy elsewhere with `VITE_API_PROXY_TARGET`.

**Run `make install` from the repository root, even to work on one subproject.** It is the
backend's half that installs the shared git hooks, and one of those hooks adds the
sign-off trailer that CI requires. `make -C backend install` installs those hooks too.
Every other subproject's install target sets up that subproject alone, and installs no
hook.

The root `Makefile` holds only the targets that span the subprojects. Every other target
belongs to a subproject, and `make -C <subproject> <target>` runs it:

| Command | What it does |
| --- | --- |
| `make install` | Set every subproject up, and install the git hooks. |
| `make dev` | Start the backend and the frontend, with PyPSA only. `make dev CALLIOPE=1` also installs the Calliope framework. `make dev TZ_HIGHSPY=1` also installs the private `tz-highspy` build. |
| `make servers-stop` | Stop an earlier `make dev` and the `make docker-postgresql` containers, so either can take ports 8080, 3000 and 5173 again. |
| `make -C backend serve` | Start the HTTP API alone, outside Docker. |
| `make -C frontend dev` | Start the frontend dev server alone. |
| `make -C backend coverage` | Run the backend's tests with coverage reporting. |
| `make lint` | Run every lint and format check, over the whole repository. |
| `make test` | Run every test suite. |
| `make check` | `lint`, `test`, and each app's typecheck and build. |
| `make e2e` | Build the frontend and run the end-to-end suite in a browser. |

[`backend/README.md`](backend/README.md) and [`desktop/README.md`](desktop/README.md)
say more about each side.

## Reporting a bug

Search the open issues first. If the problem is new, open an issue that says:

- What you ran, and what happened instead of what you expected.
- The Conductor version or commit, your Python or Node version, and your OS.
- The smallest input that reproduces it. A network file cut down to the components that
  matter is worth far more than a large one. Say so if the model is not yours to share,
  and describe its shape instead.
- The log. `~/tz-ps-conductor/logs/tz-ps-conductor.log` holds it, and **Help → Open Logs**
  opens that folder in the desktop app.

For a security problem, do not open an issue. [`SECURITY.md`](SECURITY.md) says where to
send it.

## Proposing a change

A small fix can go straight to a pull request. For anything else, open an issue first and
agree the approach. That is much cheaper than finding out at review that the shape was
settled somewhere else.

Two decisions always come before the code:

- **A convention.** How config is read, which error type is raised, how a dependency is
  reached, how an object is constructed, which database or library is used. Present the
  options and their consequences, and let the maintainers choose. This holds even when one
  option looks obviously better: the point is that the choice is recorded and owned.
- **A design larger than one pull request.** Write it down as
  `docs/specs/YYYY-MM-DD-<topic>-design.md`, and commit that document with the work it
  describes, so a reviewer reads the design and the code together. A maintainer runs a
  feature larger than one pull request as an epic: one issue holds the design, and a
  sub-issue holds each part. If you are not a maintainer, describe such a feature in an
  issue instead.

## Making the change

### Branches and pull requests

Branch from `main`, and open a pull request back to `main`. Name a branch
`issue-<number>-<short-slug>`, or a short slug alone when there is no issue.

Keep a pull request to one subject. If you are not a maintainer, send each change as a
single pull request off `main`. A maintainer can split larger work into a stack: each rung
is a pull request onto the rung below, and the bottom rung merges to `main` first. Merge a
stack from the bottom up.

**To bring new work from `main` into a pull request under review, merge `main` into it. Do
not rebase it.** A rebase rewrites the commits a reviewer already read, and it detaches
the review threads they resolved. A pull request is squash-merged, so one commit reaches
`main` whatever the branch's own history looks like.

**Resolve a conflict yourself, and keep both sides.** Never settle one with `-X theirs` or
`-X ours`: the other side often carries a review fix that your side never saw.

### Sign your commits off

**Every commit needs a `Signed-off-by` trailer.** It certifies that you wrote the change,
or that you otherwise have the right to submit it under this project's licence. The full
text is the [Developer Certificate of Origin](DCO) 1.1 in this repository. There is no
separate contributor agreement to sign.

That licence is the [Apache License 2.0](LICENSE). Your contribution goes out under the
same terms as the rest of the project, and you keep the copyright in what you wrote.

The trailer names you, with an address you read:

```
Signed-off-by: Jane Developer <jane@example.com>
```

**You do not have to add it yourself.** `make install` installs a `prepare-commit-msg` git
hook that adds the trailer to every commit message that has none, from your configured
name and address. `git commit -s` adds one too, and the hook never adds a second.
`git commit --no-verify` does not bypass the hook: `--no-verify` skips the `pre-commit` and
`commit-msg` hook types, and not this one.

**Commit with your GitHub noreply address.** Anyone can read this repository's history:
the name and address of each commit's author and committer, and every line of its
message, `Signed-off-by` and `Co-authored-by` trailers included. Before your first commit
here, set git's address to the noreply one shown under your own GitHub **Settings >
Emails**. Copy it from there, as its form differs between accounts:

```bash
git config user.email "<your noreply address>"
```

An `author.email` or `committer.email` setting, or a `GIT_AUTHOR_EMAIL` or
`GIT_COMMITTER_EMAIL` variable, overrides that address. Check that both lines below show
the noreply address:

```bash
git var GIT_AUTHOR_IDENT
git var GIT_COMMITTER_IDENT
```

The hook signs off with the same address, so the trailer matches the author, as the DCO
check requires. You can also turn on **Block command line pushes that expose my email** on
that page. It checks a commit's author address, not the text of its message.

The DCO workflow checks every commit a pull request adds, and fails when one carries no
trailer. `scripts/check_dco.sh` runs the same check in a terminal:

```bash
scripts/check_dco.sh              # the commits this branch adds on top of origin/main
```

A repository variable, `DCO_REQUIRED_FROM_PULL_REQUEST`, turns the check on. It holds the
number of the first pull request that must carry a trailer. Every pull request numbered
below it is exempt whole, so no branch written before that day has to be rewritten. While
the variable holds nothing, the workflow reports that and asks nothing of any commit. The
gate reads a pull request number, which nobody can choose, and not a commit's author date,
which its author sets.

Name a number yourself to check a branch while the variable holds nothing:

```bash
DCO_REQUIRED_FROM_PULL_REQUEST=0 scripts/check_dco.sh
```

#### Repair a pull request that picked up an unsigned commit

Three routes make a commit that the git hook never sees:

- A clone where nobody ran `make install`.
- The **Commit suggestion** button in a GitHub review, which commits through the web
  interface.
- A bot that pushes through the API, such as the Copilot coding agent, or CodeRabbit when
  a reviewer asks it to write docstrings.

No later commit can add a trailer to an earlier one, so the only repair rewrites the
branch. **This is the one exception to the rule above against rebasing a pull request
under review.** The rebase replays your own commits and drops the merge commits, so a
conflict you resolved inside a merge of `main` is not replayed with them. Keep a branch
at the old tip, sign the branch off without moving it onto newer `main`, and push only
when nothing differs from that tip:

```bash
git branch before-signoff &&
git rebase --signoff "$(git merge-base HEAD origin/main)" &&
git diff --stat --exit-code before-signoff HEAD &&
git push --force-with-lease
```

Each step runs only if the one above it succeeded, so a rebase that stops on a conflict
never reaches the push. Finish or abort that rebase, then run the comparison again.

`git diff --stat --exit-code` exits non-zero and stops the push when the two commits hold
different trees, and names the files that differ. Each one holds a change that lived only
in a merge commit: apply that change again as a new commit, sign that one off too, and run
the comparison again. Name both commits, so an unrelated edit in your working tree cannot
read as a lost change. Compare against a branch and not against `ORIG_HEAD`, which a
`git reset` while you resolve a conflict moves. Delete the branch with
`git branch -D before-signoff` once the push succeeds.

`scripts/check_dco.sh` prints the rebase command when it fails. Where the branch is a rung
of a stack, cascade the branches above it afterwards.

### Commit messages

The subject line says what the change does, in the imperative, under about 70 characters,
and names its issue:

```
ISSUE 2238: Read a network's snapshot weightings at an earlier version
```

Use `NO-TICKET:` when there is no issue. The body says why. Do not put an issue identifier
in a comment or a docstring: the reason for a change belongs in its commit message and its
pull request, and the code has to stand on its own without them.

### Contributions a coding assistant wrote

A coding assistant is welcome here, and most of this repository's commits name one as a
co-author. Three rules hold:

- **You are the author, and the sign-off is yours.** It certifies that you have the right
  to submit what the assistant wrote, exactly as it does for what you wrote yourself. An
  assistant can reproduce a training example, which is one of the two ways a contribution
  turns out not to be yours to give. Read what it produces with that in mind.
- **Read and understand every line you submit.** A reviewer's time is the scarce thing
  here. Do not open a pull request you cannot explain.
- **Name the assistant.** Add a `Co-Authored-By` trailer. The sign-off hook joins its own
  trailer to that block and leaves yours alone.

### Code standards

Each subproject's `CLAUDE.md` holds the rules that only a change inside it can break, and
each `README.md` holds its layout. Read the one for the subproject you are working in.
[`backend/CLAUDE.md`](backend/CLAUDE.md) is the longest, and its **Naming** section is the
part a first change most often misses.

Across every subproject:

- **A name explains, so a comment does not have to.** A function is named with a verb
  (`build_network`, `load_results`). A boolean is named with a predicate (`is_`, `has_`,
  `can_`, `should_`). No abbreviation, no type in a name, and no noise word (`data`,
  `info`, `manager`, `helper`).
- **One word for one concept, across the whole repository.** Do not mix `fetch`, `get` and
  `retrieve` for the same operation.
- **A function does one thing, at one level of abstraction.** If its name needs "and",
  split it. Prefer two functions to a boolean flag argument.
- **Name a constant.** No magic number and no magic string.
- The backend is Python 3.13 or newer, formatted and linted with ruff, and typed to mypy's
  strict mode. The frontend is TypeScript, formatted and linted with Biome, and typed
  with `tsc`.

### The files an agent reads

Conductor is built with coding agents, and some files here are written for them rather
than for you: the agent definitions in `.claude/agents/`, and the `CLAUDE.md` files.
**A `CLAUDE.md`** holds the rules, traps and constraints of the
directory it sits in, the ones that no code, test, docstring or config file states. There
are 14 of them.

They are not required reading to send a patch. They are required reading before you change
a convention, because the rule you are about to break is probably written in one of them.

### Comments and docstrings

**Write none by default.** A file with no comment is the normal case, not a gap. Add one
back only when a reader would plausibly break the code, or lose time, without it. That
admits four kinds:

- A trap: the tempting change that breaks something.
- A magic value: what `5000.0` is.
- A constraint the code cannot state, such as a config key that is silently ignored.
- A port or Protocol contract: what an implementer must guarantee.

A docstring passes the same test. When the name and the signature already say what a
function does, it gets no docstring. Never write a docstring that paraphrases the name
above it, a module docstring that restates the filename, a sentence that justifies the
approach to a reviewer, or any history of what the code used to do.

### Generated files

Some committed files are generated, and a CI job fails on any difference between the
committed copy and a fresh run. Never hand-edit one. Change its source, run its target,
and commit the result:

| Generated | Source | Target |
| --- | --- | --- |
| `frontend-sdk/src/generated/` | `contracts/openapi` | `make -C frontend-sdk api` |
| The PyPSA component registry | the pinned PyPSA version | `make -C backend registry` |
| The Calliope registry | the pinned Calliope version | `make -C backend calliope-registry` |
| The expression parser | `contracts/grammar/` | `make -C backend grammar` |
| `backend/release/pyproject.toml` | every shipped workspace member | `make -C backend release-manifest` |
| The package lists in `backend/pyproject.toml` and `backend/mutation.toml` | the packages under `backend/libs/` | `make -C backend member-lists` |

The contract is the single source for both sides, so a backend change that alters it
reaches the frontend by regeneration, never by hand-editing a client.

The PyPSA component registry, `backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/registry/pypsa.gen.json`, holds
every PyPSA component type with its fields, types, units, defaults, and
input/output status. Generated by `make -C backend registry`, which reads the
pinned PyPSA version from the `registry` dependency-group in
`backend/pyproject.toml` and fetches the component definition CSVs from the
PyPSA repository at that tag. PyPSA itself is never installed — the pin exists
so Dependabot proposes version bumps. It carries a content hash and its source
tag, so a PyPSA version bump becomes a reviewable diff: bump the pin, run
`make -C backend registry`, and commit the change. `make -C backend registry-check`
regenerates it and fails on any difference, so drift is caught rather than trusted.

### Adding a framework

A framework, such as PyPSA or Calliope, is three packages under `backend/libs/`. No shared
package imports them. Conductor finds each package by its entry points. `<name>` is the
framework's short name, such as `calliope`.

| Package | Holds | Entry point groups |
| --- | --- | --- |
| `tz_ps_<name>` | The `Framework` class and the component types. It must not import the framework's own library. | `tz_ps_conductor.frameworks` |
| `tz_ps_files_<name>` | One class for each file format it reads or writes | `tz_ps_conductor.network_file_formats`, `tz_ps_conductor.library_loggers` |
| `tz_ps_solver_<name>` | The `Solver` class and one solve | `tz_ps_runner.solvers`, `tz_ps_conductor.solve_runtimes`, `tz_ps_conductor.library_loggers` |

Give the `tz_ps_runner.solvers` and `tz_ps_conductor.solve_runtimes` entry points the
framework's name. A solve process loads only the entries with that name.

[Propose the framework](#proposing-a-change) before you write it. Then add the packages one
at a time: the description first, then files, then the solver. After each one:

1. Run `make -C backend member-lists`. It writes every list in `backend/pyproject.toml` and
   `backend/mutation.toml` that names the package, and the framework's extras.
2. Run `uv lock` in `backend/`, then `make -C backend release-manifest`.

Add these by hand:

- an import-linter contract that keeps the framework's library out of `tz_ps_<name>`;
- the framework's extra in `backend/libs/tz_ps_http/pyproject.toml`;
- the `uv sync` line in `backend/scripts/serve.sh` that installs it;
- its version pins in `backend/pyproject.toml`, and their rule in `.github/dependabot.yml`;
- `released = false` in each package's `pyproject.toml`, to keep the framework out of the
  wheel, and the matching entry in `backend/tests/test_release_manifest.py`;
- a CI shard for its tests, if they need one.

[Adding a framework](https://github.com/transition-zero/tz-ps-conductor/wiki/Adding-a-Framework)
on the wiki has the whole procedure, with skeleton code and the contracts.

### Tests

**Write the test before the code it covers, and show it fail for the reason its name
gives.** Name the one change to production code that should break it, make that change,
watch that test fail, then restore. A test that passes whatever the code does is worse
than no test.

The backend's suite is organised by what a test is about:

| Where | Holds |
| --- | --- |
| `backend/tests/` | Plain pytest over the application package. |
| `backend/libs/<package>/tests/` | Plain pytest over one workspace member. |
| `backend/tests/features/` | Gherkin scenarios: app-level behaviour a user can see. |
| `backend/tests/acceptance/` | The scenarios' step definitions and their driver. |
| `backend/tests/contract/` | Route, status code, media type and problem slug checks. |

A scenario describes behaviour and names no route or JSON body. A check that names one of
those is plain pytest under `tests/contract/`. An HTTP scenario in `tests/features/` is
the one exception: it names the status code, media type and problem slug it expects.
Star-import each new steps
module in `backend/tests/test_features.py`; every step module shares one namespace, so
give a state fixture a feature-specific name.

The frontend runs Vitest, and the end-to-end suites run Playwright: the frontend's
against the built app, and the desktop's against the packaged shell.

## Before you open the pull request

Run the gates. The root targets cover everything:

```bash
make lint
make test
make check
```

A subproject's own gates, when you want to run one of them alone:

| Command | What it checks |
| --- | --- |
| `make -C backend lint` | Every pre-commit hook: ruff, mypy, import-linter, the secret scan and the action pins. |
| `make -C backend test` | The pytest suite, including the acceptance scenarios. |
| `make -C backend test-bdd` | The acceptance scenarios alone, printed as Given/When/Then. |
| `make -C backend maintainability` | The complexity score of each source file. |
| `make -C backend registry-check` | That the committed PyPSA registry matches the pinned version. |
| `make -C backend calliope-registry-check` | That the committed Calliope registry matches its source. |
| `make -C backend grammar-check` | That the committed expression parser matches the grammar. |
| `make -C backend member-lists-check` | That the package lists match the packages under `backend/libs/`. |
| `make -C backend release-manifest-check` | That the committed release manifest matches the workspace. |
| `make -C frontend-sdk check` | Drift against the contract, the lockfile, Biome, `tsc` and Vitest. |
| `make -C frontend check` | Biome, the message catalogues, `tsc`, Vitest, the production build and the mock check. |
| `make -C desktop check` | Biome, `tsc`, the Playwright node suite and the build. |
| `scripts/check_dco.sh` | That every commit on the branch carries a sign-off. |

`make -C backend lint` runs `pre-commit run --all-files`, which reads tracked files only.
**Stage a new file before you run it,** or it passes unchecked.

## Review and merge

CI runs lint, the action-pin check, the backend's tests, the frontend's and the desktop's
tests and build, the end-to-end suites, a secret scan and the DCO check. Every one must
pass. Mutation testing and an accessibility audit run on a schedule, not on a pull
request.

A pull request also gets one automated review from CodeRabbit, and a review from a
maintainer. Reply to each review comment as you address it, and say briefly how. Push once
every open comment is answered, rather than once per fix.

A pull request is squash-merged, so its title becomes the commit subject on `main` and the
sign-off trailers of its commits are kept in the body.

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

## Releases

A release is one run of the **Release** workflow (`release.yml`) from `main`, started by
hand with the part of the version to bump (the first release is `0.1.0`). It computes the
next version from the newest release tag `vX.Y.Z`, then runs the tests the nightly runs:
the backend's drift checks, its tests on Linux with every Python the backend supports and
on Windows and GitHub's macOS runner with the floor Python, and the frontend, frontend SDK
and end-to-end suites. It also runs the tests that read a storage root the last published
release filled, which the nightly runs but does not wait on. The tests take most of the
hour a release takes. Only when every one passes does it build the wheel and call
`desktop.yml` to build the desktop app on Windows, Linux and macOS (Apple silicon). Only
when every build has passed, it creates the release `vX.Y.Z` with all the files at once,
so a failed test or build leaves no tag. The release then calls the Pages deploy, and
deletes the version's release candidates and betas, with their tags.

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

**Release tags.** A ruleset lets only the release app and the `admin` team create, move or
delete a `v*` tag. The four jobs that write one (`release` and `prune` in `release.yml`,
`publish` and `prune` in `nightly-release.yml`) name the `release` environment and write as the app, with a short-lived token minted from
the environment's `RELEASE_APP_CLIENT_ID` variable and `RELEASE_APP_PRIVATE_KEY` secret.
The app has "Contents: Read and write" alone and is installed on this repository only. Its
key is never a repository or organisation secret, because a workflow on any branch could
read one.

**PyPI.** A release, a release candidate and a beta are also uploaded to
[PyPI](https://pypi.org/project/tz-ps-conductor/), as the distribution `tz-ps-conductor` of
the `transitionzero` organisation; a nightly never is, because PyPI keeps every file. The
`pypi` job of `release.yml` uploads the wheel and the sdist the smoke test proved, once the
GitHub release exists, and no job of the run waits on it. It names the `pypi` environment,
which admits only `main` and has required reviewers, so the upload waits until one of them
approves it. The run holds the `release` concurrency group until then, so the next
`release.yml` run, a dry run included, waits until the upload is approved or rejected. The
repository holds no PyPI token: PyPI trusts `release.yml` in that environment as a
[trusted publisher](https://docs.pypi.org/trusted-publishers/), and the job mints a
short-lived credential from its OIDC token.

**Create the `pypi` environment, with its reviewers and its `main` rule, before adding the
trusted publisher on PyPI.** GitHub creates an environment a job names but the repository
lacks, with no reviewers and no branch rule, so an upload would then run unguarded.

PyPI never takes a version twice. When the upload fails, the GitHub release stands; run the
`pypi` job again, and it passes over a file PyPI already holds. When PyPI refuses the files
themselves, fix the cause and release the next version. A release candidate stays on PyPI
after its release: `pip` and `uv` install one only when asked. To withdraw a faulty
version, yank it under **Manage**, **Releases** on the project's PyPI page, and release a
fix as a new version; a yanked version still installs for anyone who pins it.

`backend/release/README.md` is the page PyPI shows, and
`backend/ci_scripts/generate_release_manifest.py` holds the rest of what it shows. Every
build runs `make -C backend release-metadata-check`, which asks twine whether PyPI would
accept the files' metadata, so a nightly or a dry run finds metadata PyPI would refuse.
twine does not render a Markdown README, so read the page on PyPI after a release.

The **Nightly release** workflow (`nightly-release.yml`) runs at 03:00 UTC, or by hand.
It plans tonight's version from the newest release and skips when `main` has not moved
since the last nightly. It then runs the backend's drift checks, its tests on Linux with
every Python the backend supports (3.13 and 3.14), and on Windows and GitHub's macOS runner
with 3.13, and the frontend, frontend SDK and end-to-end suites; see
[Continuous integration](#continuous-integration). Only when every one passes does it build
the wheel and the desktop app for Windows, Linux and macOS. It also runs the tests that read
a storage root the last published release filled, and reports them, but does not wait on
them: a night they fail still releases. A failure of any other leg, or a Mac that is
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
| Linux | `tz-ps-conductor-X.Y.Z-linux-x86_64.AppImage` | inside the AppImage | `latest-linux.yml` |
| macOS | `tz-ps-conductor-X.Y.Z-mac-arm64.dmg` | `….dmg.blockmap` | `latest-mac.yml` |
| macOS, the updater's copy | `tz-ps-conductor-X.Y.Z-mac-arm64.zip` | `….zip.blockmap` | `latest-mac.yml`, which names the zip first |

The updater in the app reads these files, so the release is the update feed. A
pre-release carries its label's names instead (`rc.yml`, `beta-linux.yml`,
`nightly-mac.yml` and so on), and the app reads those from the release it picks for its
channel. A nightly also carries copies named `latest*.yml` for apps from before the release
candidate and beta channels, which read only those names from the newest pre-release of any
label. A release candidate or a beta never carries them, so such an app never installs one. `desktop.yml` fails a build whose metadata is missing or names another
version, and a Mac build whose metadata lists no zip or whose `signed` stamp does not match
whether it signed.

**Dry run.** Both workflows take `dry_run`, and a dry run may start from any branch. It
runs the same tests as a real run. Only if they pass does it build and smoke-test the
wheel and every desktop target, and it creates no release, tag, PyPI upload, Slack post or
prune. A release dry run takes about an hour, as a release does. A nightly dry run never
touches the `nightly-tests` issue. The installers and metadata stay as workflow artifacts
for 14 days.

```bash
gh workflow run release.yml --ref <branch> -f bump=patch -f dry_run=true
gh workflow run nightly-release.yml --ref <branch> -f dry_run=true
```

**After a release,** check that:

- <https://pypi.org/project/tz-ps-conductor/> shows the version, once a reviewer has
  approved the `pypi` job;
- the release page lists the wheel, the sdist, and the three installers, the Mac's zip,
  three blockmaps and three `latest*.yml` files above, and is marked Latest;
- `latest.yml` names the version just released;
- an installed app on Windows, Linux or a signed Mac finds it under **Help → Check for
  Updates** and downloads it, and an unsigned Mac copy offers the page of the new `.dmg`.
  On the Mac, start from a signed release that already updates in place (the first one
  after #3044 cannot be checked from an older release, which only offers the download),
  choose **Restart to Install**, and check **About Conductor** shows the new version after
  the relaunch. A Mac's first update after a dmg install downloads the whole zip, so check
  the delta on the second: without clearing the updater's cache, update that copy again
  to the next release and check the log shows a differential download, not the full zip;
- the **Download** links in the root README name this release's installers. They name
  one version, and a stable release deletes its release candidates, so links left on a
  candidate stop working.

Every desktop job writes the installer, installed and Python sizes to its job summary.
On Windows, a user who installed a nightly that has since been pruned gets one full download
for their next update, since the updater needs the old release's blockmap for a partial one,
unless the app updated itself to that nightly and kept its blockmap. An AppImage carries its
own blockmap, so Linux takes a delta either way.

## Governance

TransitionZero maintains Conductor and decides its direction. The maintainers are the
`@transition-zero/software-team` team on GitHub. They review and merge every change, and
they settle a disagreement that review cannot.

There is no committee and no vote. A contributor from outside TransitionZero becomes a
maintainer by invitation, once they have contributed enough that the maintainers already
trust their judgement. There is no checklist. Ask, and we will say what is missing.

## Where to read more

- [`README.md`](README.md) — what Conductor is, and how to install and try it.
- [The wiki](https://github.com/transition-zero/tz-ps-conductor/wiki) — walkthroughs, a
  glossary, and how Conductor is built.
- [`docs/specs/`](docs/specs/) — the committed design documents, one per decision.
- [`docs/examples/`](docs/examples/) — the example notebooks.
- [`GLOSSARY.md`](GLOSSARY.md) — the project's vocabulary.
- [PyPSA](https://pypsa.org/) and [Calliope](https://calliope.readthedocs.io/) — the
  modelling frameworks Conductor drives.
