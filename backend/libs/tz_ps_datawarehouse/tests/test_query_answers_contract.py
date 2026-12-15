"""What every NetworkWarehouse does with the answers to value queries stored on a version:
an answer belongs to one version of one network, and its text comes back as it went in."""

from __future__ import annotations

from dataclasses import dataclass

import pytest
from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectWarehouse,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.warehouse import MAX_STORED_ANSWERS_FOR_A_VERSION
from tz_ps_models import (
    MAXIMUM_PANELS,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    ProjectModel,
    VersionId,
)
from tz_ps_models.grouped_values import (
    Aggregate,
    GroupedSeries,
    GroupedValues,
    GroupKey,
    ValueQuery,
)
from tz_ps_models.query_answers import hash_value_query, serialize_grouped_values_for_storage

KEY = NetworkKey(project="acme", name="baseline")
SIBLING_KEY = NetworkKey(project="acme", name="sibling")
OTHER_PROJECT_KEY = NetworkKey(project="other", name="baseline")
UNKNOWN_KEY = NetworkKey(project="acme", name="nonesuch")
UNKNOWN_VERSION = VersionId("0" * 40)

SUPPLY = ValueQuery(expression="supply", group_by=("carrier",))
DEMAND = ValueQuery(expression="demand", group_by=("carrier",))
SUPPLY_DIGEST = hash_value_query(SUPPLY)
DEMAND_DIGEST = hash_value_query(DEMAND)

TEXTS_THAT_MUST_COME_BACK_AS_WRITTEN = [
    '{ "z": 1,  "a": "café → ü" , "format" : 1 }',
    "not json at all ü",
]


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def _add_network(networks: NetworkWarehouse, projects: ProjectWarehouse, key: NetworkKey) -> None:
    if key.project not in {each.project.name for each in projects.list()}:
        projects.create(ProjectModel(name=key.project))
    network = NetworkModel(project_name=key.project, name=key.name, framework_name="pypsa")
    network.timesteps = ("t0", "t1")
    networks.add(network, "create network")


@pytest.fixture()
def stored(networks: NetworkWarehouse, projects: ProjectWarehouse) -> NetworkWarehouse:
    _add_network(networks, projects, KEY)
    return networks


def _answer_to(query: ValueQuery, total: float, version_id: VersionId) -> str:
    grouped = GroupedValues(
        version_id=version_id,
        results_run_id=None,
        expression=query.expression,
        unit="MW",
        varies_over_time=False,
        component_types=("Generator",),
        aggregate=Aggregate.SUM,
        time=None,
        keys=(GroupKey(by="carrier", values=("gas",), total=1, has_other=False),),
        series=(GroupedSeries(groups=(0,), values=(total,)),),
    )
    return serialize_grouped_values_for_storage(grouped)


def _current(warehouse: NetworkWarehouse, key: NetworkKey = KEY) -> VersionId:
    return warehouse.get_record(key).version.version_id


@dataclass(frozen=True)
class Written:
    version_id: VersionId
    text: str


@pytest.fixture()
def written(stored: NetworkWarehouse) -> Written:
    """The supply answer, written to the current version of the network."""
    version_id = _current(stored)
    text = _answer_to(SUPPLY, 900.0, version_id)
    stored.write_query_answers(KEY, {SUPPLY_DIGEST: text}, version_id=version_id)
    return Written(version_id, text)


def _find_written(stored: NetworkWarehouse, written: Written) -> str | None:
    return stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=written.version_id)


class TestTheAnswersOneVersionKeeps:
    """A version holds its answers together, so every read of one parses them all. A user
    who zooms a chart asks a query of its own each time, so the number kept is bounded."""

    def test_the_cap_holds_an_answer_for_every_panel_one_view_may_hold(self) -> None:
        """The job answers the panels of a network's first view. Under a lower cap those
        panels drop each other's answers, so the job answers that view at every firing and
        the view never settles."""
        assert MAX_STORED_ANSWERS_FOR_A_VERSION >= MAXIMUM_PANELS

    def test_the_write_over_the_cap_drops_the_least_recently_written_answer(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        version_id = _current(stored)
        digests = _build_digests(MAX_STORED_ANSWERS_FOR_A_VERSION + 1)

        # Act
        _write_one_answer_each(stored, digests, version_id)

        # Assert
        assert _list_held_digests(stored, digests, version_id) == digests[1:]

    def test_an_answer_written_again_is_the_newest_of_them(self, stored: NetworkWarehouse) -> None:
        # Arrange
        version_id = _current(stored)
        digests = _build_digests(MAX_STORED_ANSWERS_FOR_A_VERSION + 1)
        _write_one_answer_each(stored, digests[:-1], version_id)

        # Act
        _write_one_answer_each(stored, [digests[0], digests[-1]], version_id)

        # Assert
        assert _list_held_digests(stored, digests, version_id) == [digests[0], *digests[2:]]


def _build_digests(count: int) -> list[str]:
    return [f"{index:064x}" for index in range(count)]


def _write_one_answer_each(
    stored: NetworkWarehouse, digests: list[str], version_id: VersionId
) -> None:
    for digest in digests:
        text = _answer_to(SUPPLY, float(int(digest, 16)), version_id)
        stored.write_query_answers(KEY, {digest: text}, version_id=version_id)


def _list_held_digests(
    stored: NetworkWarehouse, digests: list[str], version_id: VersionId
) -> list[str]:
    return [
        digest
        for digest in digests
        if stored.find_query_answer(KEY, digest, version_id=version_id) is not None
    ]


class TestAnAnswerStoredOnAVersion:
    def test_it_is_found_as_it_was_written(self, stored: NetworkWarehouse) -> None:
        # Arrange
        version_id = _current(stored)
        text = _answer_to(SUPPLY, 900.0, version_id)

        # Act
        stored.write_query_answers(KEY, {SUPPLY_DIGEST: text}, version_id=version_id)

        # Assert
        assert stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=version_id) == text

    def test_a_digest_the_version_holds_no_answer_under_finds_nothing(
        self, stored: NetworkWarehouse, written: Written
    ) -> None:
        found = stored.find_query_answer(KEY, DEMAND_DIGEST, version_id=written.version_id)

        assert found is None
        assert _find_written(stored, written) == written.text

    def test_a_version_with_no_answer_written_finds_nothing(self, stored: NetworkWarehouse) -> None:
        found = stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=_current(stored))

        assert found is None

    def test_a_second_write_keeps_the_answers_of_the_first(
        self, stored: NetworkWarehouse, written: Written
    ) -> None:
        # Arrange
        demand = _answer_to(DEMAND, 800.0, written.version_id)

        # Act
        stored.write_query_answers(KEY, {DEMAND_DIGEST: demand}, version_id=written.version_id)

        # Assert
        found_supply = stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=written.version_id)
        found_demand = stored.find_query_answer(KEY, DEMAND_DIGEST, version_id=written.version_id)
        assert (found_supply, found_demand) == (written.text, demand)

    def test_one_write_stores_every_answer_it_is_given(self, stored: NetworkWarehouse) -> None:
        version_id = _current(stored)
        supply = _answer_to(SUPPLY, 900.0, version_id)
        demand = _answer_to(DEMAND, 800.0, version_id)

        stored.write_query_answers(
            KEY, {SUPPLY_DIGEST: supply, DEMAND_DIGEST: demand}, version_id=version_id
        )

        found_supply = stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=version_id)
        found_demand = stored.find_query_answer(KEY, DEMAND_DIGEST, version_id=version_id)
        assert (found_supply, found_demand) == (supply, demand)

    def test_a_write_under_a_digest_the_version_holds_replaces_the_old_text(
        self, stored: NetworkWarehouse, written: Written
    ) -> None:
        # Arrange
        newer = _answer_to(SUPPLY, 1.0, written.version_id)

        # Act
        stored.write_query_answers(KEY, {SUPPLY_DIGEST: newer}, version_id=written.version_id)

        # Assert
        found = stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=written.version_id)
        assert found == newer

    def test_a_write_keeps_the_id_of_the_version(
        self, stored: NetworkWarehouse, written: Written
    ) -> None:
        # Arrange
        assert _find_written(stored, written) == written.text
        before = stored.get_record(KEY).version

        # Act
        stored.write_query_answers(
            KEY,
            {DEMAND_DIGEST: _answer_to(DEMAND, 1.0, before.version_id)},
            version_id=before.version_id,
        )

        # Assert
        after = stored.get_record(KEY).version
        assert (after.version_id, after.version_number) == (
            before.version_id,
            before.version_number,
        )
        assert stored.find_query_answer(KEY, DEMAND_DIGEST, version_id=before.version_id)

    def test_it_does_not_read_as_part_of_the_document_of_the_version(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        version_id = _current(stored)
        document_before = stored.get_version(KEY, version_id=version_id).network.model_dump()
        record_before = stored.get_record(KEY).version
        listing_before = stored.list_versions(KEY)

        # Act
        stored.write_query_answers(
            KEY, {SUPPLY_DIGEST: _answer_to(SUPPLY, 900.0, version_id)}, version_id=version_id
        )

        # Assert
        assert stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=version_id) is not None
        document_after = stored.get_version(KEY, version_id=version_id).network.model_dump()
        assert document_after == document_before
        assert stored.get_record(KEY).version == record_before
        assert stored.list_versions(KEY) == listing_before

    def test_a_find_creates_and_changes_no_record(
        self, stored: NetworkWarehouse, written: Written
    ) -> None:
        # Arrange
        assert _find_written(stored, written) == written.text
        record_before = stored.get_record(KEY).version
        listing_before = stored.list_versions(KEY)

        # Act
        stored.find_query_answer(KEY, DEMAND_DIGEST, version_id=written.version_id)
        stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=written.version_id)

        # Assert
        assert stored.get_record(KEY).version == record_before
        assert stored.list_versions(KEY) == listing_before
        found = stored.find_query_answer(KEY, DEMAND_DIGEST, version_id=written.version_id)
        assert found is None

    @pytest.mark.parametrize("text", TEXTS_THAT_MUST_COME_BACK_AS_WRITTEN)
    def test_the_text_comes_back_exactly_as_written(
        self, stored: NetworkWarehouse, text: str
    ) -> None:
        version_id = _current(stored)

        stored.write_query_answers(KEY, {SUPPLY_DIGEST: text}, version_id=version_id)

        assert stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=version_id) == text


class TestAnAnswerBelongsToOneNetwork:
    def test_a_network_of_the_same_project_does_not_find_it(
        self, stored: NetworkWarehouse, projects: ProjectWarehouse, written: Written
    ) -> None:
        _add_network(stored, projects, SIBLING_KEY)

        assert _find_written(stored, written) == written.text
        found = stored.find_query_answer(
            SIBLING_KEY, SUPPLY_DIGEST, version_id=_current(stored, SIBLING_KEY)
        )

        assert found is None

    def test_a_network_of_the_same_name_in_another_project_does_not_find_it(
        self, stored: NetworkWarehouse, projects: ProjectWarehouse, written: Written
    ) -> None:
        _add_network(stored, projects, OTHER_PROJECT_KEY)

        assert _find_written(stored, written) == written.text
        found = stored.find_query_answer(
            OTHER_PROJECT_KEY, SUPPLY_DIGEST, version_id=_current(stored, OTHER_PROJECT_KEY)
        )

        assert found is None

    def test_a_write_to_another_network_leaves_the_answer_as_it_was(
        self, stored: NetworkWarehouse, projects: ProjectWarehouse, written: Written
    ) -> None:
        # Arrange
        _add_network(stored, projects, SIBLING_KEY)
        sibling_version = _current(stored, SIBLING_KEY)

        # Act
        stored.write_query_answers(
            SIBLING_KEY,
            {SUPPLY_DIGEST: _answer_to(SUPPLY, 1.0, sibling_version)},
            version_id=sibling_version,
        )

        # Assert
        found = stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=written.version_id)
        assert found == written.text


class TestAnAnswerOfAnUnknownVersionOrNetwork:
    def test_writing_to_an_unknown_version_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.write_query_answers(KEY, {SUPPLY_DIGEST: "{}"}, version_id=UNKNOWN_VERSION)

    def test_finding_in_an_unknown_version_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=UNKNOWN_VERSION)

    def test_writing_to_an_unknown_network_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            stored.write_query_answers(
                UNKNOWN_KEY, {SUPPLY_DIGEST: "{}"}, version_id=UNKNOWN_VERSION
            )

    def test_finding_in_an_unknown_network_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            stored.find_query_answer(UNKNOWN_KEY, SUPPLY_DIGEST, version_id=UNKNOWN_VERSION)

    def test_writing_no_answer_to_an_unknown_version_is_refused(
        self, stored: NetworkWarehouse
    ) -> None:
        """An empty mapping is a write of nothing, not a reason to leave the version
        unread: a caller that passes one must still learn that the version is gone."""
        with pytest.raises(VersionNotFoundError):
            stored.write_query_answers(KEY, {}, version_id=UNKNOWN_VERSION)

    def test_writing_no_answer_to_an_unknown_network_is_refused(
        self, stored: NetworkWarehouse
    ) -> None:
        with pytest.raises(NetworkNotFoundError):
            stored.write_query_answers(UNKNOWN_KEY, {}, version_id=UNKNOWN_VERSION)

    def test_writing_no_answer_to_a_version_that_is_there_is_allowed(
        self, stored: NetworkWarehouse
    ) -> None:
        stored.write_query_answers(KEY, {}, version_id=_current(stored))


class TestAnAnswerOfADeletedNetwork:
    def test_a_network_deleted_and_added_again_holds_no_answer(
        self, stored: NetworkWarehouse, written: Written
    ) -> None:
        # Arrange
        assert _find_written(stored, written) == written.text
        stored.delete(KEY)
        network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
        stored.add(network, "create network again")

        # Act
        found = stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=_current(stored))

        # Assert
        assert found is None


class TestAnAnswerAndAVersionHistory:
    def test_an_older_version_holds_its_own_answer_and_the_current_one_does_not(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        # Arrange
        older = _current(stored)
        stored.update(KEY, None, "an edit", status=NetworkStatus.NOT_RUN)
        text = _answer_to(SUPPLY, 900.0, older)

        # Act and assert
        if not keeps_every_version:
            # An update on a backend that keeps one version gives that version a new id,
            # so the id read before the update names no version afterwards.
            with pytest.raises(VersionNotFoundError):
                stored.write_query_answers(KEY, {SUPPLY_DIGEST: text}, version_id=older)
            with pytest.raises(VersionNotFoundError):
                stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=older)
            return
        stored.write_query_answers(KEY, {SUPPLY_DIGEST: text}, version_id=older)
        assert stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=older) == text
        assert stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=_current(stored)) is None

    def test_a_deleted_version_is_refused_and_leaves_the_others_their_answers(
        self, stored: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        if not keeps_every_version:
            pytest.skip("a backend that keeps one version has no version to delete beside it")
        # Arrange
        root = _current(stored)
        stored.update(KEY, None, "a branch", status=NetworkStatus.NOT_RUN, parent_version_id=root)
        branch = _current(stored)
        stored.update(KEY, None, "a branch", status=NetworkStatus.NOT_RUN, parent_version_id=root)
        current = _current(stored)
        text = _answer_to(SUPPLY, 900.0, current)
        stored.write_query_answers(KEY, {SUPPLY_DIGEST: text}, version_id=branch)
        stored.write_query_answers(KEY, {SUPPLY_DIGEST: text}, version_id=current)

        # Act
        stored.delete_version(KEY, branch)

        # Assert
        with pytest.raises(VersionNotFoundError):
            stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=branch)
        assert stored.find_query_answer(KEY, SUPPLY_DIGEST, version_id=current) == text
