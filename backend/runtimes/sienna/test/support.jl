using DataFrames
using Dates
using JSON
using Parquet2
using PowerSystems
using TOML

const PSY = PowerSystems
const TimeArray = PSY.TimeSeries.TimeArray

const C_SYS5 = normpath(joinpath(@__DIR__, "..", "..", "..", "tests", "fixtures", "sienna", "c_sys5"))
const RUNTIME_PROJECT = normpath(joinpath(@__DIR__, ".."))
const ENTRY_POINT = joinpath(RUNTIME_PROJECT, "solve.jl")

# The spike's optimum of c_sys5 under the dispatch formulation, unique to within 1.5e-10 MW.
const C_SYS5_OBJECTIVE = 511169.50528032455

read_result(directory) = JSON.parsefile(joinpath(directory, "result.json"))

read_outputs(directory) = DataFrame(Parquet2.Dataset(joinpath(directory, "results.parquet")); copycols = true)

function read_manifest_entries()
    manifest = TOML.parsefile(joinpath(RUNTIME_PROJECT, "Manifest.toml"))
    return Dict(name => only(entries) for (name, entries) in manifest["deps"])
end

function count_rows(outputs)
    counts = combine(groupby(outputs, [:component_type, :attribute]), nrow => :rows)
    return Dict((row.component_type, row.attribute) => row.rows for row in eachrow(counts))
end

function sum_by_timestep(outputs, component_type, attribute)
    rows = outputs[(outputs.component_type .== component_type) .& (outputs.attribute .== attribute), :]
    sums = combine(groupby(rows, :timestep_index), :value => sum => :value)
    sort!(sums, :timestep_index)
    return sums.value
end

# Each load's series scales its max_active_power, which c_sys5 gives per unit on the load's
# own base.
function read_c_sys5_demand_mw(directory)
    document = JSON.parsefile(joinpath(directory, "system.json"))
    sys = PSY.from_file(joinpath(directory, "system.json"); time_series_directory = mktempdir())
    demand = zeros(48)
    for record in document["components"]["PowerLoad"]
        load = PSY.get_component(PSY.PowerLoad, sys, record["name"])
        series = PSY.get_time_series_values(PSY.SingleTimeSeries, load, "max_active_power")
        demand .+= series .* record["max_active_power"] .* record["base_power"]
    end
    return demand
end

function write_params(dir; params...)
    open(joinpath(dir, "params.json"), "w") do io
        JSON.print(io, Dict(string(k) => v for (k, v) in params))
    end
end

# A run directory holding c_sys5 as the document gives it, after `edit` has changed the
# parsed document in place.
function build_c_sys5_run_directory(; edit = identity, params...)
    dir = mktempdir()
    document = JSON.parsefile(C_SYS5 * ".json"; dicttype = Dict{String, Any})
    edit(document)
    open(joinpath(dir, "system.json"), "w") do io
        JSON.print(io, document)
    end
    cp(C_SYS5 * ".h5", joinpath(dir, document["time_series_storage_file"]))
    write_params(dir; params...)
    return dir
end

function scale_loads!(document, factor)
    for load in document["components"]["PowerLoad"]
        load["max_active_power"] *= factor
        load["active_power"] *= factor
    end
    return document
end

linear_cost(proportional) = Dict(
    "power_units" => "NATURAL_UNITS",
    "variable_cost_type" => "COST",
    "value_curve" => Dict(
        "curve_type" => "INPUT_OUTPUT",
        "function_data" => Dict(
            "function_type" => "LINEAR",
            "constant_term" => 0.0,
            "proportional_term" => proportional,
        ),
    ),
    "vom_cost" => Dict(
        "curve_type" => "INPUT_OUTPUT",
        "function_data" => Dict(
            "function_type" => "LINEAR",
            "constant_term" => 0.0,
            "proportional_term" => 0.0,
        ),
    ),
)

bus(id, name, bustype) = Dict(
    "id" => id,
    "number" => id,
    "name" => name,
    "available" => true,
    "bustype" => bustype,
    "angle" => 0.0,
    "magnitude" => 1.0,
    "voltage_limits" => Dict("min" => 0.9, "max" => 1.05),
    "base_voltage" => 230.0,
)

arc(id, from, to) = Dict("id" => id, "from_id" => from, "to_id" => to)

line(id, name, arc_id, rating) = Dict(
    "id" => id,
    "name" => name,
    "available" => true,
    "active_power_flow" => 0.0,
    "reactive_power_flow" => 0.0,
    "arc" => arc_id,
    "r" => 0.001,
    "x" => 0.01,
    "base_power" => 100.0,
    "power_units" => "COMPONENT_BASE",
    "b" => Dict("from" => 0.0, "to" => 0.0),
    "g" => Dict("from" => 0.0, "to" => 0.0),
    "rating" => rating,
    "angle_limits" => Dict("min" => -0.7, "max" => 0.7),
)

thermal(id, name, bus_id, max_pu, cost) = Dict(
    "id" => id,
    "name" => name,
    "available" => true,
    "status" => "ONLINE",
    "commitment_mode" => "COMMITTED",
    "bus" => bus_id,
    "active_power" => max_pu,
    "reactive_power" => 0.0,
    "rating" => max_pu * 1.25,
    "active_power_limits" => Dict("min" => 0.0, "max" => max_pu),
    "reactive_power_limits" => Dict("min" => -max_pu, "max" => max_pu),
    "ramp_limits" => Dict("up" => max_pu, "down" => max_pu),
    "operation_cost" => Dict(
        "cost_type" => "THERMAL",
        "fixed" => 0.0,
        "start_up" => 0.0,
        "shut_down" => 0.0,
        "variable_operation_cost" => linear_cost(cost),
    ),
    "base_power" => 100.0,
    "power_units" => "COMPONENT_BASE",
    "time_limits" => Dict("up" => 0.0, "down" => 0.0),
    "prime_mover_type" => "ST",
    "fuel" => "COAL",
    "time_at_status" => 600000.0,
)

load(id, name, bus_id, max_pu) = Dict(
    "id" => id,
    "name" => name,
    "available" => true,
    "bus" => bus_id,
    "active_power" => max_pu,
    "reactive_power" => 0.0,
    "base_power" => 100.0,
    "power_units" => "COMPONENT_BASE",
    "max_active_power" => max_pu,
    "max_reactive_power" => 0.0,
    "conformity" => "UNDEFINED",
)

renewable_dispatch(id, name, bus_id, rating_pu, cost) = Dict(
    "id" => id,
    "name" => name,
    "available" => true,
    "bus" => bus_id,
    "active_power" => 0.0,
    "reactive_power" => 0.0,
    "rating" => rating_pu,
    "prime_mover_type" => "WT",
    "reactive_power_limits" => Dict("min" => 0.0, "max" => 0.0),
    "power_factor" => 1.0,
    "operation_cost" => Dict(
        "cost_type" => "RENEWABLE",
        "fixed" => 0.0,
        "variable_operation_cost" => linear_cost(cost),
    ),
    "base_power" => 100.0,
    "power_units" => "COMPONENT_BASE",
)

renewable_non_dispatch(id, name, bus_id, rating_pu) = Dict(
    "id" => id,
    "name" => name,
    "available" => true,
    "bus" => bus_id,
    "active_power" => 0.0,
    "reactive_power" => 0.0,
    "rating" => rating_pu,
    "prime_mover_type" => "PVe",
    "power_factor" => 1.0,
    "base_power" => 100.0,
    "power_units" => "COMPONENT_BASE",
)

hydro_dispatch(id, name, bus_id, max_pu, cost) = Dict(
    "id" => id,
    "name" => name,
    "available" => true,
    "bus" => bus_id,
    "active_power" => max_pu,
    "reactive_power" => 0.0,
    "rating" => max_pu,
    "prime_mover_type" => "HY",
    "active_power_limits" => Dict("min" => 0.0, "max" => max_pu),
    "reactive_power_limits" => Dict("min" => -max_pu, "max" => max_pu),
    "ramp_limits" => Dict("up" => max_pu, "down" => max_pu),
    "time_limits" => Dict("up" => 0.0, "down" => 0.0),
    "base_power" => 100.0,
    "power_units" => "COMPONENT_BASE",
    "status" => "ONLINE",
    "time_at_status" => 600000.0,
    "operation_cost" => Dict(
        "cost_type" => "HYDRO_GEN",
        "fixed" => 0.0,
        "variable_operation_cost" => linear_cost(cost),
    ),
)

# Natural units throughout, so the storage acceptance reads its figures straight off the
# document: capacity and initial energy in MWh, power limits in MW.
storage(id, name, bus_id; capacity_mwh, initial_mwh, charge_mw, discharge_mw, efficiency) = Dict(
    "id" => id,
    "name" => name,
    "available" => true,
    "bus" => bus_id,
    "prime_mover_type" => "BA",
    "storage_technology_type" => "OTHER_CHEM",
    "storage_capacity" => capacity_mwh,
    "energy_units" => "MWH",
    "storage_level_limits" => Dict("min" => 0.0, "max" => 1.0),
    "initial_storage_capacity_level" => initial_mwh / capacity_mwh,
    "rating" => max(charge_mw, discharge_mw),
    "active_power" => 0.0,
    "input_active_power_limits" => Dict("min" => 0.0, "max" => charge_mw),
    "output_active_power_limits" => Dict("min" => 0.0, "max" => discharge_mw),
    "efficiency" => Dict("in" => efficiency, "out" => efficiency),
    "reactive_power" => 0.0,
    "base_power" => 100.0,
    "power_units" => "NATURAL_UNITS",
    "operation_cost" => Dict(
        "cost_type" => "STORAGE",
        "fixed" => 0.0,
        "start_up" => 0.0,
        "shut_down" => 0.0,
        "energy_shortage_cost" => 0.0,
        "energy_surplus_cost" => 0.0,
    ),
    "conversion_factor" => 1.0,
    "storage_target" => 0.0,
    "cycle_limits" => 10000,
    "self_discharge" => 0.0,
    "standing_loss" => 0.0,
)

transformer_circuit(id, arc_id, rating) = Dict(
    "id" => id,
    "available" => true,
    "arc" => arc_id,
    "tap" => 1.0,
    "alpha" => 0.0,
    "parameter_units" => "COMPONENT_BASE",
    "r" => 0.002,
    "x" => 0.05,
    "control_objective" => "UNDEFINED",
    "regulated_bus_number" => 0,
    "number_of_tap_positions" => 33,
    "rating" => rating,
    "active_power_flow" => 0.0,
    "reactive_power_flow" => 0.0,
    "base_power" => 100.0,
    "power_units" => "COMPONENT_BASE",
    "base_voltage_primary" => 230.0,
    "base_voltage_secondary" => 230.0,
)

two_winding_transformer(id, name, circuit_id) = Dict(
    "id" => id,
    "name" => name,
    "circuit" => circuit_id,
    "admittance_units" => "COMPONENT_BASE",
    "magnetizing_shunt" => Dict("real" => 0.0, "imag" => 0.0),
    "shunt_location" => "PRIMARY",
)

function build_document(components)
    return Dict{String, Any}(
        "schema_version" => "0.2.0",
        "components" => components,
        "combined_cycle_associations" => [],
        "plant_associations" => [],
        "service_associations" => [],
        "supplemental_attribute_associations" => [],
        "supplemental_attributes" => [],
        "time_series_associations" => [],
        "ext" => Dict(),
        "frequency" => 60.0,
    )
end

# Writes `document` through PowerSystems.jl, with each `series` entry
# (component type, component name) => values added as the `max_active_power` series,
# so the run directory holds the document and series file PowerSystems.jl itself writes.
function build_run_directory(document, series; resolution, start = DateTime(2024, 1, 1), params...)
    staging = mktempdir()
    open(joinpath(staging, "system.json"), "w") do io
        JSON.print(io, document)
    end
    sys = PSY.from_file(joinpath(staging, "system.json"); time_series_directory = staging)
    for ((component_type, name), values) in series
        component = PSY.get_component(component_type, sys, name)
        timestamps = range(start; step = resolution, length = length(values))
        PSY.add_time_series!(
            sys,
            component,
            PSY.SingleTimeSeries("max_active_power", TimeArray(collect(timestamps), values)),
        )
    end
    dir = mktempdir()
    PSY.to_file(sys, joinpath(dir, "system.json"))
    write_params(dir; params...)
    return dir
end

# Two buses and six snapshots. Wind at the first bus is free and exceeds the load in the
# first snapshots, so the battery charges; the load at the second bus then outgrows the
# costly generator, so the battery must discharge.
function build_storage_run_directory(resolution; params...)
    components = Dict(
        "ACBus" => [bus(1, "north", "REF"), bus(2, "south", "PV")],
        "Arc" => [arc(3, 1, 2)],
        "Line" => [line(4, "north-south", 3, 2.0)],
        "ThermalStandard" => [thermal(5, "peaker", 2, 0.3, 50.0)],
        "RenewableDispatch" => [renewable_dispatch(6, "wind", 1, 0.6, 0.0)],
        "PowerLoad" => [load(7, "city", 2, 0.5)],
        "EnergyReservoirStorage" => [
            storage(8, "battery", 2;
                capacity_mwh = 100.0, initial_mwh = 10.0,
                charge_mw = 20.0, discharge_mw = 20.0, efficiency = 0.95),
        ],
    )
    series = Dict(
        (PSY.RenewableDispatch, "wind") => [1.0, 1.0, 0.8, 0.1, 0.0, 0.0],
        (PSY.PowerLoad, "city") => [0.2, 0.3, 0.6, 1.0, 1.0, 0.9],
    )
    return build_run_directory(build_document(components), series; resolution = resolution, params...)
end

# Three buses holding every modelled type that has an output, with a transformer between
# the second and the third.
function build_every_type_run_directory(; params...)
    components = Dict(
        "Area" => [Dict("id" => 1, "name" => "area", "peak_active_power" => 1.0,
            "peak_reactive_power" => 0.0, "load_response" => 0.0, "base_power" => 100.0,
            "power_units" => "COMPONENT_BASE")],
        "LoadZone" => [Dict("id" => 2, "name" => "zone", "peak_active_power" => 1.0,
            "peak_reactive_power" => 0.0, "base_power" => 100.0,
            "power_units" => "COMPONENT_BASE")],
        "ACBus" => [
            merge(bus(3, "plant", "REF"), Dict("area" => 1, "load_zone" => 2)),
            merge(bus(4, "hub", "PV"), Dict("area" => 1, "load_zone" => 2)),
            merge(bus(5, "town", "PV"), Dict("area" => 1, "load_zone" => 2)),
        ],
        "Arc" => [arc(6, 3, 4), arc(7, 4, 5)],
        "Line" => [line(8, "plant-hub", 6, 3.0)],
        "TransformerCircuit" => [transformer_circuit(9, 7, 3.0)],
        "TwoWindingTransformer" => [two_winding_transformer(10, "hub-town", 9)],
        "ThermalStandard" => [thermal(11, "coal", 3, 1.0, 30.0)],
        "HydroDispatch" => [hydro_dispatch(12, "river", 3, 0.4, 5.0)],
        "RenewableDispatch" => [renewable_dispatch(13, "wind", 4, 0.5, 0.0)],
        "RenewableNonDispatch" => [renewable_non_dispatch(14, "rooftop", 5, 0.1)],
        "PowerLoad" => [load(15, "houses", 5, 1.2)],
        "EnergyReservoirStorage" => [
            storage(16, "battery", 5;
                capacity_mwh = 20.0, initial_mwh = 10.0,
                charge_mw = 10.0, discharge_mw = 10.0, efficiency = 0.9),
        ],
    )
    series = Dict(
        (PSY.HydroDispatch, "river") => [1.0, 0.5, 0.5, 1.0],
        (PSY.RenewableDispatch, "wind") => [0.2, 1.0, 0.6, 0.0],
        (PSY.RenewableNonDispatch, "rooftop") => [0.0, 1.0, 1.0, 0.0],
        (PSY.PowerLoad, "houses") => [0.6, 0.8, 1.0, 0.7],
    )
    return build_run_directory(build_document(components), series; resolution = Hour(1), params...)
end
