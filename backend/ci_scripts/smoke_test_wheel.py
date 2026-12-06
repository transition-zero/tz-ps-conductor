"""Install the built wheel into a fresh virtualenv, serve it with MCP on, and check it answers.

uv run python ci_scripts/smoke_test_wheel.py build/release/dist
"""

from __future__ import annotations

import argparse
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import venv
from collections.abc import Sequence
from pathlib import Path

_STARTUP_TIMEOUT_SECONDS = 120.0
_INSTALL_TIMEOUT_SECONDS = 600.0
_POLL_SECONDS = 0.5


class SmokeTestError(Exception):
    pass


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("dist", type=Path, help="the directory holding the one wheel")
    args = parser.parse_args(argv)
    try:
        smoke_test(find_wheel(args.dist))
    except SmokeTestError as exc:
        print(f"smoke test failed: {exc}", file=sys.stderr)
        return 1
    print("smoke test passed")
    return 0


def find_wheel(dist: Path) -> Path:
    wheels = sorted(dist.glob("*.whl"))
    if len(wheels) != 1:
        raise SmokeTestError(f"expected one wheel in {dist}, found {len(wheels)}")
    return wheels[0].resolve()


def smoke_test(wheel: Path) -> None:
    with tempfile.TemporaryDirectory(prefix="tz-ps-smoke-") as scratch:
        home = Path(scratch)
        bin_dir = _install(wheel, home / "venv")
        _turn_mcp_on(home)
        port = _find_free_port()
        log = home / "serve.log"
        with log.open("w", encoding="utf-8") as output:
            server = subprocess.Popen(
                [str(bin_dir / "tz-ps-conductor"), "serve", "--no-open"]
                + ["--root", str(home / "root"), "--port", str(port)],
                cwd=home,
                env=_isolated_environment(home),
                stdout=output,
                stderr=subprocess.STDOUT,
            )
            try:
                _check_server(server, f"http://127.0.0.1:{port}", _wheel_version(wheel))
            except SmokeTestError:
                print(log.read_text(encoding="utf-8"), file=sys.stderr)
                raise
            finally:
                server.terminate()
                server.wait(timeout=30)


def _install(wheel: Path, location: Path) -> Path:
    venv.create(location, with_pip=True)
    bin_dir = location / ("Scripts" if os.name == "nt" else "bin")
    print(f"installing {wheel.name} into a fresh virtualenv", flush=True)
    try:
        subprocess.run(
            [str(bin_dir / "python"), "-m", "pip", "install", "-q", str(wheel)],
            check=True,
            timeout=_INSTALL_TIMEOUT_SECONDS,
        )
    except subprocess.TimeoutExpired as exc:
        raise SmokeTestError(f"installing {wheel.name} timed out after {exc.timeout:.0f}s") from exc
    return bin_dir


def _turn_mcp_on(home: Path) -> None:
    config = home / "tz-ps-conductor" / "config.json"
    config.parent.mkdir()
    config.write_text(json.dumps({"mcp": {"enabled": True}}), encoding="utf-8")


def _isolated_environment(home: Path) -> dict[str, str]:
    """`serve --root` refuses to run while TZ_PS_CONDUCTOR_CONFIG is set, and lays itself over
    `~/tz-ps-conductor/config.json`, so both are kept from the developer's machine."""
    environment = {
        key: value for key, value in os.environ.items() if key != "TZ_PS_CONDUCTOR_CONFIG"
    }
    environment["HOME"] = str(home)
    environment["USERPROFILE"] = str(home)
    return environment


def _find_free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port: int = probe.getsockname()[1]
        return port


def _wheel_version(wheel: Path) -> str:
    return wheel.name.split("-")[1]


def _check_server(server: subprocess.Popen[bytes], base_url: str, version: str) -> None:
    _wait_until_serving(server, f"{base_url}/api/projects")
    content_type, body = _get(f"{base_url}/")
    if not content_type.startswith("text/html"):
        raise SmokeTestError(f"/ answered {content_type!r}, not the index: {body[:200]!r}")
    print("/ serves the frontend's index", flush=True)
    content_type, body = _get(f"{base_url}/api/projects")
    if not content_type.startswith("application/json"):
        raise SmokeTestError(f"/api/projects answered {content_type!r}: {body[:200]!r}")
    print("/api/projects answers", flush=True)
    _, body = _get(f"{base_url}/api/version")
    served = json.loads(body)
    if served["version"] != version:
        raise SmokeTestError(f"/api/version answered {served}, not version {version}")
    print(f"/api/version serves {version} on the {served['channel']} channel", flush=True)
    content_type, body = _post(f"{base_url}/api/mcp", _MCP_INITIALIZE)
    if not _answers_initialize(content_type, body):
        raise SmokeTestError(f"/api/mcp did not answer initialize: {body[:200]!r}")
    print("/api/mcp answers initialize", flush=True)


_MCP_INITIALIZE = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
        "protocolVersion": "2025-06-18",
        "capabilities": {},
        "clientInfo": {"name": "smoke-test", "version": "0"},
    },
}


def _answers_initialize(content_type: str, body: str) -> bool:
    """The endpoint may answer as JSON or as server-sent events, one message per ``data:``."""
    if content_type.startswith("text/event-stream"):
        texts = [line[len("data:") :] for line in body.splitlines() if line.startswith("data:")]
    else:
        texts = [body]
    for text in texts:
        try:
            message = json.loads(text)
        except json.JSONDecodeError:
            continue
        if (
            isinstance(message, dict)
            and message.get("id") == _MCP_INITIALIZE["id"]
            and isinstance(message.get("result"), dict)
            and "serverInfo" in message["result"]
        ):
            return True
    return False


def _wait_until_serving(server: subprocess.Popen[bytes], url: str) -> None:
    deadline = time.monotonic() + _STARTUP_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if server.poll() is not None:
            raise SmokeTestError(f"tz-ps-conductor serve exited with {server.returncode}")
        try:
            _get(url)
            return
        except _NotListening:
            time.sleep(_POLL_SECONDS)
    raise SmokeTestError(f"nothing answered {url} within {_STARTUP_TIMEOUT_SECONDS:.0f}s")


class _NotListening(Exception):
    pass


def _get(url: str) -> tuple[str, str]:
    return _open(urllib.request.Request(url))


def _post(url: str, payload: object) -> tuple[str, str]:
    return _open(
        urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json, text/event-stream",
            },
            method="POST",
        )
    )


def _open(request: urllib.request.Request) -> tuple[str, str]:
    url = request.full_url
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.headers.get("Content-Type", ""), response.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        raise SmokeTestError(f"{url} answered {exc.code}") from exc
    except (urllib.error.URLError, ConnectionError) as exc:
        raise _NotListening(url) from exc


if __name__ == "__main__":
    sys.exit(main())
