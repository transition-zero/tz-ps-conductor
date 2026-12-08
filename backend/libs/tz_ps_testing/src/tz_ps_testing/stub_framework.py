from __future__ import annotations

from typing import Any, ClassVar

from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    FrameworkGuide,
    NetworkModel,
    ParameterType,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.parameter import SeriesSupport, ValueType


class _StubComponent(ComponentModel):
    series_fields: ClassVar[frozenset[str]] = frozenset({"p_max_pu"})


class StubFramework(Framework):
    """A registered framework with a `Bus` and a `Generator` whose `p_max_pu` can hold a
    series, for a test that needs a name no framework package owns."""

    def __init__(self, name: str, guide: FrameworkGuide | None = None) -> None:
        self._name = name
        self._guide = FrameworkGuide() if guide is None else guide

    @property
    def name(self) -> str:
        return self._name

    @property
    def guide(self) -> FrameworkGuide:
        return self._guide

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        p_max_pu = ParameterType(
            name="p_max_pu",
            framework_name=self._name,
            value_type=ValueType.FLOAT,
            series_support=SeriesSupport.OPTIONAL,
            display_name="p_max_pu",
            is_output_field=False,
            kind=AttributeKind.INPUT,
        )
        return (
            ComponentType(name="Bus", framework_name=self._name, url_token="buses"),
            ComponentType(
                name="Generator",
                framework_name=self._name,
                url_token="generators",
                parameter_types=(p_max_pu,),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return _StubComponent(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError("a stub framework imports nothing")
