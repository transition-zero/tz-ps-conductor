import sys
from pathlib import Path

FRONTEND_ROOT = "frontend/src"
FRONTEND_SHARED_DIRECTORIES = ("lib", "sdk", "ui")


def list_suites(repo_root: Path) -> list[str]:
    candidates = [
        *_directories_under(repo_root, "backend/libs", suffix="tests"),
        "backend/tests",
        "backend/tests/features",
        FRONTEND_ROOT,
        *_directories_under(repo_root, f"{FRONTEND_ROOT}/features"),
        *(f"{FRONTEND_ROOT}/{name}" for name in FRONTEND_SHARED_DIRECTORIES),
    ]
    return sorted(path for path in candidates if (repo_root / path).is_dir())


def suite_of(test_file: str, suites: list[str]) -> str | None:
    containing = [suite for suite in suites if _contains(suite, test_file)]
    return max(containing, key=len, default=None)


def _directories_under(repo_root: Path, parent: str, suffix: str = "") -> list[str]:
    parent_path = repo_root / parent
    if not parent_path.is_dir():
        return []
    return [
        str(Path(parent, child.name, suffix))
        for child in parent_path.iterdir()
        if child.is_dir()
    ]


def _contains(suite: str, test_file: str) -> bool:
    if not test_file.startswith(f"{suite}/"):
        return False
    is_directly_inside = "/" not in test_file[len(suite) + 1 :]
    return is_directly_inside or suite != FRONTEND_ROOT


if __name__ == "__main__":
    print("\n".join(list_suites(Path(sys.argv[1]))))
