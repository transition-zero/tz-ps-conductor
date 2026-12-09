"""Generate the Calliope registry artefact.

Reads the pinned Calliope version from the ``calliope-registry`` dependency-group in
``pyproject.toml``, fetches Calliope's built-in maths files from GitHub at the matching
tag, and writes a content-hashed JSON registry into ``tz_ps_calliope``.

Calliope itself is never imported. The maths are parsed with
``tz_ps_calliope.math_yaml``, so the workspace must be synced.

Usage:
    uv run python ci_scripts/generate_calliope_registry.py          # (re)generate
    uv run python ci_scripts/generate_calliope_registry.py --check  # CI drift check
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import tomllib
import urllib.request
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import Any

from tz_ps_calliope.math_yaml import hash_math_content, load_calliope_yaml
from tz_ps_models.values import normalise_extended_float

BACKEND_DIR = Path(__file__).resolve().parent.parent
PYPROJECT = BACKEND_DIR / "pyproject.toml"
OUTPUT = (
    BACKEND_DIR
    / "libs"
    / "tz_ps_calliope"
    / "src"
    / "tz_ps_calliope"
    / "registry"
    / "calliope.gen.json"
)
# The skew check compares the artefact with the Calliope the solver runs, as
# generate_registry.py does for PyPSA.
RUNTIME_PYPROJECT = BACKEND_DIR / "libs" / "tz_ps_solver_calliope" / "pyproject.toml"
RAW_BASE = "https://raw.githubusercontent.com/calliope-project/calliope"
SCHEMA_VERSION = 1

# Raw GitHub cannot list a directory, so the files are named. A name declared in two
# files keeps its first declaration. `operate` comes last: its parameters exist for
# operate mode only (`purchased_units` there is a variable in `milp`), and Conductor
# runs base mode only.
BUILTIN_MATH_FILES = ("base", "milp", "spores", "storage_inter_cluster", "operate")

_SECTIONS = {
    "parameters": "parameter",
    "lookups": "lookup",
    "variables": "variable",
    "global_expressions": "global_expression",
    "postprocessed": "postprocessed",
}
# The sections whose expressions read parameters, scanned to decide series capability.
_EXPRESSION_SECTIONS = (
    "variables",
    "constraints",
    "global_expressions",
    "objectives",
    "postprocessed",
)
# Keys whose text names a parameter without reading it.
_NON_EXPRESSION_KEYS = frozenset({"title", "description", "unit"})
# A `where` that only tests whether a value is defined does not read it. A comparison in a
# `where` on an entry over timesteps is evaluated per timestep, so the compared names stay
# in the scan. The name is the left operand. A single `=` is a keyword argument, as in
# `sum(flow_cap, over=nodes)`, and a name after `.` is a config setting, not a parameter.
_WHERE_COMPARED_NAME = re.compile(r"(?<![\w.])([A-Za-z_]\w*)\s*(?:==|!=|<=|>=|<|>)")
# Their keys are names the author chose, so a sub-expression may be called `where`.
_NAMED_EXPRESSION_KEYS = frozenset({"sub_expressions", "slices"})

# The four build settings Conductor holds as `Global` attributes. Calliope declares them in
# its configuration schema, not in a maths file, so they are stated here.
SETTINGS: dict[str, dict[str, Any]] = {
    "ensure_feasibility": {"dtype": "bool", "default": False},
    "math": {"dtype": "string", "default": None},
    # Conductor runs base mode only.
    "mode": {"dtype": "string", "default": "base", "one_of": ["base"]},
    "objective": {"dtype": "string", "default": "min_cost_optimisation"},
}


class RegistryError(RuntimeError):
    """Raised when the registry cannot be generated."""


def _find_pin(requirements: list[str]) -> str | None:
    for requirement in requirements:
        if isinstance(requirement, str):
            match = re.fullmatch(r"calliope==(\d+(?:\.\d+)*)", requirement.strip())
            if match:
                return match.group(1)
    return None


def _read_pyproject(pyproject: Path) -> dict[str, Any]:
    with pyproject.open("rb") as stream:
        return tomllib.load(stream)


def pinned_calliope_version(pyproject: Path) -> str:
    group = "calliope-registry"
    found = _find_pin(_read_pyproject(pyproject).get("dependency-groups", {}).get(group, []))
    if found is None:
        raise RegistryError(
            f"no `calliope==X.Y.Z` pin found in the `{group}` dependency-group of {pyproject}"
        )
    return found


def pinned_runtime_version(pyproject: Path) -> str:
    """The exact Calliope version the runtime is pinned to. A lower bound is refused:
    the artefact comes from one exact version, so a range gives nothing to compare."""
    found = _find_pin(_read_pyproject(pyproject).get("project", {}).get("dependencies", []))
    if found is None:
        raise RegistryError(f"no `calliope==X.Y.Z` pin found in the dependencies of {pyproject}")
    return found


def artefact_version(artefact: Path) -> str:
    if not artefact.exists():
        raise RegistryError(f"{artefact} does not exist; run `make calliope-registry`.")
    with artefact.open(encoding="utf-8") as stream:
        return str(json.load(stream)["source"]["calliope_version"])


def check_runtime_skew(artefact: str, runtime: str) -> int:
    if artefact != runtime:
        print(
            f"calliope version skew: the registry artefact was generated from {artefact} "
            f"but the runtime pins {runtime}. Bump the `calliope-registry` "
            f"dependency-group pin and run `make calliope-registry`, or align the runtime pin."
        )
        return 1
    print(f"registry artefact and runtime agree on calliope=={artefact}.")
    return 0


def fetch_text(url: str) -> str:
    request = urllib.request.Request(url, headers={"User-Agent": "tz-ps-conductor-registry"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            body: bytes = response.read()
    except OSError as exc:
        raise RegistryError(f"failed to fetch {url}: {exc}") from exc
    return body.decode("utf-8")


def content_hash(registry: Mapping[str, Any]) -> str:
    """The sha256 of the registry's canonical JSON, excluding the hash itself."""
    payload = {key: value for key, value in registry.items() if key != "content_hash"}
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return "sha256:" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _declarations(maths: Mapping[str, Any], section: str) -> Iterator[tuple[str, dict[str, Any]]]:
    """A section's declarations. A dotted key such as `flow_cap.active: false` is
    Calliope's syntax for overriding one field of an entry declared elsewhere."""
    for name, body in (maths.get(section) or {}).items():
        if "." not in name and isinstance(body, dict):
            yield name, body


def _expression_parts(node: Any) -> Any:
    if isinstance(node, dict):
        return {
            key: (
                [_expression_parts(named) for named in value.values()]
                if key in _NAMED_EXPRESSION_KEYS and isinstance(value, dict)
                else " ".join(_WHERE_COMPARED_NAME.findall(value))
                if key == "where" and isinstance(value, str)
                else _expression_parts(value)
            )
            for key, value in node.items()
            if key not in _NON_EXPRESSION_KEYS
        }
    if isinstance(node, list):
        return [_expression_parts(item) for item in node]
    return node


def _reads_over_time(maths_files: Mapping[str, Any]) -> str:
    """The expression text of every entry indexed over timesteps, for the series scan.
    A condition contributes only the names it compares."""
    texts = []
    for maths in maths_files.values():
        for section in _EXPRESSION_SECTIONS:
            for _, body in _declarations(maths, section):
                if "timesteps" in (body.get("foreach") or ()):
                    texts.append(json.dumps(_expression_parts(body), default=str))
    return "\n".join(texts)


def _entry(kind: str, math_file: str | None, body: Mapping[str, Any]) -> dict[str, Any]:
    default = body.get("default")
    return {
        "kind": kind,
        "math_file": math_file,
        "title": body.get("title"),
        "description": body.get("description"),
        "unit": body.get("unit"),
        "default": None if default is None else normalise_extended_float(default),
        "dtype": body.get("dtype"),
        "one_of": list(body.get("one_of") or []),
        "pivot_values_to_dim": body.get("pivot_values_to_dim"),
        "resample_method": body.get("resample_method"),
        "foreach": list(body.get("foreach") or []),
        "series": False,
    }


def build_entries(maths_files: Mapping[str, Any]) -> dict[str, dict[str, Any]]:
    entries: dict[str, dict[str, Any]] = {}
    for math_file, maths in maths_files.items():
        for section, kind in _SECTIONS.items():
            for name, body in _declarations(maths, section):
                entries.setdefault(name, _entry(kind, math_file, body))
    for name, setting in SETTINGS.items():
        entries[name] = _entry("setting", None, setting)
    over_time = _reads_over_time(maths_files)
    for name, entry in entries.items():
        entry["series"] = (
            entry["kind"] == "parameter"
            and entry["resample_method"] is not None
            and re.search(rf"\b{re.escape(name)}\b", over_time) is not None
        )
    return dict(sorted(entries.items()))


def build_registry(version: str) -> dict[str, Any]:
    tag = f"v{version}"
    maths_files = {
        name: load_calliope_yaml(fetch_text(f"{RAW_BASE}/{tag}/src/calliope/math/{name}.yaml"))
        for name in BUILTIN_MATH_FILES
    }
    registry: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "source": {
            "repository": "calliope-project/calliope",
            "tag": tag,
            "calliope_version": version,
        },
        "math_files": {
            name: {
                "sha256": hash_math_content(maths),
                "dimensions": list(maths.get("dimensions") or {}),
            }
            for name, maths in maths_files.items()
        },
        "entries": build_entries(maths_files),
    }
    registry["content_hash"] = content_hash(registry)
    return registry


def render(registry: Mapping[str, Any]) -> str:
    return json.dumps(registry, indent=2) + "\n"


def check(generated: str, version: str) -> int:
    """Compare the committed artefact with ``generated``; return an exit code.

    The recorded content hash is checked first, so a hand edit is reported as one
    rather than as an artefact that is merely out of date.
    """
    if not OUTPUT.exists():
        print(f"{OUTPUT} does not exist; run `make calliope-registry`.")
        return 1
    current = OUTPUT.read_text(encoding="utf-8")
    document = json.loads(current)
    if document.get("content_hash") != content_hash(document):
        print(
            f"{OUTPUT}: the content hash does not match its content, so it was edited "
            "by hand. Run `make calliope-registry` rather than editing it."
        )
        return 1
    if current != generated:
        print(f"{OUTPUT} is out of date for calliope=={version}; run `make calliope-registry`.")
        return 1
    print(f"{OUTPUT} is up to date for calliope=={version}.")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate the Calliope registry.")
    parser.add_argument(
        "--check",
        action="store_true",
        help="verify the committed artefact matches the pinned version, without writing",
    )
    args = parser.parse_args(argv)

    version = pinned_calliope_version(PYPROJECT)
    registry = build_registry(version)
    generated = render(registry)

    if args.check:
        drift = check(generated, version)
        skew = check_runtime_skew(
            artefact_version(OUTPUT), pinned_runtime_version(RUNTIME_PYPROJECT)
        )
        return drift or skew

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(generated, encoding="utf-8")
    print(f"wrote {OUTPUT} ({len(registry['entries'])} entries, calliope {version})")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except RegistryError as error:
        print(f"error: {error}", file=sys.stderr)
        sys.exit(2)
