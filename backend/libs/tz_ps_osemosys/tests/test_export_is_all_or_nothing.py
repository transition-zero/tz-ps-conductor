"""An export either completes or leaves the destination as it was.

`export_folder` builds every file in memory before touching the destination, then
writes and unlinks them one at a time in the destination itself. A failure part
way leaves a folder that is neither the model it held nor the one being written.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_models.component import ComponentModel
from tz_ps_models.network import NetworkModel
from tz_ps_osemosys.config import OsemosysConfig, load_config
from tz_ps_osemosys.exporter import export_folder
from tz_ps_osemosys.importer import import_folder

DATA = Path(__file__).parent / "data"

# A parameter file, so it is written after every set file.
BLOCKED = "CapitalCost.csv"


@pytest.fixture()
def config() -> OsemosysConfig:
    return load_config(DATA / "config.yaml")


@pytest.fixture()
def network(config: OsemosysConfig) -> NetworkModel:
    return import_folder(DATA / "csv", config, name="two-region").network


def _csv_bodies(directory: Path) -> dict[str, bytes]:
    return {path.name: path.read_bytes() for path in directory.glob("*.csv") if path.is_file()}


def _block(path: Path) -> None:
    # A directory where a file belongs makes the real filesystem raise on open,
    # standing in for a disk filling up or a process being killed mid-write.
    path.unlink()
    path.mkdir()


def test_an_export_that_fails_part_way_leaves_the_other_files_alone(
    tmp_path: Path, config: OsemosysConfig, network: NetworkModel
) -> None:
    out = tmp_path / "csv"
    export_folder(network, config, out)
    before = _csv_bodies(out)
    untouched = {name: body for name, body in before.items() if name != BLOCKED}

    network.add_or_replace(ComponentModel(name="WIND", component_type="technology"))
    _block(out / BLOCKED)

    try:
        export_folder(network, config, out)
    except OSError:
        assert _csv_bodies(out) == untouched
    else:
        reread = import_folder(out, config, name="reread").network
        assert {c.name for c in reread.of_type("technology")} == {
            c.name for c in network.of_type("technology")
        }
