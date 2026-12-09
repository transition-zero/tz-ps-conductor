"""Run against each adapter through the `workflows` fixture, so every backend agrees on
what a WorkflowWarehouse answers."""

from __future__ import annotations

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from pydantic import ValidationError
from tz_ps_datawarehouse import (
    ProjectNotFoundError,
    ProjectWarehouse,
    VersionNotFoundError,
    WorkflowAlreadyExistsError,
    WorkflowChangedError,
    WorkflowNotFoundError,
    WorkflowWarehouse,
)
from tz_ps_models import (
    ProjectModel,
    VersionId,
    WorkflowCopiedFrom,
    WorkflowKey,
    WorkflowRecord,
    WorkflowSave,
    hash_workflow_code,
)
from tz_ps_models.errors import NulCharacterError

_RACE_SECONDS = 30.0
"""Upper bound on how long a saver waits at the barrier for the other."""

_PROJECT = "Demo"
_OTHER_PROJECT = "Other"
_KEY = WorkflowKey(_PROJECT, "raise-gas")
_FIRST_CODE = "# raise-gas\nTARGET = 1\n"
_SECOND_CODE = "# raise-gas\nTARGET = 2\n"


@pytest.fixture()
def add_project(projects: ProjectWarehouse) -> Callable[[str], None]:
    def add(name: str) -> None:
        projects.create(ProjectModel(name=name))

    return add


@pytest.fixture(autouse=True)
def _projects_exist(add_project: Callable[[str], None]) -> None:
    add_project(_PROJECT)
    add_project(_OTHER_PROJECT)


def _build_save(
    key: WorkflowKey = _KEY, code: str = _FIRST_CODE, title: str = "First"
) -> WorkflowSave:
    return WorkflowSave(key=key, code=code, title=title)


def test_add_writes_the_first_version(workflows: WorkflowWarehouse) -> None:
    record = workflows.add(_build_save())

    assert (record.key, record.version.version_number, record.version_count) == (_KEY, 1, 1)
    assert record.version.parent_version_id is None


def test_add_refuses_a_workflow_that_exists(workflows: WorkflowWarehouse) -> None:
    workflows.add(_build_save())

    with pytest.raises(WorkflowAlreadyExistsError):
        workflows.add(_build_save(title="Again"))


def test_each_save_appends_a_version_on_top_of_the_current_one(
    workflows: WorkflowWarehouse,
) -> None:
    first = workflows.add(_build_save())

    second = workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    assert (second.version.version_number, second.version_count) == (2, 2)
    assert second.version.parent_version_id == first.version.version_id


def test_add_refuses_a_project_that_does_not_exist(workflows: WorkflowWarehouse) -> None:
    with pytest.raises(ProjectNotFoundError):
        workflows.add(_build_save(key=WorkflowKey("Absent", "raise-gas")))


def test_only_one_of_two_overlapping_saves_of_one_version_appends(
    workflows: WorkflowWarehouse,
) -> None:
    """Both writers name the same current version, so exactly one may append."""
    first = workflows.add(_build_save())
    both_ready = Barrier(2)

    def save(title: str) -> WorkflowChangedError | None:
        both_ready.wait(timeout=_RACE_SECONDS)
        try:
            workflows.save(
                _build_save(code=f"# {title}\nTARGET = 3\n", title=title),
                expected_version_id=first.version.version_id,
            )
        except WorkflowChangedError as refusal:
            return refusal
        return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        attempts = [pool.submit(save, "A"), pool.submit(save, "B")]
        refusals = [attempt.result() for attempt in attempts]

    assert sum(refusal is not None for refusal in refusals) == 1
    assert [version.version_number for version in workflows.list_versions(_KEY)] == [1, 2]


def test_a_save_that_names_a_stale_version_writes_nothing(workflows: WorkflowWarehouse) -> None:
    first = workflows.add(_build_save())
    second = workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    with pytest.raises(WorkflowChangedError) as refusal:
        workflows.save(
            _build_save(code="# late\n", title="Late"),
            expected_version_id=first.version.version_id,
        )

    assert workflows.get(_KEY).version.version_id == second.version.version_id
    assert len(workflows.list_versions(_KEY)) == 2
    assert "Reload it, and make the edit again." in str(refusal.value)


def test_a_save_that_names_the_latest_sentinel_says_to_name_a_version(
    workflows: WorkflowWarehouse,
) -> None:
    """``VersionId.LATEST`` names no version the caller read, so the stale-version wording
    would tell a person to reload a workflow nobody changed."""
    first = workflows.add(_build_save())

    with pytest.raises(WorkflowChangedError) as refusal:
        workflows.save(
            _build_save(code=_SECOND_CODE, title="Second"), expected_version_id=VersionId.LATEST
        )

    assert "must name the version it was read at" in str(refusal.value)
    assert workflows.get(_KEY).version.version_id == first.version.version_id


def test_a_save_of_a_workflow_that_is_absent_raises(workflows: WorkflowWarehouse) -> None:
    with pytest.raises(WorkflowNotFoundError):
        workflows.save(_build_save(), expected_version_id=VersionId("whatever"))


def test_every_backend_keeps_every_version(workflows: WorkflowWarehouse) -> None:
    record = workflows.add(_build_save())
    for number in range(2, 5):
        record = workflows.save(
            _build_save(code=f"# save {number}\n", title=f"Save {number}"),
            expected_version_id=record.version.version_id,
        )

    versions = workflows.list_versions(_KEY)

    assert [version.version_number for version in versions] == [1, 2, 3, 4]
    assert [version.title for version in versions] == ["First", "Save 2", "Save 3", "Save 4"]


def test_get_reads_an_earlier_version_by_its_id(workflows: WorkflowWarehouse) -> None:
    first = workflows.add(_build_save())
    workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    read = workflows.get(_KEY, version_id=first.version.version_id)

    assert (read.version.code_hash, read.version.title) == (
        hash_workflow_code(_FIRST_CODE),
        "First",
    )
    assert read.version_count == 2


def test_read_code_answers_the_text_the_save_wrote(workflows: WorkflowWarehouse) -> None:
    first = workflows.add(_build_save())
    workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"), expected_version_id=first.version.version_id
    )

    assert workflows.read_code(_KEY) == _SECOND_CODE


def test_read_code_answers_an_earlier_version_s_text(workflows: WorkflowWarehouse) -> None:
    first = workflows.add(_build_save())
    workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"), expected_version_id=first.version.version_id
    )

    assert workflows.read_code(_KEY, version_id=first.version.version_id) == _FIRST_CODE


def test_read_code_answers_the_code_its_version_s_hash_names(workflows: WorkflowWarehouse) -> None:
    """The hash is the version's code identity, and a run of the same workflow writes the
    same one, so the two must agree on every backend."""
    record = workflows.add(_build_save())

    assert hash_workflow_code(workflows.read_code(_KEY)) == record.version.code_hash


def test_read_code_raises_for_a_version_the_workflow_does_not_have(
    workflows: WorkflowWarehouse,
) -> None:
    workflows.add(_build_save())

    with pytest.raises(VersionNotFoundError):
        workflows.read_code(_KEY, version_id=VersionId("no-such-version"))


def test_read_code_raises_for_a_workflow_that_is_absent(workflows: WorkflowWarehouse) -> None:
    with pytest.raises(WorkflowNotFoundError):
        workflows.read_code(_KEY)


def test_two_versions_holding_equal_code_keep_one_hash(workflows: WorkflowWarehouse) -> None:
    """The hash names the code, so a save of text an earlier version already holds adds a
    version and no second copy of the module."""
    first = workflows.add(_build_save())

    second = workflows.save(
        _build_save(title="Same code again"), expected_version_id=first.version.version_id
    )

    assert second.version.code_hash == first.version.code_hash
    assert workflows.read_code(_KEY) == _FIRST_CODE


def test_get_raises_for_a_version_the_workflow_does_not_have(
    workflows: WorkflowWarehouse,
) -> None:
    workflows.add(_build_save())

    with pytest.raises(VersionNotFoundError):
        workflows.get(_KEY, version_id=VersionId("no-such-version"))


def test_a_restore_appends_a_version_holding_the_restored_code(
    workflows: WorkflowWarehouse,
) -> None:
    first = workflows.add(_build_save())
    second = workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    restored = workflows.restore_version(
        _KEY, first.version.version_id, expected_version_id=second.version.version_id
    )

    assert (restored.version.version_number, restored.version.code_hash) == (
        3,
        hash_workflow_code(_FIRST_CODE),
    )
    assert restored.version.restored_from == first.version.version_id
    assert [version.version_number for version in workflows.list_versions(_KEY)] == [1, 2, 3]


def test_a_restore_answers_the_restored_version_s_code(workflows: WorkflowWarehouse) -> None:
    first = workflows.add(_build_save())
    second = workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    workflows.restore_version(
        _KEY, first.version.version_id, expected_version_id=second.version.version_id
    )

    assert workflows.read_code(_KEY) == _FIRST_CODE


def test_a_restore_of_the_latest_sentinel_answers_the_current_version(
    workflows: WorkflowWarehouse,
) -> None:
    """``VersionId.LATEST`` names the current version, as it does for ``get``, so the
    restore has nothing to write."""
    first = workflows.add(_build_save())
    second = workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    restored = workflows.restore_version(
        _KEY, VersionId.LATEST, expected_version_id=second.version.version_id
    )

    assert restored.version.version_id == second.version.version_id
    assert [version.version_number for version in workflows.list_versions(_KEY)] == [1, 2]


def test_a_restore_of_the_current_version_writes_nothing(workflows: WorkflowWarehouse) -> None:
    first = workflows.add(_build_save())

    restored = workflows.restore_version(
        _KEY, first.version.version_id, expected_version_id=first.version.version_id
    )

    assert restored.version.version_id == first.version.version_id
    assert len(workflows.list_versions(_KEY)) == 1


def test_a_restore_that_names_a_stale_version_writes_nothing(
    workflows: WorkflowWarehouse,
) -> None:
    first = workflows.add(_build_save())
    workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    with pytest.raises(WorkflowChangedError):
        workflows.restore_version(
            _KEY, first.version.version_id, expected_version_id=first.version.version_id
        )

    assert len(workflows.list_versions(_KEY)) == 2


_MOVED = WorkflowKey(_PROJECT, "raise-gas-fast")


def _save_a_second_version(workflows: WorkflowWarehouse, first: WorkflowRecord) -> WorkflowRecord:
    return workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )


def test_a_rename_takes_the_whole_history_to_the_new_name(workflows: WorkflowWarehouse) -> None:
    held = workflows.add(_build_save())
    current = _save_a_second_version(workflows, held).version.version_id

    moved = workflows.rename(_KEY, _MOVED.name, expected_version_id=current)

    assert (moved.key, moved.version_count) == (_MOVED, 2)
    assert [version.version_number for version in workflows.list_versions(_MOVED)] == [1, 2]
    assert workflows.exists(_KEY) is False


def test_a_rename_takes_the_code_of_every_version_to_the_new_name(
    workflows: WorkflowWarehouse,
) -> None:
    """The move takes the whole history, and each version it takes names its own module, so
    a read of any of them must answer under the new name."""
    first = workflows.add(_build_save())
    second = workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )
    moved = WorkflowKey(_PROJECT, "raise-gas-fast")

    workflows.rename(_KEY, moved.name, expected_version_id=second.version.version_id)

    assert workflows.read_code(moved) == _SECOND_CODE
    assert workflows.read_code(moved, version_id=first.version.version_id) == _FIRST_CODE


def test_a_rename_writes_no_version_and_keeps_the_time_the_workflow_was_first_written(
    workflows: WorkflowWarehouse,
) -> None:
    """The version the editor read is still the current one, so the save that follows a
    rename names that version as ``expected_version_id``."""
    held = workflows.add(_build_save())
    current = _save_a_second_version(workflows, held).version.version_id

    moved = workflows.rename(_KEY, _MOVED.name, expected_version_id=current)

    assert moved.version.version_id == current
    assert moved.created_at == held.created_at


def test_a_save_after_a_rename_sits_on_top_of_the_history_the_move_took(
    workflows: WorkflowWarehouse,
) -> None:
    held = workflows.add(_build_save())
    current = _save_a_second_version(workflows, held).version.version_id
    workflows.rename(_KEY, _MOVED.name, expected_version_id=current)

    saved = workflows.save(
        _build_save(key=_MOVED, code="# renamed\n", title="Renamed"),
        expected_version_id=current,
    )

    assert (saved.version.version_number, saved.version_count) == (3, 3)
    assert saved.version.parent_version_id == current


def test_a_rename_to_the_name_it_holds_writes_nothing(workflows: WorkflowWarehouse) -> None:
    held = workflows.add(_build_save())

    moved = workflows.rename(_KEY, _KEY.name, expected_version_id=held.version.version_id)

    assert moved.version.version_id == held.version.version_id
    assert len(workflows.list_versions(_KEY)) == 1


def test_a_rename_to_a_name_the_project_holds_moves_nothing(
    workflows: WorkflowWarehouse,
) -> None:
    held = workflows.add(_build_save())
    taken = workflows.add(_build_save(key=_MOVED, code="# taken\n", title="Taken"))

    with pytest.raises(WorkflowAlreadyExistsError):
        workflows.rename(_KEY, _MOVED.name, expected_version_id=held.version.version_id)

    assert workflows.get(_KEY).version.version_id == held.version.version_id
    assert workflows.get(_MOVED).version.version_id == taken.version.version_id


def test_a_rename_that_names_a_stale_version_moves_nothing(
    workflows: WorkflowWarehouse,
) -> None:
    held = workflows.add(_build_save())
    _save_a_second_version(workflows, held)

    with pytest.raises(WorkflowChangedError):
        workflows.rename(_KEY, _MOVED.name, expected_version_id=held.version.version_id)

    assert workflows.exists(_KEY) is True
    assert workflows.exists(_MOVED) is False


def test_a_rename_names_a_taken_name_before_a_stale_version(
    workflows: WorkflowWarehouse,
) -> None:
    """Both guards refuse this move, and every backend must answer the same error."""
    held = workflows.add(_build_save())
    _save_a_second_version(workflows, held)
    workflows.add(_build_save(key=_MOVED, code="# taken\n", title="Taken"))

    with pytest.raises(WorkflowAlreadyExistsError):
        workflows.rename(_KEY, _MOVED.name, expected_version_id=held.version.version_id)


def test_a_rename_of_a_workflow_that_is_absent_raises(workflows: WorkflowWarehouse) -> None:
    with pytest.raises(WorkflowNotFoundError):
        workflows.rename(_KEY, _MOVED.name, expected_version_id=VersionId("whatever"))


def test_a_rename_may_take_a_name_another_project_holds(workflows: WorkflowWarehouse) -> None:
    held = workflows.add(_build_save())
    elsewhere = WorkflowKey(_OTHER_PROJECT, _MOVED.name)
    workflows.add(_build_save(key=elsewhere, code="# elsewhere\n", title="Elsewhere"))

    moved = workflows.rename(_KEY, _MOVED.name, expected_version_id=held.version.version_id)

    assert moved.key == _MOVED
    assert workflows.exists(elsewhere) is True


_MOVED_CODE = "# raise-gas-fast\nTARGET = 3\n"


def _save_under_the_new_name(
    workflows: WorkflowWarehouse, expected: VersionId, title: str = "Moved"
) -> WorkflowRecord:
    return workflows.save(
        _build_save(key=_MOVED, code=_MOVED_CODE, title=title),
        expected_version_id=expected,
        moved_from=_KEY.name,
    )


def test_a_save_that_moves_the_workflow_puts_its_version_on_top_of_the_history(
    workflows: WorkflowWarehouse,
) -> None:
    held = workflows.add(_build_save())
    current = _save_a_second_version(workflows, held).version.version_id

    saved = _save_under_the_new_name(workflows, current)

    assert (saved.key, saved.version.version_number, saved.version_count) == (_MOVED, 3, 3)
    assert saved.version.parent_version_id == current
    assert [version.version_number for version in workflows.list_versions(_MOVED)] == [1, 2, 3]
    assert workflows.exists(_KEY) is False


def test_a_save_that_moves_the_workflow_answers_every_version_under_the_new_name(
    workflows: WorkflowWarehouse,
) -> None:
    first = workflows.add(_build_save())

    saved = _save_under_the_new_name(workflows, first.version.version_id)

    assert workflows.read_code(_MOVED) == _MOVED_CODE
    assert workflows.read_code(_MOVED, version_id=first.version.version_id) == _FIRST_CODE
    assert workflows.get(_MOVED).created_at == first.created_at
    assert saved.version.title == "Moved"


def test_a_save_that_moves_onto_a_name_the_project_holds_writes_nothing(
    workflows: WorkflowWarehouse,
) -> None:
    held = workflows.add(_build_save())
    taken = workflows.add(_build_save(key=_MOVED, code="# taken\n", title="Taken"))

    with pytest.raises(WorkflowAlreadyExistsError):
        _save_under_the_new_name(workflows, held.version.version_id)

    assert workflows.get(_KEY).version.version_id == held.version.version_id
    assert workflows.get(_MOVED).version.version_id == taken.version.version_id


def test_a_save_that_moves_and_names_a_stale_version_writes_nothing(
    workflows: WorkflowWarehouse,
) -> None:
    """The refusal the finding of #2002 is about: the move must not stand without the
    version, so the workflow stays where it was at the version the other writer left."""
    first = workflows.add(_build_save())
    second = _save_a_second_version(workflows, first)

    with pytest.raises(WorkflowChangedError):
        _save_under_the_new_name(workflows, first.version.version_id)

    assert workflows.exists(_MOVED) is False
    assert workflows.get(_KEY).version.version_id == second.version.version_id
    assert len(workflows.list_versions(_KEY)) == 2


def test_a_save_that_moves_names_a_taken_name_before_a_stale_version(
    workflows: WorkflowWarehouse,
) -> None:
    """Both guards refuse this write, and every backend must answer the same error, as a
    rename does."""
    first = workflows.add(_build_save())
    _save_a_second_version(workflows, first)
    workflows.add(_build_save(key=_MOVED, code="# taken\n", title="Taken"))

    with pytest.raises(WorkflowAlreadyExistsError):
        _save_under_the_new_name(workflows, first.version.version_id)


def test_a_save_that_moves_a_workflow_that_is_absent_raises(
    workflows: WorkflowWarehouse,
) -> None:
    with pytest.raises(WorkflowNotFoundError):
        _save_under_the_new_name(workflows, VersionId("whatever"))


def test_a_save_that_moves_from_the_name_the_workflow_holds_is_a_save_in_place(
    workflows: WorkflowWarehouse,
) -> None:
    first = workflows.add(_build_save())

    saved = workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
        moved_from=_KEY.name,
    )

    assert (saved.key, saved.version.version_number) == (_KEY, 2)


def test_a_save_that_moves_and_loses_its_race_leaves_the_workflow_where_it_was(
    workflows: WorkflowWarehouse,
) -> None:
    """One writer saves in place and one moves the workflow, both naming the version they
    read. Exactly one may write, and a refused move must leave no record under the new
    name: that is what a rename and then a save cannot keep.
    """
    first = workflows.add(_build_save())
    both_ready = Barrier(2)

    def save(write: Callable[[], WorkflowRecord]) -> Exception | None:
        both_ready.wait(timeout=_RACE_SECONDS)
        try:
            write()
        except (WorkflowChangedError, WorkflowNotFoundError) as refusal:
            return refusal
        return None

    def save_in_place() -> WorkflowRecord:
        return _save_a_second_version(workflows, first)

    def save_under_the_new_name() -> WorkflowRecord:
        return _save_under_the_new_name(workflows, first.version.version_id)

    with ThreadPoolExecutor(max_workers=2) as pool:
        attempts = [pool.submit(save, save_in_place), pool.submit(save, save_under_the_new_name)]
        refusals = [attempt.result() for attempt in attempts]

    assert sum(refusal is not None for refusal in refusals) == 1
    has_moved = refusals[1] is None
    assert workflows.exists(_MOVED) is has_moved
    assert workflows.exists(_KEY) is not has_moved
    assert [
        version.version_number for version in workflows.list_versions(_MOVED if has_moved else _KEY)
    ] == [1, 2]


def test_a_copy_records_the_version_it_was_copied_from(workflows: WorkflowWarehouse) -> None:
    source = workflows.add(_build_save())
    target = WorkflowKey(_PROJECT, "raise-gas-fast")

    copy = workflows.add(
        _build_save(key=target, code="# copy\n", title="Copy"),
        copied_from=WorkflowCopiedFrom(
            project=_PROJECT, workflow="raise-gas", version_id=source.version.version_id
        ),
    )

    assert copy.version.copied_from is not None
    assert copy.version.copied_from.version_id == source.version.version_id


def test_a_copy_keeps_copied_from_on_its_first_version_alone(
    workflows: WorkflowWarehouse,
) -> None:
    source = workflows.add(_build_save())
    target = WorkflowKey(_PROJECT, "raise-gas-fast")
    copy = workflows.add(
        _build_save(key=target, code="# copy\n", title="Copy"),
        copied_from=WorkflowCopiedFrom(
            project=_PROJECT, workflow="raise-gas", version_id=source.version.version_id
        ),
    )

    second = workflows.save(
        _build_save(key=target, code="# changed\n", title="Changed"),
        expected_version_id=copy.version.version_id,
    )

    assert second.version.copied_from is None


def test_exists_answers_for_a_workflow_that_was_never_stored(
    workflows: WorkflowWarehouse,
) -> None:
    assert workflows.exists(_KEY) is False

    workflows.add(_build_save())

    assert workflows.exists(_KEY) is True


def test_list_answers_every_workflow_at_its_current_version(
    workflows: WorkflowWarehouse,
) -> None:
    first = workflows.add(_build_save())
    workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )
    workflows.add(_build_save(key=WorkflowKey(_OTHER_PROJECT, "other"), title="Other"))

    listed = workflows.list()

    assert [(record.key, record.version.title) for record in listed] == [
        (WorkflowKey(_PROJECT, "raise-gas"), "Second"),
        (WorkflowKey(_OTHER_PROJECT, "other"), "Other"),
    ]


def test_list_of_one_project_leaves_out_another_project_s_workflows(
    workflows: WorkflowWarehouse,
) -> None:
    workflows.add(_build_save())
    workflows.add(_build_save(key=WorkflowKey(_OTHER_PROJECT, "other"), title="Other"))

    assert [record.key for record in workflows.list(_PROJECT)] == [_KEY]


def test_list_versions_raises_for_a_workflow_that_is_absent(
    workflows: WorkflowWarehouse,
) -> None:
    with pytest.raises(WorkflowNotFoundError):
        workflows.list_versions(_KEY)


def test_two_projects_can_hold_a_workflow_of_the_same_name(
    workflows: WorkflowWarehouse,
) -> None:
    workflows.add(_build_save())
    other = workflows.add(_build_save(key=WorkflowKey(_OTHER_PROJECT, "raise-gas"), title="Other"))

    assert other.version.title == "Other"
    assert workflows.get(_KEY).version.title == "First"


def test_created_at_belongs_to_the_record_and_does_not_move(
    workflows: WorkflowWarehouse,
) -> None:
    first = workflows.add(_build_save())

    second = workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    assert second.created_at == first.created_at


def test_list_orders_by_the_stored_name_not_by_its_encoded_path(
    workflows: WorkflowWarehouse,
) -> None:
    """A stored path holds a lower-cased, encoded segment, so a listing that sorted paths
    would answer 'a' before 'Z'."""
    for name in ("Z-workflow", "a-workflow"):
        workflows.add(_build_save(key=WorkflowKey(_PROJECT, name), title=name))

    listed = [record.key.name for record in workflows.list(_PROJECT)]

    assert listed == ["Z-workflow", "a-workflow"]


def test_list_orders_by_the_name_not_by_the_order_the_workflows_were_added(
    workflows: WorkflowWarehouse,
) -> None:
    """The names here separate the two orders: the test above passes under either one."""
    for name in ("beta", "alpha"):
        workflows.add(_build_save(key=WorkflowKey(_PROJECT, name), title=name))

    listed = [record.key.name for record in workflows.list(_PROJECT)]

    assert listed == ["alpha", "beta"]


def test_a_title_holding_the_nul_character_is_refused(workflows: WorkflowWarehouse) -> None:
    """No stored text holds the NUL character, and the model is the one check."""
    del workflows

    with pytest.raises(ValidationError):
        WorkflowSave(key=_KEY, code=_FIRST_CODE, title="bad\x00title")


def test_code_holding_the_nul_character_is_refused(workflows: WorkflowWarehouse) -> None:
    """The module's text is stored text too, so the same one check covers it."""
    del workflows

    with pytest.raises(ValidationError):
        WorkflowSave(key=_KEY, code="TARGET = 1\x00", title="First")


def test_list_and_get_agree_on_the_current_version(workflows: WorkflowWarehouse) -> None:
    """A listing joins the workflow and its current version, and both tables hold a
    `created_at`, so a query that does not name them apart reports the workflow's."""
    first = workflows.add(_build_save())
    workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    listed = next(record for record in workflows.list(_PROJECT) if record.key == _KEY)

    assert listed.version == workflows.get(_KEY).version


def test_a_restore_to_a_title_holding_the_nul_character_is_refused_by_this_package(
    workflows: WorkflowWarehouse,
) -> None:
    """The title is a warehouse argument, so the one stored-text check applies to it. Without
    it the refusal reaches the caller as pydantic's error, which the contract does not
    document."""
    first = workflows.add(_build_save())
    second = workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    with pytest.raises(NulCharacterError):
        workflows.restore_version(
            _KEY,
            first.version.version_id,
            expected_version_id=second.version.version_id,
            title="bad\x00title",
        )

    assert [version.title for version in workflows.list_versions(_KEY)] == ["First", "Second"]
