"""The objects an export leaves under ``exports/<id>/``, for a test of what deletes them."""

from __future__ import annotations

from tz_ps_conductor.export_space import ExportSpace

_CONTENT = b"held"


def write_export_objects(space: ExportSpace, export_id: str) -> None:
    with space.build_input_handover(export_id).topology.open_for_write() as stream:
        stream.write(_CONTENT)
    with space.object_store.open_for_write(space.build_file_key(export_id)) as stream:
        stream.write(_CONTENT)
