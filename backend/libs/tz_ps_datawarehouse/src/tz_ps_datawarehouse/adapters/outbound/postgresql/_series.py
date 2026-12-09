"""Series value rows a version adds by copying them inside the database: from the staging
table (design section 8), cut from the parent's rows to the timesteps a slice keeps, or
under a renamed component's name. No number passes through Python."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import delete, text
from sqlalchemy.ext.asyncio import AsyncConnection

from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import STAGING_VALUE
from tz_ps_datawarehouse.adapters.outbound.postgresql._values import ValueKey

_MOVE_STAGED_ROWS = text("""
INSERT INTO value (network_id, component_type, component_name, attribute, is_unmapped,
                   is_output, value_kind, "values", length, added_in)
SELECT :network_id, staged.component_type, staged.component_name, staged.attribute, false,
       accepted.is_output, 'series', staged."values", cardinality(staged."values"),
       :version_number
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


_COPY_RENAMED_ROWS = text("""
INSERT INTO value (network_id, component_type, component_name, attribute, is_unmapped,
                   is_output, value_kind, "values", length, added_in)
SELECT held.network_id, held.component_type, renamed.component_name, held.attribute,
       held.is_unmapped, held.is_output, held.value_kind, held."values", held.length,
       :version_number
FROM value AS held
JOIN unnest(CAST(:row_ids AS bigint[]), CAST(:component_names AS text[]))
     AS renamed(row_id, component_name)
  ON renamed.row_id = held.row_id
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


async def discard_staged_rows(connection: AsyncConnection, staging_key: str) -> None:
    await connection.execute(
        delete(STAGING_VALUE).where(STAGING_VALUE.c.staging_key == staging_key)
    )


def build_value_keys(identities: Sequence[tuple[str, str, str]]) -> tuple[ValueKey, ...]:
    return tuple(ValueKey(*identity, is_unmapped=False) for identity in identities)


@dataclass(frozen=True)
class RenamedSeries:
    """The series rows ``row_ids``, each copied under the component name at its position in
    ``component_names``."""

    row_ids: tuple[int, ...]
    component_names: tuple[str, ...]

    @property
    def count(self) -> int:
        return len(self.row_ids)

    async def write(
        self, connection: AsyncConnection, network_id: int, version_number: int
    ) -> None:
        if not self.row_ids:
            return
        await connection.execute(
            _COPY_RENAMED_ROWS,
            {
                "row_ids": list(self.row_ids),
                "component_names": list(self.component_names),
                "version_number": version_number,
            },
        )


@dataclass(frozen=True)
class SeriesCopies:
    """A version's renamed series and the series a person's change staged, which name no key
    in common."""

    renamed: RenamedSeries
    staged: StagedSeries

    @property
    def count(self) -> int:
        return self.renamed.count + self.staged.count

    async def write(
        self, connection: AsyncConnection, network_id: int, version_number: int
    ) -> None:
        await self.renamed.write(connection, network_id, version_number)
        await self.staged.write(connection, network_id, version_number)
