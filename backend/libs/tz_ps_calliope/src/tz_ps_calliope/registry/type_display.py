"""Hand-kept, because Calliope's maths does not say how a client draws or lists a type."""

from typing import Final

from tz_ps_models import (
    ComponentTypeDisplay,
    ComponentTypeSection,
    TypeGlyph,
    TypeSection,
    TypeVisibility,
)

_NODES = ComponentTypeSection(slug=TypeSection.NODES, rank=10)
_TECHNOLOGIES = ComponentTypeSection(slug=TypeSection.TECHNOLOGIES, rank=20)
_NETWORK = ComponentTypeSection(slug=TypeSection.NETWORK, rank=30)

DISPLAY_BY_URL_TOKEN: Final[dict[str, ComponentTypeDisplay]] = {
    url_token: ComponentTypeDisplay(glyph=glyph, rank=rank, visibility=visibility, section=section)
    for url_token, glyph, rank, visibility, section in (
        ("nodes", TypeGlyph.NODE, 10, TypeVisibility.ALWAYS, _NODES),
        ("techs", TypeGlyph.TECHNOLOGY, 20, TypeVisibility.ALWAYS, _TECHNOLOGIES),
        ("tech_nodes", TypeGlyph.TECHNOLOGY, 30, TypeVisibility.ALWAYS, _TECHNOLOGIES),
        ("globals", TypeGlyph.CONSTRAINT, 40, TypeVisibility.ON_EXPAND, _NETWORK),
    )
}
