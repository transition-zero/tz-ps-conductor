# Component edit rules in the composer design

## Goal and scope

**Goal.** A Python caller of `Network` and the HTTP API get the same result for the same
edit to a component. Issue #819 holds the problem statement and the table of what
`routes.py` held. The architecture assessment in #645 records the same problem as
ARCH-002.

**Scope rules:**
- The HTTP behaviour does not change, except in the one case under "One change on the wire".
- Every scenario in `backend/tests/features` passes with no edit.
- Python has one way to edit a network: the fluent methods of `Network` and
  `ComponentHandle`. The composer gets no second entry point for a batch.

## Decisions

The owner settled these on 2026-10-13.

1. **Interface. Decided:** only the fluent API. A first design added
   `edit_components(network, edits)`, a batch function. It was dropped, because Python then
   had two ways to edit, with two sets of rules. A Python caller has no batch, so the rules
   that exist only for a batch stay with the HTTP batch route.
2. **A boolean in a numeric attribute. Decided:** the composer refuses it for every Python
   caller: `Network.add_component`, `Network.add_or_replace_component`,
   `Network.update_component`, `ComponentHandle.set` and `ComponentHandle.set_curve`.
   Before this change, `p_nom=True` stored `1.0`.
3. **A series in a component body. Decided:** the refusal stays in HTTP. Its reason is a
   wire reason: a component body never shows a series. The fluent API keeps accepting a
   series.
4. **Version titles. Decided:** they stay in HTTP, with the save, which the caller makes.
5. **A curve in `add_component`. Decided:** `add_component` keeps refusing a curve mapping
   and names `set_curve`. Six library scenarios record that contract. The curve split, which
   writes the curves of an HTTP body through `set_curve` and reports refused values and
   refused curves in one error, stays in `routes.py`.

## What changes

- `src/tz_ps_composer/numeric_attributes.py` holds the boolean rule:
  `list_boolean_failures` and the `validate_numeric_attributes` context manager. The
  context manager lists the booleans after the framework's own failures in one error, and
  an attribute that the framework refuses keeps the framework's entry alone.
- Each fluent write method builds first and writes after the check, so a refused call
  changes nothing.
- The HTTP routes use the composer's `list_boolean_failures` and
  `validate_numeric_attributes`. They still check the whole body, because a refused build of
  the values never reaches a curve's breakpoints. They add the raw `NaN` and `Infinity`
  tokens, which are a JSON rule: in Python, `NaN` means unset.

## What stays in HTTP, and why

| Rule | Why it stays |
| --- | --- |
| The batch loop, the operation index, `written_by` | Only a batch has operations. |
| The referrer check against the end state of a batch | Only a batch has an end state other than the last call. `Network.save` still refuses a required reference that names nothing. |
| The test that a batch changed anything | A comparison of the whole document takes 15.5 s on a network of 3,000 generators with 8,760 values each. A comparison by component misses a `ComponentHandle.set`, which changes a component in place. |
| The curve split | See decision 5. |
| The series refusals, the merge patch, a reserved name, a type mismatch, `If-Match` | They are wire rules. |

## One change on the wire

A body that holds a boolean in a value that the framework would otherwise accept, and a
refused curve, lists the boolean first. Before, it listed the curve first: the framework
stored `1.0`, the curve write failed, and the route added the boolean after it.

```text
before: capital_cost - 'capital_cost' is a curve whose x coordinates are not all numbers: ['zero']., p_nom - a boolean is not a number
after:  p_nom - a boolean is not a number, capital_cost - 'capital_cost' is a curve whose x coordinates are not all numbers: ['zero'].
```

No scenario covers this case.
