"""What every NetworkWarehouse must do, run against each adapter.

The per-adapter modules cover what only that adapter can do — git branching, the
JSON adapter's single version. What belongs here is anything both have to agree
on, so neither drifts.
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
import time
import unicodedata
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any, NamedTuple

import numpy as np
import pytest
from tz_ps_datawarehouse import (
    CurrentVersionCannotBeDeletedError,
    LastVersionError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectNotFoundError,
    ProjectWarehouse,
    SolveResult,
    StepSave,
    VersionConflictError,
    VersionHasDerivedVersionsError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.adapters.outbound import _series_codec
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _paths
from tz_ps_expressions import is_a_figure_key
from tz_ps_models import (
    AuthoringStep,
    ColumnSelection,
    ComponentKey,
    ComponentModel,
    ComponentSelection,
    ComponentType,
    CopiedFrom,
    CustomConstraint,
    Framework,
    HeldSeries,
    NetworkDocument,
    NetworkKey,
    NetworkModel,
    NetworkOrder,
    NetworkStatus,
    NetworkSummary,
    NetworkSummaryPage,
    Parameter,
    ParameterType,
    ProjectModel,
    RunAttempt,
    SeriesIdentity,
    SeriesSupport,
    TypeColumns,
    ValueKind,
    ValueType,
    VersionId,
    VersionInfo,
    parse_network_no_series,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import NetworkHandover

KEY = NetworkKey(project="acme", name="baseline")

_LONG_LENGTH = 513
"""More values than a test can read at a glance, so a read that reorders or truncates one
shows up. Every backend holds a series of any length apart from its document."""
RUN = "run-1"
OTHER_RUN = "run-2"
ATTEMPT = "job-1"
STEP = AuthoringStep(workflow_run_id="workflow-run-1", step_key="save")


def _network() -> NetworkModel:
    return NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    """A stored component is rebuilt through whichever framework is registered for
    its name, so no test here may depend on what another module's import left behind."""
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def stored(
    networks: NetworkWarehouse, projects: ProjectWarehouse, record_run: Callable[[str], None]
) -> NetworkWarehouse:
    """The network warehouse, holding one network at its first version, and the runs whose
    saves the tests name."""
    projects.create(ProjectModel(name=KEY.project))
    networks.add(_network(), "create network")
    record_run(RUN)
    record_run(OTHER_RUN)
    return networks


def _published(
    stored: NetworkWarehouse,
    handover: NetworkHandover,
    parent: VersionId,
    *,
    run: str = RUN,
    attempt: str = ATTEMPT,
) -> VersionInfo:
    return stored.update(
        KEY,
        SolveResult(RunAttempt(run_id=run, attempt_id=attempt), handover),
        "results",
        parent_version_id=parent,
    )


def _authored(
    stored: NetworkWarehouse,
    build_solved_handover: Callable[..., Any],
    parent: VersionId,
    *,
    run: str = RUN,
    attempt: str = ATTEMPT,
    status: NetworkStatus = NetworkStatus.SUCCEEDED,
) -> VersionInfo:
    """One attempt's version, written from a handover a solve could have left."""
    solved = build_solved_handover(status=status, prefix=f"handover/{attempt}/output")
    return _published(stored, solved.handover, parent, run=run, attempt=attempt)


def _with_a_long_series(length: int) -> NetworkModel:
    """A solved network whose one series is long enough to leave for a partition."""
    network = _network()
    network.timesteps = tuple(f"t{index}" for index in range(length))
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(
        Parameter(attribute="p", values=tuple(float(index) for index in range(length))),
        check_capability=False,
    )
    network.status = NetworkStatus.SUCCEEDED
    network.metadata = {"objective": 1234.5}
    return network


def _with_an_input_series(length: int) -> NetworkModel:
    network = _network()
    network.timesteps = tuple(f"t{index}" for index in range(length))
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(
        Parameter(attribute="p_max_pu", values=tuple(0.5 for _ in range(length))),
        check_capability=False,
    )
    return network


def _with_components(*typed_names: tuple[str, str]) -> NetworkModel:
    network = _network()
    for component_type, name in typed_names:
        network.add_or_replace(ComponentModel(name=name, component_type=component_type))
    return network


@pytest.mark.usefixtures("needs_series")
class TestASolveHandsItsSeriesOverAsAFile:
    """The numbers never cross the port: the warehouse is told where the solve wrote
    them and reads the parquet itself."""

    def _solved(self, length: int) -> NetworkModel:
        """The input the solve read: the version a run's version is authored from holds
        the components, and the handover holds the numbers."""
        network = _network()
        network.timesteps = tuple(f"t{index}" for index in range(length))
        network.add_or_replace(ComponentModel(name="gas", component_type="Generator"))
        return network

    def _published(
        self,
        stored: NetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        values: tuple[float, ...],
    ) -> NetworkModel:
        stored.update(KEY, self._solved(len(values)), "the input the solve read")
        parent = stored.get_version(KEY).version
        solved = build_solved_handover(
            {"p": values},
            status=NetworkStatus.SUCCEEDED,
            timesteps=tuple(f"t{index}" for index in range(len(values))),
        )
        info = _published(stored, solved.handover, parent.version_id)
        return stored.get_version(KEY, version_id=info.version_id).network

    def _series_of(self, network: NetworkModel, attribute: str) -> tuple[float, ...]:
        held = network.find_component(ComponentKey(name="gas", component_type="Generator"))
        assert held is not None
        return {
            parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters
        }[attribute]

    @pytest.mark.parametrize(
        "values",
        [
            tuple(float(index) for index in range(_LONG_LENGTH)),
            (1.5, 2.5, 3.5),
        ],
        ids=["long", "short"],
    )
    def test_a_solved_series_reads_back_whole(
        self,
        stored: NetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        values: tuple[float, ...],
    ) -> None:
        read = self._published(stored, build_solved_handover, values)

        assert self._series_of(read, "p") == values


@pytest.mark.usefixtures("needs_series")
class TestOneVersionPerAttempt:
    """The publish step is checkpointed, and a checkpoint whose write failed is
    replayed. A second call for one attempt must therefore write nothing, while a
    retry of the same run is a second attempt and must be able to author."""

    def test_a_second_call_answers_with_the_first_version(
        self,
        stored: NetworkWarehouse,
        keeps_every_version: bool,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        parent = stored.get_version(KEY).version
        first = _authored(stored, build_solved_handover, parent.version_id)

        again = _authored(stored, build_solved_handover, parent.version_id)

        if not keeps_every_version:
            # Nothing records which run wrote the one version, so a replay rewrites it.
            assert again.version_id == stored.get_version(KEY).version.version_id
            return
        assert again.version_id == first.version_id

    def test_a_second_call_adds_nothing_to_the_history(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        parent = stored.get_version(KEY).version
        _authored(stored, build_solved_handover, parent.version_id)
        after_one = len(stored.list_versions(KEY))

        _authored(stored, build_solved_handover, parent.version_id)

        assert len(stored.list_versions(KEY)) == after_one

    def test_another_run_still_writes_its_own_version(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        parent = stored.get_version(KEY).version
        first = _authored(stored, build_solved_handover, parent.version_id)

        # Read the parent again: an adapter keeping one version has moved it on.
        now = stored.get_version(KEY).version
        second = _authored(
            stored, build_solved_handover, now.version_id, run=OTHER_RUN, attempt="job-2"
        )

        assert second.version_id != first.version_id

    def test_a_retry_of_the_same_run_authors_its_own_version(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        """A failed attempt authors a version carrying its status and no outputs, so a
        guard keyed on the run would answer the retry with that empty version."""
        parent = stored.get_version(KEY).version
        failed = _authored(
            stored, build_solved_handover, parent.version_id, status=NetworkStatus.FAILED
        )

        now = stored.get_version(KEY).version
        retried = _authored(
            stored,
            build_solved_handover,
            now.version_id,
            attempt="job-2",
            status=NetworkStatus.SUCCEEDED,
        )

        assert retried.version_id != failed.version_id
        assert retried.status is NetworkStatus.SUCCEEDED


class TestAddAuthoredVersion:
    """A solve appends a version off the input it read. Whether that version
    becomes the latest one is the adapter's own business, and is covered in each
    adapter's module."""

    @pytest.mark.usefixtures("needs_series")
    def test_the_version_records_the_run_that_wrote_it(
        self,
        stored: NetworkWarehouse,
        keeps_every_version: bool,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        parent = stored.get_version(KEY).version

        info = _authored(stored, build_solved_handover, parent.version_id)

        assert info.authoring_run_id == (RUN if keeps_every_version else None)

    @pytest.mark.usefixtures("needs_series")
    def test_the_run_it_names_does_not_displace_the_title(
        self,
        stored: NetworkWarehouse,
        keeps_every_version: bool,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        # The git backend carries the run, the title and the description in one commit
        # message, so a run trailer written in the wrong place would take the title with
        # it. A backend keeping no genealogy reports no title to displace.
        solved = build_solved_handover()
        info = stored.update(
            KEY,
            SolveResult(RunAttempt(run_id=RUN, attempt_id=ATTEMPT), solved.handover),
            "results",
            description="why it ran",
            parent_version_id=stored.get_version(KEY).version.version_id,
        )

        written = ("results", "why it ran") if keeps_every_version else ("", "")
        assert (info.title, info.description) == written

    def test_a_version_a_person_saved_names_no_run(self, stored: NetworkWarehouse) -> None:
        assert stored.update(KEY, _network(), "add wind").authoring_run_id is None

    @pytest.mark.usefixtures("needs_series")
    def test_the_version_hangs_off_the_parent_it_was_given(
        self,
        stored: NetworkWarehouse,
        keeps_every_version: bool,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        parent = stored.get_version(KEY).version

        info = _authored(stored, build_solved_handover, parent.version_id)

        assert info.parent_version_id == (parent.version_id if keeps_every_version else None)

    @pytest.mark.usefixtures("needs_series")
    def test_the_version_is_readable_by_its_own_id(
        self,
        stored: NetworkWarehouse,
        keeps_every_version: bool,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        parent = stored.get_version(KEY).version

        info = _authored(stored, build_solved_handover, parent.version_id)

        read = stored.get_version(KEY, version_id=info.version_id)
        assert read.network.status is NetworkStatus.SUCCEEDED
        assert read.version.authoring_run_id == (RUN if keeps_every_version else None)

    def test_an_unknown_parent_is_refused(
        self,
        stored: NetworkWarehouse,
        keeps_every_version: bool,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        if not keeps_every_version:
            # There is no stored parent to compare against, so the parent is ignored.
            info = _authored(stored, build_solved_handover, VersionId("nope"))
            assert info.parent_version_id is None
            return
        with pytest.raises(VersionNotFoundError):
            _authored(stored, build_solved_handover, VersionId("nope"))

    def test_an_unknown_network_is_refused(
        self, networks: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        with pytest.raises(NetworkNotFoundError):
            _published(networks, build_solved_handover().handover, VersionId("whatever"))


class TestARestoredVersion:
    def test_names_the_version_it_restored_on_every_read(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        # Arrange
        first = stored.get_record(KEY).version.version_id
        stored.update(KEY, _network(), "add wind")

        # Act
        written = stored.update(KEY, _network(), "restore", restored_from=first)

        # Assert
        expected = first if keeps_every_version else None
        assert written.restored_from == expected
        assert stored.get_record(KEY).version.restored_from == expected
        assert stored.get_version(KEY).version.restored_from == expected
        assert stored.list_versions(KEY)[-1].restored_from == expected

    def test_a_version_saved_otherwise_restored_nothing(self, stored: NetworkWarehouse) -> None:
        assert stored.update(KEY, _network(), "add wind").restored_from is None

    def test_the_mark_does_not_displace_the_title(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        first = stored.get_record(KEY).version.version_id

        written = stored.update(KEY, _network(), "restore", description="why", restored_from=first)

        expected = ("restore", "why") if keeps_every_version else ("", "")
        assert (written.title, written.description) == expected


def test_the_warehouse_says_whether_it_keeps_history(
    stored: NetworkWarehouse, keeps_every_version: bool
) -> None:
    assert stored.keeps_history is keeps_every_version


class TestASolveAdvancingTheCurrentVersion:
    """A version becomes the current version when the current version is still the one
    its writer built on. That is the whole rule: the outcome of the solve does not enter
    into it.

    A backend keeping one version has a fixed answer here rather than no answer: it has
    nowhere to hold a version that did not advance, so every write replaces what is
    current. That is asserted, not skipped - a guarantee nobody asserts is one that
    quietly stops holding."""

    def _authored(
        self, stored: NetworkWarehouse, parent: VersionId, status: NetworkStatus, attempt: str
    ) -> VersionInfo:
        network = _network()
        network.status = status
        return stored.update(
            network.network_key,
            SolveResult(RunAttempt(run_id=RUN, attempt_id=attempt)),
            f"results of {RUN}",
            status=network.status,
            parent_version_id=parent,
        )

    def test_a_successful_solve_becomes_the_current_version(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        first = stored.list_versions(KEY)[-1]
        written = self._authored(stored, first.version_id, NetworkStatus.SUCCEEDED, ATTEMPT)
        assert stored.get_record(KEY).version.version_id == written.version_id
        if keeps_every_version:
            assert stored.get_record(KEY).version.authoring_run_id == RUN

    def _assert_advanced(
        self, stored: NetworkWarehouse, written: VersionInfo, status: NetworkStatus
    ) -> None:
        current = stored.get_record(KEY).version
        assert current.version_id == written.version_id
        assert current.status is status

    def test_a_failed_solve_does_too(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        """A failed solve asks for the current version on the same terms as a successful
        one, and gets it when nobody edited during the solve. A plain read then reports
        the failure, which is the honest answer; earlier results stay reachable, because
        a results read searches for the most recent successful solve."""
        first = stored.list_versions(KEY)[-1]
        written = self._authored(stored, first.version_id, NetworkStatus.FAILED, ATTEMPT)
        self._assert_advanced(stored, written, NetworkStatus.FAILED)

    def test_an_infeasible_solve_does_too(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        first = stored.list_versions(KEY)[-1]
        written = self._authored(stored, first.version_id, NetworkStatus.INFEASIBLE, ATTEMPT)
        self._assert_advanced(stored, written, NetworkStatus.INFEASIBLE)

    def test_a_person_saving_while_the_solve_ran_keeps_the_current_version(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        solved_from = stored.list_versions(KEY)[-1]
        edited = _network()
        edited.timesteps = ("a", "b")
        theirs = stored.update(edited.network_key, edited, "an edit while the solve ran")

        written = self._authored(stored, solved_from.version_id, NetworkStatus.SUCCEEDED, ATTEMPT)

        if keeps_every_version:
            # The results are still a version, they simply did not advance.
            assert stored.get_record(KEY).version.version_id == theirs.version_id
            assert stored.list_versions(KEY, run_id=RUN)[-1].version_id == written.version_id
        else:
            # One version and no authoring run: the solve's version is built on the edit,
            # and the run it came from cannot be found by asking.
            assert stored.get_record(KEY).version.version_id == written.version_id
            assert stored.get_version(KEY).network.timesteps == ("a", "b")
            assert stored.list_versions(KEY, run_id=RUN) == []

    def test_a_replayed_publish_advances_nothing(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        first = stored.list_versions(KEY)[-1]
        written = self._authored(stored, first.version_id, NetworkStatus.SUCCEEDED, ATTEMPT)
        edited = _network()
        edited.timesteps = ("a", "b")
        theirs = stored.update(edited.network_key, edited, "an edit after the solve")

        replayed = self._authored(stored, first.version_id, NetworkStatus.SUCCEEDED, ATTEMPT)

        if keeps_every_version:
            assert replayed.version_id == written.version_id
            assert stored.get_record(KEY).version.version_id == theirs.version_id
        else:
            # Nothing records that this attempt already published, so the replay is a
            # write like any other: it replaces the one version, built on the edit.
            assert len(stored.list_versions(KEY)) == 1
            assert stored.get_record(KEY).version.version_id == replayed.version_id
            assert stored.get_version(KEY).network.timesteps == ("a", "b")


class TestUpdateArgumentsMisuse:
    """Every combination of arguments that asks for something impossible, refused by the
    one validator both adapters call."""

    def test_an_author_without_a_named_parent_is_refused(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        with pytest.raises(ValueError, match="parent_version_id"):
            _published(stored, build_solved_handover().handover, VersionId.LATEST)

    def test_a_call_carrying_neither_content_nor_status_is_refused(
        self, stored: NetworkWarehouse
    ) -> None:
        parent = stored.get_version(KEY).version.version_id
        with pytest.raises(ValueError, match="content"):
            stored.update(
                KEY,
                SolveResult(RunAttempt(run_id=RUN, attempt_id=ATTEMPT)),
                "nothing at all",
                parent_version_id=parent,
            )

    def test_an_author_naming_an_expected_version_is_refused(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        parent = stored.get_version(KEY).version.version_id
        with pytest.raises(ValueError, match="expected_version_id"):
            stored.update(
                KEY,
                SolveResult(
                    RunAttempt(run_id=RUN, attempt_id=ATTEMPT), build_solved_handover().handover
                ),
                "results",
                parent_version_id=parent,
                expected_version_id=parent,
            )

    def test_a_save_expecting_the_latest_sentinel_is_refused(
        self, stored: NetworkWarehouse
    ) -> None:
        with pytest.raises(ValueError, match="expected_version_id"):
            stored.update(KEY, _network(), "save", expected_version_id=VersionId.LATEST)

    def test_a_step_save_without_a_named_parent_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(ValueError, match="parent_version_id"):
            stored.update(KEY, StepSave(_network(), STEP), "workflow save")

    def test_a_step_save_naming_an_expected_version_is_refused(
        self, stored: NetworkWarehouse
    ) -> None:
        parent = stored.get_version(KEY).version.version_id
        with pytest.raises(ValueError, match="expected_version_id"):
            stored.update(
                KEY,
                StepSave(_network(), STEP),
                "workflow save",
                parent_version_id=parent,
                expected_version_id=parent,
            )


_ONE_CLOCK_TICK_NS = 1_700_000_000_000_000_000


@pytest.fixture()
def one_clock_tick(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every record file lands with the same mtime, as writes inside one tick of a
    coarse clock do."""
    replace = _paths._replace_with_retries

    def replace_within_one_tick(temporary_path: Path, path: Path) -> None:
        replace(temporary_path, path)
        os.utime(path, ns=(_ONE_CLOCK_TICK_NS, _ONE_CLOCK_TICK_NS))

    monkeypatch.setattr(_paths, "_replace_with_retries", replace_within_one_tick)


@pytest.mark.usefixtures("one_clock_tick")
class TestAWriteGuardedOnTheVersionItRead:
    """``expected_version_id`` guards the tip, and ``parent_version_id`` chooses the
    lineage, so the two may differ."""

    def test_two_writes_inside_one_clock_tick_name_two_versions(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        first = stored.update(KEY, _network(), "first").version_id

        # Act
        second = stored.update(KEY, _network(), "second").version_id

        # Assert
        assert second != first

    def test_a_write_naming_a_displaced_version_is_refused(self, stored: NetworkWarehouse) -> None:
        # Arrange
        read = stored.get_record(KEY).version.version_id
        displacing = stored.update(KEY, _network(), "displacing").version_id

        # Act / Assert
        with pytest.raises(VersionConflictError):
            stored.update(KEY, _network(), "stale", expected_version_id=read)
        assert stored.get_record(KEY).version.version_id == displacing

    def test_a_write_naming_the_current_version_lands(self, stored: NetworkWarehouse) -> None:
        # Arrange
        read = stored.get_record(KEY).version.version_id

        # Act
        written = stored.update(KEY, _network(), "guarded", expected_version_id=read)

        # Assert
        assert stored.get_record(KEY).version.version_id == written.version_id
        assert written.version_id != read

    def test_a_write_naming_no_version_at_all_is_refused(self, stored: NetworkWarehouse) -> None:
        # Arrange
        current = stored.get_record(KEY).version.version_id

        # Act / Assert
        with pytest.raises(VersionConflictError):
            stored.update(
                KEY, _network(), "unknown", expected_version_id=VersionId("no-such-version")
            )
        assert stored.get_record(KEY).version.version_id == current

    def test_a_mismatched_parent_lands_while_the_tip_is_the_one_expected(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        # Arrange
        root = stored.get_record(KEY).version.version_id
        tip = stored.update(KEY, _network(), "tip").version_id

        # Act
        written = stored.update(
            KEY, _network(), "from the root", parent_version_id=root, expected_version_id=tip
        )

        # Assert
        assert stored.get_record(KEY).version.version_id == written.version_id
        assert written.parent_version_id == (root if keeps_every_version else None)

    def test_a_mismatched_parent_is_refused_once_the_tip_has_moved(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        root = stored.get_record(KEY).version.version_id
        expected = stored.update(KEY, _network(), "expected").version_id
        moved = stored.update(KEY, _network(), "moved").version_id

        # Act / Assert
        with pytest.raises(VersionConflictError):
            stored.update(
                KEY,
                _network(),
                "from the root",
                parent_version_id=root,
                expected_version_id=expected,
            )
        assert stored.get_record(KEY).version.version_id == moved


def _with_every_kind_of_value() -> NetworkModel:
    network = _network()
    generator = ComponentModel.model_validate(
        {
            "name": "gas",
            "component_type": "Generator",
            "p_nom": 500,
            "build_year": 2**60,
            "marginal_cost": 30.5,
            "carrier": "gas",
            "committable": True,
            "unmapped": {"owner": "acme", "units": 3},
        }
    )
    network.add_or_replace(generator)
    generator.set_parameter(
        Parameter(attribute="cost", value_kind=ValueKind.CONSTANT, values=("Infinity",)),
        check_capability=False,
    )
    generator.set_parameter(
        Parameter(
            attribute="efficiency",
            value_kind=ValueKind.CURVE,
            x_values=(0.0, 1.0),
            values=(0.3, 0.45),
        ),
        check_capability=False,
    )
    network.add_or_replace(ComponentModel(name="city", component_type="Load"))
    return network


def _build_metadata_without_figures(metadata: Mapping[str, Any]) -> dict[str, Any]:
    """A write stores each figure it can work out under a metadata key of its own (#2801),
    so a stored network holds keys no caller and no solve sent. These tests are about the
    values a caller and a solve wrote; `test_warehouse_figures.py` holds what the write
    stores."""
    return {name: value for name, value in metadata.items() if not is_a_figure_key(name)}


def _serialize(network: NetworkModel) -> str:
    """As text, so an integer read back as a float is a difference."""
    document = network.model_dump(mode="json")
    document["metadata"] = _build_metadata_without_figures(document["metadata"])
    return json.dumps(document, sort_keys=True)


class TestEveryKindOfValueReadsBackAsSaved:
    """A backend may store each value apart from its component, so the document it builds
    back must be the one the model wrote: an integer, a float, a text, a boolean, an
    unmapped value, a constant and a curve."""

    def test_a_first_version(self, networks: NetworkWarehouse, projects: ProjectWarehouse) -> None:
        # Arrange
        projects.create(ProjectModel(name=KEY.project))

        # Act
        networks.add(_with_every_kind_of_value(), "create network")

        # Assert
        assert _serialize(networks.get_version(KEY).network) == _serialize(
            _with_every_kind_of_value()
        )

    def test_a_later_version(self, stored: NetworkWarehouse) -> None:
        # Act
        stored.update(KEY, _with_every_kind_of_value(), "add gas")

        # Assert
        assert _serialize(stored.get_version(KEY).network) == _serialize(
            _with_every_kind_of_value()
        )


CAP = CustomConstraint(name="cap", expression="sum(Generator.p_nom) <= 100")
FLOOR = CustomConstraint(
    name="floor", expression="sum(Generator.p_nom) >= 10", description="a floor"
)


def _with_constraints(*constraints: CustomConstraint) -> NetworkModel:
    network = _network()
    network.constraints = constraints
    return network


class TestTheConstraintsAreStored:
    def test_a_first_version_reads_them_back(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name=KEY.project))

        # Act
        networks.add(_with_constraints(CAP, FLOOR), "create network")

        # Assert
        assert networks.get_version(KEY).network.constraints == (CAP, FLOOR)
        assert networks.get_record(KEY).constraints == (CAP, FLOOR)

    def test_each_version_reads_its_own(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        # Arrange
        first = stored.update(KEY, _with_constraints(CAP), "add a cap").version_id

        # Act
        stored.update(KEY, _with_constraints(FLOOR), "swap the cap for a floor")

        # Assert
        assert stored.get_version(KEY).network.constraints == (FLOOR,)
        if keeps_every_version:
            assert stored.get_version(KEY, version_id=first).network.constraints == (CAP,)

    def test_a_save_with_no_content_keeps_them(self, stored: NetworkWarehouse) -> None:
        # Arrange
        stored.update(KEY, _with_constraints(CAP), "add a cap")

        # Act
        stored.update(KEY, None, "mark failed", status=NetworkStatus.FAILED)

        # Assert
        assert stored.get_record(KEY).constraints == (CAP,)

    def test_a_run_with_no_results_keeps_them(self, stored: NetworkWarehouse) -> None:
        # Arrange
        parent = stored.update(KEY, _with_constraints(CAP), "add a cap").version_id

        # Act
        stored.update(
            KEY,
            SolveResult(RunAttempt(run_id=RUN, attempt_id=ATTEMPT)),
            "a failed attempt",
            status=NetworkStatus.FAILED,
            parent_version_id=parent,
        )

        # Assert
        assert stored.get_record(KEY).constraints == (CAP,)


class TestStatusIsStored:
    def test_a_created_network_reads_back_as_not_run(self, stored: NetworkWarehouse) -> None:
        assert stored.get_version(KEY).network.status is NetworkStatus.NOT_RUN

    @pytest.mark.parametrize("status", list(NetworkStatus))
    def test_a_status_survives_a_save(
        self, stored: NetworkWarehouse, status: NetworkStatus
    ) -> None:
        solved = _network()
        solved.status = status

        stored.update(solved.network_key, solved, f"set {status.value}")

        assert stored.get_version(KEY).network.status is status


@pytest.mark.usefixtures("needs_series")
class TestALongSeriesSurvives:
    """A series leaves the document for parquet whatever its length. Whichever backend
    holds it, a caller reads back the numbers it wrote."""

    def _with_a_series(self, length: int) -> tuple[NetworkModel, tuple[float, ...]]:
        network = _network()
        network.timesteps = tuple(f"t{index}" for index in range(length))
        generator = ComponentModel(name="gas", component_type="Generator")
        network.add_or_replace(generator)
        values = tuple(float(index) for index in range(length))
        generator.set_parameter(Parameter(attribute="p", values=values), check_capability=False)
        return network, values

    @pytest.mark.parametrize("length", [1, _LONG_LENGTH], ids=["one value", "long"])
    def test_a_series_of_any_length_reads_back_whole(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse, length: int
    ) -> None:
        network, values = self._with_a_series(length)
        projects.create(ProjectModel(name=KEY.project))
        networks.add(network, "create network")

        read = networks.get_version(KEY).network

        held = read.find_component(ComponentKey(name="gas", component_type="Generator"))
        assert held is not None
        assert {p.attribute: tuple(p.values.tolist()) for p in held.parameters}["p"] == values

    def test_several_series_read_back_in_timestep_order_with_their_nans(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        # Arrange
        length = _LONG_LENGTH
        network = _network()
        network.timesteps = tuple(f"t{index}" for index in range(length))
        written: dict[SeriesIdentity, tuple[float, ...]] = {}
        for offset, name in enumerate(("gas", "wind", "coal")):
            generator = ComponentModel(name=name, component_type="Generator")
            network.add_or_replace(generator)
            for attribute in ("p_max_pu", "marginal_cost"):
                values = tuple(
                    math.nan if index % 7 == offset else float((index * 31 + offset) % length)
                    for index in range(length)
                )
                generator.set_parameter(
                    Parameter(attribute=attribute, values=values), check_capability=False
                )
                written[SeriesIdentity("Generator", name, attribute)] = values
        projects.create(ProjectModel(name=KEY.project))
        networks.add(network, "create network")

        # Act
        read = networks.get_version(KEY).network

        # Assert
        held = {
            SeriesIdentity(
                component.component_type, component.name, parameter.attribute
            ): parameter.values
            for component in read.components
            for parameter in component.parameters
        }
        assert held.keys() == written.keys()
        for identity, values in written.items():
            np.testing.assert_array_equal(held[identity], values, err_msg=str(identity))

    def test_a_second_version_still_reads_the_first(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        network, values = self._with_a_series(_LONG_LENGTH)
        projects.create(ProjectModel(name=KEY.project))
        first = networks.add(network, "create network")
        networks.update(network.network_key, network, "again", parent_version_id=first.version_id)

        read = networks.get_version(KEY).network

        held = read.find_component(ComponentKey(name="gas", component_type="Generator"))
        assert held is not None
        assert {p.attribute: tuple(p.values.tolist()) for p in held.parameters}["p"] == values


_NON_FINITE_VALUES = (math.nan, math.inf, -math.inf, -0.0, 1.5)

_SHORT_LENGTH = len(_NON_FINITE_VALUES)


def _build_non_finite_values(length: int) -> tuple[float, ...]:
    return (*_NON_FINITE_VALUES, *(float(index) for index in range(length - _SHORT_LENGTH)))


def _with_non_finite_values(length: int) -> NetworkModel:
    network = _network()
    network.timesteps = tuple(f"t{index}" for index in range(length))
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    values = _build_non_finite_values(length)
    generator.set_parameter(Parameter(attribute="p", values=values), check_capability=False)
    return network


def _spell_held_values(network: NetworkModel) -> list[str]:
    """As text, so NaN matches NaN and -0.0 differs from 0.0."""
    held = network.find_component(ComponentKey(name="gas", component_type="Generator"))
    assert held is not None
    (series,) = (parameter for parameter in held.parameters if parameter.attribute == "p")
    return [repr(value) for value in series.values.tolist()]


@pytest.mark.usefixtures("needs_series")
@pytest.mark.parametrize("length", [_SHORT_LENGTH, _LONG_LENGTH], ids=["short", "long"])
class TestANonFiniteNumberInASeriesSurvivesASave:
    def test_a_first_version(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse, length: int
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name=KEY.project))

        # Act
        networks.add(_with_non_finite_values(length), "create network")

        # Assert
        assert _spell_held_values(networks.get_version(KEY).network) == _spell_held_values(
            _with_non_finite_values(length)
        )

    def test_a_later_version(self, stored: NetworkWarehouse, length: int) -> None:
        # Act
        stored.update(KEY, _with_non_finite_values(length), "add gas")

        # Assert
        assert _spell_held_values(stored.get_version(KEY).network) == _spell_held_values(
            _with_non_finite_values(length)
        )

    def test_a_version_authored_from_the_stored_one(
        self, stored: NetworkWarehouse, length: int
    ) -> None:
        # Arrange
        stored.update(KEY, _with_non_finite_values(length), "add gas")

        # Act
        stored.update(KEY, None, "mark failed", status=NetworkStatus.FAILED)

        # Assert
        assert _spell_held_values(stored.get_version(KEY).network) == _spell_held_values(
            _with_non_finite_values(length)
        )

    def test_a_version_a_solve_wrote(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any], length: int
    ) -> None:
        # Arrange
        timesteps = tuple(f"t{index}" for index in range(length))
        input_network = _network()
        input_network.timesteps = timesteps
        input_network.add_or_replace(ComponentModel(name="gas", component_type="Generator"))
        parent = stored.update(KEY, input_network, "the input the solve read")
        solved = build_solved_handover({"p": _build_non_finite_values(length)}, timesteps=timesteps)

        # Act
        _published(stored, solved.handover, parent.version_id)

        # Assert
        assert _spell_held_values(stored.get_version(KEY).network) == _spell_held_values(
            _with_non_finite_values(length)
        )


@pytest.mark.usefixtures("needs_series")
class TestAStoredDocumentSpellsANonFiniteNumberAsAString:
    """The strings that ``NON_FINITE_BY_SPELLING`` names, on every path that writes a
    series into the document."""

    def test_a_series_a_person_saved(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse, writes_series_inline: bool
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name=KEY.project))

        # Act
        networks.add(_with_non_finite_values(_SHORT_LENGTH), "create network")

        # Assert
        (parameter,) = networks.get_document(KEY).document["parameters"]
        _assert_stored_series(parameter, writes_series_inline)

    def test_a_series_a_solve_wrote(
        self,
        stored: NetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        writes_series_inline: bool,
    ) -> None:
        # Arrange
        timesteps = tuple(f"t{index}" for index in range(_SHORT_LENGTH))
        input_network = _network()
        input_network.timesteps = timesteps
        input_network.add_or_replace(ComponentModel(name="gas", component_type="Generator"))
        parent = stored.update(KEY, input_network, "the input the solve read")
        solved = build_solved_handover({"p": _NON_FINITE_VALUES}, timesteps=timesteps)

        # Act
        _published(stored, solved.handover, parent.version_id)

        # Assert
        (parameter,) = stored.get_document(KEY).document["parameters"]
        _assert_stored_series(parameter, writes_series_inline)


def _assert_stored_series(parameter: dict[str, Any], writes_series_inline: bool) -> None:
    """A backend that holds every series apart stores its length and none of its numbers."""
    if writes_series_inline:
        assert parameter["values"] == ["NaN", "Infinity", "-Infinity", -0.0, 1.5]
    else:
        assert (parameter["form"], parameter["length"]) == ("parquet", _SHORT_LENGTH)
        assert "values" not in parameter


class TestTheVersionCarriesTheStatus:
    """A listing and a history both hold VersionInfo but no model, so the status has to
    travel with the version or neither can report it without loading every network."""

    def _saved_with(
        self, projects: ProjectWarehouse, networks: NetworkWarehouse, status: NetworkStatus
    ) -> None:
        network = _network()
        network.status = status
        projects.create(ProjectModel(name=KEY.project))
        networks.add(network, "create network")

    def test_the_version_reports_what_the_network_it_stored_said(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        self._saved_with(projects, networks, NetworkStatus.SUCCEEDED)

        assert networks.get_record(KEY).version.status is NetworkStatus.SUCCEEDED

    def test_the_history_reports_it_too(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        self._saved_with(projects, networks, NetworkStatus.INFEASIBLE)

        assert networks.list_versions(KEY)[-1].status is NetworkStatus.INFEASIBLE

    @pytest.mark.usefixtures("needs_series")
    def test_an_authored_version_reports_the_status_it_was_written_with(
        self,
        networks: NetworkWarehouse,
        projects: ProjectWarehouse,
        build_solved_handover: Callable[..., Any],
        record_run: Callable[[str], None],
    ) -> None:
        self._saved_with(projects, networks, NetworkStatus.NOT_RUN)
        record_run(RUN)
        parent = networks.get_record(KEY).version.version_id

        authored = _published(
            networks, build_solved_handover(status=NetworkStatus.SUCCEEDED).handover, parent
        )

        assert authored.status is NetworkStatus.SUCCEEDED

    def test_the_version_and_the_model_agree(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        """Two copies of one fact, so the one writer that sets them has to keep them
        together."""
        self._saved_with(projects, networks, NetworkStatus.FAILED)

        read = networks.get_version(KEY)
        assert read.version.status is read.network.status


class TestGetRecord:
    """The document facts alone, for a caller reporting what a network is rather than
    what it holds. Nothing here is in a series, so no partition may be decoded."""

    def test_it_names_the_network(self, stored: NetworkWarehouse) -> None:
        record = stored.get_record(KEY)

        assert record.key == KEY
        assert record.framework_name == "pypsa"

    def test_it_reports_the_version_it_read(self, stored: NetworkWarehouse) -> None:
        assert (
            stored.get_record(KEY).version.version_id == stored.get_version(KEY).version.version_id
        )

    def test_it_reports_the_status_and_the_metadata(self, stored: NetworkWarehouse) -> None:
        solved = _network()
        solved.status = NetworkStatus.SUCCEEDED
        solved.metadata = {"objective": 1234.5}
        stored.update(solved.network_key, solved, "solved")

        record = stored.get_record(KEY)

        assert record.version.status is NetworkStatus.SUCCEEDED
        assert _build_metadata_without_figures(record.metadata) == {"objective": 1234.5}

    def test_a_network_holding_a_long_series_still_answers(
        self, stored: NetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Refusing every DuckDB connection is what proves no partition is decoded."""
        stored.update(KEY, _with_a_long_series(_LONG_LENGTH), "solved")

        def _refuse(*args: object, **kwargs: object) -> None:
            raise AssertionError("a record read must decode no partition")

        monkeypatch.setattr(_series_codec, "_open_connection", _refuse)
        record = stored.get_record(KEY)

        assert record.version.status is NetworkStatus.SUCCEEDED
        assert _build_metadata_without_figures(record.metadata) == {"objective": 1234.5}

    def test_a_named_version_is_read(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        first = stored.get_version(KEY).version
        solved = _network()
        solved.status = NetworkStatus.SUCCEEDED
        stored.update(solved.network_key, solved, "solved")

        wanted = (
            first.version_id if keeps_every_version else stored.get_version(KEY).version.version_id
        )
        record = stored.get_record(KEY, version_id=wanted)

        assert record.version.version_id == wanted

    def test_metadata_is_read_at_the_version_asked_for(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        # Arrange
        first = _network()
        first.metadata = {"objective": 100.0}
        first_info = stored.update(KEY, first, "first solve")
        created_at = stored.get_record(KEY).created_at
        time.sleep(1.1)  # git dates a commit to the whole second
        second = _network()
        second.metadata = {"objective": 200.0}
        stored.update(KEY, second, "second solve")

        # Act
        current = stored.get_record(KEY)
        earlier = (
            stored.get_record(KEY, version_id=first_info.version_id)
            if keeps_every_version
            else None
        )

        # Assert
        assert _build_metadata_without_figures(current.metadata) == {"objective": 200.0}
        assert current.created_at == created_at
        if earlier is not None:
            assert earlier.version.version_id == first_info.version_id
            assert _build_metadata_without_figures(earlier.metadata) == {"objective": 100.0}
            assert earlier.created_at == created_at

    def test_it_counts_the_components_by_type_as_stored(self, stored: NetworkWarehouse) -> None:
        # Arrange
        stored.update(KEY, _with_components(("Bus", "a"), ("Bus", "b"), ("bus", "c")), "add")

        # Act
        record = stored.get_record(KEY)

        # Assert
        assert record.component_counts == {"Bus": 2, "bus": 1}

    def test_a_listed_summary_counts_the_components_too(self, stored: NetworkWarehouse) -> None:
        # Arrange
        stored.update(KEY, _with_components(("Generator", "gas")), "add")

        # Act
        (summary,) = stored.list_summaries(limit=10).items

        # Assert
        assert summary.component_counts == {"Generator": 1}

    def test_a_component_with_a_blank_type_is_not_counted(self, stored: NetworkWarehouse) -> None:
        # Arrange
        stored.update(KEY, _with_components(("Bus", "a"), ("", "untyped")), "add")

        # Act
        record = stored.get_record(KEY)

        # Assert
        assert record.component_counts == {"Bus": 1}

    def test_a_network_holding_no_component_counts_none(self, stored: NetworkWarehouse) -> None:
        assert stored.get_record(KEY).component_counts == {}

    @pytest.mark.parametrize("version_id", ["nope", "nul\x00byte"])
    def test_an_unknown_version_is_refused(self, stored: NetworkWarehouse, version_id: str) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.get_record(KEY, version_id=VersionId(version_id))

    def test_an_unknown_network_is_refused(self, networks: NetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            networks.get_record(KEY)


class TestGetDocument:
    """A comparison reads two versions of a network that may each hold a year of series,
    so the document is answered as stored, with no model built and no partition read."""

    def test_it_answers_the_stored_components_with_the_record(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        stored.update(KEY, _with_components(("Bus", "north"), ("bus", "south")), "add")

        # Act
        read = stored.get_document(KEY)

        # Assert
        assert read.record == stored.get_record(KEY)
        assert [
            (component["component_type"], component["name"])
            for component in read.document["components"]
        ] == [("Bus", "north"), ("bus", "south")]

    def test_a_long_series_is_listed_by_its_length_with_no_partition_read_or_model_built(
        self, stored: NetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        length = _LONG_LENGTH
        stored.update(KEY, _with_an_input_series(length), "add a long series")

        def _refuse(*args: object, **kwargs: object) -> None:
            raise AssertionError("a document read must decode no partition and build no model")

        monkeypatch.setattr(_series_codec, "_open_connection", _refuse)
        monkeypatch.setattr(NetworkModel, "model_validate", _refuse)

        # Act
        read = stored.get_document(KEY)

        # Assert
        assert read.series == (HeldSeries(SeriesIdentity("Generator", "gas", "p_max_pu"), length),)

    def test_a_named_version_is_read(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        # Arrange
        first = stored.get_record(KEY).version.version_id
        stored.update(KEY, _with_components(("Bus", "north")), "add")
        wanted = first if keeps_every_version else stored.get_record(KEY).version.version_id

        # Act
        read = stored.get_document(KEY, version_id=wanted)

        # Assert
        assert read.record.version.version_id == wanted
        assert len(read.document.get("components", [])) == (0 if keeps_every_version else 1)

    def test_a_version_no_longer_current_resolves_only_where_every_version_is_kept(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        # Arrange
        first = stored.get_record(KEY).version.version_id
        stored.update(KEY, _with_components(("Bus", "north")), "add")

        # Act
        if not keeps_every_version:
            with pytest.raises(VersionNotFoundError):
                stored.get_document(KEY, version_id=first)
            return
        read = stored.get_document(KEY, version_id=first)

        # Assert
        assert read.record.version.version_id == first

    @pytest.mark.parametrize("version_id", ["nope", "nul\x00byte"])
    def test_an_unknown_version_is_refused(self, stored: NetworkWarehouse, version_id: str) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.get_document(KEY, version_id=VersionId(version_id))

    def test_an_unknown_network_is_refused(self, networks: NetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            networks.get_document(KEY)


def _fold(name: str) -> str:
    return unicodedata.normalize("NFKC", name).casefold()


def _list_keys(document: Mapping[str, Any]) -> list[ComponentKey]:
    return [
        ComponentKey(component["name"], component["component_type"])
        for component in document.get("components", [])
    ]


def _cut_in_python(whole: NetworkDocument, components: ComponentSelection) -> list[ComponentKey]:
    """The whole read's components that the selection names, worked out without its code."""
    wanted_type = components.component_type.strip().lower()
    matched = sorted(
        key
        for key in _list_keys(whole.document)
        if key.component_type.strip().lower() == wanted_type
        and _fold(key.name).startswith(_fold(components.name_prefix))
    )
    end = None if components.limit is None else components.offset + components.limit
    return matched[components.offset : end]


class _FrameworkWithAnOutputConstant(Framework):
    """``pypsa``'s name, with a generator whose ``p_nom_opt`` a solve writes."""

    @property
    def name(self) -> str:
        return "pypsa"

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        optimum = ParameterType(
            name="p_nom_opt",
            framework_name=self.name,
            value_type=ValueType.FLOAT,
            series_support=SeriesSupport.NONE,
            display_name="p_nom_opt",
            is_output_field=True,
            kind=AttributeKind.RESULT,
        )
        return (
            ComponentType(name="Bus", framework_name=self.name, url_token="buses"),
            ComponentType(
                name="Generator",
                framework_name=self.name,
                url_token="generators",
                parameter_types=(optimum,),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


class TestGetDocumentWithASelection:
    """A page of the component grid reads only the components it shows, and must answer
    the bodies, the order and the total the whole read answers, filtered and cut."""

    def _with_a_type_to_page(self) -> NetworkModel:
        network = _with_an_input_series(_LONG_LENGTH)
        gas = network.find_component(ComponentKey(component_type="Generator", name="gas"))
        assert gas is not None
        gas.set_parameter(
            Parameter(attribute="p_nom", value_kind=ValueKind.CONSTANT, values=(100.0,)),
            check_capability=False,
        )
        gas.set_parameter(
            Parameter(
                attribute="efficiency",
                value_kind=ValueKind.CURVE,
                x_values=(0.0, 1.0),
                values=(0.0, 0.6),
            ),
            check_capability=False,
        )
        for component_type, name in (
            ("Generator", "\uff47\uff41\uff53_2"),
            ("generator", "Gas_3"),
            ("Generator", "GAS_4"),
            ("Generator", "wind"),
            ("Bus", "gas_bus"),
            ("generator", "pv"),
        ):
            network.add_or_replace(ComponentModel(name=name, component_type=component_type))
        for component_type in ("Generator", "generator"):
            solar = ComponentModel(name="solar", component_type=component_type)
            network.add_or_replace(solar)
            solar.set_parameter(
                Parameter(attribute="p_nom", value_kind=ValueKind.CONSTANT, values=(5.0,)),
                check_capability=False,
            )
        return network

    def _assert_is_the_whole_read_cut(
        self, selected: NetworkDocument, whole: NetworkDocument, components: ComponentSelection
    ) -> None:
        keys = _cut_in_python(whole, components)
        held = set(keys)
        bodies = {
            key: body
            for key, body in zip(
                _list_keys(whole.document), whole.document["components"], strict=True
            )
        }
        assert selected.record == whole.record
        assert selected.component_total == len(
            _cut_in_python(
                whole, ComponentSelection(components.component_type, components.name_prefix)
            )
        )
        assert _list_keys(selected.document) == keys
        assert list(selected.document["components"]) == [bodies[key] for key in keys]
        assert _sorted_parameters(selected.document, held) == _sorted_parameters(
            whole.document, held
        )
        assert len(selected.document.get("parameters", [])) == len(
            _sorted_parameters(whole.document, held)
        )
        assert selected.series == tuple(
            series
            for series in whole.series
            if ComponentKey(series.identity.component_name, series.identity.component_type) in held
        )
        assert _without_components(selected.document) == _without_components(whole.document)

    @pytest.mark.parametrize(
        "components",
        [
            ComponentSelection("Generator"),
            ComponentSelection("generator", limit=2, offset=1),
            ComponentSelection(" GENERATOR ", limit=200),
            ComponentSelection("Generator", name_prefix="\uff27\uff21\uff33"),
            ComponentSelection("Generator", name_prefix="gas", limit=1),
            ComponentSelection("Generator", name_prefix="gas", limit=2, offset=1),
            ComponentSelection("Generator", offset=50),
            ComponentSelection("Generator", limit=2, offset=3),
            ComponentSelection("Bus"),
            ComponentSelection("Line"),
        ],
        ids=[
            "whole-type",
            "type-in-another-casing",
            "type-with-spaces",
            "full-width-prefix",
            "prefix-first-page",
            "prefix-second-page",
            "offset-past-the-end",
            "a-name-under-two-spellings-of-the-type",
            "other-type",
            "type-not-held",
        ],
    )
    def test_it_answers_the_whole_read_filtered_and_cut(
        self, stored: NetworkWarehouse, components: ComponentSelection
    ) -> None:
        # Arrange
        stored.update(KEY, self._with_a_type_to_page(), "add a type to page")
        whole = stored.get_document(KEY)

        # Act
        selected = stored.get_document(KEY, components=components)

        # Assert
        self._assert_is_the_whole_read_cut(selected, whole, components)

    def test_the_page_holds_the_constant_curve_and_series_of_its_component(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        stored.update(KEY, self._with_a_type_to_page(), "add a type to page")

        # Act
        gas_page = stored.get_document(
            KEY, components=ComponentSelection("Generator", name_prefix="gas", limit=1, offset=2)
        )

        # Assert
        assert _list_keys(gas_page.document) == [ComponentKey("gas", "Generator")]
        assert sorted(parameter["attribute"] for parameter in gas_page.document["parameters"]) == [
            "efficiency",
            "p_max_pu",
            "p_nom",
        ]
        assert gas_page.series == (
            HeldSeries(
                SeriesIdentity("Generator", "gas", "p_max_pu"),
                _LONG_LENGTH,
            ),
        )

    def test_a_solved_version_answers_its_output_constant_on_the_page(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        # Arrange
        Framework.register(_FrameworkWithAnOutputConstant())
        added = _with_components(("Generator", "gas"), ("Generator", "wind"), ("Bus", "gas_bus"))
        parent = stored.update(KEY, added, "add").version_id
        optimum = {
            "component_type": "Generator",
            "component_name": "gas",
            "attribute": "p_nom_opt",
            "value_kind": "constant",
            "values": [150.0],
        }
        solved = build_solved_handover(statics=[optimum], prefix=f"handover/{ATTEMPT}/output")
        version_id = _published(stored, solved.handover, parent).version_id
        whole = stored.get_document(KEY, version_id=version_id)
        components = ComponentSelection("Generator", name_prefix="gas")

        # Act
        selected = stored.get_document(KEY, version_id=version_id, components=components)

        # Assert
        self._assert_is_the_whole_read_cut(selected, whole, components)
        assert [parameter["attribute"] for parameter in selected.document["parameters"]] == [
            "p_nom_opt"
        ]

    def test_an_unknown_version_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.get_document(
                KEY, version_id=VersionId("nope"), components=ComponentSelection("Generator")
            )

    def test_an_unknown_network_is_refused(self, networks: NetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            networks.get_document(KEY, components=ComponentSelection("Generator"))


def _sorted_parameters(
    document: Mapping[str, Any], held: set[ComponentKey]
) -> list[Mapping[str, Any]]:
    return sorted(
        (
            parameter
            for parameter in document.get("parameters", [])
            if ComponentKey(parameter["component_name"], parameter["component_type"]) in held
        ),
        key=lambda parameter: json.dumps(parameter, sort_keys=True),
    )


def _without_components(document: Mapping[str, Any]) -> dict[str, Any]:
    return {
        field: value
        for field, value in document.items()
        if field not in ("components", "parameters")
    }


_COLUMNS = ColumnSelection(
    (
        TypeColumns("Bus", frozenset({"x", "y"})),
        TypeColumns(" load ", frozenset({"p_set"})),
        TypeColumns(
            "Link",
            frozenset({"carrier"}),
            # The pattern PyPSA declares for Link's ``bus`` family, which grows the family
            # from the declared ``bus1``.
            port_patterns=frozenset({r"^bus(?:[2-9]|[1-9]\d+)(?![\s\S])"}),
        ),
    )
)


def _cut_columns_in_python(whole: NetworkDocument) -> tuple[list[dict[str, Any]], list[Any]]:
    """The whole read's components and parameter entries that ``_COLUMNS`` keeps, worked
    out without its code."""
    kept: dict[str, Callable[[str], bool]] = {
        "bus": lambda attribute: attribute in ("x", "y"),
        "load": lambda attribute: attribute == "p_set",
        "link": lambda attribute: (
            attribute == "carrier" or re.fullmatch("bus([2-9]|[1-9][0-9]+)", attribute) is not None
        ),
    }
    components = sorted(
        (
            {
                field: value
                for field, value in component.items()
                if field in ("name", "component_type") or kept[component_type](field)
            }
            for component in whole.document["components"]
            if (component_type := component["component_type"].strip().lower()) in kept
        ),
        key=lambda component: (component["name"], component["component_type"]),
    )
    parameters = [
        parameter
        for parameter in whole.document.get("parameters", [])
        if (component_type := parameter["component_type"].strip().lower()) in kept
        and kept[component_type](parameter["attribute"])
    ]
    return components, parameters


class TestGetDocumentWithColumns:
    def _with_columns_to_read(self) -> NetworkModel:
        length = _LONG_LENGTH
        network = _with_an_input_series(length)
        bodies: list[dict[str, Any]] = [
            {"name": "north", "component_type": "Bus", "x": 9.5, "y": 53.1, "v_nom": 380.0},
            {"name": "east", "component_type": "Bus", "x": 13.4},
            {"name": "demand", "component_type": "Load", "bus": "north"},
            {"name": "base", "component_type": "load", "bus": "east", "p_set": 40.0},
            {"name": "chp", "component_type": "Link", "bus0": "north", "bus1": "east"},
            {"name": "electrolyser", "component_type": "Link", "bus0": "north", "bus2": "east"},
            {
                "name": "hvdc",
                "component_type": "Link",
                "bus10": "east",
                "bus02": "east",
                "busbar": "north",
            },
        ]
        for body in bodies:
            network.add_or_replace(ComponentModel(**body))
        demand = network.find_component(ComponentKey(component_type="Load", name="demand"))
        assert demand is not None
        for attribute in ("p_set", "q_set"):
            demand.set_parameter(
                Parameter(attribute=attribute, values=tuple(float(i) for i in range(length))),
                check_capability=False,
            )
        return network

    def test_it_answers_the_whole_read_cut_to_the_columns(self, stored: NetworkWarehouse) -> None:
        # Arrange
        stored.update(KEY, self._with_columns_to_read(), "add the columns to read")
        whole = stored.get_document(KEY)
        components, parameters = _cut_columns_in_python(whole)

        # Act
        selected = stored.get_document(KEY, components=_COLUMNS)

        # Assert
        assert selected.record == whole.record
        assert selected.component_total == len(components)
        assert list(selected.document["components"]) == components
        assert sorted(selected.document.get("parameters", []), key=json.dumps) == sorted(
            parameters, key=json.dumps
        )
        assert selected.series == (
            HeldSeries(SeriesIdentity("Load", "demand", "p_set"), _LONG_LENGTH),
        )
        assert _without_components(selected.document) == _without_components(whole.document)

    def test_an_unknown_version_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.get_document(KEY, version_id=VersionId("nope"), components=_COLUMNS)

    def test_an_unknown_network_is_refused(self, networks: NetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            networks.get_document(KEY, components=_COLUMNS)


class TestNetworkNoSeries:
    """A listing of components is built from the document, so the document must hold
    every component as the full read restores it, short of its series."""

    def _with_every_kind_of_value(self) -> NetworkModel:
        network = _with_an_input_series(_LONG_LENGTH)
        gas = network.find_component(ComponentKey(component_type="Generator", name="gas"))
        assert gas is not None
        gas.set_parameter(
            Parameter(attribute="p_nom", value_kind=ValueKind.CONSTANT, values=(100.0,)),
            check_capability=False,
        )
        gas.set_parameter(
            Parameter(
                attribute="efficiency",
                value_kind=ValueKind.CURVE,
                x_values=(0.0, 1.0),
                values=(0.0, 0.6),
            ),
            check_capability=False,
        )
        # Splatted: ComponentModel carries its attributes as extras.
        bus: dict[str, Any] = {"name": "zone_1", "component_type": "Bus", "v_nom": 110.0}
        network.add_or_replace(ComponentModel(**bus))
        return network

    def test_it_holds_each_component_as_the_full_read_does_without_its_series(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        stored.update(KEY, self._with_every_kind_of_value(), "add every kind of value")

        # Act
        no_series = parse_network_no_series(stored.get_document(KEY))

        # Assert
        full = stored.get_version(KEY).network
        assert [component.serialize_write_body() for component in no_series.components] == [
            component.serialize_write_body() for component in full.components
        ]
        assert [
            (parameter.attribute, parameter.value_kind)
            for component in no_series.components
            for parameter in component.parameters
        ] == [("efficiency", ValueKind.CURVE), ("p_nom", ValueKind.CONSTANT)]
        assert no_series.series == (
            HeldSeries(
                SeriesIdentity("Generator", "gas", "p_max_pu"),
                _LONG_LENGTH,
            ),
        )


class TestAdd:
    def test_creates_the_first_version(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        projects.create(ProjectModel(name=KEY.project))

        info = networks.add(_network(), "create network")

        assert info.version_number == 1
        assert networks.exists(KEY)

    def test_an_unknown_project_is_refused(self, networks: NetworkWarehouse) -> None:
        with pytest.raises(ProjectNotFoundError):
            networks.add(_network(), "create network")

    def test_an_existing_network_is_refused(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        projects.create(ProjectModel(name=KEY.project))
        networks.add(_network(), "create network")

        with pytest.raises(NetworkAlreadyExistsError):
            networks.add(_network(), "again")


class TestDelete:
    def test_the_network_is_gone(self, stored: NetworkWarehouse) -> None:
        # Act
        stored.delete(KEY)

        # Assert
        assert not stored.exists(KEY)
        assert stored.list(KEY.project) == []
        with pytest.raises(NetworkNotFoundError):
            stored.get_record(KEY)

    def test_a_version_named_before_the_delete_is_gone_too(self, stored: NetworkWarehouse) -> None:
        # Arrange
        version_id = stored.get_record(KEY).version.version_id

        # Act
        stored.delete(KEY)

        # Assert
        with pytest.raises(NetworkNotFoundError):
            stored.get_version(KEY, version_id=version_id)

    def test_an_unknown_network_is_refused(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name=KEY.project))

        # Act / Assert
        with pytest.raises(NetworkNotFoundError):
            networks.delete(KEY)

    def test_a_second_delete_is_refused(self, stored: NetworkWarehouse) -> None:
        # Arrange
        stored.delete(KEY)

        # Act / Assert
        with pytest.raises(NetworkNotFoundError):
            stored.delete(KEY)

    @pytest.mark.usefixtures("one_clock_tick")
    def test_a_delete_naming_a_displaced_version_is_refused_and_keeps_the_network(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        read = stored.get_record(KEY).version.version_id
        displacing = stored.update(KEY, _network(), "displacing").version_id

        # Act / Assert
        with pytest.raises(VersionConflictError):
            stored.delete(KEY, expected_version_id=read)
        assert stored.get_record(KEY).version.version_id == displacing

    def test_a_delete_naming_the_current_version_deletes_the_network(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        current = stored.get_record(KEY).version.version_id

        # Act
        stored.delete(KEY, expected_version_id=current)

        # Assert
        assert not stored.exists(KEY)

    def test_a_delete_naming_the_version_of_a_network_since_added_again_is_refused(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        stored.delete(KEY)
        read = stored.add(_network(), "imported", authoring_import_id="import-1").version_id
        stored.delete(KEY)
        replacement = stored.add(_network(), "added again").version_id

        # Act / Assert
        with pytest.raises(VersionConflictError):
            stored.delete(KEY, expected_version_id=read, expected_import_id="import-1")
        assert stored.get_record(KEY).version.version_id == replacement

    def test_a_delete_refused_for_its_import_says_another_write_replaced_the_network(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        stored.delete(KEY)
        read = stored.add(_network(), "imported", authoring_import_id="import-1").version_id
        stored.delete(KEY)
        stored.add(_network(), "added again", authoring_import_id="import-2")

        # Act / Assert
        with pytest.raises(VersionConflictError, match="replaced by another import"):
            stored.delete(KEY, expected_version_id=read, expected_import_id="import-1")

    def test_a_delete_naming_an_import_that_did_not_write_the_current_version_is_refused(
        self, stored: NetworkWarehouse
    ) -> None:
        # Act / Assert
        with pytest.raises(VersionConflictError):
            stored.delete(KEY, expected_import_id="import-1")
        assert stored.exists(KEY)

    def test_a_delete_naming_the_import_that_wrote_the_current_version_deletes_the_network(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        stored.delete(KEY)
        stored.add(_network(), "imported", authoring_import_id="import-1")

        # Act
        stored.delete(KEY, expected_import_id="import-1")

        # Assert
        assert not stored.exists(KEY)

    def test_a_run_s_version_on_the_import_s_version_refuses_the_import_s_delete(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        stored.delete(KEY)
        read = stored.add(_network(), "imported", authoring_import_id="import-1").version_id
        stored.update(
            KEY,
            SolveResult(RunAttempt(run_id=RUN, attempt_id=ATTEMPT)),
            "results",
            status=NetworkStatus.SUCCEEDED,
            parent_version_id=read,
        )

        # Act / Assert
        with pytest.raises(VersionConflictError):
            stored.delete(KEY, expected_version_id=read, expected_import_id="import-1")
        assert stored.exists(KEY)

    def test_the_other_networks_of_the_project_are_kept(self, stored: NetworkWarehouse) -> None:
        # Arrange
        other = NetworkKey(project=KEY.project, name="other")
        stored.add(
            NetworkModel(project_name=other.project, name=other.name, framework_name="pypsa"),
            "create network",
        )

        # Act
        stored.delete(KEY)

        # Assert
        assert stored.list(KEY.project) == [other]

    def test_the_name_starts_a_new_history(self, stored: NetworkWarehouse) -> None:
        # Arrange
        stored.update(KEY, _network(), "a second version")
        stored.delete(KEY)

        # Act
        info = stored.add(_network(), "create network")

        # Assert
        assert info.version_number == 1
        assert [version.version_id for version in stored.list_versions(KEY)] == [info.version_id]

    def test_a_recreated_network_gives_an_earlier_version_id_again_only_where_the_warehouse_says(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        earlier = stored.get_record(KEY).version.version_id
        stored.delete(KEY)

        # Act
        info = stored.add(_network(), "create network")

        # Assert
        assert (info.version_id != earlier) is stored.has_unique_version_ids

    def test_the_emptied_project_can_be_deleted(
        self, stored: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        # Arrange
        stored.delete(KEY)

        # Act
        projects.delete(KEY.project)

        # Assert
        assert not projects.exists(KEY.project)


class _Branched(NamedTuple):
    root: VersionId
    abandoned: VersionId
    current: VersionId


class TestDeleteVersion:
    """A backend keeping one version holds only the current one, so every refusal there
    is either the last version or a version it no longer holds."""

    @pytest.fixture()
    def branched(self, stored: NetworkWarehouse) -> _Branched:
        """A root with two children: one abandoned, and the current one."""
        root = stored.get_record(KEY).version.version_id
        abandoned = stored.update(KEY, _network(), "abandoned").version_id
        current = stored.update(KEY, _network(), "current", parent_version_id=root).version_id
        return _Branched(root, abandoned, current)

    def test_an_abandoned_version_is_deleted(
        self, stored: NetworkWarehouse, branched: _Branched, keeps_every_version: bool
    ) -> None:
        # Act
        if not keeps_every_version:
            with pytest.raises(VersionNotFoundError):
                stored.delete_version(KEY, branched.abandoned)
            return
        stored.delete_version(KEY, branched.abandoned)

        # Assert
        assert [version.version_id for version in stored.list_versions(KEY)] == [
            branched.root,
            branched.current,
        ]
        with pytest.raises(VersionNotFoundError):
            stored.get_record(KEY, version_id=branched.abandoned)
        assert stored.get_record(KEY).version.version_id == branched.current

    def test_the_only_version_is_refused_as_the_last(self, stored: NetworkWarehouse) -> None:
        # Arrange
        only = stored.get_record(KEY).version.version_id

        # Act / Assert
        with pytest.raises(LastVersionError):
            stored.delete_version(KEY, only)
        assert stored.get_record(KEY).version.version_id == only

    def test_the_current_version_is_refused(
        self, stored: NetworkWarehouse, branched: _Branched, keeps_every_version: bool
    ) -> None:
        # Act / Assert
        refusal = CurrentVersionCannotBeDeletedError if keeps_every_version else LastVersionError
        with pytest.raises(refusal):
            stored.delete_version(KEY, branched.current)
        assert stored.get_record(KEY).version.version_id == branched.current

    def test_a_version_others_derive_from_is_refused(
        self, stored: NetworkWarehouse, branched: _Branched, keeps_every_version: bool
    ) -> None:
        # Act / Assert
        refusal = VersionHasDerivedVersionsError if keeps_every_version else VersionNotFoundError
        with pytest.raises(refusal):
            stored.delete_version(KEY, branched.root)
        if keeps_every_version:
            assert stored.get_record(KEY, version_id=branched.root).version.version_id == (
                branched.root
            )

    @pytest.mark.parametrize("version_id", ["no-such-version", "nul\x00byte"])
    def test_an_unknown_version_is_refused(self, stored: NetworkWarehouse, version_id: str) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.delete_version(KEY, VersionId(version_id))

    def test_an_unknown_network_is_refused(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name=KEY.project))

        # Act / Assert
        with pytest.raises(NetworkNotFoundError):
            networks.delete_version(KEY, VersionId("no-such-version"))


class TestListVersionsFilters:
    @pytest.fixture()
    def solved_once(self, stored: NetworkWarehouse) -> NetworkWarehouse:
        """One person-saved version, then one a run authored off it."""
        first = stored.list_versions(KEY)[-1]
        solved = _network()
        solved.status = NetworkStatus.SUCCEEDED
        stored.update(
            solved.network_key,
            SolveResult(RunAttempt(run_id=RUN, attempt_id=ATTEMPT)),
            "results of run-1",
            status=solved.status,
            parent_version_id=first.version_id,
        )
        return stored

    @pytest.fixture()
    def solved_and_status_diverge(self, stored: NetworkWarehouse) -> NetworkWarehouse:
        """A run-authored version holding no results, and a hand-saved version holding
        someone else's results - so solved and status disagree in both directions and
        a filter confusing one for the other cannot pass by accident."""
        first = stored.list_versions(KEY)[-1]
        failed_by_a_run = _network()
        failed_by_a_run.status = NetworkStatus.FAILED
        stored.update(
            failed_by_a_run.network_key,
            SolveResult(RunAttempt(run_id=RUN, attempt_id=ATTEMPT)),
            "a failed attempt",
            status=failed_by_a_run.status,
            parent_version_id=first.version_id,
        )
        saved_copy_of_a_solve = _network()
        saved_copy_of_a_solve.status = NetworkStatus.SUCCEEDED
        stored.update(
            saved_copy_of_a_solve.network_key,
            saved_copy_of_a_solve,
            "saved a copy of solved results",
        )
        return stored

    def test_no_filter_answers_every_version(
        self, solved_once: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        found = solved_once.list_versions(KEY)
        assert len(found) == (2 if keeps_every_version else 1)

    def test_solved_selects_on_authorship_not_status(
        self, solved_and_status_diverge: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        authored = solved_and_status_diverge.list_versions(KEY, solved=True)
        by_hand = solved_and_status_diverge.list_versions(KEY, solved=False)
        if keeps_every_version:
            # solved=True answers on authorship alone: it keeps the FAILED version a
            # run wrote and excludes the SUCCEEDED version a person saved by hand.
            assert [(version.status, version.authoring_run_id) for version in authored] == [
                (NetworkStatus.FAILED, RUN)
            ]
            assert {version.status for version in by_hand} == {
                NetworkStatus.NOT_RUN,
                NetworkStatus.SUCCEEDED,
            }
            assert all(version.authoring_run_id is None for version in by_hand)
        else:
            # NON_VERSIONED stores no authoring run, so authorship narrows to nothing
            # and the one stored version - the last written, holding the hand-saved
            # success - reads as saved by a person.
            assert authored == []
            assert len(by_hand) == 1
            assert by_hand[0].status is NetworkStatus.SUCCEEDED

    def test_status_narrows_on_both_backends(self, solved_once: NetworkWarehouse) -> None:
        found = solved_once.list_versions(KEY, status=NetworkStatus.SUCCEEDED)
        assert [version.status for version in found] == [NetworkStatus.SUCCEEDED]

    def test_run_id_selects_the_version_that_run_wrote(
        self, solved_once: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        found = solved_once.list_versions(KEY, run_id=RUN)
        if keeps_every_version:
            every_version = solved_once.list_versions(KEY)
            assert len(found) == 1
            assert found[0].version_id == every_version[-1].version_id
        else:
            assert found == []

    def test_parent_version_id_selects_what_solving_that_input_produced(
        self, solved_once: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        versions = solved_once.list_versions(KEY)
        found = solved_once.list_versions(KEY, parent_version_id=versions[0].version_id)
        if keeps_every_version:
            assert len(found) == 1
            assert found[0].version_id == versions[-1].version_id
        else:
            assert found == []

    def test_filters_and_together(
        self, solved_once: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        found = solved_once.list_versions(KEY, solved=True, status=NetworkStatus.FAILED)
        assert found == []

    def test_an_unknown_network_still_raises(self, solved_once: NetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            solved_once.list_versions(NetworkKey(project="acme", name="nope"), solved=True)


class TestListVersionsDecodesNoPartition:
    def test_a_network_holding_a_long_series_still_lists(
        self, stored: NetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Refusing every DuckDB connection is what proves no partition is decoded."""
        stored.update(KEY, _with_a_long_series(_LONG_LENGTH), "solved")

        def _refuse(*args: object, **kwargs: object) -> None:
            raise AssertionError("listing versions must decode no partition")

        monkeypatch.setattr(_series_codec, "_open_connection", _refuse)
        found = stored.list_versions(KEY, status=NetworkStatus.SUCCEEDED)

        assert [version.status for version in found] == [NetworkStatus.SUCCEEDED]


class TestAVersionThatReportsAStatusAndHoldsNoResults:
    """A failed attempt authors a version, and a failed solve writes no handover. Its
    content is None: the parent with its outputs dropped, and nothing added."""

    def _with_status(
        self,
        stored: NetworkWarehouse,
        parent: VersionId,
        status: NetworkStatus = NetworkStatus.INFEASIBLE,
        *,
        attempt: str = ATTEMPT,
    ) -> VersionInfo:
        return stored.update(
            KEY,
            SolveResult(RunAttempt(run_id=RUN, attempt_id=attempt)),
            "results",
            status=status,
            parent_version_id=parent,
        )

    def test_the_version_reports_the_status_it_was_written_with(
        self, stored: NetworkWarehouse
    ) -> None:
        info = self._with_status(stored, stored.get_version(KEY).version.version_id)

        assert info.status is NetworkStatus.INFEASIBLE

    def test_the_stored_network_reports_it_too(self, stored: NetworkWarehouse) -> None:
        info = self._with_status(stored, stored.get_version(KEY).version.version_id)

        assert stored.get_version(KEY, version_id=info.version_id).network.status is (
            NetworkStatus.INFEASIBLE
        )

    @pytest.mark.usefixtures("needs_series")
    def test_it_reports_none_of_the_parents_metadata(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        """The parent is a version an earlier attempt succeeded at, so it reports an
        objective. This one failed and produced no numbers to report."""
        solved = build_solved_handover(status=NetworkStatus.SUCCEEDED, metadata={"objective": 1.5})
        succeeded = _published(stored, solved.handover, stored.get_version(KEY).version.version_id)

        failed = self._with_status(stored, succeeded.version_id, attempt="job-2")

        held = stored.get_version(KEY, version_id=failed.version_id).network.metadata
        assert _build_metadata_without_figures(held) == {}

    def test_a_replayed_publish_answers_the_version_the_first_call_wrote(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        if not keeps_every_version:
            pytest.skip("an adapter with no genealogy rewrites its one version")
        parent = stored.get_version(KEY).version.version_id

        first = self._with_status(stored, parent)
        again = self._with_status(stored, parent)

        assert again.version_id == first.version_id

    def test_an_authored_version_must_name_its_parent(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(ValueError, match="must name the parent_version_id"):
            self._with_status(stored, VersionId.LATEST)

    def test_an_unknown_network_is_refused(self, networks: NetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            networks.update(
                KEY,
                None,
                "results",
                status=NetworkStatus.FAILED,
                parent_version_id=VersionId("v1"),
            )


class TestACopyNamesItsSource:
    """A backend keeping genealogy records the source on the copy's first version; the
    one keeping none stores nothing, as it stores no parent."""

    def _copied(
        self, stored: NetworkWarehouse, projects: ProjectWarehouse, source: CopiedFrom
    ) -> VersionInfo:
        if not projects.exists("branch"):
            projects.create(ProjectModel(name="branch"))
        copy = NetworkModel(project_name="branch", name="copy", framework_name="pypsa")
        return stored.add(copy, "Copy of baseline v1", copied_from=source)

    def _source(self, stored: NetworkWarehouse, project: str = KEY.project) -> CopiedFrom:
        return CopiedFrom(
            project=project, network=KEY.name, version_id=stored.get_version(KEY).version.version_id
        )

    def test_the_first_version_names_the_version_it_was_copied_from(
        self, stored: NetworkWarehouse, projects: ProjectWarehouse, keeps_every_version: bool
    ) -> None:
        # Arrange
        source = self._source(stored)

        # Act
        info = self._copied(stored, projects, source)

        # Assert
        assert info.copied_from == (source if keeps_every_version else None)

    def test_every_read_of_the_first_version_names_its_source(
        self, stored: NetworkWarehouse, projects: ProjectWarehouse, keeps_every_version: bool
    ) -> None:
        # Arrange
        source = self._source(stored)
        info = self._copied(stored, projects, source)
        copy = NetworkKey(project="branch", name="copy")

        # Act
        read = (
            stored.get_version(copy).version,
            stored.get_version(copy, version_id=info.version_id).version,
            stored.get_record(copy).version,
            stored.list_versions(copy)[0],
        )

        # Assert
        expected = source if keeps_every_version else None
        assert [version.copied_from for version in read] == [expected] * 4

    @pytest.mark.parametrize("project", ["", "north & south", "été"])
    def test_a_source_project_reads_back_as_written(
        self,
        stored: NetworkWarehouse,
        projects: ProjectWarehouse,
        keeps_every_version: bool,
        project: str,
    ) -> None:
        # Arrange
        source = CopiedFrom(project=project, network="a:b c", version_id=VersionId("abc123"))

        # Act
        info = self._copied(stored, projects, source)

        # Assert
        read = stored.get_version(NetworkKey(project="branch", name="copy")).version
        expected = source if keeps_every_version else None
        assert (info.copied_from, read.copied_from) == (expected, expected)

    def test_a_later_version_of_the_copy_names_no_source(
        self, stored: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        # Arrange
        self._copied(stored, projects, self._source(stored))
        copy = NetworkKey(project="branch", name="copy")

        # Act
        later = stored.update(copy, stored.get_version(copy).network, "add wind")

        # Assert
        assert later.copied_from is None
        assert stored.list_versions(copy)[-1].copied_from is None

    def test_a_network_created_without_a_source_names_none(self, stored: NetworkWarehouse) -> None:
        assert stored.get_version(KEY).version.copied_from is None


class TestAnImportNamesItself:
    """Every backend keeps it: a replayed import reads it to find the network it saved."""

    IMPORTED = NetworkKey(project=KEY.project, name="imported")

    def _imported(self, stored: NetworkWarehouse) -> VersionInfo:
        network = NetworkModel(
            project_name=self.IMPORTED.project, name=self.IMPORTED.name, framework_name="pypsa"
        )
        return stored.add(network, "Import iberia.nc", authoring_import_id="import-1")

    def test_every_read_of_the_first_version_names_the_import(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        info = self._imported(stored)

        # Act
        read = (
            info,
            stored.get_version(self.IMPORTED).version,
            stored.get_version(self.IMPORTED, version_id=info.version_id).version,
            stored.get_record(self.IMPORTED).version,
            stored.list_versions(self.IMPORTED)[0],
        )

        # Assert
        assert [version.authoring_import_id for version in read] == ["import-1"] * 5

    def test_a_later_version_names_no_import(self, stored: NetworkWarehouse) -> None:
        # Arrange
        self._imported(stored)

        # Act
        later = stored.update(self.IMPORTED, stored.get_version(self.IMPORTED).network, "edit")

        # Assert
        assert later.authoring_import_id is None
        assert stored.list_versions(self.IMPORTED)[-1].authoring_import_id is None

    def test_a_network_created_without_an_import_names_none(self, stored: NetworkWarehouse) -> None:
        assert stored.get_version(KEY).version.authoring_import_id is None


def _saved_by_a_step(
    stored: NetworkWarehouse,
    parent: VersionId,
    *,
    step: AuthoringStep = STEP,
    network: NetworkModel | None = None,
) -> VersionInfo:
    return stored.update(
        KEY, StepSave(network or _network(), step), "workflow save", parent_version_id=parent
    )


def _edited_while_the_workflow_ran(stored: NetworkWarehouse) -> VersionInfo:
    edited = _network()
    edited.timesteps = ("a", "b")
    return stored.update(KEY, edited, "an edit while the workflow ran")


class TestAStepSave:
    """A workflow step saves a whole network under the rule of a run's save: the version is
    a child of the version the run pinned, it becomes the current version only while that
    version is still current, and it never raises a version conflict."""

    def test_the_version_holds_the_network_the_step_saved(self, stored: NetworkWarehouse) -> None:
        # Arrange
        parent = stored.get_version(KEY).version.version_id

        # Act
        _saved_by_a_step(stored, parent, network=_with_components(("Generator", "gas")))

        # Assert
        held = stored.get_version(KEY).network.list_components("Generator")
        assert [component.name for component in held] == ["gas"]

    def test_every_read_of_the_version_names_the_step_that_wrote_it(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        # Arrange
        parent = stored.get_version(KEY).version.version_id

        # Act
        written = _saved_by_a_step(stored, parent)

        # Assert
        read = (
            written,
            stored.get_version(KEY).version,
            stored.get_version(KEY, version_id=written.version_id).version,
            stored.get_record(KEY).version,
            stored.list_versions(KEY)[-1],
        )
        expected = STEP if keeps_every_version else None
        assert [version.authoring_step for version in read] == [expected] * 5

    def test_a_save_nobody_overtook_becomes_the_current_version(
        self, stored: NetworkWarehouse
    ) -> None:
        parent = stored.get_version(KEY).version.version_id

        written = _saved_by_a_step(stored, parent)

        assert stored.get_record(KEY).version.version_id == written.version_id

    def test_a_save_after_another_save_keeps_both_versions(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        # Arrange
        pinned = stored.get_version(KEY).version.version_id
        theirs = _edited_while_the_workflow_ran(stored)

        # Act
        written = _saved_by_a_step(stored, pinned)

        # Assert
        current = stored.get_record(KEY).version
        if keeps_every_version:
            listed = [version.version_id for version in stored.list_versions(KEY)]
            assert current.version_id == theirs.version_id
            assert {theirs.version_id, written.version_id} <= set(listed)
            assert written.parent_version_id == pinned
        else:
            # One version and no genealogy: the save overwrites, as a run's save does.
            assert current.version_id == written.version_id
            assert stored.get_version(KEY).network.timesteps == ()

    def test_a_replayed_save_answers_the_version_the_first_call_wrote(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        # Arrange
        pinned = stored.get_version(KEY).version.version_id
        written = _saved_by_a_step(stored, pinned)
        theirs = _edited_while_the_workflow_ran(stored)
        count = len(stored.list_versions(KEY))

        # Act
        replayed = _saved_by_a_step(stored, pinned)

        # Assert
        if keeps_every_version:
            assert replayed.version_id == written.version_id
            assert len(stored.list_versions(KEY)) == count
            assert stored.get_record(KEY).version.version_id == theirs.version_id
        else:
            # Nothing records which step wrote the one version, so a replay rewrites it.
            assert stored.get_record(KEY).version.version_id == replayed.version_id

    @pytest.mark.parametrize(
        "other",
        [
            AuthoringStep(workflow_run_id="workflow-run-1", step_key="save-again"),
            AuthoringStep(workflow_run_id="workflow-run-2", step_key="save"),
        ],
        ids=["another-step-of-the-run", "the-same-step-of-another-run"],
    )
    def test_another_step_writes_its_own_version(
        self, stored: NetworkWarehouse, keeps_every_version: bool, other: AuthoringStep
    ) -> None:
        # Arrange
        pinned = stored.get_version(KEY).version.version_id
        first = _saved_by_a_step(stored, pinned)

        # Act
        second = _saved_by_a_step(stored, pinned, step=other)

        # Assert
        assert second.version_id != first.version_id
        if keeps_every_version:
            assert second.authoring_step == other

    def test_two_steps_whose_ids_join_to_one_text_write_two_versions(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        # Arrange
        pinned = stored.get_version(KEY).version.version_id
        first = _saved_by_a_step(
            stored, pinned, step=AuthoringStep(workflow_run_id="w/x", step_key="save")
        )

        # Act
        second = _saved_by_a_step(
            stored, pinned, step=AuthoringStep(workflow_run_id="w", step_key="x/save")
        )

        # Assert
        assert second.version_id != first.version_id
        if keeps_every_version:
            assert second.authoring_step == AuthoringStep(workflow_run_id="w", step_key="x/save")

    def test_one_step_writes_a_version_of_each_network_it_saves(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        second = NetworkKey(project=KEY.project, name="second")
        network = NetworkModel(
            project_name=second.project, name=second.name, framework_name="pypsa"
        )
        stored.add(network, "create network")
        _saved_by_a_step(stored, stored.get_version(KEY).version.version_id)
        network.add_or_replace(ComponentModel(name="gas", component_type="Generator"))

        # Act
        written = stored.update(
            second,
            StepSave(network, STEP),
            "workflow save",
            parent_version_id=stored.get_version(second).version.version_id,
        )

        # Assert
        held = stored.get_version(second).network.list_components("Generator")
        assert [component.name for component in held] == ["gas"]
        assert stored.get_record(second).version.version_id == written.version_id


class TestAStepNamesTheNetworkItCreated:
    """Every backend keeps it on the first version: a replayed save reads it to find the
    network it created."""

    CREATED = NetworkKey(project=KEY.project, name="raised")

    def _created(self, stored: NetworkWarehouse) -> VersionInfo:
        network = NetworkModel(
            project_name=self.CREATED.project, name=self.CREATED.name, framework_name="pypsa"
        )
        return stored.add(network, "workflow save", authoring_step=STEP)

    def test_every_read_of_the_first_version_names_the_step(self, stored: NetworkWarehouse) -> None:
        # Arrange
        info = self._created(stored)

        # Act
        read = (
            info,
            stored.get_version(self.CREATED).version,
            stored.get_version(self.CREATED, version_id=info.version_id).version,
            stored.get_record(self.CREATED).version,
            stored.list_versions(self.CREATED)[0],
        )

        # Assert
        assert [version.authoring_step for version in read] == [STEP] * 5

    def test_a_later_version_names_no_step(self, stored: NetworkWarehouse) -> None:
        # Arrange
        self._created(stored)

        # Act
        later = stored.update(self.CREATED, stored.get_version(self.CREATED).network, "edit")

        # Assert
        assert later.authoring_step is None
        assert stored.list_versions(self.CREATED)[-1].authoring_step is None

    def test_a_later_save_by_the_same_step_stores_its_edit(self, stored: NetworkWarehouse) -> None:
        # Arrange
        first = self._created(stored)
        edited = stored.get_version(self.CREATED).network
        edited.timesteps = ("a", "b")

        # Act
        stored.update(
            self.CREATED,
            StepSave(edited, STEP),
            "workflow save",
            parent_version_id=first.version_id,
        )

        # Assert
        assert stored.get_version(self.CREATED).network.timesteps == ("a", "b")

    def test_a_network_a_person_created_names_no_step(self, stored: NetworkWarehouse) -> None:
        assert stored.get_version(KEY).version.authoring_step is None


class _Tools(NamedTuple):
    networks: NetworkWarehouse
    projects: ProjectWarehouse
    record_run: Callable[[str], None]
    build_solved_handover: Callable[..., Any]
    renames_networks: bool


def _add_network(tools: _Tools, project: str, name: str) -> NetworkKey:
    if not tools.projects.exists(project):
        tools.projects.create(ProjectModel(name=project))
    network = NetworkModel(project_name=project, name=name, framework_name="pypsa")
    tools.networks.add(network, "create network")
    return NetworkKey(project, name)


def _change_nothing(tools: _Tools) -> None:
    return None


def _solve_a_network(tools: _Tools) -> None:
    tools.record_run(RUN)
    key = NetworkKey("acme", "early")
    parent = tools.networks.get_version(key).version.version_id
    solved = tools.build_solved_handover(prefix="handover/job-1/output")
    result = SolveResult(RunAttempt(run_id=RUN, attempt_id=ATTEMPT), solved.handover)
    tools.networks.update(key, result, "results", parent_version_id=parent)


def _rename_a_network(tools: _Tools) -> None:
    if tools.renames_networks:
        tools.networks.rename(NetworkKey("acme", "early"), "renamed")


def _copy_a_network(tools: _Tools) -> None:
    if not tools.projects.exists("zeta"):
        tools.projects.create(ProjectModel(name="zeta"))
    network = NetworkModel(project_name="zeta", name="copy", framework_name="pypsa")
    source = tools.networks.get_record(NetworkKey("acme", "early")).version.version_id
    copied_from = CopiedFrom(project="acme", network="early", version_id=source)
    tools.networks.add(network, "copy", copied_from=copied_from)


def _restore_a_version(tools: _Tools) -> None:
    key = NetworkKey("acme", "early")
    first = tools.networks.get_record(key).version.version_id
    tools.networks.update(key, _network(), "add wind")
    tools.networks.update(key, _network(), "restore", restored_from=first)


def _delete_a_network(tools: _Tools) -> None:
    tools.networks.delete(NetworkKey("acme", "early"))


_CHANGES = [
    pytest.param(_change_nothing, id="unchanged"),
    pytest.param(_solve_a_network, id="after-a-solve"),
    pytest.param(_rename_a_network, id="after-a-rename"),
    pytest.param(_copy_a_network, id="after-a-copy"),
    pytest.param(_restore_a_version, id="after-a-restore"),
    pytest.param(_delete_a_network, id="after-a-delete"),
]


@pytest.fixture()
def tools(
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    record_run: Callable[[str], None],
    build_solved_handover: Callable[..., Any],
    renames_networks: bool,
) -> _Tools:
    return _Tools(networks, projects, record_run, build_solved_handover, renames_networks)


def _add_the_listed_networks(tools: _Tools) -> None:
    for project, name in [("zeta", "central"), ("acme", "later"), ("acme", "early")]:
        _add_network(tools, project, name)


def _read_every_summary(networks: NetworkWarehouse) -> list[NetworkSummary]:
    page = networks.list_summaries(limit=100)
    assert page.total == len(page.items)
    return list(page.items)


def _build_project_sort(key: NetworkKey) -> tuple[str, str]:
    project = key.project or "_unassigned"
    return (project.lower(), project)


def _list_keys_in_project_order(networks: NetworkWarehouse) -> list[NetworkKey]:
    return sorted(networks.list(), key=lambda key: (*_build_project_sort(key), key.name))


def _list_keys_in_name_order(networks: NetworkWarehouse) -> list[NetworkKey]:
    return sorted(
        networks.list(),
        key=lambda key: (key.name.lower(), *_build_project_sort(key), key.name),
    )


@pytest.mark.parametrize("change", _CHANGES)
def test_list_summaries_sorts_by_project_then_name(
    tools: _Tools, change: Callable[[_Tools], None]
) -> None:
    # Arrange
    _add_the_listed_networks(tools)
    change(tools)

    # Act
    page = tools.networks.list_summaries(NetworkOrder.PROJECT, limit=100)

    # Assert
    assert [summary.key for summary in page.items] == _list_keys_in_project_order(tools.networks)


def test_list_summaries_sorts_by_project_then_name_unchanged(tools: _Tools) -> None:
    # Arrange
    _add_the_listed_networks(tools)

    # Act
    page = tools.networks.list_summaries(NetworkOrder.PROJECT, limit=100)

    # Assert
    assert [summary.key for summary in page.items] == [
        NetworkKey("acme", "early"),
        NetworkKey("acme", "later"),
        NetworkKey("zeta", "central"),
    ]


def test_list_summaries_keeps_one_projects_networks_and_counts_only_those(
    tools: _Tools,
) -> None:
    # Arrange
    _add_the_listed_networks(tools)

    # Act
    page = tools.networks.list_summaries(project="acme", limit=100)

    # Assert
    assert [summary.key for summary in page.items] == [
        NetworkKey("acme", "early"),
        NetworkKey("acme", "later"),
    ]
    assert page.total == 2


def test_list_summaries_names_the_unassigned_project_by_the_empty_name(tools: _Tools) -> None:
    # Arrange
    for project, name in [("acme", "early"), ("", "loose")]:
        _add_network(tools, project, name)

    # Act
    page = tools.networks.list_summaries(project="", limit=100)

    # Assert
    assert [summary.key for summary in page.items] == [NetworkKey("", "loose")]


def test_list_summaries_of_a_project_with_no_networks_is_empty(tools: _Tools) -> None:
    # Arrange
    _add_the_listed_networks(tools)

    # Act
    page = tools.networks.list_summaries(project="nothing", limit=100)

    # Assert
    assert page.items == ()
    assert page.total == 0


@pytest.mark.parametrize("change", _CHANGES)
def test_list_summaries_sorts_the_unassigned_project_as_its_token(
    tools: _Tools, change: Callable[[_Tools], None]
) -> None:
    # Arrange
    for project, name in [("Beta", "solo"), ("", "loose"), ("acme", "early")]:
        _add_network(tools, project, name)
    change(tools)

    # Act
    page = tools.networks.list_summaries(NetworkOrder.PROJECT, limit=100)

    # Assert
    assert [summary.key for summary in page.items] == _list_keys_in_project_order(tools.networks)


def test_list_summaries_sorts_the_unassigned_project_as_its_token_unchanged(
    tools: _Tools,
) -> None:
    # Arrange
    for project, name in [("Beta", "solo"), ("", "loose"), ("acme", "early")]:
        _add_network(tools, project, name)

    # Act
    page = tools.networks.list_summaries(NetworkOrder.PROJECT, limit=100)

    # Assert
    assert [summary.key for summary in page.items] == [
        NetworkKey("", "loose"),
        NetworkKey("acme", "early"),
        NetworkKey("Beta", "solo"),
    ]


@pytest.mark.parametrize("order", [NetworkOrder.PROJECT, NetworkOrder.PROJECT_DESCENDING])
def test_list_summaries_breaks_a_tie_in_any_case_by_the_exact_project(
    tools: _Tools, order: NetworkOrder
) -> None:
    # Arrange
    for project in ["acme", "Acme"]:
        _add_network(tools, project, "same")

    # Act
    page = tools.networks.list_summaries(order, limit=100)

    # Assert
    assert [summary.key for summary in page.items] == [
        NetworkKey("Acme", "same"),
        NetworkKey("acme", "same"),
    ]


@pytest.mark.parametrize("change", _CHANGES)
def test_list_summaries_lists_the_newest_update_first(
    tools: _Tools, change: Callable[[_Tools], None]
) -> None:
    # Arrange
    _add_the_listed_networks(tools)
    change(tools)
    time.sleep(1.1)  # git dates a commit to the whole second
    newest = _add_network(tools, "zeta", "newest")

    # Act
    page = tools.networks.list_summaries(NetworkOrder.LAST_UPDATED_FIRST, limit=100)

    # Assert
    assert page.items[0].key == newest
    updated = [summary.updated_at for summary in page.items]
    assert updated == sorted(updated, reverse=True)


@pytest.mark.parametrize("order", [NetworkOrder.LAST_UPDATED_FIRST, NetworkOrder.LAST_UPDATED_LAST])
@pytest.mark.parametrize("change", _CHANGES)
def test_list_summaries_breaks_a_tie_by_project_then_name(
    tools: _Tools,
    change: Callable[[_Tools], None],
    order: NetworkOrder,
    records_a_rename_version: bool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    if not records_a_rename_version:
        pytest.skip("only git dates every save to the same second")
    monkeypatch.setenv("GIT_AUTHOR_DATE", "1767225600 +0000")
    monkeypatch.setenv("GIT_COMMITTER_DATE", "1767225600 +0000")
    _add_the_listed_networks(tools)
    change(tools)

    # Act
    page = tools.networks.list_summaries(order, limit=100)

    # Assert
    assert len({summary.updated_at for summary in page.items}) == 1
    assert [summary.key for summary in page.items] == _list_keys_in_project_order(tools.networks)


@pytest.mark.parametrize("change", _CHANGES)
def test_list_summaries_pages_and_counts_every_network(
    tools: _Tools, change: Callable[[_Tools], None]
) -> None:
    # Arrange
    _add_the_listed_networks(tools)
    change(tools)
    every = _read_every_summary(tools.networks)

    # Act
    page = tools.networks.list_summaries(NetworkOrder.NAME, limit=1, offset=1)

    # Assert
    assert page == NetworkSummaryPage(items=(every[1],), total=len(every))


@pytest.mark.parametrize("change", _CHANGES)
def test_list_summaries_sorts_by_name_in_any_case_then_project(
    tools: _Tools, change: Callable[[_Tools], None]
) -> None:
    # Arrange
    for project, name in [
        ("zeta", "Alpha"),
        ("acme", "beta"),
        ("acme", "early"),
        ("Beta", "alpha"),
    ]:
        _add_network(tools, project, name)
    change(tools)

    # Act
    page = tools.networks.list_summaries(limit=100)

    # Assert
    assert [summary.key for summary in page.items] == _list_keys_in_name_order(tools.networks)


_ORDERED_NETWORKS = [("zeta", "Alpha"), ("acme", "beta"), ("acme", "Gamma"), ("acme", "alpha")]


@pytest.mark.parametrize(
    ("order", "expected"),
    [
        pytest.param(
            NetworkOrder.NAME,
            [("acme", "alpha"), ("zeta", "Alpha"), ("acme", "beta"), ("acme", "Gamma")],
            id="name",
        ),
        pytest.param(
            NetworkOrder.NAME_DESCENDING,
            [("acme", "Gamma"), ("acme", "beta"), ("acme", "alpha"), ("zeta", "Alpha")],
            id="-name",
        ),
        pytest.param(
            NetworkOrder.PROJECT,
            [("acme", "Gamma"), ("acme", "alpha"), ("acme", "beta"), ("zeta", "Alpha")],
            id="project",
        ),
        pytest.param(
            NetworkOrder.PROJECT_DESCENDING,
            [("zeta", "Alpha"), ("acme", "Gamma"), ("acme", "alpha"), ("acme", "beta")],
            id="-project",
        ),
    ],
)
def test_list_summaries_orders_by_name_or_project_either_way(
    tools: _Tools, order: NetworkOrder, expected: list[tuple[str, str]]
) -> None:
    # Arrange
    for project, name in _ORDERED_NETWORKS:
        _add_network(tools, project, name)

    # Act
    page = tools.networks.list_summaries(order, limit=100)

    # Assert
    assert [summary.key for summary in page.items] == [NetworkKey(*key) for key in expected]


def test_list_summaries_orders_by_update_either_way(tools: _Tools) -> None:
    # Arrange
    created: list[NetworkKey] = []
    for project, name in [("zeta", "first"), ("acme", "second"), ("acme", "third")]:
        if created:
            time.sleep(1.1)  # git dates a commit to the whole second
        created.append(_add_network(tools, project, name))

    # Act
    oldest_first = tools.networks.list_summaries(NetworkOrder.LAST_UPDATED_LAST, limit=100)
    newest_first = tools.networks.list_summaries(NetworkOrder.LAST_UPDATED_FIRST, limit=100)

    # Assert
    assert [summary.key for summary in oldest_first.items] == created
    assert [summary.key for summary in newest_first.items] == created[::-1]


def _add_the_searched_networks(tools: _Tools) -> None:
    for project, name in [
        ("acme", "Offshore wind"),
        ("zeta", "wind 2030"),
        ("wind-farms", "Baseline"),
    ]:
        _add_network(tools, project, name)


@pytest.mark.parametrize("change", _CHANGES)
def test_list_summaries_finds_part_of_a_name_in_any_case(
    tools: _Tools, change: Callable[[_Tools], None]
) -> None:
    # Arrange
    _add_the_listed_networks(tools)
    _add_the_searched_networks(tools)
    change(tools)

    # Act
    page = tools.networks.list_summaries(search="WIND", limit=100)

    # Assert
    assert [summary.key for summary in page.items] == [
        NetworkKey("acme", "Offshore wind"),
        NetworkKey("zeta", "wind 2030"),
    ]
    assert page.total == 2


def test_list_summaries_reads_every_search_character_literally(tools: _Tools) -> None:
    # Arrange
    for name in ["a_b", "aXb", "a%b"]:
        _add_network(tools, "acme", name)

    # Act
    underscore = tools.networks.list_summaries(search="_b", limit=100)
    percent = tools.networks.list_summaries(search="%b", limit=100)

    # Assert
    assert [summary.key.name for summary in underscore.items] == ["a_b"]
    assert [summary.key.name for summary in percent.items] == ["a%b"]


@pytest.mark.parametrize(
    ("name", "search"), [("ΟΣΑ", "ΟΣ"), ("Straße", "STRASSE"), ("Plant-\u1c89", "Plant-\u1c89")]
)
def test_list_summaries_casefolds_names_before_matching(
    tools: _Tools,
    name: str,
    search: str,
) -> None:
    # Arrange
    _add_network(tools, "acme", name)

    # Act
    page = tools.networks.list_summaries(search=search, limit=100)

    # Assert
    assert [summary.key.name for summary in page.items] == [name]
    assert page.total == 1


def test_list_summaries_pages_through_the_matches(tools: _Tools) -> None:
    # Arrange
    for name in ["a1", "a2", "b3", "a4", "a5"]:
        _add_network(tools, "acme", name)

    # Act
    page = tools.networks.list_summaries(search="a", limit=2, offset=2)

    # Assert
    assert [summary.key.name for summary in page.items] == ["a4", "a5"]
    assert page.total == 4


@pytest.mark.parametrize("change", _CHANGES)
def test_list_summaries_answers_the_summary_fields(
    tools: _Tools, change: Callable[[_Tools], None]
) -> None:
    # Arrange
    _add_the_listed_networks(tools)
    change(tools)

    # Act
    summaries = _read_every_summary(tools.networks)

    # Assert
    records = [tools.networks.get_record(summary.key) for summary in summaries]
    assert summaries == [
        NetworkSummary(
            key=record.key,
            framework_name=record.framework_name,
            created_at=record.created_at,
            updated_at=record.version.created_at,
            version_id=record.version.version_id,
            status=record.version.status,
            component_counts=record.component_counts,
            snapshot_count=len(record.timesteps),
        )
        for record in records
    ]


def test_list_summaries_of_an_empty_warehouse(networks: NetworkWarehouse) -> None:
    assert networks.list_summaries(limit=50) == NetworkSummaryPage(items=(), total=0)


def test_list_summaries_leaves_out_an_unreadable_network(
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    corrupt_a_network: Callable[[NetworkKey], None],
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    tools = _Tools(networks, projects, lambda run_id: None, lambda **_: None, False)
    _add_network(tools, "acme", "baseline")
    _add_network(tools, "acme", "central")
    corrupt_a_network(NetworkKey("acme", "baseline"))

    # Act
    with caplog.at_level(logging.WARNING):
        page = networks.list_summaries(limit=100)

    # Assert
    assert [summary.key for summary in page.items] == [NetworkKey("acme", "central")]
    assert page.total == 1
    assert any(
        record.levelno == logging.WARNING and "left network" in record.getMessage()
        for record in caplog.records
    )


MALFORMED_BASELINE_DOCUMENTS = [
    pytest.param(None, id="null-network"),
    pytest.param(
        {"project_name": "acme", "name": "baseline", "framework_name": "pypsa", "components": [1]},
        id="number-component",
    ),
    pytest.param(
        {
            "project_name": "acme",
            "name": "baseline",
            "framework_name": "pypsa",
            "components": ["x"],
        },
        id="string-component",
    ),
]


@pytest.mark.parametrize("document", MALFORMED_BASELINE_DOCUMENTS)
def test_list_summaries_leaves_out_a_malformed_network(
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    overwrite_a_network_document: Callable[[NetworkKey, Any], None],
    document: Any,
) -> None:
    # Arrange
    tools = _Tools(networks, projects, lambda run_id: None, lambda **_: None, False)
    _add_network(tools, "acme", "baseline")
    _add_network(tools, "acme", "central")
    overwrite_a_network_document(NetworkKey("acme", "baseline"), document)

    # Act
    page = networks.list_summaries(limit=100)

    # Assert
    assert [summary.key for summary in page.items] == [NetworkKey("acme", "central")]
