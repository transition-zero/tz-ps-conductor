from __future__ import annotations

from typing import TYPE_CHECKING

from tests.acceptance.drivers.interfaces import UNASSIGNED_PROJECT
from tz_ps_conductor import Project

if TYPE_CHECKING:
    from collections.abc import Sequence

    from tests.acceptance.drivers.interfaces import ListingOrder


def find_library_name(project: str) -> str:
    return "" if project == UNASSIGNED_PROJECT else project


def get_project(project: str) -> Project:
    return Project.get(find_library_name(project))


class PythonProjectDriver:
    def has_project(self, project: str) -> None:
        Project.create(project)

    def rename(self, project: str, new_name: str) -> None:
        Project.get(project).rename(new_name)

    def confirm_listed_order(self, order: ListingOrder, projects: Sequence[str]) -> None:
        """The library lists projects in no order, so this checks that the listed records
        order them so: by name, or by when each was last updated."""
        wanted = set(projects)
        records = sorted(
            (
                record
                for record in Project.build_default_factory().list_project_records()
                if record.project.name in wanted
            ),
            key=lambda record: record.project.name,
        )
        if order != "name":
            records.sort(
                key=lambda record: record.last_updated_at, reverse=order == "last updated first"
            )
        listed = [record.project.name for record in records]
        if listed != list(projects):
            raise AssertionError(
                f"expected the projects listed as {list(projects)}, found {listed}"
            )

    def confirm_counts(self, project: str, networks: int) -> None:
        factory = Project.build_default_factory()
        read = factory.get_project_record(project)
        listed = next(
            (record for record in factory.list_project_records() if record.project.name == project),
            None,
        )
        last_updated = max(
            [
                read.updated_at,
                *(
                    record.version.created_at
                    for record in factory.get(project).list_network_records()
                ),
            ]
        )
        for source, found in (("read", read), ("listed", listed)):
            if found is None:
                raise AssertionError(f"expected the projects listed to hold {project!r}")
            counted = (found.network_count, found.last_updated_at)
            if counted != (networks, last_updated):
                raise AssertionError(
                    f"expected {project!r} {source} to count {networks} networks, last updated "
                    f"at {last_updated}, found {counted[0]} networks, last updated at {counted[1]}"
                )
