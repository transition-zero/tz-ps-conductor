SOURCE = r"""
from enum import StrEnum

from pydantic import BaseModel, ConfigDict, Field, JsonValue, create_model
from tz_ps_workflow import step

LOOP = []
LOOP.append(LOOP)

DEEP = {}
for _ in range(300):
    DEEP = {"a": DEEP}


DEEP_MODEL = create_model("Level0", leaf=(float, 0.0))
for _index in range(1, 128):
    DEEP_MODEL = create_model(f"Level{_index}", inner=(DEEP_MODEL, ...))

FROZEN = ConfigDict(frozen=True)
WIDE_MODEL = create_model("Wide0", __config__=FROZEN, leaf=(float, 0.0))
for _index in range(1, 21):
    WIDE_MODEL = create_model(
        f"Wide{_index}", __config__=FROZEN, left=(WIDE_MODEL, ...), right=(WIDE_MODEL, ...)
    )

# Deferred, because building the validator refuses the name.
SURROGATE_FIELD = create_model(
    "SurrogateField", __config__=ConfigDict(defer_build=True), **{"\ud800": (float, 0.0)}
)


class Surrogate(StrEnum):
    OK = "ok"
    BAD = "\ud800"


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


@step(name="unreadable.surrogate_key", version=1)
def surrogate_key(value: float, held: dict[str, str] = {"\ud800": "x"}) -> float:
    return value


@step(name="unreadable.surrogate_enum", version=1)
def surrogate_enum(value: float, held: Surrogate = Surrogate.OK) -> float:
    return value


@step(name="unreadable.deep_default", version=1)
def deep_default(value: float, held: dict[str, JsonValue] = DEEP) -> float:
    return value


@step(name="unreadable.tuple_mapping", version=1)
def tuple_mapping(value: float, held: dict[str, tuple[int, int]] = {"a": (1, 2)}) -> float:
    return value


@step(name="unreadable.tuple_value_default", version=1)
def tuple_value_default(value: float, held: dict[str, JsonValue] = {"a": (1, 2)}) -> float:
    return value


@step(name="unreadable.nested_unknown_default", version=1)
def nested_unknown_default(value: float, held: list[complex] = []) -> float:
    return value


@step(
    name="unreadable.surrogate_label",
    version=1,
    label="\ud800",
    group="\ud800",
    description="\ud800",
)
def surrogate_label(value: float) -> float:
    return value


@step(name="unreadable.surrogate_name_\ud800", version=1)
def surrogate_name(value: float) -> float:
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


@step(name="unreadable.deep_model", version=1)
def deep_model(value: float, held: DEEP_MODEL | None = None) -> float:
    return value


@step(name="unreadable.wide_model", version=1)
def wide_model(value: float, held: WIDE_MODEL | None = None) -> WIDE_MODEL:
    return value


@step(name="unreadable.surrogate_field", version=1)
def surrogate_field(value: float, held: SURROGATE_FIELD | None = None) -> float:
    return value


@step(name="unreadable.number_label", version=1, label=17)
def number_label(value: float) -> float:
    return value


@step(name=17, version=1)
def number_name(value: float) -> float:
    return value


@step(name="unreadable.text_version", version="v1")
def text_version(value: float) -> float:
    return value


@step(name="unreadable.readable", version=1)
def readable(value: float, factor: float = 2.0) -> float:
    return value
"""

UNREADABLE_STEPS = (
    "raising",
    "surrogate",
    "surrogate_key",
    "surrogate_enum",
    "deep_default",
    "tuple_mapping",
    "reserved_key",
    "big_int",
    "nested_big_int",
    "circle",
    "tuple_value_default",
    "nested_unknown_default",
    "deep_model",
    "wide_model",
)

UNDESCRIBABLE_STEPS = (
    "surrogate_name",
    "surrogate_field",
    "number_label",
    "number_name",
    "text_version",
)
