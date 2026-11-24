from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_models import ExportFailureReason, ExportOutcome, ObjectKey

_FILE_KEY = ObjectKey("exports/e1/file")
_REASON = ExportFailureReason.NETWORK_FILE_UNWRITABLE


@pytest.mark.parametrize(
    "fields",
    [
        {},
        {"file_key": _FILE_KEY, "failure_reason": _REASON, "detail": "refused"},
        {"file_key": _FILE_KEY, "detail": "refused"},
        {"failure_reason": _REASON},
        {"detail": "refused"},
    ],
    ids=["nothing", "file-and-failure", "file-and-detail", "failure-without-detail", "detail"],
)
def test_an_outcome_that_is_neither_one_success_nor_one_failure_is_refused(
    fields: dict[str, Any],
) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="an export outcome"):
        ExportOutcome(**fields)
