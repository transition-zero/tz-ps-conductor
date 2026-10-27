"""The NetCDF opener's own decisions: what counts as remote, and what a failure means.

The tests that open a file through a reader stay with that reader, because they need
its framework to write the file.
"""

from __future__ import annotations

import errno
import os
import threading
from pathlib import Path

import pytest
from tz_ps_ports import LoadFailureReason, NetworkLoadError


def test_a_relative_path_holding_a_colon_is_not_mistaken_for_a_url(tmp_path: Path) -> None:
    # urlparse reads everything before the first colon as a scheme, so a file named
    # `net:2030.nc` would read as a remote URL and be refused unread.
    from tz_ps_reader_support import validate_path_is_openable

    validate_path_is_openable("net:2030.nc")
    validate_path_is_openable(str(tmp_path / "scenario:a.nc"))


@pytest.mark.parametrize("url", ["https://example.com/net.nc", "s3://bucket/net.nc"])
def test_a_real_url_is_still_recognised(url: str) -> None:
    from tz_ps_reader_support import validate_path_is_openable

    with pytest.raises(NetworkLoadError) as raised:
        validate_path_is_openable(url)

    assert raised.value.reason is LoadFailureReason.NOT_A_FILE


class TestWhatTheOperatingSystemRefused:
    """An OSError from the reader is two different things. The NetCDF library raises
    one with its own negative code to say the bytes are wrong; the operating system
    raises one with a positive errno to say it could not serve the read at all.
    Calling the second a corrupt file tells a caller to discard a good one.
    """

    @pytest.mark.parametrize(
        "code",
        [errno.EIO, errno.EMFILE, errno.ENOSPC, errno.ENOMEM],
        ids=["io-error", "too-many-open-files", "disk-full", "out-of-memory"],
    )
    def test_an_operating_system_failure_is_not_called_a_bad_file(self, code: int) -> None:
        from tz_ps_reader_support import as_load_failure as _classify

        reason, detail = _classify(OSError(code, os.strerror(code)))

        assert reason is LoadFailureReason.LOAD_FAILED
        assert detail == errno.errorcode[code]

    def test_a_netcdf_library_code_is_still_a_bad_file(self) -> None:
        # What a truncated file actually raises, checked against the reader rather
        # than assumed: a negative code from the NetCDF layer, not an OS errno.
        from tz_ps_reader_support import as_load_failure as _classify

        reason, _ = _classify(OSError(-101, "NetCDF: HDF error"))

        assert reason is LoadFailureReason.UNREADABLE_CONTENT

    def test_bytes_that_are_not_netcdf_are_still_a_bad_file(self) -> None:
        from tz_ps_reader_support import as_load_failure as _classify

        reason, _ = _classify(ValueError("did not find a match in any of xarray's backends"))

        assert reason is LoadFailureReason.UNREADABLE_CONTENT

    def test_a_missing_group_is_a_bad_file(self) -> None:
        # What xarray raises for a group the file does not hold: its first argument is
        # text, so the OSError's errno is a string, not a code.
        from tz_ps_reader_support import as_load_failure as _classify

        reason, _ = _classify(OSError("group not found: attrs", KeyError("attrs")))

        assert reason is LoadFailureReason.UNREADABLE_CONTENT


def test_a_group_is_opened_by_name(tmp_path: Path) -> None:
    import xarray as xr
    from tz_ps_reader_support import open_dataset

    path = tmp_path / "grouped.nc"
    xr.Dataset({"root": ("x", [1.0])}).to_netcdf(path)
    xr.Dataset({"inside": ("x", [2.0])}).to_netcdf(path, group="inputs", mode="a")

    with open_dataset(path, group="inputs") as opened:
        assert list(opened.data_vars) == ["inside"]


def _another_thread_can_start_a_read() -> bool:
    from tz_ps_reader_support import _opening

    acquired: list[bool] = []

    def try_the_lock() -> None:
        acquired.append(_opening._READ_LOCK.acquire(blocking=False))
        if acquired[0]:
            _opening._READ_LOCK.release()

    probe = threading.Thread(target=try_the_lock)
    probe.start()
    probe.join()
    return acquired[0]


def test_no_other_thread_reads_a_file_from_its_open_to_the_end_of_its_block(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    import xarray as xr
    from tz_ps_reader_support import _opening, open_dataset

    path = tmp_path / "net.nc"
    xr.Dataset({"x": ("t", [1.0])}).to_netcdf(path)
    open_file = _opening._open_xarray_dataset
    free_while_opening: list[bool] = []

    def open_while_probing(*args: object) -> xr.Dataset:
        free_while_opening.append(_another_thread_can_start_a_read())
        return open_file(*args)  # type: ignore[arg-type]

    monkeypatch.setattr(_opening, "_open_xarray_dataset", open_while_probing)

    # Act
    with open_dataset(path) as opened:
        opened.load()
        free_while_reading = _another_thread_can_start_a_read()
    free_after_the_block = _another_thread_can_start_a_read()

    # Assert
    assert free_while_opening == [False]
    assert free_while_reading is False
    assert free_after_the_block is True
