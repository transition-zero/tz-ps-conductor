"""What a test does when the Sienna runtime is not provisioned on this machine."""

from __future__ import annotations

import os
from typing import Final, NoReturn

import pytest

NOT_PROVISIONED: Final = (
    "the Sienna runtime is not provisioned on this machine; run `tz-ps-composer provision "
    "sienna`, as the sienna-runtime workflow does"
)
# Set by the sienna-runtime workflow, which provisions the runtime first, so a missing one
# there is a broken provision. Every other CI job runs these tests with no runtime.
RUNTIME_REQUIRED_VARIABLE: Final = "TZ_PS_SIENNA_RUNTIME_REQUIRED"


def report_no_runtime() -> NoReturn:
    if os.environ.get(RUNTIME_REQUIRED_VARIABLE):
        pytest.fail(NOT_PROVISIONED)
    pytest.skip(NOT_PROVISIONED)
