from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, ConfigDict, Field
from tz_ps_models import NetworkRef

PROBLEM_JSON = "application/problem+json"

ComponentBody = dict[str, Any]
"""One component as it travels on the wire, keyed by attribute name."""


class FieldError(BaseModel):
    location: str
    """Dotted path to the field that failed, e.g. ``body.name``."""

    message: str


class Error(BaseModel):
    """An RFC 9457 problem document. Open to extension members by design, so a client
    ignores what it does not recognise rather than rejecting the body."""

    model_config = ConfigDict(extra="allow")

    type: str
    title: str
    status: int
    detail: str
    instance: str | None = None
    errors: list[FieldError] | None = None


_COMPONENT_REF = "#/components/schemas/{model}"


def problem_responses(*statuses: int) -> dict[int | str, dict[str, Any]]:
    """Error responses for a route's OpenAPI. A reference rather than `model`, which
    FastAPI would file under the route's own media type instead of problem+json;
    ``problem_schemas`` is what puts the target in the document."""
    content = {PROBLEM_JSON: {"schema": {"$ref": _COMPONENT_REF.format(model="Error")}}}
    return {status: {"content": content} for status in statuses}


def problem_schemas() -> dict[str, Any]:
    """``Error`` and everything it references, keyed by name, for components/schemas."""
    schema = Error.model_json_schema(ref_template=_COMPONENT_REF)
    referenced = schema.pop("$defs", {})
    return {**referenced, "Error": schema}


class RunStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1)
    description: str = ""


class Project(BaseModel):
    name: str
    description: str = ""


class NetworkCreate(BaseModel):
    name: str = Field(min_length=1)
    framework: str = Field(min_length=1)


class Network(BaseModel):
    project: str
    name: str
    framework: str
    created_at: datetime
    version_id: str | None = None


class NetworkPage(BaseModel):
    items: list[Network]


class ComponentCreate(BaseModel):
    """Deliberately not the generated discriminated union: import-linter forbids this
    package from importing a framework, so per-type validation happens at runtime
    against the registry, in the framework the network names."""

    model_config = ConfigDict(extra="allow")

    component_type: str = Field(min_length=1)
    name: str = Field(min_length=1)

    def attributes(self) -> dict[str, Any]:
        return dict(self.model_extra or {})


class ComponentPage(BaseModel):
    items: list[ComponentBody]


class ComponentTypesResponse(BaseModel):
    registry_revision: str
    component_types: list[str]


class Run(BaseModel):
    id: str
    status: RunStatus
    error: str | None = None
    network: NetworkRef | None = None


SeriesByComponent = dict[str, list[float]]
"""Component name to its series, one value per snapshot."""

SeriesByField = dict[str, SeriesByComponent]
"""Output field name to the components reporting it."""

OutputsByType = dict[str, SeriesByField]
"""Public component-type name to the fields its components report."""


class RunResults(BaseModel):
    # No defaults: the contract requires all four, and a default would leave them out of
    # the generated schema's required list.
    run_id: str
    objective: float
    snapshots: list[str]
    outputs: OutputsByType
