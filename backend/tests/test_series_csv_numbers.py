from __future__ import annotations

import struct

import duckdb

from tz_ps_conductor.series_csv import _JS_NUMBER_MACROS


def test_a_nan_with_its_sign_bit_set_is_written_as_nan() -> None:
    # Arrange
    negative_nan = struct.unpack("<d", struct.pack("<Q", 0xFFF8000000000000))[0]
    connection = duckdb.connect()
    connection.execute(_JS_NUMBER_MACROS)

    # Act
    cells = connection.execute(
        "SELECT js_number_text(CAST($1::DOUBLE AS VARCHAR)), "
        "js_number_text(CAST('nan'::DOUBLE AS VARCHAR))",
        [negative_nan],
    ).fetchone()

    # Assert
    assert cells == ("NaN", "NaN")
