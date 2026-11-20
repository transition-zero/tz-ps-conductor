from __future__ import annotations

from typing import TYPE_CHECKING

from tz_ps_models import NetworkOrder

from tests.acceptance.drivers.python_api.project import find_library_name
from tz_ps_conductor import Project

if TYPE_CHECKING:
    from tz_ps_models import NetworkSummary

_PAGE_LIMIT = 200


def list_network_summaries(order: NetworkOrder) -> list[NetworkSummary]:
    factory = Project.build_default_factory()
    summaries: list[NetworkSummary] = []
    while True:
        page = factory.list_network_summaries(order, limit=_PAGE_LIMIT, offset=len(summaries))
        summaries.extend(page.items)
        if not page.items or len(summaries) >= page.total:
            return summaries


def find_network_summary(project: str, network: str) -> NetworkSummary:
    for summary in list_network_summaries(NetworkOrder.NAME):
        if (summary.key.project, summary.key.name) == (find_library_name(project), network):
            return summary
    raise AssertionError(f"expected every project's networks to list {network!r} of {project!r}")
