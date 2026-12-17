"""Generate the Python parser of ``contracts/grammar/Expression.g4`` into ``tz_ps_expressions``.

Runs the ANTLR tool jar with Java; ``make grammar`` fetches the jar and checks its
checksum first. The refusal table and the function table, ``messages.json`` and
``functions.json`` in ``contracts/grammar/``, are copied beside the parser so that the
wheel carries them. So are the grammar itself and ``cases.json``, which the server gives an
agent as the reference of the language. The output is committed and never hand-edited.

Usage:
    make grammar        # (re)generate the parser
    make grammar-check  # CI drift check, exits 1 on drift
"""

from __future__ import annotations

import argparse
import filecmp
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
GRAMMAR_DIR = BACKEND_DIR.parent / "contracts" / "grammar"
GRAMMAR = "Expression.g4"
COPIED = ("messages.json", "functions.json", "cases.json", GRAMMAR)
OUTPUT = BACKEND_DIR / "libs" / "tz_ps_expressions" / "src" / "tz_ps_expressions" / "_generated"


def write_parser(jar: Path, destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as scratch:
        # Run from the grammar's folder with a bare file name, so the header ANTLR writes
        # into each file names no machine's path.
        subprocess.run(
            [
                "java",
                "-jar",
                str(jar.resolve()),
                "-Dlanguage=Python3",
                "-no-listener",
                "-no-visitor",
                "-Xexact-output-dir",
                "-o",
                scratch,
                GRAMMAR,
            ],
            cwd=GRAMMAR_DIR,
            check=True,
        )
        for generated in sorted(Path(scratch).glob("*.py")):
            shutil.copyfile(generated, destination / generated.name)
    (destination / "__init__.py").write_text("")
    for copied in COPIED:
        shutil.copyfile(GRAMMAR_DIR / copied, destination / copied)


def list_drift(expected: Path, committed: Path) -> list[str]:
    expected_names = {path.name for path in expected.iterdir()}
    committed_names = (
        {path.name for path in committed.iterdir() if path.name != "__pycache__"}
        if committed.is_dir()
        else set()
    )
    drift = [f"missing: {name}" for name in sorted(expected_names - committed_names)]
    drift += [f"not generated: {name}" for name in sorted(committed_names - expected_names)]
    drift += [
        f"differs: {name}"
        for name in sorted(expected_names & committed_names)
        if not filecmp.cmp(expected / name, committed / name, shallow=False)
    ]
    return drift


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--jar", type=Path, required=True, help="the ANTLR tool jar")
    parser.add_argument("--check", action="store_true", help="fail if the committed parser drifts")
    arguments = parser.parse_args(argv)
    if not arguments.check:
        shutil.rmtree(OUTPUT, ignore_errors=True)
        write_parser(arguments.jar, OUTPUT)
        print(f"wrote {OUTPUT}")
        return 0
    with tempfile.TemporaryDirectory() as scratch:
        expected = Path(scratch) / "_generated"
        write_parser(arguments.jar, expected)
        drift = list_drift(expected, OUTPUT)
    if drift:
        print(f"{OUTPUT} does not match {GRAMMAR}; run `make grammar`.", file=sys.stderr)
        for line in drift:
            print(f"  {line}", file=sys.stderr)
        return 1
    print(f"{OUTPUT} matches {GRAMMAR}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
