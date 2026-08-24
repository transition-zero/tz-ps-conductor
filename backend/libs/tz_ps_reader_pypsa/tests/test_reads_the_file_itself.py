"""What this package must be true of on its own, whatever it is pointed at.

The check that reading a file our way agrees with reading it through the framework
lives in the app suite, not here: it compares two whole import paths, so it needs this
package, tz_ps_pypsa and the pypsa runtime together, and this package declares none of
the last two. See backend/tests/test_reads_the_file_itself.py.
"""

from __future__ import annotations

import ast
import importlib.util
import inspect

import pytest

requires_pypsa = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)


@requires_pypsa
def test_the_reader_does_not_build_a_framework_network(
    tmp_path_factory: pytest.TempPathFactory,
) -> None:
    """What the rewrite is for. The framework builds its components from the
    definitions the installed version knows, so a group a newer version wrote is
    dropped before anything here sees it. Reading the file's own variables cannot
    lose a group that way, and the proof is that no framework object is made."""
    import pypsa
    from tz_ps_reader_pypsa.loader import load_pypsa_network

    path = tmp_path_factory.mktemp("reader") / "small.nc"
    network = pypsa.Network()
    network.add("Bus", "b1", v_nom=380.0)
    network.export_to_netcdf(path)

    assert not isinstance(load_pypsa_network(path), pypsa.Network)


def test_the_reader_module_does_not_import_the_framework() -> None:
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
