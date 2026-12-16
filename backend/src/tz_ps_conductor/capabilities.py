from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from enum import StrEnum

from tz_ps_ports import NetworkFileFormat

from tz_ps_conductor.network_file_formats import can_export, can_import_over_http


class CapabilityReason(StrEnum):
    """A client matches on the value, so a member's value never changes."""

    CONFIGURED = "configured"
    GIT_NOT_INSTALLED = "git-not-installed"
    INVALID_CONFIG = "invalid-config"
    STORAGE_KEEPS_NO_MEASURES = "storage-keeps-no-measures"
    WORKFLOW_ENGINE_NOT_INSTALLED = "workflow-engine-not-installed"


@dataclass(frozen=True)
class Capability:
    is_available: bool
    reason: CapabilityReason
    detail: str


@dataclass(frozen=True)
class SupportedFileFormat:
    format: str
    framework: str
    title: str
    file_extension: str
    can_import: bool
    can_export: bool


@dataclass(frozen=True)
class NetworkFilesCapability(Capability):
    formats: tuple[SupportedFileFormat, ...]


@dataclass(frozen=True)
class McpServerCapability(Capability):
    allows_deletes: bool
    """Whether the server offers an agent the tools that delete what no version brings
    back. False whenever the server does not serve MCP."""


@dataclass(frozen=True)
class NetworkDimensionsCapability(Capability):
    max_labels: int


@dataclass(frozen=True)
class Capabilities:
    """Each capability is named for what a user can do, never for the adapter behind it."""

    network_history: Capability
    run_measures: Capability
    network_files: NetworkFilesCapability
    workflow_runs: Capability
    mcp_server: McpServerCapability
    network_dimensions: NetworkDimensionsCapability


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


def build_network_dimensions(max_labels: int) -> NetworkDimensionsCapability:
    return NetworkDimensionsCapability(
        True,
        CapabilityReason.CONFIGURED,
        f"A dimension of a network on this server takes {max_labels} labels at most.",
        max_labels,
    )


def build_mcp_server_capability(
    serves_mcp: bool,
    own_port: int | None = None,
    failure: str | None = None,
    allows_deletes: bool = False,
) -> McpServerCapability:
    """``own_port`` is set when MCP is configured to listen apart from the API, as in the
    Docker image, which takes ``mcp.enabled`` from the data folder's ``config.json``.
    ``failure`` is the error that turned MCP off at start-up. ``allows_deletes`` is
    ``mcp.allow_deletes``, and is answered only while the server serves MCP."""
    if failure is not None:
        return McpServerCapability(
            False,
            CapabilityReason.INVALID_CONFIG,
            f"This server does not serve MCP, because its start failed: {failure}",
            False,
        )
    if serves_mcp:
        where = "" if own_port is None else f" on port {own_port}"
        return McpServerCapability(
            True,
            CapabilityReason.CONFIGURED,
            f"This server serves MCP at /api/mcp{where}.",
            allows_deletes,
        )
    remedy = (
        "Set mcp.enabled to true and serve on a loopback host."
        if own_port is None
        else "Set mcp.enabled to true in config.json in the data folder, and restart."
    )
    return McpServerCapability(
        False, CapabilityReason.CONFIGURED, f"This server does not serve MCP. {remedy}", False
    )


def build_network_files(formats: Iterable[NetworkFileFormat]) -> NetworkFilesCapability:
    """Lists every installed format, including one the server can neither import nor export,
    so a client can tell a file it refuses from a file nothing reads."""
    supported = tuple(map(_build_supported_file_format, formats))
    if any(found.can_import or found.can_export for found in supported):
        return NetworkFilesCapability(
            True,
            CapabilityReason.CONFIGURED,
            "This server installs these network file formats.",
            supported,
        )
    return NetworkFilesCapability(
        False,
        CapabilityReason.CONFIGURED,
        "This server reads and writes no network files. Install a file package for "
        "the framework you use.",
        supported,
    )


def _build_supported_file_format(file_format: NetworkFileFormat) -> SupportedFileFormat:
    return SupportedFileFormat(
        format=file_format.format,
        framework=file_format.framework,
        title=file_format.title,
        file_extension=file_format.file_extension,
        can_import=can_import_over_http(file_format),
        can_export=can_export(file_format),
    )


def build_workflow_runs(has_an_engine: bool) -> Capability:
    if has_an_engine:
        return Capability(
            True,
            CapabilityReason.CONFIGURED,
            "This server shows workflow runs, and starts them with the steps that it installs.",
        )
    return Capability(
        False,
        CapabilityReason.WORKFLOW_ENGINE_NOT_INSTALLED,
        "This server installs no workflow engine, so a run that starts here waits and never "
        "runs. Install the 'tz-ps-workflow' package, or read the server log for the error "
        "that stopped an installed engine from loading.",
    )
