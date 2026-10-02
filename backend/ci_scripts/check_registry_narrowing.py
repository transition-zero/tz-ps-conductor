"""Refuse a registry bump that makes an attribute accept less than before.

A loosening is safe: an attribute accepting more than it did leaves every stored
network and every client request that was valid still valid. Two directions are
not, and they fail differently:

  - a narrowed type is silent. A stored series on an attribute that no longer
    accepts one is dropped at import and read as a solver output, because a
    declared attribute that is not series-capable is treated as an output.
  - a removed input is loud, but it lands on data already written. A fresh
    import routes an undeclared column into `unmapped`, so nothing is lost
    there; a network already in the warehouse holds the value as a field, and
    reading it back raises `extra_forbidden` for the whole network. A removed
    *output* is only reported: it was never projected as a field, so nothing
    stored stops validating - a result already stored for it just stops being
    reported.

A dropped port-expansion family or standard type stops it for the same reason:
a stored series on an expanded port, or a stored `Line.type` naming a catalogue
row that has gone, cannot be read back either.

A token this check does not know stops the bump too: the next upstream bump
adds one, as this one did, and guessing is worse than saying so.

A newly required attribute with no default stops it as well: the generated model
emits it as a required field, so validating a network stored before the bump
raises and the warehouse reports the whole record as corrupt.

An input that becomes an output is reported rather than blocking - the
projection emits only inputs, so it leaves the model and a stored network
holding it stops validating, but nothing in 1.3.0 does this.

Usage:
    uv run python ci_scripts/check_registry_narrowing.py                    # vs origin/main
    uv run python ci_scripts/check_registry_narrowing.py --require-baseline # CI: no silent skip
    uv run python ci_scripts/check_registry_narrowing.py A.json B.json
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import Any

from tz_ps_pypsa.registry import UNSET, Status, parse_default

BACKEND_DIR = Path(__file__).resolve().parent.parent
ARTEFACT = Path("backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/registry/pypsa.gen.json")
BASE_REF = "origin/main"

# The artefact schema that first carried a curve's sign rule. An older baseline
# could not have recorded one, so its silence is not evidence of absence.
_SIGN_RULE_SCHEMA = 5

# The shapes of value a registry type token accepts. What matters is whether a
# shape a stored network may hold is still accepted, so a scalar is two shapes
# rather than one: `int` holds whole numbers only, so `float` -> `int` loses
# `scalar_fractional` and a stored 0.5 stops validating, while `int` -> `float`
# adds a shape and is a loosening. Held as one `scalar`, both directions read as
# a plain rename and a narrowing passes.
SHAPES = {
    "float": {"scalar_integer", "scalar_fractional"},
    "static": {"scalar_integer", "scalar_fractional"},
    "int": {"scalar_integer"},
    "boolean": {"bool"},
    "string": {"string"},
    "geometry": {"string"},
    "series": {"series"},
    "static or series": {"scalar_integer", "scalar_fractional", "series"},
    # No `curve` shape. Curve capability is declared separately, in the `curves`
    # block, and `_curves_changed` guards that. This token adds nothing to the
    # shapes it already shares with `static or series`.
    "static or piecewise or series": {"scalar_integer", "scalar_fractional", "series"},
}

# A status is compared against a `Status` member rather than parsed into one: the
# old artefact may hold a token this version's vocabulary does not have, and
# constructing the enum from it would raise where the point is to report it.
BLOCKING_PREFIXES = (
    "NARROWED",
    "REMOVED",
    "UNKNOWN",
    "NOW REQD",
    "NEW REQD",
    "PORT RULE",
    "CURVE",
    "REFERENCE",
    "NOW OUTPUT",
)


# (component, attribute) -> (type, status, default)
Attributes = dict[tuple[str, str], tuple[str, str, str]]


def _attributes(raw: dict[str, Any]) -> Attributes:
    return {
        (component, row["attribute"].strip()): (
            row["type"].strip(),
            row["status"].strip(),
            row["default"].strip(),
        )
        for component, body in raw["components"].items()
        for row in body["attributes"]
    }


# The base attribute a family expands from, the lowest port number it produces, and
# the pattern the rest must match.
PortRule = tuple[str, int, str]


def _port_families(raw: dict[str, Any]) -> dict[tuple[str, str], PortRule]:
    """The expandable port families each component declares, with the rule each one
    expands by.

    A port attribute is series-capable exactly when its base is, resolved through
    the model's ``_PORT_BASE``, so losing a family strips capability from
    ``efficiency2`` and every higher port at once - an unbounded set no
    ``series_fields`` can name. The rule is held for the same reason: nothing writes
    down the ports a family produces, so a family that keeps its name and expands
    over fewer of them refuses a `bus2` a stored network already holds.
    """
    rules: dict[tuple[str, str], PortRule] = {}
    for component, body in raw["components"].items():
        expansion = body.get("port_expansion") or {}
        for family in expansion.get("families", ()):
            rules[(component, family["name"])] = (
                str(family.get("base", family["name"])),
                int(expansion.get("min_port") or 0),
                str(expansion.get("port_pattern", "")),
            )
    return rules


def _standard_type_names(raw: dict[str, Any]) -> set[tuple[str, str]]:
    """The catalogue rows a stored ``Line.type`` or ``Transformer.type`` may name."""
    return {
        (table, row["name"])
        for table, rows in raw.get("standard_types", {}).items()
        for row in rows
    }


def _required_without_default(status: str, default: str) -> bool:
    """A write must now supply this field. Matches ``Attribute.is_required_input``:
    a required attribute carrying a default is still omittable."""
    return status == Status.INPUT_REQUIRED and parse_default(default) is UNSET


def compare(before: dict[str, Any], after: dict[str, Any]) -> list[str]:
    """Every change worth a line, blocking ones prefixed from BLOCKING_PREFIXES."""
    old, new = _attributes(before), _attributes(after)
    return [
        *_gone(old, new),
        *_gone_from_the_registry_sections(before, after),
        *_port_rules_changed(before, after),
        *_curves_changed(before, after),
        *_references_changed(before, after),
        *_added(old, new),
        *_retyped(old, new),
        *_defaults_changed(old, new),
        *_status_changed(old, new),
    ]


def _gone(old: Attributes, new: Attributes) -> list[str]:
    """A removed attribute, split by what its removal actually costs.

    An input is blocking: the generated model carries it as a field, so a network
    stored before the bump holds a value the model now refuses and the warehouse
    reports the whole record as corrupt. An output was never projected as a field,
    and a stored result keyed on it still validates - a framework that declares an
    attribute no longer has no opinion to contradict. It stops being reported, which
    is worth a human eye rather than a stop.
    """
    findings = []
    for component, attribute in sorted(set(old) - set(new)):
        field_type, status, _ = old[(component, attribute)]
        name = f"{component}.{attribute}"
        if status == Status.OUTPUT:
            findings.append(
                f"OUTPUT GONE {name} ({field_type}): a result already stored for it "
                "stays valid but stops being reported"
            )
        else:
            findings.append(f"REMOVED   {name} ({field_type})")
    return findings


def _gone_from_the_registry_sections(before: dict[str, Any], after: dict[str, Any]) -> list[str]:
    """The two sections beside `components[*].attributes` that stored data leans on."""
    findings = [
        f"REMOVED   {component} no longer expands the {family!r} port family"
        for component, family in sorted(set(_port_families(before)) - set(_port_families(after)))
    ]
    findings += [
        f"REMOVED   {table} no longer carries the standard type {name!r}"
        for table, name in sorted(_standard_type_names(before) - _standard_type_names(after))
    ]
    return findings


def _port_rules_changed(before: dict[str, Any], after: dict[str, Any]) -> list[str]:
    """A family that survives but expands differently.

    Each part can refuse a port a stored network holds: a different base attribute
    decides series capability from somewhere else, and a higher lowest port drops the
    lowest one entirely. A lowered one only adds ports, so it loosens.
    """
    old, new = _port_families(before), _port_families(after)
    findings = []
    for key in sorted(set(old) & set(new)):
        name = f"{key[0]}'s {key[1]!r} port family"
        (old_base, old_min, old_pattern), (new_base, new_min, new_pattern) = old[key], new[key]
        if old_base != new_base:
            findings.append(f"PORT RULE {name} now expands from {new_base!r}, not {old_base!r}")
        if new_min != old_min:
            prefix = "PORT RULE" if new_min > old_min else "loosened "
            findings.append(f"{prefix} {name} now starts at port {new_min}, not {old_min}")
        if old_pattern != new_pattern:
            findings.append(
                f"PORT RULE {name} matches {new_pattern!r} where it matched {old_pattern!r}; "
                "whether that still accepts every port number is a question for a person"
            )
    return findings


def _curve_declarations(raw: dict[str, Any]) -> dict[tuple[str, str], tuple[str, str]]:
    """Which attributes take a curve, and what each one's coordinates mean.

    Both halves, because either alone is incomplete. The x attribute names the
    axis; ``scaled_by`` names the capacity a per-unit axis is a fraction of, and
    that can move while the axis name stays put.
    """
    return {
        (component, row["attribute"]): (row["x"], row.get("scaled_by") or "")
        for component, body in raw["components"].items()
        for row in body.get("curves") or ()
    }


def _curves_changed(before: dict[str, Any], after: dict[str, Any]) -> list[str]:
    """A lost or moved curve declaration.

    A stored curve carries its numbers and not the name of the axis they sit on,
    which is resolved from here on read. So dropping a declaration leaves a
    stored curve with no axis, and moving one leaves it on a different axis with
    no sign that anything changed. Declaring a new curve only adds capability.
    """
    old, new = _curve_declarations(before), _curve_declarations(after)
    findings = [
        f"CURVE GONE {component}.{attribute} no longer takes a curve; "
        f"a stored one can no longer resolve its {old[(component, attribute)][0]!r} axis"
        for component, attribute in sorted(set(old) - set(new))
    ]
    findings += [
        f"CURVE AXIS {key[0]}.{key[1]} now varies against {new[key][0]!r}, "
        f"not {old[key][0]!r}; a stored curve keeps its numbers and takes the new meaning"
        for key in sorted(set(old) & set(new))
        if old[key][0] != new[key][0]
    ]
    findings += [
        f"CURVE SCALE {key[0]}.{key[1]} is a fraction of {new[key][1]!r} now, "
        f"not {old[key][1]!r}; a stored curve keeps its coordinates and each one "
        "measures a different quantity"
        for key in sorted(set(old) & set(new))
        if old[key][0] == new[key][0] and old[key][1] != new[key][1]
    ]
    return findings + _sign_rules_changed(before, after)


def _reference_declarations(raw: dict[str, Any]) -> dict[tuple[str, str], str]:
    """Which attributes must name a component, and of which type.

    An expanded port family is keyed by its name followed by `N`, as `busN`.
    """
    declared: dict[tuple[str, str], str] = {}
    for component, body in raw["components"].items():
        for row in body.get("references") or ():
            declared[(component, row["attribute"])] = row["type"]
        for family in (body.get("port_expansion") or {}).get("families", ()):
            if family.get("references"):
                declared[(component, f"{family['name']}N")] = family["references"]
    return declared


def _references_changed(before: dict[str, Any], after: dict[str, Any]) -> list[str]:
    """A reference no longer declared, or declared against another type.

    A network is checked against these on every save and solve, so a dropped
    declaration stops checking an attribute a stored network is checked on,
    and a retargeted one reports a name that resolved before as missing.
    Declaring a new reference checks more and blocks nothing.
    """
    old, new = _reference_declarations(before), _reference_declarations(after)
    findings = [
        f"REFERENCE GONE {component}.{attribute} no longer names a {old[(component, attribute)]}; "
        "a stored network is no longer checked against it"
        for component, attribute in sorted(set(old) - set(new))
    ]
    findings += [
        f"REFERENCE TYPE {key[0]}.{key[1]} must name a {new[key]} now, not a {old[key]}"
        for key in sorted(set(old) & set(new))
        if old[key] != new[key]
    ]
    return findings


def _sign_rules_changed(before: dict[str, Any], after: dict[str, Any]) -> list[str]:
    """A curve that may no longer cross zero when it could before.

    A stored curve holding both signs was valid when it was written and stops
    validating now, which is the same loss as a dropped declaration. Losing the
    rule only widens what an attribute accepts.
    """
    if before.get("schema_version", 0) < _SIGN_RULE_SCHEMA:
        # The baseline predates the field, so it could not have recorded the rule.
        # Its silence says nothing, and reading it as "there was no rule" would
        # refuse the very bump that adds the field.
        return []
    old, new = _one_sign_curves(before), _one_sign_curves(after)
    # Only where both artefacts declare the curve. An attribute that gained its
    # curve in this bump held none before, so no stored curve can exist on it to
    # break, and gaining capability is a loosening whatever rules come with it.
    shared = set(_curve_declarations(before)) & set(_curve_declarations(after))
    findings = [
        f"CURVE SIGN {component}.{attribute} must now keep one sign; a stored curve "
        "crossing zero no longer validates"
        for component, attribute in sorted((new - old) & shared)
    ]
    findings += [
        f"loosened  {component}.{attribute} may now cross zero; it had to keep one sign"
        for component, attribute in sorted((old - new) & shared)
    ]
    return findings


def _one_sign_curves(raw: dict[str, Any]) -> set[tuple[str, str]]:
    return {
        (component, row["attribute"])
        for component, body in raw["components"].items()
        for row in body.get("curves") or ()
        if row.get("one_sign")
    }


def _added(old: Attributes, new: Attributes) -> list[str]:
    """A new attribute only matters when a write must now supply it."""
    return [
        f"NEW REQD  {component}.{attribute} is required and has no default"
        for component, attribute in sorted(set(new) - set(old))
        if _required_without_default(*new[(component, attribute)][1:])
    ]


def _retyped(old: Attributes, new: Attributes) -> list[str]:
    findings = []
    for key in sorted(set(old) & set(new)):
        old_type, new_type = old[key][0], new[key][0]
        if old_type == new_type:
            continue
        name = f"{key[0]}.{key[1]}"
        old_shapes, new_shapes = SHAPES.get(old_type), SHAPES.get(new_type)
        if old_shapes is None or new_shapes is None:
            unknown = old_type if old_shapes is None else new_type
            findings.append(
                f"UNKNOWN   {name}: {unknown!r} is not a token this check knows; "
                "add it to SHAPES in this file"
            )
        elif lost := old_shapes - new_shapes:
            findings.append(
                f"NARROWED  {name}: {old_type!r} -> {new_type!r} "
                f"(no longer accepts {', '.join(sorted(lost))})"
            )
        elif new_shapes > old_shapes:
            findings.append(f"loosened  {name}: {old_type!r} -> {new_type!r}")
        else:
            findings.append(f"renamed   {name}: {old_type!r} -> {new_type!r}")
    return findings


def _defaults_changed(old: Attributes, new: Attributes) -> list[str]:
    """A stored network that omitted the field reads the default, so this changes
    what that network means."""
    return [
        f"DEFAULT   {key[0]}.{key[1]}: default {old[key][2]!r} -> {new[key][2]!r}"
        for key in sorted(set(old) & set(new))
        if old[key][2] != new[key][2]
    ]


def _status_changed(old: Attributes, new: Attributes) -> list[str]:
    findings = []
    for key in sorted(set(old) & set(new)):
        _, old_status, old_default = old[key]
        _, new_status, new_default = new[key]
        if old_status == new_status:
            continue
        line = f"{key[0]}.{key[1]}: {old_status!r} -> {new_status!r}"
        if _required_without_default(new_status, new_default) and not _required_without_default(
            old_status, old_default
        ):
            findings.append(f"NOW REQD  {line} with no default")
        elif new_status == Status.OUTPUT:
            findings.append(
                f"NOW OUTPUT {line}: it leaves the generated model, so a stored "
                "network holding it no longer loads"
            )
        else:
            findings.append(f"status    {line}")
    return findings


def run(before_path: str, after_path: str) -> tuple[int, list[str]]:
    """Compare two artefact files; returns (exit code, the lines worth acting on)."""
    with open(before_path, encoding="utf-8") as stream:
        before = json.load(stream)
    with open(after_path, encoding="utf-8") as stream:
        after = json.load(stream)
    return _report(compare(before, after))


def _report(findings: list[str]) -> tuple[int, list[str]]:
    """Print every finding and decide the exit code."""
    if findings:
        print("Every change this bump makes:")
    for line in findings:
        print(f"  {line}")

    blocking = [line for line in findings if line.startswith(BLOCKING_PREFIXES)]
    if blocking:
        print("\nThis bump makes stored data unreadable. Decide what happens to it first:")
        for line in blocking:
            print(f"  {line}")
        return 1, blocking
    reported = [line for line in findings if not line.startswith(("loosened", "renamed", "status"))]
    if reported:
        print("\nNo narrowing, but these need a human eye:")
        for line in reported:
            print(f"  {line}")
    else:
        print("\nNo narrowing: every changed attribute accepts at least what it did before.")
    return 0, reported


def _artefact_at(ref: str) -> str | None:
    """The artefact as of ``ref``, or None when the ref is unreachable."""
    result = subprocess.run(
        ["git", "show", f"{ref}:{ARTEFACT.as_posix()}"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        cwd=BACKEND_DIR.parent,
    )
    return result.stdout if result.returncode == 0 else None


def _unusable(args: list[str]) -> str:
    """Why these arguments cannot be run, or an empty string. A flag this script does
    not know is refused rather than ignored: ignored, a typo in the CI step's flag
    leaves --require-baseline off and the gate silently stops failing the build."""
    unknown = [arg for arg in args if arg.startswith("-")]
    if unknown:
        return f"unrecognised argument: {' '.join(unknown)}"
    if len(args) not in (0, 2):
        return f"expected two artefact files to compare, got {len(args)}"
    return ""


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    # A local run without the base ref fetched should say so and stop being
    # useful, not fail; a CI step passes --require-baseline so that a skip -
    # which is the gate switching itself off - fails the build instead.
    require_baseline = "--require-baseline" in args
    if require_baseline:
        args.remove("--require-baseline")
    if refused := _unusable(args):
        print(refused)
        print(__doc__.split("Usage:")[1].strip())
        return 2
    if len(args) == 2:
        return run(args[0], args[1])[0]

    baseline = _artefact_at(BASE_REF)
    if baseline is None:
        print(f"cannot read {ARTEFACT} at {BASE_REF}; nothing to compare.")
        return 1 if require_baseline else 0

    current = (BACKEND_DIR.parent / ARTEFACT).read_text(encoding="utf-8")
    if baseline == current:
        print(f"registry artefact is unchanged against {BASE_REF}; nothing to compare.")
        return 0

    findings = compare(json.loads(baseline), json.loads(current))
    return _report(findings)[0]


if __name__ == "__main__":
    sys.exit(main())
