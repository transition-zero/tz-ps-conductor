from tz_ps_workflow import list_variable_types


def test_the_variable_types_are_the_five_a_form_can_hold() -> None:
    # Act
    types = list_variable_types()
    # Assert
    assert [(t.name, t.label) for t in types] == [
        ("NetworkRef", "Network"),
        ("str", "Text"),
        ("int", "Whole number"),
        ("float", "Number"),
        ("bool", "True or false"),
    ]
