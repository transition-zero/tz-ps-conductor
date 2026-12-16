from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_models import NetworkModel
from tz_ps_ports import NetworkFileWriter

from tz_ps_conductor.errors import NoResultsFormatError
from tz_ps_conductor.network_file_formats import get_results_format


class _Writer(NetworkFileWriter):
    title = "Example"
    file_extension = ".nc"
    is_self_contained = True

    def __init__(self, slug: str, framework: str, *, holds_results: bool) -> None:
        self.format = slug
        self.framework = framework
        self.holds_results = holds_results

    def write(self, model: NetworkModel, path: Path) -> None:
        return None


_INPUTS = _Writer("acme-inputs", "Acme", holds_results=False)
_SOLVED = _Writer("acme-solved", "Acme", holds_results=True)
_OTHER = _Writer("a-zeta-solved", "Zeta", holds_results=True)


def test_the_results_format_is_the_framework_s_own_writer_that_holds_results() -> None:
    assert get_results_format((_OTHER, _INPUTS, _SOLVED), "acme") is _SOLVED


def test_a_framework_with_no_writer_that_holds_results_is_refused() -> None:
    with pytest.raises(NoResultsFormatError, match="Acme"):
        get_results_format((_OTHER, _INPUTS), "Acme")
