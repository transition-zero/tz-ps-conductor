"""A person who already holds data takes the next build: every value must still read back.

``scripts/seed-with-the-last-release.sh`` installs the last published release and fills a
storage root through its Python API, once for each of the three warehouse kinds. The
release writes a manifest of what it left behind, and this build opens that root and
compares what it reads with that manifest. When the newest release is a pre-release and a
full release exists, the newest full release fills a root of each kind as well, and a
test id names which release it read: ``newest`` or ``full``. Otherwise the ``full`` tests
skip.

The tests skip unless ``--last-release-data`` is given, so every other CI job collects
them and skips them.
"""

from __future__ import annotations

import json
import math
import subprocess
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_testing.paths import REPOSITORY

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies, get_persistence
from tz_ps_conductor.series_patch import SeriesItem

pytestmark = [
    pytest.mark.last_release_data,
    # A component holding an attribute this build declares nothing about loads as the
    # generic ComponentModel and warns, which is how a renamed attribute would otherwise
    # read back unnoticed.
    pytest.mark.filterwarnings("error::tz_ps_models.errors.UndeclaredComponentWarning"),
]

_SCRIPT = REPOSITORY / "scripts" / "seed-with-the-last-release.sh"
# A value the release recorded as null must not read back as a name this build has
# dropped, so the comparison asks for a name that no dump can hold.
_MISSING = object()


@dataclass(frozen=True)
class _Seeded:
    manifest: dict[str, Any]
    database_url: str | None

    @property
    def project(self) -> str:
        return str(self.manifest["project"])


@pytest.fixture(scope="session")
def last_release_work(tmp_path_factory: pytest.TempPathFactory) -> Path:
    return tmp_path_factory.mktemp("last-release-data")


@pytest.fixture(
    scope="session",
    params=[(release, kind) for release in ("newest", "full") for kind in WarehouseKind],
    ids=lambda param: f"{param[0]}-{param[1].value}",
)
def seeded_root(request: pytest.FixtureRequest, last_release_work: Path) -> Iterator[_Seeded]:
    """One root filled by the release the test id names, kept for every test of this
    module: the download, the install and the solve cost minutes, and no test here
    writes."""
    release: str
    kind: WarehouseKind
    release, kind = request.param
    database: Iterator[str] | None = None
    url = None
    if kind is WarehouseKind.POSTGRESQL:
        from tz_ps_testing.postgresql import create_test_database

        database = create_test_database(str(request.getfixturevalue("postgresql_server")))
        url = next(database)
    try:
        yield _seed(last_release_work, release, kind, url)
    finally:
        if database is not None:
            next(database, None)


@pytest.fixture
def opened_root(seeded_root: _Seeded, monkeypatch: pytest.MonkeyPatch) -> _Seeded:
    """The seeded root, opened by this branch's code. On PostgreSQL the open migrates the
    database the last release migrated and filled, so every read below needs head."""
    storage: dict[str, object] = {
        "root_path": seeded_root.manifest["root"],
        "warehouse_kind": seeded_root.manifest["kind"],
    }
    if seeded_root.database_url is not None:
        storage["warehouse_settings"] = {"url": seeded_root.database_url}
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": storage}))
    clear_dependencies()
    return seeded_root


def _seed(work: Path, release: str, kind: WarehouseKind, database_url: str | None) -> _Seeded:
    """A seeding that failed fails these tests, whichever side failed. The nightly runs
    them in a leg its release does not wait on, so a night that proved nothing says so
    rather than passing, and release.yml waits on them, so it publishes nothing. Only a
    ``full`` seeding with no second release to read skips, and the script says so with
    a ``no-second-release`` file."""
    command = [str(_SCRIPT), "--work", str(work), "--kind", kind.value, "--release", release]
    if database_url is not None:
        command += ["--database-url", database_url]
    subprocess.run(command, check=True)
    seeding = work / kind.value if release == "newest" else work / "full" / kind.value
    manifest = seeding / "seeded.json"
    if release == "full" and not manifest.exists() and (seeding / "no-second-release").exists():
        pytest.skip("the newest release is a full release, or no full release is published")
    return _Seeded(json.loads(manifest.read_text(encoding="utf-8")), database_url)


def test_the_root_holds_the_projects_and_the_networks_the_last_release_wrote(
    opened_root: _Seeded,
) -> None:
    # Arrange
    expected = opened_root.manifest["projects"]

    # Act
    read = {
        project.name: {"description": project.description, "networks": _list_network_names(project)}
        for project in Project.list_projects()
    }

    # Assert
    assert read == {
        name: {"description": project["description"], "networks": sorted(project["networks"])}
        for name, project in expected.items()
    }


def test_each_network_opens_at_the_version_the_last_release_left_current(
    opened_root: _Seeded,
) -> None:
    for project_name, network_name, expected in _each_network(opened_root):
        # Act
        network = Project.get(project_name).get_network(network_name)

        # Assert
        where = f"{project_name}/{network_name}"
        assert network.version == expected["version_id"], where
        current = expected["versions"][expected["version_id"]]
        assert list(network.timesteps) == current["timesteps"], where


def test_every_version_reads_back_with_the_values_the_last_release_wrote(
    opened_root: _Seeded,
) -> None:
    """Every value the release held must read back under the name it held it under, in the
    version it held it in. Both sides take the component's whole JSON dump, a series and
    an import's unmapped values included. A value this build added is not compared, so a
    new attribute with a default passes. One network holds an older version whose values
    differ from its current ones, so a read that answers the current version for every id
    fails."""
    for project_name, network_name, expected in _each_network(opened_root):
        project = Project.get(project_name)

        # Act
        read = {
            version.version_id: version.model_dump(mode="json")
            for version in project.list_versions(network_name)
        }

        # Assert
        assert sorted(read) == sorted(expected["versions"]), f"{project_name}/{network_name}"
        for version_id, info in read.items():
            held = project.get_network(network_name, version_id=version_id)
            version = expected["versions"][version_id]
            where = f"{project_name}/{network_name}@{version_id}"
            _assert_the_version_facts(info, version["info"], where)
            assert list(held.timesteps) == version["timesteps"], where
            _assert_the_components(_read_components(held), version["components"], where)


def test_the_inline_series_reads_back_with_the_values_the_last_release_wrote(
    opened_root: _Seeded,
) -> None:
    # Arrange
    expected = opened_root.manifest["inline_series"]

    # Act
    values = _read_series(opened_root, expected)

    # Assert
    assert _spell_the_non_finite(values) == _spell_the_non_finite(expected["values"])


def test_the_parquet_series_reads_back_whole_with_the_values_the_last_release_wrote(
    opened_root: _Seeded,
) -> None:
    # Arrange
    expected = opened_root.manifest["parquet_series"]

    # Act
    values = _read_series(opened_root, expected)

    # Assert
    assert values == expected["values"]


def test_a_window_of_a_parquet_series_reads_back_with_the_values_of_that_window(
    opened_root: _Seeded,
) -> None:
    # Arrange
    expected = opened_root.manifest["sliced_series"]

    # Act
    values = _read_series(opened_root, expected, offset=expected["offset"], limit=expected["limit"])

    # Assert
    assert values == expected["values"]


def test_the_run_and_its_solver_log_read_back_from_the_run_store(opened_root: _Seeded) -> None:
    # Arrange
    expected = opened_root.manifest["run"]
    runs = get_persistence().run_store

    # Act
    view = runs.get_view(expected["run_id"])
    log = runs.read_log(expected["run_id"], limit=len(expected["log_lines"]) + 1)

    # Assert
    assert view.run.run_id == expected["run_id"]
    assert view.latest_attempt.status.value == expected["status"]
    assert view.run.objective == pytest.approx(expected["objective"], rel=1e-6)
    assert view.run.output_version_id == expected["output_version_id"]
    assert [line.text for line in log.lines] == expected["log_lines"]


def test_the_solved_version_reads_back_through_the_results_read(opened_root: _Seeded) -> None:
    """The results read finds the version holding a solve's outputs, rather than taking
    the current version, so a read of the stored outputs that lost it fails here."""
    # Arrange
    expected = opened_root.manifest["run"]["results"]

    # Act
    network = Project.get(opened_root.project).get_results(opened_root.manifest["run"]["network"])

    # Assert
    assert network.version == expected["version_id"]
    _assert_the_components(_read_components(network), expected["components"], "the results read")


def test_the_undeclared_values_an_import_kept_read_back(opened_root: _Seeded) -> None:
    """The imported file carries a column the registry declares nothing about, which the
    release kept in the component's `unmapped` mapping. A read that dropped that mapping
    answers a component the file's own values are missing from."""
    # Arrange
    expected = opened_root.manifest["unmapped"]

    # Act
    network = Project.get(opened_root.project).get_network(expected["network"])
    read = _read_components(network)

    # Assert
    held = read[(expected["component_type"], expected["component_name"])]
    assert held["unmapped"] == expected["values"]


def _spell_the_non_finite(values: list[Any]) -> list[Any]:
    """A read answers a non-finite number as its spelling, and NaN is equal to nothing,
    not even itself, so both sides of the comparison take the spelling."""
    return [_spell(value) for value in values]


def _spell(value: Any) -> Any:
    if not isinstance(value, float) or math.isfinite(value):
        return value
    if math.isnan(value):
        return "NaN"
    return "Infinity" if value > 0 else "-Infinity"


def _assert_the_version_facts(read: dict[str, Any], expected: dict[str, Any], where: str) -> None:
    """Each fact the release recorded about the version, by the name it recorded it under.
    The moment is compared as a moment, because how a timestamp is spelled belongs to the
    library that writes the JSON, not to the stored data."""
    assert _read_the_moment(read) == _read_the_moment(expected), where
    lost = sorted(
        name
        for name, value in expected.items()
        if name != "created_at" and read.get(name, _MISSING) != value
    )
    assert not lost, f"{where} lost {lost}"


def _read_the_moment(facts: dict[str, Any]) -> datetime:
    return datetime.fromisoformat(str(facts["created_at"]))


def _assert_the_components(
    read: dict[tuple[str, str], dict[str, Any]], expected: list[dict[str, Any]], where: str
) -> None:
    assert sorted(read) == sorted(_name_the_components(expected)), where
    for component in expected:
        held = read[(component["component_type"], component["name"])]
        lost = sorted(
            name
            for name, value in component["attributes"].items()
            if held.get(name, _MISSING) != value
        )
        assert not lost, f"{where} {component['name']} lost {lost}"


def _read_series(
    seeded: _Seeded, expected: dict[str, Any], *, offset: int = 0, limit: int | None = None
) -> list[float]:
    project = Project.get(seeded.project)
    item = SeriesItem(
        url_token=expected["url_token"],
        attribute=expected["attribute"],
        component_name=expected["component_name"],
    )
    read = project.read_series_item(expected["network"], item, offset=offset, limit=limit)
    body = json.loads(b"".join(read.iterate_json()))
    series: list[float] = body["series"][item.url_token][item.attribute][item.component_name]
    return series


def _each_network(seeded: _Seeded) -> Iterator[tuple[str, str, dict[str, Any]]]:
    for project_name, project in seeded.manifest["projects"].items():
        for network_name, network in project["networks"].items():
            yield project_name, network_name, network


def _list_network_names(project: Project) -> list[str]:
    return sorted(record.key.name for record in project.list_network_records())


def _read_components(network: Any) -> dict[tuple[str, str], dict[str, Any]]:
    return {
        (component.component_type, component.name): component.model_dump(mode="json")
        for component in network.components
    }


def _name_the_components(expected: list[dict[str, Any]]) -> list[tuple[str, str]]:
    return [(one["component_type"], one["name"]) for one in expected]
