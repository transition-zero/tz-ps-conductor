from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum

from tz_ps_models import RunRetention


class CapabilityReason(StrEnum):
    """A client matches on the value, so a member's value never changes."""

    CONFIGURED = "configured"
    GIT_NOT_INSTALLED = "git-not-installed"
    STORAGE_KEEPS_NO_MEASURES = "storage-keeps-no-measures"
    WORKFLOW_ENGINE_NOT_INSTALLED = "workflow-engine-not-installed"
    FREE_PLAN = "free-plan"
    PAID_PLAN = "paid-plan"


@dataclass(frozen=True)
class Capability:
    is_available: bool
    reason: CapabilityReason
    detail: str


@dataclass(frozen=True)
class Capabilities:
    """Each capability is named for what a user can do, never for the adapter behind it."""

    network_history: Capability
    run_measures: Capability
    workflow_runs: Capability
    run_history: Capability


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
            "git is not installed. Install git, or set storage.warehouse_kind.",
        )
    return Capability(
        False,
        CapabilityReason.CONFIGURED,
        "This storage keeps only the current version of each network.",
    )


def build_run_history(retention: RunRetention) -> Capability:
    days = retention.kept_for.days
    if retention.keeps_earlier_runs:
        return Capability(
            True,
            CapabilityReason.PAID_PLAN,
            f"This plan keeps every run of each workflow, for {days} days.",
        )
    return Capability(
        False,
        CapabilityReason.FREE_PLAN,
        f"The free plan keeps only the latest run of each workflow, for {days} days.",
    )


def build_run_measures(keeps_run_values: bool) -> Capability:
    if keeps_run_values:
        return Capability(
            True,
            CapabilityReason.CONFIGURED,
            "This storage keeps the measures each run computes.",
        )
    return Capability(
        False,
        CapabilityReason.STORAGE_KEEPS_NO_MEASURES,
        "This storage does not keep the measures a run computes. Set "
        "storage.warehouse_kind to GIT or NON_VERSIONED to keep them.",
    )


def build_workflow_runs(has_an_engine: bool) -> Capability:
    """One capability for the read and the start: both need the engine, so no server can
    show a run and not start one (decision 8 of #1439)."""
    if has_an_engine:
        return Capability(
            True,
            CapabilityReason.CONFIGURED,
            "This server shows workflow runs, and starts them with the steps that it installs.",
        )
    return Capability(
        False,
        CapabilityReason.WORKFLOW_ENGINE_NOT_INSTALLED,
        "This server installs no workflow engine, so it neither shows nor starts workflow "
        "runs. Install the 'tz-ps-workflow' package.",
    )
