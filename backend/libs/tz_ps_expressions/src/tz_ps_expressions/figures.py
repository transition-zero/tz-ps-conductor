from __future__ import annotations

from tz_ps_models import Figure
from tz_ps_models.expressions import Quantity, Selection
from tz_ps_models.framework import get_framework_or_fallback

from tz_ps_expressions._parser import parse_derived_value
from tz_ps_expressions._tree import iterate_references


def list_framework_figures(framework: str) -> list[Figure]:
    return list(get_framework_or_fallback(framework).figures)


def list_figure_component_types(figure: Figure) -> list[str]:
    """Each component type the figure's expression names, as its framework spells it. A
    network that holds none of them has no value for the figure, and a client that knows
    the counts draws no tile for it rather than showing a refusal.

    This reads the expression language's parser, which a framework package may not import,
    so it sits here rather than on the figure the framework declares.
    """
    return sorted(
        {
            reference.component_type
            for reference in iterate_references(parse_derived_value(figure.expression))
            if isinstance(reference, Quantity | Selection)
        }
    )


__all__ = ["list_figure_component_types", "list_framework_figures"]
