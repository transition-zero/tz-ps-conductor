from __future__ import annotations

import re
from pathlib import Path

import pytest
from tz_ps_testing.paths import REPOSITORY

_GOVERNANCE = ["DCO", "LICENSE", "NOTICE", "CODE_OF_CONDUCT.md", "CONTRIBUTING.md", "SECURITY.md"]

# The documents a contributor reads first, and the only ones this suite checks the links
# of. A link to a missing file reads as a broken promise rather than as a typo.
_DOCUMENTS = ["README.md", "CONTRIBUTING.md", "SECURITY.md", "CODE_OF_CONDUCT.md"]

_LINK = re.compile(r"\[[^\]]*\]\(([^)\s]+)\)")
_HEADING = re.compile(r"^#+\s+(.*?)\s*$", re.MULTILINE)


def _anchor(heading: str) -> str:
    """The fragment GitHub gives a heading: lowercased, punctuation dropped, spaces hyphened."""
    kept = re.sub(r"[^\w\- ]", "", heading.replace("`", ""))
    return kept.strip().lower().replace(" ", "-")


def _anchors(path: Path) -> set[str]:
    return {_anchor(heading) for heading in _HEADING.findall(path.read_text(encoding="utf-8"))}


def _page(document: Path, target: str) -> Path:
    """An empty target is a link inside the document itself, as `[a heading](#it)` is."""
    return REPOSITORY / target if target else document


def _relative_links(path: Path) -> list[str]:
    text = path.read_text(encoding="utf-8")
    return [link for link in _LINK.findall(text) if not re.match(r"^(https?:|mailto:)", link)]


@pytest.mark.parametrize("name", _GOVERNANCE)
def test_the_repository_root_carries_each_governance_file(name: str) -> None:
    # Assert
    assert (REPOSITORY / name).is_file()


@pytest.mark.parametrize("name", _DOCUMENTS)
def test_every_link_a_contributor_follows_resolves(name: str) -> None:
    # Arrange
    document = REPOSITORY / name

    # Act
    targets = [link.split("#")[0] for link in _relative_links(document)]

    # Assert
    missing = [target for target in targets if target and not (REPOSITORY / target).exists()]
    assert missing == []


@pytest.mark.parametrize("name", _DOCUMENTS)
def test_every_heading_a_link_names_exists(name: str) -> None:
    # Arrange
    document = REPOSITORY / name

    # Act
    fragments = [
        (link.split("#")[0], link.split("#")[1])
        for link in _relative_links(document)
        if "#" in link
    ]

    pages = [(_page(document, target), target, fragment) for target, fragment in fragments]

    # Assert
    broken = [
        f"{name} -> {target}#{fragment}"
        for page, target, fragment in pages
        if page.is_file() and fragment not in _anchors(page)
    ]
    assert broken == []


def test_the_readme_links_the_guide_the_conduct_and_the_security_policy() -> None:
    # Act
    links = set(_relative_links(REPOSITORY / "README.md"))

    # Assert
    assert {"CONTRIBUTING.md", "CODE_OF_CONDUCT.md", "SECURITY.md"} <= links


def test_the_security_policy_takes_a_report_through_github_and_not_by_email() -> None:
    # Act
    text = (REPOSITORY / "SECURITY.md").read_text(encoding="utf-8")

    # Assert
    # GitHub private vulnerability reporting opens a private advisory thread for each
    # report, so the policy names no mailbox for anyone to own (owner, 2026-11-19).
    assert "security/advisories/new" in text
    assert re.findall(r"[\w.+-]+@[\w-]+\.[\w.-]+", text) == []


def test_every_pull_request_goes_to_a_maintainer_team() -> None:
    # Act
    rules = [
        line.split()
        for line in (REPOSITORY / ".github" / "CODEOWNERS").read_text("utf-8").splitlines()
        if line.strip() and not line.startswith("#")
    ]

    # Assert
    # A fork's pull request needs a named reviewer, so the catch-all pattern has to own one.
    catch_all = [owners for pattern, *owners in rules if pattern == "*"]
    assert catch_all == [["@transition-zero/tz-conductor-admins"]]
