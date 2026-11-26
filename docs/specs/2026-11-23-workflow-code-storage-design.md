# A stored workflow version owns its code

A stored workflow version's Python must live where the workflow lives. A person who
copies a project directory must get the workflows in it, and their code.

This changes where a version's module text sits on the file-backed warehouses. It changes
no record shape, it needs no migration, and it does not touch the run path.

The design this one extends is `docs/specs/2026-11-13-workflow-versions-design.md`, which
put the versions in the warehouse and the code in the object store.

## The problem

A version record holds `code_hash`, the SHA-256 of the module text in hex. Until now the
text itself sat in the object store, at
`<storage root>/objects/workflow-code/<hash>.py`, and the caller wrote it there before it
saved the version.

That is outside the project directory. A copy of
`<storage root>/projects/<project>/` therefore carries every workflow document and no
workflow code. Each version then names a module that the copy does not hold, so the copy
can list the workflows and open none of them.

## The rule

**A stored workflow version owns its code.** `WorkflowSave` carries the module text, and
`WorkflowWarehouse` gains `read_code(key, *, version_id)`. The version record keeps
`code_hash` as the version's code identity on every backend. Where the bytes sit is each
adapter's business, and the caller never writes them.

## Decisions

### 1. The PostgreSQL warehouse takes its object store in a bundle

A warehouse backend takes a new frozen dataclass, `WarehouseDependencies`, which holds
the storage config, the object store and the log cap. `build_warehouse`,
`build_async_warehouse` and `build_persistence` each take the bundle, in `factories.py`
and in the `WarehouseBackend` protocol.

The PostgreSQL warehouse keeps no file of its own, so it needs an object store to hold the
module text. Two more positional parameters on three factories would say nothing about
what they are, and the bundle takes the series object store later with no second
signature change.

The dataclass lives in `tz_ps_datawarehouse/warehouse_dependencies.py`, beside
`warehouse_settings.py` and `log_cap.py`, and the root package exports it. It is an
argument of the factories, so it is one of the contracts the root exports.

### 2. Each workflow directory holds `workflow.py`

A workflow directory holds `workflow.py`, the current version's module, beside
`workflow.json`. It costs one duplicate of the current text. It buys a readable module on
disk, which a person can open, and a real line diff in `git log -p` of the GIT warehouse.

### 3. The delete rule is per backend

The file-backed adapters delete a version's code with its document. PostgreSQL keeps its
objects, under the rule of #956, decision 11, which `WorkflowWarehouse.delete` now states
per backend. No route reaches that delete: a project's cascade delete is its one caller,
which decision 12 of the design this one extends settles.

A file-backed adapter can delete the code safely because the workflow's directory holds
the code of that workflow alone. A PostgreSQL object is content addressed and shared: the
same object can be the code of a finished run, which must stay readable after its workflow
is gone.

The directory itself and its lock file stay, because a caller holds that lock across the
delete. A move copies the code to the new key before it writes the document there, so the
delete of the old document takes only code that the new one no longer needs.

## The layout

JSON (`NON_VERSIONED`) and GIT:

```
projects/<project>/workflows/<workflow>/
  workflow.json          every version: title, time, code_hash
  workflow.py            the current version's module
  code/
    3f9a1c08....py       one file per distinct module, named by its hash
```

A file in `code/` is named by the hash of its content, so two versions with equal text
name one file, and a restore writes no new file.

`read_code` refuses a file whose content hashes to something other than its name. That is
the check `tz_ps_workflow._stored_code.read_module_text` makes on the run path, for the
same reason: the hash is the version's code identity, so text that does not hash back is
not that version's code.

PostgreSQL: the version row keeps `code_hash` and holds no text. The adapter holds an
`ObjectStore` and writes the module at `workflow-code/<hash>.py`. The key is content
addressed, so a repeat writes equal bytes, a retry is free, and a run of a stored version
shares the save's object. `read_code` runs the object store read through
`asyncio.to_thread`, as the adapter's other blocking work does.

## The write order

**The code goes first, then the document.** The document is what every read answers, so
the order must leave no readable document naming code that is absent.

- JSON: the save writes `code/<hash>.py`, then `workflow.py`, then the document, under the
  record lock the adapter already takes. A crash between the code and the document leaves
  a code file that no document names, which no read looks at and the next save of equal
  text writes again.
- GIT: the same files reach disk in the same order, and the commit carries `workflow.json`,
  `workflow.py` and every `code/<hash>.py` the document names. The commit goes before the
  document on disk, which `GitJsonWorkflowWarehouse._write_document` already explains: a
  git write that fails must leave the document as it was. **The document write is the one
  hook the git adapter overrides**, so every call that writes a document commits, a project
  rename and a workflow rename included. The commit builds its tree from the parent
  commit's blobs and the files on disk that it lacks, so a save writes one new blob and a
  first commit under a new name reads every module the document names.
- PostgreSQL: the adapter writes the object, then inserts the version row.

A restore writes no new file in `code/`, because it names a hash that is already there. It
does rewrite `workflow.py`, because the current version changed.

## Why the run path keeps its object store copy

A run records `code_hash` and its module goes to `objects/workflow-code/<hash>.py` on every
backend. The engine reads it by that hash on every attempt and checks that the bytes hash
back.

That copy stays where it is, for two reasons.

- **A finished run must stay readable after its workflow or its project is deleted.** A run
  is not held in the project directory, and a delete of the project takes the workflow
  directory with it. A run whose code lived only there could no longer answer its own
  graph.
- **A run of a workflow that was never stored has no workflow directory to write to.** A
  notebook can launch a run from a builder it never saved.

So the engine keeps its two collaborators, the run store and the object store, and it is
not given the workflow warehouse. On PostgreSQL the two copies are one object, because the
key is the content hash and the save already wrote it.

## The shared helpers

Both live in `tz_ps_models/workflow.py`, which sits below every package that needs them and
already owns `ObjectKey`:

- `hash_workflow_code(text) -> str`, the one place the hash is worked out.
- `build_workflow_code_key(code_hash) -> ObjectKey`, the one spelling of
  `workflow-code/<hash>.py`.

`WorkflowSave` gains `code`, a `StorableText` as its title is, and `code_hash` becomes a
plain property over `hash_workflow_code`. No save can then carry a hash that is not its
text's hash. `tz_ps_workflow/_stored_code.py` keeps the run path and calls these two
helpers instead of its own.

## What does not change

- No record shape changes and no migration. `WorkflowVersionInfo.code_hash` is already a
  field, and the PostgreSQL `workflow_version` table already has a `code_hash` column.
- The run path, as above.
- The entry point contract for `tz_ps_conductor.workflow_runs` keeps its two
  collaborators.
- The object store stays the wire between the warehouse and the solver. A network
  version's parquet stays on local disk, as `tz_ps_datawarehouse/CLAUDE.md` says.

## The work, rung by rung

1. #1997. The shared helpers, the `WorkflowWarehouse` and `AsyncWorkflowWarehouse`
   contracts, the path builders, the two file-backed adapters, their sync and threaded
   wrappers, and the `Warehouse.workflows` field. A `POSTGRESQL` warehouse takes a stub
   whose every call raises, so it still constructs and its networks and projects still
   work.
2. #1998. `WarehouseDependencies`, the three backends, `factories.py`, the dependency
   wiring, and the PostgreSQL adapter.
3. #1999. A delete removes a workflow's code with its document on the file-backed
   adapters, and both moves, of one workflow and of its project, copy the code to the new
   key first.
4. #2000. `ProjectWorkflows` passes the text and drops its `object_store` field.

## What this leaves to a later part

- **The HTTP API still answers a version's code from the route that reads it.** No route
  changes, because `ProjectWorkflows.read_code` keeps its signature.
- **A workflow directory copied into a storage root of another backend is not read.** A
  copy between two roots of the same backend works, and that is what the scenario covers.
  An import of a project directory into PostgreSQL is its own piece of work.

## Test plan

| What | Where |
| --- | --- |
| Every backend answers the code a save wrote, at the current version and at an older one | `test_workflow_warehouse_contract.py` |
| The code a read answers hashes to its version's `code_hash` | `test_workflow_warehouse_contract.py` |
| Two versions holding equal text keep one hash | `test_workflow_warehouse_contract.py` |
| A restore answers the restored version's code | `test_workflow_warehouse_contract.py` |
| The on-disk layout: `workflow.py`, `code/<hash>.py`, one file for two equal versions | `test_json_workflow_documents.py` |
| A file-backed read refuses a module that is absent or hashes to another value | `test_json_workflow_documents.py` |
| The GIT commit carries the document, `workflow.py` and every version's code | `test_git_workflow_commits.py` |
| The PostgreSQL adapter writes and reads the object, and refuses one that changed | `test_postgresql_workflow_warehouse.py` |
| A project directory copied into a second storage root opens its workflows and reads their code | a scenario in `tests/features/` |

A read that refuses stored bytes is tested per backend, not in the contract suite: only a
backend's own suite can reach the bytes to change them.
