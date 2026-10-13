# Component edits in the composer design

## Goal and scope

**Goal.** The rules for an edit to a component live in `tz_ps_composer`, not in the HTTP
routes. A Python caller of `Network` and the HTTP API get the same result for the same
edit, and a test reaches the rules with no HTTP request.

Issue #819 holds the problem statement and the table of what `routes.py` held. The
architecture assessment in #645 records the same problem as ARCH-002.

**Scope rules:**
- The HTTP behaviour does not change. Every scenario in `backend/tests/features` passes with
  no edit.
- The composer module uses no HTTP schema from `tz_ps_http/schemas.py` and no URL token.

## Decisions

The owner settled these on 2026-10-13.

1. **Interface. Decided:** one function, `edit_components(network, edits)`, takes a list of
   operations. Each operation is a frozen dataclass.
2. **A boolean in a numeric attribute. Decided:** the composer refuses it for every Python
   caller: `Network.add_component`, `Network.add_or_replace_component`,
   `Network.update_component`, `ComponentHandle.set`, `ComponentHandle.set_curve`, and the
   batch. Before this change, `p_nom=True` stored `1.0`.
3. **A series in a component body. Decided:** the batch refuses, for every caller, a series
   value in an addition or a change, and a change that names an attribute that holds a
   series. A Python caller changes a series through the series API or through `Network`.
4. **Save. Decided:** the caller saves. `edit_components` does not call `Network.save`. The
   version titles, the `If-Match` rules and the `operations[i]` path stay in HTTP.

## Interface

```python
from tz_ps_composer import (
    ComponentAddition,
    ComponentChange,
    ComponentRemoval,
    edit_components,
)

outcome = edit_components(network, [
    ComponentAddition("Generator", "g", {"bus": "b", "p_nom": 10.0}),
    ComponentChange("Generator", "gas", set={"p_nom": 20.0}, clear=("marginal_cost",)),
    ComponentRemoval("Bus", "old", cascade=True),
])
outcome.components   # one per operation: the component as it left it, or None for a removal
outcome.removed      # every component a removal took out, cascades included
outcome.written_by   # (component type, name) -> index of the last operation that wrote it
outcome.has_changed  # the end state differs from the start state
network.save(title="edit 3 components")
```

- The operations apply in order. A later operation reads the network that the earlier
  operations left.
- A refusal raises `ComponentEditRefusedError`. It holds `index`, the position of the
  refused operation, and `cause`, the error that the operation raised.
- A required referrer is checked against the end state. A batch that removes a bus and every
  component that requires it passes.
- `edit_components` reads its operations one at a time. HTTP resolves each URL token just
  before its operation runs, so the first refused operation gives the error.

## All or nothing

A refused call leaves the caller's network as it was.

1. The first pass applies the operations to a copy of the network. A refusal raises here.
2. The second pass applies the same operations to the caller's network.

The copy shares each series value, so its cost is one shallow copy for each component. A
`ComponentHandle` checks its component by identity, so every handle that the caller holds
stays valid after a refusal and after a success.

## Refusals that the caller found first

`ComponentAddition` and `ComponentChange` have a field `refused`, which holds the
`AttributeFailure` entries that the caller found before the call. HTTP puts the raw `NaN`
and `Infinity` tokens there, because they are JSON rules: in Python, `NaN` means unset.

One error holds every refusal of one operation, in this order:

1. the model's failures, in the model's order;
2. the boolean failures and the caller's failures, in the order of their attributes in the
   operation.

An attribute that the model refuses keeps the model's entry alone.

## What stays in HTTP

- the body parse, and `_split_merge_patch`, where `null` clears an attribute;
- `.` and `..` as a component name, and a body type that differs from the path type;
- the raw `NaN` and `Infinity` tokens;
- the `If-Match` order rules;
- the version titles;
- the map from an operation index to `operations[i]`, and from an error to its field.

## One change on the wire

The refusal of a change that names a held series lists the attributes that the change sets,
then the attributes that it clears. Before, it listed them in body order. Only a merge patch
that clears one held series and then sets another shows the change.
