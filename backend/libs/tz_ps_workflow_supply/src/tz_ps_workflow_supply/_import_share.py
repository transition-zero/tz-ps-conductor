from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

import numpy as np
from tz_ps_models import ComponentModel
from tz_ps_models.float_array import FloatArray

if TYPE_CHECKING:
    from tz_ps_conductor import Network

# the reference loop counts a flow between zones only where the link carries it as DC
# .
DC_CARRIER: Final = "DC"


@dataclass(frozen=True)
class Supply:
    """What a set of buses was supplied with, hour by hour, in MW."""

    counted: FloatArray
    other: FloatArray


class GridShare:
    """A bus whose name holds the node's name is a bus of that node."""

    def __init__(self, solved: Network, node: str, consumer: str, carriers: CarrierSets) -> None:
        self._solved = solved
        self._node = node
        self._consumer = consumer
        self._carriers = carriers
        self._hours = len(solved.timesteps)

    def calculate_share(self) -> FloatArray:
        grid = self._build_supply(self._list_grid_buses())
        country = self._build_supply(self._list_country_buses())
        imported = self._calculate_imports()
        import_share = _calculate_ratio(grid.counted, grid.counted + grid.other)
        supplied = country.counted + country.other + imported
        return _calculate_ratio(country.counted + imported * import_share, supplied)

    def _list_grid_buses(self) -> frozenset[str]:
        return frozenset(
            bus.name
            for bus in self._solved.list_components("Bus")
            if self._consumer not in bus.name and self._node not in bus.name
        )

    def _list_country_buses(self) -> frozenset[str]:
        return frozenset(
            bus.name for bus in self._solved.list_components("Bus") if self._node in bus.name
        )

    def _build_supply(self, buses: frozenset[str]) -> Supply:
        return Supply(
            counted=self._calculate_counted_supply(buses),
            other=self._calculate_delivered(buses, self._carriers.other),
        )

    def _calculate_counted_supply(self, buses: frozenset[str]) -> FloatArray:
        carriers = self._carriers.counted
        generated = self._calculate_total(
            self._list_matching("Generator", "bus", buses, carriers), "p", sign=1.0
        )
        discharged = self._calculate_total(
            self._list_matching("StorageUnit", "bus", buses, carriers), "p", sign=1.0
        )
        return generated + self._calculate_delivered(buses, carriers) + discharged

    def _calculate_delivered(self, buses: frozenset[str], carriers: frozenset[str]) -> FloatArray:
        """Supply of a carrier the study does not count is read from Links alone, so a
        Generator or a StorageUnit of one never counts."""
        return self._calculate_total(
            self._list_matching("Link", "bus1", buses, carriers), "p1", sign=-1.0
        )

    def _calculate_imports(self) -> FloatArray:
        """Lines and links carry power both ways, so each direction is read on the port
        that stands at the node, and only a flow into the node counts."""
        return (
            self._calculate_inflow(
                "Line", "bus0", "p1", is_the_consumers=True, is_clipped_each=False
            )
            + self._calculate_inflow(
                "Line", "bus1", "p0", is_the_consumers=True, is_clipped_each=False
            )
            + self._calculate_inflow(
                "Link", "bus0", "p1", is_the_consumers=False, is_clipped_each=True
            )
            + self._calculate_inflow(
                "Link", "bus1", "p0", is_the_consumers=False, is_clipped_each=True
            )
        )

    def _calculate_inflow(
        self,
        component_type: str,
        port: str,
        attribute: str,
        *,
        is_the_consumers: bool,
        is_clipped_each: bool,
    ) -> FloatArray:
        """A Line subset is summed and then clipped, and a DC Link is clipped and then
        summed; the reference loop orders the two differently."""
        found = [
            component
            for component in self._solved.list_components(component_type)
            if self._node in str(getattr(component, port, ""))
            and (is_the_consumers or self._is_an_interconnector(component))
        ]
        total = self._calculate_total(found, attribute, sign=1.0, is_clipped=is_clipped_each)
        return total if is_clipped_each else np.clip(total, 0.0, None)

    def _is_an_interconnector(self, component: ComponentModel) -> bool:
        return (
            getattr(component, "carrier", None) == DC_CARRIER
            and self._consumer not in component.name
        )

    def _list_matching(
        self, component_type: str, port: str, buses: frozenset[str], carriers: frozenset[str]
    ) -> list[ComponentModel]:
        return [
            component
            for component in self._solved.list_components(component_type)
            if getattr(component, port, None) in buses
            and getattr(component, "carrier", None) in carriers
        ]

    def _calculate_total(
        self,
        components: Iterable[ComponentModel],
        attribute: str,
        *,
        sign: float,
        is_clipped: bool = False,
    ) -> FloatArray:
        total = np.zeros(self._hours, dtype=float)
        for component in components:
            values = self._read_series(component, attribute) * sign
            total += np.clip(values, 0.0, None) if is_clipped else values
        return total

    def _read_series(self, component: ComponentModel, attribute: str) -> FloatArray:
        handle = self._solved.get_component_handle(component.component_type, component.name)
        held = handle.find_value(attribute)
        if held is None:
            return np.zeros(self._hours, dtype=float)
        return np.broadcast_to(np.asarray(held, dtype=float), (self._hours,))


@dataclass(frozen=True)
class CarrierSets:
    counted: frozenset[str]
    other: frozenset[str]

    @classmethod
    def build(cls, counted: Sequence[str], other: Sequence[str]) -> CarrierSets:
        return cls(counted=frozenset(counted), other=frozenset(other))


def _calculate_ratio(numerator: FloatArray, denominator: FloatArray) -> FloatArray:
    """An hour with nothing on the bottom reads as 0: it has no supply and no
    import, so it has no share to report, and a NaN cannot go into a step
    output."""
    with np.errstate(divide="ignore", invalid="ignore"):
        share = np.divide(numerator, denominator)
    return np.nan_to_num(share, nan=0.0, posinf=0.0, neginf=0.0)
