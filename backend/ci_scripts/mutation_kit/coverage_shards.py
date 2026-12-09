from __future__ import annotations


def list_coverage_shards(count: int) -> list[dict[str, str]]:
    """One entry for each part: the name of its artifact, and the pytest option that keeps
    that part. A run of one part passes no option, so a project whose pytest has no
    ``--shard`` option still runs the whole suite. This module imports only the standard
    library, so the ``plan`` command runs before the project is installed."""
    if count == 1:
        return [{"name": "1", "pytest": ""}]
    return [
        {"name": str(part), "pytest": f"--shard={part}/{count}"} for part in range(1, count + 1)
    ]
