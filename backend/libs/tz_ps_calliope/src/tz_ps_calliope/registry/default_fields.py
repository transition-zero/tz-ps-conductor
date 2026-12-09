"""One list serves every base_tech, because base_tech is a value, not a type."""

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
        "source_use_equals",
        "sink_use_equals",
        "flow_out_eff",
        "cost_flow_cap",
        "cost_storage_cap",
        "cost_flow_out",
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
        "source_use_equals",
        "sink_use_equals",
        "flow_out_eff",
        "cost_flow_cap",
        "cost_storage_cap",
        "cost_flow_out",
        "cost_interest_rate",
    ),
}


def find_default_rank(type_name: str, name: str) -> int | None:
    ranked = DEFAULT_INPUTS.get(type_name, ())
    return ranked.index(name) + 1 if name in ranked else None
