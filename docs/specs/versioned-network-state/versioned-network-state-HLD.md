# Versioned Network State — High-Level Design (TZ PS Composer)

> **Status:** Draft · accompanies [versioned-network-state-PRD.md](./versioned-network-state-PRD.md)
> **Author:** J Edwards · **Last updated:** 2026-08-12
> **Relationship to the Nexus HLD:** same commit/branch/checkpoint concepts, different context — single-user local-first desktop tool, no service tier, no live-sync layer. The substrate question is **Dolt vs the existing git-JSON adapter** (not vs Postgres — there is no Postgres estate here).

## 1. Design overview

Replace the storage engine beneath the existing `NetworkWarehouse`/`ProjectWarehouse` protocols with a Dolt-backed adapter, decomposing the per-version JSON blob into relational tables so that versions, diffs, branches, and merges operate at **cell** granularity. Nothing above the protocol changes; the protocol grows additive extensions (cell diff, named branches, author).

Three ideas carry over from the Nexus sibling design:

- **Version = commit.** `VersionInfo` maps 1:1 onto a Dolt commit (`version_id` = hash, `parent_version_id` = parent, title/description = message). Linear saves behave exactly as today; branching stops being a `parent_version_id` bookkeeping detail and becomes a first-class ref.
- **Checkpoint at the solve boundary.** Solve inputs are materialised to Parquet stamped with the version_id and read by the solver from disk — the runner never touches the versioned store. Extends the existing `job.version_id` pin into byte-identical reproducibility.
- **Diff is derived, not stored.** Cell-level change sets come from `dolt_diff` between commits; the existing `NetworkDiff` (component-level) becomes a summary projection over them.

What deliberately does **not** carry over: the mutation-API service tier, SSE fan-out, object-store signed URLs, and DuckDB-WASM composition — all multi-user service concerns owned by the Nexus initiative. The Composer talks to its warehouse in-process, as it does today.

## 2. Container diagram (C4 level 2)

```mermaid
flowchart LR
    subgraph app["Composer app (local process)"]
        API["tz_ps_composer<br/>HTTP API + app services"]
        WH["Warehouse protocols<br/>NetworkWarehouse · ProjectWarehouse"]
        RUN["tz_ps_runner / durable_runner<br/>jobs pinned to version_id"]
        API --> WH
        API --> RUN
    end

    subgraph adapters["tz_ps_datawarehouse adapters"]
        DOLT["DoltNetworkWarehouse (new)<br/>components · parameters · series tables<br/>commits = versions · branches · cell diff"]
        GITJ["GitJSONNetworkWarehouse (incumbent)<br/>one JSON blob per version<br/>requires user-installed git"]
        JSONW["JsonNetworkWarehouse<br/>no history — fallback/export"]
    end

    subgraph engine["Bundled Dolt engine"]
        DSRV["dolt subprocess<br/>sql-server or CLI-per-op (OQ-2)<br/>ships with the app — no PATH dependency"]
    end

    DISK[("Local data dir<br/>Dolt repos · Parquet checkpoints<br/>SQLite job store")]

    SOLVER["Solver adapters<br/>tz_ps_solver_pypsa · tz_ps_osemosys<br/>read Parquet checkpoints"]

    WH --> DOLT
    WH -.->|"legacy · migration source"| GITJ
    WH -.->|"fallback/export"| JSONW
    DOLT --> DSRV
    DSRV --> DISK
    GITJ --> DISK
    RUN --> SOLVER
    SOLVER --> DISK
    DOLT -- "materialise checkpoint<br/>@version_id at solve" --> DISK
```

Boundary rules: Dolt specifics never escape the adapter (import-linter enforced, as today); the runner and solvers read only Parquet checkpoints, never the versioned store; the git adapter remains wired for migration reads until E5 completes.

## 3. Sequence — reference example (PRD S1/S2/S3)

Same reference example as the Nexus HLD, in composer terms: network with 10 generators × 8,760 timesteps (87,600 `s_max_pu` series cells), one series edit, a branch, and a pinned solve.

```mermaid
sequenceDiagram
    autonumber
    participant UI as Composer UI / API client
    participant WH as DoltNetworkWarehouse<br/>(via protocol)
    participant D as Dolt engine<br/>(bundled subprocess)
    participant FS as Local data dir
    participant R as Runner + solver

    rect rgba(128,128,128,0.08)
        note over UI,D: Save a version (S1)
        UI->>WH: update(network, title="Scale G1 +5%")
        WH->>D: UPDATE series … 8,760 rows in one txn
        WH->>D: dolt_commit (author, message) → version V13
        WH-->>UI: VersionInfo{V13, parent=V12}
    end

    rect rgba(128,128,128,0.08)
        note over UI,D: Review the change (S1)
        UI->>WH: diff(V12 → V13)
        WH->>D: dolt_diff series
        D-->>WH: 8,760 cells before/after
        WH-->>UI: CellChanges + NetworkDiff summary
    end

    rect rgba(128,128,128,0.08)
        note over UI,D: Branch a what-if (S2)
        UI->>WH: create_branch("high-demand", from=V13)
        WH->>D: dolt_branch — copy-on-write, O(1)
        note over D: edits on the branch commit as V14, V15…
    end

    rect rgba(128,128,128,0.08)
        note over UI,R: Version-pinned solve (S3)
        UI->>WH: solve(branch="high-demand")
        WH->>D: read series @V15
        WH->>FS: write s_max_pu.parquet stamped @V15
        WH->>R: job{version_id=V15, checkpoint paths}
        R->>FS: read Parquet — solver never sees Dolt
        note over R: result reproducible#59;<br/>editing continues freely on any branch
    end
```

Load-bearing properties: **atomic append** (2–3: 8,760 cells = one version, crash mid-append leaves nothing visible), **O(change) cost** (append and diff touch changed cells, not the model), **O(1) branch** (11), **solver isolation** (14–16: solvers read files, reproducible from the pin).

## 4. Component responsibilities

| Component | Owns | Explicitly does not own |
|---|---|---|
| `DoltNetworkWarehouse` | Protocol implementation; relational schema (registry-derived); commit/branch/diff mapping; checkpoint materialisation; subprocess lifecycle | Leaking Dolt concepts upward; job state |
| Bundled Dolt engine | Storage, commits, branches, diffs, merges, conflicts | Being user-visible; being on PATH |
| `GitJSONNetworkWarehouse` | Legacy reads + migration source until E5 | New writes after default-flip |
| Runner + solver adapters | Executing jobs against Parquet checkpoints; `job.version_id` bookkeeping | Reading the versioned store |
| Migration importer (E5) | git → Dolt with lineage fidelity | Rewriting history semantics |

## 5. Protocol mapping (existing → Dolt)

| Protocol operation | Dolt implementation |
|---|---|
| `add_network` / first version | create tables from registry schema + initial commit |
| `update(…, parent_version_id)` | txn of cell writes + `dolt_commit`; explicit parent → commit on/branch from that ref |
| `get(key, version_id)` | read tables `AS OF` commit |
| `diff(…, version_id)` | `dolt_diff` → CellChanges → summarised to `NetworkDiff` |
| `get_history` | `dolt_log` mapped to `VersionInfo` list |
| `delete_version` (+ lineage guards) | ref surgery with the same `VersionHasDerivedVersionsError`/`LastVersionError` semantics enforced in the adapter |
| *(new)* `create_branch` / `merge` | `dolt_branch` / `dolt_merge` + `dolt_conflicts` surfaced as typed results |

The protocol's name-verbatim contract holds: authoritative names live in table rows; branch/ref names use the same lossy-slug rule as the git adapter's refs.

## 6. Failure modes

- **Crash mid-append:** the version is a single transaction + commit — either fully visible or absent; on restart the adapter verifies HEAD consistency before serving.
- **Subprocess death:** adapter health-checks and restarts (sql-server mode) or is inherently stateless (CLI-per-op mode). OQ-2's E0 measurement decides the default.
- **Migration divergence:** importer is read-only over the git warehouse; verification pass replays both histories and compares `get()` at every version before the git adapter is demoted.
- **Disk pressure:** structural sharing bounds growth; `dolt gc` runs at app idle; checkpoints are regenerable and eligible for cleanup by age.

## 7. E0 spike — go/no-go

| Measurement | Threshold | Notes |
|---|---|---|
| Version append, 8,760-cell edit | < 1 s p95 | vs git adapter baseline |
| Cell diff at 10⁶-row series tables | < 500 ms p95 | no git-adapter equivalent exists — this is new capability |
| Full-model load | ≤ git-adapter parity | blob parse vs table scan |
| Crash mid-append | no partial version visible | kill -9 harness |
| Subprocess ergonomics | qualitative | sql-server vs CLI-per-op → OQ-2 |
| Bundled-binary startup overhead | < 500 ms to first query | cold app start |

A red on append/load parity kills the initiative cheaply (the git adapter stays); a red only on sql-server ergonomics selects CLI-per-op mode rather than killing anything.

## 8. Open items

OQ-1 repo granularity (per network vs per project — affects `list()` across projects and backup story) · OQ-2 subprocess mode (E0 answers) · OQ-3 fate of the plain-JSON adapter (export-only recommended) · OQ-4 first UI consumer of CellChanges (frontend timeline). Plus one HLD-local: whether checkpoint Parquet lives beside the Dolt repo or in the existing `data/` layout — recommend beside the repo, keyed by version_id, so cleanup is mechanical.
