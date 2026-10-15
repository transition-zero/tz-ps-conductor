from __future__ import annotations

from typing import NamedTuple

from tz_ps_models.component import ComponentModel


class NegativeCapacity(NamedTuple):
    component_type: str
    name: str
    attribute: str
    value: float

    @property
    def location(self) -> str:
        return f"{self.component_type}.{self.name}.{self.attribute}"

    @property
    def message(self) -> str:
        return f"is {self.value:g}, which is below zero"


def list_negative_capacities(component: ComponentModel) -> list[NegativeCapacity]:
    """Each of the component's nominal capacities set below zero, in attribute order."""
    negative = []
    for attribute in sorted(component.nominal_capacities):
        value = component.find_value(attribute)
        if isinstance(value, (int, float)) and value < 0:
            negative.append(
                NegativeCapacity(component.component_type, component.name, attribute, value)
            )
    return negative
