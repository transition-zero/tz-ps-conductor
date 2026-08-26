from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Annotated, Any

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    ValidationError,
    model_validator,
)
from pydantic_core import InitErrorDetails, PydanticCustomError
from tz_ps_models import NetworkRef, NetworkStatus, require_addressable_name
from tz_ps_models.values import MetadataValue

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


def _require_a_trimmed_name(name: str) -> str:
    if name.strip() != name:
        raise ValueError(f"name {name!r} has leading/trailing whitespace")
    return name


TrimmedName = Annotated[str, Field(min_length=1), AfterValidator(_require_a_trimmed_name)]
"""What NamedModel accepts, restated so the failure arrives as a 422 with a field entry
rather than as an exception raised inside a model the route has already called."""

AddressableName = Annotated[TrimmedName, AfterValidator(require_addressable_name)]
"""A TrimmedName that a URL path segment can also carry, for the two names a path
names: a project and a network."""


class ProjectCreate(BaseModel):
    name: AddressableName
    description: str = ""


class Project(BaseModel):
    name: str
    description: str = ""


class NetworkCreate(BaseModel):
    name: AddressableName
    # Trimmed for the same reason a name is: Framework.get strips before it looks the
    # name up, so " " would reach it as "" and raise from below the route.
    framework: TrimmedName


class Network(BaseModel):
    project: str
    name: str
    framework: str
    created_at: datetime
    version_id: str | None = None
    status: NetworkStatus = NetworkStatus.NOT_RUN
    """What the last solve made of this version. A version a run authored carries its
    outcome; one a person saved reads NOT_RUN."""

    metadata: dict[str, MetadataValue] = {}
    """The network-level values that solve produced, such as the objective."""


class NetworkPage(BaseModel):
    items: list[Network]


class NetworkVersion(BaseModel):
    version_id: str
    version_number: int
    title: str
    description: str = ""
    created_at: datetime
    parent_version_id: str | None = None
    authoring_run_id: str | None = None
    """The run that wrote this version, or null where a person saved it."""

    status: NetworkStatus = NetworkStatus.NOT_RUN
    """What the solve that wrote this version made of it."""


class NetworkVersionPage(BaseModel):
    items: list[NetworkVersion]


ComponentsByType = dict[str, list[ComponentBody]]
"""Url token to the components of that type, keyed as the outputs mapping is."""


class NetworkComponents(BaseModel):
    """Every component of one version, grouped so a client reads a whole network in one
    call rather than once per type it has to discover first."""

    version_id: str | None = None
    components: ComponentsByType


class NetworkResults(BaseModel):
    """What a version reports as the results of the solve that wrote it.

    The same numbers `/runs/{id}/results` carries, reached from the network rather than
    from the run — a version names the run that authored it, and a run is not the only
    way in.
    """

    version_id: str | None = None
    authoring_run_id: str | None = None
    objective: float
    snapshots: list[str]
    outputs: OutputsByType


class ComponentCreate(BaseModel):
    """Deliberately not the generated discriminated union: import-linter forbids this
    package from importing a framework, so per-type validation happens at runtime
    against the registry, in the framework the network names."""

    model_config = ConfigDict(extra="allow")

    component_type: str = Field(min_length=1)
    # Not an AddressableName: a component is addressed by its collection, never by a
    # path segment of its own, so a "/" in one costs nothing.
    name: TrimmedName

    @model_validator(mode="before")
    @classmethod
    def _refuse_unmapped(cls, value: Any) -> Any:
        """``unmapped`` is filled by an import, from columns the framework declares
        nothing about. Accepting it from a client would store unvalidated data under a
        name nothing declares, which is what the 422 for an unknown attribute prevents
        - reachable again by nesting it.

        Raised with the field's own location rather than as a plain ValueError, which
        would report the whole body and leave the client to read the name out of prose.
        """
        if isinstance(value, dict) and "unmapped" in value:
            raise ValidationError.from_exception_data(
                cls.__name__,
                [
                    InitErrorDetails(
                        type=PydanticCustomError(
                            "import_only",
                            "unmapped is set when a network is imported and cannot be sent",
                        ),
                        loc=("unmapped",),
                        input=value["unmapped"],
                    )
                ],
            )
        return value

    def attributes(self) -> dict[str, Any]:
        return dict(self.model_extra or {})


class ComponentPage(BaseModel):
    items: list[ComponentBody]


class ComponentTypeSpelling(BaseModel):
    url_token: str
    """The plural `{type}` path segment, e.g. `buses`."""

    component_type: str
    """The singular name a component body carries, e.g. `Bus`."""


class ComponentTypesResponse(BaseModel):
    registry_revision: str
    component_types: list[ComponentTypeSpelling]


class Run(BaseModel):
    id: str
    status: RunStatus
    error: str | None = None
    network: NetworkRef | None = None
    output_version_id: str | None = None
    """The network version this run wrote its results onto. Follow it to read the solved
    model; None until the run reaches an outcome, and for a solve of a model never
    saved."""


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
