from __future__ import annotations

import json
import keyword
import logging
import os
import shutil
from collections.abc import Mapping
from dataclasses import dataclass
from importlib.resources import files
from pathlib import Path
from typing import Any

import anyio
from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import MCPServerError
from mcp.types import InputRequiredResult, Tool
from tz_ps_models import Framework

from tz_ps_http.mcp.reference_resources import EXPRESSIONS_URI, FRAMEWORKS_URI
from tz_ps_http.mcp.workspace_client import SERVER_FILE, URL_VARIABLE

logger = logging.getLogger(__name__)

PACKAGE_NAME = "conductor"
DOCS_FOLDER_NAME = "docs"
_URI_SCHEME = "conductor://"
_EXTENSIONS = {"application/json": ".json", "text/plain": ".txt"}
_FRAMEWORK_RESOURCES = ("guide", "methods", "constraint-vocabulary", "component-types")
_EXPRESSION_RESOURCES = ("grammar", "functions", "examples")

_README = """\
# Conductor script workspace

The Conductor server writes this folder again at each start. Keep no file of your own here.

## `{package}`

A Python package with one function for each tool of the Conductor MCP server. Put this
folder on `PYTHONPATH`, then `import {package}`. The package needs only the standard
library of Python 3.9 or later.

- `ls {package}` lists the functions. Each one is a module of its own, and its docstring is
  the tool's description and arguments.
- A function takes the tool's arguments as keyword arguments, and returns the tool's
  answer as a dict.
- A refusal raises `{package}.ToolRefusedError` with the server's reason.
- When the script ends, the package prints to stderr each warning and each detail the
  server gave, so that a script cannot lose one.
- The package finds the server by itself. `{url_variable}` names another MCP URL.

## `{docs}`

The reference resources of the server, as files: for each framework its guide, solve
methods, constraint vocabulary and component types, and the grammar, the functions and
examples of the expression language.
"""


@dataclass(frozen=True)
class Workspace:
    """``url`` is the MCP URL when it is known before the server listens, as on MCP's own
    port. None has a script read ``served_url_record``, which the desktop server writes
    once it listens, and then ``configured_url``, where the config says the API listens;
    that is None when the config asks the OS for a port."""

    folder: Path
    served_url_record: Path
    url: str | None = None
    configured_url: str | None = None


def write_workspace_or_warn(server: MCPServer, workspace: Workspace) -> None:
    """For a thread of its own: listing the solve methods the first time takes seconds.
    The workspace only helps a client that runs scripts, so a failure must not stop a
    server whose tools work."""
    try:
        anyio.run(write_workspace, server, workspace)
    except (OSError, MCPServerError) as exc:
        logger.warning("the script workspace %s was not written: %s", workspace.folder, exc)


async def write_workspace(server: MCPServer, workspace: Workspace) -> None:
    """Builds beside the folder and swaps, so a script never imports half a package."""
    built = workspace.folder.with_name(f"{workspace.folder.name}.tmp")
    shutil.rmtree(built, ignore_errors=True)
    built.mkdir(parents=True)
    _write_package(built / PACKAGE_NAME, await server.list_tools(), workspace)
    for uri in _list_reference_uris():
        await _write_resource(server, uri, built / DOCS_FOLDER_NAME)
    (built / "README.md").write_text(
        _README.format(package=PACKAGE_NAME, docs=DOCS_FOLDER_NAME, url_variable=URL_VARIABLE),
        encoding="utf-8",
    )
    shutil.rmtree(workspace.folder, ignore_errors=True)
    os.replace(built, workspace.folder)


def _write_package(package: Path, tools: list[Tool], workspace: Workspace) -> None:
    package.mkdir()
    client = files("tz_ps_http.mcp").joinpath("workspace_client.py").read_text("utf-8")
    (package / "_client.py").write_text(client, encoding="utf-8")
    (package / SERVER_FILE).write_text(
        json.dumps(
            {
                "url": workspace.url,
                "served_url_record": str(workspace.served_url_record),
                "configured_url": workspace.configured_url,
            }
        ),
        encoding="utf-8",
    )
    for tool in tools:
        (package / f"{tool.name}.py").write_text(build_tool_module(tool), encoding="utf-8")
    exports = "".join(f"from {PACKAGE_NAME}.{tool.name} import {tool.name}\n" for tool in tools)
    (package / "__init__.py").write_text(
        f"from {PACKAGE_NAME}._client import ToolRefusedError, ServerNotFoundError\n{exports}",
        encoding="utf-8",
    )


def build_tool_module(tool: Tool) -> str:
    """Every argument is a keyword, the required ones first. An optional one defaults to
    None, which the client leaves out of the call."""
    properties: Mapping[str, Mapping[str, Any]] = tool.input_schema.get("properties", {})
    required = [name for name in properties if name in tool.input_schema.get("required", [])]
    optional = [name for name in properties if name not in required]
    unusable = [name for name in (tool.name, *properties) if keyword.iskeyword(name)]
    if unusable:
        raise ValueError(f"{tool.name} names {unusable}, which Python keeps for itself")
    lines = [(tool.description or "").strip(), "", "Arguments:"]
    lines += [
        f"    {_build_argument_text(name, properties[name], 'required')}" for name in required
    ]
    lines += [
        f"    {_build_argument_text(name, properties[name], 'optional')}" for name in optional
    ]
    definitions: Mapping[str, Mapping[str, Any]] = tool.input_schema.get("$defs", {})
    if definitions:
        lines += ["", "Shapes named above:"]
        lines += [f"    {_build_shape_text(name, shape)}" for name, shape in definitions.items()]
    docstring = "\n".join(lines).replace("\\", "\\\\").replace('"""', "'''")
    signature = ", ".join(["*", *required, *(f"{name}=None" for name in optional)])
    arguments = ", ".join(f'"{name}": {name}' for name in properties)
    return (
        f"from {PACKAGE_NAME}._client import run_tool\n\n\n"
        f"def {tool.name}({signature if properties else ''}):\n"
        f'    """{docstring}\n    """\n'
        f'    return run_tool("{tool.name}", {{{arguments}}})\n'
    )


def _build_argument_text(name: str, schema: Mapping[str, Any], need: str) -> str:
    description = str(schema.get("description", "")).strip()
    return f"{name} ({_build_type_text(schema)}, {need}). {description}".rstrip()


def _build_shape_text(name: str, shape: Mapping[str, Any]) -> str:
    fields = ", ".join(
        f"{field}: {_build_type_text(schema)}"
        for field, schema in shape.get("properties", {}).items()
    )
    return f"{name}: {{{fields}}}; required: {shape.get('required', [])}"


def _build_type_text(schema: Mapping[str, Any]) -> str:
    if "anyOf" in schema:
        return " | ".join(_build_type_text(part) for part in schema["anyOf"])
    if "enum" in schema:
        return " | ".join(repr(value) for value in schema["enum"])
    if "$ref" in schema:
        return str(schema["$ref"]).rsplit("/", 1)[-1]
    kind = str(schema.get("type", "object"))
    if kind == "array":
        return f"list[{_build_type_text(schema.get('items', {}))}]"
    return kind


def _list_reference_uris() -> list[str]:
    uris = [f"{EXPRESSIONS_URI}/{name}" for name in _EXPRESSION_RESOURCES]
    for name in Framework.list_framework_names():
        framework = f"{FRAMEWORKS_URI}/{name}"
        uris += [f"{framework}/{resource}" for resource in _FRAMEWORK_RESOURCES]
        uris += [
            f"{framework}/component-types/{declared.url_token}"
            for declared in Framework.get(name).component_types
        ]
    return uris


async def _write_resource(server: MCPServer, uri: str, docs: Path) -> None:
    """A JSON resource is one line as the server sends it; a file is indented, so that
    ``grep`` and ``head`` answer a part of it."""
    read = await server.read_resource(uri)
    if isinstance(read, InputRequiredResult):
        return
    for held in read:
        text = held.content if isinstance(held.content, str) else held.content.decode("utf-8")
        if held.mime_type == "application/json":
            text = json.dumps(json.loads(text), indent=1)
        file = (
            docs / f"{uri.removeprefix(_URI_SCHEME)}{_EXTENSIONS[held.mime_type or 'text/plain']}"
        )
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")
