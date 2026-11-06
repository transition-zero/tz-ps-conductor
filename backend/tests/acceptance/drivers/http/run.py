from __future__ import annotations

from collections.abc import Mapping, Sequence


class HttpRunDriver:
    def __init__(self, base_url: str) -> None:
        self.base_url = base_url

    def solve(self, project: str, network: str, params: Mapping[str, object]) -> None:
        raise NotImplementedError

    def confirm_succeeded(self) -> None:
        raise NotImplementedError

    def confirm_objective_matches_reference(self, objective: float) -> None:
        raise NotImplementedError

    def confirm_prices_match_reference(self, prices: Mapping[str, Sequence[float]]) -> None:
        raise NotImplementedError

    def confirm_idle_snapshots(self, generator: str, count: int) -> None:
        raise NotImplementedError

    def confirm_link_delay(self, link: str, snapshots: int) -> None:
        raise NotImplementedError

    def confirm_solve_refused(self, reason: str) -> None:
        raise NotImplementedError
