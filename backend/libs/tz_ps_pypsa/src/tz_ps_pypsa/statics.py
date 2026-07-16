import pypsa
from tz_ps_dw_models import ComponentModel, NetworkModel


class PyPSAMethods:
    """Global name used for PyPSA in TZ PS Composer"""

    FRAMEWORK_NAME = "PyPSA"

    @classmethod
    def import_pypsa_network(cls, pypsa_network: pypsa.Network) -> NetworkModel:
        name = pypsa_network.name
        base_model = NetworkModel(
            name=name,
            framework=PyPSAMethods.FRAMEWORK_NAME,
        )

        for components in pypsa_network.components:
            component_type = components.name
            if component_type in ("LineType", "TransformerType"):
                continue

            for component in components.static.itertuples(index=True):
                component_name = component[0]

                new_component = ComponentModel(
                    name=component_name,
                    component_type=component_type,
                )

                base_model.add_or_replace(new_component)

        return base_model
