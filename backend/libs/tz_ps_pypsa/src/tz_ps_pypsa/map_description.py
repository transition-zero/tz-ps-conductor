from tz_ps_models import MapCoordinates, MapDescription, TypeColumns

PYPSA_MAP_DESCRIPTION = MapDescription(
    layers=(
        TypeColumns("Bus", frozenset({"x", "y", "carrier", "v_nom"})),
        TypeColumns("Line", frozenset({"bus0", "bus1", "s_nom", "length"})),
        TypeColumns("Transformer", frozenset({"bus0", "bus1", "s_nom"})),
        TypeColumns(
            "Link",
            frozenset({"bus0", "bus1", "carrier", "p_nom"}),
            port_families=frozenset({"bus"}),
        ),
        TypeColumns("Generator", frozenset({"bus", "carrier", "p_nom"})),
        TypeColumns("Load", frozenset({"bus", "p_set"})),
        TypeColumns("StorageUnit", frozenset({"bus", "carrier", "p_nom"})),
        TypeColumns("Store", frozenset({"bus", "carrier", "e_nom"})),
        TypeColumns("Carrier", frozenset({"color", "nice_name"})),
    ),
    coordinates=MapCoordinates(component_type="Bus", longitude="x", latitude="y"),
)
