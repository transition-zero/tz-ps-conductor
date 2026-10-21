"""The NetCDF opener's own decisions: what counts as remote, and what a failure means.

The tests that open a file through a reader stay with that reader, because they need
its framework to write the file.
"""

from __future__ import annotations

import errno
import os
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
