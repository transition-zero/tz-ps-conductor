from __future__ import annotations

import tempfile
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import calliope.model
import yaml
from tz_ps_calliope.export import CalliopeModelDefinition


def build_calliope_model(exported: CalliopeModelDefinition) -> calliope.model.Model:
    # Calliope takes a definition path's parent only when it names an existing file, so
    # the directory the maths files are in is passed, not a model.yaml inside it.
    with tempfile.TemporaryDirectory() as directory:
        _write_math_files(Path(directory), exported.math_files)
        model: calliope.model.Model = calliope.model.read_dict(
            exported.definition,
            data_table_dfs=exported.data_tables,
            definition_path=directory,
        )
    return model


def _write_math_files(directory: Path, math_files: Mapping[str, Mapping[str, Any]]) -> None:
    """Each path is built from a maths name that the `Global.math` check has already shown to be one
    snake_case word, so none leaves ``directory``."""
    for relative, content in math_files.items():
        path = directory / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(yaml.safe_dump(dict(content), sort_keys=False), encoding="utf-8")
