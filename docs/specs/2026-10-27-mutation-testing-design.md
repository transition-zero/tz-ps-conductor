# Weekly mutation tests and the kill matrix

## Intent

A weekly job runs mutation tests on the backend. Its results must let an AI agent do two
things later:

1. Add tests where a mutant survives.
2. Remove a test when kept tests at the same or a higher level already do its work.

The machinery must move to another repository by copying it and editing one settings
file (owner, 2026-10-27). No central tool exists, and each copy is its owner's to change.

## Words used here

- **Mutant:** a copy of a function with one small change, such as `<` made into `<=`.
- **Killed / survived:** a mutant is killed when at least one test fails against it. It
  survives when every test passes.
- **Kill set of a test:** the mutants that make that test fail.
- **Kill matrix:** one row for each pair of a mutant and a test that runs the mutant's
  lines, with the test's result.
- **Test level:** in this repository, a test in `libs/*/tests` is `unit`, a test in
  `tests/` is `app`, and a scenario in `tests/test_features.py` is `scenario`, the highest.
- **Trampoline:** the wrapper that mutmut puts in place of each function. It calls the
  original or the mutant that the variable `MUTANT_UNDER_TEST` names.
- **mutmut's copy:** the `mutants/` folder in which mutmut writes the mutated source and a
  copy of the tests, and runs them.

## Goals

- A weekly run, at 00:00 UTC on Wednesday, of every backend package but `tz_ps_testing`.
- Output files an agent can read with no access to the run: one record per mutant, one
  row per pair in the kill matrix, one record per test, the coverage with test contexts,
  and a run record.
- One settings file that holds every fact about a repository.
- A `check` command that lists every test that fails only under mutmut, before a long run.

## Non-goals

- The agent itself. This work produces its input.
- A score that fails a run. A run fails only when the kit fails (owner, 2026-10-27).
- A tracking issue for the results (owner, 2026-10-27).

## Anti-goals

- A copy that works only after someone edits the kit's code.
- A survivor reported as a timeout. In fork mode, mutmut does this to a survivor in solver
  code (see Constraints).
- A test reported as redundant on the evidence of coverage alone.

## Constraints

### Fork safety

mutmut's default mode forks each mutant's worker from the process that ran the whole
suite. Two native libraries hang a child forked after their first use:

- **Polars**, which linopy uses to write each LP file. The child waits for worker threads
  that do not exist.
- **HiGHS**, for a MIP after any earlier HiGHS solve.

The hang sleeps, so mutmut's CPU-time limit does not stop it. Its wall-clock limit does,
and mutmut then records a timeout. In a trial on `tz_ps_solver_pypsa/solve.py`, four
surviving mutants were reported as timeouts in fork mode and as survivors in fork-server
mode. mutmut 3.8.0's `process_isolation = "forkserver"` forks each worker from a server
that only imports pytest and collects the tests. That mode is required.

### mutmut runs the tests from a copy

mutmut copies a package's tests into `mutants/`, one folder deeper. These tests break
there:

- A test that finds a file by counting parent folders from its own path. The fix in this
  repository: `tz_ps_testing.paths.BACKEND` and `REPOSITORY`, counted from that module.
- A test that reads names, signatures or stack frames, which the trampolines change. It
  takes the marker `inspects_code`, and the settings leave the marker out.
- A runtime-checkable Protocol whose stub mutmut mutates, such as the default in
  `def seek(self, offset: int, whence: int = 0, /) -> int: ...`. The Protocol gains mutant
  attributes, so `isinstance` refuses every real stream. A stub's default never runs, so
  the mutant cannot be killed anyway. The settings skip every one-line stub with the
  pattern `^\s*(async\s+)?def\s.*:\s*\.\.\.\s*$`. mutmut's `do_not_mutate_patterns`
  skips only the lines that match, not the whole statement, so a pattern for the `class`
  line does not work.

### mutmut keeps no kill matrix

mutmut stops at the first failing test (`-x` is fixed in its harness) and keeps one exit
code for each mutant. Goal 2 needs every test's result. The trampoline reads
`MUTANT_UNDER_TEST` from the environment, so a plain pytest run can test any mutant.

### Time

CI runners have 2 CPUs. A trial ran 0.09 mutants a second on 4 CPUs on the solver package.
The backend has about 43,100 mutants without the generated models. A first full pass
therefore takes several weekly runs. mutmut keeps its results in `mutants/` and tests only
the functions that changed, so the job keeps that folder in an artifact. The job does not
use the Actions cache. The cache deletes an entry that no run reads for 7 days, and the
runs are 7 days apart. One late or dropped run would then send every package back to the
start.

The kill matrix is slower than mutmut, because each mutant runs every test that runs its
lines, without `-x`, in a new process. A proof on 4 CPUs with 3 workers ran
`tz_ps_constraints`'s matrix for 159 of its 303 mutants in 30 minutes, and
`tz_ps_solver_support`'s for all 298. 409 failing rows for `tz_ps_constraints` came from
the BDD scenarios. The matrix therefore fills over several weeks, and `is_complete`
says when a package's is full.

## Approaches

| Approach | What it trades | Chosen |
|---|---|---|
| mutmut 3.8 in fork-server mode | Imports once per run; picks tests per mutant; Linux and macOS only | Yes |
| mutmut in fork mode | Fastest, but hangs on Polars and HiGHS and hides survivors as timeouts | No |
| cosmic-ray or poodle | A fresh process per mutant (about 5 s each here) and one fixed test command for every mutant | No |
| pytest-gremlins | Right design, but alpha, and its fast executors are switched off for wrong results | No |

For the kill matrix:

| Approach | Chosen |
|---|---|
| A pass after mutmut, one fresh pytest process per mutant, every test that runs its lines | Yes |
| A patched mutmut without `-x` | No: mutmut keeps only an exit code, so a patch must also change what it stores |

For reuse: one shared, versioned tool, or a copy each repository owns. The owner chose the
copy.

## Design

### The copy

An adopter copies three things and edits only the settings:

- `backend/ci_scripts/mutation_kit/`, the kit.
- `backend/mutation.toml`, the settings.
- `.github/workflows/mutation-tests.yml`, the workflow.

More than one part needs a `--shard=K/N` option in the adopter's own pytest, which this
repository registers in `backend/conftest.py`. An adopter that has no such option leaves
`coverage_shards` at 1, and the workflow then runs the whole suite in one job and passes
no option. One part is the default, so a copy works before the adopter writes the option.

The kit names nothing in this repository. It runs every Python command through the
interpreter that `[run] command` answers for `sys.executable`, so it works with uv or
Poetry.

### The settings

`backend/mutation.toml` holds every fact about the repository. Every path is relative to
the file. The kit refuses an unknown key.

| Table | Key | Meaning |
|---|---|---|
| `[run]` | `command` | Runs a command in the project's environment |
| | `install` | The workflow's install command |
| | `workers` | Parallel mutants, in mutmut and in the matrix |
| | `coverage_shards` | How many parts the coverage run is split into; 1, the default, runs it whole |
| | `mutmut_minutes`, `matrix_minutes` | The time limit of each phase |
| `[tests]` | `root`, `paths` | Where pytest starts, and what the coverage run collects |
| | `import_paths` | Folders added after the mutated copy, for a project that is not installed |
| | `pytest_args` | Arguments for every run, the coverage run too, such as `-m "not inspects_code"` |
| | `coverage_args` | Arguments for the coverage run, such as `-n logical --cov` |
| `[mutation]` | `skip_patterns` | Regular expressions for source lines that mutmut must not mutate |
| | `equivalents` | The register of mutants judged impossible to kill |
| `[[levels]]` | `name`, `patterns`, `markers` | Lowest first; a test takes the last level that matches |
| `[[packages]]` | `name`, `path`, `source`, `tests`, `ignore_tests`, `do_not_mutate` | One per package; `[package_defaults]` fills the rest |

### The commands

`python -m ci_scripts.mutation_kit --settings mutation.toml <command>`, from `backend/`:

- `plan` writes the package list, the install command and the parts of the coverage run
  for `$GITHUB_OUTPUT`. Each part gives the name of its artifact and the pytest option that
  keeps it, so the workflow's matrix needs no count of its own. It imports only the
  standard library.
- `check` generates each package's mutants and runs its suite in mutmut's copy with
  `MUTANT_UNDER_TEST=stats`, as mutmut's first run does. In that run each trampoline also
  records the function it wraps, so a test that counts Python steps can fail only there.
  It lists every failing test, grouped by message.
- `coverage` runs the suite once with `pytest_args`, `--cov-context=test` and the kit's
  pytest plugin. It writes coverage.py's data file and each test's result and duration. A
  test that `pytest_args` leaves out is in neither. It gives pytest the arguments after
  `--`, so the workflow runs one part of the suite in each job with `-- --shard=K/N`.
- `combine` merges the coverage runs in the folders of `--shards` into one folder, as one
  run of the whole suite writes it. It refuses a set that is not `--expect` folders, and one
  whose folder holds no data file or no run records, because coverage.py reads a missing data
  file as an empty one and the merge would then drop that part's lines without an error.
  Every check runs before the first write, so a refused set leaves an earlier result whole.
- `mutate` runs mutmut on one package until `mutmut_minutes`. Then it fills the package's
  kill matrix until `matrix_minutes`, and writes the package's records. It fails when
  mutmut fails before its time limit.

  Before mutmut runs, `mutate` deletes mutmut's copy of the package's tests, because mutmut
  copies over it and deletes nothing. It also clears the result of each mutant whose
  function a test reached that the coverage run no longer finds. mutmut tests a mutant
  again only when its function changes, so without this a mutant that only a removed test
  killed would stay `killed`.
- `report` merges every package's records into the output files.

### The kill matrix

For each killed or surviving mutant, the kit:

1. Maps each changed line to the first line of its statement, because coverage.py records
   only that line. A change to a `def` line, such as a default, maps to the body.
2. Takes every test that ran one of those lines and passed with no mutant.
3. Runs those tests in one fresh pytest process, without `-x`, with the package's mutated
   source first on the path and `MUTANT_UNDER_TEST` set to the mutant. `--rootdir` and
   `--confcutdir` name the tests' root, in this run and in the coverage run. Otherwise
   pytest takes its root from the tests that it is given. A set of one member's tests
   then takes that member's folder, and the tests get names that the coverage run did
   not give them.
4. Records one row for each test. When pytest stops before its tests, each test it did
   not run gets the row `error`.

The tests run where they are, not in mutmut's copy, so a library's mutant meets the BDD
scenarios too. Before the first mutant, the kit runs one mutant's tests with no mutant, and
stops unless each of them passes. A test that fails with no mutant would count as a kill
of every mutant. A test that pytest cannot find would count as killed when pytest stops
early. Then the kit runs the same tests with `MUTANT_UNDER_TEST=fail`. The trampolines
raise for that value. A package that calls its own function on import, such as
`tz_ps_http` in a route's decorator, then stops pytest in its `conftest.py` before any
test runs, which counts as a failure. If no test fails, something earlier on the path
hides the mutated copy, such as pytest's `pythonpath` setting, and the kit stops.

The rows are cached in `mutants/mutation_kit/kill-matrix.jsonl` under a stamp of the
function's hash, the tests and the content of their files. A changed stamp runs the
mutant again; the cheapest stale mutants run first.

### The output files

coverage.py can export its data as JSON with test contexts, but that lists every test for
every line. For 1,499 of the backend's tests the data file is 143 MB, and the export was
killed for lack of memory. So the kit keeps the data file and reads it one source file at
a time.

The `mutation-results` artifact holds:

| File | One line or object for | Fields |
|---|---|---|
| `mutants.jsonl` | each mutant | `mutant`, `package`, `file`, `function`, `lines`, `diff`, `status`, `is_executed` |
| `kills.jsonl` | each pair in the kill matrix | `mutant`, `test`, `result` (`passed`, `failed`, `error`, `timeout`, `skipped`) |
| `tests.jsonl` | each test | `test`, `file`, `level`, `feature`, `markers`, `duration_s`, `result_without_mutant` |
| `coverage.sqlite` | the run | coverage.py's data file, an SQLite database, with test contexts |
| `run.json` | the run | `commit`, `mutmut` (the version the `mutate` jobs ran), `python`, `levels` (lowest first), and per package its status counts, its matrix progress and `is_complete` |
| `summary.md` | the run | A table for the run page |

`status` is one of `killed`, `survived`, `timeout`, `suspicious`, `no_tests`, `skipped`,
`invalid`, `not_run` or `equivalent`. `is_executed` says whether any test ran a changed
line.

### How the agent reads them

**Add tests.** For each `survived` mutant:

- When `is_executed` is false, no test runs the change: write a test for that path.
- When it is true, a test runs the change and does not check it. To find the tests that
  run the line, call
  `coverage.CoverageData(basename="coverage.sqlite").contexts_by_lineno(file)`.
  Strengthen one of them.

**Remove tests.** A test T can go only when all of these are true:

- Its kill set is not empty.
- Every mutant it kills is also killed by a test that stays, at T's level or higher.
- Every line and branch it runs is also run by such a test.
- `is_complete` is true for every package whose code T runs.

The agent removes one test at a time and checks again after each removal. It never
removes a test whose `result_without_mutant` is not `passed`, or a test that is not in
`tests.jsonl`, such as one marked `inspects_code`.

### The workflow

`.github/workflows/mutation-tests.yml` has these jobs:

1. `plan` reads the settings.
2. `coverage-shard` runs one part of the suite in each job, from the matrix that `plan`
   gives. On one runner the whole suite takes over three hours.
3. `coverage` combines the parts and uploads the result. It passes `--expect`, so an
   artifact that expired or never arrived fails the job instead of publishing incomplete
   coverage.
4. `mutate` runs once for each package, in parallel. It restores the package's
   `mutants/` folder from the newest `mutation-mutants-<package>` artifact of this branch,
   else of the default branch. It runs `mutate`, and uploads the folder even after a
   failure. The folder goes in a tar, because mutmut makes a file's mutants again only when
   its source is newer, and a tar keeps the modified times.
4. `report` runs whenever `coverage` passed. It merges what the packages finished and
   writes `summary.md` to the run page.

A package that does not finish in a week uses its full 350 minutes. With 19 packages, the
first weeks can use up to 6,650 runner minutes a week. Later runs test only what changed.

## Changes to this repository

- `tz_ps_testing.paths` gives `BACKEND` and `REPOSITORY`. The tests that left mutmut's copy
  by counting parents use them.
- The marker `inspects_code` is registered in the `pyproject.toml` of each suite that uses
  it: the backend, `tz_ps_datawarehouse`, `tz_ps_models` and `tz_ps_ports`. A hook in
  `tz_ps_testing` would break the verb table that `tests/test_function_verbs.py` checks.
- `backend/tests/` files that test CI scripts and repository files are in the backend
  package's `ignore_tests`. They do not test `src/`.
- `mutmut>=3.8.0` joins the dev group.

## Calls made without the owner

- The branch is `weekly-mutation-tests` and the commit titles use `NO-TICKET:`.
- The kit lives in `backend/ci_scripts/mutation_kit/`, beside the other CI scripts.
- The kit writes mutmut's settings into the package's `setup.cfg` for each run and puts
  the file back after, so one settings file serves mutmut and the kit. It refuses a package
  whose `pyproject.toml` has a `[tool.mutmut]` table.
- The kit generates mutants for `check` by calling mutmut 3.8's own generation steps,
  because mutmut has no command for it. This binds the kit to the version the lock pins.
- The matrix runs only killed and surviving mutants. A timeout or an invalid mutant gets
  no rows.
- A mutant that stops pytest before its tests, such as one that breaks an import in a
  `conftest.py`, gives each of its tests the row `error`. Each such test runs the mutant
  and does not pass, so it kills it. The other choice was a new result for that case.
- The two notebook tests are left out of the backend package's mutation run. They run the
  package, but they read the notebooks from the checkout by counting parents.

## Known limits

- A stub whose signature spans several lines keeps its defaults' mutants. They survive,
  and the register of equivalent mutants is where an agent records them.
- A source file renamed or deleted since the last run leaves its mutants in the restored
  `mutants/` folder; the kit skips them.
- mutmut reuses a generated file while its source is unchanged, even after the skip
  patterns change. Delete the package's `mutants/` folder, or its artifacts, after such
  a change.

## Left to a later part

- The agent, and its prompt.
- Flaky tests: the kit reruns nothing, so a flaky test can add a false row.
- A limit on the weekly runner minutes other than the per-job limit.
- Windows: mutmut needs `fork`.
