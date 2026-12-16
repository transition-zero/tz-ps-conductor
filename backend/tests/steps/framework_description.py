from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any

import pytest
import tz_ps_calliope  # noqa: F401  (registers the framework, as discovery would)
import yaml
from httpx2 import Response
from jsonschema import Draft202012Validator
from pytest_bdd import given, parsers, then, when
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    FieldReference,
    Framework,
    NetworkModel,
    ParameterGroup,
    ParameterType,
    PortFamily,
    ReferenceKind,
    StandardType,
    ValueType,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_pypsa.registry import load_registry_document
from tz_ps_testing.paths import REPOSITORY

from tests.steps.api_client import (
    build_client,
    components_url,
    create_network,
    create_project,
    get,
    post,
)
from tests.steps.api_lifecycle import LifecycleContext

FRAMEWORKS_URL = "/api/frameworks"
CONTRACT = REPOSITORY / "contracts" / "openapi" / "core-api.yaml"


@dataclass
class FrameworkReadContext:
    first: Response | None = None
    stub: _StubFramework | None = None


@dataclass
class FamilyPatternContext:
    pattern: str = ""
    attribute: str = ""
    component: Response | None = None
    description: Response | None = None


class _StubFramework(Framework):
    def __init__(self, name: str, declared: tuple[ComponentType, ...]) -> None:
        self._name = name
        self.declared = declared
        self.catalogue: dict[str, tuple[StandardType, ...]] = {}

    @property
    def name(self) -> str:
        return self._name

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return self.declared

    def list_standard_types(self, component_type: str) -> tuple[StandardType, ...]:
        return self.catalogue.get(self.get_component_type(component_type).name, ())

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        raise NotImplementedError("`build_component` not implemented")

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented")


@pytest.fixture
def framework_read_context() -> FrameworkReadContext:
    return FrameworkReadContext()


@pytest.fixture
def family_pattern_context() -> FamilyPatternContext:
    return FamilyPatternContext()


def _send(context: LifecycleContext, url: str, if_none_match: str | None = None) -> Response:
    assert context.client is not None, "no API has been started"
    headers = {} if if_none_match is None else {"If-None-Match": if_none_match}
    response: Response = context.client.get(url, headers=headers)
    context.response = response
    return response


def _response(context: LifecycleContext) -> Response:
    assert context.response is not None, "no request has been sent"
    return context.response


def _first_etag(context: FrameworkReadContext) -> str:
    assert context.first is not None, "nothing was read first"
    return context.first.headers["ETag"]


def _as_form(etag: str, form: str) -> str:
    return {"strong": etag, "weak": f"W/{etag}"}[form]


@when("the frameworks are listed")
def _(lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext) -> None:
    framework_read_context.first = _send(lifecycle_context, FRAMEWORKS_URL)


@when(parsers.parse("the frameworks are listed again with the {form} ETag they were served"))
def _(
    lifecycle_context: LifecycleContext,
    framework_read_context: FrameworkReadContext,
    form: str,
) -> None:
    etag = _as_form(_first_etag(framework_read_context), form)
    _send(lifecycle_context, FRAMEWORKS_URL, etag)


@when(parsers.parse('framework "{segment}" is read'))
def _(
    lifecycle_context: LifecycleContext,
    framework_read_context: FrameworkReadContext,
    segment: str,
) -> None:
    framework_read_context.first = _send(lifecycle_context, f"{FRAMEWORKS_URL}/{segment}")


@when(parsers.parse('framework "{segment}" is read again with the {form} ETag it was served'))
def _(
    lifecycle_context: LifecycleContext,
    framework_read_context: FrameworkReadContext,
    segment: str,
    form: str,
) -> None:
    etag = _as_form(_first_etag(framework_read_context), form)
    _send(lifecycle_context, f"{FRAMEWORKS_URL}/{segment}", etag)


@when(parsers.parse("framework \"{segment}\" is read with the ETag '{etag}'"))
def _(lifecycle_context: LifecycleContext, segment: str, etag: str) -> None:
    _send(lifecycle_context, f"{FRAMEWORKS_URL}/{segment}", etag)


def _assert_names(body: dict[str, Any], name: str, version: str) -> None:
    assert (body["name"], body["version"]) == (name, version), body


@then(parsers.parse('the listing holds framework "{name}" at version "{version}"'))
def _(lifecycle_context: LifecycleContext, name: str, version: str) -> None:
    items = _response(lifecycle_context).json()["items"]
    matching = [item for item in items if item["name"] == name]
    assert len(matching) == 1, items
    _assert_names(matching[0], name, version)


@then("every listed framework carries a sha256 revision and a count of its component types")
def _(lifecycle_context: LifecycleContext) -> None:
    items = _response(lifecycle_context).json()["items"]
    assert items
    for item in items:
        assert re.fullmatch(r"sha256:[0-9a-f]{64}", item["revision"]), item
        declared = Framework.get(item["name"]).component_types
        assert item["component_type_count"] == len(declared), item


@then(parsers.parse('the framework body names "{name}" at version "{version}"'))
def _(lifecycle_context: LifecycleContext, name: str, version: str) -> None:
    _assert_names(_response(lifecycle_context).json(), name, version)


@then(parsers.parse('the framework body\'s revision is not "{revision}"'))
def _(lifecycle_context: LifecycleContext, revision: str) -> None:
    assert _response(lifecycle_context).json()["revision"] != revision


@then("the ETag is the framework's revision")
def _(lifecycle_context: LifecycleContext) -> None:
    response = _response(lifecycle_context)
    assert response.headers["ETag"] == f'"{response.json()["revision"]}"'


@then("the response must be revalidated before it is reused")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _response(lifecycle_context).headers["Cache-Control"] == "no-cache"


@then("the response carries no body")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _response(lifecycle_context).content == b""


@then("the ETag is the one the first read was served")
def _(lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext) -> None:
    assert _response(lifecycle_context).headers["ETag"] == _first_etag(framework_read_context)


_TYPE_READ = (
    r'(?P<read>the component type list|component type "[^"]+"|the standard types of "[^"]+")'
)


def _build_type_url(read: str, framework: str) -> str:
    listing = f"{FRAMEWORKS_URL}/{framework}/component-types"
    if read == "the component type list":
        return listing
    if read.startswith("the standard types of "):
        segment = read.removeprefix("the standard types of ").strip(chr(34))
        return f"{listing}/{segment}/standard-types"
    return f"{listing}/{read.removeprefix('component type ').strip(chr(34))}"


def _build_parameter_type(framework: str, name: str, description: str) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=framework,
        value_type=ValueType.FLOAT,
        display_name=name,
        description=description,
        is_output_field=False,
        kind=AttributeKind.INPUT,
    )


def _install_stub(
    context: FrameworkReadContext, monkeypatch: pytest.MonkeyPatch, stub: _StubFramework
) -> None:
    installed = {item.normalised_name: item for item in Framework.list_frameworks()}
    monkeypatch.setattr(
        "tz_ps_models.framework._frameworks", {**installed, stub.normalised_name: stub}
    )
    context.stub = stub


@given(
    parsers.parse(
        'a stub framework "{framework}" declaring a "{component_type}" at "{url_token}" '
        'with a field "{field}"'
    )
)
def _(
    framework_read_context: FrameworkReadContext,
    monkeypatch: pytest.MonkeyPatch,
    framework: str,
    component_type: str,
    url_token: str,
    field: str,
) -> None:
    declared = ComponentType(
        name=component_type,
        url_token=url_token,
        framework_name=framework,
        parameter_types=(_build_parameter_type(framework, field, "before"),),
    )
    _install_stub(framework_read_context, monkeypatch, _StubFramework(framework, (declared,)))


@given(
    parsers.parse(
        'a stub framework "{framework}" declaring a "{component_type}" at "{url_token}" '
        'whose output "{output}" sits after its input "{input_}" in group "{group}"'
    )
)
def _(
    framework_read_context: FrameworkReadContext,
    monkeypatch: pytest.MonkeyPatch,
    framework: str,
    component_type: str,
    url_token: str,
    output: str,
    input_: str,
    group: str,
) -> None:
    declared = ComponentType(
        name=component_type,
        url_token=url_token,
        framework_name=framework,
        parameter_types=(
            _build_parameter_type(framework, input_, "the input").model_copy(
                update={"group": ParameterGroup(group)}
            ),
            _build_parameter_type(framework, output, "the output").model_copy(
                update={
                    "is_output_field": True,
                    "kind": AttributeKind.RESULT,
                    "group": ParameterGroup(group),
                    "paired_input": input_,
                }
            ),
        ),
    )
    _install_stub(framework_read_context, monkeypatch, _StubFramework(framework, (declared,)))


@given(
    parsers.parse(
        'a stub framework "{framework}" declaring "{first}" at "{first_token}", then '
        '"{second}" at "{second_token}", each naming a "{target}" at "{target_token}"'
    )
)
def _(
    framework_read_context: FrameworkReadContext,
    monkeypatch: pytest.MonkeyPatch,
    framework: str,
    first: str,
    first_token: str,
    second: str,
    second_token: str,
    target: str,
    target_token: str,
) -> None:
    naming = _build_parameter_type(framework, "bus", "names the target").model_copy(
        update={
            "references": FieldReference(kind=ReferenceKind.COMPONENT, component_types=(target,))
        }
    )
    declared = tuple(
        ComponentType(
            name=name, url_token=url_token, framework_name=framework, parameter_types=(naming,)
        )
        for name, url_token in ((first, first_token), (second, second_token))
    )
    target_type = ComponentType(name=target, url_token=target_token, framework_name=framework)
    _install_stub(
        framework_read_context, monkeypatch, _StubFramework(framework, (*declared, target_type))
    )


@given(
    parsers.parse(
        'a stub framework "{framework}" declaring a "{component_type}" at "{url_token}" '
        'with a port family "{family}" based on "{base}"'
    )
)
def _(
    framework_read_context: FrameworkReadContext,
    monkeypatch: pytest.MonkeyPatch,
    framework: str,
    component_type: str,
    url_token: str,
    family: str,
    base: str,
) -> None:
    declared = ComponentType(
        name=component_type,
        url_token=url_token,
        framework_name=framework,
        parameter_types=(_build_parameter_type(framework, base, "the base"),),
        port_families=(
            PortFamily(name=family, base=base, input=True, pattern=rf"^{family}\d+(?![\s\S])"),
        ),
    )
    _install_stub(framework_read_context, monkeypatch, _StubFramework(framework, (declared,)))


@when(
    parsers.parse('the stub framework\'s port family "{family}" lists its members as "{members}"')
)
def _(framework_read_context: FrameworkReadContext, family: str, members: str) -> None:
    stub = framework_read_context.stub
    assert stub is not None, "no stub framework was installed"
    stub.declared = tuple(
        declared.model_copy(
            update={
                "port_families": tuple(
                    listed.model_copy(update={"members": members})
                    if listed.name == family
                    else listed
                    for listed in declared.port_families
                )
            }
        )
        for declared in stub.declared
    )


@when(parsers.parse('the stub framework\'s field "{field}" is described differently'))
def _(framework_read_context: FrameworkReadContext, field: str) -> None:
    stub = framework_read_context.stub
    assert stub is not None, "no stub framework was installed"
    stub.declared = tuple(
        declared.model_copy(
            update={"parameter_types": (_build_parameter_type(stub.name, field, "after"),)}
        )
        for declared in stub.declared
    )


@when(parsers.re(_TYPE_READ + r' of framework "(?P<framework>[^"]+)" (?:is|are) read'))
def _(
    lifecycle_context: LifecycleContext,
    framework_read_context: FrameworkReadContext,
    read: str,
    framework: str,
) -> None:
    framework_read_context.first = _send(lifecycle_context, _build_type_url(read, framework))


@when(
    parsers.re(
        _TYPE_READ + r' of framework "(?P<framework>[^"]+)" (?:is|are) read again with the '
        r"(?P<form>strong|weak) ETag it was served"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    framework_read_context: FrameworkReadContext,
    read: str,
    framework: str,
    form: str,
) -> None:
    etag = _as_form(_first_etag(framework_read_context), form)
    _send(lifecycle_context, _build_type_url(read, framework), etag)


_DESCRIBED_READ = r'(?P<read>the component type list|component type "[^"]+"|the solve options)'


def _build_described_url(read: str, framework: str, descriptions: bool) -> str:
    if read == "the solve options":
        url = f"{FRAMEWORKS_URL}/{framework}/solve-options"
    else:
        url = _build_type_url(read, framework)
    return f"{url}?descriptions=true" if descriptions else url


@when(
    parsers.re(
        _DESCRIBED_READ + r' of framework "(?P<framework>[^"]+)" (?:is|are) read '
        r"without asking for descriptions$"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    framework_read_context: FrameworkReadContext,
    read: str,
    framework: str,
) -> None:
    url = _build_described_url(read, framework, descriptions=False)
    framework_read_context.first = _send(lifecycle_context, url)


@when(
    parsers.re(
        _DESCRIBED_READ + r' of framework "(?P<framework>[^"]+)" (?:is|are) read '
        r"asking for descriptions$"
    )
)
def _(lifecycle_context: LifecycleContext, read: str, framework: str) -> None:
    _send(lifecycle_context, _build_described_url(read, framework, descriptions=True))


def _iterate_objects(value: Any) -> Any:
    if isinstance(value, dict):
        yield value
        for held in value.values():
            yield from _iterate_objects(held)
    elif isinstance(value, list):
        for held in value:
            yield from _iterate_objects(held)


@then("no object in the body carries a description")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _response(lifecycle_context).json()
    assert [held for held in _iterate_objects(body) if "description" in held] == []


@then("every type, field and option in the body carries its description")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _response(lifecycle_context).json()
    described = body["items"] if "items" in body else [body, *body["fields"]]
    assert len(described) > 1
    for held in described:
        assert isinstance(held.get("description"), str), held
    assert any(held["description"] for held in described), described


@when("GET /api/component-types is requested")
def _(lifecycle_context: LifecycleContext) -> None:
    _send(lifecycle_context, "/api/component-types")


@then(parsers.parse("the listing holds {count:d} component types, in url token order"))
def _(lifecycle_context: LifecycleContext, count: int) -> None:
    tokens = [item["url_token"] for item in _response(lifecycle_context).json()["items"]]
    assert len(tokens) == count, tokens
    assert tokens == sorted(tokens), tokens


@then("each listed type carries its spellings, description, field count and display")
def _(lifecycle_context: LifecycleContext) -> None:
    framework = Framework.get("pypsa")
    for item in _response(lifecycle_context).json()["items"]:
        declared = framework.get_component_type(item["component_type"])
        assert item == {
            "component_type": declared.name,
            "url_token": declared.url_token,
            "description": declared.description,
            "field_count": len(declared.parameter_types),
            "display": declared.display.model_dump(mode="json"),
        }


@then(
    parsers.parse(
        'listed type "{url_token}" is drawn as "{glyph}" at rank {rank:d}, listed "{visibility}"'
    )
)
def _(
    lifecycle_context: LifecycleContext, url_token: str, glyph: str, rank: int, visibility: str
) -> None:
    items = _response(lifecycle_context).json()["items"]
    listed = next(item for item in items if item["url_token"] == url_token)
    assert _build_drawing(listed["display"]) == (glyph, rank, visibility)


@then(parsers.parse('the type is drawn as "{glyph}" at rank {rank:d}, listed "{visibility}"'))
def _(lifecycle_context: LifecycleContext, glyph: str, rank: int, visibility: str) -> None:
    body = _response(lifecycle_context).json()
    assert _build_drawing(body["display"]) == (glyph, rank, visibility)


def _build_drawing(display: dict[str, Any]) -> tuple[str, int, str]:
    return display["glyph"], display["rank"], display["visibility"]


@then("the listed types fall in these sections, in this order")
def _(lifecycle_context: LifecycleContext, datatable: list[list[str]]) -> None:
    items = _response(lifecycle_context).json()["items"]
    expected = [(section, types.split(", ")) for section, types in datatable[1:]]
    assert _build_sections(items) == expected


def _build_sections(items: list[dict[str, Any]]) -> list[tuple[str, list[str]]]:
    ranks_by_slug: dict[str, set[int]] = {}
    for item in items:
        section = item["display"]["section"]
        ranks_by_slug.setdefault(section["slug"], set()).add(section["rank"])
    assert all(len(ranks) == 1 for ranks in ranks_by_slug.values()), ranks_by_slug
    slugs = sorted(ranks_by_slug, key=lambda slug: min(ranks_by_slug[slug]))
    by_rank = sorted(items, key=lambda item: item["display"]["rank"])
    sections = []
    for slug in slugs:
        in_section = [item for item in by_rank if item["display"]["section"]["slug"] == slug]
        tokens = []
        for item in in_section:
            if item["display"]["parent"] is not None:
                continue
            tokens.append(item["url_token"])
            tokens += [
                child["url_token"]
                for child in in_section
                if child["display"]["parent"] == item["url_token"]
            ]
        sections.append((slug, tokens))
    listed = [token for _, tokens in sections for token in tokens]
    assert sorted(listed) == sorted(item["url_token"] for item in items), sections
    return sections


@then(parsers.parse('listed type "{url_token}" is listed under "{parent}"'))
def _(lifecycle_context: LifecycleContext, url_token: str, parent: str) -> None:
    items = _response(lifecycle_context).json()["items"]
    listed = next(item for item in items if item["url_token"] == url_token)
    assert listed["display"]["parent"] == parent


@then(parsers.parse('the type is listed in section "{slug}" under "{parent}"'))
def _(lifecycle_context: LifecycleContext, slug: str, parent: str) -> None:
    display = _response(lifecycle_context).json()["display"]
    assert (display["section"]["slug"], display["parent"]) == (slug, parent)


@then(parsers.parse('the body describes "{component_type}" at url token "{url_token}"'))
def _(lifecycle_context: LifecycleContext, component_type: str, url_token: str) -> None:
    body = _response(lifecycle_context).json()
    declared = Framework.get("pypsa").get_component_type(component_type)
    assert (body["component_type"], body["url_token"]) == (component_type, url_token), body
    assert body["description"] == declared.description


@then(parsers.parse("its fields are the {component_type}'s parameter types, in declared order"))
def _(lifecycle_context: LifecycleContext, component_type: str) -> None:
    fields = _response(lifecycle_context).json()["fields"]
    declared = Framework.get("pypsa").get_component_type(component_type).parameter_types
    assert len(declared) > 1
    assert fields == [
        {
            "name": parameter_type.name,
            "display_name": parameter_type.display_name,
            "description": parameter_type.description,
            "value_type": parameter_type.value_type.value,
            "unit": parameter_type.unit,
            "default": parameter_type.default,
            "required": parameter_type.required,
            "series_support": parameter_type.series_support.value,
            "is_output": parameter_type.is_output_field,
            "kind": parameter_type.kind.value,
            "curve": None if parameter_type.curve is None else parameter_type.curve.model_dump(),
            "references": None
            if parameter_type.references is None
            else parameter_type.references.model_dump(mode="json"),
            "default_rank": parameter_type.default_rank,
            "group": None if parameter_type.group is None else parameter_type.group.value,
            "paired_input": parameter_type.paired_input,
            "allowed_values": None
            if parameter_type.allowed_values is None
            else [choice.model_dump() for choice in parameter_type.allowed_values],
        }
        for parameter_type in declared
    ]


@then("no field's description carries its unit")
def _(lifecycle_context: LifecycleContext) -> None:
    fields = [field for field in _response(lifecycle_context).json()["fields"] if field["unit"]]
    assert fields
    for field in fields:
        assert f"[{field['unit']}]" not in field["description"], field


@then(parsers.parse('field "{name}" has unit {unit}, default {default} and required {required}'))
def _(
    lifecycle_context: LifecycleContext, name: str, unit: str, default: str, required: str
) -> None:
    fields = {field["name"]: field for field in _response(lifecycle_context).json()["fields"]}
    described = [fields[name][key] for key in ("unit", "default", "required")]
    # Compared as JSON text because 0 == False in Python.
    assert json.dumps(described) == f"[{unit}, {default}, {required}]", fields[name]


@then(parsers.parse('the ETag is framework "{framework}"\'s revision, quoted'))
def _(lifecycle_context: LifecycleContext, framework: str) -> None:
    etag = _response(lifecycle_context).headers["ETag"]
    assert etag == f'"{Framework.get(framework).revision}"'


@then(parsers.parse('the ETag is not framework "{framework}"\'s revision, quoted'))
def _(lifecycle_context: LifecycleContext, framework: str) -> None:
    etag = _response(lifecycle_context).headers["ETag"]
    assert etag != f'"{Framework.get(framework).revision}"'


@when(
    parsers.re(
        _TYPE_READ + r' of framework "(?P<framework>[^"]+)" (?:is|are) read with the '
        r"framework's revision as its ETag"
    )
)
def _(lifecycle_context: LifecycleContext, read: str, framework: str) -> None:
    etag = f'"{Framework.get(framework).revision}"'
    _send(lifecycle_context, _build_type_url(read, framework), etag)


@then("the ETag is not the one the first read was served")
def _(lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext) -> None:
    assert _response(lifecycle_context).headers["ETag"] != _first_etag(framework_read_context)


def _find_field(context: LifecycleContext, name: str) -> dict[str, Any]:
    fields: dict[str, dict[str, Any]] = {
        field["name"]: field for field in _response(context).json()["fields"]
    }
    return fields[name]


@then(parsers.parse('field "{name}" has curve {curve}'))
def _(lifecycle_context: LifecycleContext, name: str, curve: str) -> None:
    field = _find_field(lifecycle_context, name)
    assert field["curve"] == json.loads(curve), field


def _port_families(context: LifecycleContext) -> list[dict[str, Any]]:
    families: list[dict[str, Any]] = _response(context).json()["port_families"]
    return families


@then(parsers.parse("the type's port families are the {component_type}'s"))
def _(lifecycle_context: LifecycleContext, component_type: str) -> None:
    declared = Framework.get("pypsa").get_component_type(component_type).port_families
    assert declared
    assert _port_families(lifecycle_context) == [
        family.model_dump(mode="json") for family in declared
    ]


@then(
    parsers.re(
        r'it has the (?P<direction>input|output) port family "(?P<name>[^"]+)" '
        r'based on "(?P<base>[^"]+)"'
    )
)
def _(lifecycle_context: LifecycleContext, direction: str, name: str, base: str) -> None:
    expected = {"name": name, "base": base, "input": direction == "input"}
    families = [
        {key: family[key] for key in expected} for family in _port_families(lifecycle_context)
    ]
    assert expected in families, families


@then("the type has no port families")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _port_families(lifecycle_context) == []


@then(parsers.parse('field "{name}" has references {references}'))
def _(lifecycle_context: LifecycleContext, name: str, references: str) -> None:
    field = _find_field(lifecycle_context, name)
    assert field["references"] == json.loads(references), field


@then(parsers.parse('field "{name}" has kind "{kind}"'))
def _(lifecycle_context: LifecycleContext, name: str, kind: str) -> None:
    field = _find_field(lifecycle_context, name)
    assert field.get("kind") == kind, field


@then(parsers.parse('field "{name}" has default rank {rank}'))
def _(lifecycle_context: LifecycleContext, name: str, rank: str) -> None:
    field = _find_field(lifecycle_context, name)
    assert field["default_rank"] == json.loads(rank), field


@then(parsers.parse('field "{name}" has group {group} and paired input {paired}'))
def _(lifecycle_context: LifecycleContext, name: str, group: str, paired: str) -> None:
    field = _find_field(lifecycle_context, name)
    assert (field["group"], field["paired_input"]) == (json.loads(group), json.loads(paired)), field


@then(parsers.re(r"its ranked (?P<kind>inputs|outputs) are, in rank order, (?P<names>.+)"))
def _(lifecycle_context: LifecycleContext, kind: str, names: str) -> None:
    ranked = sorted(
        (field["default_rank"], field["name"])
        for field in _response(lifecycle_context).json()["fields"]
        if field["default_rank"] is not None and field["is_output"] is (kind == "outputs")
    )
    expected = [] if names == "none" else names.split(", ")
    assert [name for _, name in ranked] == expected
    assert [rank for rank, _ in ranked] == list(range(1, len(expected) + 1))


@then(parsers.parse('port family "{name}" has references {references}'))
def _(lifecycle_context: LifecycleContext, name: str, references: str) -> None:
    families = {family["name"]: family for family in _port_families(lifecycle_context)}
    assert families[name]["references"] == json.loads(references), families[name]


def _list_referrers(context: LifecycleContext) -> list[str]:
    return [
        f"{referrer['component_type']}.{referrer['field']}"
        for referrer in _response(context).json()["referenced_by"]
        if referrer["pattern"] is None
    ]


@then(
    parsers.parse(
        'the type is referenced by the "{family}" port family of "{first}" and "{second}"'
    )
)
def _(lifecycle_context: LifecycleContext, family: str, first: str, second: str) -> None:
    listed = _response(lifecycle_context).json()["referenced_by"]
    families = [
        referrer["component_type"]
        for referrer in listed
        if referrer["pattern"] is not None and referrer["field"] == family
    ]
    assert families == [first, second], listed


@then(
    parsers.parse(
        'the "{family}" port family of "{component_type}" is listed among the referrers '
        "with its pattern"
    )
)
def _(lifecycle_context: LifecycleContext, family: str, component_type: str) -> None:
    declared = Framework.get("pypsa").get_component_type(component_type).port_families
    pattern = next(port.pattern for port in declared if port.name == family)
    listed = _response(lifecycle_context).json()["referenced_by"]
    expected = {
        "component_type": component_type,
        "field": family,
        "pattern": pattern,
    }
    assert expected in listed, listed


@then(parsers.parse('the referrer "{component_type}.{field}" carries no pattern'))
def _(lifecycle_context: LifecycleContext, component_type: str, field: str) -> None:
    listed = _response(lifecycle_context).json()["referenced_by"]
    expected = {
        "component_type": component_type,
        "field": field,
        "pattern": None,
    }
    assert expected in listed, listed


@then(parsers.re(r'the type is referenced by (?P<referrers>"[^"]+"(?:, "[^"]+")*)$'))
def _(lifecycle_context: LifecycleContext, referrers: str) -> None:
    listed = _list_referrers(lifecycle_context)
    for referrer in re.findall(r'"([^"]+)"', referrers):
        assert referrer in listed, listed


@then(parsers.parse('the type is not referenced by "{referrer}"'))
def _(lifecycle_context: LifecycleContext, referrer: str) -> None:
    listed = _list_referrers(lifecycle_context)
    assert listed
    assert referrer not in listed, listed


@then("the type is referenced by no field")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _response(lifecycle_context).json()["referenced_by"] == []


@then("the type's referrers are in url token order, then in declared order")
def _(lifecycle_context: LifecycleContext) -> None:
    framework = Framework.get("pypsa")

    def rank(referrer: dict[str, Any]) -> tuple[str, int]:
        declared = framework.get_component_type(referrer["component_type"])
        names = [parameter_type.name for parameter_type in declared.parameter_types]
        if referrer["pattern"] is not None:
            families = [family.name for family in declared.port_families]
            return declared.url_token, len(names) + families.index(referrer["field"])
        return declared.url_token, names.index(referrer["field"])

    listed = _response(lifecycle_context).json()["referenced_by"]
    assert any(referrer["pattern"] is not None for referrer in listed), listed
    assert listed == sorted(listed, key=rank)


@then(parsers.re(r"the type's referrers are exactly (?P<referrers>\"[^\"]+\"(?:, \"[^\"]+\")*)$"))
def _(lifecycle_context: LifecycleContext, referrers: str) -> None:
    assert _list_referrers(lifecycle_context) == re.findall(r'"([^"]+)"', referrers)


@when(parsers.parse('the stub framework ships a standard type "{name}" for "{component_type}"'))
def _(framework_read_context: FrameworkReadContext, name: str, component_type: str) -> None:
    stub = framework_read_context.stub
    assert stub is not None, "no stub framework was installed"
    stub.catalogue[component_type] = (StandardType(name=name, values={"f_nom": 50.0}),)


def _list_standard_types(context: LifecycleContext) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = _response(context).json()["items"]
    return items


@then(parsers.parse('the standard types listed are the "{table}" the framework ships, by name'))
def _(lifecycle_context: LifecycleContext, table: str) -> None:
    shipped = [row["name"] for row in load_registry_document()["standard_types"][table]]
    listed = [item["name"] for item in _list_standard_types(lifecycle_context)]
    assert shipped
    assert listed == sorted(shipped), listed


@then(
    parsers.parse(
        'standard type "{name}" has "r_per_length" {r_per_length:g}, "f_nom" {f_nom:g} '
        'and "mounting" "{mounting}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    name: str,
    r_per_length: float,
    f_nom: float,
    mounting: str,
) -> None:
    entries = {item["name"]: item for item in _list_standard_types(lifecycle_context)}
    values = entries[name]["values"]
    expected = {"r_per_length": r_per_length, "f_nom": f_nom, "mounting": mounting}
    assert {key: values[key] for key in expected} == expected, entries[name]


@then("no standard types are listed")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _list_standard_types(lifecycle_context) == []


@when(parsers.parse("a client gets the {framework} {component_type} component type"))
def _(lifecycle_context: LifecycleContext, framework: str, component_type: str) -> None:
    url_token = Framework.get(framework).get_component_type(component_type).url_token
    _send(lifecycle_context, f"{FRAMEWORKS_URL}/{framework}/component-types/{url_token}")


@then(parsers.parse('its families include "{family}" with a pattern that fully matches "{member}"'))
def _(
    lifecycle_context: LifecycleContext,
    family_pattern_context: FamilyPatternContext,
    family: str,
    member: str,
) -> None:
    assert _response(lifecycle_context).status_code == 200
    families = {listed["name"]: listed for listed in _port_families(lifecycle_context)}
    assert family in families, sorted(families)
    family_pattern_context.pattern = families[family].get("pattern", "")
    assert re.fullmatch(family_pattern_context.pattern, member), families[family]


@then(parsers.parse('its family "{family}" lists its members as "{members}"'))
def _(lifecycle_context: LifecycleContext, family: str, members: str) -> None:
    assert _response(lifecycle_context).status_code == 200
    families = {listed["name"]: listed for listed in _port_families(lifecycle_context)}
    assert family in families, sorted(families)
    assert families[family].get("members") == members, families[family]


@then(parsers.parse('the pattern does not match "{non_member}"'))
def _(family_pattern_context: FamilyPatternContext, non_member: str) -> None:
    assert family_pattern_context.pattern
    assert re.fullmatch(family_pattern_context.pattern, non_member) is None


@given(parsers.parse('a Calliope Tech holding "{attribute}"'))
def _(
    lifecycle_context: LifecycleContext,
    family_pattern_context: FamilyPatternContext,
    attribute: str,
) -> None:
    client = build_client(lifecycle_context.stack)
    lifecycle_context.client = client
    assert create_project(client).status_code == 201
    assert create_network(client, framework="calliope").status_code == 201
    body = {"component_type": "Tech", "name": "ccgt", "base_tech": "supply", attribute: 750.0}
    written = post(client, components_url("techs"), body)
    assert written.status_code == 201, written.json()
    family_pattern_context.attribute = attribute


@when("the component and its type's description are read over HTTP")
def _(lifecycle_context: LifecycleContext, family_pattern_context: FamilyPatternContext) -> None:
    assert lifecycle_context.client is not None, "no API has been started"
    client = lifecycle_context.client
    family_pattern_context.component = get(client, components_url("techs"))
    family_pattern_context.description = get(
        client, f"{FRAMEWORKS_URL}/calliope/component-types/techs"
    )


def _validate_against_contract(contract: dict[str, Any], schema: str, body: Any) -> None:
    rooted = {"$ref": f"#/components/schemas/{schema}", "components": contract["components"]}
    Draft202012Validator(rooted).validate(body)


@then(
    "both responses validate against contracts/openapi/core-api.yaml, including the "
    "required PortFamily pattern"
)
def _(family_pattern_context: FamilyPatternContext) -> None:
    contract = yaml.safe_load(CONTRACT.read_text(encoding="utf-8"))
    assert "pattern" in contract["components"]["schemas"]["PortFamily"]["required"]
    component, description = family_pattern_context.component, family_pattern_context.description
    assert component is not None and component.status_code == 200
    assert description is not None and description.status_code == 200
    (held,) = [item for item in component.json()["items"] if item["name"] == "ccgt"]
    assert held[family_pattern_context.attribute] == 750.0, held
    _validate_against_contract(contract, "ComponentPage", component.json())
    _validate_against_contract(contract, "ComponentTypeDescription", description.json())
