from __future__ import annotations

from typing import Any

import httpx

from tests.acceptance.drivers.http.api import HttpDriver, expect


class HttpCapabilityDriver(HttpDriver):
    def confirm_keeps_history(self) -> None:
        _confirm_available(self._read_capability("network_history"), "network history")

    def confirm_keeps_no_history(self, detail: str) -> None:
        history = self._read_capability("network_history")
        found = (history["is_available"], history["detail"])
        if found != (False, detail):
            raise AssertionError(
                f"expected network history not to be available, with the detail {detail!r}, "
                f"found {history}"
            )

    def confirm_keeps_run_measures(self) -> None:
        _confirm_available(self._read_capability("run_measures"), "run measures")

    def confirm_reads_network_files(self) -> None:
        _confirm_available(self._read_capability("network_files"), "network files")

    def confirm_file_format_listed(
        self, file_format: str, title: str, framework: str, file_extension: str
    ) -> None:
        listed = self._find_format(file_format)
        found = (listed["title"], listed["framework"], listed["file_extension"])
        expected = (title, framework, file_extension)
        if found != expected:
            raise AssertionError(
                f"expected format {file_format!r} to be listed as (title, framework, file "
                f"extension) {expected}, found {found}"
            )

    def confirm_file_format_abilities(
        self, file_format: str, *, can_import: bool, can_export: bool
    ) -> None:
        listed = self._find_format(file_format)
        found = (listed["can_import"], listed["can_export"])
        if found != (can_import, can_export):
            raise AssertionError(
                f"expected format {file_format!r} to answer (can import, can export) "
                f"{(can_import, can_export)}, found {found}"
            )

    def _read_capability(self, name: str) -> dict[str, Any]:
        response = self._send("GET", "/capabilities")
        expect(response, httpx.codes.OK)
        capability: dict[str, Any] = response.json()[name]
        return capability

    def _find_format(self, file_format: str) -> dict[str, Any]:
        formats = self._read_capability("network_files")["formats"]
        matches = [listed for listed in formats if listed["format"] == file_format]
        if len(matches) != 1:
            raise AssertionError(
                f"expected the network files to list {file_format!r} once, found "
                f"{[listed['format'] for listed in formats]}"
            )
        found: dict[str, Any] = matches[0]
        return found


def _confirm_available(capability: dict[str, Any], name: str) -> None:
    if capability["is_available"] is not True:
        raise AssertionError(f"expected {name} to be available, found {capability}")
