from __future__ import annotations

import json
import os
from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, NamedTuple

from pydantic import ValidationError
from tz_ps_models import (
    AuthoringStep,
    FloatArray,
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    NetworkStatus,
    NetworkSummary,
    SeriesIdentity,
    VersionId,
    VersionInfo,
)
from tz_ps_ports import StoredObject

from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    SeriesReader,
    SeriesToCopy,
    StoredSeries,
    build_version_to_write,
    build_version_with_incoming_series,
    build_version_without_removed_series,
    holds_a_partition,
    parse_stored_network,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    SERIES_DIRECTORY,
    build_aggregates_path,
    build_run_values_path,
    build_series_directory,
    record_lock,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import CorruptRecordError

SERIES_KEY = "series"
"""The record key naming the directory its partitions sit in."""

VERSION_KEY = "version_id"
"""The record key holding the token each write mints. A record written before it
existed has none."""

AUTHORING_IMPORT_KEY = "authoring_import_id"

RUN_VALUES_KEY = "run_values"
"""The record key naming its run values file. A record with none holds no run values."""

RUN_VALUES_BY_LABEL_KEY = "run_values_by_label"
"""The key in place of ``RUN_VALUES_KEY`` in a record whose network holds a dimension. Its
file holds a set of rows for each label, and an app released before the ``coordinates``
column reads ``RUN_VALUES_KEY`` alone and adds every row it finds. Under this key that app
finds no run values, and it never finds the labels' rows added together."""

AUTHORING_STEP_KEY = "authoring_step"

QUERY_ANSWERS_KEY = "query_answers"
"""The record key holding ``{"version_id": id, "answers": {digest: text}}``, the answers of
the one version that id names."""


def build_query_answers_entry(version: VersionId, answers: Mapping[str, str]) -> dict[str, Any]:
    return {"version_id": str(version), "answers": dict(answers)}


def read_query_answers(
    payload: Mapping[str, Any], version: VersionId, path: Path
) -> dict[str, str]:
    entry = payload.get(QUERY_ANSWERS_KEY)
    if entry is None:
        return {}
    if not isinstance(entry, Mapping):
        raise CorruptRecordError(path)
    if entry.get("version_id") != str(version):
        return {}
    answers = entry.get("answers")
    if not isinstance(answers, Mapping) or not all(
        isinstance(text, str) for text in answers.values()
    ):
        raise CorruptRecordError(path)
    return dict(answers)


def parse_authoring_step(payload: Mapping[str, Any], path: Path) -> AuthoringStep | None:
    held = payload.get(AUTHORING_STEP_KEY)
    try:
        return None if held is None else AuthoringStep.model_validate(held)
    except ValidationError as unreadable:
        raise CorruptRecordError(path) from unreadable


@dataclass(frozen=True)
class SplitRecord:
    """A record as it is stored: the document, and the values its long series left for.
    An adapter persists the two however it can, as files or as blobs in a commit."""

    payload: dict[str, Any]
    series_values: Mapping[SeriesIdentity, FloatArray] = field(default_factory=dict)

    series_to_copy_from_update: SeriesToCopy[StoredObject] | None = None

    series_to_copy_from_previous_version: SeriesToCopy[StoredSeries] | None = None
    """Without it a version built on a stored document names numbers that nothing
    holds."""

    def serialize(
        self, series_name: str, version_id: str, run_values_name: str | None = None
    ) -> str:
        """The document as it is written, naming the directory that holds its
        partitions, its run values file when it has one, and the version it is."""
        record = {**self.payload, SERIES_KEY: series_name, VERSION_KEY: version_id}
        if run_values_name is not None:
            record[find_run_values_key(self.payload)] = run_values_name
        return json.dumps(record, indent=2) + "\n"


def build_split_record(
    document: dict[str, Any],
    created_at: datetime,
    max_inline_length: int | None = None,
    reader: SeriesReader | None = None,
    carried_from: StoredSeries | None = None,
    removed_series: frozenset[SeriesIdentity] = frozenset(),
    kept_timesteps: tuple[int, ...] | None = None,
    series_values: Mapping[SeriesIdentity, FloatArray] | None = None,
    series_sources: Mapping[SeriesIdentity, SeriesIdentity] | None = None,
) -> SplitRecord:
    """The same split a ``StoredNetwork`` dump makes, for a caller holding the document
    itself: the warehouse authors a run's version without ever building the model.

    ``carried_from`` is the parquet of the version ``document`` came from. A caller that
    holds a fresh ``NetworkModel`` dump passes none, because that dump and its
    ``series_values`` hold every one of its numbers. ``kept_timesteps`` cuts what is
    copied from ``carried_from`` to a sliced axis, which ``document`` already holds.
    """
    version_to_write = build_version_without_removed_series(
        build_version_with_incoming_series(
            build_version_to_write(document, max_inline_length, series_values), reader
        ),
        removed_series,
    )
    return SplitRecord(
        _build_payload(version_to_write.document, created_at),
        version_to_write.series_values,
        version_to_write.series_to_copy_from_update,
        SeriesToCopy.build_if_any(
            carried_from,
            version_to_write.series_to_copy_from_previous_version,
            kept_timesteps,
            series_sources,
        ),
    )


def build_unsplit_record(document: dict[str, Any], created_at: datetime) -> SplitRecord:
    """A record holding ``document`` as it stands: ``document`` is already split, and the
    caller supplies the partitions it names."""
    return SplitRecord(_build_payload(document, created_at))


def _build_payload(document: dict[str, Any], created_at: datetime) -> dict[str, Any]:
    return {"created_at": created_at.isoformat(), "network": document}


@dataclass(frozen=True)
class StoredNetwork:
    network: NetworkModel
    created_at: datetime

    def serialize(
        self,
        max_inline_length: int | None = None,
        reader: SeriesReader | None = None,
    ) -> SplitRecord:
        return build_split_record(
            self.network.serialize_with_series_lengths(),
            self.created_at,
            max_inline_length,
            reader,
            series_values=dict(self.network.iterate_series_values()),
        )

    @classmethod
    def load(cls, path: Path, limits: DuckdbLimits) -> StoredNetwork:
        try:
            raw = None
            with record_lock(path):
                raw = json.loads(path.read_text(encoding="utf-8"))
            return StoredNetwork.from_json(raw, path, limits)
        except (KeyError, TypeError, ValueError) as unreadable:
            raise CorruptRecordError(path) from unreadable

    @classmethod
    def payload_in(cls, path: Path) -> dict[str, Any]:
        """The stored record as written, with no series put back and no model built."""
        try:
            with record_lock(path):
                raw: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
            return raw
        except (json.JSONDecodeError, UnicodeDecodeError) as unreadable:
            raise CorruptRecordError(path) from unreadable

    @classmethod
    def created_at_in(cls, path: Path) -> datetime:
        return cls.parse_created_at(cls.payload_in(path), path)

    @classmethod
    def parse_created_at(cls, payload: Mapping[str, Any], path: Path) -> datetime:
        """When the record was first written, from a payload a caller already read, so a
        write that holds one parses the record once."""
        try:
            return datetime.fromisoformat(payload["created_at"])
        except (KeyError, TypeError, ValueError) as unreadable:
            raise CorruptRecordError(path) from unreadable

    @classmethod
    def from_json(cls, raw: Any, record: Path, limits: DuckdbLimits) -> StoredNetwork:
        """Raises KeyError/TypeError/ValueError when `raw` is not a record; the caller
        turns that into CorruptRecordError, which needs the path.

        The partitions are read only when the document says a long series left, so a
        record whose series are all inline opens no connection.
        """
        document = raw["network"]
        series_values: Mapping[SeriesIdentity, FloatArray] = {}
        if holds_a_partition(document):
            name = str(raw.get(SERIES_KEY, SERIES_DIRECTORY))
            series_values = StoredSeries(build_series_directory(record, name), limits).read()
        return StoredNetwork(
            created_at=datetime.fromisoformat(raw["created_at"]),
            network=parse_stored_network(document, series_values),
        )


def build_record(
    document: Mapping[str, Any], *, created_at: datetime, version: VersionInfo
) -> NetworkRecord:
    """What a stored network document says about itself.

    Raises KeyError/TypeError/ValueError when ``document`` is not a stored network; the
    caller turns that into CorruptRecordError, which needs the path.
    """
    return NetworkRecord(
        key=NetworkKey(project=document["project_name"], name=document["name"]),
        framework_name=document["framework_name"],
        created_at=created_at,
        metadata=dict(document.get("metadata") or {}),
        version=version,
        timesteps=tuple(str(label) for label in document.get("timesteps") or ()),
        description=str(document.get("description") or ""),
        constraints=tuple(document.get("constraints") or ()),
        derived_values=tuple(document.get("derived_values") or ()),
        dimensions=tuple(document.get("dimensions") or ()),
        component_counts=_count_components_by_type(document),
    )


class CurrentVersion(NamedTuple):
    """What the summary of a stored document takes from the version that holds it."""

    version_id: str
    updated_at: datetime
    status: str


def build_summary(
    document: Mapping[str, Any], *, created_at: datetime, current: CurrentVersion
) -> NetworkSummary:
    """Raises KeyError/TypeError/ValueError as ``build_record`` does."""
    return NetworkSummary(
        key=NetworkKey(project=document["project_name"], name=document["name"]),
        framework_name=document["framework_name"],
        created_at=created_at,
        updated_at=current.updated_at,
        version_id=VersionId(current.version_id),
        status=NetworkStatus(current.status),
        component_counts=_count_components_by_type(document),
        snapshot_count=len(document.get("timesteps") or ()),
    )


def read_network_document(payload: Mapping[str, Any]) -> Mapping[str, Any]:
    """Raises KeyError/TypeError as ``build_record`` does."""
    return _validate_mapping(payload["network"], "network")


def _count_components_by_type(document: Mapping[str, Any]) -> dict[str, int]:
    components = (
        _validate_mapping(entry, "component") for entry in document.get("components") or ()
    )
    return dict(
        Counter(
            str(component["component_type"])
            for component in components
            if component.get("component_type")
        )
    )


def _validate_mapping(value: Any, subject: str) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise TypeError(f"a stored {subject} must be a JSON object, not {type(value).__name__}")
    return value


def holds_a_dimension(document: Mapping[str, Any]) -> bool:
    """``document`` is a stored record, which holds its network under ``network``, or the
    network document itself."""
    network = document.get("network")
    held = network if isinstance(network, Mapping) else document
    return bool(held.get("dimensions"))


def find_run_values_key(payload: Mapping[str, Any]) -> str:
    return RUN_VALUES_BY_LABEL_KEY if holds_a_dimension(payload) else RUN_VALUES_KEY


def find_run_values_name(payload: Mapping[str, Any]) -> str | None:
    name = payload.get(find_run_values_key(payload))
    return name if isinstance(name, str) else None


def rename_record_sidecars(old_path: Path, new_path: Path, payload: dict[str, Any]) -> None:
    """Every file a record owns beside its document, put where the renamed document will
    name it: the partitions, their stored aggregates and the run values.

    Both renames call this, so a sidecar added later is carried by each of them. A record
    need not hold every one of them, so an absent sidecar is not a fault.
    """
    series = str(payload.get(SERIES_KEY, SERIES_DIRECTORY))
    new_path.parent.mkdir(parents=True, exist_ok=True)
    _rename_if_present(
        build_series_directory(old_path, series), build_series_directory(new_path, series)
    )
    _rename_if_present(
        build_aggregates_path(old_path, series), build_aggregates_path(new_path, series)
    )
    run_values = find_run_values_name(payload)
    if run_values is not None:
        _rename_if_present(
            build_run_values_path(old_path, run_values),
            build_run_values_path(new_path, run_values),
        )


def _rename_if_present(source: Path, destination: Path) -> None:
    if source.exists():
        os.replace(source, destination)
