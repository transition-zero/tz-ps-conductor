# PRD - Sienna framework

Sienna joins PyPSA and Calliope as Composer's third framework. A modeller who keeps a
power system in Sienna's OpenAPI document format can import it, edit it with the same
API as a PyPSA network, solve single-stage economic dispatch with PowerOperationsModels.jl,
read the results as a new version of the network, and write the network back as a
Sienna document with nothing lost.

Part 1 is the PRD. Part 2 holds the engineering notes the PRD leaves out: the
integration design, the solver runtime, the licence boundary, the dispatch formulation
and the build order. Part 2 is the material for the epic issue and is not published
with the PRD.

Terms follow `GLOSSARY.md`. Five entries are new with this work: *solver runtime*,
*carried data*, *write*, *attachment* and *solve preflight problem*.

<details>
<summary>Notion properties</summary>

| Property | Value |
| --- | --- |
| Name | PRD - Sienna framework |
| Type | PRD |
| Status | Drafting |
| Priority | Regular (to confirm) |
| Product/Service | Programmatic Workflow, Platform (to confirm) |
| Author | James Edwards |
| Tech lead | James Edwards |
| Needs Marketing? | No |

</details>

---

# Part 1 - PRD

## Summary

Composer gains Sienna as a framework. A modeller imports a Sienna system document and
the HDF5 file that holds its series, sees its buses, branches, loads, generators and
storage as Composer components, edits values and series with the same API and the same
checks as a PyPSA or Calliope network, and submits a run. The run solves single-stage
economic dispatch with PowerOperationsModels.jl and HiGHS, and the dispatch, branch flows and
objective read back on the components and in the solved version's metadata. The
modeller writes the network back to a Sienna document, and every part of the document
Composer does not model, forecasts included, comes back unchanged.

Composer tells the modeller before a run starts whether the network can be solved as it
stands. A network does not have to be solvable to be imported, edited and written, but
it can be solved only when it has a time axis and everything that would take part in the dispatch is one of
the component types this release models. Those are solve preflight problems, distinct
from the validation problems that block a save.

Sienna is the first framework whose solver runtime is not a Python package. The release
therefore also settles how Composer runs a solver runtime outside its own process, which
GenX and any later Julia framework reuse.

## Strategic context

- **2026 objective.** The parity benchmark and feature-parity set. PowerSimulations.jl
  is a production-cost and dispatch engine with a long record at NREL and in utilities.
  Holding one system in Composer and solving it in PyPSA and in Sienna gives the
  benchmark a second reference that is not PLEXOS.
- **Proof of the open-core claim.** Composer's README states the goal "PyPSA-native at
  launch, framework-agnostic by design" and names Sienna as a framework to add. Calliope
  showed that a second Python framework fits the three extension points. Sienna tests
  the claim against a framework in another language with its own schema lifecycle. This
  is a strategic reason, not a user demand, and it is stated here so the vision review
  can challenge it.
- **Capability curve.** Stage 2 (advanced policy: unit commitment and dispatch) in this
  release. Sienna is chosen over a dispatch-only tool because its investments and
  dynamics schema groups give a path to stage 3 (investment-grade) in 2027+. Nothing in
  this release claims stage 3.
- **Open-core split.** An open-source modelling component. The framework, reader,
  writer and solver packages live in the open-core repository and work on the free and
  paid tiers. Whether a Sienna solve on managed compute is tier-gated is a deferred
  commercial decision.
- **Commercial-tool replacement test.** Fails. No named user would otherwise run PLEXOS
  for this workflow. The work is justified by the benchmark objective and the open-core
  proof, and it is sized to one problem type so that it does not displace replacement
  work.
- **What we are not doing in 2026.** No PSSE-class power flow or stability tooling.
  Sienna's PowerFlows.jl and dynamics group are out of scope.

## Goals and non-goals

### Goals

- A modeller imports a Sienna system document and its HDF5 series file and gets a
  Composer network whose components, values and series match the document.
- The modeller edits that network with the same Python and HTTP calls as a PyPSA
  network, and `validate()` reports Sienna's own consistency rules alongside Composer's,
  including a reference from carried data to a component that no longer exists.
- The modeller knows before a run starts whether the network can be solved as it
  stands, and why not when it cannot.
- The modeller solves single-stage economic dispatch and reads back active power per
  generator, flow per branch, unserved power at the reference bus where slacks were
  allowed, and the objective, within the parity tolerances F4 states, against a direct
  PowerOperationsModels.jl solve of the same document.
- The modeller writes the network to a Sienna document that Sienna reads back, with all
  carried data unchanged and the original component ids kept, after any number of saves
  and restarts in between.
- The modeller can cancel a run, and a Sienna run that is cancelled or whose Composer
  process stops leaves no runtime process behind. The one exception is decision 33's
  accepted risk: a runtime can outlive Composer when the API process and the solve
  process are killed at once.
- A Composer installation without a Sienna solver runtime still imports, edits,
  validates and writes Sienna networks, and tells the modeller how to provision the
  runtime when a run cannot start.

### Non-goals

- Unit commitment, multi-stage simulations, forecasts as inputs to a solve, reserves and
  market products. Economic dispatch is the one problem this release solves.
- Solving a system that uses component types outside the thirteen this release models.
  Such a system imports, edits and writes; its run is refused with the reason.
- Converting a PyPSA or Calliope network to Sienna, or the reverse.
- Power flow, dynamics and investment planning.
- An HTTP route for writing a network file. Writing is a Python API in this release.
- Removing or editing carried data. The modeller can list it; changing it is deferred.
- A Sienna-specific user interface. The frontend shows Sienna networks through the
  framework pages and component grid it already has.

## Team, users and jobs to be done

No `user-personas.md` exists in the project yet; the rows use roles. A personas file
would let these be named.

| Persona | Job to be done |
| --- | --- |
| Modeller who maintains a Sienna system | Bring my system into Composer, change a cost or a capacity, solve dispatch and compare versions, then take the system back to Sienna, so that I get Composer's history, checks and sharing without rewriting my model or losing anything from my document. |
| Benchmark engineer | Hold one test system in Composer and solve its dispatch in PyPSA and in Sienna, so that the parity benchmark has a second reference and a documented difference per result. |
| Platform engineer | Run a Julia solver runtime from Composer on a laptop and in the image from one pinned runtime image, so that managed compute offers Sienna without a bespoke deployment. |
| Framework contributor (GenX next) | Follow one worked example of a non-Python solver runtime, so that the next Julia framework reuses the runtime protocol and the licence boundary instead of re-deciding them. |

## Functional requirements

### F1. Import a Sienna system document

A modeller imports a Sienna system document, with the HDF5 series file it names, as a
new network in a project, from Python and over HTTP. Over HTTP the series file is a
second part of the same request. Everything in the document that Composer does not
model is carried data: it is kept as attachments of the network, versioned with it,
named in the import log, listed by `network.list_carried()`, and written back unchanged.
A configured cap bounds the size of carried data; a document over it is refused.

```gherkin
Feature: Importing a Sienna system document

  Scenario: A document and its series file import as a network
    Given a project and a Sienna system document whose HDF5 series file is beside it
    When the modeller imports the document as a Sienna network
    Then the import succeeds
    And the network has one component per bus, branch, load, generator and storage unit in the document
    And each component's attributes equal the document's, with the units attribute the document gives, and its Sienna id
    And each SingleTimeSeries attached to one of those components is a series on it, holding the numbers the HDF5 file holds
    And each series' association fields other than its values, such as its quantity kind and unit system, are input attributes of the component addressed by the series name
    And the network's time axis is the common axis of those series, with their resolution as its resolution

  Scenario: A series on a carried component is carried with it
    Given a Sienna system document holding a ThermalMultiStart, which Composer does not model, with its own SingleTimeSeries at a different resolution from the load series
    When the modeller imports the document as a Sienna network
    Then the import succeeds
    And the ThermalMultiStart and its series are carried data
    And the network's time axis is the common axis of the modelled components' series alone
    And the written HDF5 file holds the ThermalMultiStart's series unchanged

  Scenario: Parts of the document Composer does not model are carried
    Given a Sienna system document holding an area interchange, a dynamic inverter, a plant association and a Deterministic forecast
    When the modeller imports the document as a Sienna network
    Then the import succeeds
    And the import log names each carried component type with its count, each carried association table and the number of carried forecasts
    And the import log reports no import warning
    And the written network file reproduces the carried data unchanged

  Scenario: A document from an incompatible schema version is refused
    Given a Sienna system document whose schema version the pinned Sienna models do not accept
    When the modeller imports the document as a Sienna network
    Then the import is refused with reason "unsupported-schema-version"
    And the refusal names the document's version and the version Composer supports

  Scenario: A document whose series file is missing is refused
    Given a Sienna system document that names a series file which is not present
    When the modeller imports the document as a Sienna network
    Then the import is refused with reason "missing-series-file"
    And the refusal names the file the document expects

  Scenario: Series on different time axes refuse import
    Given a Sienna system document whose load series are hourly for one year and whose one wind series is hourly for one week
    When the modeller imports the document as a Sienna network
    Then the import is refused with reason "mixed-time-axes"
    And the refusal names the series that disagree

  Scenario: Two components of one type with the same name refuse import
    Given a Sienna system document holding two ThermalStandard components named "gas-1"
    When the modeller imports the document as a Sienna network
    Then the import is refused with reason "duplicate-component-name"
    And the refusal names the type and the name

  Scenario: Carried data over the configured cap refuses import
    Given a carried data cap of 50 MB and a Sienna system document whose forecasts are 200 MB
    When the modeller imports the document as a Sienna network
    Then the import is refused with reason "carried-data-too-large"
    And the refusal names the size and the cap

  Scenario: A static document imports and saves without a time axis
    Given a Sienna system document with no series
    When the modeller imports the document as a Sienna network and saves it
    Then the import succeeds and the network has no time axis
    And validate() reports no problem
```

### F2. Sienna component types in the framework description

Composer describes Sienna's thirteen modelled component types, their attributes, units
and references the way it describes PyPSA's and Calliope's, over the same framework
endpoints and in the frontend framework pages. It also knows the reference attributes of
every other Sienna type, so that carried data can be checked.

```gherkin
Feature: Describing the Sienna framework

  Scenario: The framework lists with its schema version
    Given Composer has the Sienna framework installed
    When a client lists the frameworks
    Then the list holds "sienna" with the Sienna schema version its registry was generated from
    And its component types are the thirteen economic dispatch needs

  Scenario: An attribute's units convention is part of its description
    Given the Sienna framework
    When a client reads the description of the component type "ThermalStandard"
    Then "active_power" is listed beside its units attribute "power_units"
    And the description states that a value is natural units or per-unit of the component's base power

  Scenario: A reference attribute names the type it points at
    Given the Sienna framework
    When a client reads the description of the component type "Line"
    Then its arc is described as a reference to two ACBus components
    And a Line whose arc names no bus is reported by validate()

  Scenario: A carried type's references are known without being a component type
    Given a Sienna network holding a carried ThermalMultiStart that references an ACBus
    When a client lists the framework's component types
    Then "ThermalMultiStart" is not among them
    But validate() reports the carried ThermalMultiStart when its bus is missing

  Scenario: The frameworks page shows Sienna without a frontend change
    Given the Sienna framework installed and the frontend served
    When the modeller opens the frameworks page
    Then Sienna appears with its version and component type count
    And each component type page lists its attributes
```

### F3. Edit and validate a Sienna network with the common API

The modeller edits a Sienna network with the same calls as any other network, and
`validate()` reports Sienna's rules: references that resolve, limits that are ordered,
values within their limits, a base power wherever a per-unit value needs one, and
carried data whose references still resolve. Which units convention a value is in is
the modeller's responsibility; Composer cannot tell from the numbers.

```gherkin
Feature: Editing a Sienna network

  Scenario: An attribute edit saves a new version
    Given a saved Sienna network with a thermal generator
    When the modeller sets the generator's variable cost and saves
    Then a new version of the network holds the new cost
    And the previous version is unchanged

  Scenario: A series edit on the network's time axis saves
    Given a saved Sienna network whose loads carry a demand series
    When the modeller patches one load's demand series for the whole time axis and saves
    Then the saved version reads back the patched series
    And the other loads' series are unchanged

  Scenario: A component created in Composer gets its Sienna id when it is added
    Given a saved Sienna network whose highest Sienna id is 40
    When the modeller adds a ThermalStandard at an existing bus and saves
    Then the new component has Sienna id 41
    And validate() reports no problem

  Scenario: An imported Sienna id cannot be edited
    Given a saved Sienna network with a generator whose Sienna id is 7
    When the modeller sets the generator's Sienna id to 8
    Then the edit is refused and names the id as read-only
    And the generator's Sienna id is still 7

  Scenario: A value outside its limits is reported before a run
    Given a Sienna network with a generator whose active power limits are 50 to 400 MW in natural units
    When the modeller sets the generator's active power to 450 MW and validates
    Then validate() reports the active power as outside its limits
    And a run submitted for the network is refused, naming the generator

  Scenario Outline: Values and limits in different conventions are compared in MW
    Given a Sienna network with a generator of base power 100 MW whose active power limits are 0.5 to 4.0 in component base
    When the modeller sets the generator's active power to <power> MW in natural units and validates
    Then validate() <outcome>
    And the stored active power is still <power> and its units attribute is still natural units

    Examples:
      | power | outcome                                         |
      | 300   | reports no problem                              |
      | 450   | reports the active power as outside its limits  |

  Scenario: A per-unit value without a base power is reported, and nothing else
    Given a Sienna network with a generator whose active power limits are in component base
    When the modeller clears the generator's base power and validates
    Then validate() reports the generator as needing a base power for its per-unit limits
    And validate() reports no limits comparison for that generator

  Scenario: A branch whose bus is deleted is reported
    Given a Sienna network with a line between two buses
    When the modeller deletes one of the buses and validates
    Then validate() reports the line as referencing a missing bus
    And the save is refused until the line is fixed or removed

  Scenario: Deleting a component that carried data references is reported
    Given a Sienna network with a generator that a carried plant association references
    When the modeller deletes the generator and validates
    Then validate() reports the carried plant association as referencing a missing component
    And the save is refused until the generator is restored

  Scenario: The modeller finds and repairs the blocked delete
    Given a Sienna network whose save is refused after the generator "gas-1" is deleted, because carried data references it
    When the modeller lists the carried data
    Then the list shows the plant association, its Sienna id and that it references "gas-1"
    When the modeller restores "gas-1" and saves
    Then the save succeeds
```

### F4. Solve single-stage economic dispatch

A run of a Sienna network solves economic dispatch over the network's time axis with
PowerOperationsModels.jl and HiGHS, through the same run endpoints as a PyPSA network. The
dispatch behaves as follows, and the methodology page documents it:

- thermal units are always on, dispatched between their minimum and maximum at their
  variable cost, with no start-up cost or commitment;
- dispatchable renewables may curtail; non-dispatchable renewables produce their series;
- a series is used as Sienna uses it: the stored numbers multiplied by the component
  attribute the formulation pairs with it, such as a load's `max_active_power`, so
  raising a capacity raises the effective series and the stored numbers do not change;
- run-of-river hydro dispatches up to its series;
- storage starts at the energy the component states and may end the horizon at any
  state; each snapshot lasts the time axis's resolution;
- loads are fixed; with `use_slacks`, unserved power and excess power at the reference bus
  of each connected network are both allowed at a penalty, and a shortfall or oversupply
  that the line ratings cannot carry to that bus is still infeasible; without it, a
  shortfall or an oversupply is infeasible;
- branch flows follow a DC approximation and respect ratings; a flow is positive from
  the arc's `from` bus to its `to` bus;
- outputs are output attributes with their own names and fixed natural units:
  `active_power_dispatch`, `flow`, `unserved_power`, `excess_power`, `charge_power` and
  `discharge_power` in MW, `energy_stored` in MWh. Inputs keep their own units
  attributes and are never changed by a solve.

The runtime receives only the thirteen modelled types. A run is refused before it starts,
as a solve preflight problem, when the network has no time axis or when carried data
holds a component that would otherwise take part in the dispatch: any injection, branch
or service type. Carried dynamics, investments, forecasts, supplemental attributes and
`ext` do not refuse a run. A run can be cancelled, and a cancelled or stopped run leaves
no runtime process behind, except when the API process and the solve process are killed
at once (decision 33).

The solve options are `time_limit` (HiGHS's own limit, in seconds; no limit when
omitted), `use_slacks`, `solver` (HiGHS only) and `solver_options`. The runtime reports
its phases (started, built, solving, writing, done), and each phase has its own
allowance, so a hang is reported with the phase it hung in; `timed_out` means the
solving phase exceeded its limit, whether HiGHS stopped itself or Composer stopped it. Parity with a direct PowerOperationsModels.jl
solve means: the objective within 1e-6 relative; each output value within the larger of
1e-6 relative and 1e-6 MW absolute; the direct solve pinned to the same
PowerOperationsModels.jl, HiGHS and HiGHS options as the runtime. For a system whose optimum
is not unique, parity is the objective plus every constraint satisfied by Composer's
dispatch, and output series are not compared.

```gherkin
Feature: Solving a Sienna network

  Scenario: The reference system solves to the direct Sienna solve
    Given the Sienna test system c_sys5, whose optimum is unique, imported and saved, and a Sienna solver runtime provisioned
    When the modeller submits a run and polls it to completion
    Then the run succeeds
    And its objective equals the direct PowerOperationsModels.jl economic dispatch of the same document within 1e-6 relative
    And every active power and flow value equals the direct solve's within 1e-6 relative or 1e-6 MW
    And each flow is positive from its arc's from bus to its to bus

  Scenario: A system with a non-unique optimum is compared on objective and feasibility
    Given a Sienna test system with two identical generators at one bus, imported and saved, and a Sienna solver runtime provisioned
    When the modeller submits a run and polls it to completion
    Then the run succeeds
    And its objective equals the direct solve's within 1e-6 relative
    And the dispatch satisfies every balance, limit and rating constraint of the system

  Scenario: The solver log streams while the runtime runs
    Given a Sienna network and a Sienna solver runtime provisioned
    When the modeller submits a run
    Then the solver log shows the runtime's start-up and HiGHS's iterations while the run is in progress

  Scenario: A run without the runtime image is refused with the remedy
    Given a Sienna network, a container runtime that answers, and the pinned runtime image not pulled
    When the modeller submits a run
    Then the run fails with failure reason "solver_not_provisioned"
    And the failure detail names the command that provisions the runtime

  Scenario: Carried data that would take part in the dispatch refuses the run
    Given a Sienna network whose carried data holds a ThermalMultiStart and a VariableReserve
    When the modeller submits a run
    Then the run is refused with failure reason "invalid"
    And the refusal names "ThermalMultiStart" and "VariableReserve" as types this release does not solve

  Scenario: Carried data that takes no part in the dispatch does not refuse the run
    Given a Sienna network whose carried data holds a dynamic inverter and a Deterministic forecast
    When the modeller submits a run and polls it to completion
    Then the run succeeds

  Scenario: A network with no time axis is refused before the run starts
    Given a saved Sienna network imported from a static document, with no series
    When the modeller submits a run
    Then the run is refused with failure reason "invalid"
    And the refusal says the network has no time axis
    And the network still saves and writes

  Scenario: An irregular time axis is refused before the run starts
    Given a Sienna network built in Composer whose time axis has snapshots at 00:00, 01:00 and 03:00
    When the modeller submits a run
    Then the run is refused with failure reason "invalid"
    And the refusal names the gap between 01:00 and 03:00

  Scenario: A single-snapshot network solves with its resolution as the duration, after a restart
    Given a Sienna network imported from a document whose series have one hourly value, saved
    When the modeller stops Composer, starts it again, submits a run and polls it to completion
    Then the run succeeds
    And the battery's energy_stored after the one snapshot reflects one hour of charge or discharge

  Scenario: A single-snapshot network built in Composer needs a resolution
    Given a Sienna network built in Composer with one snapshot and no resolution
    When the modeller submits a run
    Then the run is refused with failure reason "invalid"
    And the refusal says the time axis needs a resolution
    When the modeller sets the time axis's resolution to one hour and submits a run
    Then the run succeeds

  Scenario Outline: A normalised series scales with the attribute its formulation pairs with it
    Given a Sienna network with a RenewableDispatch whose max_active_power is <capacity> MW and whose max_active_power series is normalised, peaking at 0.8
    When the modeller submits a run and polls it to completion
    Then the run succeeds
    And the renewable's active_power_dispatch never exceeds <peak> MW and reaches it in the peak snapshot when demand allows
    And the stored series still peaks at 0.8

    Examples:
      | capacity | peak |
      | 100      | 80   |
      | 200      | 160  |

  Scenario Outline: Snapshot duration enters energy and cost correctly
    Given a Sienna network with a constant 100 MW load and one thermal unit at 10 per MWh, over 24 hours at <resolution>
    When the modeller submits a run and polls it to completion
    Then the run succeeds
    And the unit's active_power_dispatch is 100 MW in every one of the <snapshots> snapshots
    And the energy served is 2400 MWh and the objective is 24000, within the parity tolerances

    Examples:
      | resolution | snapshots |
      | PT1H       | 24        |
      | PT30M      | 48        |

  Scenario Outline: A resolution Sienna cannot hold is refused when it is set
    Given a Sienna network built in Composer
    When the modeller sets the time axis's resolution to "<value>"
    Then the setter refuses it, naming the value

    Examples:
      | value |
      | PT0S  |
      | -PT1H |
      | P1M   |

  Scenario: An explicit resolution that disagrees with the axis is refused before the run starts
    Given a Sienna network built in Composer with hourly snapshots and the resolution set to PT30M
    When the modeller submits a run
    Then the run is refused with failure reason "invalid"
    And the refusal names the first gap that is not 30 minutes

  Scenario: System frequency does not change the dispatch
    Given c_sys5 imported twice, once from a document stating 50 Hz and once from one stating 60 Hz
    When the modeller solves both
    Then the two solved versions have the same objective and the same output series
    And writing the 50 Hz network produces a document stating 50 Hz

  Scenario: Excess demand without slacks fails as infeasible
    Given a Sienna network whose demand exceeds total generation in some snapshots
    And solve parameters with use_slacks false
    When the modeller submits a run and polls it to completion
    Then the run fails with failure reason "infeasible"
    And the failure detail holds HiGHS's status and message

  Scenario: Excess demand with slacks succeeds and reports unserved power
    Given a Sienna network whose demand exceeds total generation in some snapshots
    And solve parameters with use_slacks true
    When the modeller submits a run and polls it to completion
    Then the run succeeds
    And the reference ACBus reads back an unserved_power series with a value above zero in those snapshots

  Scenario Outline: Excess generation is infeasible without slacks and reported with them
    Given a Sienna network whose thermal units' minimum output exceeds demand in one snapshot
    And solve parameters with use_slacks <slacks>
    When the modeller submits a run and polls it to completion
    Then <outcome>

    Examples:
      | slacks | outcome                                                                                              |
      | false  | the run fails with failure reason "infeasible"                                                      |
      | true   | the run succeeds and the reference ACBus reads back an excess_power series above zero in that snapshot |

  Scenario: A solve that exceeds the time limit is reported as timed out
    Given a Sienna network large enough that HiGHS needs more than one second, and solve parameters with time_limit 1
    When the modeller submits a run and polls it to completion
    Then the run fails with failure reason "timed_out"
    And the runtime process is no longer running

  Scenario: A runtime that does not reach the solving phase in time is a solver error, not a timeout
    Given a Sienna network and a Sienna solver runtime that hangs while building the model
    When the modeller submits a run and polls it to completion
    Then the run fails with failure reason "solver_error"
    And the failure detail says the runtime did not reach "solving" within the start-up allowance

  Scenario: A runtime that hangs while writing results is a solver error naming the phase
    Given a Sienna network and a Sienna solver runtime that reports "writing" and then hangs
    When the modeller submits a run and polls it to completion
    Then the run fails with failure reason "solver_error"
    And the failure detail says the runtime did not finish "writing" within the writing allowance

  Scenario: A runtime that exits before writing results is a solver error with its last log lines
    Given a Sienna network and a Sienna solver runtime that exits before writing results
    When the modeller submits a run and polls it to completion
    Then the run fails with failure reason "solver_error"
    And the failure detail holds the exit status and the last lines of the solver log

  Scenario: Cancelling a run ends the runtime
    Given a Sienna run in the solving phase
    When the modeller cancels the run
    Then the run's status is "cancelled"
    And the runtime process is no longer running within the grace period
    And the run's scratch files are discarded

  Scenario: Stopping the Composer process ends the runtime
    Given a Sienna run in progress
    When the Composer process is asked to stop
    Then the runtime process ends before the Composer process does
    And the run's scratch files are discarded

  Scenario: An unknown solve parameter is refused, naming it
    Given a Sienna network
    When a run is submitted with solve parameters {"horizon": 24}
    Then the submission is refused and names "horizon"

  Scenario: A HiGHS option that writes a file is refused, naming it
    Given a Sienna network
    When a run is submitted with solve parameters {"solver_options": {"log_file": "highs.log"}}
    Then the submission is refused and names "log_file"
```

### F5. Results read back as a network version

The results are a new version of the network, read with the same calls as a PyPSA
result.

```gherkin
Feature: Reading Sienna results

  Scenario: Active power and flows read back on components
    Given a solved Sienna network
    When the modeller reads the solved version
    Then each dispatchable generator has an active_power_dispatch output series in MW
    And each branch has a flow output series in MW, positive from its arc's from bus to its to bus
    And every input attribute, including active_power and its units attribute, is as it was before the run
    And the version's metadata holds the objective, the solve time and the runtime's PowerSystems.jl and PowerOperationsModels.jl versions

  Scenario: Per-unit inputs solve, read back in MW and write back unchanged
    Given c_sys5 with every generator's limits in component base, imported, saved and solved
    When the modeller reads the solved version
    Then each generator's active_power_dispatch is in MW and equals the direct solve's within the parity tolerances
    When the modeller writes the solved version and imports the written file
    Then every input attribute and units attribute equals the original's
    And the written document holds no output attribute and no objective

  Scenario Outline: Storage balances energy across the horizon
    Given the storage fixture: two buses, six snapshots <spacing> apart, one EnergyReservoirStorage with initial energy 10 MWh and efficiency in 0.95 and out 0.95, imported and saved
    When the modeller submits a run and polls it to completion
    Then the run succeeds
    And at every snapshot energy_stored equals the previous value (10 MWh before the first) plus 0.95 times charge_power less discharge_power divided by 0.95, times <hours> hours, within 1e-6 relative or 1e-6 MWh
    And charge_power and discharge_power never exceed the battery's power limits
    And energy_stored never exceeds the battery's capacity

    Examples:
      | spacing    | hours |
      | one hour   | 1     |
      | 30 minutes | 0.5   |

  Scenario: Storage ends the horizon at any state
    Given the terminal-state fixture: two hourly snapshots, a battery holding 10 MWh with efficiency out 0.95 and a discharge limit of at least 9.5 MW, run with use_slacks false
    And in the first snapshot generation capacity equals demand exactly, so the battery can neither charge nor need to discharge
    And in the second snapshot demand exceeds all other generation by exactly 9.5 MW
    When the modeller submits a run and polls it to completion
    Then the run succeeds
    And the battery's discharge_power in the second snapshot is 9.5 MW and its charge_power is zero
    And the battery's energy_stored at the last snapshot is zero
    And no unserved power is reported

  Scenario: A renamed component's series rows name it as it now is
    Given a Sienna network imported from a document with a renewable "wind-1" that has a series, saved
    When the modeller renames it to "wind-north", adds a ThermalStandard "gas-9" with a series, saves and writes
    Then the written rows for the renewable name "wind-north" and its original Sienna id
    And the written rows for "gas-9" name the Sienna id it was given when it was added

  Scenario: Unserved power reads back only where slacks were used
    Given a solved Sienna network run with use_slacks true where demand exceeded generation
    When the modeller reads the solved version
    Then the reference ACBus has an unserved_power series with a value above zero
    And no other ACBus has an unserved_power series

  Scenario: An edit after a solve clears the results
    Given a solved Sienna network
    When the modeller changes a generator's cost and saves
    Then the new version has no output series and no objective
    And the solved version still reads back its results

  Scenario: Results frames compare the Sienna and PyPSA solves of one system
    Given c_sys5 solved as a Sienna network and as a PyPSA network
    When the benchmark engineer builds a results frame for each
    Then both frames have a generator active power column per generator
    And the frames join on snapshot and generator name
```

### F6. Write a Sienna network to a system document

The modeller writes a Sienna network, from Python, to a system document and HDF5 series
file that Sienna reads.

```gherkin
Feature: Writing a Sienna network file

  Scenario: An imported document round-trips
    Given a Sienna network imported from a document
    When the modeller writes it
    Then the written document validates against the pinned schema
    And PowerSystems.jl reads it with no error
    And every component, attribute, units attribute, Sienna id and series equals the original

  Scenario: Carried data, forecasts included, is written unchanged
    Given a Sienna network imported from a document holding carried components, associations and Deterministic forecasts
    When the modeller writes it
    Then the carried data appears in the written document exactly as it was imported
    And the forecasts' values in the written HDF5 file equal the original's
    And its references to kept component ids still resolve

  Scenario: An edited series is rewritten and the rest of the HDF5 file is not
    Given a Sienna network imported from a document, with one load's demand series patched
    When the modeller writes it
    Then the written HDF5 file holds the patched series for that load
    And every other series and forecast in it equals the original

  Scenario: Carried data and source properties survive edits, saves and a restart
    Given a Sienna network imported from a document with a name, a description, a frequency of 50 Hz, forecasts and carried associations, saved
    When the modeller edits a generator's cost and saves, stops Composer, starts it again and writes the network
    Then the written document and HDF5 file hold the carried data and forecasts exactly as imported
    And the written document's name, description and frequency equal the original's
    And the generator's cost in the written document is the edited value

  Scenario: Carried data survives a solve and a restart
    Given a Sienna network imported from a document holding forecasts and carried associations, saved and solved
    When the modeller stops Composer, starts it again and writes the solved version
    Then the written document and HDF5 file hold the carried data and forecasts exactly as imported
    And the written document holds no output attribute

  Scenario: Fresh ids are allocated above carried ids too
    Given a Sienna network imported from a document whose highest modelled id is 40 and whose highest carried id is 55, with one ThermalStandard added in Composer
    When the modeller writes it
    Then the added component has Sienna id 56 in the written document

  Scenario: Components created in Composer get fresh ids
    Given a Sienna network imported from a document whose highest Sienna id is 40, with one ThermalStandard added in Composer
    When the modeller writes it
    Then the added component has Sienna id 41 in the written document
    And every imported component keeps its original id

  Scenario: A network with an irregular time axis refuses to write
    Given a Sienna network built in Composer whose time axis has snapshots at 00:00, 01:00 and 03:00
    When the modeller writes it
    Then the write is refused with reason "irregular-time-axis"
    And the refusal names the gap between 01:00 and 03:00
    And no file is written

  Scenario: Series association fields round-trip
    Given a Sienna network imported from a document whose renewable series states its quantity kind and unit system
    When the modeller writes it
    Then the written association row equals the original, quantity kind and unit system included
    And the written HDF5 values equal the original's

  Scenario: Changing the time axis moves every series without shifting a value
    Given a Sienna network imported from a document whose series start on 2030-01-01 at hourly resolution, saved
    When the modeller sets the time axis to start on 2030-02-01 with the same resolution and length, saves, writes and imports the written file
    Then every series' association row states 2030-02-01 as its initial timestamp and hourly resolution
    And every series' values equal the original's, in the same order

  Scenario: A network with a validation problem refuses to write
    Given a Sienna network whose validate() reports a line referencing a missing bus
    When the modeller writes it
    Then the write is refused and names the problem
    And no file is written

  Scenario: A network with no series writes a document with no series file
    Given a Sienna network imported from a document with no series
    When the modeller writes it
    Then the written document's series file entry is null
    And no HDF5 file is written
```

## Documentation requirements

<details>
<summary>Default documentation set</summary>

- **Methodology page.** The dispatch behaviour F4 states, with the formulation behind
  each line, the slack penalty, and what is not modelled (commitment, reserves,
  forecasts). It documents decisions already made in this PRD; it is not where they are
  made.
- **How-to.** Import a Sienna document, edit it, solve it and write it, from Python and
  from the frontend. The clean-machine path is a checkout, a container runtime (Docker
  Desktop or Podman), `make serve SIENNA=1`, a `docker login ghcr.io` while the runtime
  image is private, and `tz-ps-composer provision sienna`, because the Sienna packages are
  not in the release wheel.
- **Tutorial notebook.** `c_sys5` run end to end under `docs/examples/sienna/`, tested in
  CI as the other example notebooks are. RTS-GMLC as a round-trip example (import, edit,
  write; it does not solve in this release), run nightly.
- **Reference.** The thirteen component types and their attributes, the units
  convention and why Composer does not check it, which carried types refuse a run, how
  forecasts are carried, and how the runtime is provisioned on a laptop and in the
  `-sienna` image.
- **Known differences.** Where a Sienna result and a PyPSA result for the same system
  differ, and why, starting with storage end state (free in Sienna, cyclic by default in
  PyPSA) and thermal minimums (always on in Sienna, none in PyPSA unless set).

</details>

The documentation gate: a release is not complete until a modeller who has not used
Composer can follow the how-to on a clean machine and reach a solved network.

## Success criteria

- **Functional outcome** (engineering). The F1-F6 scenarios pass in CI. `c_sys5`
  imports, solves and writes within the parity tolerances F4 states.
- **User validation** (product, owner named in the epic). Two external Sienna users
  bring a document of their own through Composer at two points: after rung 7 (import,
  edit, write), so that a document that does not round-trip changes scope before the
  runtime is built, and after rung 9 (solve). Each reports that nothing was lost. The
  replacement test fails for this release, so there is no PLEXOS displacement target.
- **Internal validation** (modelling). The benchmark team solves `c_sys5` in PyPSA and
  Sienna through Composer and publishes the difference per result with an explanation
  for each, starting from the known-differences page.
- **Documentation** (docs). The default set exists and the documentation gate passes.
- **Runtime** (platform). The solver runtime runs on macOS (ARM), Linux and Windows from
  `tz-ps-composer provision sienna`, as a container on a laptop and as a subprocess in the
  `-sienna` image (the design's decisions 39 and 40). The cold-start bound is the design's
  decision 42: 300 s from launch to the solving phase, the start-up allowance's default,
  and 360 s from launch to exit, which leaves 60 s for the first solve's compilation and
  the writing. Without a sysimage, in a container on a Mac, c_sys5 reaches the
  solving phase 145 s after launch on a cold file cache and 66 s on a warm one, and exits
  after 170 s and 89 s. The nightly `Sienna runtime` workflow checks the bound in the
  `-sienna` image on a GitHub-hosted Linux runner. No job measures it on macOS or Windows.
- **Reuse** (engineering). The epic for the next Julia framework records which runtime
  and licence decisions it reused unchanged.

## Deferred commercial decisions

- Whether a Sienna solve on managed compute is a paid-tier capability, and how its
  compute is metered given that a Julia runtime's start-up cost differs from a Python
  solver's.
- Size limits for Sienna networks per tier.
- Solver exposure: whether a paid tier offers a commercial solver in the runtime, and how
  its licence reaches the runtime process.

## Out of scope

- Power flow, stability and dynamics (vision: no PSSE-class tooling in 2026).
- Unit commitment, simulations with feed-forward, forecasts as solve inputs, reserves and
  markets. Deferred to a later PRD once dispatch is proven.
- Solving RTS-GMLC: it needs reserves, reservoir hydro and tap transformers. It is a
  round-trip fixture in this release.
- Investment planning with the investments schema group. Stage 3, 2027+.
- Converting between PyPSA, Calliope and Sienna networks.
- Component types outside the thirteen as editable Composer types. They are carried, not
  modelled, and the thirteen do not grow in this release.
- An HTTP route for writing a network file.
- Publishing the Sienna packages in the `tz-ps-composer` wheel or the main image. As for
  Calliope, that decision follows once the packages are stable.

---

# Part 2 - Engineering notes (not part of the PRD)

These notes answer "how" and are the draft of the epic issue. Decisions 1 to 12 were
settled with the owner on 20 October 2026, and 14 to 38 over five review rounds the
same day; all are marked **Decided**. Decision 13 was **Open** and is now decided. The
upstream claims (formulation names, HDF5 layout, schema behaviour) stay provisional until
the spike confirms them.

The spike has since checked them, and the owner settled the corrections on 20 October
2026. The design, `docs/specs/2026-10-20-sienna-framework-design.md`, is now the source
for these notes: where they disagree, the design holds. The notes below carry the
corrections the spike findings require.

#901, "Run each solve in its own process, with a memory limit", merged after the spike,
and the owner settled the changes it requires on 20 October 2026. The notes below carry
those changes too.

**The runtime image** (the design's "Decisions settled for the runtime image" and its
decisions 39 to 42, settled on 29 and 30 October 2026) replaces these notes where they
describe the runtime. These notes do not carry those changes except where marked:

- On a laptop the runtime is a container of a pinned image, through `docker` or `podman`,
  so a laptop needs a container runtime to solve a Sienna network (decision 39). In the
  `-sienna` image it is a subprocess of the solve process (decision 40). There are two
  launch paths, not one launcher.
- A laptop container belongs to the container daemon, not to the solve process's group or
  job. `LocalProcessSolver` ends it through `DetachedRuntimeSolver`, and its memory limit is
  `sienna.runtime_memory_limit_bytes`, not the solve process's inherited limit
  (decision 41). On a laptop, this replaces "The runtime protocol", "Solve flow", decision
  18, the `tz_ps_solver_sienna` package bullet and sub-issue 10 below where they say that
  the runtime starts in the solve process's group or job or inherits its memory limit. In
  the `-sienna` image the runtime still inherits that limit, which must be at least 3 GiB
  (decision 40), so those notes and the risks "Two processes for a Sienna solve" and "The
  inherited memory limit" still hold there.
- There is no sysimage and no Julia build stage: the image copies the runtime image's files
  (decisions 40 and 42). This replaces sub-issues 8 and 9 below where they name the Julia
  build stages, the sysimage or the process-group launcher.

## What exists

A framework is three packages found by entry point (checked:
`Framework` in `backend/libs/tz_ps_models/src/tz_ps_models/framework.py`,
`backend/libs/tz_ps_ports/src/tz_ps_ports/solver.py`,
`backend/src/tz_ps_composer/dependencies.py`,
`backend/libs/tz_ps_runner/src/tz_ps_runner/registry.py`):

| Role | Entry point group | Contract | Imports the framework's runtime? |
| --- | --- | --- | --- |
| Framework | `tz_ps_composer.frameworks` | `Framework` protocol: `name`, `build_component`, `component_types`, `version`, `solve_options`, `list_network_problems`, `import_network`, `list_parameter_types` | No. PyPSA and Calliope framework packages import no runtime; Calliope's is forbidden by an import contract |
| Reader | `tz_ps_composer.file_loaders` | `FileLoader = Callable[[Path \| str], Any]`, raising `NetworkLoadError(LoadFailureReason, …)` | Only where the file needs it |
| Solver | `tz_ps_runner.solvers` | `Solver` protocol: `framework`, `is_provisioned()`, `solve(SolveRequest) -> NetworkHandover`; optional `SolveOptionsBuilder` | Lazily, inside `solve` |

The handover is a JSON topology document plus parquet series in the object store
(`tz_ps_ports/network_handover.py`). `tz_ps_solver_support` reads and writes it, and
`tz_ps_reader_support` opens NetCDF. `SolveLimits` is `memory_limit_bytes` and
`spill_directory` (`tz_ps_ports/solver.py:17`); the PyPSA solver gives them to DuckDB
and to its scratch files. Each solve runs in a solve process of its own, which
`LocalProcessSolver` (`tz_ps_runner/local_process_solver.py`) starts with `multiprocessing`
and `spawn`, under `compute.solve_memory_limit_bytes`, and the solve's own directory is
its spill directory. There is no container or sidecar in the solve path. A run can be
cancelled (#902): `POST /runs/{id}/cancel` and `SolveRun.cancel()` call `Runner.cancel`,
which records the cancel with `RunStore.mark_cancelled` and then calls
`Executor.cancel_solve`. `SolveRequest` (`tz_ps_ports/solver.py`) carries `solve_id`,
`params`, the two handovers, `log`, `log_context` and `cancellation`, a
`SolveCancellation` that a solver can ask. `LocalProcessSolver` asks it every
`durable.cancel_poll_seconds` and kills the solve process at once, but not the processes
that the solve process started. The durable runner is DBOS inside the Composer process,
so stopping the server and stopping the worker are one event today. `MetadataValue` is
`bool | int | float | str` (`tz_ps_models/values.py:14`), so a version has nowhere to
keep structured data or bytes. No framework writes a network file (checked:
`backend/src/tz_ps_composer/network.py` has `import_network` and `load_network_file`
only). `FailureReason`
(`FailureReason` in `tz_ps_models/job.py`) already has `INVALID`: "the network cannot be solved as it
stands"; `JobStatus` and the HTTP run status already have `CANCELLED`. Composer deploys
to Cloud Run (`docs/specs/2026-09-28-install-and-deploy-design.md`), which gives a
container no Docker socket.

The Calliope epic (`docs/specs/2026-10-01-calliope-framework-design.md`) is the worked
example. Its decision 19 says: "Overturn if a third framework arrives; then the generator
plumbing and the multi-port class behaviour are worth a shared design." Each new
framework costs about eight shared-file edits: a layer in the import-linter contracts,
`root_packages`, coverage, `mypy_path`, a uv source, the framework-blind contracts that
list every framework, the release manifest and `scripts/serve.sh`.

## Sienna's data format

Checked against the Sienna-Platform repositories on 20 October 2026:

- **SiennaSchemas** holds OpenAPI specs in six groups: infrastructure core, core (units,
  curves, costs, buses), operations (topology, branches, injections, services, market),
  investments, dynamics and time series (six association kinds). The 0.2.0 release lists
  383 schemas in 187 files, 48 of them component types of a `SystemDocument`. Units are
  `x-unit` annotations in the per-type files; `Core/units.json` is the vocabulary. A
  release publishes `schemas-v0.2.0.tar.gz`, which holds six `openapi-*.json` index files,
  the per-type files and strict validation bundles; there is no
  `dist/openapi-*-bundled.json`. Pre-1.0: "pin an exact tag, never a branch".
- **power-openapi-models** (PyPI, BSD-3-Clause) is pydantic v2 generated from a pinned
  SiennaSchemas release. It exposes `__version__` and `__schema_version__`.
  `SystemDocument` holds `components` keyed by type name, `supplemental_attributes`, six
  association tables, `ext` (unclaimed source data keyed by component id),
  `time_series_associations` (metadata rows only) and `time_series_storage_file`, the
  "basename of the HDF5 sidecar holding time series values, or null when the system has
  no time series". `read_document` accepts the current schema version or an older one on
  the same compatibility line and raises `SchemaVersionError` otherwise;
  `write_document(schema_version="source")` writes at the version read and fails rather
  than dropping data. Components reference each other by integer `id`. Many attributes
  have a sibling `*_units` attribute: `NATURAL_UNITS` or `COMPONENT_BASE` (per-unit of
  the component's own `base_power`).
- **PowerSystems.jl** (BSD-3-Clause) imports and exports this format through converters
  generated from the same schemas (PR #1793). PowerSystemCaseBuilder.jl moved its cases to
  the 0.2 schema (PR #238), so `c_sys5` is available as a `SystemDocument`.
  PowerSystems.jl forbids two components of one type with the same name. Both PRs merged
  into the unreleased `psy6` branch, which needs InfrastructureSystems.jl `IS4`; on that
  line the dispatch formulations are in PowerOperationsModels.jl, on
  InfrastructureOptimizationModels.jl, and neither is registered. The runtime pins all
  four by git tree hash.
- **The HDF5 file** is an InfraStore store, data format 0.19.0: `SingleTimeSeries` packed
  into `sts_…` datasets with SHA-256 hash companions, forecasts as `arr_<sha256>`
  datasets, and association rows that find their values by content hash. Forecast
  datasets copy byte for byte beside rewritten series. The design's spike findings give
  the layout and the evidence.

## Packages

```mermaid
flowchart TB
  subgraph above["composer, http, runner (unchanged)"]
    C[tz_ps_composer]
    RN[tz_ps_runner]
  end
  subgraph plugins
    RSN[tz_ps_reader_sienna<br/>document + HDF5 -> ReadSystem]
    WSN[tz_ps_writer_sienna<br/>NetworkModel -> document + HDF5]
    SSN[tz_ps_solver_sienna<br/>handover -> run directory -> handover]
  end
  subgraph frameworks
    FSN[tz_ps_sienna<br/>registry, 13 types, rules, carried data,<br/>import_network, build_document]
    SS[tz_ps_solver_support]
    RS[tz_ps_reader_support]
  end
  subgraph runtime["backend/runtimes/sienna, a separate process"]
    RT[Sienna solver runtime<br/>Julia project: PowerSystems.jl,<br/>PowerOperationsModels.jl, HiGHS.jl]
  end
  C -. tz_ps_composer.frameworks .-> FSN
  C -. tz_ps_composer.file_loaders .-> RSN
  C -. tz_ps_composer.file_writers .-> WSN
  RN -. tz_ps_runner.solvers .-> SSN
  SSN --> FSN
  SSN --> SS
  SSN -- run directory, exit status --> RT
  RSN --> FSN
  RSN --> RS
  WSN --> FSN
```

- **`tz_ps_sienna`** owns the registry artefact (thirteen component types, and the
  reference attributes of every other type), the rules, the solve preflight checks, carried
  data (as two attachments, `sienna/carried.json` and `sienna/carried.h5`), and both
  mappings:
  `import_network(ReadSystem) -> NetworkModel` and
  `build_document(NetworkModel, series, *, include_carried: bool) -> (SystemDocument, series tables)`.
  The writer calls it with carried data; the solver without. It depends on
  `power-openapi-models` at an exact pin. That is a data library, not the solver
  runtime, so the "framework package imports no runtime" rule holds; an import contract
  forbids `h5py`, `juliacall` and any process-launching code in it.
- **`tz_ps_reader_sienna`** reads the document with `power-openapi-models` and the HDF5
  file with `h5py`, into a `ReadSystem` that `tz_ps_sienna` defines. The datasets of
  carried series (forecasts, and series on carried components) are read as opaque bytes
  into carried data.
- **`tz_ps_writer_sienna`** is the first file writer. It calls `build_document` and
  writes the document and the HDF5 file with `h5py`, in InfraStore's layout:
  `SingleTimeSeries` datasets from Composer's series, carried series' datasets copied from
  carried data, and each `DeterministicSingleTimeSeries` row pointed at its series' new
  array. It sits on a new entry point group,
  `tz_ps_composer.file_writers`, with a `FileWriter` port beside `FileLoader` and a
  `Network.write_network_file(path)` method.
- **`tz_ps_solver_sienna`** refuses a run with a solve preflight problem, reads the
  handover, calls `build_document` without carried data, writes a run directory, starts
  the runtime inside the solve process's process group or job object, streams its log
  and reads its phase markers, enforces the allowances, maps its exit to `SolveError`
  reasons and writes the output handover. A cancel and a stop end the runtime through the
  solve process.
- **Shared changes outside the Sienna packages:** attachments in the warehouse
  (decision 23), `LocalProcessSolver` ending a cancelled or stopped solve process and
  every process it started (decision 24), the `FileWriter` port (decision 12) and the
  solve preflight concept (decision 25). Each is framework-neutral and lands in its own
  rung.
- **The Sienna solver runtime** at `backend/runtimes/sienna/` is a Julia project. It
  reads a run directory, builds a `System`, runs the formulation in decision 14 with
  HiGHS, and writes results as parquet plus `result.json`. Its interface is files and an
  exit status. Nothing in Composer imports it.

## Decisions

### 1. Where the solver runtime runs - **Reversed**

**Reversed for the runtime image:** the runtime is an OCI image that Composer runs as a
container on a laptop, and as a subprocess of the solve process in the `-sienna` image.
The design's "Decisions settled for the runtime image" and its decisions 39 to 42 hold the
decision. The text below is the decision as it was.

A `julia` subprocess, everywhere. On a laptop, `tz-ps-composer provision sienna`
installs Julia with `juliaup` into `~/tz-ps-composer/runtimes/sienna/`, instantiates the
project and builds a PackageCompiler sysimage. A `julia` already on PATH with the
project instantiated also counts as provisioned. A run never provisions. In the image
the runtime is baked in (decision 17).

Rejected: juliacall in-process (a Julia crash takes the worker down; links the runtime
into the Python process); an OCI launcher that runs `docker run` (nothing to run it on
Cloud Run; a container runtime on every laptop); a Cloud Run sidecar or remote service
(two deployment shapes to keep working; deferred until managed compute needs it, and
the run-directory protocol lets it be added without touching the solver's mapping).

### 2. The licence boundary - **Decided, pending counsel**

Checked on 20 October 2026: Composer is Apache-2.0; PowerSystems.jl,
PowerOperationsModels.jl, InfrastructureOptimizationModels.jl and power-openapi-models are
BSD-3-Clause; JuMP.jl, which the runtime also needs, is MPL-2.0; GenX.jl is GPL-2.0, which
the FSF holds incompatible with Apache-2.0. Sienna raises no problem; the point of
deciding now is that GenX follows and reuses the shape.

The boundary: a solver runtime is a separate program, started as a subprocess, talking
to Composer only through files and an exit status. Composer never imports or links
runtime code, and the import-linter contracts enforce that on the Python side. A runtime
whose licence allows it may live in this repository (`backend/runtimes/<framework>/`);
a runtime whose licence is incompatible with Apache-2.0 lives in its own repository
under its own licence and reaches the image as a built artefact. The GPL permits
distributing separate programs together ("aggregation"); whether a baked-in GPL runtime
is aggregation is the question for counsel, to be answered before GenX starts and
recorded under Decisions in root `CLAUDE.md`. The Sienna runtime raises no GPL question:
@jed72 reviews its licence boundary before rung 8 (decision 13).

### 3. Component types - **Decided**

Thirteen, fixed for this release, named as Sienna names them: `ACBus`, `Arc`, `Line`,
`TwoWindingTransformer`, `TransformerCircuit`, `Area`, `LoadZone`, `PowerLoad`,
`ThermalStandard`, `RenewableDispatch`, `RenewableNonDispatch`, `HydroDispatch`,
`EnergyReservoirStorage`. Schema 0.2.0 has no `Transformer2W`: a
`TwoWindingTransformer` references a `TransformerCircuit`, which holds the arc, the
impedance and the rating. Everything else is carried data. RTS-GMLC therefore does not solve in this release
(decision 16). Rejected: Composer-level roles (`Bus`, `Generator`, …) with the Sienna
type as an attribute, because it is a hand-maintained mapping and the benchmark joins on
name, not type; growing the list for RTS-GMLC, because reserves and reservoir hydro are
new formulations, not new types.

### 4. Carried data - **Decided**

Every part of the document the import does not model is kept opaque as two attachments
of the network (decision 23), `sienna/carried.json` (components of other types,
supplemental attributes, association tables, `ext`, the document's `name`,
`description` and `frequency`, and the association rows of every carried series) and
`sienna/carried.h5` (the datasets of every carried series, as bytes: forecasts of any
kind, and `SingleTimeSeries` attached to carried components), and merged back on write
unchanged. A `DeterministicSingleTimeSeries` row is a view of a modelled
`SingleTimeSeries` and shares its array, so its array is not carried: on write, the row is
pointed at the series' new array. A carried series takes no part in the common-axis check. The three source
properties are not metadata, because an edit clears metadata
(`tz_ps_models/network.py`); a network created in Composer writes its own name and
no frequency. The import log names each carried component type with its count, each
carried association table and the number of carried forecasts; carried data is not an
import warning, because nothing is lost. `network.list_carried()` lists each carried
item with its type, Sienna id and the components it references; removing or editing a
carried item is deferred. Rejected: a visible `SiennaCarried` component type (revisit
when a user asks to see it); dropping with warnings (makes the written file lossy);
dropping forecasts or carried components' series (the same); metadata as the store
(decision 23); a `System` component type for the source properties, as Calliope's
`Global` holds settings (revisit when a user wants to edit them).

### 5. Component identity and Sienna ids - **Decided**

Composer identifies a component by name within its type. The Sienna `id` is kept as a
read-only input attribute: an edit that sets, changes or clears it is refused by name,
and `validate()` reports two components, modelled or carried, sharing an id. References
resolve by name inside Composer. A component created in
Composer gets its id when it is added: one above the highest id the network has ever
given, over modelled and carried components together and across every version, including
after a restore. An id is never given twice in a network's history. A write copies the
ids it finds, so every write of one version gives the same ids, carried data's id
references stay valid and a round trip returns the original ids. A
document with two components of one type and one name is refused at import with
`duplicate-component-name`, which PowerSystems.jl would refuse too.

### 6. Units - **Decided**

Values and their `*_units` attribute are stored as the document gives them and never
converted. Composer cannot tell from the numbers which convention a value is in, so it
does not try: `validate()` checks the rules the schema states, which are that
`base_power` is present and positive when any attribute is `COMPONENT_BASE`, that
`active_power` lies within `active_power_limits`, that each limits pair has
`min <= max`, that `rating` is positive, and that `rating_b` and `rating_c` are not
negative. A comparison across conventions is made in
MW: a `COMPONENT_BASE` value is multiplied by the component's `base_power` for the
comparison only, and a `NATURAL_UNITS` value is taken as is; the base-power rule fires
first, so the comparison never lacks a base. Stored values never change. The runtime
receives the document as written. Rejected: normalising to natural units at import, which changes the user's
document on round trip; a "per-unit range" rule, which has no attribute-independent
definition.

### 7. Time axis - **Decided**

The network's time axis is regular, with an explicit resolution. At import it is the
common axis of the modelled components' `SingleTimeSeries`, whose own `resolution`
Sienna requires; series that disagree on resolution or range refuse import with
`mixed-time-axes`. The resolution is a framework-neutral network field (decision 36). A
network built in Composer declares its axis with a resolution, and an irregular axis is
a solve preflight problem naming the first irregular gap and refuses to write with
`irregular-time-axis`, because Sienna requires a resolution; nothing is resampled. A
calendar resolution, such as `P1M`, is refused at import with `unsupported-resolution`. The
duration of every snapshot, `dt`, is the resolution, so a single-snapshot network has a
defined `dt` and solves. Forecast kinds (`Deterministic` and
the others) are carried data, not series: they take no part in a solve and are written
back unchanged. A network with no series has no time axis; it imports, saves and writes,
and its run is refused as a solve preflight problem (decision 25). Rejected: resampling
or trimming at import, which the Calliope epic also refused; a `validate()` rule for the
missing axis, which would stop a static document from being written.

### 8. Framework version - **Decided**

`Framework.version` is the Sienna schema version the registry was generated from. The
runtime writes the version and git tree hash of PowerSystems.jl, PowerOperationsModels.jl,
InfrastructureOptimizationModels.jl and HiGHS to the solver log and to the solved
version's metadata, which is where a benchmark reader looks for what
solved it.

### 9. Schema version compatibility - **Decided**

Follow `power-openapi-models`: accept what `read_document` accepts, refuse otherwise
with reason `unsupported-schema-version` and the `SchemaVersionError` as the detail.
Pin the exact `power-openapi-models` version in every place it appears, as
`calliope==0.7.0` is.

### 10. Solve options and slacks - **Decided**

`time_limit` (seconds, HiGHS's own limit), `use_slacks` (bool, default false), `solver`
allowed only `"highs"`, `solver_options` as an allow-list of HiGHS keys with
file-writing keys refused. Anything else is refused by name. With `use_slacks` true,
both balance slacks are added at the reference bus of each connected network, as
PowerOperationsModels.jl does under `PTDFNetworkModel`, and each reference `ACBus` reads
back `unserved_power` and `excess_power` output series; no other bus has them. Without
it, a shortfall or an oversupply (thermal minimums plus fixed renewables above demand)
fails as `infeasible`, with HiGHS's status and message as the detail and no attempt to
name the snapshots. Rejected: curtailing fixed renewables implicitly, which hides a
modelling problem. `horizon` and `resolution` are not options: the time axis is the
horizon and carries its own resolution.

### 11. Registry generation - **Decided**

`ci_scripts/generate_sienna_registry.py` reads the SiennaSchemas release asset
`schemas-v0.2.0.tar.gz`, vendored with its SHA-256, at the tag that
`power-openapi-models` names, and resolves its six index files to the per-type schema
files, into `registry/sienna.gen.json`: full descriptions for the thirteen, and the reference
attributes and group (operations, dynamics, investments, …) of every other type, so
carried data can be checked (decision 15) and classified (decision 16).
`make sienna-registry-check` fails on drift and when the artefact's schema version
differs from the installed package's `__schema_version__`; a narrowing check refuses a
bump that narrows an attribute. Rejected: introspecting the pydantic models, which drop
`x-unit` and descriptions.

### 12. Writing and the release wheel - **Decided**

Writing is a Python API only (`Network.write_network_file(path)`), through a new
`tz_ps_composer.file_writers` entry point and `FileWriter` port, in the package
`tz_ps_writer_sienna`. The four Sienna packages are left out of the wheel through
`_NOT_RELEASED`, as Calliope's are; `make serve SIENNA=1` adds them locally.

### 13. Licence reviewer - **Decided**

@jed72 reviews the licence boundary, including JuMP.jl's MPL-2.0 licence, before rung 8,
and is also the user-validation owner. The GPL aggregation question goes to counsel before
GenX starts.

### 14. The dispatch formulation - **Decided, formulation names confirmed in the spike**

All in PowerOperationsModels.jl: network `PTDFNetworkModel`; `Line` and
`TwoWindingTransformer` as `StaticBranch`; `ThermalStandard` as `ThermalBasicDispatch`;
`RenewableDispatch` as `RenewableFullDispatch`; `RenewableNonDispatch` as `FixedOutput`;
`PowerLoad` as `StaticPowerLoad`; `HydroDispatch` as `HydroDispatchRunOfRiver`;
`EnergyReservoirStorage` as `StorageDispatchWithReserves` with its five attributes false,
which gives initial energy, efficiency, power and energy limits from the component's
attributes and a free end state; the balance slacks at `BALANCE_SLACK_COST` when
`use_slacks` is set. Costs come from each component's `operation_cost`, linear or
piecewise. Outputs are output attributes with fixed natural units (decision 26).
Rejected: `CopperPlateNetworkModel` for a first rung, because F5 reads branch flows and a
copper plate has none.

### 15. Carried data references - **Decided**

`validate()` knows the reference attributes of every Sienna type from the registry, and
reports a carried component or association that references a component which no longer
exists. The save is refused until the modeller restores the component, as for a line
whose bus is deleted; `list_carried()` shows which carried item blocks the delete, and
removing a carried item is deferred. Rejected: ignoring carried data in
`validate()` and refusing only at write (the modeller learns too late); dropping the
dangling item at write with a warning (lossy).

### 16. What the runtime receives and when a run is refused - **Decided**

The runtime receives only the thirteen modelled types, so what is solved is exactly what
Composer shows and the benchmark compares like with like. The solver refuses a run with
`FailureReason.INVALID` before anything starts when carried data holds a component of
any injection, branch or service type, naming each type. Carried dynamics, investments,
forecasts, supplemental attributes and `ext` do not refuse a run. Rejected: passing the
full merged document and letting the Sienna formulations model what they can (the solved
problem is invisible to the user); refusing any carried component (makes most real
documents unsolvable for no reason).

### 17. The image - **Decided**

A second image, `tz-ps-composer:<version>-sienna`, built from a checkout with
`--extra sienna` and two Julia build stages (instantiate the project; build the
sysimage), whose final stage copies the depot and sysimage. The main image is unchanged
while the Sienna packages are outside the wheel. Rejected: putting the packages in the
wheel and the runtime in the one image (reverses Calliope's decision 8 and adds about
2 GB to every deployment, the spike's estimate); no image support (leaves Cloud Run previews unable to
show Sienna).

**Changed for the runtime image:** the `-sienna` image copies the Julia install and the
depot from the runtime image and has no sysimage (the design's decisions 40 and 42).

### 18. Limits, phases and time - **Decided**

The launcher passes `SolveLimits.memory_limit_bytes` to Julia as `--heap-size-hint` and
keeps the run directory under `spill_directory`; with `limits=None` it passes neither.
In a solve process `SolveLimits.memory_limit_bytes` is `compute.memory_limit_bytes`, at
most 1 GiB by default, and the spill directory is the solve's own directory. The launcher starts the
runtime in the process group that the solve process leads on POSIX, and in the solve
process's job object on Windows, and the solve process ends that group or job (decision
24). The runtime inherits the solve process's memory limit, so a Sienna solve holds two
processes, each under `compute.solve_memory_limit_bytes`. The runtime prints a phase marker,
`::phase <name>`, on stdout at each of `started`, `built`, `solving`, `writing` and
`done`, and the launcher holds one allowance per stretch:

| Stretch | Allowance | On overrun |
| --- | --- | --- |
| Start to `solving` | start-up allowance (config, default 300 s) | `solver_error`: did not reach "solving" within N s |
| `solving` to `writing` | `time_limit` plus grace (`compute.solve_grace_seconds`, default 30 s); with `time_limit` omitted, HiGHS has no limit and the launcher applies the configured maximum solve wall-clock, default none | kill, then `timed_out` |
| `writing` to exit | writing allowance (config, default 60 s) | `solver_error`: did not finish "writing" within N s |

`timed_out` therefore means the solving stretch exceeded its limit, whether HiGHS ended
the solve itself (exit status 3) or the launcher killed it. The cold-start bound is the
design's decision 42, which replaced the sysimage bound of 30 s to `solving` that the owner
approved at the rung 1 review: 300 s from launch to `solving`, the start-up allowance, and
360 s from launch to exit, which leaves 60 s for the first solve's compilation and the
writing. Without a
sysimage, c_sys5 reaches `solving` 145 s after launch on a cold file cache and exits after
170 s, on a Mac. The nightly
`Sienna runtime` workflow checks the bound in the `-sienna` image on a GitHub-hosted Linux
runner. Cancellation is decision 24.

### 19. Parity tolerances - **Decided**

Objective within 1e-6 relative. Each output value within the larger of 1e-6 relative
and 1e-6 MW absolute. Outputs in natural units; a flow is positive from the arc's `from`
bus to its `to` bus. The direct reference solve is pinned to the same
PowerOperationsModels.jl, HiGHS and HiGHS options as the runtime, and lives in the
runtime's own test suite. `c_sys5` must have a unique optimum; the spike found that it
has one, so no perturbed copy is needed. A fixture with a
non-unique optimum is compared on objective and constraint satisfaction only.

### 20. Reference systems - **Decided**

`c_sys5` is the CI fixture and the tutorial. RTS-GMLC is the nightly round-trip fixture
for carried data and does not solve in this release.

### 21. Validation of the two-user gate - **Decided**

Owned by product (owner named in the epic). First touchpoint after rung 7 with the
users' own documents, so a document that does not round-trip changes scope before the
runtime is built; second touchpoint after rung 9 for the solve.

### 22. Infeasibility detail - **Decided**

The detail of an `infeasible` failure is HiGHS's status and message. Snapshots with
unmet demand are available only by running with `use_slacks`.

### 23. Attachments - **Decided**

A new warehouse concept: an **attachment** is a named byte blob that belongs to one
version of a network and is saved, loaded, copied and versioned with it.
`NetworkModel.attachments: Mapping[str, bytes]`; the git warehouse stores each as a file
beside the version's document, the JSON warehouse as a sibling file; the handover does
not carry attachments, so a solver never sees them. A version the warehouse publishes
from a solve, whatever its status (solved, infeasible or failed), carries the
attachments of the exact version the run was submitted from, unchanged; a solve never
adds, changes or removes an attachment. `build_solved_document` builds from the parent
already (`build_solved_document` in `_solved_document.py`); the attachment copy sits beside it. A per-network
cap on total
attachment size is config (`storage.attachment_cap_bytes`, default 256 MB, 256,000,000
bytes), and an import over it is refused with `carried-data-too-large`. Sienna uses two
attachments (decision 4).
Rejected: a JSON string in metadata for the structured part and base64 strings for the
HDF5 bytes (megabytes of text in a git-tracked JSON document, and
`validate_storable_text` applies); the object store (solve scratch, not versioned).

### 24. Cancellation and shutdown - **Decided**

The run cancel of #902 is the contract. `POST /runs/{id}/cancel` and `SolveRun.cancel()`
call `Runner.cancel`, which records the cancel with `RunStore.mark_cancelled` and then
calls `Executor.cancel_solve`. The job ends with `JobStatus.CANCELLED` and no failure
reason, and the HTTP run status is `cancelled`. `SolveRequest.cancellation` answers
whether the run is cancelled. `LocalProcessSolver` asks it every
`durable.cancel_poll_seconds` while it waits for the solve process's response and, when
it answers true, sends SIGTERM to the solve process's group, SIGKILL after
`compute.solve_grace_seconds`, removes the solve's directory, which holds the run
directory, and raises `SolveCancelledError`. On Windows the API process holds each solve
process in a job object and terminates the job. This holds for every framework, so a
cancel also ends a running PyPSA or Calliope solve. When the API process ends, the solve
process ends its whole group, not only itself. A solve over its memory ceiling is killed
with SIGKILL at once, with no grace period.

A stop is not a cancel. Stopping the runner stops DBOS first, then ends every running
solve process, so no outcome is recorded and DBOS solves the run again when the service
starts. The Sienna solver signals nothing and keeps no registry, `atexit` hook or process
records (decision 33). Rejected: no cancellation this release (a Julia process keeps a
Cloud Run instance busy after the user gave up); the Sienna solver ending its own runtime,
which a cancel in the API process cannot reach once the solver runs in a solve process.

**Changed for #902:** the owner decided on 2026-11-04 that #902's cancel is the contract.
`SolveRequest` gains no `cancelled` event, `FailureReason` gains no `CANCELLED` member,
and no solver raises `SolveError(CANCELLED)`.

### 25. Solve preflight problems - **Decided**

Two kinds of problem. A **validation problem** is one `validate()` reports and that
blocks a save and a write: dangling references including from carried data, unordered
limits, a value outside its limits, a per-unit value without a base power. A **solve
preflight problem** blocks only a run, refused with `FailureReason.INVALID` before
anything starts: no time axis, a time axis without a resolution, an irregular time axis,
and carried data of an injection, branch or service type. A static document therefore
imports, saves and writes; an irregular axis also refuses to write (decision 7). The framework declares its
preflight checks through a new `Framework.list_solve_problems(network)`, beside
`list_network_problems`, and the runner calls it before it submits.

### 26. Output attributes - **Decided**

Outputs have their own names and fixed natural units, declared in the registry as
output attributes: `active_power_dispatch` (MW), `flow` (MW, positive from the arc's
`from` bus to its `to` bus), `unserved_power` and `excess_power` (MW), `charge_power`
and `discharge_power` (MW), `energy_stored` (MWh). Inputs keep their `*_units` attributes
and a solve never changes them. Writing a version writes inputs only; outputs and
metadata are not written, because the Sienna document has no result fields. Rejected:
writing the dispatch into the `active_power` input (changes the user's operating point).

### 27. Storage acceptance - **Decided**

The balance the runtime must satisfy and the fixture checks, per snapshot `t`:

```text
E_t = E_(t-1) + (eta_in * P_charge,t - P_discharge,t / eta_out) * dt
```

with `E_0` the component's initial energy, `eta_in` and `eta_out` the component's
`efficiency.in` and `efficiency.out` (Sienna holds them separately; the fixture sets both
to 0.95), and `dt` the time axis's resolution in hours (decision 7). Three fixtures:
hourly and 30-minute snapshots, each two buses, six snapshots, one
`EnergyReservoirStorage` with 10 MWh initial energy; and a single-snapshot case. Energy
outputs are compared within the larger of 1e-6 relative and 1e-6 MWh absolute; power
outputs within the MW tolerance of decision 19. The fixture also checks the power and
energy limits. The free-end-state check is exact by construction, with slacks off: two
hourly snapshots; the battery enters the last one holding `E = 10 MWh` because in the
first snapshot generation capacity equals demand, so it can neither charge nor need to
discharge; in the last snapshot demand exceeds all other generation by exactly the
deliverable energy, `E * eta_out / dt = 9.5 MW`, and the discharge limit is at least
that. Simultaneous charging is impossible because nothing is left to charge from. The
only feasible dispatch discharges 9.5 MW and leaves the battery empty, so the run must
succeed with `energy_stored` zero and no unserved power. The
duration check for cost (F4: the constant-load outline at hourly and half-hourly
resolution serving the same energy at the same objective) is the storage check's
counterpart for the objective.

### 28. Source properties - **Decided**

The document's `name`, `description` and `frequency` are carried data in
`sienna/carried.json`, round-trip only and not editable, because metadata is cleared by
every edit. They are preserved source data, not solver inputs: none of the three changes
an economic dispatch (frequency is read by dynamics and power flow, not by the
decision 14 formulation), and the schema has no other system-level field, forbidding
document-level `base_power` and `unit_system`. The boundary is: anything a solve reads
must be a component attribute or a solve option, which the handover carries;
`build_document(include_carried=False)` writes the network's name and a null
`frequency`, which the schema allows. The first problem type that reads a system
setting turns the three into an editable `System` component carried in the handover
(decision 32). Rejected for now: that `System` component, as Calliope's `Global` holds
settings.

### 29. Attachment inheritance on publish - **Decided**

Stated in decision 23: a version published from a solve carries the attachments of the
version the run was submitted from, unchanged, whatever the solve's status. Rejected:
carrying attachments through the handover, which is a solver's view of a network.

### 30. Series on carried components - **Decided**

A `SingleTimeSeries` attached to a carried component is carried with it: its
association row in `sienna/carried.json`, its dataset in `sienna/carried.h5`. It takes
no part in the common-axis check and the writer copies it unchanged.

### 31. Sienna id edits - **Decided**

Stated in decision 5: imported ids are read-only, duplicates are a validation problem,
and fresh ids are allocated above the maximum over modelled and carried components.

### 32. Solver-required system settings - **Decided**

None in this release (decision 28). A fixture solved from a 50 Hz and a 60 Hz document
gives the same results, and the 50 Hz write still states 50 Hz. Rejected: adding the
`System` component now, which widens the fixed type list for a value nothing reads.

### 33. Orphan recovery - **Decided**

There are no process records. In a solve process the spill directory is the solve's own
directory, which `discard_left_solve_directories` deletes at start-up before any solver is
created, so a sweep could not read a record there. The solve process ends its process
group when the API process ends (decision 24), so a runtime outlives Composer only when
the API process and the solve process are both killed at once. That case is an accepted
risk, recorded as a follow-up issue.

### 34. Comparing values across conventions - **Decided**

Stated in decision 6: comparisons are made in MW by multiplying a `COMPONENT_BASE`
value by its component's `base_power` for the comparison only; the base-power rule
fires first; stored values never change.

### 35. Regular time axis - **Decided**

Stated in decision 7: the time axis is regular with an explicit resolution, `dt` is the
resolution, an irregular axis is a solve preflight problem and refuses to write, and a
single snapshot solves. Rejected: per-snapshot durations, which Composer does not model
and Sienna does not need.

### 36. Where the resolution lives - **Decided**

A framework-neutral field, `NetworkModel.resolution: str | None`, an ISO 8601 duration
such as `PT1H`. Python sets it with `network.set_time_axis(snapshots, resolution=...)`,
HTTP through the time-axis endpoint; the version document stores it and the handover
document carries it beside `timesteps`, so it survives saves, restarts and solves. The
Sienna import sets it from the series' `resolution`. PyPSA and Calliope ignore it. When
unset with two or more snapshots it is inferred from the first gap; unset with one
snapshot is a solve preflight problem. It lands in rung 3 with the other core changes.

The value is checked when it is set: it must be a positive fixed duration made of days,
hours, minutes and seconds (`P1D`, `PT1H`, `PT30M`, `PT15M`), which is what Sienna's
`resolution` can hold; zero, negative and calendar durations (months, years) are refused
at the setter with a 422 over HTTP and a `ValueError` in Python. Snapshots must be
ascending. An explicit resolution that disagrees with any gap in the axis, or a gap
that differs from another, is the irregular-axis solve preflight problem naming the
first offending gap, and refuses to write. Rejected: a Sienna-only component attribute
(the runner's regularity check could not see it); inferring always and forbidding
single-snapshot networks.

### 37. Series values and scaling - **Decided**

Composer stores exactly the numbers the HDF5 file holds as the series the modeller
edits. Every non-value field of the association row other than those the time axis
defines (the series name, `units`, `quantity_kind`, `unit_system` and the rest) is an input
attribute of the component in a family addressed by the series name,
`series_info[name=<series>].<field>`, matched by `PortFamily.pattern` as Calliope's
bracketed names are, so it travels in the handover. The network's time axis is
authoritative for a series' `resolution`, `initial_timestamp` and length: they are not
attributes, the import checks the rows agree with the axis (`mixed-time-axes`
otherwise), and the writer derives them from the axis, so changing the axis moves every
series with it and never shifts a value. The runtime uses each series as
PowerOperationsModels.jl does: the formulation multiplies it by a fixed component
attribute, such as `max_active_power` for a load or a renewable, so raising that capacity
raises the effective series and the stored numbers do not change, as PyPSA's `p_max_pu`
does. Schema 0.2.0 has no `scaling_factor_multiplier` field. The writer rebuilds the rows from those
attributes and the axis. A row's identity and ownership fields (the owner's type and
Sienna id, the series' own identifier) are not attributes either: the writer derives
them from the component the series belongs to at write time, so a renamed component or
one created in Composer gets rows that name it as it now is, never a
stale value. An imported series keeps its identifier: it is stored with the series,
is not editable, survives a rename of its component, and is reused on write, which is
what lets the round-trip scenarios require equal rows; only a series created in
Composer receives a fresh identifier, allocated on write. Rejected: multiplying out to MW at
import and dividing back on write (changes the modeller's numbers on round trip and
breaks the capacity link).

### 38. Excess generation - **Decided**

Stated in decision 10: `use_slacks` adds both balance slacks and `excess_power` is the
second slack's output; without slacks oversupply is infeasible. An oversupply fixture
joins the storage fixtures: thermal minimum output above demand in one snapshot, run
with and without slacks.

## Glossary additions

Added to `GLOSSARY.md` with this document:

- **Solver runtime**: The program a solver starts, outside Composer's process, to do a
  solve, for example the Julia project that solves a Sienna network. _Avoid_: Engine,
  sidecar.
- **Carried data**: The parts of a network file that Composer keeps but does not model,
  and writes back unchanged. _Avoid_: Pass-through, opaque components.
- **Write**: The process that turns a version of a network into a network file.
  _Avoid_: Export, dump.
- **Attachment**: A named byte blob that belongs to one version of a network and is
  saved and versioned with it. _Avoid_: Blob, sidecar, extra file.
- **Solve preflight problem**: A reason a network cannot be solved as it stands, reported
  when a run is submitted, for example a network with no time axis. It does not stop a
  save or a write, except that an irregular time axis also refuses a write. _Avoid_:
  Validation error, invalid network.
- *Network file* widens to "one or more files".

## The runtime protocol

The design's "The runtime protocol, as the spike found it" replaces this sketch, and its
"Changed for the runtime image" block gives the command in each launch path.

```text
run directory (under SolveLimits.spill_directory when there is one)
  system.json          the SystemDocument of the thirteen modelled types, without carried data
  <name>.h5            the HDF5 series file the document names (absent when no series)
  params.json          time_limit, use_slacks, solver_options
results
  result.json          status, objective, solve_time, package versions
  results.parquet      output attributes per component per snapshot, natural units
stdout
  ::phase started | built | solving | writing | done, one line each, in order; solver log otherwise
exit status
  0  optimal         3  HiGHS time limit
  2  infeasible      4  out of memory (OutOfMemoryError); stderr holds the error
  other  runtime error; stderr is the solver log's tail
process
  started in the process group that the solve process leads on POSIX, and in the solve
  process's job object on Windows, under the solve process's memory limit;
  --heap-size-hint from memory_limit_bytes; the solve process ends the group or the job on
  a cancel, a stop or the end of the API process: SIGTERM, then SIGKILL after
  compute.solve_grace_seconds (on Windows the job is terminated)
```

## Solve flow

```text
runner: Framework.list_solve_problems(network) -> refuse with INVALID (no time axis; carried injection, branch or service types)
input handover (JSON document + parquet series)
  -> tz_ps_solver_support: read the document, read wide frames
  -> tz_ps_sienna.build_document(network, series, include_carried=False) -> (SystemDocument, series tables)
  -> write the run directory
  -> julia launcher: start in the solve process's group or job, stream stdout to the solver log,
     read phase markers, enforce the allowances
     (LocalProcessSolver, in the API process, asks SolveRequest.cancellation)
  -> runtime: PowerSystems.from_file(system.json) -> transform_single_time_series!
     -> DecisionModel(PowerOperationsProblemTemplate, sys; optimizer, horizon) -> solve with HiGHS
  -> runtime writes result.json and results.parquet
  -> exit status
       0                 -> outputs placed on components; objective, solve time and versions to metadata
       2                 -> SolveError(INFEASIBLE, HiGHS status and message)
       3, or killed in solving  -> SolveError(TIMED_OUT)
       4                 -> SolveError(OUT_OF_MEMORY)
       phase overrun     -> SolveError(SOLVER_ERROR, "did not reach/finish <phase> within N s")
       cancelled         -> SolveCancelledError, raised by LocalProcessSolver, not the launcher;
                            the job is CANCELLED
       not provisioned   -> is_provisioned() false before the run; SOLVER_NOT_PROVISIONED
       killed by SIGKILL -> SolveError(SOLVER_ERROR), the detail names the out-of-memory killer
       other             -> SolveError(SOLVER_ERROR, exit status and last log lines)
  -> tz_ps_solver_support: write the output document and the solved frames
```

The warehouse gains attachments (decision 23); the runner gains the preflight call
(decision 25), and `LocalProcessSolver` ends a cancelled solve's processes (decision 24).
The results endpoint does not change. A retried attempt gets the same output handover and
rewrites it, as for PyPSA.

## Risks

- **Schema churn.** Pre-1.0 schemas change incompatibly. Mitigation: exact pins, the
  drift check, and `unsupported-schema-version` refusal at import rather than a partial
  read.
- **Cold start.** There is no sysimage, because a sysimage build does not fit a hosted
  runner (the design's decision 42). Without one, c_sys5 took 145 s to reach `solving` on
  a cold file cache and 66 s on a warm one, in a container on a Mac. Mitigation: the
  start-up allowance of 300 s, separate from `time_limit`, and a follow-up PrecompileTools
  workload that compiles the solve path into the package images.
- **Image size.** The spike estimated that the `-sienna` image adds about 2 GB, of which
  the sysimage was 1.14 GB. Without the sysimage (decision 42) it adds about 1 GB. Not
  checked: the size of a built Linux image.
- **Unreleased upstream.** The runtime pins Sienna development branches by tree hash.
  Upstream can change the format before a release; a document at a schema version the
  pinned `power-openapi-models` does not read is refused with `unsupported-schema-version`.
- **Two processes for a Sienna solve.** PyPSA solves in the solve process, while the
  Sienna runtime is a child of the solve process. The solve process owns the memory limit,
  the scratch directory and the ending of every process a solve starts; the launcher owns
  the runtime's phases and allowances. A Sienna solve holds two processes, each under the
  solve memory limit, so the sizing rule in `backend/README.md` counts two processes for
  it.
- **The inherited memory limit.** Julia, or OpenBLAS as Julia loads it, may fail to start
  under the solve process's memory limit, and every Sienna solve would then fail on that
  platform. Mitigation: rung 8 checks on macOS, Linux and Windows that the runtime starts
  and solves c_sys5 under the inherited default limit.
- **A runtime left after a double kill.** A runtime outlives Composer when the API process
  and the solve process are killed at once. Accepted risk, recorded as a follow-up issue
  (decision 33).
- **HDF5 layout.** The reader and writer must match InfraStore's layout, which
  PowerSystems.jl's importer reads, and forecast datasets must survive a byte copy. The
  spike settled both.
- **Formulation names.** The spike confirmed decision 14's formulations in
  PowerOperationsModels.jl.
- **Non-unique optimum.** If `c_sys5` had one, the series comparison would be
  meaningless. The spike found its optimum unique.
- **Shared changes.** Attachments, the ending of a solve's processes and solve preflight
  each touch the warehouse, ports or runner. Each lands in its own rung so a Sienna PR
  never carries a core change.

## Sub-issues (draft)

In build order. Each stops at a reviewable rung, as the Calliope epic did.

1. **Spike: the Sienna data format, the runtime protocol and the formulation.** Read
   `c_sys5` as a `SystemDocument`; document the HDF5 dataset layout and check that
   forecast datasets copy byte-for-byte; confirm the decision 14 formulations against
   the pinned Sienna packages; check `c_sys5` has a unique optimum; write the
   runtime protocol; measure the sysimage build time, image size and cold start and
   propose the bound; record decisions 1 and 2 under
   Decisions in root `CLAUDE.md`; name the licence reviewer and the user-validation
   owner. No Composer code.
2. **Attachments in the warehouse.** `NetworkModel.attachments`, both warehouse adapters,
   the size cap, `attachments.feature`. Framework-neutral; no Sienna code.
3. **Solve preflight and cancellation in the ports and runner.**
   `Framework.list_solve_problems`, the runner's `INVALID` refusal before submit,
   `NetworkModel.resolution` with its Python and HTTP setters and its place in the handover,
   `LocalProcessSolver` ending a cancelled solve process and every process it started on
   #902's `SolveCancelledError` (a process group on POSIX, a job object on Windows;
   SIGTERM, then SIGKILL after the grace period), ending every running solve process on
   stop with no outcome recorded, and forwarding the `ProvisioningGuide` role interface
   the worker reads for the not-provisioned detail; `compute.solve_grace_seconds`.
   Framework-neutral; a cancel ends a running solve of every framework.
4. **Generate the Sienna registry.** `generate_sienna_registry.py`,
   `registry/sienna.gen.json` with the thirteen types and their output attributes in full
   and every type's reference attributes and group, the drift and narrowing checks, CI
   job `sienna-registry-drift`.
5. **Register Sienna as a framework.** `tz_ps_sienna` with the thirteen types, references,
   units rules, Sienna ids, carried data as attachments, `list_carried()`, the
   carried-reference rule and the preflight checks; the shared-file edits; `GLOSSARY.md`
   entries; BDD `sienna_components.feature` and `sienna_validation.feature`.
6. **Import a Sienna document from a file.** `tz_ps_reader_sienna` including forecast
   datasets as carried bytes, duplicate-name and size-cap refusal, the HTTP import route
   accepting a second part for the series file, `sienna_file_import.feature`.
7. **Write a network file.** The `FileWriter` port and entry point,
   `Network.write_network_file`, `tz_ps_writer_sienna`, round-trip tests against
   PowerSystems.jl reading the output including the save-restart-write scenario,
   RTS-GMLC as the nightly round-trip fixture, `sienna_file_write.feature`. **First
   external-user touchpoint after this rung.**
8. **The solver runtime and the `-sienna` image.** `backend/runtimes/sienna/`: Julia
   project, the decision 14 formulation with the storage outputs, phase markers, results
   writer, exit statuses, the direct reference solve and the storage fixture in its test
   suite, the two Julia build stages and the `-sienna` image,
   `tz-ps-composer provision sienna`; the `tz_ps_composer.solve_runtimes` entry point; the
   runtime's exit 4 on `OutOfMemoryError`; a check on macOS, Linux and Windows that the
   runtime starts and solves c_sys5 under the solve memory limit it inherits from the solve
   process. Licence review recorded before this rung merges.
9. **Solve a Sienna network.** `tz_ps_solver_sienna` with the `julia` launcher, which
   starts the runtime in the solve process's group; `is_provisioned` and the provisioning
   remedy; log streaming and phase markers; allowances, built once for the API process and
   the solve process; error mapping, with exit 4 as `out_of_memory`; the per-unit fixture;
   `sienna_solve.feature`. A cancel and a stop come from the solve process (rung 3).
   **Second external-user touchpoint after this rung.**
10. **Notebook example and the benchmark frame.** `docs/examples/sienna/` with `c_sys5`,
    `c_sys5` solved in PyPSA and Sienna, the known-differences page, and the sizing rule in
    `backend/README.md` counting two processes for a Sienna solve.
