# Add Gurobi from the desktop Settings window

## Intent

A desktop user who holds a Gurobi licence can solve with Gurobi without installing
Python, pip or Gurobi by hand. They click **Add Gurobi** in Settings, choose their licence
file, and Gurobi appears in the Solver menu. When the licence file is not there, Gurobi is
not offered.

The app downloads only the `gurobipy` wheel from PyPI. A wheel is a zip, so the app needs
no pip and no network tooling of its own beyond the download.

## Goals

- One dialog in Settings installs Gurobi and points it at a licence file.
- The wheel is checked against a SHA-256 pinned in the app's source before anything uses
  it.
- Gurobi is offered in the Solver menu only while the licence file exists. That holds
  when the licence file is removed while the app is running, without a restart.
- The same backend config serves a server deployment, which supplies its own `gurobipy`.

## Non-goals

- Installing any other commercial solver. The config shape leaves room for one, but
  nothing here builds it.
- Gurobi for Calliope. Calliope offers only the `highs` backend today, and it is not in the
  desktop payload.
- Checking that the licence is valid, or which version it covers. Only that the file
  exists is checked; an invalid licence fails the solve with Gurobi's own error.
- Copying the licence file. The app records its path, so a licence the user renews in
  place is picked up.

## Anti-goals

- Gurobi offered with no licence file. The PyPI wheel carries a size-limited licence, and
  linopy's `licensed_solvers` reports Gurobi as licensed on that alone. A user must never
  get a solve that works on a small model and fails on a real one for that reason.
- Changing the signed app bundle. Nothing is written under the payload.
- Running a download whose bytes do not match the pin.

## Constraints

- The packaged backend runs `python -I -B -m tz_ps_app` (`desktop/src/settings.ts`), so
  `PYTHONPATH` and user site-packages never reach it. The backend must add the folder to
  `sys.path` itself.
- The solve and export children start with `multiprocessing`'s `spawn` context, which
  copies the parent's `sys.path` and environment into the child. A path and a
  `GRB_LICENSE_FILE` set in the backend process at start-up therefore reach every solve.
- The payload's Python is CPython 3.13 on macOS arm64, Linux x64 and Windows x64, so the
  app pins one cp313 wheel per platform. A change of the payload's Python version needs a
  new pin.
- The signed macOS release uses the hardened runtime with electron-builder's default
  entitlements, which include `com.apple.security.cs.disable-library-validation`, so the
  payload's Python can load Gurobi's dylib, which Gurobi signs. Check this once in a
  signed build.
- The Settings window's save already stops the backend, writes the config document,
  starts the backend and rolls back on a failed start (`desktop/src/settings-apply.ts`).
  Gurobi's keys go through that save.
- Desktop rule: no new runtime dependency (`desktop/CLAUDE.md`).

## Approaches

**A. A Gurobi section in the backend config (chosen).** `gurobi.package_path` and
`gurobi.licence_file` in the config document. The backend puts the package path
on `sys.path` and sets `GRB_LICENSE_FILE` at start-up. The PyPSA solver offers `gurobi`
only while that file exists. One place to configure it, checked at start-up, and usable
by a server operator.

**B. A general `python.extra_import_paths` key, with the desktop setting
`GRB_LICENSE_FILE` in the backend's environment.** Reusable for other solvers, but it
splits the setup between a key and a variable, and a server operator must know Gurobi's
variable. Not chosen.

**Writing the wheel into the payload** was ruled out: it changes the signed bundle and an
update replaces it.

**When the licence is checked:** at each build of the solve options, not only at
start-up (the owner chose this). A file check is cheap, and it hides Gurobi as soon as
the file goes. This relaxes `SolveOptionsBuilder`'s "read the machine once" contract to
allow a file-existence check.

## Design

### Backend

**Config.** A new `GurobiConfig(Config)` with `key = "gurobi"`, in `tz_ps_conductor`,
beside `ComputeConfig`. The section is top-level, not under `solvers`, because the glossary
keeps **Solver** for the part of Conductor that solves a network:

```json
{
  "gurobi": {
    "package_path": "/Users/me/Library/Application Support/<userData>/solvers/gurobipy-14.0.0-cp313",
    "licence_file": "/Users/me/gurobi.lic"
  }
}
```

- An absent section, or an empty one (`"gurobi": {}`), is no Gurobi config. A non-empty
  section needs both fields, `extra="forbid"`, and each must be an absolute path (`~`
  expanded, as `storage.root_path` is). A relative path, or a section with one field, is
  an `InvalidConfigError` at start-up, which the desktop's save rolls back.
- Neither path has to exist. A package folder in which `gurobipy` cannot be found, or a
  licence file that does not exist, is logged as a warning and leaves Gurobi out. A licence
  file that exists but cannot be opened for reading is logged as a warning too, but Gurobi
  stays offered and a solve with it fails with Gurobi's own error. Neither stops the
  backend, so a deleted folder cannot stop the app from starting.

**Start-up.** Before the solver registry loads its entry points, the composition root
reads `GurobiConfig`. When the section is present and `gurobipy` can be found in
`package_path`, it:

1. moves `package_path` to the front of `sys.path`;
2. sets `os.environ["GRB_LICENSE_FILE"]` to `licence_file`, whether or not the licence
   file exists, so the file Gurobi reads and the file the menu checks are always the
   same;
3. returns that licence path, which the composition root hands to `PyPSASolver` as
   `SolverDependencies.gurobi_licence_file`. The solve process reads the same path from
   `GurobiConfig`.

When `gurobipy` cannot be found there, it changes no path, clears `GRB_LICENSE_FILE` and
returns `None`, so neither another `gurobipy` on the path nor an inherited licence is
offered.

When the section is absent, the backend changes neither and returns `None`, so Gurobi is
not offered.

This must happen before `PyPSASolver` is created, and before anything imports `linopy`,
`pypsa` or `gurobipy`. The builder confirms no import in the composition root or config
loading reaches them first.

**The Solver menu.** For Gurobi, linopy's licence probe is not used: it opens a
`gurobipy.Env()`, which passes on the wheel's size-limited licence, and its answer is
fixed for the process, so a licence file added after start-up would never show. Instead
`PyPSASolver` reads at creation whether `gurobipy` is importable (`find_spec`), and
`build_solve_options` offers `gurobi` only when it is importable *and* the
`gurobi_licence_file` it was given names a file that exists now. The solver never reads the
environment. Every other solver keeps linopy's licensed list; if linopy's licence check is
unavailable, they are all offered. With no `gurobi_licence_file`, Gurobi is not offered. The
check is one `os.path.isfile` per build, so a licence file that goes or comes shows at the next
build, with no restart. An invalid or expired licence is offered and fails the solve with
Gurobi's own error.

Update the `SolveOptionsBuilder.build_solve_options` docstring in `tz_ps_ports`: it reads
the machine once, at creation, may check whether a path it already holds exists, and must
not probe a solver.

**Preload.** `tz_ps_solver_pypsa.solve`, the solve runtime a solve child imports before
its memory limit applies, imports `gurobipy` when it is importable, so Gurobi's library
reserves its memory before the limit as the other solve libraries do.

**A solve with Gurobi after the file goes.** A new run naming `gurobi` is refused at
submission, because submission validates against the same solve options. A run already
queued reaches the solve child, and Gurobi fails it with its licence error, reported as
the solve's failure; no new handling.

**The solve child.** It builds its own solver registry, so `PyPSASolver.__init__` runs
again there, with the `sys.path` and environment it inherited.

### Desktop

**Where it lives.** `userData/solvers/gurobipy-<version>-cp313/`, the wheel unzipped
there. The version and Python tag in the folder name let an app with a new pin tell a
stale install from a current one.

**The pin.** A table in a new `desktop/src/gurobi.ts`, keyed by `process.platform` and
`process.arch`, with the wheel's PyPI file URL, its size and its SHA-256:

| Platform | Wheel (gurobipy 14.0.0) | SHA-256 |
|---|---|---|
| darwin arm64 | `gurobipy-14.0.0-cp313-cp313-macosx_10_13_universal2.whl` | `c215641a34d7ce6e97f6e6d718ce8bb9e38eecab58ebd9cd0e1b78f5895aa8a1` |
| linux x64 | `gurobipy-14.0.0-cp313-cp313-manylinux2014_x86_64.manylinux_2_17_x86_64.whl` | `62ff053deb19514e52165f270241bb3a22caebfdce733c5f8d45306d41344497` |
| win32 x64 | `gurobipy-14.0.0-cp313-cp313-win_amd64.whl` | `e27531d3450503a594248f81d77513a25fc25a6d8495454faa159f9aa8db4e48` |

A platform without a row (for example Linux arm64) shows no **Add Gurobi** button. The
macOS payload is arm64 only, so the universal2 wheel needs one row. A `node` test checks
that the pinned Python tag (`cp313`) matches the Python version `scripts/payload.ts`
pins, so a payload upgrade cannot leave the pin behind unnoticed.

**Install, in the main process.** It imports nothing from Electron, like `settings.ts`,
so the `node` project's tests run it; `main.ts` passes in `fetch` and the payload's Python.

1. Download the wheel with `fetch` to a temporary file under `userData/solvers/`,
   reporting progress to the window.
2. Hash it with `node:crypto` as it streams. A size or hash mismatch deletes the file and
   reports a refusal; nothing is unzipped.
3. Unzip into a temporary sibling folder with the payload's own Python:
   `python -I -m zipfile -e <wheel> <folder>`. Node has no zip reader, and this adds no
   dependency.
   CPython 3.13's `zipfile` strips absolute paths and `..` from member names, and the
   bytes are already checked against the pin.
4. Rename the folder to its final name, replacing one already there, then delete the
   wheel. A failure at any step removes what it made. Add always downloads; it never
   trusts a folder already on disk.

The download can be cancelled from the row, and closing the window cancels it. **Save**
is disabled while an install runs. Temporary files carry a `.partial` suffix, and the app
deletes any it finds in `userData/solvers/` at start-up, so a force-quit leaves nothing
for long. A folder that cannot be deleted after Remove or Update (a Windows DLL still
held) is logged and left; the next start-up deletes `gurobipy-*` folders that no
`package_path` names.

Without a payload Python (a run from source), **Add Gurobi** is not shown; a developer
installs `gurobipy` into the venv and sets the keys by hand.

**The Settings window.** A **Gurobi** row on the Solving tab.

```
Gurobi        Not added                                   [Add Gurobi…]

Gurobi        14.0.0 · /Users/me/gurobi.lic          [Change licence…] [Remove]
              The licence file is missing. Gurobi is not offered.
```

- **Add Gurobi…** opens a confirmation:

  > This downloads Gurobi (gurobipy 14.0.0, about 17 MB) from PyPI. Your Gurobi licence
  > and Gurobi's terms apply.  [Cancel] [Choose licence file…]

  Choosing a file starts the download, with progress in the row. When it finishes, the
  two keys become changes waiting for **Save**, like any other setting, and **Save**
  restarts the backend once.
- **Change licence…** opens a file dialog and stages a new `licence_file`.
- **Remove** stages removing the `gurobi` section. After a successful save, the
  folder is deleted. On a rollback, it stays.
- The row asks the running server whether it offers Gurobi: `gurobi` is in the solver's
  allowed values from `GET /api/frameworks/pypsa/solve-options`. When it is not, the row
  says so, and says the licence file is missing when it is. While the server does not
  answer, or a saved Gurobi change waits for its restart, the row gives no answer of its
  own beyond a missing licence file.
- When the installed folder is not the pinned version (after an app update that changes
  the pin), the row offers **Update Gurobi**, which installs the pinned wheel, stages the
  new `package_path`, and deletes the old folder after the save.

- A `package_path` outside `userData/solvers/` was set by hand: the row shows the path
  and licence with no buttons, as the window does for other settings it does not manage.

`gurobi.package_path` and `gurobi.licence_file` become two owned keys in
`config-document.ts`, each `string | undefined`, with the name "Gurobi" in a rollback
message. Validation refuses one set without the other. Removing both removes the
`gurobi` section.

### Frontend

No change. The Solver menu already lists the solver option's allowed values, and the
frontend already knows `gurobi`.

## Parts

1. **Backend:** `GurobiConfig`, the preload, the start-up path and variable, the menu check, the
   port docstring. Tested through the HTTP solve-options route with a fake `gurobipy` on
   the path, and a licence file present, absent and removed between two requests.
2. **Desktop install:** `gurobi.ts` (pin, download, hash, unzip, remove), tested in the
   `node` project against a local HTTP server serving a small zip with its own pin.
3. **Desktop Settings:** the row, the dialog, the owned keys, and the staged save. One app
   test drives Add with the install replaced, saves, and checks the config document.

## Left to the builder

- The exact wording of the refusal and progress messages.
- How the window learns the install's progress over the existing bridge.
- Whether the temporary wheel lives under `userData/solvers/` or the OS temp folder, as
  long as a failure leaves nothing behind.
