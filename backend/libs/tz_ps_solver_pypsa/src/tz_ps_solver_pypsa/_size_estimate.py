from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING

from tz_ps_models import LogLine, LogSource

if TYPE_CHECKING:
    import pypsa

_BYTES_PER_MIB = 1024**2
_BYTES_PER_GIB = 1024**3

# Fitted to the peak footprint of two solves of one 24-bus network at 744 and 2,190
# snapshots, 5.0 and 13.5 GiB. A network with another shape may fall off the line.
_BYTES_PER_VARIABLE_PER_SNAPSHOT = 2200
_FIXED_BYTES = 644_245_094

_VARIABLES_PER_SNAPSHOT = {
    "Bus": 1,
    "Generator": 1,
    "Link": 1,
    "Line": 1,
    "Transformer": 1,
    "Store": 2,
    "StorageUnit": 3,
}


def calculate_estimated_solve_bytes(network: pypsa.Network) -> int:
    per_snapshot = sum(
        weight * len(network.components[name].static)
        for name, weight in _VARIABLES_PER_SNAPSHOT.items()
    )
    return _FIXED_BYTES + _BYTES_PER_VARIABLE_PER_SNAPSHOT * per_snapshot * len(network.snapshots)


def build_memory_warning(network: pypsa.Network, limit_bytes: int | None) -> LogLine | None:
    if limit_bytes is None:
        return None
    estimate = calculate_estimated_solve_bytes(network)
    if estimate <= limit_bytes:
        return None
    needs, limit = _build_size_descriptions(estimate, limit_bytes)
    return LogLine(
        at=datetime.now(UTC),
        source=LogSource.COMPOSER,
        text=f"This solve may need about {needs}, more than its {limit} limit.",
    )


def _build_size_descriptions(estimate: int, limit: int) -> tuple[str, str]:
    """Both sizes in one unit, MiB when GiB would print them alike."""
    if limit >= _BYTES_PER_GIB:
        needs, cap = f"{estimate / _BYTES_PER_GIB:.1f} GiB", f"{limit / _BYTES_PER_GIB:.1f} GiB"
        if needs != cap:
            return needs, cap
    return f"{estimate / _BYTES_PER_MIB:.1f} MiB", f"{limit / _BYTES_PER_MIB:.1f} MiB"
