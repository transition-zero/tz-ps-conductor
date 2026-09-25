# A Python API that answers objects by default

Date: 2026-09-25

Builds on `2026-09-21-projects-crud-design.md` (landed as #288 → #304) and
`2026-09-21-networks-crud-design.md` (PR C and PR D, not yet started). Where this design
takes a row from the networks design, it says so.

## Why

A notebook user asks the warehouse for projects and networks and is handed records.
`ProjectFactory.list_projects()` answers `list[ProjectRecord]`, so describing or deleting
a listed project means `get_project(record.project.name)` first. `Project.list_networks()`
answers `list[NetworkKey]`, which can be compared and nothing else. The thing a user acts
on — a `Project` they can describe, a `Network` they can edit, save and solve — is always
one more call away.

The owner's direction: the plain name answers the object, and the name carrying
`_record` answers the record. `list_projects() -> list[Project]` beside
`list_project_records() -> list[ProjectRecord]`; `list_networks() -> list[Network]`
beside `list_network_records()`; `get_network(name) -> Network` beside
`get_network_record(name)`.

## Scope

In: the public surface of `ProjectFactory`, `Project` and `Network` in
`backend/src/tz_ps_composer/`, the callers that move with it (`tz_ps_http/routes.py`, the
tests, the example-3 notebook), and the naming rule in `backend/CLAUDE.md`.

Out: the warehouse ports. `ProjectWarehouse` and `NetworkWarehouse` answer records and
keep doing so; the `_record` rule is a rule for the composer's surface, where an object
form exists. The `NetworkRecord` / `NetworkSummary` collapse stays PR C's, and the network
deletes and `update_network` stay PR D's. No contract change: `contracts/openapi` does not
move.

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
| `ProjectFactory.list_projects` | `list_project_records` | `list[ProjectRecord]` | `projects.list` | here |
| — | `ProjectFactory.list_projects` | `list[Project]` | `projects.list` | here |
| `Project.list_networks` → `list[NetworkKey]` | removed | | | PR C, moved here |
| — | `Project.list_networks` | `list[Network]` | `list_network_records`, then `get_version` per network | here |
| `Project.list_network_records` | unchanged | `list[NetworkRecord]` | `projects.list_network_records` | |
| `Project.get_network_record(name)` | `get_network_record(name, *, version_id=None)` | `NetworkRecord` | `networks.get_record` | PR C |
| `Project.get_network_summary` | removed | | | PR C |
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
rename: `get_current_network` and `_get_results_of_the_held_version` call
`get_network` where they call `load_network`.

**What a `_record` read is for.** It answers the frozen value the warehouse stores,
without building the object's model: a record can be displayed, sorted, compared and
serialised, and on the network side it costs one document rather than one decoded model.
It is the read a caller serving a listing uses, and the read HTTP uses wherever it builds
a body from what is stored.

**`get_network`, not `load_network`.** Both pass the vocabulary: `load_` is "a whole model
from a source, parsed and checked", which is what the call does, and `get_` is "fetch one
existing thing by key; raises", which is also what it does. `get_network` is recommended
because it pairs with `get_network_record` and `get_project`, and because `get_results`,
which loads a model the same way, already holds `get_`. Under this direction the
difference in cost is the `_record` suffix's to say, not the verb's. The owner rules on
this below.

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

`list_networks() -> list[Network]` builds a model per network. Four ways to pay for that:

1. **A lazy `Network`**, holding a `NetworkRecord` and loading its model on first access
   to model-bearing state. Name, project, framework and version answer from the record, so
   a listing costs what `list_network_records()` costs. It breaks `Network`'s contract in
   four places. `Network.model`, `components` and `timesteps` become properties that read
   storage, which **Properties and lookups** forbids, and **A name must not say the wrong
   thing** forbids a read that builds its thing the first time outside the composition
   root. `==` compares `_model`, so an equality check reads two networks and can raise
   `NetworkNotFoundError`. The `name` and `project_name` setters write into `_model`, so
   they must load first or hold overrides. And `solve` compares the model against
   `_saved_document`, which a lazy object has not got. Every method would have to know
   which of two states it is in, and a network deleted between the listing and the access
   fails at an attribute read, far from the call that could have raised.
2. **An eager `Network`, with the cost documented.** `list_networks` reads
   `list_network_records()` and then `get_version` per network, building each through
   `Project._build_network` as `load_network` does. `Network` keeps every invariant it has.
   The cost is one whole load per network, partitions included, and every model held at
   once.
3. **A lightweight object distinct from `Network`**: a record with methods, such as
   `load()`, `list_versions()` and `has_results()`. It would be a third type for one
   network beside `NetworkRecord` and `Network`, carrying what the record already carries.
   `NetworkRecord` cannot take the methods itself: it lives in `tz_ps_models`, below the
   warehouse in the layers contract.
4. **Listings stay records; only single reads answer objects.** `list_networks` is not
   reintroduced, and `get_network` is the one object read. It is the cheapest option and
   it declines half the direction.

**Recommended: 2, eager.** It is the only option that keeps `Network` one type with one
state, and the direction is about ergonomics in a notebook, where a project holds a
handful of networks. What stops it being ruinous is that nothing serving a listing calls
it. HTTP stays on `list_network_records()` (see **HTTP**), the `_record` rule written into
`backend/CLAUDE.md` names the record listing as the one a listing uses, and the docstring
states the cost in one sentence. A notebook over large solved networks calls
`list_network_records()` and then `get_network` for the one it wants.

Each network is loaded at its current version, not pinned to the version the record
reported: a current version cannot be deleted, so the load cannot raise
`VersionNotFoundError`, where a pinned one could if a solve moved current and the old
version was deleted in between. A network deleted between the listing and its load raises
`NetworkNotFoundError`, and the listing fails whole — the same rule `backend/CLAUDE.md`
sets for an unreadable record, that a listing does not report the readable part as the
answer.

The memory cost is what option 2 leaves open. `iterate_networks() -> Iterator[Network]`
would load one network per step, so a caller that keeps none pays for one model at a time
and a caller that stops early pays for what it read. The vocabulary's `iterate_` row fits
it exactly. It is not recommended as the default name, because the direction names
`list_networks`, and it is listed under **Open decisions** as a replacement for or an
addition to it.

## `Project` from a record

The projects design declined a `Project` per row: "a handle per row would cost a wrapper
for every project a caller only wanted to display". Under this direction that does not
hold. The wrapper is the whole cost: `ProjectFactory.list_projects()` already reads every
`ProjectRecord`, and a `Project` adds one small object holding that record and the
factory's `warehouse`. No read is added, and none is deferred, so there is no lazy state
of the kind that rules out option 1 above. A listed `Project` is exactly a `Project` from
`get_project`: its `description` is the record it was built from, and
`update_description` rebinds it.

`list_project_records()` stays as the value listing: frozen, comparable, serialisable, the
shape to build a table from. After the HTTP change below, nothing in the repository calls
it outside tests, so it exists for the notebook caller and for symmetry with
`list_network_records()`. Whether it should exist with no caller in the repository is an
open decision.

`Project` has classmethods `create_project` and `get_project` over the shared warehouse,
and no `list_projects`, so a notebook lists projects through
`Project.build_factory(get_warehouse())`. A `Project.list_projects()` classmethod
answering `list[Project]` would close that gap on the same terms as its two siblings. It
is recommended, and left as an open decision because it adds a public entry point the
direction did not name.

## The reserved project

Unchanged. `list_projects()` answers the reserved project first, materialised when absent,
as `list_project_records()` does: the port does the materialising, so the two listings
cannot disagree about membership. `update_description` and `delete` still raise
`ReservedProjectError` for it.

One thing is new. With records, nothing in a listing could be deleted. With objects,
`for project in factory.list_projects(): project.delete()` raises on the first element.
Leaving it out of `list_projects()` alone would make the two listings disagree, which is
what the projects design materialises it to avoid. An `is_reserved` property on `Project`
(`self.name == ""`, a cheap read of the held record) lets a loop skip it without spelling
the stored name. It is an open decision; the recommended default is to add it.

## HTTP

Routes stay thin translators and `operation_id`s do not move.

- `routes.list_projects` calls `list_projects()` and builds every item with
  `_build_project_resource`, deleting the inline `schemas.Project(...)` construction. A
  `Project` carries the same four fields as its record at the same cost, and one body
  builder is one fewer place the `_unassigned` translation can be missed. The sort key
  reads `serialize_project_name(each.name)`.
- `routes.list_networks` stays on `list_network_records()`. It must not move to
  `list_networks()`: that would decode every network's partitions to render a page of
  names.
- `routes.get_network` is PR C's to change and is not touched here.
- `routes.get_network_results` reads the version the query names through
  `get_network(name, version_id=version)` and takes `version_info` and `model` off it.
  The cost is the same: `get_network_version` loaded the same model.
- `routes._load_network` becomes `_get_network`, calling `get_network`. Its four callers
  follow.

The rule for routes is the `_record` rule: a route serialising what is stored reads a
record, and a route acting on the object — editing, saving, solving, reading results
from the model — reads the object. For projects the two coincide, because a `Project`
is its record.

## Sequencing

Four pull requests, stacked on #304, one per step, each based on the one before. PR C and
PR D rebase onto the top rung when they start. Every rung writes its tests first, then the
change, then the callers, and passes `make -C backend lint`, `test`, `test-bdd` and
`openapi-check` on its own.

### Step 1 — `list_projects` answers `Project`s

Test first, in `backend/tests/test_project.py`, `TestList`:

- `list_projects()` answers `Project`s, the reserved one first and the rest by name;
- a listed `Project` is actable: `update_description` on it is seen by
  `Project.get_project(...)`, with no `get_project` first;
- `list_project_records()` answers the same names, as `ProjectRecord`s, carrying each
  one's `created_at`.

The existing
`test_it_returns_every_project_by_name_after_the_reserved_one` moves to
`list_project_records()`.

Change, in `backend/src/tz_ps_composer/project.py`:

- `ProjectFactory.list_project_records(self) -> list[ProjectRecord]` — today's body;
- `ProjectFactory.list_projects(self) -> list[Project]` —
  `[Project(record, self.warehouse) for record in self.warehouse.projects.list()]`;
- `Project.__init__`'s docstring names `list_projects()` as a third way in;
- `Project.list_projects()` and `Project.is_reserved`, if **Open decisions** 3 and 4
  are ruled in, with a test each in the same class.

Sweep:

- `backend/libs/tz_ps_http/src/tz_ps_http/routes.py` `list_projects`, as **HTTP** says.
  "The project listing pages and reports a total" and the `_unassigned` scenarios in
  `api_lifecycle.feature` pin that the body did not move.
- `backend/CLAUDE.md`, **Naming**: a new subsection, **An object read and a record read**,
  stating the rule once: on `tz_ps_composer`'s surface the plain name answers the object
  a caller acts on and `_record` answers the stored value without building the object's
  model; a listing that serves a page reads the `_record` form; the ports answer records
  and take no suffix. It lands here because this is the rung that first applies it.

Commit: *Answer Projects from list_projects, and records from list_project_records*.

### Step 2 — `Project.list_networks` stops answering keys

This takes the `Project.list_networks` row from the networks design's **Removals**, so PR
C's table loses it. The port's `ProjectWarehouse.list_networks` stays PR C's to remove.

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

### Step 3 — `list_networks` answers `Network`s

Test first, in `TestListNetworks`:

- an empty project answers `[]`;
- two saved networks come back as `Network`s equal to what was saved, each holding the
  `VersionInfo` of its last save and `project_name` set, compared by name as a set — the
  port documents no order for `list_network_records`, and this does not add one;
- a listed network saved again writes version 2, which pins that it is bound to the
  warehouse it was listed from, as a loaded one is;
- a network saved twice lists at its second version, not its first.

Change, in `project.py`: `Project.list_networks(self) -> list[Network]`, building each
network through `_build_network(self._warehouse.networks.get_version(record.key))` over
`list_network_records()`. The docstring is the one sentence of cost: every network is
loaded whole, series included, and `list_network_records` is the listing that is not.

No sweep: nothing calls the name between step 2 and here.

Commit: *List a project's networks as Networks*.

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

## Tests

Following `backend/CLAUDE.md`: at the Python API's public surface, not per function. Every
new test is in `backend/tests/test_project.py`, against `ProjectFactory` and `Project` as
a notebook holds them; `test_network.py` gains nothing, because `Network`'s contract does
not move. No BDD scenario is added: no route changes what it answers, and
`api_lifecycle.feature` and `api_contract_conformance.feature` already pin the routes that
change how they read.

Nothing pins that `routes.list_networks` stays on records, because a test that a listing
builds no model would be a test of the implementation. The rule in `backend/CLAUDE.md` is
what holds it.

## Open decisions

For the owner. Each has a recommended default; the steps above assume it.

1. **What `list_networks()` costs.** Eager, with the cost documented (recommended); a lazy
   `Network`; a lightweight third type; or listings stay record-only. See **What a listing
   of networks costs**.
2. **`iterate_networks()`.** Not added (recommended), added beside `list_networks()`, or in
   its place. It bounds memory to one model at a time.
3. **`Project.list_projects()` classmethod** over the shared warehouse, beside
   `create_project` and `get_project`. Recommended: add it, answering `list[Project]`.
4. **`Project.is_reserved`.** Recommended: add it, so a loop over `list_projects()` can
   skip the project that refuses `delete` and `update_description`.
5. **`get_network` or `load_network`.** Recommended: `get_network`, pairing with
   `get_network_record`. Keeping `load_` keeps the cost in the verb.
6. **`list_project_records()` with no caller in the repository.** Recommended: keep it, as
   the direction names it and it mirrors `list_network_records()`. The alternative is to
   drop it until a caller needs it.
7. **`routes.list_projects` on objects or records.** Recommended: objects, reusing
   `_build_project_resource`. The alternative keeps the route on
   `list_project_records()` and makes every listing route read records.
8. **Where the `_record` rule applies.** Recommended: `tz_ps_composer`'s surface only; the
   ports keep answering records under plain names (`ProjectWarehouse.get`, `.list`).
9. **Ordering against PR C.** Recommended: this stack lands first and takes the
   `Project.list_networks` row from PR C. The alternative waits for PR C and drops step 2.
