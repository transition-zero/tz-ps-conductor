"""Hand-kept, because the registry does not say which inputs a modeller must look at.

A Tech's `base_tech` is a value on the component, not a type, so one list serves every
base_tech.
"""

from typing import Final

DEFAULT_INPUTS: Final[dict[str, tuple[str, ...]]] = {
    "Global": ("mode", "objective", "ensure_feasibility"),
    "Node": ("latitude", "longitude"),
    "TechNode": (
        "tech",
        "node",
        "flow_cap_max",
        "storage_cap_max",
        "lifetime",
        "source_use_max",
        "sink_use_equals",
        "cost_flow_cap",
        "cost_interest_rate",
    ),
    "Tech": (
        "base_tech",
        "carrier_in",
        "carrier_out",
        "link_from",
        "link_to",
        "flow_cap_max",
        "storage_cap_max",
        "lifetime",
        "source_use_max",
        "sink_use_equals",
        "flow_out_eff",
        "cost_flow_cap",
        "cost_flow_out",
        "cost_interest_rate",
    ),
}


def find_default_rank(type_name: str, name: str) -> int | None:
    ranked = DEFAULT_INPUTS.get(type_name, ())
    return ranked.index(name) + 1 if name in ranked else None
