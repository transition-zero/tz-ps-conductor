"""Generate the OSeMOSYS parameter registry artefact.

The OSeMOSYS counterpart of ``generate_registry.py``. Where PyPSA publishes a
component definition table, OSeMOSYS's own formulation is flat GAMS/MathProg:
``InputActivityRatio[r,t,f,m,y]`` indexes both a technology and a fuel and the
upstream source never says which one owns it, because it was never written as an
object model. **tz-osemosys** does say, structurally - the class a parameter is
declared on is its owner - so that is what this introspects.

It reads every tz-osemosys schema class carrying ``otoole_stems``, which maps a
raw OSeMOSYS parameter name (``InputActivityRatio``) to its authoritative index
columns. Eight classes carry one, not the five entity classes alone: ``Trade``
owns the trade parameters, ``TimeDefinition`` owns ``YearSplit`` and the
``Conversion*`` tables, and ``RunSpec`` - the whole-model schema, stored under
the ``model`` component type - owns ``DiscountRate`` and friends, so a registry
built from the five would silently drop them.

**Isolation is not optional.** tz-osemosys pins a solver stack that conflicts
with this workspace's PyPSA pins, so this script runs in an ephemeral
environment and imports nothing from this workspace - only tz-osemosys and the
standard library. The runtime reads the committed JSON and never imports
tz-osemosys.

**The version is pinned** in ``[tool.tz-ps.codegen-pins]`` - inert data rather
than a dependency group, because the same conflict that forces the ephemeral
environment would make the workspace unresolvable. Generated output is only
reproducible against a known input, so this refuses to run against any other
installed version rather than quietly emitting an artefact from whatever the
resolver happened to pick.

Usage:
    make osemosys-registry          # (re)generate, in an ephemeral environment
    make osemosys-registry-check    # CI drift check, exits 1 on mismatch
"""

from __future__ import annotations

import argparse
import hashlib
import importlib
import json
import re
import sys
import tomllib
from importlib.metadata import version
from pathlib import Path
from typing import Any

ARTEFACT = Path("libs/tz_ps_osemosys/src/tz_ps_osemosys/registry/osemosys.gen.json")

# (module, class, the component type we store it under). tz-osemosys names two
# entities by its own product vocabulary: its Commodity is OSeMOSYS's FUEL and
# its Impact is OSeMOSYS's EMISSION. The names are kept as tz-osemosys writes
# them here and bridged where the importer meets OSeMOSYS's set names.
_SCHEMAS = [
    ("tz.osemosys.schemas.commodity", "Commodity", "commodity"),
    ("tz.osemosys.schemas.impact", "Impact", "impact"),
    ("tz.osemosys.schemas.model", "RunSpec", "model"),
    ("tz.osemosys.schemas.region", "Region", "region"),
    ("tz.osemosys.schemas.storage", "Storage", "storage"),
    ("tz.osemosys.schemas.technology", "Technology", "technology"),
    ("tz.osemosys.schemas.time_definition", "TimeDefinition", "time_definition"),
    ("tz.osemosys.schemas.trade", "Trade", "trade"),
]

# otoole names the second region of a trade link `_REGION` so the CSV columns do
# not clash; tz-osemosys renames it on read. OSeMOSYS itself has no name for it -
# TradeRoute[r,rr,f,y] draws both from the single REGION set - so the registry
# records the name the importer will use as a coordinate.
_COLUMN_RENAMES = {"_REGION": "LINKED_REGION"}


def _default(cls: Any, meta: Any) -> Any:
    """A parameter's declared default, as a plain scalar, or None.

    tz-osemosys declares the default on the field the parameter maps to, wrapped
    in an OSeMOSYSData carrier - ``capacity_factor`` on ``Technology`` carries 1.
    Unwrapped here so the artefact holds plain JSON and the runtime needs none of
    tz-osemosys's types to read it. A required field has no default, and a
    default that is not a single scalar (a mapping keyed by region, say) is not
    one a sparse file can fall back to, so both give None.
    """
    attribute = meta.get("attribute") if isinstance(meta, dict) else None
    field = cls.model_fields.get(attribute) if attribute else None
    if field is None or field.is_required():
        return None
    value = field.default
    value = getattr(value, "data", value)
    return value if isinstance(value, (bool, int, float)) else None


def _parameters(module: str, class_name: str) -> dict[str, Any]:
    """One class's raw OSeMOSYS parameter names, index columns and defaults."""
    cls = getattr(importlib.import_module(module), class_name)
    stems: dict[str, Any] = {}
    for stem, meta in getattr(cls, "otoole_stems", {}).items():
        columns = meta.get("columns") if isinstance(meta, dict) else None
        stems[stem] = {
            "columns": [_COLUMN_RENAMES.get(c, c) for c in columns] if columns else None,
            "default": _default(cls, meta),
        }
    return {name: stems[name] for name in sorted(stems)}


def pinned_version() -> str:
    """The tz-osemosys version this artefact must be generated from."""
    with Path("pyproject.toml").open("rb") as file:
        data = tomllib.load(file)
    pin = data["tool"]["tz-ps"]["codegen-pins"].get("tz-osemosys")
    # Any exact version, a pre-release or post-release included. What is refused
    # is a range or a wildcard, not an unusual but exact number.
    if not isinstance(pin, str) or re.fullmatch(r"\d+(\.\d+)*([a-z]+\d*)?(\.\w+)*", pin) is None:
        sys.exit('[tool.tz-ps.codegen-pins] must pin tz-osemosys exactly (e.g. "0.4.0")')
    return pin


def require_pinned_version() -> None:
    """Refuse to generate from an unpinned environment.

    Without this the artefact silently tracks whatever version the resolver
    picked, so an upstream release becomes surprise drift on an unrelated pull
    request.
    """
    pinned, installed = pinned_version(), version("tz-osemosys")
    if installed != pinned:
        sys.exit(
            f"tz-osemosys {installed} is installed but pyproject pins {pinned}. "
            "Run `make osemosys-registry`, which installs the pinned version."
        )


def content_hash(payload: dict[str, Any]) -> str:
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode()).hexdigest()


def build_artefact() -> dict[str, Any]:
    entities = {
        component_type: _parameters(module, class_name)
        for module, class_name, component_type in _SCHEMAS
    }
    payload: dict[str, Any] = {
        "generator": "ci_scripts/generate_osemosys_registry.py",
        "source": "tz-osemosys",
        "tz_osemosys_version": version("tz-osemosys"),
        "entities": {name: entities[name] for name in sorted(entities)},
    }
    payload["x-content-hash"] = content_hash(payload)
    return payload


def _rendered() -> str:
    return json.dumps(build_artefact(), indent=2, sort_keys=True) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="fail on drift instead of writing")
    args = parser.parse_args()

    require_pinned_version()
    rendered = _rendered()

    if args.check:
        if not ARTEFACT.exists():
            print(f"osemosys-registry-check: {ARTEFACT} missing", file=sys.stderr)
            return 1
        if ARTEFACT.read_text(encoding="utf-8") != rendered:
            print(
                "osemosys-registry-check: osemosys.gen.json is stale or hand-edited",
                file=sys.stderr,
            )
            return 1
        print("osemosys-registry-check: up to date")
        return 0

    ARTEFACT.parent.mkdir(parents=True, exist_ok=True)
    ARTEFACT.write_text(rendered, encoding="utf-8")
    payload = build_artefact()
    print(
        f"wrote {ARTEFACT} (tz-osemosys {payload['tz_osemosys_version']}, "
        f"hash {payload['x-content-hash'][:12]})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
