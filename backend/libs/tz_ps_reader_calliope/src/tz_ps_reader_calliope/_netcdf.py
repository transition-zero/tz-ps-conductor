"""A Calliope NetCDF file read with xarray alone.

Calliope writes three groups: ``inputs`` (the data), ``results`` (empty before a solve)
and ``attrs``, whose attributes hold the model's ``config``, ``math``, ``runtime`` and
``definition`` as YAML text, as ``calliope/io.py`` serialises them.
"""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
from typing import Any

import yaml
from tz_ps_calliope import ReadModel
from tz_ps_calliope.math_yaml import load_calliope_yaml
from tz_ps_ports import LoadFailureReason, NetworkLoadError
from tz_ps_reader_support import open_dataset

from tz_ps_reader_calliope._read_model import build_read_model, listify


def read_netcdf_model(path: Path | str) -> ReadModel:
    with open_dataset(path, group="attrs") as attributes:
        decoded = decode_attributes(dict(attributes.attrs))
    if not isinstance(decoded.get("config"), Mapping):
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT, "the file holds no Calliope model config"
        )
    with open_dataset(path, group="inputs") as inputs:
        return build_read_model(inputs.load(), decoded, Path(path).stem)


def decode_attributes(attributes: dict[str, Any]) -> dict[str, Any]:
    """Undo ``calliope.io._serialise``: dictionaries were written as YAML, booleans as
    integers, None as the text "None", and a one-element list as its element."""
    for name in listify(attributes.pop("serialised_dicts", [])):
        attributes[name] = _parse_yaml(name, _get_attribute(attributes, "serialised_dicts", name))
    for name in listify(attributes.pop("serialised_bools", [])):
        attributes[name] = bool(_get_attribute(attributes, "serialised_bools", name))
    for name in listify(attributes.pop("serialised_nones", [])):
        attributes[name] = None
    for name in listify(attributes.pop("serialised_single_element_list", [])):
        attributes[name] = listify(
            _get_attribute(attributes, "serialised_single_element_list", name)
        )
    for name in listify(attributes.pop("serialised_sets", [])):
        attributes[name] = listify(_get_attribute(attributes, "serialised_sets", name))
    return attributes


def _get_attribute(attributes: Mapping[str, Any], listed_in: str, name: str) -> Any:
    if name not in attributes:
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT,
            f'{listed_in} names "{name}", which the file does not hold',
        )
    return attributes[name]


def _parse_yaml(name: str, text: Any) -> Any:
    try:
        return load_calliope_yaml(text)
    except yaml.YAMLError as error:
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT, f'the attribute "{name}" is not valid YAML'
        ) from error
