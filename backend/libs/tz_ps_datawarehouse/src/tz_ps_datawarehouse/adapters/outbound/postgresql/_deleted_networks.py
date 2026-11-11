"""A delete hides a network by emptying its ``project_id``, which no read matches, and a
scheduled job removes its rows later, one part for each transaction."""

from __future__ import annotations

from sqlalchemy import (
    ColumnElement,
    Connection,
    Delete,
    Table,
    Update,
    delete,
    select,
    tuple_,
    update,
)

from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import (
    COMPONENT,
    COMPONENT_REMOVAL,
    KEYFRAME,
    KEYFRAME_COMPONENT,
    KEYFRAME_VALUE,
    NETWORK,
    VALUE,
    VALUE_REMOVAL,
    VERSION,
)

PART_ROW_COUNT = 5_000
"""About 350 MB of hourly series, which a local disk removed in about 0.3 s, far below the
driver's limit on one statement."""


def build_hide_statement() -> Update:
    return update(NETWORK).values(project_id=None)


def discard_part_of_a_deleted_network(connection: Connection) -> bool:
    """False when no deleted network is left. The network row goes last, so a stopped job
    leaves it hidden and the next run finds it again. Synchronous, so a migration can run it;
    the job runs it through ``AsyncConnection.run_sync``."""
    network_id = _find_a_deleted_network_to_remove(connection)
    if network_id is None:
        return False
    for part in _build_part_deletes(network_id):
        if connection.execute(part).rowcount > 0:
            return True
    connection.execute(
        delete(NETWORK).where(NETWORK.c.network_id == network_id, NETWORK.c.project_id.is_(None))
    )
    return True


def _build_part_deletes(network_id: int) -> list[Delete]:
    """The rows that point at a row go before it, so no part cascades past its limit."""
    keyframes = select(KEYFRAME.c.keyframe_id).where(KEYFRAME.c.network_id == network_id)
    return [
        _build_part_delete(KEYFRAME_VALUE, KEYFRAME_VALUE.c.keyframe_id.in_(keyframes)),
        _build_part_delete(KEYFRAME_COMPONENT, KEYFRAME_COMPONENT.c.keyframe_id.in_(keyframes)),
        *(
            _build_part_delete(table, table.c.network_id == network_id)
            for table in (VALUE_REMOVAL, COMPONENT_REMOVAL, VALUE, COMPONENT)
        ),
        _build_part_of_the_versions_delete(network_id),
    ]


def _build_part_of_the_versions_delete(network_id: int) -> Delete:
    """The highest numbers first: a child has a higher number than its parent, and a version's
    keyframe belongs to it or to an ancestor, so no version left behind points at one removed."""
    key = (VERSION.c.network_id, VERSION.c.version_number)
    part = (
        select(*key)
        .where(VERSION.c.network_id == network_id)
        .order_by(VERSION.c.version_number.desc())
        .limit(PART_ROW_COUNT)
    )
    return delete(VERSION).where(tuple_(*key).in_(part))


def _build_part_delete(table: Table, is_of_the_network: ColumnElement[bool]) -> Delete:
    key = list(table.primary_key.columns)
    part = select(*key).where(is_of_the_network).limit(PART_ROW_COUNT)
    return delete(table).where(tuple_(*key).in_(part))


def _find_a_deleted_network_to_remove(connection: Connection) -> int | None:
    statement = (
        select(NETWORK.c.network_id)
        .where(NETWORK.c.project_id.is_(None))
        .order_by(NETWORK.c.network_id)
        .limit(1)
        .with_for_update()
    )
    found: int | None = connection.execute(statement).scalar()
    return found
