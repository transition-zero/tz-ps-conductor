"""Hand-kept, because the registry does not say how a client draws or lists a type."""

from typing import Final

from tz_ps_models import ComponentTypeDisplay, TypeGlyph, TypeVisibility

_ALWAYS = TypeVisibility.ALWAYS
_WHEN_PRESENT = TypeVisibility.WHEN_PRESENT
_ON_EXPAND = TypeVisibility.ON_EXPAND

DISPLAY_BY_URL_TOKEN: Final[dict[str, ComponentTypeDisplay]] = {
    url_token: ComponentTypeDisplay(glyph=glyph, rank=rank, visibility=visibility)
    for url_token, glyph, rank, visibility in (
        ("buses", TypeGlyph.NODE, 10, _ALWAYS),
        ("lines", TypeGlyph.LINE, 20, _ALWAYS),
        ("links", TypeGlyph.LINK, 30, _WHEN_PRESENT),
        ("transformers", TypeGlyph.TRANSFORMER, 40, _WHEN_PRESENT),
        ("generators", TypeGlyph.GENERATOR, 50, _ALWAYS),
        ("loads", TypeGlyph.LOAD, 60, _ALWAYS),
        ("storage_units", TypeGlyph.STORAGE_UNIT, 70, _ALWAYS),
        ("stores", TypeGlyph.STORE, 80, _WHEN_PRESENT),
        ("carriers", TypeGlyph.CARRIER, 90, _ON_EXPAND),
        ("global_constraints", TypeGlyph.CONSTRAINT, 100, _ON_EXPAND),
        ("shunt_impedances", TypeGlyph.SHUNT, 110, _ON_EXPAND),
        ("processes", TypeGlyph.PROCESS, 120, _ON_EXPAND),
        ("shapes", TypeGlyph.SHAPE, 130, _ON_EXPAND),
        ("line_types", TypeGlyph.STANDARD_TYPE, 140, _ON_EXPAND),
        ("transformer_types", TypeGlyph.STANDARD_TYPE, 150, _ON_EXPAND),
    )
}
