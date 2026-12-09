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
- the editor page, with the step browser, a canvas of cards in one column, a pane for the
  parameters of a node, a strip for the variables, an editor for conditions and loop tests,
  an editor for an expression, a read-only view of the code, a draft with Undo, Save, a Run
  dialog for the values of the variables, Cancel, and the status of each node and each
  pass;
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
read. `WorkflowStepDescription` grows the new fields, so every reader of a step reads one
shape.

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

The code is the source of truth, and the editor stores no layout of its own. The canvas
lays a workflow out from the order of its nodes, in one column, with a frame drawn around
the body of each loop, condition and branches step. `buildColumn` in
`features/workflows/layout.ts` does that work, and the modeller moves a step by moving it
in the list, not by dragging it on a plane.

## The editor

### The draft

The draft lives in `useWorkflowDraft`, a persisted store keyed by project and workflow, and
it has Undo. It is not in the query cache: the cache holds the saved version, and a draft
that read from the cache would lose every edit on a refetch.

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

### The canvas

The canvas is plain HTML, not a graph library. Each step is a card in one column, and a
loop, a condition or a branches step is a frame that holds its body. A node kind the
contract adds needs a row in `FRAME_ICONS` and in `useFrameWords` before the canvas can
draw and name it.

### An expression

An expression on a node is the same `ExpressionEditor` the network pages use, in its
`inline` variant on the node and its `block` variant in the larger box that Alt+Enter
opens. The modeller sees a syntax error as they type, and the check of the whole workflow
confirms the shape.

**The box takes a framework, not a network.** The network pages give the editor the network
they edit, so it offers that network's component names. A workflow names a network
variable, which a run pins to a network when it starts, so there is no network to read. The
editor gives the box the framework of that variable instead, and the box then offers the
framework's functions, measures and component types, but no component name. An input with
no network chosen yet names no framework, and its boxes offer nothing.

### A run

The editor starts a run of the current version, then polls the run's nodes and shows the
status of each step and each loop pass on the canvas. The frontend keeps only its map from
a status to a tone and a word.

**The dock is the one place that answers a run.** There is no separate run page. The dock
lists the runs of the workflow, and for the run it shows gives the step that failed, its
reason, and the date the run is kept until.

An edit during a run makes a new version, and the run continues on its own version. While
the open version is the run's version, the editor shows the statuses on its nodes. When it
is not, the editor marks the steps that changed and shows no status on them.

### No beta gate

Milestone 1b gated every workflow page behind a beta setting, and the owner then removed
beta mode. The pages of this milestone show for everybody.

## Proving it

One committed module, `docs/examples/workflow/raise_gas.py`, is read by two tests. The
proving notebook builds the workflow with the fluent API and asserts that its text equals
that file. The Playwright journey builds the same workflow in the editor, saves it, reads
the stored code back, and asserts that it equals the same file. A change to either side
fails one of the two tests.

## What this milestone leaves to a later one

- **A function**, which lets a workflow define a step once and call it from many places.
  It needs a `call` node in the contract and in the workflow library.
- **A picker of the component names of a network**, which needs the modeller to choose a
  network for a variable that a run has not pinned yet.
- **An edit of the Python text in the browser.**
