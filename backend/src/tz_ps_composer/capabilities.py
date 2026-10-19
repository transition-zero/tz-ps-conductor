from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum


class CapabilityReason(StrEnum):
    """A client matches on the value, so a member's value never changes."""

    CONFIGURED = "configured"
    GIT_NOT_INSTALLED = "git-not-installed"


@dataclass(frozen=True)
class Capability:
    is_available: bool
    reason: CapabilityReason
    detail: str


@dataclass(frozen=True)
class Capabilities:
    """Each capability is named for what a user can do, never for the adapter behind it."""

    network_history: Capability


def build_network_history(keeps_history: bool, reason: CapabilityReason) -> Capability:
    if keeps_history:
        return Capability(
            True,
            CapabilityReason.CONFIGURED,
            "This storage keeps every version of each network.",
        )
    if reason is CapabilityReason.GIT_NOT_INSTALLED:
        return Capability(
            False,
            reason,
            "git is not on the path. Install git, or set storage.warehouse_kind.",
        )
    return Capability(
        False,
        CapabilityReason.CONFIGURED,
        "This storage keeps only the current version of each network.",
    )
