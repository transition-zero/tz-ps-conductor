# A faster edit over many components

Issue: #3196.

A sheet edit of a network sends one `PATCH` of many component edits. On `elec`, a network
of 43,788 components, that request took 26 s for 8,000 edits, and a save of one value took
between 2.3 s and 6 s. This document says where the time went and what this work changes.

Every number below comes from an unprofiled run on one Mac, against a clone of a store that
holds `elec`. The load average stands beside each number, because the machine runs other
work at the same time. A profiled run is not comparable: `cProfile` about doubles the wall
time and reports a DuckDB aggregate as 9 s where it really takes 0.23 s.

## Cause 1: the apply phase costs the square of the batch size

A batch of updates reads only the components it names, so the network an edit run holds is
about the size of the batch. Two steps of the run then read every component of that network
for each edit:

- `get_component` matched a component among the type's components rather than by key, so it
  listed the type again for every edit. The listing walks every component and normalises
  each `component_type`.
- `_list_values_set_of` walked every value the run had set so far, to find the ones a
  component now names.

Each step costs work proportional to the batch, once for each edit, so a batch of n edits
costs n squared work.

| 8,000 edits of `Generator.p_nom` | whole call | apply the edits | of which the lookups |
| --- | --- | --- | --- |
| before (load 8.2) | 26.13 s | 19.90 s | 16.12 s |

Four times the edits cost about four times the work for each edit: at 1,000, 4,000 and
8,000 edits the apply phase took 1.00 s, 4.66 s and 19.90 s.

## Cause 2: every save works out every figure, and parses the document to do it

A components change stores the parent's document with the change applied, and
`document_without_results` takes the metadata out with the outputs. The figure entries sit
in that metadata, so every save started from no answer and worked out every figure its
framework declares. To read the values a figure needs, the figure step parsed the whole
stored document into the framework's model.

| one `Generator.p_nom` save on `elec` (load 5.3) | before |
| --- | --- |
| whole save | 2.33 s |
| the figure step | 1.50 s |
| of which one parse of the document | 1.19 s |

## The changes

### 1. An index for the component lookup

`_ComponentsByName` holds each type's component keys by name, built from one listing of
that type. A name answers every key the listing held under it, in the listing's order, and
the network answers which of them it still holds, so an update of a component a delete
removed is refused and a name two components of one type share answers the one a scan would
answer. Two casings of one type are one index, because a listing of either answers both.

Each edit then keeps the index true with no rebuild. A create adds its key, because a
created component is the last of its type. A delete takes its keys out, so a create under
that name again takes its own place. A rename moves the key to the new name while that
leaves the component's place among its type beyond doubt, which is one key under the name
it held and none under the name it takes. Any other rename reads the type again, because a
name alone cannot say which of two keys the listing answers first.

A delete that removes what depends on the component reads the components the batch has
already taken out, so that a repeat of the same delete does nothing. That read is by key
as well.

### 2. An index for the values the edits set

`_ValuesSetByComponent` holds every value the edits set, in the order they set them, and by
the component each one now names. The order is what a refusal is reported in. The index is
what a run reads to find the values of one component. A rename moves a component's entries
to the new name, and a delete leaves them naming no component.

### 3. The figure step reads what is outstanding before it builds the values

`list_outstanding_figures` answers the figures that are not already answered under the
same definition hash, and `build_figure_metadata` answers an empty mapping before it builds
any value. Building those values is what parses the document, so a save with nothing
outstanding parses nothing. The PostgreSQL warehouse reads the same answer before it reads
the rows of the version it wrote, which is what it builds a document from, so a save with
nothing outstanding reads none of them.

### 4. A components change carries the answer for a figure it cannot have moved

`find_figure_inputs` answers the component types one figure reads. `build_changed_inputs`
answers every component type a change writes a component of, from the `ComponentsChange`
itself, so every adapter reads one answer. `build_carried_figures` then answers the entries
the child document carries. `document_without_results` still clears the metadata with the
outputs, and the carry puts those entries back.

The PostgreSQL warehouse puts those entries in the new version's metadata, which its own
figure step then keeps and reads no row for.

### Why a type and not one type's attributes

The first form of this answer was the component type and attribute pairs the expression
names, plus the `group_by` attribute. A review found that such a pair cannot bound a
figure, because a framework reads more of a component than the expression names:

- PyPSA counts the components whose `active` attribute is not False
  (`NetworkLookup.iterate_active`). A put that switches a generator off writes `active` and
  no other attribute, so a bound over `p_nom` and `carrier` carried 4 MW of capacity for a
  generator that no longer runs.
- PyPSA reads a written attribute name as the attribute it stores. A Link's `bus` is its
  `bus0` (`build_filter_attributes`), so a change to `bus0` moved no pair named `bus`.

Both read an attribute of a type the figure already reads, so the type bounds them and
nothing else has to be declared, in this package or in a framework. The cost is that a
change to any attribute of a read type works that figure out again. For the two input
figures PyPSA declares today, `Generator.p_nom` and `StorageUnit.p_nom`, that costs none
of the result below: a `Bus.v_nom` save still touches neither type.

## What `find_figure_inputs` refuses, and why

A wrongly bounded figure serves a wrong number for ever, so the answer is None, and the
figure is worked out again, for every figure whose inputs a set of types cannot bound:

- a result figure, whose value a solve reports rather than the document;
- a call, which reaches a measure, a built-in or a reduction over the timesteps, so a
  change to the timestep set or to a run's values moves the figure;
- a step through a reference, as `Generator.carrier.co2_emissions` reads the Carrier, which
  a change to that Carrier moves with no change to any Generator;
- a group key that steps through a reference, which reads a type of its own;
- a filter, which can match on a type the answer does not name;
- an attribute the framework declares nowhere, as a derived value's name is;
- an attribute the framework may hold over time, whose numbers live beside the document;
- an attribute a solve alone reports;
- an expression the parser refuses, which the figure step answers as a refusal rather than
  failing the write;
- an expression whose tree the parser builds and no walk of ours fits the stack for, such
  as a sum of a thousand terms. The parse and the walk sit under one refusal, because the
  figure step refuses a `RecursionError` too, under `RuntimeError`, and a figure it refuses
  must never fail the write that carries nothing for it;
- a framework whose own rules read the whole network, which can answer a figure from
  components its expression names nowhere. Calliope is such a framework;
- a framework that answers no value lookup for its own name, or that refuses to build one.

A framework's own guarantee carries the rest, and no code here can check it: a figure's
rows, their values and their group keys come from the stored attributes of the types the
expression names, and from nothing else the version holds. A components change may replace
the network's custom constraints beside its components, so a figure that read those would
keep a stale number. The `Figure` docstring in `tz_ps_models` states the guarantee and
names what a framework overrides to refuse every figure of its own.

A grouped figure needs no further answer. The group a row falls in is the reading
component's own value for the `group_by` attribute, such as the `carrier` the Generator
names, so a change that moves a row between groups writes an attribute of a type the figure
reads. A rename of the Carrier itself moves no row: the Generator still names the old text,
and a rename that cascades arrives as a put of each Generator.

Only a write whose whole content is the components change carries anything. A write that
writes series with it is not bounded by the types of that change: it writes values the
change is silent about, so it carries nothing and the figure step answers it.

A parent entry that holds no number is not carried. Such an entry is a refusal of the
version that wrote it, such as a reference naming nothing, and the child may hold what that
version refused. Carrying it would keep the refusal for as long as the network is edited.

Two component types that differ only in casing are one type here, because a network answers
a component under any casing of its type.

## The result

Every pair below ran on the same code over its own clone of the store, at a load average
between 5.4 and 7.9, and each number comes from a run with no profiler. The before run of
an edit batch puts the two scans back in place of the indexes, and the before run of a save
makes `build_carried_figures` answer nothing, so each pair differs in one step alone. Each
run writes a value the store cannot already hold, because a save that writes the number it
already holds measures a save that changes nothing.

| `elec`, one `PATCH` of `Generator.p_nom` edits | before | after |
| --- | --- | --- |
| 1,000 edits, whole call | 2.49 s | 2.37 s |
| 4,000 edits, whole call | 5.86 s | 3.76 s |
| 8,000 edits, whole call | 17.62 s | 6.27 s |
| 1,000 edits, apply the edits | 0.33 s | 0.19 s |
| 4,000 edits, apply the edits | 3.04 s | 0.87 s |
| 8,000 edits, apply the edits | 12.90 s | 1.44 s |

| `elec`, one save of one value | before | after |
| --- | --- | --- |
| `Generator.p_nom`, whole save | 2.18 s | 1.97 s |
| `Generator.p_nom`, the figure step | 1.42 s | 1.21 s |
| `Bus.v_nom`, whole save | 2.28 s | 0.73 s |
| `Bus.v_nom`, the figure step | 1.51 s | 0.00 s |

A batch of `Generator.p_nom` edits moves the figure over `Generator.p_nom`, so its figure
step still parses the document. The carry saves the other input figure's work. A
`Bus.v_nom` save moves neither input figure, so it loses its whole figure step, the parse
with it.

The apply phase now grows about as fast as the batch: four times the edits cost four times
the work, not sixteen times.

## What this leaves undone

- **A figure's number depends on which side of the write worked it out, where two
  components of one type under two casings share a name.** A figure is worked out from the
  model a caller holds, where it holds one, and from the stored document otherwise. The
  framework reads each type's components by name, and the model holds them in the order the
  caller added them while the document holds them in the order of their keys, so the two
  sides keep a different one of the two components. Two saves of one content therefore
  store two numbers, which this change does not add. It does make the number that is
  stored last longer: a carried answer stands until an edit of a type the figure reads,
  where every edit worked it out again before. No write path makes such a document, because
  a framework refuses a component of a type it does not declare, and a load keeps one. To
  close it, the framework's lookup must answer both components of the name or refuse the
  network, which is about 20 lines in `tz_ps_pypsa.network_lookup` and a test for each
  side.
- **A carried answer now outlives a fix to the code that works a figure out.** The carry
  keeps an entry under the hash of the figure's own definition, which covers its text and
  neither the registry's defaults nor the engine. Before this change every edit worked
  every figure out again, so a fix reached a network at its next edit. Now it reaches one
  only when an edit touches a type that figure reads. To close it, the hash must cover what
  works the figure out, which is a decision for the owner: a new hash input makes every
  stored entry outstanding once, and the filling job then answers each of them.
- **The apply phase now costs about three component copies for each edit.** A profile of
  8,000 edits shows no step that grows with the batch and no single step above a fifteenth
  of the phase. The work is `pydantic.main.model_construct`, called three times for each
  edit, and the change mark each copy builds. To cut it, a component must be copied and
  marked another way, which is a change to `ComponentModel` and a decision for the owner.
  About 60 lines in `tz_ps_models.component` and the edit run, plus a test for each mark.
- **A narrowed parse for the figures that are outstanding.** The figure step could parse
  only the component types the outstanding figures read. On `elec` a parse of the
  Generators alone measured 0.56 s against 0.99 s for the whole document, so it would save
  about 0.4 s of a 1.97 s `Generator.p_nom` save. It needs every type a figure reads to be
  known exactly, including the types a built-in formula names, and a figure bounded wrongly
  then serves a wrong number rather than a slow one. About 80 lines in
  `tz_ps_expressions`, plus a fallback to the whole parse for a narrowed parse the
  framework refuses, and a test for each figure shape.
- **An incremental grouped figure.** A change that moves one row of a grouped figure could
  add its delta to the parent's rows rather than reading the whole network. It would remove
  the parse from a `Generator.p_nom` save too, and it needs the row cap and the
  `other_rows` total to be reworked. A new module of about 200 lines.
- **A shared figure answer for the other save forms.** A series change, a timesteps change
  and a constraints change each clear the metadata in the same way. Only a components
  change carries its answers now.
