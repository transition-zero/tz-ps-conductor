from __future__ import annotations

from collections import Counter
from typing import Any

from pydantic import (
    Field,
    PrivateAttr,
    computed_field,
    field_serializer,
    field_validator,
    model_validator,
)
from pydantic_core.core_schema import ValidatorFunctionWrapHandler

from tz_ps_models.component import ComponentKey, ComponentModel, ComponentType
from tz_ps_models.framework import Framework
from tz_ps_models.types import NamedModel


class NetworkModel(NamedModel):
    """A named collection of components, unique per (component_type, name)."""

    framework_name: str = Field(description="Name of the framework the network is built upon.")

    @field_validator("framework_name")
    @classmethod
    def _validate_framework(cls, framework: str) -> str:
        return Framework.normalise_name(framework)

    @property
    def framework(self) -> Framework:
        """The Framework that the network is defined for"""
        from tz_ps_models.framework import Framework

        return Framework.get(self.framework_name)

    @framework.setter
    def framework(self, framework: Framework) -> None:
        """Sets the Framework that the network is defined for"""
        from tz_ps_models.framework import Framework

        if not isinstance(framework, Framework):
            raise TypeError(f"framework must be Framework, not {type(framework)}")
        self.framework_name = framework.name

    _components: dict[ComponentKey, ComponentModel] = PrivateAttr(default_factory=dict)

    def __eq__(self, other: object) -> bool:
        if isinstance(other, NetworkModel):
            if self.name != other.name:
                return False
            if self.framework_name != other.framework_name:
                return False
            if len(self._components) != len(other._components):
                return False
            for k, v in self._components.items():
                if k not in other._components or v != other._components[k]:
                    return False
            return True
        return False

    @model_validator(mode="wrap")
    @classmethod
    def _model_validator(cls, data: Any, handler: ValidatorFunctionWrapHandler) -> NetworkModel:
        from tz_ps_models.framework import get_framework_or_fallback

        if not isinstance(data, dict) or "components" not in data:
            result = handler(data)
            if not isinstance(result, NetworkModel):
                raise TypeError(f"result must be a NetworkModel, not {type(result)}")
            return result

        data = dict(data)
        raw_components = data.pop("components")

        result = handler(data)
        if not isinstance(result, NetworkModel):
            raise TypeError(f"result must be a NetworkModel, not {type(result)}")

        ## Build the components using the framework's factory allowing for validation
        if not isinstance(raw_components, (list, tuple)):
            raise TypeError("components must be a list or tuple")

        fw = get_framework_or_fallback(result.framework_name)
        components: list[ComponentModel] = []
        for c in raw_components:
            if isinstance(c, ComponentModel):
                components.append(c)
            elif isinstance(c, dict):
                built = fw.make_component(c)
                if not isinstance(built, ComponentModel):
                    raise TypeError(
                        f"component factory must return ComponentModel, got {type(built)}"
                    )
                components.append(built)
            else:
                raise TypeError(f"components entries must be dict or ComponentModel, got {type(c)}")

        result.set_components(components)

        return result

    @computed_field  # type: ignore
    @property
    def components(self) -> tuple[ComponentModel, ...]:
        """All components in insertion order."""
        return tuple(self._components.values())

    def set_components(self, components: list[ComponentModel]) -> None:
        new_components: dict[ComponentKey, ComponentModel] = {
            c.component_key: c for c in components
        }

        if len(new_components) != len(components):
            ordered_keys = sorted([c.component_key for c in components])
            duplicates = [
                new_components[item] for item, count in Counter(ordered_keys).items() if count > 1
            ]

            error_prefix = "duplicate component" + (" " if len(duplicates) == 1 else "s: ")
            duplicates_str = ", ".join(
                [f"{c.name!r} of type {c.component_type!r}" for c in duplicates]
            )
            raise ValueError(error_prefix + duplicates_str)

        self._components = new_components

    @field_serializer("components")
    def _serialize_components(self, data: tuple[ComponentModel, ...]) -> list[dict[str, Any]]:
        return [c.model_dump(exclude_none=True) for c in data]

    def get(self, key: ComponentKey) -> ComponentModel | None:
        """Gets a component by its component key."""
        return self._components.get(key)

    def add_or_replace(self, component: ComponentModel) -> ComponentModel | None:
        """Add or replace an existing component.

        If there was an existing component, it will be replaced with the
        new one. The old component (or None) will be returned."""
        key = component.component_key
        result = self._components.get(key)
        self._components[key] = component
        return result

    def remove_if_present(self, key: ComponentKey) -> ComponentModel | None:
        """Remove an attached component from the network if present.

        Returns None if the component is not present otherwise returns
        the removed component.
        """
        return self._components.pop(key, None)

    def of_type(self, component_type: str | ComponentType) -> list[ComponentModel]:
        """All components of one type, in insertion order.

        If a ComponentType is passed whose framework_name doesn't match this
        network's framework (tidied-name comparison), returns an empty list —
        it isn't a valid type for this network's framework.
        """
        if isinstance(component_type, ComponentType):
            if NamedModel.normalise_name(
                component_type.framework_name, "framework name"
            ) != NamedModel.normalise_name(self.framework_name, "framework name"):
                return []
            type_name = component_type.name
        elif isinstance(component_type, str):
            type_name = component_type
        else:
            raise TypeError(
                f"component_type must be str or ComponentType, not {type(component_type)}"
            )

        normalized_type = NamedModel.normalise_name(type_name, "component type")
        return [
            c
            for c in self._components.values()
            if NamedModel.normalise_name(c.component_type, "component type") == normalized_type
        ]
