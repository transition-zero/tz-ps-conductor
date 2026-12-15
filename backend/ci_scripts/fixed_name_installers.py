"""Copy each desktop installer to a name without its version, and print the copies' paths.

    python ci_scripts/fixed_name_installers.py --version VERSION --out DIR desktop/*

releases/latest/download/<fixed name> then always points at the newest release's
installer. A pre-release version gets no copies, as GitHub's latest release is never a
pre-release. An installer's `.cdx.json` SBOM beside it is copied too. Each path names a file
to upload; the ones that are not installers are skipped.
"""

from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path

_SUFFIXES = (".exe", ".dmg", ".AppImage")
_SBOM = ".cdx.json"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--version", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("files", nargs="*", type=Path)
    args = parser.parse_args()

    try:
        copies = copy_fixed(args.version, args.files, args.out)
    except ValueError as error:
        print(f"::error::{error}", file=sys.stderr)
        return 1
    for copy in copies:
        print(copy)
    return 0


def copy_fixed(version: str, files: list[Path], out: Path) -> list[Path]:
    if "-" in version:
        return []
    marker = f"-{version}-"
    copies = []
    for suffix in _SUFFIXES:
        installers = [f for f in files if f.name.endswith(suffix) and marker in f.name]
        if len(installers) != 1:
            names = [f.name for f in installers]
            raise ValueError(f"expected one {suffix} installer for {version}, found {names}")
        source = installers[0]
        target = out / source.name.replace(marker, "-", 1)
        copies.append((source, target))
        sbom = source.with_name(source.name + _SBOM)
        if sbom in files:
            copies.append((sbom, target.with_name(target.name + _SBOM)))
    out.mkdir(parents=True, exist_ok=True)
    for source, target in copies:
        shutil.copyfile(source, target)
    return [target for _, target in copies]


if __name__ == "__main__":
    sys.exit(main())
