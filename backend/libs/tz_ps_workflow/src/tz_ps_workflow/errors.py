from __future__ import annotations

from tz_ps_models import UnknownFrameworkError as ModelsUnknownFrameworkError


class WorkflowError(ValueError): ...


class MalformedNameError(WorkflowError): ...


class ReservedNameError(WorkflowError): ...


class DuplicateStepError(WorkflowError): ...


class DuplicateVariableError(WorkflowError): ...


class StepNotFoundError(WorkflowError): ...


class StepKeyNotFoundError(WorkflowError): ...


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


class StepExitedError(WorkflowError):
    """Takes the place of a step's ``SystemExit`` or ``KeyboardInterrupt``, which would stop
    the run's event loop if it left the step's task."""
