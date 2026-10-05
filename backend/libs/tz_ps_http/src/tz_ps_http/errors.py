from __future__ import annotations


class HttpError(ValueError): ...


class ComponentTypeMismatchError(HttpError):
    """The body's ``component_type`` names a different type from the path segment.

    Both may name types this deployment knows, so it is not an unknown component type.
    """


class UnreportableObjectiveError(HttpError):
    """The run finished, but its objective is not a number the response can carry.

    The contract types the objective as a number, so an absent one and a non-finite one
    are both refused here rather than reaching the JSON encoder, which raises on them.
    """

    def __init__(self, subject: str, reason: str) -> None:
        super().__init__(f"{subject} reports an objective that {reason}")


class UnsupportedMediaTypeError(HttpError):
    """Checked by the route, because the body is bytes rather than a model, and FastAPI
    matches a media type only for a body it parses itself.
    """

    def __init__(self, given: str, wanted: str) -> None:
        super().__init__(f"this route reads {wanted}, not {given or 'a body with no media type'}")


class PreconditionFailedError(HttpError):
    def __init__(self, expected: str, found: str) -> None:
        super().__init__(
            f"the If-Match names version {expected!r}, and the network is now at {found!r}"
        )


class ComponentNameReservedError(HttpError):
    """A client resolves ``.`` and ``..`` out of a URL path before it sends it, so a
    component given either name could never be read back at its own URL."""

    def __init__(self, name: str) -> None:
        super().__init__(f"a component cannot be named {name!r}, which a URL path cannot carry")
