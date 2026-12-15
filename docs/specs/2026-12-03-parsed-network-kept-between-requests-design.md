# The parsed network kept between requests

Status: in progress. **Every decision below was taken without the owner**, who asked for
the work to go on unattended and to review the decisions afterwards.

## Why

A value query costs about the same whatever formula it carries. A bare count of 72 Link
components and a formula over 26,803 generators both take about the same time, so the cost
is not in the formula.

Measured on the `Demo/elec` network, which holds 26,803 generators, 5,392 buses, 6,692
lines, 3,000 loads, 72 links and 8,760 timesteps. Ten repeats, warm, on a machine carrying
other work, so read the proportions rather than the absolute seconds.

| Stage of one value query | min | median | max |
| --- | --- | --- | --- |
| Read the stored document | 0.061 | 0.072 | 0.196 |
| Build the version's values | 1.332 | 1.473 | 2.018 |
| Count 26,803 generators | 0.049 | 0.054 | 0.063 |
| Add up `Generator.p_nom` by carrier | 0.446 | 0.504 | 0.832 |
| Add up `Load.p_set` by timestep | 0.798 | 0.860 | 1.336 |

Building the version's values is 1.47 of the 1.60 seconds a count takes, which is 92% of
it. Over HTTP the same count answered in 1.78 to 1.91 seconds, so the request's own
overhead is 0.2 to 0.3 seconds and the build is about 77% of what the user waits for.

Inside that build, over five repeats: parsing the document into a `NetworkModel` takes
1.458 to 1.492 seconds, finding the value lookup takes 0.000 to 0.011, and building the
snapshot weightings takes 0.000. So **the whole fixed cost is one parse of one document.**

A profile of the parse alone, inflated about four times by the profiler, so again read the
proportions: 43,788 components, and of the total, `parse_component` takes 78%, validating
362,259 attributes takes 31%, and dropping each solve output takes 18%.

The warehouse already caches the document's JSON, keyed by the git commit that holds it,
so the second read of a document costs 0.072 rather than 0.227 seconds. Nothing caches the
parse, so the parse costs the same on every request, warm or cold.

**This matters most on the visualisation tab, which fires ten charts at one version.** Ten
charts pay the parse ten times.

## 1. What is kept

**Decided: the parsed `NetworkModel`, not the `VersionValues` around it.** The lookup, the
weightings and the metadata together cost 0.011 seconds, and the values object closes over
readers bound to one request's project and version. The model is the whole cost and the
only part worth keeping.

## 2. What makes an entry stale

**Decided: the key is the version, with the network's creation time beside it.** The key
is the project, the network name, the network's creation time and the version id. Within
one network nothing can make an entry stale, because a version id names one set of
components that no write changes: a component change makes a new version with a new id. A
test proves that: a query, a component added, then the same query, which must answer the
new total.

A version id does not name one network on its own. A PostgreSQL version id is the
version's own number, and each new network starts again at 1. A delete frees the name,
because it only clears the network's project. A network deleted and imported again under
the same name would therefore hold a key the old network already held, and the charts of
the new network would answer the old network's numbers with no error at all. The record's
creation time never moves, and it differs for the new network, so it separates the two.

Two cases are refused a key rather than trusted:

- A document read with a component selection holds a part of that version under the
  version's own id. Nothing tells it apart from the whole network, so it is never kept.
- A network in memory with no stored version, which a workflow `calculate` step and a
  draft preview both read. Those paths parse as they did before.

**A reader must not change the model it gets back.** Three paths read it: a value query,
a derived value's results and a reference preview. None of them changes it today, and the
class says so. This is the one rule a later change could break.

## 3. How many are kept

**Decided: one.** A parsed model of `Demo/elec` holds about 110 MB, measured as the growth
in peak resident memory, from a document of 16.9 MB. One entry is therefore a large object
and two are a problem.

One entry serves the case that pays: a tab of ten charts reads one version, so the reads
after the first find it. The tab runs two charts at a time, so the first two both miss and
both parse. The entry is dropped before the next parse starts, and no local
holds it either, so the cache never adds a second model to the one a parse builds. A test
proves the ordering: the document of the second version reports, as its parse starts,
whether the first version's model is still held. Two requests at once still hold a model
each, which no cache can prevent.

The entry does stay in memory after the request that filled it ends. About 150 MB
therefore sits under every other peak in the API process, an import, a `get_network` or an
export included. That is the standing cost of keeping it.

**Decided: a network of more than 60,000 components is parsed on every read.** At the
measured 2.5 KB a component, that bounds the entry at about 150 MB. `Demo/elec`, at 43,788
components, fits. A larger network is read as it was before, which is slow rather than
wrong. This follows the warehouse's own parsed document cache, which parses a document
larger than its whole budget on every read.

The count is a weaker bound than the bytes the warehouse's own cache counts. 2.5 KB a
component is one PyPSA network's figure. A network whose components each hold many values
costs more for each component, so such a network can pass the count and still hold more
than 150 MB.

The bound is a module constant, as the cell limit it replaces was, and not a config key.

## 4. Where it lives

**Decided: at the composition root, in the slot that the evaluation lock held until
this series of changes deleted it.**
`ProjectFactory` is built again for every HTTP request, so a cache it owned would never be
read twice. `get_parsed_networks()` in `dependencies.py` answers one per process, and
`clear_dependencies()` drops it, as it drops the object store.

`Project.build_factory(warehouse, staging_space, parsed_networks)` takes it as a third
argument. The argument defaults, because a factory of its own cache is a working default,
so no test call site changes.

## 5. The seam in the code

`build_version_values` took the document and parsed it. It now takes the parsed model, and
`parse_version_values` beside it takes the document and parses it. The two callers that
hold a network in memory call `parse_version_values`. The value query path calls
`build_version_values` with the model the cache answered.

## What it is worth

Each chart read twice in a row, the medians of three repeats, in seconds. The kept column
is a chart whose version is already parsed, which every chart of a page but the first is.
Measured on `Demo/elec`, so the numbers carry the same load caveat as the table above.

| Chart | Parsed network kept | Not kept | Saved |
| --- | --- | --- | --- |
| A count of 72 links | 0.07 | 1.47 | 1.40 |
| A count of 26,803 generators | 0.11 | 1.97 | 1.87 |
| Capacity by carrier | 0.70 | 1.98 | 1.27 |
| Demand over time | 1.11 | 2.49 | 1.38 |

So the fixed cost of about 1.4 seconds goes from every chart after the first. The lightest
chart, a count, answers 21 times faster. The heaviest of the four answers 2.2 times
faster. A whole page of ten charts, measured apart from this table, took 45 seconds
unkept and 31 kept, because the nine charts after the first no longer parse.

## What this leaves undone

- The parse itself is untouched. Validating 362,259 attributes and dropping each solve
  output are 31% and 18% of it, so a first read is as slow as it was.
- A second version read in the same session parses again. A cache of two entries would
  cost another 110 MB for `Demo/elec`, which is why it holds one.
- The availability chart still fails, for a reason this work does not touch. See section 15
  of `2026-12-03-engine-parity-in-storage-design.md`.
