from __future__ import annotations

from pathlib import Path


class McpError(Exception):
    """Every refusal a tool answers as a tool error, with this message, rather than as a
    protocol error."""


class TimeAxisError(McpError): ...


class PathOutsideImportFolderError(McpError):
    def __init__(self, path: str, folder: Path) -> None:
        super().__init__(f"{path} is not inside the import folder {folder}")


class UnknownImportFileTypeError(McpError):
    def __init__(self, path: Path, framework: str, extensions: list[str]) -> None:
        super().__init__(
            f"{path.name} is not a {framework} file this server can import; it takes "
            f"{', '.join(extensions) or 'no file type'}"
        )
