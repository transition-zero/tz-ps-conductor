from __future__ import annotations

import os


def build_child_pytest_environment(**variables: str) -> dict[str, str]:
    """``PYTEST_ADDOPTS`` is left out: a ``-n`` in it would reach the child pytest, where
    xdist spreads a probe's scenarios over workers and aborts a forked mutmut run on macOS."""
    inherited = {name: value for name, value in os.environ.items() if name != "PYTEST_ADDOPTS"}
    return {**inherited, **variables}
