"""Sienna networks the Sienna scenarios share. Defines no steps."""

from __future__ import annotations

import importlib
import json
from dataclasses import dataclass, field
from typing import Any

import tz_ps_sienna  # noqa: F401  (registers the framework, as discovery would)

from tz_ps_composer import ComponentModel, Network, Project

FRAMEWORK = "Sienna"
PROJECT = "sienna"
NETWORK = "c-sys"
SNAPSHOTS = ("2030-01-01T00:00:00", "2030-01-01T01:00:00")


@dataclass
class SiennaContext:
    network: Network | None = None
    error: Exception | None = None
    versions: list[str] = field(default_factory=list)
    given_id: object = None
    removed: ComponentModel | None = None
    carried: tuple[Any, ...] = ()
    document: dict[str, Any] = field(default_factory=dict)

    @property
    def held(self) -> Network:
        assert self.network is not None, "no Sienna network has been built"
        return self.network


def build_network(*, saved: bool) -> Network:
    network = Network(NETWORK, FRAMEWORK)
    network.set_time_axis(SNAPSHOTS, resolution="PT1H")
    if saved:
        Project.create(PROJECT)
        network.project_name = PROJECT
    return network


def build_thermal_cost(proportional_term: float) -> str:
    """A linear ThermalGenerationCost, as the canonical JSON the attribute holds."""
    cost = {
        "cost_type": "THERMAL",
        "fixed": 0.0,
        "shut_down": 0.0,
        "start_up": 0.0,
        "variable_operation_cost": {
            "variable_cost_type": "COST",
            "value_curve": {
                "curve_type": "INPUT_OUTPUT",
                "function_data": {
                    "function_type": "LINEAR",
                    "proportional_term": proportional_term,
                    "constant_term": 0.0,
                },
            },
        },
    }
    return json.dumps(cost, sort_keys=True, separators=(",", ":"))


def add_thermal_generator(network: Network, name: str, **attributes: Any) -> None:
    if network.find_component("ACBus", "north") is None:
        network.add_component("ACBus", "north", number=1)
    network.add_component(
        "ThermalStandard",
        name,
        bus="north",
        available=True,
        active_power=100.0,
        reactive_power=0.0,
        rating=400.0,
        base_power=100.0,
        power_units="NATURAL_UNITS",
        **attributes,
    )


def build_thermal_record(sienna_id: int, name: str, bus: int) -> dict[str, Any]:
    return {
        "id": sienna_id,
        "name": name,
        "available": True,
        "status": "ONLINE",
        "bus": bus,
        "active_power": 100.0,
        "reactive_power": 0.0,
        "rating": 400.0,
        "base_power": 100.0,
        "power_units": "NATURAL_UNITS",
    }


def build_document(components: dict[str, list[dict[str, Any]]], **carried: Any) -> dict[str, Any]:
    """A system document at the registry's schema version holding ``components``, with the
    other required tables empty unless ``carried`` names them."""
    return {
        "schema_version": "0.2.0",
        "name": "c-sys",
        "description": None,
        "frequency": 60.0,
        "components": components,
        "supplemental_attributes": [],
        "supplemental_attribute_associations": [],
        "plant_associations": [],
        "combined_cycle_associations": [],
        "service_associations": [],
        "time_series_associations": [],
        "time_series_storage_file": None,
        **carried,
    }


def import_document(document: dict[str, Any], *, saved: bool) -> Network:
    read_system = importlib.import_module("tz_ps_sienna.read_system").ReadSystem
    network = Network.import_network(FRAMEWORK, read_system(document=document), name=NETWORK)
    network.set_time_axis(SNAPSHOTS, resolution="PT1H")
    if saved:
        Project.create(PROJECT)
        network.project_name = PROJECT
        network.save(title="import")
    return network


def capture(context: SiennaContext, action: Any) -> None:
    try:
        action()
    except Exception as error:
        context.error = error
