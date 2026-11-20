from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from tests.acceptance.drivers.interfaces import CapabilityDriver
    from tests.acceptance.dsl.root import Dsl

_ABILITIES = {
    "can import and export": (True, True),
    "can neither import nor export": (False, False),
}


class CapabilityDsl:
    def __init__(self, root: Dsl) -> None:
        self._root = root

    @property
    def _driver(self) -> CapabilityDriver:
        return self._root.drivers.capability

    def confirm_keeps_history(self) -> None:
        self._driver.confirm_keeps_history()

    def confirm_keeps_no_history(self, detail: str) -> None:
        self._driver.confirm_keeps_no_history(detail)

    def confirm_keeps_run_measures(self) -> None:
        self._driver.confirm_keeps_run_measures()

    def confirm_reads_network_files(self) -> None:
        self._driver.confirm_reads_network_files()

    def confirm_file_format_listed(
        self, file_format: str, title: str, framework: str, file_extension: str
    ) -> None:
        self._driver.confirm_file_format_listed(file_format, title, framework, file_extension)

    def confirm_file_format_abilities(self, file_format: str, abilities: str) -> None:
        can_import, can_export = _ABILITIES[abilities]
        self._driver.confirm_file_format_abilities(
            file_format, can_import=can_import, can_export=can_export
        )
