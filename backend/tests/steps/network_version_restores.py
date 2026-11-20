"""The steps here share ``lifecycle_context`` with api_lifecycle.py and read the version
ids a scenario names from network_versions.py's ``versions_context``."""

from __future__ import annotations

from pytest_bdd import parsers, when

from tests.steps.api_lifecycle import LifecycleContext, _client
from tests.steps.network_versions import VersionsContext
from tests.support.api_client import network_url


@when(parsers.parse('version "{label}" of network "{network}" of "{project}" is restored'))
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    label: str,
    network: str,
    project: str,
) -> None:
    version_id = versions_context.by_label[label]
    lifecycle_context.response = _client(lifecycle_context).post(
        f"{network_url(project, network)}/versions/{version_id}:restore"
    )
