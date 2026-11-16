from __future__ import annotations

from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from tz_ps_models import CustomConstraint

from tz_ps_workflow_supply._names import ConsumerNames
from tz_ps_workflow_supply._templates import BatteryTemplate, GeneratorTemplate
from tz_ps_workflow_supply.errors import NoContractedGeneratorError

if TYPE_CHECKING:
    from tz_ps_workflow_supply.steps import Technology

ELECTRICITY_CARRIER: Final = "electricity"
CERTIFICATE_CARRIER: Final = "certificate"
BATTERY_CARRIER: Final = "battery"
CHARGER_CARRIER: Final = "battery charger"
DISCHARGER_CARRIER: Final = "battery discharger"

# The two prices, large enough to keep the solve off an artifact and small
# enough to leave the contracted supply portfolio alone
# .
EXPORT_PRICE: Final = 0.1
IMPORT_PRICE: Final = 0.001

# The open size the consumer's two grid links take, in MW.
OPEN_CAPACITY_MW: Final = 1e6

# The consumer's export is capped at this share of its load
# .
EXCESS_SHARE: Final = 0.0


@dataclass(frozen=True)
class NewComponent:
    """One component to add, in the shape that both ``Network.add_component`` and
    ``pypsa.Network.add`` take, so one description drives the step and the reference."""

    component_type: str
    name: str
    attributes: Mapping[str, object]


@dataclass(frozen=True)
class ConsumerSettings:
    node: str
    consumer: str
    load_mw: float
    target: float
    technologies: tuple[Technology, ...]
    contracted_cap_mw: float | None


@dataclass(frozen=True)
class ConsumerPlan:
    """Every component and constraint that ``add_consumer`` writes for one consumer."""

    settings: ConsumerSettings
    generators: Mapping[str, GeneratorTemplate]
    battery: BatteryTemplate | None
    timesteps: tuple[str, ...]

    @property
    def names(self) -> ConsumerNames:
        return ConsumerNames(self.settings.consumer)

    def build_components(self) -> tuple[NewComponent, ...]:
        return tuple(
            [
                *self._build_buses(),
                *self._build_grid_links(),
                *self._build_generators(),
                *self._build_battery(),
                *self._build_certificates(),
            ]
        )

    def build_constraints(self) -> tuple[CustomConstraint, ...]:
        return tuple(self._iterate_constraints())

    def _build_buses(self) -> list[NewComponent]:
        names = self.names
        buses = [
            NewComponent("Bus", names.bus, {}),
            NewComponent("Bus", names.contracted_bus, {}),
            NewComponent("Bus", names.certificate_bus, {"carrier": CERTIFICATE_CARRIER}),
        ]
        if self.battery is not None:
            buses.append(NewComponent("Bus", names.battery_bus, {"carrier": BATTERY_CARRIER}))
        return buses

    def _build_grid_links(self) -> list[NewComponent]:
        names, settings = self.names, self.settings
        return [
            NewComponent(
                "Link",
                names.export_link,
                {
                    "bus0": names.bus,
                    "bus1": settings.node,
                    "bus2": names.certificate_bus,
                    "efficiency2": -1.0,
                    "marginal_cost": EXPORT_PRICE,
                    "p_nom": OPEN_CAPACITY_MW,
                },
            ),
            NewComponent(
                "Link",
                names.import_link,
                {
                    "bus0": settings.node,
                    "bus1": names.bus,
                    "bus2": names.certificate_bus,
                    # PyPSA multiplies the import by this efficiency as well as by
                    # efficiency2, so a link built with a loss would under-count the
                    # import that `set_import_share` writes into efficiency2.
                    "efficiency": 1.0,
                    # No pass has measured the grid yet, so the first pass counts none
                    # of its import.
                    "efficiency2": [0.0] * len(self.timesteps),
                    "marginal_cost": IMPORT_PRICE,
                    "p_nom": OPEN_CAPACITY_MW,
                },
            ),
            NewComponent(
                "Link",
                names.contracted_link,
                {
                    "bus0": names.contracted_bus,
                    "bus1": names.bus,
                    "bus2": names.certificate_bus,
                    "efficiency": 1.0,
                    "efficiency2": 1.0,
                    "p_nom": OPEN_CAPACITY_MW,
                },
            ),
            NewComponent(
                "Load",
                names.load,
                {
                    "bus": names.bus,
                    "carrier": ELECTRICITY_CARRIER,
                    "p_set": [settings.load_mw] * len(self.timesteps),
                },
            ),
        ]

    def _build_generators(self) -> list[NewComponent]:
        return [
            NewComponent(
                "Generator",
                self.names.build_generator_name(carrier),
                {
                    "bus": self.names.contracted_bus,
                    "carrier": carrier,
                    "p_nom_extendable": True,
                    "p_max_pu": template.profile,
                    "capital_cost": template.capital_cost,
                    "marginal_cost": template.marginal_cost,
                },
            )
            for carrier, template in self.generators.items()
        ]

    def _build_battery(self) -> list[NewComponent]:
        battery, names = self.battery, self.names
        if battery is None:
            return []
        return [
            NewComponent(
                "Store",
                names.battery_store,
                {
                    "bus": names.battery_bus,
                    "carrier": BATTERY_CARRIER,
                    "e_cyclic": True,
                    "e_nom_extendable": True,
                    "capital_cost": battery.store_capital_cost,
                },
            ),
            NewComponent(
                "Link",
                names.charger,
                {
                    "bus0": names.bus,
                    "bus1": names.battery_bus,
                    "bus2": names.certificate_bus,
                    "carrier": CHARGER_CARRIER,
                    "efficiency": battery.charger_efficiency,
                    "efficiency2": -1.0,
                    "p_nom_extendable": True,
                    "capital_cost": battery.charger_capital_cost,
                },
            ),
            NewComponent(
                "Link",
                names.discharger,
                {
                    "bus0": names.battery_bus,
                    "bus1": names.bus,
                    "bus2": names.certificate_bus,
                    "carrier": DISCHARGER_CARRIER,
                    "efficiency": battery.discharger_efficiency,
                    "efficiency2": battery.discharger_efficiency,
                    "p_nom_extendable": True,
                    "marginal_cost": battery.discharger_marginal_cost,
                },
            ),
        ]

    def _build_certificates(self) -> list[NewComponent]:
        names, settings = self.names, self.settings
        return [
            NewComponent(
                "Load",
                names.certificate_target,
                {
                    "bus": names.certificate_bus,
                    "carrier": CERTIFICATE_CARRIER,
                    "p_set": [settings.target * settings.load_mw] * len(self.timesteps),
                },
            ),
            # A free state of charge, so only the sum over the whole horizon binds, which
            # is the shape of the supply constraint.
            NewComponent(
                "Store",
                names.certificate_balance,
                {
                    "bus": names.certificate_bus,
                    "carrier": CERTIFICATE_CARRIER,
                    "e_cyclic": True,
                    "e_nom_extendable": True,
                    "e_min_pu": -1.0,
                    "capital_cost": 0.0,
                },
            ),
            # Absorbs any surplus, so the balance reads ">=" and not "=". It carries no
            # cost, so the objective has no term in its size and the solve stays bounded.
            NewComponent(
                "Generator",
                names.certificate_sink,
                {
                    "bus": names.certificate_bus,
                    "carrier": CERTIFICATE_CARRIER,
                    "p_nom_extendable": True,
                    "p_max_pu": 0.0,
                    "p_min_pu": -1.0,
                    "capital_cost": 0.0,
                    "marginal_cost": 0.0,
                },
            ),
        ]

    def _iterate_constraints(self) -> Iterator[CustomConstraint]:
        names = self.names
        yield CustomConstraint(
            name=names.excess_constraint,
            expression=(
                f'sum(Link[name="{names.export_link}"].p0) <= '
                f'{EXCESS_SHARE:g} * sum(Load[name="{names.load}"].p_set)'
            ),
            description="The consumer sells no more to the grid than its excess share.",
        )
        if self.battery is not None:
            yield self._build_battery_ratio()
        if self.settings.contracted_cap_mw is not None:
            yield self._build_contracted_cap(self.settings.contracted_cap_mw)

    def _build_battery_ratio(self) -> CustomConstraint:
        """The charger's size is held to the discharger's size times its
        efficiency."""
        assert self.battery is not None
        names = self.names
        return CustomConstraint(
            name=names.battery_ratio_constraint,
            expression=(
                f'sum(Link[name="{names.charger}"].p_nom) - '
                f"{self.battery.discharger_efficiency!r} * "
                f'sum(Link[name="{names.discharger}"].p_nom) == 0'
            ),
            description="The consumer's battery charger and discharger are built together.",
        )

    def _build_contracted_cap(self, cap_mw: float) -> CustomConstraint:
        if not self.generators:
            raise NoContractedGeneratorError(
                "add_consumer was given contracted_cap_mw, and technologies that build no "
                "generator; "
                "a cap over the consumer's contracted generators needs at least one of them"
            )
        names = ", ".join(
            f'"{self.names.build_generator_name(carrier)}"' for carrier in self.generators
        )
        return CustomConstraint(
            name=self.names.contracted_cap_constraint,
            expression=f"sum(Generator[name in ({names})].p_nom) <= {cap_mw!r}",
            description="The consumer contracts no more capacity than its cap.",
        )
