from __future__ import annotations

from collections.abc import Mapping


class HttpError(ValueError): ...


class ComponentTypeMismatchError(HttpError):
    """The body's ``component_type`` names a different type from the path segment.

    Both may name types this deployment knows, so it is not an unknown component type.
    """


class FrameworkNotFoundError(HttpError):
    """A framework missing from a ``/frameworks/…`` path. One named anywhere else (a
    body, a filter, or a ``/projects/…`` path) is ``UnknownFrameworkError`` instead."""


class ComponentTypeNotFoundError(HttpError):
    """A component type missing from a path. One named in a body or a filter is
    ``UnknownComponentTypeError`` instead."""


class UnreportableObjectiveError(HttpError):
    """The run finished, but its objective is not a number the response can carry.

    A non-finite objective is refused here rather than reaching the JSON encoder, which
    raises on it.
    """

    def __init__(self, subject: str, reason: str) -> None:
        super().__init__(f"{subject} reports an objective that {reason}")


class UnsupportedMediaTypeError(HttpError):
    """Checked by the route, because FastAPI refuses no media type: it parses a body in
    any JSON one and hands any other over as bytes.
    """

    def __init__(self, given: str, wanted: str) -> None:
        super().__init__(f"this route reads {wanted}, not {given or 'a body with no media type'}")


class PreconditionFailedError(HttpError):
    def __init__(self, expected: str, found: str) -> None:
        super().__init__(
            f"the If-Match names version {expected!r}, and the network is now at {found!r}"
        )


class UnreadableWorkflowError(HttpError):
    """The stored code of the version a copy reads does not read back.

    A read of that version answers the code with ``unreadable_reason``, because the code is
    the source of truth (decision 11 of #1438). A copy cannot do the same: it writes the
    source's code with its own name in it, so it has to read the code back first.
    """

    def __init__(self, name: str, reason: str) -> None:
        super().__init__(f"the stored code of {name!r} does not read back: {reason}")


class ComponentNameReservedError(HttpError):
    """A client resolves ``.`` and ``..`` out of a URL path before it sends it, so a
    component given either name could never be read back at its own URL."""

    def __init__(self, name: str) -> None:
        super().__init__(f"a component cannot be named {name!r}, which a URL path cannot carry")


class BatchRefusedError(HttpError):
    """Reported as ``cause`` would be from an item route. ``operation`` names the one
    operation that refused, if one did; ``relocated`` rewrites a location in the cause's
    ``errors`` to the operation that wrote what it names."""

    def __init__(
        self,
        cause: Exception,
        *,
        operation: str | None = None,
        field: str | None = None,
        relocated: Mapping[str, str] | None = None,
    ) -> None:
        super().__init__(str(cause))
        self.cause = cause
        self.operation = operation
        self.field = field
        self.relocated = dict(relocated or {})


class UnconvertibleGraphError(HttpError): ...


class WorkflowReportNotFoundError(HttpError):
    """A step that holds no report, which a collect step that has not ended does not."""


class WorkflowRunUnreadableError(HttpError):
    """Also raised when the JSON form cannot hold a part of the run's graph."""


class InvalidWorkflowError(HttpError):
    """A JSON workflow the builder or a conversion refused. ``location`` is the path in
    the document, under ``body.workflow``, so a client can point at the fault: decision 7
    of #1438. A location that starts with ``body.`` is taken as it stands, for a field of
    a request whose body is not a document, such as the destination name of a copy."""

    def __init__(
        self,
        location: str,
        detail: str,
        step_id: str | None = None,
        parameter: str | None = None,
    ) -> None:
        super().__init__(detail)
        self.location = location
        self.step_id = step_id
        self.parameter = parameter


class PreconditionRequiredError(HttpError):
    """A write to a workflow that exists carries no ``If-Match``. #817 says one person
    edits a workflow at a time, so there is no form of the write without one: decision 5
    of #1438."""

    def __init__(self, name: str) -> None:
        super().__init__(
            f"a write to the workflow {name!r} carries an If-Match naming the version it "
            "read; read the workflow, and send its version_id back"
        )
