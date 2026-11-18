from __future__ import annotations

from typing import Any

from tests.acceptance.drivers.http.api import HttpDriver


class HttpSeriesDriver(HttpDriver):
    def note_version(self, *arguments: Any) -> None:
        raise NotImplementedError

    def read(self, *arguments: Any) -> None:
        raise NotImplementedError

    def read_one(self, *arguments: Any) -> None:
        raise NotImplementedError

    def list_series(self, *arguments: Any) -> None:
        raise NotImplementedError

    def download_sheet(self, *arguments: Any) -> None:
        raise NotImplementedError

    def confirm_read(self, *arguments: Any) -> None:
        raise NotImplementedError

    def confirm_read_holds_only(self, *arguments: Any) -> None:
        raise NotImplementedError

    def confirm_read_one(self, *arguments: Any) -> None:
        raise NotImplementedError

    def confirm_listed(self, *arguments: Any) -> None:
        raise NotImplementedError

    def confirm_listed_only(self, *arguments: Any) -> None:
        raise NotImplementedError

    def confirm_version(self, *arguments: Any) -> None:
        raise NotImplementedError

    def confirm_refused(self, *arguments: Any) -> None:
        raise NotImplementedError

    def confirm_sheet(self, *arguments: Any) -> None:
        raise NotImplementedError

    def confirm_sheet_guards(self, *arguments: Any) -> None:
        raise NotImplementedError
