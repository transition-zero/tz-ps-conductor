from __future__ import annotations

from typing import TYPE_CHECKING

from tz_ps_composer import Project

if TYPE_CHECKING:
    from collections.abc import Sequence

    from tests.acceptance.drivers.interfaces import ListingOrder


class PythonProjectDriver:
    def has_project(self, project: str) -> None:
        Project.create(project)

    def rename(self, project: str, new_name: str) -> None:
        raise NotImplementedError

    def confirm_listed_order(self, order: ListingOrder, projects: Sequence[str]) -> None:
        raise NotImplementedError

    def confirm_counts(self, project: str, networks: int) -> None:
        raise NotImplementedError
