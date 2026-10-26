"""Series value rows a version adds by copying them inside the database, cut from the
parent's rows to the timesteps a slice keeps. No number passes through Python."""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

_COPY_SLICED_ROWS = text("""
INSERT INTO value (network_id, component_type, component_name, attribute, is_unmapped,
                   is_output, value_kind, "values", length, added_in)
SELECT held.network_id, held.component_type, held.component_name, held.attribute,
       held.is_unmapped, held.is_output, held.value_kind,
       ARRAY(SELECT held."values"[kept.source_index + 1]
             FROM unnest(CAST(:kept AS int[])) WITH ORDINALITY AS kept(source_index, position)
             ORDER BY kept.position),
       cardinality(CAST(:kept AS int[])),
       :version_number
FROM value AS held
WHERE held.row_id = ANY(CAST(:row_ids AS bigint[]))
  AND held.length > :last_kept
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
        """Raises ValueError, which rolls the save back, when a series ends before the
        last kept timestep."""
        if not self.row_ids:
            return
        copied = await connection.execute(_COPY_SLICED_ROWS, self._build_parameters(version_number))
        self._validate_copied_count(copied.rowcount)

    def _build_parameters(self, version_number: int) -> dict[str, object]:
        return {
            "kept": list(self.kept),
            "last_kept": self.kept[-1],
            "row_ids": list(self.row_ids),
            "version_number": version_number,
        }

    def _validate_copied_count(self, copied_count: int) -> None:
        if copied_count != self.count:
            raise ValueError(
                f"{self.count - copied_count} series are shorter than the slice's "
                f"last kept timestep, index {self.kept[-1]}"
            )
