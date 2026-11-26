from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from pathlib import Path

from pydantic import JsonValue
from tz_ps_testing.paths import BACKEND
from tz_ps_testing.three_node import build_three_node_components

from tests.acceptance.drivers.interfaces import Weighting

_FIRST_SNAPSHOT = "2030-01-01T00:00:00"


@dataclass(frozen=True)
class TemplateComponent:
    component_type: str
    name: str
    attributes: Mapping[str, object]


@dataclass(frozen=True)
class Reference:
    """What the template's framework answers for it, solved by that framework alone."""

    objective: float | None = None
    prices: Mapping[str, tuple[float, ...]] = field(default_factory=dict)
    """Each bus's marginal price at each snapshot."""
    measures: Mapping[tuple[str, str, str], tuple[float, ...]] = field(default_factory=dict)
    """Each measure of a component at each snapshot, keyed by the measure, the component
    type and the component's name."""
    constrained_objectives: Mapping[tuple[str, ...], float] = field(default_factory=dict)
    """The objective with custom constraints added, keyed by the constraints' names."""
    derived_values: Mapping[tuple[str, str, str], tuple[float, ...]] = field(default_factory=dict)
    """Each derived value written relative to a component, as ``capacity_factor`` or
    ``mean(marginal_price)``, keyed by that expression, the component type and the
    component's name: its value at each snapshot, or its one value where it does not vary
    over time."""
    measure_means: Mapping[tuple[tuple[str, ...], str, str, str], float] = field(
        default_factory=dict
    )
    """Each measure's mean over time, keyed by the names of the custom constraints added, the
    measure, the component type and the component's name."""


@dataclass(frozen=True)
class BuiltTemplate:
    framework: str
    snapshots: int
    spacing_hours: int
    components: tuple[TemplateComponent, ...]
    weightings: Mapping[str, Weighting] = field(default_factory=dict)
    solve_params: Mapping[str, JsonValue] = field(default_factory=dict)
    reference: Reference = field(default_factory=Reference)

    def expand_weightings(self) -> dict[str, list[float]]:
        return {
            name: expand_weighting(values, self.snapshots)
            for name, values in self.weightings.items()
        }


@dataclass(frozen=True)
class FileTemplate:
    framework: str
    path: Path
    solve_params: Mapping[str, JsonValue] = field(default_factory=dict)
    reference: Reference = field(default_factory=Reference)


NetworkTemplate = BuiltTemplate | FileTemplate


def expand_weighting(values: Weighting, snapshots: int) -> list[float]:
    if isinstance(values, Sequence):
        return [float(value) for value in values]
    return [float(values)] * snapshots


def build_snapshots(count: int, spacing_hours: int) -> list[str]:
    first = datetime.fromisoformat(_FIRST_SNAPSHOT)
    return [(first + timedelta(hours=spacing_hours * index)).isoformat() for index in range(count)]


_THREE_HOURS = {"objective": 3, "generators": 3, "stores": 3}

_GAS = TemplateComponent(
    "Generator",
    "gas",
    {
        "bus": "electricity",
        "p_nom_extendable": True,
        "overnight_cost": 800_000.0,
        "discount_rate": 0.07,
        "lifetime": 25,
        "marginal_cost": 60.0,
    },
)
_WIND = TemplateComponent(
    "Generator",
    "wind",
    {
        "bus": "electricity",
        "p_nom_extendable": True,
        "overnight_cost": 1_200_000.0,
        "discount_rate": 0.07,
        "lifetime": 25,
        "p_max_pu": [0.9, 0.6, 0.3, 0.1, 0.2, 0.5, 0.8, 0.7],
    },
)
_EXPANSION_COMPONENTS = (
    TemplateComponent("Bus", "electricity", {}),
    TemplateComponent(
        "Load", "demand", {"bus": "electricity", "p_set": [50, 60, 70, 80, 90, 80, 70, 60]}
    ),
    _GAS,
    _WIND,
    TemplateComponent(
        "Store",
        "battery",
        {
            "bus": "electricity",
            "e_nom_extendable": True,
            "e_cyclic": True,
            "overnight_cost": 300_000.0,
            "discount_rate": 0.07,
            "lifetime": 15,
        },
    ),
)


def _update(component: TemplateComponent, **attributes: object) -> TemplateComponent:
    return replace(component, attributes={**component.attributes, **attributes})


# Every reference value below is computed by `ci_scripts/compute_template_references.py`; run
# `make template-references-check` when the pinned PyPSA or HiGHS changes.

# One bus carrying a 30 MW load and a 100 MW generator priced at 50, so the objective is
# 30 * 50 and the generator is dispatched to 30 MW.
SINGLE_SNAPSHOT_DISPATCH = BuiltTemplate(
    framework="PyPSA",
    snapshots=1,
    spacing_hours=1,
    components=(
        TemplateComponent("Bus", "zone_1", {}),
        TemplateComponent(
            "Generator", "gas", {"bus": "zone_1", "p_nom": 100.0, "marginal_cost": 50.0}
        ),
        TemplateComponent("Load", "demand", {"bus": "zone_1", "p_set": 30.0}),
    ),
    reference=Reference(objective=1500.0),
)

_TWO_SNAPSHOT_DISPATCH = replace(SINGLE_SNAPSHOT_DISPATCH, snapshots=2, reference=Reference())

# One bus whose load demands 0, 100 and 0 MW, and a committable 100 MW generator with a
# p_min_pu of 1, so "gas" is off, on, then off whatever its costs: it starts up in the
# second snapshot and shuts down in the third. An up_time_before of 0 means it was off
# before the first snapshot, so no shut-down is charged there.
_COMMITMENT = BuiltTemplate(
    framework="PyPSA",
    snapshots=3,
    spacing_hours=1,
    components=(
        TemplateComponent("Bus", "zone_1", {}),
        TemplateComponent(
            "Generator",
            "gas",
            {
                "bus": "zone_1",
                "p_nom": 100.0,
                "p_min_pu": 1.0,
                "marginal_cost": 0.0,
                "committable": True,
                "up_time_before": 0,
            },
        ),
        TemplateComponent("Load", "demand", {"bus": "zone_1", "p_set": [0.0, 100.0, 0.0]}),
    ),
)

# The same bus and 30 MW load, with the generator's capacity left to the solver at 10 per
# MW, so it builds 30 MW and the objective is 30 * 50 + 30 * 10.
SINGLE_SNAPSHOT_EXPANSION = BuiltTemplate(
    framework="PyPSA",
    snapshots=1,
    spacing_hours=1,
    components=(
        TemplateComponent("Bus", "zone_1", {}),
        TemplateComponent(
            "Generator",
            "gas",
            {
                "bus": "zone_1",
                "p_nom_extendable": True,
                "capital_cost": 10.0,
                "marginal_cost": 50.0,
            },
        ),
        TemplateComponent("Load", "demand", {"bus": "zone_1", "p_set": 30.0}),
    ),
    reference=Reference(objective=1800.0),
)

# An electrolyser taking power to hydrogen and recovering waste heat: a third port, which
# PyPSA grows per network instance. 10 MW of hydrogen at 0.5 efficiency draws 20 MW, so the
# objective is 20 * 50, and the heat port carries 0.25 * 20.
SINGLE_SNAPSHOT_COUPLED = BuiltTemplate(
    framework="PyPSA",
    snapshots=1,
    spacing_hours=1,
    components=(
        TemplateComponent("Bus", "zone_1", {}),
        TemplateComponent("Bus", "h2", {}),
        TemplateComponent("Bus", "heat", {}),
        TemplateComponent(
            "Generator", "gas", {"bus": "zone_1", "p_nom": 100.0, "marginal_cost": 50.0}
        ),
        TemplateComponent("Load", "d_h2", {"bus": "h2", "p_set": 10.0}),
        TemplateComponent("Load", "d_heat", {"bus": "heat", "p_set": 5.0}),
        TemplateComponent(
            "Link",
            "electrolyser",
            {
                "bus0": "zone_1",
                "bus1": "h2",
                "bus2": "heat",
                "p_nom": 100.0,
                "efficiency": 0.5,
                "efficiency2": 0.25,
            },
        ),
    ),
    reference=Reference(objective=1000.0),
)

# Wind at north supplies its 20 MW and the cheaper gas at north the other 20 MW, 10 MW of
# which the link carries to south, where the dearer gas stays off. The objective is
# 20 * 50 over each of the two snapshots.
_TWO_BUS = BuiltTemplate(
    framework="PyPSA",
    snapshots=2,
    spacing_hours=1,
    components=(
        TemplateComponent("Bus", "north", {}),
        TemplateComponent("Bus", "south", {}),
        TemplateComponent(
            "Generator",
            "gas_north",
            {"bus": "north", "carrier": "gas", "p_nom": 100.0, "marginal_cost": 50.0},
        ),
        TemplateComponent(
            "Generator",
            "gas_south",
            {"bus": "south", "carrier": "gas", "p_nom": 100.0, "marginal_cost": 60.0},
        ),
        TemplateComponent(
            "Generator",
            "wind_north",
            {"bus": "north", "carrier": "wind", "p_nom": 20.0, "marginal_cost": 0.0},
        ),
        TemplateComponent("Load", "north_load", {"bus": "north", "p_set": 30.0}),
        TemplateComponent("Load", "south_load", {"bus": "south", "p_set": 10.0}),
        TemplateComponent(
            "Link",
            "north_south",
            {"bus0": "north", "bus1": "south", "p_nom": 100.0, "p_min_pu": -1.0},
        ),
    ),
    reference=Reference(objective=2000.0),
)

_THREE_HOURLY_EXPANSION = BuiltTemplate(
    framework="PyPSA",
    snapshots=8,
    spacing_hours=3,
    weightings=_THREE_HOURS,
    components=_EXPANSION_COMPONENTS,
    reference=Reference(
        objective=78978.37904491925,
        derived_values={
            ("capacity_factor", "Generator", "wind"): (0.5125,),
        },
    ),
)

_THREE_HOURLY_CO2_LIMIT = BuiltTemplate(
    framework="PyPSA",
    snapshots=8,
    spacing_hours=3,
    weightings=_THREE_HOURS,
    # Its curtailment in each snapshot has more than one optimum, and an interior point
    # lands on another than simplex does, so both sides solve with simplex.
    solve_params={"algorithm": "simplex"},
    components=(
        TemplateComponent("Carrier", "gas", {"co2_emissions": 0.4}),
        TemplateComponent("Carrier", "wind", {"co2_emissions": 0.0}),
        *(
            _update(component, carrier=component.name) if component in (_GAS, _WIND) else component
            for component in _EXPANSION_COMPONENTS
        ),
        TemplateComponent(
            "GlobalConstraint",
            "co2_limit",
            {
                "type": "primary_energy",
                "carrier_attribute": "co2_emissions",
                "sense": "<=",
                "constant": 90.0,
            },
        ),
    ),
    reference=Reference(
        objective=81433.35733069916,
        derived_values={
            ("curtailment", "Generator", "wind"): (0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 51.75, 0.0),
        },
    ),
)

_THREE_HOURLY_MAINTENANCE = BuiltTemplate(
    framework="PyPSA",
    snapshots=8,
    spacing_hours=3,
    weightings=_THREE_HOURS,
    components=(
        TemplateComponent("Bus", "electricity", {}),
        TemplateComponent("Load", "demand", {"bus": "electricity", "p_set": 50.0}),
        TemplateComponent(
            "Generator",
            "coal",
            {
                "bus": "electricity",
                "p_nom": 100.0,
                "marginal_cost": 10.0,
                "maintainable": True,
                "maintenance_duration": 6.0,
            },
        ),
        TemplateComponent(
            "Generator", "gas", {"bus": "electricity", "p_nom": 100.0, "marginal_cost": 80.0}
        ),
    ),
    reference=Reference(objective=33000.0),
)

_THREE_HOURLY_PIPELINE = BuiltTemplate(
    framework="PyPSA",
    snapshots=8,
    spacing_hours=3,
    weightings=_THREE_HOURS,
    components=(
        TemplateComponent("Bus", "field", {}),
        TemplateComponent("Bus", "city", {}),
        TemplateComponent(
            "Load", "demand", {"bus": "city", "p_set": [10, 40, 20, 70, 30, 50, 60, 15]}
        ),
        TemplateComponent(
            "Generator", "well", {"bus": "field", "p_nom": 100.0, "marginal_cost": 5.0}
        ),
        TemplateComponent(
            "Generator", "backup", {"bus": "city", "p_nom": 100.0, "marginal_cost": 100.0}
        ),
        TemplateComponent(
            "Link", "pipeline", {"bus0": "field", "bus1": "city", "p_nom": 100.0, "delay": 6}
        ),
    ),
    reference=Reference(objective=4425.0),
)

_UNEQUAL_WEIGHTINGS = BuiltTemplate(
    framework="PyPSA",
    snapshots=8,
    spacing_hours=3,
    weightings={"objective": 2, "generators": 3, "stores": 4},
    # PyPSA assigns no prices to a mixed-integer solve, so the commitment is linearised.
    solve_params={"linearized_unit_commitment": True},
    components=(
        TemplateComponent("Bus", "electricity", {}),
        TemplateComponent(
            "Load", "demand", {"bus": "electricity", "p_set": [20, 80, 20, 20, 90, 85, 20, 20]}
        ),
        TemplateComponent(
            "Generator",
            "wind",
            {"bus": "electricity", "p_nom": 40.0, "p_max_pu": [1, 0.5, 1, 1, 0.5, 0.5, 1, 1]},
        ),
        TemplateComponent(
            "Generator",
            "gas",
            {
                "bus": "electricity",
                "p_nom": 100.0,
                "marginal_cost": 50.0,
                "committable": True,
                "p_min_pu": 0.3,
                "start_up_cost": 500.0,
                "shut_down_cost": 200.0,
                "stand_by_cost": 10.0,
            },
        ),
        TemplateComponent(
            "Store",
            "battery",
            {"bus": "electricity", "e_nom": 30.0, "e_cyclic": True, "marginal_cost_storage": 0.5},
        ),
    ),
    reference=Reference(
        objective=19114.75,
        prices={"electricity": (0.0, 53.6, 0.0, 0.0, 50.85, 52.85, 0.0, 0.0)},
        measures={
            ("supply", "Generator", "gas"): (0.0, 157.5, 0.0, 0.0, 191.25, 191.25, 0.0, 0.0),
            ("withdrawal", "Load", "demand"): (60.0, 240.0, 60.0, 60.0, 270.0, 255.0, 60.0, 60.0),
            ("opex", "Generator", "gas"): (200.0, 5523.0, 105.0, 0.0, 6706.5, 6387.75, 127.5, 0.0),
            ("revenue", "Generator", "gas"): (0.0, 5628.0, 0.0, 0.0, 6483.375, 6738.375, 0.0, 0.0),
        },
        # The battery's charging counts as withdrawal at the bus, as PyPSA's load weighting does.
        derived_values={("load_weighted_price", "Bus", "electricity"): (36.09932432432432,)},
        measure_means={
            ((), "revenue", "Generator", "gas"): 1178.109375,
            ((), "opex", "Generator", "gas"): 1253.96875,
        },
    ),
)

_VARYING_WEIGHTINGS = BuiltTemplate(
    framework="PyPSA",
    snapshots=6,
    spacing_hours=1,
    weightings={"objective": (3, 1, 2, 4, 1, 2), "generators": (1, 2, 3, 1, 4, 2)},
    components=(
        TemplateComponent("Bus", "electricity", {}),
        TemplateComponent(
            "Load", "demand", {"bus": "electricity", "p_set": [50, 70, 40, 90, 60, 80]}
        ),
        # Gas is cheap enough to run that wind is built only to meet the wind share.
        _update(_GAS, carrier="gas", marginal_cost=10.0),
        _update(_WIND, carrier="wind", p_max_pu=[0.8, 0.3, 0.6, 0.2, 0.9, 0.5]),
    ),
    reference=Reference(
        constrained_objectives={("wind share",): 19961.939486671803},
        derived_values={
            ("mean(marginal_price)", "Bus", "electricity"): (17.83657691512928,),
            ("load_weighted_price", "Bus", "electricity"): (20.419085216705977,),
        },
        measure_means={
            ((), "withdrawal", "Load", "demand"): 61.53846153846154,
            (("wind share",), "supply", "Generator", "wind"): 18.461538461538463,
        },
    ),
)

_COMMITTABLE_LINK = BuiltTemplate(
    framework="PyPSA",
    snapshots=6,
    spacing_hours=1,
    weightings={"objective": (3, 1, 2, 4, 1, 2), "generators": (1, 2, 3, 1, 4, 2)},
    solve_params={"linearized_unit_commitment": True},
    components=(
        TemplateComponent("Bus", "electricity", {}),
        TemplateComponent("Bus", "fuel", {}),
        TemplateComponent(
            "Load", "demand", {"bus": "electricity", "p_set": [50, 70, 40, 90, 60, 80]}
        ),
        TemplateComponent(
            "Generator",
            "wind",
            {"bus": "electricity", "p_nom": 40.0, "p_max_pu": [0.8, 0.3, 0.6, 0.2, 0.9, 0.5]},
        ),
        TemplateComponent(
            "Generator", "fuel supply", {"bus": "fuel", "p_nom": 300.0, "marginal_cost": 20.0}
        ),
        TemplateComponent(
            "Link",
            "turbine",
            {
                "bus0": "fuel",
                "bus1": "electricity",
                "p_nom": 200.0,
                "efficiency": 0.5,
                "marginal_cost": 5.0,
                "committable": True,
                "p_min_pu": 0.3,
                "start_up_cost": 500.0,
                "shut_down_cost": 200.0,
            },
        ),
        TemplateComponent(
            "Generator", "backup", {"bus": "electricity", "p_nom": 100.0, "marginal_cost": 200.0}
        ),
    ),
    reference=Reference(
        objective=31040.666666666664,
        measure_means={((), "opex", "Link", "turbine"): 513.957264957265},
    ),
)


_TWO_SNAPSHOT_EXPANSION = replace(SINGLE_SNAPSHOT_EXPANSION, snapshots=2, reference=Reference())

# The expansion network over 3 snapshots, with wind at 100 MW and a p_max_pu of 0 at the
# 2nd snapshot, so PyPSA makes no variable for its p there.
_EXPANSION_WITH_WIND = replace(
    SINGLE_SNAPSHOT_EXPANSION,
    snapshots=3,
    components=(
        *SINGLE_SNAPSHOT_EXPANSION.components,
        TemplateComponent(
            "Generator", "wind", {"bus": "zone_1", "p_nom": 100.0, "p_max_pu": [1.0, 0.0, 0.5]}
        ),
    ),
    reference=Reference(),
)

# The expansion network with its generator of carrier "gas", and GlobalConstraints holding
# the capacity of that carrier at least 40 MW and at most 1000 MW.
_GAS_CARRIER_EXPANSION = BuiltTemplate(
    framework="PyPSA",
    snapshots=1,
    spacing_hours=1,
    components=(
        TemplateComponent("Bus", "zone_1", {}),
        TemplateComponent("Carrier", "gas", {}),
        _update(SINGLE_SNAPSHOT_EXPANSION.components[1], carrier="gas"),
        TemplateComponent("Load", "demand", {"bus": "zone_1", "p_set": 30.0}),
        TemplateComponent(
            "GlobalConstraint",
            "gas_min",
            {
                "type": "tech_capacity_expansion_limit",
                "carrier_attribute": "gas",
                "sense": ">=",
                "constant": 40.0,
            },
        ),
        TemplateComponent(
            "GlobalConstraint",
            "gas_max",
            {
                "type": "tech_capacity_expansion_limit",
                "carrier_attribute": "gas",
                "sense": "<=",
                "constant": 1000.0,
            },
        ),
    ),
)

# Two 100 MW generators serve a 50 MW load. Generator h's p_set holds no value at the 2nd
# snapshot, which only a constraint reading it notices.
_TWO_GENERATOR = BuiltTemplate(
    framework="PyPSA",
    snapshots=2,
    spacing_hours=1,
    components=(
        TemplateComponent("Bus", "b", {}),
        TemplateComponent("Generator", "g", {"bus": "b", "p_nom": 100.0, "marginal_cost": 1.0}),
        TemplateComponent(
            "Generator",
            "h",
            {"bus": "b", "p_nom": 100.0, "marginal_cost": 2.0, "p_set": [10.0, math.nan]},
        ),
        TemplateComponent("Load", "l", {"bus": "b", "p_set": 50.0}),
    ),
)

_IBERIAN_WIND_PROFILE = [
    round(0.55 + 0.35 * math.cos(hour / 24 * 2 * math.pi), 2) for hour in range(24)
]


def _build_iberian_generator(
    name: str, bus: str, carrier: str, **values: object
) -> TemplateComponent:
    return TemplateComponent("Generator", name, {"bus": bus, "carrier": carrier, **values})


def _build_iberian(gas_emissions: float | None) -> BuiltTemplate:
    """The frontend journeys' seed: Spain, Portugal and France over a day, with a primary
    energy limit that only gas, which is never dispatched, can count against."""
    gas: dict[str, object] = {} if gas_emissions is None else {"co2_emissions": gas_emissions}
    carriers = ("AC", "DC", "gas", "wind", "solar", "hydro", "nuclear", "coal")
    return BuiltTemplate(
        framework="PyPSA",
        snapshots=24,
        spacing_hours=1,
        components=(
            *(
                TemplateComponent("Carrier", carrier, gas if carrier == "gas" else {})
                for carrier in carriers
            ),
            *(
                TemplateComponent("Bus", bus, {"v_nom": 400.0, "carrier": "AC"})
                for bus in ("ES", "PT", "FR")
            ),
            _build_iberian_generator(
                "es-wind",
                "ES",
                "wind",
                p_nom=30_000.0,
                marginal_cost=0.0,
                p_max_pu=_IBERIAN_WIND_PROFILE,
            ),
            _build_iberian_generator("es-solar", "ES", "solar", p_nom=25_000.0),
            _build_iberian_generator("es-gas", "ES", "gas", p_nom=26_000.0, marginal_cost=70.0),
            _build_iberian_generator(
                "es-nuclear", "ES", "nuclear", p_nom=7_100.0, marginal_cost=10.0
            ),
            _build_iberian_generator("es-hydro", "ES", "hydro"),
            _build_iberian_generator("es-coal", "ES", "coal"),
            _build_iberian_generator("pt-wind", "PT", "wind", p_nom=5_600.0),
            _build_iberian_generator("pt-solar", "PT", "solar"),
            _build_iberian_generator("pt-hydro", "PT", "hydro", p_nom=7_200.0),
            _build_iberian_generator("pt-gas", "PT", "gas"),
            _build_iberian_generator(
                "fr-nuclear", "FR", "nuclear", p_nom=61_000.0, marginal_cost=12.0
            ),
            _build_iberian_generator("fr-gas", "FR", "gas"),
            TemplateComponent("Load", "es-load", {"bus": "ES", "p_set": 30_000.0}),
            TemplateComponent("Load", "pt-load", {"bus": "PT", "p_set": 6_000.0}),
            TemplateComponent("Load", "fr-load", {"bus": "FR"}),
            TemplateComponent(
                "Line",
                "es-pt",
                {"bus0": "ES", "bus1": "PT", "x": 0.1, "r": 0.01, "s_nom": 3_000.0},
            ),
            TemplateComponent(
                "Link",
                "es-fr",
                {"bus0": "ES", "bus1": "FR", "bus2": "PT", "carrier": "DC", "p_nom": 2_800.0},
            ),
            TemplateComponent(
                "GlobalConstraint",
                "co2_limit",
                {
                    "type": "primary_energy",
                    "carrier_attribute": "co2_emissions",
                    "sense": "<=",
                    "constant": 1_000_000.0,
                },
            ),
        ),
    )


def _build_three_node(gas_built: float | None = None) -> BuiltTemplate:
    components = []
    for body in build_three_node_components():
        attributes = {
            key: value for key, value in body.items() if key not in {"component_type", "name"}
        }
        if gas_built is not None and body["name"] == "vic_gas":
            attributes["p_nom"] = gas_built
        components.append(TemplateComponent(body["component_type"], body["name"], attributes))
    return BuiltTemplate(
        framework="PyPSA",
        snapshots=3,
        spacing_hours=1,
        components=tuple(components),
        solve_params={} if gas_built is None else {"include_objective_constant": True},
    )


TEMPLATES: Mapping[str, NetworkTemplate] = {
    "model energy": FileTemplate(
        "PyPSA",
        BACKEND / "tests" / "fixtures" / "pypsa_examples" / "model_energy.nc",
        reference=Reference(objective=8078135675.451242),
    ),
    "single-snapshot dispatch": SINGLE_SNAPSHOT_DISPATCH,
    "two-snapshot dispatch": _TWO_SNAPSHOT_DISPATCH,
    "commitment": _COMMITMENT,
    "single-snapshot expansion": SINGLE_SNAPSHOT_EXPANSION,
    "single-snapshot coupled": SINGLE_SNAPSHOT_COUPLED,
    "two-snapshot expansion": _TWO_SNAPSHOT_EXPANSION,
    "expansion with wind": _EXPANSION_WITH_WIND,
    "gas-carrier expansion": _GAS_CARRIER_EXPANSION,
    "two-generator": _TWO_GENERATOR,
    "Iberian": _build_iberian(gas_emissions=0.2),
    "Iberian without emissions": _build_iberian(gas_emissions=None),
    "two-bus": _TWO_BUS,
    "three-node": _build_three_node(),
    "three-node with gas built": _build_three_node(gas_built=10.0),
    "three-hourly expansion": _THREE_HOURLY_EXPANSION,
    "three-hourly CO2 limit": _THREE_HOURLY_CO2_LIMIT,
    "three-hourly maintenance": _THREE_HOURLY_MAINTENANCE,
    "three-hourly pipeline": _THREE_HOURLY_PIPELINE,
    "committable link": _COMMITTABLE_LINK,
    "unequal weightings": _UNEQUAL_WEIGHTINGS,
    "varying weightings": _VARYING_WEIGHTINGS,
    "national scale": FileTemplate(
        "Calliope",
        BACKEND / "tests" / "fixtures" / "calliope" / "national_scale.nc",
        reference=Reference(objective=277048.47863920795),
    ),
    "urban scale": FileTemplate(
        "Calliope",
        BACKEND / "tests" / "fixtures" / "calliope" / "urban_scale.nc",
        reference=Reference(objective=842.337196706969),
    ),
    "transmission only": FileTemplate(
        "Calliope", BACKEND / "tests" / "fixtures" / "calliope" / "transmission_only_outputs.nc"
    ),
}

CALLIOPE_NOTEBOOK: tuple[tuple[str, str, dict[str, object]], ...] = (
    ("Global", "global", {"objective": "min_cost_optimisation"}),
    ("Node", "region1", {"latitude": 40.0, "longitude": -2.0}),
    ("Node", "region2", {"latitude": 40.0, "longitude": 1.0}),
    (
        "Tech",
        "ccgt",
        {
            "base_tech": "supply",
            "carrier_out[carriers=power]": True,
            "flow_out_eff": 0.5,
            "cost_flow_cap[costs=monetary]": 750.0,
            "cost_flow_out[costs=monetary]": 0.02,
        },
    ),
    ("Tech", "demand_power", {"base_tech": "demand", "carrier_in[carriers=power]": True}),
    (
        "Tech",
        "ac",
        {
            "base_tech": "transmission",
            "carrier_in[carriers=power]": True,
            "carrier_out[carriers=power]": True,
            "link_from": "region1",
            "link_to": "region2",
            "flow_cap_max": 10000.0,
        },
    ),
    ("TechNode", "ccgt@region1", {"tech": "ccgt", "node": "region1", "flow_cap_max": 30000.0}),
    ("TechNode", "demand_power@region2", {"tech": "demand_power", "node": "region2"}),
)
"""The two-region Calliope notebook's network: a gas plant at region1 serves a demand at
region2 over one transmission tech, which has no TechNode. It is not one of ``TEMPLATES``,
whose references are solved where Calliope is not installed."""
CALLIOPE_NOTEBOOK_DEMAND = ("TechNode", "demand_power@region2", "sink_use_equals")
"""Calliope builds no model without an input that varies over time, so the notebook's
demand is a series."""


LEGACY_PYPSA_FILES: Mapping[float, Path] = {
    3.0: BACKEND / "tests" / "fixtures" / "pypsa_legacy_snapshot_weightings.nc",
}
"""Each PyPSA file whose one `snapshots_weightings` variable holds the value it is keyed by,
the form PyPSA wrote before it split it into three."""
