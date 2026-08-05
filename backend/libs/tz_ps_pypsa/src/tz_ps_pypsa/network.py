from __future__ import annotations

from typing import Protocol, TypeVar

from tz_ps_models import ComponentModel, ComponentModelType, NamedModel

from tz_ps_pypsa._constants import FRAMEWORK_NAME
from tz_ps_pypsa.models import Component

PyPSAComponentType = TypeVar("PyPSAComponentType", bound=Component)


class NetworkLike(Protocol):
    """The component-access surface PyPSANetwork delegates to.

    An implementer must accept a component *class* and return instances of it, and
    must name the framework it is built on; tz_ps_composer.Network satisfies this
    structurally, so this package never imports it.
    """

    @property
    def framework_name(self) -> str: ...

    def get(
        self, component_class: type[ComponentModelType], name: str, /
    ) -> ComponentModelType | None: ...

    def of_type(self, component_class: type[ComponentModelType], /) -> list[ComponentModelType]: ...

    def add_component(self, component: ComponentModelType) -> ComponentModelType: ...

    def remove_component(self, component: ComponentModelType) -> ComponentModelType: ...

    def add_or_replace_component(self, component: ComponentModel) -> ComponentModel | None: ...


class PyPSANetwork:
    """Typed component access bound to PyPSA's components.

    Construct it at the call site (``PyPSANetwork(network).of_type(Bus)``) rather
    than holding it: it exposes typed component access only, and there is no way
    back to the wrapped network's ``add``, ``timesteps``, ``save`` or ``solve``.
    """

    def __init__(self, network: NetworkLike) -> None:
        self._require_pypsa_framework(network.framework_name)
        self._network = network

    @staticmethod
    def _require_pypsa_framework(framework_name: str) -> None:
        label = "framework name"
        if NamedModel.normalise_name(framework_name, label) != NamedModel.normalise_name(
            FRAMEWORK_NAME, label
        ):
            raise ValueError(
                f"network is built on the {framework_name!r} framework, not {FRAMEWORK_NAME}"
            )

    def get(self, component_type: type[PyPSAComponentType], name: str) -> PyPSAComponentType | None:
        return self._network.get(component_type, name)

    def of_type(self, component_type: type[PyPSAComponentType]) -> list[PyPSAComponentType]:
        return self._network.of_type(component_type)

    def add_component(self, component: PyPSAComponentType) -> PyPSAComponentType:
        return self._network.add_component(component)

    def remove_component(self, component: PyPSAComponentType) -> PyPSAComponentType:
        return self._network.remove_component(component)

    def add_or_replace_component(self, component: PyPSAComponentType) -> ComponentModel | None:
        """The displaced component may be a plain ComponentModel, because statics.py stores
        one when create_component rejects a row."""
        return self._network.add_or_replace_component(component)
