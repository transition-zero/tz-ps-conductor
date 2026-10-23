import hashlib
import json
import math
import re
from collections.abc import Hashable
from typing import Any, override

import yaml
from tz_ps_models.values import normalise_extended_float

# Calliope reads its maths with ruamel.yaml's YAML 1.2 safe loader. PyYAML resolves
# plain scalars by YAML 1.1, where `1e6` is a string and `on` is True, so the bool, int
# and float rules are replaced by ruamel's YAML 1.2 ones.
_YAML_1_2_RESOLVERS = (
    (
        "tag:yaml.org,2002:bool",
        re.compile(r"^(?:true|True|TRUE|false|False|FALSE)$"),
        list("tTfF"),
    ),
    (
        "tag:yaml.org,2002:float",
        re.compile(
            r"""^(?:
             [-+]?(?:[0-9][0-9_]*)\.[0-9_]*(?:[eE][-+]?[0-9]+)?
            |[-+]?(?:[0-9][0-9_]*)(?:[eE][-+]?[0-9]+)
            |[-+]?\.[0-9_]+(?:[eE][-+][0-9]+)?
            |[-+]?\.(?:inf|Inf|INF)
            |\.(?:nan|NaN|NAN))$""",
            re.X,
        ),
        list("-+0123456789."),
    ),
    (
        "tag:yaml.org,2002:int",
        re.compile(
            r"""^(?:[-+]?0b[0-1_]+
            |[-+]?0o?[0-7_]+
            |[-+]?[0-9_]+
            |[-+]?0x[0-9a-fA-F_]+)$""",
            re.X,
        ),
        list("-+0123456789"),
    ),
)
_REPLACED_TAGS = {tag for tag, _, _ in _YAML_1_2_RESOLVERS}
_INT_BASES = {"0b": 2, "0o": 8, "0x": 16}


class MathContentError(ValueError):
    pass


class _CalliopeLoader(yaml.SafeLoader):
    # ruamel.yaml, which Calliope reads with, refuses a repeated key where PyYAML keeps
    # the last value. A merge key is skipped: ruamel lets an explicit key override it.
    @override
    def construct_mapping(self, node: yaml.MappingNode, deep: bool = False) -> dict[Any, Any]:
        seen: set[Any] = set()
        for key_node, _ in node.value:
            if key_node.tag == "tag:yaml.org,2002:merge":
                continue
            key = self.construct_object(key_node, deep=True)
            if isinstance(key, Hashable):
                if key in seen:
                    raise yaml.constructor.ConstructorError(
                        "while constructing a mapping",
                        node.start_mark,
                        f"found duplicate key {key!r}",
                        key_node.start_mark,
                    )
                seen.add(key)
        return super().construct_mapping(node, deep=deep)


_CalliopeLoader.yaml_implicit_resolvers = {
    first: [(tag, regexp) for tag, regexp in resolvers if tag not in _REPLACED_TAGS]
    for first, resolvers in yaml.SafeLoader.yaml_implicit_resolvers.items()
}
for _tag, _regexp, _first in _YAML_1_2_RESOLVERS:
    _CalliopeLoader.add_implicit_resolver(_tag, _regexp, _first)


def _construct_int(loader: yaml.SafeLoader, node: yaml.ScalarNode) -> int:
    # A leading zero with no `o` is decimal in YAML 1.2, where PyYAML reads it as octal.
    value = str(loader.construct_scalar(node)).replace("_", "")
    sign = -1 if value.startswith("-") else 1
    digits = value.lstrip("+-")
    base = _INT_BASES.get(digits[:2], 10)
    return sign * int(digits[2:] if base != 10 else digits, base)


_CalliopeLoader.add_constructor("tag:yaml.org,2002:int", _construct_int)


def load_calliope_yaml(text: str) -> Any:
    try:
        return yaml.load(text, Loader=_CalliopeLoader)
    except RecursionError as error:
        raise yaml.constructor.ConstructorError(
            None, None, "the YAML is nested too deeply to read", None
        ) from error


def _canonical(content: Any) -> Any:
    if isinstance(content, dict):
        expanded: dict[str, Any] = {}
        for key, value in content.items():
            _set_nested(expanded, str(key), _canonical(value))
        return expanded
    if isinstance(content, list):
        return [_canonical(value) for value in content]
    if isinstance(content, float) and not math.isfinite(content):
        return normalise_extended_float(content)
    return content


def _set_nested(target: dict[str, Any], key: str, value: Any) -> None:
    """Set ``key`` as Calliope's ``AttrDict.set_key`` does: a dotted key is a path into
    nested mappings, and a mapping set where one exists is merged into it."""
    head, dot, rest = key.partition(".")
    if dot:
        held = target.get(head)
        if held is not None and not isinstance(held, dict):
            raise MathContentError(
                f"cannot set {key!r}: {head!r} holds a value that is not a mapping"
            )
        if held is None:
            target[head] = {}
        _set_nested(target[head], rest, value)
    elif isinstance(value, dict) and isinstance(target.get(head), dict):
        for inner, inner_value in value.items():
            _set_nested(target[head], inner, inner_value)
    else:
        target[head] = value


def hash_math_content(content: Any) -> str:
    """sha256 of the content's canonical JSON, with a non-finite float as its sentinel
    string and dotted keys expanded, so the hash does not depend on the file's layout or
    comments, nor on whether Calliope has already expanded the keys, as it has in a
    NetCDF file's maths."""
    canonical = json.dumps(_canonical(content), sort_keys=True, separators=(",", ":"))
    return "sha256:" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()
