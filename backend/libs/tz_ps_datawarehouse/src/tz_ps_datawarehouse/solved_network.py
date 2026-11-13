"""A solve written into a handover in place of a version, by the rules the warehouse
authors a run's version by, and a network held in memory written into a handover and read
back. Each handover is in the format of an input handover, so a later solve can read it."""

from __future__ import annotations

from tz_ps_models import NetworkModel, NetworkStatus, document_without_results
from tz_ps_models.values import MetadataValue
from tz_ps_ports import NetworkHandover

from tz_ps_datawarehouse.adapters.outbound._handover_codec import (
    HANDOVER_INLINE_LIMIT,
    read_network_from_handover,
    read_topology,
    write_metadata_entry,
    write_network_into_handover,
    write_version_into_handover,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    ParquetSeriesReader,
    build_version_to_write,
    build_version_with_incoming_series,
)
from tz_ps_datawarehouse.adapters.outbound._solved_document import (
    ChangedInputsReader,
    build_document_with_changed_inputs,
    build_solved_document,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

_STATUS = "status"

_METADATA = "metadata"


class SolvedNetworkWriter:
    def __init__(self, limits: DuckdbLimits) -> None:
        self._limits = limits

    def write_solved_network(
        self, parent: NetworkHandover, solved: NetworkHandover, target: NetworkHandover
    ) -> None:
        """``parent`` carrying what the solve wrote to ``solved``, into ``target``."""
        document = build_solved_document(read_topology(parent), read_topology(solved))
        version = build_version_with_incoming_series(
            build_version_to_write(document, HANDOVER_INLINE_LIMIT),
            ParquetSeriesReader(solved.series, self._limits, HANDOVER_INLINE_LIMIT),
        )
        write_version_into_handover(parent, version, target, self._limits)

    def write_changed_inputs(
        self, parent: NetworkHandover, solved: NetworkHandover, target: NetworkHandover
    ) -> None:
        """``parent`` without its results, carrying the inputs the solve wrote to ``solved``,
        into ``target``."""
        parent_document = read_topology(parent)
        document = build_document_with_changed_inputs(parent_document, read_topology(solved))
        reader = ChangedInputsReader(
            ParquetSeriesReader(solved.series, self._limits, HANDOVER_INLINE_LIMIT),
            str(parent_document["framework_name"]),
        )
        version = build_version_with_incoming_series(
            build_version_to_write(document, HANDOVER_INLINE_LIMIT), reader
        )
        write_version_into_handover(parent, version, target, self._limits)

    def write_network_without_results(
        self, parent: NetworkHandover, target: NetworkHandover, status: NetworkStatus
    ) -> None:
        document = {**document_without_results(read_topology(parent)), _STATUS: status.value}
        version = build_version_to_write(document, HANDOVER_INLINE_LIMIT)
        write_version_into_handover(parent, version, target, self._limits)


def read_handover_metadata(handover: NetworkHandover) -> dict[str, MetadataValue]:
    return dict(read_topology(handover).get(_METADATA) or {})


def write_handover_metadata_entry(
    handover: NetworkHandover, name: str, value: MetadataValue
) -> None:
    write_metadata_entry(handover, name, value)


def write_network_handover(
    model: NetworkModel, handover: NetworkHandover, limits: DuckdbLimits
) -> None:
    write_network_into_handover(model, handover, limits)


def read_network_handover(handover: NetworkHandover, limits: DuckdbLimits) -> NetworkModel:
    """Loads on whatever framework the handover names, as a warehouse read does."""
    return read_network_from_handover(handover, limits)
