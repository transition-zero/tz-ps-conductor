# Versioned Network State for TZ PS Composer — Product Requirements Document

## Metadata

| Field | Value |
|---|---|
| Title | Versioned network state — Dolt-backed warehouse, cell-level history, and version-pinned solves |
| Author | J Edwards |
| Status | Draft for review |
| Grant link | None — product feature |
| User journey step | **Build & Modify** (touches Execute & Monitor at the solve boundary) |
| Capability area | Network persistence, versioning, and solve reproducibility |
| Related | Nexus `versioned-scenario-state` PRD/HLD (sibling initiative, service-side); Nexus ADR-006; tz-mod/SB DuckDB-AMP thread 2026-07-23 |
| Doc placement | `docs/specs/` is provisional — no spec convention exists in this repo yet; move freely |

## 1. Problem Statement & Opportunity

**Who.** Modellers running the Composer locally; future AI editing assistance; anyone auditing how a network changed between saves.

**What.** The Composer already has real versioning — the `NetworkWarehouse` protocol records a version per save with title/description, supports branching via `parent_version_id`, exposes `diff()` and `get_history()`, and jobs already pin a `version_id`. But the implementation has three structural ceilings:

1. **Versioning is conditional on the user's machine.** The git-backed warehouse (`GitJSONNetworkWarehouse`) requires a `git` binary on PATH; without it the app silently degrades to `JsonNetworkWarehouse` — *no history at all*. A core product capability is currently an environment accident.
2. **Version granularity is the whole model.** Each version is one JSON blob of the entire `NetworkModel` (components + parameters + attached series). `NetworkDiff` is computed in Python at component level (`added/removed/changed_components`) — there is no cell-level answer to "which parameter values changed, from what, to what", and no queryable history ("when did this generator's capacity change and who set it?").
3. **Series don't scale as JSON blobs.** A network with hourly series (8,760 timesteps × hundreds of components) serialises megabytes of JSON per version. Git delta-compresses, but every load parses the full blob, every diff walks the full model, and every version append rewrites it. The Nexus reference example — 10 generators × 8,760 timesteps = 87,600 `s_max_pu` values — is *small* for this domain, and already awkward as a blob.

**Cost of inaction.** Versioning remains a soft feature (absent on git-less machines); change review stays at "component changed" resolution just as AI-assisted editing — which needs *cell-level attribution and preview* — arrives on the roadmap; and series-heavy networks hit blob-size friction exactly as the product targets larger models.

**Opportunity.** Replace the storage engine under the *existing* protocol. Dolt gives the composer everything the git adapter simulates — commits, branches, history, diff — but natively at **cell level over relational tables**, with SQL queryability, real merge with cell-level conflicts, and no dependency on the user's git installation (the Dolt binary ships with the app, exactly as the app already shells out to git today — the subprocess pattern is proven in `_git.py`). The hexagonal architecture means this is one new adapter, not a rework: `DoltNetworkWarehouse` implements `NetworkWarehouse`, and the app doesn't know the difference.

## 2. Goals & Success Metrics

**Goals**

- G1. Versioning works on every machine — no external binary the user must install.
- G2. History is cell-level: any version answers "which cells changed, before/after, by whom" without loading whole models.
- G3. Branch/merge is first-class: `parent_version_id` lineage grows into named branches with cell-level merge conflicts, ready for AI-proposal workflows.
- G4. Every solve is pinned to an immutable version (extends the existing `job.version_id`) with inputs re-materialisable byte-identically.
- G5. Series scale: version append and cell-diff cost is proportional to *what changed*, not model size.

**Success metrics**

| Metric | Type | Target |
|---|---|---|
| Machines with working versioning | Lagging | 100% (vs "those with git" today) |
| Version append (8,760-cell series edit) p95 | Leading | < 1 s |
| Cell-diff between adjacent versions p95 | Leading | < 500 ms at 10⁶-row series tables |
| "What changed" review possible at cell level | Lagging | Yes — before/after per cell, attributed |
| Solve inputs re-materialisable from `version_id` | Lagging | 100%, byte-identical |
| Migration: existing git-warehouse histories importable | Lagging | 100% of versions, lineage preserved |

## 3. Messaging

**To modellers:** "Every save is a real version — see exactly which values changed, branch a what-if without copying the network, and re-run any past solve on exactly the inputs it used. No setup, no git required."

## 4. User Scenarios (BDD-Ready)

**S1 — Cell-level change review.** Priya saves a version after scaling generator G1's `s_max_pu` series by 5% (8,760 cells). History shows one version whose diff is those 8,760 cells with before/after values — not "component G1 changed". *Derivable: cell diff; attribution; O(change) append.*

**S2 — Branch a what-if.** Priya branches `high-demand` from version 12, edits demand series, and switches between branches instantly (no model copy). Merging back surfaces one conflict where `main` also edited the same cell. *Derivable: named branches; O(1) branch; cell-level conflict.*

**S3 — Version-pinned solve.** Priya solves on `high-demand`. The job records the version, inputs are materialised to Parquet stamped with it, and the solver reads those files. Re-materialising weeks later reproduces inputs byte-identically. *Derivable: pinning; materialisation; reproducibility; editing during solve doesn't affect the run.*

**S4 — Versioning without git.** A new user on a locked-down laptop (no git) creates, edits, versions, branches, and solves. No degraded mode. *Derivable: bundled engine; no environment dependency.*

**S5 — Migration.** An existing user's git-warehouse projects import with full version lineage (numbers, titles, parents) intact; the git warehouse remains readable until the user retires it. *Derivable: importer; lineage fidelity; coexistence.*

## 5. Functional Requirements (MoSCoW)

| ID | Requirement | Priority | Acceptance criteria (summary) | Depends on |
|---|---|---|---|---|
| FR-1 | `DoltNetworkWarehouse` / `DoltProjectWarehouse` implement the existing protocols; app selects via `WarehouseKind.DOLT` | Must | Full protocol test suite passes against the new adapter (same suite as git/JSON adapters); names stored verbatim per the warehouse contract | — |
| FR-2 | Relational decomposition: components, parameters, and series stored as tables (registry-derived schema), not a JSON blob | Must | A version append touching N cells writes O(N) rows; full-model load reconstructs a `NetworkModel` equal to the saved one | FR-1 |
| FR-3 | Cell-level diff: `diff()` gains cell resolution (`CellChange {component, parameter, timestep?, before, after}`) while keeping the existing `NetworkDiff` shape as a summary view | Must | S1 demonstrable; existing `NetworkDiff` consumers unaffected | FR-2 |
| FR-4 | Versions are Dolt commits: `VersionInfo` maps 1:1 (version_id=commit hash, parent, title/description=message, created_at) — protocol semantics incl. `delete_version` lineage guards preserved | Must | `get_history()` equivalence vs git adapter on migrated data | FR-1 |
| FR-5 | Bundled engine: Dolt binary ships with the app; subprocess lifecycle (start/stop/health) owned by the adapter; no PATH dependency | Must | S4 on a clean machine with no git and no dolt preinstalled | FR-1 |
| FR-6 | Named branches + merge: branch from any version, list/switch, merge with cell-level conflicts surfaced for resolution | Should | S2 end-to-end; `parent_version_id` behaviour unchanged for linear saves | FR-4 |
| FR-7 | Solve materialisation: inputs written as Parquet stamped with version_id at dispatch; `job.version_id` becomes required for solves from a versioned warehouse | Should | S3; re-materialisation byte-identical | FR-2 |
| FR-8 | Migration importer: git-warehouse → Dolt, full lineage; both warehouses readable side-by-side during transition | Should | S5; interop covered by the existing `test_json_git_interop`-style suite extended to Dolt | FR-4 |
| FR-9 | History queries: parameter-over-versions ("value of X at each version") exposed via the warehouse API | Could | Query answers without loading full models | FR-3 |
| FR-10 | Attribution beyond machine identity: author field per version ready for agent authorship (user vs assistant) | Could | Author stored + surfaced in history | FR-4 |

## 6. Non-Functional Requirements

- **Performance:** version append O(cells changed) — 8,760-cell edit < 1 s p95; branch creation O(1) (copy-on-write); full-model load at 10⁶ series rows ≤ current JSON-blob load time.
- **Footprint:** bundled Dolt binary adds ~100 MB to the install — acceptable for a desktop tool; storage grows with *changes*, not versions × model size (structural sharing).
- **Reliability:** version append is atomic (all cells or none); adapter recovers cleanly from app crash mid-append (no partial version visible); sql-server subprocess restart is transparent to the protocol layer.
- **Compatibility:** JSON and git adapters remain selectable; the protocol is unchanged (additive extensions only); `make lint-imports` boundaries hold — Dolt specifics stay inside the adapter.
- **Typing/quality:** mypy strict, radon grade A, protocol test suite shared across all three adapters (the existing pattern).
- **Licensing:** Dolt is Apache-2.0 — redistributable with the app.

## 7. Features Out

- **Multi-user concurrent editing / live sync (SSE)** — the Composer is single-user local-first; the Nexus sibling PRD owns the multi-writer story. The commit/branch model is deliberately shared so it transfers later.
- **DuckDB WASM read layer** — frontend is embryonic; revisit when the FE exists. The cell-diff API is designed to feed it when it does.
- **Doltgres** — irrelevant here (no Postgres estate to match; dialect is hidden behind the adapter).
- **Operation-encoded bulk edits** — v2 candidate, same rationale as the Nexus PRD.
- **Remote sync/backup of Dolt repos (push to a remote)** — natural later win (DoltHub/self-hosted remote), out of scope now.

## 8. Domain Concepts & Data Model

Existing types keep their roles: `NetworkKey` (project, name) → a Dolt database (or schema) per network; `VersionInfo` → commit metadata; `parent_version_id` → commit parent (merge commits have two); `NetworkDiff` → summary projection of the new cell-level diff; `job.version_id` → the solve pin.

New/changed: **tables** `components(component_type, name, …registry columns)`, `parameters(component_key, parameter, value)`, `series(component_key, parameter, timestep, value)` — schema derived from the pinned PyPSA registry (`make registry`), mirroring how the models package already validates; **CellChange** as above; **Checkpoint** — Parquet materialisation of series tables stamped with version_id, written at solve (local `data/` dir, not object store).

**Substrate note.** Unlike the Nexus PRD, this one is *not* substrate-agnostic: the git adapter has already proven the "shell out to a versioning binary" pattern, and git itself is the incumbent to beat. The comparison that matters is **git-JSON vs Dolt**, and the case for Dolt is granularity (cell vs blob), queryability (SQL vs cat-file), merge (native cell-level vs none), and bundling (we distribute it vs user installs git). A Postgres fallback makes no sense in a local-first desktop tool. The E0 spike therefore tests Dolt against the *git adapter*, not against Postgres.

## 9. Architecture & Technical Context

Hexagonal with enforced boundaries (import-linter): the adapter is the whole blast radius. `_git.py`'s plumbing approach (no working tree, refs as version index) is conceptually close to what the Dolt adapter does with branches/commits — the team has already built one content-addressed versioning adapter, which lowers implementation risk on the second. Subprocess management precedent exists in both `_git.py` and the runner libs. SQLite job store is untouched (jobs are operational state, not versioned model state).

**ADR triggers:** bundling strategy (per-platform binaries, checksum pinning); one Dolt repo per network vs per project (affects cross-network operations and backup granularity); whether `sql-server` runs continuously or per-operation.

## 10. Portfolio Epic Decomposition

| Epic | Scope | Size | Sequencing |
|---|---|---|---|
| **E0 — Spike: Dolt vs git-JSON adapter** | Same protocol suite against a prototype Dolt adapter; measure append/load/diff at 10⁶ series rows vs the git adapter; subprocess lifecycle ergonomics; go/no-go | S (1 wk) | First |
| **E1 — Dolt adapter (linear versioning parity)** | FR-1/2/4/5: protocol-complete adapter, relational schema, bundled binary, `WarehouseKind.DOLT` | M | After E0 |
| **E2 — Cell-level diff & history queries** | FR-3/9: CellChange API, NetworkDiff summary preserved, parameter-over-versions | S | After E1 |
| **E3 — Branch & merge** | FR-6: named branches, merge, conflict surfacing (API-level; UI later) | M | After E1 |
| **E4 — Solve pinning & materialisation** | FR-7: Parquet checkpoints stamped with version_id, byte-identical re-materialisation | S | Parallel with E2 |
| **E5 — Migration & coexistence** | FR-8: git→Dolt importer, interop tests, deprecation path for the git adapter | M | After E1, before default-flip |
| **E6 — Attribution & agent-readiness** | FR-10: author identity per version, groundwork for AI-proposal branches | S | Last |

## 11. Risks, Dependencies & Open Questions

**Risks:** Dolt subprocess lifecycle on user machines (sleep/kill/AV interference) — mitigation: per-operation invocation option, crash-recovery tests (E0 measures both modes). Binary bundling per-platform (macOS notarisation, Windows) — mitigation: piggyback on existing app packaging (`backend/deploy`). Storage growth from many series versions — mitigation: structural sharing measured in E0; `dolt gc` scheduled. Migration fidelity — mitigation: E5 gated on 100% lineage equivalence over real user warehouses.

**Dependencies:** app packaging/distribution pipeline for the bundled binary; pinned registry for relational schema derivation.

**Open questions:** OQ-1 repo granularity (per network vs per project) — blocks E1 schema. OQ-2 sql-server (long-running) vs CLI-per-operation — E0 answers. OQ-3 does the JSON (non-versioned) adapter survive as an export format only, or as a live fallback? OQ-4 frontend timeline — determines when the cell-diff API gets its first real consumer.

## 12. Timeline & Phasing

No external deadline. **E0 (1 wk) → go/no-go → E1 → E2+E4 parallel → E3 → E5 → default-flip to `WarehouseKind.DOLT` → E6.** The git adapter remains the default until E5's migration gate passes; flipping the default is a config change with the git adapter retained one release as rollback.

---

*Reviewer challenges before HLD sign-off: OQ-1/OQ-2 must close (they shape the adapter); E0 thresholds proposed: append < 1 s at 8,760 cells, cell-diff < 500 ms at 10⁶ rows, full-load ≤ git-adapter parity, crash-mid-append leaves no partial version.*
