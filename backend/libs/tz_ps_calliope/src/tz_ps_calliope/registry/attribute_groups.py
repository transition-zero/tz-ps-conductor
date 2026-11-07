"""Hand-kept, because the registry does not say which group an attribute belongs to.

Each group lists its inputs and its outputs with no paired input in the order a client shows them.
"""

from typing import Final

from tz_ps_models import ParameterGroup

_NAMES_BY_GROUP: Final[dict[ParameterGroup, tuple[str, ...]]] = {
    ParameterGroup.BASICS: (
        "latitude",
        "longitude",
        "base_tech",
        "carrier_in",
        "carrier_out",
        "carrier_export",
        "link_from",
        "link_to",
        "distance",
    ),
    ParameterGroup.CAPACITY: (
        "cap_method",
        "flow_cap_max",
        "flow_cap_min",
        "flow_cap_max_systemwide",
        "flow_cap_min_systemwide",
        "flow_cap_per_unit",
        "flow_cap_per_storage_cap_max",
        "flow_cap_per_storage_cap_min",
        "storage_cap_max",
        "storage_cap_min",
        "storage_cap_per_unit",
        "source_cap_max",
        "source_cap_min",
        "source_cap_equals_flow_cap",
        "purchased_units_max",
        "purchased_units_min",
        "purchased_units_max_systemwide",
        "purchased_units_min_systemwide",
        "area_use_max",
        "area_use_min",
        "area_use_per_flow_cap",
        "available_area",
        "lifetime",
    ),
    ParameterGroup.COSTS: (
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
        "cost_export",
        "cost_source_use",
        "cost_depreciation_rate",
        "cost_interest_rate",
        "cost",
        "cost_investment",
        "cost_investment_annualised",
        "cost_operation_variable",
        "systemwide_levelised_cost",
        "total_levelised_cost",
    ),
    ParameterGroup.OPERATION: (
        "flow_out_eff",
        "flow_out_eff_per_distance",
        "flow_in_eff",
        "flow_in_eff_per_distance",
        "flow_out_parasitic_eff",
        "source_eff",
        "flow_out_min_relative",
        "flow_ramping",
        "source_use_max",
        "source_use_min",
        "source_use_equals",
        "source_unit",
        "sink_use_max",
        "sink_use_min",
        "sink_use_equals",
        "sink_unit",
        "export_max",
        "export_min",
        "one_way",
        "flow_out",
        "flow_in",
        "capacity_factor",
        "curtailment",
        "total_curtailment",
        "systemwide_capacity_factor",
        "total_generation",
    ),
    ParameterGroup.STORAGE: (
        "storage_initial",
        "storage_discharge_depth",
        "storage_loss",
        "cyclic_storage",
        "include_storage",
        "storage",
        "storage_inter_cluster",
        "storage_intra_cluster_max",
        "storage_intra_cluster_min",
    ),
    ParameterGroup.UNIT_COMMITMENT: (
        "integer_dispatch",
        "force_async_flow",
        "operating_units",
        "async_flow_switch",
        "available_flow_cap",
    ),
    ParameterGroup.MODEL_SETTINGS: (
        "mode",
        "objective",
        "math",
        "ensure_feasibility",
        "objective_cost_weights",
        "bigM",
    ),
    ParameterGroup.TIME: (
        "timestep_resolution",
        "timestep_weights",
        "timestep_cluster",
        "lookup_datestep_cluster",
        "lookup_datestep_last_cluster_timestep",
    ),
    ParameterGroup.SPORES: (
        "spores_score",
        "spores_slack",
        "spores_baseline_cost",
    ),
    ParameterGroup.RESULTS: (
        "unmet_demand",
        "unused_supply",
        "unmet_sum",
    ),
}

GROUP_BY_NAME: Final[dict[str, ParameterGroup]] = {
    name: group for group, names in _NAMES_BY_GROUP.items() for name in names
}

POSITION_BY_NAME: Final[dict[str, int]] = {
    name: position
    for position, name in enumerate(n for names in _NAMES_BY_GROUP.values() for n in names)
}

# An output sits straight after the first of these inputs its type declares, in that input's group.
PAIRED_INPUTS: Final[dict[str, tuple[str, ...]]] = {
    "flow_cap": ("flow_cap_max",),
    "storage_cap": ("storage_cap_max",),
    "source_cap": ("source_cap_max",),
    "area_use": ("area_use_max",),
    "purchased_units": ("purchased_units_max",),
    "cost_investment_flow_cap": ("cost_flow_cap",),
    "cost_investment_storage_cap": ("cost_storage_cap",),
    "cost_investment_source_cap": ("cost_source_cap",),
    "cost_investment_area_use": ("cost_area_use",),
    "cost_investment_purchase": ("cost_purchase",),
    "cost_operation_fixed": ("cost_om_annual",),
    "flow_out_inc_eff": ("flow_out_eff",),
    "flow_in_inc_eff": ("flow_in_eff",),
    "source_use": ("source_use_max",),
    "flow_export": ("export_max",),
    "spores_score_cumulative": ("spores_score",),
}
