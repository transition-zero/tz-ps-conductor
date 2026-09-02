"""Turning a git warehouse into a NON_VERSIONED one.

Reading it back is the whole point, so these assert through the JSON adapter rather
than against the files the conversion wrote.
"""

from __future__ import annotations

import logging
from pathlib import Path

import pytest
from tz_ps_datawarehouse import (
    GitJSONNetworkWarehouse,
    GitJSONProjectWarehouse,
    JsonNetworkWarehouse,
    JsonProjectWarehouse,
    NetworkSave,
)
from tz_ps_datawarehouse.adapters.outbound import _git
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_datawarehouse.conversion import ConversionReport, convert_to_non_versioned
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    Parameter,
    ProjectModel,
)

KEY = NetworkKey(project="acme", name="baseline")
GAS = ComponentKey(name="gas", component_type="Generator")


def _convert(root: Path) -> ConversionReport:
    return convert_to_non_versioned(
        root, DEFAULT_MAX_INLINE_SERIES_LENGTH, DuckdbLimits.under(root)
    )


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def _network(name: str = KEY.name) -> NetworkModel:
    return NetworkModel(project_name=KEY.project, name=name, framework_name="pypsa")


def _read_back(root: Path) -> JsonNetworkWarehouse:
    return JsonNetworkWarehouse(root)


def _stored_on_git(root: Path, network: NetworkModel) -> GitJSONNetworkWarehouse:
    networks = GitJSONNetworkWarehouse(root)
    projects = GitJSONProjectWarehouse(root, networks)
    projects.create(ProjectModel(name=KEY.project))
    projects.add_network(network, title="create network")
    return networks


class TestWhatItCarriesOver:
    def test_the_network_is_readable_without_git(self, tmp_path: Path) -> None:
        _stored_on_git(tmp_path, _network())

        _convert(tmp_path)

        assert _read_back(tmp_path).get_version(KEY).network.name == KEY.name

    def test_the_project_comes_too(self, tmp_path: Path) -> None:
        _stored_on_git(tmp_path, _network())

        _convert(tmp_path)

        assert JsonProjectWarehouse(tmp_path, _read_back(tmp_path)).exists(KEY.project)

    def test_the_components_come_over(self, tmp_path: Path) -> None:
        network = _network()
        network.add_or_replace(ComponentModel(name=GAS.name, component_type=GAS.component_type))
        _stored_on_git(tmp_path, network)

        _convert(tmp_path)

        assert _read_back(tmp_path).get_version(KEY).network.get(GAS) is not None

    def test_a_long_series_comes_over(self, tmp_path: Path) -> None:
        """The numbers are in parquet, so the conversion has to move those too, not
        just the document naming them."""
        values = tuple(float(index) for index in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))
        network = _network()
        network.timesteps = tuple(f"t{index}" for index in range(len(values)))
        generator = ComponentModel(name=GAS.name, component_type=GAS.component_type)
        network.add_or_replace(generator)
        generator.set_parameter(Parameter(attribute="p", values=values), check_capability=False)
        _stored_on_git(tmp_path, network)

        _convert(tmp_path)

        held = _read_back(tmp_path).get_version(KEY).network.get(GAS)
        assert held is not None
        assert {p.attribute: p.values for p in held.parameters}["p"] == values

    def test_the_status_comes_over(self, tmp_path: Path) -> None:
        network = _network()
        network.status = NetworkStatus.SUCCEEDED
        _stored_on_git(tmp_path, network)

        _convert(tmp_path)

        assert _read_back(tmp_path).get_version(KEY).network.status is NetworkStatus.SUCCEEDED

    def test_every_network_in_the_project(self, tmp_path: Path) -> None:
        networks = _stored_on_git(tmp_path, _network())
        GitJSONProjectWarehouse(tmp_path, networks).add_network(
            _network("revision"), title="create network"
        )

        _convert(tmp_path)

        assert len(_read_back(tmp_path).list(KEY.project)) == 2


class TestWhatItReports:
    def test_it_counts_what_it_wrote(self, tmp_path: Path) -> None:
        _stored_on_git(tmp_path, _network())

        report = _convert(tmp_path)

        assert report.projects == 1
        assert report.networks == 1

    def test_it_names_the_history_it_dropped(self, tmp_path: Path) -> None:
        """Only git holds a version that is not the current one, so a conversion loses
        it. Saying how many is what stops that being a surprise."""
        networks = _stored_on_git(tmp_path, _network())
        first = networks.get_record(KEY).current_version
        networks.update(NetworkSave(_network(), "again", parent_version_id=first.version_id))

        report = _convert(tmp_path)

        assert report.dropped_versions == 1

    def test_the_converted_record_counts_from_one(self, tmp_path: Path) -> None:
        """A NON_VERSIONED warehouse counts its own saves, and this is its first. The
        number git had went with the history, which is what dropped_versions reports —
        writing git's number here would claim versions this warehouse does not hold."""
        networks = _stored_on_git(tmp_path, _network())
        networks.update(
            NetworkSave(
                _network(),
                "again",
                parent_version_id=networks.get_record(KEY).current_version.version_id,
            )
        )

        _convert(tmp_path)

        assert _read_back(tmp_path).get_record(KEY).current_version.version_number == 1

    def test_nothing_to_convert_is_not_a_failure(self, tmp_path: Path) -> None:
        GitJSONNetworkWarehouse(tmp_path)

        report = _convert(tmp_path)

        assert report.networks == 0


class TestWhatItLeavesAlone:
    def test_the_git_refs_stay(self, tmp_path: Path) -> None:
        """Converting is not deleting: the history is still there for a switch forward,
        and removing it is the operator's decision to take deliberately."""
        _stored_on_git(tmp_path, _network())

        _convert(tmp_path)

        assert GitJSONNetworkWarehouse(tmp_path).exists(KEY)

    def test_switching_back_to_git_does_not_duplicate_what_it_wrote(self, tmp_path: Path) -> None:
        """Constructing a git warehouse imports loose JSON records, and a conversion
        leaves exactly those. A record whose refs already exist is skipped, so the
        history is not rewritten by converting and switching back."""
        networks = _stored_on_git(tmp_path, _network())
        before = [info.version_id for info in networks.get_history(KEY)]

        _convert(tmp_path)

        after = GitJSONNetworkWarehouse(tmp_path)
        assert [info.version_id for info in after.get_history(KEY)] == before

    def test_the_migration_marker_stays_unset(self, tmp_path: Path) -> None:
        """Setting it would make the git side skip the import scan for good, so every
        network created through the JSON adapter after the conversion would be
        invisible to git."""
        _stored_on_git(tmp_path, _network())

        _convert(tmp_path)

        assert _git.resolve_ref(tmp_path, _git.ref_migrated()) is None

    def test_a_network_created_after_the_conversion_still_reaches_git(self, tmp_path: Path) -> None:
        _stored_on_git(tmp_path, _network())
        _convert(tmp_path)

        networks = JsonNetworkWarehouse(tmp_path)
        JsonProjectWarehouse(tmp_path, networks).add_network(
            _network("later"), title="created on json"
        )

        assert (
            NetworkKey(project=KEY.project, name="later")
            in GitJSONNetworkWarehouse(tmp_path).list()
        )

    def test_the_creation_time_is_carried_over_rather_than_restamped(self, tmp_path: Path) -> None:
        """created_at belongs to the record, not to a version, so a conversion must not
        move it: it is what the newest-first network listing sorts on."""
        networks = _stored_on_git(tmp_path, _network())
        before = networks.get_record(KEY).created_at

        _convert(tmp_path)

        assert _read_back(tmp_path).get_record(KEY).created_at == before

    def test_an_edit_made_on_json_to_a_network_git_holds_is_reported(
        self, tmp_path: Path, caplog: pytest.LogCaptureFixture
    ) -> None:
        """git keeps its own version of a network it already holds, so the edit is not
        imported. It has to be said out loud, or the work is lost with no sign of it."""
        _stored_on_git(tmp_path, _network())
        _convert(tmp_path)
        networks = JsonNetworkWarehouse(tmp_path)
        edited = networks.get_version(KEY).network
        edited.add_or_replace(ComponentModel(name="gas", component_type="Generator"))
        networks.update(NetworkSave(edited, "added gas"))

        with caplog.at_level(logging.WARNING):
            back = GitJSONNetworkWarehouse(tmp_path)

        assert GAS not in {each.component_key for each in back.get_version(KEY).network.components}
        assert "differs from the version git already holds" in caplog.text

    def test_the_return_trip_survives_a_second_conversion(self, tmp_path: Path) -> None:
        """The trip back to git imports what the JSON side added and marks the root
        migrated, so a conversion that did not clear the marker would leave the scan off
        for good and lose everything created on JSON after it."""
        _stored_on_git(tmp_path, _network())
        _convert(tmp_path)
        networks = JsonNetworkWarehouse(tmp_path)
        JsonProjectWarehouse(tmp_path, networks).add_network(_network("first"), title="on json")
        GitJSONNetworkWarehouse(tmp_path)

        _convert(tmp_path)
        networks = JsonNetworkWarehouse(tmp_path)
        JsonProjectWarehouse(tmp_path, networks).add_network(_network("second"), title="on json")

        assert (
            NetworkKey(project=KEY.project, name="second")
            in GitJSONNetworkWarehouse(tmp_path).list()
        )


class TestConvertingTwice:
    def test_the_second_run_is_not_a_duplicate_failure(self, tmp_path: Path) -> None:
        _stored_on_git(tmp_path, _network())
        _convert(tmp_path)

        report = _convert(tmp_path)

        assert report.networks == 1

    def test_it_carries_a_later_version_over(self, tmp_path: Path) -> None:
        networks = _stored_on_git(tmp_path, _network())
        _convert(tmp_path)
        changed = _network()
        changed.status = NetworkStatus.SUCCEEDED
        networks.update(
            NetworkSave(
                changed,
                "again",
                parent_version_id=networks.get_record(KEY).current_version.version_id,
            )
        )

        _convert(tmp_path)

        assert _read_back(tmp_path).get_version(KEY).network.status is NetworkStatus.SUCCEEDED


def test_a_root_holding_nothing_converts_nothing(tmp_path: Path) -> None:
    """A root with no warehouse in it is not a failure: git creates the repository and
    there is simply nothing to carry."""
    report = _convert(tmp_path / "fresh")

    assert (report.projects, report.networks) == (0, 0)
