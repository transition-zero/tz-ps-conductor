# The suggested approach: the warehouse answers the write path's reference questions

## 1. Goal

A save of one attribute on one component of a network of 20,001 components costs about
1.3s on the git backend and about 1.6s on PostgreSQL. Issue #2565 measured every stage of
that request. One stage, 0.352s of it, parses every stored component into a pydantic model.
The save needs the whole network for one purpose: to answer three questions about
references.

This design moves those three questions into the `NetworkWarehouse` contract. Each backend
then answers them where its data already sits: with SQL on PostgreSQL, and by reading the
stored document on the git and `NON_VERSIONED` backends. A route can then read the one
component it writes, and still refuse a write the network as a whole makes invalid.

Status: proposed. Section 11 lists the decisions the owner must make before any code.

## 2. What must not change

The owner decided that **a write validates every component of the network, never only the
components it writes** (`backend/CLAUDE.md`, Domain model, 2026-11-26). Three scenarios pin
that behaviour on purpose:

- "A write unrelated to a required reference that names nothing is refused at that
  reference" (`backend/tests/features/component_references.feature`);
- "A delete in a network holding a required reference that names nothing is refused" (the
  same file);
- "A value problem of a component the batch did not write keeps its own location"
  (`backend/tests/features/component_batches.feature`).

This rule is what makes a storage answer necessary. A route that reads one component cannot
answer a question about the other 20,000 in Python. Either the route parses the whole
network, as it does today, or the warehouse answers.

## 3. The three questions

| Question | Who asks it today | What it costs today |
|---|---|---|
| Does this version hold a required reference that names nothing, and where? | `NetworkModel.validate_values` (`libs/tz_ps_models/src/tz_ps_models/network.py:729`), on every save and every solve | a walk over every component of the parsed model, 30 ms to 50 ms, on top of the 0.352s parse that makes the walk possible |
| Does the component an edit names exist in this version? | `edit_components` (`libs/tz_ps_http/src/tz_ps_http/routes.py`), for each operation of the batch | a lookup in the parsed model |
| Which components of this version hold a reference that names a given component? | a delete, through `Network.validate_no_required_referrers` (`src/tz_ps_conductor/network.py:1159`), and a cascade delete, through `Network.list_dependents` (`:1187`) | a walk over every component of the parsed model |

## 4. Measured: storage answers question 1 for about a tenth of the parse

The owner set this gate: if neither backend answers question 1 clearly faster than the
0.352s parse, stop and report. Both answer it in about 25 ms. I measured on one macOS
machine, on a network of 20,000 generators and one bus, with the load average beside each
number.

| What I timed | Median | Load average |
|---|---|---|
| the parse this would replace: 20,001 stored components into pydantic models | 352 ms | 6.1 |
| git: read the 2.9 MB stored document and answer question 1 by scanning it | 24.8 ms | 4.8 |
| git: `json.loads` of that document alone, part of the 24.8 ms | 11.2 ms | 4.8 |
| PostgreSQL: question 1 in SQL, on a version whose keyframe is exact | 25 ms | 7.9 |
| PostgreSQL: question 1 in SQL, on a version 40 changes past its keyframe | 23 ms | 12.7 |
| PostgreSQL: question 2 in SQL (one component, by type and name) | 0.3 ms | 7.9 |

The SQL answered correctly in the test: with one generator's `bus` set to a name no
component holds, the query answered that one row and no other.

### 4.1 The trap this measurement found

**A prepared statement of this shape collapses after five executions.** PostgreSQL plans a
prepared statement for the values it is given up to five times, and then builds one generic
plan for any values. The generic plan for this query is 20 to 30 times slower. On one
connection, 12 executions of the same statement took:

| How the statement ran | Each execution, ms |
|---|---|
| as a prepared statement, the values bound | 45, 36, 35, 37, 36, **847, 1012, 821, 785, 767, 771, 772** |
| with the values written into the statement text | 25, 25, 26, 24, 23, 23, 23, 23, 23, 23, 23, 23 |
| as a prepared statement, with `plan_cache_mode = force_custom_plan` | 25, 25, 25, 26, 25, 25, 26, 25, 24, 24, 26, 25 |

Under load average 15 the generic plan took 9s to 13s for the same query, so the collapse
grows with the load on the machine.

The implementation must therefore write the values into the statement, or set
`plan_cache_mode` to `force_custom_plan` for this statement. Which of the two is a decision
in section 11.

**This is a property of the new query shape, not of the adapter.** I measured 12 repeats of
a real version read on the same connection, on the same network, to check: `get_document`
held 276 ms to 313 ms with no step change, and `list_versions` held about 1 ms. No existing
read collapses, so this design adds the risk and must carry the fix.

## 5. The contract

### 5.1 What the warehouse reads about a framework

A backend reads which attributes can name a component from the framework name the version
already carries, with `build_component_reference_rules`. Three of its own read paths read
the registry by name already (`_run_values`, `_solved_document` and PostgreSQL's `_values`),
and no backend names a framework or holds a rule of its own about what a `bus` attribute
means.

An earlier round of this design had the caller pass the rules with the question. The
argument carried the same value from every caller, through seven signatures, so it is gone
(owner's question, 2026-11-30). The rules are still a value object of plain data:

- the referrer type's name;
- the attribute's name, or the pattern a port family's members match;
- the target type names the value may name;
- whether a catalogue entry also resolves the value (`also_catalogue`, which a Line's
  `type` uses);
- the strength, so a caller can ask for the required references alone.

`tz_ps_models.references` already holds the answer types `UnresolvedReference` and
`Referrer`. Keep them, so the model layer and the storage layer name one thing one way.

### 5.2 The proposed methods

```python
def list_unresolved_references(
    self,
    key: NetworkKey,
    rules: ReferenceRules,
    *,
    version_id: VersionId | None = None,
    strength: ReferenceStrength | None = None,
) -> list[UnresolvedReference]:
    """Every reference of every component this version holds that names no component it
    holds, by the rules given, sorted. With ``strength``, only the references of that
    strength.

    An implementer must not build a ``NetworkModel``: a backend that stores components as
    rows answers with one query, and a backend that stores a document reads that document.
    """

# Not shipped: every delete reads the whole network, so nothing calls this yet. A later
# part adds it with its caller.
def list_referrers(
    self,
    key: NetworkKey,
    rules: ReferenceRules,
    target: ComponentKey,
    *,
    version_id: VersionId | None = None,
) -> list[Referrer]:
    """Every attribute of every component this version holds whose value names ``target``,
    by the rules given, sorted. ``target`` itself is not one of them."""
```

Question 2 needs no new method. `get_document` already takes a `ComponentSelection`, and its
contract already says that a backend storing components as rows must not read the other
components' rows.

Each method needs its async form with the same name, as every port here does, and the rule
is written once on the sync form. The contract suites must cover all three warehouse kinds
and both wrappers, as they do for every other read.

## 6. How each backend answers

### 6.1 The git and NON_VERSIONED backends

Read the stored document and scan the component bodies. This costs what a read costs today,
which the `get_document` contract already allows: a backend that stores a document reads
the document whole. Measured at 24.8 ms for 20,001 components, against 352 ms to parse the
same document into models.

The scan reads each body's attribute by name, out of plain dicts, and tests the value
against a set of the component keys the document holds. It builds no component model.

### 6.2 The PostgreSQL backend

One query, inside the lineage query every row read goes through
(`postgresql._lineage.build_rows_in_version_query`, which the package's own rule requires).
The shape I measured:

- the value rows in the version, joined to the rules by referrer type and attribute;
- where `text_value` is not null;
- with no matching row in the component rows in the version, by target type and name.

The index that serves it already exists: `Index(None, "attribute", "text_value")` on the
`value` table (`postgresql/_schema.py`). The plan I measured used it as a bitmap index scan
and finished the anti-join as a hash right anti join.

The attributes a port family grows (a Link's `bus2`) need a regular expression test rather
than an equality test. I measured that half alone at 17.1 ms, so the two halves together
stay under 45 ms.

## 7. What the write path then does

This is what the code does, for a batch whose operations are all updates of one component
type.

1. Read the components the batch writes, with `get_document` and a selection that names
   them (`ComponentSelection.names`).
2. Read the whole network instead when the version holds a constraint or a derived value:
   each reads whatever components its expression steps to, and no read of part of a network
   can answer that. The same holds for a framework whose own rules read the whole model
   (section 8), and for a type token no framework declares, which the whole-network path
   refuses at the operation that sent it.
3. Apply the operations, and check each written component's own values in Python, as
   `validate_values` does per component today.
4. Ask the warehouse question 1 for the version, for the required references alone, and
   drop the answers about the components this write holds: what the version stores about
   those is what the write is replacing, so reading it would refuse a write for the state it
   is fixing.
5. Walk the written components' own references in memory, and resolve each against the
   components the version holds, which question 2 answers for the few names they target.
   Keep those answers: the warning read after the save must ask storage nothing, or it reads
   a version an unversioned backend may already have replaced.
6. Refuse the write when step 4 or step 5 leaves a required reference naming nothing, before
   anything is written.
7. Save the change. A save of part of a network writes a change to the components it read
   and no other: it refuses to add or remove one (`ComponentsNotReadError`), because it
   cannot say what required a component it removes, and a component it adds may be one the
   version already holds, which a put replaces along with the series that component keeps.

**An earlier draft of this section asked question 1 after the save.** That is wrong: a
refusal must write nothing, and the warehouse cannot roll a write back.

**Question 3 has no caller yet.** Every delete and every cascade reads the whole network, so
the port holds no `list_referrers`: a later part adds it with the caller that needs it,
rather than shipping a method nothing calls.

## 8. The constraint the Calliope framework puts on this

**A Calliope network's save must still hold every component in memory.**
`Framework.list_network_problems` is a whole-network check that `validate_values` calls on
every save. The PyPSA framework does not override it, so it answers nothing
(`libs/tz_ps_models/src/tz_ps_models/framework.py:241`). The Calliope framework does
override it, and its rules read the whole model: the links, the maths, the dimension sets
and the levels (`libs/tz_ps_calliope/src/tz_ps_calliope/rules.py:44`).

Those rules are framework logic, not storage logic, and they cannot move into a warehouse
backend. So this design shortens a PyPSA save, and leaves a Calliope save as it is. A route
needs a way to ask which of the two it holds. Section 11 carries that as a decision.

## 8.1 Where the work of a component write lives

The owner asked for routes that hold no business logic (2026-11-30). A component write now
names its changes and reads the outcome:

- `ComponentEdit` says what a caller wants changed, in the caller's own spelling of the
  component type, and carries no transport type.
- `Project.update_components_from_edits` applies every edit, decides which components the
  check needs, saves once, and answers what changed and what the save warns about.
  `build_components_change_from_edits` stops before the write, for a caller writing series
  in the same version. `build_draft_network` applies them and saves nothing.
- `ComponentEditRefusedError` carries the refusal and the edit it belongs to.

`tz_ps_http` keeps what is its own: the request's shape, the `If-Match` ordering, which
refusal answers 412 against 422, the problem pointers into the request, and the headers.
The batch route, the create route and the delete route go through the one command, which
removes the second copy of the apply step each item route held.

## 9. What this design leaves out

- **The per-component value checks stay in Python.** The parameter loop of
  `validate_values` costs 0.054s at 20,001 components, and it reads one component at a
  time, so the route runs it over the components it writes.
- **No change to the stored format.** The owner decided that the git stored document format
  does not change for speed (`backend/CLAUDE.md`).
- **No search across versions.** These questions are about one version.
- **The `type_from_field` references of a scan.** A Shape's `idx` names a component of the
  type its `component` field holds. The git scan and the SQL both must read that second
  field of the same component. The git scan reads it from the same body. The SQL reads it
  from a second value row of the same component, which is a second join, and I did not
  measure it.

## 10. How to verify

1. Create a project with one network of 20,000 generators and one bus, all generators on
   that bus, each with `p_nom` and `marginal_cost`.
2. Send `POST .../components:batch` with one `update` operation that sets `p_nom` to a value
   the network does not hold.
3. Report the median of at least 6 rounds, wall time and CPU time, for the git backend and
   for PostgreSQL, with the load average beside every number.
4. Run the same batch 12 times on one connection on PostgreSQL, and report each round, so a
   generic plan collapse cannot hide in a median.
5. Keep every scenario of `component_references.feature` and `component_batches.feature`
   green. Those scenarios are the behaviour this design must not change.

## 11. The decisions, and who made them

The owner asked for the work rather than the questions, so each decision below is mine, and
any one of them is theirs to overturn in review.

| Decision | What I took, and why |
|---|---|
| One method for each question, or one for all three | One method each, as the "one read per shape" rule of `libs/tz_ps_datawarehouse/CLAUDE.md` says. Question 2 needed no method: `get_document` with a selection by name answers it. Question 3 has no caller, so the port holds no method for it at all. |
| Where the rules value object lives | `tz_ps_models.references`, beside the answer types, as `ComponentReferenceRules`. The name `ReferenceRules` was taken by `tz_ps_models.expressions`. |
| How the PostgreSQL statement avoids the generic plan | `SET LOCAL plan_cache_mode = force_custom_plan`, not the values written into the statement. The design preferred writing them in, before weighing that a question can carry a caller's component name: that would put a caller's text in a statement. Both measured the same, 23 ms and 25 ms. |
| How a route knows that its framework needs the whole network | `Framework.has_whole_network_rules`, answered by whether the framework overrides `list_network_problems`, so no framework can forget to declare it. PyPSA answers False and Calliope True. |
| Whether the one-component read lands here | Here. The contract change alone changes nothing a user can feel. |

### What the short path changes, which is not in section 2

A batch of updates no longer re-checks the stored values of the components it does not
write. The reference refusal is unchanged, and so is every other batch: a create, a delete,
a rename and a batch sending constraints each read the whole network.

The scenario that pins the whole-network value check, "A value problem of a component the
batch did not write keeps its own location", sends a create, so it still runs the
whole-network path and still passes. The rule in `backend/CLAUDE.md` is broader than what
the short path keeps, and this is the one place the two disagree.
