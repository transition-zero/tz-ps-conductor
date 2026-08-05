from __future__ import annotations

from typing import Protocol, TypeVar

from tz_ps_models import ComponentModel, ComponentModelType

from tz_ps_pypsa.models import Component

PyPSAComponentType = TypeVar("PyPSAComponentType", bound=Component)


class NetworkLike(Protocol):
    """The component-access surface PyPSANetwork delegates to.

    An implementer must accept a component *class* and return instances of it;
    tz_ps_composer.Network satisfies this structurally, so this package never
    imports it.
    """

    def get(
        self, component_class: type[ComponentModelType], name: str, /
    ) -> ComponentModelType | None: ...

    def of_type(self, component_class: type[ComponentModelType], /) -> list[ComponentModelType]: ...

    def add_component(self, component: ComponentModelType) -> ComponentModelType: ...

    def remove_component(self, component: ComponentModelType) -> ComponentModelType: ...

    def add_or_replace_component(self, component: ComponentModel) -> ComponentModel | None: ...


class PyPSANetwork:
    """Typed component access bound to PyPSA's components.

    The TypeVar bound is what makes another framework's component class a
    static error; the wrapped network's own methods are bound only to
    ComponentModel and would accept it.

    Construct it at the call site (``PyPSANetwork(network).of_type(Bus)``) rather
    than holding it: it exposes typed component access only, and there is no way
    back to the wrapped network's ``add``, ``timesteps``, ``save`` or ``solve``.
    """

    def __init__(self, network: NetworkLike) -> None:
        self._network = network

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
