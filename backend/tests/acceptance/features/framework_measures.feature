Feature: The measures and built-ins a derived value may call
  Each framework publishes the measures and built-ins a derived value on its networks may
  call, with the unit each answers in, its dimensions, the component types it has rows for,
  its arguments and what it means.

  Scenario: PyPSA publishes each measure and built-in with its unit and dimensions
    Then the PyPSA measures are
      | name                      | unit         | dimensions       |
      | optimal_capacity          | MW           | components       |
      | installed_capacity        | MW           | components       |
      | optimal_energy_capacity   | MWh          | components       |
      | installed_energy_capacity | MWh          | components       |
      | supply                    | MWh          | components, time |
      | withdrawal                | MWh          | components, time |
      | capex                     | currency     | components       |
      | opex                      | currency     | components, time |
      | start_up_opex             | currency     | components, time |
      | shut_down_opex            | currency     | components, time |
      | revenue                   | currency     | components, time |
      | congestion_rent           | currency     | components, time |
      | load_weighted_price       | currency/MWh | components       |
    And the PyPSA built-ins are
      | name                  | unit         | dimensions       |
      | capacity_factor       | p.u.         | components       |
      | curtailment           | MWh          | components, time |
      | market_value          | currency/MWh | components       |
      | total_timestep_weight | unitless     |                  |
      | objective             | currency     |                  |

  Scenario: PyPSA names the component types a measure has rows for
    Then the PyPSA measures are
      | name                      | component types    |
      | optimal_capacity          | any                |
      | installed_capacity        | any                |
      | optimal_energy_capacity   | StorageUnit, Store |
      | installed_energy_capacity | StorageUnit, Store |
      | supply                    | any                |
      | withdrawal                | any                |
      | capex                     | any                |
      | opex                      | any                |
      | start_up_opex             | any                |
      | shut_down_opex            | any                |
      | revenue                   | any                |
      | congestion_rent           | Line               |
      | load_weighted_price       | Bus                |
    And the PyPSA built-ins are
      | name                  | component types |
      | capacity_factor       | any             |
      | curtailment           | any             |
      | market_value          | any             |
      | total_timestep_weight | any             |
      | objective             | any             |

  Scenario: Calliope publishes only the measures and built-ins it provides
    Then the Calliope measures are
      | name             | unit   | dimensions       |
      | optimal_capacity | power  | components       |
      | supply           | energy | components, time |
      | withdrawal       | energy | components, time |
      | capex            | cost   | components       |
      | opex             | cost   | components, time |
    And the Calliope built-ins are
      | name                  | unit     | dimensions |
      | capacity_factor       | unitless | components |
      | total_timestep_weight | unitless |            |
      | objective             | cost     |            |

  Scenario: PyPSA describes the arguments and the purpose of each measure and built-in
    Then the PyPSA measures are
      | name                      | arguments   | description                                                                                                                 |
      | optimal_capacity          | components? | The capacity the solve chose for each component.                                                                            |
      | installed_capacity        | components? | The capacity each component had before the solve.                                                                           |
      | optimal_energy_capacity   | components? | The energy capacity the solve chose for each store and storage unit.                                                        |
      | installed_energy_capacity | components? | The energy capacity each store and storage unit had before the solve.                                                       |
      | supply                    | components? | The energy each component put into the system in each timestep.                                                             |
      | withdrawal                | components? | The energy each component took out of the system in each timestep.                                                          |
      | capex                     | components? | The capital cost of each component's capacity.                                                                              |
      | opex                      | components? | The operating cost of each component in each timestep.                                                                      |
      | start_up_opex             | components? | The start-up cost each component paid in each timestep, which opex includes.                                                |
      | shut_down_opex            | components? | The shut-down cost each component paid in each timestep, which opex includes.                                               |
      | revenue                   | components? | What each component earned at the market price in each timestep.                                                            |
      | congestion_rent           | components? | What each line earned from the price difference between its buses, in each timestep.                                        |
      | load_weighted_price       | components? | Each bus's price over the horizon, weighted at each timestep by the objective weighting and by all that the bus withdraws. |
    And the PyPSA built-ins are
      | name                  | arguments   | description                                                                                                                        |
      | capacity_factor       | components? | The supply over the horizon as a share of what the optimal capacity could supply.                                                  |
      | curtailment           | components? | The energy each component could have supplied but did not, in each timestep.                                                      |
      | market_value          | components? | The average price each component's supply earned, which is revenue over supply.                                                    |
      | total_timestep_weight |             | The sum of the snapshot weighting that counts energy: generators for PyPSA, or 1 at each timestep for a framework that names none. |
      | objective             |             | The objective value of the solve.                                                                                                  |

  Scenario: Calliope describes the measures and built-ins it provides
    Then the Calliope measures are
      | name             | arguments   | description                                                        |
      | optimal_capacity | components? | The capacity the solve chose for each component.                   |
      | supply           | components? | The energy each component put into the system in each timestep.    |
      | withdrawal       | components? | The energy each component took out of the system in each timestep. |
      | capex            | components? | The capital cost of each component's capacity.                     |
      | opex             | components? | The operating cost of each component in each timestep.             |
    And the Calliope built-ins are
      | name                  | arguments   | description                                                                                                                        |
      | capacity_factor       | components? | The supply over the horizon as a share of what the optimal capacity could supply.                                                  |
      | total_timestep_weight |             | The sum of the snapshot weighting that counts energy: generators for PyPSA, or 1 at each timestep for a framework that names none. |
      | objective             |             | The objective value of the solve.                                                                                                  |
