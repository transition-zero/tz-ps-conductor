from __future__ import annotations

from collections.abc import Iterable
from typing import TYPE_CHECKING, NamedTuple

if TYPE_CHECKING:
    from tz_ps_models.constraints import ConstraintProblem
    from tz_ps_models.dimensions import DimensionProblem
    from tz_ps_models.network_import import LocatedMessage
    from tz_ps_models.references import UnresolvedReference
    from tz_ps_models.run_method import MethodPrecondition
    from tz_ps_models.snapshot_weightings import WeightingProblem


class ModelsError(ValueError): ...


class ConstraintError(ModelsError): ...


class ConstraintSyntaxError(ConstraintError):
    """``position`` is the 0-based offset of the character at fault in the expression text,
    counted in Python characters (code points). ``end``, counted the same way, is just past
    what starts there: a token, or the call, reference, filter or condition the refusal
    names. A refusal anchored on an operator marks the operator alone."""

    def __init__(self, message: str, position: int, end: int) -> None:
        super().__init__(f"{message} (at position {position})")
        self.message = message
        self.position = position
        self.end = end


class ConstraintCheckError(ConstraintError):
    """A constraint that parses but that its kinds or shapes refuse. ``position`` and
    ``end`` count code points, as ``ConstraintSyntaxError``'s do."""

    def __init__(self, message: str, position: int, end: int) -> None:
        super().__init__(f"{message} (at position {position})")
        self.message = message
        self.position = position
        self.end = end


class DivisionByZeroError(ConstraintError):
    """A division whose divisor is zero in a cell that holds a value. ``position`` and
    ``end`` mark the operator, counted as ``ConstraintSyntaxError``'s are."""

    def __init__(self, position: int, end: int) -> None:
        super().__init__(f"This divides by zero. (at position {position})")
        self.message = "This divides by zero."
        self.position = position
        self.end = end


class UnknownComponentTypeError(ModelsError): ...


class AttachedComponentRenameError(ModelsError): ...


class UnknownFrameworkError(ModelsError): ...


class UnknownMethodError(ModelsError): ...


class UnknownStartingPresetError(ModelsError):
    def __init__(self, panel_id: str, preset: str) -> None:
        super().__init__(
            f"starting panel {panel_id!r} names view preset {preset!r}, "
            "which this framework does not declare"
        )
        self.panel_id = panel_id
        self.preset = preset


class MethodNotApplicableError(ModelsError):
    def __init__(self, method: str, reason: MethodPrecondition) -> None:
        super().__init__(f"method {method!r} cannot run on this version: {reason.unmet_detail}")
        self.method = method
        self.reason = reason


class UnsupportedFrameworkWarning(UserWarning): ...


class UndeclaredComponentWarning(UserWarning): ...


class PartYearInvestmentWarning(UserWarning): ...


class UnscaledInvestmentWarning(UserWarning): ...


class TimestepGapsWarning(UserWarning): ...


class ValueCountError(ModelsError):
    """A value holds the wrong number of entries.

    ``NetworkModel.validate_values`` checks every series too, and reports a wrong count
    as an ``Inconsistency`` in ``InvalidNetworkValuesError``. A call that writes a value
    through the keyword form of an add or ``ComponentHandle.set`` checks the count
    itself once the timesteps are known. A constant needs no network to judge, so
    that case is checked at construction."""

    def __init__(self, message: str, failures: tuple[AttributeFailure, ...] = ()) -> None:
        super().__init__(message)
        self.failures = failures


class AttributeFailure(NamedTuple):
    """One attribute a framework refused, and why."""

    attribute: str
    """The dotted path within the attributes, carrying no transport prefix: this layer
    does not know that the attributes arrived in a request body."""

    message: str


class ValueShapeError(ModelsError):
    def __init__(self, message: str, failures: tuple[AttributeFailure, ...] = ()) -> None:
        super().__init__(message)
        self.failures = failures


class BreakpointOrderError(ValueShapeError):
    """A curve's breakpoints must strictly increase along the x axis. PyPSA sorts
    them on import, so a curve stored out of order is read back meaning something
    else.

    A ValueShapeError so that the HTTP problem mapping, which finds an error by its
    class, reports it as 422 invalid-component-attributes with the other shape refusals.
    It also refuses a curve holding a non-finite number, because a curve is published
    as an object of number to number and neither half has a spelling for one.
    """


class AttributeCollisionError(ModelsError): ...


class UnpinnedNetworkError(ModelsError): ...


class AmbiguousRunValuesKeyError(ModelsError): ...


class PartialNetworkError(ModelsError):
    """A question about the whole network was asked of a page of its components."""


class InvalidComponentSelectionError(ModelsError): ...


class InvalidTimestepWindowError(ModelsError): ...


class UnknownAttributeError(ModelsError): ...


class InvalidObjectKeyError(ModelsError): ...


class NulCharacterError(ModelsError): ...


class MalformedParameterError(ModelsError): ...


class MalformedPreviewError(ModelsError): ...


class SeriesLengthMismatchError(ModelsError): ...


class StructuredTimestepsError(ModelsError):
    """A time axis whose label is itself several labels, such as a pandas MultiIndex of
    an investment period and a timestep."""


class GroupOrderError(ModelsError): ...


class UndeclarableFigureError(ModelsError):
    """A framework declares a figure this release cannot store."""


class Inconsistency(NamedTuple):
    """A value, count or curve problem. A reference that names nothing is an
    ``UnresolvedReference`` instead."""

    component_type: str
    name: str
    attribute: str
    message: str

    @property
    def location(self) -> str:
        return f"{self.component_type}.{self.name}.{self.attribute}"


class SolveParamFailure(NamedTuple):
    param: str
    """The dotted path within the solve params, carrying no transport prefix."""

    message: str


class InvalidSolveParamsError(ModelsError):
    def __init__(self, failures: Iterable[SolveParamFailure]) -> None:
        self.failures = tuple(failures)
        listed = "; ".join(f"{failure.param} {failure.message}" for failure in self.failures)
        super().__init__(f"the solve params hold {len(self.failures)} problem(s): {listed}")

    # Exception rebuilds itself from ``args``, which holds the message, not the failures.
    def __reduce__(
        self,
    ) -> tuple[type[InvalidSolveParamsError], tuple[tuple[SolveParamFailure, ...]]]:
        return (type(self), (self.failures,))


class InvalidNetworkValuesError(ModelsError):
    def __init__(self, problems: Iterable[UnresolvedReference | Inconsistency]) -> None:
        self.problems = tuple(problems)
        if not self.problems:
            raise ValueError("an InvalidNetworkValuesError needs at least one problem")
        listed = "; ".join(f"{problem.location} {problem.message}" for problem in self.problems)
        super().__init__(f"{self.summary}: {listed}")

    @property
    def summary(self) -> str:
        count = len(self.problems)
        return f"the network holds {count} problem{'' if count == 1 else 's'}"

    # Exception rebuilds itself from ``args``, which holds the message, not the list the
    # constructor takes.
    def __reduce__(
        self,
    ) -> tuple[
        type[InvalidNetworkValuesError],
        tuple[tuple[UnresolvedReference | Inconsistency, ...]],
    ]:
        return (type(self), (self.problems,))


class InvalidNetworkFileError(ModelsError):
    """A file read, and its content was refused. Each problem carries its own ``type``
    slug. A reader that locates no problem yet raises it with ``detail`` alone, and the
    import then answers that text and an empty list."""

    def __init__(self, problems: Iterable[LocatedMessage] = (), detail: str = "") -> None:
        self.problems = tuple(problems)
        self.detail = detail
        super().__init__(detail or self._build_listing())

    @property
    def summary(self) -> str:
        count = len(self.problems)
        return f"the file holds {count} problem{'' if count == 1 else 's'}"

    def _build_listing(self) -> str:
        return f"{self.summary}: {build_located_listing(self.problems)}"

    # Exception rebuilds itself from ``args``, which holds the message, not the list the
    # constructor takes.
    def __reduce__(
        self,
    ) -> tuple[type[InvalidNetworkFileError], tuple[tuple[LocatedMessage, ...], str]]:
        return (type(self), (self.problems, self.detail))


def build_located_listing(problems: Iterable[LocatedMessage]) -> str:
    """Each message after the place it is about."""
    # Each message is a sentence of its own, so a colon holds the place apart from it.
    return "; ".join(
        f"{problem.location}: {problem.message}" if problem.location else problem.message
        for problem in problems
    )


class InvalidConstraintsError(ModelsError):
    def __init__(self, problems: Iterable[ConstraintProblem]) -> None:
        self.problems = tuple(problems)
        if not self.problems:
            raise ValueError("an InvalidConstraintsError needs at least one problem")
        listed = "; ".join(_describe_constraint_problem(problem) for problem in self.problems)
        super().__init__(f"{self.summary}: {listed}")

    @property
    def summary(self) -> str:
        names = ", ".join(sorted({repr(problem.name) for problem in self.problems}))
        count = len(self.problems)
        return f"{count} constraint problem{'' if count == 1 else 's'}, in {names}"

    # Exception rebuilds itself from ``args``, which holds the message, not the list the
    # constructor takes.
    def __reduce__(
        self,
    ) -> tuple[type[InvalidConstraintsError], tuple[tuple[ConstraintProblem, ...]]]:
        return (type(self), (self.problems,))


class InvalidDerivedValuesError(ModelsError):
    def __init__(self, problems: Iterable[ConstraintProblem]) -> None:
        self.problems = tuple(problems)
        if not self.problems:
            raise ValueError("an InvalidDerivedValuesError needs at least one problem")
        listed = "; ".join(_describe_constraint_problem(problem) for problem in self.problems)
        super().__init__(f"{self.summary}: {listed}")

    @property
    def summary(self) -> str:
        names = ", ".join(sorted({repr(problem.name) for problem in self.problems}))
        count = len(self.problems)
        return f"{count} derived value problem{'' if count == 1 else 's'}, in {names}"

    # Exception rebuilds itself from ``args``, which holds the message, not the list the
    # constructor takes.
    def __reduce__(
        self,
    ) -> tuple[type[InvalidDerivedValuesError], tuple[tuple[ConstraintProblem, ...]]]:
        return (type(self), (self.problems,))


class InvalidSnapshotWeightingsError(ModelsError):
    """``unlisted`` counts the problems left out of ``problems``, which the message names
    so that a caller does not fix the listed ones only to be refused again."""

    def __init__(self, problems: Iterable[WeightingProblem], unlisted: int = 0) -> None:
        self.problems = tuple(problems)
        self.unlisted = unlisted
        if not self.problems:
            raise ValueError("an InvalidSnapshotWeightingsError needs at least one problem")
        listed = "; ".join(f"{problem.location}: {problem.message}" for problem in self.problems)
        if unlisted > 0:
            listed += f"; and {unlisted} more"
        super().__init__(f"snapshot weightings refused: {listed}")

    # Exception rebuilds itself from ``args``, which holds the message, not the list the
    # constructor takes.
    def __reduce__(
        self,
    ) -> tuple[type[InvalidSnapshotWeightingsError], tuple[tuple[WeightingProblem, ...], int]]:
        return (type(self), (self.problems, self.unlisted))


class InvalidDimensionsError(ModelsError):
    def __init__(self, problems: Iterable[DimensionProblem]) -> None:
        self.problems = tuple(problems)
        if not self.problems:
            raise ValueError("an InvalidDimensionsError needs at least one problem")
        listed = "; ".join(f"{problem.location}: {problem.message}" for problem in self.problems)
        super().__init__(f"dimensions refused: {listed}")

    # Exception rebuilds itself from ``args``, which holds the message, not the list the
    # constructor takes.
    def __reduce__(
        self,
    ) -> tuple[type[InvalidDimensionsError], tuple[tuple[DimensionProblem, ...]]]:
        return (type(self), (self.problems,))


class UnknownDimensionError(ModelsError):
    def __init__(self, dimension: str) -> None:
        super().__init__(f"the network holds no dimension {dimension!r}")
        self.dimension = dimension


class UnknownLabelError(ModelsError):
    def __init__(self, dimension: str, key: str) -> None:
        super().__init__(f"the dimension {dimension!r} holds no label {key!r}")
        self.dimension = dimension
        self.key = key


class LabelRequiredError(ModelsError):
    """``attribute`` is None for a read that names no attribute: every result of a version,
    its measures, or its derived values."""

    def __init__(self, attribute: str | None, dimension: str) -> None:
        if attribute is None:
            message = (
                f"the network holds its results and measures once for each label of the "
                f"dimension {dimension!r}, so this read must name a label of it"
            )
        else:
            message = (
                f"{attribute!r} has no value of its own, so a read of it must name a label "
                f"of the dimension {dimension!r}"
            )
        super().__init__(message)
        self.attribute = attribute
        self.dimension = dimension


def _describe_constraint_problem(problem: ConstraintProblem) -> str:
    where = "" if problem.position is None else f" (at position {problem.position})"
    return f"{problem.name!r} {problem.message}{where}"


class ConstraintsNotSupportedError(ModelsError):
    def __init__(self, framework_name: str) -> None:
        self.framework_name = framework_name
        super().__init__(f"the {framework_name} framework takes no custom constraints")

    def __reduce__(self) -> tuple[type[ConstraintsNotSupportedError], tuple[str]]:
        return (type(self), (self.framework_name,))
