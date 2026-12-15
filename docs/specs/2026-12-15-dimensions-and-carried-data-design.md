# Dimensions, carried data and solver runtimes: proposal and design

This document proposes how Conductor stores networks whose values differ by a named dimension, such as PyPSA stochastic scenarios and investment periods. It also covers carried data and solver runtimes for Sienna and GenX. It has four parts:

1. **Proposal.** The direction, the evidence, the work packages and the decisions for the owner.
2. **High-level design.** The concepts, the rules and what changes in each part of the code.
3. **Low-level design.** Types, schemas, routes, the steps and the gates.
4. **Data model.** Entity-relationship, class and sequence diagrams.

How to read it:

- **Status.** The owner has not yet answered the decisions in section 12 of the proposal. The designs assume the recommendation in each row. Every new name is a proposal (decision D15). The storage recommendation is provisional until the trial build of section 7 of the proposal reports.
- **Section numbers.** Each part numbers its own sections from 1. A reference with no part named, such as "section 2.6", is to the same part. A reference to another part names it, such as "section 12 of the proposal" or "LLD section 2.6".
- **Baseline.** This work read `main` at commit `819ac10` on 2026-12-10. Check a cited path or line against the current `main` before you rely on it.

## Part 1: Proposal

This part asks the owner to approve a direction and to answer the decisions in section 12. Parts 2 to 4 describe the build under the recommended answers.

Abbreviations: OEO is the Open Energy Ontology. WP is a work package. GPL is the GNU General Public License. CVaR is conditional value at risk, the measure PyPSA uses for risk. MCP is the Model Context Protocol, through which an AI client calls Conductor.

### 1. The request

Conductor cannot store three kinds of network today:

- a PyPSA network with stochastic scenarios or investment periods;
- a Sienna network, which ten open pull requests add;
- a GenX input folder, and later frameworks such as TIMES and oemof-solph.

The proposal changes three things in the shared code and keeps the rest:

1. **Dimensions.** A network declares named dimensions, such as stochastic scenarios and investment periods. A value can differ by the labels of a dimension.
2. **Carried data.** A version keeps the parts of a network file that Conductor does not model, and writes them back unchanged. The Sienna pull requests build this. The proposal extends it to PostgreSQL, to export and to GenX.
3. **Solver runtimes outside the process.** The Sienna pull requests add one for Julia. GenX reuses it.

The proposal does not rename Conductor's types to OEO terms. Section 8 gives the reasons.

### 2. The immediate concern: stochastic scenarios

**PyPSA.** PyPSA's stochastic form has two stages. PyPSA decides capacity once for all stochastic scenarios, and decides operation for each. A network declares a dimension named `scenario`, with a weight for each label. The weight is the probability. An attribute keeps its plain value. Where one stochastic scenario differs, the attribute also holds a value for that label. Conductor builds the PyPSA network with every label expanded, solves once, and stores the results for each label. WP2 delivers this.

The backend and the Python library need WP0, WP1 and steps 1 to 8 of WP2. Section 10.1 sets this out as the first milestone. The app also needs a design from the design team.

Limits of the first release, on a network with stochastic scenarios:

- no custom constraints, power flow or fix methods (D19);
- shadow prices as PyPSA reports them (D18);
- a read of a result by its plain name, and any measures query, must name a stochastic scenario (D8);
- no expected value across stochastic scenarios (section 13);
- no value for the three built-in figures that read results (D40).

**Sienna.** Sienna has no stochastic scenarios across a network. Its `Scenarios` and `Probabilistic` types are forecasts on one series. The Sienna pull requests carry them unchanged and do not solve with them. Nothing in this proposal changes that.

**GenX.** GenX has no stochastic optimisation. Its stages are investment periods, not uncertain outcomes.

**Later frameworks.** TIMES has states of the world with probabilities, arranged as a tree over stages. The dimension mechanism can hold labels with probabilities. A tree needs more data for each label, which the design does not yet cover.

The mechanism is general by design. This work tested it on PyPSA only. Investment periods use it too, and GenX stages will.

### 3. Where Conductor is today

Read from `main` at commit `819ac10` on 2026-12-10.

| Fact | Evidence |
|---|---|
| A value is identified by component type, component name and attribute. A series adds a snapshot index. | `backend/libs/tz_ps_models/src/tz_ps_models/series_table.py:15-42` |
| Calliope stores a value with extra indexes as an attribute named `family[dimension=label,...]`. The rule is in the Calliope package. | `backend/libs/tz_ps_calliope/src/tz_ps_calliope/attribute_names.py` |
| The Sienna pull requests use the same spelling for named series. | branch `issue-996-sienna-runtime`, `backend/libs/tz_ps_sienna/src/tz_ps_sienna/series.py` |
| Conductor refuses a PyPSA file with investment periods, with a designed message. | `backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/statics.py:816-820` |
| A PyPSA file with stochastic scenarios fails with a raw `ValueError`. | This work ran Conductor's import on files that PyPSA 1.4.0 wrote |
| The PyPSA coverage notes list both as gaps. A modeller can build stochastic scenarios only by hand. | `docs/examples/pypsa/COVERAGE.md`, gaps 4 and 5 |
| Expressions, results and the frontend assume two axes: components and time. | `backend/libs/tz_ps_models/src/tz_ps_models/run_result.py:117-119` |
| An older desktop app must still read data that a newer app wrote. | `backend/CLAUDE.md`, "Do not change the git backend's stored document format to make a save faster" |
| Every framework shares one display vocabulary for component types and attribute groups. | `TypeGlyph`, `TypeSection` in `tz_ps_models/component.py`; `ParameterGroup` in `tz_ps_models/parameter.py` |

### 4. What the frameworks need

| Data shape | PyPSA 1.4.0 | Sienna | GenX 0.4.6 | TIMES 4.9.9 | oemof-solph 0.6.8 | Mechanism proposed |
|---|---|---|---|---|---|---|
| Several uncertain outcomes in one solve | Scenarios with weights | Forecasts on one series | None | States of the world | None | Dimension |
| Investment periods or stages | A period on each snapshot | None | One input folder for each stage | Milestone years | Experimental | Dimension |
| A value indexed by a named set | Port numbers | Named series | Policy numbers, fuels | Region, commodity, currency | Bus | Indexed attribute name (exists) |
| Data Conductor does not model | `meta` | Most of the document | Settings and policy files | Switches in the control file | Custom properties | Carried data |
| Solver in another language | No | Julia | Julia | GAMS | No | Solver runtime |

Findings that shaped the plan. This work checked each one by running PyPSA or by reading the source named.

- **A PyPSA stochastic scenario changes scalars as well as series.** PyPSA forbids some attributes from differing, such as `bus` (`pypsa/constants.py:26-56`).
- **PyPSA lets each investment period hold its own snapshots,** with different labels and different counts.
- **PyPSA does not write the risk preference to a file.** A network reloaded from NetCDF has none.
- **Three Conductor defaults fail on a PyPSA stochastic network:** the sparse Kirchhoff builder, `assign_all_duals` with a global constraint, and custom constraints.
- **GenX needs no "component exists for only some stages" feature.** GenX links capacity between stages by resource position (`GenX.jl/src/multi_stage/dual_dynamic_programming.jl:337-343`), so GenX needs the same resources in every stage folder. The one multi-stage example has them.

### 5. The proposal

#### 5.1 Dimensions

A network holds an ordered list of dimensions. A dimension has a name, a role and ordered labels. A label has a short key, a display name and data, such as a probability. A framework declares which dimensions it supports.

A dimension attaches to data in one of two ways:

- **To values.** An attribute keeps its plain value and can also hold a value for one label. Conductor stores the value for a label as its own attribute, spelled as Calliope spells an indexed value: `marginal_cost[scenario=high]`. A label with no value of its own uses the plain value.
- **To snapshots.** Each snapshot belongs to one label. The time axis stays one ordered list. This is how PyPSA holds investment periods.

A stochastic scenario attaches to values. A PyPSA investment period attaches to snapshots.

#### 5.2 Carried data and attachments

Adopt the attachment and carried-data design of the Sienna pull requests, and add:

- storage in the PostgreSQL warehouse, which the pull requests leave out;
- access for the export process, which today builds a network without attachments;
- the same mechanism for GenX settings and for the GenX tables that Conductor does not yet model.

#### 5.3 Solver runtimes

Adopt the runtime launcher, the run directory protocol and the process-group handling of the Sienna pull requests. GenX uses the same launcher with its own image.

#### 5.4 The Sienna pull requests

The ten pull requests are 568 to 731 commits behind `main`. The project has changed its name since. `main` now builds file writing, solve preconditions and import in another way. The work is a re-implementation on `main` that uses the pull requests as its reference. Section 9 of the low-level design lists what each part takes and what changes.

#### 5.5 Frontend

The frontend needs editors for stochastic scenarios and investment periods. It also needs a way to choose a label, and a way to give one label its own value. It reads which dimensions exist from the framework description. Eleven frontend files branch on the framework's name today, and the import panel accepts only `.nc` files. Both must change before Sienna or GenX reach the app. The design team decides every control.

### 6. Answers to the design questions

**Extra dimensions.** Investment period and stochastic scenario become dimensions (section 5.1). Forecast start time, look-ahead step and percentile exist only on Sienna forecast series. Options: model them as dimensions on one series; or carry them. Recommendation: carry them, as the Sienna design decided, until Conductor solves with forecasts. A limit applies: when a modeller edits a series, a carried forecast of it is no longer consistent with it.

**A component that exists for part of a dimension.** Options: an existence attribute that the framework reads; a stored set of labels for each component; one network for each label. Recommendation: the first. PyPSA already uses `build_year`, `lifetime` and `active`. GenX needs nothing. No framework in scope needs more.

**Lists of references, and links that carry a number.** Options: a new list value kind; an invented component with two references; a numbered attribute family; carried association tables. Recommendation: no new value kind now. Sienna's association tables stay carried data. GenX policy columns such as `Min_Cap_2` are a numbered family. A list value kind waits for a framework whose lists a modeller must edit.

**Indexed attribute name or real dimension.** A network declares a dimension when its labels apply across the network and carry data. An index that belongs to one attribute family, such as a carrier, stays in the name only. Both use one spelling.

**A term for one uncertain outcome inside one solve.** Options: "stochastic scenario", "realisation", "outcome". Recommendation: "stochastic scenario", always in full. PyPSA says "scenario", and Conductor shows framework terms. The OEO defines "scenario" as statements about a possible future and has no class for this meaning, so the two do not clash.

**The proof.** Section 9.

**Questions for the owner.** Section 12.

### 7. The central decision: how Conductor stores a value for a label

| Option | What changes in storage | Other cost |
|---|---|---|
| A. The label is part of the attribute name | No stored input value changes form. The network document gains optional keys. Measures gain one column. | Shared code must understand names: component classes, expressions, version comparison, the grid, drafts. Each member name of a component type is its own parquet partition. |
| B. A coordinate column beside the attribute | The series table that the warehouse and every solver share, parquet files, PostgreSQL value rows and their identity. 58 source files outside tests under `backend/libs` and `backend/src` name `SeriesIdentity`, `SERIES_COLUMNS` or `timestep_index`. | Conductor must read old parquet files and new ones for ever. |
| C. One network for each label | Nothing | Not possible: one solve needs every stochastic scenario. |

The table below compares A and B against the same requirements. This work built and measured parts of A. It assessed B by reading the code and did not build it.

| Requirement | A. Label in the attribute name | B. Coordinate column |
|---|---|---|
| Effective-value query | A member and the plain value are two attribute names. A read with a label takes up to two partition reads, and a fallback for each component. | All labels of an attribute are in one partition. The fallback is one filter in one read. |
| Several dimensions | A name holds one pair for each dimension. Shared code needs an order rule, and a rule that members of one attribute name the same dimensions. | One column for each dimension, or one column of pairs. No name rules. The first form changes the columns again for each new dimension. |
| Partition growth | One partition for each member name: at most attributes times labels for a component type. A second dimension multiplies that. The measurement had 13 partitions for one attribute with twelve labels. | Constant. Each file gets larger. |
| Validation | Rules parse names. Component classes must accept bracketed names. Conductor checks a key against the network at save and at solve. | A coordinate is data, so a check compares a column with the dimension. A scalar for a label needs a new structure in the document, because the component body is keyed by attribute. |
| Future frameworks | Fits a dimension with tens of labels. An index with many labels, such as TIMES region by year by commodity, gives many names and long folder names (limit 255 bytes). | Fits an index with many labels. |
| Stored result size | One partition for each output attribute and label, each with its own file overhead. Not measured on a solved network. | Fewer, larger files with a coordinate column. Not measured. |
| Stored data and older apps | No stored input changes form. | Every warehouse, each solver and the handover change. Conductor reads two parquet forms for ever. |

Recommendation: A, confirmed by a short trial build (the spike) before the rest of WP1. A fits when a dimension has tens of labels. This work has not checked how many stochastic scenarios real PyPSA networks hold. B is the stronger form if a framework in scope needs an index with many labels.

The Calliope design chose the indexed name. It also said to revisit "a dimensioned parameter in `tz_ps_models`", which is option B here, when a third framework needs the same thing. The owner must consider whether that time has come. The same design noted that an earlier change had retired dimensioned data. It also noted that the option "changes the storage format for every framework" (`docs/specs/2026-10-01-calliope-framework-design.md`, decision 3).

Reasons to recommend A:

- Two framework packages already store values this way. Option A makes one rule shared.
- Option A leaves stored inputs, series files and the series columns as they are.
- This work expects the same changes in expressions, reads, API and frontend under both options. It did not design option B in detail.

The cost of A is real: component classes, the expression planner and the measures table each change. The low-level design lists them.

The spike is step 1 of WP1. It takes one PyPSA network with stochastic scenarios, 8,760 snapshots and twelve labels. It solves it through the git and PostgreSQL warehouses. It runs on one named machine. On each warehouse it first measures the same network with no labels, as the baseline.

It reports:

- save time and load time;
- peak memory of import, save, load and query, measured apart from the solve;
- time and peak memory of the solve, beside a direct PyPSA solve of the same network;
- stored size of the inputs and of the solved results;
- stored size after ten versions, each made by one scalar edit, through each save path;
- open files during a save;
- for the B prototype, which holds the same inputs and results in parquet files with a coordinate column: write time, peak memory, file count and stored size;
- one effective-value query in both forms: A through the warehouse, and B on the prototype's files;
- the partition count with a second dimension of three labels.

Before the spike, the owner sets the limits that A must pass (D34). Each limit is on a figure that depends on the storage form:

- save and load time;
- memory outside the solve;
- query time;
- open files;
- stored size.
 Solve time and solve memory depend on the optimisation problem. They are the same under A and B, and they inform the label limit (D9).

Stored result size is part of the storage comparison. A and B hold the same number of result values. The stored bytes can differ: A has more files, B has a coordinate column, and compression and git history treat the two forms differently. This work has not measured that difference.

The B prototype is not a second warehouse. It writes the same inputs and results to parquet files with a coordinate column, outside Conductor. It measures write time, memory, file count, stored size and the query for that form. It does not measure a save through a warehouse or git history. A failure of A against a limit therefore starts a fuller investigation of B. It does not switch the recommendation by itself.

The recommendation of A is provisional until the spike reports. The spike compares A and B on the requirements above. It cannot show that either fits a framework that nobody has loaded into Conductor.

### 8. OEO base types

Recommendation: do not make them the stored types.

- An exact round trip needs the framework's own type and attribute names. It never reads a generic type.
- Conductor already has a shared display vocabulary (section 3).
- The mapping is not one to one. A PyPSA `Link` is both a grid link and a transformation unit.
- The OEO has no label for a reserve product or an investment period. Its "bus" is a road vehicle (`src/ontology/edits/oeo-physical.omn` in OEO 2.15.0); "grid node" is the nearest term for an electrical bus.
- The Sienna design rejected generic roles as "a hand-maintained mapping" (decision 3 of `docs/specs/2026-10-20-sienna-framework-design.md` on the Sienna branches).

One benefit remains: an OEO identifier on each component type would help data publication and any later conversion. That is an optional annotation in a framework's registry. Recommendation: add it when a feature needs it.

### 9. Evidence

| Check | Result |
|---|---|
| PyPSA 1.4.0, run with HiGHS: file layout, stochastic scenarios with periods, results, statistics, risk preference, power flow, custom constraints | The findings in section 4 and section 8 of the low-level design |
| Conductor's PyPSA import, run on those files | Stochastic file: raw `ValueError`. Multi-period file: designed refusal. |
| Storage of member series through Conductor's own git warehouse: 200 components, 8,760 snapshots, on a framework that accepts any attribute name | With no labels: save 0.7 s, 10 MB. With four labels (1,000 series): save 2.7 s, 49 MB. With twelve labels (2,600 series): save 4.6 s, load 3.1 s, 62 MB of series files and 128 MB with git's own copy, 13 partitions. A later save of one changed scalar, through the Python library, took 3.9 s and added 53 MB. |
| The cause of that growth. The same network, one scalar edit on a loaded network, saved twice through the Python library | With twelve labels: 55 MB, then 45 MB, all in git objects. With no labels: 4.9 MB, then 3.2 MB, on series that take 4.9 MB. The library writes every series file again. In a run with four labels, 13 of the 16 series files had different bytes after the second save, though no series had changed, so git kept 13 new objects. The growth follows the series a network holds, with or without members. |
| GenX proof. A script read each input folder of the eleven example systems (thirteen folders) into components, attributes, series and carried files. It wrote the CSV files from that structure and compared them with the originals as parsed tables. | No difference. 93 CSV files were held as components and series: resources, fuels, variability, policy assignments. 59 system and policy tables were held as plain columns. 79 other files (settings, `README.md`, `Run.jl`) were carried. |
| GenX multi-stage example: the three stage folders compared | Only `CO2_cap.csv` and `Demand_data.csv` differ. |
| Sienna proof. The pull requests' own reader, framework and writer, run on their `c_sys5` fixture | 25 components of 5 types, 3 series, 48 snapshots. The written document equals the original for every component and table. Two listed differences: the order of components in a list, and the spelling of a timestamp. The series file's datasets are equal. |

Limits of this evidence:

- The storage measurement used random numbers and no PyPSA solve. It did not measure PostgreSQL. The spike of section 7 covers both.
- A component edit over HTTP uses `Project.update_components`, whose docstring says it writes no series. This work did not measure that path.
- The GenX proof held every value as text, so it did not test number spelling. It read each stage folder as its own network. It did not read the nine files at the top of the multi-stage example. No example holds time-domain-reduction results. It does not load the result in GenX.
- The Sienna proof covers one small fixture, which holds five of the thirteen component types, and no solve.
- This work derived, from the code, what an older app does with a network that has dimensions. It did not try it.
- "Ten open pull requests" comes from the branches and pull request references in the repository, not from GitHub's own list.
- This work searched one release of the OEO, 2.15.0.

### 10. Work packages

| Package | Content | Needs |
|---|---|---|
| WP0 | Refuse a stochastic PyPSA file with a designed message | Nothing |
| WP1 | Shared code: the spike, naming rule, dimensions, effective values, warehouses, expressions, measures, API, client library, Python library | D1 to D16, D22, D23, D34 to D43, D45 |
| WP2 | PyPSA stochastic scenarios, from import to export, and the frontend for them | WP1; D17 to D20, D24. Its frontend steps also need the design of section 9 of the high-level design. |
| WP3 | PyPSA investment periods | WP1; D3, D12 |
| WP4 | Sienna on `main`, in seven parts | D14, D25 to D28, D33, D44. Parts 4a, 4c and 4e also need steps 2 and 4 of WP1. |
| WP5 | GenX file format | WP1; part 4a of WP4; D21, D25, D29, D30 |
| WP6 | Frontend reads framework facts in place of the framework's name | Nothing for its first step, which lists the facts and any capability names for the owner |
| WP7 | GenX solver runtime | WP5; part 4e of WP4; D29 |

WP0 and the first step of WP6 can start now.

#### 10.1 First milestone: PyPSA stochastic scenarios in the backend

The milestone is WP0, WP1 and steps 1 to 8 of WP2. It answers the immediate concern for the HTTP API, the Python library and the MCP tools. It needs no Sienna, GenX or frontend work.

The work after it, in four separate lines:

- the frontend for stochastic scenarios (steps 9 to 13 of WP2), after the design epic;
- investment periods (WP3);
- Sienna (WP4), which needs steps 2 and 4 of WP1 and no other part of the milestone;
- GenX (WP5, then WP7), after part 4a of WP4.

WP6 is not needed for PyPSA stochastic scenarios to work in the app. Three files are in both the WP6 list and the WP2 frontend list: `expressions/names-check.ts`, `networks/installed-capacity.tsx` and `statistics/utils.ts`. The package that changes one of them second merges the first change. WP6 is needed before Sienna or GenX reach the app.

#### 10.2 Completion gates

Section 13.1 of the low-level design lists the checks this work has not made, by work package. A package is not complete until each of its gates passes, or the owner accepts a stated limit.

### 11. Risks

| Risk | What reduces it |
|---|---|
| Stored size increases with labels. Results increase most: every output attribute is stored for every label (D39). | A limit on labels in config. The spike measures a solved network. |
| A reader that ignores labels shows a plain value as if it were the answer. | The low-level design lists every reader by name. |
| An older desktop app opens a network with dimensions. | It fails to load that network with a validation error. Conductor stores a network without dimensions as today. D7 adds a designed refusal for apps built after this work. |
| PostgreSQL keeps no measures today, so measures for each label reach git and JSON only. | Stated in the designs. Outside this work. |
| PyPSA marks parts of its stochastic feature as planned. | Exact pin of PyPSA, and a test for each PyPSA limit that Conductor mirrors. |
| The Sienna work discards two ports and two migrations of the pull requests. | Re-implement in the order of the low-level design. Keep the pull requests' tests. |
| GenX is GPL-2.0, and its example folders are GPL files. | D29: legal review before anyone copies a registry or a test fixture from GenX. |

### 12. Decisions for the owner

The designs assume the recommendation in each row. "LLD" is the low-level design.

#### Storage and behaviour

| No. | Decision | Options and what each means | Recommendation |
|---|---|---|---|
| D1 | How Conductor stores a value for a label | Section 7 | In the attribute name, confirmed by the spike |
| D2 | What an attribute holds when it varies | (a) A plain value, plus a value for each label that differs. A new label needs no copying, and one edit writes one value. (b) One value for every label and no plain value. Every edit must write all labels at once. | (a) |
| D3 | Investment periods | (a) Each snapshot names its period, on one time axis. This holds every PyPSA file whose periods are in order. (b) A period is a label on series over one shared set of snapshots. Conductor would refuse PyPSA files whose periods hold different snapshots. | (a) |
| D4 | What identifies a label | (a) A short key that never changes, plus a display name of any text. A rename changes no stored value. (b) The text itself, escaped inside names. A rename rewrites every value of the label. (c) The text itself, with spaces and reserved characters refused. PyPSA accepts those characters. | (a) |
| D5 | Which value is the plain value after an import | (a) The first label's value; other labels are stored where they differ. (b) The most common value, which stores fewer values but matches no single label. Either gives the same network on export. Under (a) the plain value depends on the order of labels in the file, and a later edit to it changes every label that has no value of its own. The import result therefore names the label that supplied the plain values, and the frontend names the labels that an edit to a plain value changes (section 9 of the high-level design). | (a), with those two behaviours |
| D6 | A change to dimensions and the results of the version | (a) It clears results, as any input edit does. (b) Results stay, and can then disagree with the inputs. | (a) |
| D7 | Reading newer data | (a) Conductor leaves a new key out when unused, and the document lists the features it needs, so an app built after this work can refuse by design. (b) Additive keys only: a later app also fails with a validation error. Under both, an app released before this work fails to load a network with dimensions. | (a) |
| D8 | A read that names no label | Three cases. A raw read returns what the network stores: plain input values, and each label's value under a name that holds the label. Every output is stored that way (D39), so a raw read returns outputs with their labels. A network file export writes every stochastic scenario. An effective read asks for a result by its plain name: an output attribute, a measure or a derived value. The options are for the effective read: (a) Conductor refuses it and asks for a label, on every network with stochastic scenarios. (b) Conductor refuses it only where an attribute has values for labels and no plain value. A query then works or fails by whether the results are equal in every stochastic scenario. (c) It returns a probability-weighted value, which hides the stochastic scenarios. | (a) |
| D9 | The label limit | Two parts. Whether to limit: (a) a config value; (b) no limit, so a file with many labels can fill the disk. How the frontend learns it: a capability reports it, which widens the rule that a capability carries only choices. | (a), reported by a capability; the spike informs the number |

#### Terms

| No. | Decision | Options and what each means | Recommendation |
|---|---|---|---|
| D10 | Term for one uncertain outcome in one solve | "stochastic scenario"; "realisation"; "outcome". The glossary avoids "scenario" alone. | "Stochastic scenario", always in full |
| D11 | Terms for the mechanism | "dimension"; "label", with its "key" and "display name"; "role"; "coordinate" (one dimension and one label); "member" (an attribute's value for a coordinate); "plain value"; "effective value"; "network dimension" and "attribute index"; "value dimension" and "snapshot dimension". Section 3 of the high-level design defines each. "Coordinate" could be confused with a map position; "index" is the alternative. | As listed |
| D12 | Glossary entries for time | "Investment period" as a new entry; the glossary lists "period" under words to avoid for Snapshot. The Snapshot entry says no two snapshots are the same; with periods that holds only inside a period. | Add the entry and change the rule |
| D13 | The glossary's "port family" | (a) Add "attribute family" for any attributes a component gains, and keep "port family" for numbered ports. (b) Widen "port family", as the code already uses it. | (a) |
| D14 | Term for the length of a snapshot | The Sienna pull requests call it "resolution", which the glossary now uses for chart grouping. Options: "snapshot length"; "step length". | "Snapshot length" |
| D33 | "Export" or "Write" | `main` says export in routes and code. The glossary on the Sienna branches says "Write" and lists "Export" under words to avoid. | Export |
| D15 | Names of new types, attributes of types, routes, config values and packages | The LLD proposes each name. The root `CLAUDE.md` asks the owner to choose a convention before it is built. | The owner confirms the names of a step before that step starts |

#### PyPSA

| No. | Decision | Options and what each means | Recommendation |
|---|---|---|---|
| D16 | Measures with stochastic scenarios | (a) One set for each label, never added across labels. (b) Expected values only: a modeller cannot see one scenario. | (a) |
| D17 | Where Conductor holds the PyPSA risk preference | (a) Solve parameters on the run. (b) An input on the network. A PyPSA file cannot hold it in either case. | (a) |
| D18 | Shadow prices in a stochastic result | PyPSA reports each stochastic scenario's shadow prices multiplied by its weight. (a) Store as PyPSA reports and say so in the attribute's description. (b) Divide by the weight: results then differ from PyPSA's own. | (a) |
| D19 | PyPSA features with stochastic scenarios in the first release | For each: (a) refuse in the first release; (b) build support first, which delays WP2. Custom constraints: Conductor's code fails on them. Power flow: PyPSA fails. The two methods that fix capacities or dispatch from a result: PyPSA supports them, Conductor's code is untested. Shadow prices with a global constraint: PyPSA fails, so Conductor would solve without them and warn. | (a) for each |
| D20 | Attributes whose labels PyPSA does not use one by one | PyPSA applies the strictest capacity limit, the smallest growth limit and the first stochastic scenario's line impedance. (a) Store the values and warn at solve. (b) Refuse the file. | (a) |

#### API and frontend

| No. | Decision | Options and what each means | Recommendation |
|---|---|---|---|
| D21 | Meaning of an exact round trip | (a) Equal parsed content, and an equal network when the framework loads the file. The tests list byte differences. (b) Equal bytes, which no framework writer gives. | (a) |
| D22 | API spelling | (a) A repeated `coordinate` query parameter, as other multi-valued parameters are; `PUT .../dimensions` with a `dimensions:check` route, as constraints have. (b) A batch route of operations, as components have. | (a) |
| D23 | A hand-written name parser in the client library | `frontend-sdk/CLAUDE.md` makes any hand-written module there a decision. Without it the frontend cannot build or read a member's name. | Add it, with test cases shared with the backend |
| D24 | Where a modeller chooses a label | (a) One choice for each open network view. It cannot show two stochastic scenarios side by side. (b) A choice on each page or chart. The design team draws either. | (a) first |

#### Sienna

| No. | Decision | Options and what each means | Recommendation |
|---|---|---|---|
| D25 | A network file made of several files | (a) Files or a folder in place for the Python library, and one `.zip` for HTTP import and export. (b) A second part in the import request, as the pull requests have; export over HTTP then needs another design. | (a) |
| D26 | Checks before a Sienna solve | The pull requests add a separate list of solve problems. `main` has method preconditions, which the methods route already reports. (a) Use preconditions, extended so a framework can give a detail, and check carried data in the solver. The modeller sees every reason in the list of methods, before a run. (b) Keep the separate list: two mechanisms answer "can this run", and the modeller sees some reasons only when a run is refused. | (a) |
| D27 | The ten Sienna pull requests | (a) New pull requests on `main`; the ten close as superseded. (b) Merge `main` into each, as the root `CLAUDE.md` asks for a pull request under review. The branches no longer form one sequence. | (a) |
| D28 | Sienna on PostgreSQL | The pull requests store no attachments, snapshot length or id counters there. Store all three before Conductor offers Sienna on PostgreSQL. Attachment content: (a) in a table, up to the 256 MB limit for a version; (b) in the object store, which today holds only temporary solve files. | Store first; (a) |

#### GenX and other frameworks

| No. | Decision | Options and what each means | Recommendation |
|---|---|---|---|
| D29 | GenX licence | A registry needs attribute names and defaults that exist only in GPL-2.0 source and documentation. The examples are GPL files. (a) Legal review before WP5 starts. (b) Start WP5 on invented fixtures and a hand-written registry, and review before release. | (a) |
| D30 | Scope of the first GenX format | Resources, fuels and variability are editable. Other tables are carried and not editable. Time-domain-reduction results are not written, so GenX rebuilds them. A multi-stage folder is refused if a resource file, a policy assignment file or the multi-stage data file differs between stages. The alternative for each is to wait until Conductor models it. | As listed |
| D31 | OEO | Section 8 | Optional annotation, later |
| D32 | Frameworks for the fit test | This work read TIMES and oemof-solph; section 11 of the high-level design records the fit. | Confirm, or name others |

#### The spike, and behaviours the designs assume

| No. | Decision | Options and what each means | Recommendation |
|---|---|---|---|
| D34 | Limits for the spike of section 7 | The owner sets them before step 1 of WP1. All figures are for the test network on each warehouse, on one machine, against the no-label baseline. Proposed limits for A: a save under 30 seconds; peak memory of import, save, load or query under twice the baseline; a value query for one label no slower than twice the same query with no labels; no failure from open files; stored inputs and results no more than twice the size of the B prototype's files. Each depends on the storage form. If A fails a limit, the next action is a fuller investigation of B, because the prototype does not measure a warehouse save or git history. The recommendation changes only after that. The spike reports solve time and solve memory with no limit. The storage form does not change them. | The proposed limits, or the owner's own |
| D35 | Forecast start time, look-ahead step and percentile | Section 6: (a) carry them; (b) model them as dimensions on one series. | (a) |
| D36 | A component that exists for part of a dimension | Section 6: (a) an existence attribute that the framework reads; (b) a stored set of labels; (c) one network for each label. | (a) |
| D37 | Lists of references and links that carry a number | Section 6: (a) no new value kind now; (b) a list value kind. | (a) |
| D38 | When an index is a network dimension | Section 6: (a) when its labels apply across the network and carry data; otherwise it stays in the name only. (b) Every index is a declared dimension, which changes Calliope's stored networks. | (a) |
| D39 | How Conductor stores an output attribute on a network with stochastic scenarios | (a) A value for every label and no plain value, for every output attribute, whether or not the results differ. No reader can then get a result without naming a label: not a route, not the Python library, not a file export. Equal results are stored once for each label. (b) A plain value where the results are equal, and a value for every label where they differ. Fewer stored values. Each read path must then apply D8 itself, and a path that does not returns a result with no label named. | (a) |
| D40 | Built-in figures on a network with stochastic scenarios | A figure is one stored number. (a) A figure that reads results is not computed, and says so. (b) Store a figure for each label, which changes the figure store and contract. | (a) first |
| D41 | When Conductor checks the rules for members | (a) At save, export and solve, never at load. A network whose members break a rule still loads. Conductor refuses to save, export or solve it until the modeller removes the member (section 7 of the high-level design). (b) Also at load, so a framework upgrade can make a version unreadable. | (a) |
| D42 | Removing a label over the API | (a) The request must name each removed key and must carry `If-Match`. (b) A label left out of the body is removed, which lets an out-of-date client remove another modeller's label. | (a) |
| D43 | Measures of a network with stochastic scenarios, in an app released before this work | That app reads measures without loading the network, and would add rows across stochastic scenarios. (a) Store these measures under a new key of the stored document, so that app finds no measures for the network. (b) Keep one key and accept wrong sums in that app. | (a), if its gate in section 13.1 of the LLD passes |
| D44 | Copy and restore of attachments | They read each attachment into memory, up to the 256 MB limit. (a) Accept that for the first release. (b) Copy by digest before Sienna reaches `main`. | (a) |
| D45 | Growth of a Python library save | A library save of a loaded network writes every series file again, and most get different bytes (section 9). Each save adds about the size of all the network's series. `main` does this today; members multiply it by the number of labels. The Python library is part of the first milestone. (a) Fix it in WP1: a save that changes no series adds under 1 MB. (b) Accept it for the first milestone and state it in the library's documents. | (a), as a gate of WP1 |

### 13. Out of scope

- Conversion between frameworks.
- PyPSA coverage gaps other than 4 and 5. They do not concern storage.
- Forecasts as solve inputs.
- Aggregation across a dimension in expressions, such as an expected value.
- Solving TIMES or oemof-solph.

### 14. What this work did not check

- The state and description of each pull request on GitHub. This work read only the branches.
- InfrastructureSystems.jl and PowerSimulations.jl.
- TIMES input files. This work read the documentation; no sample was available.
- PyPSA-Eur networks.
- Any run of GenX, TIMES or oemof-solph, or any Sienna solve.

## Part 2: High-level design

This part describes the target architecture for the proposal (part 1). It assumes the recommended answer to each decision in section 12 of the proposal, cited as "decision D1" and so on. WP means a work package of the proposal. MCP is the Model Context Protocol, through which an AI client calls Conductor. The low-level design (part 3) gives types, schemas and the order of work.

### 1. Scope

In scope:

- a network holds dimensions, and a value can differ by label;
- PyPSA stochastic scenarios and investment periods work from import to export;
- Sienna reaches `main`, with attachments in every warehouse;
- Conductor reads and writes a GenX input folder, with equal parsed content for every file it writes;
- the frontend shows and edits all of this without naming a framework.

Out of scope: section 13 of the proposal.

### 2. The architecture today

Conductor uses ports and adapters. A framework is a set of plug-in packages that Conductor finds by entry point.

```mermaid
flowchart TB
  FE[frontend and frontend-sdk] -->|HTTP, contracts/openapi/core-api.yaml| HTTP[tz_ps_http]
  PY[Python library] --> APP
  HTTP --> APP[tz_ps_conductor: services and composition root]
  APP --> MODELS[tz_ps_models: domain types]
  APP --> EXPR[tz_ps_expressions, tz_ps_expression_sql]
  APP --> DW[tz_ps_datawarehouse: git, JSON, PostgreSQL]
  APP --> RUNNER[tz_ps_runner: solve and export processes]
  RUNNER -->|handover: topology.json, series.parquet| SOLVERS[tz_ps_solver_pypsa, tz_ps_solver_calliope]
  APP -. entry points .-> FW[tz_ps_pypsa, tz_ps_calliope: registry, rules, import]
  APP -. entry points .-> FILES[tz_ps_files_pypsa, tz_ps_files_calliope: network file formats]
  WF[tz_ps_workflow] --> APP
```

Facts the design depends on:

- A value's identity is `(component_type, component_name, attribute)`. `SeriesIdentity` is the one type for it.
- Conductor stores a series in parquet under a partition for each component type and attribute. PostgreSQL stores one row for each series, with the numbers in an array.
- A scalar is a key of the component's body in the stored document. A series is an entry of the document's `parameters` list.
- A framework can declare a port family: attributes that a component gains beyond those its type declares, matched by a pattern. Calliope declares one for each indexed value.
- Thirteen of the fifteen generated PyPSA component classes forbid any attribute they do not declare. A class decides what it can hold (`can_hold_attribute`, `can_hold_series` in `tz_ps_models/component.py`).
- A solve and an export each read a handover: the network document as JSON and one parquet file of series. A handover holds no attachment.
- An expression such as `Generator[carrier="gas"].p` filters components by keys that the framework defines, then reads one attribute by its exact name. A result has two axes: components and time.
- A series write goes to the warehouse without the whole-network checks (`Project.write_series`). When the warehouse stores a solve's results, it filters out unknown components and applies no other rule.

### 3. Concepts

| Concept | Meaning | Status |
|---|---|---|
| Dimension | A named, ordered set of labels that a network declares, with a role | New |
| Label | One entry of a dimension: a key that never changes, a display name, and data such as a probability | New |
| Coordinate | One dimension and the key of one of its labels | New name for one `dimension=label` pair in an indexed name |
| Indexed attribute name | The spelling `attribute[dimension=label,...]` | Exists in Calliope; becomes shared |
| Plain value | The value of an attribute under its name with no coordinate | Exists; new name |
| Member | The value of an attribute for one coordinate, stored under an indexed name | Exists for Calliope and port numbers; new for dimensions |
| Effective value | What an attribute is for a given label: the member if there is one, otherwise the plain value, otherwise the framework default | New |
| Stochastic scenario | A label of a dimension whose role is "stochastic scenario": one uncertain outcome inside one solve | New |
| Investment period | A label of a dimension whose role is "investment period" | New |
| Attachment | A named byte blob that belongs to one version | From the Sienna pull requests |
| Carried data | The parts of a network file that Conductor keeps but does not model | From the Sienna pull requests |
| Solver runtime | A program that a solver starts outside the process to do a solve | From the Sienna pull requests |

Two distinctions matter.

**What lists the labels.**

- The network lists a *network dimension*. Its labels apply to every component. Stochastic scenario and investment period are network dimensions.
- An *attribute index* appears only in the names of one attribute family. Its labels name things such as carriers. Calliope's indexes and Sienna's named series are attribute indexes. For them, nothing changes except which package owns the naming rule.

**What a network dimension attaches to.** The framework declares one or both:

- a *value dimension* lets an attribute hold a member for a label;
- a *snapshot dimension* gives each snapshot one label.

| Framework dimension | Kind |
|---|---|
| PyPSA `scenario` | Value dimension |
| PyPSA `period` | Snapshot dimension |
| GenX stage (later work) | Both |

### 4. Rules

1. **One spelling.** A member has one canonical name. A framework declares the order of dimensions in a name. Stored Calliope names stay valid.
2. **Keys in names.** A member's name holds the label's key, not its display name. A rename changes the display name only. Two labels of one dimension cannot share a display name.
3. **Plain value first.** A label without a member uses the plain value. Adding a label therefore changes no value.
4. **Same dimensions.** All members of one attribute on one component name the same set of value dimensions. So only one member can match a set of labels.
5. **Fewest members.** An import stores a member only where a label's value differs from the plain value. It takes the plain value from the first label. Decision D5.
6. **What can vary.** A framework declares, for each attribute, the value dimensions it can vary by. An attribute that names another component never varies. Conductor refuses a member on any other attribute.
7. **Reads.** A read that names coordinates returns effective values. Decision D8 sets three cases:
   - **Raw read.** A read that names no coordinate returns what the network stores: plain values, and members under their own names. Every output is a member (rule 10), so the read returns each output under a name that holds its label.
   - **Network file export.** It writes every label.
   - **Effective read of a result.** A read that asks for an output attribute, a measure or a derived value by its plain name must name a label of each value dimension. Conductor refuses one that names none, whether or not the results differ between labels.
8. **One time axis.** The snapshots stay one ordered list. With a snapshot dimension, each snapshot names its label. The snapshots of a label are next to each other. A snapshot must be unique only inside its label.
9. **Removing a label removes its members,** in the same version. A request must name each label it removes (decision D42). Any change to dimensions clears results (decision D6).
10. **Results.** On a network with a value dimension, every output attribute has a member for every label and no plain value. This holds whether or not the results differ (decision D39). A read that names no label therefore finds no result under a plain name, on any read path.
11. **When rules run.** Conductor checks the rules when it saves, exports and solves, never when it loads (decision D41). A framework upgrade therefore cannot make a stored version unreadable. Section 7 says what a modeller can do with a network in each case.
12. **Carried data is opaque.** Conductor never edits the content of an attachment. A framework's writer merges modelled data back into it.

### 5. What changes in each part

| Part | Change |
|---|---|
| `tz_ps_models` | The naming rule moves here from `tz_ps_calliope`. New: dimensions and snapshot periods on `NetworkModel`; dimension declarations on `Framework`; "can vary by" on a parameter type; how a component class accepts a member; effective value; a check of solve parameters against a network; attachments. |
| PyPSA registry and model generators | `backend/ci_scripts/generate_registry.py` and `generate_pydantic_models.py`, so a generated class accepts a member of an attribute that can vary. |
| `tz_ps_datawarehouse` | Optional keys in the stored document and nullable columns in PostgreSQL. The member rules in the warehouse's check of a series change. Dimensions as a further part of an existing write. One more column in the measures table. Attachments in git, JSON and PostgreSQL. No change to series storage. |
| `tz_ps_expressions`, `tz_ps_expression_sql` | A reference and its plan carry coordinates. The plan learns which series a version holds, and reads member before plain value. |
| `tz_ps_ports`, `tz_ps_runner`, `tz_ps_solver_support` | The handover document carries dimensions and the list of features it needs. A solver refuses a handover that needs a feature it does not declare. A handover can carry attachments, for an export and for a framework whose solver reads them. From the Sienna pull requests: ending every process of a solve, runtime allowances. |
| `tz_ps_durable_runner` | A new version of the stored run input, because the handover keys change. |
| `tz_ps_conductor` (services) | Dimension edits, effective-value reads, coordinates on reads. Every reader that takes an attribute by name is reviewed. |
| `tz_ps_http`, contract, `frontend-sdk` | Dimensions on the network and in the framework description. A dimensions route and its check route. A coordinate parameter on reads. A capability for the label limit. |
| `tz_ps_workflow` | Steps that slice a network to one year refuse a network with investment periods. The step that changes a value takes coordinates. A step's save keeps the parent's attachments. |
| `tz_ps_pypsa`, `tz_ps_files_pypsa`, `tz_ps_solver_pypsa` | Declarations for `scenario` and `period`. Import, export, solve and read-back of both. Solve options for the risk preference. New preconditions and warnings. A fallback in the sparse Kirchhoff builder. |
| `tz_ps_calliope` | Imports the shared naming rule. No behaviour change. |
| Sienna packages | Re-implemented on `main` from the pull requests. |
| New `tz_ps_genx`, `tz_ps_files_genx` | A registry, rules and a file format for a GenX input folder. |
| `frontend` | Dimension editors, label choice, values for one label, results by label. Branches on the framework's name removed. |
| `desktop` | No change. The desktop app includes the backend, so an older app can be given data that a newer app wrote (section 7). |

### 6. Main flows

#### 6.1 Import a PyPSA file with stochastic scenarios and periods

1. The reader finds the `scenario` dimension and its weights, and the period of each snapshot.
2. It refuses the file in two cases. In the first, an attribute that cannot vary differs between stochastic scenarios. In the second, the snapshots of a period are not next to each other.
3. It declares both dimensions on the network. Weights and period weightings become label data. Each snapshot records its period.
4. For each attribute of each component it applies rule 5.
5. It reports anything it could not keep as an import warning, as today.

#### 6.2 Edit

- A modeller adds a stochastic scenario and sets the weights of all labels. No value changes.
- A modeller gives `marginal_cost` of one generator its own value in one stochastic scenario. Conductor stores one member.
- A modeller removes that value. Conductor removes the member, and the label uses the plain value again.
- A modeller removes a stochastic scenario. Conductor removes every member of that label in the same version.

#### 6.3 Solve

1. The submit checks the method's preconditions, and checks the solve parameters against the network. On a network with stochastic scenarios Conductor refuses the features of decision D19 and those that PyPSA itself refuses.
2. Conductor writes the handover as today. A member is an ordinary attribute in it. The document lists "dimensions" as a feature it needs.
3. The PyPSA solver builds the network and sets periods and stochastic scenarios. It puts each member, scalar or series, into its label.
4. It passes the risk preference from the solve parameters. When the network has periods, it asks PyPSA for a multi-period solve.
5. It reads results back for each label and applies rule 10.
6. It writes measures once for each label.

#### 6.4 Export

The writer builds the framework's own object with every label expanded, and writes the file. PyPSA can write a stochastic network only as NetCDF. The export process receives the version's attachments, which the Sienna and GenX writers need.

#### 6.5 Sienna and GenX files

A Sienna document with its series file, or a GenX input folder, is more than one file. The Python library reads the files in place. HTTP import and export use one `.zip`. Conductor offers a format over HTTP only if it is one self-contained file. The format package models what its registry declares and stores the rest as carried data. Decision D25.

### 7. Persistence

| Store | Dimensions and snapshot periods | Members | Attachments |
|---|---|---|---|
| Git and JSON document | Top-level keys, left out when empty | A scalar member is a key of the component body. A series member is a `parameters` entry and a parquet partition. | Blobs in the version tree, or a directory beside the document (from the Sienna pull requests) |
| PostgreSQL | Nullable columns on `version` | Ordinary `value` rows | New tables: content by digest, and names by version |
| Handover | Inside `topology.json` | Rows of `series.parquet`, unchanged columns | A new optional key, filled only where section 5 says |

No stored input value gains a key, so `Parameter` and the series columns `SERIES_COLUMNS` do not change. The measures table gains one column (decision D16). A version with a value dimension names its measures file under a new key of the stored document (decision D43).

Compatibility. "Loads" means that Conductor builds the network. This work derived each row from the design and the code. No test covers a row yet; section 13.1 of the low-level design makes each a gate.

| Case | Loads | Edit and save | Export | Solve |
|---|---|---|---|---|
| A network without dimensions, in any build | Yes. Conductor stores it exactly as today. | Yes | Yes | Yes |
| A network with dimensions, after a framework upgrade stops an attribute from varying | Yes. The component loads as a generic component, with a warning. | Conductor refuses a save until the modeller removes the member. It accepts the edit that removes it. | No. Conductor refuses with the same problem as a save, located at the component and attribute. | No. The member rules run at solve. |
| A network that needs a feature this build lacks, in a build from this work on | No. A designed refusal names the feature (decision D7). | No | No | No |
| A network with dimensions, in an app released before this work | No. A validation error, because `NetworkModel` forbids unknown keys. | No | No | No |
| A network whose framework is not installed | Yes, as generic components. Conductor runs no member rule. | As today | As today | As today |

In the two cases that do not load, paths that read the document without building a `NetworkModel` still work, such as the network list. In an app released before this work, such a network shows no measures (decision D43).

PostgreSQL gets Alembic revisions that add nullable columns and new tables. No existing row changes.

### 8. API

- `Network` gains its dimensions and the period of each snapshot.
- `GET /frameworks/{framework}` gains the dimensions the framework declares. An attribute's description gains the dimensions it can vary by.
- `PUT /projects/{project}/networks/{name}/dimensions` replaces the dimensions in one version. It requires `If-Match`, and a request names each label it removes. `POST .../dimensions:check` reports problems and how many members a change removes. This mirrors the constraints routes.
- Reads of components, columns, series, results, values and measures accept coordinates. With them a response holds effective values and says which values come from a member.
- A read with no coordinates returns what the network stores, with each output under a name that holds its label. A read of a result by its plain name, a measures query and a derived-values read must name a label (rule 7).
- The contract already lets a component body hold any attribute name. The server checks a member's name against the framework.
- A capability reports the label limit.
- No route names a framework.

The Python library and the MCP tools get the same operations.

### 9. Frontend

The design team decides layout, copy and each control (`frontend/CLAUDE.md`, "The design"). No work package in this plan produces that design. A design epic must draw the behaviours below before the frontend steps of WP2 and WP3 start:

- edit the labels and label data of a stochastic scenario dimension and of an investment period dimension;
- choose the label whose values a page shows (decision D24);
- show one investment period's snapshots;
- in the component panel, give the chosen label its own value, or remove it;
- show an attribute's plain value and its members together, so that a modeller sees which labels use the plain value;
- before a modeller saves an edit to a plain value, name the labels that the edit changes;
- set one value for every label, which removes the attribute's members;
- after an import, name the label that supplied the plain values (decision D5);
- show in the grid that a value comes from a member, in a way that does not depend on colour;
- show one label's series, and compare labels up to a stated number;
- show measures and results for the chosen label;
- show a change of dimensions in a version comparison.

The frontend reads all facts from the framework description and capabilities.

### 10. Sienna on `main`

The pull requests are the reference. The work is new pull requests on `main` (decision D27), in this order:

| Part | Content | Relation to `main` |
|---|---|---|
| 4a | Attachments in every warehouse, in the handover and in workflow saves | New |
| 4b | Ending every process of a solve; snapshot length on the network | New. The glossary already uses "Resolution" for chart grouping (decision D14). |
| 4c | Registry generator, framework package, ids, a solve method with its preconditions | Uses method preconditions in place of a separate list of solve problems (decision D26) |
| 4d | One file package with two formats: a document beside its series file, and a `.zip` | Uses `NetworkFileReader` and `NetworkFileWriter` in place of the pull requests' ports |
| 4e | Runtime image, launcher, solver | New |
| 4f | Examples and documents | New |
| 4g | Frontend: accepted file extensions from capabilities | The import panel accepts only `.nc` today |

### 11. Fit of each framework

The second column says how this work checked the fit.

| Framework | Checked by | Fits with this design | Needs later work | Does not fit |
|---|---|---|---|---|
| PyPSA | Running PyPSA 1.4.0 | Stochastic scenarios, periods with their own snapshots, period weightings, results by label | Custom constraints and some shadow prices with stochastic scenarios | Stochastic scenarios with piecewise data, which PyPSA itself refuses; periods whose snapshots are interleaved |
| Sienna | Running the pull requests' reader and writer on one fixture; reading | Thirteen component types, named series, pairs, cost objects as text, carried forecasts | Forecasts as solve inputs; services | A series name with a space or a reserved character: the pull requests refuse the file, and this design keeps that rule |
| GenX | The proof in section 9 of the proposal | Resources, fuels, variability, policy assignments, multi-stage data; other tables as carried tables at first | Typed components for zones, lines, demand and policies; a stage dimension; multiple fuels | Nothing found in the eleven examples |
| TIMES | Reading the source and documentation | Parameters indexed by region, year, process, commodity and currency as indexed names | States of the world, which use separate parameters by stage; time slices; values given for some years and interpolated | Not known. A fit needs a real input set. |
| oemof-solph | Reading the source | Nodes as components; conversion factors by bus as indexed names | A flow between two nodes, which holds option objects inside it | A file round trip: the library has no input file format |

### 12. Risks and limits

- **Size.** Conductor stores an input member series for each label that differs, and every result series for every label. Section 9 of the proposal gives a measurement. A config value limits the labels of a dimension.
- **Partitions.** Each member name of a component type is its own parquet partition. The spike measures the number of open files during a save.
- **Order of labels in a file.** After an import the plain value is the first label's value (decision D5). An edit to it changes every label that has no member. Section 9 lists what the frontend shows so that a modeller can see this before a save.
- **Readers by name.** Any code that reads an attribute by its plain name reads the plain value. The low-level design lists each reader and says what it must do.
- **The warehouse does not check results against the member rules.** Rule 10 for output attributes holds only if each solver package follows it. Each solver's tests must assert it.
- **Two parsers.** The backend and the client library each parse indexed names. One file of shared cases under `contracts/` keeps them equal.
- **Upstream change.** PyPSA's documentation marks parts of the stochastic feature as planned. The exact pin and a test for each mirrored limit reduce this risk.

## Part 3: Low-level design

This part gives the build detail for the high-level design (part 2). It assumes the recommended answer to each decision in section 12 of the proposal, cited as "decision D1" and so on.

How to read it:

- Every new name is a proposal. The owner confirms the names of a step before that step starts (decision D15).
- "Checked with PyPSA" means that this work ran PyPSA 1.4.0 with HiGHS on 2026-12-10.
- Paths are relative to the repository root. `models/` means `backend/libs/tz_ps_models/src/tz_ps_models/`. `warehouse/` means `backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/`. `outbound/` means `warehouse/adapters/outbound/`.
- The data model (part 4) holds the entity-relationship, class and sequence diagrams for this design.
- A "step" is one pull request that passes `make check` on its own. Section 14 lists the steps.
- Abbreviations: CI is the automated checks on a pull request. CVaR is conditional value at risk. MCP is the Model Context Protocol. TDR is GenX's time domain reduction. WP is a work package.

### 1. The naming rule moves to `tz_ps_models` (WP1)

#### 1.1 Grammar

The grammar is the one in `backend/libs/tz_ps_calliope/src/tz_ps_calliope/attribute_names.py`, with no change:

```text
name       = family | family "[" pair { "," pair } "]"
pair       = dimension "=" label
family     = a letter, then letters, digits or "_"
dimension  = as family
label      = one or more characters, none of: "[" "]" "," "=" or white space
```

- **Keys.** For a network dimension, the label in a name is the label's key (decision D4). A key holds only `a-z`, `0-9`, `-` and `_`, and is at most 40 bytes. Keys of one dimension are unique. Keys are lower case because attribute names that differ only by case already collide (`models/component.py`).
- **No escape.** Display names are never in a name, so the parser needs no escape and treats every dimension alike.
- **Order.** Pairs are in the order the framework declares (`dimension_order`), then alphabetical by dimension. Calliope's order and Sienna's `series_info[name=...,field=...]` both satisfy this once each framework declares its order. A framework must declare its order in the same step that first checks the order for it.
- **Length.** The git warehouse uses `attribute=` and the percent-encoded member name as a folder name. That folder name is at most 255 bytes.

#### 1.2 Where the code goes

- New module `models/attribute_names.py` holds the parser, the builder and the order check. `tz_ps_calliope/attribute_names.py` keeps its registry rules and imports the rest.
- The client library gets the same parser as hand-written code (decision D23).
- A backend test and a client test read one file of shared cases under `contracts/`, as they read `contracts/grammar/cases.json`. Each case holds a name, its family and pairs, and whether it is canonical for a given order.

#### 1.3 Acceptance

- Every Calliope test passes with no change to a stored name.
- A stored Calliope network loads and saves with identical document bytes.

### 2. Domain types (WP1)

#### 2.1 New types

`models/run_result.py` already has an enum named `Dimension` (`COMPONENTS`, `TIME`), and the contract uses `dimensions` for it in measure results. The new types need other names. Proposed:

| Type | Attributes |
|---|---|
| `DimensionRole` (enum) | `stochastic_scenario`, `investment_period`. Shared by every framework, as `TypeGlyph` is. |
| `LabelDataDescription` | `name`, `value_type`, `default`, `unit`, `description`, `rule` (none, "sums to one", "positive") |
| `DimensionType` | `name` (the framework's word, such as `scenario`), `role`, `is_value_dimension`, `is_snapshot_dimension`, `label_data`, `key_rule` (none, "increasing integers"), `description` |
| `DimensionLabel` | `key`, `name` |
| `NetworkDimension` | `name`, `labels` (ordered `DimensionLabel`), `data` (data name to one value for each label) |

The role decides two things: which editor the frontend shows, and which shared checks apply, such as the weight rule for a stochastic scenario.

A new label gets its key from its display name. Conductor puts the name in lower case and replaces each run of characters outside the key's set by `-`. If another label has the key, or the key is empty, Conductor adds a number. It shortens the key first, so that the result stays inside 40 bytes. An import does the same. A PyPSA period's key is its integer.

#### 2.2 `Framework`

Additions to the protocol in `models/framework.py`, each with a default so that no existing framework changes:

- `dimension_types` - default empty.
- `dimension_order` - default empty.
- `supported_features` - the document features the framework's solver reads; default empty (section 4.3).
- `list_run_problems(method, solve_params, model)` - problems that depend on both the solve parameters and the network; default none. `is_precondition_met` cannot do this, because it receives no solve parameters.

`Framework.revision` builds its value from an explicit list of parts (`models/framework.py`, `revision`). Each step adds its new declaration to that list.

#### 2.3 `ParameterType`

New attribute `varies_by`: the names of the value dimensions that this attribute can vary by. Default empty.

#### 2.4 How a component class accepts a member

Today the class decides what it can hold, and it does not see `ParameterType`:

- `ComponentModel.can_hold_attribute` accepts only declared names. The generator writes thirteen of the fifteen PyPSA classes with `extra="forbid"` (`backend/ci_scripts/generate_pydantic_models.py`), which rejects a name before any validator runs.
- `can_hold_series` is `name in cls.series_fields`. `ComponentType.series_fields` is a fixed set. Five callers test membership in it: `models/component.py`, `models/framework.py`, `backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/dynamics.py`, and `component_handle.py` and `network.py` in `backend/src/tz_ps_conductor/`.
- `Link` and `Process` allow extra names and refuse undeclared names in a validator, for numbered ports (`tz_ps_pypsa/models/link.py`).
- On load, an undeclared scalar turns the component into a generic `ComponentModel` with a warning (`models/network.py`).

Change:

1. The registry holds `varies_by` for each attribute. For PyPSA, `backend/ci_scripts/generate_registry.py` writes it into `pypsa.gen.json` from the list of section 8.2.
2. The model generator emits, for each class, a class-level map from attribute to the value dimensions it can vary by. It generates every class in the way it generates `Link`. The class allows extra names. A validator refuses any name that is not a declared attribute, a port family member or a member.
3. The base class resolves a member in three actions. It parses the name. It removes the pairs whose dimension is in the map for that attribute. It resolves the rest. A member takes four things from the attribute it resolves to: value type, series capability, curve capability and unit. Conductor checks its value as it checks that attribute's value.
4. `can_hold_series` becomes the one test of series capability. The five callers call it in place of testing the set.
5. `ComponentType.find_parameter_type` and `is_output_attribute` use the same resolution. `find_reference` returns none for a member.
6. An undeclared attribute (`unmapped`) cannot have members. If an import finds one that differs by label, it keeps the first label's value and reports an import warning.

A component class does not know the network, so it cannot check that a key exists. Section 2.6 does that.

#### 2.5 `NetworkModel`

New attributes, each left out of the stored document when empty:

| Attribute | Meaning |
|---|---|
| `dimensions` | Tuple of `NetworkDimension` |
| `snapshot_periods` | One label key for each snapshot, in snapshot order. Present only when the network has a snapshot dimension. |
| `requires` | The document features a reader must know. Conductor computes it on save from what the network holds: `dimensions`, `snapshot_periods`, `attachments`. The list of known features is a constant in `tz_ps_models`. |

`NetworkRecord` gains the first two. `NetworkDiff` gains a structured change of dimensions.

A step that adds one of these attributes also stores it in every warehouse (section 3), so no version can lose it.

Time axis with a snapshot dimension:

- `timesteps` stays the ordered list of snapshot labels.
- The snapshots of one period are next to each other, and periods are in label order.
- A snapshot label is unique inside its period. Without a snapshot dimension it is unique across the axis, as today.
- Every period has at least one snapshot. PyPSA raises for a period with none (checked with PyPSA).
- `snapshot_weightings` is unchanged: one number for each snapshot.

Code that assumes a label is unique across the axis, and so changes in WP3:

| Where | What it assumes |
|---|---|
| `normalise_timesteps` and the three places in `models/network.py` that call it | Uniqueness |
| `backend/src/tz_ps_conductor/timestep_slices.py` | A label gives one index |
| `backend/src/tz_ps_conductor/version_comparison.py` | Weightings compared by label |
| `outbound/_series_codec.py` (`build_document_with_kept_timesteps`) and `outbound/postgresql/_changes.py` | A slice shortens the axis and the weightings; it must also shorten `snapshot_periods` |
| `models/snapshot_windows.py` and `frontend/src/components/chart/time.ts` | Dates never restart |
| `frontend/src/features/networks/edit-time-axis-dialog.tsx`, `series/fit.ts`, `drafts/series-draft.ts` | Labels identify the axis |
| MCP tools `set_timesteps` and `slice_timesteps` | Labels alone |

Conductor refuses a slice of the time axis that would leave a period with no snapshot. The modeller removes the period first.

#### 2.6 Member rules

One function in `tz_ps_models` checks the rules. Its input is the framework, the network's dimensions, and the names of the attributes each component holds, series included. It needs no values, so it works for a network loaded without series values.

| Rule | Refusal |
|---|---|
| A dimension is not one of the framework's `dimension_types` | Unknown dimension |
| Label data is missing, has the wrong length or breaks its rule | Invalid label data |
| Keys break the key rule of section 1.1 or the framework's `key_rule` | Invalid labels |
| Two labels of one dimension have the same display name | Duplicate label name |
| A member names a value dimension the network lacks, or a key it lacks | Unknown label |
| A member is on an attribute whose `varies_by` lacks the dimension | Attribute cannot vary |
| Members of one attribute on one component name different sets of value dimensions | Mixed members |
| A name is not in canonical order | Not canonical |

The "unknown label" rule applies to network dimensions only. A network does not list an attribute index such as Calliope's `carriers`.

The rules run at save, export and solve, never at load (rule 11 of the high-level design). A framework upgrade that narrows `varies_by` therefore cannot make a stored version unreadable. The class validator of section 2.4 does run at load. A component can hold a member that its class no longer accepts. It then loads as a generic component with a warning, as a component with an undeclared attribute does today. They run in:

- `NetworkModel` validation at save, for a whole network. Import, copy, restore and a workflow step's save all pass a whole network.
- The service path that checks a component edit without series (`backend/src/tz_ps_conductor/network_without_series_values.py`), with the names of the stored series added.
- The export path, before the writer runs. Conductor refuses an export of a network that breaks a rule, with the same problem as a save.
- The warehouse's check of a series change (`outbound/_series_change_validation.py`). `Project.write_series` goes to the warehouse without the whole-network checks, and today a caller can write any undeclared name as a series (`is_writable_outside_a_solve` in `models/framework.py`).

When the warehouse stores a solve's results, it filters out unknown components and applies no member rule. Each solver package must write output attributes by rule 10 of the high-level design, and its tests assert it. One shared place also enforces it: the output handover in `tz_ps_solver_support` (`_output_handover.py`) refuses a plain output value for a network with a value dimension.

With no registered framework, Conductor runs none of these rules, as today.

#### 2.7 Effective value

One function, used by every reader that takes coordinates.

Input: a component, an attribute, and at most one key for each value dimension.

1. If the attribute has a member whose coordinates all match: return it.
2. Otherwise, if the attribute has a plain value: return it.
3. Otherwise, if the attribute has members but the caller named no key for a dimension those members use: raise "name a label", with the dimension's name.
4. Otherwise return the framework default. With no registered framework there is no default, and the function returns nothing.

Details:

- The function refuses a key that the dimension lacks, as "unknown label".
- The function returns what the attribute holds: a scalar, the identity of a series, or a curve. A member and the plain value can differ in kind, for example a constant for one label and a series for another.
- Rule 10 of the high-level design stores every output attribute as members with no plain value. Step 3 therefore refuses a read of a result that names no label, on every path that calls this function (decision D8).
- For an attribute that reads through a framework's value lookup (`has_resolved_attributes`, which only Calliope sets), the lookup receives the coordinates. Calliope declares no value dimension, so nothing changes for it.

#### 2.8 Readers of an attribute by plain name

Each of these reads the plain value today. Each must take coordinates, or state that it reads the plain value:

| Reader | Action |
|---|---|
| `ComponentModel.find_value` (`models/component.py`) | Gains optional coordinates |
| `find_part_year_investment` (`models/network.py`), `list_negative_capacities` (`models/capacities.py`) | Check the plain value and every member |
| `series_read.py`, `component_columns.py`, `value_queries.py`, `grouped_values.py`, `derived_value_results.py` in `backend/src/tz_ps_conductor/` | Take coordinates |
| `version_comparison.py` | Groups members under their attribute and coordinate |
| Workflow steps in `backend/libs/tz_ps_workflow/src/tz_ps_workflow/steps.py` that change or calculate a value | Take coordinates |
| Workflow steps that list years or slice a network to one year (`list_years`, `slice_year`, `add_built_assets`) | Refuse a network with investment periods |
| Framework figures (`tz_ps_pypsa/figures.py`) | A figure is one stored number for a name. A figure that reads only input attributes reads the plain value. A figure that reads an output attribute or a measure is not computed on a network with a value dimension, and its description says so. Three of PyPSA's five figures are of that kind. Figures for each label are later work (decision D40). |

#### 2.9 Attachments (part 4a of WP4)

Take `NetworkModel.attachments` and its name checks from pull request 1157, and `models/carried.py` and `Framework.list_carried` from pull request 1160. Section 3.4 has the additions.

### 3. Persistence (WP1, WP4)

#### 3.1 Git and JSON warehouses

- The stored document gains the top-level keys of section 2.5, each written only when used. `build_record` in `outbound/git_document_store/stored_network.py` reads them with empty defaults.
- A scalar member is a key of the component's body. A series member is a `parameters` entry whose `attribute` is the member's name. Neither changes form.
- Each member name of a component type has its own partition, `component_type=<type>/attribute=<percent-encoded name>/`, as a Calliope member has today.
- The contract suite gains a case for an attribute name that holds `[`, `=` and `,` in a partition path. No test covers this today.

#### 3.2 PostgreSQL warehouse

One Alembic revision after the head (0034 on 2026-12-10):

- `version.dimensions JSONB NULL`, `version.snapshot_periods TEXT[] NULL`, `version.requires TEXT[] NULL`. Null reads as empty. Revision 0013 added `snapshot_weightings` in the same way.

`value` rows are unchanged. The logical key `ValueKey(component_type, component_name, attribute, is_unmapped)` still identifies a member.

Three parts of this plan add revisions: WP1, part 4a and parts 4b with 4c. Each takes the next free number when it merges.

#### 3.3 Writing dimensions

A label has a key that never changes, so no write renames a stored value. Two kinds of edit reach the warehouse:

| Edit | What the warehouse receives |
|---|---|
| Change labels, names or label data; add a label | The new dimensions and snapshot periods. No value changes. |
| Remove a label or a dimension | The new dimensions, the removal of each scalar member (a component change), and the removal of each series member (`SeriesChange.removed_series`). |

`NetworkWarehouse.write_series` already takes a series change with an optional component change in one version (`warehouse/warehouse.py`). It gains an optional dimensions part. A write of dimensions alone uses `update` with a new content form, `DimensionsChange`, modelled on `SnapshotWeightingsChange`.

Every such write clears results (decision D6) and passes `expected_version_id`. On the warehouse that keeps no history, a label removal cannot be undone; `dimensions:check` (section 6) tells the modeller the count first.

The PostgreSQL adapter has its own forms for series changes (`outbound/postgresql/_changes.py`); it gains the same dimensions part.

Contract suite cases:

- dimensions and snapshot periods round trip;
- a label removal with scalar and series members;
- a version without the new keys, read after the migration;
- a series write that breaks a member rule;
- a slice of the time axis with snapshot periods.

#### 3.4 Attachments

Pull request 1157 gives three things. Git holds blobs under `attachments/<name>` in the version tree. JSON holds a directory beside the document. The limit is 256,000,000 bytes for a version.

Additions:

| Topic | Design |
|---|---|
| PostgreSQL | Table `attachment_blob(digest PRIMARY KEY, content BYTEA, byte_length)`. Table `version_attachment(network_id, version_number, name, digest)` with foreign keys to `version` (cascade) and to `attachment_blob`. The digest is SHA-256 of the content. |
| A new version that keeps its parent's attachments | Writes `version_attachment` rows only, and reads no blob. This holds for every content form, the workflow step save included. |
| Removal | A cascade removes the `version_attachment` rows of a deleted version and leaves the blob. `delete_version` and a network delete therefore delete, in the same transaction, each blob that no row names. This is new code. |
| Copy and restore | They pass a whole `NetworkModel` today, so they read and write each blob. This design proposes to accept that for the first release, inside the limit above; the owner decides (decision D44). |
| Version comparison | Reports an attachment added, removed or changed, by name and digest. Network equality ignores attachments in the pull request; the comparison must not. |
| Handover | `HandoverKeys` (`models/run.py`) gains an optional key prefix for attachments, beside the optional `run_values` key. `write_handover` gains an argument that asks for them. The object key under the prefix is the attachment's name. The warehouse fills it for an export, and for a solve of a framework whose `supported_features` holds `attachments`. The stored run input changes, so `tz_ps_durable_runner` gets a further version of it, after the version that WP1 adds for the measures key (section 4.2). |
| Workflows | A step's handover carries no attachments today (`tz_ps_workflow/_step_objects.py`). A step's save keeps the parent version's attachments. A step that solves a framework whose solver reads attachments is refused until step handovers carry them. |
| Snapshot length and Sienna id counters | Pull requests 1158 and 1160 store them in the document. PostgreSQL gets a column for each, in parts 4b and 4c. |

Decision D28 covers whether blob content is in a table or in the object store.

#### 3.5 Label limit

A config value sets the largest number of labels in one dimension. The composition root reads it and gives it to the service that edits dimensions. A capability reports it to clients (decision D9).

### 4. Handover, measures and features (WP1)

#### 4.1 Handover

`topology.json` is the stored document, so it carries `dimensions`, `snapshot_periods` and `requires` with no codec change. `series.parquet` keeps `SERIES_COLUMNS`.

#### 4.2 Measures

`RUN_VALUES_COLUMNS` (`models/run_values.py`) gains one nullable column, `coordinates`, written as the inside of a bracket, such as `period=2030,scenario=low`. It can name any network dimension. The measure name stays the declared name, so the list of computed measures in the file's metadata still matches.

This column needs other changes. Each of these reads or writes the columns by name or adds rows together:

| Where | Change |
|---|---|
| The column types in `outbound/_run_values.py` and `backend/libs/tz_ps_solver_support/src/tz_ps_solver_support/_output_handover.py` | Add the column |
| The four frame builders that select `RUN_VALUES_COLUMNS` (`_measures.py` and `_constraint_values.py` in each solver package) | Write the column; Calliope writes null |
| The read of a file without the column | Null, as a file without `bus` reads today |
| `_build_group_query` in `outbound/_run_values.py`, and every implementer of the measures view that `tz_ps_expression_sql` reads | Filter to one coordinate before adding rows. Without this, a sum adds across labels. |
| The measures query model | Carries coordinates |

An app released before this work reads measures from the file without loading the network. On a network with stochastic scenarios it would add rows across labels. To prevent that, a version with a value dimension names its measures file under a new key of the stored document. It leaves the existing key unset (decision D43). The existing key is already optional: `serialize` in `outbound/git_document_store/stored_network.py` writes it only when a version has a measures file. The older app then finds no measures for the network. The new key is in four places:

- the stored document;
- `HandoverKeys`, as an optional key beside `run_values`;
- the stored run input. WP1 adds a new version of it to `tz_ps_durable_runner` for this key, and does not wait for WP4. Part 4a later extends the stored run input again for the attachments prefix;
- a column of `runs` in PostgreSQL, beside `input_run_values_key`. This work did not check what the older app's pages show for a solved network with no measures; section 13.1 makes that a gate.

#### 4.3 Features a reader needs

- `NetworkModel` checks `requires` against the features this build knows, and raises a designed error for an unknown one.
- `read_input_document` in `backend/libs/tz_ps_solver_support/src/tz_ps_solver_support/_input_document.py` checks `requires` against the framework's `supported_features`, and fails the run as invalid with the feature's name.
- The submit path makes the same check first, so the modeller learns before a process starts.

### 5. Expressions (WP1)

The grammar (`contracts/grammar/Expression.g4`) does not change. `Generator[scenario="low"].p` parses today, because a filter key is any name. It does not read the right value today:

- a filter only selects components (`models/expressions.py`);
- PyPSA's lookup refuses the key `scenario` (`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/network_lookup.py`);
- a stored leaf of the plan reads one attribute name, and the plan does not know which components hold a series (`backend/libs/tz_ps_expression_sql/src/tz_ps_expression_sql/_plan.py`, `_statement.py`).

Changes:

1. The parser has no framework, so it still produces a filter. A later check runs against the framework's lookup. It turns a filter whose key is a value dimension into a coordinate on the reference (`Quantity`). The check allows only `=`. It compares a number with the key as text.
2. `values:query`, `measures:query` and the check and preview routes pass their `coordinates` to every reference that names none. The stored form of a query (`models/query_answers.py`) includes them, so a stored answer is for one coordinate.
3. The value lookup and value source protocols (`read_value`, `read_values`, `read_references`, `read_measure` in `backend/libs/tz_ps_expressions/src/tz_ps_expressions/value_source.py`) take coordinates. The PyPSA and Calliope lookups pass them through.
4. The plan receives the names of the series the version holds. For a reference with a coordinate, it reads each component's sources in this order: member series, member constant, plain series, plain constant, framework default. That is up to two stored leaves and two given leaves where there is one of each today. The three places that bind a plan change with it: `warehouse/held_expressions.py`, `outbound/git_document_store/_expression_aggregates.py` and `outbound/postgresql/network_warehouse.py`. Such a reference costs two partition reads. It also loses the optimisation that combines the fallback into one statement.
5. A filter on an input attribute that has members compares the effective value for the reference's coordinate.
6. On a network with a value dimension, a reference to an output attribute or a measure needs a coordinate for each value dimension. The coordinate comes from the reference or from the request. Without one it is a check problem that names the dimension (decision D8). A reference to an input attribute with no coordinate reads the plain value. If that attribute has members and no plain value, it is the same check problem.
7. `over=` stays `components` or `time`.
8. A dimension name is not a measure key. `Framework.measure_keys` defaults to every filter key today, so the default leaves dimension names out.

The client check in `frontend-sdk/src/expressions/check.ts` and the name checks in `frontend/src/features/expressions/names-check.ts` read dimension names from the framework description.

Derived values, saved views, starting views and framework figures hold expressions. On a network with a value dimension Conductor evaluates each with the coordinates of the request, except figures (section 2.8).

### 6. HTTP API, contract and client library (WP1)

`contracts/openapi/core-api.yaml` changes first in each step that adds a route or a property. `make api` regenerates the client.

#### 6.1 Additions

| Where | Change |
|---|---|
| `Network` | `dimensions`: list of `{name, labels: [{key, name}], data}`. `snapshot_periods`: list of keys. Both absent when unused. |
| `Framework` | `dimension_types`: list of the attributes of section 2.1. |
| `FieldDescription` | `varies_by`: list of dimension names. |
| `PUT .../dimensions` | Body: the dimensions, the snapshot periods, and the `title` and `description` of the version. Takes `If-Match`. Returns `NetworkVersion`. `If-Match` is required, and a request without it gets 428. A body that changes nothing writes nothing. An existing label is sent with its key; a label with no key is new. The body lists the keys it removes; a body that drops a label without listing it is refused (decision D42). |
| `POST .../dimensions:check` | Same body. Returns the problems and, for each removed label, the number of members that the change removes. Mirrors `constraints:check`. |
| `NetworkTimesteps` (body of `PUT .../timesteps`), `TimestepsSlice` | Optional `periods`, parallel to the labels. Needed when a snapshot repeats across periods. `PUT .../timesteps` can also carry the snapshot dimension's labels and label data, and writes both in one version: that is how a modeller adds a period with new snapshots. `PUT .../timesteps` refuses a change while the network holds an input series, as today; a period is then made by assigning existing snapshots through `PUT .../dimensions`. Each route refuses a body that leaves snapshots and periods inconsistent. |
| Reads: `GET /components/{type}`, `GET /components:columns`, `GET /series`, `GET /series:index`, `GET /results`, `GET /results/series` and its index, `GET /results/derived-values`, `GET /runs/{id}/results`, `GET /runs/{id}/derived-values` | Optional query parameter `coordinate`, repeated, each `dimension=key`. Every other multi-valued parameter in the contract is repeated in the same way. The entity tag (ETag) of the columns response includes it. |
| Bodies: `ValueQuery`, `MeasureQuery`, `PanelQuery`, `SeriesCsvSelection`, the bodies of `constraints:check`, `derived-values:check`, `expressions:preview`, the run query routes | Optional `coordinates`: an object of dimension to key. |
| `ComponentPage`, `ComponentColumns` | With `coordinate`: a list beside the items that says which values came from a member. It is beside `items`, as `outputs` is, because a component body's keys are attribute names. |
| `NetworkVersionComparison` | A structured `dimensions` change beside the time axis change. |
| `Capabilities` | A capability for dimensions that carries the label limit. |
| Solve options | A way to offer an option only on a network that has a given dimension. `applies_when` tests other options only today. |

#### 6.2 What a read returns

| Request | Result on a network with a value dimension |
|---|---|
| Component list, series list or series index with no `coordinate` | What the network stores: plain values under plain names, and members under their own names. An output attribute appears only as members, each of which names its label. A read can still be sent straight back as a write. |
| `GET /results`, `GET /results/series` and its index, `GET /results/derived-values` and the run result routes, with no `coordinate` for a value dimension | 422, "name a label", whether or not the results differ between labels (decision D8) |
| `components:columns` with no `coordinate` | The named attributes only, as today. A member named in full is returned, because it names its label. An output attribute named by its plain name gets 422, "name a label". |
| Any read with `coordinate` | Effective values under the attribute's name. Members of that dimension are left out. The response says which values came from a member. |
| `coordinate` names a dimension the network lacks, or an unknown key | 422, a request problem |
| `coordinate` names a snapshot dimension, on any read but a measures query | 422, a request problem. A read selects a period by its run of snapshots. |
| `measures:query` on a network with a snapshot dimension, with no period named | 422, "name a label". Measures hold a set of rows for each period. |
| `coordinate` names one of two value dimensions | Effective values for it; a member that also needs the other dimension matches only if the request names that too |
| `values:query` or `measures:query` that uses an output attribute or a measure, and names no label for a value dimension | 422, "name a label" |
| `values:query` that uses an input attribute with members and no plain value, and names no label | 422, "name a label" |

On a network without dimensions, a request with no `coordinate` behaves as today.

Decision D8 has three cases. A raw read returns each output under a name that holds its label. A network file export writes every label. An effective read of a result must name a label. The third case holds on every read path, not only over HTTP. The refusal comes from how results are stored and from the effective value function (section 2.7):

- **Python library.** `ComponentHandle.find_value` and `Project.read_component_columns` raise "name a label" for an output attribute with no coordinates. `Network.get_results()` returns a network whose output attributes are members.
- **CSV and file exports.** `SeriesCsvSelection` and the MCP tool `export_results` need `coordinates` to name an output attribute by its plain name. A network file export writes every label.
- **Code that reads a component object directly.** An output attribute has no value under its plain name. Such code finds nothing; it cannot find another label's value.

The HTTP contract tests cover each row above. One test for each Python and CSV path asserts the refusal.

#### 6.3 Writes

- A client writes a member through the existing routes under its name: `components:batch`, `PATCH /series`, and the series routes whose path holds the attribute. No rule needs several members in one request.
- An update may not name an attribute that holds a series (a `components:batch` rule today). A client writes a series member through the multipart form or `PATCH /series`, as it writes a plain series.
- The member rules of section 2.6 run after Conductor reads all parts of a request.

#### 6.4 Problems

- A refusal about stored state is an `Inconsistency`, so it reaches the client as the existing problem `invalid-network-values`, located at the component and attribute.
- A refusal about the request gets its own exception type and slug in `PROBLEM_BY_ERROR` (`backend/libs/tz_ps_http/src/tz_ps_http/problems.py`), listed on its routes with `build_problem_responses`. The design needs four: unknown dimension, unknown label, label required, label limit.

#### 6.5 Tests that already guard this

`backend/tests/features/api_contract_conformance.feature` compares the contract with the app. `backend/tests/test_framework_leaks.py` fails if the contract names a framework.

#### 6.6 Python library and MCP tools

- `Network` (not yet saved) gains a `dimensions` attribute with a setter, and `snapshot_periods`. They change the object; `save()` writes the version, as for every other edit.
- `ComponentHandle.set` takes keyword arguments, which cannot spell a bracketed name. It gains a method that sets one member from an attribute, a value and coordinates. `find_value` gains coordinates.
- `Project` gains `update_dimensions`, beside `update_timesteps` and `update_snapshot_weightings`.
- MCP tools in `backend/libs/tz_ps_http/src/tz_ps_http/mcp/`: the network tool returns dimensions. `list_components`, `summarise_series`, `read_output_series`, `get_results_summary`, `show_chart` and `export_results` take coordinates. `write_series` and `copy_component_values` take a member's name. `set_timesteps` and `slice_timesteps` take periods. One new tool replaces dimensions and another removes a label, because the project declares a tool that removes data apart from one that replaces it.

### 7. Frontend (WP2, WP3, WP6)

Files are under `frontend/src/features/`. The design team decides layout, copy and controls, and section 9 of the high-level design lists the behaviours it must draw. This table lists the code each behaviour changes and what that code cannot do today. New copy goes through Lingui.

| Behaviour | Code today | What is missing |
|---|---|---|
| Edit dimensions | `networks/network-facts.tsx`, the time axis and weightings dialogs | New dialogs. They write through `PUT .../dimensions` under `holdNetwork`, as the time axis dialog writes without a draft, and call `dimensions:check` before a removal. |
| Keep the chosen label across pages | `routes/_shell/projects/$project/networks/$name.tsx` has no search validation; `shell/tab-links.ts` passes only its own page search; 75 files build links | Search validation on the network route, and a way for links to keep it. The design decides what a link to a removed label shows. |
| Show one investment period | `models/snapshot_windows.py`, `src/components/chart/time.ts`, the series reads | A period is one run of snapshots (section 2.5), so a read uses the existing `offset` and `limit`. Chart time handling assumes dates never restart. |
| Grid | `components/components-page.tsx`, `components/utils.ts` (`gridFields`) | Reads pass `coordinate`. The grid builds extra columns only from port family patterns, so it shows effective values in the attribute's column and marks those from a member. |
| Give a label its own value | `component-panel/form-panel.tsx`, `panel-control.tsx` | A draft patch is keyed by attribute (`drafts/record.ts`). The panel writes the member's name, built with the client library's parser. It shows the plain value and the members together. It finds which labels use the plain value from a read with no `coordinate`, which returns each member under its name. |
| Import result | `networks/import-network-panel.tsx` | Names the label that supplied the plain values (decision D5). The reader reports it with the import warnings. |
| Inspector | `inspector/component-inspector.tsx` | Effective value and the mark |
| Series page | `series/series-page.tsx`, `series/series-read.ts`, `drafts/series-read.ts` | Reads pass `coordinate`. Comparing labels reads several series through a path that splits large reads into windows. Sheet import and CSV download name the label. |
| Drafts | `drafts/record.ts`, `store.ts`, `rebase.ts`, `draft-change-list.tsx`, `save-version-dialog.tsx` | The grid lays a member's draft over the effective cell of its label, which needs the name parser. Rebase drops draft entries of a removed label. A draft never holds a dimension edit. |
| Solve | `runs/solve-form.tsx`, `runs/option-control.tsx` | Risk options only on a network with stochastic scenarios (section 6.1, solve options) |
| Statistics | `statistics/utils.ts` | Queries pass `coordinates`. Key labels are hard-coded for Calliope today. |
| Charts and saved views | `visualisation/values-query.ts` | Queries pass `coordinates`. A saved view stores none, so it shows the chosen label. |
| Map | `map/map-reads.ts` | The columns read passes `coordinate`. |
| History | `history/compare-table.tsx`, `history/draft-comparison.ts` | The structured dimension change |
| Component CSV | `components/import-plan.ts`, `components/export-menu.tsx` | Export names the label. Import under a chosen label writes members. |
| Network overview | `networks/installed-capacity.tsx` | Reads with the chosen label |
| Import | `networks/import-network-panel.tsx` | Accepts only `.nc`. It must accept the extensions that the formats in capabilities list. This is part 4g. |

WP6 removes the branches on the framework's name. They are in eleven files. A search of `frontend/src` outside tests for the framework names found them: `expressions/names-check.ts`, `expressions/expression-editor.tsx`, `map/map-table.tsx`, `map/use-map-inspect.ts`, `networks/installed-capacity.tsx`, `networks/use-network-destination.ts`, `visualisation/cards.ts`, `visualisation/filters.ts`, `visualisation/table-settings.tsx`, `visualisation/visualisation-tab.tsx`, `welcome/use-highs-name.ts`. Framework knowledge is also in `statistics/utils.ts`, `map/map-page.tsx`, `networks/network-file-drop.tsx` and `visualisation/utils.ts`.

The first step of WP6 lists the fact that replaces each branch and gives the list to the owner. The root `CLAUDE.md` says chart filters wait for a capability, so some replacements are capabilities and some are framework description facts.

### 8. PyPSA (WP0, WP2, WP3)

#### 8.1 WP0: a designed refusal

`build_network` in `backend/libs/tz_ps_files_pypsa/src/tz_ps_files_pypsa/_projection.py` checks the dataset for a `scenario` dimension and raises `InvalidNetworkFileError` with one located problem. The message says that Conductor does not yet read stochastic scenarios. Today such a file fails with a `ValueError` inside `_as_scalar` or `_build_dynamic_frames`. The acceptance scenario joins the feature file that holds the refusal of a multi-period file.

#### 8.2 Declarations

| Dimension | Role | Kind | Label data | Key rule |
|---|---|---|---|---|
| `scenario` | stochastic scenario | Value dimension | `weight`: sums to one, within PyPSA's tolerance of 1e-5 | None. One label is allowed. |
| `period` | investment period | Snapshot dimension | `objective`, `years`: default 1 | Increasing integers, as PyPSA requires |

`varies_by` includes `scenario` for every input attribute except those that PyPSA requires to be equal in every stochastic scenario. PyPSA lists them in `RE_INVARIANT_ATTRS` (`pypsa/constants.py:26-56`):

- `bus` and numbered buses, and `type`;
- the `*_nom_extendable`, `*_nom_mod` and `*_nom_set` attributes;
- `committable`, `sign`, `carrier`, `weight`, `build_year`, `lifetime` and `active`;
- `delay` and `cyclic_delay`, with their numbered forms.

PyPSA's list also holds three output attributes (`p_nom_opt`, `s_nom_opt`, `e_nom_opt`). The registry generator keeps the list of input attributes. A test in the CI job that installs PyPSA compares it with the input attributes of PyPSA's own list.

Every output attribute can vary by `scenario`, capacity output attributes included. For a unit that is not extendable, `p_nom_opt` follows `p_nom` in each stochastic scenario (checked with PyPSA).

Some input attributes can differ, but PyPSA does not use each label's value. Conductor stores them, so that a file round trips, and warns at solve (decision D20, `Framework.list_method_warnings`). Checked with PyPSA:

| Attributes | What PyPSA does |
|---|---|
| Capacity limits such as `p_nom_max` | Applies every stochastic scenario's limit, so the strictest holds |
| `Carrier.max_growth`, `max_relative_growth` | Takes the smallest |
| Line impedance such as `x` | Uses the first stochastic scenario's value in every stochastic scenario |
| Rows of `LineType` and `TransformerType` | Uses the first stochastic scenario's rows |

The warning names the label whose value PyPSA uses. This work did not check transformer impedance. Any other input attribute that differs gets a general warning until a parity test covers it.

#### 8.3 What a PyPSA NetCDF file holds

Checked with PyPSA.

| In the file | Meaning |
|---|---|
| dimension `scenario`, variable `scenario_weight(scenario)` | Labels and weights |
| `<list>_<attribute>(scenario, <list>_i)` | A scalar for each scenario and component, references included |
| `<list>_i` alone | A component type whose attributes are all default: no scenario dimension |
| `<list>_t_<attribute>(snapshots, scenario, <list>_t_<attribute>_i)` | A series for each scenario and component |
| `snapshots_period`, `snapshots_timestep` | The period and the label of each snapshot. Their presence marks a multi-period file. |
| `snapshots_objective`, `snapshots_stores`, `snapshots_generators` | Snapshot weightings |
| `investment_periods`, `investment_periods_objective`, `investment_periods_years` | Period labels and weightings |

Three facts that can mislead:

- The attribute `network__multi_invest` is 0 in a multi-period file that was never solved. It does not mark such a file.
- The risk preference is not in the file.
- A solved file reloads with its stochastic scenario labels in alphabetical order. Conductor matches a stochastic scenario by its name, never by position.

#### 8.4 Import

In `_projection.py`, and in `statics.py` and `dynamics.py` of `tz_ps_pypsa`:

1. Read stochastic scenario labels and weights. Read the period and label of each snapshot, and the period weightings. Give each label a key (section 2.1).
2. Set `timesteps` to the snapshot labels in file order, and `snapshot_periods` to their periods. PyPSA allows periods of different lengths and labels, and this form holds them. Refuse a file whose periods are interleaved, with a designed message. PyPSA solves such a network, so this is a Conductor limit.
3. For each scalar of each component: the first label's value becomes the plain value. Every other label whose value differs becomes a member. Two missing values (NaN) count as equal. If the attribute is not in `varies_by` and differs, refuse the file and name the component and attribute. The import reports which label supplied the plain values.
4. For each series: the same, comparing whole series.
5. A PyPSA network in memory can hold a series for some stochastic scenarios only; the others use the scalar. The import stores that as it is: the scalar as the plain value and each series as a member. In a file, PyPSA has already written missing values for the other stochastic scenarios. The import reports an import warning for a series that is all missing values in one stochastic scenario.
6. Period weightings become label data. This step removes the function that logs them as left out, `_log_investment_period_weightings_left_out`.
7. Results in a solved file follow the same steps, with rule 10 of the high-level design.

A `pypsa.Network` in memory goes through the same code, because the reader builds the same intermediate object for both.

#### 8.5 Building the PyPSA network

Two functions change. The writer builds the whole network in `build_pypsa_network_with_snapshots` (`backend/libs/tz_ps_files_pypsa/src/tz_ps_files_pypsa/pypsa_network.py`). The solver builds statics there too, then assigns series in `read_input_handover` (`backend/libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/_input_handover.py`), which reads one frame for each component type and attribute name (`read_wide_frames`).

Actions, in this order (the order was checked with PyPSA):

1. With periods: set the snapshots as pairs of period and label, and set the period weightings.
2. Add every component with its plain values, as today.
3. With stochastic scenarios: call `set_scenarios` with the weights, using display names as PyPSA's labels. PyPSA copies every table to each stochastic scenario. PyPSA does not allow a second call, so the function always builds a new network.
4. Write each scalar member into its stochastic scenario's row.
5. Group the series frames by attribute. A frame named `p_max_pu[scenario=high]` belongs to `p_max_pu`. For an attribute with any series member, build one table with a column for every stochastic scenario and component. Fill a stochastic scenario that has no series from its scalar. Keep the column level names `scenario` and `name`. With periods, give the table the pair index of action 1.

Action 5 avoids a PyPSA behaviour. PyPSA's NetCDF writer fills a missing stochastic scenario column with missing values. On two test networks in this work, the objective changed after PyPSA's own save and load; on a third it did not. WP2 keeps a test of it.

Whole-network rules in `tz_ps_pypsa` (`list_network_problems`), reported at save:

- a network holds both a curve and stochastic scenarios. PyPSA refuses `set_scenarios` on piecewise data;
- `GlobalConstraint.investment_period` names no period label. PyPSA ignores such a constraint without an error.

#### 8.6 Solve

In `backend/libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/` and `tz_ps_pypsa`. Each row was checked with PyPSA unless it says otherwise.

| Topic | Change |
|---|---|
| Periods | `build_optimize_arguments` adds `multi_investment_periods=True` when the network has periods. Without it PyPSA solves with no error and gives a different objective. |
| Sparse Kirchhoff | `_sparse_kirchhoff.py` falls back to PyPSA's builder for a multi-period network. It must also fall back for stochastic scenarios; without that the solve raises a `ValueError`. |
| Shadow prices | `assign_all_duals` is on by default. With stochastic scenarios and any global constraint, PyPSA raises `NotImplementedError`. The solver turns the option off for such a network and adds a run warning that names the missing shadow prices (decision D19). |
| Risk preference | Two solve options on `optimize` carry PyPSA's `alpha` and `omega`. With both, the solver calls `set_risk_preference`. |
| Checks of options against the network | `list_run_problems` (section 2.2) refuses: one risk option without the other; a risk option on a network without stochastic scenarios; a risk option with `marginal_cost_quadratic`; a fix option on a network with stochastic scenarios. PyPSA refuses the first three. |
| Preconditions | Answered in `PyPSAFramework.is_precondition_met`, which reads a network without series values. With stochastic scenarios: no power flow (PyPSA's `pf` fails); no custom constraints (Conductor's constraint code raises on the two-level index); no global constraint of type `tech_capacity_expansion_limit` and no bus `nom_max_*` attribute (PyPSA refuses both); neither fix method. PyPSA supports the fixes; that refusal is a Conductor limit for the first release. |
| Multi-period networks | Power flow runs in PyPSA. Whether it respects `build_year` was not checked. Custom constraints and the fix methods on a multi-period network were not checked. WP3 tests each, and refuses any that fails. |
| Read-back | `build_solved_network`, `_build_whole_horizon_outputs` and `_build_solved_frames` in `statics.py` read the `scenario` level of each result table. Rule 10 applies. A period needs no change here: a series already covers every snapshot. |
| Shadow prices | PyPSA multiplies each stochastic scenario's shadow prices by its weight: a marginal cost of 10 with weights 0.3 and 0.7 gives prices 3 and 7. Conductor stores them as reported and says so in the attribute's description (decision D18). |
| Global constraint shadow price | PyPSA leaves `mu` at 0 on a stochastic network. Conductor does not store that 0, and says so in a run warning. |
| Objective | One number, as today. The solver also stores, in the version's metadata, each stochastic scenario's operating cost and the expected operating cost from PyPSA's statistics. With a risk preference it stores the CVaR value, which PyPSA holds only on its optimisation model. |

These need no refusal, because each solves on stochastic and multi-period networks: unit commitment, storage, `Process`, shunt impedances, typed transformers, transmission losses and carrier growth limits.

`build_year` and `lifetime` take effect in a multi-period solve. This closes gap 4 of `docs/examples/pypsa/COVERAGE.md`.

#### 8.7 Measures

PyPSA indexes its statistics on a stochastic network by stochastic scenario, with periods as columns. `build_measure_values` in `_measures.py` writes one set of rows for each label and each period, with the `coordinates` column of section 4.2. A measures query with `coordinates` selects one set. A query that names no stochastic scenario, or no period, on a network that has them gets a "name a label" refusal. The file goes under the key of section 4.2.

Capital cost appears in full in every stochastic scenario's rows, so a sum across labels counts it more than once. No route adds across labels (decision D16).

PostgreSQL keeps no measures today, so measures by label reach git and JSON only.

#### 8.8 Export

The writer uses section 8.5. `PyPSANetCDF` stays the only PyPSA format; PyPSA's CSV, Excel and HDF5 writers refuse a stochastic network. The file cannot hold the risk preference.

One case needs a warning. Take a solved file in which `p_nom` differs by stochastic scenario for a unit that is not extendable. PyPSA cannot solve that file again, because `p_nom_opt` then differs and is on PyPSA's invariant list. Conductor's own solve removes results first and is safe. The export of such a solved network adds an export warning.

#### 8.9 Acceptance for WP2 and WP3

Each is a test. "Equal" means equal effective values for every label, matched by name.

- PyPSA's `examples/networks/stochastic-network/stochastic-network.nc` imports, exports and imports again to an equal network.
- A multi-period network built as PyPSA's documentation example builds it, with different snapshot labels in each period, does the same, solved and not solved.
- A network with two periods of different lengths and two stochastic scenarios round trips as a file.
- For that network, a Conductor solve through the handover matches a direct PyPSA solve: objective and every output attribute within 1e-6 relative.
- A network with a series member solves through the handover and matches PyPSA.
- A series in one stochastic scenario only, from memory and from a file.
- A solved file whose labels reload in another order.
- One stochastic scenario only.
- Display names with a space, a comma and a bracket, and two names that differ only by case.
- Line impedance that differs by stochastic scenario gives the warning.
- One test for each refusal and each warning in section 8.6.
- Frontend: one end-to-end test gives a label its own value, saves, solves, and reads that label's result.
- The coverage notebooks for gaps 4 and 5 pass using `set_scenarios` and investment periods, and `COVERAGE.md` records the result.

### 9. Sienna on `main` (WP4)

The pull requests are the reference. Their branches are no longer one sequence. 1164 and 1165 are based on an older commit than 1156 to 1163. Three branches do not contain the latest commit of the branch they build on. All predate the project's change of name and the move of the generated client to `frontend-sdk/`. The work is therefore new pull requests on `main` (decision D27).

| Part | Reference | Content, and what changes against the pull requests |
|---|---|---|
| 4a | 1157 | Attachments (section 3.4): git and JSON as built; PostgreSQL, the handover key and workflow saves are new. `attachments.feature`. |
| 4b | 1158, shared parts of 1163 and 1164 | Process groups and ending every process of a solve, on today's `tz_ps_runner/local_process_solver.py`, which already has an exit grace period. Snapshot length on the network under the term of decision D14, with `set_time_axis`, `models/time_axis.py`, its inference in the handover codec and a PostgreSQL column. `solve_processes.feature`, `run_cancellation.feature`, `network_resolution.feature` under its new name. |
| 4c | 1159, 1160 | Registry generator and vendored schemas under `backend/ci_scripts/`. Framework package with the shared naming rule and a declared `dimension_order`. `is_read_only`. Id counters, with a PostgreSQL column. A `RunMethod` for the dispatch, which the pull requests lack, with its solve options. Preconditions for: no time axis, no snapshot length, an irregular time axis, mixed time offsets, no series. `MethodPrecondition.unmet_detail` is fixed text today, so it is extended to let a framework add a detail, such as the first irregular gap (decision D26). `sienna_components.feature`, `sienna_validation.feature`, and `solve_preflight.feature` rewritten for preconditions. |
| 4d | 1161, 1162 | One package, `tz_ps_files_sienna`, with `tz_ps_sienna_hdf5`. Two formats on `NetworkFileReader` and `NetworkFileWriter`: a `.json` document beside its `.h5` file, not self-contained; and a `.zip` of both, self-contained. `is_self_contained` controls HTTP import today; it must control HTTP export too, or an export would deliver the `.json` alone. The unpacker limits the number of entries, the total size and the paths. Dropped: the `series_file` request part, the loader and writer ports of the pull requests, and their two migrations. `sienna_file_import.feature`, `sienna_file_write.feature`, and the Julia read-back tests with their workflow file. |
| 4e | 1163, 1164 | Runtime image and its workflow files, launcher, phases, allowances, the provisioning command, the `sienna` image target, `serve.sh` and release manifest entries. The Sienna solver declares that it reads attachments (section 3.4). It checks for carried components of an injection, branch or service type and refuses the run as invalid before it starts the runtime. In the pull requests that check is in the runner, which loads the whole network. `sienna_solve.feature`. |
| 4f | 1165, 1156 | Examples, the how-to and reference, the glossary entries, and the design and requirements documents, updated to say export, preconditions and the two formats. Remove personal handles from the design. The list of scenarios expected to fail on PostgreSQL gets shorter as each part of section 3.4 is merged. |
| 4g | New | The import panel reads accepted extensions from capabilities. |

### 10. GenX (WP5, WP7)

#### 10.1 What the proof showed

Section 9 of the proposal reports the proof and its limits. Its script is not product code. It showed two things. Resource files, fuel columns, variability columns, policy assignment files and multi-stage resource data fit components, attributes and series. Conductor can hold the other tables as columns with no loss.

#### 10.2 First file format

`tz_ps_files_genx` reads and writes a GenX input folder in Python. It imports no GenX code. Decision D30 sets this scope.

| GenX input | In Conductor |
|---|---|
| A row of a resource file (`Thermal.csv`, `Vre.csv`, `Storage.csv`, `Hydro.csv`, `Must_run.csv`, `Flex_demand.csv`, `Electrolyzer.csv`, `Vre_stor.csv`, `Allam_Cycle_LOX.csv`) | A component of that resource type. Attribute names are GenX's column names. GenX reads column names without regard to case and reads `Min_Cap` as `Min_Cap_1`; the reader maps each column to the registry's spelling and records the file's spelling in the layout. |
| A column the registry does not declare | The component's `unmapped` values. GenX copies any column onto a resource. |
| A column of `Fuels_data.csv` | A component of type `Fuel`: the first row is a scalar, the rest a series. A resource's `Fuel` refers to it. |
| A column of `Generators_variability.csv` and of the two `Vre_and_stor_*_variability.csv` files | A series on the resource. GenX has no attribute name for it, so Conductor names it. |
| Policy assignment files and `Resource_multistage_data.csv` | Attributes of the resource, joined by resource name |
| Numbered columns such as `Min_Cap_2` | A numbered attribute family. The number is a position in a policy table; Conductor does not check it until policies are typed. |
| `Zone` on a resource | An integer, as GenX holds it. It becomes a reference when zones are typed. |
| `Network.csv`, `Demand_data.csv`, policy tables, reserves, `Period_map.csv`, hydrogen demand | Carried tables, one attachment each. A modeller cannot edit them in the first release. None is keyed by resource name, so renaming or removing a resource leaves them valid. |
| Settings files | Carried data. The reader parses `genx_settings.yml` for the folder names, which GenX takes from it. |
| File names as found, column order and spelling, row order, byte order marks | A layout attachment |
| Stage folders `inputs/inputs_p<n>` | One network. The reader refuses a folder in which any resource file, policy assignment file or `Resource_multistage_data.csv` differs between stages as parsed content. GenX links stages by position, and until a stage dimension exists Conductor has nowhere to hold a per-stage resource value. Carried tables are kept for each stage. |
| `TDR_results` | Not written. GenX reads it in place of `system/` when it exists and time domain reduction is on, so a copy made before an edit would make GenX solve old data. GenX rebuilds it. For a folder that held one, the second half of decision D21 does not hold. |

A folder is not a file with an extension. The file format contract needs a format's extension (`backend/src/tz_ps_conductor/network_file_formats.py`), and the Python library chooses a reader by the path's suffix (`backend/src/tz_ps_conductor/network.py`). WP5 extends the contract so a format can read and write a folder. Over HTTP the folder travels as a `.zip`.

#### 10.3 Later, in this order

1. Zones and lines as typed components, in both forms of `Network.csv`, with `Zone` as a reference.
2. Demand as series on zones.
3. Policies as typed components.
4. A `stage` dimension with the role investment period, as a value dimension and a snapshot dimension. It needs items 2 and 3. In the multi-stage example, only the CO2 cap table and one demand value differ between stages.
5. Multiple fuels and piecewise fuel columns.

#### 10.4 Tests of the round trip

Decision D21 has two halves. The file format's tests prove the first: equal parsed content, with numbers compared as numbers. The second, an equal problem when GenX loads the folder, needs GenX and belongs to WP7. Until then the tests make four edits and check that the written folder is consistent:

- rename a resource;
- rename a fuel;
- change a fuel price;
- remove a resource.

#### 10.5 Licence

GenX is under the GNU General Public License, version 2 (GPL-2.0). A registry needs attribute names, descriptions and defaults, which exist only in GenX's source and documentation. The example folders are GPL files. Decision D29 asks legal review what Conductor can copy, and whether CI downloads fixtures at a pinned commit in place of committing them. TIMES is GPL-3.0 and needs GAMS; the same question applies if TIMES work starts.

#### 10.6 Runtime

`tz_ps_solver_genx` uses the launcher of part 4e with an image built outside this repository. It waits for WP5, part 4e and decision D29.

### 11. Workflows

`backend/libs/tz_ps_workflow` builds a sequence of yearly networks by slicing a network to one year and adding the assets that the solve built to the next. That feature and PyPSA investment periods answer the same need in different ways. Both stay. The year steps refuse a network with investment periods (section 2.8).

### 12. Tests

| Level | What |
|---|---|
| Unit, `tz_ps_models` | Shared name cases; each rule of section 2.6; effective value; class acceptance of a member |
| Contract suites, `tz_ps_datawarehouse` | Sections 3.1, 3.3 and 3.4; the measures column |
| Acceptance (`backend/tests/features/`) | New scenarios, written before the build: dimensions on a network; a member edit; a label removal; PyPSA stochastic import, solve and export; investment periods; attachments on each warehouse |
| HTTP contract (`backend/tests/contract/`) | Each new route, parameter and problem slug; each row of section 6.2 |
| Expressions | Shared grammar cases for a coordinate filter; the SQL path for each of the five sources of section 5, change 4 |
| PyPSA parity | Section 8.9 |
| Client library | Shared name cases; generated client drift |
| Frontend | Each feature's tests; the end-to-end test of section 8.9 |

Each test must fail for the reason its name gives, as `backend/CLAUDE.md` requires.

### 13. Acceptance for the other work packages

| Package | Done when |
|---|---|
| WP0 | A stochastic PyPSA file is refused with the designed problem, over HTTP and in the Python library. |
| WP1 | Section 1.3 holds. A stub framework that declares one value dimension and one snapshot dimension passes the acceptance scenarios for dimensions, members and label removal on the git, JSON and PostgreSQL warehouses. The spike's figures are inside the limits the owner set. |
| WP4 | Each feature file named in section 9 passes on `main`, on the git warehouse and on PostgreSQL. The pull requests' nightly test, which round trips the RTS-GMLC reference system, passes. |
| WP5 | Every example folder of GenX round trips as parsed content with numbers compared as numbers, and the four edits of section 10.4 pass. |
| WP6 | No file under `frontend/src` outside tests branches on a framework's name. A lint rule keeps it so. |
| WP7 | A GenX solve of the first example matches a direct GenX solve: objective within 1e-6 relative. |

#### 13.1 Gates: checks this work has not made

A work package is not complete until each of its gates passes, or the owner accepts a stated limit.

| Package | Gate |
|---|---|
| WP1 | The spike's figures on PostgreSQL with member series. |
| WP1 | A test for each row of the compatibility table in section 7 of the high-level design. This work derived the table from the code. |
| WP1 | An app released before this work shows no measure, and no error, for a solved network whose measures are under the new key (section 4.2). |
| WP1 | A component edit through `Project.update_components` adds no series data to the new version. Its docstring says so; this work did not measure it. |
| WP1 | A Python library save that changes no series adds under 1 MB to the stored network (decision D45). Today it adds about the size of all the network's series. |
| WP1 | An export of a network whose member breaks a rule is refused with the "attribute cannot vary" problem. |
| WP2 | Transformer impedance that differs by stochastic scenario. |
| WP2 | A way to read the CVaR value from PyPSA's optimisation model that still works after a PyPSA upgrade. |
| WP2 | One real PyPSA network larger than the test networks, such as a PyPSA-Eur network, imports, solves and exports. None was available to this work. |
| WP3 | Power flow, custom constraints and fix methods on a multi-period network in Conductor. |
| WP4 | A Sienna solve. This work ran none. |
| WP5 | Number spelling in GenX files. |
| WP7 | A GenX solve. This work ran none. |

### 14. Steps

**WP0**

1. Designed refusal of a stochastic PyPSA file.

**WP1**

1. The spike of section 7 of the proposal, on a branch that nobody merges. It proves two things on one PyPSA network: class acceptance of a member, and the expression read. It builds the effective-value read in both forms of section 7 of the proposal. It reports the figures of that section against the limits of decision D34.
2. The naming rule in `tz_ps_models`; Calliope imports it; shared cases.
3. The client library's parser.
4. `DimensionType`, `NetworkDimension`, `requires` and the new `Framework` declarations, stored in every warehouse in the same step, with the PostgreSQL revision and contract suites.
5. Class acceptance of a member: registry data, the model generator, `can_hold_series`.
6. The member rules, in each place they run.
7. Writes of dimensions, and label removal, in each warehouse.
8. Effective value, and `find_value` with coordinates.
9. The service readers of section 2.8.
10. Expressions: coordinates in the reference, the check and the lookups.
11. Expressions: the plan, the SQL and the three binders.
12. The measures column and its readers. The new measures key in the stored document, `HandoverKeys`, the stored run input and `runs`.
13. Contract and routes for dimensions; the capability; problems.
14. Contract and routes for `coordinate` on component and series reads.
15. Contract and routes for `coordinates` on queries.
16. The `requires` checks at load, at submit and in the solver.
17. `list_run_problems`, and solve options tied to a dimension.
18. Python library.
19. MCP tools.
20. Glossary entries.

**WP2**

1. `scenario` declaration, the list of input attributes that cannot vary, and its test.
2. Import, replacing the WP0 refusal.
3. Building the PyPSA network for the writer; export.
4. Building it for the solver from the handover.
5. Solver: sparse Kirchhoff fallback, shadow prices, preconditions, warnings.
6. Solver: risk options and their checks.
7. Read-back and cost parts.
8. Measures by label.
9. Frontend: drafts and the name parser.
10. Frontend: dimension editor and label choice.
11. Frontend: grid, component panel, inspector.
12. Frontend: series page, component CSV.
13. Frontend: statistics, charts, map, history, solve options.
14. Coverage notebook and documents.

Steps 1 to 8, with WP0 and WP1, are the first milestone of the proposal. Steps 9 to 13 start after the design epic of section 9 of the high-level design. They do not wait for WP6. Three of their files are also in WP6: `expressions/names-check.ts`, `networks/installed-capacity.tsx` and `statistics/utils.ts`.

**WP3**

1. `period` declaration; snapshot periods on the time axis; the uniqueness rule; each row of the table in section 2.5.
2. Import and build with periods; `multi_investment_periods`; the whole-network rules.
3. Measures by period.
4. Time axis routes, MCP tools and workflow refusals.
5. Tests of power flow, custom constraints and fix methods on a multi-period network.
6. Frontend: period editor and period view.
7. Coverage notebook and documents.

**WP4**: parts 4a to 4g of section 9.

**WP5**

1. The file format contract accepts a folder; the `.zip` form over HTTP.
2. Registry for the nine resource types and `Fuel`.
3. Reader: resources, fuels, variability, policy assignments, multi-stage data; carried tables, settings and layout.
4. Writer, and the tests of section 10.4.

Section 10.3 is later work, outside WP5.

**WP6**

1. The list of replacing facts and capability names, agreed with the owner.
2. The backend facts and their contract.
3. One pull request for each feature directory: `expressions`, `map`, `networks`, `visualisation`, `welcome`, `statistics`.
4. The lint rule.

**WP7**

1. Runtime image, built outside this repository.
2. `tz_ps_solver_genx` on the launcher of part 4e.
3. Read-back of results.
4. Parity test against a direct GenX solve.

### 15. Not verified, and outside every work package

Section 13.1 holds the checks that gate a work package. Two items belong to no package:

- The GenX typed mapping of section 10.3.
- TIMES and oemof-solph beyond the reading in the high-level design.

## Part 4: Data model

This part holds the diagrams for the high-level design and the low-level design. It adds no design. Where a diagram and the low-level design disagree, the low-level design is right.

How to read it:

- **Today** means `main` at commit 819ac10, read on 2026-12-11.
- **New** means this plan adds it. Every new name is a proposal that the owner confirms (decision D15 of the proposal).
- In a diagram, a new type carries the mark `new`, and a new attribute or column has the comment "new".
- Each diagram shows the attributes that matter to this plan, not every attribute.
- "LLD" is the low-level design. "WP" is a work package of the proposal.

### 1. Conceptual data model

This diagram shows what a network holds and what a framework declares. It is independent of any warehouse.

```mermaid
erDiagram
    PROJECT ||--o{ NETWORK : holds
    NETWORK ||--|{ VERSION : "has history of"
    VERSION ||--o{ COMPONENT : holds
    VERSION ||--o{ SNAPSHOT : "has time axis of"
    VERSION ||--o{ DIMENSION : "declares (new)"
    VERSION ||--o{ ATTACHMENT : "carries (new)"
    DIMENSION ||--|{ LABEL : "lists in order"
    COMPONENT ||--o{ ATTRIBUTE_VALUE : holds
    ATTRIBUTE_VALUE }o--o{ LABEL : "member names one per value dimension"
    SNAPSHOT }o--o| LABEL : "belongs to period"

    FRAMEWORK ||--|{ COMPONENT_TYPE : declares
    COMPONENT_TYPE ||--o{ PARAMETER_TYPE : declares
    FRAMEWORK ||--o{ DIMENSION_TYPE : "declares (new)"
    PARAMETER_TYPE }o--o{ DIMENSION_TYPE : "varies by (new)"
    DIMENSION }o--|| DIMENSION_TYPE : "is one of"
    COMPONENT }o--|| COMPONENT_TYPE : "is one of"
    ATTRIBUTE_VALUE }o--o| PARAMETER_TYPE : "resolves to"
    NETWORK }o--|| FRAMEWORK : "is built on"

    DIMENSION {
        string name "the framework's word, such as scenario"
        map data "label data, one value for each label, such as weight"
    }
    LABEL {
        string key "stable; a-z 0-9 - _; at most 40 bytes"
        string name "display name; can change"
    }
    DIMENSION_TYPE {
        string name
        enum role "stochastic_scenario or investment_period"
        bool is_value_dimension
        bool is_snapshot_dimension
        list label_data "descriptions of the label data"
        string key_rule "none or increasing integers"
    }
    ATTRIBUTE_VALUE {
        string attribute "plain name, or family[dimension=key] for a member"
        enum kind "scalar, constant, series or curve"
    }
    SNAPSHOT {
        string label "unique inside its period"
        int position
    }
    ATTACHMENT {
        string name
        bytes content
    }
    PARAMETER_TYPE {
        string name
        list varies_by "new: names of value dimensions"
    }
```

Four points the diagram cannot show:

- **A member is an attribute value, not a new kind of row.** Its coordinates are in its name, such as `p_max_pu[scenario=high]`. The link from a member to a label is by key, checked at save and at solve (LLD section 2.6).
- **A plain value and its members form one logical attribute.** A reader that names a label gets the member if one exists, and the plain value otherwise (LLD section 2.7).
- **An output attribute has members only.** On a network with a value dimension it has a member for every label and no plain value (decision D39).
- **A snapshot's period is a list on the version,** `snapshot_periods`, parallel to `timesteps`. No warehouse stores `SNAPSHOT` as a row.

### 2. Domain classes in `tz_ps_models`

#### 2.1 Network side

```mermaid
classDiagram
    direction LR
    class NamedModel {
        name: str
    }
    class NetworkModel {
        framework_name: str
        project_name: str
        status: NetworkStatus
        metadata: dict
        timesteps: tuple~str~
        snapshot_weightings: SnapshotWeightings
        constraints: tuple~CustomConstraint~
        derived_values: tuple~DerivedValue~
        dimensions: tuple~NetworkDimension~ «new»
        snapshot_periods: tuple~str~ «new»
        requires: tuple~str~ «new»
        attachments: Mapping~str, bytes~ «new, part 4a»
        find_component(key)
        find_value(key, attribute)
        validate_values(unresolved_references)
        clear_results()
    }
    class NetworkDimension {
        <<new>>
        name: str
        labels: tuple~DimensionLabel~
        data: Mapping~str, tuple~
    }
    class DimensionLabel {
        <<new>>
        key: str
        name: str
    }
    class ComponentModel {
        component_type: str
        unmapped: dict
        series_fields: ClassVar
        can_hold_attribute(name)
        can_hold_series(name)
        find_value(attribute, coordinates «new»)
        find_parameter(attribute)
    }
    class Parameter {
        attribute: str
        value_kind: ValueKind
        x_values: FloatArray
        values: FloatArray
    }
    class NetworkRecord {
        key: NetworkKey
        framework_name: str
        version: VersionInfo
        timesteps: tuple~str~
        dimensions «new»
        snapshot_periods «new»
    }
    class NetworkDiff {
        timesteps_changed: bool
        added_components
        removed_components
        changed_components
        dimensions change «new»
    }
    class VersionInfo {
        version_id: VersionId
        version_number: int
        title: str
        parent_version_id: VersionId
        status: NetworkStatus
    }

    NamedModel <|-- NetworkModel
    NamedModel <|-- ComponentModel
    NetworkModel "1" *-- "0..*" ComponentModel : _components
    NetworkModel "1" *-- "0..*" NetworkDimension : dimensions
    NetworkDimension "1" *-- "1..*" DimensionLabel : labels
    ComponentModel "1" *-- "0..*" Parameter : series and curves
    NetworkRecord --> VersionInfo
    NetworkRecord ..> NetworkDimension
```

Notes:

- `NetworkDimension` and `DimensionLabel` are the proposed names. `models/run_result.py` already has an enum named `Dimension` (`COMPONENTS`, `TIME`), so the new types cannot use that name.
- A scalar is an attribute of the component's body. A series or a curve is a `Parameter`. A member follows the same split, under its bracketed name.
- `ComponentModel` gets no new attribute. The generated classes change so that a class accepts a member's name (LLD section 2.4).

#### 2.2 Framework side

```mermaid
classDiagram
    direction LR
    class Framework {
        <<Protocol>>
        name: str
        component_types
        methods
        solve_options
        measures
        revision
        dimension_types: tuple~DimensionType~ «new»
        dimension_order: tuple~str~ «new»
        supported_features: frozenset~str~ «new»
        is_precondition_met(precondition, model)
        list_method_warnings(method, model)
        list_network_problems(model)
        list_run_problems(method, solve_params, model) «new»
    }
    class ComponentType {
        framework_name: str
        url_token: str
        parameter_types: tuple~ParameterType~
        port_families: tuple~PortFamily~
        has_resolved_attributes: bool
        find_parameter_type(attribute)
        find_reference(attribute)
        is_output_attribute(attribute)
    }
    class ParameterType {
        value_type: ValueType
        series_support: SeriesSupport
        is_output_field: bool
        unit: str
        default
        curve: CurveSupport
        references: FieldReference
        varies_by: tuple~str~ «new»
    }
    class DimensionType {
        <<new>>
        name: str
        role: DimensionRole
        is_value_dimension: bool
        is_snapshot_dimension: bool
        label_data: tuple~LabelDataDescription~
        key_rule: str
        description: str
    }
    class LabelDataDescription {
        <<new>>
        name: str
        value_type: ValueType
        default
        unit: str
        description: str
        rule: str
    }
    class DimensionRole {
        <<enumeration, new>>
        stochastic_scenario
        investment_period
    }
    class RunMethod {
        name: str
        preconditions: tuple~MethodPrecondition~
        options: SolveOptions
    }
    class PyPSAFramework
    class CalliopeFramework
    class SiennaFramework {
        <<new, part 4c>>
    }

    Framework "1" o-- "1..*" ComponentType
    ComponentType "1" *-- "0..*" ParameterType
    Framework "1" o-- "0..*" DimensionType : new
    DimensionType --> DimensionRole
    DimensionType "1" *-- "0..*" LabelDataDescription
    ParameterType ..> DimensionType : varies_by, by name
    Framework "1" o-- "1..*" RunMethod
    Framework <|.. PyPSAFramework
    Framework <|.. CalliopeFramework
    Framework <|.. SiennaFramework
```

What each framework declares:

| Framework | `dimension_types` | `dimension_order` |
|---|---|---|
| PyPSA | `scenario` (stochastic scenario, value dimension); `period` (investment period, snapshot dimension) | Not set in the LLD. A member names value dimensions only, so with one value dimension the order has no effect. |
| Calliope | None | Its attribute indexes, in the order Calliope uses now |
| Sienna | None | `name`, `field` |
| GenX, first file format | None. A `stage` dimension is later work (LLD section 10.3). | None |

#### 2.3 Warehouse change types

`tz_ps_datawarehouse/warehouse.py` holds one type for each form of authored version.

```mermaid
classDiagram
    direction LR
    class NetworkWarehouse {
        <<Protocol>>
        update(key, content, expected_version_id)
        write_series(key, change, components, dimensions «new»)
        write_handover(...)
        delete_version(...)
    }
    class SeriesChange {
        series_to_write: StoredObject
        removed_series: frozenset~SeriesIdentity~
    }
    class TimestepsChange {
        keep_indices: tuple~int~
    }
    class SnapshotWeightingsChange {
        snapshot_weightings: Mapping
    }
    class DimensionsChange {
        <<new>>
        dimensions: tuple~NetworkDimension~
        snapshot_periods: tuple~str~
    }
    class SeriesIdentity {
        component_type: str
        component_name: str
        attribute: str
    }
    class HandoverKeys {
        topology: ObjectKey
        series: ObjectKey
        run_values: ObjectKey
        second measures key «new, WP1, name not set»
        attachments prefix «new, part 4a»
    }
    NetworkWarehouse ..> SeriesChange
    NetworkWarehouse ..> TimestepsChange
    NetworkWarehouse ..> SnapshotWeightingsChange
    NetworkWarehouse ..> DimensionsChange
    NetworkWarehouse ..> HandoverKeys
    SeriesChange --> SeriesIdentity
```

The diagram shortens the method signatures. A label removal sends the new dimensions with the removal of each scalar member and each series member, in one version (LLD section 3.3).

### 3. PostgreSQL schema

Source for today's tables: `backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/postgresql/_schema.py`. The diagram leaves out the tables for workflows, runs, imports and exports, which this plan does not change, except `runs`.

```mermaid
erDiagram
    project ||--o{ network : holds
    network ||--|{ version : "has"
    version ||--o| version : "parent"
    network ||--o{ keyframe : "has"
    version }o--|| keyframe : "reads from"
    version ||--o{ component : "added_in"
    version ||--o{ value : "added_in"
    component ||--o{ component_removal : "removed by"
    value ||--o{ value_removal : "removed by"
    keyframe ||--o{ keyframe_component : lists
    keyframe ||--o{ keyframe_value : lists
    version ||--o{ version_attachment : "carries (new)"
    attachment_blob ||--o{ version_attachment : "content of (new)"
    runs |o--o{ version : "authoring_run_id"

    project {
        bigint project_id PK
        text name UK
    }
    network {
        bigint network_id PK
        bigint project_id FK
        text name
        int current_version_number
    }
    version {
        bigint network_id PK, FK
        int version_number PK
        int parent_version_number FK
        text status
        text framework_name
        jsonb metadata
        text_array timesteps
        jsonb constraints
        jsonb derived_values
        jsonb snapshot_weightings "nullable"
        bigint keyframe_id FK
        jsonb dimensions "new, nullable, WP1"
        text_array snapshot_periods "new, nullable, WP1"
        text_array requires "new, nullable, WP1"
        column snapshot_length "new, part 4b; name follows decision D14"
        column sienna_id_counters "new, part 4c; name not set"
    }
    component {
        bigint row_id PK
        bigint network_id
        text component_type
        text name
        int added_in FK
    }
    value {
        bigint row_id PK
        bigint network_id
        text component_type
        text component_name
        text attribute "holds a member's bracketed name; no change"
        bool is_unmapped
        bool is_output
        text value_kind "scalar, constant, curve or series"
        double number_value
        bigint integer_value
        text text_value
        bool boolean_value
        double_array curve_x
        double_array values
        int length
        int added_in FK
    }
    component_removal {
        bigint row_id PK, FK
        int removed_in PK, FK
        bigint network_id
    }
    value_removal {
        bigint row_id PK, FK
        int removed_in PK, FK
        bigint network_id
    }
    keyframe {
        bigint keyframe_id PK
        bigint network_id FK
        int version_number
    }
    keyframe_component {
        bigint keyframe_id PK, FK
        bigint row_id PK, FK
    }
    keyframe_value {
        bigint keyframe_id PK, FK
        bigint row_id PK, FK
    }
    attachment_blob {
        text digest PK "new; SHA-256 of the content"
        bytea content "new"
        bigint byte_length "new"
    }
    version_attachment {
        bigint network_id PK, FK "new"
        int version_number PK, FK "new"
        text name PK "new"
        text digest FK "new"
    }
    runs {
        text run_id UK
        text input_topology_key
        text input_series_key
        text input_run_values_key
        column input_second_measures_key "new, WP1; name not set"
        column input_attachments_prefix "new, part 4a; name not set"
    }
```

Notes:

- **`value` does not change.** The logical key `(component_type, component_name, attribute, is_unmapped)` already identifies a member, because the member's name is the attribute.
- **Null reads as empty** for the three new `version` columns, as `snapshot_weightings` does today.
- **The primary key of `version_attachment` is a proposal of this part.** The LLD names the columns and the two foreign keys, not the key.
- **Versions share a blob by its digest.** A version that keeps its parent's attachments writes `version_attachment` rows only. A delete of a version must also delete each blob that no row names (LLD section 3.4).
- **The two unnamed `version` columns** are in the LLD without names or types. `column` in the diagram marks a type that the owner has not chosen.
- **`runs` gets two columns.** One holds the measures key for a network with a value dimension (LLD section 4.2, decision D43). The other holds the attachments prefix. The LLD names the first. The second is an inference of this part: `runs` holds one column for each handover key today, so a new key needs a column.
- Decision D28 covers whether blob content is in a table, as drawn, or in the object store.
- PostgreSQL keeps no measures today, so the `coordinates` column of section 5 has no table here.

### 4. Stored document: git and JSON warehouses

The document is one JSON file for a version. Its series are parquet files in hive partitions beside it. Conductor leaves a new key out when it is empty, so a network without dimensions has the same bytes as today.

```text
<network>.json
├── name, project_name, framework_name, description, status, metadata
├── timesteps: ["t0", "t1", ...]
├── snapshot_weightings: {...}                       left out when empty, as today
├── constraints, derived_values
├── dimensions: [                                    new
│     { "name": "scenario",
│       "labels": [ {"key": "low", "name": "Low demand"},
│                   {"key": "high", "name": "High demand"} ],
│       "data": { "weight": [0.3, 0.7] } } ]
├── snapshot_periods: ["2030", "2030", "2040", ...]  new; one key for each snapshot
├── requires: ["dimensions", "snapshot_periods"]     new; computed on save
├── components: [
│     { "component_type": "Generator", "name": "wind",
│       "p_nom": 100,                                plain scalar
│       "p_nom[scenario=high]": 150 } ]              scalar member: a key of the body
└── parameters: [                                    one entry for each series; no values
      { "component_type": "Generator", "component_name": "wind",
        "attribute": "p_max_pu", "length": 8760 },                   plain series
      { "component_type": "Generator", "component_name": "wind",
        "attribute": "p_max_pu[scenario=high]", "length": 8760 } ]   series member

Series partitions, one for each component type and attribute name:
  component_type=Generator/attribute=p_max_pu/
  component_type=Generator/attribute=p_max_pu%5Bscenario%3Dhigh%5D/     percent-encoded member name

Attachments (part 4a):
  git:   attachments/<name>            blobs in the version's tree
  JSON:  a directory beside the document
```

The example values are illustrations. The shape of `components` and `parameters` is what `NetworkModel.serialize_with_series_lengths` writes on `main`; this work ran it on a two-component PyPSA network. The member keys and the three new top-level keys are the proposal. The partition path is checked: a save of a series named `p_max_pu[scenario=s0]` through the git warehouse wrote the folder `attribute=p_max_pu%5Bscenario%3Ds0%5D`.

The stored file also holds keys that the warehouse adds: the series directory, the version, and the measures file when the version has one. A version with a value dimension names its measures file under a new key instead (decision D43).

### 5. Handover files

The handover is what a solver process and an export process read.

| Object | Columns or content | Change |
|---|---|---|
| `topology.json` | The stored document of section 4 | Carries `dimensions`, `snapshot_periods` and `requires` with no codec change |
| `series.parquet` | `component_type`, `component_name`, `attribute`, `timestep_index`, `value` | None. A member is a value of `attribute`. |
| `run_values.parquet` | `kind`, `name`, `component_type`, `component_name`, `bus`, `timestep_index`, `value` | New nullable column `coordinates`, such as `period=2030,scenario=low`. For a network with a value dimension the file goes under a new key, so that an app released before this work finds no measures (decision D43). |
| Attachments | One object for each attachment, under a key prefix | New, part 4a |

### 6. How a value is resolved

This is the effective value function of LLD section 2.7. Every reader that takes coordinates uses it.

```mermaid
flowchart TD
    A["Request: component, attribute,<br/>at most one key for each value dimension"] --> K{"Is each key<br/>a label of its dimension?"}
    K -- No --> E1["Refuse: unknown label"]
    K -- Yes --> B{"Does a member match<br/>every coordinate?"}
    B -- Yes --> R1["Return the member"]
    B -- No --> C{"Does the attribute<br/>have a plain value?"}
    C -- Yes --> R2["Return the plain value"]
    C -- No --> D{"Are there members that use<br/>a dimension the request did not name?"}
    D -- Yes --> E2["Refuse: name a label"]
    D -- No --> F{"Is a framework registered?"}
    F -- Yes --> R3["Return the framework default"]
    F -- No --> R4["Return nothing"]
```

### 7. Sequences

#### 7.1 Remove a label

```mermaid
sequenceDiagram
    actor Modeller
    participant UI as Frontend
    participant API as tz_ps_http
    participant Svc as Dimension service
    participant WH as NetworkWarehouse

    Modeller->>UI: Remove label "high"
    UI->>API: POST .../dimensions:check
    API->>Svc: check(body)
    Svc-->>API: problems, members removed for each label
    API-->>UI: count of members to remove
    UI->>Modeller: Confirm the removal and the count
    Modeller->>UI: Confirm
    UI->>API: PUT .../dimensions with If-Match, removed keys listed
    API->>Svc: replace dimensions
    Svc->>Svc: Run the member rules (LLD 2.6)
    Svc->>WH: write_series(dimensions, component change, removed_series, expected_version_id)
    WH->>WH: One new version, results cleared
    WH-->>Svc: VersionInfo
    Svc-->>API: NetworkVersion
    API-->>UI: 200 with the new entity tag
```

A request without `If-Match` gets 428. Conductor refuses a body that drops a label without listing its key (decision D42).

#### 7.2 Solve a PyPSA network with stochastic scenarios

```mermaid
sequenceDiagram
    participant API as tz_ps_http
    participant Svc as Run service
    participant FW as PyPSAFramework
    participant WH as NetworkWarehouse
    participant Sol as tz_ps_solver_pypsa
    participant P as PyPSA

    API->>Svc: Submit run (method, solve options)
    Svc->>FW: is_precondition_met, list_run_problems
    Svc->>Svc: Check requires against supported_features
    Svc->>WH: write_handover
    WH-->>Sol: topology.json, series.parquet
    Sol->>Sol: Check requires again
    Sol->>P: Add components with plain values
    Sol->>P: set_scenarios(weights)
    Sol->>P: Write scalar members, then one series table for each attribute
    Sol->>P: optimize (risk options if set)
    P-->>Sol: Results indexed by scenario
    Sol->>WH: Output handover: each output as a member for every label, measures with coordinates
    WH->>WH: Store the solved version
```

The diagram shortens two things. The handover and the output travel through the object store. The durable runner starts the solver process.

With investment periods, the solver sets the snapshots as pairs of period and label before it adds components. It also passes `multi_investment_periods=True` to the solve (LLD sections 8.5 and 8.6).

### 8. What these diagrams do not cover

- The HTTP schemas. LLD section 6.1 lists each new property and route.
- The frontend's draft and query state. LLD section 7 lists the code.
- The Sienna runtime and its process groups. LLD section 9 lists the parts.
- The typed GenX model of LLD section 10.3, which is later work.
