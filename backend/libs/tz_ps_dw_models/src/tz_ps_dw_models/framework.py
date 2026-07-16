from __future__ import annotations

from typing import Any

from pydantic import PrivateAttr

from tz_ps_dw_models.component import ComponentFactory, ComponentModel
from tz_ps_dw_models.network import NetworkImporter, NetworkModel
from tz_ps_dw_models.types import NamedModel

_frameworks: dict[str, Framework] = {}


def _tidy_framework_name(framework_name: str) -> str:
    """
    Tidy a framework model name (remove leading and trailing whitespace and lowercase)
    :param framework_name: raw framework name
    :return: tidy framework name
    """
    tidied_name = framework_name.strip().lower()
    if tidied_name == "":
        raise ValueError(f"Invalid framework name {framework_name} - must not be empty")
    return tidied_name


class Framework(NamedModel):
    """
    Framework Model representing a modelling framework
    """

    _component_factory: ComponentFactory = PrivateAttr()

    _network_importer: NetworkImporter = PrivateAttr()

    @classmethod
    def normalise_name(cls, framework_name: str) -> str:
        """
        :param framework_name: raw framework name
        :return: tidy framework name
        """
        return _tidy_framework_name(framework_name)

    @classmethod
    def register(
        cls,
        framework_name: str,
        component_factory: ComponentFactory,
        network_importer: NetworkImporter,
    ) -> Framework:
        """
        Register a framework model into the framework registry.
        :param framework_name: Name of the framework (case insensitive, must be non-empty)
        :param component_factory: Factory function for creating a framework model
        :return: existing framework model if already registered or a new framework model
        """
        tidied_name = _tidy_framework_name(framework_name)
        if tidied_name in _frameworks:
            return _frameworks[tidied_name]

        new_framework = Framework(name=tidied_name)
        new_framework._component_factory = component_factory
        new_framework._network_importer = network_importer
        _frameworks[tidied_name] = new_framework
        return new_framework

    @classmethod
    def get(cls, framework_name: str) -> Framework:
        """
        Get a framework model from the framework registry.
        :param framework_name:
        :return:
        """
        tidied_name = _tidy_framework_name(framework_name)
        return _frameworks[tidied_name]

    def _get_component_factory(self) -> ComponentFactory:
        factory: ComponentFactory | None = getattr(self, "_component_factory", None)
        if factory is None:
            raise RuntimeError(
                "Framework has no component factory; register it via Framework.register(...) first"
            )
        return factory

    def make_component(self, data: dict[str, Any]) -> ComponentModel:
        """
        Make a component model using the framework's factory function
        :param data: raw component data as a dict
        :return: component model
        """
        return self._get_component_factory()(data)

    def _get_network_importer(self) -> NetworkImporter:
        importer: NetworkImporter | None = getattr(self, "_network_importer", None)
        if importer is None:
            raise RuntimeError(
                "Framework has no network importer; register it via Framework.register(...) first"
            )
        return importer

    def import_network(self, network: Any) -> NetworkModel:
        """
        Import a network model into the framework registry.
        :param network: network to be imported via the framework's factory function
        :return: NetworkModel of the network
        """
        return self._get_network_importer()(network)
