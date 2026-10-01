# A Python API that answers objects by default

Date: 2026-09-25

Builds on `2026-09-21-projects-crud-design.md` (landed as #288 → #304) and
`2026-09-21-networks-crud-design.md` (PR C and PR D, not yet started). Where this design
takes a row from the networks design, it says so; PR C's collapse is taken whole, as step 5.

## Why

A notebook user asks the warehouse for projects and networks and is handed records.
`ProjectFactory.list_projects()` answers `list[ProjectRecord]`, so describing or deleting
a listed project means `get(record.project.name)` first. `Project.list_networks()`
answers `list[NetworkKey]`, which can be compared and nothing else. The thing a user acts
on — a `Project` they can describe, a `Network` they can edit, save and solve — is always
one more call away.

The owner's direction: the plain name answers the object, and the name carrying
`_record` answers the record. `list_projects() -> list[Project]` beside
`list_project_records() -> list[ProjectRecord]`; `get(name) -> Project` beside
`get_project_record(name)`; `list_networks() -> list[Network]` beside
`list_network_records()`; `get_network(name) -> Network` beside
`get_network_record(name)`. The web service reads the `_record` forms.

## Scope

In, for steps 1 to 4: the public surface of `ProjectFactory`, `Project` and `Network` in
`backend/src/tz_ps_composer/`, the callers that move with it (`tz_ps_http/routes.py`, the
tests, the example-3 notebook), and the naming rule in `backend/CLAUDE.md`.

In, for step 5, which is the networks design's PR C: `NetworkRecord` and `NetworkSummary`
in `tz_ps_models`, the two warehouse ports and the four adapters behind them, the worker in
`tz_ps_runner`, the `Network` schema in `contracts/openapi/core-api.yaml`, and the SDK the
frontend generates from that contract.

Out: new port methods. `ProjectWarehouse` and `NetworkWarehouse` keep one set of methods
under plain names, answering records, and gain no object/record pairs; the `_record` rule
is a rule for the composer's surface, where an object form exists. Step 5 changes the
ports by removal: `NetworkWarehouse.get_summary` and `ProjectWarehouse.list_networks` go,
and `NetworkWarehouse.get_record` gains the `version_id` that `get_summary` took. The
network deletes, `update_network`, `expected_version_id` and paging the network listing
stay PR D's. One contract change, step 5's: the network body reports `metadata` at every
fidelity, where the listing always answered it empty.

Deferred: a search or filter on the `list_` reads (`list_projects`, `list_networks`,
`iterate_networks` and their `_record` forms) may come later. It is not designed here.
Nothing chosen here stands in its way: each read takes no argument today, so a filter
can arrive as keyword-only arguments without renaming a read or changing what it answers.

`Network.project` is a property that reads the warehouse on every access, which
`backend/CLAUDE.md`'s **Properties and lookups** does not allow. It is noted here and not
changed: it is not a read this direction touches.

## What exists

On `main` at #304, each read answers one shape:

| Call | Answers | Port call |
| --- | --- | --- |
| `ProjectFactory.create(name, description="")` | `Project` | `projects.create` |
| `ProjectFactory.get(name)` | `Project` | `projects.get` |
| `ProjectFactory.list_projects()` | `list[ProjectRecord]` | `projects.list` |
| `Project.create` / `get` (classmethods) | `Project` | the same, over the shared warehouse |
| `Project.list_networks()` | `list[NetworkKey]` | `projects.list_networks` |
| `Project.get_network_record(name)` | `NetworkRecord` | `networks.get_record` |
| `Project.list_network_records()` | `list[NetworkRecord]` | `projects.list_network_records` |
| `Project.get_network_summary(name, *, version_id=None)` | `NetworkSummary` | `networks.get_summary` |
| `Project.get_network_version(name, *, version_id=None)` | `NetworkVersion` | `networks.get_version` |
| `Project.load_network(name, *, version_id=None)` | `Network` | `networks.get_version` |
| `Project.list_versions(name, ...)` | `list[VersionInfo]` | `networks.list_versions` |
| `Project.get_results(name, ...)` | `Network` | `list_versions`, then `get_version` |
| `Network.load_current_network()` | `Network` | through `Project.load_network` |

Two facts shape everything below. A `Project` is cheap: it holds a `ProjectRecord` and a
`Warehouse` reference and nothing else. A `Network` is not: it holds a whole
`NetworkModel`, and building one means `get_version`, which reads the document, decodes
every parquet partition the document names (`StoredNetwork.from_json`) and validates the
result. That is exactly the cost `backend/CLAUDE.md` keeps the metadata reads free of:
"an implementer may not build a `NetworkModel` or touch a partition" to answer
`get_summary`, the port holds `list_versions` to the same terms, and both adapters answer
`get_record` and `list_records` off the document as well.

Two record types describe one network, which is PR C's finding:

| Port read | Answers | Fields |
| --- | --- | --- |
| `NetworkWarehouse.get_record(key)` | `NetworkRecord` | `key`, `framework_name`, `created_at`, `current_version` |
| `NetworkWarehouse.list_records(project)`, `ProjectWarehouse.list_network_records(project)` | `list[NetworkRecord]` | the same |
| `NetworkWarehouse.get_summary(key, *, version_id=None)` | `NetworkSummary` | `key`, `framework_name`, `version`, `status`, `metadata` |
| `ProjectWarehouse.list_networks(project)` | `list[NetworkKey]` | `key` |

`get_summary` has two callers: `Project.get_network_summary`, which `routes.get_network`
reads beside `get_network_record` to compose one body, and
`LocalSolveWorker._read_the_summary` in `tz_ps_runner`, which picks a solver from its
`framework_name`. `routes._build_network_resource` builds the listing and the create from
a `NetworkRecord`, which holds no `metadata`, so both answer it empty.

## The surface

After the five steps, with PR D's rows marked:

| Today | After | Answers | Port call | Step |
| --- | --- | --- | --- | --- |
| `ProjectFactory.create(name, description="")` | unchanged | `Project` | `projects.create` | |
| `ProjectFactory.get(name)` | unchanged | `Project` | `projects.get` | |
| — | `ProjectFactory.get_project_record(name)` | `ProjectRecord` | `projects.get` | 1 |
| `ProjectFactory.list_projects()` | `ProjectFactory.list_project_records()` | `list[ProjectRecord]` | `projects.list` | 1 |
| — | `ProjectFactory.list_projects()` | `list[Project]` | `projects.list` | 1 |
| `Project.create`, `Project.get` (classmethods) | unchanged | `Project` | the same, over the shared warehouse | |
| — | `Project.list_projects()` (classmethod) | `list[Project]` | `projects.list`, over the shared warehouse | 1 |
| — | `Project.is_reserved` (property) | `bool` | nothing | 1 |
| — | `Project.record` (property) | `ProjectRecord` | nothing | 1 |
| `Project.list_networks()` → `list[NetworkKey]` | removed | | | 2 |
| — | `Project.list_networks()` | `list[Network]` | `projects.list_network_records`, then `networks.get_version` per network | 3 |
| — | `Project.iterate_networks()` | `Iterator[Network]` | `projects.list_network_records`, then `networks.get_version` per step | 3 |
| `Project.list_network_records()` | unchanged; each record carries `version` and `metadata` | `list[NetworkRecord]` | `projects.list_network_records` | 5 |
| `Project.get_network_record(name)` | `Project.get_network_record(name, *, version_id=None)` | `NetworkRecord` | `networks.get_record(key, version_id=version_id)` | 5 |
| `Project.get_network_summary(name, *, version_id=None)` | removed | | | 5 |
| `Project.load_network(name, *, version_id=None)` | `Project.get_network(name, *, version_id=None)` | `Network` | `networks.get_version` | 4 |
| `Project.get_network_version(name, *, version_id=None)` | removed | | | 4 |
| `Project.list_versions(name, *, solved, status, run_id, parent_version_id)` | unchanged | `list[VersionInfo]` | `networks.list_versions` | |
| `Project.get_results(name, *, run_id, parent_version_id)` / `has_results` | unchanged | `Network` / `bool` | `networks.list_versions`, then `get_version` | |
| `Project.save_network(network, *, title, description="")` | unchanged | `VersionInfo` | `networks.add` / `update` | |
| `Project.save_network_version(network, *, title)` | `_save_network_version` | `VersionInfo` | `networks.update` | PR D |
| — | `update_network`, `delete_network`, `delete_network_version` | | | PR D |
| `Project.name`, `description`, `created_at`, `updated_at` | unchanged | properties over the held record | nothing | |
| `Project.update_description(text)`, `delete()` | unchanged | `None` | `projects.update` / `delete` | |
| `Network.load_current_network()` | unchanged; reads through `Project.get_network` | `Network` | `networks.get_version` | 4 |
| every other `Network.*` | unchanged | | | |

And the records and ports under it, all step 5:

| Today | After |
| --- | --- |
| `NetworkRecord.current_version: VersionInfo` | `NetworkRecord.version: VersionInfo`, the version the record was read at |
| — | `NetworkRecord.metadata: dict[str, MetadataValue]`, read at that version |
| `NetworkSummary` | removed; `NetworkRecord` answers it, and `summary.status` is `record.version.status` |
| `NetworkWarehouse.get_record(key) -> NetworkRecord` | `NetworkWarehouse.get_record(key, *, version_id=None) -> NetworkRecord` |
| `NetworkWarehouse.get_summary(key, *, version_id=None) -> NetworkSummary` | removed |
| `ProjectWarehouse.list_networks(project) -> list[NetworkKey]` | removed; `list_network_records(project)` is the one listing |
| `stored_network.build_summary(document, version)` | `stored_network.build_record(document, *, created_at, version)` |

`Network` changes nothing about itself. `load_current_network()` already answers a
`Network`, and so do `get_results()` and every component read. It only follows the
rename: `load_current_network` and `_get_results_of_the_held_version` call `get_network`
where they call `load_network`.

**What a `_record` read is for.** It answers the frozen value the warehouse stores,
without building the object's model: a record can be displayed, sorted, compared and
serialised, it carries what the object does not, such as a network's `created_at`, and on
the network side it costs one document rather than one decoded model. It is the read the
web service makes, and the read any caller serving a listing makes.

**`Project.record`** answers the `ProjectRecord` a `Project` holds, as it stands after the
object's last action. A route that acts on a `Project` builds its body from it, and so
from a record like every other route, without a second read.

**`get_network`, not `load_network`.** Ruled (**Decisions** 5). Both pass the vocabulary:
`load_` is "a whole model from a source, parsed and checked", which is what the call
does, and `get_` is "fetch one existing thing by key; raises", which is also what it
does. `get_network` pairs with `get_network_record` and `get`, and `get_results`,
which loads a model the same way, already holds `get_`. Under this direction the
difference in cost is the `_record` suffix's to say, not the verb's. `load_network` is
replaced, not kept as an alias. `Network.load_network_file` keeps `load_`: it reads a
file, which is the `load_` row exactly.

**`get_network_version` goes.** It answers a `NetworkVersion`, the model and the
`VersionInfo` it was read at. A `Network` from `get_network(name, version_id=…)` holds
exactly those two, as `network.model` and `network.version_info`. That is the strict-subset
smell `backend/CLAUDE.md` records against a plain `NetworkWarehouse.get`: two public reads
of one shape. Its one caller outside the class, `routes.get_network_results`, reads both
halves off a `Network` instead. The port's `get_version` stays; it is what `get_network`
reads through.

**`list_versions` keeps its name.** A `VersionInfo` has no object form, so there is
nothing for a plain name to answer and nothing for `_record` to distinguish.

**One network record, read at a version.** Step 5 folds `NetworkSummary` into
`NetworkRecord` (**Decisions** 9). A record read at an older `version_id` moves `version`
and `metadata` and leaves `created_at`, which belongs to the record rather than to the
version being looked at. Status is read off `record.version.status` alone.

## What a listing of networks costs

`list_networks() -> list[Network]` loads every network it answers (**Decisions** 1). It
reads `list_network_records()` and then `get_version` per network, building each through
`Project._build_network` as `get_network` does. `Network` keeps one state and every
invariant it has: `==` compares models, the setters write the model, and `solve` compares
the model with `_saved_document`, exactly as for a network from `get_network`. The cost
is one whole load per network, partitions included, and every model held at once.

A lazy `Network`, holding its record and loading on first use, was weighed and declined
on its cost: `model`, `components` and `timesteps` would become properties that read
storage, every method would sit behind a second state, and a deleted network would fail
at an attribute read, far from the call that could have raised.

**The record is the lazy path.** A caller that wants a network's facts without its model
lists `list_network_records()` and calls `get_network(name)` for the one it wants. After
step 5 each record also carries its `metadata`, still read off the one document.
Nothing serving a listing calls `list_networks`: HTTP stays on `list_network_records()`
(see **HTTP**), the `_record` rule written into `backend/CLAUDE.md` names the record
listing as the one a listing uses, and `iterate_networks`'s docstring states the cost in
one sentence.

**Current, not pinned.** Each network is loaded at its current version, not the version
its record reported. A current version cannot be deleted, so the load raises only
`NetworkNotFoundError`. A pinned load could also raise `VersionNotFoundError` if a save
moved current and the old version was deleted in between, and on the NON_VERSIONED
backend it would after any save at all, because a version id there is the file's
modification time. Each network reports the version it loaded.

**A deletion fails the listing whole.** A network deleted between the records read and
its load raises `NetworkNotFoundError`, and `list_networks` raises it: the same rule
`backend/CLAUDE.md` sets for an unreadable record, that a listing does not report the
readable part as the answer. `list_networks` checks nothing ahead. The records read is
the check at listing time, and the load is the read that proves the network is still
there.

**`iterate_networks`.** Ruled (**Decisions** 2). `Project.iterate_networks() ->
Iterator[Network]` yields every network filed under the project, one at a time, and
yields nothing for a project with none, as the vocabulary's `iterate_` row says. It is a
generator over `list_network_records()`: the records are read in one port call on the
first step, and each network is loaded as it is yielded. `list_networks()` is
`list(self.iterate_networks())`. The iterator accumulates nothing: a caller that keeps
none of the networks holds at most two models, the one its loop is on and the next one
being built, and a caller that stops early pays for what it read. A network deleted before
its step raises `NetworkNotFoundError` at that step. The port documents no order for
`list_network_records`, and neither adds one.

## `Project` from a record

The projects design declined a `Project` per row: "a handle per row would cost a wrapper
for every project a caller only wanted to display". Under this direction that does not
hold. The wrapper is the whole cost: `ProjectFactory.list_projects()` already reads every
`ProjectRecord`, and a `Project` adds one small object holding that record and the
factory's `warehouse`. No read is added and none is deferred. A listed `Project` is
exactly a `Project` from `get`: its `description` is the record it was built
from, and `update_description` rebinds it.

Both forms stay, on both kinds (**Decisions** 6). `list_projects()` answers `Project`s and
never records; `list_project_records()` and `get_project_record()` answer the value:
frozen, comparable, serialisable, the shape to build a table from. The web service is
their caller in the repository.

`Project` has classmethods `create` and `get` over the shared warehouse.
`Project.list_projects()` joins them on the same terms, answering `list[Project]`
(**Decisions** 3), so a notebook lists projects without
`Project.build_factory(get_warehouse())`.

## The reserved project

Unchanged. `list_projects()` answers the reserved project first, materialised when absent,
as `list_project_records()` does: the port does the materialising, so the two listings
cannot disagree about membership. `update_description` and `delete` still raise
`ReservedProjectError` for it.

One thing is new. With records, nothing in a listing could be deleted. With objects,
`for project in factory.list_projects(): project.delete()` raises on the first element.
Leaving it out of `list_projects()` alone would make the two listings disagree, which is
what the projects design materialises it to avoid. A public `is_reserved` property on
`Project` (`self.name == ""`, a cheap read of the held record) lets a loop skip it without
spelling the stored name (**Decisions** 4).

## HTTP

Routes stay thin translators and `operation_id`s do not move. The web service reads
records (**Decisions** 7). A route reads the `_record` form wherever one answers what
its body needs, and reaches for a `Project` or `Network` only to act — create, update,
delete, save, solve — or to read the model, which has no record form. Every body is built
from a record, so `_build_project_resource` takes a `ProjectRecord`.

| Route | Reads, after the five steps | Why | Step |
| --- | --- | --- | --- |
| `create_project` | `create`, body from `project.record` | acts | 1 |
| `list_projects` | `list_project_records()` | serialises | 1 |
| `get_project` | `get_project_record(project)` | serialises | 1 |
| `update_project` | `get`, `update_description`, body from `found.record` | acts | 1 |
| `delete_project` | `get`, `delete` | acts | unchanged |
| `create_network` | `get`, `save_network`, then body from `get_network_record(body.name)` | acts | 5 |
| `list_networks` | `get(project).list_network_records()`; each item now carries `metadata` | serialises | read unchanged; body 5 |
| `get_network` | `get(project).get_network_record(name, version_id=version)`, one read | serialises | 5 |
| `list_network_versions` | `list_versions` | no object form | unchanged |
| `create_component`, `create_run` | `_get_network(project, name, warehouse)` | act | 4 |
| `list_components`, `list_all_components` | `_get_network(project, name, warehouse, version)` | read the model | 4 |
| `get_network_results` | `get_results(name)`, or `get_network(name, version_id=version)` | read the model | 4 |

`list_networks` and `create_network` reach the project through `get`, because the
network reads and `save_network` are `Project`'s. That is not an object read of the kind
the rule keeps routes off: a `Project` is its record, read by the same one call
`get_project_record` makes. `routes.list_networks` must not move to `list_networks()`:
that would decode every network's partitions to render a page of names.

`list_projects` builds every item with `_build_project_resource`, deleting the inline
`schemas.Project(...)` construction, so one body builder holds the `_unassigned`
translation. `get_network_results` takes `version_info` and `model` off the `Network` it
reads, at the cost `get_network_version` paid. `routes._load_network` becomes
`_get_network`, calling `get_network`, and its four callers follow.

After step 5, every network body is built by `_build_network_resource` from one
`NetworkRecord`: the listing from `list_network_records()`, the fetch from
`get_network_record(name, version_id=version)`, and the create from
`get_network_record(body.name)` after the save. That one builder is why `metadata` reaches
the listing, and `_build_created_record`, which synthesised a record only sound for a
first version, goes.

## Sequencing

The owner ruled that the work starts only once the projects-CRUD stack had merged into
`main`; it has, ending at #304. The five steps below are ordered, each building on the
one before, and each must leave `main` green on its own: `make -C backend lint`, `test`,
`test-bdd` and `openapi-check`, and for step 5 the frontend workflow as well, since it
regenerates the SDK. How the steps are sliced into pull requests is decided when the work
starts. Step 5 is the networks design's PR C, taken whole (**Decisions** 9); PR D builds on
it. Every step writes its tests first, then the change, then the callers.

Open PR #312 renames loop variables in files these steps edit — `routes.py` (including
`list_projects`), `network.py`, `test_project_api.py`, the datawarehouse tests and the BDD
steps — so expect conflicts with it on whichever lands second.

### Step 1 — `list_projects` answers `Project`s

Test first, in `backend/tests/test_project.py`, `TestList`:

- `list_projects()` answers `Project`s, the reserved one first and the rest by name;
- a listed `Project` is actable: `update_description` on it is seen by
  `Project.get(...)`, with no `get` first;
- `list_project_records()` answers the same names, as `ProjectRecord`s, carrying each
  one's `created_at`;
- `Project.list_projects()` answers the projects `Project.create` made, over the
  shared warehouse.

In `TestGet`: `get_project_record` answers the record `list_project_records()` holds for
that name, and raises `ProjectNotFoundError` for a name with none. In
`TestUpdateDescription`: `record` carries the new description. In
`TestTheReservedProject`: `is_reserved` is true for the reserved project and false for a
created one.

The existing `TestList.test_it_returns_every_project_by_name_after_the_reserved_one`
moves to `list_project_records()`.

Change, in `backend/src/tz_ps_composer/project.py`:

- `ProjectFactory.list_project_records(self) -> list[ProjectRecord]` — today's body;
- `ProjectFactory.list_projects(self) -> list[Project]` —
  `[Project(record, self.warehouse) for record in self.warehouse.projects.list()]`;
- `ProjectFactory.get_project_record(self, name) -> ProjectRecord` —
  `self.warehouse.projects.get(name)`;
- `Project.list_projects(cls) -> list[Project]` —
  `ProjectFactory(get_warehouse()).list_projects()`;
- `Project.is_reserved` and `Project.record`, properties;
- `Project.__init__`'s docstring names `list_projects()` as a third way in, and the
  module docstring, which names the classmethods over the shared warehouse, gains
  `list_projects` beside them and names the other two as they are spelt,
  `create` and `get`.

Sweep:

- `backend/libs/tz_ps_http/src/tz_ps_http/routes.py`: the five project routes and
  `_build_project_resource`, as **HTTP** says. `_build_project_resource(record:
  ProjectRecord)` reads `record.project.name`, `record.project.description` and the two
  stamps. "A project is created, read, described and deleted", "Describing a project
  moves its update time and not its creation time", "The project listing pages and
  reports a total" and the `_unassigned` scenarios in `api_lifecycle.feature` pin that no
  body moved.
- `backend/CLAUDE.md`, **Naming**: a new subsection, **An object read and a record read**,
  stating the rule once. On `tz_ps_composer`'s Python API the plain name answers the
  object a caller acts on, and `_record` answers the stored value without building the
  object's model. The web service reads the `_record` form, and reaches for an object
  only to act or to read a model. The rule stops at the composer: the warehouse ports keep
  one set of methods under plain names (`ProjectWarehouse.get`, `.list`,
  `NetworkWarehouse.get_record`, `.list_records`), answering records, and must not gain
  object/record pairs. It lands here because this is the step that first applies it.

Commit: *Answer Projects from list_projects, and records from the _record reads*.

### Step 2 — `Project.list_networks` stops answering keys

This takes the `Project.list_networks` row from the networks design's **Removals**. The
port's `ProjectWarehouse.list_networks` goes in step 5.

It is a step of its own so the name is free for one revision of `main` before step 3
reuses it. `key in project.list_networks()` against a `list[Network]` answers `False`
rather than failing. In the repository, strict mypy (the notebook included, through nbqa)
rejects the non-overlapping check; a caller outside it gets no such warning, and removing
the name before reusing it gives that caller a revision in which the old call fails
loudly.

Test first: `backend/tests/test_project.py` `TestListNetworks`, both tests
(`test_empty_project_has_no_networks`, `test_lists_saved_networks`), asserts through
`list_network_records()`, reading `record.key`, as the networks design writes it.

Change: delete `Project.list_networks`.

Sweep:

- `docs/examples/pypsa/example-3/import_a_preconstructed_model.ipynb`, the code cell that
  saves and reloads `seville`: `if key in project.list_networks():` becomes
  `if any(record.key == key for record in project.list_network_records()):`;
- the `test_project.py` module docstring, which lists `list_networks` among the method
  names it restates: delete it, as the root `CLAUDE.md`'s **Comments** says for a module
  docstring that restates its file.

Commit: *Stop answering network keys from Project.list_networks*.

### Step 3 — `list_networks` and `iterate_networks` answer `Network`s

Test first, in `TestListNetworks`:

- an empty project answers `[]`, and `iterate_networks()` yields nothing;
- two saved networks come back as `Network`s equal to what was saved, each holding the
  `VersionInfo` of its last save and `project_name` set, compared by name as a set;
- `iterate_networks()` yields the networks `list_networks()` answers;
- a listed network saved again writes version 2, which pins that it is bound to the
  warehouse it was listed from, as a loaded one is;
- a network saved twice lists at its second version, not its first.

Change, in `project.py`:

- `Project.iterate_networks(self) -> Iterator[Network]`, a generator over
  `list_network_records()` yielding
  `self._build_network(self._warehouse.networks.get_version(record.key))`. Its docstring
  is the one sentence of cost: each network is loaded whole, series included, as it is
  yielded, and `list_network_records` is the listing that loads none;
- `Project.list_networks(self) -> list[Network]`, `list(self.iterate_networks())`.

No sweep: nothing calls the name between step 2 and here.

Commit: *List and iterate a project's networks as Networks*.

### Step 4 — `get_network` replaces `load_network` and `get_network_version`

Test first:

- `backend/tests/test_project.py`: `TestLoadNetwork` becomes `TestGetNetwork`, its three
  tests (`test_loads_the_latest_version_and_stamps_the_version_id`,
  `test_loads_a_specific_version`, `test_a_loaded_network_can_be_saved_again_as_an_update`)
  calling `get_network`, plus one: `get_network` of a name nothing is filed under raises
  `NetworkNotFoundError`.
- `backend/tests/features/api_lifecycle.feature`: "A solved version named explicitly
  reports its results". No scenario reaches the `version` branch of
  `get_network_results` on its success path today; only its 409 is pinned, by "An
  explicit version that was saved, not solved, is 409 network-not-solved" in
  `api_problem_documents.feature`.

  ```gherkin
  Scenario: A solved version named explicitly reports its results
    Given a running API whose solver reports generator "gas" with a p of "7"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the results of the version the run authored of network "baseline" of "acme" are fetched
    Then the API answers 200
    And the results name the run that wrote them
    And generator "gas" reports a p of 7.0
  ```

  One new step in `backend/tests/steps/api_lifecycle.py`, the `When`, reading
  `output_version_id` off the run body as "the version the run authored of network … is
  fetched" already does, and fetching `…/results?version=` with it. It passes before the
  change and after it.

Change, in `project.py`: `load_network` renamed `get_network`; `get_network_version`
deleted; `get_results`'s docstring points at `get_network(name, version_id=...)` for "one
version in particular". In `network.py`, `load_current_network` and
`_get_results_of_the_held_version` call `get_network`.

Sweep:

- `routes.py` — `_load_network` → `_get_network`, and its four callers
  (`create_component`, `list_components`, `list_all_components`, `create_run`);
  `get_network_results`' `version` branch reads `holder.get_network(name,
  version_id=version)` and takes `version_info` and `model` off it, as the default branch
  already does off `get_results`. The new scenario and "An explicit version that was
  saved, not solved, is 409 network-not-solved" pin the `version` branch; "A solved
  network reports its results without naming a run" pins the default one; "The
  components of a named version are listed" and "A whole network's components come back
  in one call" pin `_get_network`.
- `load_network` → `get_network` in `backend/tests/conftest.py` (the
  `twice_solved_project` fixture), `backend/tests/test_project_api.py`
  (`test_a_loaded_network_knows_the_version_it_was_read_at`), and
  `backend/tests/test_network_results.py` (`test_results_are_the_solve_of_the_version_held`,
  `test_a_loaded_network_is_its_own_results_once_the_solve_advanced_current`,
  `test_results_are_refused_once_the_input_has_moved`,
  `test_get_latest_follows_the_solve_forward`,
  `test_a_saved_network_renamed_to_an_unknown_project_refuses_both_ways`).
- the notebook, the same cell as step 2: `reloaded = project.get_network('seville')`.
- `backend/CLAUDE.md`, the `get_results` paragraph under the results rules ("`get_results`
  takes no status and no version to address"): "read with
  `get_network_version(name, version_id=...)`" becomes `get_network(name,
  version_id=...)`.

Commit: *Read one network with get_network, and drop get_network_version*.

### Step 5 — One network record type

The networks design's **PR C**, taken whole (**Decisions** 9). Its section
`# PR C — One network record type` in `2026-09-21-networks-crud-design.md` holds the
finding and the reasoning; this step says what changes. It is the last step because
nothing in steps 1–4 reads `metadata`, `get_summary` or `current_version`, and it is the
only step that changes the contract.

Three things in that section are not this step's. The `Project.list_networks` removal,
with its test and notebook rows in PR C's **Removals**, is step 2's. The
`expected_version_id` contract test needs a write that takes the parameter, which is PR
D's `update_network`, so it stays with PR D. Paging `GET …/networks`, which PR C's text
refers to, is PR D's **Paging**.

Test first:

- `backend/libs/tz_ps_datawarehouse/tests/test_network_warehouse_contract.py`, which runs
  each test against both adapters:
  - `TestGetSummary` becomes `TestGetRecord`, and its seven tests
    (`test_it_names_the_network`, `test_it_reports_the_version_it_read`,
    `test_it_reports_the_status_and_the_metadata`,
    `test_a_network_holding_a_long_series_still_answers`, `test_a_named_version_is_read`,
    `test_an_unknown_version_is_refused`, `test_an_unknown_network_is_refused`) call
    `get_record`. `summary.status` becomes `record.version.status`. The version-selection,
    `VersionNotFoundError` and no-partition cases stay as they are.
  - `TestGetRecord` gains `test_metadata_is_read_at_the_version_asked_for`: two saves
    whose models carry different `metadata`, each read back at its own `version_id`
    reporting its own numbers, and `created_at` the same across both reads. Where
    `keeps_every_version` is false only the current version can be named, so there the
    test reads the current version, asserts the second save's numbers, and asserts the
    `created_at` read before the second save — the split `test_a_named_version_is_read`
    already makes.
  - `TestTheVersionCarriesTheStatus.test_the_version_reports_what_the_network_it_stored_said`
    is the test PR C asks for, that `record.version.status` reports what the network was
    stored with. It exists, reading `current_version.status`, and moves to
    `version.status`; no second copy is added.
- `backend/tests/test_project.py`, a new `TestGetNetworkRecord`: after a second save,
  `get_network_record(name, version_id=first.version_id)` answers the first version and
  the `created_at` that `get_network_record(name)` answers. The suite's default warehouse
  is the git one, which keeps every version.
- `backend/tests/features/api_lifecycle.feature`, the scenario that pins the contract
  change:

  ```gherkin
  Scenario: A solved network reports its solve's metadata when listed and when fetched
    Given a running API whose solver reports generator "gas" with a p of "7"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the networks of "acme" are listed
    Then the API answers 200
    And the listing reports network "baseline" with an objective of 1500.0 in its metadata
    When network "baseline" of "acme" is fetched
    Then the API answers 200
    And the network reports an objective of 1500.0 in its metadata
  ```

  Two new `Then` steps in `backend/tests/steps/api_lifecycle.py`. The stub solver there
  writes `{"objective": 1500.0}` whatever it reports for `gas`. The listing step fails
  until this step lands; the fetch step passes before and after, which pins that one read
  reports what two did.

Change:

- `backend/libs/tz_ps_models/src/tz_ps_models/network.py`: `NetworkRecord` takes PR C's
  fields verbatim, and its class docstring keeps its `created_at` rule, which is a
  contract an adapter must keep:

  ```python
  class NetworkRecord(BaseModel):
      model_config = ConfigDict(frozen=True, extra="forbid")

      key: NetworkKey
      framework_name: str
      created_at: datetime
      """When the record was first written. Never moves."""

      metadata: dict[str, MetadataValue]
      """What the solve that produced this version left, keyed by the solver's own
      attribute names, and empty for a version no solve produced. Read at
      ``version_id``, like ``version`` and unlike ``created_at``: reading an older
      version reports that version's numbers, not the current one's."""

      version: VersionInfo
      """The version this record was read at. Carries the status."""
  ```

  `NetworkSummary` is deleted, and dropped from `tz_ps_models/__init__.py`.
- `backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/warehouse.py`:
  - `NetworkWarehouse.get_record(self, key: NetworkKey, *, version_id: VersionId | None =
    None) -> NetworkRecord` replaces `get_summary` and today's `get_record`. Its docstring
    joins the two: the record read at `version_id`, or at the current version; `created_at`
    never moves, whichever version is read and whether or not the adapter keeps history;
    every fact is read off the stored document, so an implementer must not build a
    `NetworkModel`, extract a series or decode a partition; raises `NetworkNotFoundError`
    or `VersionNotFoundError`, the two `get_version` raises.
  - `get_summary` is deleted, and `list_versions`' docstring reads "on the same terms as
    ``get_record``".
  - `ProjectWarehouse.list_networks` is deleted. `list_network_records`' docstring, which
    says "the same networks as ``list_networks``" and "the same errors", states them
    itself: every network filed under the project, each as its record at its current
    version; `ProjectNotFoundError` when the project does not exist, `TypeError` when
    `project` is neither a `str` nor a `ProjectModel`, and the adapter reaches
    `NetworkWarehouse` state itself.
- `adapters/outbound/stored_network.py`: `build_record(document: Mapping[str, Any], *,
  created_at: datetime, version: VersionInfo) -> NetworkRecord` replaces `build_summary`,
  reading `key`, `framework_name` and `metadata` off the document. Its docstring keeps
  `build_summary`'s: `KeyError`, `TypeError` or `ValueError` for a document that is not a
  stored network, which the caller turns into `CorruptRecordError`.
- `adapters/outbound/json_network_warehouse.py`: `_read_record(path)` takes
  `_read_summary`'s body — the payload read under `record_lock`, the version from
  `_build_version_info` with the status off the document — and answers
  `build_record(document, created_at=…, version=…)`; `_read_summary` goes.
  `get_record(key, *, version_id=None)` is today's `get_summary` answering the record,
  raising `VersionNotFoundError` when `version_id` names anything but the file's one
  version. `list_versions` reads `self._read_record(path).version`. `list_records` is
  unchanged.
- `adapters/outbound/git_json_network_warehouse.py`: `get_record(key, *, version_id=None)`
  resolves the commit with `_get_commit_sha(key, version_id)`, which already answers the
  current commit for `None` and raises both errors, and reads it with
  `_read_record_at_commit`. That reads the document once with `_read_document_at_commit`
  and builds through `build_record`, with `created_at` from `_git.read_root_commit_date`
  and `version` from `_build_version_info_from_commit`. A `KeyError`, `TypeError` or
  `ValueError` from `build_record` raises, through `raise_logged`, the `CorruptRecordError`
  naming the blob that `_read_metadata_at_commit` raises today. A listing still reads one
  blob per network. `TestAListingSurvivesAnUnreadableRecord` in `test_git_json_warehouse.py`
  pins both sides: `test_the_record_listing_still_reports_it` and
  `test_a_listing_of_a_record_with_no_readable_identity_reports_corruption`.
  `get_summary` goes.
- `adapters/outbound/json_project_warehouse.py` and `git_json_project_warehouse.py`:
  `list_networks` is deleted. `_project_networks.py`'s module docstring names
  `list_network_records` alone.
- `adapters/outbound/_json_mirror.py`: unchanged. It publishes the stored document,
  `metadata` included, and the JSON adapter's `get_record` reads `metadata` back off that
  document.
- `backend/libs/tz_ps_runner/src/tz_ps_runner/worker.py`:
  `LocalSolveWorker._read_the_summary` becomes `_read_the_record`, answering the
  `NetworkRecord` from `get_record(key, version_id=version_id)`, and
  `_solve_the_stored_version` reads `framework_name` off it as before.
- `backend/src/tz_ps_composer/project.py`: `get_network_record(self, name, *, version_id:
  VersionId | None = None) -> NetworkRecord` reads `networks.get_record(key,
  version_id=version_id)`; `get_network_summary` and the `NetworkSummary` import go;
  `_find_filed_version` reads `.version.version_id`.
- `backend/libs/tz_ps_http/src/tz_ps_http/routes.py`:
  - `get_network` makes one read,
    `_build_network_resource(holder.get_network_record(name, version_id=version))`, and
    the comment explaining two reads goes;
  - `_build_network_resource` reads `record.version.version_id`, `record.version.status`
    and `metadata=dict(record.metadata)`;
  - `create_network` answers `_build_network_resource(owner.get_network_record(body.name))`
    after the save, reading the current version rather than the one the save answered: a
    pinned read would raise `VersionNotFoundError` on `NON_VERSIONED` after any save in
    between, as **Current, not pinned** says for `list_networks`. `_build_created_record`
    is deleted, and the save's answer is no longer bound. That is the response's
    contract, and the contract says it: the body reports the network's current version
    as the response is built, which is the version this request wrote unless another
    write landed first. No test interposes a write between the save and the read: it
    would pin that the route makes two calls, which **Tests** rules out.
- `contracts/openapi/core-api.yaml`: the `Network` schema keeps its shape. `metadata` is
  already declared, and stays out of `required` because `schemas.Network` keeps its `{}`
  default. Its description gains one sentence: it is read at the version this body
  reports, on every route that answers a network. `create_network`'s `201` description
  gains the sentence above, that the body reports the current version as the response
  is built. `pnpm generate-api` then regenerates
  `frontend/src/sdk/generated`, where `model/network.ts` and `model/networkMetadata.ts`
  carry that description.

Sweep:

- `test_json_warehouse.py`: `TestProjectListNetworks`, all five tests, reads
  `list_network_records` and compares `[record.key for record in …]`. With the port's
  `list_networks` gone these become the only tests of `list_network_records`'
  `ProjectNotFoundError` (`test_unknown_project_raises`) and `TypeError`
  (`test_rejects_invalid_project_type`); nothing tests either today.
- `test_git_json_warehouse.py`: `TestProjectListNetworks`, both tests, the same way.
- `test_logging.py`, `TestProjectActivityLogging.test_list_networks_logs_debug` and
  `TestProjectErrorLogging.test_list_networks_unknown_project_logs_warning`: they call
  `list_network_records`, and the first asserts the delegated message "listed network
  records", which `list_records` logs.
- `test_git_migration.py`
  `TestMigratesUnderTheOriginalNames.test_the_project_is_found_by_its_original_name`, and
  `test_warehouse_names.py`
  `TestAwkwardNames.test_a_network_round_trips_inside_an_awkwardly_named_project`: the
  listing assert reads the keys off `list_network_records`.
- `.current_version` becomes `.version` in `test_network_warehouse_contract.py` (nine
  sites), `test_json_warehouse.py` (three), `test_git_json_warehouse.py` (two),
  `test_concurrent_writes.py` (two), `test_git_migration.py`,
  `test_git_warehouse_handover.py` and `test_json_warehouse_handover.py` (one each).
- `backend/CLAUDE.md`:
  - "A network's `created_at` belongs to the record, not to a version": `NetworkRecord`
    carries the key, framework name, creation time, the version it was read at and that
    version's metadata; `current_version.created_at` becomes `version.created_at`.
  - "A read answers in one call what the caller needs from it": `NetworkWarehouse` reads a
    network three ways and no more — `get_version` for the model with its `VersionInfo`,
    `get_record` for everything the stored document says about one version without the
    values it holds (key, framework name, creation time, metadata and the version, at
    `version_id` or the current one), and `list_records` for those across a project.
    `get_record` is what the network endpoint reads, through `Project.get_network_record`,
    and the no-model, no-partition rule attaches to it. The rest of the paragraph stands.
  - "The worker picks its solver from `get_summary`, never from `get_version`" names
    `get_record`.

Commit: *Collapse NetworkSummary into NetworkRecord*.

## Tests

Following `backend/CLAUDE.md`: at the public surface, not per function. Steps 1 to 4 add
their tests to `backend/tests/test_project.py`, against `ProjectFactory` and `Project` as
a notebook holds them; `test_network.py` gains nothing, because `Network`'s contract does
not move. Step 5 adds its tests where the collapse lives: the `NetworkWarehouse` contract
tests, against both adapters, and one `test_project.py` class for `version_id` on the
Python API.

Two BDD scenarios are added, both in `api_lifecycle.feature`. Step 4's pins the
`version` branch of `get_network_results` on its success path, which nothing reached.
Step 5's, "A solved network reports its solve's metadata when listed and when fetched",
pins the contract change: it fails on the listing until step 5 lands. Every other route
change reads differently and answers the same, and each step names the existing
scenarios that pin it.

The contract and the app are compared by `api_contract_conformance.feature`, which `make
-C backend test` and `test-bdd` run: paths, operation ids and response statuses in both
directions, and the required fields of each success body. It does not compare
properties, so it cannot see `metadata` appear on the listing; step 5's scenario is what
sees that. `make -C backend openapi-check` compares `contracts/openapi/components.gen.yaml`
with the component registry and does not read the `Network` schema; it stays green
because no step touches a generated schema. The frontend workflow's drift check on
`src/sdk/generated` is what proves step 5 regenerated the SDK from the edited
description.

Nothing pins which form a route reads, because a test that a listing builds no model
would be a test of the implementation. The rule in `backend/CLAUDE.md` is what holds it.

## Decisions

Ruled by the owner.

1. **What `list_networks()` costs.** Eager, as first recommended: every network is
   loaded whole. The owner weighed a lazy `Network` and declined it on its cost. The lazy
   path is the record: `list_network_records()`, then `get_network(name)`. See **What a
   listing of networks costs**.
2. **`iterate_networks()`.** Added, beside `list_networks()`. It accumulates nothing:
   a loop that keeps none of them holds at most two models, the current and the next.
3. **`Project.list_projects()` classmethod.** Added as recommended, answering
   `list[Project]` over the shared warehouse, beside `create` and `get`.
4. **`Project.is_reserved`.** Added as recommended, as a public property, so a loop over
   `list_projects()` can skip the project that refuses `delete` and
   `update_description`.
5. **`get_network` or `load_network`.** `get_network` as recommended, pairing with
   `get_network_record`. `load_network` is replaced, not kept as an alias.
6. **Both forms, on both kinds.** `list_projects()` / `list_project_records()` and
   `list_networks()` / `list_network_records()` all stay. `list_projects()` answers
   `Project`s, never records.
7. **Routes on records or objects.** Records, against this design's first recommendation:
   the web service reads `list_project_records()`, `get_project_record()`,
   `list_network_records()` and `get_network_record()`, and reaches for an object only
   where an action needs one. See **HTTP**.
8. **Where the `_record` rule applies.** `tz_ps_composer`'s Python API only, as
   recommended. The warehouse ports keep one set of methods under plain names and gain no
   object/record pairs.
9. **Ordering against PR C.** This stack lands first, as recommended, and takes PR C
   whole: the `Project.list_networks` removal as its step 2, and the
   `NetworkSummary` / `NetworkRecord` collapse as its step 5. PR D rebases onto the top
   rung when it starts.
10. **`Project.record`.** Added, as recommended, so a route that acts on a `Project`
    builds its body from the record the action left rather than reading it again.
11. **The `_project` suffix stays.** `create_project`, `get_project` and
    `list_projects` keep it, and so do their `_record` pairs: `get_project_record` and
    `list_project_records`. That is the convention this design applies, not a name held
    until a later tidy. Draft #314 (issue #307, part of #280) renames the first two to
    `create` / `get` and `Network.get_current_network` to `load_current_network`, with
    no aliases; this stack lands first and does not adopt those, and #314 rebases onto
    it. Ruling 5 stays as written here, and the `load_current_network` spelling is
    settled in #314's own review.
    *Superseded on 2026-09-28:* the team kept #314's renames, which this design was
    written expecting. `Project.create_project` and `get_project` (and their
    `ProjectFactory` forms) are now `create` and `get`, and `Network.get_current_network`
    is `load_current_network`. The rest of this document uses the new names. The
    `_record` and `list_` methods keep the suffix: `get_project_record`,
    `list_project_records` and `list_projects`.
