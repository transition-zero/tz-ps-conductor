from __future__ import annotations

from abc import abstractmethod
from functools import cached_property
from typing import TYPE_CHECKING, Any, Protocol, runtime_checkable

from tz_ps_models.component import ComponentModel, ComponentType
from tz_ps_models.errors import UnknownComponentTypeError, UnknownFrameworkError
from tz_ps_models.parameter import ParameterType, ValueKind
from tz_ps_models.types import ExtendedFloat, NamedModel

if TYPE_CHECKING:
    from tz_ps_models.network import NetworkModel


_frameworks: dict[str, Framework] = {}


@runtime_checkable
class Framework(Protocol):
    """
    Framework Model representing a modelling framework
    """

    @classmethod
    def _normalise_name(cls, framework_name: str) -> str:
        """Tidy a framework model name (strip surrounding whitespace and lowercase)."""
        return NamedModel.normalise_name(framework_name, "framework name")

    @classmethod
    def register(cls, framework: Framework) -> Framework:
        """
        Register a framework model into the framework registry.
        :param framework: the framework to be registered. Note the name must be non-empty.
        :return: existing framework model if already registered or the passed framework model
        """
        if not isinstance(framework, Framework):
            raise TypeError(f"Expected framework to be a Framework, not {type(framework)}")

        tidied_name = cls._normalise_name(framework.name)
        if tidied_name in _frameworks:
            return _frameworks[tidied_name]

        _frameworks[tidied_name] = framework
        return framework

    @classmethod
    def get_names(cls) -> list[str]:
        """Gets a list of framework names currently registered"""
        return [fw.name for fw in _frameworks.values()]

    @classmethod
    def get(cls, framework_name: str) -> Framework:
        """
        Get a framework model from the framework registry.
        :param framework_name:
        :return:
        """
        tidied_name = cls._tidied_or_none(framework_name)
        if tidied_name is None or tidied_name not in _frameworks:
            raise UnknownFrameworkError(f"framework {framework_name!r} not registered")
        return _frameworks[tidied_name]

    @classmethod
    def _tidied_or_none(cls, framework_name: str) -> str | None:
        """None for a name that is empty once tidied. A lookup answers "not registered"
        for one rather than raising a bare ValueError a transport cannot map."""
        try:
            return cls._normalise_name(framework_name)
        except ValueError:
            return None

    @classmethod
    def get_all(cls) -> list[Framework]:
        """Gets a list of framework models currently registered"""
        return [*_frameworks.values()]

    @classmethod
    def is_registered(cls, framework_name: str) -> bool:
        """Check if a framework is registered."""
        return cls._tidied_or_none(framework_name) in _frameworks

    @classmethod
    def require_registered(cls, framework_name: str) -> None:
        """Raise UnknownFrameworkError unless this deployment registers the framework."""
        cls.get(framework_name)

    @property
    @abstractmethod
    def name(self) -> str:
        raise NotImplementedError("`name` property is not implemented")

    @property
    def normalised_name(self) -> str:
        """Returns a normalised name of the framework"""
        return self._normalise_name(self.name)

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        """Gets a tuple of component types supported by this framework"""
        return ()

    @abstractmethod
    def make_component(self, data: dict[str, Any]) -> ComponentModel:
        """
        Make a component model using the framework's factory function
        :param data: raw component data as a dict
        :return: component model
        """
        raise NotImplementedError("`make_component` method is not implemented")

    def import_network(self, network: Any) -> NetworkModel:
        """
        Import a network model into the framework registry.
        :param network: network to be imported via the framework's factory function
        :return: NetworkModel of the network
        """
        raise NotImplementedError("`import_network` method is not implemented")

    def component_type_named(self, name: str) -> ComponentType | None:
        """The declared type whose name matches exactly, or None.

        Exact, unlike ``require_component_type``, which normalises first: this answers
        for a name read back off a stored network, where the spelling is the one that
        was written.
        """
        return self._types_by_exact_name.get(name)

    @cached_property
    def _types_by_exact_name(self) -> dict[str, ComponentType]:
        return {each.name: each for each in self.component_types}

    def require_component_type(self, type_name: str) -> ComponentType:
        """The ComponentType this framework declares for ``type_name``.

        Raises UnknownComponentTypeError if no declared component type matches
        (tidied-name comparison).
        """
        normalised_name = NamedModel.normalise_name(type_name, "component type")
        matching = next(
            (ct for ct in self.component_types if ct.normalised_name == normalised_name), None
        )
        if matching is None:
            raise UnknownComponentTypeError(
                f"Invalid component type {type_name} for {self.name} framework"
            )
        return matching

    @classmethod
    def component_type_matches_framework(
        cls, component_type: ComponentType, framework_name: str
    ) -> bool:
        """Whether component_type.framework_name matches framework_name (tidied-name comparison).

        A classmethod (rather than an instance method) so this works without
        a registered Framework instance to call it on — NetworkModel.of_type
        uses this to check a ComponentType against a network's framework_name
        string, which may not correspond to any currently-registered framework.
        """
        return cls._normalise_name(component_type.framework_name) == cls._normalise_name(
            framework_name
        )

    def owns_component_type(self, component_type: ComponentType) -> bool:
        """Whether component_type belongs to this framework (tidied-name comparison)."""
        return self.component_type_matches_framework(component_type, self.name)

    def parameters_by_type(self, component_type: str | ComponentType) -> list[ParameterType]:
        """The ParameterTypes declared for ``component_type``.

        ``component_type`` may be a type name (resolved via
        ``require_component_type``) or a ``ComponentType``, which is verified
        as belonging to this framework (tidied-name comparison).
        """
        if isinstance(component_type, str):
            component_type = self.require_component_type(component_type)
        elif not self.owns_component_type(component_type):
            raise ValueError(f"Invalid component type for {self.name} framework")
        return list(component_type.parameter_types)


class ComponentModelFramework(Framework):
    @property
    def name(self) -> str:
        return "ComponentModelFramework"

    def make_component(self, data: dict[str, Any]) -> ComponentModel:
        name = data.get("name")
        if not isinstance(name, str):
            raise ValueError("`name` must be a string")

        component_type = data.get("component_type")
        if isinstance(component_type, ComponentType):
            component_type = component_type.name
            data = {**data, "component_type": component_type}
        if not isinstance(component_type, str):
            raise ValueError("`component_type` must be a string or ComponentType")

        return ComponentModel(**data)

    def import_network(self, network: Any) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented for ComponentModelFramework")


def get_framework_or_fallback(framework_name: str) -> Framework:
    tidied_name = NamedModel.normalise_name(framework_name, "framework name")
    if tidied_name in _frameworks:
        return _frameworks[tidied_name]
    else:
        return ComponentModelFramework()


def resolve_series_fields(component: ComponentModel, framework_name: str) -> frozenset[str]:
    """The attributes of ``component`` that may carry a per-timestep series.

    Resolution order: the registered framework's ``ComponentType`` for this
    component type first (so a generic-fallback ``ComponentModel`` of a known
    type still gets the right capability), then the component's own class
    ``series_fields`` (for frameworks without runtime component metadata). An
    unknown type with a bare instance yields the empty set, so any series set
    against it is rejected downstream.

    The component's *class* is consulted, not the instance, so a stray extra
    field named ``series_fields`` cannot shadow the capability declaration.
    """
    framework = get_framework_or_fallback(framework_name)
    target = NamedModel.normalise_name(component.component_type, "component type")
    for component_type in framework.component_types:
        if NamedModel.normalise_name(component_type.name, "component type") == target:
            return component_type.series_fields
    return type(component).series_fields


def _find_parameter_type(
    component_type: str, attribute: str, framework_name: str
) -> ParameterType | None:
    """The framework's ``ParameterType`` for an attribute of a component type.

    Both names are matched normalised, so a framework whose component type or
    parameter names differ in case from the stored ones still resolves.
    """
    framework = get_framework_or_fallback(framework_name)
    target = NamedModel.normalise_name(component_type, "component type")
    wanted = NamedModel.normalise_name(attribute, "attribute")
    for candidate in framework.component_types:
        if NamedModel.normalise_name(candidate.name, "component type") != target:
            continue
        for parameter_type in candidate.parameter_types:
            if NamedModel.normalise_name(parameter_type.name, "attribute") == wanted:
                return parameter_type
    return None


def resolve_default(
    component_type: str, attribute: str, framework_name: str
) -> ExtendedFloat | None:
    """The framework's declared default for an attribute, or None.

    Lives here rather than on the component because only something holding the
    framework name can resolve a framework fact, and a component has no route to
    its framework.
    """
    found = _find_parameter_type(component_type, attribute, framework_name)
    return None if found is None else found.default


def resolve_declared_kind(
    component_type: str, attribute: str, framework_name: str
) -> ValueKind | None:
    """The kind a framework says an attribute has, or None if it says nothing.

    ``None`` is the answer for an attribute the framework does not declare - it
    cannot contradict what it has no opinion about - and is why this is separate
    from ``resolve_series_fields``, where "not capable" and "not declared" are
    the same empty answer.
    """
    found = _find_parameter_type(component_type, attribute, framework_name)
    if found is None:
        return None
    return ValueKind.SERIES if found.supports_series else ValueKind.CONSTANT
