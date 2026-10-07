"""Series value rows a version adds by copying them inside the database, cut from the
parent's rows to the timesteps a slice keeps. No number passes through Python."""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

_COPY_SLICED_ROWS = text("""
INSERT INTO value (network_id, component_type, component_name, attribute, is_unmapped,
                   is_output, value_kind, "values", added_in)
SELECT held.network_id, held.component_type, held.component_name, held.attribute,
       held.is_unmapped, held.is_output, held.value_kind,
       ARRAY(SELECT held."values"[kept.source_index + 1]
             FROM unnest(CAST(:kept AS int[])) WITH ORDINALITY AS kept(source_index, position)
             ORDER BY kept.position),
       :version_number
FROM value AS held
WHERE held.row_id = ANY(CAST(:row_ids AS bigint[]))
""")


@dataclass(frozen=True)
class SlicedSeries:
    """The series rows ``row_ids``, each cut to the parent's timestep indexes ``kept``."""

    row_ids: tuple[int, ...]
    kept: tuple[int, ...]

    @property
    def count(self) -> int:
        return len(self.row_ids)

    async def write(
        self, connection: AsyncConnection, network_id: int, version_number: int
    ) -> None:
        if not self.row_ids:
            return
        parameters = {
            "kept": list(self.kept),
            "row_ids": list(self.row_ids),
            "version_number": version_number,
        }
        await connection.execute(_COPY_SLICED_ROWS, parameters)
