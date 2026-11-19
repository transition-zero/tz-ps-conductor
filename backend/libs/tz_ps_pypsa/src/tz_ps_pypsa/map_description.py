from tz_ps_models import MapCoordinates, MapDescription, MapLayer

PYPSA_MAP_DESCRIPTION = MapDescription(
    layers=(
        MapLayer(component_type="Bus", attributes=("x", "y", "carrier", "v_nom")),
        MapLayer(component_type="Line", attributes=("bus0", "bus1", "s_nom", "length")),
        MapLayer(component_type="Transformer", attributes=("bus0", "bus1", "s_nom")),
        MapLayer(
            component_type="Link",
            attributes=("bus0", "bus1", "carrier", "p_nom"),
            port_families=("bus",),
        ),
        MapLayer(component_type="Generator", attributes=("bus", "carrier", "p_nom")),
        MapLayer(component_type="Load", attributes=("bus", "p_set")),
        MapLayer(component_type="StorageUnit", attributes=("bus", "carrier", "p_nom")),
        MapLayer(component_type="Store", attributes=("bus", "carrier", "e_nom")),
        MapLayer(component_type="Carrier", attributes=("color", "nice_name")),
    ),
    coordinates=MapCoordinates(component_type="Bus", longitude="x", latitude="y"),
)
