from __future__ import annotations

import pickle


class RecordedStepError(Exception):
    """Stands in, in a recorder's record, for a step's error that pickle cannot carry there and
    back, and keeps the error's type name and message."""

    def __init__(self, error_type: str, message: str) -> None:
        super().__init__(message)
        self.error_type = error_type

    def __reduce__(self) -> tuple[type[RecordedStepError], tuple[str, str]]:
        return (RecordedStepError, (self.error_type, str(self)))


def build_recordable_error(error: Exception) -> Exception:
    """DBOS pickles a step's error, and reads it back on a replay."""
    try:
        pickle.loads(pickle.dumps(error))
    except Exception:
        return RecordedStepError(type(error).__name__, str(error))
    return error


def find_error_type(error: BaseException) -> str:
    if isinstance(error, RecordedStepError):
        return error.error_type
    return type(error).__name__
