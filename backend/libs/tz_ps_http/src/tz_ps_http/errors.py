from __future__ import annotations


class HttpError(ValueError): ...


class ComponentTypeMismatchError(HttpError):
    """The body's ``component_type`` names a different type from the path segment.

    Both may name types this deployment knows, so it is not an unknown component type.
    """


class AmbiguousComponentTypeError(HttpError):
    """The catalogue's two spellings do not pair up one to one: a url token naming more
    than one component type, or a type addressed by more than one url token.

    Nothing forbids it. A framework declares its own vocabulary and knows nothing of its
    siblings, and one framework can declare the clash by itself. It is refused rather
    than resolved because either answer would be wrong for one of them, and which one
    survived would depend on registration order.
    """


class UnreportableObjectiveError(HttpError):
    """The run finished, but its objective is not a number the response can carry.

    The contract types the objective as a number, so an absent one and a non-finite one
    are both refused here rather than reaching the JSON encoder, which raises on them.
    """

    def __init__(self, run_id: str, reason: str) -> None:
        super().__init__(f"run {run_id!r} reports an objective that {reason}")
        self.run_id = run_id


class NetworkNotSolvedError(HttpError):
    """The version asked for carries no results, because no run has written any onto it.

    Its own type rather than the run's `UnreportableObjectiveError`: nothing here is a
    run, and reporting one would send a caller looking for a run id that does not exist.
    """

    def __init__(self, project: str, name: str, status: str) -> None:
        super().__init__(
            f"network {name!r} in project {project!r} has no results to report (status {status})"
        )
        self.project = project
        self.name = name
        self.status = status
