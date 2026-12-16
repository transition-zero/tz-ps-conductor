# Bound to tests/steps/network_file_uploads.py and run by tests/test_features.py.
#
# The import runs as a durable job on the app's own runtime. "garbage.nc" is generated
# bytes that are not a network file; "unnamed-network.nc" and "named-network.nc" are
# generated networks whose own names are "" and "elsewhere"; the other files these
# scenarios name without an example_ prefix are generated in the steps as well.

Feature: Running a network file import

  Scenario: An uploaded file becomes version 1 of a new network
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "example_3.nc"
    And the import's network is "iberia" of "acme", holding what "example_3.nc" holds
    And network "iberia" of "acme" reads back holding what "example_3.nc" holds
    And the only version of network "iberia" of "acme" is titled "Import example_3.nc"
    And the import reports no warnings
    And no file is staged

  Scenario: A file whose network has no name imports under the requested name
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "unnamed-network.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "unnamed-network.nc"
    And network "iberia" of "acme" reads back holding 2 buses and 1 generator

  Scenario: A file with a name of its own imports under the requested name
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "named-network.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "named-network.nc"
    And network "iberia" of "acme" reads back holding 2 buses and 1 generator
    And project "acme" holds no network "elsewhere"

  Scenario: A file holding only valid values imports with no warnings
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "valid-values.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "valid-values.nc"
    And the import reports no warnings
    And generator "g1" of network "iberia" of "acme" holds no "p_max_pu" and p_nom 50

  Scenario: A value the framework refuses is left unset and reported
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "text-in-a-number.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "text-in-a-number.nc"
    And the import's only warning is a value left out at "Generator.g0.p_nom", naming "'lots'" and "valid number"
    And generator "g0" of network "iberia" of "acme" holds no "p_nom" and marginal_cost 7
    And generator "g1" of network "iberia" of "acme" holds no "p_max_pu" and p_nom 50

  Scenario: A series the framework refuses is left out and reported
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "text-in-a-series.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "text-in-a-series.nc"
    And the import's only warning is a value left out at "Generator.g0.p_max_pu", naming "'a'" and "valid number"
    And network "iberia" of "acme" holds a "p_max_pu" series for generator "g1" alone

  Scenario: A file whose time axis is not one list of timesteps fails the import
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "multi-period.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "failed" for network "iberia" of "acme" from file "multi-period.nc"
    And the import failed as "invalid-network-values" with no load failure
    And the import's one problem names no place in the file
    And every problem says "which is several labels rather than one timestep" and then that flattening drops the investment periods, which Conductor does not yet solve
    And project "acme" holds no network "iberia"

  Scenario: A file with stochastic scenarios imports and names the one that gave the plain values
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "stochastic.nc" is uploaded to project "acme" as network "valley" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "valley" of "acme" from file "stochastic.nc"
    And the import's only warning is located at "scenario" and names "the first, 'Wet Year 2031'"
    And network "valley" of "acme" is stored with the labels "wet-year-2031" named "Wet Year 2031" at 0.7 and "ann-e-s-che" named "Année Sèche" at 0.3
    And network "valley" of "acme" is stored with marginal_cost of Generator "peaker" as 70, and as 120 in "ann-e-s-che"

  Scenario: A file with stochastic scenarios and investment periods fails the import
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "stochastic-multi-period.nc" is uploaded to project "acme" as network "valley" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "failed" for network "valley" of "acme" from file "stochastic-multi-period.nc"
    And the import failed as "invalid-network-values" with no load failure
    And the import's one problem names no place in the file
    And every problem says "which is several labels rather than one timestep" and then that flattening drops the investment periods, which Conductor does not yet solve
    And project "acme" holds no network "valley"

  Scenario: A file with more stochastic scenarios than the server takes fails the import
    Given the server takes 2 labels in a dimension at most
    And a running API against an empty warehouse
    And project "acme" exists for uploads
    When "stochastic-three.nc" is uploaded to project "acme" as network "valley" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "failed" for network "valley" of "acme" from file "stochastic-three.nc"
    And the import failed as "invalid-network-values" with no load failure
    And the import's one problem is of type "dimensions-invalid", names no place and says "The dimension has 3 labels, and a save takes 2 at most"
    And project "acme" holds no network "valley"

  Scenario: A file holding a refused required value fails and lists each refused value
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "numbers-for-buses.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "failed" for network "iberia" of "acme" from file "numbers-for-buses.nc"
    And the import failed as "invalid-network-values" with no load failure
    And the import's problems are located at "Link.l0.bus0, Link.l0.bus1"
    And every problem says "is not valid, and the component cannot be built without it" and then what to do next
    And project "acme" holds no network "iberia"

  Scenario: A row the reader skips is reported as a warning located at its type
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "unnamed-row.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "unnamed-row.nc"
    And the import's only warning is located at "Carrier" and names "co2_emissions"

  Scenario: A component name with whitespace at its end imports without it and is reported
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "whitespace-in-a-name.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "whitespace-in-a-name.nc"
    And the import's only warning is located at "Generator.g" and names "whitespace at its start or end"
    And network "iberia" of "acme" holds a "p_max_pu" series for generator "g" alone

  Scenario: A component whose name is another's once stripped is left out and reported
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "names-the-same-once-stripped.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "names-the-same-once-stripped.nc"
    And the import's only warning is located at "Generator.g0" and names "so that row was not imported"
    And generator "g0" of network "iberia" of "acme" holds no "p_max_pu" and p_nom 100

  Scenario: An import replayed after its save still reports the file's warnings
    Given a running API whose imports wait to be run
    And project "acme" exists for uploads
    When "unnamed-row.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the waiting import saves its network and stops before recording its outcome
    And the waiting imports are run
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "unnamed-row.nc"
    And the import's only warning is located at "Carrier" and names "co2_emissions"

  Scenario: A title given with the upload titles the version
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" titled "Baseline"
    And the import is polled until it ends
    Then the only version of network "iberia" of "acme" is titled "Baseline"

  Scenario: An import and its first version take the description sent
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" described as "Peak case"
    And the import is polled until it ends
    Then network "iberia" of "acme" reads back described as "Peak case"
    And the only version of network "iberia" of "acme" is described as "Peak case"

  Scenario: A blank description sent leaves the imported network's description as the file's
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" described as " "
    And the import is polled until it ends
    Then network "iberia" of "acme" reads back described as ""

  Scenario: A file that is not a network fails the import
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "garbage.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "failed" for network "iberia" of "acme" from file "garbage.nc"
    And the import failed as "network-file-unreadable" with load failure "unreadable_content"
    And project "acme" holds no network "iberia"
    And no file is staged

  Scenario: A staged file gone before the import ran fails the import without naming it
    Given a running API whose imports wait to be run
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the staged file is deleted
    And the waiting imports are run
    And the import is polled until it ends
    Then the import failed as "network-file-unreadable" with load failure "file_not_found"
    And the import's error names "example_3.nc" and not the staged file

  Scenario: A staged file gone from a path holding a backslash is not named either
    Given the server's home directory has a backslash in its path
    And a running API whose imports wait to be run
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the staged file is deleted
    And the waiting imports are run
    And the import is polled until it ends
    Then the import failed as "network-file-unreadable" with load failure "file_not_found"
    And the import's error names "example_3.nc" and not the staged file

  Scenario: A name taken while the import waited fails the import
    Given a running API whose imports wait to be run
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And project "acme" gains an empty network "iberia"
    And the waiting imports are run
    And the import is polled until it ends
    Then the import reads "failed" for network "iberia" of "acme" from file "example_3.nc"
    And the import failed as "network-exists" with no load failure
    And no file is staged

  Scenario: A name another import took while this one waited fails the import
    Given a running API whose imports wait to be run
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the waiting imports are run one after another
    And the import is polled until it ends
    Then the import reads "failed" for network "iberia" of "acme" from file "example_3.nc"
    And the import failed as "network-exists" with no load failure
    And no file is staged

  Scenario: An import nothing will queue fails at once
    Given a running API whose imports cannot be queued
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    Then the API answers 202
    And the import reads "failed" for network "iberia" of "acme" from file "example_3.nc"
    And the import failed as "dispatch-error" with no load failure
    And no file is staged

  # A PyPSA user carries constraints in `n.meta["conductor"]["constraints"]`, which PyPSA
  # writes into the file as JSON.
  # "constraints-in-meta.nc" holds "cap" and "share",
  # "one-bad-constraint.nc" holds "cap" and a "broken" one naming a component type PyPSA
  # lacks, "malformed-constraints.nc" holds a constraints key that is not a list,
  # "null-constraints.nc" one that is null, "conductor-not-an-object.nc" a `conductor` that is
  # the list itself, and "constraints-repeated-in-case.nc" holds "cap" and "CAP". "meta-not-json.nc" and "meta-not-an-object.nc" hold a `meta`
  # attribute that is not JSON and one that is a JSON list.

  Scenario: A file carrying constraints in its meta imports them
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "constraints-in-meta.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "constraints-in-meta.nc"
    And the import reports no warnings
    And network "iberia" of "acme" holds the constraints "cap, share"
    And constraint "cap" of network "iberia" of "acme" reads "sum(Generator.p_nom) <= 200" described as "Fleet capacity"

  Scenario: A file with no constraints in its meta imports none
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "valid-values.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "valid-values.nc"
    And the import reports no warnings
    And network "iberia" of "acme" holds no constraints

  Scenario: A constraint the network refuses is reported and left out
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "one-bad-constraint.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "one-bad-constraint.nc"
    And the import's only warning is located at "constraints.broken.expression" and names "PyPSA has no component type `Foo`"
    And network "iberia" of "acme" holds the constraints "cap"

  Scenario: A constraints key that is not a list is one reported problem
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "malformed-constraints.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "malformed-constraints.nc"
    And the import's only warning is located at "constraints" and names "must be a list"
    And network "iberia" of "acme" holds no constraints

  Scenario: A constraints key that is null is one reported problem
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "null-constraints.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "null-constraints.nc"
    And the import's only warning is located at "constraints" and names "must be a list"
    And network "iberia" of "acme" holds no constraints

  Scenario: A conductor value that is not an object is one reported problem
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "conductor-not-an-object.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "conductor-not-an-object.nc"
    And the import's only warning is located at "constraints" and names "must be an object"
    And network "iberia" of "acme" holds no constraints

  Scenario: A constraint whose name another holds in any case is reported and left out
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "constraints-repeated-in-case.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "constraints-repeated-in-case.nc"
    And the import's only warning is located at "constraints" and names "repeats the name `CAP`"
    And network "iberia" of "acme" holds the constraints "cap"

  Scenario Outline: A meta that is not a JSON object is reported, and the import goes on, <case>
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "<file>" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "<file>"
    And the import's only warning is located at "meta" and names "<message>"
    And network "iberia" of "acme" holds no constraints

    Examples:
      | case            | file                  | message           |
      | not JSON        | meta-not-json.nc      | not valid JSON    |
      | a JSON list     | meta-not-an-object.nc | not a JSON object |
