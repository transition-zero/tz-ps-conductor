from tz_ps_workflow import list_variable_types


def test_the_variable_types_are_the_five_a_form_can_hold() -> None:
    # Act
    listed = list_variable_types()

    # Assert
    assert [(held.name, held.label) for held in listed] == [
        ("NetworkRef", "Network"),
        ("str", "Text"),
        ("int", "Whole number"),
        ("float", "Number"),
        ("bool", "True or false"),
    ]
