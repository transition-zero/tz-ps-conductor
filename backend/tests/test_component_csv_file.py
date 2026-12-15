from __future__ import annotations

import csv
import math
from pathlib import Path
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentType,
    Framework,
    NetworkKey,
    NetworkModel,
    ProjectModel,
)

from tz_ps_conductor import Project
from tz_ps_conductor.component_csv_file import read_component_csv
from tz_ps_conductor.component_edits import ComponentEdit, ComponentEditKind
from tz_ps_conductor.dependencies import get_warehouse
from tz_ps_conductor.errors import (
    ComponentFileInvalidCellError,
    ComponentFileNameMissingError,
    ComponentFileRefusedError,
    ComponentFileRepeatedColumnError,
    ComponentFileRepeatedNameError,
    ComponentFileUnknownAttributeError,
    UnreadableComponentFileError,
)

_PROJECT = "acme"

_NETWORK = "baseline"


def _get_type(name: str = "Generator") -> ComponentType:
    return Framework.get(tz_ps_pypsa.FRAMEWORK_NAME).get_component_type(name)


def _write_file(tmp_path: Path, text: str, name: str = "generators.csv") -> Path:
    path = tmp_path / name
    path.write_bytes(text.encode("utf-8"))
    return path


def _read_attributes(tmp_path: Path, text: str, name: str = "Generator") -> list[dict[str, Any]]:
    return [
        dict(edit.attributes)
        for edit in read_component_csv(_write_file(tmp_path, text), _get_type(name))
    ]


def _read_one(tmp_path: Path, header: str, cell: str, name: str = "Generator") -> Any:
    [attributes] = _read_attributes(tmp_path, f"name,{header}\ngas,{cell}\n", name)
    return attributes[header]


def _refuse(tmp_path: Path, text: str, name: str = "Generator") -> ComponentFileRefusedError:
    with pytest.raises(ComponentFileRefusedError) as refused:
        read_component_csv(_write_file(tmp_path, text), _get_type(name))
    return refused.value


def test_each_row_is_an_edit_creating_its_named_component(tmp_path: Path) -> None:
    # Arrange
    path = _write_file(tmp_path, "name,bus,p_nom\r\ngas,zone_1,100\r\nwind,zone_2,50\r\n")

    # Act
    edits = read_component_csv(path, _get_type())

    # Assert
    assert edits == [
        ComponentEdit(
            ComponentEditKind.CREATE, "Generator", "gas", {"bus": "zone_1", "p_nom": 100.0}
        ),
        ComponentEdit(
            ComponentEditKind.CREATE, "Generator", "wind", {"bus": "zone_2", "p_nom": 50.0}
        ),
    ]


def test_an_empty_cell_leaves_its_attribute_unset(tmp_path: Path) -> None:
    # Act
    attributes = _read_attributes(tmp_path, "name,bus,p_nom,carrier\ngas,zone_1, ,\n")

    # Assert
    assert attributes == [{"bus": "zone_1"}]


def test_the_name_is_trimmed_and_unguarded(tmp_path: Path) -> None:
    # Arrange
    path = _write_file(tmp_path, "name,bus\n '=peak ,zone_1\n")

    # Act
    [edit] = read_component_csv(path, _get_type())

    # Assert
    assert edit.name == "=peak"


def test_a_file_without_a_name_column_is_refused(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "Name,bus\ngas,zone_1\n")

    # Assert
    assert isinstance(refused, ComponentFileNameMissingError)
    assert str(refused) == (
        "the component file 'generators.csv' cannot be read: it holds no 'name' column"
    )


def test_a_row_with_a_blank_name_is_refused(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "bus,name\nzone_1,gas\nzone_1, \n")

    # Assert
    assert isinstance(refused, ComponentFileNameMissingError)
    assert refused.reason == "row 3 names no component in column 2 ('name')"


def test_a_header_naming_no_attribute_is_refused(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "name,bus,P_nom\ngas,zone_1,1\n")

    # Assert
    assert isinstance(refused, ComponentFileUnknownAttributeError)
    assert refused.reason == "column 3 ('P_nom') names no input attribute of Generator"


def test_a_header_naming_an_output_is_refused(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "name,p_nom_opt\ngas,1\n")

    # Assert
    assert isinstance(refused, ComponentFileUnknownAttributeError)
    assert refused.reason == "column 2 ('p_nom_opt') names no input attribute of Generator"


def test_a_port_family_member_is_read_by_its_base_attributes_type(tmp_path: Path) -> None:
    # Act
    value = _read_one(tmp_path, "efficiency2", "0.5", name="Link")

    # Assert
    assert value == 0.5


def test_two_headers_naming_one_attribute_are_refused(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "name,p_nom,bus,p_nom\ngas,1,zone_1,2\n")

    # Assert
    assert isinstance(refused, ComponentFileRepeatedColumnError)
    assert refused.reason == "columns 2 and 4 both name 'p_nom'"


def test_two_name_columns_are_refused(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "name,bus,name\ngas,zone_1,gas\n")

    # Assert
    assert isinstance(refused, ComponentFileRepeatedColumnError)
    assert refused.reason == "columns 1 and 3 both name 'name'"


def test_a_column_with_no_header_is_passed_over_while_it_is_blank(tmp_path: Path) -> None:
    # Act
    attributes = _read_attributes(tmp_path, "name,bus,\ngas,zone_1,\n")

    # Assert
    assert attributes == [{"bus": "zone_1"}]


def test_a_column_with_no_header_is_refused_where_it_holds_a_value(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "name,bus,\ngas,zone_1,\nwind,zone_1,7\n")

    # Assert
    assert isinstance(refused, ComponentFileUnknownAttributeError)
    assert refused.reason == "row 3 holds a value in column 3, which has no header"


def test_a_blank_row_is_passed_over_and_still_counted(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "name,bus\ngas,zone_1\n\n,\nwind,zone_1,x\n")

    # Assert
    assert isinstance(refused, ComponentFileUnknownAttributeError)
    assert refused.reason == "row 5 holds a value in column 3, which has no header"


def test_a_semicolon_file_reads_a_decimal_comma(tmp_path: Path) -> None:
    # Act
    attributes = _read_attributes(tmp_path, "name;bus;p_nom\ngas;zone_1;1,5\n")

    # Assert
    assert attributes == [{"bus": "zone_1", "p_nom": 1.5}]


def test_a_tab_delimited_file_is_read(tmp_path: Path) -> None:
    # Act
    attributes = _read_attributes(tmp_path, "name\tbus\tp_nom\ngas\tzone_1\t2\n")

    # Assert
    assert attributes == [{"bus": "zone_1", "p_nom": 2.0}]


def test_a_byte_order_mark_before_a_quoted_header_is_dropped(tmp_path: Path) -> None:
    # Act
    attributes = _read_attributes(tmp_path, '\N{ZERO WIDTH NO-BREAK SPACE}"name",bus\ngas,zone_1\n')

    # Assert
    assert attributes == [{"bus": "zone_1"}]


@pytest.mark.parametrize("cell", ["true", "TRUE", "True", " tRuE "])
def test_a_bool_takes_true_in_any_case(tmp_path: Path, cell: str) -> None:
    # Act
    value = _read_one(tmp_path, "p_nom_extendable", cell)

    # Assert
    assert value is True


@pytest.mark.parametrize("cell", ["false", "FALSE", "False"])
def test_a_bool_takes_false_in_any_case(tmp_path: Path, cell: str) -> None:
    # Act
    value = _read_one(tmp_path, "p_nom_extendable", cell)

    # Assert
    assert value is False


@pytest.mark.parametrize("cell", ["yes", "1", "0", "t"])
def test_a_bool_refuses_any_other_text(tmp_path: Path, cell: str) -> None:
    # Act
    refused = _refuse(tmp_path, f"name,p_nom_extendable\ngas,{cell}\n")

    # Assert
    assert isinstance(refused, ComponentFileInvalidCellError)
    assert refused.reason == "row 2, column 2 ('p_nom_extendable') holds neither true nor false"


@pytest.mark.parametrize(
    ("cell", "expected"),
    [
        ("2030", 2030),
        ("+7", 7),
        ("-12", -12),
        ('"1,234,567"', 1234567),
        ("9007199254740991", 2**53 - 1),
    ],
)
def test_an_int_takes_a_whole_number_with_its_grouping_removed(
    tmp_path: Path, cell: str, expected: int
) -> None:
    # Act
    value = _read_one(tmp_path, "build_year", cell)

    # Assert
    assert value == expected
    assert type(value) is int


@pytest.mark.parametrize("cell", ["1.5", "1e3", '"12,34"', "abc", "inf", "١٢"])
def test_an_int_refuses_what_is_not_a_whole_number(tmp_path: Path, cell: str) -> None:
    # Act
    refused = _refuse(tmp_path, f"name,build_year\ngas,{cell}\n")

    # Assert
    assert isinstance(refused, ComponentFileInvalidCellError)
    assert refused.reason == "row 2, column 2 ('build_year') holds no whole number"


@pytest.mark.parametrize("cell", ["9007199254740992", "-9007199254740992"])
def test_an_int_refuses_a_whole_number_past_a_safe_integer(tmp_path: Path, cell: str) -> None:
    # Act
    refused = _refuse(tmp_path, f"name,build_year\ngas,{cell}\n")

    # Assert
    assert isinstance(refused, ComponentFileInvalidCellError)
    assert refused.reason == (
        "row 2, column 2 ('build_year') holds a whole number too large to keep exactly"
    )


@pytest.mark.parametrize(
    ("cell", "expected"),
    [("100", 100.0), ("-.5", -0.5), ("1e3", 1000.0), ("2.5E-1", 0.25), ('"1,234.5"', 1234.5)],
)
def test_a_float_takes_a_number(tmp_path: Path, cell: str, expected: float) -> None:
    # Act
    value = _read_one(tmp_path, "p_nom", cell)

    # Assert
    assert value == expected
    assert type(value) is float


@pytest.mark.parametrize(
    ("header", "cell", "expected"),
    [
        ("p_nom_max", "inf", math.inf),
        ("p_nom_max", "+Infinity", math.inf),
        ("e_sum_min", "-INF", -math.inf),
        ("lifetime", "Infinity", math.inf),
    ],
)
def test_a_float_takes_an_infinity_where_its_default_is_not_finite(
    tmp_path: Path, header: str, cell: str, expected: float
) -> None:
    # Act
    value = _read_one(tmp_path, header, cell)

    # Assert
    assert value == expected


def test_a_float_takes_nan_where_its_default_is_not_finite(tmp_path: Path) -> None:
    # Act
    value = _read_one(tmp_path, "overnight_cost", "NAN")

    # Assert
    assert math.isnan(value)


@pytest.mark.parametrize("cell", ["\u0131nf", "-\u0131nf\u0131n\u0131ty"])
def test_a_float_refuses_a_dotless_i_spelling_of_an_infinity(tmp_path: Path, cell: str) -> None:
    # Act
    refused = _refuse(tmp_path, f"name,p_nom_max\ngas,{cell}\n")

    # Assert
    assert isinstance(refused, ComponentFileInvalidCellError)
    assert refused.reason == "row 2, column 2 ('p_nom_max') holds no finite number"


@pytest.mark.parametrize("cell", ["inf", "-Infinity", "NaN"])
def test_a_float_refuses_nan_and_the_infinities_where_its_default_is_finite(
    tmp_path: Path, cell: str
) -> None:
    # Act
    refused = _refuse(tmp_path, f"name,p_nom\ngas,{cell}\n")

    # Assert
    assert isinstance(refused, ComponentFileInvalidCellError)
    assert refused.reason == "row 2, column 2 ('p_nom') holds no finite number"


@pytest.mark.parametrize("cell", ["abc", "0x10", "1_000", "1e400", '"1,5"', "١", "1.2.3"])
def test_a_float_refuses_what_is_not_a_finite_number(tmp_path: Path, cell: str) -> None:
    # Act
    refused = _refuse(tmp_path, f"name,p_nom\ngas,{cell}\n")

    # Assert
    assert isinstance(refused, ComponentFileInvalidCellError)
    assert refused.reason == "row 2, column 2 ('p_nom') holds no finite number"


def test_a_string_keeps_its_text_with_one_formula_guard_stripped(tmp_path: Path) -> None:
    # Act
    attributes = _read_attributes(tmp_path, "name,carrier,bus\ngas,'=solar,''@zone\n")

    # Assert
    assert attributes == [{"carrier": "=solar", "bus": "'@zone"}]


def test_a_stray_quote_inside_a_cell_is_read_as_part_of_it(tmp_path: Path) -> None:
    # Act
    attributes = _read_attributes(tmp_path, 'name,carrier,p_nom\ngas,a"b,1\nwind,c,2\n')

    # Assert
    assert attributes == [{"carrier": 'a"b', "p_nom": 1.0}, {"carrier": "c", "p_nom": 2.0}]


def test_a_quote_never_closed_is_refused(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, 'name,carrier\ngas,"abc\nwind,c\n')

    # Assert
    assert isinstance(refused, UnreadableComponentFileError)
    assert refused.reason == (
        "it cannot be read as CSV at line 3, column 2 ('carrier'): unexpected end of data"
    )


@pytest.mark.parametrize(
    ("text", "where"),
    [
        ('name,carrier,p_nom\ngas,"wind"x,1\n', "line 2, column 2 ('carrier')"),
        ('name,carrier,p_nom\ngas,"a\nb"c,1\n', "line 3, column 2 ('carrier')"),
        ('name,carrier,p_nom\ngas,a,"1"x\n', "line 2, column 3 ('p_nom')"),
        ('name,carrier\ngas,a,"x"y\n', "line 2, column 3"),
        ('name,"carrier"x\ngas,a\n', "line 1, column 2"),
        ('name,carrier,bus\ngas,"a"",b","c"x\n', "line 2, column 3 ('bus')"),
        ('name,carrier,bus\ngas,a"b,"c"x\n', "line 2, column 3 ('bus')"),
    ],
)
def test_text_after_a_quoted_fields_closing_quote_is_refused_naming_its_line_and_column(
    tmp_path: Path, text: str, where: str
) -> None:
    # Act
    refused = _refuse(tmp_path, text)

    # Assert
    assert isinstance(refused, UnreadableComponentFileError)
    assert refused.reason == f"it cannot be read as CSV at {where}: ',' expected after '\"'"


def test_a_quoted_carriage_return_is_kept_in_its_cell(tmp_path: Path) -> None:
    # Act
    attributes = _read_attributes(tmp_path, 'name,carrier,p_nom\r\ngas,"a\rb",1\r\nwind,c,2\r\n')

    # Assert
    assert attributes == [{"carrier": "a\rb", "p_nom": 1.0}, {"carrier": "c", "p_nom": 2.0}]


def test_records_ending_in_a_carriage_return_alone_are_read(tmp_path: Path) -> None:
    # Act
    attributes = _read_attributes(tmp_path, "name;bus;p_nom\rgas;zone_1;1,5\rwind;zone_1;2\r")

    # Assert
    assert attributes == [{"bus": "zone_1", "p_nom": 1.5}, {"bus": "zone_1", "p_nom": 2.0}]


def test_a_cell_is_trimmed_as_the_ui_trims_it(tmp_path: Path) -> None:
    # Arrange
    no_break, mark, wide = (
        "\N{NO-BREAK SPACE}",
        "\N{ZERO WIDTH NO-BREAK SPACE}",
        "\N{IDEOGRAPHIC SPACE}",
    )
    path = _write_file(tmp_path, f"name,p_nom,carrier\n{no_break}gas{mark},{mark} 5{wide},{mark}\n")

    # Act
    [edit] = read_component_csv(path, _get_type())

    # Assert
    assert (edit.name, edit.attributes) == ("gas", {"p_nom": 5.0})


def test_a_character_the_ui_does_not_trim_is_kept(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "name,p_nom\ngas,\x1c5\n")

    # Assert
    assert isinstance(refused, ComponentFileInvalidCellError)
    assert refused.reason == "row 2, column 2 ('p_nom') holds no finite number"


@pytest.mark.parametrize("cell", ["series · 8760", "SERIES · ?", "[1, 2]"])
def test_a_series_placeholder_is_refused(tmp_path: Path, cell: str) -> None:
    # Act
    refused = _refuse(tmp_path, f'name,p_max_pu\ngas,"{cell}"\n')

    # Assert
    assert isinstance(refused, ComponentFileInvalidCellError)
    assert refused.reason == (
        "row 2, column 2 ('p_max_pu') holds a series, which is written apart from its component"
    )


@pytest.mark.parametrize("cell", ["curve · 3 points", "Curve · 1 point", '{""0"": 1}'])
def test_a_curve_placeholder_is_refused(tmp_path: Path, cell: str) -> None:
    # Act
    refused = _refuse(tmp_path, f'name,capital_cost\ngas,"{cell}"\n')

    # Assert
    assert isinstance(refused, ComponentFileInvalidCellError)
    assert refused.reason == (
        "row 2, column 2 ('capital_cost') holds no finite number (a series or curve "
        "placeholder is not read from a file)"
    )


def test_a_file_that_is_not_utf8_is_refused(tmp_path: Path) -> None:
    # Arrange
    path = tmp_path / "generators.csv"
    path.write_bytes("name,carrier\ngas,café\n".encode("latin-1"))

    # Act
    with pytest.raises(UnreadableComponentFileError) as refused:
        read_component_csv(path, _get_type())

    # Assert
    assert refused.value.reason == "it is not UTF-8 text"


def test_a_missing_file_is_refused_without_naming_its_folder(tmp_path: Path) -> None:
    # Act
    with pytest.raises(UnreadableComponentFileError) as refused:
        read_component_csv(tmp_path / "absent.csv", _get_type())

    # Assert
    assert str(tmp_path) not in str(refused.value)
    assert str(refused.value).startswith("the component file 'absent.csv' cannot be read:")


def test_a_file_with_no_header_row_is_refused(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "")

    # Assert
    assert isinstance(refused, UnreadableComponentFileError)
    assert refused.reason == "it holds no header row"


def test_a_file_past_the_uis_row_cap_is_read_whole(tmp_path: Path) -> None:
    # Arrange
    rows = "".join(f"g{index},zone_1\n" for index in range(6000))

    # Act
    attributes = _read_attributes(tmp_path, f"name,bus\n{rows}")

    # Assert
    assert len(attributes) == 6000


def test_the_edits_add_their_components_with_their_converted_values(tmp_path: Path) -> None:
    # Arrange
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name=_PROJECT))
    network = NetworkModel(
        project_name=_PROJECT, name=_NETWORK, framework_name=tz_ps_pypsa.FRAMEWORK_NAME
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name="zone_1"))
    warehouse.networks.add(network, "create network")
    path = _write_file(
        tmp_path,
        "name;bus;p_nom;p_nom_max;p_nom_extendable;build_year\ngas;zone_1;1,5;inf;TRUE;2030\n",
    )
    edits = read_component_csv(path, _get_type())

    # Act
    Project.get(_PROJECT).update_components_from_edits(_NETWORK, edits)

    # Assert
    held = warehouse.networks.get_version(NetworkKey(project=_PROJECT, name=_NETWORK)).network
    gas = held.find_component(ComponentKey(name="gas", component_type="Generator"))
    assert gas is not None
    assert gas.model_dump(include={"p_nom", "p_nom_max", "p_nom_extendable", "build_year"}) == {
        "p_nom": 1.5,
        "p_nom_max": math.inf,
        "p_nom_extendable": True,
        "build_year": 2030,
    }


@pytest.mark.parametrize("name", ["name", " name "])
def test_a_semicolon_file_with_a_quoted_blank_record_takes_its_delimiter_from_the_name_header(
    tmp_path: Path, name: str
) -> None:
    # Act
    attributes = _read_attributes(tmp_path, f'{name};bus;p_nom\ngas;zone_1;1,5\n""\n')

    # Assert
    assert attributes == [{"bus": "zone_1", "p_nom": 1.5}]


def test_a_ragged_row_in_a_semicolon_file_is_refused_with_its_row(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "name;bus;p_nom\ngas;zone_1;1,5\nwind;zone_1;2;7\n")

    # Assert
    assert isinstance(refused, ComponentFileUnknownAttributeError)
    assert refused.reason == "row 3 holds a value in column 4, which has no header"


def test_a_header_is_trimmed_as_the_ui_trims_it(tmp_path: Path) -> None:
    # Arrange
    path = _write_file(tmp_path, " name, bus ,p_nom\ngas,zone_1,1\n")

    # Act
    [edit] = read_component_csv(path, _get_type())

    # Assert
    assert (edit.name, edit.attributes) == ("gas", {"bus": "zone_1", "p_nom": 1.0})


def test_two_headers_naming_one_attribute_once_trimmed_are_refused(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "name,p_nom, p_nom\ngas,1,2\n")

    # Assert
    assert isinstance(refused, ComponentFileRepeatedColumnError)
    assert refused.reason == "columns 2 and 3 both name 'p_nom'"


def test_a_name_repeated_in_the_file_is_refused_naming_both_rows(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "name,bus\ngas,zone_1\nwind,zone_1\n gas,zone_2\n")

    # Assert
    assert isinstance(refused, ComponentFileRepeatedNameError)
    assert refused.reason == "rows 2 and 4 both name 'gas'"


@pytest.mark.parametrize("digits", [17, 5000])
def test_an_int_of_many_digits_is_refused_with_its_row_and_column(
    tmp_path: Path, digits: int
) -> None:
    # Act
    refused = _refuse(tmp_path, f"name,build_year\ngas,{'9' * digits}\n")

    # Assert
    assert isinstance(refused, ComponentFileInvalidCellError)
    assert refused.reason == (
        "row 2, column 2 ('build_year') holds a whole number too large to keep exactly"
    )


def test_an_int_with_leading_zeros_is_read_by_its_value(tmp_path: Path) -> None:
    # Act
    value = _read_one(tmp_path, "build_year", "-00000000000000002030")

    # Assert
    assert value == -2030


def test_an_int_padded_with_thousands_of_zeros_is_read_by_its_value(tmp_path: Path) -> None:
    # Act
    value = _read_one(tmp_path, "build_year", f"{'0' * 5000}2030")

    # Assert
    assert value == 2030


def test_a_text_cell_keeps_its_spaces(tmp_path: Path) -> None:
    # Act
    attributes = _read_attributes(tmp_path, "name,carrier\ngas, solar \n")

    # Assert
    assert attributes == [{"carrier": " solar "}]


def test_a_semicolon_file_refuses_a_decimal_comma_in_an_int(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "name;build_year\ngas;1,5\n")

    # Assert
    assert isinstance(refused, ComponentFileInvalidCellError)
    assert refused.reason == "row 2, column 2 ('build_year') holds no whole number"


def test_a_header_two_delimiters_split_a_name_from_keeps_the_sniffed_one(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, 'name;bus|name\ngas;zone_1|x\n""\n')

    # Assert
    assert isinstance(refused, ComponentFileNameMissingError)
    assert refused.reason == "it holds no 'name' column"


@pytest.mark.parametrize("cell", ["1,250", "1,5"])
def test_a_semicolon_file_reads_a_comma_in_an_int_as_a_decimal_mark(
    tmp_path: Path, cell: str
) -> None:
    # Act
    refused = _refuse(tmp_path, f"name;min_up_time;p_nom\ngas;{cell};{cell}\n")

    # Assert
    assert isinstance(refused, ComponentFileInvalidCellError)
    assert refused.reason == "row 2, column 2 ('min_up_time') holds no whole number"


def test_a_semicolon_file_reads_a_comma_with_three_digits_after_it_in_a_float_as_a_decimal_mark(
    tmp_path: Path,
) -> None:
    # Act
    attributes = _read_attributes(tmp_path, "name;bus;p_nom\ngas;zone_1;1,250\n")

    # Assert
    assert attributes == [{"bus": "zone_1", "p_nom": 1.25}]


def test_a_short_row_leaves_its_missing_cells_unset(tmp_path: Path) -> None:
    # Act
    attributes = _read_attributes(tmp_path, "name,bus,p_nom,carrier\ngas,zone_1\n")

    # Assert
    assert attributes == [{"bus": "zone_1"}]


def test_an_empty_cell_past_the_header_is_passed_over(tmp_path: Path) -> None:
    # Act
    attributes = _read_attributes(tmp_path, "name,bus\ngas,zone_1,\nwind,zone_1, ,\n")

    # Assert
    assert attributes == [{"bus": "zone_1"}, {"bus": "zone_1"}]


def test_a_blank_first_row_is_refused_as_the_missing_header(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "\nname,bus\ngas,zone_1\n")

    # Assert
    assert isinstance(refused, UnreadableComponentFileError)
    assert refused.reason == "its first row is blank, where the header must be"


@pytest.mark.parametrize("cell", ["{pending}", "curve · 3 points"])
def test_a_curve_placeholder_in_an_attribute_that_takes_no_curve_is_refused_alike(
    tmp_path: Path, cell: str
) -> None:
    # Act
    refused = _refuse(tmp_path, f'name,p_nom\ngas,"{cell}"\n')

    # Assert
    assert isinstance(refused, ComponentFileInvalidCellError)
    assert refused.reason == (
        "row 2, column 2 ('p_nom') holds no finite number (a series or curve placeholder is "
        "not read from a file)"
    )


@pytest.mark.parametrize("cell", ["1,234.5", "1,234,567"])
def test_a_semicolon_file_reads_no_comma_in_a_float_as_grouping(tmp_path: Path, cell: str) -> None:
    # Act
    refused = _refuse(tmp_path, f"name;p_nom\ngas;{cell}\n")

    # Assert
    assert isinstance(refused, ComponentFileInvalidCellError)
    assert refused.reason == "row 2, column 2 ('p_nom') holds no finite number"


@pytest.mark.parametrize("blank_record", ["", '""\n'])
def test_a_tab_file_whose_second_header_is_blank_refuses_a_value_under_it(
    tmp_path: Path, blank_record: str
) -> None:
    # Act
    refused = _refuse(tmp_path, f"name\t\ngas\tunexpected\n{blank_record}")

    # Assert
    assert isinstance(refused, ComponentFileUnknownAttributeError)
    assert refused.reason == "row 2 holds a value in column 2, which has no header"


@pytest.mark.parametrize("blank_record", ["", '""\n'])
def test_a_file_of_names_alone_is_read(tmp_path: Path, blank_record: str) -> None:
    # Arrange
    path = _write_file(tmp_path, f"name\ngas\nwind\n{blank_record}")

    # Act
    edits = read_component_csv(path, _get_type())

    # Assert
    assert [(edit.name, dict(edit.attributes)) for edit in edits] == [("gas", {}), ("wind", {})]


def test_a_text_cell_holding_the_nul_character_is_refused(tmp_path: Path) -> None:
    # Act
    refused = _refuse(tmp_path, "name,carrier\ngas,so\N{NULL}lar\n")

    # Assert
    assert isinstance(refused, ComponentFileInvalidCellError)
    assert refused.reason == (
        "row 2, column 2 ('carrier') holds the NUL character, which no text may hold"
    )


def test_a_path_that_cannot_name_a_file_is_refused(tmp_path: Path) -> None:
    # Act
    with pytest.raises(UnreadableComponentFileError) as refused:
        read_component_csv(tmp_path / "bad\N{NULL}.csv", _get_type())

    # Assert
    # Windows names a null character where the other platforms name a null byte.
    assert refused.value.reason in {
        "it cannot be opened: embedded null byte",
        "it cannot be opened: embedded null character",
    }
    assert str(tmp_path) not in str(refused.value)


@pytest.mark.parametrize(
    ("cell", "where"),
    [
        ("{long}", "line 2, column 2 ('carrier')"),
        ('"{long}"', "line 2, column 2 ('carrier')"),
        ('"x""\n{long}"', "line 3, column 2 ('carrier')"),
        ('x,"{long}"', "line 2, column 3 ('bus')"),
        ('"{at}"""', "line 2, column 2 ('carrier')"),
    ],
)
def test_a_field_past_the_csv_field_limit_is_refused_naming_its_column(
    tmp_path: Path, cell: str, where: str
) -> None:
    # Arrange
    limit = csv.field_size_limit()
    text = f"name,carrier,bus\ngas,{cell.format(long='a' * (limit + 1), at='a' * limit)}\n"

    # Act
    refused = _refuse(tmp_path, text)

    # Assert
    assert isinstance(refused, UnreadableComponentFileError)
    assert refused.reason == (
        f"it cannot be read as CSV at {where}: field larger than field limit ({limit})"
    )


def test_a_field_at_the_csv_field_limit_is_read(tmp_path: Path) -> None:
    # Arrange
    long = "a" * csv.field_size_limit()

    # Act
    attributes = _read_attributes(tmp_path, f"name,carrier\ngas,{long}\n")

    # Assert
    assert attributes == [{"carrier": long}]


def test_a_field_at_the_csv_field_limit_before_a_broken_quote_names_the_quotes_column(
    tmp_path: Path,
) -> None:
    # Act
    refused = _refuse(tmp_path, f'name,carrier,bus\ngas,{"a" * csv.field_size_limit()},"x"y\n')

    # Assert
    assert isinstance(refused, UnreadableComponentFileError)
    assert refused.reason == (
        "it cannot be read as CSV at line 2, column 3 ('bus'): ',' expected after '\"'"
    )
