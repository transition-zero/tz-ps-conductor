"""Generate the PyPSA component registry artefact.

Reads the pinned PyPSA version from the ``registry`` dependency-group in
``pyproject.toml``, fetches the component definition CSVs from the PyPSA
GitHub repository at the matching tag, and writes a content-hashed JSON
registry into the package source tree.

The ``registry`` dependency-group exists solely as the Dependabot-bumpable
source of truth for the version -- PyPSA itself is never installed or
imported by this script.

Usage:
    uv run ci_scripts/generate_registry.py          # (re)generate the artefact
    uv run ci_scripts/generate_registry.py --check  # CI drift check, exits 1 on mismatch
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import re
import sys
import tomllib
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parent.parent
PYPROJECT = BACKEND_DIR / "pyproject.toml"
OUTPUT = (
    BACKEND_DIR / "libs" / "tz_ps_pypsa" / "src" / "tz_ps_pypsa" / "registry" / "pypsa.gen.json"
)
SOLVER_PYPROJECT = BACKEND_DIR / "libs" / "tz_ps_solver_pypsa" / "pyproject.toml"
RAW_BASE = "https://raw.githubusercontent.com/PyPSA/PyPSA"
SCHEMA_VERSION = 7


@dataclass(frozen=True)
class PortExpansion:
    """PyPSA's rule for growing a component extra ports.

    A Link or a Process gains `bus2`, `efficiency2` and so on per network
    instance, cloned from a base attribute at data-entry time. The rule lives in
    PyPSA's Python - `_coefficient_attr` and `_unsuffixed_attrs` on the component
    type - and this generator reads only its CSVs, so it is stated here and
    checked against PyPSA by tests/test_generate_registry.py.
    """

    coefficient: str
    unsuffixed: frozenset[str]


# These three family names are the same on every component; the coefficient's
# name is not, so it comes from the rule. `p` is the per-port power the solver
# writes back - declared so the rule is complete, marked as not an input.
_STATIC_FAMILIES = ("bus", "delay", "cyclic_delay")
_OUTPUT_FAMILY = "p"

PORT_EXPANSION = {
    "Link": PortExpansion(
        coefficient="efficiency",
        unsuffixed=frozenset({"efficiency", "delay", "cyclic_delay"}),
    ),
    "Process": PortExpansion(coefficient="rate", unsuffixed=frozenset()),
}

# ^bus((?:[2-9]|[1-9]\d+))$ in pypsa/constants.py: at least two, no leading
# zeros, and no upper bound - PyPSA caps nothing, so neither does this.
MIN_PORT = 2
PORT_PATTERN = r"(?:[2-9]|[1-9]\d+)"


def port_expansion_for(component: str, attributes: list[dict[str, str]]) -> dict[str, Any] | None:
    """The expansion declaration for a component, or None if it cannot grow ports.

    A family PyPSA lists as unsuffixed expands from the bare name, every other
    from name+"1": Link's `efficiency2` comes from `efficiency`, Process's
    `rate2` from `rate1`. Resolved here so no consumer repeats it.
    """
    rule = PORT_EXPANSION.get(component)
    if rule is None:
        return None
    declared = {row["attribute"] for row in attributes}
    families = []
    for name in (*_STATIC_FAMILIES, rule.coefficient, _OUTPUT_FAMILY):
        base = name if name in rule.unsuffixed else f"{name}1"
        if base not in declared:
            # PyPSA skips a family whose base row does not exist, so a
            # declaration naming one would promise an attribute nothing clones.
            continue
        families.append({"name": name, "base": base, "input": name != _OUTPUT_FAMILY})
    return {"min_port": MIN_PORT, "port_pattern": PORT_PATTERN, "families": families}


class RegistryError(RuntimeError):
    """Raised when the registry cannot be generated."""


def pinned_pypsa_version(pyproject: Path) -> str:
    """Return the version from the ``registry`` dependency-group's pypsa pin."""
    with pyproject.open("rb") as stream:
        data = tomllib.load(stream)
    requirements: list[str] = data.get("dependency-groups", {}).get("registry", [])
    for requirement in requirements:
        match = re.fullmatch(r"pypsa==(\d+(?:\.\d+)*)", requirement.strip())
        if match:
            return match.group(1)
    raise RegistryError(
        f"no `pypsa==X.Y.Z` pin found in the `registry` dependency-group of {pyproject}"
    )


def pinned_runtime_version(pyproject: Path) -> str:
    """Return the exact pypsa version the solver package runs against.

    A lower bound is refused rather than accepted: the artefact is generated from one
    exact version, so a range gives nothing to compare it with.
    """
    with pyproject.open("rb") as stream:
        data = tomllib.load(stream)
    requirements: list[str] = data.get("project", {}).get("dependencies", [])
    for requirement in requirements:
        match = re.fullmatch(r"pypsa==(\d+(?:\.\d+)*)", requirement.strip())
        if match:
            return match.group(1)
    raise RegistryError(f"no `pypsa==X.Y.Z` pin found in the dependencies of {pyproject}")


def artefact_version(artefact: Path) -> str:
    """Return the pypsa version the committed artefact records being generated from."""
    if not artefact.exists():
        raise RegistryError(f"{artefact} does not exist; run `make registry`.")
    with artefact.open(encoding="utf-8") as stream:
        return str(json.load(stream)["source"]["pypsa_version"])


def check_runtime_skew(artefact: str, runtime: str) -> int:
    """Compare the artefact's version with the solver's pin; return an exit code.

    These two pins are bumped independently, so they can drift apart without anything
    failing. Skew is not harmless: a type the newer runtime knows is missing from the
    registry, and its per-timestep series are dropped with only a log line.
    """
    if artefact != runtime:
        print(
            f"pypsa version skew: the registry artefact was generated from {artefact} "
            f"but tz_ps_solver_pypsa pins {runtime}. Bump the `registry` "
            f"dependency-group pin and run `make registry`, or align the solver pin."
        )
        return 1
    print(f"registry artefact and solver runtime agree on pypsa=={artefact}.")
    return 0


def fetch_text(url: str) -> str:
    """Fetch a URL and return its body as UTF-8 text."""
    request = urllib.request.Request(url, headers={"User-Agent": "tz-ps-conductor-registry"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            body: bytes = response.read()
    except OSError as exc:
        raise RegistryError(f"failed to fetch {url}: {exc}") from exc
    return body.decode("utf-8")


def read_csv_rows(text: str) -> list[dict[str, str]]:
    """Parse CSV text into a list of row dicts, mapping missing cells to ''."""
    reader = csv.DictReader(io.StringIO(text))
    return [{key: (value or "") for key, value in row.items() if key is not None} for row in reader]


UNIT_SPELLINGS = {"Degrees": "degrees", "snapshots": "timesteps"}

ATTRIBUTE_UNITS = {"marginal_cost_quadratic": "currency/MW²h"}
"""Upstream gives a quadratic coefficient the unit of the linear one. The cost is c·p² over
each hour, so c is per MW² per hour, not per (MWh)²."""


TIMESTEP_COUNTS = {"min_up_time", "min_down_time", "up_time_before", "down_time_before"}

_SNAPSHOT_WORD = re.compile(r"\b(S?)napshot(s?)\b(?! weightings)", re.IGNORECASE)


def _timestep_word(match: re.Match[str]) -> str:
    return f"{'T' if match.group(1) == 'S' else 't'}imestep{match.group(2)}"


def normalise_unit(row: dict[str, str]) -> dict[str, str]:
    unit = row.get("unit")
    if unit is None:
        return row
    unit = ATTRIBUTE_UNITS.get(row.get("attribute", ""), UNIT_SPELLINGS.get(unit, unit))
    row = {**row, "unit": unit}
    if row.get("attribute") in TIMESTEP_COUNTS:
        row["description"] = _SNAPSHOT_WORD.sub(_timestep_word, row["description"])
    return row


SHADOW_PRICE_NOTE = (
    "On a network with stochastic scenarios, the shadow price of each stochastic scenario "
    "is multiplied by the weight of that stochastic scenario."
)
"""PyPSA weights every dual it assigns to a network with scenarios, and Conductor stores
each as reported. A GlobalConstraint's `mu` is not one of them: none is stored there."""


def add_description_note(row: dict[str, str]) -> dict[str, str]:
    attribute = row.get("attribute", "")
    is_shadow_price = attribute == "marginal_price" or attribute.startswith("mu_")
    if not is_shadow_price or row.get("status") != "Output":
        return row
    return {**row, "description": f"{row['description'].rstrip('.')}. {SHADOW_PRICE_NOTE}"}


def content_hash(registry: dict[str, Any]) -> str:
    """Return the sha256 of the registry's canonical JSON, excluding the hash itself."""
    payload = {key: value for key, value in registry.items() if key != "content_hash"}
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return "sha256:" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()


# The catalogues of types PyPSA ships. An import compares a file's own type rows
# against these to tell a standard one from one somebody added, and keeps only what
# differs. Vendored so that comparison needs no live pypsa, the same reason the
# attribute definitions are vendored.
_STANDARD_TYPE_TABLES = ("line_types", "transformer_types")


def standard_types(tag: str) -> dict[str, list[dict[str, str]]]:
    """Fetch the standard type catalogues at `tag`, keyed by table name."""
    return {
        table: read_csv_rows(fetch_text(f"{RAW_BASE}/{tag}/pypsa/data/standard_types/{table}.csv"))
        for table in _STANDARD_TYPE_TABLES
    }


# The y attributes whose curve may not cross zero. A conversion factor turns an
# input into an output, so a curve changing sign partway would run the component
# backwards along its own range, and PyPSA has no formulation for it. Declared
# here because the rule lives in PyPSA's Python rather than in its CSVs;
# tests/test_generate_registry.py checks the declaration against the installed
# version, so a bump that moves it fails there instead of silently.
ONE_SIGN_CURVES = frozenset({"rate", "efficiency"})


def curves_for(component: str, pairings: list[dict[str, str]]) -> list[dict[str, str]] | None:
    """The curve declarations for one component, or None when it takes no curve.

    A curve pairs a y attribute with the x attribute it varies against, and only
    `piecewise.csv` holds that pairing. The component attribute CSVs cannot
    stand in for it: `capital_cost` takes a curve on seven component types while
    keeping the type token `float`, so its rows appear nowhere else.

    `aux_variable` and `allow_extendable` are not emitted. Both are read only
    when PyPSA builds a model, which happens inside PyPSA.
    """
    rows = [row for row in pairings if row["component"] == component]
    nominal = next((row["x"] for row in rows if not row["x"].endswith("_pu")), None)
    declared = []
    for row in rows:
        entry: dict[str, Any] = {"attribute": row["y"], "x": row["x"]}
        if row["x"].endswith("_pu") and nominal is not None:
            # A per-unit x is multiplied by this capacity when the solver builds
            # its model, so the capacity has to be fixed, positive and finite.
            entry["scaled_by"] = nominal
        if row["y"] in ONE_SIGN_CURVES:
            entry["one_sign"] = True
        declared.append(entry)
    return declared or None


# The attribute each component sizes itself by. It lives in PyPSA's Python
# (`pypsa.descriptors.nominal_attrs`), not in its CSVs, so it is stated here and
# tests/test_generate_registry.py checks it against the installed version.
NOMINAL_ATTRS = {
    "Generator": "p_nom",
    "Line": "s_nom",
    "Transformer": "s_nom",
    "Link": "p_nom",
    "Process": "p_nom",
    "Store": "e_nom",
    "StorageUnit": "p_nom",
}
_NOMINAL_SUFFIXES = ("", "_min", "_max", "_set", "_mod")
OTHER_CAPACITIES = {"Carrier": ("max_growth",)}


def capacities_for(component: str, attributes: list[dict[str, str]]) -> list[str] | None:
    """The attributes that state a capacity or a bound on one, or None when it has none.

    Each must be a float input row: a bump that renames one fails here rather than
    leaving a declaration that names nothing.
    """
    nominal = NOMINAL_ATTRS.get(component)
    declared = [nominal + suffix for suffix in _NOMINAL_SUFFIXES] if nominal else []
    declared.extend(OTHER_CAPACITIES.get(component, ()))
    if not declared:
        return None
    inputs = {
        row["attribute"]: row["type"] for row in attributes if row["status"].strip() != "Output"
    }
    for attribute in declared:
        if inputs.get(attribute) != "float":
            raise RegistryError(f"{component}.{attribute} is not a float input in the registry")
    return declared


def build_registry(version: str) -> dict[str, Any]:
    """Fetch component definitions at the tag for `version` and assemble the registry."""
    tag = f"v{version}"
    index = read_csv_rows(fetch_text(f"{RAW_BASE}/{tag}/pypsa/data/components.csv"))
    pairings = read_csv_rows(fetch_text(f"{RAW_BASE}/{tag}/pypsa/data/piecewise.csv"))
    components: dict[str, dict[str, Any]] = {}
    for row in sorted(index, key=lambda item: item["component"]):
        list_name = row["list_name"]
        attrs_url = f"{RAW_BASE}/{tag}/pypsa/data/component_attrs/{list_name}.csv"
        attributes = [
            add_description_note(normalise_unit(row))
            for row in read_csv_rows(fetch_text(attrs_url))
        ]
        entry: dict[str, Any] = {
            "list_name": list_name,
            "description": row["description"],
            "attributes": attributes,
        }
        expansion = port_expansion_for(row["component"], attributes)
        if expansion is not None:
            entry["port_expansion"] = expansion
        curves = curves_for(row["component"], pairings)
        if curves is not None:
            entry["curves"] = curves
        capacities = capacities_for(row["component"], attributes)
        if capacities is not None:
            entry["capacities"] = capacities
        components[row["component"]] = entry
    registry: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "source": {"repository": "PyPSA/PyPSA", "tag": tag, "pypsa_version": version},
        "components": components,
        "standard_types": standard_types(tag),
    }
    registry["content_hash"] = content_hash(registry)
    return registry


def render(registry: dict[str, Any]) -> str:
    """Serialise the registry deterministically."""
    return json.dumps(registry, indent=2, sort_keys=False) + "\n"


def check(generated: str, version: str) -> int:
    """Compare the committed artefact against `generated`; return an exit code."""
    current = OUTPUT.read_text(encoding="utf-8") if OUTPUT.exists() else ""
    if current != generated:
        print(f"{OUTPUT} is out of date for pypsa=={version}; run `make registry`.")
        return 1
    print(f"{OUTPUT} is up to date for pypsa=={version}.")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate the PyPSA component registry.")
    parser.add_argument(
        "--check",
        action="store_true",
        help="verify the committed artefact matches the pinned version, without writing",
    )
    args = parser.parse_args(argv)

    version = pinned_pypsa_version(PYPROJECT)
    registry = build_registry(version)
    generated = render(registry)

    if args.check:
        drift = check(generated, version)
        skew = check_runtime_skew(
            artefact_version(OUTPUT), pinned_runtime_version(SOLVER_PYPROJECT)
        )
        return drift or skew

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(generated, encoding="utf-8")
    component_count = len(registry["components"])
    print(f"wrote {OUTPUT} ({component_count} components, pypsa {version})")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except RegistryError as error:
        print(f"error: {error}", file=sys.stderr)
        sys.exit(2)
