"""Reading the file's own variables must produce what the framework's reader produced.

The framework builds its components from the definitions the installed version knows,
so a group written by a newer one can vanish before anything here sees it. Reading the
file directly removes that, but only if it agrees with the old path everywhere the old
path was right, which is what these compare.

Every check runs against fixtures the suite writes for itself, so it runs everywhere
rather than only on a machine holding a 45 MB download. Three files, each covering
something the others cannot:

- generated, which carries a standard type and a custom one together, plus a series
- at scale, which carries thousands of components
- an old writer, a file written by a PyPSA older than the pinned one, which the
  installed PyPSA cannot produce

A solved TransitionZero network is added to every check when a local copy exists. It is
the only one nobody constructed, so it is the only one that can still surprise us.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pypsa
import pytest

# Arrives with pytest-bdd, which the backend declares in its dev group.
from packaging.version import Version
from tz_ps_testing.paths import REPOSITORY

from tests.generated_networks import OLD_WRITER

# Deepens every comparison below when a local copy exists. Not in the repository, so it
# is absent on a fresh clone and in CI. Named the way the scale checks name the same file.
WORKING_FIXTURE = REPOSITORY / "data/pypsa/networks/solved_2030_base.nc"

# The fixture each case reads, by the name it reports as. Named rather than positional
# so a case that skips cannot shift which file the others run against.
_BY_SESSION_FIXTURE = {
    "generated": "generated_network_file",
    "at_scale": "generated_network_file_at_scale",
}


@pytest.fixture(scope="module", params=["generated", "at_scale", "old_writer", "working"])
def network_file(request: pytest.FixtureRequest) -> Path:
    if request.param == "working":
        if not WORKING_FIXTURE.is_file():
            pytest.skip(f"the working import fixture is not at {WORKING_FIXTURE}")
        return WORKING_FIXTURE
    if request.param == "old_writer":
        return OLD_WRITER
    path: Path = request.getfixturevalue(_BY_SESSION_FIXTURE[request.param])
    return path


@pytest.fixture(scope="module")
def from_the_file(network_file: Path) -> Any:
    """One import per file for the whole module: nothing below mutates a model."""
    return _from_the_file(network_file)


@pytest.fixture(scope="module")
def through_the_framework(network_file: Path) -> Any:
    return _through_the_framework(network_file)


def _from_the_file(path: Path) -> Any:
    from tz_ps_pypsa.statics import import_pypsa_network
    from tz_ps_reader_pypsa.loader import load_pypsa_network

    return import_pypsa_network(load_pypsa_network(path))


def _through_the_framework(path: Path) -> Any:
    from tz_ps_pypsa.statics import import_pypsa_network

    return import_pypsa_network(pypsa.Network(str(path)))


def test_it_holds_the_same_components(from_the_file: Any, through_the_framework: Any) -> None:
    ours = {(c.component_type, c.name) for c in from_the_file.components}
    theirs = {(c.component_type, c.name) for c in through_the_framework.components}

    assert ours == theirs


def test_every_component_holds_the_same_attributes(
    from_the_file: Any, through_the_framework: Any
) -> None:
    ours = {(c.component_type, c.name): c.metadata for c in from_the_file.components}
    theirs = {(c.component_type, c.name): c.metadata for c in through_the_framework.components}

    assert ours == theirs


def test_the_values_the_framework_does_not_declare_survive_too(
    from_the_file: Any, through_the_framework: Any
) -> None:
    ours = {(c.component_type, c.name): c.unmapped for c in from_the_file.components}
    theirs = {(c.component_type, c.name): c.unmapped for c in through_the_framework.components}

    assert ours == theirs


def test_the_timesteps_are_the_same(from_the_file: Any, through_the_framework: Any) -> None:
    assert from_the_file.timesteps == through_the_framework.timesteps


def test_the_series_are_the_same(from_the_file: Any, through_the_framework: Any) -> None:
    def series(model: Any) -> dict[tuple[str, str, str], tuple[float, ...]]:
        return {
            (c.component_type, c.name, p.attribute): tuple(p.values.tolist())
            for c in model.components
            for p in c.parameters
        }

    assert series(from_the_file) == series(through_the_framework)


def test_a_file_an_older_pypsa_wrote_reads_the_same(  # noqa: D401
) -> None:
    """The case the direct reader exists for, pinned rather than argued.

    The installed PyPSA cannot write this file, so it is committed and rebuilt by
    `ci_scripts/build_old_writer_fixture.py`. Note what this does and does not show:
    the two paths agree here, which is the guarantee being protected. It is not a
    demonstration of the framework dropping a group, because no released PyPSA drops
    one that another released PyPSA writes.

    Older, not merely different. The version the fixture is built with is deliberately
    behind the pinned runtime and must stay there, so regenerating it with something
    current would leave a file that still reads but no longer tests anything.
    """
    import xarray as xr

    with xr.open_dataset(OLD_WRITER) as dataset:
        written_by = str(dataset.attrs["network_pypsa_version"])

    assert Version(written_by) < Version(pypsa.__version__)
    assert {(c.component_type, c.name) for c in _from_the_file(OLD_WRITER).components} == {
        (c.component_type, c.name) for c in _through_the_framework(OLD_WRITER).components
    }
