"""Reading a solved output by name.

Never by position: a solve reports every output the framework declares, so an
attribute added upstream moves whatever sits at index 0.
"""

from __future__ import annotations

from collections.abc import Sequence

from tz_ps_models.parameter import Parameter


def values_of(parameters: Sequence[Parameter], attribute: str) -> list[float]:
    """Raises ``KeyError`` naming the attribute, and what the solve did report,
    when the solve did not report it."""
    by_attribute = {parameter.attribute: parameter for parameter in parameters}
    if attribute not in by_attribute:
        raise KeyError(f"{attribute!r} not among the solved outputs: {sorted(by_attribute)}")
    return [float(value) for value in by_attribute[attribute].values]
