from __future__ import annotations

from pathlib import Path

from tz_ps_http.mcp.errors import PathOutsideImportFolderError


def validate_path_in_folder(path: str, folder: Path) -> Path:
    """A relative ``path`` is read from ``folder``. Resolves links and ``..`` before the
    check, and opens nothing, so a path that leads outside ``folder`` is refused before
    any read."""
    resolved_folder = folder.expanduser().resolve()
    resolved = (resolved_folder / Path(path).expanduser()).resolve()
    if not resolved.is_relative_to(resolved_folder):
        raise PathOutsideImportFolderError(path, resolved_folder)
    return resolved
