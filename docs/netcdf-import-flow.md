# Reading a network file

**Status:** implemented (PR #166) · **Supersedes:** reading via `pypsa.Network(path)` in `tz_ps_solver_pypsa`

## Context

`Network.import_file` reads a `.nc` file into an unsaved `Network`. It started in
`tz_ps_solver_pypsa`, handing the path to `pypsa.Network(path)`. Two problems:

- **Wrong layer.** That package sits with `tz_ps_runner` and `tz_ps_durable_runner`, which
  exist because compute can move to another machine. Reading a user's local file is not
  compute, and `import_file` touches neither `Runner` nor `Executor`. It lived there only
  because the solver already had the `pypsa` dependency.
- **The installed version filtered the file.** `pypsa.Network(path)` builds components from
  the definitions the installed version knows, so a group written by a newer version was
  dropped before our code saw it, and the fidelity check could not report what never
  arrived. Our fixture was written by 0.35.2 and read by 1.2.4.

## Decision

A new package, `tz_ps_reader_pypsa`, reading the file's own variables through `xarray`.
What those variables mean comes from the component definitions we generate from PyPSA and
commit here, so no `pypsa` runtime is needed.

`FileLoader` and its entry-point group move to `tz_ps_ports`, beside `Solver` and
`Executor`; the errors a loader raises were already there.

```mermaid
sequenceDiagram
    autonumber
    actor Caller
    participant C as tz_ps_composer
    participant R as tz_ps_reader_pypsa
    participant F as tz_ps_pypsa

    Caller->>C: import_file("pypsa", path)
    C->>C: resolve FileLoader by entry point
    C->>R: load_pypsa_network(path)
    R->>R: refuse a URL or directory, open, classify any failure
    R->>F: registry document
    R-->>C: network-shaped object
    C->>F: import_network("pypsa", loaded)
    F-->>Caller: unsaved Network
```

### Why a new package

| Candidate | Rejected because |
|---|---|
| `tz_ps_composer` | Composition root. Nothing above the framework layer may name a framework package, or a deployment installing a different one breaks. |
| `tz_ps_solver_pypsa` | Execution layer, for work that may run remotely. Reading is local and synchronous. |
| `tz_ps_pypsa` | Closest call. It declares `pandas`, `pydantic`, `tz-ps-models`; reading needs `xarray`, a NetCDF backend and `validators`. That pushes one storage format's dependencies onto everything wanting the component models. |
| A module in an existing package | A module carries no dependencies of its own. |

It is a **sibling** of `tz_ps_solver_pypsa`, not part of it: same-layer siblings cannot
import each other, which is what stops the read path and the compute path re-coupling.

## Consequences

- A host that accepts uploads installs no solver stack. `pypsa` pulls 18 direct
  dependencies (matplotlib, geopandas, highspy and linopy among them) and is absent from
  the whole transitive closure of the `pypsa-import` extra.
- Nothing is filtered by an installed runtime, so a group written by a newer version
  reaches the fidelity check.
- One more package to keep, and a second extra to install.
- A prerequisite had to land first: the standard `LineType` and `TransformerType`
  catalogues are now copied into `pypsa.gen.json` too, because `classify_types` compared
  against a live `pypsa.Network()` to tell a shipped type row from a user-added one.

## Deferred: extracting a shared opener

`_opening.py` (108 lines) names no framework; `_projection.py` (300) and `loader.py` (59)
do. Extraction waits for the second framework, per the rule of two, and would then be a
file move rather than an untangling.

Two things make that second reader likelier than when this was written: OSeMOSYS is going
to a branch because its shape is too unlike the rest, and the frameworks expected after it
are closer to PyPSA. `LoadFailureReason` already names no framework and no file format, so
a second reader can raise against it as it stands.

The **contract** is a separate question from the shared implementation. `FileLoader` in
`tz_ps_ports` is justified with one implementer, because the composition root needs
something to resolve against. The rule of two is about duplication, and a boundary held
deliberately is not duplication.

## Outstanding

- `_opening.py` is framework-free by discipline, not enforcement. Import-linter's contracts
  work at package level and none reaches inside `tz_ps_reader_pypsa`.
- The `composer does not know about frameworks` contract lists `tz_ps_osemosys`. That entry
  goes when the package moves to a branch, and it is the one line both changes touch.
