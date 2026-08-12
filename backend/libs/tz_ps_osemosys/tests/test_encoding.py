from __future__ import annotations

import subprocess
import sys
from pathlib import Path

DATA = Path(__file__).parent / "data"

# Exercises every file this package opens - the configuration, the CSVs it reads,
# and the CSVs it writes - in one process.
SCRIPT = """
import sys
from pathlib import Path
from tz_ps_osemosys.config import load_config
from tz_ps_osemosys.exporter import export_folder
from tz_ps_osemosys.importer import import_folder

data, out = Path(sys.argv[1]), Path(sys.argv[2])
config = load_config(data / "config.yaml")
result = import_folder(data / "csv", config, name="encoding")
export_folder(result.network, config, out)
"""


def test_no_file_is_read_or_written_in_the_platform_default_encoding(tmp_path: Path) -> None:
    # otoole CSVs are utf-8. Code that opens a file without saying so gets whatever
    # the platform defaults to - cp1252 on Windows - so a name outside ASCII is
    # written in one encoding and read back in another, and a byte-order mark
    # cannot be written at all.
    #
    # `-X warn_default_encoding` makes Python warn wherever that fallback happens,
    # and `-W error` turns the warning into a failure. This is how the check runs
    # on a platform whose default *is* utf-8, where the bug is invisible.
    result = subprocess.run(
        [
            sys.executable,
            "-X",
            "warn_default_encoding",
            "-W",
            "error::EncodingWarning",
            "-c",
            SCRIPT,
            str(DATA),
            str(tmp_path / "out"),
        ],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
