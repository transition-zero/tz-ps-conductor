"""Hand-kept, because Calliope's maths does not say how a client draws or lists a type."""

from typing import Final

from tz_ps_models import ComponentTypeDisplay, TypeGlyph, TypeVisibility

DISPLAY_BY_URL_TOKEN: Final[dict[str, ComponentTypeDisplay]] = {
    url_token: ComponentTypeDisplay(glyph=glyph, rank=rank, visibility=visibility)
    for url_token, glyph, rank, visibility in (
        ("nodes", TypeGlyph.NODE, 10, TypeVisibility.ALWAYS),
        ("techs", TypeGlyph.TECHNOLOGY, 20, TypeVisibility.ALWAYS),
        ("tech_nodes", TypeGlyph.TECHNOLOGY, 30, TypeVisibility.ALWAYS),
        ("globals", TypeGlyph.CONSTRAINT, 40, TypeVisibility.ON_EXPAND),
    )
}
