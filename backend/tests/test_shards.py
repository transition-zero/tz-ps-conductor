import re
import shlex
import subprocess
import sys
from pathlib import Path

import yaml

_BACKEND = Path(__file__).resolve().parents[1]
_SUITE = "tests/test_python_versions.py"
_BACKEND_TESTS = _BACKEND.parent / ".github" / "workflows" / "backend-tests.yml"
_PYTEST_ARGS = re.compile(r"uv run pytest(?P<args>.*?) -n logical")


def _collect(*arguments: str) -> list[str]:
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "--collect-only", "-q", "-p", "no:cacheprovider"]
        + list(arguments),
        cwd=_BACKEND,
        capture_output=True,
        text=True,
        check=True,
    )
    return [line for line in result.stdout.splitlines() if "::" in line]


def test_the_shards_of_a_suite_together_collect_each_of_its_tests_once() -> None:
    # Arrange
    whole = _collect(_SUITE)

    # Act
    first = _collect(_SUITE, "--shard=1/2")
    second = _collect(_SUITE, "--shard=2/2")

    # Assert
    assert first
    assert second
    assert sorted(first + second) == sorted(whole)


def _list_ci_selections() -> dict[str, list[str]]:
    """The pytest selection of each job backend-tests.yml runs on the leg with Calliope;
    bdd-postgresql runs the scenarios again on another warehouse, so it is no shard."""
    jobs = yaml.safe_load(_BACKEND_TESTS.read_text(encoding="utf-8"))["jobs"]
    selections = {
        f"test {suite}": shlex.split(suite) for suite in jobs["test"]["strategy"]["matrix"]["suite"]
    }
    for name in ["bdd-git-sqlite", "calliope"]:
        [run] = [
            str(step["run"]) for step in jobs[name]["steps"] if "pytest" in step.get("run", "")
        ]
        match = _PYTEST_ARGS.search(run)
        assert match is not None, run
        selections[name] = shlex.split(match["args"])
    return selections


def test_the_ci_shards_together_collect_each_test_of_the_suite_once() -> None:
    # Arrange
    whole = _collect()

    # Act
    shards = {name: _collect(*arguments) for name, arguments in _list_ci_selections().items()}

    # Assert
    assert all(shards.values()), shards.keys()
    assert sorted(test for tests in shards.values() for test in tests) == sorted(whole)


def test_every_test_in_a_file_named_for_calliope_is_a_calliope_test() -> None:
    # Act
    others = _collect("-m", "not calliope")

    # Assert
    named = [test for test in others if "calliope" in test.partition("::")[0]]
    assert others
    assert named == []


def test_every_calliope_feature_is_tagged_as_a_calliope_test() -> None:
    features = sorted((_BACKEND / "tests" / "features").glob("*calliope*.feature"))

    untagged = [
        path.name
        for path in features
        if not re.search(r"^@calliope\nFeature:", path.read_text(encoding="utf-8"), re.MULTILINE)
    ]

    assert features
    assert untagged == []
