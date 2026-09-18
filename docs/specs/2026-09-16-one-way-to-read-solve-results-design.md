# One way to read the results of a solve, and a solve that moves the current version

Date: 2026-09-16

## The problem

A solve writes its output as a new version of a network, and that version never becomes
the current one — the current version stays the input a person last edited. A caller who
wants results must therefore find the version a solve authored, and there are three
different ways to do it.

The blanket refusal is the second problem here. It exists to stop a solve overwriting an
edit made while it ran, which is a real hazard, but it fires whether or not anyone edited
anything. In the ordinary case — solve a network, nobody touches it, read it back — the
person is left holding the input they started from and has to go looking for the result.

**The runner, by run id.**

```python
# tz_ps_runner/runner.py:131
def result(self, run_id: str) -> RunResult: ...
```

**The HTTP route, by walking the history.** It does not use `Runner.result`; it takes the
last version whose status is `SUCCEEDED`.

```python
# tz_ps_http/routes.py:303
def _last_solved(holder: Project, name: str) -> VersionId:
    history = holder.network_history(name)
    solved = [each for each in history if each.status is NetworkStatus.SUCCEEDED]
    if not solved:
        raise NetworkNotSolvedError(holder.name, name, history[-1].status.value)
    return solved[-1].version_id
```

**The notebook, by reaching past `Project` into the warehouse.**

```python
# docs/examples/pypsa/example-3/import_a_preconstructed_model.ipynb, cell 23
history = get_warehouse().networks.get_history(key)
assert history[-1].authoring_run_id is not None, 'the solve authored the latest version'
```

Two things are wrong here, and only one of them is the duplication.

**Neither object can answer the question.** `Project` has `network_history`,
`network_version` and `load_network`, but nothing that says "the results", so a caller
working by network name must copy the history walk or reach into the warehouse — which is
what the notebook does. And `Network`, the object a person actually holds after solving,
cannot answer it either, although it is the one that reads most naturally:
`network.get_results()`.

**The duplication is not the methods — it is the search.** `Runner.result` asks "which
version did *this run* write"; `_last_solved` asks "which version did the last successful
solve write". Those are different questions with different keys, and both are legitimate.
What is duplicated is the walk over `get_history` underneath them, written twice:

```python
# tz_ps_runner/runner.py:149
return next(
    (info.version_id for info in reversed(history) if info.authoring_run_id == run_id),
    None,
)
```

Removing one of the two methods would not fix that. Giving them one search would.

## What this changes

`NetworkWarehouse` grows one filtered listing. `Project`, `Runner` and the HTTP route all
narrow through it, and the two hand-written walks are deleted.

The filter belongs on the warehouse rather than in a helper the callers share, because
`tz_ps_runner` sits below `tz_ps_composer` in the layers contract. A search that lived on
`Project` could never serve `Runner`, and the second code path would survive.

### One listing, on the warehouse

`NetworkWarehouse.get_history` (`warehouse.py:254`) becomes `list_versions`, and takes the
filters:

```python
def list_versions(
    self,
    key: NetworkKey,
    *,
    solved: bool | None = None,
    status: NetworkStatus | None = None,
    run_id: str | None = None,
    parent_version_id: VersionId | None = None,
) -> list[VersionInfo]:
    """Versions of a network, oldest first, narrowed by whichever filters are given.

    ``solved`` selects on authorship: True for the versions a run wrote, False for
    the versions a person saved. It is not ``status``, which a person-saved version
    also carries, as NOT_RUN.

    Filters AND together. Raises NetworkNotFoundError if the network is absent.
    """
```

The rename is the point at which the name stops contradicting the vocabulary: this is a
listing, and `get_` is for a read of one thing by key. Four filters on a method called
`get_history` is the shape the Naming section exists to prevent.

`solved` and `status` answer different questions, and neither derives the other.
`status` is a fact about content — this version holds a successful solve's outputs.
`solved` is a fact about provenance — a run wrote this version.

They come apart in both directions. A version can hold results without a run having
written it: load a solved version, save it unedited, and the copy keeps `SUCCEEDED` with
no authoring run, because `clear_results` only fires on an edit (`network.py:374`, `:457`).
And a run's version need not hold results: a failed attempt authors one carrying its
status and nothing else. So `status=NOT_RUN` is not "what a person saved", and
`solved=True` is not "what succeeded".

`solved` is what makes the issue's `list_solves` a filter rather than a method. "Every
solve, whatever the outcome" is a *set* of statuses, not a value, and a caller passing
`{SUCCEEDED, FAILED, INFEASIBLE, INVALID}` by hand has to stay in step with the enum as it
grows. `solved=False` — the versions a person saved — has no spelling in `status` at all.

Nothing else in this change uses it: `get_results` narrows on `status` and
`Runner.result` on `run_id`. That is the honest size of its case.

Every way of finding a solved version becomes the same call:

| Caller | Call |
| --- | --- |
| The notebook, showing what happened to a network | `list_versions(name)` |
| Every solve, whatever its outcome | `list_versions(name, solved=True)` |
| What `_last_solved` did | `list_versions(name, status=SUCCEEDED)[-1]` |
| What `_version_authored_by` did | `list_versions(key, run_id=run_id)[-1]` |
| What solving *this input* produced | `list_versions(name, parent_version_id=v)` |

The last row is new. A run-authored version is written off the version that was actually
solved, so `parent_version_id` answers the question an editor asks after saving twice and
solving both — and nothing today can answer it.

The filtering itself is one private helper inside `tz_ps_datawarehouse`, applied by both
adapters to the history they build, so the two backends cannot drift. An adapter is free
to push a filter down into git or SQL later without changing the contract.

#### What a non-versioned backend answers

A `NON_VERSIONED` adapter stores no authoring run. Its listing
(`json_network_warehouse.py:307`, `get_history` today) answers exactly one `VersionInfo`,
built with the stored network's `status` and with `authoring_run_id` left unset.

So on that backend `solved` and `run_id` narrow to nothing, while `status` still narrows
correctly. This is the same rule `update` already follows for `title` and
`parent_version_id`, and it is why `get_results` below searches on `status=SUCCEEDED`
rather than on `solved=True`: the latter would silently return no results at all on
non-versioned storage.

The Protocol states this, and the contract suite asserts it against both backends. A
guarantee nobody asserts is a guarantee that quietly stops holding.

### A solve advances the current version

A run-authored version becomes the current version when the current version is still the
one the run solved. When it is not — someone saved while the solve ran — the version is
written off its parent as it is today and current stays where that person put it.

This is a compare-and-set, and the adapter already has the machinery for it.
`_appended_by_a_person` passes a `_TipGuard` naming the ref and the sha it must still
hold; `_appended_by_a_run` passes `current=None` (`git_json_network_warehouse.py:472`).
The run path passes a guard whose `expected` is the parent it solved.

The two paths differ in what a lost race means, and that is the part that is new rather
than a reuse. For a person's save a moved tip is a fault and raises `VersionConflictError`.
For a run it is ordinary: the solve still succeeded and its version is still written, it
simply does not advance. So the guard gains a disposition it does not have today —
*advance if the ref still holds `expected`, otherwise leave it* — and it must be one step
with the version write, for the reason `update` already gives: checking and then writing
is last-write-wins however each half is locked.

**The outcome of the solve is not part of the rule.** An earlier draft of this design
added a second condition, that only a `SUCCEEDED` version advances, so that a failed
attempt could not replace a person's model with an empty one. That condition is gone,
because it makes a plain read lie: after an infeasible solve the current version would
still report `NOT_RUN`, and nothing a person reads would say the solve ran at all. The
honest answer is the failure. Earlier results stay reachable, because `get_results`
searches for the most recent `SUCCEEDED` version rather than reading the current one.

Two cases do not advance:

- **A replayed publish.** `_appended_by_a_run` answers with the version the first call
  wrote and writes nothing; it must not move current either, or a redelivery would drag
  the current version back over an edit made since.
- **A `NON_VERSIONED` backend**, where there is one version and a write already replaces
  it. Nothing changes there, and the contract suite asserts the fixed answer rather than
  skipping.

`update`'s contract (`warehouse.py:176-180`) states the blanket rule today and is
rewritten to the conditional one. The route docstring at `routes.py:286` and the
`backend/CLAUDE.md` paragraph on run-authored versions say the same thing in their own
words and move with it.

The behaviour a person sees: solve a network nobody else is touching, and the network is
the solved one. That is user-visible — `GET /projects/{p}/networks/{n}` with no `version`
now answers the solved network, carrying outputs, where it used to answer the input. No
schema moves, so `contracts/openapi` is unchanged.

### The results surface: `Project` by name, `Network` by self

```python
def list_versions(                                              # was network_history
    self, name: str, *, solved: bool | None = None, status: NetworkStatus | None = None,
    run_id: str | None = None, parent_version_id: VersionId | None = None,
) -> list[VersionInfo]: ...

def get_results(                                                # new
    self, name: str, *, run_id: str | None = None,
    parent_version_id: VersionId | None = None,
) -> Network: ...

def has_results(self, name: str, *, ...) -> bool: ...           # new, same arguments
```

`get_results` answers a `Network` and raises when there are none; `has_results` is the
question form. That is the decision `backend/CLAUDE.md` already records under **A read
that can answer nothing**, and it is why there is no `find_results` and no
`-> Network | None`.

**There is no `list_solves`.** It would be `list_versions(name, solved=True)`, and a
method per filter is what **One shape across all of them** rules out. `Project` therefore
ends this change with one method fewer than the parent issue proposed, not two more.

`get_results` searches, and only searches: the most recent `SUCCEEDED` version matching
whichever of `run_id` and `parent_version_id` are given, raising when none match.

There is no status to choose and no version to address, because each already has a
spelling. A version that went another way is found with `list_versions(name, status=...)`,
and one version in particular is read with `network_version(name, version_id=...)`. A
second spelling on `get_results` would put two version ids on one signature — `version_id`
naming the version that *holds* results, `parent_version_id` the version that was
*solved* — with nothing on the signature to tell a reader which is which.

#### The same three calls on `Network`

`Network` gains the same three, taking no name because it is the network — and, for
results, no arguments at all, because the version it holds is the only question it can
be asked. Plus `get_latest` below:

```python
def list_versions(self, *, ...) -> list[VersionInfo]: ...
def get_results(self) -> Network: ...
def has_results(self) -> bool: ...
def get_latest(self) -> Network: ...
```

Each delegates to its project. That is not a second API: it is the split `Network` already
holds to for every operation that touches storage.

```python
# network.py:117 — Network.save today
def save(self, *, title: str, description: str = "") -> VersionInfo:
    self._model.validate_values()
    project = self.project
    return project.save_network(self, title=title, description=description)
```

`_store_before_solving` does the same with `file_network`. `Project` owns the by-name
method; `Network` offers the self-named call over it. Results were the one thing missing
its second half.

`Project` keeps the by-name form because the HTTP route works from a URL, not from a
loaded object. Were results only on `Network`, `get_network_results` would have to
`load_network(name)` first — a full read of the *current* version, the input a person last
edited, carrying however many series it holds — purely to then read a different version.
That is the cost `get_summary` exists to let a caller avoid.

#### A `Network` answers for the version it holds

The two levels delegate to the same search but do not default to the same question.

```python
project.get_results(name)   # the latest successful solve, whatever input produced it
network.get_results()       # parent_version_id=self.version: the solve of THIS version
```

`Network` is a held version, not a name. `solve()` solves the version it holds and
`save()` writes the version it holds, so `get_results()` answering for the version it
holds is the rule its neighbours already follow — and the alternative is worse than
merely inconsistent. Unscoped, `load_network(name).get_results()` would hand back the
previous model's results as though they belonged to the network now in hand.

Scoped means the solve of the held version, **or the held version itself when that is
what a solve wrote**. The second half is what the fast-forward above makes necessary: once
a successful solve advances the current version, `load_network(name)` hands back the
results version, and a rule that only looked for children of it would answer nothing while
holding the very thing it was asked for.

| | current version | `network.get_results()` |
| --- | --- | --- |
| save v1 | v1 | raises: nothing has solved v1 |
| solve, writing v2 off v1 | **v2** | v2 |
| `load_network(name)` later, holding v2 | v2 | v2, itself |
| edit and save v3 off v2 | v3 | **raises**: nothing has solved v3 |
| solve races a person's save of v3 | v3 | holding v2: itself. holding v3: raises |

The fourth row is the whole point. Results are for an input, and once the input has moved
the honest answer is that this version has none — not the previous version's numbers.
`project.get_results(name)` still answers v2 there, for a caller who wants the network's
last result rather than this version's.

A `Network` never saved holds no version, so nothing can have solved it: `get_results`
raises `NetworkNotSolvedError` naming that as the reason, and `has_results` answers False.

This is what the notebook flow becomes, with no `Project` in it — and after
`_store_before_solving` the held version *is* the input that ran, so it lands on exactly
that run's output:

```python
run = await network.solve()
results = network.get_results()
```

`list_versions` does not scope. A network's history is the whole history, and there is no
"my version's versions" to narrow it to; `get_results` scopes because results are produced
*for* an input, which is a relationship a version has and a history does not.

#### Fast-forwarding a held `Network`

A `Network` is a version, and versions go stale — after a solve advances the current one,
the object in hand is still the input. `get_latest` answers the current version as a fresh
object:

```python
def get_latest(self) -> Network:
    """This network at its current version."""
    return self.project.load_network(self.name)
```

Delegation again, and no new read path: `load_network` with no `version_id` already means
the current version. It returns rather than reloading in place, so unsaved edits on the
object you were holding are not silently discarded — a rebind is honest about replacing
one version with another, where a mutating refresh would not be.

```python
await network.solve()
solved = network.get_latest()   # the results version, now current
solved.get_results()            # itself
```

#### The one place a version of results is addressed

`GET /results?version=` publishes `version` as the version read (`routes.py:290`), so it
is addressed there and searched for everywhere else. The route makes that check itself,
against the version it already has to read:

```python
stored = holder.network_version(name, version_id=version)
if stored.version.status is not NetworkStatus.SUCCEEDED:
    raise NetworkNotSolvedError(...)
```

A `version` naming no version of this network raises `VersionNotFoundError`, as
`get_version` already does; only a version that exists but holds no results is a
`NetworkNotSolvedError`, and the refusal reports the status standing in place of results
and nothing else. There is no remedy to offer a caller over HTTP —
`parent_version_id` is a composer kwarg with no equivalent on this route's query string,
so it must not reach the wire. The 409 and the `network-not-solved` slug do not move, so
the HTTP body is unchanged.

### `Network` carries the version it was read at

The HTTP results body carries `authoring_run_id` (`tz_ps_http/schemas.py:144`), and
`Network` exposes only the version id. Rather than have the route follow `get_results`
with a second read to recover the rest — which is precisely what `get_version`'s contract
tells a caller not to do — `Network` keeps the whole `VersionInfo`:

```python
class Network:
    _version_info: VersionInfo | None      # was _version: VersionId | None

    @property
    def version(self) -> VersionId | None: ...          # unchanged behaviour
    @property
    def version_info(self) -> VersionInfo | None: ...   # new
```

Nothing new is read to make this work: both callers of `_record_saved_version`
(`project.py:81` and `project.py:129`) already hold the `VersionInfo` and discard all but
its id. `Network.version` keeps its signature and its answer, so no existing caller moves.

### What deletes

- `routes._last_solved`. With no `version`, `get_network_results` becomes a call to
  `Project.get_results` plus the response build, reading its `authoring_run_id` off
  `network.version_info`; with one, it reads that version and checks it, as above.
- `Runner._version_authored_by`. `Runner.result` keeps its `run.output_version_id or …`
  fallback, now spelled `self.networks.list_versions(key, run_id=run_id)`.
- The notebook's `get_warehouse().networks.get_history(key)` reach-through, which becomes
  `network.list_versions()`. The point of the cell is that results are a version of the
  network, and it should not have to name the warehouse to make it.

`Runner.result`, `SolveRun.result()` and `GET /runs/{id}/results` are unchanged from the
outside. They are keyed by run, which stays a real question with a real caller; what they
lose is their private copy of the search.

### The error moves down a layer

`NetworkNotSolvedError` lives in `tz_ps_http.errors` and subclasses `HttpError`. Since
`Project.get_results` is now what raises it, it moves to `tz_ps_composer.errors` as a
`ComposerError`, keeping its `(project, name, status)` construction and its message.

`app.py` keeps the identical mapping — 409, `network-not-solved`, "Network has no
results" — importing the error from its new home. The response body does not change,
which is what makes `make -C backend openapi-check` the proof that it did not.

## Testing

- **The contract suite** gains the filter semantics, asserted against both backends,
  including the non-versioned degradation described above. This is the only place the
  filtering behaviour is pinned.
- **One `Project`-boundary test** covers `get_results` and `has_results` over a search
  that answers and one that does not, rather than a unit test per branch.
- **One test for the scoping**, walking the table above: after a solve `network.get_results()`
  answers the run's output; after an edit and save it raises while
  `project.get_results(name)` still answers. That divergence is deliberate, so it is the
  property worth pinning rather than leaving to be rediscovered as a bug.
- **The existing HTTP scenarios** for `/results` stay green with no edit. That they do is
  the regression proof for the route rewrite.
- **The contract suite covers the fast-forward** on both backends: a solve advances
  current whatever its outcome; one whose parent is no longer current does not; a replayed
  publish moves nothing. The race — a person's save
  landing between the solve reading and publishing — is the one worth a deliberate test,
  because it is the case the old blanket rule made unreachable.
- **One scenario end to end**: solve a network and read it back without naming a version,
  which is the behaviour a person notices and the reason for the change.
- `make -C backend lint`, `test`, `test-bdd` and `openapi-check` all pass.

## What this does not change

- The HTTP *schema*. No `operation_id`, response field, status code or problem slug moves,
  and `contracts/openapi` is unchanged. What a network endpoint *answers* does change once
  a solve advances the current version, which the section above says outright — that is
  the point of the change, not a side effect of it. A failed solve nobody overtook is read
  back as a failure for the same reason.
- `Runner.result`, `SolveRun.result()` and `RunResult`. A run-keyed read of results stays,
  and stays where the layers contract allows it to live.
- Which version a solve writes, or that it is written off the version the run read. What
  changes is only whether the current version follows it.
- `Project.load_network`, which remains the way to read any version, solved or not.

## Decisions to record in `backend/CLAUDE.md`

1. **Versions are listed through one method with filters.** `list_versions` on the
   warehouse contract and on `Project`; no `list_solves`, and no further method per
   filter.
2. **`solved` is provenance, `status` is content.** Who wrote the version, against
   whether it holds results. They come apart both ways: an unedited copy of a solved
   version keeps `SUCCEEDED` with no authoring run, and a failed attempt authors a version
   with no outputs. A read that wants results narrows on `status`.
3. **`get_results` searches on `status=SUCCEEDED`, not `solved=True`.** Results are a
   content question, so `status` is the right axis on its own merits — and `solved` would
   additionally answer nothing on a non-versioned backend, which is the part a later
   reader will not guess. A person's unedited copy of a solved version therefore reports
   as results, correctly: it holds the same numbers.
4. **`get_results` takes no status and no version to address.** `SUCCEEDED` is the
   question rather than a knob on it, a version that went another way is found with
   `list_versions(name, status=...)`, and one version in particular is read with
   `network_version(name, version_id=...)`. The route that addresses a version makes the
   check itself.
5. **`Project` owns the by-name method; `Network` offers the self-named call over it.**
   Already how `save`/`save_network` and `file_network` work, but written down nowhere, so
   it holds by discipline alone.
6. **A `Network` answers for the version it holds.** `solve` and `save` already do, so
   `get_results` defaults to the solve of `self.version` while `Project`'s answers for the
   network. A method on `Network` that reads storage scopes to its version unless there is
   a reason it cannot — `list_versions` is the exception, because a history has no version
   to scope to.
7. **A `Network` carries the `VersionInfo` it was read at**, so a caller that needs both
   the model and its version metadata does not read twice.
8. **`NetworkNotSolvedError` is a composer error**, mapped by the HTTP layer, because the
   composer is where "this network has no results" is now decided.
9. **A solve advances the current version when the current version is still the one it
   solved.** Not a blanket refusal and not a blanket overwrite: a compare-and-set whose
   failure is ordinary rather than a fault. The outcome of the solve is not part of it, so
   a failed solve nobody overtook is what a plain read answers. A replay advances nothing.
10. **A stale `Network` is refreshed by rebinding, not by mutating.** `get_latest` answers
    a new object, so unsaved edits are never silently dropped by a read.
