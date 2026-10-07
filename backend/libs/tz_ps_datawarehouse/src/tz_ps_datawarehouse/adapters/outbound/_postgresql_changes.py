"""What each form of ``update`` content changes against its parent's live rows.

Only a whole model reads the parent's numbers, because it holds its own to compare them
with. Every other form names the parent's rows by key, so no number becomes a Python
object."""

from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_models import NetworkKey, NetworkModel, NetworkStatus, VersionId

from tz_ps_datawarehouse.adapters.outbound._postgresql_lineage import VersionAt
from tz_ps_datawarehouse.adapters.outbound._postgresql_saves import (
    Change,
    VersionFields,
    build_change,
    read_live_keys,
    read_live_rows,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_series import SlicedSeries
from tz_ps_datawarehouse.adapters.outbound._postgresql_values import build_network_content
from tz_ps_datawarehouse.adapters.outbound._series_codec import build_document_with_kept_timesteps
from tz_ps_datawarehouse.warehouse import (
    SeriesChange,
    SolveResult,
    TimestepsChange,
    build_network_as_written,
)


@dataclass(frozen=True)
class UpdateRequest:
    key: NetworkKey
    content: NetworkModel | SolveResult | SeriesChange | TimestepsChange | None
    title: str
    status: NetworkStatus | None
    description: str
    expected_version_id: VersionId | None
    restored_from: VersionId | None


def build_fields(document: dict[str, Any], title: str, description: str) -> VersionFields:
    return VersionFields(
        title=title,
        description=description,
        created_at=datetime.now(UTC),
        status=NetworkStatus(document["status"]),
        framework_name=document["framework_name"],
        network_description=document["description"],
        metadata=document["metadata"],
        timesteps=tuple(document["timesteps"]),
    )


async def build_model_change(
    connection: AsyncConnection, parent: VersionAt, request: UpdateRequest, network: NetworkModel
) -> tuple[Change, VersionFields]:
    written = build_network_as_written(request.key, network, request.status)
    document = written.model_dump(mode="json")
    live = await read_live_rows(connection, parent.lineage)
    change = build_change(live, build_network_content(document))
    return change, build_fields(document, request.title, request.description)


async def build_change_without_outputs(
    connection: AsyncConnection, parent: VersionAt, request: UpdateRequest
) -> tuple[Change, VersionFields]:
    live = await read_live_keys(connection, parent.lineage)
    return Change(removed_values=live.outputs), _build_cleared_fields(parent, request)


def _build_cleared_fields(parent: VersionAt, request: UpdateRequest) -> VersionFields:
    """The parent less its outputs, as ``document_without_results`` makes it: no metadata,
    and the status the caller names."""
    return VersionFields(
        title=request.title,
        description=request.description,
        created_at=datetime.now(UTC),
        status=request.status or NetworkStatus.NOT_RUN,
        framework_name=parent.row.framework_name,
        network_description=parent.row.network_description,
        metadata={},
        timesteps=tuple(parent.row.timesteps),
    )


async def build_sliced_change(
    connection: AsyncConnection, parent: VersionAt, request: UpdateRequest, sliced: TimestepsChange
) -> tuple[Change, VersionFields]:
    """Raises ValueError for indexes no slice can take, before anything is written."""
    axis = {"timesteps": list(parent.row.timesteps)}
    kept = build_document_with_kept_timesteps(axis, sliced.keep_indices)["timesteps"]
    live = await read_live_keys(connection, parent.lineage)
    copied = SlicedSeries(live.input_series, sliced.keep_indices)
    change = Change(removed_values=(*live.outputs, *live.input_series), copied_values=copied)
    return change, replace(_build_cleared_fields(parent, request), timesteps=tuple(kept))
