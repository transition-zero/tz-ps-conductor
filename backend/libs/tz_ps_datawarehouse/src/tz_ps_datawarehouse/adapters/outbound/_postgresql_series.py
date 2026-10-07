"""Series value rows a version adds by copying them inside the database: from the staging
table (design section 8), or cut from the parent's rows to the timesteps a slice keeps.
No number passes through Python."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import delete, text
from sqlalchemy.ext.asyncio import AsyncConnection

from tz_ps_datawarehouse.adapters.outbound._postgresql_schema import STAGING_VALUE
from tz_ps_datawarehouse.adapters.outbound._postgresql_values import ValueKey

_MOVE_STAGED_ROWS = text("""
INSERT INTO value (network_id, component_type, component_name, attribute, is_unmapped,
                   is_output, value_kind, "values", added_in)
SELECT :network_id, staged.component_type, staged.component_name, staged.attribute, false,
       accepted.is_output, 'series', staged."values", :version_number
FROM staging_value AS staged
JOIN unnest(CAST(:component_types AS text[]), CAST(:component_names AS text[]),
            CAST(:attributes AS text[]), CAST(:outputs AS boolean[]))
     AS accepted(component_type, component_name, attribute, is_output)
  ON accepted.component_type = staged.component_type
 AND accepted.component_name = staged.component_name
 AND accepted.attribute = staged.attribute
WHERE staged.staging_key = :staging_key
""")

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
class StagedSeries:
    """The staged rows of ``staging_key`` that the new version takes, each with whether
    the framework calls it an output."""

    staging_key: str
    keys: tuple[ValueKey, ...]
    outputs: tuple[bool, ...]

    @property
    def count(self) -> int:
        return len(self.keys)

    async def write(
        self, connection: AsyncConnection, network_id: int, version_number: int
    ) -> None:
        """Takes the rows out of the staging table in the same transaction."""
        written = {"network_id": network_id, "version_number": version_number}
        await connection.execute(_MOVE_STAGED_ROWS, {**written, **self._build_accepted()})
        await discard_staged_rows(connection, self.staging_key)

    def _build_accepted(self) -> dict[str, Any]:
        return {
            "staging_key": self.staging_key,
            "component_types": [key.component_type for key in self.keys],
            "component_names": [key.component_name for key in self.keys],
            "attributes": [key.attribute for key in self.keys],
            "outputs": list(self.outputs),
        }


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


async def discard_staged_rows(connection: AsyncConnection, staging_key: str) -> None:
    await connection.execute(
        delete(STAGING_VALUE).where(STAGING_VALUE.c.staging_key == staging_key)
    )


def build_value_keys(identities: Sequence[tuple[str, str, str]]) -> tuple[ValueKey, ...]:
    return tuple(ValueKey(*identity, is_unmapped=False) for identity in identities)
