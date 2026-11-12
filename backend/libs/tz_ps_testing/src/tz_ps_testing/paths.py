from __future__ import annotations

from pathlib import Path

# Counted from this module, never from a test file: mutmut runs a suite from a copy one
# folder deeper, where a test's own parents no longer reach these folders.
BACKEND = Path(__file__).resolve().parents[4]
REPOSITORY = BACKEND.parent
