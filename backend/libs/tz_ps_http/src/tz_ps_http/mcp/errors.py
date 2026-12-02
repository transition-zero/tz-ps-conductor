from __future__ import annotations

from pathlib import Path


class McpError(Exception):
    """Every refusal a tool answers as a tool error, with this message, rather than as a
    protocol error."""


class TimeAxisError(McpError): ...


class PathOutsideImportFolderError(McpError):
    def __init__(self, path: str, folder: Path) -> None:
        super().__init__(f"{path} is not inside the import folder {folder}")


class UnreadableImportFileError(McpError):
    def __init__(self, path: Path) -> None:
        super().__init__(f"this server cannot read {path}; check the file's permissions")


class EmptySeriesError(McpError):
    def __init__(self, type_name: str, attribute: str, component: str) -> None:
        super().__init__(
            f"{type_name} {component!r} {attribute} has no values; send one value for each "
            "timestep, or null to remove the series"
        )


class DuplicateSeriesError(McpError):
    def __init__(self, type_name: str, attribute: str, component: str) -> None:
        super().__init__(f"{type_name} {component!r} {attribute} is named more than once")


class UnknownImportFileTypeError(McpError):
    def __init__(self, path: Path, framework: str, extensions: list[str]) -> None:
        super().__init__(
            f"{path.name} is not a {framework} file this server can import; it takes "
            f"{', '.join(extensions) or 'no file type'}"
        )


class StaleVersionError(McpError):
    def __init__(self, network: str, expected: str, current: str) -> None:
        super().__init__(
            f"network {network!r} is at version {current}, not {expected}; read what changed "
            f"with compare_versions, then send expected_version_id {current}"
        )


class UncopiedValueError(McpError):
    def __init__(self, attribute: str, reason: str) -> None:
        super().__init__(f"{attribute} cannot be copied, because {reason}")
