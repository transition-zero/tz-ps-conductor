# PRD: Import a real-world PyPSA NetCDF file into a composer Network (issue #142)

## 1. Metadata

| Field | Value |
|---|---|
| Title | Import a real-world PyPSA NetCDF file into a composer `Network` (issue #142) |
| Author | Drafted with James Edwards (`jed72`) |
| Date | 2026-08-14 |
| Status | Draft |
| Grant | No |
| Linked OKR | Not applicable — scoped as an engineering initiative, not against the org-wide OKR process. |
| User Journey Step | Locate & Prepare Data (importing an existing external model into the platform) |
| Capability Area | Import — closing the one missing step (`.nc` path → loaded object) ahead of the existing `Network.import_network` dispatch |
| Linked issues | [#142](https://github.com/transition-zero/tz-ps-composer/issues/142) — this PRD. **[#94](https://github.com/transition-zero/tz-ps-composer/issues/94)** is a separate compatibility spike, not an epic here (§11). **[#92](https://github.com/transition-zero/tz-ps-composer/issues/92)** is a possible downstream beneficiary, not a dependency — #92 itself declares a dependency on #91, not on #142. |
| ICE Scores | Not scored yet |

## 2. Problem statement

`pypsa.Network(path)` (or `import_from_netcdf`) is the only way to turn a `.nc` file into an in-memory PyPSA network object, and nothing in the tracked codebase calls it against a file the caller supplies. `tz_ps_pypsa` can't — it's deliberately `pypsa`-free (`tz_ps_solver_pypsa/pyproject.toml:5-9`). `tz_ps_solver_pypsa` has the dependency, but its job is solving, not import. So today, `Network.import_network("pypsa", loaded)` is reachable only from a test or a caller that has already loaded a PyPSA network some other way.

That is the gap: a missing file-loading step. The dispatch above it already works — `Network.import_network` (`tz_ps_composer/network.py:57`) already requires the caller to name a framework and already resolves it through `Framework.get()`. Building a new `Importer` Protocol, a typed import-request object, or a resolution mechanism parallel to `SolverRegistry` would be solving a problem that does not exist yet, at the cost of a real design decision that has not been made: where the `pypsa` runtime dependency for file-reading lives, given `tz_ps_pypsa`'s deliberate boundary.

Calliope readiness is worth keeping in mind while making that decision — NetCDF is a generic container, and a framework-specific file-loading step belongs inside that framework's own package or a dedicated adapter rather than wired into `tz_ps_composer` by name. That is a constraint on *where* the fix goes, not evidence that a general plug-in architecture needs building now for a framework with no tracked implementation.

Driving the urgency: `jed72` is picking this issue up to import a large, real-world PyPSA file (PyPSA-Eur scale) — both to prove real-model import works, and because a large real import is the first realistic workload to benchmark persistence-backend choices against later. That benchmarking is downstream work, not part of this PRD's build.

## 3. Goals & Success Metrics

**Goals**

1. Decide and record **both** where the `pypsa.Network(path)` call lives (package ownership) and what public signature callers use (FR-001a, FR-001b), then implement it, handing the loaded object to the existing `Network.import_network("pypsa", loaded)`.
2. A large, real-world PyPSA `.nc` file (PyPSA-Eur scale) imports successfully into an **unsaved composer `Network`**, checked against PyPSA's own read of the same file for the canonical projection in §6.1. Persistence to a project or warehouse is out of scope.
3. The deliberate gaps between what PyPSA reports and what gets imported are frozen as a checkable list before E2 starts (§6.1), not discovered and enlarged during implementation.

**Leading indicators**

- A real PyPSA-Eur-scale network imports end to end via a passing integration test against a downloaded fixture, not a synthetic one.
- Import time and peak memory for that file are recorded as a baseline, with the measurement protocol (machine spec, file, repetition count) written down alongside the numbers so they're reproducible.

**Lagging indicators**

- Any future persistence-backend benchmarking work (#92 or otherwise) can reuse this import path as a fixture generator without needing to re-derive file loading.
- No rework needed if a second framework's file-loading step is added later, because the decision in Goal 1 was made with that in mind rather than by building a plug-in architecture speculatively.

## 4. Messaging

- **User-facing** (future): "Import your existing PyPSA network file directly."
- **Internal**: "The missing piece is a file loader. `Network.import_network` already does the right thing once it's handed a loaded network."
- No funder/partner-facing messaging.

## 5. User Scenarios (BDD-ready)

### Persona: energy modeller importing an existing PyPSA network

**Scenario: importing a large real-world PyPSA network file**
```
As an energy modeller with an existing PyPSA-Eur-scale network saved as NetCDF,
Given a .nc file written by a current-version PyPSA (1.2.4-compatible),
When I import it into the platform,
Then an unsaved composer Network is returned, holding a NetworkModel with the
  components and parameters within the canonical projection in §6.1,
And nothing is written to a project or warehouse unless I separately save it,
And the import completes without running out of memory on the reference machine
  used to record the baseline (see NFRs).
Also consider:
- Edge case: a .nc file written by an older PyPSA version — out of scope for this
  scenario; see the separate #94 spike.
- Error state: a file pypsa.Network(path) itself cannot open (corrupt, truncated,
  or not a PyPSA NetCDF file at all).
- Out of scope: importing a Calliope .nc file. Refusing it cleanly is in scope;
  naming what it actually was is not (no content-based framework detection).
```

**Scenario: existing in-memory-object test coverage is unaffected**
```
As a maintainer of the existing PyPSA import tests,
Given the current test suite, which constructs already-loaded PyPSA-shaped objects
  (real or SimpleNamespace stand-ins) and calls Network.import_network directly,
When the new file-loading step is added ahead of that call,
Then Network.import_network's own behaviour is untouched,
And the file-based tests are new coverage for a new code path, not regression
  tests for something that already had file-based coverage.
```

### Persona: platform engineer preparing to benchmark persistence backends (downstream, not this PRD)

**Scenario: using a real large import as a benchmark fixture**
```
As a platform engineer evaluating storage backends,
Given the same PyPSA-Eur-scale .nc file used above,
When I run the import with per-stage timing and memory instrumentation enabled,
Then I get separate read and translate numbers from #142's own work,
And any serialisation/warehouse-write measurement I need is added by my own
  follow-on work, not assumed to arrive from #142.
```

### Persona: engineer relying on the import path

**Scenario: an unreadable or non-PyPSA NetCDF file is refused, not silently misread**
```
Given a file that fails to load (missing, permission denied, not valid NetCDF,
  or NetCDF that PyPSA cannot load as a network),
When it's passed to the import path,
Then a stable adapter error is raised carrying one of the four guaranteed reason
  codes and the originating exception chained as its cause,
And it is never silently handed to Network.import_network and misread as a
  malformed-but-real PyPSA network.
Note: naming which OTHER framework a file belonged to is out of scope — that
  needs content-based detection, which this phase does not build.
```

## 6. Functional Requirements

Two decisions must be made and recorded before implementation: **which package owns the `pypsa` runtime call**, and **what public signature the caller uses**. They are *coupled*, not independent. FR-002a fixes the return type as a composer `Network`, and the import-linter layers contract in `backend/pyproject.toml` runs one way - a package may import only the layers below it, and `tz_ps_composer` sits above both `tz_ps_solver_pypsa` and `tz_ps_pypsa`. So whichever package reads the file, the public entrypoint can only live at or above the composer layer. The package choice therefore constrains where the signature can live, and the two must be decided together.

| ID | Description | Priority | Acceptance Criteria | Dependencies |
|---|---|---|---|---|
| FR-001a | **Package ownership.** A decision is recorded for which package owns the `pypsa.Network(path)` call. Evaluated options must include, at minimum: extend `tz_ps_solver_pypsa` (already has the dependency, but exists for solving); a new minimal loader package/module; `tz_ps_composer` taking the `pypsa` dependency at the call site; and **revisiting the "`tz_ps_pypsa` stays pypsa-free" boundary itself**. That boundary is a documented, deliberate invariant with a stated rationale (`tz_ps_solver_pypsa/pyproject.toml:5-9`), so the burden of proof sits with changing it — but it is an evaluated option, not one this PRD forecloses. | Must | A decision record (ADR or explicit sign-off thread, per this repo's convention rule) exists before implementation, naming the chosen package and why the rejected options were rejected. | — |
| FR-001b | **Public API.** A decision is recorded for the public signature a caller uses to import a file. Candidates include an additive method on the composer `Network` (e.g. `Network.import_file("pypsa", path) -> Network`) or a standalone function (e.g. `import_pypsa_netcdf(path) -> Network`). The existing `Network.import_network(framework, network)` signature and behaviour must be preserved unchanged; adding to `network.py` is explicitly permitted. | Must | The decision record names the public signature and its return type (see FR-002a). | FR-001a |
| FR-002a | **Return type and persistence boundary.** The public entrypoint returns an **unsaved composer `Network`** (`tz_ps_composer.network.Network`), which holds the canonical `NetworkModel` — matching what `Network.import_network` already returns (`network.py:57-64`). It does **not** persist to a project or warehouse. Persisting is a separate, existing call (`Network.save` / `Project.save_network`) the caller makes if it wants to; issue #142's phrase "convert into the DWH Network object" is read as *produce the in-memory composer object*, not *write to the warehouse*. | Must | The entrypoint's declared return type is `Network`; no project/warehouse write occurs as a side effect of import; a test asserts an imported network's `version` is `None` until explicitly saved. | FR-001b |
| FR-002b | The chosen loading step calls `pypsa.Network(path)` (or equivalent), producing an object `Network.import_network("pypsa", loaded)` already accepts. | Must | Given a real current-version `.nc` file, when passed through the loading step, then `Network.import_network` succeeds with its existing signature and behaviour unchanged. | FR-001a, FR-001b |
| FR-003 | A PyPSA-Eur-scale `.nc` file imports into a composer `Network` matching PyPSA's own read of the same file **for the canonical projection in §6.1**. | Must | Given a real PyPSA-Eur file, when imported, then component/attribute values **inside** the §6.1 projection match a direct PyPSA-side read, and nothing **outside** it is silently absent. Any gap found during E2 that isn't already in §6.1 **fails the acceptance test**; it may only be added to the exclusion list by explicit approval and an amendment to §6.1, never silently. | FR-002b, tz_ps_pypsa's existing registry and importer |
| FR-004 | Load failures raise a **stable composer/adapter error type** with the originating exception chained (`raise ... from exc`) and a machine-checkable reason from a guaranteed enum: `FILE_NOT_FOUND`, `PERMISSION_DENIED`, `INVALID_NETCDF`, `PYPSA_LOAD_FAILED`, `NOT_A_FILE`. These five are reliably classifiable from what the filesystem and the NetCDF reader report. `NOT_A_FILE` was added at the requirements review: a path that exists but is a directory fits none of the original four - it is not absent, not permission-denied, and its bytes were never read. It also covers a remote URL, which is refused rather than fetched. Unlike the other four it carries **no chained cause**, and that is deliberate: the loader establishes that the path names a local file before opening anything, so nothing has raised. `NOT_A_FILE` means "refused without trying", which is exactly the property the remote-URL case needs. `PYPSA_LOAD_FAILED` means **the load call failed for a reason not otherwise classified** - broader than "readable NetCDF but not a PyPSA network", which was its original phrasing. Anything the reader raises that the other four do not name lands here, so the catch-all is a real reason rather than a sixth member meaning "unclassified", which would be the absence of a reason rather than one. It may carry **optional** detail (e.g. `not_pypsa`, `unsupported_schema`, or the originating exception's type name) when the error provides evidence for it — optional because PyPSA does not reliably distinguish the two, so the distinction is a hint, never a guarantee callers can branch on. Arbitrary PyPSA/xarray exceptions must not leak to callers uncaught. | Must | Given each of the five failure modes, when imported, then the adapter error carries the corresponding enum reason, with no partial import. The four that arise from a filesystem or library exception carry it as `__cause__`; `NOT_A_FILE` carries none, for the reason above. Detail on `PYPSA_LOAD_FAILED` is asserted only where a fixture reliably produces it. | FR-002b |
| FR-005 | Import timing and peak memory are captured for the two stages **within #142's scope**: NetCDF file read, and translation to the composer `Network`. Serialisation and warehouse-write measurement are explicitly **not** part of #142 — see E3. | Should | Given the large-file import runs, then per-stage (read, translate) duration and peak-memory figures appear in the test/benchmark output, alongside the measurement protocol required by the NFRs. | FR-002b, FR-003 |
| FR-006 | Integration test coverage exercises the file-loading step against a real `.nc` fixture (small, and the PyPSA-Eur-scale one). This is new coverage: no existing test opens a real NetCDF file; today's tests all construct already-loaded objects. | Must | A passing test imports a real small `.nc` file end to end through the new loading step. | FR-002b |
| FR-007 | The public signature chosen in FR-001b doesn't require existing `Network.import_network` callers to change if a second framework's own file-loading step is added later — because ownership and signature were decided with that in mind, not because a shared Protocol is built for a second implementation that doesn't exist yet. | Must (design constraint) | Reviewed at design/PR time. | FR-001a, FR-001b |
| FR-008 | A general `Importer` Protocol, typed import-request object, or framework-agnostic plug-in dispatch layer is **not** built this phase. If FR-001a/b identify one as the right long-term shape, it's scoped as separate follow-on work, evidenced by a second real framework. | Won't (this phase) | — | — |
| FR-009 | Calliope's own file-loading or import support is **not** built this phase. | Won't (this phase) | — | — |
| FR-010 | Persisting an imported network to a project or warehouse is **not** part of this work (see FR-002a). | Won't (this phase) | — | — |

### 6.1 The canonical projection

What a PyPSA import produces is a deliberate projection of what PyPSA holds, not a copy of it. This list is **frozen as the acceptance boundary for FR-003**. Each entry is verified against the code and cited. Amendments require explicit approval; they are not an implementation-time discretion.

**Included:** for every non-empty component group except those excluded below, one component per static row, carrying its **non-default input attributes** only, plus per-timestep series for populated, registry-declared series-capable input attributes.

**Excluded, by design:**

| # | Excluded | Mechanism | Citation |
|---|---|---|---|
| 1 | Output/result attributes (e.g. a solved `p`) | `defaults` rows with `status == "Output"` are filtered out before metadata is built; `ComponentModel` is `extra="forbid"` | `statics.py:31-32`, `statics.py:183-187`; asserted by `test_import_pypsa.py:282-296` |
| 2 | `SubNetwork` component group entirely | Explicit skip — wholly Output-derived | `statics.py:235-237` |
| 3 | Static attributes whose value equals the PyPSA default | `_check_non_default` gate on metadata construction | `statics.py:64-68`, `statics.py:183-187` |
| 4 | Unreferenced, unchanged standard `LineType` / `TransformerType` rows | `classify_types` keeps only referenced, user-added, or edited rows | `statics.py:84-113`, `statics.py:245-254` |
| 5 | Dynamic attributes not declared series-capable by the registry for that component type | `if attribute not in capable: continue` | `dynamics.py:136-137` |
| 6 | **All** dynamic series for component types absent from the registry (a warning is logged; statics still import as generic components) | unknown-type branch | `dynamics.py:121-133` |
| 7 | Network-level metadata: CRS, `meta`, snapshot weightings, investment-period weightings, scenario structures | Never read — `import_pypsa_network` constructs `NetworkModel(name=..., framework_name=...)` and thereafter touches only `.components` and `.snapshots` | `statics.py:206-219`, `dynamics.py:49-56` |
| 8 | Structured / MultiIndex snapshots — **unsupported: the import fails**, it does not degrade. A pandas `MultiIndex` iterates as tuples, and `_canonical_timestep` rejects a tuple outright ("MultiIndex / structured timesteps are not supported; provide a flat sequence of timesteps"). This is the one exclusion that surfaces as an error rather than a silent omission, so a PyPSA-Eur file using multi-period or structured snapshots will not import at all. | `tz_ps_models/network.py:164-168` |

**One behaviour that is a fidelity note, not an exclusion:**

- A component failing typed validation falls back to a generic `ComponentModel` rather than failing the import (`statics.py:194-197`). Real PyPSA-Eur data may hit this; if it does, that's a **finding to report** (a registry gap), and it must be counted and reported by E2's test, not passed over silently.

## 7. Non-Functional Requirements

**Performance**

- No fixed time/memory target. The deliverable is a *measurement protocol* (reference machine spec, the exact PyPSA-Eur fixture used — see fixture provenance below — and repetition count) recorded alongside the first baseline numbers, so later runs are comparable. Setting a pass/fail threshold before a baseline exists isn't meaningful.
- Existing in-memory import performance is unaffected: `Network.import_network` is untouched (FR-002b), so callers that already hold a loaded object have no new code in their path.

**Reliability**

- A file that fails to load fails with a typed, informative error (FR-004), never a silent partial import.

**Observability**

- Per-stage timing and memory (FR-005) is logged or otherwise capturable, since that data is this work's explicit second purpose.

**Data**

- No change to `NetworkModel` / `ComponentModel`'s shape. If the PyPSA-Eur file exposes a registry gap (a component type or attribute the generated registry doesn't cover), report it rather than hand-patching the importer under this issue.

**Fixture provenance**

- The PyPSA-Eur-scale fixture used for FR-003, FR-005 and FR-006 needs: a pinned source URL and version/commit; a recorded checksum; its licence noted (PyPSA-Eur is MIT-licensed as of last check — confirm at implementation time); a caching policy (where it's stored between CI runs so it isn't re-downloaded every time); and an explicit decision on whether CI runs against it by default or only on demand, since large-file downloads in CI carry real cost and flake risk.

**Security**

- A malformed or maliciously oversized NetCDF file is a resource-exhaustion vector once this path accepts arbitrary files — worth at least a size sanity check before attempting a load.
- PyPSA's `Network()` constructor supports loading from a remote URL, not just a local path. If this loading step exposes that capability beyond a trusted internal caller, that is a network-boundary decision to make explicitly (restrict to local paths, or accept the remote-fetch surface deliberately), not leave implicit.

## 8. Features Out

- **A general `Importer` Protocol or plug-in dispatch architecture.** No second tracked framework implementation exists to design it against (`tz_ps_osemosys` is not tracked on this branch). FR-001a's decision record may point toward one; building it isn't in scope until there's a real second consumer.
- **Calliope import support**, or any content-based detection of which framework a `.nc` file belongs to.
- **PyPSA v0.3 conversion or schema migration** (#94). Handled as a separate compatibility spike (§11).
- **Persisting an imported network** to a project or warehouse (FR-002a, FR-010). Import returns an unsaved composer `Network`; saving is an existing, separate call the caller makes.
- **Persistence-backend benchmarking**, and any serialisation or warehouse-write measurement. E3 measures read and translate only. Extending the protocol across backends is separate, undecided-priority work.
- **A general old-PyPSA-version migration framework.**

## 9. Domain Concepts & Data Model

**What exists today**

- `Framework` (`tz_ps_models/framework.py`) — a `runtime_checkable` Protocol with a module-level `_frameworks` registry dict. `register` / `get` / `get_all` / `is_registered` are classmethods on the Protocol itself. `PyPSAFramework` (in `tz_ps_pypsa`) is the one concrete, tracked implementation; it registers itself as an import side effect (`Framework.register(PyPSAFramework())` at module scope, `tz_ps_pypsa/__init__.py:50`).
- `Framework.import_network(self, network: Any) -> NetworkModel` — on the Protocol, defaulting to `NotImplementedError`. `PyPSAFramework` implements it by delegating to `PyPSAMethods.import_pypsa_network`, which expects an **already-loaded**, duck-typed network object (accesses `.components`, `.defaults`, `.static`).
- `Network.import_network(cls, framework: Framework | str, network: Any) -> Network` (`tz_ps_composer/network.py:57`) — the composer-level entrypoint, requiring an explicit framework argument and resolving it via `Framework.get()`.
- `SolverRegistry` (`tz_ps_runner/registry.py`) — a separate mechanism in a separate package, keyed by Python entry points (`tz_ps_runner.solvers` group) rather than the in-process `Framework._frameworks` dict. It resolves a `Solver` (from `tz_ps_ports`) and has no import-related role. Import ownership therefore cannot assume the solver's discovery model applies.
- `tz_ps_solver_pypsa` — the sole package depending on the `pypsa` library at runtime (`pyproject.toml:9`, `pypsa==1.2.4`), by explicit design: `tz_ps_pypsa` stays pypsa-free and its converters are duck-typed. Its entry point registers a `Solver`, not an importer.

**The missing piece**

Nothing in the tracked codebase owns "take a `.nc` path, call `pypsa.Network(path)`, hand the result to `Network.import_network`." `tz_ps_pypsa` can't do it without changing its pypsa-free boundary; `tz_ps_solver_pypsa` has the dependency but a different job. FR-001a decides which package does; FR-001b decides what the caller calls.

**Data flow (pending FR-001a/b)**

A caller supplies a `.nc` path → the loading step calls `pypsa.Network(path)` → the resulting duck-typed object is passed to `Network.import_network("pypsa", loaded)` → `PyPSAFramework.import_network` produces a `NetworkModel` within the §6.1 canonical projection → `Network.import_network` wraps it in an **unsaved composer `Network`** (`_version is None`) → returned to the caller. Nothing is written to a project or warehouse (FR-002a, FR-010).

**Integration points**

- `Network.import_network` (`tz_ps_composer/network.py:57`) — reused as-is; its signature and behaviour unchanged. Additive API on the same class is permitted (FR-001b).
- `PyPSAFramework.import_network` (`tz_ps_pypsa/__init__.py:38`) — reused as-is.
- Wherever FR-001a lands the loading step — the one new integration point this work creates.
- `Network.save` / `Project.save_network` — deliberately *not* called by the import path; the boundary where this work stops.

**State management**

- Not applicable. Import is a single request/response operation.

## 10. Architecture & Technical Context

**Current state**

`tz_ps_pypsa` is the only package that knows PyPSA's component and attribute shape, isolated by import-linter contracts and reached only via `Framework` registration. That isolation is intact and correct. What's incomplete is one layer below it: nothing bridges a file on disk to the loaded object `PyPSAFramework.import_network` expects, because the package that would naturally own PyPSA file-reading (`tz_ps_pypsa`) is deliberately kept free of the `pypsa` runtime, and the package that does have the runtime (`tz_ps_solver_pypsa`) exists for solving.

**Technical constraints**

- The "`tz_ps_pypsa` stays `pypsa`-free" boundary is a documented, deliberate invariant with a stated rationale (`tz_ps_solver_pypsa/pyproject.toml:5-9`). It must not be undone *quietly* — but FR-001a explicitly includes revisiting it as an evaluated option, with the burden of proof on the change. What's prohibited is drifting across it without a decision, not deciding to move it.
- Must not introduce a dependency on Calliope or any other framework's library.
- Whatever package gains the `.nc`-reading responsibility needs its memory behaviour checked at PyPSA-Eur scale — a property of PyPSA's own reader rather than of anything built here, but worth confirming rather than assuming.

**Cross-cutting concerns**

- No feature flag — an internal code change, no user-facing toggle.
- No new caching, messaging, or event handling.

**ADR triggers**

- Yes, on two counts: FR-001a (package and dependency ownership, including whether to revisit the pypsa-free boundary) and FR-001b (public API signature and return type). Both are convention choices of exactly the kind this repo's `CLAUDE.md` says must be agreed rather than picked unilaterally, before implementation. This PRD does not pre-decide either. It does fix the return-type and persistence question (FR-002a), since that's a scope boundary rather than a convention.

## 11. Portfolio Epic Decomposition

| Epic | Description | Value | Size | Dependencies | Sequence |
|---|---|---|---|---|---|
| E1: Decide and implement file-loading ownership and public API | Resolve FR-001a (package) and FR-001b (signature), implement the chosen loading step, wire it to the existing `Network.import_network("pypsa", loaded)`. | Closes the gap; everything else needs this to exist. | S–M (depends on the decisions) | An explicit decision record covering both | 1st |
| E2: Large-file PyPSA import, verified against PyPSA-Eur scale | Prove E1 against a real, large PyPSA file, against the §6.1 projection; count and report any generic-fallback components as registry gaps. | Delivers the reason this issue was picked up. | M | E1 | 2nd |
| E3: Read + translate benchmarking instrumentation (**#142 scope only**) | Timing and memory capture for the two stages inside this issue: NetCDF file read, and translation to the composer `Network`. | Gives a reusable fixture and a recorded measurement protocol. | S | E2 | 3rd; can be deferred entirely if no near-term consumer exists |
| (Outside #142) Serialisation + warehouse-write measurement | Extending E3's protocol across persistence backends. | Whoever runs a storage-backend comparison owns this. | — | E3's protocol existing | Not scheduled here |

**#94 (PyPSA v0.3) is a spike, not an epic here.** Its real scope is unknown until the spike runs, so committing to build work against it would overstate confidence in scope nobody has verified.

**Recommended sequence, outside this PRD:** before any v0.3 conversion work is designed, run a real Scenario Builder v0.3 file through `pypsa.Network(path)` with pinned PyPSA 1.2.4 and record what happens. PyPSA's own reader has some backward-compatibility handling (it warns on old versions and attempts the read regardless), so the first step is finding out how far that gets before assuming hand-written conversion logic is needed at all.

## 12. Risks, Dependencies & Open Questions

**Risks**

- **PyPSA-Eur-scale files may expose registry gaps.** Likelihood: medium. Impact: could block E2. Mitigation: report gaps against the registry generator rather than hand-patching the importer.
- **Memory behaviour of `pypsa.Network(path)` at scale is unverified.** Likelihood: low-medium. Impact: E2's baseline might reveal a real scaling problem requiring follow-up (streaming or chunked read) beyond this PRD's scope. Accepted for this phase — recording the baseline is the deliverable.
- **FR-001a's decision could turn out larger than S–M** if none of the obvious homes (extend `tz_ps_solver_pypsa`, new module, composer call site) are clean and the honest answer is revisiting the pypsa-free boundary. Mitigation: timebox the decision itself, recommend a day, before committing to an implementation approach.

**Dependencies**

- None blocking. #92 is a possible future beneficiary of E3's fixture, not a dependency of this PRD — and #92 itself declares a dependency on #91, not on #142; that relationship should not be asserted the other way round.

**Open questions**

- **Blocking, engineering, before E1**: which package owns the `pypsa.Network(path)` call (FR-001a), and what public signature do callers use (FR-001b)? Both need an explicit decision record.
- **Non-blocking, but worth knowing early**: does the intended PyPSA-Eur fixture use multi-period or otherwise structured snapshots? If so, exclusion #8 means it will fail to import outright, and fixture selection needs to account for that — or the fixture becomes the evidence for a separate issue on MultiIndex snapshot support.
- **Non-blocking**: where should per-stage import instrumentation (FR-005) surface — a returned struct, a log line, a pytest-benchmark fixture? Decide during E3.
- **Separate, not blocking this PRD**: does PyPSA's own reader already handle enough of the v0.3-to-current gap that #94 needs little or no hand-written conversion? Answered by the spike in §11.

## 13. Timeline & Phasing

Urgency: `jed72` is picking this up now. No grant milestone or quarterly boundary. Recommend the FR-001a/FR-001b decision record inside the first day or two, since it's a scoping decision more than a build, then E1's implementation, then E2 (the real PyPSA-Eur import), which is what's driving urgency. E3 is optional follow-on, not gated to any particular window.

The #94 spike is separate work, not sequenced against E1–E3; recommend running it whenever someone can spend a day on it, since its output determines whether it's worth scoping further.

No feature flag: an internal code change, not user-facing.
