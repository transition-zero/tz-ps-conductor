"""A configuration naming an entry twice must be refused however it is written.

YAML keeps the last of two identical keys, so the earlier declaration and any
difference between them disappear. `_reject_duplicate_names` looks for a repeat
by scanning the text for lines starting with a letter, digit or underscore, so a
quoted name is not seen as a declaration at all.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_osemosys.config import load_config
from tz_ps_osemosys.errors import MalformedConfigError

DATA = Path(__file__).parent / "data"

# The repeat drops YEAR, so every value that varies by year would be read as a
# single constant.
_REPEAT = "    indices: [REGION, TECHNOLOGY]\n    type: param\n"


def _config_declaring_capital_cost_twice(tmp_path: Path, spelling: str) -> Path:
    path = tmp_path / "config.yaml"
    original = (DATA / "config.yaml").read_text(encoding="utf-8")
    path.write_text(f"{original}\n{spelling}:\n{_REPEAT}", encoding="utf-8")
    return path


@pytest.mark.parametrize("spelling", ["CapitalCost", '"CapitalCost"', "'CapitalCost'"])
def test_a_repeated_entry_is_refused_however_its_name_is_quoted(
    tmp_path: Path, spelling: str
) -> None:
    path = _config_declaring_capital_cost_twice(tmp_path, spelling)

    with pytest.raises(MalformedConfigError, match="CapitalCost"):
        load_config(path)
