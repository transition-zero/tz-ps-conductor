# Can our data model hold OSeMOSYS data? The Atlantis test

## Background, for a reader new to the codebase

This project helps people build and run **power-system models**. A power-system
model describes an energy system - its power stations, fuels, demands and costs -
so it can be simulated or optimised.

Different research communities use different modelling tools, which we call
**frameworks**. Two matter here:

- **PyPSA** - the framework we support first, and the only one we had used so far.
- **OSeMOSYS** - a well-known teaching framework whose data is shaped very
  differently from PyPSA's.

We keep model data in our own **shared data model** (the code library
`tz_ps_models`). It is meant to be independent of any single framework. The
question this note answers is simple: is it really independent, or is it quietly
shaped around PyPSA? To find out, we tried to load an OSeMOSYS model into it and
watched what happened.

The OSeMOSYS model we used is **Atlantis** - a small, made-up country that
OSeMOSYS ships as its standard teaching example.

A few terms used below:

- **Network** - the top-level container for one model and all its data.
- **Component** - one named thing in the model, such as a power station or a fuel.
- **Parameter** - a piece of numerical data attached to a component, for example a
  cost that changes from year to year.
- **Timesteps** - the ordered list of time points the data runs over. For
  Atlantis these are the years 2014 to 2040.
- **Selectors** - fixed labels that say which version of a parameter you mean,
  for example the value for a particular fuel or season.

## What we did

We wrote a small, throwaway test that reads the Atlantis data file and tries to
build a Network from it. It is not a feature and adds nothing to the product; it
exists only to answer the questions below. You can run it yourself:

```
cd backend && uv run pytest tests/test_osemosys_atlantis.py -rx
```

Most of its tests assert the behaviour Atlantis needs and are expected to fail today
(pytest marks them `xfail`): each failure is the evidence that a change is required.
The `-rx` flag prints the plain-English reason for each one; add `--runxfail` to run
them as ordinary tests and see the concrete failing values. Two tests state plain
facts about the data and pass. The test is deliberately self-contained: it reads only
the data file and our shared data model, and needs nothing else installed.

## The Atlantis data, in numbers

The Atlantis file describes one region over 27 years, using 6 within-year "time
slices" (such as a summer day or a winter night), 23 technologies, 11 fuels, and a
few smaller lists. It has 52 data tables in all. When we loaded it:

| What we measured | Result |
| --- | --- |
| Data tables in the file | 52 |
| ...that were empty (a default value only) | 26 - exactly half |
| ...loaded as values that change over the years | 16 |
| ...loaded as a fixed number on a component | 4 |
| ...that belonged to nothing we could attach them to | 3 |
| ...that were look-up tables between time labels | 3 |
| Distinct series in the source | 211 |
| ...the model can represent (one per component-attribute) | 124 |
| ...unrepresentable, lost to collision | 87 |

## The verdict, in one line

The source holds 211 distinct series. The model can represent 124 of them - one per
component-attribute - and loses the other 87 to collision (two source series forced
into the same slot, so one overwrites the other). Loading Atlantis is possible only
with data loss. The seven gaps below are why.

## What we learned: seven gaps

**1. Data labelled by several things at once.** OSeMOSYS data is often labelled by
many things together - region, technology, fuel, and so on. Our model lets a
parameter change over one thing (time) and treats every other label as fixed.
That worked for Atlantis, but it turns one source table into many separate
entries - 211 in total from only 16 tables. Atlantis is the smallest published
OSeMOSYS model; a larger country with more regions would multiply this quickly.

**2. One time axis.** OSeMOSYS data can vary over the year and, separately, over
within-year time slices at the same time - a CapacityFactor value, for instance, is
given per time slice per year. Our model's timeline is a single flat axis; loading
Atlantis sets it to the 27 years and nothing else. A value that varies over both axes
therefore has nowhere to keep the time slice: only the year axis survives, and the six
per-time-slice values collapse onto a single series (see gap 1). Fixing the collapse
means carrying the time slice as its own coordinate alongside the year (as in gap 1);
recognising it as a genuine second, ordered time axis - so slices can be weighted or
ordered - is a later refinement on top of that.

**3. What counts as a component.** OSeMOSYS has no components in the PyPSA sense,
only named lists such as technologies and fuels. These map onto our components
without any trouble. The awkwardness is elsewhere: some OSeMOSYS data belongs to a
combination of things, and some belongs to nothing in particular - for instance
the length of each time slice. There is no natural place to attach that data, so
we left it out.

**4. Series length isn't checked anywhere yet.** The network model's own docstring
says a series should have one value per timestep, but it also says that check is
deferred to a future validation step at the network boundary - it does not exist
today. Attaching a 162-value series (six time slices times 27 years, the flattened
shape a two-axis value would need) to a network with 27 timesteps succeeds without
complaint - the mismatch is never caught, so a badly-shaped series can sit on a
component undetected.

**5. Value types.** A parameter is only an attribute and its float values - there is
no explicit value type to mark a value as a constant or a yes/no flag, so every value
becomes a float series or static metadata. Atlantis also has plain constants (a single
number that never changes, like a technology's CapacityToActivityUnit) and simple yes/no
flags (RETagTechnology). We had to force both to fit: a constant is stored as fixed
metadata directly on the component instead of a series, and a flag is stored as a series
of 0s and 1s.

**6. Missing values and defaults.** OSeMOSYS data is sparse: most values are left
out and filled in from a default when the model runs. Our store copes with the
gaps happily. What it has nowhere to record is the default itself. Half of
Atlantis's tables (26 of 52) contain nothing but a default - for example a
discount rate of 0.05 that applies everywhere - so they were dropped entirely, and
a component with no value for that attribute reads back as nothing, never the
OSeMOSYS default.

**7. Which values are allowed to change over time.** For PyPSA we learn this from a
list we generate automatically from PyPSA itself. OSeMOSYS has no such list, so our
model assumed nothing was allowed to vary and refused every OSeMOSYS value, until
we switched the check off. Today there is no way for a framework without that
generated list to declare what may change.

## Where the data had to be forced to fit

- Time slices, which are really a unit of time, had to be treated as fixed labels.
- Data naturally labelled by several things had to pick one "owner" and treat the
  rest as fixed labels.
- Data that belonged to nothing, and the look-up tables between time labels, were
  left out because there was nowhere to put them.
- Fixed numbers and constants were stored as data directly on a component, instead
  of a series; yes/no flags were stored as a series of 0s and 1s.
- The 26 default-only tables, and every default value, were dropped.
- The check for "which values may change" had to be switched off to load anything.

## Overall

The good news: nothing in the shared model is named after PyPSA, and Atlantis
loaded well enough to read back. The catch: the model's *shape* still assumes
PyPSA's world in three ways - one timeline, one changing label per value, and an
automatically generated list of what may vary. It also has no home for defaults,
and only one kind of value. None of this stopped us reading Atlantis, but each
needed a workaround, and each is tracked as a follow-up issue under #115.

## The data file

- Location: `backend/tests/data/osemosys/Atlantis_BAU.txt`.
- Source: the public OSeMOSYS project, at
  `github.com/OSeMOSYS/OSeMOSYS/blob/master/docs/manual/documents/Atlantis_BAU.txt`.
- Our copy is identical to that original (checked at the time it was added).

## Diagram: today, and how Atlantis is forced to fit

The diagram below (Mermaid, which GitHub renders inline) shows the data model as it is
today: the network owns components and one flat timeline, and each parameter is one
series attached to a component.

```mermaid
classDiagram
    class NetworkModel {
      name
      framework_name
      timesteps
      components
      parameters
    }
    class ComponentModel {
      name
      component_type
      metadata
    }
    class Parameter {
      attribute
      values
    }
    NetworkModel "1" o-- "*" ComponentModel
    NetworkModel "1" o-- "*" Parameter
```

`timesteps` is the one timeline (for Atlantis, the 27 years); a `Parameter` holds one
`values` number per timestep. To make Atlantis fit this shape:

- the years become the one timeline, and time slice, fuel, region and the rest become
  fixed labels;
- one source table becomes many separate parameters (211 in all);
- data that belongs to nothing, and the time look-up tables, are left out;
- the 26 default-only tables are dropped;
- the "which values may change" check is switched off;
- extra labels (fuel, season, region) have nowhere to go, so many source tables collide
  onto one attribute and are lost (87 of 211).

## Follow-up issues

The seven gaps are tracked as follow-up issues under #115, one per gap, each with an
acceptance test above as its definition of done.
