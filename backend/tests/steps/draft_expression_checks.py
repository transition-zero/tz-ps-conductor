from __future__ import annotations

import json
from typing import Any

from pytest_bdd import parsers, then, when

from tests.steps.api_client import network_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext


def _build_draft(operations: str, version_id: str) -> dict[str, Any]:
    return {"version_id": version_id, "operations": json.loads(operations)}


def _check_against_draft(
    context: LifecycleContext, constraints: str, operations: str, version_id: str
) -> None:
    context.response = post(
        _client(context),
        f"{network_url()}/constraints:check",
        {"constraints": json.loads(constraints), "draft": _build_draft(operations, version_id)},
    )


@when(
    parsers.re(
        r"the constraints (?P<constraints>\[.*\]) are checked against the draft "
        r'(?P<operations>\[.*\]) on version "(?P<label>[^"]+)"$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    constraints: str,
    operations: str,
    label: str,
) -> None:
    version_id = versions_context.by_label[label]
    _check_against_draft(lifecycle_context, constraints, operations, version_id)


@when(
    parsers.re(
        r"the constraints (?P<constraints>\[.*\]) are checked against the draft "
        r'(?P<operations>\[.*\]) on the version id "(?P<version_id>[^"]+)"$'
    )
)
def _(
    lifecycle_context: LifecycleContext, constraints: str, operations: str, version_id: str
) -> None:
    _check_against_draft(lifecycle_context, constraints, operations, version_id)


@when(
    parsers.re(
        r'"(?P<reference>.+?)" is previewed as an? (?P<mode>derived value|constraint) in the '
        r'draft (?P<operations>\[.*\]) on version "(?P<label>[^"]+)"$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    reference: str,
    mode: str,
    operations: str,
    label: str,
) -> None:
    body = {
        "mode": "derived" if mode == "derived value" else "constraint",
        "reference": reference.replace('\\"', '"'),
        "draft": _build_draft(operations, versions_context.by_label[label]),
    }
    url = f"{network_url()}/expressions:preview"
    lifecycle_context.response = post(_client(lifecycle_context), url, body)


@then(parsers.parse('the preview names version "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    assert _body(lifecycle_context)["version_id"] == versions_context.by_label[label]
