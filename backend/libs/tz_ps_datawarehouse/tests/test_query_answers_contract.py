"""What every NetworkWarehouse does with the answers to value queries that a caller stores
on a version, and how it finds one again."""

from __future__ import annotations

import pytest
from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectWarehouse,
    VersionNotFoundError,
)
from tz_ps_models import NetworkKey, NetworkModel, NetworkStatus, ProjectModel, VersionId
from tz_ps_models.grouped_values import (
    Aggregate,
    GroupedSeries,
    GroupedValues,
    GroupKey,
    ValueQuery,
)
from tz_ps_models.query_answers import hash_value_query, serialize_grouped_values_for_storage

KEY = NetworkKey(project="acme", name="baseline")

SUPPLY = ValueQuery(expression="supply", group_by=("carrier",))
DEMAND = ValueQuery(expression="demand", group_by=("carrier",))


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def stored(networks: NetworkWarehouse, projects: ProjectWarehouse) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
    network.timesteps = ("t0", "t1")
    networks.add(network, "create network")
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


def _current(stored: NetworkWarehouse) -> VersionId:
    return stored.get_record(KEY).version.version_id


class TestAnAnswerStoredOnAVersion:
    def test_it_is_found_as_it_was_written(self, stored: NetworkWarehouse) -> None:
        # Arrange
        version_id = _current(stored)
        text = _answer_to(SUPPLY, 900.0, version_id)

        # Act
        stored.write_query_answers(KEY, {hash_value_query(SUPPLY): text}, version_id=version_id)

        # Assert
        found = stored.find_query_answer(KEY, hash_value_query(SUPPLY), version_id=version_id)
        assert found == text

    def test_a_digest_the_version_holds_no_answer_under_finds_nothing(
        self, stored: NetworkWarehouse
    ) -> None:
        version_id = _current(stored)
        stored.write_query_answers(
            KEY,
            {hash_value_query(SUPPLY): _answer_to(SUPPLY, 900.0, version_id)},
            version_id=version_id,
        )

        found = stored.find_query_answer(KEY, hash_value_query(DEMAND), version_id=version_id)

        assert found is None
        assert stored.find_query_answer(KEY, hash_value_query(SUPPLY), version_id=version_id)

    def test_a_version_with_no_answer_written_finds_nothing(self, stored: NetworkWarehouse) -> None:
        found = stored.find_query_answer(KEY, hash_value_query(SUPPLY), version_id=_current(stored))

        assert found is None

    def test_a_second_write_keeps_the_answers_of_the_first(self, stored: NetworkWarehouse) -> None:
        # Arrange
        version_id = _current(stored)
        supply = _answer_to(SUPPLY, 900.0, version_id)
        demand = _answer_to(DEMAND, 800.0, version_id)
        stored.write_query_answers(KEY, {hash_value_query(SUPPLY): supply}, version_id=version_id)

        # Act
        stored.write_query_answers(KEY, {hash_value_query(DEMAND): demand}, version_id=version_id)

        # Assert
        assert (
            stored.find_query_answer(KEY, hash_value_query(SUPPLY), version_id=version_id) == supply
        )
        assert (
            stored.find_query_answer(KEY, hash_value_query(DEMAND), version_id=version_id) == demand
        )

    def test_one_write_stores_every_answer_it_is_given(self, stored: NetworkWarehouse) -> None:
        version_id = _current(stored)
        supply = _answer_to(SUPPLY, 900.0, version_id)
        demand = _answer_to(DEMAND, 800.0, version_id)

        stored.write_query_answers(
            KEY,
            {hash_value_query(SUPPLY): supply, hash_value_query(DEMAND): demand},
            version_id=version_id,
        )

        assert (
            stored.find_query_answer(KEY, hash_value_query(SUPPLY), version_id=version_id) == supply
        )
        assert (
            stored.find_query_answer(KEY, hash_value_query(DEMAND), version_id=version_id) == demand
        )

    def test_a_write_under_a_digest_the_version_holds_replaces_the_old_text(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        version_id = _current(stored)
        digest = hash_value_query(SUPPLY)
        stored.write_query_answers(
            KEY, {digest: _answer_to(SUPPLY, 900.0, version_id)}, version_id=version_id
        )
        newer = _answer_to(SUPPLY, 1.0, version_id)

        # Act
        stored.write_query_answers(KEY, {digest: newer}, version_id=version_id)

        # Assert
        assert stored.find_query_answer(KEY, digest, version_id=version_id) == newer

    def test_a_write_keeps_the_id_of_the_version(self, stored: NetworkWarehouse) -> None:
        # Arrange
        before = stored.get_record(KEY).version

        # Act
        stored.write_query_answers(
            KEY,
            {hash_value_query(SUPPLY): _answer_to(SUPPLY, 900.0, before.version_id)},
            version_id=before.version_id,
        )

        # Assert
        after = stored.get_record(KEY).version
        assert (after.version_id, after.version_number) == (
            before.version_id,
            before.version_number,
        )
        digest = hash_value_query(SUPPLY)
        assert stored.find_query_answer(KEY, digest, version_id=before.version_id) is not None

    def test_it_does_not_read_as_part_of_the_document_of_the_version(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        version_id = _current(stored)
        before = stored.get_version(KEY, version_id=version_id).network.model_dump()

        # Act
        stored.write_query_answers(
            KEY,
            {hash_value_query(SUPPLY): _answer_to(SUPPLY, 900.0, version_id)},
            version_id=version_id,
        )

        # Assert
        after = stored.get_version(KEY, version_id=version_id).network.model_dump()
        assert after == before
        digest = hash_value_query(SUPPLY)
        assert stored.find_query_answer(KEY, digest, version_id=version_id) is not None

    def test_the_text_comes_back_unparsed(self, stored: NetworkWarehouse) -> None:
        version_id = _current(stored)
        text = '{"format":999,"answer":"not an answer"}'

        stored.write_query_answers(KEY, {hash_value_query(SUPPLY): text}, version_id=version_id)

        found = stored.find_query_answer(KEY, hash_value_query(SUPPLY), version_id=version_id)
        assert found == text


class TestAnAnswerOfAnUnknownVersionOrNetwork:
    def test_writing_to_an_unknown_version_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.write_query_answers(
                KEY, {hash_value_query(SUPPLY): "{}"}, version_id=VersionId("0" * 40)
            )

    def test_finding_in_an_unknown_version_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.find_query_answer(KEY, hash_value_query(SUPPLY), version_id=VersionId("0" * 40))

    def test_writing_to_an_unknown_network_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            stored.write_query_answers(
                NetworkKey(project=KEY.project, name="nonesuch"),
                {hash_value_query(SUPPLY): "{}"},
                version_id=VersionId.LATEST,
            )

    def test_finding_in_an_unknown_network_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            stored.find_query_answer(
                NetworkKey(project=KEY.project, name="nonesuch"),
                hash_value_query(SUPPLY),
                version_id=VersionId.LATEST,
            )

    def test_a_network_deleted_and_added_again_holds_no_answer(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        version_id = _current(stored)
        stored.write_query_answers(
            KEY,
            {hash_value_query(SUPPLY): _answer_to(SUPPLY, 900.0, version_id)},
            version_id=version_id,
        )
        digest = hash_value_query(SUPPLY)
        assert stored.find_query_answer(KEY, digest, version_id=version_id) is not None
        stored.delete(KEY)
        network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
        stored.add(network, "create network again")

        # Act
        found = stored.find_query_answer(KEY, hash_value_query(SUPPLY), version_id=VersionId.LATEST)

        # Assert
        assert found is None


class TestAnAnswerAndAVersionHistory:
    @pytest.fixture(autouse=True)
    def _only_with_history(self, keeps_every_version: bool) -> None:
        if not keeps_every_version:
            pytest.skip("this backend keeps one version")

    def test_an_older_version_gains_it_and_the_current_one_does_not(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        older = _current(stored)
        stored.update(KEY, None, "an edit", status=NetworkStatus.NOT_RUN)
        digest = hash_value_query(SUPPLY)
        text = _answer_to(SUPPLY, 900.0, older)

        # Act
        stored.write_query_answers(KEY, {digest: text}, version_id=older)

        # Assert
        assert stored.find_query_answer(KEY, digest, version_id=older) == text
        assert stored.find_query_answer(KEY, digest, version_id=_current(stored)) is None

    def test_a_deleted_version_is_refused_and_leaves_the_others_their_answers(
        self, stored: NetworkWarehouse
    ) -> None:
        # Arrange
        root = _current(stored)
        stored.update(KEY, None, "a branch", status=NetworkStatus.NOT_RUN, parent_version_id=root)
        branch = _current(stored)
        stored.update(KEY, None, "a branch", status=NetworkStatus.NOT_RUN, parent_version_id=root)
        current = _current(stored)
        digest = hash_value_query(SUPPLY)
        text = _answer_to(SUPPLY, 900.0, current)
        stored.write_query_answers(KEY, {digest: text}, version_id=branch)
        stored.write_query_answers(KEY, {digest: text}, version_id=current)

        # Act
        stored.delete_version(KEY, branch)

        # Assert
        with pytest.raises(VersionNotFoundError):
            stored.find_query_answer(KEY, digest, version_id=branch)
        assert stored.find_query_answer(KEY, digest, version_id=current) == text
