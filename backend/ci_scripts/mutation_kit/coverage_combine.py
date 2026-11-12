from __future__ import annotations

from pathlib import Path

from .files import COVERAGE_FILE, RUNS_FILE


class EmptyShardsError(Exception):
    pass


def combine_coverage(shards: Path, output: Path) -> None:
    """Each folder in ``shards`` holds the coverage run of one part of the suite."""
    folders = sorted(path for path in shards.iterdir() if path.is_dir())
    if not folders:
        raise EmptyShardsError(f"{shards} holds no coverage run to combine")
    output.mkdir(parents=True, exist_ok=True)
    _combine_data(folders, output / COVERAGE_FILE)
    _join_runs(folders, output / RUNS_FILE)


def _combine_data(folders: list[Path], data_file: Path) -> None:
    from coverage import CoverageData

    data_file.unlink(missing_ok=True)
    combined = CoverageData(basename=str(data_file))
    for folder in folders:
        shard = CoverageData(basename=str(folder / COVERAGE_FILE))
        shard.read()
        combined.update(shard)


def _join_runs(folders: list[Path], runs: Path) -> None:
    with runs.open("w", encoding="utf-8") as sink:
        for folder in folders:
            sink.write((folder / RUNS_FILE).read_text(encoding="utf-8"))
