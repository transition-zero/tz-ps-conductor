# Conductor

Conductor keeps power system networks, with every version of each, and solves them with an energy modelling framework. These are the words that the app, the API, the Python library and the code use for its parts.

Conductor was named Composer until 2026-11-17. The dated specs under `docs/specs/` keep the old name as the record of their time.

## Language

### People

**Modeller**:
A person who builds, changes and solves networks in Composer, through the app, the API or the Python library. Every acceptance scenario names the modeller as its actor.
_Avoid_: User, client, caller

### Projects and networks

**Project**:
A named group of networks. A project has no versions.
_Avoid_: Workspace, folder, study

**Unassigned project**:
The project that holds each network that nobody put in a project. It exists once a network is written into it, and no other project may take its name.
_Avoid_: Unfiled, no project, default project

**Network**:
A description of a power system that a framework can solve: its components, its time axis and, after a solve, its results. The app can also call a network a model.
_Avoid_: Scenario, case, system

**Framework**:
The energy modelling tool that defines the component types of a network and solves it, for example PyPSA.
_Avoid_: Model, engine, backend

**Solver**:
The part of Conductor that solves a network for one framework.
_Avoid_: Engine, optimiser

**Component registry**:
The list of each component type of a framework, with the attributes, units and defaults of each.
_Avoid_: Schema, catalogue

**Framework description**:
Everything that Conductor publishes about one framework: its version, its component registry, its solve options and its standard types.
_Avoid_: Framework metadata, manifest

**Framework revision**:
An identifier of one framework description. It changes whenever anything in the framework description changes, not only when the framework's version changes.
_Avoid_: Framework version, registry hash

### Components and values

**Component type**:
A kind of component that a framework defines, for example Bus, Generator or Link.
_Avoid_: Class, table, category

**Component**:
One named item of one component type in a network, for example the generator `wind`.
_Avoid_: Asset, element, object, row

**Component selection**:
The components of one component type that one read asks for, in name order. A selection can keep only the names that start with a prefix, skip a number of them, and stop after a count.
_Avoid_: Slice, page, filter

**Attribute**:
One named property of a component type, for example `p_nom` or `bus`.
_Avoid_: Field, column, property

**Input attribute**:
An attribute that a person sets.
_Avoid_: Parameter, setting

**Output attribute**:
An attribute that only a solve writes, for example the power `p` of a generator.
_Avoid_: Result field, variable

**Statistic**:
A number, or a number for each component or timestep, worked out from the results of a run. A statistic is a Measure that the framework declares, or a custom statistic that a person writes on the network, which the API calls a derived value.
_Avoid_: Metric, KPI

**Measure**:
A built-in statistic of a framework, worked out when a solve ends and stored with its run, for example `optimal_capacity` or `supply`.
_Avoid_: Built-in value

**Shadow price**:
The change in the objective for one more unit of a constraint's limit, as the solver reports it. A component keeps it in an output attribute named `mu_…`, and a custom constraint reports its own as its dual.
_Avoid_: Marginal price

**Attribute group**:
The section a client lists an attribute under, one of a fixed list that every framework shares and that the API publishes in column order, for example `capacity` or `unit_commitment`. An attribute has no group until its framework assigns one.
_Avoid_: Category, section

**`paired_input`**:
For an output attribute, the input attribute of the same component type that it sits after and shares a group with, for example `p_nom` for `p_nom_opt`.

**Constant**:
One number that an attribute holds for every snapshot.
_Avoid_: Static value

**Series**:
An ordered list of numbers that an attribute holds, one number for each snapshot of the time axis.
_Avoid_: Time series, profile, column

**Curve**:
A piecewise linear relation that an attribute holds, given as pairs of x and y breakpoints.
_Avoid_: Piecewise, lookup table

**Framework default**:
The value that the framework uses for an attribute that a component does not set.
_Avoid_: Fallback, initial value

**Network metadata**:
A single value that belongs to the network as a whole, for example the objective of a solve.
_Avoid_: Network attribute, global

**Reference**:
An attribute value that names another component, for example the `bus` of a generator.
_Avoid_: Link, foreign key, pointer

**Required reference**:
A reference that must name a component in the network, or a save refuses the network.
_Avoid_: Hard reference, mandatory link

**Advisory reference**:
A reference that can name a component that the network does not have. A save keeps the network and gives a warning.
_Avoid_: Soft reference, optional link

**Unresolved reference**:
A reference that names a component that the network does not have.
_Avoid_: Dangling reference, broken link

**Referrer**:
A component that holds a reference to another component.
_Avoid_: Child, user

**Port**:
One numbered connection of a component to a bus. A Link always has ports 0 and 1, and a person can add more ports: 2, 3 and so on.
_Avoid_: Terminal, connection point

**Port family**:
An attribute that a component has once for each port, with the port number at the end of its name. For example, a Link with three ports has the `bus` family `bus0`, `bus1` and `bus2`.
_Avoid_: Expansion, suffix group

### Time

**Time axis**:
The ordered list of points in time that a network is solved over, for example each hour of the year 2030. Each series in the network has one number for each point.
_Avoid_: Index, horizon, timesteps

**Snapshot**:
One point in time on the time axis, usually a date and time such as `2030-01-01 00:00`. No two snapshots of one time axis are the same.
_Avoid_: Timestep, period, hour

**Slice**:
A new version that keeps only some snapshots of the time axis, and cuts every series to them.
_Avoid_: Cut, trim, subset

### Dimensions

**Dimension**:
A named way that the values of a network can differ, beside time. A network declares each dimension that it has.
_Avoid_: Axis, index, level

**Label**:
One named point on a dimension, for example `low`. A label has a key, which never changes, and a name that a person reads.
_Avoid_: Value, option, case

**Member**:
The value that an attribute holds for one label, for example `marginal_cost` for the label `high`. An attribute with no member for a label holds its plain value for that label.
_Avoid_: Override, variant

**Coordinate**:
One dimension paired with one of its labels, for example the dimension of stochastic scenarios with the label `high`. A coordinate says which member of an attribute is meant.
_Avoid_: Selector, index, key

**Stochastic scenario**:
One label of the dimension whose labels are possible futures. Each stochastic scenario has a weight, which is its probability, and the weights of a network sum to one. Always write the term in full.
_Avoid_: Scenario, case, future

### Versions

**Version**:
One saved state of a network, with a number, a title and a description.
_Avoid_: Revision, commit

**Current version**:
The version that a read of a network gives when the read names no version.
_Avoid_: Latest, head, tip

**Last updated**:
For a network, when its current version was recorded, whether a person saved it or a solve wrote it. For a project, the later of its own last change and the last updated of each of its networks.
_Avoid_: Modified, last edited, last activity

**Last solve**:
The solve state of a network's current version. Solves of earlier versions do not count: a network at version 10 that only version 9 was solved for reads not run.
_Avoid_: Last run

**Parent version**:
The version that a new version was built on.
_Avoid_: Base, previous version

**History**:
The ordered list of every version of a network.
_Avoid_: Log, timeline

**Draft**:
The changes to a network that a person makes in the app and does not save yet.
_Avoid_: Pending changes, working copy, unsaved version

**Restore**:
A new version that copies an earlier version of the same network.
_Avoid_: Revert, rollback, undo

**Copy**:
A new network whose first version copies a version of another network.
_Avoid_: Clone, fork, duplicate

### Solves

**Solve**:
The optimisation of one version of a network by a framework.
_Avoid_: Optimisation, simulation, execution

**Run**:
The record of one request to solve one version of a network, with its solve parameters and its results.
_Avoid_: Job, simulation, scenario

**Solve parameters**:
The values that a run gives for the solve options of its framework.
_Avoid_: Params, settings, config

**Solve option**:
An option that a framework declares and a run may set, with its type and its default. The values that one run chooses are its solve parameters.
_Avoid_: Solver setting, solve parameter

**Job**:
One execution of a run. A retry of a run is a new job.
_Avoid_: Task, attempt

**Attempt**:
One try within a job. A temporary failure causes a new attempt in the same job.
_Avoid_: Retry, try

**Results**:
The output attributes and network metadata of a successful solve, held in the version that its run wrote.
_Avoid_: Outputs, solution, solve result

**Objective**:
The value of the objective function at the optimum of a solve. A run, a results read and a
derived value each report it with the objective constant included, so the capital cost of
the capacity an extendable component already holds is inside it. A version's metadata can
keep that capital cost apart, as the objective constant, and holds a constant of 0 where
the objective already holds it.
_Avoid_: Cost, score

**Infeasible**:
The outcome of a solve whose constraints have no solution.
_Avoid_: Unsolvable, impossible

**Solver log**:
The text that the solver writes during an attempt.
_Avoid_: Console, output, stdout

**Handover**:
The copy of a network that passes between Conductor and a solver for one attempt, in one direction.
_Avoid_: Export, payload, transfer

### Imports

**Network file**:
A file in the format of a framework that holds a network, for example a PyPSA NetCDF (`.nc`) file.
_Avoid_: Upload

**Import**:
The process that reads a network file and saves it as version 1 of a new network.
_Avoid_: Upload, load

**Import warning**:
A part of a network file that an import could not carry over into the network.
_Avoid_: Load error, skipped value

### Storage

**Warehouse**:
The store that holds every project, network and version.
_Avoid_: Database, repository, data store

### Charts

**Chart**:
A card that draws values from a network, in one or more panels that share one legend and, over time, one time window.
_Avoid_: Graph, plot, widget

**Panel**:
One facet of a chart: the marks and axes for one group of the key the chart is split by. A chart that is not split has one panel.
_Avoid_: Subplot, small multiple

**Legend entry**:
One coloured group that a chart draws and its legend names, for example one carrier.
_Avoid_: Series, trace

**Time window**:
The range of snapshots that a chart shows. Every panel of a chart shows the same one.
_Avoid_: Zoom, viewport, range

**Resolution**:
How a chart groups values inside its time window: as modelled, daily, weekly or monthly.
_Avoid_: Granularity, frequency, bucket size

**Overview strip**:
The silhouette of a chart's whole period, drawn under it, with a box and two handles that set the time window.
_Avoid_: Brush, navigator, minimap

**Formula**:
What a modeller writes as a chart's value: a name, an expression in the expression language and a unit. A plain reference such as `Generator.p_nom` is a formula too.
_Avoid_: Metric, query, derived value
