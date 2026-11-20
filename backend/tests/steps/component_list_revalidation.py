from __future__ import annotations

from pytest_bdd import parsers, when

from tests.steps.api_lifecycle import LifecycleContext
from tests.steps.read_revalidation import (
    FrameworkReadContext,
    _as_form,
    _first_etag,
    _response,
    _send,
)
from tests.support.api_client import components_url


@when("the ETag the listing was served is remembered")
def _(lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext) -> None:
    framework_read_context.first = _response(lifecycle_context)


@when(
    parsers.parse(
        'the "{segment}" of "{project}"/"{network}" are listed with the {form} remembered ETag'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    framework_read_context: FrameworkReadContext,
    segment: str,
    project: str,
    network: str,
    form: str,
) -> None:
    etag = _as_form(_first_etag(framework_read_context), form)
    _send(lifecycle_context, components_url(segment, project, network), etag)
