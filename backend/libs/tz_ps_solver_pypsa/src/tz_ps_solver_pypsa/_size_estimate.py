from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING

from tz_ps_models import LogLine, LogSource

if TYPE_CHECKING:
    import pypsa

_BYTES_PER_MIB = 1024**2
_BYTES_PER_GIB = 1024**3

# Fitted to the peak footprint of the 12 solves that peaked above 1 GiB on a Mac, chiefly a
# 24-bus zonal network with 2,643 generators at 168 to 6,570 snapshots and a meshed 585-bus
# network with 948 lines and transformers at 168 to 744. Within -5.5% to +35% of those and
# of the zonal network's full year, which the fit held out; -30% to +102% over 27 solves of
# 9 networks, the worst on small ones. Buses and loads weigh nothing. Storage units and
# stores keep 3 and 2 times a generator: no large network held enough of them to fit their
# own weight.
_FIXED_BYTES = 400 * _BYTES_PER_MIB
_BYTES_PER_SNAPSHOT = {
    "Generator": 2400,
    "Link": 2400,
    "Line": 20700,
    "Transformer": 20700,
    "StorageUnit": 7200,
    "Store": 4800,
}


def calculate_estimated_solve_bytes(network: pypsa.Network) -> int:
    per_snapshot = sum(
        weight * len(network.components[name].static)
        for name, weight in _BYTES_PER_SNAPSHOT.items()
    )
    return _FIXED_BYTES + per_snapshot * len(network.snapshots)


def build_memory_warning(
    network: pypsa.Network, limit_bytes: int | None, visible_memory_bytes: int | None
) -> LogLine | None:
    """``limit_bytes`` ``None`` is no limit, and the estimate is then compared with the
    visible memory."""
    if limit_bytes is not None:
        return _build_warning_over(
            network, limit_bytes, "This solve may need about {needs}, more than its {has} limit."
        )
    if visible_memory_bytes is not None:
        return _build_warning_over(
            network,
            visible_memory_bytes,
            "This solve may need about {needs}, more than this machine's {has}; "
            "it may use swap and take a long time.",
        )
    return None


def _build_warning_over(
    network: pypsa.Network, ceiling_bytes: int, template: str
) -> LogLine | None:
    estimate = calculate_estimated_solve_bytes(network)
    if estimate <= ceiling_bytes:
        return None
    needs, has = _build_size_descriptions(estimate, ceiling_bytes)
    return LogLine(
        at=datetime.now(UTC),
        source=LogSource.CONDUCTOR,
        text=template.format(needs=needs, has=has),
    )


def _build_size_descriptions(estimate: int, limit: int) -> tuple[str, str]:
    """Both sizes in one unit, MiB when GiB would print them alike."""
    if limit >= _BYTES_PER_GIB:
        needs, cap = f"{estimate / _BYTES_PER_GIB:.1f} GiB", f"{limit / _BYTES_PER_GIB:.1f} GiB"
        if needs != cap:
            return needs, cap
    return f"{estimate / _BYTES_PER_MIB:.1f} MiB", f"{limit / _BYTES_PER_MIB:.1f} MiB"
