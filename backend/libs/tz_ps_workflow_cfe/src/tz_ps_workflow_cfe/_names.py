from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class BuyerNames:
    """Every component name that ``add_buyer`` writes, from the buyer's own name.

    The spellings follow ``PyPSA/247-cfe@7d4c55f:scripts/solve_network.py:630-800``, so a
    reader of both sees the same names. The three that the study has no name for are the
    PPA bus, the certificate bus and what stands on it.
    """

    buyer: str

    @property
    def bus(self) -> str:
        return self.buyer

    @property
    def ppa_bus(self) -> str:
        return f"{self.buyer} ppa"

    @property
    def certificate_bus(self) -> str:
        return f"{self.buyer} certificates"

    @property
    def battery_bus(self) -> str:
        return f"{self.buyer} battery"

    @property
    def load(self) -> str:
        return f"{self.buyer} load"

    @property
    def ppa_link(self) -> str:
        return f"{self.buyer} ppa"

    @property
    def export_link(self) -> str:
        return f"{self.buyer} export"

    @property
    def import_link(self) -> str:
        return f"{self.buyer} import"

    @property
    def battery_store(self) -> str:
        return f"{self.buyer} battery"

    @property
    def charger(self) -> str:
        return f"{self.buyer} battery charger"

    @property
    def discharger(self) -> str:
        return f"{self.buyer} battery discharger"

    @property
    def certificate_target(self) -> str:
        return f"{self.buyer} certificate target"

    @property
    def certificate_balance(self) -> str:
        return f"{self.buyer} certificate balance"

    @property
    def certificate_sink(self) -> str:
        return f"{self.buyer} certificate sink"

    @property
    def excess_constraint(self) -> str:
        return f"{self.buyer} excess"

    @property
    def ppa_cap_constraint(self) -> str:
        return f"{self.buyer} ppa cap"

    @property
    def battery_ratio_constraint(self) -> str:
        return f"{self.buyer} battery ratio"

    def build_generator_name(self, carrier: str) -> str:
        return f"{self.buyer} {carrier}"
