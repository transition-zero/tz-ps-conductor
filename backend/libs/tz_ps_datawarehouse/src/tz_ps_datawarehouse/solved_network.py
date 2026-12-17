"""A solve written into a handover in place of a version, by the rules the warehouse
authors a run's version by, and a network held in memory written into a handover and read
back. Each handover is in the format of an input handover, so a later solve can read it."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

from tz_ps_models import (
    NetworkModel,
    NetworkStatus,
    RunValuesQuery,
    RunValueTable,
    document_without_results,
)
from tz_ps_models.values import MetadataValue
from tz_ps_ports import NetworkHandover, StoredObject

from tz_ps_datawarehouse.adapters.outbound._handover_codec import (
    HANDOVER_INLINE_LIMIT,
    read_network_from_handover,
    read_topology,
    write_metadata_entry,
    write_network_into_handover,
    write_run_values_into_handover,
    write_version_into_handover,
)
from tz_ps_datawarehouse.adapters.outbound._run_values import (
    RUN_VALUES_FILE,
    copy_run_values,
    read_run_value_table,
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
    build_solved_document_with_changed_inputs,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

_STATUS = "status"

_METADATA = "metadata"


class SolvedNetworkWriter:
    def __init__(self, limits: DuckdbLimits) -> None:
        self._limits = limits

    def write_solved_network(
        self,
        parent: NetworkHandover,
        solved: NetworkHandover,
        target: NetworkHandover,
        *,
        takes_changed_inputs: bool = False,
    ) -> None:
        """``parent`` carrying what the solve wrote to ``solved``, into ``target``, as a
        version takes a ``SolveResult`` of the same ``takes_changed_inputs``."""
        build = (
            build_solved_document_with_changed_inputs
            if takes_changed_inputs
            else build_solved_document
        )
        document = build(read_topology(parent), read_topology(solved))
        version = build_version_with_incoming_series(
            build_version_to_write(document, HANDOVER_INLINE_LIMIT),
            ParquetSeriesReader(solved.series, self._limits, HANDOVER_INLINE_LIMIT),
        )
        write_version_into_handover(parent, version, target, self._limits)
        write_run_values_into_handover(solved.run_values, target)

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
        write_run_values_into_handover(None, target)


def read_handover_metadata(handover: NetworkHandover) -> dict[str, MetadataValue]:
    return dict(read_topology(handover).get(_METADATA) or {})


def list_handover_dimension_names(handover: NetworkHandover) -> list[str]:
    """Read off the document, so a caller learns whether the network holds a dimension
    without loading it."""
    return [str(held.get("name")) for held in read_topology(handover).get("dimensions") or ()]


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


@dataclass(frozen=True)
class HandoverRunValues:
    stored: StoredObject
    limits: DuckdbLimits

    def read_table(self, document: Mapping[str, Any], query: RunValuesQuery) -> RunValueTable:
        """As a warehouse reads a version's. ``document`` is the stored form of the network
        that the run values answer for."""
        with TemporaryDirectory() as scratch:
            path = Path(scratch) / RUN_VALUES_FILE
            held = path if copy_run_values(self.stored, path) else None
            return read_run_value_table(held, document, query, self.limits)


def find_handover_run_values(
    handover: NetworkHandover, limits: DuckdbLimits
) -> HandoverRunValues | None:
    stored = handover.run_values
    if stored is None or not stored.is_stored():
        return None
    return HandoverRunValues(stored, limits)


def write_handover_run_values(
    run_values: HandoverRunValues | None, handover: NetworkHandover
) -> None:
    """Where ``handover`` names run values, it holds a copy of ``run_values``, or none."""
    write_run_values_into_handover(None if run_values is None else run_values.stored, handover)
