from __future__ import annotations

from pathlib import Path

from .files import COVERAGE_FILE, RUNS_FILE


class IncompleteShardsError(Exception):
    pass


def combine_coverage(shards: Path, output: Path, expected: int) -> None:
    """Each folder in ``shards`` holds the coverage run of one part of the suite. Every
    check runs before the first write, so a refused set leaves an earlier result whole."""
    folders = _list_shard_folders(shards, expected)
    output.mkdir(parents=True, exist_ok=True)
    _combine_data(folders, output / COVERAGE_FILE)
    _join_runs(folders, output / RUNS_FILE)


def _list_shard_folders(shards: Path, expected: int) -> list[Path]:
    folders = sorted(path for path in shards.iterdir() if path.is_dir())
    if not folders:
        raise IncompleteShardsError(f"{shards} holds no coverage run to combine")
    if len(folders) != expected:
        names = ", ".join(folder.name for folder in folders)
        raise IncompleteShardsError(
            f"{shards} holds {len(folders)} of the {expected} parts of the suite ({names}); "
            "run every part again"
        )
    for folder in folders:
        for name in (COVERAGE_FILE, RUNS_FILE):
            if not (folder / name).is_file():
                raise IncompleteShardsError(f"{folder} holds no {name}; run every part again")
    return folders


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
