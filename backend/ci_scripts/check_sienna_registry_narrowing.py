"""Refuse a Sienna registry bump that makes stored data unreadable.

A stored network holds each modelled type's attributes as the schema describes them, so a
bump that accepts less than before breaks a network written before it:

  - a removed modelled type or attribute, or one newly required;
  - a lost value type, enum value or `oneOf`/`anyOf` branch, at any depth, through the
    definitions an attribute reaches;
  - a raised minimum or lowered maximum, or a new pattern or format;
  - a changed unit: a stored number would be read in another unit;
  - a reference that accepts fewer target types.

A removed output is reported but does not block: no stored input holds it. A changed
keyword the check does not know stops the bump too, because guessing is worse than
saying so.

Usage:
    uv run python ci_scripts/check_sienna_registry_narrowing.py                     # origin/main
    uv run python ci_scripts/check_sienna_registry_narrowing.py --require-baseline  # CI
    uv run python ci_scripts/check_sienna_registry_narrowing.py A.json B.json
"""

from __future__ import annotations

import json
import subprocess
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parent.parent
ARTEFACT = Path("backend/libs/tz_ps_sienna/src/tz_ps_sienna/registry/sienna.gen.json")
BASE_REF = "origin/main"

_ANNOTATIONS = frozenset(
    {
        "$comment",
        "default",
        "deprecated",
        "description",
        "discriminator",
        "examples",
        "title",
        "x-quantity",
    }
)
_UNITS = frozenset({"x-unit", "x-unit-base", "x-unit-discriminator", "x-units"})
_LOWER_BOUNDS = ("minimum", "exclusiveMinimum", "minLength", "minItems", "minProperties")
_UPPER_BOUNDS = ("maximum", "exclusiveMaximum", "maxLength", "maxItems", "maxProperties")
_COMPARED = frozenset(
    {
        "$ref",
        "type",
        "enum",
        "const",
        "items",
        "properties",
        "required",
        "additionalProperties",
        "oneOf",
        "anyOf",
        "pattern",
        "format",
        *_LOWER_BOUNDS,
        *_UPPER_BOUNDS,
    }
)

Document = Mapping[str, Any]


class _Comparison:
    """Walks one attribute's old and new schema side by side, resolving each through
    its own artefact's definitions."""

    def __init__(self, before: Document, after: Document, where: str) -> None:
        self._before = before.get("definitions", {})
        self._after = after.get("definitions", {})
        self._where = where
        self._seen: set[tuple[str, str]] = set()
        self.findings: list[str] = []

    def _flag(self, label: str, path: str, reason: str) -> None:
        self.findings.append(f"{label:<9} {self._where}{path}: {reason}")

    def _resolve(self, node: Any, definitions: Mapping[str, Any]) -> Any:
        # The keys beside a $ref, such as a property's x-units, constrain it as much as the
        # definition does, so they are laid over it rather than dropped.
        while isinstance(node, dict) and "$ref" in node:
            siblings = {key: value for key, value in node.items() if key != "$ref"}
            target = definitions.get(str(node["$ref"]).removeprefix("#/definitions/"), {})
            node = {**target, **siblings} if isinstance(target, dict) else target
        return node

    def compare(self, old: Any, new: Any, path: str = "") -> None:
        key = (json.dumps(old, sort_keys=True), json.dumps(new, sort_keys=True))
        if key in self._seen:
            return
        self._seen.add(key)
        old = self._resolve(old, self._before)
        new = self._resolve(new, self._after)
        if not isinstance(old, dict) or not isinstance(new, dict):
            if old != new:
                self._flag("UNKNOWN", path, "the schema changed shape")
            return
        self._compare_types(old, new, path)
        self._compare_values(old, new, path)
        self._compare_bounds(old, new, path)
        self._compare_units(old, new, path)
        self._compare_objects(old, new, path)
        self._compare_branches(old, new, path)
        self._compare_unknown(old, new, path)

    def _compare_types(self, old: dict[str, Any], new: dict[str, Any], path: str) -> None:
        if "type" not in new:
            return
        before, after = _find_types(old), _find_types(new)
        if before is None:
            self._flag("NARROWED", path, f"now accepts only {sorted(after)}")
            return
        if "number" in after:
            after = after | {"integer"}
        lost = before - after
        if lost:
            self._flag("NARROWED", path, f"no longer accepts {sorted(lost)}")

    def _compare_values(self, old: dict[str, Any], new: dict[str, Any], path: str) -> None:
        after = _find_allowed_values(new)
        if after is None:
            return
        before = _find_allowed_values(old)
        if before is None:
            self._flag("NARROWED", path, f"now accepts only {after}")
            return
        lost = [value for value in before if value not in after]
        if lost:
            self._flag("NARROWED", path, f"no longer accepts {lost}")

    def _compare_bounds(self, old: dict[str, Any], new: dict[str, Any], path: str) -> None:
        for keyword in (*_LOWER_BOUNDS, *_UPPER_BOUNDS, "pattern", "format"):
            if keyword not in new or old.get(keyword) == new[keyword]:
                continue
            widened = keyword in old and (
                (keyword in _LOWER_BOUNDS and new[keyword] < old[keyword])
                or (keyword in _UPPER_BOUNDS and new[keyword] > old[keyword])
            )
            if not widened:
                self._flag("NARROWED", path, f"{keyword} {old.get(keyword)} -> {new[keyword]}")

    def _compare_units(self, old: dict[str, Any], new: dict[str, Any], path: str) -> None:
        for keyword in sorted(_UNITS):
            if old.get(keyword) != new.get(keyword):
                self._flag("UNIT", path, f"{keyword} {old.get(keyword)} -> {new.get(keyword)}")

    def _compare_objects(self, old: dict[str, Any], new: dict[str, Any], path: str) -> None:
        old_properties = old.get("properties", {})
        new_properties = new.get("properties", {})
        for name, body in old_properties.items():
            if name not in new_properties:
                self._flag("REMOVED", f"{path}.{name}", "no longer declared")
            else:
                self.compare(body, new_properties[name], f"{path}.{name}")
        for name in sorted(set(new.get("required", ())) - set(old.get("required", ()))):
            self._flag("NOW REQD", f"{path}.{name}", "a stored value without it fails")
        self._compare_other_properties(old, new, path)
        if "items" in new:
            if "items" in old:
                self.compare(old["items"], new["items"], f"{path}[]")
            else:
                self._flag("NARROWED", f"{path}[]", "now constrains every item")

    def _compare_other_properties(
        self, old: dict[str, Any], new: dict[str, Any], path: str
    ) -> None:
        before = old.get("additionalProperties", True)
        after = new.get("additionalProperties", True)
        if before is False or after is True:
            return
        if after is False:
            self._flag("NARROWED", path, "no longer accepts other properties")
        elif isinstance(before, dict):
            self.compare(before, after, f"{path}.*")
        else:
            self._flag("NARROWED", f"{path}.*", "now constrains every other property")

    def _compare_branches(self, old: dict[str, Any], new: dict[str, Any], path: str) -> None:
        for keyword in ("oneOf", "anyOf"):
            if keyword not in new:
                continue
            if keyword not in old:
                self._flag("NARROWED", path, f"now accepts only the {keyword} branches")
                continue
            self._compare_branch_list(old[keyword], new[keyword], f"{path}.{keyword}")

    def _compare_branch_list(self, before: list[Any], after: list[Any], path: str) -> None:
        matches = _match_branches(before, after)
        for position, index in sorted(matches.items()):
            self.compare(before[position], after[index], f"{path}[{position}]")
        lost = [branch for position, branch in enumerate(before) if position not in matches]
        if lost:
            self._flag("NARROWED", path, f"lost {json.dumps(lost)}")

    def _compare_unknown(self, old: dict[str, Any], new: dict[str, Any], path: str) -> None:
        # A keyword the check does not walk, such as allOf, can hold a $ref, so it is
        # compared with every definition it reaches laid in: a narrowed definition behind
        # an unchanged $ref still stops the bump.
        for keyword in sorted((set(old) | set(new)) - _ANNOTATIONS - _UNITS - _COMPARED):
            if _expand(old.get(keyword), self._before) != _expand(new.get(keyword), self._after):
                self._flag(
                    "UNKNOWN",
                    path,
                    f"keyword {keyword} changed, and this check does not know it; teach the "
                    f"check {keyword} in check_sienna_registry_narrowing.py",
                )


def _expand(node: Any, definitions: Mapping[str, Any], seen: frozenset[str] = frozenset()) -> Any:
    if isinstance(node, list):
        return [_expand(value, definitions, seen) for value in node]
    if not isinstance(node, dict):
        return node
    expanded = {
        key: _expand(value, definitions, seen)
        for key, value in node.items()
        if key not in _ANNOTATIONS
    }
    name = str(node.get("$ref", "")).removeprefix("#/definitions/")
    if "$ref" in node and name not in seen:
        expanded["$ref"] = _expand(definitions.get(name), definitions, seen | {name})
    return expanded


def _is_same_branch(branch: Any, candidate: Any) -> bool:
    if isinstance(branch, dict) and "$ref" in branch:
        return isinstance(candidate, dict) and candidate.get("$ref") == branch["$ref"]
    return bool(branch == candidate)


def _names_definition(branch: Any) -> bool:
    return isinstance(branch, dict) and "$ref" in branch


def _match_branches(before: list[Any], after: list[Any]) -> dict[int, int]:
    # A branch that names a definition keeps its identity through a reorder or an added
    # branch, so it is compared with the branch naming the same definition. An inline
    # branch matches an equal branch, or else the branch at its place when the count is
    # unchanged. Each new branch matches once, or a narrowed branch could be compared
    # with a wider one another branch already matched.
    matches: dict[int, int] = {}
    for position, branch in enumerate(before):
        index = next(
            (
                index
                for index, candidate in enumerate(after)
                if index not in matches.values() and _is_same_branch(branch, candidate)
            ),
            None,
        )
        if index is not None:
            matches[position] = index
    if len(after) == len(before):
        for position, branch in enumerate(before):
            if (
                position not in matches
                and position not in matches.values()
                and not _names_definition(branch)
                and not _names_definition(after[position])
            ):
                matches[position] = position
    return matches


def _find_types(node: Mapping[str, Any]) -> set[str] | None:
    declared = node.get("type")
    if declared is None:
        return None
    return {declared} if isinstance(declared, str) else set(declared)


def _find_allowed_values(node: Mapping[str, Any]) -> list[Any] | None:
    if "const" in node:
        return [node["const"]]
    enum = node.get("enum")
    return None if enum is None else list(enum)


def _compare_references(name: str, old: Mapping[str, Any], new: Mapping[str, Any]) -> list[str]:
    findings = []
    for attribute, reference in old.get("references", {}).items():
        before = reference["targets"]
        after = new.get("references", {}).get(attribute, {}).get("targets")
        if after == "any" or after == before:
            continue
        lost = "all but the listed" if before == "any" else sorted(set(before) - set(after or []))
        if after is None or lost:
            findings.append(f"REFERENCE {name}.{attribute}: no longer accepts {lost or before}")
    return findings


def compare(before: Document, after: Document) -> tuple[list[str], list[str]]:
    """The blocking findings, then the ones only worth reporting."""
    blocking: list[str] = []
    reported: list[str] = []
    new_types = after.get("modelled_types", {})
    for name, old in sorted(before.get("modelled_types", {}).items()):
        new = new_types.get(name)
        if new is None:
            blocking.append(f"REMOVED   modelled type {name}")
            continue
        comparison = _Comparison(before, after, name)
        comparison.compare(old["schema"], new["schema"])
        blocking += comparison.findings
        blocking += _compare_references(name, old, new)
        reported += [
            f"OUTPUT GONE {name}.{attribute}"
            for attribute in old.get("outputs", {})
            if attribute not in new.get("outputs", {})
        ]
    return blocking, reported


def _report(blocking: list[str], reported: list[str]) -> tuple[int, list[str]]:
    for line in reported:
        print(f"  {line}")
    if blocking:
        print("This bump makes stored networks unreadable. Decide what happens to them first:")
        for line in blocking:
            print(f"  {line}")
        return 1, blocking
    print("No narrowing: every attribute of a modelled type accepts at least what it did.")
    return 0, []


def run(before_path: str, after_path: str) -> tuple[int, list[str]]:
    before = json.loads(Path(before_path).read_text(encoding="utf-8"))
    after = json.loads(Path(after_path).read_text(encoding="utf-8"))
    return _report(*compare(before, after))


def _git(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        cwd=BACKEND_DIR.parent,
    )


def _main_against_the_base_ref(require_baseline: bool) -> int:
    if _git("rev-parse", "--verify", "--quiet", f"{BASE_REF}^{{commit}}").returncode != 0:
        print(f"cannot read {BASE_REF}; nothing to compare.")
        return 1 if require_baseline else 0
    shown = _git("show", f"{BASE_REF}:{ARTEFACT.as_posix()}")
    if shown.returncode != 0:
        # The artefact's first commit: there is no earlier version to narrow.
        print(f"{BASE_REF} holds no {ARTEFACT}; nothing to compare.")
        return 0
    current = (BACKEND_DIR.parent / ARTEFACT).read_text(encoding="utf-8")
    if shown.stdout == current:
        print(f"registry artefact is unchanged against {BASE_REF}; nothing to compare.")
        return 0
    return _report(*compare(json.loads(shown.stdout), json.loads(current)))[0]


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    # A local run without the base ref says so and passes; CI passes --require-baseline,
    # so an unreachable ref fails the build rather than switching the gate off.
    require_baseline = "--require-baseline" in args
    if require_baseline:
        args.remove("--require-baseline")
    unknown = [arg for arg in args if arg.startswith("-")]
    if unknown or len(args) not in (0, 2):
        print(f"unusable arguments: {' '.join(args)}")
        print(__doc__.split("Usage:")[1].strip())
        return 2
    if len(args) == 2:
        return run(args[0], args[1])[0]
    return _main_against_the_base_ref(require_baseline)


if __name__ == "__main__":
    sys.exit(main())
