from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

from tz_ps_testing.paths import BACKEND

_FIRST_SNAPSHOT = "2030-01-01T00:00:00"


@dataclass(frozen=True)
class TemplateComponent:
    component_type: str
    name: str
    attributes: Mapping[str, object]


@dataclass(frozen=True)
class BuiltTemplate:
    framework: str
    snapshots: int
    spacing_hours: int
    components: tuple[TemplateComponent, ...]
    weightings: Mapping[str, float] = field(default_factory=dict)


@dataclass(frozen=True)
class FileTemplate:
    framework: str
    path: Path


NetworkTemplate = BuiltTemplate | FileTemplate


def build_snapshots(count: int, spacing_hours: int) -> list[str]:
    first = datetime.fromisoformat(_FIRST_SNAPSHOT)
    return [(first + timedelta(hours=spacing_hours * index)).isoformat() for index in range(count)]


_THREE_HOURLY_EXPANSION = BuiltTemplate(
    framework="PyPSA",
    snapshots=8,
    spacing_hours=3,
    weightings={"objective": 3, "generators": 3, "stores": 3},
    components=(
        TemplateComponent("Bus", "electricity", {}),
        TemplateComponent(
            "Load", "demand", {"bus": "electricity", "p_set": [50, 60, 70, 80, 90, 80, 70, 60]}
        ),
        TemplateComponent(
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
        ),
        TemplateComponent(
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
        ),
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
    ),
)

TEMPLATES: Mapping[str, NetworkTemplate] = {
    "model energy": FileTemplate(
        "PyPSA", BACKEND / "tests" / "fixtures" / "pypsa_examples" / "model_energy.nc"
    ),
    "three-hourly expansion": _THREE_HOURLY_EXPANSION,
    "national scale": FileTemplate(
        "Calliope", BACKEND / "tests" / "fixtures" / "calliope" / "national_scale.nc"
    ),
}

LEGACY_PYPSA_FILES: Mapping[float, Path] = {
    3.0: BACKEND / "tests" / "fixtures" / "pypsa_legacy_snapshot_weightings.nc",
}
"""Each PyPSA file whose one `snapshots_weightings` variable holds the value it is keyed by,
the form PyPSA wrote before it split it into three."""
