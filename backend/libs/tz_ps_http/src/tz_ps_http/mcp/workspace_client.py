"""The ``_client`` module of the ``conductor`` package the server writes into its script
workspace. The server copies this file as it stands, and a script runs it on whatever
Python the user's machine holds: keep it to the standard library and to Python 3.9."""

from __future__ import annotations

import atexit
import itertools
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

MCP_PATH = "/api/mcp"
URL_VARIABLE = "CONDUCTOR_MCP_URL"
SERVER_FILE = "_server.json"
_PROTOCOL_VERSION = "2025-06-18"
# Longer than the longest wait a tool makes for a solve, an import or an export.
_TIMEOUT_SECONDS = 300
_MAX_NOTES = 20
_NOT_RUNNING = "Conductor does not answer at {url}: start Conductor, then run the script again"

_ids = itertools.count(1)
_notes: list[str] = []


class ToolRefusedError(Exception):
    """The server refused the call. The message is the server's reason."""


class ServerNotFoundError(Exception):
    pass


def get_url() -> str:
    """``URL_VARIABLE`` first, then the URL the server wrote beside this file, then the
    record a server writes once it listens, then the address the config gives."""
    configured = os.environ.get(URL_VARIABLE)
    if configured:
        return configured
    server = json.loads((Path(__file__).parent / SERVER_FILE).read_text("utf-8"))
    if server["url"] is not None:
        return str(server["url"])
    record = Path(server["served_url_record"])
    try:
        base = json.loads(record.read_text("utf-8"))["url"]
    except (OSError, ValueError, KeyError, TypeError):
        if server["configured_url"] is None:
            raise ServerNotFoundError(_NOT_RUNNING.format(url=record)) from None
        return str(server["configured_url"])
    return str(base).rstrip("/") + MCP_PATH


def run_tool(tool: str, arguments: dict[str, Any]) -> Any:
    """An argument that is None is left out, so the tool's own default applies."""
    url = get_url()
    if not url.startswith(("http://", "https://")):
        raise ServerNotFoundError(f"{url} is not an HTTP URL")
    request_id = next(_ids)
    body = {
        "jsonrpc": "2.0",
        "id": request_id,
        "method": "tools/call",
        "params": {
            "name": tool,
            "arguments": {key: value for key, value in arguments.items() if value is not None},
        },
    }
    request = urllib.request.Request(  # noqa: S310 - the scheme is checked above
        url,
        data=json.dumps(body).encode("utf-8"),
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": _PROTOCOL_VERSION,
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=_TIMEOUT_SECONDS) as answered:  # noqa: S310
            raw, kind = answered.read(), answered.headers.get("Content-Type", "")
    except urllib.error.HTTPError as error:
        raw, kind = error.read(), error.headers.get("Content-Type", "")
    except urllib.error.URLError as error:
        raise ServerNotFoundError(_NOT_RUNNING.format(url=url)) from error
    message = _find_message(raw.decode("utf-8", "replace"), kind, request_id)
    if "error" in message:
        raise ToolRefusedError(str(message["error"].get("message", message["error"])))
    result = message.get("result") or {}
    text = "".join(
        part.get("text", "") for part in result.get("content", []) if part.get("type") == "text"
    )
    if result.get("isError"):
        raise ToolRefusedError(text)
    answer = result.get("structuredContent")
    if answer is None:
        try:
            answer = json.loads(text)
        except ValueError:
            answer = text
    _add_notes(tool, answer)
    return answer


def _find_message(text: str, kind: str, request_id: int) -> dict[str, Any]:
    """The server streams its answer, so the response is the events of one call: the
    progress of a wait, then the message that carries the call's id."""
    candidates = (
        [line[5:].strip() for line in text.splitlines() if line.startswith("data:")]
        if "text/event-stream" in kind
        else [text]
    )
    for candidate in candidates:
        try:
            message = json.loads(candidate)
        except ValueError:
            continue
        if isinstance(message, dict) and message.get("id") == request_id:
            return message
    raise ToolRefusedError(f"the server gave no answer to the call: {text[:300]}")


def _add_notes(tool: str, answer: Any) -> None:
    """A warning and a ``*_detail`` are what the server says once about an answer and a
    script can drop without a trace, so they are kept for the end of the script."""
    if isinstance(answer, list):
        for item in answer:
            _add_notes(tool, item)
    if not isinstance(answer, dict):
        return
    for key, value in answer.items():
        if key == "warnings" and isinstance(value, list):
            for warning in value:
                _add_note(tool, "warning", warning)
        elif (
            key == "dropped_warnings"
            and value
            or key.endswith("_detail")
            and isinstance(value, str)
        ):
            _add_note(tool, key, value)
        else:
            _add_notes(tool, value)


def _add_note(tool: str, key: str, value: Any) -> None:
    note = f"{tool} {key}: {value if isinstance(value, str) else json.dumps(value)}"
    if note not in _notes:
        _notes.append(note)


@atexit.register
def _write_notes() -> None:
    if not _notes:
        return
    lines = ["Conductor notes on what this script called:"]
    lines += [f"- {note}" for note in _notes[:_MAX_NOTES]]
    if len(_notes) > _MAX_NOTES:
        lines.append(f"- and {len(_notes) - _MAX_NOTES} more")
    sys.stderr.write("\n".join(lines) + "\n")
