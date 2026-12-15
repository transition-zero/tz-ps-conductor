from __future__ import annotations

from importlib.metadata import version

from tz_ps_pypsa import PyPSAFramework


def test_the_guide_links_the_docs_of_the_installed_pypsa() -> None:
    # Act
    guide = PyPSAFramework().guide

    # Assert
    assert guide.docs_url == f"https://docs.pypsa.org/v{version('pypsa')}/"


def test_every_link_in_the_notes_points_into_those_docs() -> None:
    # Arrange
    guide = PyPSAFramework().guide

    # Act
    links = [
        word.rstrip(".,")
        for notes in guide.notes.values()
        for note in notes
        for word in note.split()
        if word.startswith("http")
    ]

    # Assert
    assert links
    assert all(link.startswith(str(guide.docs_url)) for link in links)
