# Design doc: importing a real-world PyPSA NetCDF file (issue #142)

> **Status: Draft, and deliberately staying Draft.** This is a decision brief, not an implementation-ready design. It cannot become one until FR-001a (which package owns the `pypsa.Network(path)` call) and FR-001b (the public signature and return type) are decided. When they are, the four-option section below should be **replaced** by the selected design and its dependency direction, and this banner removed.

Companion to [`prd-142-framework-agnostic-netcdf-import.md`](./prd-142-framework-agnostic-netcdf-import.md). Every class and file reference below is checked against the live checkout and cited.

## What's new vs what's existing

| Piece | Status | Lives in |
|---|---|---|
| `Framework` Protocol (`name`, `component_types`, `make_component`, `import_network`) | **Existing**, unchanged | `tz_ps_models/framework.py` |
| `PyPSAFramework.import_network` — takes an already-loaded, duck-typed network object | **Existing**, unchanged | `tz_ps_pypsa/__init__.py:38` |
| `Network.import_network(framework, network)` — the composer-level entrypoint, already requires a named framework | **Existing**, unchanged | `tz_ps_composer/network.py:57` |
| `SolverRegistry` — entry-point discovered, resolves a `Solver` per framework | **Existing**, unaffected. A separate mechanism from `Framework`, so import ownership cannot assume the solver's discovery model applies. | `tz_ps_runner/registry.py` |
| `pypsa` runtime dependency | **Existing**, deliberately confined to one package | `tz_ps_solver_pypsa` only (`pyproject.toml:9`) |
| `Network.save` / `Project.save_network` | **Existing**, and deliberately **not called** by the import path — import returns an unsaved `Network` (PRD FR-002a) | `tz_ps_composer` |
| A step that calls `pypsa.Network(path)` and hands the result to `Network.import_network` | **Missing.** The core gap #142 closes. | TBD — FR-001a |
| A public entrypoint for "import this file" (e.g. `Network.import_file("pypsa", path) -> Network`, or a standalone function) | **Missing**, and coupled to the above: the return type is a composer `Network`, and the layers contract only allows the entrypoint at or above the composer layer | TBD — FR-001b |
| A stable adapter error type with distinct load-failure reasons | **New** (PRD FR-004) | Wherever the loading step lands |
| Canonical-projection documentation | **New documentation of existing behaviour**, frozen in PRD §6.1 and citing `statics.py` / `dynamics.py`. No new code. | `tz_ps_pypsa` (docs/comments) |
| Read + translate benchmarking | **New**, #142 scope only (serialisation/warehouse-write measurement is outside #142) | Wherever the loading step lands (E3) |
| A general `Importer` Protocol / plug-in architecture | **Not built.** No second tracked framework implementation exists to design it against. | — |
| `tz_ps_osemosys`'s own importer | **Not tracked** on this branch (`git ls-files` returns nothing for this path) — cannot be cited as a second working example | — |

## The import path, as it exists today

```mermaid
flowchart TB
    subgraph CALLER["Caller"]
        U["e.g. a test, or a future API handler"]
    end

    subgraph COMPOSER["tz_ps_composer"]
        NI["Network.import_network(framework, network)<br/>EXISTING — already requires a named framework<br/>network.py:57"]
    end

    subgraph MODELS["tz_ps_models"]
        FW["Framework Protocol + registry<br/>EXISTING — name / component_types / make_component / import_network<br/>framework.py"]
        NM["NetworkModel / ComponentModel<br/>EXISTING, unchanged"]
    end

    subgraph PYPSAPKG["tz_ps_pypsa — deliberately pypsa-runtime-free"]
        PF["PyPSAFramework.import_network(network: Any)<br/>EXISTING — expects an ALREADY-LOADED duck-typed object<br/>__init__.py:38"]
    end

    subgraph GAP["The missing pieces — FR-001a / FR-001b"]
        API["? public entrypoint, e.g. Network.import_file('pypsa', path) -> Network<br/>NOT BUILT — signature undecided (FR-001b)"]:::gap
        LOAD["? pypsa.Network(path) -> loaded object<br/>NOT BUILT — owning package undecided (FR-001a)"]:::gap
    end

    subgraph SAVE["Out of scope"]
        PERSIST["Network.save / Project.save_network<br/>EXISTING — deliberately NOT called by import"]:::oos
    end

    subgraph SOLVERPKG["tz_ps_solver_pypsa — the only package with the pypsa runtime dependency"]
        SOLVER["PyPSASolver<br/>EXISTING, unrelated purpose (solving, not importing)"]
    end

    U -->|"has a .nc path, not a loaded object"| API
    API --> LOAD
    LOAD -->|"loaded pypsa.Network-like object"| NI
    NI --> FW
    FW --> PF
    PF --> NM
    NI -.->|"returns an UNSAVED composer Network"| U
    U -.->|"caller's own separate choice"| PERSIST

    classDef gap fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#7f1d1d
    classDef oos fill:#f1f5f9,stroke:#94a3b8,stroke-width:1px,stroke-dasharray:4 3,color:#475569
```

The red boxes are the new code. They are not the whole of the work: qualifying the canonical projection against a real file (PRD §6.1 and E2) and the read/translate instrumentation (E3) are both real effort that produce no new production classes.

## Where the missing step could live — four options, not a decision

**Replace this whole section once FR-001a is decided.** These are alternatives for the ADR to weigh, not a proposal. Note that FR-001b (the public signature) is *coupled* to this one, not separate. Because FR-002a fixes the return type as a composer `Network` and the layers contract lets a package import only the layers below it, the public entrypoint can only live at or above `tz_ps_composer` - whichever package below it reads the file.

```mermaid
classDiagram
    class Framework {
        <<Protocol, EXISTING, tz_ps_models>>
        +name: str
        +component_types: tuple
        +make_component(data) ComponentModel
        +import_network(network: Any) NetworkModel
    }
    class PyPSAFramework {
        <<EXISTING, tz_ps_pypsa, pypsa-runtime-free>>
        +import_network(network: Any) NetworkModel
    }
    class OptionA_ExtendSolverPkg {
        <<option A — tz_ps_solver_pypsa>>
        +load_network(path) Any
        note: "already has the pypsa dependency;\nrepurposes a solve-focused package for import"
    }
    class OptionB_NewPackage {
        <<option B — new minimal package/module>>
        +load_network(path) Any
        note: "clean ownership; one more package to maintain"
    }
    class OptionC_ComposerCallSite {
        <<option C — tz_ps_composer takes the pypsa dependency directly>>
        +load_network(path) Any
        note: "simplest wiring; composer stops being framework-agnostic\nat the dependency level, only at the code level"
    }
    class OptionD_RevisitBoundary {
        <<option D — tz_ps_pypsa takes the pypsa dependency>>
        +load_network(path) Any
        note: "the natural home on paper; requires overturning a documented,\ndeliberate invariant (tz_ps_solver_pypsa/pyproject.toml:5-9).\nBurden of proof sits here, but it is on the table."
    }

    Framework <|.. PyPSAFramework : implements
    OptionA_ExtendSolverPkg ..> PyPSAFramework : hands loaded object to
    OptionB_NewPackage ..> PyPSAFramework : hands loaded object to
    OptionC_ComposerCallSite ..> PyPSAFramework : hands loaded object to
    OptionD_RevisitBoundary ..> PyPSAFramework : hands loaded object to
```

None of these is an `Importer` Protocol, because there's no second implementation to abstract over yet. Whichever option is chosen should be written as a plain function or small class, not a new Protocol, until a second framework's real file-loading need shows up.

**Candidate public signatures (FR-001b), constrained by the above:**

| Candidate | Note |
|---|---|
| `Network.import_file("pypsa", path) -> Network` | Additive on the existing class; reads naturally next to `Network.import_network(framework, network)` and mirrors its framework-first argument order. Requires editing `network.py`, which is permitted — only the *existing* signature is protected. |
| `import_pypsa_netcdf(path) -> Network` | Framework named in the function, not the argument. Simpler now; a second framework means a second function rather than a second argument value. |

## Flow 1 — large-file import, happy path (E1 + E2)

```mermaid
sequenceDiagram
    participant U as caller
    participant API as public entrypoint (FR-001b, signature TBD)
    participant L as loading step (FR-001a, package TBD)
    participant PP as pypsa.Network(path)
    participant NI as Network.import_network (existing)
    participant FW as Framework.get("pypsa") (existing)
    participant PF as PyPSAFramework.import_network (existing)

    U->>API: import_file("pypsa", path)
    API->>L: load(path)
    L->>PP: pypsa.Network(path)
    PP-->>L: loaded pypsa network object
    L-->>API: loaded object
    API->>NI: Network.import_network("pypsa", loaded)
    NI->>FW: Framework.get("pypsa")
    FW-->>NI: PyPSAFramework instance
    NI->>PF: framework.import_network(loaded)
    PF->>PF: build NetworkModel within the frozen canonical projection (PRD §6.1)
    PF-->>NI: NetworkModel
    NI->>NI: wrap in composer Network, _version = None
    NI-->>API: Network (unsaved)
    API-->>U: Network (unsaved)
    Note over U: Persisting is the caller's separate choice —<br/>Network.save / Project.save_network. Import never writes.
```

Everything from `Network.import_network` onward is existing code, including the return type: it constructs and returns a composer `Network` holding the `NetworkModel`, not the `NetworkModel` itself (`network.py:57-64`). Only `API` and `L` are new.

## Flow 2 — load failure, refused with a stable typed error (FR-004)

```mermaid
sequenceDiagram
    participant U as caller
    participant API as public entrypoint
    participant L as loading step
    participant PP as pypsa.Network(path)

    U->>API: import_file("pypsa", path)
    API->>L: load(path)
    L->>PP: pypsa.Network(path)
    PP-->>L: raises (OSError, xarray/netCDF4 error, PyPSA error, ...)
    L->>L: classify into a guaranteed reason:<br/>FILE_NOT_FOUND | PERMISSION_DENIED |<br/>INVALID_NETCDF | PYPSA_LOAD_FAILED
    L-->>API: PypsaLoadError(reason=..., detail=optional, __cause__=original)
    API-->>U: refused, reason-tagged, original exception chained
    Note over L: Arbitrary PyPSA/xarray exceptions do not leak uncaught.<br/>PYPSA_LOAD_FAILED may carry optional detail<br/>(not_pypsa / unsupported_schema) where PyPSA's own<br/>error supports it — a hint, not a branchable guarantee.
    Note over U: Naming which OTHER framework the file belonged to<br/>is out of scope — that needs content detection (PRD §8).
```

## Flow 3 — PyPSA v0.3 compatibility spike (#94, not part of this PRD's build)

```mermaid
sequenceDiagram
    participant Eng as engineer running the spike
    participant PP as pypsa.Network(path), pinned 1.2.4
    participant Rec as spike notes

    Note over Eng,Rec: Not a build flow. A one-day investigation, output is a<br/>decision record, not shipped code.
    Eng->>PP: pypsa.Network(v0.3_file_path)
    alt PyPSA's own backward-compat handling reads it (possibly with warnings)
        PP-->>Eng: loaded object, some warnings
        Eng->>Rec: record what was read correctly vs what warned/dropped
        Note over Rec: If this gets far enough, existing Network.import_network<br/>may already handle it — no new conversion code needed.
    else PyPSA's reader rejects the file outright
        PP-->>Eng: raises
        Eng->>Rec: record the exact failure — this is the real scope of #94
    end
```

The point of running it this way round is that it establishes what PyPSA's own reader already does with the file before any conversion logic is designed.

## What this doc deliberately doesn't show

- A Calliope integration flow. With no tracked second-framework implementation to point to, one would assert future-proofing rather than demonstrate it.
- A finished `Importer` Protocol. See the four-option diagram above — this is an open decision, not a design.

## Open items this doc doesn't resolve

These are why it stays in Draft.

- **FR-001a**: which of options A/B/C/D owns the `pypsa.Network(path)` call.
- **FR-001b**: which public signature callers use, and where it lives.
- Where read/translate benchmarking instrumentation (E3) actually surfaces.
- The #94 spike's outcome, which determines whether any conversion code gets designed at all.

Once FR-001a and FR-001b land, replace "Where the missing step could live" with the selected design and its dependency direction, refresh Flows 1 and 2 with the real names, and drop the Draft banner.
