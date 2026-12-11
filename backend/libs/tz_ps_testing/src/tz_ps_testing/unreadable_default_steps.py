SOURCE = r"""
from pydantic import BaseModel, Field
from tz_ps_workflow import step

LOOP = []
LOOP.append(LOOP)


def _explode():
    raise RuntimeError("no default")


class Flaky(BaseModel):
    items: list[str] = Field(default_factory=_explode)


@step(name="unreadable.raising", version=1)
def raising(value: float, held: Flaky = Flaky(items=["a"])) -> float:
    return value


@step(name="unreadable.surrogate", version=1)
def surrogate(value: float, held: str = "\ud800") -> float:
    return value


@step(name="unreadable.reserved_key", version=1)
def reserved_key(value: float, held: dict[str, str] = {"$var": "x"}) -> float:
    return value


@step(name="unreadable.big_int", version=1)
def big_int(value: float, held: int = 2**53) -> float:
    return value


@step(name="unreadable.nested_big_int", version=1)
def nested_big_int(value: float, held: list[int] = [1, 2**60]) -> float:
    return value


@step(name="unreadable.circle", version=1)
def circle(value: float, held: list[str] = LOOP) -> float:
    return value


@step(name="unreadable.readable", version=1)
def readable(value: float, factor: float = 2.0) -> float:
    return value
"""

UNREADABLE_STEPS = (
    "raising",
    "surrogate",
    "reserved_key",
    "big_int",
    "nested_big_int",
    "circle",
)
