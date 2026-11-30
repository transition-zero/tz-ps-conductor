# Investment periods on the time axis, and series storage on PostgreSQL

This document holds two designs that do not depend on each other.

- **Part 1** lets a network hold investment periods. An investment period is one stage of a plan that covers many years.
- **Part 2** changes where the PostgreSQL warehouse keeps the numbers of a series, so that they cost less.

Each part can become an epic of its own.

Status: a proposal. No decision in it is made. Each decision gives the options, what each costs, and a recommendation.

Paths and line numbers are those of `main` at `82000104c` on 2026-11-29. PyPSA is `v1.4.0`. `dw/` is `backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/`, and `pg/` is `dw/adapters/outbound/postgresql/`.

## How to read this document

Each part starts with plain words and an example. The decisions and the details come after them.

| To learn | Read |
|---|---|
| What an investment period is, and what it does to a solve | Section 1.1 |
| What Conductor does wrong today | Section 1.2 |
| How a network holds the periods, with the data | Sections 1.3 and 1.4 |
| How the data model changes, in one diagram | Section 1.3 |
| Each choice that the owner must make for Part 1 | Section 1.6 |
| If today's frontend breaks | Section 1.8 |
| The draft screens for periods | Section 1.12 |
| Why series cost much in PostgreSQL | Section 2.1 |
| Where the numbers go in the proposal, with the data | Section 2.2 |
| What a bucket and its storage classes save | Sections 2.3 and 2.6 |
| Each choice that the owner must make for Part 2 | Section 2.5 |

## Words in this document

| Word | Meaning |
|---|---|
| Snapshot | One point in time that the solver works out, for example one hour. |
| Time axis | The ordered list of the snapshots of a network. |
| Label | The text that names a snapshot, such as `2013-01-01 00:00:00`. |
| Position | The place of a snapshot on the time axis. The first position is 0. |
| Series | A list of numbers that an attribute holds, one number for each snapshot. A demand for each hour is a series. |
| Investment period | One stage of a plan that covers many years. A year, such as 2030, names it. This document also says "period". |
| Period weighting | A number that each investment period has, for example how much its costs count. |
| Warehouse | The store that holds each network and each version. There are three: JSON files, git and PostgreSQL. |
| Version | One saved state of a network. |
| Handover | The copy of a network that goes between Conductor and a solver for one solve. |
| Object store | A store of whole files, which Conductor reaches through one interface. Today it is a local folder. |
| Bucket | An object store of a cloud provider, such as Amazon S3 or Google Cloud Storage. |

## Summary

**Part 1.** A model with investment periods has the snapshots of each period. Conductor puts them end to end on one time axis. A second list, of the same length, gives the investment period of each snapshot. A model of two periods of 8,760 hours has one time axis of 17,520 snapshots, and each series has 17,520 numbers.

A series stays one list of numbers. So no table, parquet file or handover that holds a series changes. The new facts are two: the period of each snapshot, and the weightings of each period.

Three questions about Part 1 have their own answers:

- **Is a series on such a time axis a new kind of value?** No. It is still one number for each snapshot. A value with one number for each period is a new kind, and no PyPSA attribute needs it (decision 8).
- **Does the frontend break?** Not for a network with no periods. For a network with periods the pages open and the charts draw, but a CSV import can put values in the wrong period (section 1.8).
- **Can the backend go first?** Yes, with two refusals in the backend and about 200 lines in the frontend (decision 9).

**Part 2.** A solve writes its output series as parquet files. Keep those files in the object store. PostgreSQL then keeps one small row for each series, which names the files. Input series stay as arrays in PostgreSQL. A setting chooses this for each deployment, and its default keeps today's form. Use no PostgreSQL extension.

Compression is not the main cost. PostgreSQL already stores these series at 45% of their raw size, and the best form that was measured reaches 29%. Three costs are larger:

- A solve writes each output series into the database twice.
- Each solved version of a large network keeps about 270 MB in the database.
- A GB in a managed database costs 5 to 9 times a GB in a bucket. A bucket also has colder storage classes, which cost less again for results that are read rarely.

---

# Part 1. Investment periods on the time axis

## 1.1 What an investment period is

**In one sentence:** an investment period is one stage of a plan that covers many years, and a year such as 2030 names it.

### The question that one year cannot answer

Most networks describe one year. The time axis holds the snapshots of that year, for example 8,760 hours. The solver chooses how much of each plant to build, and that capacity is there for the whole year. The answer is the cheapest system for that one year.

A planner often asks a different question: what must we build first, and what can wait? One year cannot answer it, because the facts change from year to year:

- Demand grows.
- A wind farm costs less to build in 2040 than in 2030.
- An old plant closes at the end of its lifetime.
- A carbon limit gets lower.

### The idea

The solver makes two kinds of choice:

- **How to run the plants.** The solver makes this choice for each snapshot.
- **Which plants exist.** In a model of one year the solver makes this choice one time, and those plants exist at every snapshot.

So a model of one year cannot say that a wind farm arrives in 2040, or that a coal plant closes in 2035. A stage is a point in the plan where the set of plants can change. Inside one stage the set of plants is fixed, and only the way they run changes from snapshot to snapshot.

A model with investment periods divides the plan into such stages. Each stage is an investment period. Each period has its own snapshots, so it has its own demand and its own weather. A modeller chooses few periods, for example one for each ten years, because each period adds a year of snapshots to the problem.

The solver solves all the periods as one problem. So a decision for 2030 can use what the model says about 2040. Three rules connect the periods:

- **A plant has a build year and a lifetime.** The plant is there in each period from its build year until its lifetime ends. PyPSA calls these `build_year` and `lifetime`.
- **Capacity carries forward.** A plant that is built for 2030 still works in 2040. The solver uses it there, and does not build a second plant.
- **Each period has weightings.** A planner counts a cost in 2040 as less than the same cost in 2030. One weighting of the period says how much less. A second weighting says how many years the period stands for.

### An example

A region has one bus, `north`. Two kinds of plant are possible:

- A gas plant. It costs 10 for each MW in each period, and 50 for each MWh that it gives.
- A wind farm. It costs 20 for each MW in each period, and nothing to run. It cannot be ready before 2040.

The plan has two investment periods, 2030 and 2040. To keep the example small, each period has two snapshots only, at 00:00 and at 12:00. Each snapshot counts as one hour. A real model has a full year of snapshots for each period.

| Investment period | Snapshot | Demand | Share of its capacity that the wind farm can give |
|---|---|---|---|
| 2030 | 00:00 | 50 MW | no wind farm yet |
| 2030 | 12:00 | 60 MW | no wind farm yet |
| 2040 | 00:00 | 70 MW | 0.5 |
| 2040 | 12:00 | 80 MW | 0.25 |

A cost in 2040 counts 0.74 times the same cost in 2030.

This is the answer that PyPSA 1.4.0 gave with the HiGHS solver:

| | 2030 | 2040 |
|---|---|---|
| Gas plant | 60 MW, built for 2030 | The same 60 MW |
| Wind farm | Not there | 140 MW, built for 2040 |
| At 00:00 | Gas gives 50 MW | Wind gives 70 MW |
| At 12:00 | Gas gives 60 MW | Wind gives 35 MW, and gas gives 45 MW |

The last cell shows why the periods are one problem. At 12:00 in 2040 the wind is weak. The solver uses the gas plant of 2030 for the 45 MW that the wind cannot give. It builds no second gas plant.

The two snapshots of 2040 were also solved alone, as a model of one year. That solve does not know that a gas plant exists, so it builds a new gas plant of 45 MW. Separate solves for each period cannot carry capacity from one period to the next.

### What periods change in a solve

1. **The solver gets the snapshots of every period.** Two periods of 8,760 hours make 17,520 snapshots. Each series has one number for each of them.
2. **A plant is active only in the periods of its lifetime.** The wind farm gives 0 in 2030, because its build year is 2040.
3. **The solver chooses one capacity for each plant, and not one for each period.** The gas plant is 60 MW in 2030 and in 2040. A modeller who wants a second plant for 2040 adds a second plant with the build year 2040. PyPSA's own example names each generator with its build year, such as `generator ext 0 2040`.
4. **The total cost adds the costs of each period, times the weighting of that period.** The solver makes this total as small as possible.

The total cost of the example:

| Cost | Sum | Amount |
|---|---|---|
| Gas capacity in 2030 | 60 MW × 10 × 1.0 | 600 |
| Gas capacity in 2040 | 60 MW × 10 × 0.74 | 444 |
| Wind capacity in 2040 | 140 MW × 20 × 0.74 | 2,072 |
| Gas energy in 2030 | (50 + 60) MWh × 50 × 1.0 | 5,500 |
| Gas energy in 2040 | 45 MWh × 50 × 0.74 | 1,665 |
| **Total** | | **10,281** |

PyPSA reports 10,281 as the objective of this network.

Periods do not change the form of a result. The power of the gas plant is still a series, with one number for each snapshot.

### Why a time axis of many years is not enough

A series that covers many years is what this design stores. Section 1.3 puts the periods end to end on one time axis. But a plain time axis is only an ordered list of labels. A model with periods needs four facts that such a list does not hold:

- **Where each stage starts.** The solver needs this to apply `build_year` and `lifetime`. PyPSA does not read the year from a label. In a PyPSA-Eur model the labels of every period are dates of one weather year, such as 2013.
- **How many years each stage stands for.** A plan of 20 years has 175,200 hours, and the solver's problem grows with each snapshot. So a modeller gives the solver one year of snapshots for each period. The `years` weighting then says that this one year stands for ten years.
- **How much a cost in each stage counts.** This is the `objective` weighting.
- **That two stages are not neighbours in time.** The last snapshot of 2030 and the first snapshot of 2040 are ten years apart. A storage unit must not carry its energy from one to the other. PyPSA has attributes for this, such as `cyclic_state_of_charge_per_period`.

The four snapshots of the example were also solved on a plain time axis, with the labels `2030-01-01 00:00` to `2040-01-01 12:00` and no periods. PyPSA then ignored `build_year`:

| | With periods | The same snapshots on a plain time axis |
|---|---|---|
| Gas plant | 60 MW | 17.5 MW |
| Wind farm | 140 MW, active from 2040 | 250 MW, active in every snapshot |
| Who gives the demand of 2030 | The gas plant | The wind farm, ten years before it can exist |
| Objective | 10,281 | 6,050 |

This is the wrong answer that Conductor gives today (section 1.2).

### What a snapshot weighting does, and what it does not do

A snapshot weighting answers one question: how much does this snapshot count? A period answers a different question: which stage is this snapshot in? The solver needs the second answer to know which plants exist.

Conductor has snapshot weightings today. The example was solved on the plain time axis with a snapshot weighting of 0.74 on the two snapshots of 2040. The answer is still wrong. The wind farm still gives the demand of 2030, and the objective is 5,822.5.

A modeller can get the correct answer with no periods, but only with three changes by hand:

| What periods do | What the modeller does by hand |
|---|---|
| The wind farm is not active in 2030 | Set its `p_max_pu` to 0 at each snapshot of 2030 |
| A cost of 2040 counts 0.74 times | Set a snapshot weighting of 0.74 at each snapshot of 2040 |
| A plant pays its capacity cost in each period of its lifetime | Change each capacity cost: 10 × 1.74 for gas, and 20 × 0.74 for wind |

With these three changes the plain time axis gave the answer of the periods: 60 MW of gas, 140 MW of wind, and an objective of 10,281.

This is why the change is small. The solver does the same sum in the two cases. What Conductor lacks is a place for one fact, "this snapshot is in 2040". Without that place:

- **Conductor refuses a PyPSA file with periods.** The file holds the period of each snapshot, and Conductor has nowhere to put it.
- **The modeller does the work of the solver.** Each component needs the three changes, and needs them again when a build year or a weighting changes.
- **The inputs no longer say what they mean.** The capacity cost of the wind farm reads 14.8, and its true value is 20.
- **A network that goes back to PyPSA has no periods.**

The measurement covers generators only. It does not show if the same three changes are enough for a storage unit, a line or a carbon limit.

### What Conductor needs for this

Conductor already holds `build_year` and `lifetime` on each component. Three things are missing:

- which investment period each snapshot belongs to;
- the weightings of each period;
- the instruction to the solver to use the periods.

Part 1 adds these three, and no more.

## 1.2 What Conductor does today, and the scope

### Today

Conductor has no place to say which periods exist. It keeps `build_year` and `lifetime`, and the solve ignores them.

- **A PyPSA file with periods is refused at import.**
- **A network that is built in Conductor gives a wrong answer with no warning.** The `multi-investment-optimisation` example solves to 365,755 in Conductor and to 17,981,241 in PyPSA, with different capacities. In Conductor every plant exists in every snapshot, and no cost has a weighting.

This is gap 4 of the PyPSA coverage report (`docs/examples/pypsa/COVERAGE.md:135-140`).

Issue #2561 is the epic for this work. It reports these facts, which this design did not measure again:

- 14 of the 54 PyPSA files of the interop test data fail at import for this reason.
- Two of the 14 are models with real periods, `APG_2023_2050.nc` and `APG_2023_2050_6Aug.nc`. The first has seven periods and 61,344 snapshots. Its period 2028 has 8,784 snapshots, because 2028 is a leap year.
- The other twelve have one period with a weighting of 1.0 (decision 10).

Issue #2561 calls a period a "build year". It draws the periods as one entry for each period, with the first position of that period. That form is option B of decision 1.

### Goal

A network can hold a time axis whose snapshots belong to investment periods, as a PyPSA model with periods does. An import keeps the periods, each warehouse keeps them with each version, and the PyPSA solve uses them.

### In scope

- The model of the time axis in `tz_ps_models`, and its checks.
- The three network warehouses, with the versions that they already hold.
- The PyPSA file import, the in-process `import_network`, the build of the `pypsa.Network`, and the solve.
- The HTTP contract for a read and a write of the time axis and of a series.

### Left out, and sized in section 1.11

- The full frontend for periods. Section 1.8 says what today's frontend does, and decision 9 sizes a small guard. Section 1.12 drafts the screens, which issue #2561 puts in the same epic.
- A write that repeats an existing time axis for each period.
- Custom constraints on a network with periods.
- A run values query that groups by period, and totals for each period in expressions. Issue #2561 puts the query in the same epic.
- A screen that makes or changes the periods of a network. A modeller gets periods from a PyPSA file or through the API.
- The power flow and the two fix methods on a network with periods (decision 12).
- Calliope. Calliope 0.7 has no investment periods.
- Stochastic scenarios (coverage gap 5). PyPSA keeps scenarios on the components, not on the snapshots.

## 1.3 How a network holds the periods

**In one sentence:** the periods go end to end on one time axis, and a second list gives the period of each snapshot.

This section and section 1.4 use the network of section 1.1. Its components are:

- one bus, `north`;
- one load, `demand`, with a series `p_set`;
- one generator, `gas`, with a constant `build_year` of 2030 and a constant `lifetime` of 30 years;
- one generator, `wind`, with a constant `build_year` of 2040, a constant `lifetime` of 25 years, and a series `p_max_pu`.

The series `p_max_pu` is the share of its capacity that the wind farm can give at each snapshot.

### From a table to one list

A modeller thinks of the demand as a table, with one row for each period:

| | 00:00 | 12:00 |
|---|---|---|
| **2030** | 50 | 60 |
| **2040** | 70 | 80 |

Conductor holds the same four numbers as one list. Read the table row by row:

```text
demand            [50,   60,   70,   80]
period of each    [2030, 2030, 2040, 2040]
```

The first list is the series. It has the form of every series that Conductor holds today. The second list is new. The network holds it once, for all its series.

### The time axis with two periods

The time axis has four snapshots: the two of 2030, then the two of 2040. Both periods use the same weather year, 2013, so their labels are the same. PyPSA-Eur builds its models with periods in this way.

| Position | Investment period | Label | `Load.demand.p_set` | `Generator.wind.p_max_pu` |
|---|---|---|---|---|
| 0 | 2030 | `2013-01-01 00:00:00` | 50 | 0.2 |
| 1 | 2030 | `2013-01-01 12:00:00` | 60 | 0.9 |
| 2 | 2040 | `2013-01-01 00:00:00` | 70 | 0.5 |
| 3 | 2040 | `2013-01-01 12:00:00` | 80 | 0.25 |

Read the table by column:

- The **Label** column is the list `timesteps`. Conductor holds this list today. The label at position 0 is now also at position 2.
- The **Investment period** column is the new list, `timestep_periods`. It has one whole number for each label.
- Each series column is one list of four numbers. `p_set` is `[50, 60, 70, 80]`. The demand of 2040 at 12:00 is the number at position 3.

A period is not a new dimension of a series. A period is a run of positions on the time axis. In a model of two periods of 8,760 hours, positions 0 to 8,759 are 2030, and positions 8,760 to 17,519 are 2040.

A network with no periods has an empty `timestep_periods`. Its time axis and its series are those of today.

### The data model, and what changes

**In short:** this is not a new type of attribute. The types of attribute do not change. The time axis of the network gains two fields.

Each attribute of a component has a value, and each value has a kind. The kind says what the numbers of the value are counted by:

| Kind | Its numbers | Example |
|---|---|---|
| `constant` | One number | A `marginal_cost` of 50 |
| `series` | One number for each snapshot | The demand `[50, 60, 70, 80]` |
| `curve` | One number for each breakpoint | A cost that depends on the output of a generator |

A series on a time axis with periods still has one number for each snapshot. So it is a `series`, and the list of kinds gains no entry. The data type of a number (true or false, whole number, number or text) does not change.

The diagram uses the entity names of the first data model discussion (<https://github.com/transition-zero/tz-ps-conductor/discussions/1>). It shows only the entities that this design touches.

```mermaid
erDiagram
    NETWORK_VERSIONS ||--o{ PARAMETERS : "has"
    VALUE_TYPES ||--o{ PARAMETERS : "is of type"

    NETWORK_VERSIONS {
        array Timesteps "The label of each snapshot"
        json SnapshotWeightings "One number for each snapshot"
        array TimestepPeriods "NEW. The period of each snapshot"
        json InvestmentPeriodWeightings "NEW. Two numbers for each period"
    }

    VALUE_TYPES {
        varchar Name "constant, series or curve. No new row"
    }

    PARAMETERS {
        varchar Component
        varchar Attribute
        varchar ValueType FK "No change"
        array Values "One number for each snapshot. No change"
    }
```

| Entity in the diagram | What it is in the code today |
|---|---|
| `NETWORK_VERSIONS` | The `version` table of PostgreSQL, and the top of the network document |
| `PARAMETERS` | The `value` table of PostgreSQL, and the `parameters` list of the network document |
| `VALUE_TYPES` | The `value_kind` column, and the enum `ValueKind` |

The change is on `NETWORK_VERSIONS` only. A network has one time axis, and all its series use it. So the network holds the periods one time, and no series holds them.

The first data model discussion also lists a value type `AnnualSeries`, with one value for each year. That is a value with one number for each period. It would be a new row in `VALUE_TYPES`. No PyPSA attribute needs it, so this design does not add it (decision 8).

### Why one list and not a table

- **The periods do not have to be the same length.** A table needs rows of one length. The last part of this section gives an example.
- **Each place that holds a series today holds one list.** Each number has a position. So nothing that holds a series changes: no document, no parquet file, no PostgreSQL row and no handover.
- **PyPSA writes this form to its own file.** Section 1.4 shows the file.

### What has one value for each period, and what does not

Only the period weightings have one value for each period. PyPSA has two, `objective` and `years`. The network holds them beside the time axis, in the order of the periods:

| Period | `objective`: how much a cost counts | `years`: the length of the period |
|---|---|---|
| 2030 | 1.0 | 10 |
| 2040 | 0.74 | 10 |

Nothing on a component has one value for each period:

- `build_year` and `lifetime` are constants of the component. The solver compares them with each period. `wind` has `build_year` 2040, so it is not active in 2030.
- `p_max_pu` of `wind` still has a number at positions 0 and 1. The solver does not use them, because `wind` is not active there.
- The capacity that the solver chooses, `p_nom_opt`, is one number for each component: 60 MW for `gas` and 140 MW for `wind`.

### Periods that are not the same length

PyPSA's own example gives each period its own dates. This time axis has three snapshots in 2030 and two in 2040:

| Position | Investment period | Label |
|---|---|---|
| 0 | 2030 | `2030-01-01 00:00` |
| 1 | 2030 | `2030-01-01 08:00` |
| 2 | 2030 | `2030-01-01 16:00` |
| 3 | 2040 | `2040-01-01 00:00` |
| 4 | 2040 | `2040-01-01 12:00` |

`timestep_periods` is `[2030, 2030, 2030, 2040, 2040]`, and each series has five numbers.

## 1.4 The example in each place that holds it

This section shows the network of section 1.3 in each store and each message. PyPSA 1.4.0 built and solved the network with HiGHS, so each number is a measured number.

### The network document

This is the document as the JSON and git warehouses store it. The two new keys are `timestep_periods` and `investment_period_weightings`. Every other key has today's form.

```json
{
  "name": "two-periods",
  "framework_name": "pypsa",
  "timesteps": ["2013-01-01 00:00:00", "2013-01-01 12:00:00",
                "2013-01-01 00:00:00", "2013-01-01 12:00:00"],
  "timestep_periods": [2030, 2030, 2040, 2040],
  "investment_period_weightings": {"objective": [1.0, 0.74], "years": [10.0, 10.0]},
  "components": [
    {"component_type": "Bus", "name": "north"},
    {"component_type": "Load", "name": "demand", "bus": "north"},
    {"component_type": "Generator", "name": "gas", "bus": "north",
     "p_nom_extendable": true, "capital_cost": 10.0, "marginal_cost": 50.0,
     "build_year": 2030, "lifetime": 30.0},
    {"component_type": "Generator", "name": "wind", "bus": "north",
     "p_nom_extendable": true, "capital_cost": 20.0,
     "build_year": 2040, "lifetime": 25.0}
  ],
  "parameters": [
    {"component_type": "Load", "component_name": "demand", "attribute": "p_set",
     "values": [50.0, 60.0, 70.0, 80.0], "form": "inline"},
    {"component_type": "Generator", "component_name": "wind", "attribute": "p_max_pu",
     "values": [0.2, 0.9, 0.5, 0.25], "form": "inline"}
  ]
}
```

A network with no periods has neither new key. Its document is the document of today, byte for byte.

### The series in a parquet file

A long series is not in the document. It is in a parquet file, with one row for each number. The columns are those of today (`tz_ps_models/series_table.py:12-18`). The column `timestep_index` is the position on the time axis, so the file has no period column and no label column.

| `component_type` | `component_name` | `attribute` | `timestep_index` | `value` |
|---|---|---|---|---|
| Load | demand | p_set | 0 | 50 |
| Load | demand | p_set | 1 | 60 |
| Load | demand | p_set | 2 | 70 |
| Load | demand | p_set | 3 | 80 |
| Generator | wind | p_max_pu | 0 | 0.2 |
| Generator | wind | p_max_pu | 1 | 0.9 |
| Generator | wind | p_max_pu | 2 | 0.5 |
| Generator | wind | p_max_pu | 3 | 0.25 |

A handover to a solver is this file and the document. So the handover has the same form too.

### The rows in PostgreSQL

The `version` row gains two columns. The `value` row, which holds one series, does not change.

| Table | Column | Value | New |
|---|---|---|---|
| `version` | `timesteps` | `{"2013-01-01 00:00:00","2013-01-01 12:00:00","2013-01-01 00:00:00","2013-01-01 12:00:00"}` | No |
| `version` | `timestep_periods` | `{2030,2030,2040,2040}` | Yes |
| `version` | `investment_period_weightings` | `{"objective": [1.0, 0.74], "years": [10.0, 10.0]}` | Yes |
| `value`, for `Load.demand.p_set` | `value_kind` | `series` | No |
| `value`, for `Load.demand.p_set` | `values` | `{50,60,70,80}` | No |
| `value`, for `Load.demand.p_set` | `length` | 4 | No |

### What PyPSA receives

PyPSA wants each snapshot as a pair: the period and the label. Conductor makes the pairs from the two lists when it builds the PyPSA network. PyPSA then shows the series like this:

```text
                            demand
period timestep
2030   2013-01-01 00:00:00    50.0
       2013-01-01 12:00:00    60.0
2040   2013-01-01 00:00:00    70.0
       2013-01-01 12:00:00    80.0
```

PyPSA's own file has the same form as the Conductor document. This is what PyPSA wrote to a NetCDF file for this network:

| Variable in the file | Value |
|---|---|
| `snapshots` | `[0, 1, 2, 3]` |
| `snapshots_period` | `[2030, 2030, 2040, 2040]` |
| `snapshots_timestep` | the four labels |
| `investment_periods` | `[2030, 2040]` |
| `investment_periods_objective` | `[1.0, 0.74]` |
| `investment_periods_years` | `[10.0, 10.0]` |
| `loads_t_p_set` | `[[50], [60], [70], [80]]` |

So PyPSA also stores a position for each snapshot, and two lists beside it. An import copies `snapshots_timestep` to `timesteps` and `snapshots_period` to `timestep_periods`.

### The results

Each output series is also one list of four numbers, in the order of the time axis.

| Position | Investment period | `Generator.gas.p` | `Generator.wind.p` |
|---|---|---|---|
| 0 | 2030 | 50 | 0 |
| 1 | 2030 | 60 | 0 |
| 2 | 2040 | 0 | 70 |
| 3 | 2040 | 45 | 35 |

These are the numbers of the answer table in section 1.1. The objective is 10,281.

### What a read answers

A read of the input series over HTTP answers the body of today with one more property:

```json
{
  "version_id": "…",
  "timesteps": ["2013-01-01 00:00:00", "2013-01-01 12:00:00",
                "2013-01-01 00:00:00", "2013-01-01 12:00:00"],
  "timestep_periods": [2030, 2030, 2040, 2040],
  "series": {
    "loads": {"p_set": {"demand": [50.0, 60.0, 70.0, 80.0]}},
    "generators": {"p_max_pu": {"wind": [0.2, 0.9, 0.5, 0.25]}}
  }
}
```

A network with no periods answers `"timestep_periods": []`.

### A slice

A slice is a new version that keeps only some snapshots. A modeller keeps only 2040. The slice keeps positions 2 and 3 of each list:

| Held value | Before | After |
|---|---|---|
| `timesteps` | four labels | `["2013-01-01 00:00:00", "2013-01-01 12:00:00"]` |
| `timestep_periods` | `[2030, 2030, 2040, 2040]` | `[2040, 2040]` |
| `investment_period_weightings` | `{"objective": [1.0, 0.74], "years": [10, 10]}` | `{"objective": [0.74], "years": [10]}` |
| `Load.demand.p_set` | `[50, 60, 70, 80]` | `[70, 80]` |

### Values that are refused

| Value | Why Conductor refuses it |
|---|---|
| `timestep_periods` of `[2030, 2040, 2030, 2040]` | The periods go down along the time axis. PyPSA accepts this and gives an answer, so Conductor must refuse it. |
| `timestep_periods` of `[2030, 2030, 2040]` for four labels | Each label must have one period. |
| The labels `a, a, b, b` with the periods `2030, 2030, 2040, 2040` | The label `a` is twice in 2030. |
| An `objective` weighting of `[1.0]` for two periods | Each period must have one value. |
| A series of two numbers on this time axis | A series has one number for each snapshot. This is today's rule, and it does not change. |

## 1.5 Facts that the design depends on

Sections 1.1 to 1.4 are enough to read the decisions. This section is the evidence behind them.

### What PyPSA needs

Each fact below was read in the PyPSA source or measured against PyPSA 1.4.0 with HiGHS.

- **A snapshot is a pair.** The snapshots are a pandas `MultiIndex` of exactly two levels, `period` and `timestep` (`pypsa/network/index.py:98-103`). PyPSA refuses a third level.
- **A period is a whole number.** `set_investment_periods` requires integers that are unique and that increase (`pypsa/network/index.py:334-343`).
- **PyPSA does not apply that rule to the snapshots.** One test network held the periods `2030, 2040, 2030, 2040`, and one held `2040, 2040, 2030, 2030`. PyPSA solved each with no error. So Conductor must apply the rule.
- **A period has two weightings.** `investment_period_weightings` holds `objective` and `years`, one value of each for each period. Each defaults to 1.
- **A file writes two lists.** The NetCDF file holds `snapshots_period` and `snapshots_timestep`, one value of each for each snapshot. It holds `investment_periods_objective` and `investment_periods_years`, one value of each for each period. Section 1.4 shows this form.
- **The solve needs a flag.** `optimize(multi_investment_periods=True)` applies the period weightings to the objective. The network of section 1.3 gave 10,281 with the flag and 11,150 without it. An earlier test network of two periods gave 44,068 with the flag and 67,621 without it.
- **`build_year` and `lifetime` decide when a component is active.** In the network of section 1.3, `wind` gave 0 in 2030 with the flag and also without it. So PyPSA applied `build_year` in the two cases there. The measurement does not show if that is true for every network.
- **Labels can repeat.** Two snapshots in different periods can have the same `timestep` label. PyPSA's own example gives each period its own dates. PyPSA-Eur gives each period the same weather year.
- **Results stay flat.** Each output frame has one row for each snapshot, in the order of the snapshots. `p_nom_opt` stays one number for each component. So an output series is still one list with one number for each snapshot.

### What Conductor holds today

- **The time axis is one list of text labels.** The field is `NetworkModel.timesteps` (`backend/libs/tz_ps_models/src/tz_ps_models/network.py:251`). Each label must be different from every other label (`network.py:136-138`).
- **Conductor refuses a label of two parts.** `normalise_timestep` raises `StructuredTimestepsError` for a tuple (`tz_ps_models/values.py:218-219`). The PyPSA import sets `base_model.timesteps` from the snapshots (`tz_ps_pypsa/dynamics.py:281`), so an import of a file with periods fails there.
- **The file reader already reads both levels.** `_read_snapshots` builds the `MultiIndex` from `snapshots_period` and `snapshots_timestep` (`tz_ps_files_pypsa/_projection.py:103-111`). The reader logs the period weightings as left out (`_projection.py:141-155`).
- **Every store of series uses the position, not the label.** The parquet form names a number by `timestep_index` (`tz_ps_models/series_table.py:12-18`). PostgreSQL keeps an array for each series (`pg/_schema.py:236`). A slice names the positions to keep (`dw/warehouse.py:148-155`).
- **`build_year` and `lifetime` are kept.** They are inputs of the components, and the solve ignores them.
- **Snapshot weightings are the pattern to copy.** A snapshot weighting is a number for each snapshot, for example how many hours the snapshot stands for. The snapshot weightings are a field beside `timesteps`, and the framework declares their names. A weighting is stored only when it is not 1 (`tz_ps_models/snapshot_weightings.py:30-52`). The design is `docs/specs/2026-11-06-snapshot-weightings-design.md`.

### Why the change is not trivial

- **Labels are no longer unique on the whole time axis.** In the example of section 1.3 two snapshots have the label `2013-01-01 00:00:00`. Each of these depends on a unique label:
  - the check in `normalise_timesteps` (`network.py:136-138`);
  - the slice, which finds a position from a label through a dictionary (`backend/src/tz_ps_conductor/timestep_slices.py:18`);
  - `TimestepsSlice.keep` in the contract, which is a list of labels (`contracts/openapi/core-api.yaml:2226-2237`).
- **`NetworkModel` checks `timesteps` alone.** The field validator and `__setattr__` (`network.py:268-271`, `:349-357`) see the labels and not the periods. A rule that needs both must run on the whole `NetworkModel`.
- **PyPSA accepts periods in the wrong order and gives an answer.** A check in Conductor is the only guard.
- **The solve flag changes the answer.** A network with periods that is solved without `multi_investment_periods=True` is the silent loss of gap 4, in a new form.
- **Three warehouses hold versions saved before this change.** Each must read an old version as a time axis with no periods, with no rewrite.
- **The solver writes labels back as text.** `str(snapshot)` on a snapshot of two levels gives `(2030, '2013-01-01 00:00:00')` (`tz_ps_solver_pypsa/statics.py:63`). The warehouse takes the parent's labels when the parent has them (`dw/adapters/outbound/_solved_document.py:199-203`), so this is wrong only for a parent with no time axis.
- **Measures over time must still add up.** PyPSA's statistics multiply some totals by the `objective` period weighting (`pypsa/statistics/expressions.py:773`, `:889`, `:1713`). The measures code multiplies each snapshot's value by a snapshot weighting (`tz_ps_solver_pypsa/_measures.py:217`). A test must show that the values over time add up to the total.
- **The part-year warning adds up the whole time axis.** `find_part_year_investment` compares the summed `objective` snapshot weighting with one year (`network.py:781-792`). With three periods of one year each, the sum is three years.
- **The stored solve gives PyPSA series frames with plain labels.** The solver builds each series frame from the labels alone (`tz_ps_solver_support/_wide_frames.py:68-70`) and gives the frame to PyPSA (`tz_ps_solver_pypsa/_input_handover.py:38`). With repeated labels PyPSA refuses the frame with "cannot reindex on an axis with duplicate labels". This was measured.
- **The measures code fails on a network with periods.** PyPSA's statistics give one column for each period. `build_measure_values` expects one total (`tz_ps_solver_pypsa/_measures.py:142`, `:220`). On a solved network of two periods it raised `ValueError: Per-column arrays must each be 1-dimensional`. Decision 11 says what a total is.
- **Three run methods do not use the optimisation flag.** They are the power flow and the two fix methods (`tz_ps_solver_pypsa/solver.py:104-109`). Each writes the text of the pair as a label (`_power_flow.py:83`, `_fix_methods.py:62`). Decision 12 says what they do.
- **Three more places check or compare labels alone.** They are the unique label check of the HTTP layer (`tz_ps_http/schemas.py:242-251`), the version comparison (`backend/src/tz_ps_conductor/version_comparison.py:163-164`) and the run comparison (`tz_ps_http/comparisons.py:65-72`).
- **The file reader takes the two levels in the order of the file's variables,** and gives them no names (`tz_ps_files_pypsa/_projection.py:110`, `:173-180`).
- **One solver path already leaves such a network to PyPSA.** The sparse Kirchhoff build uses PyPSA's own build when `network._multi_invest` is set (`tz_ps_solver_pypsa/_sparse_kirchhoff.py:43`). No change is necessary there, but a test must cover it.

## 1.6 Decisions

Each decision starts with the question in plain words. Section 1.7 describes the design that the recommendations give.

### 1. How the time axis holds the periods

**The question:** in which form does a network say which period each snapshot belongs to?

- **Option A: one period for each snapshot.** A new field `timestep_periods` holds one whole number for each entry of `timesteps`, such as `[2030, 2030, 2040, 2040]`. An empty list means no periods.
  - It is the form that PyPSA writes to a file.
  - It is the form of `snapshot_weightings`: a list with one value for each snapshot.
  - A slice keeps the period at each kept position, as it keeps each weighting.
  - A read of a window of the time axis takes the same window of both lists.
  - It can hold periods in the wrong order, so a check must refuse them.
  - It repeats each period number once for each snapshot. Three periods of 8,760 snapshots are 26,280 integers. That is about 105 KB in a PostgreSQL row before compression, beside about 600 KB of labels.
- **Option B: one entry for each period, with a count.** A list such as `[{"period": 2030, "snapshots": 8760}, {"period": 2040, "snapshots": 8760}]`.
  - It is small, and it cannot hold periods in the wrong order.
  - Each reader that needs the period of a snapshot must expand it. A window read and a slice must each work out new counts.
- **Option C: the period inside each label,** such as `2030|2013-01-01 00:00:00`.
  - No field is added, and labels stay unique.
  - Each client must take the label apart. A label that holds the separator is ambiguous. A chart cannot read the label as a date.
- **Option D: one shared list of labels, and a list of periods.** The time axis is each period times each label. This is the table of section 1.3.
  - It cannot hold PyPSA's own example, in which each period has its own dates.

**Recommendation:** A. Each place that holds `timesteps` then holds `timestep_periods` beside it, and nothing that holds a series changes.

### 2. Which labels must be unique

**The question:** today no two snapshots can have the same label. Can two snapshots in different periods have the same label?

- **Option A: unique inside one period.** `2013-01-01 00:00:00` can be in 2030 and in 2040, but not twice in 2030. A network with no periods keeps today's rule.
- **Option B: unique on the whole time axis.** A PyPSA-Eur network repeats the labels of the weather year in each period. Conductor then refuses an import of it. Conductor never rewrites a label, so the modeller cannot repair the file in Conductor.

**Recommendation:** A. The cost is that a label alone no longer names a snapshot. Decision 5 says what each write that takes labels does.

### 3. Where the period weightings are kept

**The question:** where does the network keep the two numbers that each period has?

- **Option A: a field of named weightings, as `snapshot_weightings` is.** `investment_period_weightings` maps each name to one value for each period. Each framework declares its names: PyPSA declares `objective` and `years`. A weighting that is 1 for each period is not stored. A network of a framework that declares no names takes no periods.
- **Option B: two fixed fields, `objective` and `years`.** This puts PyPSA's names in the framework-neutral model, which decision 1 of the snapshot weightings design refused.

**Recommendation:** A.

A weighting of 0 follows decision 9 of the snapshot weightings design. A network stores an `objective` period weighting of 0. The solve refuses such a network and names the period. PyPSA divides each bus price by the period weighting (`pypsa/optimization/optimize.py:1268-1276`), so the price has no value there.

### 4. When the solve uses the periods

**The question:** does the modeller choose if a solve uses the periods?

- **Option A: always, when the network holds periods.** The solver passes `multi_investment_periods=True` for such a network and takes no option.
- **Option B: a solve option that the modeller sets.** With the option off, the answer ignores the period weightings, and gives no warning.

**Recommendation:** A. A network with periods has one meaning.

### 5. What a write that takes labels does

**The question:** three writes name a snapshot by its label. A label can now name two snapshots. What must each write take?

- **`PUT …/timesteps`** replaces the time axis. It gains an optional `timestep_periods`, with one number for each label, and an optional `investment_period_weightings`.
  - A body with `"timestep_periods": []` sets a time axis with no periods.
  - The backend refuses a body with no `timestep_periods` when the network holds periods. A client that was written before this change sends such a body. Without this rule, that client removes the periods and tells nobody.
- **`POST …/timesteps:slice`** takes `keep`, a list of labels. For a network with periods, the backend refuses a body that gives only `keep`, because a label can name two snapshots. The options for the new form are:
  - **Option A:** the body must also give `keep_periods`, one number for each label of `keep`.
  - **Option B:** each entry of `keep` becomes an object `{"period": 2030, "timestep": "..."}`. This changes the type of an existing field.
  - **Option C:** the body gives positions and no labels. This is a second way to name a snapshot.
- **A pandas `Series` written through the Python library** is read by its index. For a network with periods, the index must have two levels, the period and the label, in the order of the time axis.
- **The `timesteps` setter and `Network.set_timesteps` of the Python library** set a time axis with no periods (`backend/src/tz_ps_conductor/network.py:1337-1341`). On a network that holds periods they are refused, as the `PUT` is. `set_time_axis` with an empty `timestep_periods` removes the periods on purpose.
- **`POST …/networks`,** which makes a network, takes an optional `timestep_periods` beside `timesteps`.
- **A write with the same labels and different periods is a change of the time axis.** Today a `PUT …/timesteps` with the same labels writes nothing (`backend/src/tz_ps_conductor/project.py:1216-1218`). That comparison must use the labels and the periods. The rule that refuses a new time axis while series exist then applies.
- **A slice that removes a period that a global constraint names** is refused, with a problem that names the constraint. PyPSA skips such a constraint and gives no message (`pypsa/optimization/global_constraints.py:371-372`).

**Recommendation:** A for the slice. It is the same two lists as the model.

The two refusals are the guards that decision 9 uses. They protect each client that does not know periods: today's frontend, a notebook and an MCP client.

### 6. What a read gives

**The question:** does each read give the periods, or only a read of a network that has periods?

- **Option A: each body that holds `timesteps` also holds `timestep_periods`,** always present, and empty for a network with no periods. A client reads one shape.
- **Option B: the property is left out for a network with no periods.** A client must test for it.

**Recommendation:** A. The bodies are:

- the network document;
- `NetworkSeries`, and the read of one series;
- the results series;
- `DerivedValueResults`;
- the run measures, and the run comparison;
- the step preview, and the expression preview;
- `NetworkResults` and `RunResults`, which name the labels `snapshots`.

Two more rules follow:

- **The two CSV routes of the backend gain a `period` column for a network with periods,** before the `timestep` column. Their contract says that the file reads back unchanged through the series import (`contracts/openapi/core-api.yaml:6686-6699`). The file of a network with no periods does not change.
- **Two time axes are the same when their labels and their periods are the same.** The version comparison, the run comparison and the frontend's draft of series edits use this rule.

One more choice follows. The contract can list the new property as `required`, or not.

- **Listed as `required`:** the generated client types the property as always there. Two typed test objects of the frontend then need one line each (section 1.8).
- **Not listed:** no frontend line changes, and each client must allow for a body without the property.

### 7. Custom constraints on a network with periods

**The question:** a modeller can write a limit of their own, such as a carbon limit. What does that limit count when the network has periods?

A custom constraint is the weighted sum of a quantity over every snapshot (`tz_ps_solver_pypsa/_custom_constraints.py`). With periods, PyPSA's own global constraints also multiply each period by its `years` weighting. The custom constraint does not.

- **Option A: refuse the solve** of a network that holds periods and a custom constraint, with a problem that names the constraint.
- **Option B: solve, and sum over every snapshot as today.** The limit then counts each period once, which is not what PyPSA's own carbon limit counts.

**Recommendation:** A, until a later part decides what the sum means.

A derived value can have the same fault. This was not checked.

### 8. Whether this is a new kind of value

**The question:** Conductor has kinds of value, such as a constant and a series. Is "a series with periods" a new kind?

**The answer in plain words:** it depends on which value. Two different values can have that name.

| The value | Example | A new kind? |
|---|---|---|
| A series on a time axis with periods | The demand `[50, 60, 70, 80]` | No. It has one number for each snapshot, as every series has. |
| A value with one number for each period | A build cost of `[900, 700]` for 2030 and 2040 | Yes. Its numbers are counted by period and not by snapshot. No PyPSA attribute has this form. |

Three places in the code name the kind of a value:

- **The kind of a held value.** The enum `ValueKind` says what the numbers of a value are counted by (`tz_ps_models/parameter.py:49-64`). A `constant` is one number. A `series` is one number for each snapshot. A `curve` is one number for each breakpoint.
- **The kind of a stored value.** The column `value_kind` of the PostgreSQL `value` table holds `scalar`, `constant`, `curve` or `series` (`pg/_schema.py:200-212`).
- **The type that a framework declares for an attribute.** PyPSA's registry gives each attribute a token such as `float`, `static or series` or `series` (`tz_ps_pypsa/registry/vocabulary.py:26-37`).

The options:

- **Option A: no new kind. A series on a time axis with periods is a `series`.**
  - Its numbers are still one for each snapshot, which is the meaning of `series`. Section 1.4 shows the same list in the document, the parquet file and the PostgreSQL row.
  - The periods are a fact of the time axis, and a network has one time axis. So all the series of a network have periods, or none has. A kind on each value repeats that one fact on each series. A new rule must then refuse a network in which a value and the time axis disagree.
  - PyPSA declares no other type. An attribute with the token `static or series` takes the same series with periods and without them.
  - A change to the periods of a time axis touches no series. With a kind on each value, such a change gives each series a new kind. In PostgreSQL a changed row is a new row, so each series is written again.
- **Option B: a new kind for a series on a time axis with periods,** for example `period_series`. The numbers are the same, and the name is new.
  - A client that holds one value can see from it that the time axis has periods. But each body that holds a series also holds `timestep_periods` (decision 6), which says that and also says where each period starts.
  - 35 source files of the backend name `ValueKind`. Each one that tests for a series must treat the two kinds as one.
  - A client that was written before this change does not know the new kind. So the backend cannot go before the frontend (decision 9).
- **Option C: a new kind for a value with one number for each period.** This is a new kind by the meaning of `ValueKind`: the numbers are counted by period, not by snapshot. The curve kind was added for the same reason.
  - No attribute of PyPSA 1.4.0 has this form. The registry has three attributes that mention a period. `GlobalConstraint.investment_period` is one whole number that names a period. `StorageUnit.state_of_charge_initial_per_period` is a yes or no value. `Carrier.max_growth` is one number, which PyPSA applies in each period.
  - In PyPSA, a cost that changes from period to period is not one attribute with two numbers. The modeller adds one component for each build year, and each component has one cost (section 1.1).
  - PyPSA's period weightings have this form. They belong to the time axis and not to a component, as the snapshot weightings do (decision 3).
  - A result for each period, such as the capacity that is active in each period, has this form. PyPSA works these out on request and does not hold them. Section 1.11 sizes them as a query.
  - A framework that takes a cost for each year, as OSeMOSYS does, needs this kind. No registered framework is such a framework today.
  - The size is about 700 lines with tests in the backend. The parts are the enum member, a length rule, the PostgreSQL check, the document form, the slice, and the HTTP read and write. An editor in the frontend is more.

**Recommendation:** A for this work, and C when a framework first declares an attribute with one value for each period. B stores no new fact.

### 9. Whether the backend goes before the frontend

**The question:** can the backend change be released before the frontend knows periods?

Section 1.8 lists what today's frontend does with each kind of network. In short: a network with no periods behaves as today, and a network with periods opens, charts and solves. But one path of today's frontend writes wrong data for a network whose labels repeat: the import of a file that matches its rows by label.

A network with periods can exist as soon as the backend change is released. A modeller can import a PyPSA file with periods through today's frontend, because the frontend only passes the file on.

- **Option A: the backend alone, with no frontend change.**
  - The two refusals of decision 5 stop the frontend's slice form and its form for the time axis.
  - The import of a file by label is not stopped. The frontend puts each value at a position and sends positions, so the backend cannot see the error.
- **Option B: the backend, and a small guard in the frontend in the same epic.** For a network whose `timestep_periods` is not empty, the frontend does this:
  - It refuses a file that has a label column, with a message. A file or a paste of one column is matched by position, as today.
  - It knows a draft of series edits by the labels and the periods of its time axis.
  - It hides the slice form and the form for the time axis.
  - It shows the period beside each label in the value grid.
  - It gives each table row a key that does not depend on the label.
  - The size is about 200 lines with tests, in about six files.
- **Option C: the backend waits until the full frontend for periods is designed and built.** Section 1.11 sizes that at about 2,000 lines.

**Recommendation:** B. With it, no path of the frontend writes wrong data, and the backend does not wait for a frontend design. The guard must be in the first release that can import a file with periods (section 1.9).

An earlier form of the guard matched a labelled file by position. That puts a file whose rows are in another order at the wrong snapshots, with no message. So the guard refuses the file.

### 10. A file with one investment period

**The question:** some PyPSA files have a time axis of two levels and only one period. Does Conductor keep that one period?

Issue #2561 found twelve such files in the interop test data, from PyPSA-USA and PyPSA-GB. Each has one period with a weighting of 1.0.

- **Option A: keep the one period.** The import has one rule, and an export writes the file back as it was. The solve passes the flag, so `build_year` and `lifetime` apply against that one period.
- **Option B: remove the period at import, with a warning.** The network then solves as it does today. An export does not write the period back.

**Recommendation:** A. A review of this design read the twelve files. It reports that each PyPSA-USA file has no generator that is inactive in its one period, and that the PyPSA-GB files have no `build_year`. The objective of the twelve files with the flag was not measured, so the test plan has a test for it. Issue #515 covers the same files.

### 11. What a total for one period is

**The question:** a measure, such as the supply of a generator, has a value at each snapshot and a total. What is the total when the network has periods?

These facts were measured on the network of section 1.3:

- PyPSA gives one total for each period. It gives no total for the whole time axis.
- PyPSA does not apply the period weighting to `supply` or to `optimal_capacity`. The supply of `gas` in 2040 is 45.
- PyPSA applies the `objective` period weighting to `opex` and `capex`. The `opex` of `gas` in 2040 is 1,665, which is 2,250 × 0.74.
- Conductor's values over time use the snapshot weighting only (`tz_ps_solver_pypsa/_measures.py:213-217`).
- Today's code fails on these totals (section 1.5).

The options:

- **Option A: keep PyPSA's totals, one for each period.** The run values gain a `period` column, which is empty for a network with no periods. A measure has no total over all periods. A modeller can check each number against PyPSA. For `opex`, the values over time of a period add up to the total only after the period weighting is applied.
- **Option B: Conductor works out each total from its values over time.** The values then add up with no rule. A cost total then differs from PyPSA's by the period weighting. `capex` has no values over time, so it still comes from PyPSA.
- **Option C: one total over all periods.** The periods stand for different numbers of years, so the sum has no meaning.

**Recommendation:** A. The run values file gains one column, and no file that holds a series changes. `APPLICATION_VERSION` moves.

### 12. The run methods that have no objective

**The question:** Conductor has four run methods. The decisions above cover `optimize`. What do the power flow and the two fix methods do with a network that holds periods?

- The three methods are `pf`, `fix_optimal_capacities` and `fix_optimal_dispatch` (`tz_ps_pypsa/methods.py`). None passes the flag.
- The power flow names each snapshot that did not converge by its label (`contracts/openapi/core-api.yaml:3698-3702`), and a label can repeat. The frontend marks a snapshot by its label (`frontend/src/features/solve/power-flow-convergence.tsx:49`).
- A review of this design reports that PyPSA's `pf` runs on a time axis with periods. This design did not measure the three methods.

The options:

- **Option A: refuse each of the three on a network with periods,** with a problem that names the method.
- **Option B: support the three in this work.** Each writes the labels of the `timestep` level. The power flow names a snapshot that did not converge by its period and its label, and the frontend marks it by position. About 250 lines with tests.

**Recommendation:** A for this work, and B is sized in section 1.11.

## 1.7 The design

This section describes recommendation A of each decision.

### `NetworkModel`

`NetworkModel` is the model of a network in `tz_ps_models`. It gains two fields beside `timesteps` and `snapshot_weightings`:

| Field | Type | Meaning |
|---|---|---|
| `timestep_periods` | `tuple[int, ...]` | The investment period of each snapshot, in the order of the time axis. Empty for a network with no periods. |
| `investment_period_weightings` | `dict[str, tuple[float, ...]]` | For each weighting name, one value for each period, in period order. A weighting of 1 for each period is not held. |

A property `investment_periods` gives the periods without repeats, for example `(2030, 2040)`.

`NetworkModel` applies these rules. A value that breaks one raises `InvalidInvestmentPeriodsError`, which lists each problem with its location, as `InvalidSnapshotWeightingsError` does.

1. `timestep_periods` is empty, or it has one entry for each entry of `timesteps`.
2. Each entry is a whole number. A boolean is refused.
3. The entries never decrease along the time axis. So the snapshots of one period are together, and the periods increase.
4. Two snapshots of one period do not have the same label.
5. Each weighting has a name that the framework declares, and one value for each period. Each value is finite and is 0 or more.
6. A network of a registered framework that declares no period weighting names holds no periods.

The `timesteps` setter sets a time axis with no periods, and its labels must be unique. On a network that holds periods it raises `InvalidInvestmentPeriodsError` (decision 5). One new method, `set_time_axis(timesteps, timestep_periods)`, sets both lists and applies rules 1 to 4 to them together. A change of the periods or of their weightings clears the results, as a change of the snapshot weightings does.

`find_part_year_investment` compares the summed `objective` snapshot weighting of each period with one year, and names the first period that is short.

### The framework

`Framework` gains `investment_period_weighting_names`, beside `snapshot_weighting_names` (`tz_ps_models/framework.py:258`). It is empty by default. `tz_ps_pypsa` declares `("objective", "years")`.

### The warehouses

- **The file warehouses.** The stored document gains the keys `timestep_periods` and `investment_period_weightings`. Each key is absent when it holds nothing, so a document saved before this change reads as it does today.
- **PostgreSQL.** One Alembic revision adds two columns to `version`: `timestep_periods integer[] NULL` and `investment_period_weightings jsonb NULL`. `NULL` means no periods, so no row is filled, as in revision `0013`.
- **A slice.** `TimestepsChange.keep_indices` does not change. Each adapter keeps the period at each kept position, and removes the weighting values of a period that keeps no snapshot. `build_document_with_kept_timesteps` (`dw/adapters/outbound/_series_codec.py:226`) and `build_kept_snapshot_weightings` are the places.
- **A handover.** `topology.json` is the document without its series, so it carries the two keys. `series.parquet` does not change.
- **Series.** No series table, array or parquet column changes. `timestep_index` is the position on the flat time axis.
- **The write of the period weightings.** It is a new kind of version content, `InvestmentPeriodWeightingsChange`, beside `SnapshotWeightingsChange` (`dw/warehouse.py:165-170`). Each of the three adapters writes it.
- **Before the warehouses hold periods,** each warehouse refuses to save a network that holds periods. The PostgreSQL adapter writes named columns (`pg/_saves.py:252-259`), so it would drop the periods and keep the repeated labels.

### PyPSA

- **Import.** The dynamics pass sets the labels from the `timestep` level and the periods from the `period` level. A new pass keeps the period weightings, as `import_snapshot_weightings` keeps the snapshot weightings (`tz_ps_pypsa/snapshot_weightings.py:20`). The file reader stops logging the period weightings as left out. It reads the two levels by their names, `snapshots_period` and `snapshots_timestep`, and not by the order of the file's variables.
- **Import refusals.** An import fails, with a located problem, when the periods are not whole numbers or decrease along the time axis. A time axis cannot be left out, so this is a failure and not a warning.
- **Build.** `build_pypsa_network_with_snapshots` (`tz_ps_files_pypsa/pypsa_network.py:36`) gives PyPSA a `MultiIndex` of the two lists when the network holds periods, and then sets `investment_period_weightings`. The solver's read of the series handover gives each series frame the same index of two levels (`tz_ps_solver_support/_wide_frames.py`). `series.parquet` stays by position.
- **Solve.** The solver passes `multi_investment_periods=True` when the network holds periods. Before the solve it refuses an `objective` period weighting of 0, and it refuses the power flow and the two fix methods (decisions 3 and 12).
- **Results.** The solver writes the labels of the `timestep` level into the output document, not the text of the pair.
- **Measures.** The measures code writes one total for each period, and the run values gain a `period` column (decision 11). `APPLICATION_VERSION` moves. `backend/CLAUDE.md` requires this for a change to how measures are worked out.
- **Export.** The writer calls the same build, so PyPSA writes both levels and the period weightings.

### The HTTP contract

- Each body of decision 6 gains `timestep_periods`.
- `PUT …/timesteps` and `POST …/timesteps:slice` change as decision 5 says. Each refuses a body with no periods for a network that holds periods, with the problem type below.
- A new resource mirrors the snapshot weightings: `GET` and `PUT …/networks/{name}/investment-period-weightings`. The body is `{"version_id": …, "periods": [2030, 2040], "weightings": {"objective": […], "years": […]}}`. The `GET` answers each name that the framework declares, so a client learns from it if a framework has periods. The `PUT` replaces the weightings as a new version, with `If-Match`, and is allowed while the network holds series.
- A refused value answers `422` with the new problem type `/problems/invalid-investment-periods`. A new problem type is a contract change.
- The network comparison gains an `investment_periods` block, in the form of `SnapshotWeightingsComparison`. `TimestepsComparison.changed` is true when the labels or the periods differ.
- `POST …/networks` takes `timestep_periods`.
- The two CSV routes for series gain a `period` column for a network with periods (decision 6).

### The glossary

`GLOSSARY.md` gains **Investment period**: a group of snapshots that are next to each other on the time axis, and that a framework plans investment for together. A whole number, such as 2030, names it. The entry for **Snapshot** then says that no two snapshots of one investment period are the same.

## 1.8 What today's frontend does

**In short:** a network with no periods behaves as it does today. A network with periods opens, charts and solves, but one path writes wrong data.

The frontend names each snapshot by its label in some places and by its position in others. A path that uses the position is correct for a network with periods. A path that uses the label can be wrong when a label repeats.

A search agent read the frontend on 2026-11-29. A line reference with no mark was then read again for this document. A reference with the mark † is the agent's report only. The agent did not open `series-page-load.tsx`, `cell-edits.ts`, `drafts/rebase.ts`, `drafts/store.ts`, `fit-section.tsx` or most of `use-source-series.ts`. All paths below are under `frontend/src/` unless they say `frontend-sdk/`.

### A network with no periods

Each body gains the property `"timestep_periods": []`. Nothing in the frontend refuses or reads it.

- **The client does not check the shape of a body.** The fetch function parses the JSON and returns it as the type that the caller names (`frontend-sdk/src/client.ts:45-62`). The generator makes no run-time checker (`frontend-sdk/orval.config.ts`).
- **The frontend does not send a whole body back.** The form for the time axis sends only `timesteps` and `title` (`features/networks/edit-time-axis-dialog.tsx:418-424`). The slice form sends only `keep` (`:528-536`).
- **Two typed test objects need one line each** when the contract lists the property as `required` (decision 6): `features/series/series-hover-card.test.tsx:66-72` and `features/series/series-page.test.tsx:119-123`. This is a type check failure in tests, not a failure for a modeller.

### A network with periods whose labels are all different

PyPSA's own example gives each period its own dates, so no label repeats and the dates go up along the time axis. Each path of the frontend then behaves as it does today. The frontend does not show the periods or their weightings. The backend refuses the form for the time axis and the slice form (decision 5).

### A network with periods whose labels repeat

This is the PyPSA-Eur form, and the example of section 1.3.

**The path that writes wrong data.** A modeller imports a CSV file with a label column into the example network:

| Row of the file | Label | Value | Where the frontend puts it |
|---|---|---|---|
| 1 | `2013-01-01 00:00:00` | 50 | Position 2, which is 2040 |
| 2 | `2013-01-01 12:00:00` | 60 | Position 3, which is 2040 |
| 3 | `2013-01-01 00:00:00` | 70 | Dropped, with the note that the label "appears twice" |
| 4 | `2013-01-01 12:00:00` | 80 | Dropped, with the same note |

The frontend finds the position of each row from its label. A label that is on the time axis twice gives the last position (`features/series/fit.ts:920-941`). The frontend then sends positions, so the backend cannot see the error. A sheet with a label column, and a copy from a network with another time axis, use the same path.

Other paths that use the label for a write:

| Path | What happens | Where |
|---|---|---|
| The slice form | The form finds a position from a label in the same way, and sends labels in `keep`. The backend refuses the body (decision 5), so nothing is written. | `features/networks/edit-time-axis-dialog.tsx:479-491`, `:528` |
| The form for the time axis | It sends `timesteps` with no periods. The backend refuses the body (decision 5). Without that rule, the save removes the periods. The form also refuses a CSV file with a repeated label. | `edit-time-axis-dialog.tsx:418-424`, `lib/csv.ts:140-146` |
| A draft of series edits | The frontend knows the time axis of a draft by its labels only. A change to the periods alone, with the same labels, gives no "axis changed" warning. | `features/drafts/series-draft.ts:64-71` |

Paths that show something that misleads:

| Path | What a modeller sees | Where |
|---|---|---|
| Charts | The chart draws each value at its position, so the line is correct. The tick labels repeat, and nothing marks where 2040 starts. The daily, weekly and monthly views are not offered, because the dates go back in time. | `components/chart/time.ts:68-80`, `components/chart/renderer-tanstack-definitions.ts:91` † |
| The value grid | Each row shows its label with no period, so two rows look the same. Each cell is still the correct value, because the grid uses the position. | `features/series/series-page-values.tsx:316-337` |
| The CSV file of a series download | The backend writes it, through two routes (`features/series/series-page-download.tsx:52`). It has a `timestep` column and no period column. An import of that same file is the path that writes wrong data. The template file that the frontend writes has the same form (`features/series/csv.ts:110-124`). | `contracts/openapi/core-api.yaml:6686-6699` |
| Power flow convergence | A label that did not converge in one period is marked in each period. | `features/solve/power-flow-convergence.tsx:49` |
| The "Show data" table of a chart | Two rows have the same React key. React gives a warning, and a row can show stale values after an update. | `features/visualisation/chart-data.tsx:152` |
| The summary of the time axis | The summary shows the first and the last label. The two can be the same label. | `features/networks/network-facts.tsx:470-474` †, `features/networks/imported-tile.tsx:18-30` † |
| "Weight by spacing" | It refuses with a message about time order. It writes nothing. | `features/networks/utils.ts:349-355` † |

Paths that work unchanged, because they use the position:

- the value grid and its edits (`series-page-values.tsx:316-337`);
- the read of series values, a page at a time (`features/series/use-series-values.ts:89-118` †);
- the charts of series and of results;
- a file or a paste of one column, which the frontend matches by position (`features/series/fit.ts:551-581` †);
- the expression language of `frontend-sdk`, which holds no label.

## 1.9 Changes by package

Sizes are lines of code with tests, and are rough.

| Package | Change | Size |
|---|---|---|
| `tz_ps_models` | The two fields, the rules, the error, `set_time_axis`, the part-year check, the framework property | 250, and 300 of tests |
| `tz_ps_pypsa`, `tz_ps_files_pypsa`, `tz_ps_solver_pypsa` | Import of both levels and of the weightings, the build, the solve flag, the output labels, the constraint refusal, a total for each period in the measures, the refusal of a zero weighting and of the three other run methods | 400, and 450 of tests |
| `tz_ps_datawarehouse` | The document keys, the slice on three adapters, one Alembic revision, the PostgreSQL version row, the new kind of version content for the weightings | 300, and 300 in the contract suites |
| `tz_ps_solver_support` | The input document reads the periods, and each series frame gets the index of two levels | 80 |
| `tz_ps_http`, `contracts/` | The bodies, the changed writes, the create of a network, the two CSV routes, the new resource, the problem type, the comparisons | 450, and 350 of tests |
| `tz_ps_conductor` | `Network` and `Project` methods for the time axis and the weightings, the slice by label and period, the refusal in the setter, the comparison of two time axes | 200, and 150 of tests |
| `frontend-sdk` | Generated again from the contract | generated |
| `frontend` | The guard of decision 9: a labelled file refused, the two forms hidden, the period in the grid, the row keys, a draft that knows the periods, the two typed test objects | 200 with tests |
| `GLOSSARY.md`, `COVERAGE.md` | One term, one amended term, gap 4 closed | 20 |

The total is about 3,400 lines in seven or eight pull requests. A coding agent needs about five to seven hours.

The build order matters:

1. The model, with the refusals of a save and of a solve for a network with periods.
2. The warehouses.
3. The solve, with the measures.
4. The HTTP contract and the Python API, with the refusals of decision 5.
5. The frontend guard.
6. The import and the export of a PyPSA file.

The import is last. So no modeller can get a network with periods before the refusals and the guard exist.

## 1.10 Test plan

| Acceptance criterion | Test |
|---|---|
| A network with periods saves and loads the same on each warehouse | The warehouse contract suite, on JSON, git and PostgreSQL |
| A version saved before this change reads as a time axis with no periods | A stored fixture for each warehouse, as `tests/fixtures/before_snapshot_weightings` |
| Each rule of section 1.7 refuses the value it names | Unit tests in `tz_ps_models`, one for each rule |
| A PyPSA file with periods imports with its periods and weightings | An import test on a file that PyPSA wrote, with the same labels in each period |
| A file whose periods decrease is refused with a located problem | An import test |
| The `multi-investment-optimisation` example gives PyPSA's objective, 17,981,241 | The coverage notebook, which leaves the gap list. It joins the notebooks that CI runs, `_WEIGHTED_PORTS` in `tests/test_examples_notebooks.py`. |
| A solve of a network with periods passes the flag | A solver test that compares capacities with PyPSA's own solve |
| The measures of a solved network with periods hold one total for each period, and each total is PyPSA's | A solver test of `build_measure_values`, with period weightings that are not 1 |
| For each measure, the values over time of one period agree with the total of that period by the rule of decision 11 | The same test |
| A stored solve of a network with repeated labels gives PyPSA's dispatch, with different values in each period | A solver test through the handover |
| A solve with an `objective` period weighting of 0 is refused, and the problem names the period | A solver test of the checks before the solve |
| The power flow and the two fix methods are refused on a network with periods | An acceptance scenario |
| Each of the twelve interop files of one period gives PyPSA's objective with the flag | An import and solve test, where the interop files are available |
| A slice keeps the period of each kept snapshot, and drops an empty period | The `test_warehouse_timesteps_change.py` contract suite |
| A read of a window gives the periods of that window | A contract test of the series read |
| A network with periods and a custom constraint is refused at the solve | An acceptance scenario |
| A network with periods exports and imports again with the same periods, labels, weightings and series values | A round trip through the PyPSA writer |
| The `timesteps` setter is refused on a network with periods | A unit test in `tz_ps_conductor` |
| A change of the periods alone reads as a change in the version comparison | A contract test |
| A slice that removes a period that a global constraint names is refused | A contract test |
| The CSV file of a series download has a `period` column and reads back unchanged, for a network with periods | A contract test of the two CSV routes |
| A `PUT …/timesteps` with no `timestep_periods` is refused for a network with periods, and changes nothing | A contract test |
| A slice that gives only `keep` is refused for a network with periods | A contract test |
| A network with no periods answers each body of today with `"timestep_periods": []` added, and nothing else changed | The contract conformance feature, and one test that compares a body with a stored body of today |
| A file with a label column is refused for a network with periods, also when its rows are in another order | A frontend test of the guard |

## 1.11 Left to a later part

- **A write that repeats a time axis for each period.** PyPSA does this when a modeller sets `investment_periods` on a time axis of one level. It is a new form of version content that repeats each input series. About 300 lines with tests, and one route.
- **Custom constraints with periods.** About 150 lines with tests, after a decision on the `years` weighting.
- **A run values query by period.** The measures hold a total for each period (decision 11). A query can then group and filter by period. About 200 lines with tests.
- **The full frontend for periods.** Section 1.12 drafts its screens. About 2,000 lines with tests, and that number is rough. It also needs:
  - a draft of series edits that knows the periods of its time axis;
  - the periods in the comparison of two versions.
- **The power flow and the two fix methods on a network with periods** (option B of decision 12). About 250 lines with tests.
- **A screen that makes or changes the periods of a network.** It needs a write that changes the periods of a time axis that has series. About 500 lines with tests, and that number is rough.
- **A value with one number for each period** (option C of decision 8). About 700 lines with tests in the backend, when a framework needs it.

## 1.12 The screens

**In short:** seven draft screens show a network with two periods. They are a draft for the screen decisions below. No code exists for them.

The pictures are in `docs/specs/2026-11-29-investment-periods-mockups/`. The canvas that they come from is at <https://claude.ai/artifact/UGKk6RwWR3oLxkZVNZwk6Q>, which is private until its owner shares it.

Each row is one screen decision, and the screen draws option A. The words on each screen follow today's frontend where a screen exists today.

| Screen | Option A, which the screen draws | Other option |
|---|---|---|
| S1. Where the modeller chooses a period | One Period control on every tab of the network, with "All periods" and each period. The component grid, the charts, the statistics and the capacity card read it. The URL holds the choice, so a reload and a link keep it. "All periods" shows one value for each period, and no total over all periods (decision 11). | A control in each card |
| S2. What the periods dialog edits | The `objective` and `years` weightings only. The dialog does not change the periods, and no screen of this work does. | Also the period numbers and where each period starts. This needs a write that changes the periods of a time axis that has series. |
| S3. How a chart and a grid show many periods | One axis, with a band and a label for each period. The ticks start again in each period. The value grid gets a pinned `period` column, and a heavy rule at the first snapshot of each period. | One period at a time only, or one chart panel for each period |
| S4. How installed capacity is shown | One stacked column for each period, by carrier. The card keeps the meaning of today: the input `p_nom` of the components that are active in the period. So it needs no solve. | The solved capacity of each period. The card then shows nothing before a solve. |
| S5. A file with no period column, on import | The modeller chooses "Use the file in each period" or "Use the file in one period". The file is matched inside each period by today's rule for a file of another year: by month, day and hour. A file with a period column needs no choice. | Refuse the file |
| S6. How a slice names its snapshots | A check box for each period, and a range that applies in each kept period | Periods only |
| S7. How the component grid shows when a component is active | An "Active in" column, which the backend works out from PyPSA's rule: `build_year`, `lifetime` and `active`. The frontend holds no framework rule. A row that is not active in the chosen period stays in the grid and is drawn muted. | Hide the rows that are not active |

What S1 changes on the Overview of today:

- The rows "First snapshot" and "Last snapshot" give way to one row for each period, with its first and last label.
- The row "Period weightings" opens the dialog of S2. The row "Investment periods" opens nothing.

Notes:

- **S4 needs no result, and the solved capacity of each period is a statistic.** PyPSA's `optimal_capacity` gave 60 MW of gas in each period, and 140 MW of wind in 2040.
- **S5 has one open point.** With "Use the file in one period", this draft does not say what a new series holds in the other periods.
- **S5 and periods of different lengths.** The period 2028 of the APG file has 8,784 snapshots. The search agent reports that today's match by month, day and hour gives 29 February the values of 28 February. This was not read again.
- **S6 has a limit.** A range by label applies in each kept period only when the kept periods have the same labels. For other networks the range fields are available when one period is kept.
- **S7 needs a new read.** The component read gains the periods in which each component is active. About 150 backend lines with tests.
- **The form for the time axis takes 100,000 rows at most** (`frontend/src/features/networks/time-axis/timesteps.ts:66`). That is a limit of the form. It is not a limit on what the frontend reads.
- **No screen draws these states:** a network with no periods, a load in progress, an error, and an earlier version that a modeller can only read. Each sub-issue for a screen must draw them.

---

# Part 2. Series storage on PostgreSQL

## 2.1 The problem

**In one sentence:** each solve writes hundreds of megabytes of numbers into the database twice, and the database is where a byte costs most.

### How many numbers a solve gives

A series is a list of numbers, one for each snapshot. A network with a year of hours has 8,760 snapshots, so each of its series has 8,760 numbers. A number is 8 bytes before compression.

The warehouse design estimates this for a large network:

| | Series | Numbers | Raw size |
|---|---|---|---|
| Input series, such as a demand for each hour | 2,000 | 17.5 million | 140 MB |
| Output series of one solve, such as the power of a generator for each hour | 8,000 | 70 million | 560 MB |

Input series are shared between versions, so the warehouse stores them once until someone changes them. Each solve writes its output series again. So the output series are the volume that grows.

### Where the output series of one solve go today

1. The solver writes its output series to a parquet file. This file is the handover from the solver to Conductor.
2. DuckDB copies each number from the file into a table of the database, `staging_value` (`pg/_crossings.py:39-45`).
3. The save copies each number again, into the table `value` (`pg/_series.py:17-31`). It then deletes the staged rows.
4. The numbers stay in `value` for as long as the version exists.

One row of the `value` table holds one series. The column `values` is a `float8[]` array (`pg/_schema.py:236`). PostgreSQL moves a large array to TOAST, its side storage, and compresses it with `pglz`.

### What that costs

Each cost below was read in the code or measured (section 2.3).

- **A solve writes each output series into the database twice.** Steps 2 and 3 above are the two writes. The write-ahead log grows by 99% of the raw size.
- **Each solved version keeps its outputs in the database for as long as the version exists.** The arrays take 45% of raw size, and the TOAST table adds 8% to that. So each solved version keeps about 270 MB.
- **A read sends 12 bytes for each number.** The read uses `array_send` (`pg/_array_series.py:129-135`), which puts a 4-byte length in front of each 8-byte number.
- **A copy of a network writes every number again.** `copy_network` loads the whole version and adds it as a new network (`backend/src/tz_ps_conductor/project.py:437-473`).
- **A whole-model save reads each series of the parent to compare it** (`pg/_array_series.py:138-154`).
- **Every byte is in the database, where a byte costs most.** The database's disk, its write-ahead log, each replica and each backup hold the bytes. A GB on a managed database's disk costs 5 to 9 times a GB in a bucket's standard class. It costs 30 to 40 times a GB in a cold class that still answers a read at once.
- **A database has one price for every byte.** The results of a version that nobody opened for a year cost the same as the results of the newest version. A bucket can keep the first in a colder class.
- **A database disk does not always get smaller.** Amazon RDS cannot reduce the storage of an instance, so a delete of old versions does not reduce that bill. Cloud SQL can reduce it by hand.

One related gap: **a PostgreSQL warehouse keeps no measures.** A measure is a number that Conductor works out from the results of a solve. `keeps_run_values` answers `False` (`pg/network_warehouse.py:271-272`), and a measures read answers `501 measures-not-kept` (`backend/libs/tz_ps_http/src/tz_ps_http/app.py:713`). The file warehouses keep a version's measures as one parquet file.

### Goal and scope

The goal is to keep the numbers of a series at a lower cost, with no loss of a guarantee that a reader depends on.

In scope:

- where the numbers of a series are kept;
- how a solve's results get there;
- how they are read and deleted;
- what an operator must run.

Not in scope: the git and JSON warehouses, which already keep series as parquet files beside the document.

This part replaces section 10 of `docs/specs/2026-10-07-postgresql-warehouse-design.md`. That section chose arrays and recorded pg_lake as a possible later move. It named the event that reopens the choice: the volume of output series becomes the main cost.

## 2.2 The proposal, with an example

**In one sentence:** keep the output numbers in parquet files in the object store, and let each database row name the files.

Section 2.4 compares this with six other options, which include the PostgreSQL extensions. This section shows the recommended option only.

### One series, today and with the proposal

Take one output series of a solve: the power of the generator `gas`, with 8,760 numbers.

Today its row in the `value` table holds the numbers:

| Column | Value |
|---|---|
| `value_kind` | `series` |
| `length` | 8,760 |
| `values` | the 8,760 numbers |

With the proposal the row holds no numbers. It names a results object:

| Column | Value |
|---|---|
| `value_kind` | `series` |
| `length` | 8,760 |
| `values` | empty |
| `object_id` | 4127 |

The id 4127 is an example. The numbers are in a parquet file in the object store, under a key that the id gives:

```text
warehouse/results/4127/component_type=Generator/attribute=p/part-0.parquet
```

That file holds the `p` series of every generator, with one row for each number. This is the layout that the JSON and git warehouses use today.

A results object is the folder `warehouse/results/4127/`, with one file for each component type and attribute. All the output series of one solve name the same `object_id`.

### Where the output series of one solve go with the proposal

1. The solver writes its output series to a parquet file, as today.
2. DuckDB copies the series from that file into the folder `warehouse/results/4127/`. This is a copy from parquet to parquet.
3. The save writes one small row for each series into the `value` table.

No number of an output series enters PostgreSQL.

### What changes for a large network

These are estimates for one solved version of a large network (section 2.3).

| | Today | With the proposal |
|---|---|---|
| In the database for each solved version | about 270 MB | 2 to 5 MB |
| In the object store for each solved version | 0 | about 170 MB |
| Write-ahead log for each solve | about 550 MB | 2 to 5 MB |
| In the database after 100 solved versions | about 27 GB | less than 1 GB |

### What a bucket adds

The object store can be a bucket of a cloud provider.

- **A byte in a bucket costs less.** The same results cost 8 to 13 times less in the standard class of a bucket than in the database.
- **A bucket has colder storage classes.** A colder class costs less for each GB that it keeps, and more for each GB that is read. A rule on the bucket can move the results that nobody read for 30 days to a colder class. Conductor needs no code for this (section 2.6).
- **The amounts are small.** 1,000 solved versions of a large network cost about $31 to $62 each month in the database, and about $3.90 in S3 Standard.
- **Conductor has no bucket adapter today.** Its one object store adapter is a local folder. Decision 9 adds a bucket adapter.

### What the proposal costs

- **The row and the files are not one transaction.** The save writes the files first, and then commits the rows. So a committed row always names files that exist. A save that stops in the middle leaves files that no row names, and a scheduled job removes them.
- **A delete of a version removes its rows at once, and its files later.** The same scheduled job removes the files.
- **The operator backs up two stores,** the database and the object store.
- **Every process that opens the database must reach the same object store.**
- **The read path has two forms** for as long as both exist: a row with an array, and a row that names an object.

### What does not change

- **Input series stay as arrays in PostgreSQL.** An edit, a slice and a rename keep their SQL (decision 2).
- **A deployment that changes nothing keeps today's form.** A setting chooses the new form (decision 3).
- **No PostgreSQL extension is installed.** Cloud SQL, Amazon RDS and the test suite's server cannot run the extensions that keep a table as parquet (section 2.4).

## 2.3 Measurements

### The sample

Three networks from `backend/tests/fixtures/pypsa_examples` were solved with PyPSA and HiGHS: `model_energy.nc`, `sector_coupling_single_node/network_cem.nc`, and a three-bus network built from `capacity_expansion_planning_single_node/time_series.csv`. They gave 87 series of 2,190 or 2,920 numbers each:

- 10 profile inputs, such as a load or a wind availability;
- 71 dispatch outputs, such as a generator's power or a store's energy;
- 6 price outputs, which are bus prices.

The sample is small, and it is not a real warehouse. A large network can hold many output series that are one value throughout, and those compress to almost nothing. Run this query on a real database to get the true number for today's form:

```sql
SELECT is_output, count(*) AS series, sum(length) AS numbers,
       pg_size_pretty(sum(pg_column_size("values"))) AS stored,
       round(sum(pg_column_size("values"))::numeric / (sum(length) * 8), 2) AS share_of_raw
FROM value
WHERE value_kind = 'series'
GROUP BY is_output;
```

### Size of each form

Each cell is the stored bytes as a share of raw `float64` bytes. The last column is ten series of random numbers, which is the worst case. The PostgreSQL rows give `pg_column_size` of the value. PostgreSQL is 18.6 from the test suite's `embedded-postgres` wheel, and 18.7 from the `postgres:18` Docker image for the `lz4` row.

| Form | Profile inputs | Dispatch outputs | Price outputs | All 87 | Random |
|---|---|---|---|---|---|
| `float8[]`, `pglz` (today) | 47% | 47% | 7% | 45% | 100% |
| `float8[]`, `lz4` | 52% | 46% | 14% | 45% | 100% |
| `float8[]`, no compression | 100% | 100% | 100% | 100% | 100% |
| `float4[]`, `pglz` (loses precision) | 42% | 26% | 5% | 27% | 50% |
| `bytea`, zstd level 3 in the application | 40% | 40% | 6% | 37% | 93% |
| `bytea`, byte shuffle then zstd | 69% | 50% | 14% | 49% | 88% |
| `bytea`, `float32` then zstd (loses precision) | 35% | 22% | 4% | 22% | 44% |
| Parquet file, one row for each number, DuckDB's default (today's handover) | 66% | 52% | 24% | 48% | 129% |
| Parquet file, one row for each number, zstd | 39% | 34% | 16% | 31% | 101% |
| Parquet file, one row for each series, zstd | 32% | 32% | 7% | 29% | 93% |

What the table shows:

- **Today's form is already at 45%.** The best form that loses no precision is at 29%. A change of compression alone saves about a third of what is stored now.
- **`lz4` saves no bytes against `pglz`.** It is faster, and not every server has it: the test suite's server answers `compression method lz4 not supported`.
- **A byte shuffle makes these series larger.** These series repeat whole numbers, such as 0 or a capacity limit, and a shuffle hides the repeat.
- **Only `float32` halves the size,** and it keeps 7 digits of each number.
- **Random numbers do not compress in any form.**

### Speed and log volume

Measured on 80 MB of raw numbers, which is the sample 39 times over.

| Measure | Arrays (today) | `bytea` with zstd | A row that names an object |
|---|---|---|---|
| Table size | 39 MB | 33 MB | not measured |
| Read of every series | 0.35 s, 121 MB sent | 0.02 s, 30 MB sent, then 0.13 s to decode | not measured |
| Write-ahead log of a solve's publish | 79 MB (39 staged, 39 moved, 1 deleted) | not measured | 0.6 MB for 3,627 rows |

The read through an object store was not built or measured.

### How many output series a second solve repeats

The three-bus network gives 39 output series. A second solve was compared with the first, bit for bit.

| Change before the second solve | Output series that are the same |
|---|---|
| None | 39 of 39 |
| One marginal cost | 3 of 39 |
| One load raised by 1% | 2 of 39 |
| One line removed | 3 of 39 |

So a store that keeps each different series once saves all of a repeated solve, and almost nothing after a real edit.

### At the size of a large network

These apply the shares above to the 560 MB of one solved version. They are estimates.

| | Today | Compact bytes in the database | Parquet objects, rows in the database |
|---|---|---|---|
| In the database for each solved version | about 270 MB | about 220 MB | 2 to 5 MB |
| In the object store for each solved version | 0 | 0 | about 170 MB |
| Write-ahead log for each solve | about 550 MB | about 210 MB | 2 to 5 MB |
| In the database after 100 solved versions | about 27 GB | about 22 GB | less than 1 GB |

### What a GB costs each month

These are list prices in US dollars for a US region, as third-party price guides report them for 2026. The providers' own price pages did not load, so check them before you decide. The times and the minimum days come from the providers' documents. Section 2.10 lists the sources.

| Where the bytes are | Price of a GB each month | Fee to read a GB | Shortest time that is charged | A read answers |
|---|---|---|---|---|
| Amazon RDS for PostgreSQL, gp3 disk, one zone | $0.115 | none | none | at once |
| The same, in two zones | $0.23 | none | none | at once |
| Cloud SQL for PostgreSQL, SSD disk | $0.17 (one guide reports $0.22) | none | none | at once |
| S3 Standard | $0.023 | none | none | at once |
| S3 Standard-IA | $0.0125 | $0.01 | 30 days | at once |
| S3 Glacier Instant Retrieval | $0.004 | not found | 90 days | at once |
| S3 Glacier Flexible Retrieval | not found | not found | 90 days | after a restore of 1 minute to 12 hours |
| S3 Glacier Deep Archive | $0.00099 | not found | 180 days | after a restore of up to 48 hours |
| Google Cloud Storage, Standard | $0.020 | none | none | at once |
| Google Cloud Storage, Nearline | $0.010 | $0.01 | 30 days | at once |
| Google Cloud Storage, Coldline | $0.004 | $0.02 | 90 days | at once |
| Google Cloud Storage, Archive | $0.0012 | $0.05 | 365 days | at once |

The same prices for 1,000 solved versions of a large network. The database holds about 270 GB for them. The bucket holds about 170 GB, because the parquet form is smaller.

| Where the results are | Price each month |
|---|---|
| Amazon RDS, one zone | about $31 |
| Amazon RDS, two zones | about $62 |
| Cloud SQL | about $46 |
| S3 Standard | about $3.90 |
| S3 Standard-IA | about $2.10 |
| S3 Glacier Instant Retrieval | about $0.70 |
| Google Cloud Storage, Standard | about $3.40 |
| Google Cloud Storage, Coldline | about $0.70 |
| Google Cloud Storage, Archive | about $0.20 |

What the two tables show:

- **The standard class of a bucket is 8 to 13 times cheaper** than the database for the same results. It needs no decision about which results are cold.
- **A cold class that answers at once is about 45 to 65 times cheaper.** A read of all the results of one large version from Coldline costs less than one cent.
- **The amounts are small.** At 1,000 large solved versions the database costs tens of dollars each month for them. The price becomes a reason at many thousands of versions. The other gains of section 2.1 do not depend on the price.
- **The database rows do not include a replica or a backup.** Each replica holds the 270 GB again.

## 2.4 The options

Section 2.2 shows option C. This section compares it with the others.

Each option is judged on six questions:

1. Does it work on any PostgreSQL that an operator gives, with nothing installed on the server? The desktop app connects to such a server (`docs/specs/2026-11-02-postgresql-desktop-design.md`), and the test suite runs a server from a wheel.
2. Do a version's rows and its numbers commit together?
3. How many bytes does it keep, and where?
4. What does a solve write?
5. Does a delete of a version remove its numbers?
6. What must an operator run and back up?

### Option A. Arrays, as today

Nothing changes. Section 2.1 lists the costs. A switch of the TOAST method to `lz4` is free where the server has it, and saves time but no bytes. PostgreSQL has no `zstd` for TOAST in versions 17, 18 or 19. PostgreSQL 19 makes `lz4` the default where the server was built with it.

### Option B. Compact bytes in the database

A series becomes a `bytea` value that the application encodes: the numbers as little-endian `float64`, compressed with zstd. The column uses `STORAGE EXTERNAL`, so PostgreSQL does not try to compress it again.

- It works on every server, and commits with the version, as arrays do.
- It keeps 37% of raw size against 45%, and sends about a quarter of the bytes on a read.
- A solve still writes every number into the database. One write is possible in place of two.
- It needs a zstd library in the warehouse package. Python 3.14 has one in its standard library, and 3.13 does not.
- Every stored array must be written again, or two forms must be read for good.
- A slice of the time axis can no longer run in SQL. Today it is one `ARRAY(SELECT …)` statement (`pg/_series.py:33-46`).

### Option C. Parquet objects, with a reference in the database

The numbers of a series live in a parquet object in the object store. The `value` row keeps the length and the name of the object, and no numbers. The application writes the object, then commits the row.

- It works on every server. It needs an object store that every process with the database can reach.
- The row and the object are not one transaction. The order of the steps makes a committed row always name an object that exists (section 2.6).
- It keeps about 30% of raw size, outside the database.
- A solve writes no number into the database. The solver's output handover is already a parquet object, and DuckDB copies it.
- A delete of a version removes the rows at once and the objects later, by a scheduled job.
- The operator backs up the object store beside the database.
- The object store can be a bucket, where the bytes cost less than in the database. A rule on the bucket can move the results that are read rarely to a colder class (section 2.6). No option that keeps the bytes in the database can do this.
- The repository has the parts:
  - the `ObjectStore` port, whose write commits whole or not at all (`backend/libs/tz_ps_ports/src/tz_ps_ports/object_store.py`);
  - the parquet reader and writer of the file warehouses (`dw/adapters/outbound/_series_codec.py`);
  - a scheduled job, which removes deleted networks today.

### Option D. TimescaleDB

A table with one row for each number becomes a hypertable, and TimescaleDB's columnstore compresses it by column, with an XOR method for floats.

- The columnstore is in the Community edition, under the Timescale License. The Apache-2 edition has no compression.
- Cloud SQL and Amazon RDS do not list the extension. Azure, Supabase, Neon and Crunchy Bridge offer the Apache-2 edition.
- It must be in `shared_preload_libraries`, so the test suite's server cannot load it.
- A hypertable is partitioned by time. A series here has a position on a time axis of labels and no time that all networks share.
- One solved version is 70 million rows before compression.

### Option E. pg_lake

A PostgreSQL table declared `USING iceberg` keeps its rows as parquet files in an object store. The catalog commits in the same transaction as ordinary tables.

- This is the only option that gives one transaction over rows and parquet.
- It needs a preloaded extension and a second server process, `pgduck_server`. Only Snowflake Postgres offers it as a service.
- It writes only to S3, Google Cloud Storage, Azure and R2. A developer's machine and the test suite then need a stand-in such as MinIO.
- An Iceberg table has no foreign key and no index.

### Option F. Other extensions

- **pg_duckdb and pg_parquet** read and write parquet from inside PostgreSQL. They do not keep a table as parquet. Conductor already does the same work from its own DuckDB session. Each needs a preload. Of the managed services that were checked, only Azure lists pg_duckdb and only Crunchy Bridge lists pg_parquet.
- **pg_mooncake** version 0.3 copies an ordinary table into Iceberg through logical replication, about half a second later. It is not in the transaction.
- **Citus columnar** tables take no `UPDATE`, no `DELETE` and no foreign key, so a delete of a version cannot remove its rows. The licence is AGPL-3.0.
- **Hydra columnar** had its last release in April 2024.
- **parquet_fdw** is read-only and had its last release in 2021. **duckdb_fdw** is maintained, and no managed service lists it.
- **ParadeDB pg_analytics** was archived in March 2025.

### Option G. DuckLake

DuckLake is a table format that keeps its catalog in a PostgreSQL database and its data as parquet files. Only DuckDB's `ducklake` and `postgres` extensions are necessary, and nothing is installed on the server.

- It commits through DuckDB's own connection, so it is not in the save's transaction either. The same order of steps as option C is necessary.
- DuckLake 1.1 needs DuckDB 2.0. The repository uses DuckDB 1.5.6.
- It adds its own catalog tables to the database, which DuckLake creates and changes.
- It is a full table format, with deletes, snapshots and compaction. A results object here is written once and never changed.
- It lets one SQL statement read the results of many versions. Section 9 of the warehouse design names that as a possible later need.

### The options side by side

| | A. Arrays | B. Compact bytes | C. Objects by reference | D. TimescaleDB | E. pg_lake | G. DuckLake |
|---|---|---|---|---|---|---|
| On any server, nothing installed | Yes | Yes | Yes | No | No | Yes |
| On Cloud SQL and RDS | Yes | Yes | Yes | No | No | Yes |
| One transaction with the version | Yes | Yes | No, ordered steps | Yes | Yes | No, ordered steps |
| Share of raw size kept | 45% | 37% | about 30% | not measured | not measured | about 30% |
| Bytes kept in the database | All | All | None | All | None | None |
| A solve writes the numbers to the database | Twice | Once | Never | Once | Never | Never |
| Needs an object store that all processes reach | No | No | Yes | No | Yes | Yes |
| Can keep rarely read results in a colder class | No | No | Yes | No | Yes | Yes |
| New parts to run | None | None | None | An extension | An extension and a process | DuckDB 2.0 |

The facts about each extension and service come from the project's own documents, read on 2026-11-29. Section 2.10 lists the sources.

## 2.5 Decisions

Each decision starts with the question in plain words. Section 2.6 describes the design that the recommendations give.

### 1. Where the numbers of a solve's output series are kept

**The question:** which option of section 2.4 does Conductor use?

D, E and F fail the first question of section 2.4: Cloud SQL, Amazon RDS and the test suite's server cannot run them. That leaves A, B, C and G.

**Recommendation:** C. It is the only option that removes the numbers from the database and also runs on any server. It is also the only one of the four that can use a bucket and its colder classes. B saves about a fifth of the bytes and leaves every other cost. G gives the same result as C, with a newer DuckDB and a second catalog.

### 2. Which series move to objects

**The question:** do only the output series move, or the input series too?

- **Option A: only the output series that a solve writes.**
  - They are about four fifths of the series of a solved version, and all of the volume that grows with each solve.
  - They arrive as a parquet object.
  - An edit never changes one: an edit removes them.
  - Input series stay as arrays, so an edit, a slice and a rename keep their SQL.
  - An output series that arrives inside a `NetworkModel` also stays an array. An import of a solved file and a copy of a network are the two cases.
- **Option B: every series.** Four writes then need a parquet path: a person's series write, a slice, a rename and a whole-model save. The file warehouses have each of these paths.
  - In a bucket, the input series also cost less. But a colder class does not fit them: each solve reads the input series of its version.

**Recommendation:** A now. B is sized in section 2.9.

### 3. Whether some deployments must keep everything in the database

**The question:** must every PostgreSQL deployment have a shared object store?

Today one PostgreSQL database holds all of a deployment's state. Two people with the desktop app can use one server in turn. With option C, each of them must also reach the same object store, or the other person's results cannot be read.

- **Option A: a setting, with the database as the default.** `storage.warehouse_settings.results_store` is `database` or `object_store`. Each row records where its numbers are, so one database can hold both forms, and a change of the setting needs no conversion.
- **Option B: objects only.** Every PostgreSQL deployment then needs a shared object store. There is one form to test.

**Recommendation:** A. The cost is two forms in the read path, for as long as both exist.

### 4. The layout of a results object

**The question:** how are the numbers arranged in the parquet files?

- **Option A: the layout of the file warehouses.** One folder for each save, with the handover's columns, a parquet file for each component type and attribute. Section 2.2 shows a key of this layout. The reader and the writer exist (`StoredSeries`, `ParquetSeriesReader`), and a read of a few series opens only their files. The same columns in one file measured 31% of raw size with zstd.
- **Option B: one row for each series,** with the numbers as a list. Measured at 29%. It is a second parquet form, with a reader and a writer of its own.

**Recommendation:** A. `backend/CLAUDE.md` asks for one implementation of each format.

### 5. How the PostgreSQL warehouse reaches the object store

**The question:** which part of the code gives the object store to the warehouse?

The warehouse is built from `StorageConfig` alone (`pg/backend.py:45-47`), and the composition root builds the object store (`backend/src/tz_ps_conductor/dependencies.py:426-431`). `tz_ps_datawarehouse` cannot import an object store adapter.

- **Option A: the root gives the `ObjectStore` to `build_persistence`,** which gives it to the backend. Each warehouse kind receives it, and only PostgreSQL uses it.
- **Option B: the backend builds a store of its own from its settings,** through a new entry point for object store adapters.

**Recommendation:** A. It follows "pull at a root, push below it".

### 6. When an object is deleted

**The question:** when a version is deleted, when do its files go?

`backend/CLAUDE.md` says that a handover is deleted by an action and never by a clock. It records one exception, the outputs of a workflow step.

- **Option A: by a scheduled job, after a wait.** The job deletes an object that no row names and that is older than `results_discard_days`. The wait protects a publish that is between its steps. It also protects a database that is restored to an earlier time, whose rows name objects that were deleted after that time. This is a second exception to the rule.
- **Option B: by the delete of the version, at once.** A process that stops between the commit and the delete leaves an object that nothing finds. A restored database can hold a row with no object.

**Recommendation:** A, with a default of 7 days, which must be no shorter than the time the operator can restore the database over.

### 7. Measures on PostgreSQL

**The question:** does this work also give the PostgreSQL warehouse its measures?

The same reference gives a version's measures a place: one parquet object, as the file warehouses keep one parquet file.

- **Option A: in this work.** `keeps_run_values` becomes true when `results_store` is `object_store`.
- **Option B: later.**

**Recommendation:** A. It closes a gap that every PostgreSQL server has today. About 350 lines with tests.

### 8. How rarely read results get a colder storage class

**The question:** who decides that the results of an old version move to cheaper storage, the bucket or Conductor?

Section 2.6 says what a storage class is and which results are read rarely.

- **Option A: a rule on the bucket, which the operator sets. Only classes that answer a read at once.**
  - Conductor reads an object in such a class with the same call as an object in the standard class. So this option needs no code after the bucket adapter of decision 9.
  - The rule can be by last read: S3 Intelligent-Tiering or Autoclass of Google Cloud Storage. The provider then knows which objects are cold, and a read pays no fee.
  - The rule can be by age: a lifecycle rule. A read of an old object then pays the read fee of its class.
- **Option B: Conductor moves each object itself.** A scheduled job sets the class of the objects of versions that nobody read for a set time.
  - Conductor does not know today when a version was last read. The column `version.last_accessed_at` is written at the save only (`pg/_saves.py:251`), and no read changes it.
  - The `ObjectStore` port has no call that sets a class, so the port must change.
  - It is better than option A only when the rule needs a fact that the bucket does not have. An example is "keep each version that has a name".
  - About 400 lines with tests.
- **Option C: also the classes that need a restore before a read,** such as S3 Glacier Deep Archive.
  - A read of such an object fails until a restore ends, which is minutes to 48 hours later.
  - Conductor then needs a state on each results object, and a port call that asks for a restore. It also needs a new problem type, a route and a place in the frontend. A load of a whole version, an export and a copy must each wait or refuse.
  - About 800 lines with tests in the backend, and a frontend part.
  - Google Cloud Storage has no such class. Its Archive class answers at once.

**Recommendation:** A, with a rule by last read. It costs no code, and the tables of section 2.3 show that the classes of option C save cents.

### 9. Which bucket adapter, and when

**The question:** Conductor can only use a local folder as its object store today. Which cloud provider's bucket does it learn first?

Without a bucket adapter, option C of section 2.4 moves the bytes out of the database and saves no money.

- **Option A: `tz_ps_gcs_objectstore`, in this work.** It uses Google's own client library. The open hosting decision, issue #458, names Google Cloud.
- **Option B: `tz_ps_s3_objectstore`, in this work.** It uses the S3 API, which Amazon S3, MinIO and Cloudflare R2 answer. Google Cloud Storage also answers it, in a mode with keys of its own.
- **Option C: later.** This work then runs on one server with one disk only.

Each adapter is a new package of about 400 lines with tests. Each brings a new runtime dependency, which `backend/CLAUDE.md` requires the owner to confirm. Its tests need a stand-in for the bucket in CI.

**Recommendation:** build one adapter in this work, and let the hosting decision choose between A and B.

## 2.6 The design

This section describes option C with recommendation A of each decision. Section 2.2 shows the same design with one series.

### The schema

One Alembic revision adds a table and two columns, and rewrites no row.

```sql
CREATE TABLE results_object (
  object_id   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at  timestamptz NOT NULL
);

ALTER TABLE value ADD COLUMN object_id bigint REFERENCES results_object;
CREATE INDEX ON value (object_id) WHERE object_id IS NOT NULL;

ALTER TABLE version ADD COLUMN run_values_object_id bigint REFERENCES results_object;
```

- A series row holds its numbers in `values`, or it names its object in `object_id`. The check `value_kind` (`pg/_schema.py`) changes to allow exactly one of the two.
- A series row keeps `length` in both cases. The check `length` compares it with the array only when the array is there.
- A results object is a folder of parquet files under one key prefix, in the layout of decision 4. The prefix is made from the id: `warehouse/results/<object_id>/`. No key is under `handover/`, which the start-up sweep empties.
- A row finds its numbers in the object by its own component type, component name and attribute. An output row is never renamed: a rename is an edit, and an edit removes the outputs.
- The foreign key has no `ON DELETE` action, so PostgreSQL refuses the delete of an object's row while a value row names it.

### A run's save

This replaces section 6.2 of the warehouse design when `results_store` is `object_store`.

1. In a short transaction of its own, insert one `results_object` row. Its id gives the key.
2. Read each series' length from the handover's parquet, as today. Then DuckDB copies the series that the version takes from the handover object into the layout of decision 4, under the key, with zstd. No number enters Python or PostgreSQL.
3. Open the save's transaction and lock the network row. Insert the version row, and one removal row for each output row of the parent. Insert one value row for each output series, with its `length` and the `object_id`. Then run the guard and the keyframe step, as today.

The staging table has no part in this save. A person's series write and a workflow step's save of inputs still use it. A replayed publish finds the version that the first publish wrote before it starts step 1, as today (`pg/network_warehouse.py:438`).

### What each failure leaves

| The process stops | What is left | What removes it |
|---|---|---|
| After step 1 | A `results_object` row with no object and no value row | The scheduled job |
| During or after step 2 | The row, and a part or all of the object | The scheduled job |
| In step 3, before the commit | The same, because the transaction rolls back | The scheduled job |
| After the commit | A complete version | Nothing |

So a committed value row always names files that were written whole. Each file is written before the row is committed, and a write through the `ObjectStore` port commits whole or not at all.

### Reads

Three reads take the numbers of a series today. Each gains a second source.

- **A load of a whole version** (`get_version`). Rows with an array are read in parts through `array_send`, as today. Rows that name an object are read with the parquet reader of the file warehouses, one object at a time, into the same arrays.
- **A copy of chosen series to a parquet object** (`write_handover`, `write_input_series`, `write_output_series`). Rows with an array go through DuckDB's `postgres` extension, as today. Rows that name an object are copied from parquet to parquet.
- **The comparison in a whole-model save.** A model that still holds its parent's outputs is compared with the numbers that the parquet reader gives.

A version that shares its parent's output rows through lineage needs no change. It shares the row, and the row names the object.

### Deletes

A delete of a version removes its value rows through the foreign keys, as today. It deletes no object.

A scheduled job, beside the job for deleted networks (`pg/scheduled_jobs.py`), does this for each `results_object` row that is older than `results_discard_days`:

1. Lock the row.
2. Stop if a value row or a version row names it.
3. Discard each file under its key prefix. `ObjectStore.discard` raises nothing for a key that holds no object, so a repeat is safe.
4. Delete the row, and commit.

The job never searches the object store for an object that no row names. Each results object has a row before it is written, so the rows are the full list.

### The bucket and its storage classes

A bucket has storage classes. A colder class costs less for each GB that it keeps. It costs more for each GB that is read, and it charges a shortest time for each object. The tables of section 2.3 give the numbers.

**Why a results object fits a colder class:**

- **It is written once and never changed.** A colder class charges its shortest time when an object is replaced or deleted early. Nothing replaces a results object, and only the scheduled job deletes one.
- **A read of a few series opens only their files.** The layout of decision 4 has one file for each component type and attribute. So a read fee is paid for the files that the read needs, not for the whole object.
- **The files of a large network are megabytes each.** S3 charges each object in Standard-IA and in Glacier Instant Retrieval as 128 KB or more. S3 Intelligent-Tiering does not move an object below 128 KB. So the small files of a small network stay in the standard class, where they cost almost nothing.
- **Each key is under one prefix, `warehouse/results/`.** A rule on the bucket names that prefix. A handover under `handover/` and a step output under `workflow-run/` live for minutes or days, so the rule must not include them.

**Which results are read rarely.** These facts come from the read paths in the code:

- A results page and a chart read the output series of the version that the modeller has open. That is most often the newest solved version.
- A solve reads only the input series of its version. It reads no results of an earlier version.
- The results of an old version are read when someone opens, compares, exports or copies that version.
- A child version can share the output rows of its parent. A read of the child then reads the object that the parent's save wrote. So the age of a version does not say if its object is cold.

A rule by last read gives the correct answer for each of these cases, and Conductor needs to know nothing. This is why decision 8 recommends it.

**What the rule is, for each provider:**

| Provider | Rule by last read | Rule by age |
|---|---|---|
| Amazon S3 | S3 Intelligent-Tiering. An object that nobody read for 30 days moves to a colder tier, and a read moves it back. A read pays no fee. Each object above 128 KB pays a small fee each month. Leave the two archive tiers off, because they need a restore. | A lifecycle rule on the prefix, for example to Standard-IA after 30 days and to Glacier Instant Retrieval after 90 days. |
| Google Cloud Storage | Autoclass. An object moves to a colder class when nobody reads it, and a read moves it back to Standard. A read pays no fee. The bucket pays a management fee. | A lifecycle rule on the prefix, for example to Nearline after 30 days and to Coldline after 90 days. |

**What Conductor must do for this: nothing more than the bucket adapter.** The adapter reads an object of a colder class with the same call. DuckDB writes a results object through the bridge over the `ObjectStore` port (`backend/libs/tz_ps_duckdb_filesystem`), so DuckDB needs no bucket extension and no credential. A write to a bucket is whole or absent, which is what the port's `open_for_write` requires.

**Do not use a class that needs a restore.** A read of such an object fails, and Conductor has no state that says "these results are archived". Decision 8 sizes that work.

### What an operator must know

- **The object store is now part of the warehouse.** A backup of the database alone does not hold the results.
- **Back up the object store no less often than the database.** Restore the database to a time no earlier than `results_discard_days` before the newest object backup. On a bucket, object versions or a soft delete with the same number of days do this work.
- **Every process that opens the database must reach the same object store.** The repository has one adapter today, a local folder (`backend/libs/tz_ps_local_objectstore`). So `object_store` fits one server with one disk until decision 9 adds a bucket adapter.
- **The price gain needs a bucket.** With a local folder, the results leave the database and still sit on the server's disk.
- **Put the bucket in the region of the server.** A read from another region pays a transfer fee and is slower.
- **Set the storage class rule on the prefix `warehouse/results/` only,** and use only classes that answer a read at once.
- **A delete in a colder class can still be charged.** The scheduled job deletes an object when no row names it. If the object is younger than the shortest time of its class, the provider charges the rest of that time.

### Settings

Two keys join `storage.warehouse_settings` for the PostgreSQL kind (`pg/settings.py`):

| Key | Default | Meaning |
|---|---|---|
| `results_store` | `database` | Where a solve's output series go: `database` or `object_store`. |
| `results_discard_days` | 7 | How old an object that no row names must be before the job discards it. |

A deployment that changes nothing keeps today's behaviour.

## 2.7 Changes by package

Sizes are lines of code with tests, and are rough.

| Package | Change | Size |
|---|---|---|
| `tz_ps_datawarehouse`, PostgreSQL adapter | The revision, the two checks, the run's save without staging, the copy of the handover into the layout | 350, and 300 of tests |
| The same | The three reads from a second source | 300, and 300 of tests |
| The same | The scheduled job, and its settings | 200, and 250 of tests |
| The same | Measures: the object, the reads, the merge of a backfill | 200, and 150 of tests |
| `tz_ps_datawarehouse`, shared | `StoredSeries` and the parquet reader over the `ObjectStore` port, where they take a local path today | 200, and 150 of tests |
| `tz_ps_datawarehouse`, `tz_ps_conductor` | `build_persistence` takes the object store, on each warehouse kind | 80 |
| `backend/README.md`, `deploy/` | The operator's backup rule, the two settings, and the storage class rule for each provider | 100 |
| `tz_ps_gcs_objectstore` or `tz_ps_s3_objectstore`, a new package | The bucket adapter of decision 9, with the object store contract suite against a stand-in | 400 with tests |

The total is about 3,000 lines in seven or eight pull requests. A coding agent needs about six to nine hours. The step with the most risk is the parquet reader over the `ObjectStore` port, which was not prototyped. A read of a few series from a bucket makes several range requests for each file, and its speed was not measured.

## 2.8 Test plan

| Acceptance criterion | Test |
|---|---|
| Each warehouse contract holds with `results_store` at each value | The contract suites, run once for each value |
| A solve writes no number of a series into PostgreSQL | A check that `staging_value` stays empty, and that no output row of the version holds an array |
| A solved version reads back the numbers that the solver wrote, NaN and infinity included | A round trip in the series contract suite |
| A process that stops after each step of the save leaves a database that reads correctly | One test for each row of the failure table |
| A replayed publish writes no second version and no second object | The existing replay test, with a count of `results_object` rows |
| The job discards an object that no row names, and no other | Job tests with a clock that the test controls |
| The job discards nothing younger than `results_discard_days` | The same |
| A delete of a version, and of a network, leaves no row that names a missing object | A delete test that then loads every other version |
| A child version that keeps its parent's results reads them, and still reads them after the parent's sibling is deleted | A lineage test |
| A database with rows of both forms loads each version | A test that solves once with each setting |
| Memory for each number stays within the present limit on a write and a read | `dw/tests/test_warehouse_memory.py`, with `object_store` |
| A PostgreSQL warehouse answers a measures read | The measures contract tests, which leave `postgresql_expected_failures.txt` |
| A version saved before this change reads unchanged | The suite on a database that the previous revision filled |
| The bucket adapter keeps each rule of the `ObjectStore` port | `tz_ps_testing.object_store_contract`, against a stand-in for the bucket |
| Each results key is under `warehouse/results/`, and no other key is | A test that lists the keys after a solve, a handover and a workflow run |
| A read of a few series opens only the files of those series | A test with an object store that counts the keys it opens |

## 2.9 Left to a later part

- **The second bucket adapter.** Decision 9 builds one. The other is about 400 lines with tests.
- **A move to a colder class that Conductor decides** (option B of decision 8). About 400 lines with tests, with a read time on each version and a new call on the `ObjectStore` port.
- **Classes that need a restore** (option C of decision 8). About 800 lines with tests in the backend, and a frontend part.
- **Input series in objects** (option B of decision 2). About 900 lines with tests: the person's series write, the slice, the rename and the whole-model save each take a parquet path.
- **A job that moves existing output arrays to objects.** About 250 lines with tests. Without it, an old version keeps its arrays until it is deleted.
- **A copy of a network that copies rows and not numbers.** The new rows name the objects of the source. About 200 lines with tests.
- **Compact bytes for what stays in the database** (option B of section 2.4). About 600 lines with tests, and a rewrite of each stored array. It saves about a fifth of the bytes of the input series.
- **A content hash on each series row.** A save can then compare two series without a read of the numbers. A repeated solve can share its parent's objects. About 300 lines with tests. Section 2.3 shows that it saves almost nothing after a real edit.
- **`float32` for output series.** It halves the bytes and keeps 7 digits. A total that is worked out later from the stored series then differs from the solver's own.
- **A limit on how long old results are kept.** Each solved version keeps its outputs for as long as it exists. A job that removes the results of versions older than a set age, and keeps their inputs, removes more bytes than any storage form. About 300 lines with tests, and a decision on what a modeller sees for such a version.

## 2.10 Sources

A research agent read these on 2026-11-29. Six claims were then checked again against the page:

- the release of PostgreSQL 19, and its `lz4` default;
- the build condition for `lz4` in PostgreSQL 18;
- the Cloud SQL extension list;
- the Amazon RDS extension list;
- what DuckLake needs;
- the TimescaleDB edition on Azure.

The pages:

- TOAST methods: <https://www.postgresql.org/docs/18/runtime-config-client.html>, <https://www.postgresql.org/docs/release/19.0/>, <https://www.postgresql.org/docs/19/storage-toast.html>
- TimescaleDB editions and licence: <https://www.tigerdata.com/docs/get-started/choose-your-path/timescaledb-editions>, <https://github.com/timescale/timescaledb/blob/main/LICENSE>
- pg_lake: <https://github.com/Snowflake-Labs/pg_lake>, and its `docs/concepts.md`, `docs/configuration.md` and `docs/iceberg-tables.md`
- pg_duckdb: <https://github.com/duckdb/pg_duckdb>, and its `docs/transactions.md`
- pg_parquet: <https://github.com/CrunchyData/pg_parquet>
- pg_mooncake: <https://github.com/Mooncake-Labs/pg_mooncake>
- Citus columnar: <https://github.com/citusdata/citus/blob/main/src/backend/columnar/README.md>
- Hydra columnar: <https://github.com/hydradatabase/columnar>
- parquet_fdw and duckdb_fdw: <https://github.com/adjust/parquet_fdw>, <https://github.com/alitrack/duckdb_fdw>
- ParadeDB pg_analytics: <https://github.com/paradedb/pg_analytics>
- DuckLake: <https://ducklake.select/docs/stable/duckdb/usage/choosing_a_catalog_database>
- Extension lists: [Cloud SQL](https://docs.cloud.google.com/sql/docs/postgres/extensions), [Amazon RDS](https://docs.aws.amazon.com/AmazonRDS/latest/PostgreSQLReleaseNotes/postgresql-extensions.html), [Azure](https://learn.microsoft.com/en-us/azure/postgresql/extensions/concepts-extensions-versions), [Neon](https://neon.com/docs/extensions/pg-extensions), [Crunchy Bridge](https://docs.crunchybridge.com/extensions-and-languages)
- Storage classes: <https://aws.amazon.com/s3/storage-classes/>, <https://docs.aws.amazon.com/AmazonS3/latest/userguide/glacier-storage-classes.html>, <https://docs.aws.amazon.com/AmazonS3/latest/userguide/intelligent-tiering-overview.html>, <https://docs.cloud.google.com/storage/docs/storage-classes>, <https://docs.cloud.google.com/storage/docs/autoclass>
- The Archive class of Google Cloud Storage answers at once: <https://cloud.google.com/blog/products/storage-data-transfer/archive-storage-class-for-coldest-data-now-available>
- A database disk that cannot get smaller: <https://aws.amazon.com/premiumsupport/knowledge-center/rds-db-storage-size/>, <https://docs.cloud.google.com/sql/docs/postgres/issues-updating-storage-capacity>
- Prices, from third-party guides: <https://www.cloudzero.com/blog/s3-pricing/>, <https://www.nops.io/blog/google-cloud-storage-pricing/>, <https://www.bytebase.com/blog/understanding-aws-rds-pricing/>, <https://securityboulevard.com/2026/05/google-cloud-sql-pricing-2026-instance-costs-storage-and-what-the-calculator-hides/>

The storage class and price pages were found by web search on 2026-11-29, and the facts are those of the search summaries. The pages were not opened one by one.

Not confirmed:

- The price of a GB on the providers' own price pages. Those pages did not load. The prices of section 2.3 are those of third-party guides, which agree with each other except for Cloud SQL.
- The read fee of S3 Glacier Instant Retrieval, and the price of S3 Glacier Flexible Retrieval.
- That Google Cloud Storage answers the S3 API. This is from memory.
- The monthly fee of S3 Intelligent-Tiering and of Autoclass for each object.
- The compression that TimescaleDB, pg_lake or DuckLake reach on these series. None was installed.
- Supabase's full extension list. Only its TimescaleDB page was read.
- The speed of a read of a few series through the object store port.
