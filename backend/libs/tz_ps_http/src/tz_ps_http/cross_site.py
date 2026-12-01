from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass
from enum import Enum
from urllib.parse import urlsplit

from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp, Receive, Scope, Send

from tz_ps_http.config import HttpServerConfig

# Exactly these names, not the whole 127.0.0.0/8 range: a rebinding attack can point a
# domain at any address in it.
LOOPBACK_NAMES = ("127.0.0.1", "localhost", "::1")
_SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
_DEFAULT_PORT = {"http": 80, "https": 443}

_Origin = tuple[str, str, int]


class RefusalKind(Enum):
    MISDIRECTED = "misdirected"
    CROSS_SITE = "cross-site"


@dataclass(frozen=True)
class Refusal:
    kind: RefusalKind
    detail: str


def is_loopback_host(host: str) -> bool:
    return host.strip("[]") in LOOPBACK_NAMES


@dataclass(frozen=True)
class CrossSitePolicy:
    """``hosts`` are the names a ``Host`` header may carry, on any port. A write is taken
    from an origin in ``origins``, from a loopback origin when ``trusts_loopback``, or
    from a client that sends no ``Origin`` and does not say it is cross-site."""

    hosts: frozenset[str]
    origins: frozenset[_Origin]
    trusts_loopback: bool

    def find_refusal(self, method: str, headers: Iterable[tuple[bytes, bytes]]) -> Refusal | None:
        values = _build_header_values(headers)
        host = values.get("host", [])
        if len(host) != 1 or _as_host_name(host[0]) not in self.hosts:
            return Refusal(
                RefusalKind.MISDIRECTED,
                f"this server does not answer for the host {', '.join(host) or '(none)'!r}",
            )
        if method in _SAFE_METHODS:
            return None
        origin = values.get("origin", [])
        # Refused outright, so a check that read only the first copy could not be passed
        # by a trusted copy placed ahead of the real one.
        if len(origin) > 1:
            return Refusal(RefusalKind.CROSS_SITE, "the request carries more than one Origin")
        if origin:
            if self._is_trusted(_as_origin(origin[0])):
                return None
            return Refusal(
                RefusalKind.CROSS_SITE, f"this server takes no change from the origin {origin[0]!r}"
            )
        if "cross-site" in values.get("sec-fetch-site", []):
            return Refusal(RefusalKind.CROSS_SITE, "this server takes no change from another site")
        return None

    def _is_trusted(self, origin: _Origin | None) -> bool:
        if origin is None:
            return False
        return origin in self.origins or (self.trusts_loopback and origin[1] in LOOPBACK_NAMES)


def build_cross_site_policy(config: HttpServerConfig) -> CrossSitePolicy | None:
    """None, so no check, for a server bound to another address with no
    ``allowed_hosts``: its ``Host`` is whatever name the proxy in front of it uses."""
    hosts = {name for entry in config.allowed_hosts if (name := _as_host_name(entry))}
    loopback = is_loopback_host(config.host)
    if loopback:
        hosts.update(LOOPBACK_NAMES)
    elif not hosts:
        return None
    origins = {origin for entry in config.allowed_origins if (origin := _as_origin(entry))}
    return CrossSitePolicy(
        hosts=frozenset(hosts), origins=frozenset(origins), trusts_loopback=loopback
    )


class CrossSiteMiddleware:
    """Refuses before the app reads the body, so a refused upload stages nothing."""

    def __init__(
        self,
        app: ASGIApp,
        *,
        policy: CrossSitePolicy,
        refuse: Callable[[Request, Refusal], Response],
    ) -> None:
        self._app = app
        self._policy = policy
        self._refuse = refuse

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            refusal = self._policy.find_refusal(scope["method"], scope["headers"])
            if refusal is not None:
                await self._refuse(Request(scope), refusal)(scope, receive, send)
                return
        await self._app(scope, receive, send)


def _build_header_values(headers: Iterable[tuple[bytes, bytes]]) -> dict[str, list[str]]:
    values: dict[str, list[str]] = {}
    for name, value in headers:
        values.setdefault(name.decode("latin-1").lower(), []).append(value.decode("latin-1"))
    return values


def _as_host_name(value: str) -> str | None:
    """The lower-case name in a ``Host`` header, without brackets or port. Names are
    compared whole, so ``localhost.evil.example`` is not ``localhost``."""
    if value.startswith("["):
        name, bracket, rest = value[1:].partition("]")
        if not bracket or ":" not in name:
            return None
    else:
        name, colon, port = value.partition(":")
        rest = colon + port
    if rest and not (rest.startswith(":") and rest[1:].isascii() and rest[1:].isdigit()):
        return None
    return name.lower() or None


def _as_origin(value: str) -> _Origin | None:
    """None for ``null`` and for anything that is not a bare scheme, host and port."""
    if value != value.strip() or any(character in value for character in "\t\r\n"):
        return None
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError:
        return None
    if (
        parts.scheme not in _DEFAULT_PORT
        or not parts.hostname
        or parts.username is not None
        or parts.password is not None
        or parts.path
        or parts.query
        or parts.fragment
        or value.endswith(("?", "#"))
    ):
        return None
    return parts.scheme, parts.hostname, port or _DEFAULT_PORT[parts.scheme]
