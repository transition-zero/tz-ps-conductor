# Save a workflow in a project, see its versions and restore one (milestone 4 of #817)

Owner: @thomaschristopherking

This epic is milestone 4 of the super epic #817.

- The build order is 1, 1b, 1c, 4, 5, 8, 2, 3, 6, 7, 9. The numbers of the milestones are names, not the order.
- The epic before it in the build order: #1459 (milestone 1c).
- The epic after it in the build order: #1439 (milestone 5).
- All the epics, in build order: 1 #956, 1b #1458, 1c #1459, 4 (this epic), 5 #1439, 8 #1442, 2 #1436, 3 #1437, 6 #1440, 7 #1441, 9 #1443.

This document is the design. #1438 is the epic that holds it, and the two must agree:
`/epic sync 1438` keeps them in step.

> **Every decision below was answered by Claude, not by the owner.** The owner said:
> "build the complete super epic unattended... You will create ALL epic sub-issues (as per
> the epic skills) and make ALL decisions on my behalf. You will keep a ledger of ALL
> decisions made on my behalf so that I can revert them later if needed." The ledger is
> `.context/super-epic-817/epic-1438-ledger.md`, outside the repository, and a copy is a
> comment on #1438.
> Each **Decided** line below names the option taken. To reverse one, read its ledger
> entry.

## Milestone 4, from #817

This text is a copy of milestone 4 in #817. If the two disagree, #817 is correct.

**Capabilities:**

- The HTTP API translates each request into calls to the fluent API. It does not accept
  Python code to run.
- The service stores a workflow as its Python code, in a project.
- Each save makes a new version, in one straight line of history.
- A modeller sees the list of versions, opens an earlier version, restores it as the
  current version, or saves it as a new workflow.
- One person edits a workflow at a time. If the workflow changed after a modeller opened
  it, the save tells them to reload. Networks do this today.

**Proving workflow:** the workflow of milestone 1, and the workflow with a custom loop test of
milestone 1c, saved through the HTTP API.

**Done when:**

- Each workflow reads back as the same Python code that the fluent API makes.
- A save from an out-of-date copy is refused, and tells the modeller to reload.
- A restored version becomes the current version, and the history keeps every version.

## What has changed since the draft

The draft of this body was written while milestones 1 and 1b were unmerged, and it cites
both as "milestone 1 stack, #1169". Both are merged now, so the design reads the code on
`main` at `685c07c41`. Three facts move the design:

- **The JSON form exists.** Milestone 1b built its read direction, and every sub-issue of
  #1458 is closed. `backend/libs/tz_ps_http/src/tz_ps_http/workflow_forms.py` declares
  `WorkflowForm`, `WorkflowStepNode`, `WorkflowConditionNode`, `WorkflowLoopUntilNode` and
  `WorkflowFinishedWhenNode` (`:42-83`), and `build_workflow_form` writes the markers
  `$var`, `$output`, `$loop_input` (`:264-272`), `$set`, `$add`, `$scale` (`:38`,
  `:256-257`) and `$compare`, `$all`, `$any`, `$not` (`:275-286`). This epic builds the
  **write** direction of that same form, and declares no second set of types.
- **A step no longer takes a tuple.** Milestone 1b replaced tuple arguments with pydantic
  models (#1492), so `check_predicate` takes a `ComponentId` (`steps.py:72-76`, `:114`),
  not the `tuple[str, str]` the draft's decision 2 argued about. The conversion problem is
  real but its shape changed; decision 2 below states it from a run of the code.
- **Milestone 1c is not merged.** #1459 is a stack of eight open pull requests (#1725,
  #1732, #1903, #1738, #1746, #1760, #1761, #1807). The dashed arrow
  `M1c -.->|"sub-issue 6"| M4` in #817 binds sub-issue 6 of this epic. So the references
  `$difference`, `$relative_difference` and `$pass_number` exist nowhere on `main`, and
  this epic builds nothing that needs them. Sub-issue 6 covers every node kind and marker
  that `main` holds. The milestone 1c half of sub-issue 8 is blocked on #1459.

## Goal and scope

A modeller keeps a workflow in a project of the service. Each save makes a new version of
the workflow, in one straight line. The stored form is the Python module that the fluent API
generates (#956, decision 2), kept by the hash of its text (#956, decision 11). The modeller
saves, opens, lists, restores and copies a workflow from a notebook or through the HTTP API.
The HTTP API takes the JSON form of milestone 1b and turns it into calls to the fluent API.

In scope:

- a store for workflows and their versions in each project, on each storage kind;
- the Python calls that save, open, list, restore and copy a stored workflow;
- the write direction of the JSON form: a `WorkflowForm` replayed as builder calls, for
  every node kind and marker that `main` holds;
- the HTTP routes, the published contract and the problem types;
- the refusal of a save from an out-of-date copy, with a detail that says "reload";
- the part that a stored workflow takes in a project rename and a project delete;
- one generated text for one workflow, whatever fluent calls built it (decision 14);
- the proving workflow of milestone 1, saved through the HTTP API.

Out of scope, and the milestone that adds it:

- the read direction of the JSON form: milestone 1b built it, and it is on `main`;
- the markers of milestone 1c (`$difference`, `$relative_difference`, `$pass_number`) in
  the replay, and the proving workflow of milestone 1c: milestone 1c (#1459), which is not
  merged. Sub-issue 6 adds a test that fails when a new marker reaches the form and the
  replay does not know it, so milestone 1c cannot add one in silence;
- the node kinds of the loop over a list (milestone 2), of branches and the collect step
  (milestone 3), and any node kind of the measure step (milestone 6);
- a run of a stored workflow version, and a run that records its workflow version:
  milestone 5. This epic keeps the hash of a version equal to the hash that a run of the
  same code writes, so milestone 5 can record both;
- the list of available steps on the HTTP API, and the graph editor: milestone 8;
- the layout of the nodes in the editor: milestone 8. The JSON form of this epic holds no
  layout;
- the deletion of code objects, and retention by plan: milestone 9, under the rule of #956,
  decision 11 ("a code object stays while a run or a version names its hash");
- the delete of one workflow: no milestone yet. #817 does not ask for it. A project delete
  must still remove the workflows of the project (decision 12). The rename of one workflow
  is part of the save, under decision 8;
- a user identity, and log-in: no milestone yet. Decision 9 says what the author of a
  version is until then.

## Sample code

### Save and open a workflow from a notebook

This sample shows the decisions 3, 4, 5 and 8. The workflow is the proving workflow of
milestone 1, `docs/examples/workflow/raise_the_gas_until_the_solve_is_feasible.ipynb`.

```python
from tz_ps_workflow import LoopBody, LoopInput, Output, ProjectWorkflows, Var, Workflow
from tz_ps_workflow.steps import (
    Add, ComponentId, OnInfeasible, check_predicate, load, save, solve, update_component,
)

wf = (
    Workflow("raise-gas")
    .add_network_variable("base", framework="pypsa")
    .add_variable("step_mw", float, default=20.0)
    .add_variable("max_passes", int, default=10)
    .add_step("load", load, Var("base"))
    .add_step("check-gas", check_predicate,
              has_component=ComponentId(component_type="Generator", name="gas"))
    .add_loop_until("raise-loop", max_passes=Var("max_passes"), body=(
        LoopBody()
        .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
        .add_step("raise", update_component, LoopInput(), "Generator", "gas",
                  p_nom=Add(Var("step_mw")))
    ))
    .add_step("save", save, as_new_version_of=Var("base"))
)

workflows = ProjectWorkflows.get("Demo")
first = workflows.add(wf, title="Raise gas by 20 MW")            # version 1
stored = workflows.open("raise-gas")                             # StoredWorkflow
second = workflows.save(
    stored.workflow.add_variable("note", str, default=""),
    title="Add a note",
    expected_version_id=stored.version.version_id,
)                                                                # version 2

for version in workflows.list_versions("raise-gas"):
    print(version.version_number, version.title, version.author, version.code_hash[:8])
# 1 Raise gas by 20 MW None 3f9a1c0e
# 2 Add a note None 8b27d4aa

earlier = workflows.open("raise-gas", version_id=first.version.version_id)
restored = workflows.restore_version(
    "raise-gas", first.version.version_id, expected_version_id=second.version.version_id
)                                                                # version 3, code of version 1
copy = workflows.copy("raise-gas", to_name="raise-gas-fast", version_id=first.version.version_id)
```

A save from the copy that the modeller opened before version 3 raises
`WorkflowChangedError`:

```python
workflows.save(stored.workflow, title="Late edit", expected_version_id=second.version.version_id)
# WorkflowChangedError: the workflow 'raise-gas' of the project 'Demo' changed after you
# opened version '...'; it is now at version '...'. Reload it, and make the edit again.
```

### The stored code

> Superseded in part by `docs/specs/2026-11-23-workflow-code-storage-design.md`: a
> version's code now lives where the workflow lives, and the warehouse writes it. A run
> still writes its own module to the object store, for the reasons that design gives.

Each version names the hash of one module, and `code_hash` stays that identity on every
backend. The module is the text that a run writes for the same workflow
(`_launch.py:45`, `:48`).

**Where a version's bytes sit changed after this design.** The later design moves them into
the workflow's own directory on the file-backed backends, so a copy of a project directory
carries the code of the workflows in it. A run keeps its own copy in the object store, at
`workflow-code/<hash>.py` (`_stored_code.py`), because a finished run must stay readable
after its workflow is gone. The later design controls each sentence below that puts a
version's code in the object store.

This is the text that `main` generates today, run on 2026-11-13 at `685c07c41`:

```python
# raise_gas.py, generated by tz_ps_workflow
...
def raise_gas(base: NetworkRef, step_mw: float = 20.0, max_passes: int = 10) -> None:
    load_output = load(base, id="load")
    check_gas_output = check_predicate(
        load_output,
        has_component=ComponentId(component_type="Generator", name="gas"),
        id="check-gas",
    )
    ...

def raise_loop_pass(loop_input: Network, step_mw: float) -> Finished[Network] | NextPass[Network]:
    solve_output = solve(loop_input, on_infeasible=OnInfeasible.CONTINUE, id="solve")
    if solve_output.is_feasible:
        return Finished(solve_output.network)
    raise_output = update_component(loop_input, "Generator", "gas", p_nom=Add(step_mw), id="raise")
    return NextPass(raise_output)
```

The `raise` step writes `"Generator"` and `"gas"` by position, because the notebook passed
them that way. Decision 14 makes the generator write
`update_component(loop_input, component_type="Generator", name="gas", p_nom=Add(step_mw), id="raise")`
instead, which is the one form that the JSON document of that step already has.

The copy `raise-gas-fast` holds the same workflow under its new name, so its header is
`# raise_gas_fast.py`, its entry function is `raise_gas_fast`, and its hash is different
(decision 8).

### The same workflow through the HTTP API

The body below is the JSON form that `build_workflow_form` answers on `main` for the
workflow above, run on 2026-11-13. It is not invented: it is what milestone 1b writes, and
what this epic's save must read.

```http
POST /api/projects/Demo/workflows
Content-Type: application/json

{
  "title": "Raise gas by 20 MW",
  "workflow": {
    "name": "raise-gas",
    "variables": [
      {"name": "base", "type": "NetworkRef"},
      {"name": "step_mw", "type": "float", "default": 20.0},
      {"name": "max_passes", "type": "int", "default": 10}
    ],
    "steps": [
      {"kind": "step", "id": "load", "step": "workflow.load", "input": {"$var": "base"}},
      {"kind": "step", "id": "check-gas", "step": "workflow.check",
       "keywords": {"has_component": {"component_type": "Generator", "name": "gas"}}},
      {"kind": "loop_until", "id": "raise-loop",
       "max_passes": {"$var": "max_passes"}, "on_limit": "stop",
       "body": [
         {"kind": "step", "id": "solve", "step": "workflow.solve",
          "keywords": {"on_infeasible": "continue"}},
         {"kind": "finished_when",
          "condition": {"$output": "solve", "attributes": ["is_feasible"]},
          "value": {"$output": "solve", "attributes": ["network"]}},
         {"kind": "step", "id": "raise", "step": "workflow.change",
          "input": {"$loop_input": {}},
          "keywords": {"component_type": "Generator", "name": "gas",
                       "p_nom": {"$add": {"$var": "step_mw"}}}}
       ]},
      {"kind": "step", "id": "save", "step": "workflow.save",
       "keywords": {"as_new_version_of": {"$var": "base"}}}
    ]
  }
}

HTTP/1.1 201 Created
ETag: "a41f0c2"

{
  "project": "Demo", "name": "raise-gas",
  "version": {
    "version_id": "a41f0c2", "version_number": 1,
    "title": "Raise gas by 20 MW", "description": "", "author": null,
    "code_hash": "3f9a1c0e...", "created_at": "2026-11-13T09:00:00Z",
    "parent_version_id": null, "restored_from": null, "copied_from": null
  },
  "version_count": 1,
  "code": "# raise_gas.py, generated by tz_ps_workflow\n...",
  "workflow": {"name": "raise-gas", "variables": [...], "steps": [...]},
  "unreadable_reason": null
}
```

The version facts are nested under `version`, and not at the top of the body as a draft of
this sample had them: one `StoredWorkflowVersion` then describes a version everywhere, in
this body, in each item of the version listing and in each item of the workflow listing.
`version_count` is the length of the history.

The object `{"component_type": "Generator", "name": "gas"}` becomes
`ComponentId(component_type="Generator", name="gas")`, and the string `"continue"` becomes
`OnInfeasible.CONTINUE`, because that is what each parameter is annotated with
(decision 2). The variable type `"NetworkRef"` becomes the class `NetworkRef`
(decision 15).

```http
PUT /api/projects/Demo/workflows/raise-gas
If-Match: "a41f0c2"
Content-Type: application/json

{"title": "Add a note", "workflow": {...}}

HTTP/1.1 200 OK
ETag: "77e0b19"
```

```http
GET  /api/projects/Demo/workflows
GET  /api/projects/Demo/workflows/raise-gas
GET  /api/projects/Demo/workflows/raise-gas?version=a41f0c2
GET  /api/projects/Demo/workflows/raise-gas/versions
POST /api/projects/Demo/workflows/raise-gas/versions/a41f0c2:restore   (If-Match: "77e0b19")
POST /api/projects/Demo/workflows/raise-gas:copy   {"name": "raise-gas-fast", "version_id": "a41f0c2"}
```

`GET /api/projects/Demo/workflows` is the listing the frontend already has, and it answers
every workflow of the project: the stored ones and the ones a run names.

```http
GET /api/projects/Demo/workflows

HTTP/1.1 200 OK

{"items": [
  {"name": "raise-gas", "version": {"version_id": "77e0b19", ...},
   "latest_run": {"id": "...", "status": "succeeded", ...}},
  {"name": "price-check", "version": {"version_id": "b31e7a4", ...}, "latest_run": null},
  {"name": "from-a-notebook", "version": null, "latest_run": {"id": "...", ...}}
]}
```

`version` is null for a workflow the server stores nothing of, which a run started from
Python names; `latest_run` is null for a stored workflow no run has started. `latest_run`
was required before this milestone, so a stored workflow that had never run could not
appear in it, and no client could find such a workflow over HTTP.

A copy that names a `version_id` carries no `If-Match`, as the sample above shows. One that
names no version takes the current version, so it carries the header and answers 428
without it: decision 5 asks for the header on "a copy that names the current version".

A save from an out-of-date copy:

```http
PUT /api/projects/Demo/workflows/raise-gas
If-Match: "a41f0c2"

HTTP/1.1 412 Precondition Failed
Content-Type: application/problem+json

{
  "type": "/problems/precondition-failed",
  "title": "Workflow changed since the version the If-Match names",
  "status": 412,
  "detail": "the workflow 'raise-gas' changed after you opened version 'a41f0c2'; it is now at version '5c3d9e1'. Reload it, and make the edit again.",
  "instance": "urn:uuid:..."
}
```

A save with no `If-Match` answers 428 `precondition-required` (decision 5).

A save whose document names another workflow moves the workflow and writes the new version
in **one** warehouse call, `save(..., moved_from=<the old name>)`. A move and then a
separate save cannot keep "a refused write writes nothing": another writer between the two
makes the save answer 412 with the move already committed, and the editor is then told that
nothing was written while the workflow sits under the new name without the edit. The file
adapters do both under the record locks of both names, and PostgreSQL does both in one
transaction, with the move and the new current version in one guarded UPDATE.

A copy of a version whose stored code no longer reads back answers 409
`workflow-unreadable`. A read of that version answers the code with `unreadable_reason`
(decision 11), which a copy cannot do: it writes the source's code with its own name in it,
so it has to read the code back first.

## Why this is not trivial

Each claim below was read on `main` at `685c07c41`. The three marked **(run)** come from
running the code, not from reading it.

- **The builder is strict, and JSON loses types.** `validate_value_type` checks in strict
  mode and refuses a value that does not come through unchanged
  (`_values.py:91-100`, `:19`). **(run)** On 2026-11-13 a probe of the built-in steps'
  annotations gave: `"continue"` is refused for `OnInfeasible`;
  `{"component_type": "Generator", "name": "gas"}` is refused for `ComponentId`;
  `{"project": "Demo", "name": "n"}` is refused for `NetworkRef | None`; and
  `["a", "b"]` is refused for `tuple[str, str]`. So a save must give each value its Python
  type back before the builder sees it.
- **One conversion is not refused, and that is worse.** **(run)** The same probe accepted
  the integer `20` for a `float` parameter: pydantic's strict mode lets an `int` stand for
  a `float`, and `20 != 20.0` is False, so the equality check at `_values.py:99` passes
  it too. The builder then holds an `int`, and the generator writes `step_mw=20`, not
  `step_mw=20.0`. A read and a save of an unchanged workflow would then make a version with
  a new hash and no change of meaning. Decision 2 turns the number by the annotation for
  that reason.
- **A dict is a plain value.** A step argument may be a dict of plain values
  (`_values.py:74-86`, `:118-124`), so a reference needs a JSON marker that no plain dict
  holds. Milestone 1b chose the `$` markers (`workflow_forms.py:264-272`).
- **The form names a variable's type by its bare name.** `_build_variable` writes
  `variable.value_type.__name__` (`workflow_forms.py:238-246`), so `"NetworkRef"`,
  `"float"` and the name of a step module's enum. A variable holds a `NetworkRef`, a
  `bool`, an `int`, a `float`, a `str` or such an enum (`_types.py:20-26`). The replay
  must map a name back to a class, and the draft of this body did not cover it:
  decision 15 does.
- **The code holds the workflow name two times.** The header holds the file name, and the
  entry function has the workflow's name (`_generator.py:55-60`, `:82-85`). A run writes
  the module as `<python name>.py` (`_launch.py:45`) under the SHA-256 of its text
  (`_stored_code.py:14-16`, `:22`). So a copy under a new name has different code and a
  different hash.
- **A generated call keeps the form of the fluent call.** `_build_bare_call_code` writes
  `step.arguments` by position and `step.keywords` by keyword, in the order the caller
  gave (`_generator.py:140-148`). The JSON form binds each call to the signature instead
  (`workflow_forms.py:196-224`, through `bind_arguments`, `_arguments.py:61-69`). So the
  same workflow has one JSON document and more than one Python text. Recovery compares the
  stored text with the generated text byte for byte (`_module_parser.py:45-49`), so the
  form must be fixed before any server stores code. Decision 14.
- **The parser imports the step modules.** `parse_module_text` builds the graph again and
  imports each module an entry point announces (`_module_parser.py:47`, and
  `backend/CLAUDE.md`, "The parser imports only the modules that a `tz_ps_workflow.steps`
  entry point announces"). A server without a step package installed cannot read a stored
  workflow back into a graph. Decision 11.
- **`If-Match` is optional for a network today.** A write with no `If-Match` writes over
  the current version; `IfMatch` defaults to None on every network write
  (`routes.py:313`, `:608`, `:670`). A stale `If-Match` answers 412
  `precondition-failed` (`app.py:622-624`), and a lost race with no `If-Match` answers 409
  `version-conflict` (`app.py:488`, `:492`).
- **No backend text says "reload".** `PreconditionFailedError` gives two version ids and
  nothing else (`errors.py:46-50`), and its title names a network
  (`app.py:622-624`). Only the frontend writes "Reload"
  (`frontend/src/features/networks/network-page.tsx:129-138`). Milestone 4 has no
  frontend, so the problem detail must say it.
- **The history of a network is a tree, not a line.** A save can name an older parent, and
  git keeps each branch. `NON_VERSIONED` keeps no history at all. #817 asks for a straight
  line of workflow versions, on every kind, so a workflow's history is not a network's.
- **A restore of a network writes a new version** and records `restored_from`
  (`project.py:275-310`); a copy records `copied_from` (`project.py:380-405`).
- **A project rename and a project delete hold the project lock.** `ProjectWarehouse.delete`
  raises `ProjectHasNetworksError` without `cascade`, and with `cascade` deletes every
  network "holding the project lock throughout" (`warehouse.py:386-398`). A store outside
  the warehouse is outside that lock. Decisions 3 and 12.
- **The object store has no create-only write.** "A write to a key that already holds an
  object replaces it" (`object_store.py:34`). A history kept only in a bucket cannot catch
  a stale save with the port as it is.
- **There is no user identity.** `VersionInfo` holds no author
  (`version.py:66-70`), and the app adds no authentication. Decision 9.
- **`GET /capabilities` has two capabilities,** `network_history` and `run_measures`
  (`capabilities.py:22-27`). A new `CapabilityReason` is a contract change
  (`capabilities.py:7-12`). Decision 13.
- **A contract change regenerates the frontend client.** Orval generates
  `frontend/src/sdk/generated` from `contracts/openapi/core-api.yaml`, and CI fails when
  the committed client differs.

## Decisions

Claude answered every decision on the owner's instruction. Each **Decided** line names the
option taken and its ledger entry in `.context/super-epic-817/epic-1438-ledger.md` (outside the repository).

### 1. #1996 — What a save on the HTTP API carries — **Decided**

#817 says that the HTTP API translates each request into calls to the fluent API, and does
not accept Python code to run.

- **Option A: the whole workflow, as the `WorkflowForm` of milestone 1b.** The server
  replays the document as builder calls on a new `Workflow`, generates the module and
  stores it. A save takes the form that a read answers, so a client reads one document,
  changes it and sends it back. Each save sends the whole workflow, which is small.
- **Option B: one request for each builder call.** The builder has no call that removes or
  changes a step, so an edit needs new builder calls. Each request makes a version, so one
  edit can make ten versions, and each request can meet a stale copy.
- **Option C: a batch of edit operations on the stored graph,** as `components:batch` does
  for a network. This also needs remove and move calls in the fluent API, and an operation
  names a place in a tree that another save can move.
- **Option D: the generated Python text, parsed and never run.** The strict parser accepts
  only generated code (`_module_parser.py:45-49`). But the parser imports announced step
  modules, and this reads the rule of #817 narrowly.

**Decided: A**, by Claude (ledger D1). B would have been right if an edit were usually one
step and a client could not hold the whole document; it is not, and a browser holds it. C
would have been right if the fluent API already had remove and move calls. D would have
been right if #817's rule were about running code rather than about sending it.

### 2. #1997 — How a save converts a JSON value back into a value of the builder — **Decided**

The builder is strict (`_values.py:91-100`), so the save must give each value its Python
type back. The run recorded under "Why this is not trivial" shows which conversions are
refused and which are silently wrong.

- **Option A: convert by the annotation, and refuse an ambiguous value.** An object becomes
  the annotated pydantic model, a string becomes an enum member by its value, an array
  becomes a tuple where the annotation is a tuple, and a whole number becomes a `float`
  where the annotation is `float`. `@step` refuses a parameter with no annotation (#956,
  decision 21), so each parameter has one. A plain dict with a key that starts with `$` is
  refused. A member of a union that holds the value as it stands wins, so `int | float`
  keeps `20` as an integer, and an annotation under which two members would each *convert*
  the value is refused with a message that names the parameter. A client in JavaScript
  still writes `20.0` as `20`, so a save of an unchanged workflow whose parameter takes
  either type changes its code; a parameter annotated `float` alone does not, because the
  value is converted (owner, 2026-11-29).
- **Option B: convert by the annotation, and take the first member of a union that accepts
  the value.** No save is refused, but the type then depends on the order of the union, and
  a read and a save of an unchanged workflow can change `20.0` to `20`.
- **Option C: let the JSON type decide where the annotation allows two.** A client in
  JavaScript writes `20.0` as `20`, so a read and a save of an unchanged workflow can
  change its code and its hash.

**Decided: A**, by Claude (ledger D2). B and C both let a save change the stored text with
no change of meaning, which breaks the "Done when" line "each workflow reads back as the
same Python code that the fluent API makes". A refusal names the fault instead.

### 3. #1998 — Where the versions of a workflow live — **Decided**

This answers open question 6 of #817. This decision is about the version records: the
title, the author, the time, the hash and the current version. It put the code in the object
store under its hash (#956, decision 11), which
`docs/specs/2026-11-23-workflow-code-storage-design.md` later changed for the file-backed
backends.

- **Option A: a `WorkflowWarehouse` port in `tz_ps_datawarehouse`, with one adapter for
  each storage kind,** beside `NetworkWarehouse` and `ProjectWarehouse` in `Warehouse`.
  On `GIT`, each version is a commit on a ref of its own, so local work keeps its versions
  in git. On `POSTGRESQL`, a `workflow` table holds the current version and a
  `workflow_version` table holds each version, with the guard in one statement. On
  `NON_VERSIONED`, one JSON document holds every version record, because the records are
  small; this is the one place where `NON_VERSIONED` keeps history, and the port's
  docstring says so. A project rename and a project delete reach the workflows under the
  same project lock as the networks (`warehouse.py:386-398`). This is three adapters, their
  async forms and a contract suite.
- **Option B: tables in the store that holds workflow runs,** `jobs.sqlite` or PostgreSQL.
  One adapter for each database, and a straight line on every kind. But a project rename or
  delete on `GIT` then changes git and SQLite in two steps, and a stop between the two
  leaves workflows under the old project name.
- **Option C: version objects in the object store only.** A stale save is refused only with
  a create-only write, which the port does not have (`object_store.py:34`), and a project
  rename must copy each object, for which the port has no call.

**Decided: A**, by Claude (ledger D3). B would have been right if a workflow were
bookkeeping rather than project content; #817 puts a workflow *in a project*, and a project
rename must move it atomically. B is also the cheaper build, and the owner's standing rule
is to weigh quality and maintainability over development cost. C is refused on the port as
it is.

### 4. #1999 — Where the Python calls for a stored workflow live — **Decided**

The principle of #817 is "fluent API first". `Project` is in `tz_ps_composer`, below
`tz_ps_workflow`, so `Project` cannot return a `Workflow`.

- **Option A: a `ProjectWorkflows` class in `tz_ps_workflow`.** `ProjectWorkflows.get(project)`
  gives `add`, `save`, `open`, `get_record`, `read_code`, `list`, `list_versions`,
  `restore_version`, `rename` and `copy`. `open` answers a `StoredWorkflow` holding a
  `Workflow` and a `WorkflowVersionInfo`, under the name the record is stored under, so a
  save of that builder names the workflow it was read from. `get_record` answers the
  version facts alone, which read whether or not the code still parses. `rename` moves one
  workflow within its project, as the warehouse call of that name does. The read is `open`, not `get`, because `ProjectWorkflows.get`
  already names the project's workflows, as `Project.get` and `Project.get_network` are
  named apart. `restore_version` answers the `WorkflowRecord` alone and never parses the
  code: its write has already happened, so a step package that has gone since would
  otherwise raise for a version that is stored. A notebook and an HTTP route call the same
  methods. It reaches the warehouse through the composition root, as `run_workflow` does
  (`_launch.py:10-16`).
- **Option B: text methods on `Project`,** with `Workflow.build_code()` and
  `Workflow.parse_code()` in `tz_ps_workflow`, joined by the route. A notebook then calls
  two objects for one save, and the check that the text is generated code sits in the
  route.
- **Option C: no Python calls; the route calls the warehouse.** A notebook cannot then
  reach a stored workflow, and the HTTP API is not a translation of the fluent API.

**Decided: A**, by Claude (ledger D4). B would have been right if `tz_ps_workflow` could not
reach the composition root; `_launch.py` shows that it does. C contradicts #817.

### 5. #2000 — How a save detects a stale copy — **Decided**

- **Option A: as networks do.** `If-Match` is optional (`routes.py:313`); without it a save
  writes over the current version. A client that forgets the header loses another person's
  edit with no message.
- **Option B: `If-Match` is required on each write to a workflow that exists.** A save, a
  restore and a copy that names the current version all take it. A write with no `If-Match`
  answers 428 `precondition-required`. In Python, `expected_version_id` is a required
  argument of `save` and `restore_version`. The guard stays the warehouse's.
- **Option C: an edit lease.** `POST …:edit` gives one person the workflow for a time. This
  needs a time limit, a release and a store of leases, which is more than "networks do this
  today".

**Decided: B**, by Claude (ledger D5). #817 says "one person edits a workflow at a time",
which A cannot keep: A loses an edit in silence. C is a new mechanism for a milestone that
says networks already do this. B keeps the network guard and closes the hole.

### 6. #2001 — The problem types of a stale save and of a missing workflow — **Decided**

- **Option A: the same slugs as networks, with workflow titles.** A new
  `WorkflowChangedError` maps to 412 `precondition-failed`, titled "Workflow changed since
  the version the If-Match names". `version-not-found` is used again. New slugs only for
  new facts: `workflow-not-found`, `workflow-exists`, `precondition-required` and
  `invalid-workflow`. The `detail` ends "Reload it, and make the edit again."
- **Option B: own slugs for workflows,** such as `workflow-changed`. A client must then
  learn a second slug for the same fact.

**Decided: A**, by Claude (ledger D6). One fact has one slug; the title says which resource
changed. B would have been right if a client had to act differently on the two.

### 7. #2002 — How a refused workflow is reported — **Decided**

The builder raises one typed error for each rule, about 25 of them.

- **Option A: one 422 `invalid-workflow`, with one `LocatedError` for each refusal.** The
  `location` is the path in the JSON form, such as
  `body.workflow.steps.2.body.0.keywords.on_infeasible`. The translation stops at the first
  refusal of the builder, because each builder call checks the whole graph. The location is
  the node whose builder call raised, and a conversion of one argument names that argument.
  A branch is checked when its condition attaches it, because the variables a branch step
  reads belong to the workflow, so a refusal inside a branch names the condition and not
  the step inside it (owner, 2026-11-29).
- **Option B: one slug for each builder error.** About 25 new slugs, each a contract
  change, for one fact: the document is not a valid workflow.

**Decided: A**, by Claude (ledger D7). B would have been right if a client could act on each
kind; it cannot, and the location plus the message already tell a person where to look.

### 8. #2003 — The name of a stored workflow and the name in its code — **Decided**

The code holds the workflow's name twice (`_generator.py:56`, `:85`). A workflow name
matches `[a-z][a-z0-9]*(-[a-z0-9]+)*` (`_names.py:15`, `:19-22`), which is narrower than a
network name.

- **Option A: one name.** The stored name is the name in `Workflow(name)` and in the form's
  `name` field. The route takes it from the path or the create body. A copy rebuilds the
  graph under the new name and stores new code with a new hash. The copy's first version
  records `copied_from`.
- **Option B: two names.** The stored name is any network-style name and the code keeps its
  own. A copy then stores the same hash, but a notebook that opens the copy sees the old
  name, and a run of the copy writes code under the old name.

**Decided: A**, by Claude (ledger D8). B would have been right if a stored workflow had to
take a name the Python grammar cannot hold; nothing in #817 asks for that.

**A save whose document names another workflow renames the workflow** (owner, 2026-11-18).
The first form of A refused such a save, which left no path through the API that renames a
stored workflow. The save now moves the workflow instead:

- the move takes the workflow's whole version history to the new name, and writes no
  version of its own. The new version the save writes sits on top of that history;
- a move to a name the project already stores is refused with 409 `workflow-exists`;
- `If-Match` keeps its meaning. It names the version the editor read, under the old name.
  The move keeps every version id, so the save that follows names that same version;
- `WorkflowWarehouse.rename` is the port's call for the move, named from the verb table.
  The code of the versions the move took still holds the old name, and the save's new
  version is the first to hold the new one.

### 9. #2004 — The author of a version — **Decided**

The service has no user identity (`version.py:66-70`).

- **Option A: no author until the service has log-in.** The field `author` exists and is
  `None` for each save. Log-in fills it later with no contract change.
- **Option B: a free text `author` in the save body.** Any client can write any name, so
  the field is a note, not a fact.
- **Option C: the git identity of the machine.** In the service that is one bot for every
  save, and `POSTGRESQL` has no git.

**Decided: A**, by Claude (ledger D9). B would have been right if the field were labelled as
a note the client owns; #956 decision 11 asks for the author of a version, which is a fact.

### 10. What a restore writes — **Decided**

- **Option A: a new version that names the old hash,** on top of the current version, with
  `restored_from`, as a network restore does (`project.py:275-310`). The line stays
  straight and the history keeps every version. A restore of the current version writes
  nothing.
- **Option B: move the current version back to the old one.** The versions after it stay in
  the list, but the current version is then not the last, so the next save makes a branch.

**Decided: A**, by Claude (ledger D10). B breaks the "Done when" line "the history keeps
every version... in one straight line".

### 11. What a read answers when the stored code no longer reads back — **Decided**

A step package can be removed, or a step's parameter can change, and the parser then
refuses the stored code.

- **Option A: answer the code, and leave out the JSON form with a reason.** The body has
  `workflow: null` and `unreadable_reason`, the message of the parser's error. A save from
  that read is still possible once the package is installed. In Python, `open` raises the
  parser's error, and `read_code` and `get_record` answer the text and the version facts.
- **Option B: refuse the read with 409 `workflow-unreadable`.** The modeller cannot then
  see the code of their own workflow until the package is back.

**Decided: A**, by Claude (ledger D11). The code is the source of truth and it stays
readable. This matches what milestone 1b already does for the graph of a run
(`WorkflowRunUnreadableError`, `errors.py:84-86`).

### 12. How a project with workflows is renamed and deleted — **Decided**

- **Option A: a workflow counts as content of the project.** A rename moves its workflows.
  A delete without cascade refuses a project with workflows, with a new 409
  `project-has-workflows`. A cascade deletes them, and the code objects stay (#956,
  decision 11). A file-backed backend deletes the code in the workflow directory with its
  document, and the directory and its lock file stay, which
  `docs/specs/2026-11-23-workflow-code-storage-design.md` settles.
- **Option B: the same slug, `project-has-networks`, for both.** The slug then says the
  wrong thing for a project with only workflows, and a slug must not change later.

**Decided: A**, by Claude (ledger D12). Each slug must say what the client has to remove.

### 13. What `GET /capabilities` says about stored workflows — **Decided**

- **Option A: no new capability.** `tz_ps_http` already depends on `tz_ps_workflow` at
  runtime (`workflow_forms.py:9-35`), so every server has the builder, and with decision 3A
  every storage kind keeps workflow history. So nothing about stored workflows can be
  unavailable.
- **Option B: a capability `workflow_history`, always available.** A capability that is
  never false adds a contract field with no use.
- **Option C: let milestone 1b's `workflow_runs` cover stored workflows too.** A server with
  no workflow engine can still store and read workflows, so the capability would hide pages
  that work.

**Decided: A**, by Claude (ledger D13). A capability earns its place when a server can lack
what it names. If decision 3 is ever reversed to an option where a kind keeps no history,
this decision must be reversed with it.

### 14. The form of each generated call — **Decided**

This refines decision 20 of #956. Today the generator keeps the form of the fluent call
(`_generator.py:140-148`), while the JSON form binds each call to the signature
(`workflow_forms.py:196-224`). Milestone 4 stores code and milestone 5 runs it, and
recovery compares byte for byte (`_module_parser.py:45-49`), so the form must be fixed
before the first version is stored.

- **Option A: the generator writes one form.** It binds each call to the step's signature:
  the input parameter and every positional-only parameter by position when the call gives
  them, the members of a `*` parameter by position after it with every parameter before it
  by position, every other named parameter by keyword in the order of the signature, the
  entries of a `**` parameter by keyword sorted by name, then `id=`. A notebook, the JSON
  form and a module read back with `load_module` then give one text for one workflow. A
  workflow a modeller opens and saves with no change keeps its hash. The proving notebook of
  milestone 1 prints the new text.
- **Option B: the HTTP translation uses one fixed form, and the generator stays as it is.**
  A workflow built in a notebook in another form changes its text at its first save through
  the HTTP API, with no change of meaning, and that save makes a version with a new hash.
- **Option C: the JSON form keeps, for each argument, the form in which it was passed.**
  This changes milestone 1b's form, which is merged, and it lets two equal workflows have
  two hashes.

**Decided: A**, by Claude (ledger D14). B leaves a false change in the history, which the
"Done when" line forbids. C re-opens a merged decision of milestone 1b and keeps the fault.
A must merge before any server stores code, so it is sub-issue 1.

A workflow run already stores code, so A alone would make every run stored before it
unreadable: `read_run_graph` generates the module again and compares it, and `GET
/workflow-runs/{id}/graph` and `/nodes` would answer 409 `workflow-run-unreadable` for the
life of the run. The read path of a stored run therefore takes a shim, as it does for the
package rename: `parse_stored_text` tries the one form, and then the form the generator
wrote before this decision, so a run stored then still reads back and recovers. Nothing
writes that form, and `Workflow.load_module` does not take the shim: a module on the disk is
the person's to write again.

### 15. How the replay resolves a variable's type name — **Decided**

The form writes `variable.value_type.__name__` (`workflow_forms.py:238-246`). A variable
holds a `NetworkRef`, a `bool`, an `int`, a `float`, a `str`, or an enum that a step module
defines (`_types.py:20-26`). The draft of this body did not cover the way back.

- **Option A: a fixed map for the five built-in types, and the step registry for an enum.**
  The replay builds the enum half from every enum that a registered step's own module
  defines, which is what the fluent API takes as a variable's type
  (`_step_definition.is_step_enum`); a step's signature need not name it. The modules come
  from the same registry the form's own `_build_step_catalog` reads
  (`workflow_forms.py:127-129`). The five built-in names win over an enum of the same
  name, so a step module cannot take the name of a built-in type. An
  unknown name is refused as part of decision 7's 422, at
  `body.workflow.variables.<i>.type`. A server without the step package that defines an
  enum cannot replay a workflow that uses it, which is the same limit as decision 11.
- **Option B: import the type by a dotted path, and change the form to write one.** This
  changes a merged form of milestone 1b, and a dotted path lets a document name any class
  on the server, which is the rule of #817 that the HTTP API must not accept code to run.
- **Option C: allow the five built-in types only.** A workflow with an enum variable could
  then be read but never saved, so a read-change-save round trip would lose it.

**Decided: A**, by Claude (ledger D15). B is refused by #817's rule. C would have been right
if no step module declared an enum a variable can hold; `OnInfeasible` is one
(`steps.py:67-69`).

## Changes by package

- `backend/libs/tz_ps_models`: `WorkflowKey`, `WorkflowRecord` and `WorkflowVersionInfo`
  (the version id, the number, the title, the description, the author, the time, the
  parent, the code hash, `restored_from` and `copied_from`).
- `backend/libs/tz_ps_datawarehouse`: the `WorkflowWarehouse` port and its async form;
  the adapters for `NON_VERSIONED`, `GIT` and `POSTGRESQL`; `Warehouse.workflows` and
  `AsyncWarehouse.workflows`; the next PostgreSQL revision, which adds the `workflow` and
  `workflow_version` tables; `WorkflowNotFoundError`, `WorkflowAlreadyExistsError`,
  `WorkflowChangedError` and `ProjectHasWorkflowsError`; the project rename and delete of
  each adapter reach the workflows; the contract suite, run directly and through both
  wrappers.
- `backend/libs/tz_ps_workflow`: the generator binds each call to the signature
  (decision 14); `ProjectWorkflows` and `StoredWorkflow`; the stored code through
  `write_module_text`.
- `backend/libs/tz_ps_http`: the replay of a `WorkflowForm` as builder calls, beside
  `workflow_forms.py` which writes it; the workflow routes in a routes module of their
  own; the schemas; the problem types.
- `contracts/openapi/core-api.yaml`: the workflow paths and schemas, the `If-Match` a
  workflow write requires, and the new slugs.
- `frontend/src/sdk/generated`: the client that `make api` generates again. No page
  changes.
- `backend/tests/contract` and `backend/tests/features`: the workflow HTTP checks and
  scenarios.
- `docs/examples/workflow`: the proving notebook.
- `docs/specs/2026-11-13-workflow-versions-design.md`: this design, committed by
  sub-issue 1.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Two sets of fluent calls that differ only in positional and keyword form generate one text | `tz_ps_workflow` generator tests |
| Each proving workflow still generates, parses and generates the same file again | `tz_ps_workflow` round-trip tests, and the notebook |
| Each save makes a new version in one straight line, on every storage kind | warehouse contract suite on `NON_VERSIONED`, `GIT` and `POSTGRESQL`, direct and through the async wrappers |
| A save that names a stale version writes nothing | the same suite, with two writers |
| A restore writes a new version that names the old hash and `restored_from` | the same suite |
| A copy is a new workflow that records `copied_from` | the same suite |
| A rename takes a workflow's whole history to the new name and writes no version | the same suite |
| A rename onto a name the project holds, or from a stale version, moves nothing | the same suite |
| A project rename moves its workflows, and a delete without cascade refuses them | the same suite, and an HTTP check for 409 `project-has-workflows` |
| A stored workflow reads back as a `Workflow` that generates the same text | `ProjectWorkflows` tests |
| The hash of a version equals the hash a run of the same workflow writes | `ProjectWorkflows` tests, against `build_module_text` and `write_module_text` |
| The JSON form of each proving workflow replays into the same graph | property test: build the form with `build_workflow_form`, replay it, build the form again, compare |
| A marker or node kind the form writes and the replay does not know fails loudly | a test over every `kind` and every `$` marker `workflow_forms.py` can write |
| A JSON object, an enum value and a whole number reach the builder as the annotation asks | replay tests over the built-in steps |
| A refused JSON form answers 422 `invalid-workflow` at the path of the fault | `tests/contract` |
| A save with a stale `If-Match` answers 412, and its detail holds "Reload" | `tests/contract` |
| A save with no `If-Match` answers 428, and adds no version | `tests/contract` |
| A read of code that no longer parses answers the code and `unreadable_reason` | `tests/contract`, with a step package removed from the registry |
| A save of the document a read answered, with no change, keeps the hash | `tests/features` scenario |
| The routes and the contract agree | `tests/features/api_contract_conformance.feature` |
| The committed client matches the contract | the frontend CI drift check |
| The proving workflow of milestone 1 saves, reloads, restores and runs | the notebook, run in CI by `backend/tests/test_examples_notebooks.py` |

## Sub-issues

The order differs from the draft of this body. The generator's one form (decision 14) is
first, because it must merge before any server stores code, and because it is small and
self-contained, so rung 1 shows the pattern without a large warehouse change in the way.
The spec travels with it, under the epic rule that no sub-issue is for the spec alone.

### 1. #1996 — The generator writes one form for each call, with the spec

- **Goal:** one code text for one workflow, whatever form its fluent calls used
  (decision 14).
- **Scope:** `_generator.py` binds each call to the step's signature, through the same
  `bind_arguments` the JSON form uses; the parser's round trip and the generator tests
  follow; the proving notebook of milestone 1 prints the new text. This design is
  committed as `docs/specs/2026-11-13-workflow-versions-design.md`. Nothing is stored yet.
- **Acceptance criteria:**
  - Two sets of fluent calls that differ only in positional and keyword form generate the
    same text.
  - The entries of a `**` parameter are written in name order, so the order of a client's
    JSON object does not reach the text.
  - Each proving workflow generates, parses and generates the same file again.
  - `parse_generated_text` still accepts the text the generator writes.
- **Depends on:** none
- **Size:** M

### 2. #1997 — Store workflow versions in the warehouse

- **Goal:** a `WorkflowWarehouse` port that keeps a straight line of versions for each
  workflow, with the adapters for `NON_VERSIONED` and `GIT`.
- **Scope:** the models in `tz_ps_models`; the port, its async form and its errors; the
  two file adapters; `Warehouse.workflows`; the contract suite, direct and through both
  wrappers. Not PostgreSQL, not the project rename and delete.
- **Acceptance criteria:**
  - Each save makes a new version on top of the current version.
  - A save that names a stale version raises `WorkflowChangedError` and writes nothing.
  - A restore writes a new version that names the old hash and `restored_from`.
  - A copy records `copied_from`.
  - Both adapters keep every version, `NON_VERSIONED` included.
- **Depends on:** none
- **Size:** L. Split into two stacked pull requests if the port and the two adapters pass
  about 800 lines of non-test code.

### 3. #1998 — Store workflow versions in PostgreSQL

- **Goal:** the `POSTGRESQL` adapter of the port.
- **Scope:** the `workflow` and `workflow_version` tables, the next PostgreSQL revision
  and the adapter, with the guard in one statement. The contract suite runs on it.
- **Acceptance criteria:**
  - The contract suite of sub-issue 2 passes on `POSTGRESQL`.
  - A save that names a stale version changes no row.
- **Depends on:** #1997
- **Size:** M

### 4. #1999 — Rename and delete a project with its workflows

- **Goal:** a project rename and a project delete include the workflows of the project.
- **Scope:** each adapter of `ProjectWarehouse`; `ProjectHasWorkflowsError`;
  `WorkflowWarehouse.rename`, which moves one workflow within its project, in each adapter
  and both wrappers.
- **Acceptance criteria:**
  - A rename moves each workflow and keeps every version id.
  - A delete without cascade raises `ProjectHasWorkflowsError`.
  - A cascade deletes the workflows, the code in each workflow directory included, and
    leaves the code objects of the runs.
  - A workflow rename takes the whole history to the new name and writes no version.
  - A workflow rename onto a name the project holds raises `WorkflowAlreadyExistsError`.
- **Depends on:** #1997, #1998
- **Size:** M

### 5. #2000 — Save, open, list, restore and copy a workflow from Python

- **Goal:** `ProjectWorkflows` and `StoredWorkflow` in `tz_ps_workflow`.
- **Scope:** the calls of the notebook sample; the stored code through the warehouse, with
  the text that a run writes. Not the JSON form.
- **Acceptance criteria:**
  - A stored workflow reads back as a `Workflow` that generates the same text.
  - The hash of a version equals the hash a run of the same workflow writes.
  - A copy has the new name in its code and its own hash.
  - `open` of code that no longer parses raises the parser's error, and `read_code`
    answers the text.
- **Depends on:** #1996, #1997
- **Size:** M

### 6. #2001 — Replay the JSON form of a workflow as builder calls

- **Goal:** the write direction of the `WorkflowForm` that milestone 1b writes.
- **Scope:** every node kind and marker that `main` holds, and the conversion by
  annotation (decision 2) and by type name (decision 15). Not the read direction, which is
  merged. Not the markers of milestone 1c, which exist in no merged branch.
- **Acceptance criteria:**
  - The form of each workflow in the test set replays into a graph whose form is equal.
  - A marker or a node kind that the form can write and the replay does not know fails a
    test by name, so milestone 1c cannot add one in silence.
  - A refusal of the builder names the path in the JSON form.
- **Depends on:** #1996
- **Size:** M

### 7. #2002 — The workflow routes of the HTTP API

- **Goal:** the routes of the HTTP sample, in the contract and in `tz_ps_http`.
- **Scope:** create, save, read, read a version, list, list versions, restore, copy;
  `If-Match` required; the problem types; the regenerated frontend client.
- **Acceptance criteria:**
  - A save with a stale `If-Match` answers 412 with "Reload" in its detail.
  - A save with no `If-Match` answers 428.
  - A save whose document names another workflow renames the workflow, and a rename onto a
    name the project holds answers 409 `workflow-exists`.
  - A read of unreadable code answers the code and `unreadable_reason`.
  - A delete of a project with workflows answers 409 `project-has-workflows`.
  - A copy of the current version with no `If-Match` answers 428, and a stale one 412.
  - A copy of a version whose code no longer reads back answers 409 `workflow-unreadable`.
  - The listing answers a stored workflow that no run names.
  - The contract conformance scenarios pass.
- **Depends on:** #1999, #2000, #2001
- **Size:** L. Built as one pull request, by the owner's decision of 2026-11-30: splitting
  the six routes, their schemas, their contract text and their contract tests across two
  branches moves every rung above with them.

### 8. #2003 — The proving workflow of milestone 1, saved through the HTTP API

- **Goal:** the workflow of milestone 1 saved, reloaded, restored and copied through the
  HTTP API, and the notebook that shows it.
- **Scope:** the `tests/features` scenarios, and the notebook in `docs/examples/workflow`.
  A run of a stored version in the service is milestone 5.
- **Acceptance criteria:**
  - The workflow reads back as the same Python code that the fluent API makes.
  - A save from an out-of-date copy is refused and tells the modeller to reload.
  - A restored version becomes the current version, and the history keeps every version.
- **Depends on:** #2002
- **Size:** M
- **Note:** #817 also asks for the proving workflow of milestone 1c. That workflow exists
  only in #1459's unmerged stack, so this sub-issue does not build it. #1459 unblocks it.

### 9. #2004 — The proving workflow of milestone 1c, saved through the HTTP API — **blocked**

- **Goal:** the workflow with a custom loop test of milestone 1c, saved through the HTTP
  API, and the markers `$difference`, `$relative_difference` and `$pass_number` in the
  replay.
- **Blocked on:** #1459 (milestone 1c), whose stack of eight pull requests is unmerged.
  The dashed arrow `M1c -.->|"sub-issue 6"| M4` in #817 is this dependency.
- **Depends on:** #2003; #1459 merged
- **Size:** M
