from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import pytest
from tz_ps_models import Framework

from tz_ps_composer import Network


def test_writing_a_network_whose_framework_has_no_writer_names_the_framework_and_the_extra(
    register_stub_framework: Callable[[str], Framework], tmp_path: Path
) -> None:
    # Arrange
    register_stub_framework("Acme")
    network = Network(name="n", framework="Acme")
    (tmp_path / "out").mkdir()
    target = tmp_path / "out" / "n.json"

    # Act
    with pytest.raises(ImportError) as refused:
        network.write_network_file(target)

    # Assert
    name = network.framework_name
    assert f"framework {name!r}" in str(refused.value), refused.value
    assert f"the '{name}' extra installs it" in str(refused.value), refused.value
    assert list(target.parent.iterdir()) == []
