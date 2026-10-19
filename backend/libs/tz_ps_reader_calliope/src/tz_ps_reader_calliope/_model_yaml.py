"""A Calliope model.yaml read by Calliope itself.

Only Calliope resolves a definition's ``import`` list, templates, data tables on disk and
``math_paths``, so this is the one reader module that imports it, and only the ``yaml``
extra installs it. No scenario or override is applied: the file loader takes a path alone.
"""

from __future__ import annotations

from pathlib import Path

import calliope.model
from tz_ps_calliope import ReadModel
from tz_ps_ports import LoadFailureReason, NetworkLoadError
from tz_ps_reader_support import as_load_failure, validate_path_is_openable

from tz_ps_reader_calliope._read_model import build_read_model


def read_model_yaml(path: Path | str) -> ReadModel:
    validate_path_is_openable(path)
    try:
        # A Path, never a str: Calliope reads a str that names no file as YAML text.
        model = calliope.model.read_yaml(Path(path))
    except OSError as error:
        reason, detail = as_load_failure(error)
        raise NetworkLoadError(reason, detail) from error
    except Exception as error:
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT, f"Calliope could not read the model: {error}"
        ) from error
    return build_read_model(model.inputs, model.dump_all_attrs(), Path(path).stem)
