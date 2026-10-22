# The direct reference solve the Sienna scenarios compare a run with: the economic dispatch
# of decision 14, written here and not taken from the runtime, so that a change to the
# runtime's formulation cannot change the reference with it. It runs in the runtime's
# project, on the same pinned packages and HiGHS.
#
# julia --project=<runtime project> sienna_direct_solve.jl <document> <use_slacks> <output>
#
# Writes <output> as JSON: the objective, and each output as {name: [value per snapshot]}
# in MW and MWh.

using Dates
using HiGHS
using InfrastructureOptimizationModels
using JSON
using JuMP
using PowerOperationsModels
using PowerSystems

const PSY = PowerSystems
const IOM = InfrastructureOptimizationModels

function build_template(use_slacks)
    template = PowerOperationsProblemTemplate(
        NetworkModel(PTDFNetworkModel; use_slacks = use_slacks))
    set_device_model!(template, PSY.ThermalStandard, ThermalBasicDispatch)
    set_device_model!(template, PSY.RenewableDispatch, RenewableFullDispatch)
    set_device_model!(template, PSY.RenewableNonDispatch, IOM.FixedOutput)
    set_device_model!(template, PSY.PowerLoad, StaticPowerLoad)
    set_device_model!(template, PSY.Line, StaticBranch)
    set_device_model!(template, PSY.TwoWindingTransformer, StaticBranch)
    set_device_model!(template, PSY.HydroDispatch, HydroDispatchRunOfRiver)
    attributes = Dict{String, Any}(
        name => false for name in
        ("reservation", "cycling_limits", "energy_target", "complete_coverage", "regularization"))
    set_device_model!(
        template,
        DeviceModel(PSY.EnergyReservoirStorage, StorageDispatchWithReserves; attributes = attributes),
    )
    return template
end

function read_by_name(outputs, key, read)
    frame = read(outputs, key)
    by_name = Dict{String, Vector{Float64}}()
    for name in unique(frame.name)
        rows = sort(frame[frame.name .== name, :], :DateTime)
        by_name[string(name)] = collect(Float64, rows.value)
    end
    return by_name
end

function try_read(outputs, key, read)
    try
        return read_by_name(outputs, key, read)
    catch
        return Dict{String, Vector{Float64}}()
    end
end

function main(document, use_slacks, output)
    directory = mktempdir()
    sys = PSY.from_file(document; time_series_directory = directory)
    series = first(PSY.get_time_series_multiple(sys; type = PSY.SingleTimeSeries))
    horizon = PSY.get_resolution(series) * length(series)
    PSY.transform_single_time_series!(sys, horizon, Dates.Millisecond(0))
    model = DecisionModel(
        build_template(use_slacks), sys;
        optimizer = optimizer_with_attributes(HiGHS.Optimizer, "output_flag" => false),
        horizon = horizon,
    )
    build!(model; output_dir = joinpath(directory, "model"))
    solve!(model)
    outputs = OptimizationProblemOutputs(model)
    found = Dict(
        "objective" => get_objective_value(outputs),
        "active_power_dispatch" => merge(
            (try_read(outputs, "ActivePowerVariable__$type", read_variable) for type in
                ("ThermalStandard", "RenewableDispatch", "HydroDispatch"))...),
        "flow" => try_read(outputs, "PTDFBranchFlow__Line", read_expression),
    )
    open(output, "w") do io
        JSON.print(io, found)
    end
end

main(ARGS[1], ARGS[2] == "true", ARGS[3])
