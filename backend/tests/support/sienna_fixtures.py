"""Sienna systems the solve scenarios build, as the runtime's own suite builds them in
``backend/runtimes/sienna/test/support.jl``: records in component base on a 100 MVA base,
except storage, which is in natural units so its figures read straight off the document."""

from __future__ import annotations

import copy
from collections.abc import Mapping, Sequence
from typing import Any

import numpy as np

from tests.support.sienna_files import SiennaSystem

SCHEMA_VERSION = "0.2.0"
SERIES_FILE = "system.h5"
INITIAL_ENERGY_MWH = 10.0
STORAGE_EFFICIENCY = 0.95
STORAGE_POWER_MW = 20.0
STORAGE_CAPACITY_MWH = 100.0
SNAPSHOT_HOURS = {"PT1H": 1.0, "PT30M": 0.5}
IDENTICAL_GENERATORS_DEMAND_MW = (90.0, 150.0, 120.0)
IDENTICAL_GENERATOR_MW = 100.0
IDENTICAL_LINE_RATING_MW = 200.0
NORMALISED_PEAK_SNAPSHOT = 2
_PER_UNIT_FIELDS = ("active_power", "reactive_power", "rating")
_PER_UNIT_PAIRS = ("active_power_limits", "reactive_power_limits", "ramp_limits")


def _linear_cost(proportional: float) -> dict[str, Any]:
    linear = {"function_type": "LINEAR", "constant_term": 0.0, "proportional_term": proportional}
    return {
        "power_units": "NATURAL_UNITS",
        "variable_cost_type": "COST",
        "value_curve": {"curve_type": "INPUT_OUTPUT", "function_data": linear},
        "vom_cost": {
            "curve_type": "INPUT_OUTPUT",
            "function_data": {**linear, "proportional_term": 0.0},
        },
    }


def bus(sienna_id: int, name: str, bustype: str) -> dict[str, Any]:
    return {
        "id": sienna_id,
        "number": sienna_id,
        "name": name,
        "available": True,
        "bustype": bustype,
        "angle": 0.0,
        "magnitude": 1.0,
        "voltage_limits": {"min": 0.9, "max": 1.05},
        "base_voltage": 230.0,
    }


def arc(sienna_id: int, from_id: int, to_id: int) -> dict[str, Any]:
    return {"id": sienna_id, "from_id": from_id, "to_id": to_id}


def line(sienna_id: int, name: str, arc_id: int, rating: float) -> dict[str, Any]:
    return {
        "id": sienna_id,
        "name": name,
        "available": True,
        "active_power_flow": 0.0,
        "reactive_power_flow": 0.0,
        "arc": arc_id,
        "r": 0.001,
        "x": 0.01,
        "base_power": 100.0,
        "power_units": "COMPONENT_BASE",
        "b": {"from": 0.0, "to": 0.0},
        "g": {"from": 0.0, "to": 0.0},
        "rating": rating,
        "angle_limits": {"min": -0.7, "max": 0.7},
    }


def thermal(
    sienna_id: int, name: str, bus_id: int, max_pu: float, cost: float, *, min_pu: float = 0.0
) -> dict[str, Any]:
    return {
        "id": sienna_id,
        "name": name,
        "available": True,
        "status": "ONLINE",
        "commitment_mode": "COMMITTED",
        "bus": bus_id,
        "active_power": max_pu,
        "reactive_power": 0.0,
        "rating": max_pu * 1.25,
        "active_power_limits": {"min": min_pu, "max": max_pu},
        "reactive_power_limits": {"min": -max_pu, "max": max_pu},
        "ramp_limits": {"up": max_pu, "down": max_pu},
        "operation_cost": {
            "cost_type": "THERMAL",
            "fixed": 0.0,
            "start_up": 0.0,
            "shut_down": 0.0,
            "variable_operation_cost": _linear_cost(cost),
        },
        "base_power": 100.0,
        "power_units": "COMPONENT_BASE",
        "time_limits": {"up": 0.0, "down": 0.0},
        "prime_mover_type": "ST",
        "fuel": "COAL",
        "time_at_status": 600000.0,
    }


def load(sienna_id: int, name: str, bus_id: int, max_pu: float) -> dict[str, Any]:
    return {
        "id": sienna_id,
        "name": name,
        "available": True,
        "bus": bus_id,
        "active_power": max_pu,
        "reactive_power": 0.0,
        "base_power": 100.0,
        "power_units": "COMPONENT_BASE",
        "max_active_power": max_pu,
        "max_reactive_power": 0.0,
        "conformity": "UNDEFINED",
    }


def renewable_dispatch(
    sienna_id: int, name: str, bus_id: int, rating_pu: float, cost: float
) -> dict[str, Any]:
    return {
        "id": sienna_id,
        "name": name,
        "available": True,
        "bus": bus_id,
        "active_power": 0.0,
        "reactive_power": 0.0,
        "rating": rating_pu,
        "prime_mover_type": "WT",
        "reactive_power_limits": {"min": 0.0, "max": 0.0},
        "power_factor": 1.0,
        "operation_cost": {
            "cost_type": "RENEWABLE",
            "fixed": 0.0,
            "variable_operation_cost": _linear_cost(cost),
        },
        "base_power": 100.0,
        "power_units": "COMPONENT_BASE",
    }


def renewable_non_dispatch(
    sienna_id: int, name: str, bus_id: int, rating_pu: float
) -> dict[str, Any]:
    return {
        "id": sienna_id,
        "name": name,
        "available": True,
        "bus": bus_id,
        "active_power": 0.0,
        "reactive_power": 0.0,
        "rating": rating_pu,
        "prime_mover_type": "PVe",
        "power_factor": 1.0,
        "base_power": 100.0,
        "power_units": "COMPONENT_BASE",
    }


def hydro_dispatch(
    sienna_id: int, name: str, bus_id: int, max_pu: float, cost: float
) -> dict[str, Any]:
    return {
        "id": sienna_id,
        "name": name,
        "available": True,
        "bus": bus_id,
        "active_power": max_pu,
        "reactive_power": 0.0,
        "rating": max_pu,
        "prime_mover_type": "HY",
        "active_power_limits": {"min": 0.0, "max": max_pu},
        "reactive_power_limits": {"min": -max_pu, "max": max_pu},
        "ramp_limits": {"up": max_pu, "down": max_pu},
        "time_limits": {"up": 0.0, "down": 0.0},
        "base_power": 100.0,
        "power_units": "COMPONENT_BASE",
        "status": "ONLINE",
        "time_at_status": 600000.0,
        "operation_cost": {
            "cost_type": "HYDRO_GEN",
            "fixed": 0.0,
            "variable_operation_cost": _linear_cost(cost),
        },
    }


def storage(
    sienna_id: int,
    name: str,
    bus_id: int,
    *,
    capacity_mwh: float,
    initial_mwh: float,
    charge_mw: float,
    discharge_mw: float,
    efficiency: float,
) -> dict[str, Any]:
    return {
        "id": sienna_id,
        "name": name,
        "available": True,
        "bus": bus_id,
        "prime_mover_type": "BA",
        "storage_technology_type": "OTHER_CHEM",
        "storage_capacity": capacity_mwh,
        "energy_units": "MWH",
        "storage_level_limits": {"min": 0.0, "max": 1.0},
        "initial_storage_capacity_level": initial_mwh / capacity_mwh,
        "rating": max(charge_mw, discharge_mw),
        "active_power": 0.0,
        "input_active_power_limits": {"min": 0.0, "max": charge_mw},
        "output_active_power_limits": {"min": 0.0, "max": discharge_mw},
        "efficiency": {"in": efficiency, "out": efficiency},
        "reactive_power": 0.0,
        "base_power": 100.0,
        "power_units": "NATURAL_UNITS",
        "operation_cost": {
            "cost_type": "STORAGE",
            "fixed": 0.0,
            "start_up": 0.0,
            "shut_down": 0.0,
            "energy_shortage_cost": 0.0,
            "energy_surplus_cost": 0.0,
        },
        "conversion_factor": 1.0,
        "storage_target": 0.0,
        "cycle_limits": 10000,
        "self_discharge": 0.0,
        "standing_loss": 0.0,
    }


def transformer_circuit(sienna_id: int, arc_id: int, rating: float) -> dict[str, Any]:
    return {
        "id": sienna_id,
        "available": True,
        "arc": arc_id,
        "tap": 1.0,
        "alpha": 0.0,
        "parameter_units": "COMPONENT_BASE",
        "r": 0.002,
        "x": 0.05,
        "control_objective": "UNDEFINED",
        "regulated_bus_number": 0,
        "number_of_tap_positions": 33,
        "rating": rating,
        "active_power_flow": 0.0,
        "reactive_power_flow": 0.0,
        "base_power": 100.0,
        "power_units": "COMPONENT_BASE",
        "base_voltage_primary": 230.0,
        "base_voltage_secondary": 230.0,
    }


def two_winding_transformer(sienna_id: int, name: str, circuit_id: int) -> dict[str, Any]:
    return {
        "id": sienna_id,
        "name": name,
        "circuit": circuit_id,
        "admittance_units": "COMPONENT_BASE",
        "magnetizing_shunt": {"real": 0.0, "imag": 0.0},
        "shunt_location": "PRIMARY",
    }


def build_system(
    components: Mapping[str, list[dict[str, Any]]],
    series: Mapping[tuple[str, str], Sequence[float]],
    *,
    resolution: str = "PT1H",
    frequency: float = 60.0,
) -> SiennaSystem:
    """``series`` gives each component, by type and name, its ``max_active_power`` series."""
    document: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "name": "fixture",
        "description": None,
        "frequency": frequency,
        "components": copy.deepcopy(dict(components)),
        "supplemental_attributes": [],
        "supplemental_attribute_associations": [],
        "plant_associations": [],
        "combined_cycle_associations": [],
        "service_associations": [],
        "time_series_associations": [],
        "time_series_storage_file": SERIES_FILE if series else None,
        "ext": {},
    }
    system = SiennaSystem(document)
    for (component_type, name), values in series.items():
        owner = system.find_record(component_type, name)
        system.add_series(
            owner,
            component_type,
            "max_active_power",
            np.asarray(values, dtype=np.float64),
            resolution=resolution,
        )
    return system


def _two_buses(rating_pu: float = 2.0) -> dict[str, list[dict[str, Any]]]:
    return {
        "ACBus": [bus(1, "north", "REF"), bus(2, "south", "PV")],
        "Arc": [arc(3, 1, 2)],
        "Line": [line(4, "north-south", 3, rating_pu)],
    }


def build_terminal_state_system() -> SiennaSystem:
    """In the first hour the unit meets the 50 MW demand exactly, so the battery can neither
    charge nor need to discharge; in the second the demand is 9.5 MW above the unit's limit,
    which only the battery's 10 MWh, discharged at 0.95, can meet."""
    components = {
        **_two_buses(),
        "ThermalStandard": [thermal(5, "unit", 1, 0.5, 10.0)],
        "PowerLoad": [load(6, "city", 1, 1.0)],
        "EnergyReservoirStorage": [
            storage(
                7,
                "battery",
                1,
                capacity_mwh=STORAGE_CAPACITY_MWH,
                initial_mwh=INITIAL_ENERGY_MWH,
                charge_mw=STORAGE_POWER_MW,
                discharge_mw=STORAGE_POWER_MW,
                efficiency=STORAGE_EFFICIENCY,
            )
        ],
    }
    return build_system(components, {("PowerLoad", "city"): [0.5, 0.595]})


def build_oversupply_system() -> SiennaSystem:
    """The unit must run at 50 MW or more, and the demand falls to 30 MW in the second
    snapshot."""
    components = {
        **_two_buses(),
        "ThermalStandard": [thermal(5, "base", 1, 1.0, 10.0, min_pu=0.5)],
        "PowerLoad": [load(6, "city", 2, 1.0)],
    }
    return build_system(components, {("PowerLoad", "city"): [0.8, 0.3, 0.8]})


def build_identical_generators_system() -> SiennaSystem:
    """Two units alike in every way at one bus, so the optimum does not say how they share
    the demand."""
    components = {
        **_two_buses(IDENTICAL_LINE_RATING_MW / 100.0),
        "ThermalStandard": [
            thermal(5, "twin-a", 1, IDENTICAL_GENERATOR_MW / 100.0, 20.0),
            thermal(6, "twin-b", 1, IDENTICAL_GENERATOR_MW / 100.0, 20.0),
        ],
        "PowerLoad": [load(7, "city", 2, 1.5)],
    }
    shares = [demand / 150.0 for demand in IDENTICAL_GENERATORS_DEMAND_MW]
    return build_system(components, {("PowerLoad", "city"): shares})


def build_constant_load_system(resolution: str) -> SiennaSystem:
    snapshots = int(24 / SNAPSHOT_HOURS[resolution])
    components = {
        **_two_buses(),
        "ThermalStandard": [thermal(5, "unit", 1, 2.0, 10.0)],
        "PowerLoad": [load(6, "city", 1, 1.0)],
    }
    return build_system(
        components, {("PowerLoad", "city"): [1.0] * snapshots}, resolution=resolution
    )


def build_normalised_renewable_system(capacity_mw: int) -> SiennaSystem:
    """Free wind beside a costly unit and a 300 MW demand, so the wind runs at whatever its
    series allows."""
    components = {
        **_two_buses(5.0),
        "RenewableDispatch": [renewable_dispatch(5, "wind", 1, capacity_mw / 100.0, 0.0)],
        "ThermalStandard": [thermal(6, "backup", 1, 5.0, 50.0)],
        "PowerLoad": [load(7, "city", 2, 3.0)],
    }
    series = {
        ("RenewableDispatch", "wind"): [0.2, 0.5, 0.8, 0.4],
        ("PowerLoad", "city"): [1.0, 1.0, 1.0, 1.0],
    }
    return build_system(components, series)


def scale_loads(system: SiennaSystem, factor: float) -> SiennaSystem:
    for record in system.list_records("PowerLoad"):
        record["max_active_power"] *= factor
        record["active_power"] *= factor
    return system


def rebase_thermal_units(system: SiennaSystem, base_power: float) -> SiennaSystem:
    """Each thermal unit's per-unit values restated on ``base_power``, so every MW figure is
    as it was."""
    for record in system.list_records("ThermalStandard"):
        factor = record["base_power"] / base_power
        record["base_power"] = base_power
        for name in _PER_UNIT_FIELDS:
            record[name] *= factor
        for name in _PER_UNIT_PAIRS:
            if record.get(name) is not None:
                record[name] = {key: value * factor for key, value in record[name].items()}
    return system


def add_carried_dynamics_and_forecast(system: SiennaSystem) -> SiennaSystem:
    """A dynamic converter, and a Deterministic forecast of a load, neither of which takes
    part in the dispatch."""
    converter = {"id": system.build_with_new_id(), "rated_voltage": 690.0, "rated_current": 100.0}
    system.list_records("AverageConverter").append(converter)
    system.add_series(
        system.find_record("PowerLoad", "Bus2"),
        "PowerLoad",
        "forecast_max_active_power",
        np.linspace(0.1, 2.4, 24).reshape(12, 2),
        series_type="Deterministic",
        horizon="PT12H",
        interval="PT12H",
        count=2,
    )
    return system


def build_storage_system(resolution: str, *, snapshots: int = 6) -> SiennaSystem:
    """Two buses. Wind at the first bus is free and exceeds the load in the first snapshots,
    so the battery charges; the load at the second bus then outgrows the costly generator,
    so the battery must discharge."""
    components = {
        "ACBus": [bus(1, "north", "REF"), bus(2, "south", "PV")],
        "Arc": [arc(3, 1, 2)],
        "Line": [line(4, "north-south", 3, 2.0)],
        "ThermalStandard": [thermal(5, "peaker", 2, 0.3, 50.0)],
        "RenewableDispatch": [renewable_dispatch(6, "wind", 1, 0.6, 0.0)],
        "PowerLoad": [load(7, "city", 2, 0.5)],
        "EnergyReservoirStorage": [
            storage(
                8,
                "battery",
                2,
                capacity_mwh=100.0,
                initial_mwh=INITIAL_ENERGY_MWH,
                charge_mw=20.0,
                discharge_mw=20.0,
                efficiency=STORAGE_EFFICIENCY,
            )
        ],
    }
    wind = [1.0, 1.0, 0.8, 0.1, 0.0, 0.0][:snapshots]
    city = [0.2, 0.3, 0.6, 1.0, 1.0, 0.9][:snapshots]
    series = {("RenewableDispatch", "wind"): wind, ("PowerLoad", "city"): city}
    return build_system(components, series, resolution=resolution)


def build_every_type_system() -> SiennaSystem:
    """Three buses holding every modelled type that has an output, with a transformer
    between the second and the third."""
    components = {
        "ACBus": [bus(3, "plant", "REF"), bus(4, "hub", "PV"), bus(5, "town", "PV")],
        "Arc": [arc(6, 3, 4), arc(7, 4, 5)],
        "Line": [line(8, "plant-hub", 6, 3.0)],
        "TransformerCircuit": [transformer_circuit(9, 7, 3.0)],
        "TwoWindingTransformer": [two_winding_transformer(10, "hub-town", 9)],
        "ThermalStandard": [thermal(11, "coal", 3, 1.0, 30.0)],
        "HydroDispatch": [hydro_dispatch(12, "river", 3, 0.4, 5.0)],
        "RenewableDispatch": [renewable_dispatch(13, "wind", 4, 0.5, 0.0)],
        "RenewableNonDispatch": [renewable_non_dispatch(14, "rooftop", 5, 0.1)],
        "PowerLoad": [load(15, "houses", 5, 1.2)],
        "EnergyReservoirStorage": [
            storage(
                16,
                "battery",
                5,
                capacity_mwh=20.0,
                initial_mwh=10.0,
                charge_mw=10.0,
                discharge_mw=10.0,
                efficiency=0.9,
            )
        ],
    }
    series = {
        ("HydroDispatch", "river"): [1.0, 0.5, 0.5, 1.0],
        ("RenewableDispatch", "wind"): [0.2, 1.0, 0.6, 0.0],
        ("RenewableNonDispatch", "rooftop"): [0.0, 1.0, 1.0, 0.0],
        ("PowerLoad", "houses"): [0.6, 0.8, 1.0, 0.7],
    }
    return build_system(components, series)
