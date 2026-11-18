import pytest

from tests.acceptance.drivers.series_reads import confirm_sheet_guards


def test_a_guarded_name_and_snapshot_are_confirmed() -> None:
    confirm_sheet_guards("snapshot,'=load [MW]\n'=t1,1\n", ["=load", "=t1"])


def test_a_longer_guarded_name_does_not_confirm_a_shorter_one() -> None:
    # Act
    with pytest.raises(AssertionError) as failed:
        confirm_sheet_guards("snapshot,'=load_extra [MW],=load [MW]\nt0,1,2\n", ["=load"])

    # Assert
    assert "'=load'" in str(failed.value)


def test_a_longer_guarded_snapshot_does_not_confirm_a_shorter_one() -> None:
    with pytest.raises(AssertionError):
        confirm_sheet_guards("snapshot,load [MW]\n'=t1:00,1\n=t1,2\n", ["=t1"])
