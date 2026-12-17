from __future__ import annotations

from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from typing import NamedTuple

from tz_ps_models import UnknownFrameworkError as ModelsUnknownFrameworkError


class WorkflowError(ValueError):
    step_id: str | None = None
    parameter: str | None = None


@contextmanager
def locate_refusal(step_id: str, parameter: str | None = None) -> Iterator[None]:
    """Leaves a refusal that already names a step as it is, so the innermost place wins."""
    try:
        yield
    except WorkflowError as refusal:
        if refusal.step_id is None:
            refusal.step_id = step_id
            refusal.parameter = parameter
        raise


class MalformedNameError(WorkflowError): ...


class ReservedNameError(WorkflowError): ...


class WorkflowNameClashError(ReservedNameError): ...


class DuplicateStepError(WorkflowError): ...


class DuplicateVariableError(WorkflowError): ...


class StepNotFoundError(WorkflowError): ...


class StepKeyNotFoundError(WorkflowError): ...


class EarlierRunNotEndedError(WorkflowError): ...


class EarlierRunNotStoredError(WorkflowError): ...


class EarlierRunOfAnotherWorkflowError(WorkflowError): ...


class EarlierOutputNotFoundError(WorkflowError): ...


class LoopItemChangedError(WorkflowError): ...


class WorkflowEditError(WorkflowError):
    """An operation of an edit that cannot be applied, or a read that the edit would move. A
    refusal of the workflow that the edit builds is the builder's own error."""


class NodeNotFoundError(WorkflowEditError): ...


class BlockNotFoundError(WorkflowEditError): ...


class NodePositionError(WorkflowEditError): ...


class SlotNotHeldError(WorkflowEditError): ...


class ReadNotKeptError(WorkflowEditError): ...


class ReadMovedError(WorkflowEditError): ...


class RemovedNodeReadError(WorkflowEditError): ...


class RemovedVariableReadError(WorkflowEditError):
    """Of a variable of the workflow, or of a parameter of a function."""


class RenameSourceError(WorkflowEditError): ...


class FunctionStillCalledError(WorkflowEditError): ...


class VariableNotFoundError(WorkflowError): ...


class VariableOrderError(WorkflowError): ...


class NotAStepError(WorkflowError): ...


class UnimportableStepError(WorkflowError): ...


class MissingAnnotationError(WorkflowError): ...


class UnresolvedAnnotationError(WorkflowError): ...


class MissingArgumentError(WorkflowError): ...


class UnknownArgumentError(WorkflowError): ...


class TypeMismatchError(WorkflowError): ...


class UnsupportedValueError(WorkflowError): ...


class UnsupportedVariableTypeError(WorkflowError): ...


class UnsupportedConditionError(WorkflowError): ...


class UnknownOutputAttributeError(WorkflowError): ...


class MissingStopConditionError(WorkflowError): ...


class DuplicateStopConditionError(WorkflowError): ...


class LoopInputOutsideLoopError(WorkflowError): ...


class LoopItemOutsideForEachError(WorkflowError): ...


class StopConditionInForEachError(WorkflowError): ...


class EmptyLoopBodyError(WorkflowError): ...


class EmptyLoopItemsError(WorkflowError): ...


class DuplicateFunctionError(WorkflowError): ...


class UnknownFunctionError(WorkflowError): ...


class RecursiveFunctionError(WorkflowError): ...


class MissingFunctionResultError(WorkflowError): ...


class PassReadOutsideLoopTestError(WorkflowError): ...


class PreviousNotRecordedError(WorkflowError): ...


class ConditionDivisionByZeroError(WorkflowError): ...


class UnsupportedLoopTypeError(WorkflowError): ...


class InvalidPassLimitError(WorkflowError): ...


class UnsupportedReturnTypeError(WorkflowError): ...


class StepPackageBrokenError(WorkflowError): ...


class DuplicateStepNameError(WorkflowError): ...


class UnknownStepError(WorkflowError): ...


class UnsavedNetworkError(WorkflowError): ...


class RunValueFailure(NamedTuple):
    variable: str
    """The name of the variable, carrying no transport prefix."""

    message: str


class InvalidRunValuesError(WorkflowError):
    """Every value a run of a stored workflow refuses, so a form shows each refused field at
    once. ``Workflow.run`` raises the first typed error instead, which decision 2 of #1439
    records."""

    def __init__(self, failures: Iterable[RunValueFailure]) -> None:
        self.failures = tuple(failures)
        listed = "; ".join(failure.message for failure in self.failures)
        super().__init__(f"the run values hold {len(self.failures)} problem(s): {listed}")

    # Exception rebuilds itself from ``args``, which holds the message, not the failures.
    def __reduce__(
        self,
    ) -> tuple[type[InvalidRunValuesError], tuple[tuple[RunValueFailure, ...]]]:
        return (type(self), (self.failures,))


class UndeclaredFrameworkError(WorkflowError): ...


class UnknownFrameworkError(WorkflowError, ModelsUnknownFrameworkError): ...


class FrameworkMismatchError(WorkflowError): ...


class StepOutsideRunError(WorkflowError): ...


class CheckFailedError(WorkflowError): ...


class AttributeHasSeriesError(WorkflowError): ...


class InvalidOperandError(WorkflowError): ...


class UnsetAttributeError(WorkflowError): ...


class SaveTargetError(WorkflowError): ...


class DuplicateConstraintError(WorkflowError): ...


class MalformedConstraintError(WorkflowError): ...


class ConstraintNotFoundError(WorkflowError): ...


class BoundNotFoundError(WorkflowError): ...


class BuildYearsNotSupportedError(WorkflowError): ...


class TimestepNotADateError(WorkflowError): ...


class YearNotOnTimeAxisError(WorkflowError): ...


class SolveFailedError(WorkflowError): ...


class InvalidExpressionError(WorkflowError): ...


class NotOneNumberError(WorkflowError): ...


class ExpressionGapError(WorkflowError): ...


class StepOutputNotRecordedError(WorkflowError): ...


class StepPreviewNotFoundError(WorkflowError): ...


class StepOutputNotKeptError(WorkflowError): ...


class StepOutputExpiredError(WorkflowError): ...


class NetworkNotInOutputError(WorkflowError): ...


class UnreadableOutputError(WorkflowError): ...


class StoredModuleNotFoundError(WorkflowError): ...


class StoredModuleChangedError(WorkflowError): ...


class NotGeneratedCodeError(WorkflowError):
    """``line`` and ``column`` count from 1, as an editor counts them."""

    def __init__(self, line: int, column: int, message: str) -> None:
        super().__init__(line, column, message)
        self.line = line
        self.column = column
        self.message = message

    def __str__(self) -> str:
        return f"line {self.line}, column {self.column}: {self.message}"


class UnannouncedStepModuleError(NotGeneratedCodeError):
    """A parse refused because no ``tz_ps_workflow.steps`` entry point of this process
    announces a module the code imports. A subclass, so a caller that reads any parse
    refusal is unchanged, and a transport can tell this one from code that is not generated
    code: it says the process lacks a step package, not that the code is wrong."""

    def __init__(self, line: int, column: int, message: str, module: str) -> None:
        super().__init__(line, column, message)
        self.module = module


class StepExitedError(WorkflowError):
    """Takes the place of a step's ``SystemExit`` or ``KeyboardInterrupt``, which would stop
    the run's event loop if it left the step's task."""
