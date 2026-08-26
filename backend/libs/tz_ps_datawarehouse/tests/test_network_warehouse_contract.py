"""What every NetworkWarehouse must do, run against each adapter.

The per-adapter modules cover what only that adapter can do — git branching, the
JSON adapter's single version. What belongs here is anything both have to agree
on, so neither drifts.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkSave,
    NetworkWarehouse,
    ProjectWarehouse,
    SolveOutput,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.series_placement import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ExtendedFloat,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    Parameter,
    ProjectModel,
    RunId,
    SolvedSeriesSet,
    VersionId,
)

KEY = NetworkKey(project="acme", name="baseline")
RUN = RunId("run-1")


def _network() -> NetworkModel:
    return NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    """A stored component is rebuilt through whichever framework is registered for
    its name, so no test here may depend on what another module's import left behind."""
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def stored(networks: NetworkWarehouse, projects: ProjectWarehouse) -> NetworkWarehouse:
    """The network warehouse, holding one network at its first version."""
    projects.create(ProjectModel(name=KEY.project))
    projects.add_network(_network(), title="create network")
    return networks


def _handover(directory: Path, series: dict[str, tuple[float, ...]]) -> SolvedSeriesSet:
    """A directory of parquet in the shape a solver writes, without running one."""
    import duckdb

    directory.mkdir(parents=True, exist_ok=True)
    rows = [
        ("Generator", "gas", attribute, "", index, value)
        for attribute, values in series.items()
        for index, value in enumerate(values)
    ]
    with duckdb.connect() as connection:
        connection.execute(
            "CREATE TABLE handover (component_type VARCHAR, component_name VARCHAR, "
            "attribute VARCHAR, coordinates VARCHAR, timestep_index INTEGER, value DOUBLE)"
        )
        connection.executemany("INSERT INTO handover VALUES (?, ?, ?, ?, ?, ?)", rows)
        connection.execute(
            f"COPY (SELECT * FROM handover) TO '{(directory / 'solved.parquet').as_posix()}' "
            "(FORMAT PARQUET)"
        )
    return SolvedSeriesSet(location=directory)


class TestASolveHandsItsSeriesOverAsAFile:
    """The numbers never cross the port: the warehouse is told where the solve wrote
    them and reads the parquet itself."""

    def _solved(self, length: int) -> NetworkModel:
        network = _network()
        network.timesteps = tuple(f"t{index}" for index in range(length))
        network.add_or_replace(ComponentModel(name="gas", component_type="Generator"))
        network.status = NetworkStatus.SUCCEEDED
        return network

    def _published(
        self, stored: NetworkWarehouse, tmp_path: Path, values: tuple[float, ...]
    ) -> NetworkModel:
        parent = stored.get_version(KEY).version
        info = stored.add_run_version(
            SolveOutput(
                self._solved(len(values)),
                "results",
                run_id=RUN,
                parent_version_id=parent.version_id,
                series=_handover(tmp_path / "handover", {"p": values}),
            )
        )
        return stored.get_version(KEY, version_id=info.version_id).network

    def _series_of(self, network: NetworkModel, attribute: str) -> tuple[ExtendedFloat, ...]:
        held = network.get(ComponentKey(name="gas", component_type="Generator"))
        assert held is not None
        return {each.attribute: each.values for each in held.parameters}[attribute]

    def test_a_long_solved_series_reads_back_whole(
        self, stored: NetworkWarehouse, tmp_path: Path
    ) -> None:
        values = tuple(float(each) for each in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))

        read = self._published(stored, tmp_path, values)

        assert self._series_of(read, "p") == values

    def test_a_long_solved_series_leaves_the_document(
        self, stored: NetworkWarehouse, tmp_path: Path
    ) -> None:
        """The point of the threshold: the JSON stays readable and diffable."""
        values = tuple(float(each) for each in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))

        read = self._published(stored, tmp_path, values)

        assert read.model_dump_json().count("511.0") == 1

    def test_a_short_solved_series_reads_back_whole(
        self, stored: NetworkWarehouse, tmp_path: Path
    ) -> None:
        """Short enough to stay in the document, so it is read back out of the
        handover rather than left in parquet."""
        values = (1.5, 2.5, 3.5)

        read = self._published(stored, tmp_path, values)

        assert self._series_of(read, "p") == values


class TestOneVersionPerRun:
    """The publish step is checkpointed, and a checkpoint whose write failed is
    replayed. A second call for one run must therefore write nothing."""

    def test_a_second_call_answers_with_the_first_version(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        parent = stored.get_version(KEY).version
        first = stored.add_run_version(
            SolveOutput(_network(), "results", run_id=RUN, parent_version_id=parent.version_id)
        )

        again = stored.add_run_version(
            SolveOutput(_network(), "results", run_id=RUN, parent_version_id=parent.version_id)
        )

        if not keeps_every_version:
            # Nothing records which run wrote the one version, so a replay rewrites it.
            assert again.version_id == stored.get_version(KEY).version.version_id
            return
        assert again.version_id == first.version_id

    def test_a_second_call_adds_nothing_to_the_history(self, stored: NetworkWarehouse) -> None:
        parent = stored.get_version(KEY).version
        stored.add_run_version(
            SolveOutput(_network(), "results", run_id=RUN, parent_version_id=parent.version_id)
        )
        after_one = len(stored.get_history(KEY))

        stored.add_run_version(
            SolveOutput(_network(), "results", run_id=RUN, parent_version_id=parent.version_id)
        )

        assert len(stored.get_history(KEY)) == after_one

    def test_another_run_still_writes_its_own_version(self, stored: NetworkWarehouse) -> None:
        parent = stored.get_version(KEY).version
        first = stored.add_run_version(
            SolveOutput(_network(), "results", run_id=RUN, parent_version_id=parent.version_id)
        )

        # Read the parent again: an adapter keeping one version has moved it on.
        now = stored.get_version(KEY).version
        second = stored.add_run_version(
            SolveOutput(
                _network(), "results", run_id=RunId("run-2"), parent_version_id=now.version_id
            )
        )

        assert second.version_id != first.version_id


class TestAddAuthoredVersion:
    """A solve appends a version off the input it read. Whether that version
    becomes the latest one is the adapter's own business, and is covered in each
    adapter's module."""

    def test_the_version_records_the_run_that_wrote_it(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        parent = stored.get_version(KEY).version

        info = stored.add_run_version(
            SolveOutput(_network(), "results", run_id=RUN, parent_version_id=parent.version_id)
        )

        assert info.authoring_run_id == (RUN if keeps_every_version else None)

    def test_a_version_a_person_saved_names_no_run(self, stored: NetworkWarehouse) -> None:
        assert stored.update(NetworkSave(_network(), "add wind")).authoring_run_id is None

    def test_the_version_hangs_off_the_parent_it_was_given(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        parent = stored.get_version(KEY).version

        info = stored.add_run_version(
            SolveOutput(_network(), "results", run_id=RUN, parent_version_id=parent.version_id)
        )

        assert info.parent_version_id == (parent.version_id if keeps_every_version else None)

    def test_the_version_is_readable_by_its_own_id(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        parent = stored.get_version(KEY).version
        solved = _network()
        solved.status = NetworkStatus.SUCCEEDED

        info = stored.add_run_version(
            SolveOutput(solved, "results", run_id=RUN, parent_version_id=parent.version_id)
        )

        read = stored.get_version(KEY, version_id=info.version_id)
        assert read.network.status is NetworkStatus.SUCCEEDED
        assert read.version.authoring_run_id == (RUN if keeps_every_version else None)

    def test_an_unknown_parent_is_refused(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        solved = SolveOutput(_network(), "results", run_id=RUN, parent_version_id=VersionId("nope"))
        if not keeps_every_version:
            # There is no stored parent to compare against, so the parent is ignored.
            assert stored.add_run_version(solved).parent_version_id is None
            return
        with pytest.raises(VersionNotFoundError):
            stored.add_run_version(solved)

    def test_an_unknown_network_is_refused(self, networks: NetworkWarehouse) -> None:
        parent = VersionId("whatever")
        with pytest.raises(NetworkNotFoundError):
            networks.add_run_version(
                SolveOutput(_network(), "results", run_id=RUN, parent_version_id=parent)
            )


class TestStatusIsStored:
    def test_a_created_network_reads_back_as_not_run(self, stored: NetworkWarehouse) -> None:
        assert stored.get_version(KEY).network.status is NetworkStatus.NOT_RUN

    @pytest.mark.parametrize("status", list(NetworkStatus))
    def test_a_status_survives_a_save(
        self, stored: NetworkWarehouse, status: NetworkStatus
    ) -> None:
        solved = _network()
        solved.status = status

        stored.update(NetworkSave(solved, f"set {status.value}"))

        assert stored.get_version(KEY).network.status is status


class TestALongSeriesSurvives:
    """Above the threshold a series leaves the document for parquet. Whichever backend
    holds it, a caller reads back the numbers it wrote."""

    def _with_a_series(self, length: int) -> tuple[NetworkModel, tuple[float, ...]]:
        network = _network()
        network.timesteps = tuple(f"t{index}" for index in range(length))
        generator = ComponentModel(name="gas", component_type="Generator")
        network.add_or_replace(generator)
        values = tuple(float(index) for index in range(length))
        generator.set_parameter(Parameter(attribute="p", values=values), check_capability=False)
        return network, values

    def test_a_series_past_the_threshold_reads_back_whole(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        network, values = self._with_a_series(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1)
        projects.create(ProjectModel(name=KEY.project))
        projects.add_network(network, title="create network")

        read = networks.get_version(KEY).network

        held = read.get(ComponentKey(name="gas", component_type="Generator"))
        assert held is not None
        assert {p.attribute: p.values for p in held.parameters}["p"] == values

    def test_a_series_under_the_threshold_reads_back_whole(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        network, values = self._with_a_series(DEFAULT_MAX_INLINE_SERIES_LENGTH)
        projects.create(ProjectModel(name=KEY.project))
        projects.add_network(network, title="create network")

        read = networks.get_version(KEY).network

        held = read.get(ComponentKey(name="gas", component_type="Generator"))
        assert held is not None
        assert {p.attribute: p.values for p in held.parameters}["p"] == values

    def test_a_long_series_leaves_the_document(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        """The point of the threshold: the JSON stays readable and diffable."""
        network, _ = self._with_a_series(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1)
        projects.create(ProjectModel(name=KEY.project))
        projects.add_network(network, title="create network")

        read = networks.get_version(KEY).network

        assert read.model_dump_json().count("511.0") == 1

    def test_a_second_version_still_reads_the_first(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        network, values = self._with_a_series(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1)
        projects.create(ProjectModel(name=KEY.project))
        first = projects.add_network(network, title="create network")
        networks.update(NetworkSave(network, "again", parent_version_id=first.version_id))

        read = networks.get_version(KEY).network

        held = read.get(ComponentKey(name="gas", component_type="Generator"))
        assert held is not None
        assert {p.attribute: p.values for p in held.parameters}["p"] == values


class TestTheVersionCarriesTheStatus:
    """A listing and a history both hold VersionInfo but no model, so the status has to
    travel with the version or neither can report it without loading every network."""

    def _saved_with(self, projects: ProjectWarehouse, status: NetworkStatus) -> None:
        network = _network()
        network.status = status
        projects.create(ProjectModel(name=KEY.project))
        projects.add_network(network, title="create network")

    def test_a_version_a_person_saved_reports_not_run(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        self._saved_with(projects, NetworkStatus.NOT_RUN)

        assert networks.get_record(KEY).current_version.status is NetworkStatus.NOT_RUN

    def test_the_version_reports_what_the_network_it_stored_said(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        self._saved_with(projects, NetworkStatus.SUCCEEDED)

        assert networks.get_record(KEY).current_version.status is NetworkStatus.SUCCEEDED

    def test_the_history_reports_it_too(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        self._saved_with(projects, NetworkStatus.INFEASIBLE)

        assert networks.get_history(KEY)[-1].status is NetworkStatus.INFEASIBLE

    def test_an_authored_version_reports_the_status_it_was_written_with(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        self._saved_with(projects, NetworkStatus.NOT_RUN)
        parent = networks.get_record(KEY).current_version.version_id
        solved = _network()
        solved.status = NetworkStatus.SUCCEEDED

        authored = networks.add_run_version(
            SolveOutput(solved, "results", run_id=RUN, parent_version_id=parent)
        )

        assert authored.status is NetworkStatus.SUCCEEDED

    def test_the_version_and_the_model_agree(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        """Two copies of one fact, so the one writer that sets them has to keep them
        together."""
        self._saved_with(projects, NetworkStatus.FAILED)

        read = networks.get_version(KEY)
        assert read.version.status is read.network.status
