# Bound to tests/steps/unregistered_frameworks.py and run by tests/test_features.py.

Feature: A framework nothing registers is refused when a network is built, and tolerated when one is loaded

  Scenario Outline: Building a network by hand on "<name>" is refused
    Given no framework named "<name>" is installed or registered
    When Network(name="n", framework="<name>") runs
    Then the call raises UnknownFrameworkError naming "<name>"

    Examples:
      | name   |
      | nosuch |
      | pypssa |

  Scenario: Importing a network object by an unregistered framework name is refused
    Given no framework named "nosuch" is installed or registered
    When Network.import_network("nosuch", a PyPSA network object) runs
    Then the call raises UnknownFrameworkError naming "nosuch"

  Scenario: An import given a Framework instance uses it as given
    Given a process in which no framework is registered
    And a PyPSAFramework instance the caller built
    When Network.load_network_file(that instance, the two-zone NetCDF file) runs
    Then the call returns a network on framework "PyPSA"
    And its bus "zone_1" is a tz_ps_pypsa Bus
    And reading its framework raises UnknownFrameworkError naming "pypsa"
    And a bus "zone_9" added to it afterwards is a generic ComponentModel

  Scenario: A document on an unregistered framework loads through parse_model
    Given a network document on framework "acme-fw", holding bus "zone_1" with a v_nom of 110.0
    And no framework named "acme-fw" is installed or registered
    When Network.parse_model(that document) runs
    Then the call returns a network on framework "acme-fw"
    And its bus "zone_1" is a generic ComponentModel holding a v_nom of 110.0

  Scenario: A saved network on an unregistered framework loads from its project
    Given project "p" holds network "legacy", saved on framework "stub-fw" with generator "g" holding a p_max_pu of [0.1, 0.2, 0.3]
    And framework "stub-fw" has since been unregistered
    When Project.get_network("legacy") runs
    Then the call returns a network on framework "stub-fw"
    And generator "g" is a generic ComponentModel whose p_max_pu answers (0.1, 0.2, 0.3)

  Scenario: Setting a network's framework name to an unregistered name is refused
    Given a network built with Network(name="n", framework="pypsa")
    And no framework named "nosuch" is installed or registered
    When net.framework_name = "nosuch" runs
    Then the call raises UnknownFrameworkError naming "nosuch"
    And the network's framework_name still reads "pypsa"

  Scenario Outline: A network given an unregistered Framework instance by <route> is refused
    Given a Framework instance named "stub-fw" that is not registered
    When <call> runs
    Then the call raises UnknownFrameworkError naming "stub-fw"

    Examples:
      | route        | call                                                                   |
      | construction | Network(name="n", framework=that instance)                             |
      | the setter   | net.framework = that instance, on a network built on framework "pypsa" |

  Scenario: A framework registered as unsupported builds and saves a network
    Given no framework named "my-pypsa" is installed or registered
    And Framework.register_unsupported("my-pypsa") has run
    When a network "n" is built on framework "my-pypsa", given generator "g" with p_nom 100.0, and saved to a project
    Then building and saving the network raises no error
    And generator "g" is a generic ComponentModel holding p_nom 100.0
    And the saved network reads back on framework "my-pypsa"

  Scenario: Building a network on an unregistered name names the opt-in
    Given no framework named "my-pypsa" is installed or registered
    When Network(name="n", framework="my-pypsa") runs
    Then the call raises UnknownFrameworkError naming "my-pypsa"
    And its message names Framework.register_unsupported("my-pypsa")

  Scenario: A network on an unsupported framework holds a series on any attribute
    Given Framework.register_unsupported("my-pypsa") has run
    And a network "n" on framework "my-pypsa" with the timesteps "t0", "t1" and "t2"
    When generator "g" is added with p_max_pu [0.5, 0.6, 0.7]
    And the handle of generator "g" sets marginal_cost to [10.0, 20.0, 30.0]
    Then generator "g" holds both series
    And the network saves and reads back with both series

  Scenario: A series of the wrong length is still refused on an unsupported framework
    Given Framework.register_unsupported("my-pypsa") has run
    And a network "n" on framework "my-pypsa" with the timesteps "t0", "t1" and "t2"
    When generator "g" is added with p_max_pu [0.5, 0.6]
    Then the call raises ValueCountError naming "p_max_pu", 2 values and 3 timesteps

  Scenario: Registering a framework as unsupported keeps a stored network's series readable
    Given a document on framework "my-pypsa" with the timesteps "t0", "t1" and "t2", whose generator "g" holds p_max_pu [0.5, 0.6, 0.7]
    And Framework.register_unsupported("my-pypsa") has run
    When the document is read through parse_model
    Then reading the document raises no error
    And generator "g" holds p_max_pu [0.5, 0.6, 0.7]

  Scenario: A stored PyPSA network holding a component type PyPSA does not declare loads it as generic
    Given a PyPSA document holding bus "a" and a component of type "DataCentre" named "dc"
    When the document is read through parse_model
    Then it warns once with an UndeclaredComponentWarning naming "DataCentre"
    And component "dc" is a generic ComponentModel holding bus "a"
    And bus "a" is still a typed PyPSA Bus

  Scenario: A stored PyPSA network holding an attribute PyPSA does not declare loads that component as generic
    Given a PyPSA document holding bus "a" and generator "g" on bus "a" with p_nom 100.0 and an attribute "my_field" of 1.0
    When the document is read through parse_model
    Then it warns once with an UndeclaredComponentWarning naming "Generator", "g" and "my_field"
    And generator "g" is a generic ComponentModel holding p_nom 100.0 and my_field 1.0

  Scenario: A network with an undeclared part saves and reads back with it
    Given a PyPSA network read through parse_model from a document holding component "dc" of type "DataCentre" and generator "g" with an attribute "my_field" of 1.0
    When it is saved to a project and read back
    Then component "dc" and generator "g" read back with every attribute they held
