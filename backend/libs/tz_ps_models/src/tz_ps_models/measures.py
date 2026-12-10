from __future__ import annotations

from dataclasses import dataclass
from typing import NamedTuple

from tz_ps_models.run_result import Dimension


class OnceCharge(NamedTuple):
    """The attributes that hold how many events a timestep has, and what each one costs.
    A variable is read through its ``solved_name``."""

    event: str
    cost: str


@dataclass(frozen=True, kw_only=True)
class Measure:
    """A value a solve computes and stores per component, or a built-in worked out from
    such values on request, as one framework declares it.

    Two frameworks that declare one name declare one measure, and ``supply``,
    ``optimal_capacity`` and ``revenue`` carry a promise: ``supply`` is the energy a
    component put into the system and varies over time, ``revenue`` varies over time, and
    ``optimal_capacity`` does not."""

    name: str
    description: str
    unit: str
    """A value is never converted; a client scales it for display."""
    is_over_time: bool
    is_money: bool = False
    """Weighted over time by ``Framework.money_weighting_name``, rather than as energy."""
    is_per_component: bool = True
    """False for one number for the whole run."""
    component_types: frozenset[str] | None = None
    """The types a measure has rows of, such as a price only buses have; None for every
    type. A client lists the measure only on the types named."""
    once_charges: tuple[OnceCharge, ...] = ()
    """The part of a measure over time charged once for each event, however many hours its
    snapshot stands for. The solver stores that part unweighted, and a mean over time
    divides it by the number of values it reads, unweighted. A component type that lacks
    either attribute charges none."""

    @property
    def arguments(self) -> tuple[str, ...]:
        """In the notation of the grammar's function table."""
        return ("components?",) if self.is_per_component else ()

    @property
    def dimensions(self) -> tuple[Dimension, ...]:
        if not self.is_per_component:
            return ()
        if self.is_over_time:
            return (Dimension.COMPONENTS, Dimension.TIME)
        return (Dimension.COMPONENTS,)

    def serialize(self) -> dict[str, object]:
        return {
            "name": self.name,
            "description": self.description,
            "unit": self.unit,
            "is_over_time": self.is_over_time,
            "is_money": self.is_money,
            "is_per_component": self.is_per_component,
            "component_types": (
                None if self.component_types is None else sorted(self.component_types)
            ),
            "once_charges": [charge._asdict() for charge in self.once_charges],
        }


COMPONENTS_PLACEHOLDER = "{components}"


@dataclass(frozen=True, kw_only=True)
class BuiltIn:
    """A value a derived value may call as ``name(selection)``, worked out on request from
    ``formula``, an expression in which each ``{components}`` stands for the call's
    selection. A call with no selection reads each of ``component_types`` in turn."""

    name: str
    description: str
    unit: str
    formula: str
    component_types: frozenset[str]
    """Each must hold every attribute and measure the formula reads."""
    is_energy: bool = False
    """The energy weighting turns the formula into an energy, so the formula must be a
    power over time: one that reads an energy, such as a measure over time, is refused."""

    def serialize(self) -> dict[str, object]:
        return {
            "name": self.name,
            "description": self.description,
            "unit": self.unit,
            "formula": self.formula,
            "component_types": sorted(self.component_types),
            "is_energy": self.is_energy,
        }
