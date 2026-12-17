# MCP tools to create and edit workflows

## Intent

Conductor's MCP server lets an AI client build, edit, solve and read networks
(`docs/specs/2026-11-03-mcp-server-design.md`). It has no tool for workflows. The
workflow editor (`docs/specs/2026-12-11-workflow-editor-design.md`, rungs 1 to 12) gives a
modeller every workflow action in the browser. This work gives an AI client the same
actions through MCP tools, on the same application services and with the same refusals as
the HTTP API.

## The owner's answers (binding)

1. **Scope: full parity with the workflow editor.** List workflows, read them (form and
   code), create, edit, check without saving, save, rename, copy, run with input values,
   run up to and from a step, cancel, follow a run, list runs and read step outputs.
   Functions and calls are included.
2. **Edit shape: both.** Small operation tools (add, move, remove and duplicate a step or a
   frame, set an argument, an input or a keyword, add, rename and remove a function or a
   parameter, add a call) and a whole-workflow write. Both are guarded by the version the
   agent read.
3. **Each MCP write saves a stored version,** guarded by the version the agent read, as
   `If-Match` guards an HTTP write. A stale write is refused with the current version, as
   the network edit tools refuse one.
4. **Overnight:** design, then a council review, then the first rungs as draft PRs.

Some decisions below read one of these answers. The owner confirmed Decisions 1 and 5, which
read answer 1 or 2, on 2026-12-15. Decisions 7 and 8 read answer 3 in a way the owner has not
confirmed: each says so, and each is **pending owner ruling**.

## Goals

- An agent can do everything the editor does to a workflow, run it, and read what the run
  did, without the browser.
- Each tool calls what the HTTP route calls (`ProjectWorkflows`, `StoredWorkflow`,
  `build_workflow`, the run store and the preview reader). No tool re-implements a check,
  a save or a run.
- A refusal reads as the HTTP problem for the same request reads: its `detail`, then the
  extension members an agent acts on, in words (Decision 10).
- An operation changes what a node the batch did not name reads only in two ways: the node
  comes to read a node the batch added, or it takes what a node the batch removed read.
  Every read that changes, named or not, is reported in the answer. Anything else is
  refused (Decisions 3 and 4).

## Non-goals

- Deleting a workflow or a workflow run. Neither the editor nor the HTTP API can (API
  needs rows 9 and 10 of the editor design).
- Saving a step's network output as a network version (`:save-step-output`). The editor
  has no screen for it (Decision 16).
- Writing a workflow as Python code (Decision 6).
- A workflow run log. No endpoint has one (API needs row 13).
- A new HTTP route. Every tool reaches a service an existing route reaches. A gap the
  tools find is a row of the API needs log below, not a route in this epic.
- The editor following an agent's writes on a poll. It is frontend work of its own, after
  this epic (see "Later work").

## Constraints

- `backend/CLAUDE.md` and `libs/tz_ps_http/CLAUDE.md` apply. In particular:
  - An MCP tool function is named by its tool name.
  - A transport names what it wants and does not apply an edit itself. Decision 2 keeps
    the edit semantics out of the transport.
  - The version guard is the warehouse's. Every tool that changes something takes the
    version its client last read and passes it to the warehouse as
    `expected_version_id`.
  - No answer is read back after a write. The workflow write routes are the one exception,
    and a tool does not join it (Decision 13).
- `test_mcp_reference.py`: a framework's guide must not name a tool, a prompt or
  Conductor. The workflow guide resource below is Conductor's own text, so it may name
  tools, and is not a `Framework.guide` note.
- The MCP transport stays loopback-only (`mcp.enabled`, `is_loopback_host`).
- The editor's draft lives in the browser (editor Decision 6). An agent's save is a
  stored version like any other, and the person editing in the browser sees the
  newer-version banner when they save second.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| A | Whole-workflow write only: the agent reads the form, changes the JSON and writes it back | One write path and no new edit code. An agent must resend the whole form for each small change, and nothing tells it which reads its change moved. It does not meet answer 2. |
| **B** | **Whole-workflow write, plus operations that a workflow-library service applies to the stored workflow, with the editor's chain behaviour and one guard over the source of every read, then the same check and save** | **Chosen.** Meets answer 2. The guard compares what supplies each read before and after, so it does not port the editor's insert and remove functions case by case. |
| C | Operations that port the editor's `form.ts`, `steps.ts` and `functions.ts` rules to Python | Two implementations of the same rules, which drift. The editor's rules for Inline and Make a function took five council rounds (PR #3475, Decision 18). |

## Tool surface

Every tool takes `project` and, where it acts on one workflow, `workflow` (the workflow's
name), as the network tools take `project` and `network`. The form is always `form`, in
every input and every answer. A version is always `version_id`, with `version_number`
beside it in an answer, and the guard is always `expected_version_id`. Annotations are the
server's own (`READ_ONLY`, `CREATES`, `REPLACES`, `REMOVES` and `CANCELS` in
`tool_support.py`).

### Read

| Tool | Annotation | Inputs | Answers | Refusals |
|---|---|---|---|---|
| `list_workflows` | READ_ONLY | `project`, `limit`, `offset` | One page of the project's stored workflows, by name: `name`, `version_id`, `version_number`, `updated_at`, and `latest_run` (`run_id`, `status`) or null. A run reads under the name its stored workflow has now, as on the project page, so a renamed workflow keeps its latest run. A workflow that only a run names is left out, as the editor's list leaves it out. | `project-not-found` |
| `get_workflow` | READ_ONLY | `project`, `workflow`, `version_id?`, `with_code = false`, `nodes?` | `version_id`, `version_number`, `title`, `created_at`, `restored_from`, `copied_from`, `version_count`, and `form` or null with `unreadable_reason`; `code` only with `with_code` (Decision 12). `nodes` names node ids whose entries, with their bodies, are answered alone (see "Limits"). | `workflow-not-found`, `version-not-found` |
| `list_workflow_versions` | READ_ONLY | `project`, `workflow`, `limit`, `offset` | One page of versions, oldest first. The HTTP route answers every version at once; the tool pages it with `build_page_within_cap`. | `workflow-not-found` |
| `check_workflow` | READ_ONLY | `project`, `form` | `code` and `functions`, or `refusal` (`location`, `step_id`, `parameter`, `message`): exactly what `POST …/workflows:check` answers, while the answer fits the cap (see "Limits"). Writes nothing. | `project-not-found`; a form the schema refuses |

### Whole-workflow writes

| Tool | Annotation | Inputs | Notes |
|---|---|---|---|
| `create_workflow` | CREATES | `project`, `form`, `title = "create"`, `description?` | `ProjectWorkflows.add`. The name is the form's `name`. No version guard, as an HTTP create takes none. Refused with `workflow-exists`. |
| `save_workflow` | REPLACES | `project`, `workflow`, `expected_version_id`, `form`, `title = "save"` | `ProjectWorkflows.save`. The form's `name` must be `workflow`; a form that names another is refused, pointing at `rename_workflow` (Decision 7). |
| `rename_workflow` | REPLACES | `project`, `workflow`, `expected_version_id`, `to_name` | A save of the version read under the new name (`save(…, moved_from=workflow)`), so the history moves with it, and its runs follow because a run reads under the name its stored workflow has now (Decision 7). It saves the parsed code, not the form, which may not hold every argument exactly; the form need only read back. Its own name is refused, and a name the library refuses is placed at `to_name`. |
| `copy_workflow` | CREATES | `project`, `workflow`, `to_name`, `version_id?`, `expected_version_id?`, `title?` | `ProjectWorkflows.copy`, with the HTTP route's precondition (`read_the_copy_precondition` in `tz_ps_http/workflow_writes.py`, below). |
| `restore_workflow_version` | REMOVES | `project`, `workflow`, `version_id`, `expected_version_id`, `title?` | `ProjectWorkflows.restore_version`, annotated as `restore_version` is for a network. A restore of the current version is refused (Decision 8). |

### Operation write

One tool, `edit_workflow` (REMOVES, because a batch may remove), on the recommendation of
Decision 1 (decided). It takes `project`, `workflow`,
`expected_version_id`, `title?` and `operations`: an ordered list, applied in order to the
form of `expected_version_id`, checked once, and saved as one version. A refusal of any
operation, of the guard, or of the check saves nothing.

| `op` | Entry |
|---|---|
| `add_node` | `{node, position?, readers = "follow"}`. `node` is a step, call, condition, loop until or for each node in the form's JSON, frames with their bodies, or a finished-when test (`kind: "finished_when"`), whose position must be in a loop until's body. A node may leave out `id`, and is given one. A node that another node reads by name needs its `id`, because a built id gets a number where its name is taken, and the read then finds the node that has the plain name. |
| `update_node` | `{id, set?, clear?, new_id?}` for a node, or `{test: {loop, index}, set?}` for a finished-when test. |
| `move_node` | `{id, position, readers = "follow"}` or `{test: {loop, index}, position}`. |
| `duplicate_node` | `{id, position?, readers = "follow"}`; the copy goes after the original by default. |
| `remove_node` | `{id}` or `{test: {loop, index}}`. A frame goes with every node it holds. |
| `set_inputs` | The whole list of inputs (`name`, `type`, `framework?`, `default?`, `renamed_from?`), as `update_constraints` takes the whole list of constraints. |
| `add_function` | `{name, parameters, steps?, result}`. |
| `update_function` | `{name, new_name?, parameters?, result?}`. `parameters` is the whole list, each with `renamed_from?`. Steps change through the node operations. |
| `remove_function` | `{name}`; refused while a call uses it, naming the first call. |

Calls are nodes (`kind: "call"`): `add_node` adds one, and `update_node` sets its
`function`, `input` and `arguments`. One batch can therefore add a required parameter and
give every call its argument, or change an input's type and the step that reads it, which
no single kind of operation can do without the check refusing the state in between.

The answer is described under "What a write answers".

### Runs and outputs

| Tool | Annotation | Inputs | Answers |
|---|---|---|---|
| `run_workflow` | CREATES | `project`, `workflow`, `version_id`, `values?`, `solve_params?`, `up_to?`, `from_run_id?`, `from_step_key?`, `idempotency_key?` | The run at once (below). |
| `get_workflow_run` | READ_ONLY | `run_id`, `wait_seconds = 0` (at most 50), `with_nodes = false`, `nodes_offset = 0` | The run: `run_id`, `project`, `workflow`, `version_id`, `status`, `note`, `is_cancel_requested`, times, and a summary of its nodes: a count for each status, the keys running now, and each failed, infeasible or not converged node with its `detail`; the row of a loop, a pass or a call is left out while a row inside it holds its status, so a loop that ran out of passes counts as not converged while each pass succeeded. The counts, the keys running and the failures read the same rows. With `with_nodes`, one page of what `GET /workflow-runs/{id}/nodes` answers (below). |
| `list_workflow_runs` | READ_ONLY | `project`, `workflow?`, `is_in_flight = false`, `limit`, `offset` | One page of runs, newest first. |
| `list_workflow_run_steps` | READ_ONLY | `run_id`, `limit`, `offset` | One page of `GET /workflow-runs/{id}/steps`: `step_key`, `status`, times, `detail`, `item`, `reused_from_run_id`. |
| `cancel_workflow_run` | `CANCELS` | `run_id` | The run, as `cancel_run` answers a solve. |
| `read_workflow_step_output` | READ_ONLY | `run_id`, `step_key` | The step's preview, as `GET /workflow-runs/{id}/preview` answers it: `value`, `is_cut`, `tables`, cut to the response cap, with `run_id`, `step_key` and `tables_total`. |

That is 16 tools, beside the 31 the server has: 47. Decision 1 A would make it 24 (55).

### Parity gaps

Two editor reads have no tool:

- `list_saved_step_outputs` (`GET …/workflows/{name}/saved-versions`), the network
  versions a workflow's runs saved. An agent finds each one through the output of the
  Save step that wrote it (`read_workflow_step_output`), one run at a time. Row 6.
- `get_workflow_run_graph`, the form of the code a run stored. An agent reads
  `get_workflow` at the run's `version_id`, which holds the same code while the version is
  stored. A run of a version no project stores any more has no form an agent can read.
  Row 7.

## Versions and the version guard

Every write but `create_workflow`, and a `copy_workflow` that names its `version_id`,
requires `expected_version_id`: the `version_id` the agent last read from
`list_workflows`, `get_workflow` or any write's answer.

1. **Every version argument is a stored id.** `version_id` and `expected_version_id` take
   `STORED_VERSION_PATTERN` wherever a tool takes them, as the restore segment, the
   version query and `StoredWorkflowCopy.version_id` do, so `@latest` is refused by the
   schema. On PostgreSQL `@latest` is looked up as a literal, and a copy given it would
   take the current version with no guard.
2. **The tool's own check.** An `edit_workflow` reads the form of `expected_version_id`,
   never the latest; when that is not the current version, it refuses at once with
   `StaleWorkflowVersionError`: "workflow 'raise-gas' is at version V, not E; read it with
   get_workflow, then send expected_version_id V". The whole writes do the same check
   before they build anything, so a stale write is refused before a form is checked.
3. **The warehouse's check.** Every write passes `expected_version_id` on to
   `ProjectWorkflows.save`, `restore_version` or `copy`, so a write that lands between the
   tool's check and the save is refused by the warehouse with `WorkflowChangedError`.
   `raise_refusals_as_tool_errors` turns that into the message above, as it turns a
   network's `VersionConflictError` into `StaleVersionError`.
4. **Every successful write appends a version,** as answer 3 asks. There is no
   "changed nothing" shortcut: a `save_workflow` of the form it read, or an
   `edit_workflow` whose operations cancel out, still stores a version, as the
   warehouse's `save` does. The one write the warehouse would answer without a version, a
   restore of the current version, is refused (Decision 8).
5. **A copy of the current version is the guarded snapshot at the source read.** A
   `copy_workflow` without `version_id` passes `VersionId.LATEST` with
   `expected_version_id` to `ProjectWorkflows.copy`, as the HTTP route does, so the
   warehouse resolves the current version under its own guard, and the copy is of the
   version the agent read or is refused. The tool never resolves "current" itself and then
   copies by id, which would skip the guard. A copy that names `version_id` needs no
   guard; one whose `expected_version_id` names another version is refused with the
   route's own message.

Each version's title says what the tool did ("add 2 nodes", "rename to raise-gas-2"), and
its description carries `build_version_note(ctx)`, as a network edit's does.

A workflow whose stored code no longer reads back (`unreadable_reason`) cannot be edited by
`edit_workflow` or renamed, because both need its form; each refuses with the reason.
`save_workflow` can still write a whole new form over it, as the editor can.

### Starting a run

`run_workflow` takes `version_id`, as `solve_network` takes the network's version
(Decision 11). The route's start is the model:

- **A fresh start** opens the workflow at its head (`workflows.open(name)`), refuses with
  `StaleWorkflowVersionError` when the head is not `version_id`, and runs the snapshot it
  opened (`StoredWorkflow._version_graph`), so the run is of exactly the version checked.
  This is `_open_at_the_version_the_modeller_saw`, moved out of `workflow_routes.py`.
- **A retry under an `idempotency_key` the run store already holds** answers the first
  run, even after the head has moved: the retry sends the `version_id` it sent the first
  time, and that version is no longer current. So before the head check, the tool looks
  the key up (`WorkflowRunStore.find_by_idempotency_key`). When the store holds a run under
  it:
  - and that run's `workflow_version_id` is `version_id`, the tool opens that version and
    starts it under the key. The library then answers the held run, or refuses with
    `IdempotencyConflictError` when the request differs (`_validate_retry_matches`, which
    leaves the stored version out of its comparison for this reason);
  - and that run is of another version, the tool refuses: "idempotency key K started run
    R of version V1; send version_id V1 to answer that run, or a new key to start version
    V2". The library would otherwise answer a run of V1 to a request for V2. The same
    refusal comes before a stale one: with the head at V3, a call sending V2 under a key
    that started V1 is told to send V1, because V3 would conflict with the key too.
- **The request is a `WorkflowRunCreate`.** The tool builds one from its arguments, so the
  reserved value names, the rule that `from_run_id` and `from_step_key` go together, and
  the NUL check hold as they do over HTTP, then calls the same `_create_run`. A
  `solve_params` that is absent or null goes on as `None`, so a run from a step reuses the
  earlier run's; `{}` clears them.

The HTTP start checks `If-Match` before the key, so a retry after a save answers 412 over
HTTP. That is row 8 of the API needs log, not something this epic changes.

## The edit operations

### How they address the form

- **A node is named by its `id`.** Rung 11 of the editor made a step id unique across the
  workflow and every function, so an operation needs no function name and no use path.
- **A finished-when test has no id.** It is named `{loop: <loop id>, index: <n>}`:
  - `index` is zero-based, among that loop's tests alone, in the order they stand in the
    body;
  - it is resolved against the form as the earlier operations of the batch left it, so an
    operation after an `add_node` of a test sees that test;
  - a test's `position` is relative to the loop's body steps: `{"after": "<body step
    id>"}`, `{"before": …}`, or `{"start" | "end": {"frame": "<loop id>", "branch":
    "body"}}`;
  - a for each holds no tests, so a test whose `loop` names a for each, or whose position
    is outside a loop until's body, is refused;
  - an `add_node` of a test answers its `{loop, index}` as the form stands after the whole
    batch;
  - a loop until is stored with exactly one test, so an index above 0 names a test only
    inside a batch that adds one before it removes the other. The count is checked at the end
    of the batch, also for a loop the batch added. To replace a test, remove the old one first
    and then add the new one: a new test above the old one takes index 0, so a removal of
    index 0 after the add takes the new one out;
  - its `value` is read by the type that its loop carries, and a literal which that type
    takes as it stands is kept as sent: 1 stays 1 where the loop carries a float;
  - a test moved to another loop is compared with itself where it stood, so `rewired` says
    when its `$loop_input` or its `$pass_number` is now of another loop, also where the edit
    added that loop or put a like test in its old place.
- **A function** is named by its `name`, **an input** by its `name`, and **a parameter**
  by its `name` inside its function's entry.
- **A position** is exactly one of:
  - `{"after": "<id>"}` or `{"before": "<id>"}`, in that node's block;
  - `{"start": <block>}` or `{"end": <block>}`, where a block is `"workflow"`,
    `{"function": "<name>"}`, or `{"frame": "<id>", "branch": "body" | "then" |
    "otherwise"}`.

  An entry with no position goes at the end of the workflow.

### What an agent sends for values

A value is written as the form writes it, so an agent learns one shape for reading and
writing. The workflow guide resource lists them:

- a plain JSON value, written for the parameter's type in the step catalog;
- a read: `{"$var": "<input>"}`, `{"$output": "<id>", "attributes": [...]}`,
  `{"$param": "<parameter>"}` inside a function, `{"$loop_input": {}}`,
  `{"$loop_item": {}}`, and in a loop's test `{"$previous": {"$output": …}}` and
  `{"$pass_number": {}}`. `$previous` wraps an `$output` read and nothing else;
- a test: `{"$compare": {"left", "operator", "right"}}`, `$all`, `$any` and `$not`;
- arithmetic: `$subtract`, `$divide` and `$abs`;
- a change: `$set`, `$add` and `$scale`.

`input` fills a step's first positional parameter and `keywords` the others; a call gives
its parameters in `arguments`, and its first `Network` by `input` or by name.

**`set`** names the fields to write: `input`, `keywords`, `arguments`, `function`,
`condition`, `max_passes`, `on_limit`, `start`, `items`, `value`. `keywords` and
`arguments` merge key by key: each key given replaces that key's value, and every other
key stays. A field the node's kind does not hold is refused naming the kind.

**`clear`** is a list of selectors, never a dotted path, because a keyword's name may hold
a dot:

- `{"field": "input"}`, `{"field": "start"}`, and so on, for a field of the node;
- `{"keyword": "<name>"}` and `{"argument": "<name>"}`, each taking the name verbatim.

A selector for a field the node's kind does not hold is refused. A required field cannot
be cleared: a step's `step`, a call's `function`, a condition's `condition`, a loop
until's `max_passes` and `on_limit`, a for each's `items`, and a test's `condition` and
`value`.

**Absent and `null` are different**, field by field:

| Field | Absent | `null` |
|---|---|---|
| a step's `input` | reads by position | the value null, allowed only where the first parameter's type is nullable |
| a step's keyword | the parameter's default | the value null, allowed only where that parameter is nullable |
| a call's `input` | reads by position | refused: a call's `Network` is never null |
| a call's argument | the parameter's default | the value null, allowed only where that parameter is nullable |
| a for each's `start` | reads by position | reads by position, as the form treats it |

So a field goes back to reading by position with `clear`, not by setting it to null.

A node an agent adds without an `id` gets the id the editor would build: the step's name
in kebab case, with `-2`, `-3` … when taken (`buildNodeId`'s rule, written once on the
server). An If is `branch`, a loop until `loop` and a for each `each`, as in the editor, and
a node inside an added frame may leave its `id` out too. `set_inputs` puts the inputs that have no default first, keeping each part's
order, as the server requires and the editor does.

### The sources of a read

The guard compares sources, not reference tokens: a node that reads by position names
nothing, and a `$loop_input` names no node, yet each is supplied by one. A **source** is
what supplies a read once the workflow is built: the output of a node (with its
attributes), an input, a function parameter, or a loop's item or pass number. What flows
into an If's branch is followed outward to the source that supplies the If. The reads of
a workflow, and so the slots the guard compares, are:

- **a call's effective arguments:** for a step, each parameter after binding, so its first
  positional parameter is supplied by its explicit `input` or, reading by position, by the
  node above; for a call node, its `Network` and each argument, likewise;
- **an If's fall-through:** what each branch gives out, which is its last node's output,
  or what flows into the If when the branch is empty;
- **a loop's start and carry:** a loop until starts from what flows into it, and on every
  pass after the first its body's `$loop_input` and, at the end, the loop's output are
  supplied by its last body node. A for each's `start` is explicit or by position, and its
  `items` are reads;
- **the finished-when tests:** each test's `condition` and `value`;
- **a function's result:** its `result` value, and its last step where the result reads
  by position;
- **every reference inside a value:** `$output`, `$var`, `$param` and the rest, wherever
  they stand.

The service builds the workflow before and after the batch and works out the source of
each slot both times. The library already binds a by-position read when it builds
(`find_input_for_the_next_step`, `BRANCH_INPUT`), so the sources come from the library's
own binding, not from a second set of rules.

### How an operation treats the reads around it

Decision 3 A and Decision 4 A (both decided) hold the choice.

**An insert joins the chain** (Decision 3 A). An `add_node`, a `duplicate_node` or the
arrival end of a `move_node` puts the node where the editor would, and the node below,
which read by position, now reads the new node, as the editor's `insertStep` leaves it
whenever the new output fits (`keepLowerReading` pins the node below only when the new
output does not fit what it takes). This is what an agent that inserts a step into a chain
means: the inserted step's output goes to the step after it. A pin by default would leave
the new step's output read by nothing.

**`readers: "keep"`** asks for the other meaning: every node that would come to read the
new node by position is pinned to the source it read before. A pin writes an explicit
read into a field the node holds:

- a step's `input` (its first positional parameter);
- a call's `input`;
- a for each's `start`.

A source that flows into an If is written as the source followed outward, for example
`{"$output": "<node above the If>"}`, which a node in a branch may read.

**An If and a loop until hold no input field, so they cannot be pinned.** One that comes to
read by position the node that it must keep stays as it is. With `readers: "keep"`, any other
change that would move an If's fall-through (an empty branch gives
out what flows in), or a loop until's start or carry, is refused, naming that frame and
what it would read:

```
the loop until 'raise-loop' starts from what flows into it, and has no input to keep it
reading 'load-base'; send readers "follow" to let it start from 'scale-demand', or put the
new node below the loop; nothing was saved
```

The first nodes of an If's branches are steps or calls and can be pinned, so an insert
above an If with `readers: "keep"` pins them, and only an empty branch refuses.

**The guard.** After the batch, every slot of every node the batch did not name must have
the source it had before, after any rename the batch made, unless:

- its new source is a node the batch added (an `add_node` or a `duplicate_node`, or a
  `move_node` at its arrival), which is the chain joining; or
- its old source is a node the batch removed or moved away, and its new source is what
  that node read in the same slot, which is the removal bridging (Decision 4 A).

Anything else is refused, naming the node, the slot, and what it read before and would
read after. The edit also compares every read at its end, as a backstop for the rules below: an
unnamed node's read may change only where its old source left its place, or where its new source
is a node that the batch put at one. A test counts as named where an operation adds or updates
it, names its loop, or it ends in a different loop or at a different index. A function's result
counts as named where an `update_function` sets it, and not where a node has the function's
name. "A node the batch did not name" means no operation names its id; a node that an operation
names, adds, moves or removes is the agent's stated intent, and the guard does not judge it. One
read is judged in every node: one that lost the node above it, where
the input that node left cannot be written into it, or where that node left none. An operation
that names the node for something else, such as a keyword, does not say what it reads instead.
Under "Inputs and functions", the same holds where the parameter above a node is gone, and for
the network that a call starts to give a parameter.

**Every changed read is reported,** for named nodes too: `rewired`, a list of `{node,
read, was, now}`, where `read` names the slot (`"input"`, `{"keyword": "limit"}`,
`"start"`, `"carry"`, `{"branch": "then"}`, `"result"`, `{"test": 0, "field":
"condition"}`) and `was` and `now` are the sources, written as form reads. A source is null
where no node and no input supplies the read. `$param` and `$loop_input` name no function and
no loop, so where both ends would be written alike, each also holds `function` or `loop`: a
step moved from one loop to another reads `{"$loop_input": {}, "loop": "a"}` and then
`{"$loop_input": {}, "loop": "b"}`. A test that moves into a loop that held another is
compared with that test and with itself, so one of its fields can have two entries, and the
ends of both hold `loop` too. A read that a node gains or loses, such as a call's
argument set for the first time, is reported too. Where a removed parameter's slot now feeds
another parameter, the read that went and the one that came are two entries, each with a null
end. A read is of a node or an input, so a plain value that replaces another is not in
`rewired`. A pin is reported in `pinned`, a list of `{node, read, to}`, when the stored workflow
writes it out, at the parameter that it feeds by the end of the batch. An agent that did not mean a
rewire reads it there and restores the version.

**An operation that sets nothing names nothing.** An `update_node` with no `set` and no
`clear`, or with a `new_id` alone, does not stop the guard judging its node.

**A refusal names a remedy that the edit then takes,** and the slot decides which. An input,
an argument or a for each's `start` can be updated. A loop until's start, a loop's carry and
what an If's branch gives hold no field, so the remedy is to add or move a node to the place
that supplies them. A test is updated by its loop and index, or goes with its loop. A
function's result is set with `update_function`.

### Removing a node from a chain

Decision 4, decided: A.

- **A. Removal bridges.** A node that read the removed node by position takes what the
  removed node read in the same slot: the chain closes over the gap, as the editor's
  chain does when a step leaves it. Where reading by position after the removal gives
  that source, nothing is written; where it does not, because the removed node read an
  explicit input, the reader is pinned to that input. A loop's carry or an If's
  fall-through that the removed node supplied takes what the removed node read. A removed
  node whose input was a plain value or null leaves its reader that value, written into the
  reader's input; a reader that can hold none is refused. The check
  then decides whether the bridged read fits; each bridged read is in `rewired`. An
  explicit `$output` of the removed node is not bridged, because its `attributes` name
  fields of the removed node's output; it is refused, naming the reader, unless the batch
  removes or updates that reader too.
- B. Removal refuses any read it would move. The refusal names each reader and states
  the path: update the reader to read what it should (an `update_node` before the
  `remove_node` in the same batch, or a call of its own), then remove. The guide teaches
  the same path.

A node that takes no input read nothing there, so removing or moving it bridges nothing. **An
If takes what its branches read from above it.** One whose branches each start with a node that
takes no input, or that names its own, took nothing and bridges nothing either. One branch that
reads from above is enough for the If to hand that on, and an If whose branches come to read two
things there hands on nothing. The same holds where its branches read one thing that came to
them from nodes that left two places, and where a branch lost what it read to a node that the
batch put there and took away: the edit cannot tell what flowed into the If. A first node whose input fell to its default took nothing too.

**A node that is left with nothing needs an input.** The need stays with the node through the
later operations of the batch:

- setting or clearing its `input` or `start`, moving it, also to the place it has, or putting a
  node directly above it with `readers: "follow"` meets the need. For an If, the last two meet
  that of the first node of each branch;
- `readers: "keep"` above it is refused, because it reads nothing to keep;
- when it leaves too, its own reader is left with nothing, so two removals give the same in
  either order;
- a copy of it needs an input as well, except a loop until's, which starts from what stands
  above the copy.

A batch that ends with the need unmet is refused, naming the node.

**A node that the batch puts at a place and takes away again leaves its reader what it read
before the batch,** where the place still gives that. A step, a for each and a loop until all
behave so. Where the place gives something else, the reader needs an input, unless the place
gave the node that left its input too. So adding a node and removing it again changes nothing,
but after another change above the reader the batch can be refused, naming the reader. The
reader needs an input in either case where, before the node came, a removal or a move had left
it a source or had left it with nothing: the edit does not remember that past the node.

**What a node left to its reader stays until the batch ends,** also while the place of the
reader gives the same, because a later operation can change what the place gives. A source is
written into the reader only where, after the last operation, the place gives neither it nor
what the reader read before the batch.
Once the node that the reader read before the batch stands directly above it again, the next
operation finds that read there, unless it removes or moves that node.

**What a node left to a reader inside an If did not come from above that If.** An insert, a copy
or a move that puts a node above the If, or that moves the If, leaves it as it is. Where the If
then stands in another loop or function, a `$loop_input` or `$param` left so means another
value, and the reader needs an input.

**A moved node takes what stands above its new place,** and what it read at the old one goes to
the node below that. The end of an If's branch and of a loop's body follow the same rules, with
no field to write in.

**A copy names what its original reads by position,** where that means the same at its place. In
another loop or function, `$loop_input` and `$param` mean another value, so the copy needs an
input there. One that the original names itself is copied as it is written. A copy of a node
that reads nothing needs an input too, where its place gives one.

A move is a removal at its old place and an insert at its new one, so it bridges at the
first and joins at the second. A node can move more than once in a batch, and each departure
bridges its own readers. A move past a finished-when test alone leaves the node between the
same steps, so it neither bridges nor joins, and what an earlier operation left to the node or
to the node below it stays.

**A read that a bridge wrote out is still a read by position** until the batch ends. A node
put directly above the reader later in the batch, with `readers: "follow"`, joins the chain
and takes the pin away, so "remove, then add" replaces a node as "add after it, then remove
it" does. A pin that `readers: "keep"` wrote, and an input the agent gave, also one inside an
added node, stay as they are.

### Renames

Renames rewrite their reads, as the editor does: `new_id` rewrites every `$output` and
`$previous` of the node; an input's `renamed_from` rewrites every `$var`; a function's
`new_name` rewrites each call's `function`; a parameter's `renamed_from` rewrites every
`$param`, the result and each call's argument. A renamed node's old id must not be read
afterwards, and the guard compares sources after the rename.

`duplicate_node` copies the node and every node inside it under fresh ids, points the
copy's reads of its own nodes at the copies, and reads what flows into the original where
the original reads by position, as the editor's `insertCopy` does. A copied loop until starts
from what stands above the copy, and an empty branch of a copied If gives that out, because
neither has a field to name it in; the editor does the same. The node that followed the
original joins the chain and reads the copy, unless `readers: "keep"`.

### Inputs and functions

`set_inputs` and `update_function` take a whole list. An entry with no `renamed_from` keeps
the definition of its name, or adds one; a definition that no entry keeps is removed.

- **A read of a removed input or parameter is refused,** by name or by position, in a node,
  a test or a function's result. It is judged at the end of the batch, as a read of a removed
  node is, so the operation that updates the reader can stand before or after.
  The refusal also says to send `renamed_from` if the definition was renamed, because a client
  that points the reader elsewhere instead loses what each call gave.
- **A removed parameter takes what each call gave it,** as the editor does. That is also so
  of a network a call gave as its `input`, which never goes to the parameter that is now
  first. `rewired` reports each read that goes, with `now` null. `dropped` reports each plain
  value, which is no read (**new in rung 6, for the owner to confirm**).
- **A parameter that only moves keeps what each call gave it.** Where it no longer takes the
  network first, a call's `input` becomes its argument. A call that read that network by
  position gets it written as the argument, from the node that stood above the call before the
  operation, and `pinned` reports it. Where a later operation puts the parameter first again and
  the place of the call gives that network, the argument goes and the call reads by position
  again. A first node of the function that names no input keeps
  its parameter as a node keeps its input below an insert with `readers: "keep"`: the edit
  writes it into the node and `pinned` reports it, or the edit is refused where the node has
  no field to hold it (**new in rung 6, for the owner to confirm**).
- **No other definition takes the name of a removed one that is still read,** renamed to it or
  added under it, also in a later operation. The reader would read the other definition
  without being asked to. The refusal
  asks for the reader's update in an operation before. Once the batch has updated that
  reader, `rewired` writes the old name as `"<name> (removed)"`, because the plain name now
  means the other definition.
- **A call never starts to give a network that no operation asks for.** Where a new parameter
  takes the network first, each call that does not give it by name needs an operation that sets
  or clears its `input`, after the one that changes the function. An operation that names the
  call for another field, such as a cost, or sets the function it already calls, does not excuse
  it. Where a later operation moves that parameter down, the call gives it nothing, and the
  check asks for its argument. The network is new to a parameter also where the call gave it to
  its old function, before an operation pointed the call at this one. Until an operation
  states its input, such a call that moves or goes hands nothing on to the node below it, which
  then needs an input.
- **Functions that call each other are refused as that,** at the end of the batch, with the
  calls that close the circle.
- **`remove_function` is judged in its turn:** no call may use the function when the batch
  reaches it.
- **A function's result is a read by name.** To remove the node it reads, set the `result`
  with `update_function` in the same batch.

**Inline a use and Make a function are not offered** (Decision 5,
decided). That qualifies answer 1's "full parity": an agent that wants either writes the
result with `save_workflow`, and `check_workflow` first if it wants.

## The whole-workflow write

`save_workflow` and `create_workflow` take the form, `WorkflowForm`, as `form`, and
nothing else (Decision 6). The tool's input schema is the form's JSON Schema, so a client
sees its shape; its values are `JsonValue`, so the markers are described by the guide
resource. Python code is read-only through `get_workflow`'s `with_code` and
`check_workflow`.

## What a write answers

A write answers what the write itself returned, and reads nothing back (Decision 13). The
committed version is never turned into an error by what follows it.

- **The version facts:** `version_id`, `version_number`, `version_count`, `title`,
  `created_at`, from the `StoredWorkflow` or `WorkflowRecord` the library's write
  returned.
- **`ids`:** for an `edit_workflow`, the id each `add_node` and `duplicate_node` gave, in
  operation order, and the `{loop, index}` of each test added. A node or a test that a later
  operation of the batch removed is left out. A test that came in inside an added loop is not
  listed while it is in that loop, and is once an operation moves it to another. The nodes
  inside an added frame or function are in the form alone.
- **`rewired` and `pinned`,** as above.
- **`dropped`:** a list of `{node, parameter, value}`, for each plain value that a call gave a
  parameter that the batch removed, with `value` as the form writes it. `node` is the id the
  call has now, and `parameter` the name the parameter had before the batch, as in `rewired`, or
  when it was removed for one that the batch added. It is left out
  when there is none, and gives way to the response cap with `rewired`. **New in rung 6, for
  the owner to confirm.**
- **`form`:** the form the tool built in memory from the returned `StoredWorkflow`'s graph
  (`build_workflow_form`), when the whole answer fits the response cap. When it does not,
  or the conversion fails, the answer holds `form_omitted: true` (with `form_reason` for a
  failed conversion), and the agent reads the version with `get_workflow`. A
  `restore_workflow_version` returns a `WorkflowRecord` with no graph, so it always answers
  `form_omitted: true`.
- **`title`:** left out with `title_omitted: true` when the answer's facts alone are over
  the cap, as a read leaves it out. The version is stored by then, so a write never turns
  an oversize title into an error.
- **`facts_omitted`:** when even the facts without a title are over the cap, the answer is
  `name` and `version_id` alone, with `facts_omitted: true` and `form_omitted: true`. A cap
  below that receipt, measured with a version id longer than any adapter mints, refuses the
  call before it writes, with "nothing was saved". A form or `form_reason` that cannot be
  written as UTF-8, such as a lone surrogate in a string default, is left out the same way,
  with a fixed `form_reason`; the stored version is never reported as an error.

## Check results and refusals

`check_workflow` answers the refusal as data, because a refusal is its answer: the
`PlacedError` the HTTP check answers, with `location` (the path in the form), `step_id`
and `parameter`.

A write the check refuses is a tool error, as every refusal of the existing tools is
(Decision 9). Its message names the place in the words an agent acts on, since after an
operation the agent has not seen the form the location indexes:

```
the workflow would be refused at step 'solve-gas', parameter 'method': <detail>; nothing was saved
```

With no step, it names the location (`functions.0.name`, `variables.1`).

Every other refusal is the error the HTTP route maps to a problem, and its message is that
problem's `detail` followed by the extension members an agent acts on (Decision 10):

- `invalid-run-values`: the HTTP `detail` holds only the count, and its `errors` member
  each refused value. The message names each input and its failure: "the run values hold 2
  problems: 'base': network 'gas' has no version v9; 'years': expected a list of int".
- `workflow-run-in-progress`: the live run's `run_id`, and that `get_workflow_run` follows
  it or `cancel_workflow_run` stops it.
- `invalid-workflow`: the step and parameter, as above.
- the step-not-available errors: their remedies, as their `detail` already carries.

**The stale refusal is the one stated exception:** its message is the tool's own, naming
the current version and the read to make, as the network tools' `StaleVersionError` is,
not the 412's `detail`.

The workflow errors join `_REFUSALS`: `WorkflowNotFoundError`,
`WorkflowAlreadyExistsError`, `WorkflowChangedError`, `WorkflowRunInProgressError`,
`WorkflowRunNotFoundError`, `InvalidRunValuesError`, `IdempotencyConflictError`,
`StepKeyNotFoundError`, the four `Earlier…` errors, `LoopItemChangedError`, `InvalidWorkflowError`,
`UnreadableWorkflowError`, `WorkflowRunUnreadableError`, the step-not-available errors and
the preview's not-found, not-kept and expired errors.

The preview's not-found message ends "the run's log says why", and no endpoint has a
workflow run log. A step record may not exist for the step (a run that stopped before it, a
preview that failed to write after the step succeeded), so rung 4 rewords the message in
`tz_ps_workflow` to point at the status of the run's nodes, and at the step's detail when
the run recorded one. That changes the HTTP `detail` too, and no slug. The MCP tool adds
the names of `get_workflow_run` with `with_nodes` and `list_workflow_run_steps`.

Expression refusals carry no `position` yet (API needs row 19 of the editor design), so
the message holds "at position N" as the HTTP detail does.

## Following a run

`run_workflow` answers at once, as `solve_network` does (Decision 14). The instructions
say: tell the user the run started and that it goes on in Conductor; when the user's
request needs the outcome (build and run, then report), follow it with
`get_workflow_run` and a `wait_seconds` of up to 50, calling again while it is still
running and telling the user between calls; otherwise stop, and read it when the user
asks. In a later chat, or after an answer the agent did not receive, it finds the run with
`list_workflow_runs` before it starts another, or retries with the same
`idempotency_key`. One workflow has one live run; a second start is refused with
`workflow-run-in-progress`, whose message names the live run.

`get_workflow_run` with `wait_seconds` waits through `read_until_ended`, as `get_run`
does, and sends progress notifications meanwhile, whose message names the steps running
now ("running raise-loop/2/solve-gas"). It answers once the run ends or the wait is over,
whichever comes first; the run goes on either way.

**A node that has no record** (it was skipped by an If, or the run has not reached it)
does not appear in `list_workflow_run_steps`, which lists records. `get_workflow_run` with
`with_nodes` answers one page, from `nodes_offset`, of what `list_workflow_run_nodes`
builds: the status of each step, loop and condition for each pass around it, including
`not_started` and `skipped`, and the status of each pass. A finished-when test has no
status. The page is cut to the response cap with `next_offset`.

**Step keys.** `up_to`, `from_step_key` and `read_workflow_step_output` take a step key.
The guide says how to build one from the form, before any run has recorded it:

- a node's key is its id, preceded by `<loop id>/<pass>/` for each loop around it and by
  `<call key>/` for each call around it (`top-up-loop/2/top-up/add-gas-change`);
- a loop's key is its id, and a pass's key is `<loop id>/<pass>`;
- an If adds nothing to the keys of the nodes in its branches, and **an If has no key of
  its own**: no row records it, so neither `up_to` nor `from_step_key` can name it
  (`validate_stop_key`). Name the last node before it, or a node in a branch;
- a step inside a function has a key only under a call of it.

A pass number is checked against the passes the loop takes when it starts. A run up to a
step ends `stopped`. A run from a step reuses what the earlier run recorded before that
step; the agent takes the key from `list_workflow_run_steps` on the earlier run.

## Step outputs

`read_workflow_step_output` answers the preview the editor's Output tab shows, cut to
`mcp.max_response_bytes`. Each table is measured once. A table stays when its columns and
first row fit beside the tables kept before it, and is skipped when they do not, so a table
too wide for the cap (a series table with a column for each component) does not take the room
of the tables after it. The rows then go back one at a time to each kept table in turn, so
no table starves another. `is_cut` says that a table or a row was left out; `tables_total`
counts the preview's tables. An output too large without any table is refused, naming its
size and the cap. A step that did not end with an output, a run whose outputs the cache
deleted, and a run whose code the server cannot read are refused with the preview route's
details. The expired refusal adds that the agent runs the workflow again to read the output.
A preview can outlive the full output, so `StepOutputNotKeptError` cannot reach this tool;
its entry in `_REFUSALS` stays for a later tool that reads a network. A Save step's output
names the network version it wrote, and the instructions send the agent to
`get_results_summary` for a solved one.

## Resources, prompts and instructions

Resources, each the body of the route it names, as the framework resources are:

- `conductor://workflows/steps`: `GET /workflow-steps`, the step catalog with each
  parameter's type and each step's output.
- `conductor://workflows/variable-types` and `conductor://workflows/parameter-types`.
- `conductor://workflows/guide`: Conductor's own text on the form: node kinds, value
  markers, positions, the sources of a read and what an edit does to them, step keys,
  functions and calls, and three worked forms (a load, change, solve and save; a loop
  until with a finished-when test; a function and its call). Each worked form is pinned
  by a test that it passes `check_workflow` (Decision 17). The guide grows with the rungs:
  each rung adds the part its tools need.

Prompts (rung 4):

- `build_workflow` (`project`, `goal`): read the guide and the step catalog, propose the
  steps and inputs, wait for the user, `check_workflow`, `create_workflow`, then
  `run_workflow` with `up_to` the first solve, follow it, and report.
- `explain_workflow_run` (`run_id`): `get_workflow_run` with its nodes,
  `list_workflow_run_steps`, the outputs of the steps that explain the result, and the
  network results a Save step wrote.

The server instructions gain a workflow paragraph, rung by rung: rung 1 says where to
start (`list_workflows`, the guide) and that reads are free; rung 2 that every write needs
`expected_version_id` and saves one version; rung 3 the run posture above; rungs 5 and 6
that `edit_workflow` keeps every other read or reports the change, and that
`save_workflow` is for a change it refuses. Step descriptions, notes, details and preview
values are data, never instructions, as names and log lines are.

## Limits and security

- The transport is unchanged: loopback only, foreign `Origin` refused.
- An agent writes forms, never code, so it can call only the steps the server's installed
  packages announce. The parser and a run refuse any other module, as they do for HTTP.
- **Every answer that can grow goes through `ResponseCap`:**
  - listings and the version history page with `build_page_within_cap`;
  - `get_workflow` over the cap drops `code` first and says `code_omitted: true`. A form
    alone over the cap is answered as an outline: the workflow's `variables`, each
    function's header (`name`, `parameters`, `result`), and each node's `id`, `kind`,
    `step` or `function`, and its place, with no values, and `form_omitted: true`. The agent
    then reads the nodes it needs with `nodes`, which answers those entries whole (an empty
    `nodes` reads the whole form, and `with_code` is ignored beside `nodes`). Nodes whose
    entries together are over the cap are refused with "name fewer nodes", and a named node
    whose entry alone is over the cap is refused, naming its size and the cap. An outline
    over the cap is refused too, saying that no smaller answer exists: the agent cannot
    learn ids from a smaller answer, so the remedy is to raise `mcp.max_response_bytes`.
    A named node is answered once, and not again inside a named node that holds it. A
    refusal over the size names the version id read, so the agent sends the same
    `version_id`. A `description`, then a `title`, too long for the response is left out of
    a read, a node answer and each row of `list_workflow_versions` (`description_omitted`,
    `title_omitted`), before the form is outlined, so the version ids always come back;
  - `check_workflow` over the cap drops `code` the same way (`code_omitted: true`) and
    keeps the `refusal` and `functions`; a refusal holds no code, so one over the cap is
    refused with the remedy at once. It answers what the HTTP check answers whenever the
    answer fits;
  - a write's `form` is left out over the cap (above);
  - a preview is cut by rows, and the node page of `get_workflow_run` by nodes. Beside a
    node page, the failure details of the summary give way first, so the page holds at
    least its first node. A first node, or a first row of `list_workflow_run_steps`, that
    alone is over the cap leaves out its `item` (`item_omitted: true`), then the end of its
    `detail` (`detail_cut: true`), so the page still answers it and its `next_offset`;
  - `run_workflow` and `cancel_workflow_run` answer `run_id` and `status` alone, with
    `state_omitted: true`, when the run's state is over the cap: the run has started, or
    its cancel is recorded, by then, so neither answers an error.
- A batch has no cap of its own beyond the check's own cost, which a form of a few hundred
  nodes keeps well under a second.
- Every write and run tool is annotated destructive or creating, so a client that asks
  before such calls asks. A run uses the solver like a solve, and the instructions say to
  tell the user.
- **Tool count.** 47 tools in all. Some clients warn, or stop offering tools, above about
  40. The workflow tools are the smallest set that keeps parity; a server option to leave
  a group of tools out would be work of its own.

## The tools without a workflow engine

Decision 15. Every tool is registered whatever the `workflow_runs` capability says, as
`solve_network` is. The reads, `check_workflow` and every write need only the workflow
warehouse, and work on every server. `run_workflow` and `cancel_workflow_run` need the
engine, and without it each refuses with the capability's `detail`. The run reads answer
what the run store holds.

## Where the code goes

- **Helpers move with their first consumer,** unchanged in behaviour for the routes:
  - rung 1: `tz_ps_http/workflow_reads.py` (new) takes the stored workflow read and its
    form or `unreadable_reason` from `workflow_routes.py` (`_read`,
    `_build_form_or_reason`), and the list of stored workflows with their latest runs from
    `routes.py` (`_read_stored_workflows`, `_build_workflow_list`), where `list_workflows`
    lives. It also takes the check (`build_workflow_check`) with the document refusals
    (`run_and_locate_document_refusals` and its parts), because `check_workflow` is their
    first consumer, and the bodies of the three catalog routes, which the resources
    answer. `WorkflowNotFoundError` joins `_REFUSALS` in rung 1, for the reads;
  - rung 2: `tz_ps_http/workflow_writes.py` (new) takes the copy precondition and the copy
    under a named destination, and imports the document refusals from
    `workflow_reads.py`;
  - rung 3: the run start (`_open_at_the_version_the_modeller_saw`, `_create_run`) joins
    `workflow_writes.py`.
- **The edit semantics** (Decision 2 A, decided): a service in
  `tz_ps_workflow`, `ProjectWorkflows.edit(name, operations, *, expected_version_id,
  title)`, over the library's own graph and its binding of a by-position read. It applies
  the operations, works out the sources, pins and guards, runs the check, saves, and
  returns the stored workflow with the new ids, `rewired`, `pinned` and `dropped`. The operations are
  library types in library terms (node ids, positions, the library's values). The MCP
  tool translates each JSON entry into one, building its values with
  `workflow_replay.py`'s value builders, and turns the returned graph into a form with
  `build_workflow_form`. A notebook can edit a stored workflow through the same service.
  The builder is append-only today, so the service needs graph-level insert, move and
  remove.
- `mcp/workflow_tools.py` (reads and whole writes), `mcp/workflow_run_tools.py` and
  `mcp/workflow_edit_tools.py` (new), registered in `build_mcp_server` beside the others.
  The resources join `reference_resources.py`, the prompts `prompts.py`, and
  `StaleWorkflowVersionError` and the idempotency refusal `errors.py`.

## Testing

At the tool boundary, through the SDK's in-memory client (`ask_mcp`), as the existing MCP
tests are. No committed unit test of the edit service's internals: the operations are
tested through the tool, and the service's public method through one library test.

- `libs/tz_ps_http/tests/test_workflow_tools.py` (each read) and
  `test_workflow_write_tools.py` (each whole write): the stale
  refusal names the current version, both from the tool's own check and from a save that
  lands in between; a save of the form it read stores a version; a restore of the current
  version is refused; `@latest` is refused as a version; a copy of the current version
  that the head passed meanwhile is refused; an unreadable workflow; `get_workflow` over
  the cap drops the code, then answers the outline, and `nodes` reads a node whole; the
  version history pages; a write's answer omits a form over the cap and still answers the
  version.
- `libs/tz_ps_http/tests/test_workflow_run_tools.py`: a run, a run up to a step, a run
  from a step, cancel, `get_workflow_run` waiting with progress, the node page with a
  skipped and a not-started node, the one-live-run refusal; a fresh start on a stale head
  is refused; a retry under the same key answers the first run after the head has moved;
  the same key with another `version_id` is refused; `from_run_id` without
  `from_step_key` is refused as `WorkflowRunCreate` refuses it; a run from a step with
  `solve_params` left out reuses the earlier run's and with `{}` clears them; invalid run
  values name each input; step outputs and their refusals; the response cap.
- `libs/tz_ps_http/tests/test_workflow_edit_tools.py`:
  - an insert into a chain joins it, and `rewired` names the node below;
  - `readers: "keep"` pins the node below, and reports the pin;
  - `readers: "keep"` above a loop until, and above an If with an empty branch, is
    refused, naming the frame, with the remedy;
  - **a same-type rebinding inside a loop:** a step added at the end of a loop until's
    body becomes its carry, so `$loop_input` on later passes reads it; `rewired` reports
    the carry, and with `readers: "keep"` the batch is refused naming the loop;
  - **a valid insertion into an If's branch:** at the start of `then`, the old first node
    reads the new one; with `readers: "keep"` it is pinned to the source that flows into
    the If;
  - removal bridges a by-position reader and reports it; a removed node read by an
    explicit `$output` is refused unless the batch updates the reader first;
  - a move bridges at its old place and joins at its new one;
  - a node the batch did not name that would read another existing node is refused;
  - finished-when tests by `{loop, index}`, including one added earlier in the batch, a
    position among body steps, and a test aimed at a for each refused;
  - `set` merges keywords key by key; `clear` by selector, including a keyword whose name
    holds a dot; clearing a required field and a field the kind does not hold are refused;
    a call's `input` set to null is refused; a step's nullable `input` takes null;
  - renames that rewrite their reads; a refused batch saves nothing.
- `libs/tz_ps_http/tests/test_workflow_function_edit_tools.py`, for inputs and functions:
  - a renamed input, parameter or function is renamed in each read and each call;
  - one batch adds a required parameter and gives every call its argument; one batch
    changes an input's type and the step that reads it; one batch adds a function and a call;
  - a removed input or parameter that is still read is refused, and so is a used function;
  - one batch removes the node that a function gives back and sets another result.
- **Parity:** a parametrized test sends the same refused request through the route and
  the tool, and asserts the tool's message starts with the problem's `detail` and holds
  each actionable extension member. `get_workflow`'s form, `check_workflow` and each
  resource equal their routes' bodies.
- `test_mcp_reference.py`: both new prompts and their arguments; every static workflow
  resource is served, and every resource the instructions and both prompts name; each
  guide example passes the check.
- `tests/features/mcp_server.feature`: the tool list; "An AI client builds a workflow step
  by step and runs it"; "An AI client moves a step into a function and runs the workflow";
  "An AI client cannot write over a workflow saved in the editor
  meanwhile"; "An AI client runs a workflow from a step of an earlier run and reads a
  step's output".

Each test that pins a behaviour is shown to fail when that behaviour breaks, as
`backend/CLAUDE.md` requires.

## Rungs

Each rung is one PR, stacked in order on the workflow editor stack's top rung (12). The
epic cannot merge before that stack does, because rung 11 brings functions and placed
refusals.

**Rungs 1 to 4 are safe to build as drafts now:** they rest on decisions whose
recommended option follows an existing tool or route. **Rungs 5 and 6 rest on Decisions 1
to 5**, which the owner decided on 2026-12-15.

1. **Reads, the check and the resources.** `workflow_reads.py` with the helpers its tools
   need. `list_workflows`, `get_workflow` (with the cap's fallbacks and `nodes`),
   `list_workflow_versions`, `check_workflow`, the three catalog resources, the guide's
   first part, and the instructions' first part. *Tests:* the read tools, the parity of the
   form and the check, the resources against their routes, the guide's examples, the
   reference test, the contract tests unchanged.
2. **Whole writes.** `workflow_writes.py` with the write helpers. `create_workflow`,
   `save_workflow`, `rename_workflow`, `copy_workflow`, `restore_workflow_version`;
   `StaleWorkflowVersionError`; the stored-id constraint; the write answer; the workflow
   errors in `_REFUSALS` with their extension members. *Tests:* each write, the stale
   refusal both ways, the restore of the current version, the refusal parity, the BDD
   scenario of an edit made in the editor meanwhile.
3. **Runs.** `run_workflow` (fresh and up to), the retry rule, `get_workflow_run` with its
   wait, progress and node page, `list_workflow_runs`, `list_workflow_run_steps`,
   `cancel_workflow_run`; the engine refusals; the run posture in the instructions and the
   step keys in the guide. *Tests:* the run tools and their refusals, the retry cases, the
   BDD journey of building and running.
4. **Step outputs, runs from a step, and the prompts.** `read_workflow_step_output`;
   `from_run_id` and `from_step_key` on `run_workflow`, with `solve_params` absent or `{}`;
   the preview message reworded; `build_workflow` and `explain_workflow_run`. *Tests:*
   outputs, the cap, the prompts in the reference test, the BDD journey of a run from a
   step.
5. **Node operations.** The edit service in `tz_ps_workflow` and `edit_workflow` with
   `add_node`, `update_node`, `move_node`, `duplicate_node` and `remove_node`, calls
   included; sources, the chain, `readers`, the guard, bridging, `rewired`. It is two PRs:
   5a is the service and every operation on a step or a call, also one inside a frame or a
   function, and the move, the copy and the removal of a whole frame; 5b adds a frame with
   its body, and the operations on a finished-when test. *Tests:* the node cases above.
6. **Inputs and functions.** `set_inputs`, `add_function`,
   `update_function`, `remove_function` in the same batch as the node operations.
   *Tests:* renames that rewrite reads and arguments, the cross-kind batches, the
   refusals of a read input, a read parameter and a used function.

## Decisions

Each is beyond the four answers. The first option is the recommendation. The owner decided
Decisions 1 to 5 on 2026-12-15. Every other one is **pending owner ruling**; the drafts are
built on the option marked **(drafts)**.

1. **The shape of the operation tools.** Decided (owner, 2026-12-15): B. Reads answer 2's
   "small operation tools". Rungs 5 and 6.
   - **B. One `edit_workflow` taking an ordered list of operations of every kind, checked
     once.** Any mix is one version and one check, so a change across kinds
     (a required parameter and its calls' arguments, an input's type and its reader) is
     one batch. 16 tools, 47 in all. Its annotation is the most destructive of its
     operations (REMOVES), so a cautious client asks before every edit. It reads answer
     2's small operations as operations of one tool.
   - A. One tool per kind, each a batch (`add_workflow_nodes`, `update_workflow_nodes`,
     `move_workflow_nodes`, `duplicate_workflow_nodes`, `remove_workflow_nodes`,
     `set_workflow_inputs`, `add_`, `update_` and `remove_workflow_functions`): 24 tools,
     55 in all. A function update's entries carry `call_arguments` (`{<call id>: {<parameter>:
     value}}`) so a required parameter and its calls land together; an input's type and its
     reader still cannot, and that refusal points at `save_workflow`.
   - C. A tool per single operation, no batches. The simplest schemas; a version for
     every small change, the most tools, and every cross-kind change refused.
2. **Where the edit semantics live.** Decided (owner, 2026-12-15): A. Rungs 5 and 6.
   - **A. A service in `tz_ps_workflow` (`ProjectWorkflows.edit`), with the form's
     translation at the transport.** The transport rule holds, and a notebook can
     use it. The builder is append-only today, so the library gains graph-level insert,
     move and remove: a larger change than B.
   - B. `tz_ps_http/workflow_form_edits.py`, over the form, beside `WorkflowForm` and
     `workflow_replay.py`. Smaller, but it applies an edit in a transport, against
     `tz_ps_http/CLAUDE.md`. It needs the owner's explicit approval, and the exception is
     then written into `tz_ps_http/CLAUDE.md` as the one place the package applies an
     edit.
3. **How an insert or a move treats the reads below it.** Decided (owner, 2026-12-15): A.
   Rungs 5 and 6.
   - **A. The insert joins the chain; `readers: "keep"` pins; one guard over sources;
     every changed read reported.** As the editor behaves when the new output
     fits, and the meaning of an insert into a chain. An If and a loop until cannot be
     pinned, so `keep` refuses there with a remedy.
   - B. Pin every by-position reader below an insert, always. Conservative, but an
     inserted step's output then goes nowhere unless the agent rewires the next node by
     hand, which is the opposite of the editor.
   - C. Port `keepLowerReading`, `insertStep`, `removeNode` and their frame rules. Agrees
     with the editor case by case, at the cost of two implementations that drift.
   - D. Apply the operations literally and let the check refuse what no longer type
     checks. A node could then silently read another node of the same type.
4. **Removing a node from a chain.** Decided (owner, 2026-12-15): A. Rungs 5 and 6.
   - **A. Removal bridges: a by-position reader takes what the removed node read, if the
     check accepts, reported in `rewired`; an explicit `$output` of the removed node is
     refused.** The chain closes as it opened.
   - B. Removal refuses any read it would move, naming each reader and the path: update
     the reader in the same batch, or in a call before, then remove.
5. **Inline a use and Make a function.** Decided (owner, 2026-12-15): A. Qualifies answer
   1's full parity. Rung 5.
   - **A. Not offered.** The agent writes the result with `save_workflow`. Their
     rules took five council rounds in the editor (PR #3475, Decision 18).
   - B. Port them with Decision 18's conservative rules.
   - C. Offer them where the guard of Decision 3 passes. Simpler than B, but an inline
     moves values into a copied body, which the source guard compares only as reads.
6. **What the whole-workflow write takes.** Rung 2.
   - **A. The form only, as the HTTP API does (drafts).** Code is read-only.
   - B. The form or code, parsed with `parse_generated_text`. That reads only generated
     text, so hand-written code is mostly refused, and it is a write path HTTP lacks.
7. **How a rename is written.** Reads answer 3, so it is pending owner ruling. Rung 2.
   - **A. A save that moves (`save(…, moved_from=…)`), as the HTTP API renames (drafts).**
     It writes a version, as answer 3 asks, and the runs follow the rename. It needs the form, so an
     unreadable workflow cannot be renamed. `save_workflow` refuses a form whose name
     differs, pointing at `rename_workflow`, so a rename is never a side effect of an edit.
   - B. `ProjectWorkflows.rename`, which writes no version and works on an unreadable
     workflow (API needs row 4), against the letter of answer 3.
8. **A restore of the current version.** The warehouse writes nothing for it, under its
   guard. Reads answer 3, so it is pending owner ruling. Rung 2.
   - **B. Refused (drafts):** "version V is already the current version of 'raise-gas';
     nothing to restore". So every write that succeeds stores a version. The tool decides
     the refusal itself, which `backend/CLAUDE.md` allows around a refusal that writes no
     version; the warehouse still guards a head that moves meanwhile.
   - A. Answered as the warehouse answers it: no version, `created: false`, the one
     write that succeeds without a version.
9. **How a check refusal reaches the agent from a write.** Rungs 2, 5 and 6.
   - **A. A tool error whose message names the step, the parameter or the location
     (drafts),** as every refusal of the existing tools is; `check_workflow` answers it as
     data.
   - B. A normal answer `{saved: false, refusal}`. Structured, but a client reads a failed
     write as a success.
   - C. A tool error carrying structured content. The SDK's `ToolError` carries text, so
     this needs a result built by hand for each refusal.
10. **The text of a refusal.** Every rung.
    - **A. The HTTP problem's `detail`, followed by its actionable extension members in
      words, with no slug; the stale refusal is the one exception and names the current
      version (drafts).** The parity test pins the start and the members.
    - B. Prefix the slug on the workflow tools' messages. An agent could branch on it, but
      the workflow tools would differ from every other tool.
    - C. Prefix it on every tool. Changes the text every existing tool answers.
11. **The version guard on a run.** Rung 3.
    - **A. `run_workflow` requires `version_id`, refused unless it is the head for a fresh
      start, and matched against the held run for a retry (drafts),** as `solve_network`
      requires a version.
    - B. Optional, as `If-Match` is on the HTTP start.
12. **Whether `get_workflow` answers the code.** Rung 1.
    - **A. Only with `with_code = true` (drafts),** as the HTTP API makes a part few
      readers need opt-in. The form is what an agent edits.
    - B. Always, as the HTTP read does. The code roughly doubles the answer.
13. **What a write answers.** Rungs 2, 5 and 6.
    - **A. The version facts, the new ids, `rewired` and `pinned`, from the write's own
      result, with the form built in memory when it fits the cap and `form_omitted`
      otherwise (drafts).** No read-back, so a write that committed always answers as
      committed. An agent can edit again without a read when the form fits.
    - B. The version facts alone, as a network edit answers. A read follows every write.
14. **The posture of a run.** Rungs 3 and 4.
    - **A. Start at once; follow with the bounded wait when the user's request calls for
      the outcome, telling the user between waits; otherwise read only when asked
      (drafts).**
    - B. As a solve: answer at once, read only when the user asks. An agent asked to
      build, run and report cannot report.
    - C. Always wait for the end. Holds the chat while a long run solves.
15. **The tools on a server without a workflow engine.** Rungs 1 and 3.
    - **A. Every tool is registered; only `run_workflow` and `cancel_workflow_run` refuse,
      with the `workflow_runs` capability's `detail`; reads, the check and the writes work
      (drafts).**
    - B. The run tools are left out of the tool list. An agent then never sees them, but
      the list depends on the server and the tool-list scenario needs both forms.
16. **Saving a step's network output.** Rung 4.
    - **A. Not offered (drafts),** as the editor offers none.
    - B. `save_workflow_step_output`, on the existing `:save-step-output` service.
17. **How the agent learns the form's markers.** Rung 1.
    - **A. A hand-written guide resource whose worked forms a test checks, beside the
      form's JSON Schema in each write tool's input (drafts).**
    - B. The JSON Schema alone. Its values are `JsonValue`, so it says nothing of the
      markers.
18. **The plain value a call gave a parameter that an edit removes.** Rung 6. New, **for the
    owner to confirm.**
    - **A. The value goes and the answer names it in `dropped` (drafts).** `rewired` holds
      reads alone, and a plain value is none.
    - B. The edit is refused until an operation clears each argument.

### Claude's calls

- The parameter is named `workflow`, as the network tools name theirs `network`, and the
  form is always `form`.
- A node an agent adds without an id gets `buildNodeId`'s id; `set_inputs` puts required
  inputs first; a node with no position goes at the end of the workflow.
- A finished-when test is named `{loop, index}`, zero-based among the loop's tests.
- Version titles say what the tool did; `create_workflow`'s title defaults to "create".
- The version history pages in the tool though the route does not.

## API needs log

Rows the tools find. A rung that finds another adds it here in the same PR.

| # | Need | State | Rung |
|---|---|---|---|
| 1 | An Enum input given as text in `values` (editor API needs row 37) | Missing; a run refuses it, so an agent cannot set one | later |
| 2 | Refusal `position` and `end` (editor row 19) | Missing; the message holds the position | later |
| 3 | A run names `from_run_id`, `up_to` and `from_step_key` (editor rows 14 and 40) | Missing; `get_workflow_run` cannot say a run was a run from a step | later |
| 4 | A rename that writes no version (editor row 42) | Missing over HTTP; Decision 7 B would use the library's `rename` | later |
| 5 | A solve step's record names the solve run it started, so `get_run` reads its log | The record names none. The step's output does (`SolveResult.run_id`): `read_workflow_step_output` answers it in `value`, and `get_run` reads that run's log. Answered | 4 |
| 6 | A tool for `list_saved_step_outputs` | Not offered; parity gap | later |
| 7 | The form of a run whose version no project stores (`get_workflow_run_graph`) | Not offered; parity gap | later |
| 8 | The HTTP start checks `If-Match` before `Idempotency-Key`, so a retry after a save answers 412 | Present over HTTP; the tool checks the key first | later |
| 9 | `ProjectWorkflows.restore_version` and `copy` take no description, so a version an MCP restore or copy writes carries no `build_version_note(ctx)` | Missing; the version takes the warehouse's or the source's description | later |

## Later work

- **The editor follows an agent's writes.** An agent's save is invisible to an open editor
  until the person saves and gets a 412. The network pages follow MCP writes on a
  5-second poll while the `mcp_server` capability is available (`list-poll.ts`,
  `useFollowNetwork`); the Workflows section and the editor would do the same. It is
  frontend work with its own design screens and is not a rung of this epic.

## Left to the builder

- The exact answer fields of each tool, within the shapes above.
- The progress message's wording, and the exact spelling of a source in `rewired`.
- Whether an empty form (`steps: []`) is one `create_workflow` takes; if the check refuses
  it, `create_workflow` requires a form with a step and the guide says so.
- How the edit service raises a placed refusal, as long as it carries the step id and the
  parameter as the check's does.
