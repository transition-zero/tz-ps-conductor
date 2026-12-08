from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_local_objectstore import LocalObjectStore
from tz_ps_models import ObjectKey
from tz_ps_ports import ObjectNotFoundError, ObjectStore
from tz_ps_testing.object_store_contract import ObjectStoreContract, read_object, write_object

DOCUMENT = ObjectKey("handover/job-7/1/topology.json")

CONTENT = b"the bytes of one object"


class TestLocalObjectStore(ObjectStoreContract):
    @pytest.fixture()
    def object_store(self, tmp_path: Path) -> ObjectStore:
        return LocalObjectStore(tmp_path / "store")


@pytest.fixture()
def root(tmp_path: Path) -> Path:
    return tmp_path / "store"


@pytest.fixture()
def store(root: Path) -> LocalObjectStore:
    return LocalObjectStore(root)


def _link_or_skip(link: Path, target: Path) -> None:
    """Windows needs a privilege to create a symbolic link, which a runner may not hold."""
    try:
        link.symlink_to(target, target_is_directory=target.is_dir())
    except OSError:
        pytest.skip("this platform does not let this process create a symbolic link")


def test_the_root_is_not_created_until_the_first_write(root: Path) -> None:
    store = LocalObjectStore(root)

    assert store.exists(DOCUMENT) is False
    assert list(store.iterate_keys_under(ObjectKey("handover"))) == []
    assert not root.exists()


def test_a_symbolic_link_out_of_the_root_is_refused(root: Path, tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    root.mkdir(parents=True)
    _link_or_skip(root / "handover", outside)

    with pytest.raises(ValueError, match="outside the store root"):
        LocalObjectStore(root).exists(ObjectKey("handover/secret.json"))


def test_a_key_built_past_the_constructor_is_refused(store: LocalObjectStore) -> None:
    """ObjectKey refuses '..', so the adapter checks rather than trusts."""
    escaping = str.__new__(ObjectKey, "../escape.json")

    with pytest.raises(ValueError, match="outside the store root"):
        store.exists(escaping)


def test_a_listing_does_not_answer_a_key_that_a_read_would_refuse(
    store: LocalObjectStore, root: Path, tmp_path: Path
) -> None:
    outside = tmp_path / "outside.json"
    outside.write_bytes(CONTENT)
    (root / "handover").mkdir(parents=True)
    _link_or_skip(root / "handover" / "leak.json", outside)

    assert list(store.iterate_keys_under(ObjectKey("handover"))) == []


def test_an_overwrite_leaves_no_part_file(store: LocalObjectStore, root: Path) -> None:
    write_object(store, DOCUMENT, CONTENT)

    write_object(store, DOCUMENT, b"shorter")

    assert [path.name for path in (root / "handover/job-7/1").iterdir()] == ["topology.json"]


def test_a_failed_write_leaves_no_part_file(store: LocalObjectStore, root: Path) -> None:
    with pytest.raises(RuntimeError), store.open_for_write(DOCUMENT) as stream:
        stream.write(b"half of it")
        raise RuntimeError("the solve died here")

    assert list((root / "handover/job-7/1").iterdir()) == []


def test_a_write_renames_the_part_file_rather_than_copying_it(
    store: LocalObjectStore, root: Path
) -> None:
    with store.open_for_write(DOCUMENT) as stream:
        stream.write(CONTENT)
        (part,) = (root / "handover/job-7/1").iterdir()
        part_inode = part.stat().st_ino

    assert (root / "handover/job-7/1/topology.json").stat().st_ino == part_inode


def test_two_writes_of_one_key_use_different_part_files(store: LocalObjectStore) -> None:
    """A compound ``with`` exits in reverse order, so the first writer renames last."""
    with store.open_for_write(DOCUMENT) as one, store.open_for_write(DOCUMENT) as two:
        one.write(b"the first writer")
        two.write(b"the second writer")

    assert read_object(store, DOCUMENT) == b"the first writer"


def test_a_listing_does_not_report_a_part_file(store: LocalObjectStore) -> None:
    with store.open_for_write(DOCUMENT) as stream:
        stream.write(CONTENT)
        in_flight = list(store.iterate_keys_under(ObjectKey("handover")))

    assert in_flight == []
    assert list(store.iterate_keys_under(ObjectKey("handover"))) == [DOCUMENT]


def test_a_read_of_a_key_a_directory_sits_at_raises_object_not_found(
    store: LocalObjectStore,
) -> None:
    write_object(store, DOCUMENT, CONTENT)

    with pytest.raises(ObjectNotFoundError):
        read_object(store, ObjectKey("handover/job-7/1"))


def test_a_read_of_a_key_whose_parent_is_a_file_raises_object_not_found(
    store: LocalObjectStore,
) -> None:
    write_object(store, DOCUMENT, CONTENT)

    with pytest.raises(ObjectNotFoundError):
        read_object(store, ObjectKey("handover/job-7/1/topology.json/deeper"))


def test_a_discard_of_a_key_that_is_a_prefix_raises_nothing(
    store: LocalObjectStore, root: Path
) -> None:
    write_object(store, DOCUMENT, CONTENT)
    prefix = ObjectKey("handover/job-7/1")

    store.discard(prefix)

    assert store.exists(prefix) is False
    assert (root / "handover/job-7/1/topology.json").is_file()


def test_a_discard_removes_the_directories_it_emptied(store: LocalObjectStore, root: Path) -> None:
    write_object(store, DOCUMENT, CONTENT)

    store.discard(DOCUMENT)

    assert not (root / "handover").exists()
    assert root.is_dir()


def _leave_a_part_file(directory: Path, name: str) -> Path:
    """What a killed process leaves: the part file ``open_for_write`` never renamed."""
    directory.mkdir(parents=True, exist_ok=True)
    part = directory / f"{name}.{'a' * 32}.part"
    part.write_bytes(b"half of it")
    return part


def test_a_discard_deletes_the_part_file_a_killed_write_left(
    store: LocalObjectStore, root: Path
) -> None:
    _leave_a_part_file(root / "handover/job-7/1", "topology.json")

    store.discard(DOCUMENT)

    assert not (root / "handover").exists()


def test_a_discard_keeps_the_part_file_of_another_key(store: LocalObjectStore, root: Path) -> None:
    other = _leave_a_part_file(root / "handover/job-7/1", "series.parquet")

    store.discard(DOCUMENT)

    assert other.is_file()


class TestAKeyAWriteInFlightWouldHide:
    def test_a_key_shaped_like_a_part_file_is_refused(self, store: LocalObjectStore) -> None:
        # A write in flight is named `<object>.<32 hex>.part`, and the listing skips that
        # shape. A key of the same shape would be written and read and never listed.
        hidden = ObjectKey("handover/topology.json." + "0" * 32 + ".part")

        with pytest.raises(ValueError, match="a write in flight"):
            write_object(store, hidden, CONTENT)

    def test_an_ordinary_key_ending_in_part_is_kept(self, store: LocalObjectStore) -> None:
        ordinary = ObjectKey("handover/notes.part")

        write_object(store, ordinary, CONTENT)

        assert list(store.iterate_keys_under(ObjectKey("handover"))) == [ordinary]


class TestTheRootIsFixedAtConstruction:
    def test_a_relative_root_survives_a_change_of_directory(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.chdir(tmp_path)
        store = LocalObjectStore(Path("store"))
        write_object(store, DOCUMENT, CONTENT)
        (tmp_path / "elsewhere").mkdir()

        monkeypatch.chdir(tmp_path / "elsewhere")

        assert read_object(store, DOCUMENT) == CONTENT


class TestASymbolicLinkUnderTheRoot:
    def test_a_link_to_an_object_in_the_root_is_listed(
        self, store: LocalObjectStore, root: Path
    ) -> None:
        # A read of such a key succeeds, because it resolves under the root, so a
        # listing that hides it disagrees with exists() and with the read.
        write_object(store, DOCUMENT, CONTENT)
        link = root / "handover" / "job-7" / "1" / "alias.json"
        _link_or_skip(link, root / "handover" / "job-7" / "1" / "topology.json")
        alias = ObjectKey("handover/job-7/1/alias.json")

        assert store.exists(alias)
        assert read_object(store, alias) == CONTENT
        assert alias in list(store.iterate_keys_under(ObjectKey("handover")))

    def test_a_link_out_of_the_root_is_not_listed(
        self, store: LocalObjectStore, root: Path, tmp_path: Path
    ) -> None:
        # A read of such a key raises, so a listing must not advertise it.
        write_object(store, DOCUMENT, CONTENT)
        outside = tmp_path / "outside.json"
        outside.write_bytes(CONTENT)
        _link_or_skip(root / "handover" / "escape.json", outside)

        assert list(store.iterate_keys_under(ObjectKey("handover"))) == [DOCUMENT]


def test_a_denial_that_is_not_a_directory_is_not_an_absence(
    store: LocalObjectStore, root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Windows answers a directory with PermissionError where POSIX answers
    # IsADirectoryError, so the read treats that one as an absence. A denial on a file
    # must still reach the caller.
    write_object(store, DOCUMENT, CONTENT)

    def _denied(self: Path, *args: object, **settings: object) -> None:
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(Path, "open", _denied)

    with pytest.raises(PermissionError):
        read_object(store, DOCUMENT)


def test_a_key_that_resolves_with_the_windows_extended_prefix_is_discarded(
    store: LocalObjectStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    write_object(store, DOCUMENT, CONTENT)
    resolve = Path.resolve

    def resolve_with_prefix(path: Path, strict: bool = False) -> Path:
        return Path("\\\\?\\" + str(resolve(path, strict)))

    # What Windows answers when another thread deletes the file during the resolve.
    monkeypatch.setattr(Path, "resolve", resolve_with_prefix)

    # Act
    store.discard(DOCUMENT)

    # Assert
    assert not store.exists(DOCUMENT)
