"""Acceptance evidence: can the model on ``main`` hold the OSeMOSYS Atlantis model?

This is a one-off validation of the existing data model. It
loads the vendored MathProg datafile into the framework-neutral ``tz_ps_models`` and
asserts, for each way the data does not fit, the behaviour we need instead.

Those acceptance tests are marked ``xfail(strict=True)``: they FAIL today, and each
failure is the evidence that a change is required. Each names the follow-up it is the
acceptance criterion for (tracked under #115). When a change
lands, the test xpasses and ``strict=True`` fails the suite until its ``xfail`` marker
is removed - the signal that the gap is closed. Two tests assert plain facts about the
source data (211 series, seven enumerated gaps) and pass today.

The measurement machinery (``load_atlantis`` -> ``LoadReport``, the ``GAPS`` list)
records what fits and what is lost. It imports only ``tz_ps_models`` and the standard
library (no PyPSA, no pandas, no new dependency), and parses the datafile directly.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_models.component import (
    ComponentKey,
    ComponentModel,
    ComponentType,
    series_capable_types,
)
from tz_ps_models.framework import Framework, resolve_series_fields
from tz_ps_models.network import NetworkModel
from tz_ps_models.parameter import Parameter

DATA_FILE = Path(__file__).parent / "data" / "osemosys" / "Atlantis_BAU.txt"
FRAMEWORK = "OSeMOSYS"

# OSeMOSYS sets whose members are the framework's "components". Everything else
# (region, timeslice, mode, year, ...) is a coordinate, not a component.
COMPONENT_SET_TYPE = {
    "TECHNOLOGY": "Technology",
    "FUEL": "Fuel",
    "STORAGE": "Storage",
    "EMISSION": "Emission",
}


# --------------------------------------------------------------------------- #
# MathProg datafile parser (only the two table grammars Atlantis uses)
# --------------------------------------------------------------------------- #

_PARAM_RE = re.compile(r"^param\s+(\S+)\s+default\s+(\S+)\s*:=?$")


@dataclass(frozen=True)
class Cell:
    """One fully-expanded data point: its coordinate members and its value."""

    coords: tuple[str, ...]
    value: float


@dataclass
class ParsedParam:
    name: str
    default: str
    cells: list[Cell] = field(default_factory=list)


@dataclass
class ParsedFile:
    sets: dict[str, list[str]]
    params: list[ParsedParam]
    skipped: list[str]


def _logical_lines(text: str) -> list[str]:
    """Stripped, comment-free, non-empty lines."""
    out: list[str] = []
    for raw in text.splitlines():
        line = raw.strip()
        if line and not line.startswith("#"):
            out.append(line)
    return out


def _bracket_fixed_coords(line: str) -> tuple[str, ...]:
    """The non-``*`` members of a ``[a,b,*,*]:`` sub-block header."""
    inside = line[line.index("[") + 1 : line.index("]")]
    return tuple(tok for tok in inside.split(",") if tok != "*")


def parse_datafile(text: str) -> ParsedFile:
    """Parse Atlantis into its sets and fully-expanded parameter cells.

    Handles the two grammars present: bracketed year tables
    (``param X default D :=`` then ``[coords,*,*]:`` sub-tables) and plain tables
    (``param X default D :`` then a column header and rows). Any row that does
    not fit is recorded in ``skipped`` rather than silently dropped.
    """
    sets: dict[str, list[str]] = {}
    params: list[ParsedParam] = []
    skipped: list[str] = []

    current: ParsedParam | None = None
    fixed: tuple[str, ...] = ()
    columns: list[str] | None = None

    for line in _logical_lines(text):
        if line.startswith("set "):
            name, _, members = line.partition(":=")
            sets[name.split()[1]] = members.replace(";", "").split()
            continue

        match = _PARAM_RE.match(line)
        if match:
            current = ParsedParam(name=match.group(1), default=match.group(2))
            params.append(current)
            fixed, columns = (), None
            continue

        if current is None or line == ";" or line == "end;":
            continue

        if line.startswith("["):
            fixed, columns = _bracket_fixed_coords(line), None
        elif line.endswith(":="):
            columns = line[:-2].split()
        elif columns is None:
            skipped.append(f"{current.name}: data row before any column header")
        else:
            row_key, *values = line.split()
            if len(values) != len(columns):
                skipped.append(
                    f"{current.name}: row {row_key!r} has {len(values)} of {len(columns)} values"
                )
                continue
            for col, value in zip(columns, values, strict=True):
                current.cells.append(Cell((*fixed, row_key, col), float(value)))

    return ParsedFile(sets=sets, params=params, skipped=skipped)


# --------------------------------------------------------------------------- #
# Load the parsed model into a NetworkModel, recording what fits
# --------------------------------------------------------------------------- #


@dataclass
class LoadReport:
    network: NetworkModel
    defaults: dict[str, str]
    source_series: int
    representable: int
    unrepresentable: int
    displaced: int
    year_varying_params: int
    per_slot_source_count: dict[tuple[str, str, str], int]
    components_by_type: dict[str, int]
    static_metadata_params: list[str]
    componentless_year_varying: list[str]
    structural_non_year: list[str]
    default_only: list[str]


def _selector_key(token: str, index: int, reverse: dict[str, list[str]]) -> str:
    """A stable selector key: the set name if unambiguous, else positional."""
    names = reverse.get(token, [])
    return names[0].lower() if len(names) == 1 else f"dim{index}"


def _classify_cell(
    cell: Cell,
    years: set[str],
    component_type_of: dict[str, str],
    reverse: dict[str, list[str]],
) -> tuple[tuple[str, str] | None, str | None, tuple[tuple[str, str], ...]]:
    """Split a cell into (component, year, selectors).

    The component is the first coordinate that is a component-set member; the
    year is the coordinate in the YEAR set; every other coordinate becomes a
    selector (a pinned fixed coordinate).
    """
    component: tuple[str, str] | None = None
    year: str | None = None
    selectors: list[tuple[str, str]] = []
    for index, token in enumerate(cell.coords):
        if token in years:
            year = token
        elif component is None and token in component_type_of:
            component = (component_type_of[token], token)
        else:
            selectors.append((_selector_key(token, index, reverse), token))
    return component, year, tuple(sorted(selectors))


SeriesKey = tuple[str, str, tuple[tuple[str, str], ...], str]  # ctype, cname, selectors, attr


class _OsemosysFramework(Framework):
    """OSeMOSYS declaring its series-capable attributes by hand.

    OSeMOSYS ships no generated component registry, so capability is declared from
    the attributes the datafile actually varies over the year.
    """

    def __init__(self, capable: set[str]) -> None:
        self._capable = capable

    @property
    def name(self) -> str:
        return FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return series_capable_types(
            FRAMEWORK, {ctype: sorted(self._capable) for ctype in COMPONENT_SET_TYPE.values()}
        )

    def make_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(name=data["name"], component_type=data["component_type"])

    def import_network(self, network: Any) -> NetworkModel:
        raise NotImplementedError


def load_atlantis(parsed: ParsedFile) -> LoadReport:
    years = parsed.sets["YEAR"]
    year_set = set(years)
    defaults = {p.name: p.default for p in parsed.params}
    component_type_of = {
        member: ctype
        for set_name, ctype in COMPONENT_SET_TYPE.items()
        for member in parsed.sets.get(set_name, [])
    }
    reverse: dict[str, list[str]] = {}
    for set_name, members in parsed.sets.items():
        for member in members:
            reverse.setdefault(member, []).append(set_name)

    # Group year-varying cells into series, and collect static scalars as
    # component metadata, before any component or timestep exists.
    series: dict[SeriesKey, dict[str, float]] = {}
    metadata: dict[ComponentKey, dict[str, float]] = {}
    static_params: list[str] = []
    componentless_year: list[str] = []
    structural: list[str] = []
    default_only: list[str] = []

    for param in parsed.params:
        if not param.cells:
            default_only.append(param.name)
            continue
        attr = param.name.lower()
        category: set[str] = set()
        for cell in param.cells:
            component, year, selectors = _classify_cell(cell, year_set, component_type_of, reverse)
            if year is not None and component is not None:
                ctype, cname = component
                series.setdefault((ctype, cname, selectors, attr), {})[year] = cell.value
                category.add("series")
            elif year is not None:
                category.add("componentless_year")
            elif component is not None:
                ctype, cname = component
                key = ComponentKey(name=cname, component_type=ctype)
                metadata.setdefault(key, {})[attr] = cell.value
                category.add("static")
            else:
                category.add("structural")
        if "componentless_year" in category:
            componentless_year.append(param.name)
        if "static" in category:
            static_params.append(param.name)
        if "structural" in category:
            structural.append(param.name)

    # OSeMOSYS ships no generated registry, so the framework declares by hand which
    # attributes may vary over time: every attribute the datafile varies by year.
    Framework.register(_OsemosysFramework({key[3] for key in series}))

    # Build components (with any static metadata) and set the single YEAR axis.
    network = NetworkModel(name="Atlantis_BAU", framework_name=FRAMEWORK)
    components: list[ComponentModel] = []
    components_by_type: dict[str, int] = {}
    for set_name, ctype in COMPONENT_SET_TYPE.items():
        members = parsed.sets.get(set_name, [])
        components_by_type[ctype] = len(members)
        for member in members:
            meta = metadata.get(ComponentKey(name=member, component_type=ctype), {})
            components.append(ComponentModel(name=member, component_type=ctype, **meta))
    network.set_components(components)
    network.timesteps = tuple(years)

    # Attach each source series on its REAL attribute (no encoding). The model holds
    # one series per (component, attribute); a second series for the same slot
    # displaces the first. That displacement is the data the model cannot hold, and
    # it is counted here rather than described.
    per_slot_source_count: dict[tuple[str, str, str], int] = {}
    displaced = 0
    for (ctype, cname, _selectors, attr), by_year in series.items():
        slot = (ctype, cname, attr)
        per_slot_source_count[slot] = per_slot_source_count.get(slot, 0) + 1
        default_value = float(defaults[_source_name(attr, defaults)])
        values = tuple(by_year.get(year, default_value) for year in years)
        target = network.get(ComponentKey(name=cname, component_type=ctype))
        assert target is not None  # every series' component was built above
        capable = resolve_series_fields(target, FRAMEWORK)
        if (
            target.set_parameter(Parameter(attribute=attr, values=values), capable=capable)
            is not None
        ):
            displaced += 1

    representable = len(network.parameters)
    # Distinct source parameters (attributes) that contributed at least one
    # year-varying series, e.g. CapacityFactor counts once even though it produced
    # six series for CSP (one per time slice, see the multidimensional-collapse test).
    year_varying_params = len({key[3] for key in series})
    return LoadReport(
        network=network,
        defaults=defaults,
        source_series=len(series),
        representable=representable,
        unrepresentable=len(series) - representable,
        displaced=displaced,
        year_varying_params=year_varying_params,
        per_slot_source_count=per_slot_source_count,
        components_by_type=components_by_type,
        static_metadata_params=static_params,
        componentless_year_varying=componentless_year,
        structural_non_year=structural,
        default_only=default_only,
    )


def _source_name(attr: str, defaults: dict[str, str]) -> str:
    """The original (cased) parameter name for a lower-cased attribute."""
    return next(name for name in defaults if name.lower() == attr)


@dataclass(frozen=True)
class Gap:
    """One way the model on ``main`` cannot hold OSeMOSYS data. Each names the
    OSeMOSYS construct that does not fit and the model capability that is missing.
    This list is the input the follow-up work consumes."""

    id: int
    osemosys_construct: str
    missing_capability: str


GAPS: tuple[Gap, ...] = (
    Gap(
        1,
        "InputActivityRatio[r,t,f,m,y], CapacityFactor[r,t,l,y], EmissionActivityRatio[r,t,e,m,y]",
        "extra index members on Parameter so many series can share one (component, attribute); "
        "today it holds a single series per (component, attribute)",
    ),
    Gap(
        2,
        "TIMESLICE varying alongside YEAR",
        "a second time axis; only one flat timeline exists",
    ),
    Gap(
        3,
        "YearSplit[l,y], ReserveMargin[r,y], Conversion{ld,lh,ls}",
        "a home for parameters that belong to no component",
    ),
    Gap(
        4,
        "a 162-value CapacityFactor series against 27 timesteps",
        "series-length validation; none is performed anywhere today, and the model's "
        "own docstring defers this check to a future validation step at the network "
        "boundary",
    ),
    Gap(
        5,
        "RETagTechnology (a binary flag), CapacityToActivityUnit (a constant)",
        "an explicit value type on Parameter (a flag is bool, a constant a scalar); "
        "today every value is a float series or static metadata",
    ),
    Gap(
        6,
        "the 26 default-only tables and every MathProg 'default' clause (CapacityFactor default 1)",
        "a per-parameter default slot; defaults are dropped and sparse reads return None",
    ),
    Gap(
        7,
        "the unregistered OSeMOSYS framework",
        "a way for a framework to declare by hand which values may vary; PyPSA has a "
        "generated list, OSeMOSYS has none",
    ),
)


# --------------------------------------------------------------------------- #
# Fixtures
# --------------------------------------------------------------------------- #


@pytest.fixture(scope="module")
def parsed() -> ParsedFile:
    return parse_datafile(DATA_FILE.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def report(parsed: ParsedFile) -> LoadReport:
    return load_atlantis(parsed)


# --------------------------------------------------------------------------- #
# Acceptance tests. Each asserts a behaviour Atlantis needs, and is marked
# xfail(strict=True): it FAILS today - the failure is the evidence a change is
# required - and it is the acceptance criterion for a follow-up issue under #115.
# When that change lands the test xpasses and strict=True fails the suite until the
# xfail marker is removed: the gap-closed signal. The two facts about the source data
# pass today.
# --------------------------------------------------------------------------- #


def test_seven_gaps_are_enumerated() -> None:
    assert [gap.id for gap in GAPS] == [1, 2, 3, 4, 5, 6, 7]
    assert all(gap.osemosys_construct and gap.missing_capability for gap in GAPS)


def test_the_datafile_parses_without_skipped_rows(parsed: ParsedFile) -> None:
    assert parsed.skipped == []


def test_the_source_holds_211_distinct_series(report: LoadReport) -> None:
    # A fact about the Atlantis data, not the model: 16 year-varying tables expand
    # to 211 distinct (component, coordinates, attribute) series.
    assert report.source_series == 211
    assert report.year_varying_params == 16


@pytest.mark.xfail(
    strict=True,
    reason="Atlantis has 211 distinct source series, but the model can hold only 124; "
    "the other 87 are lost because a component keeps only one series per attribute.",
)
def test_atlantis_loads_without_loss(report: LoadReport) -> None:
    # The headline: every source series should be representable, nothing lost.
    assert report.unrepresentable == 0
    assert report.representable == report.source_series


@pytest.mark.xfail(
    strict=True,
    reason="A component keeps one series per attribute, so CSP's six source CapacityFactor "
    "series (one per time slice) collapse into one and five are lost.",
)
def test_multidimensional_parameters_are_all_held(report: LoadReport) -> None:
    # CSP has six CapacityFactor series in the source (one per time slice); all six
    # should survive on the component, not collapse to one.
    csp = ComponentKey(name="CSP", component_type="Technology")
    assert report.per_slot_source_count[("Technology", "CSP", "capacityfactor")] == 6
    held = [p for p in report.network.parameters_for(csp) if p.attribute == "capacityfactor"]
    assert len(held) == 6


@pytest.mark.xfail(
    strict=True,
    reason="Data varying over both the year and the within-year time slice collapses onto the "
    "year axis: CSP's six per-time-slice CapacityFactor series (each spanning 27 years) are not "
    "all held.",
)
def test_year_and_timeslice_can_both_vary(report: LoadReport) -> None:
    # CSP's CapacityFactor varies over both axes: six time slices, each a full 27-year series.
    # Both axes should survive - all six held, none collapsed, each still 27 long - rather than
    # only the year axis surviving.
    csp = ComponentKey(name="CSP", component_type="Technology")
    held = [p for p in report.network.parameters_for(csp) if p.attribute == "capacityfactor"]
    assert len(held) == 6
    assert all(len(p.values) == 27 for p in held)


@pytest.mark.xfail(
    strict=True,
    reason="Some data belongs to no component (YearSplit, ReserveMargin, the Conversion "
    "tables), so there is nowhere to attach it and it is dropped.",
)
def test_data_belonging_to_no_component_has_a_home(report: LoadReport) -> None:
    # These belong to no component today and should gain a home: YearSplit (the length
    # of each time slice), ReserveMargin, and the Conversion look-up tables between
    # time labels. Asserted as goals (should NOT be ownerless), so they pass once the
    # fix lands rather than pinning the current broken state.
    assert "YearSplit" not in report.componentless_year_varying
    assert "ReserveMargin" not in report.componentless_year_varying
    assert {"Conversionld", "Conversionlh", "Conversionls"}.isdisjoint(report.structural_non_year)
    # Nothing else should be left ownerless either.
    assert report.componentless_year_varying == []
    assert report.structural_non_year == []


@pytest.mark.xfail(
    strict=True,
    reason="Nothing checks that a series has one value per timestep, so a 162-value series on "
    "a 27-timestep network survives re-validation at the network boundary.",
)
def test_series_length_is_validated_against_timesteps() -> None:
    # A component cannot catch a wrong-length series - it does not know the timesteps - so the
    # check belongs at the network boundary. Re-validating the serialized network (its own
    # validation entry point) should reject a 162-value series against 27 timesteps.
    network = NetworkModel(name="throwaway", framework_name=FRAMEWORK)
    csp = ComponentModel(name="CSP", component_type="Technology")
    network.set_components([csp])
    network.timesteps = tuple(str(year) for year in range(2014, 2041))  # 27 timesteps
    csp.set_parameter(
        Parameter(attribute="capacityfactor", values=tuple(0.0 for _ in range(162))),
        check_capability=False,
    )
    with pytest.raises(ValidationError):
        NetworkModel.model_validate(network.model_dump())


@pytest.mark.xfail(
    strict=True,
    reason="A parameter cannot say it holds a constant or a yes/no flag; every value "
    "becomes a float series or static metadata. Whether to change this is an open question.",
)
def test_constants_and_flags_are_represented_as_themselves() -> None:
    # A parameter should be able to declare its value type (a yes/no flag as a bool, a
    # constant as a scalar) rather than every value being a float series.
    assert "value_type" in Parameter.model_fields


@pytest.mark.xfail(
    strict=True,
    reason="A parameter has nowhere to record its default, so default-only tables are "
    "dropped and a missing value reads back as nothing instead of the default.",
)
def test_per_parameter_defaults_have_a_home(report: LoadReport) -> None:
    # DIESEL_GEN has no CapacityFactor in the source; a read should return the
    # OSeMOSYS default of 1, not None.
    diesel = ComponentKey(name="DIESEL_GEN", component_type="Technology")
    assert report.network.effective_value(diesel, "capacityfactor") == 1.0


def test_a_framework_can_declare_capability_without_a_registry(report: LoadReport) -> None:
    # For PyPSA the model has a generated list of which values may vary; OSeMOSYS has
    # none. A framework should be able to declare that by hand, so this should not be empty.
    component = report.network.of_type("Technology")[0]
    assert resolve_series_fields(component, FRAMEWORK) != frozenset()
