import json
import sys
from dataclasses import dataclass, field
from datetime import datetime


@dataclass(frozen=True)
class Request:
    suites: list[str]
    examined: dict[str, datetime]
    locked: set[str]
    last_change: dict[str, datetime]
    cap: int


@dataclass
class Choice:
    chosen: list[str] = field(default_factory=list)
    locked: list[str] = field(default_factory=list)
    unchanged: list[str] = field(default_factory=list)
    left_by_cap: list[str] = field(default_factory=list)


def main() -> None:
    try:
        request = parse_request(json.load(sys.stdin))
    except (json.JSONDecodeError, KeyError, TypeError, ValueError) as error:
        sys.exit(f"choose.py: bad input: {error!r}")
    print(json.dumps(vars(choose(request))))


def parse_request(document: dict) -> Request:
    return Request(
        suites=list(document["suites"]),
        examined=parse_dates(document.get("examined", {})),
        locked=set(document.get("locked", [])),
        last_change=parse_dates(document.get("last_change", {})),
        cap=int(document["cap"]),
    )


def parse_dates(dates: dict[str, str]) -> dict[str, datetime]:
    return {name: parse_date(value) for name, value in dates.items()}


def parse_date(value: str) -> datetime:
    date = datetime.fromisoformat(value)
    if date.tzinfo is None:
        raise ValueError(f"{value} has no time zone")
    return date


def choose(request: Request) -> Choice:
    choice = Choice()
    for suite in sort_suites(request):
        if suite in request.locked:
            choice.locked.append(suite)
        elif is_unchanged(suite, request):
            choice.unchanged.append(suite)
        elif len(choice.chosen) < request.cap:
            choice.chosen.append(suite)
        else:
            choice.left_by_cap.append(suite)
    return choice


def sort_suites(request: Request) -> list[str]:
    return sorted(request.suites, key=lambda suite: examined_rank(suite, request))


def examined_rank(suite: str, request: Request) -> tuple[bool, datetime | None]:
    date = request.examined.get(suite)
    return (date is not None, date)


def is_unchanged(suite: str, request: Request) -> bool:
    examined = request.examined.get(suite)
    changed = request.last_change.get(suite.split("/")[0])
    return examined is not None and changed is not None and changed <= examined


if __name__ == "__main__":
    main()
