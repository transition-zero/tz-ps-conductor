"""Read a PyPSA component group's piecewise curves into the canonical model.

PyPSA 1.3.0 keeps a curve in a third container beside ``static`` and
``dynamic``, keyed by the attribute it describes. Each value is a frame indexed
by breakpoint whose columns pair a component name with two attributes: the x
axis and the y attribute.

The static frame is no help here. PyPSA leaves the attribute's declared default
in it where a curve is set, so reading only the static frame hands back a
generator priced at 0.0 with nothing to say the curve existed.
"""

from __future__ import annotations

import logging
from typing import Any

import numpy as np
import numpy.typing as npt
from tz_ps_models import ComponentKey, ComponentModel, NetworkFileWarning, NetworkModel, Parameter
from tz_ps_models.parameter import ValueKind

logger = logging.getLogger(__name__)


def import_curves(base_model: NetworkModel, components: Any, component_type: str) -> None:
    piecewise = getattr(components, "piecewise", None)
    if not piecewise:
        return
    for attribute, frame in sorted(piecewise.items()):
        for name, x_values, values in _list_curves(frame, attribute, component_type):
            _set_curve(base_model, ComponentKey(name, component_type), attribute, x_values, values)


def _list_curves(
    frame: Any, attribute: str, component_type: str
) -> list[tuple[str, npt.NDArray[np.float64], npt.NDArray[np.float64]]]:
    """One entry per component the frame holds a curve for.

    The x axis is whichever of the two column attributes is not the y attribute,
    so the frame names it and the registry is not read here.
    """
    columns = getattr(frame, "columns", None)
    if columns is None or getattr(frame, "empty", True):
        return []
    found = []
    for name in dict.fromkeys(columns.get_level_values("name")):
        try:
            x_values, values = _read_breakpoints(frame, name, attribute)
        except (TypeError, ValueError) as refused:
            logger.warning(
                "%r carries a curve for %r with a breakpoint that is not a number; "
                "it is not imported: %s",
                str(name),
                attribute,
                refused,
                extra=NetworkFileWarning.build_log_extra(component_type, str(name), attribute),
            )
            continue
        if len(values) < 2:
            # One point describes no line, so there is nothing to hold.
            logger.warning(
                "%r carries a curve for %r with %d usable breakpoints, which is "
                "too few to describe a line; it is not imported",
                str(name),
                attribute,
                len(values),
                extra=NetworkFileWarning.build_log_extra(component_type, str(name), attribute),
            )
            continue
        found.append((str(name), x_values, values))
    return found


def _read_breakpoints(
    frame: Any, name: str, attribute: str
) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.float64]]:
    """Curves of different lengths share one breakpoint axis, so a shorter one
    is padded with NaN. Those rows are padding rather than data."""
    held = frame[name]
    x_axis = next((column for column in held.columns if column != attribute), None)
    if x_axis is None or attribute not in held.columns:
        return np.empty(0), np.empty(0)
    breakpoints = held[held[x_axis].notna() & held[attribute].notna()]
    return (
        breakpoints[x_axis].to_numpy(dtype=np.float64),
        breakpoints[attribute].to_numpy(dtype=np.float64),
    )


def _set_curve(
    base_model: NetworkModel,
    key: ComponentKey,
    attribute: str,
    x_values: npt.NDArray[np.float64],
    values: npt.NDArray[np.float64],
) -> None:
    component = base_model.find_component(key)
    if component is None:
        # The static pass skips a row with no name, so a curve can name a
        # component that is not in the model.
        logger.warning(
            "%s %r carries a curve for %r but is not in the imported network",
            key.component_type,
            key.name,
            attribute,
            extra=NetworkFileWarning.build_log_extra(key.component_type, key.name, attribute),
        )
        return
    holder = type(component)
    if holder is not ComponentModel and not holder.can_hold_curve(attribute):
        # pypsa held this curve because its own declaration allows it. Ours may
        # not: a file from a fork, or one written against a different version,
        # can carry a curve on an attribute our models do not take. Attached, it
        # would save and then fail to export.
        logger.warning(
            "%s %r carries a curve for %r, which this component does not take; it is not imported",
            key.component_type,
            key.name,
            attribute,
            extra=NetworkFileWarning.build_log_extra(key.component_type, key.name, attribute),
        )
        return
    try:
        # A plain ComponentModel stands in for a type the registry does not know.
        # It cannot say what any attribute takes, so the check above leaves it
        # alone and this trusts what pypsa accepted.
        component.set_parameter(
            Parameter(
                attribute=attribute,
                value_kind=ValueKind.CURVE,
                x_values=x_values,
                values=values,
            ),
            check_capability=False,
        )
    except ValueError as refused:
        # A file from a fork, or an older writer, can hold a curve our own
        # invariants refuse. One of those must not fail a whole network import,
        # which is how the static pass treats the same class of failure.
        logger.warning(
            "%s %r carries a curve for %r that was not imported: %s",
            key.component_type,
            key.name,
            attribute,
            refused,
            extra=NetworkFileWarning.build_log_extra(key.component_type, key.name, attribute),
        )
