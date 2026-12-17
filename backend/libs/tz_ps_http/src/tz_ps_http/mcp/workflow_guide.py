"""Each worked form in the guide passes check_workflow, as ``test_mcp_reference.py``
pins."""

from __future__ import annotations

import json
from typing import Any, Final

WORKFLOWS_URI: Final = "conductor://workflows"

_LOAD_CHANGE_SOLVE_SAVE: Final[dict[str, Any]] = {
    "name": "dearer-gas",
    "variables": [
        {"name": "base", "type": "NetworkRef", "framework": "pypsa"},
        {"name": "factor", "type": "float", "default": 1.5},
    ],
    "steps": [
        {"kind": "step", "id": "load", "step": "workflow.load", "input": {"$var": "base"}},
        {
            "kind": "step",
            "id": "raise-gas-cost",
            "step": "workflow.change",
            "keywords": {
                "component_type": "Generator",
                "name": "gas",
                "marginal_cost": {"$scale": {"$var": "factor"}},
            },
        },
        {"kind": "step", "id": "solve", "step": "workflow.solve"},
        {
            "kind": "step",
            "id": "save",
            "step": "workflow.save",
            "input": {"$output": "solve", "attributes": ["network"]},
            "keywords": {"as_new_version_of": {"$var": "base"}},
        },
    ],
}

_LOOP_UNTIL: Final[dict[str, Any]] = {
    "name": "raise-gas",
    "variables": [
        {"name": "base", "type": "NetworkRef", "framework": "pypsa"},
        {"name": "step_mw", "type": "float", "default": 20.0},
    ],
    "steps": [
        {"kind": "step", "id": "load", "step": "workflow.load", "input": {"$var": "base"}},
        {
            "kind": "loop_until",
            "id": "raise-loop",
            "max_passes": 10,
            "on_limit": "stop",
            "body": [
                {
                    "kind": "step",
                    "id": "try-solve",
                    "step": "workflow.solve",
                    "keywords": {"on_infeasible": "continue"},
                },
                {
                    "kind": "finished_when",
                    "condition": {"$output": "try-solve", "attributes": ["is_feasible"]},
                    "value": {"$output": "try-solve", "attributes": ["network"]},
                },
                {
                    "kind": "step",
                    "id": "add-gas",
                    "step": "workflow.change",
                    "input": {"$loop_input": {}},
                    "keywords": {
                        "component_type": "Generator",
                        "name": "gas",
                        "p_nom": {"$add": {"$var": "step_mw"}},
                    },
                },
            ],
        },
        {
            "kind": "step",
            "id": "save-feasible",
            "step": "workflow.save",
            "keywords": {"as_new_version_of": {"$var": "base"}},
        },
    ],
}

_LOOP_CONTINUE: Final[dict[str, Any]] = {
    "name": "raise-gas-to-a-limit",
    "variables": [{"name": "base", "type": "NetworkRef", "framework": "pypsa"}],
    "steps": [
        {"kind": "step", "id": "load", "step": "workflow.load", "input": {"$var": "base"}},
        {
            "kind": "loop_until",
            "id": "raise-loop",
            "max_passes": 5,
            "on_limit": "continue",
            "body": [
                {
                    "kind": "step",
                    "id": "try-solve",
                    "step": "workflow.solve",
                    "keywords": {"on_infeasible": "continue"},
                },
                {
                    "kind": "finished_when",
                    "condition": {"$output": "try-solve", "attributes": ["is_feasible"]},
                    "value": {"$output": "try-solve", "attributes": ["network"]},
                },
                {
                    "kind": "step",
                    "id": "add-gas",
                    "step": "workflow.change",
                    "input": {"$loop_input": {}},
                    "keywords": {
                        "component_type": "Generator",
                        "name": "gas",
                        "p_nom": {"$add": 20.0},
                    },
                },
            ],
        },
        {
            "kind": "step",
            "id": "save-last",
            "step": "workflow.save",
            "input": {"$output": "raise-loop", "attributes": ["value"]},
            "keywords": {"as_new_version_of": {"$var": "base"}},
        },
    ],
}

_FUNCTION_AND_CALL: Final[dict[str, Any]] = {
    "name": "two-top-ups",
    "variables": [{"name": "base", "type": "NetworkRef", "framework": "pypsa"}],
    "functions": [
        {
            "name": "top-up",
            "parameters": [
                {"name": "net", "type": "Network"},
                {"name": "mw", "type": "float", "default": 10.0},
            ],
            "steps": [
                {
                    "kind": "step",
                    "id": "top-up-change",
                    "step": "workflow.change",
                    "keywords": {
                        "component_type": "Generator",
                        "name": "gas",
                        "p_nom": {"$add": {"$param": "mw"}},
                    },
                }
            ],
            "result": {"$output": "top-up-change", "attributes": []},
        }
    ],
    "steps": [
        {"kind": "step", "id": "load", "step": "workflow.load", "input": {"$var": "base"}},
        {"kind": "call", "id": "first-top-up", "function": "top-up"},
        {"kind": "call", "id": "second-top-up", "function": "top-up", "arguments": {"mw": 25.0}},
        {
            "kind": "step",
            "id": "save",
            "step": "workflow.save",
            "keywords": {"as_new_version_of": {"$var": "base"}},
        },
    ],
}


def _write_form(form: dict[str, Any]) -> str:
    return f"```json\n{json.dumps(form, indent=2)}\n```"


WORKFLOW_GUIDE: Final = f"""# Conductor workflows

A workflow is a list of nodes that a run carries out in order. get_workflow answers it as
its form: the JSON below. The form is what a tool reads and writes; the Python module a
version stores (get_workflow with with_code) is the same workflow, read-only.

{WORKFLOWS_URI}/steps lists every step this server can run, with the type of each
parameter and of its output. {WORKFLOWS_URI}/variable-types lists the types an input may
take, and {WORKFLOWS_URI}/parameter-types the types a function's parameter may take.

## The form

- `name`: the workflow's name in its project.
- `variables`: the workflow's inputs, each `{{"name", "type", "framework"?, "default"?}}`. An
  input with no default comes before any input with one. A `NetworkRef` input names a
  network and the framework it is built on.
- `functions` (absent when there are none): each `{{"name", "parameters", "steps",
  "result"}}`.
- `steps`: the nodes, in the order they run.

## Nodes

Every node but a finished-when test has an `id`, unique across the workflow and every
function.

- `step`: `{{"kind": "step", "id", "step", "input"?, "keywords"?}}`. `step` names a step of
  the catalogue. `input` gives its first parameter, and `keywords` the others by name.
- `call`: `{{"kind": "call", "id", "function", "input"?, "arguments"?}}` calls a function of
  the form. `input` gives the function's first `Network` parameter, and `arguments` the
  others by name.
- `condition`: `{{"kind": "condition", "id", "condition", "then", "otherwise"}}` runs one of
  two lists of nodes. Either list may be empty.
- `loop_until`: `{{"kind": "loop_until", "id", "max_passes", "on_limit", "body"}}` runs its
  body again until a finished-when test in it holds. At `max_passes`, an `on_limit` of
  `stop` ends the run as not converged, and `continue` goes on to the nodes after it. A
  loop with `continue` gives a result wrapping `value` and `is_converged`, also when it
  converges, so a node after it reads `{{"$output": "<loop id>", "attributes":
  ["value"]}}`, as the worked form "A loop that goes on after its limit" does. A loop
  with `stop` gives its `value` directly.
- `finished_when`: `{{"kind": "finished_when", "condition", "value"}}` stands in a loop
  until's body and has no id. When `condition` holds, the loop ends and gives `value`.
- `for_each`: `{{"kind": "for_each", "id", "start"?, "items", "body"}}` runs its body once
  for each item of `items`, carrying a network from one pass to the next from `start`. Inside
  its body, `{{"$loop_item": {{}}}}` reads the current item.

## Reading by position

A field a node leaves out reads by position: a step's first parameter, a call's network
and a for each's `start` take the output of the node above, and the first node of a
block takes what flows into the block. A loop until's body starts from what flows into
the loop, and on every later pass from its last body node. A function's `result` names
what it gives back.

## Values

A value is a plain JSON value, written for the parameter's type in the step catalogue, or
one of these:

- a read: `{{"$var": "<input>"}}`; `{{"$output": "<node id>", "attributes": [...]}}`, which
  reads a field of that node's output, or the whole output with no attributes;
  `{{"$param": "<parameter>"}}` inside a function; `{{"$loop_input": {{}}}}` and
  `{{"$loop_item": {{}}}}` inside a loop; and in a finished-when test
  `{{"$previous": {{"$output": ...}}}}`, the same read on the pass before, and
  `{{"$pass_number": {{}}}}`. `$previous` wraps an `$output` read and nothing else.
- a test: `{{"$compare": {{"left": a, "operator": "<", "right": b}}}}`, whose operator is one
  of `<`, `<=`, `>`, `>=`, `==` and `!=`; `{{"$all": [...]}}`, `{{"$any": [...]}}` and
  `{{"$not": test}}`.
- arithmetic: `{{"$subtract": [a, b]}}`, `{{"$divide": [a, b]}}` and `{{"$abs": a}}`.
- a change of a component's value: `{{"$set": v}}`, `{{"$add": v}}` and `{{"$scale": v}}`.

## Functions and calls

A function's steps read its parameters with `$param` and no input of the workflow. Its
first `Network` parameter is what a call gives by `input` or by position, and a parameter
with a default may be left out of a call's `arguments`.

## Checking a form

check_workflow answers the module a save would store, or the one refusal it would
answer, with its `location` in the form, the `step_id` and the `parameter`. It writes
nothing.

## Saving a form

create_workflow stores a new workflow from a form, under the form's `name`. save_workflow
stores a form as a new version of a workflow, and the form keeps the workflow's `name`:
rename_workflow renames it, and copy_workflow stores one of its versions as a new
workflow. restore_workflow_version stores an earlier version's code on top.

Every write but create_workflow, and a copy that names its `version_id`, takes
`expected_version_id`: the `version_id` you last read. It is refused, naming the current
version, when the workflow has moved on since, so read it again rather than write over
another person's save. copy_workflow of the current version requires
`expected_version_id`; with `version_id`, leave `expected_version_id` out or send the
same id. Each write that succeeds stores one version, even a save of the
form you read; a form the check refuses saves nothing. A write answers its version and,
when it fits, the form it stored.

## Editing part of a workflow

edit_workflow changes nodes, inputs and functions without the whole form. Its `operations`
apply in order, so a later one sees what an earlier one did, and they are checked once and
saved as one version. A refusal of any of them saves nothing.

- `add_node`: `{{"op": "add_node", "node": {{...}}, "position": ..., "readers": "follow"}}`.
  `node` is any node as the form writes it, an If or a loop with the nodes inside it. Leave
  an `id` out, at any level, to have one built; the answer's `ids` gives the id of each node
  an operation put in, and the form those of the nodes inside it. Give an `id` to each node
  that another node reads by name: a built id gets a number where its name is taken, and a
  read of the plain name then reads the node that has it already.
- `update_node`: `{{"op": "update_node", "id": ..., "set": {{...}}, "clear": [...],
  "new_id": ...}}`. `set` writes the fields it names, and `keywords` and `arguments` keep each
  key you leave out. `clear` takes a field out: `{{"field": "input"}}` makes a node read by
  position again, and `{{"keyword": "<name>"}}` or `{{"argument": "<name>"}}` goes back to the
  parameter's default. Null in `set` is the value null, not a cleared field. `new_id` renames
  the node in every read of it.
- `move_node`: `{{"op": "move_node", "id": ..., "position": ..., "readers": "follow"}}`.
- `duplicate_node`: the same with `position` optional. The copy goes after the original, with
  new ids, and reads what the original reads. A loop until and an empty branch of an If are
  the exceptions: neither has a field to name a read in, so a copied loop until starts from
  what stands above the copy, and a copied If's empty branch gives that out. A copy in another
  loop or function, of a node that read the loop's input or the parameter by position, needs an
  `input` in the same edit, and so does a copy of a node that reads nothing, below another
  node.
- `remove_node`: `{{"op": "remove_node", "id": ...}}`. An If or a loop goes with every node
  in it.

A finished-when test has no id, so update_node, move_node and remove_node take
`"test": {{"loop": "<loop until id>", "index": 0}}` in place of `id`. `index` counts that
loop's tests from 0, as the operations before left them. `set` then takes `condition` and
`value`. To add one, send a `finished_when` node to add_node with a position in the body of
the loop until; `ids` gives its `{{"loop", "index"}}`. A loop until holds exactly one test by
the end of the edit. To replace one, update it, or remove the old one first and then add the
new one: a new test above the old one takes its index, so a removal of index 0 after the add
would remove the new one.

A position is `{{"after": "<node id>"}}`, `{{"before": "<node id>"}}`, `{{"start": <block>}}` or
`{{"end": <block>}}`. A block is `"workflow"`, `{{"function": "<name>"}}`, or
`{{"frame": "<node id>", "branch": ...}}`, whose branch is `body` in a loop and `then` or
`otherwise` in an If.

The operations on inputs and functions stand in the same list:

- `set_inputs`: `{{"op": "set_inputs", "inputs": [...]}}`. `inputs` is the whole list as the
  form's `variables` writes it, so an input you leave out is removed. To rename one, give
  its new `name` and the old one as `renamed_from`, which renames it in every read. The
  inputs with no default are put first.
- `add_function`: `{{"op": "add_function", "name": ..., "parameters": [...], "steps": [...],
  "result": ...}}`, as the form writes a function. Add its calls with add_node.
- `update_function`: `{{"op": "update_function", "name": ..., "new_name": ...,
  "parameters": [...], "result": ...}}`. Each field you leave out stays. `parameters` is the
  whole list, with `renamed_from` as in set_inputs, and a parameter you leave out goes from
  every call too. Change its steps with the node operations, which take a node of a function
  by its `id`.
- `remove_function`: `{{"op": "remove_function", "name": ...}}`, once no call uses it.

Put `set_inputs` and `update_function` before the operations that give values to what they
add or change, because a value is read by the type that its parameter has at that point. To
give a function a required parameter, send update_function and then, in the same edit, an
update_node with the argument for each call.

A parameter that changes its place keeps what each call gives it, so a call needs no update: a
network that the call read by position is written as its argument, and `pinned` names it. A
first node of the function that names no input keeps its parameter in the same way, written as
its input. A loop until and an empty branch have no input to hold it, so put a node that reads
it above them. A first node whose parameter is gone needs an input. A call gives a new first
`Network` parameter nothing until you say so: set or clear the call's `input`, or give the
parameter by name, after the update_function.

A removed input or parameter that something still reads is refused: update its reader in the
same edit, or send `renamed_from` if you renamed it. A definition does not take the name of a
removed one that is still read. A removed parameter takes what each call gave it: `rewired`
names each read that goes and `dropped` each plain value. Functions cannot call each other in
a circle. A function's `result` reads a node by name, so to remove that node, set another
`result` with update_function in the same edit.

What an edit does to the reads around it:

- A node put between two joins the chain: the node below reads it by position. Send
  `"readers": "keep"` to pin the node below to what it read before. A loop until has no input
  to pin, and neither has the empty branch of an If or the end of a loop's body or of a
  branch, so `keep` is refused there.
- A node that leaves its place, removed or moved, leaves the node below what it read, or the
  plain value it held as its input. Where the place does not give that already, the edit
  writes it into the node below; a node put directly above that one later in the same edit is
  read in its place. A node that takes no input read nothing there, so removing or moving it
  hands nothing on, and neither does an If whose branches each start with such a node or with
  one that names its input. The node below then needs an input, also after later operations of
  the edit: set or clear its `input`, move it, or add a node in that place. Until then
  `"readers": "keep"` above it is refused, and a node that reads it gets nothing from it when it
  leaves too.
- A moved node that names no input reads what stands above its new place.
- To replace a node, add the new one after it and then remove the old one, in one edit. The
  new node takes what the old one read, and the node below reads the new one.
- A read by name of a removed node is refused: update its reader in the same edit. An input
  that names the node just above it counts as a read by position.
- Any other read that would change in a node you did not name is refused, with what to do
  instead. An update that sets and clears nothing does not name its node, and a rename alone
  does not either.

The answer's `rewired` names each read of a node or an input that changed, with what it `was`
and is `now`; null is a side that reads neither, and a changed plain value is not listed.
Where both sides would read the same, such as the `$loop_input` of two loops, each also names
its `loop` or its `function`. A read of a removed input or parameter whose name another one
now has is written `"<name> (removed)"`. `pinned` names each input the edit wrote out, with
the read or the plain value it wrote. `dropped` names each plain value that a call gave a
parameter you removed, as `{{"node", "parameter", "value"}}`, and is left out when there is
none. A loop's `carry` is what each pass passes on, and an If's `branch` what it gives out.
restore_workflow_version undoes an edit.

## Running a workflow

run_workflow starts a run of a workflow's current version and answers at once; the run
goes on in Conductor. `version_id` is the `version_id` you last read, and a start is
refused when the workflow has moved on since. `values` gives each input by name, as
JSON: a `NetworkRef` input as `{{"project", "name"}}`, which the run takes at the
network's current version. An input left out takes its default. One workflow has one run
in progress, and a second start is refused, naming the live run. With an
`idempotency_key`, a retry of the same call answers the first run, even after the
workflow has moved on, as long as it sends the same `version_id`.

get_workflow_run reads a run, and its `wait_seconds` waits for the run's end. Its `steps`
count the nodes the run recorded and hold each failed, infeasible or not converged node
with its detail; `with_nodes` adds the status of every node, including a node an If
skipped and one the run has not reached. list_workflow_run_steps lists what the run
recorded, and list_workflow_runs finds a run whose id you do not hold.
cancel_workflow_run stops a run before its next step.

A run from a step starts from a step of an ended run of the same workflow, and reuses what
that run recorded before the step: send `from_run_id` and `from_step_key` together, with the
key from list_workflow_run_steps on that run. An input left out takes that run's value.
`solve_params` left out takes that run's, and `{{}}` clears them.

read_workflow_step_output reads the first rows of one step's output, as the editor's Output
tab shows them: `value` holds its plain values, and `tables` each network it holds. A
solve step's `value` holds the `run_id` of its solve, whose log get_run reads; a save
step's names the network version it wrote, whose results get_results_summary reads. A step
that did not end with an output has none: get_workflow_run with `with_nodes` says whether
the step ran, and list_workflow_run_steps gives the detail of a step the run recorded,
which for a failed solve may name its solve, and get_run reads that run only then;
otherwise the recorded failure is the answer. A response too large for the server skips the
tables that do not fit, in order, and leaves out the last rows of the rest, and `is_cut`
says so; `tables_omitted` names the skipped tables as far as the response has room. A
run's outputs are deleted a cache time after their last read; run the workflow again to
read them.

## Step keys

`up_to` names the step, the pass or the loop a run stops after, by its step key; the run
then ends `stopped`. `from_step_key` and read_workflow_step_output take a key too. A key
is built from the form, so you can name one before any run has recorded it:

- a node's key is its id, preceded by `<loop id>/<pass>/` for each loop around it and by
  `<call key>/` for each call around it, as `top-up-loop/2/top-up/add-gas-change`;
- a loop's key is its id, and a pass's key is `<loop id>/<pass>`, counting passes from 1;
- an If adds nothing to the keys of the nodes in its branches, and has no key of its
  own, so no run stops after an If: name the last node before it, or a node in a branch;
- a step inside a function has a key only under a call of it.

A pass number is checked against the passes the loop takes when it starts.

## Worked forms

Load a network, change it, solve it and save the solved network:

{_write_form(_LOAD_CHANGE_SOLVE_SAVE)}

Add gas until the solve is feasible, then save what the loop gives:

{_write_form(_LOOP_UNTIL)}

A loop that goes on after its limit, then saves the last pass's network from the loop's
`value`:

{_write_form(_LOOP_CONTINUE)}

A function and two calls of it:

{_write_form(_FUNCTION_AND_CALL)}
"""
