from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from pathlib import Path

from pydantic import JsonValue
from tz_ps_testing.paths import BACKEND

from tests.acceptance.drivers.interfaces import Weighting

_FIRST_SNAPSHOT = "2030-01-01T00:00:00"


@dataclass(frozen=True)
class TemplateComponent:
    component_type: str
    name: str
    attributes: Mapping[str, object]


@dataclass(frozen=True)
class Reference:
    """What PyPSA answers for a template, solved by PyPSA alone."""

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


# Every reference value below was computed once with PyPSA 1.4.0 and HiGHS 1.15.1: the
# template built with `pypsa.Network.add`, its weightings set on `n.snapshot_weightings`,
# and solved with `n.optimize(solver_name="highs", **solve_params)`. The objective is
# `n.objective`, and each template's objective constant is 0. Each per-snapshot measure is
# its `n.statistics` call with `groupby_time=False`, `round=0` and `drop_zero=False`, times
# the snapshot weighting decision 6 of `docs/specs/2026-11-06-snapshot-weightings-design.md`
# gives it; `opex` is that for each of its `cost_types`, summed. A constrained objective
# adds the constraint through `extra_functionality` as linopy rows written by hand, each
# sum over snapshots weighted by the generators weighting. A derived value is its
# `n.statistics` call with `round=0`: `capacity_factor()` as it stands, and
# `curtailment(groupby_time=False)` times the generators weighting; a bus's mean price is
# `prices(weighting="time", round=0)`. A measure's mean is its `n.statistics` call with
# `groupby_time="mean"`, `round=0` and `drop_zero=False`.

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

TEMPLATES: Mapping[str, NetworkTemplate] = {
    "model energy": FileTemplate(
        "PyPSA",
        BACKEND / "tests" / "fixtures" / "pypsa_examples" / "model_energy.nc",
        reference=Reference(objective=8078135675.451242),
    ),
    "three-hourly expansion": _THREE_HOURLY_EXPANSION,
    "three-hourly CO2 limit": _THREE_HOURLY_CO2_LIMIT,
    "three-hourly maintenance": _THREE_HOURLY_MAINTENANCE,
    "three-hourly pipeline": _THREE_HOURLY_PIPELINE,
    "committable link": _COMMITTABLE_LINK,
    "unequal weightings": _UNEQUAL_WEIGHTINGS,
    "varying weightings": _VARYING_WEIGHTINGS,
    "national scale": FileTemplate(
        "Calliope", BACKEND / "tests" / "fixtures" / "calliope" / "national_scale.nc"
    ),
}

LEGACY_PYPSA_FILES: Mapping[float, Path] = {
    3.0: BACKEND / "tests" / "fixtures" / "pypsa_legacy_snapshot_weightings.nc",
}
"""Each PyPSA file whose one `snapshots_weightings` variable holds the value it is keyed by,
the form PyPSA wrote before it split it into three."""
