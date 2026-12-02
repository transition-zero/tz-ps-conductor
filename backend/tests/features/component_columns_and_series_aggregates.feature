# Bound to tests/steps/component_columns_and_series_aggregates.py and run by
# tests/test_features.py.
#
# A library scenario, so it names no route: the reader here is a Python caller.

Feature: Reading chosen attributes as columns, and an aggregate of each series

  Background:
    Given a saved network whose two loads carry an hourly demand series

  Scenario: A reader asks for the attributes one screen draws
    When the columns "bus" and "p_set" of the loads are read
    Then each load answers the bus it sits on
    And each load says its demand is a series, which a column does not carry

  Scenario: A reader asks for the average and the peak demand of each load
    When the mean and the max of the loads' demand are read
    Then each load answers the average of its own demand
    And each load answers its highest demand

  Scenario: A reader asks for an attribute the type has not got
    When the columns "wobble" of the loads are read
    Then the columns read is refused as an unknown attribute
