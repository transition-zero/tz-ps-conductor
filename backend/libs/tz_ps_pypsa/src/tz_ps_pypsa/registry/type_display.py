"""Hand-kept, because the registry does not say how a client draws or lists a type."""

from typing import Final

from tz_ps_models import (
    ComponentTypeDisplay,
    ComponentTypeSection,
    TypeGlyph,
    TypeSection,
    TypeVisibility,
)

_ALWAYS = TypeVisibility.ALWAYS
_WHEN_PRESENT = TypeVisibility.WHEN_PRESENT
_ON_EXPAND = TypeVisibility.ON_EXPAND

_NODES = ComponentTypeSection(slug=TypeSection.NODES, rank=10)
_BRANCHES = ComponentTypeSection(slug=TypeSection.BRANCHES, rank=20)
_SUPPLY_AND_DEMAND = ComponentTypeSection(slug=TypeSection.SUPPLY_AND_DEMAND, rank=30)
_STORAGE = ComponentTypeSection(slug=TypeSection.STORAGE, rank=40)
_NETWORK = ComponentTypeSection(slug=TypeSection.NETWORK, rank=50)

DISPLAY_BY_URL_TOKEN: Final[dict[str, ComponentTypeDisplay]] = {
    url_token: ComponentTypeDisplay(
        glyph=glyph, rank=rank, visibility=visibility, section=section, parent=parent
    )
    for url_token, glyph, rank, visibility, section, parent in (
        ("buses", TypeGlyph.NODE, 10, _ALWAYS, _NODES, None),
        ("lines", TypeGlyph.LINE, 20, _ALWAYS, _BRANCHES, None),
        ("links", TypeGlyph.LINK, 30, _WHEN_PRESENT, _BRANCHES, None),
        ("processes", TypeGlyph.PROCESS, 35, _ON_EXPAND, _BRANCHES, None),
        ("transformers", TypeGlyph.TRANSFORMER, 40, _WHEN_PRESENT, _BRANCHES, None),
        ("generators", TypeGlyph.GENERATOR, 50, _ALWAYS, _SUPPLY_AND_DEMAND, None),
        ("loads", TypeGlyph.LOAD, 60, _ALWAYS, _SUPPLY_AND_DEMAND, None),
        ("storage_units", TypeGlyph.STORAGE_UNIT, 70, _ALWAYS, _STORAGE, None),
        ("stores", TypeGlyph.STORE, 80, _WHEN_PRESENT, _STORAGE, None),
        ("carriers", TypeGlyph.CARRIER, 90, _ALWAYS, _NETWORK, None),
        ("global_constraints", TypeGlyph.CONSTRAINT, 100, _ALWAYS, _NETWORK, None),
        ("shunt_impedances", TypeGlyph.SHUNT, 110, _ON_EXPAND, _NODES, None),
        ("shapes", TypeGlyph.SHAPE, 130, _ON_EXPAND, _NETWORK, None),
        ("line_types", TypeGlyph.STANDARD_TYPE, 140, _ON_EXPAND, _BRANCHES, "lines"),
        ("transformer_types", TypeGlyph.STANDARD_TYPE, 150, _ON_EXPAND, _BRANCHES, "transformers"),
    )
}
