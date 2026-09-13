from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_local_objectstore import LocalObjectStore
from tz_ps_models import ObjectKey
from tz_ps_ports import ObjectNotFoundError, ObjectStore
from tz_ps_testing.object_store_contract import ObjectStoreContract, read, write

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


def test_a_key_of_several_segments_creates_the_parent_directories(
    store: LocalObjectStore, root: Path
) -> None:
    write(store, DOCUMENT, CONTENT)

    assert (root / "handover" / "job-7" / "1" / "topology.json").read_bytes() == CONTENT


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
    write(store, DOCUMENT, CONTENT)

    write(store, DOCUMENT, b"shorter")

    assert [each.name for each in (root / "handover/job-7/1").iterdir()] == ["topology.json"]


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

    assert read(store, DOCUMENT) == b"the first writer"


def test_a_listing_does_not_report_a_part_file(store: LocalObjectStore) -> None:
    with store.open_for_write(DOCUMENT) as stream:
        stream.write(CONTENT)
        in_flight = list(store.iterate_keys_under(ObjectKey("handover")))

    assert in_flight == []
    assert list(store.iterate_keys_under(ObjectKey("handover"))) == [DOCUMENT]


def test_a_read_of_a_key_a_directory_sits_at_raises_object_not_found(
    store: LocalObjectStore,
) -> None:
    write(store, DOCUMENT, CONTENT)

    with pytest.raises(ObjectNotFoundError):
        read(store, ObjectKey("handover/job-7/1"))


def test_a_read_of_a_key_whose_parent_is_a_file_raises_object_not_found(
    store: LocalObjectStore,
) -> None:
    write(store, DOCUMENT, CONTENT)

    with pytest.raises(ObjectNotFoundError):
        read(store, ObjectKey("handover/job-7/1/topology.json/deeper"))


def test_a_discard_of_a_key_that_is_a_prefix_raises_nothing(
    store: LocalObjectStore, root: Path
) -> None:
    write(store, DOCUMENT, CONTENT)
    prefix = ObjectKey("handover/job-7/1")

    store.discard(prefix)

    assert store.exists(prefix) is False
    assert (root / "handover/job-7/1/topology.json").is_file()


def test_a_discard_removes_the_directories_it_emptied(store: LocalObjectStore, root: Path) -> None:
    write(store, DOCUMENT, CONTENT)

    store.discard(DOCUMENT)

    assert not (root / "handover").exists()
    assert root.is_dir()
