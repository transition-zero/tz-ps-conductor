from __future__ import annotations

from collections.abc import Mapping
from typing import Final

from tz_ps_models import ParameterGroup

_G = ParameterGroup

INPUTS: Final[Mapping[ParameterGroup, tuple[str, ...]]] = {
    _G.BASICS: (
        "base_tech",
        "carrier_in",
        "carrier_out",
        "carrier_export",
        "link_from",
        "link_to",
        "one_way",
        "distance",
        "latitude",
        "longitude",
        "active",
    ),
    _G.CAPACITY: (
        "cap_method",
        "flow_cap_max",
        "flow_cap_min",
        "flow_cap_max_systemwide",
        "flow_cap_min_systemwide",
        "flow_cap_per_unit",
        "purchased_units_max",
        "purchased_units_min",
        "purchased_units_max_systemwide",
        "purchased_units_min_systemwide",
        "source_cap_max",
        "source_cap_min",
        "source_cap_equals_flow_cap",
        "area_use_max",
        "area_use_min",
        "area_use_per_flow_cap",
        "available_area",
        "lifetime",
    ),
    _G.COSTS: (
        "cost_flow_cap",
        "cost_flow_cap_per_distance",
        "cost_storage_cap",
        "cost_source_cap",
        "cost_area_use",
        "cost_purchase",
        "cost_purchase_per_distance",
        "cost_om_annual",
        "cost_om_annual_investment_fraction",
        "cost_flow_in",
        "cost_flow_out",
        "cost_source_use",
        "cost_export",
        "cost_interest_rate",
        "cost_depreciation_rate",
    ),
    _G.OPERATION: (
        "flow_in_eff",
        "flow_in_eff_per_distance",
        "flow_out_eff",
        "flow_out_eff_per_distance",
        "flow_out_parasitic_eff",
        "flow_out_min_relative",
        "flow_ramping",
        "source_eff",
        "source_unit",
        "source_use_max",
        "source_use_min",
        "source_use_equals",
        "sink_unit",
        "sink_use_max",
        "sink_use_min",
        "sink_use_equals",
        "export_max",
        "export_min",
        "force_async_flow",
    ),
    _G.STORAGE: (
        "include_storage",
        "storage_cap_max",
        "storage_cap_min",
        "storage_cap_per_unit",
        "flow_cap_per_storage_cap_max",
        "flow_cap_per_storage_cap_min",
        "storage_initial",
        "storage_loss",
        "storage_discharge_depth",
        "cyclic_storage",
    ),
    _G.UNIT_COMMITMENT: ("integer_dispatch",),
    _G.MODEL_SETTINGS: (
        "mode",
        "objective",
        "objective_cost_weights",
        "ensure_feasibility",
        "bigM",
        "math",
    ),
    _G.TIME: (
        "timestep_resolution",
        "timestep_weights",
        "timestep_cluster",
        "cluster_first_timestep",
        "lookup_cluster_last_timestep",
        "lookup_datestep_cluster",
        "lookup_datestep_last_cluster_timestep",
    ),
    _G.SPORES: ("spores_baseline_cost", "spores_score", "spores_slack"),
}

PAIRED_INPUTS: Final[Mapping[str, str]] = {
    "flow_cap": "flow_cap_max",
    "purchased_units": "purchased_units_max",
    "source_cap": "source_cap_max",
    "area_use": "area_use_max",
    "cost_investment_flow_cap": "cost_flow_cap",
    "cost_investment_storage_cap": "cost_storage_cap",
    "cost_investment_source_cap": "cost_source_cap",
    "cost_investment_area_use": "cost_area_use",
    "cost_investment_purchase": "cost_purchase",
    "cost_operation_fixed": "cost_om_annual",
    "storage_cap": "storage_cap_max",
    "flow_in_inc_eff": "flow_in_eff",
    "flow_out_inc_eff": "flow_out_eff",
    "source_use": "source_use_max",
    "flow_export": "export_max",
    "async_flow_switch": "force_async_flow",
    "spores_baseline_cost_tracked": "spores_baseline_cost",
    "spores_score_cumulative": "spores_score",
}

UNPAIRED_OUTPUTS: Final[Mapping[ParameterGroup, tuple[str, ...]]] = {
    _G.CAPACITY: ("available_flow_cap", "capacity_factor", "systemwide_capacity_factor"),
    _G.COSTS: (
        "cost",
        "cost_investment",
        "cost_investment_annualised",
        "cost_operation_variable",
        "systemwide_levelised_cost",
        "total_levelised_cost",
    ),
    _G.OPERATION: ("flow_in", "flow_out"),
    _G.STORAGE: (
        "storage",
        "storage_inter_cluster",
        "storage_intra_cluster_max",
        "storage_intra_cluster_min",
    ),
    _G.UNIT_COMMITMENT: ("operating_units",),
    _G.RESULTS: (
        "curtailment",
        "total_curtailment",
        "total_generation",
        "unmet_demand",
        "unmet_sum",
        "unused_supply",
    ),
}

IDENTITY_GROUP: Final = ParameterGroup.BASICS


def _build_group_by_name() -> dict[str, ParameterGroup]:
    groups = {name: group for group, names in INPUTS.items() for name in names}
    for output, source in PAIRED_INPUTS.items():
        groups[output] = groups[source]
    for group, names in UNPAIRED_OUTPUTS.items():
        groups.update(dict.fromkeys(names, group))
    return groups


def _build_order() -> tuple[str, ...]:
    pairs: dict[str, list[str]] = {}
    for output, source in sorted(PAIRED_INPUTS.items()):
        pairs.setdefault(source, []).append(output)
    ordered: list[str] = []
    for group in ParameterGroup:
        for name in INPUTS.get(group, ()):
            ordered.append(name)
            ordered.extend(pairs.get(name, ()))
        ordered.extend(UNPAIRED_OUTPUTS.get(group, ()))
    return tuple(ordered)


GROUP_BY_NAME: Final = _build_group_by_name()
ORDER: Final = {name: position for position, name in enumerate(_build_order())}
