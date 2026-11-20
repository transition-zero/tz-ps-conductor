from __future__ import annotations

from typing import TYPE_CHECKING, Any

import tz_ps_models.framework as framework_registry
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    NetworkModel,
    ParameterType,
    RunMethod,
    StandardType,
    ValueType,
)
from tz_ps_models.expressions import AttributeKind

if TYPE_CHECKING:
    import pytest


class DeclaringFramework(Framework):
    """A framework that declares what a test gives it. A test may change ``declared``,
    ``catalogue`` and ``declared_methods`` while an app serves the framework, to see what a
    change of description does."""

    def __init__(
        self,
        name: str,
        declared: tuple[ComponentType, ...] = (),
        declared_methods: tuple[RunMethod, ...] | None = None,
    ) -> None:
        self._name = name
        self.declared = declared
        self.declared_methods = declared_methods
        self.catalogue: dict[str, tuple[StandardType, ...]] = {}

    @property
    def name(self) -> str:
        return self._name

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return self.declared

    @property
    def methods(self) -> tuple[RunMethod, ...]:
        if self.declared_methods is None:
            return super().methods
        return self.declared_methods

    def list_standard_types(self, component_type: str) -> tuple[StandardType, ...]:
        return self.catalogue.get(self.get_component_type(component_type).name, ())

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        raise NotImplementedError("`build_component` not implemented")

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented")


def build_parameter_type(framework: str, name: str, description: str) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=framework,
        value_type=ValueType.FLOAT,
        display_name=name,
        description=description,
        is_output_field=False,
        kind=AttributeKind.INPUT,
    )


def install_framework(monkeypatch: pytest.MonkeyPatch, framework: Framework) -> None:
    """Adds ``framework`` beside the installed ones until the test ends."""
    installed = {held.normalised_name: held for held in Framework.list_frameworks()}
    monkeypatch.setattr(
        framework_registry, "_frameworks", {**installed, framework.normalised_name: framework}
    )
