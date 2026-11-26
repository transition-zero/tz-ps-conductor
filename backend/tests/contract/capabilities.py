import httpx

_CAPABILITIES = "/capabilities"


def test_the_capabilities_are_served_with_an_etag_to_revalidate_before_reuse(
    client: httpx.Client,
) -> None:
    # Arrange
    first = client.get(_CAPABILITIES)
    assert first.status_code == httpx.codes.OK, first.text

    # Act
    again = client.get(_CAPABILITIES, headers={"If-None-Match": first.headers["ETag"]})

    # Assert
    assert first.headers["Cache-Control"] == "no-cache"
    assert again.status_code == httpx.codes.NOT_MODIFIED
    assert again.content == b""
    assert again.headers["ETag"] == first.headers["ETag"]
    assert again.headers["Cache-Control"] == "no-cache"


def test_the_installed_file_packages_make_network_files_available_as_configured(
    client: httpx.Client,
) -> None:
    # Act
    response = client.get(_CAPABILITIES)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    files = response.json()["network_files"]
    assert (files["is_available"], files["reason"], files["detail"]) == (
        True,
        "configured",
        "This server installs these network file formats.",
    ), files
    listed = [entry for entry in files["formats"] if entry["format"] == "pypsa-netcdf"]
    assert listed == [
        {
            "format": "pypsa-netcdf",
            "title": "PyPSA NetCDF",
            "framework": "PyPSA",
            "file_extension": ".nc",
            "can_import": True,
            "can_export": True,
        }
    ], files
