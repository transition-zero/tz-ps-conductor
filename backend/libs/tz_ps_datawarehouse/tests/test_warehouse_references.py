"""The reference questions, on every warehouse kind.

Each test compares the warehouse's answer against the one the model layer gives for the same
components, because a caller that reads one component must refuse exactly what a caller
holding the whole network refuses.
"""

from __future__ import annotations

from typing import Any, override

import pytest
from tz_ps_datawarehouse import NetworkWarehouse, ProjectWarehouse
from tz_ps_datawarehouse.errors import NetworkNotFoundError
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    Framework,
    NetworkKey,
    NetworkModel,
    ProjectModel,
    VersionId,
)
from tz_ps_models.component import ComponentType, PortFamily, StandardType
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.parameter import (
    FieldReference,
    ParameterType,
    ReferenceKind,
    ReferenceStrength,
    ValueType,
)
from tz_ps_models.references import list_unresolved_references

KEY = NetworkKey(project="acme", name="baseline")

_NAMES_A_BUS = FieldReference(
    kind=ReferenceKind.COMPONENT,
    component_types=("Bus",),
    strength=ReferenceStrength.REQUIRED,
)
_NAMES_A_CARRIER = FieldReference(
    kind=ReferenceKind.COMPONENT,
    component_types=("Carrier",),
    strength=ReferenceStrength.ADVISORY,
)
_NAMES_A_LINE_TYPE = FieldReference(
    kind=ReferenceKind.COMPONENT,
    component_types=("LineType",),
    strength=ReferenceStrength.REQUIRED,
    also_catalogue=True,
)
_NAMES_A_BUS_OR_A_CARRIER = FieldReference(
    kind=ReferenceKind.COMPONENT,
    component_types=("Bus", "Carrier"),
    strength=ReferenceStrength.REQUIRED,
)
_NAMES_THE_CHOSEN_TYPE = FieldReference(
    kind=ReferenceKind.COMPONENT,
    type_from_field="component",
    strength=ReferenceStrength.ADVISORY,
)
# `component_types` is dead beside `type_from_field`, which `FieldReference` documents and
# does not refuse: the type the other field holds is the one target.
_NAMES_THE_TYPE_OF_ITS_OWN_IDENTITY = FieldReference(
    kind=ReferenceKind.COMPONENT,
    type_from_field="component_type",
    strength=ReferenceStrength.REQUIRED,
)
_NAMES_THE_CHOSEN_TYPE_AND_A_CARRIER = FieldReference(
    kind=ReferenceKind.COMPONENT,
    component_types=("Carrier",),
    type_from_field="component",
    strength=ReferenceStrength.REQUIRED,
)


def _field(
    name: str, references: FieldReference | None = None, framework: str = "test_fw"
) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=framework,
        value_type=ValueType.STRING,
        display_name=name,
        is_output_field=False,
        kind=AttributeKind.INPUT,
        references=references,
    )


def _type(
    name: str,
    *fields: ParameterType,
    families: tuple[PortFamily, ...] = (),
    framework: str = "test_fw",
) -> ComponentType:
    return ComponentType(
        name=name,
        framework_name=framework,
        url_token=f"{name.lower()}s",
        parameter_types=fields,
        port_families=families,
    )


DECLARED = (
    _type("Bus"),
    _type("Carrier"),
    _type("LineType"),
    _type("Generator", _field("bus", _NAMES_A_BUS), _field("carrier", _NAMES_A_CARRIER)),
    _type("Line", _field("type", _NAMES_A_LINE_TYPE)),
    _type("Shape", _field("component"), _field("idx", _NAMES_THE_CHOSEN_TYPE)),
    _type("Store", _field("at", _NAMES_A_BUS_OR_A_CARRIER)),
    # Declares its reference on the name a component carries as its identity, which a
    # component's metadata does not hold, so the model layer checks nothing there.
    _type("Lonely", _field("name", _NAMES_A_BUS)),
    # Two families match `busN`, and `bus2` is declared with no reference of its own:
    # `ComponentType.find_reference` answers the declared field first, then the first
    # family, so a backend must do the same.
    # The first family names nothing, so no attribute it matches is checked, and the second
    # family never answers one.
    _type(
        "Hub",
        families=(
            PortFamily(name="link", base="link1", input=True, pattern=r"^link\d+(?![\s\S])"),
            PortFamily(
                name="feed",
                base="link1",
                input=True,
                pattern=r"^link\d+(?![\s\S])",
                references=_NAMES_A_BUS,
            ),
        ),
    ),
    _type(
        "Port",
        _field("bus1", _NAMES_A_BUS),
        _field("bus2"),
        families=(
            PortFamily(
                name="bus",
                base="bus1",
                input=True,
                pattern=r"^bus\d+(?![\s\S])",
                references=_NAMES_A_BUS,
            ),
            PortFamily(
                name="feed",
                base="bus1",
                input=True,
                pattern=r"^bus\d+(?![\s\S])",
                references=_NAMES_A_CARRIER,
            ),
        ),
    ),
    # A family whose reference takes its target type from another field, and names no type
    # of its own. Its rule holds a pattern where a declared rule holds an attribute name.
    _type(
        "Rig",
        _field("component"),
        families=(
            PortFamily(
                name="port",
                base="port1",
                input=True,
                pattern=r"^port\d+(?![\s\S])",
                references=_NAMES_THE_CHOSEN_TYPE,
            ),
        ),
    ),
    _type(
        "Dual",
        _field("component"),
        _field("at", _NAMES_THE_CHOSEN_TYPE_AND_A_CARRIER),
        families=(
            PortFamily(
                name="port",
                base="port1",
                input=True,
                pattern=r"^port\d+(?![\s\S])",
                references=_NAMES_THE_CHOSEN_TYPE_AND_A_CARRIER,
            ),
        ),
    ),
    # A pattern wide enough to match the identity a stored body carries. A component's
    # metadata holds no identity, so neither may a backend read one as a reference.
    _type(
        "Broad",
        families=(
            PortFamily(
                name="any",
                base="feed1",
                input=True,
                pattern=r"^[a-z_]+(?![\s\S])",
                references=_NAMES_A_BUS,
            ),
        ),
    ),
    _type(
        "Link",
        _field("bus1", _NAMES_A_BUS),
        families=(
            PortFamily(
                name="bus",
                base="bus1",
                input=True,
                pattern=r"^bus(?:[2-9]|[1-9]\d+)(?![\s\S])",
                references=_NAMES_A_BUS,
            ),
        ),
    ),
)

STANDARD_TYPES = {"LineType": ["shipped-240"]}


def _component(component_type: str, name: str, **values: Any) -> ComponentModel:
    return ComponentModel(component_type=component_type, name=name, **values)


HELD_COMPONENTS = (
    _component("Bus", "north"),
    _component("Carrier", "wind"),
    # Every awkward shape at once: a required reference that resolves and one that does not,
    # an advisory one, a catalogue name, a grown port, and a type chosen by another field.
    _component("Generator", "gas", bus="north", carrier="coal"),
    _component("Generator", "orphan", bus="nowhere", carrier="wind"),
    _component("Line", "shipped", type="shipped-240"),
    _component("Line", "invented", type="invented-240"),
    _component("Link", "join", bus1="north", bus2="nowhere", bus3="north"),
    _component("Shape", "on_bus", component="Bus", idx="north"),
    _component("Shape", "on_line", component="Line", idx="north"),
    # An attribute that may name either type resolves when either one holds the name.
    _component("Store", "by_bus", at="north"),
    _component("Store", "by_carrier", at="wind"),
    _component("Store", "nowhere", at="void"),
    # A blank reference names nothing and is not checked.
    _component("Generator", "blank", bus="", carrier="wind"),
    _component("Port", "joint", bus1="north", bus2="void", bus3="void"),
    # The first family resolves this, so a reader that filtered before it chose the family
    # would answer the second family's rule instead.
    _component("Port", "covered", bus1="north", bus3="north"),
    # The first family of this type names nothing, so the attribute it owns is not checked,
    # whatever the second family says.
    _component("Hub", "quiet", link2="void"),
    # A grown attribute whose target type comes from another field of the same component.
    _component("Rig", "rig", component="Bus", port2="void"),
    # `name` and `component_type` match this type's family pattern in a stored body.
    _component("Broad", "wide", feed="void"),
    # Both fields of this type name the type its `component` field holds, and the Bus of
    # that name exists, so neither is unresolved. A reader that took `component_types`
    # instead would report both against `Carrier`.
    _component("Dual", "dual", component="Bus", at="north", port2="north"),
    # The same, naming nothing: each attribute is unresolved once, against the chosen type
    # alone, and a reader reading both fields would answer each twice.
    _component("Dual", "lost", component="Bus", at="void", port2="void"),
    # Its type declares a reference on `name`, which a stored body carries and a component's
    # metadata does not, so no bus called `void` is looked for.
    _component("Lonely", "void"),
)


class _ReferenceFramework(Framework):
    """Declares every type the held components use, under the name those networks store."""

    def __init__(self, name: str, declared: tuple[ComponentType, ...]) -> None:
        self._name = name
        self._declared = declared

    @property
    def name(self) -> str:
        return self._name

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return self._declared

    @override
    def list_standard_types(self, component_type: str) -> tuple[StandardType, ...]:
        self.get_component_type(component_type)
        return tuple(
            StandardType(name=name, values={}) for name in STANDARD_TYPES.get(component_type, ())
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


CHOSEN_TYPE_FRAMEWORK = "chosen_fw"
"""Its one reference takes its target type from another field, so it declares no rule with a
target type of its own. Bus and Line declare no reference at all."""

CHOSEN_TYPE_DECLARED = (
    _type(
        "Shape",
        _field("component", framework=CHOSEN_TYPE_FRAMEWORK),
        _field("idx", _NAMES_THE_CHOSEN_TYPE, framework=CHOSEN_TYPE_FRAMEWORK),
        framework=CHOSEN_TYPE_FRAMEWORK,
    ),
    _type(
        "Node",
        _field("parent", _NAMES_THE_TYPE_OF_ITS_OWN_IDENTITY, framework=CHOSEN_TYPE_FRAMEWORK),
        framework=CHOSEN_TYPE_FRAMEWORK,
    ),
    _type("Bus", framework=CHOSEN_TYPE_FRAMEWORK),
    _type("Line", framework=CHOSEN_TYPE_FRAMEWORK),
)


@pytest.fixture(autouse=True)
def frameworks(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    Framework.register(_ReferenceFramework("test_fw", DECLARED))
    Framework.register(_ReferenceFramework(CHOSEN_TYPE_FRAMEWORK, CHOSEN_TYPE_DECLARED))


@pytest.fixture()
def warehouse(networks: NetworkWarehouse, projects: ProjectWarehouse) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="test_fw")
    for component in HELD_COMPONENTS:
        network.add_or_replace(component)
    networks.add(network, "create network")
    return networks


def test_the_warehouse_answers_what_the_model_layer_answers(warehouse: NetworkWarehouse) -> None:
    # Act
    stored = warehouse.list_unresolved_references(KEY)

    # Assert
    assert stored == list_unresolved_references(HELD_COMPONENTS, DECLARED, STANDARD_TYPES)
    assert [each.location for each in stored] == [
        "Broad.wide.feed",
        "Dual.lost.at",
        "Dual.lost.port2",
        "Generator.gas.carrier",
        "Generator.orphan.bus",
        "Line.invented.type",
        "Link.join.bus2",
        "Port.joint.bus3",
        "Rig.rig.port2",
        "Shape.on_line.idx",
        "Store.nowhere.at",
    ]


def test_an_attribute_its_type_declares_is_not_read_as_a_grown_one(
    warehouse: NetworkWarehouse,
) -> None:
    """``Port.bus2`` is declared with no reference, and a family pattern matches it too. The
    model layer answers the declared field, so ``bus2="void"`` names nothing to check, while
    ``bus3="void"`` is a grown attribute and does."""
    # Act
    stored = warehouse.list_unresolved_references(KEY)

    # Assert
    held = [each.location for each in stored if each.component_type == "Port"]
    assert held == ["Port.joint.bus3"]


def test_the_first_family_that_matches_an_attribute_answers_it(warehouse: NetworkWarehouse) -> None:
    """Two families match ``bus3``. The model layer takes the first, so the answer names a
    Bus and not a Carrier."""
    # Act
    stored = warehouse.list_unresolved_references(KEY)

    # Assert
    grown = [each for each in stored if each.location == "Port.joint.bus3"]
    assert [each.target_types for each in grown] == [("Bus",)]


def test_an_attribute_a_family_grows_names_the_type_another_field_chose(
    warehouse: NetworkWarehouse,
) -> None:
    """``Rig.port2`` is grown by a family whose reference names no type of its own and takes
    one from the component's ``component`` field. The rule holds the family's pattern, so a
    backend that matched the attribute by name would answer nothing."""
    # Act
    stored = warehouse.list_unresolved_references(KEY)

    # Assert
    grown = [each for each in stored if each.component_type == "Rig"]
    assert [(each.location, each.target_types) for each in grown] == [("Rig.rig.port2", ("Bus",))]


def test_a_reference_naming_a_field_and_a_type_answers_the_chosen_type_alone(
    warehouse: NetworkWarehouse,
) -> None:
    """Both of `Dual`'s references name a `type_from_field` and a `Carrier` beside it. The
    field holds the one target type, so the Carrier is dead: a reader that answered it too
    would report a reference that resolves, and would report an unresolved one twice."""
    # Act
    stored = warehouse.list_unresolved_references(KEY)

    # Assert
    held = [(each.location, each.target_types) for each in stored if each.component_type == "Dual"]
    assert held == [("Dual.lost.at", ("Bus",)), ("Dual.lost.port2", ("Bus",))]


def test_the_identity_a_stored_body_carries_is_not_read_as_a_reference(
    warehouse: NetworkWarehouse,
) -> None:
    """``Broad`` grows every lowercase attribute, and a stored body also holds ``name`` and
    ``component_type``. A component's metadata holds neither, so the model layer checks
    neither."""
    # Act
    stored = warehouse.list_unresolved_references(KEY)

    # Assert
    assert [each.attribute for each in stored if each.component_type == "Broad"] == ["feed"]


def test_only_the_required_references_are_answered_for_a_strength(
    warehouse: NetworkWarehouse,
) -> None:
    # Act
    stored = warehouse.list_unresolved_references(KEY, strength=ReferenceStrength.REQUIRED)

    # Assert
    assert [each.location for each in stored] == [
        "Broad.wide.feed",
        "Dual.lost.at",
        "Dual.lost.port2",
        "Generator.orphan.bus",
        "Line.invented.type",
        "Link.join.bus2",
        "Port.joint.bus3",
        "Store.nowhere.at",
    ]


def test_a_network_whose_references_all_resolve_answers_none(
    networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    # Arrange
    projects.create(ProjectModel(name=KEY.project))
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="test_fw")
    network.add_or_replace(_component("Bus", "north"))
    network.add_or_replace(_component("Generator", "gas", bus="north"))
    networks.add(network, "create network")

    # Act / Assert
    assert networks.list_unresolved_references(KEY) == []


def test_a_question_about_a_network_nothing_holds_is_refused(warehouse: NetworkWarehouse) -> None:
    """The port promises the not-found errors, so the version is resolved before its
    framework's rules are read."""
    # Arrange
    absent = NetworkKey(project=KEY.project, name="no-such-network")

    # Act / Assert
    with pytest.raises(NetworkNotFoundError):
        warehouse.list_unresolved_references(absent)


def test_a_network_of_a_framework_nothing_registers_answers_none(
    warehouse: NetworkWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A deployment without the framework declares no reference, so no save of such a network
    is refused at one."""
    # Arrange
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})

    # Act / Assert
    assert warehouse.list_unresolved_references(KEY) == []


def test_a_rule_set_of_chosen_types_alone_is_answered(
    networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    """A rule whose target type comes from another field names no type of its own, so the
    query over fixed targets has no rule to read. It must be skipped: a rule table of no
    rows is a ``VALUES ()``, which PostgreSQL refuses."""
    # Arrange
    projects.create(ProjectModel(name=KEY.project))
    network = NetworkModel(
        project_name=KEY.project, name=KEY.name, framework_name=CHOSEN_TYPE_FRAMEWORK
    )
    for component in (
        _component("Bus", "north"),
        _component("Shape", "on_bus", component="Bus", idx="north"),
        _component("Shape", "on_line", component="Line", idx="north"),
    ):
        network.add_or_replace(component)
    networks.add(network, "create network")

    # Act
    stored = networks.list_unresolved_references(KEY)

    # Assert
    assert [each.location for each in stored] == ["Shape.on_line.idx"]


def test_a_reference_declared_on_an_identity_field_is_answered_by_no_backend(
    warehouse: NetworkWarehouse,
) -> None:
    """``Lonely`` declares its reference on ``name``, and holds the name ``void``, which no
    Bus holds. A stored body carries that name and a component's metadata does not, so the
    model layer looks for no Bus, and each backend must answer the same."""
    # Act
    stored = warehouse.list_unresolved_references(KEY)

    # Assert
    assert [each.location for each in stored if each.component_type == "Lonely"] == []


def test_a_rule_naming_an_identity_field_as_its_type_source_answers_nothing(
    networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    """``Node.parent`` takes its target type from ``component_type``, which a stored body
    carries and a component's metadata does not. The model layer therefore chooses no type
    and checks nothing, and each backend must answer the same."""
    # Arrange
    projects.create(ProjectModel(name=KEY.project))
    network = NetworkModel(
        project_name=KEY.project, name=KEY.name, framework_name=CHOSEN_TYPE_FRAMEWORK
    )
    held = (_component("Node", "child", parent="missing"),)
    for component in held:
        network.add_or_replace(component)
    networks.add(network, "create network")

    # Act
    stored = networks.list_unresolved_references(KEY)

    # Assert
    assert stored == list_unresolved_references(held, CHOSEN_TYPE_DECLARED, STANDARD_TYPES)
    assert stored == []


def test_a_held_component_is_named_back_and_an_absent_one_is_not(
    warehouse: NetworkWarehouse,
) -> None:
    """What a caller asks before it writes a component whose reference names another."""
    # Act
    found = warehouse.list_held_component_keys(
        KEY,
        [
            ComponentKey(component_type="Bus", name="north"),
            ComponentKey(component_type="Bus", name="nowhere"),
            ComponentKey(component_type="Carrier", name="wind"),
        ],
    )

    # Assert
    assert sorted((key.component_type, key.name) for key in found) == [
        ("Bus", "north"),
        ("Carrier", "wind"),
    ]


def test_a_type_asked_for_in_another_case_names_the_component_the_version_holds(
    networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    """An importer chooses the casing a type is stored under, and ``list_components`` finds
    a component whatever it chose, so this answers it the same way."""
    # Arrange
    projects.create(ProjectModel(name=KEY.project))
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="test_fw")
    network.add_or_replace(_component("bus", "north"))
    networks.add(network, "create network")

    # Act
    found = networks.list_held_component_keys(
        KEY, [ComponentKey(component_type="Bus", name="north")]
    )

    # Assert
    assert [(key.component_type, key.name) for key in found] == [("bus", "north")]


def test_no_key_asked_about_answers_nothing(warehouse: NetworkWarehouse) -> None:
    assert warehouse.list_held_component_keys(KEY, []) == []


def test_a_question_about_a_network_nothing_holds_is_refused_before_its_components(
    warehouse: NetworkWarehouse,
) -> None:
    # Arrange
    absent = NetworkKey(project=KEY.project, name="no-such-network")

    # Act / Assert
    with pytest.raises(NetworkNotFoundError):
        warehouse.list_held_component_keys(absent, [])


def test_the_latest_sentinel_reads_the_current_version(warehouse: NetworkWarehouse) -> None:
    """``VersionId.LATEST`` names the current version, so a caller holding the sentinel asks
    every backend the same question."""
    # Act
    held = warehouse.list_held_component_keys(
        KEY,
        [ComponentKey(component_type="Bus", name="north")],
        version_id=VersionId.LATEST,
    )
    at_the_current_version = warehouse.list_unresolved_references(KEY, version_id=VersionId.LATEST)

    # Assert
    assert [key.name for key in held] == ["north"]
    assert at_the_current_version == warehouse.list_unresolved_references(KEY)
