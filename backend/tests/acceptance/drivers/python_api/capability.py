from __future__ import annotations

_HTTP_ONLY = "the library has no capabilities read: only the server says what it can do"


class PythonCapabilityDriver:
    def confirm_keeps_history(self) -> None:
        raise NotImplementedError(_HTTP_ONLY)

    def confirm_keeps_no_history(self, detail: str) -> None:
        raise NotImplementedError(_HTTP_ONLY)

    def confirm_keeps_run_measures(self) -> None:
        raise NotImplementedError(_HTTP_ONLY)

    def confirm_reads_network_files(self) -> None:
        raise NotImplementedError(_HTTP_ONLY)

    def confirm_file_format_listed(
        self, file_format: str, title: str, framework: str, file_extension: str
    ) -> None:
        raise NotImplementedError(_HTTP_ONLY)

    def confirm_file_format_abilities(
        self, file_format: str, *, can_import: bool, can_export: bool
    ) -> None:
        raise NotImplementedError(_HTTP_ONLY)
