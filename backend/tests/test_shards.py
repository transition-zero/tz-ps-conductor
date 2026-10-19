import subprocess
import sys
from pathlib import Path

_BACKEND = Path(__file__).resolve().parents[1]
_SUITE = "tests/test_python_versions.py"


def _collect(*options: str) -> list[str]:
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "--collect-only", "-q", "-p", "no:cacheprovider"]
        + [_SUITE, *options],
        cwd=_BACKEND,
        capture_output=True,
        text=True,
        check=True,
    )
    return [line for line in result.stdout.splitlines() if "::" in line]


def test_the_shards_of_a_suite_together_collect_each_of_its_tests_once() -> None:
    # Arrange
    whole = _collect()

    # Act
    first = _collect("--shard=1/2")
    second = _collect("--shard=2/2")

    # Assert
    assert first
    assert second
    assert sorted(first + second) == sorted(whole)
