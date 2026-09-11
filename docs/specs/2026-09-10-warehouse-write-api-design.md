# One write API for the network warehouse

Date: 2026-09-10

## The problem

Writing a network through the warehouse takes four shapes today, and a caller has
to know which one applies before it can write anything.

```python
# create the first version — on the *project* warehouse, keyword args
warehouse.projects.add_network(network, title="create", description="")

# append a version a person made — on the *network* warehouse, wrapped in a value object
warehouse.networks.update(NetworkSave(network=network, title="add wind",
                                      parent_version_id=parent))

# append a version a run made — a different method, a different value object
warehouse.networks.add_run_version(SolveOutput(network=solved, title="results",
                                               run_id=run_id, attempt_id=job_id,
                                               parent_version_id=parent, series=series))
```

Four problems, in the order they hurt:

1. **Creating and appending live on different objects.** `Project._write`
   (`backend/src/tz_ps_composer/project.py:132`) branches on
   `parent_version_id is None` purely to decide which of `warehouse.projects` and
   `warehouse.networks` to call — and the two arms then have different calling
   conventions.
2. **`NetworkSave` earns nothing.** It carries four fields, one of them optional,
   and exists only to be unwrapped one line later. Every call site pays a wrapper
   and an import for it.
3. **`update` and `add_run_version` are the same operation.** Both append a version
   to an existing network. They differ in what the version records and whether it
   becomes the current one — differences that are data, not separate verbs.
4. **`update` is not an update.** It appends; it never modifies a stored version.

## What this changes

`NetworkWarehouse` gets two write methods and no value objects:

```python
class NetworkWarehouse(Protocol):
    def add(self, network: NetworkModel, title: str, *,
            description: str = "") -> VersionInfo: ...

    def update(self, network: NetworkModel, title: str, *,
               description: str = "",
               parent_version_id: VersionId = VersionId.LATEST,
               authored_by: RunAttempt | None = None,
               series: SolvedSeriesSet | None = None) -> VersionInfo: ...
```

`NetworkSave`, `SolveOutput`, `NetworkWarehouse.add_run_version` and
`ProjectWarehouse.add_network` are all deleted, together with the `NetworkSave` and
`SolveOutput` exports from `tz_ps_datawarehouse/__init__.py`.

The call sites become:

```python
warehouse.networks.add(network, "create")
warehouse.networks.update(network, "add wind", parent_version_id=parent)
warehouse.networks.update(solved, "results",
                          authored_by=RunAttempt(run_id=run_id, attempt_id=job_id),
                          parent_version_id=parent, series=series)
```

### Why `add` is not merged in as well

`add` refuses a network that already exists, with `NetworkAlreadyExistsError`, which
`libs/tz_ps_http/src/tz_ps_http/app.py:187` maps to HTTP 409. An upsert cannot
produce that refusal, and the HTTP surface needs it. So `add` stays — and
create-versus-modify is the split every storage API has. The split worth removing
was `update` versus `add_run_version`, which are both "append a version".

### Why `title` is positional and the rest is not

`network` and `title` are passed positionally at essentially every existing call
site (`NetworkSave(_network(), "v2")`, `SolveOutput(solved, "results", run_id=...)`).
`description` is passed positionally at none of them. The keyword-only marker
therefore sits after `title`, which keeps the simple call short —
`networks.update(model, "add wind")` — while closing the one ambiguity that matters:
without the marker, `update(model, "add wind", some_version_id)` silently binds a
version id to `description`.

### `VersionId` gains a `LATEST` sentinel

`parent_version_id` is not optional. Its default is a named value:

```python
# tz_ps_models/version.py
class VersionId(str):
    """A stored version's id. Values beginning with "@" are reserved sentinels and
    can never name a stored version: a git sha is hex, and the JSON adapter's id is
    an integer mtime.
    """

    __slots__ = ()

    LATEST: ClassVar[VersionId]
    """The network's current version. What a save attaches to unless it names a parent."""

    @classmethod
    def __get_pydantic_core_schema__(
        cls, source: Any, handler: GetCoreSchemaHandler
    ) -> core_schema.CoreSchema:
        return core_schema.no_info_after_validator_function(cls, core_schema.str_schema())

VersionId.LATEST = VersionId("@latest")
```

This replaces `VersionId = NewType("VersionId", str)` (`version.py:10`). A `NewType`
cannot carry an attribute, so the sentinel requires a real class, and a bare `str`
subclass is refused by pydantic — `VersionId` is a field type on `VersionInfo`, so it
needs the core-schema hook above.

What that buys: `None` stops doing double duty. Today it is both the port's "attach
to the tip" marker and Python's absence-of-a-value, so the parameter has to be
`VersionId | None` and every adapter branches on `is None` to mean something the
signature does not say. With a named default the parameter is total, and the contract
reads off the signature.

Verified as behaviour-preserving downstream: serialization is unchanged
(`{"version_id":"abc","parent_version_id":null}`), the generated OpenAPI schema is
unchanged (`type: string`, with `parent_version_id` still `anyOf [string, null]`),
equality against a plain `str` holds, and `int(VersionId("12345"))` still works for
the JSON adapter's mtime ids.

**Trap: compare the sentinel with `==`, never `is`.** Pydantic reconstructs the value
through validation, so `VersionId("@latest") is VersionId.LATEST` is `False` while
`==` is `True`. Every adapter check must be `parent_version_id == VersionId.LATEST`.

`VersionInfo.parent_version_id` keeps its `VersionId | None` type on the read side —
see the rejected `UNBOUND` sentinel at the end of this document.

The composer's own `parent_version_id: VersionId | None` in `Project._saved` /
`Project._write` also stays optional, and `project.py:141`'s `if parent_version_id is
None` stays. That `None` answers a different question — "has this network ever been
saved?", which selects `add` over `update` — rather than naming a parent.

### `RunAttempt` groups the two ids that are meaningless apart

```python
# tz_ps_models/run.py
class RunAttempt(NamedTuple):
    """Which attempt at which run authored a version.

    Keyed on the attempt, not the run: a retry is a second attempt at the same run,
    and it must be able to author the version its predecessor failed to.
    """

    run_id: str
    attempt_id: str
```

A `NamedTuple`, mirroring `NetworkKey` (`tz_ps_models/network.py:44`) and
`ComponentKey` — the established shape in this codebase for a port-level identity
that is hashable, immutable and unpackable. It lives in `tz_ps_models` because
`tz_ps_datawarehouse` depends on that package and nothing else
(`libs/tz_ps_datawarehouse/pyproject.toml:7`), so it cannot sit beside `SolveAttempt`
in `tz_ps_ports` without adding a dependency.

This is what makes `authored_by` a better mode discriminator than a bare `run_id`
would be: it names the concept rather than electing one of its fields to stand for
it, and one id can no longer arrive without the other.

**Why `series` is not in it.** Adding `series` would also fold in the "series only
with a run" rule, but it would stop the type being an identity and make it a record —
which is why it would then want a name like `SolveResult`. That record already exists
one layer up as `SolveAttempt(outcome, solved, series)`
(`tz_ps_ports/solve_steps.py:27`), so a second attempt-shaped bundle carrying `series`
would be a near-twin of it, and `worker.publish` would read
`SolveResult(run.run_id, job_id, attempt.series)` where `attempt` is itself a
`SolveAttempt`. `series` is also optional *within* the run case — a solver may write
none — whereas both ids are always present, so bundling them mixes an
always-complete identity with a sometimes-absent payload.

**What this does not fix.** Both fields are `str`, so `RunAttempt(job_id, run.run_id)`
— arguments swapped — type-checks and silently corrupts both the replay key and the
authorship record. Distinct `RunId` and `AttemptId` newtypes would catch it, but
`backend/CLAUDE.md:513-517` records that run and job ids were exactly that once, and
were reverted: `job.py` importing `RunId` from `run.py` stopped `RunView` sitting
beside `Run` without an import cycle. That history strengthens rather than weakens the
`RunAttempt` decision here — grouping the pair is the protection actually available,
not a stand-in for typed ids still to come. The swap itself stays silent regardless.

That risk is sharpened by a field-order clash worth knowing about: `RunAttempt` is
`(run_id, attempt_id)`, matching the warehouse's own vocabulary — the deleted
`SolveOutput`, the git adapter's `_Save(authoring_run_id, attempt_id)` — but `Job` is
`(job_id, run_id)`, the reverse (`tz_ps_models/job.py:81`). Anyone pattern-matching
off `Job` will get the pair backwards, and nothing will complain. Construct it with
keywords — `RunAttempt(run_id=..., attempt_id=...)` — at every site, and prefer that
in the tests too even though positional would be shorter.

### Where the project-existence check goes

`add_network` sits on `ProjectWarehouse` today for a reason that is easy to miss. It
holds the **project** record lock across both the project-existence check and the
network insert, because `ProjectWarehouse.delete()` checks "are there networks left
under this project?" under that same lock. Without one shared lock, a create that
has already passed its own project check can land a network just after `delete` saw
none and removed the project — the exact state `add_network` exists to refuse. Both
adapters document this at `json_project_warehouse.py:135` and
`git_json_project_warehouse.py:279`.

Moving the entry point onto `NetworkWarehouse` therefore means the network adapters
must take that project lock and run that check themselves. Both are derivable from
the `root` path each network adapter already holds, so this needs no new constructor
argument and no injected collaborator.

A new internal module, `adapters/outbound/_project_gate.py`, importing neither
adapter, owns:

- `projects_ref()` and `project_current_ref(segment)` — the project ref names, moved
  out of `GitJSONProjectWarehouse` (which imports `GitJSONNetworkWarehouse`, so the
  network adapter cannot import it back). `GitJSONProjectWarehouse` keeps both as
  one-line delegating classmethods, so its own call sites and the three test
  references to them (`test_git_migration.py:337` and `:454`,
  `test_git_json_warehouse.py:660`) do not move, and ref naming stays reachable from
  the adapter class as it is for `GitJSONNetworkWarehouse.network_current_ref`.
- `json_project_exists(root, name)` and `git_project_exists(root, name)` — the two
  backends check differently, a record file against a ref, and both keep the
  `name == ""` reserved-project short-circuit.
- `project_lock(root, name)` — `record_lock(project_record(root, name))`, **shared by
  both backends**. This is the same lock `_json_mirror.ProjectMirror.held` already
  takes: the registry in `_paths.py` is process-global and keyed on the resolved
  path, so a lock taken from a network adapter and one taken from a project adapter
  are the same lock. That sharing is the whole reason the race stays refused.

`_project_networks.add_network_to` is deleted. `require_existing_project` stays,
for `ProjectWarehouse.list_networks` and `list_network_records`, which keep their
current shape.

**Accepted cost:** `NetworkWarehouse` now raises `ProjectNotFoundError`, taking on a
project concern. The `NetworkWarehouse` class docstring currently argues the
opposite — that creating the first version belongs to `ProjectWarehouse` because
"a network cannot exist without a project, so that's where the project-existence
check naturally lives". That argument is being overruled on purpose: one object
owning network writes is worth more to every caller than keeping the check adjacent
to the thing it checks. The docstring is rewritten to state the new contract and the
lock rule rather than left contradicting the code.

### The misuse rule

- When `authored_by` is supplied, `parent_version_id` must name a real version — it
  may not be left at `VersionId.LATEST`. Attaching a run's results to the tip would
  attach them to an edit made while the solve ran.
- `series` may only be supplied alongside `authored_by`.
- A named `parent_version_id` with no `authored_by` is legal and unchanged: it is how
  a person branches a save from an older version.

The rule that `run_id` and `attempt_id` are given together or not at all is gone from
this list: `RunAttempt` makes it unrepresentable.

A violation raises a plain `ValueError`. This is a programming error that no HTTP
request can provoke, so it gets no `Problem` mapping;
`errors.EmptyIdempotencyKeyError` is the existing precedent for a misuse expressed
as a `ValueError` subclass in this package.

The check lives as one `validate_run_facts()` function beside the Protocol in
`warehouse.py`, and both adapters call it first. This is the only logic in the port
module, justified because the rule belongs to the contract: any future adapter must
apply it identically or the two backends disagree about what a legal call is.

### What `update` does with what it is given

| | `authored_by` omitted | `authored_by` supplied |
|---|---|---|
| becomes the current version | yes | no |
| tip-guarded (`VersionConflictError`) | yes | not applicable — no tip move to guard |
| JSON mirror written (git adapter) | yes | no |
| `parent_version_id` | defaults to `VersionId.LATEST` | must name a real version |
| replay idempotency | none | one version per `RunAttempt.attempt_id` |
| run and `series` recorded | no | yes |

Rows 2 and 3 are consequences of row 1, not independent settings. So there is one
control — does this version become the current one? — plus four pieces of data, and
that is what makes a single method honest rather than a flag soup.

**A version a run authored must not become the current one.** A solve reads one
version and writes another, and a person editing the network while it runs has to
keep the latest version. This is the load-bearing reason the two writes cannot
simply be the same call with the same effects.

**Replay is keyed on the attempt, not the run.** A failed attempt authors a version
too, carrying its status and no outputs. A guard keyed on the run would answer a
retry with that empty version, and the run would then name results it does not hold.

**A save that branches still becomes the current version.** `update` passes its tip
guard unconditionally today, so naming an older `parent_version_id` sets that
version as the new one's parent without leaving the tip behind
(`test_git_json_warehouse.py:258` pins the parent and the version number this
produces). That behaviour is preserved exactly; it is not in scope to change here.

**Honest trade.** Merging moves the fork from *the caller choosing a method* to *one
`if authored_by is None` inside each adapter*. The branch does not disappear, it
relocates. What is bought is a port with one append verb and no value objects; what
is paid is that `update`'s docstring now carries the mode rule above.

## The adapters

Both already have a single internal write path. `GitJSONNetworkWarehouse` funnels
every write through `_write_version(key, _Save(...))`
(`git_json_network_warehouse.py:278`), and `_Save` is already the union of the
fields the public methods take, including `current: _TipGuard | None` for exactly the
"becomes current" control above. `_insert`, `update` and `add_run_version` are three
thin translations onto it. A single public method is the port catching up with the
implementation.

### JsonNetworkWarehouse

`NON_VERSIONED`. It keeps one version, so it ignores `authored_by` and
`parent_version_id` and always replaces what it holds. Two methods collapse to one
with no branch at all, because `SolvedHandover.of(series, ...)` already answers
`None` for `series=None`:

```python
def update(self, network, title, *, description="",
           parent_version_id=VersionId.LATEST,
           authored_by=None, series=None):
    validate_run_facts(authored_by, parent_version_id, series)
    return self._replace_the_version(
        network, SolvedHandover.of(series, self._limits, self._max_inline_length)
    )
```

`add` wraps the existing private `_insert` under the project gate:

```python
def add(self, network, title, *, description=""):
    with project_lock(self._root, network.project_name):
        if not json_project_exists(self._root, network.project_name):
            log_and_raise(logger, ProjectNotFoundError(network.project_name))
        return self._insert(network, title=title, description=description)
```

`_insert` stays private and stays `NetworkMirror.put`'s entry point: a mirror publish
must not re-check the project.

### GitJSONNetworkWarehouse

Keeps both branches, over one `_Save` and the existing `_write_version`, which
already handles `current=None` against a `_TipGuard`:

- `authored_by` omitted — `_tip_guard_for(key)`, which is also the existence check;
  `parent_sha` from the guard when `parent_version_id == VersionId.LATEST`, else from
  `_version_sha_of`; `current=guard`.
- `authored_by` supplied — an explicit `exists` check;
  `_version_this_attempt_wrote(authored_by.attempt_id)` returns early on a replay;
  `current=None`, with `authoring_run_id`, `attempt_id` and `handover` populated.

`add` is the existing `_insert` under the project gate, using
`git_project_exists`, with the same shared `project_lock`.

### Logging

Both adapters keep two distinct messages, branched on `authored_by`: "updated network …"
and "run … authored …". An operator reading logs needs to know that a version was
written by a run and which run, and neither fact is recoverable from a generic
"updated network" line, so collapsing the two into one would lose that.

## Callers

| Site | Change |
|---|---|
| `backend/src/tz_ps_composer/project.py:132` (`Project._write`) | Loses the cross-object branch; both arms call `self._warehouse.networks`. The `NetworkSave` import goes. |
| `libs/tz_ps_runner/src/tz_ps_runner/worker.py:144` (`publish`) | `add_run_version(SolveOutput(...))` becomes `update(solved, title, authored_by=RunAttempt(run_id=run.run_id, attempt_id=job_id), parent_version_id=..., series=...)`. |
| `libs/tz_ps_datawarehouse/.../_json_mirror.py:80` | `update(NetworkSave(network=network, title=""))` becomes `update(network, "")`. |
| `backend/tests/steps/api_problem_documents.py:99` (`_SupersededNetworks`) | The fake's `update` takes the new signature. |

## Testing

No new behaviour, so almost no new test surface — the win is that the existing
suites prove the move. `test_network_warehouse_contract.py` is the boundary that
matters: it is parametrised over both adapters and reads `keeps_every_version` off
the backend fixture, so it is where the merged `update` is pinned for both backends
at once. Following TDD, the contract tests move to the new signature first and are
watched to fail before either adapter changes.

New cases worth adding:

- `update` raises `ValueError` when `series` is given without `authored_by`, and
  when `authored_by` is given with `parent_version_id` left at `VersionId.LATEST`.
- `VersionId.LATEST` compares equal after a pydantic round-trip through `VersionInfo`,
  pinning the `==`-not-`is` rule so a later refactor cannot quietly reintroduce an
  identity check.
- A replay is answered with the first call's version when `RunAttempt` is rebuilt from
  the same two ids, and a *different* `attempt_id` for the same `run_id` authors its
  own version. Both already exist for `add_run_version` and carry over unchanged; they
  are what would catch a swapped-argument `RunAttempt` in the adapters, since the
  types cannot.
- `add` raises `ProjectNotFoundError` for an unknown project, on both backends. That
  assertion exists today only per-adapter against `projects.add_network`.

Two existing tests are load-bearing regression guards and must keep passing with
their behaviour unchanged:

- `test_concurrent_writes.py:304`
  (`test_a_project_delete_waits_for_a_network_being_added`) — the only proof that the
  shared project lock survived the move to `networks.add`.
- `test_concurrent_writes.py:243`
  (`test_a_run_version_racing_a_delete_leaves_nothing_behind`) — the only proof that
  a `current=None` write still settles against a concurrent delete.

`test_import_isolation.py` must also still pass: `_project_gate` pulls in no
database driver.

The `VersionId` change is guarded by the existing `tz_ps_models` suite (which asserts
`parent_version_id is None` for a root version at `test_version.py:30`) and by the
backend's OpenAPI contract check against `contracts/openapi/`. Neither should need
editing; if either moves, the change was not behaviour-preserving.

## Documentation to move with the code

These assert the old shape and become wrong on merge:

- `backend/CLAUDE.md:174` — the "What a run-authored version guarantees" bullet names
  `add_run_version` and `SolveOutput.attempt_id` as the idempotency key; the key is
  now `RunAttempt.attempt_id`.
- `libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/warehouse.py` — module docstring
  and the `NetworkWarehouse` class docstring.
- `libs/tz_ps_datawarehouse/.../_json_mirror.py:5` — "never on `add_run_version`".
- `docs/specs/2026-08-25-solve-result-handover-design.md` — references `NetworkSave`
  and `SolveOutput` in three places. It records a decision that was true when
  written, so it gets a dated note that the two types were later folded into
  `update`, not a silent rewrite.

## Considered and rejected: a `VersionId.UNBOUND` sentinel

Alongside `LATEST`, an `UNBOUND` sentinel was considered, to mean "this version has
no parent" and so remove the `| None` from `VersionInfo.parent_version_id` as well.
It is not adopted, for three reasons.

**No caller could pass it.** The only write with no parent is a network's first
version, and `add` takes no `parent_version_id` at all. So `UNBOUND` would never
appear as an input — only as a value read back off `VersionInfo`.

**It would change the published contract.** `contracts/openapi/core-api.yaml:199`
declares `parent_version_id` as `type: [string, 'null']`, and backend CI checks
itself against that file. Replacing `null` with `"@unbound"` changes how every client
parses a version, in exchange for an internal tidiness win.

**It would name only one of two meanings.** `parent_version_id is None` means both
"this is the root version" (`test_git_json_warehouse.py:211`) and "this backend keeps
no version genealogy" — a `NON_VERSIONED` adapter answers `None` for every version it
returns (`test_network_warehouse_contract.py:349`). A single sentinel spanning both
makes the conflation harder to notice rather than easier. Separating them needs two
distinct values and a contract change, which is worth doing on its own terms and not
as a side effect of this work.

`LATEST` has none of these problems because it is an input only: it is never stored,
never serialized, and never read back.

## Scale and sequencing

Roughly 250 call sites across about 20 files: `NetworkSave` 86, `add_network` 144,
`add_run_version` 37, `SolveOutput` 41. The large majority are in
`libs/tz_ps_datawarehouse/tests/`, concentrated in `test_json_warehouse.py`,
`test_git_json_warehouse.py` and `test_json_git_interop.py`.

The migration is mechanical, because the existing call sites already pass `network`
and `title` positionally and everything else by keyword: `NetworkSave(_network(),
"v2")` becomes `(_network(), "v2")`, and `NetworkSave(stored, f"add {name}",
parent_version_id=held)` becomes `(stored, f"add {name}", parent_version_id=held)`.
No re-keywording, and the tests read the same afterwards. Even so, each file is
migrated and its suite run individually rather than by one repo-wide substitution.

Sequenced as a **parallel change**, not layer by layer. Ordering the commits by layer
— port, then adapters, then callers — leaves the suite broken for four commits in a
row, because a `Protocol` signature change and its ~250 call sites cannot land apart.
Instead each step adds the new entry point beside the old one, migrates the callers,
then deletes the old one, so every commit is green.

`add_network → networks.add` and `add_run_version → update(authored_by=…)` are
renames, so both can coexist with their replacement while callers move. Only
`update`'s own signature is a genuine cutover — one method cannot hold two shapes —
so it is isolated in step 5 and nothing else moves with it.

Seven stages, in order. Each is a self-contained change that leaves the suite green,
so each can be one commit — but the branch may carry more than seven, because review
fixes land as their own commits on top of the stage they correct:

1. `tz_ps_models`: `VersionId` becomes a class with the `LATEST` sentinel and the
   pydantic hook, and `RunAttempt` is added. Lands first and alone, because every
   later commit depends on it and because `VersionId` is the one change that could
   disturb serialization — the existing `tz_ps_models` suite plus the backend's
   OpenAPI contract check are what prove it did not.
2. `_project_gate` module, with `GitJSONProjectWarehouse` delegating its ref names.
   Unused by anything yet.
3. `NetworkWarehouse.add` on both adapters, with `ProjectWarehouse.add_network`
   delegating to it. A pure addition.
4. Migrate the `add_network` callers, then delete `add_network`.
5. `update` takes plain arguments: `NetworkSave` deleted, `parent_version_id`
   defaulting to `VersionId.LATEST`, both adapters, all callers and all ~86 call
   sites together.
6. Fold `add_run_version` into `update` via `authored_by` and `series`, with
   `validate_run_facts`; delete `SolveOutput` and `add_run_version`.
7. Documentation.

`make -C backend test` and `make -C backend lint` pass at the end of **every stage**,
not just the last. That is the property the ordering exists to buy.
