from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ConsumerNames:
    """Every component name that ``add_consumer`` writes, from the consumer's own name.

    The spellings are this study's own, so a
    reader of both sees the same names. The three that the study has no name for are the
    contracted supply bus, the certificate bus and what stands on it.
    """

    consumer: str

    @property
    def bus(self) -> str:
        return self.consumer

    @property
    def contracted_bus(self) -> str:
        return f"{self.consumer} contracted"

    @property
    def certificate_bus(self) -> str:
        return f"{self.consumer} certificates"

    @property
    def battery_bus(self) -> str:
        return f"{self.consumer} battery"

    @property
    def load(self) -> str:
        return f"{self.consumer} load"

    @property
    def contracted_link(self) -> str:
        return f"{self.consumer} contracted"

    @property
    def export_link(self) -> str:
        return f"{self.consumer} export"

    @property
    def import_link(self) -> str:
        return f"{self.consumer} import"

    @property
    def battery_store(self) -> str:
        return f"{self.consumer} battery"

    @property
    def charger(self) -> str:
        return f"{self.consumer} battery charger"

    @property
    def discharger(self) -> str:
        return f"{self.consumer} battery discharger"

    @property
    def certificate_target(self) -> str:
        return f"{self.consumer} certificate target"

    @property
    def certificate_balance(self) -> str:
        return f"{self.consumer} certificate balance"

    @property
    def certificate_sink(self) -> str:
        return f"{self.consumer} certificate sink"

    @property
    def excess_constraint(self) -> str:
        return f"{self.consumer} excess"

    @property
    def contracted_cap_constraint(self) -> str:
        return f"{self.consumer} contracted cap"

    @property
    def battery_ratio_constraint(self) -> str:
        return f"{self.consumer} battery ratio"

    def build_generator_name(self, carrier: str) -> str:
        return f"{self.consumer} {carrier}"
