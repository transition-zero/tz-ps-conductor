from tz_ps_models import MapLayer, NetworkMap

# The layers repeat MAP_LAYERS in frontend/src/features/map/map-reads.ts, which the Map
# tab reads: change both together, or the two maps of one network differ.
NETWORK_MAP = NetworkMap(
    layers=(
        MapLayer("Bus", ("x", "y", "v_nom", "carrier")),
        MapLayer("Line", ("s_nom", "length", "bus0", "bus1")),
        MapLayer("Transformer", ("s_nom", "bus0", "bus1")),
        MapLayer("Link", ("p_nom", "bus0", "bus1", "carrier"), port_families=("bus",)),
        MapLayer("Generator", ("p_nom", "bus", "carrier")),
        MapLayer("Load", ("p_set", "bus")),
        MapLayer("StorageUnit", ("p_nom", "bus", "carrier")),
        MapLayer("Store", ("e_nom", "bus", "carrier")),
        MapLayer("Carrier", ("color", "nice_name")),
    ),
    placed_type="Bus",
    longitude_attribute="x",
    latitude_attribute="y",
    # PyPSA's default for a bus's x and y is 0.
    is_origin_unset=True,
)
