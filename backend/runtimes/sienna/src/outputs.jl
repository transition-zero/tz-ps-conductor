using DataFrames
using Parquet2

struct OutputSource
    key::String
    component_type::String
    attribute::String
end

# The model reports every value here in natural units: MW, and MWh for energy.
# A transformer's flow is keyed by the TwoWindingTransformer, and is written on its
# circuit. The balance slacks are keyed by the reference bus's number.
const OUTPUT_SOURCES = (
    OutputSource("ActivePowerVariable__ThermalStandard", "ThermalStandard", "active_power_dispatch"),
    OutputSource("ActivePowerVariable__RenewableDispatch", "RenewableDispatch", "active_power_dispatch"),
    OutputSource("ActivePowerVariable__HydroDispatch", "HydroDispatch", "active_power_dispatch"),
    OutputSource("ActivePowerInVariable__EnergyReservoirStorage", "EnergyReservoirStorage", "charge_power"),
    OutputSource("ActivePowerOutVariable__EnergyReservoirStorage", "EnergyReservoirStorage", "discharge_power"),
    OutputSource("EnergyVariable__EnergyReservoirStorage", "EnergyReservoirStorage", "energy_stored"),
    OutputSource("PTDFBranchFlow__Line", "Line", "flow"),
    OutputSource("PTDFBranchFlow__TwoWindingTransformer", "TransformerCircuit", "flow"),
    OutputSource("SystemBalanceSlackUp__System", "ACBus", "unserved_power"),
    OutputSource("SystemBalanceSlackDown__System", "ACBus", "excess_power"),
)

# A TransformerCircuit has no name in the document, so its rows carry its Sienna id.
function read_circuit_ids(run_directory)
    document = JSON.parsefile(joinpath(run_directory, "system.json"))
    transformers = get(document["components"], "TwoWindingTransformer", [])
    return Dict(record["name"] => string(record["circuit"]) for record in transformers)
end

read_bus_names(sys) = Dict(
    string(PSY.get_number(bus)) => PSY.get_name(bus) for bus in PSY.get_components(PSY.ACBus, sys))

function build_name_maps(run_directory, sys)
    return Dict("TransformerCircuit" => read_circuit_ids(run_directory), "ACBus" => read_bus_names(sys))
end

function read_time_axis(sys)
    series = first(PSY.get_time_series_multiple(sys; type = PSY.SingleTimeSeries))
    initial = PSY.IS.get_initial_timestamp(series)
    resolution = PSY.get_resolution(series)
    return Dict(initial + resolution * step => Int32(step) for step in 0:(length(series) - 1))
end

function build_output_rows(source, frame, name_maps, axis)
    names = get(name_maps, source.component_type, nothing)
    component_names = names === nothing ? frame.name : [names[name] for name in frame.name]
    return DataFrame(
        component_type = fill(source.component_type, nrow(frame)),
        component_name = component_names,
        attribute = fill(source.attribute, nrow(frame)),
        timestep_index = [axis[timestamp] for timestamp in frame.DateTime],
        value = Float64.(frame.value),
    )
end

function write_outputs(run_directory, model, sys)
    outputs = OptimizationProblemOutputs(model)
    frames = merge(
        Dict(string(key) => frame for (key, frame) in read_variables(outputs)),
        Dict(string(key) => frame for (key, frame) in read_expressions(outputs)),
    )
    name_maps = build_name_maps(run_directory, sys)
    axis = read_time_axis(sys)
    rows = [
        build_output_rows(source, frames[source.key], name_maps, axis)
        for source in OUTPUT_SOURCES if haskey(frames, source.key)
    ]
    Parquet2.writefile(joinpath(run_directory, "results.parquet"), reduce(vcat, rows))
end
