# Build and edit a workflow as a graph of steps in the frontend

Milestone 8 of the super epic #817. The epic is #1442, which links to this file.

A modeller opens a project in the browser and builds a workflow as a graph of steps. The
palette of steps comes from the step registry of the server, so a step package that the
server installs shows in the palette with no change to the frontend. Each save sends the
whole graph to the server. The server translates it into calls to the fluent API, and
stores the module that the fluent API generates. That module stays the source of truth for
the workflow. The editor keeps the place of each node. During a run, the editor shows the
status of each node and each loop pass.

## Scope

In scope:

- a description of each step's parameters and output in the step registry, and a read of
  the step list over HTTP;
- the step id and the parameter of each builder refusal, so a refusal can sit on its node;
- a check of a workflow that writes nothing, with each refusal placed on its step;
- the layout of the nodes, stored with each workflow version;
- the editor page, with the palette, a graph a modeller can move and select in, a side
  panel for the parameters of a node, a panel for the variables, an editor for conditions
  and loop tests, an editor for an expression, a read-only view of the code, a draft with
  Undo, Save, a Run dialog for the values of the variables, Cancel, and the status of each
  node and each pass;
- the node kinds of milestones 1 and 1c. A node kind that the graph view draws and the
  editor does not edit shows read-only;
- the proving workflow of milestone 1, built in the editor.

Out of scope, and the milestone that adds it:

- a loop over a list: milestone 2. Branches and a collect step: milestone 3. The hourly
  supply study: milestone 6. Each of those milestones adds its node kinds to the editor;
- the preview of a step output, and the save of a step output to the warehouse: milestone 7;
- the note about the plan, and run history by plan: milestone 9;
- pages for the history of a workflow: no milestone yet. Milestone 4 gives these over HTTP;
- an edit of the Python text in the browser: no milestone yet;
- a picker of the component names of a network: no milestone yet. A component type and a
  component name are plain text here;
- two people who edit one workflow at the same time: never;
- WebSockets for run status. The editor polls.

## What the editor needs that the registry does not hold

`StepDescription` holds the name, version, recovery, label, group, description, package,
module and function name. The label, the group and the description are already there, from
milestone 1b. The editor also needs:

- a control for each parameter, which needs the parameter's type;
- the type of the step's output, to offer a reference such as `solve.is_feasible`.

Step parameters have many shapes. `check_predicate` takes a `ComponentId` model,
`update_component` takes `**attributes: Set | Add | Scale`, `solve` takes an enum and a JSON
mapping, `update_constraint` takes one `Set | Add | Scale`, `calculate` takes an expression
in the language of #1197, and `save` takes two keyword-only references of which one must be
given.

### The step vocabulary

`StepValueKind` is a closed list, as the list of plain values is closed, and as
`SolveOptionType` is for solve options:

| Kind | What it is | Where it comes from |
| --- | --- | --- |
| `network` | a network that goes from step to step | `Network` |
| `network_ref` | a reference to a saved network | `NetworkRef` |
| `boolean`, `integer`, `number`, `string` | one value | `bool`, `int`, `float`, `str` |
| `enum` | one of `allowed_values` | an `Enum` that a step module defines |
| `tuple`, `list` | `items` holds the type of each member | `tuple[...]`, `list[...]` |
| `mapping` | JSON, keyed by text | `dict[str, ...]` |
| `attribute_changes` | the `**` parameter of `Set`, `Add` and `Scale` | `**attributes: Set \| Add \| Scale` |
| `bound_change` | one `Set`, `Add` or `Scale` | `bound: Set \| Add \| Scale` |
| `expression` | a text in the language of #1197 | `Annotated[str, OneNumberOver(...)]` |
| `model` | `fields` holds the name and type of each field | a pydantic model |
| `unknown` | every type outside this list | anything else |

`is_optional` marks `X | None`. A `*` parameter, and a `**` parameter that is not attribute
changes, are `unknown`: the editor cannot ask for a name it does not know.

`StepParameter` holds the name, the type, `is_required`, `is_keyword_only`, `has_default`
and `default`. A default that the JSON form cannot hold makes the parameter `unknown`.

**A step's parameters and output are read when a caller first asks, not when the registry is
built.** Every process that reads the registry would otherwise pay for every installed step's
signature, and a solve child reads it under a hard memory limit and never asks. Each
description caches its own answer, so a reader pays once.

`StepDescription.is_editable` is false while any parameter or the output holds `unknown`.
The editor lists such a step and does not add it. A step whose annotations Python cannot
resolve answers no parameter and is not editable, because the registry is built while the
step's module is imported.

### The step list over HTTP

`GET /api/workflow-steps`, tagged `registry`. The server computes the list from
`list_steps()`, and nobody writes it by hand. The `ETag` is a digest of the body, as
`get_framework_measures` does, because the registry has no revision of its own. A second
read with the `ETag` answers 304.

The HTTP layer already answers a step description, keyed by step name, inside a run's graph
read. `WorkflowStepDescription` grows the new fields, so the editor and the run page read
one shape.

The help text is always in the body. The editor is its main reader, so it is not a part
that few readers need.

## The place of a refusal

Each builder error but `NotGeneratedCodeError` is a bare class, and the step id and the
argument are text in the message. So a caller cannot put a refusal on its node.

`WorkflowError` therefore holds `step_id` and `parameter`, both `None` until something sets
them, as `NotGeneratedCodeError` holds a line and a column. A raise sets neither. The checks
that know the place set them through one context manager, `set_refusal_place(step_id,
parameter=None)`, which leaves a refusal that already names a step as it is, so the
innermost place wins. The checks that use it are the argument checks of a step call, the
unique-id check of a block, the builder of a loop, the graph check of each step, loop and
condition, the pass limit of a loop, which also names `max_passes`, and the expression
check. The message of each error stays as it is, so every reader of a message
still reads the same text.

A new `POST /api/projects/{project}/workflows:check` then answers the generated code and
each refusal with its place, as `constraints:check` does for constraints. It writes no
version. The editor calls it after a change, with a short pause, and shows each refusal on
its node and its field through `FieldControl`. The read-only code view comes from the same
answer.

## The layout of the nodes

The code is the source of truth. A layout document sits beside the code of each workflow
version, keyed by step id, and holds the size of each group. The version records the hash of
the layout object, as it records the hash of the code.

The code wins:

- a step with no place gets an automatic place, by the layout rule of milestone 1b;
- a place with no step is dropped at the next save;
- a save with moves only makes a version with the same code hash;
- a restored version brings back its own layout.

The place of a node inside a group counts from the top-left corner of that group. The module
cannot hold the layout as a comment, because the next `write` removes every comment but the
header.

## The editor

### The draft

The draft lives in `localStorage` by project and workflow, as the component draft of a
network does, and it has Undo, as a network draft does. Run is not available while the draft
holds a change, because a run uses the current version.

**The draft keeps the version it was built on, and Save sends that version.** A draft
survives a reload, so another client can save a version while the draft waits in the
browser. The draft therefore records the `version_id` of the version the editor opened when
the draft began, and Save sends that id as `If-Match`, never the id of whatever is current
when the editor reopens. Without that rule the guard would accept the older draft and
overwrite the newer version.

When the editor opens a workflow whose current version is not the draft's version, it shows
a banner: the workflow changed since the draft began. The banner offers two ways out, and
makes neither choice for the modeller:

- **Keep my draft.** The draft becomes the open graph, and its version becomes the current
  one, so the next Save overwrites the newer version. A workflow draft is the whole graph,
  so there is nothing to merge.
- **Discard my draft.** The draft goes, and the editor shows the current version.

A save that is refused because the version moved under it shows the same banner, so the
modeller never loses the draft to a refusal.

### The graph

`FlowGraph`, the React Flow wrapper of milestone 1b, takes an optional editing prop: a place
for each node, a report of a move, a report of a selection, and the accessible descriptions
that a graph one can move in needs. A graph with no editing prop stays read-only, exactly as
it is. `@xyflow/*` is imported only under `src/lib/flow/`, so both forms live in one
directory.

The editor's draft is a `WorkflowForm`, the JSON form that milestone 1b already draws with
`buildWorkflowFlow`. So one builder draws the run page and the editor.

A step id obeys `[a-z][a-z0-9]*(-[a-z0-9]+)*` and is unique across every level of a
workflow. The editor makes ids that obey both rules.

### An expression

An expression field uses the syntax check of `src/lib/expressions`, in `derived` mode, and
shows its refusal on the control through `FieldControl`. The modeller sees a syntax error as
they type, and the check of the whole workflow confirms the shape.

**The field offers no completion.** `ConstraintEditor` on the network page completes a
component type, a component name and an attribute by reading the network it edits. A
workflow names a network variable, which a run pins to a network when it starts, so the
editor has no network to read. A completion over a network therefore needs the modeller to
choose one, which no milestone asks for.

### A run

The editor starts a run of the current version through the route of milestone 5, then polls
`GET /api/workflow-runs/{id}/nodes` and shows the strip of passes. The frontend keeps only
its map from a status to a tone.

An edit during a run makes a new version, and the run continues on its own version. While
the open version is the run's version, the editor shows the statuses on its nodes. When it
is not, the editor shows a banner with a link to the run page, and no statuses. A status
then always belongs to the step that ran.

### No beta gate

Milestone 1b gated every workflow page behind a beta setting, and the owner then removed
beta mode. The pages of this milestone show for everybody.

## Proving it

One committed module, `docs/examples/workflow/raise_gas.py`, is read by two tests. The
proving notebook builds the workflow with the fluent API and asserts that its text equals
that file. The Playwright journey builds the same workflow in the editor, saves it, reads
the stored code back, and asserts that it equals the same file. A change to either side
fails one of the two tests.

## What this milestone leaves to milestones 4 and 5

Milestone 4 (#1438) gives the store of workflow versions, the save with its guard, the
translation of the JSON form into builder calls, and one form of generated code for each
step call. Milestone 5 (#1439) gives the start and the cancel of a run of a stored workflow
over HTTP. Both were open and unbuilt when this milestone started, so these parts of the
design wait for them:

- the layout on a workflow version;
- the check route, and the open and the save of a stored workflow in the editor;
- the Run dialog, Cancel and the statuses on the editor's nodes;
- the proving journey and the proving notebook.

The step description, the step list over HTTP, the place of a builder refusal, the graph a
modeller can move in, the palette with a form for each parameter kind, and the editor's
draft need neither milestone, and build first.
