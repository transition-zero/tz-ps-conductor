# A Python API that answers objects by default

Date: 2026-09-25

Builds on `2026-09-21-projects-crud-design.md` (landed as #288 → #304) and
`2026-09-21-networks-crud-design.md` (PR C and PR D, not yet started). Where this design
takes a row from the networks design, it says so; PR C's collapse is taken whole, as step 5.

## Why

A notebook user asks the warehouse for projects and networks and is handed records.
`ProjectFactory.list_projects()` answers `list[ProjectRecord]`, so describing or deleting
a listed project means `get_project(record.project.name)` first. `Project.list_networks()`
answers `list[NetworkKey]`, which can be compared and nothing else. The thing a user acts
on — a `Project` they can describe, a `Network` they can edit, save and solve — is always
one more call away.

The owner's direction: the plain name answers the object, and the name carrying
`_record` answers the record. `list_projects() -> list[Project]` beside
`list_project_records() -> list[ProjectRecord]`; `get_project(name) -> Project` beside
`get_project_record(name)`; `list_networks() -> list[Network]` beside
`list_network_records()`; `get_network(name) -> Network` beside
`get_network_record(name)`. The web service reads the `_record` forms.

## Scope

In: the public surface of `ProjectFactory`, `Project` and `Network` in
`backend/src/tz_ps_composer/`, the callers that move with it (`tz_ps_http/routes.py`, the
tests, the example-3 notebook), and the naming rule in `backend/CLAUDE.md`.

Out: the warehouse ports. `ProjectWarehouse` and `NetworkWarehouse` keep one set of
methods under plain names, answering records, and gain no object/record pairs; the
`_record` rule is a rule for the composer's surface, where an object form exists. Step 5
is the one exception, and it is a removal: `NetworkWarehouse.get_summary` and
`ProjectWarehouse.list_networks` go, so the ports lose methods and gain none. The network
deletes and `update_network` stay PR D's. One contract change, step 5's: the network body
reports `metadata` at every fidelity, where the listing omitted it.

Deferred: a search or filter on the `list_` reads (`list_projects`, `list_networks`,
`iterate_networks` and their `_record` forms) may come later. It is not designed here.
Nothing chosen here stands in its way: each read takes no argument today, so a filter
can arrive as keyword-only arguments without renaming a read or changing what it answers.

`Network.project` is a property that reads the warehouse on every access, which
`backend/CLAUDE.md`'s **Properties and lookups** does not allow. It is noted here and not
changed: it is not a read this direction touches.

## What exists

On #304, each read answers one shape:

| Call | Answers | Reads |
| --- | --- | --- |
| `ProjectFactory.create_project(name, description)` | `Project` | `projects.create` |
| `ProjectFactory.get_project(name)` | `Project` | `projects.get` |
| `ProjectFactory.list_projects()` | `list[ProjectRecord]` | `projects.list` |
| `Project.list_networks()` | `list[NetworkKey]` | `projects.list_networks` |
| `Project.get_network_record(name)` | `NetworkRecord` | `networks.get_record` |
| `Project.list_network_records()` | `list[NetworkRecord]` | `projects.list_network_records` |
| `Project.get_network_summary(name, *, version_id)` | `NetworkSummary` | `networks.get_summary` |
| `Project.get_network_version(name, *, version_id)` | `NetworkVersion` | `networks.get_version` |
| `Project.load_network(name, *, version_id)` | `Network` | `networks.get_version` |
| `Project.list_versions(name, ...)` | `list[VersionInfo]` | `networks.list_versions` |
| `Project.get_results(name, ...)` | `Network` | `list_versions`, then `get_version` |
| `Network.get_current_network()` | `Network` | through `Project.load_network` |

Two facts shape everything below. A `Project` is cheap: it holds a `ProjectRecord` and a
`Warehouse` reference and nothing else. A `Network` is not: it holds a whole
`NetworkModel`, and building one means `get_version`, which reads the document, decodes
every parquet partition the document names (`StoredNetwork.from_json`) and validates the
result. That is exactly the cost `backend/CLAUDE.md` keeps listings free of: "an
implementer may not build a `NetworkModel` or touch a partition" to answer
`get_summary`, `get_record` or `list_versions`.

## The surface

After this design and the networks design both land:

| Today | Proposed | Answers | Reads | From |
| --- | --- | --- | --- | --- |
| `ProjectFactory.create_project` | unchanged | `Project` | `projects.create` | |
| `ProjectFactory.get_project` | unchanged | `Project` | `projects.get` | |
| — | `ProjectFactory.get_project_record` | `ProjectRecord` | `projects.get` | here |
| `ProjectFactory.list_projects` | `list_project_records` | `list[ProjectRecord]` | `projects.list` | here |
| — | `ProjectFactory.list_projects` | `list[Project]` | `projects.list` | here |
| — | `Project.list_projects` (classmethod) | `list[Project]` | `projects.list`, shared warehouse | here |
| — | `Project.is_reserved` | `bool` | nothing | here |
| — | `Project.record` | `ProjectRecord` | nothing | here |
| `Project.list_networks` → `list[NetworkKey]` | removed | | | PR C, moved here |
| — | `Project.list_networks` | `list[Network]` | `list_network_records`, then `get_version` per network | here |
| — | `Project.iterate_networks` | `Iterator[Network]` | `list_network_records`, then `get_version` per step | here |
| `Project.list_network_records` | unchanged | `list[NetworkRecord]` | `projects.list_network_records` | |
| `Project.get_network_record(name)` | `get_network_record(name, *, version_id=None)` | `NetworkRecord` | `networks.get_record` | step 5, from PR C |
| `Project.get_network_summary` | removed | | | step 5, from PR C |
| `Project.load_network` | `get_network` | `Network` | `networks.get_version` | here |
| `Project.get_network_version` | removed | | | here |
| `Project.list_versions` | unchanged | `list[VersionInfo]` | `networks.list_versions` | |
| `Project.get_results` / `has_results` | unchanged | `Network` / `bool` | unchanged | |
| `Project.save_network` | unchanged | `VersionInfo` | `networks.add` / `update` | |
| `Project.save_network_version` | `_save_network_version` | `VersionInfo` | `networks.update` | PR D |
| — | `update_network`, `delete_network`, `delete_network_version` | | | PR D |
| `Project.name`, `description`, `created_at`, `updated_at` | unchanged | properties over the held record | nothing | |
| `Project.update_description`, `delete` | unchanged | `None` | `projects.update` / `delete` | |
| `Network.*` | unchanged | | | |

`Network` changes nothing about itself. `get_current_network()` already answers a
`Network`, and so do `get_results()` and every component read. It only follows the
rename: `get_current_network` and `_get_results_of_the_held_version` call `get_network`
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
does. `get_network` pairs with `get_network_record` and `get_project`, and `get_results`,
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
lists `list_network_records()` and calls `get_network(name)` for the one it wants.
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
`list(self.iterate_networks())`. A caller that keeps none of the networks holds one model
at a time, and a caller that stops early pays for what it read. A network deleted before
its step raises `NetworkNotFoundError` at that step. The port documents no order for
`list_network_records`, and neither adds one.

## `Project` from a record

The projects design declined a `Project` per row: "a handle per row would cost a wrapper
for every project a caller only wanted to display". Under this direction that does not
hold. The wrapper is the whole cost: `ProjectFactory.list_projects()` already reads every
`ProjectRecord`, and a `Project` adds one small object holding that record and the
factory's `warehouse`. No read is added and none is deferred. A listed `Project` is
exactly a `Project` from `get_project`: its `description` is the record it was built
from, and `update_description` rebinds it.

Both forms stay, on both kinds (**Decisions** 6). `list_projects()` answers `Project`s and
never records; `list_project_records()` and `get_project_record()` answer the value:
frozen, comparable, serialisable, the shape to build a table from. The web service is
their caller in the repository.

`Project` has classmethods `create_project` and `get_project` over the shared warehouse.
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

| Route | Reads | Why |
| --- | --- | --- |
| `create_project` | `create_project`, body from `project.record` | acts |
| `list_projects` | `list_project_records()` | serialises |
| `get_project` | `get_project_record(project)` | serialises |
| `update_project` | `get_project`, `update_description`, body from `found.record` | acts |
| `delete_project` | `get_project`, `delete` | acts |
| `create_network` | `get_project`, `save_network` | acts; unchanged |
| `list_networks` | `get_project(project).list_network_records()` | serialises; unchanged |
| `get_network` | `get_network_record(name, version_id=...)`, one read | step 5, from PR C |
| `list_network_versions` | `list_versions` | no object form; unchanged |
| `create_component`, `create_run` | `_get_network` | act |
| `list_components`, `list_all_components` | `_get_network(..., version)` | read the model |
| `get_network_results` | `get_results`, or `get_network(name, version_id=version)` | read the model |

`list_networks` and `create_network` reach the project through `get_project`, because the
network reads and `save_network` are `Project`'s. That is not an object read of the kind
the rule keeps routes off: a `Project` is its record, read by the same one call
`get_project_record` makes. `routes.list_networks` must not move to `list_networks()`:
that would decode every network's partitions to render a page of names.

`list_projects` builds every item with `_build_project_resource`, deleting the inline
`schemas.Project(...)` construction, so one body builder holds the `_unassigned`
translation. `get_network_results` takes `version_info` and `model` off the `Network` it
reads, at the cost `get_network_version` paid. `routes._load_network` becomes
`_get_network`, calling `get_network`, and its four callers follow.

## Sequencing

The work starts only once the projects-CRUD stack, #291 to #304, has merged into `main`
(ruled by the owner). Five pull requests follow, one per step: the first based on `main`,
each after it on the one before. Step 5 is the networks design's PR C, taken whole
(**Decisions** 9); PR D rebases onto the top rung when it starts. Every rung writes its tests first,
then the change, then the callers, and passes `make -C backend lint`, `test`, `test-bdd`
and `openapi-check` on its own.

### Step 1 — `list_projects` answers `Project`s

Test first, in `backend/tests/test_project.py`, `TestList`:

- `list_projects()` answers `Project`s, the reserved one first and the rest by name;
- a listed `Project` is actable: `update_description` on it is seen by
  `Project.get_project(...)`, with no `get_project` first;
- `list_project_records()` answers the same names, as `ProjectRecord`s, carrying each
  one's `created_at`;
- `Project.list_projects()` answers the projects `Project.create_project` made, over the
  shared warehouse.

In `TestGet`: `get_project_record` answers the record `list_project_records()` holds for
that name, and raises `ProjectNotFoundError` for a name with none. In
`TestUpdateDescription`: `record` carries the new description. In
`TestTheReservedProject`: `is_reserved` is true for the reserved project and false for a
created one.

The existing
`test_it_returns_every_project_by_name_after_the_reserved_one` moves to
`list_project_records()`.

Change, in `backend/src/tz_ps_composer/project.py`:

- `ProjectFactory.list_project_records(self) -> list[ProjectRecord]` — today's body;
- `ProjectFactory.list_projects(self) -> list[Project]` —
  `[Project(record, self.warehouse) for record in self.warehouse.projects.list()]`;
- `ProjectFactory.get_project_record(self, name) -> ProjectRecord` —
  `self.warehouse.projects.get(name)`;
- `Project.list_projects(cls) -> list[Project]` —
  `ProjectFactory(get_warehouse()).list_projects()`;
- `Project.is_reserved` and `Project.record`, properties;
- `Project.__init__`'s docstring names `list_projects()` as a third way in.

Sweep:

- `backend/libs/tz_ps_http/src/tz_ps_http/routes.py`: the five project routes and
  `_build_project_resource`, as **HTTP** says. "The project listing pages and reports a
  total" and the `_unassigned` scenarios in `api_lifecycle.feature` pin that no body
  moved.
- `backend/CLAUDE.md`, **Naming**: a new subsection, **An object read and a record read**,
  stating the rule once. On `tz_ps_composer`'s Python API the plain name answers the
  object a caller acts on, and `_record` answers the stored value without building the
  object's model. The web service reads the `_record` form, and reaches for an object
  only to act or to read a model. The rule stops at the composer: the warehouse ports keep
  one set of methods under plain names (`ProjectWarehouse.get`, `.list`,
  `NetworkWarehouse.get_record`, `.list_records`), answering records, and must not gain
  object/record pairs. It lands here because this is the rung that first applies it.

Commit: *Answer Projects from list_projects, and records from the _record reads*.

### Step 2 — `Project.list_networks` stops answering keys

This takes the `Project.list_networks` row from the networks design's **Removals**, so PR
C's table loses it. The port's `ProjectWarehouse.list_networks` goes in step 5.

It is a rung of its own so the name is free for one revision before step 3 reuses it.
`key in project.list_networks()` against a `list[Network]` answers `False` rather than
failing. In the repository, strict mypy (the notebook included, through nbqa) rejects the
non-overlapping check; a caller outside it gets no such warning, and removing the name
before reusing it gives that caller one release in which the old call fails loudly.

Test first: `backend/tests/test_project.py` `TestListNetworks` asserts through
`list_network_records()`, reading `record.key`, as the networks design writes it.

Change: delete `Project.list_networks`.

Sweep:

- `docs/examples/pypsa/example-3/import_a_preconstructed_model.ipynb`, cell 16:
  `if any(record.key == key for record in project.list_network_records()):`;
- the `test_project.py` module docstring, which names `list_networks`.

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

Test first, in `test_project.py`: `TestLoadNetwork` becomes `TestGetNetwork`, its three
tests calling `get_network`, plus one: `get_network` of a name nothing is filed under
raises `NetworkNotFoundError`.

Change, in `project.py`: `load_network` renamed `get_network`; `get_network_version`
deleted; `get_results`'s docstring points at `get_network(name, version_id=...)` for "one
version in particular". In `network.py`, `get_current_network` and
`_get_results_of_the_held_version` call `get_network`.

Sweep:

- `routes.py` — `_load_network` → `_get_network` and its four callers;
  `get_network_results` as **HTTP** says. "A version that does not exist is refused" and
  the two solved-network scenarios in `api_lifecycle.feature` pin the route.
- `backend/tests/conftest.py:151`, `test_project_api.py:34`, and
  `test_network_results.py` at lines 21, 37, 47, 74 and 100 — `load_network` →
  `get_network`.
- the notebook, cell 16: `reloaded = project.get_network('seville')`.
- `backend/CLAUDE.md`, the `get_results` paragraph under the results rules: "read with
  `get_network_version(name, version_id=...)`" becomes `get_network(name,
  version_id=...)`.
- the `test_project.py` module docstring.

Commit: *Read one network with get_network, and drop get_network_version*.

### Step 5 — One network record type

The networks design's **PR C**, taken whole: read `# PR C — One network record type` in
`2026-09-21-networks-crud-design.md` for the finding, the collapse, the removals and the
tests. It is the last rung because nothing in steps 1–4 reads `metadata` or `get_summary`,
and it is its own rung because it is the one contract change in the stack.

What it does, in that design's words: `NetworkSummary` folds into `NetworkRecord`, which
keeps `metadata` and reads it off the stored document; `NetworkWarehouse.get_summary`
becomes `get_record(key, *, version_id=None)`; `stored_network.build_summary` becomes
`build_record`; `Project.get_network_summary` becomes
`get_network_record(name, *, version_id=None)`; `routes.get_network` makes one read where
it made two, and `routes._build_created_record` becomes a real `get_record` after the
create; `ProjectWarehouse.list_networks` goes, its callers already on
`list_network_records` from step 2. The `Network` schema in `contracts/openapi` reports
`metadata` at every fidelity.

Two lines in that section are not this rung's. The `Project.list_networks` removal is
step 2's, already landed by the time this starts. The `expected_version_id` contract test
needs a write that takes the parameter, which is PR D's `update_network`, so it stays
with PR D.

Sweep: `backend/CLAUDE.md`'s "reads a network four ways and no more" paragraph becomes
three; the networks design's **Removals** table marks the rows this rung and step 2 took.

Commit: *Collapse NetworkSummary into NetworkRecord*.

## Tests

Following `backend/CLAUDE.md`: at the Python API's public surface, not per function. Every
new test is in `backend/tests/test_project.py`, against `ProjectFactory` and `Project` as
a notebook holds them; `test_network.py` gains nothing, because `Network`'s contract does
not move. No BDD scenario is added: no route changes what it answers, and
`api_lifecycle.feature` and `api_contract_conformance.feature` already pin the routes that
change how they read.

Nothing pins which form a route reads, because a test that a listing builds no model
would be a test of the implementation. The rule in `backend/CLAUDE.md` is what holds it.

## Decisions

Ruled by the owner.

1. **What `list_networks()` costs.** Eager, as first recommended: every network is
   loaded whole. The owner weighed a lazy `Network` and declined it on its cost. The lazy
   path is the record: `list_network_records()`, then `get_network(name)`. See **What a
   listing of networks costs**.
2. **`iterate_networks()`.** Added, beside `list_networks()`. It bounds memory to one
   model at a time.
3. **`Project.list_projects()` classmethod.** Added as recommended, answering
   `list[Project]` over the shared warehouse, beside `create_project` and `get_project`.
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
11. **Overlap with the naming renames.** #314 (issue #307, part of #280) renames
    `Project.create_project` / `get_project` to `create` / `get` and
    `Network.get_current_network` to `load_current_network`, with no aliases. This stack
    keeps the names it was designed against and lands first; the renames are applied to
    its surface afterwards, `_record` pairs included, so `get_project_record` follows
    `get_project` to whatever it becomes. Ruling 5 stays as written here, and the
    `load_current_network` spelling is settled in that later tidy.
