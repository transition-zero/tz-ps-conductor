"""Reading the file's own variables must produce what the framework's reader produced.

The framework builds its components from the definitions the installed version knows,
so a group written by a newer one can vanish before anything here sees it. Reading the
file directly removes that, but only if it agrees with the old path everywhere the old
path was right, which is what these compare.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pypsa
import pytest

FIXTURES = Path(__file__).resolve().parents[4] / "data" / "pypsa" / "networks"
WORKING = FIXTURES / "solved_2030_base.nc"
SCALE = FIXTURES / "base_s_30_elec_6h.nc"

pytestmark = pytest.mark.skipif(
    not WORKING.is_file(), reason=f"the import fixtures are not at {FIXTURES}"
)


def _from_the_file(path: Path):  # type: ignore[no-untyped-def]
    from tz_ps_pypsa.statics import PyPSAMethods
    from tz_ps_reader_pypsa.loader import load_pypsa_network

    return PyPSAMethods.import_pypsa_network(load_pypsa_network(path))


def _through_the_framework(path: Path):  # type: ignore[no-untyped-def]
    from tz_ps_pypsa.statics import PyPSAMethods

    return PyPSAMethods.import_pypsa_network(pypsa.Network(str(path)))


@pytest.mark.parametrize("path", [WORKING, SCALE], ids=["working", "scale"])
def test_it_holds_the_same_components(path: Path) -> None:
    ours = {(c.component_type, c.name) for c in _from_the_file(path).components}
    theirs = {(c.component_type, c.name) for c in _through_the_framework(path).components}

    assert ours == theirs


@pytest.mark.parametrize("path", [WORKING, SCALE], ids=["working", "scale"])
def test_every_component_holds_the_same_attributes(path: Path) -> None:
    ours = {(c.component_type, c.name): c.metadata for c in _from_the_file(path).components}
    theirs = {
        (c.component_type, c.name): c.metadata for c in _through_the_framework(path).components
    }

    assert ours == theirs


@pytest.mark.parametrize("path", [WORKING, SCALE], ids=["working", "scale"])
def test_the_values_the_framework_does_not_declare_survive_too(path: Path) -> None:
    ours = {(c.component_type, c.name): c.unmapped for c in _from_the_file(path).components}
    theirs = {
        (c.component_type, c.name): c.unmapped for c in _through_the_framework(path).components
    }

    assert ours == theirs


@pytest.mark.parametrize("path", [WORKING, SCALE], ids=["working", "scale"])
def test_the_timesteps_are_the_same(path: Path) -> None:
    assert _from_the_file(path).timesteps == _through_the_framework(path).timesteps


@pytest.mark.parametrize("path", [WORKING, SCALE], ids=["working", "scale"])
def test_the_series_are_the_same(path: Path) -> None:
    def series(model: Any) -> dict[tuple[str, str, str], tuple[float, ...]]:
        return {
            (c.component_type, c.name, p.attribute): p.values
            for c in model.components
            for p in c.parameters
        }

    assert series(_from_the_file(path)) == series(_through_the_framework(path))


def test_the_reader_does_not_build_a_framework_network() -> None:
    """What the rewrite is for. The framework builds its components from the
    definitions the installed version knows, so a group a newer version wrote is
    dropped before anything here sees it. Reading the file's own variables cannot
    lose a group that way, and the proof is that no framework object is made."""
    from tz_ps_reader_pypsa.loader import load_pypsa_network

    assert not isinstance(load_pypsa_network(WORKING), pypsa.Network)


def test_the_reader_module_does_not_import_the_framework() -> None:
    import ast
    import inspect

    from tz_ps_reader_pypsa import loader

    tree = ast.parse(inspect.getsource(loader))
    imported = {
        node.names[0].name.split(".")[0] for node in ast.walk(tree) if isinstance(node, ast.Import)
    } | {
        (node.module or "").split(".")[0]
        for node in ast.walk(tree)
        if isinstance(node, ast.ImportFrom)
    }

    assert "pypsa" not in imported
