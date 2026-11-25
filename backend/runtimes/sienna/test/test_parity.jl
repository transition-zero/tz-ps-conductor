using HiGHS
using InfrastructureOptimizationModels
using JuMP
using PowerOperationsModels

# The reference solve, written here and not taken from the runtime, so that a change to
# the runtime's formulation cannot change the reference with it. It is c_sys5's economic
# dispatch, as the design states it, on the same pinned packages and HiGHS options.
function solve_c_sys5_directly()
    directory = mktempdir()
    sys = PSY.from_file(C_SYS5 * ".json"; time_series_directory = directory)
    series = first(PSY.get_time_series_multiple(sys; type = PSY.SingleTimeSeries))
    horizon = PSY.get_resolution(series) * length(series)
    PSY.transform_single_time_series!(sys, horizon, Dates.Millisecond(0))
    template = PowerOperationsProblemTemplate(NetworkModel(PTDFNetworkModel; use_slacks = false))
    set_device_model!(template, PSY.ThermalStandard, ThermalBasicDispatch)
    set_device_model!(template, PSY.PowerLoad, StaticPowerLoad)
    set_device_model!(template, PSY.Line, StaticBranch)
    model = DecisionModel(
        template, sys;
        optimizer = optimizer_with_attributes(HiGHS.Optimizer, "output_flag" => true),
        horizon = horizon,
    )
    build!(model; output_dir = joinpath(directory, "model"))
    solve!(model)
    outputs = OptimizationProblemOutputs(model)
    return (
        objective = get_objective_value(outputs),
        dispatch = read_variable(outputs, "ActivePowerVariable__ThermalStandard"),
        flow = read_expression(outputs, "PTDFBranchFlow__Line"),
    )
end

# Keyed by component name and position on the axis, as results.parquet is.
function index_by_name_and_timestep(frame)
    timestamps = sort(unique(frame.DateTime))
    position = Dict(timestamp => index - 1 for (index, timestamp) in enumerate(timestamps))
    return Dict((row.name, position[row.DateTime]) => row.value for row in eachrow(frame))
end

function index_outputs(outputs, component_type, attribute)
    rows = outputs[(outputs.component_type .== component_type) .& (outputs.attribute .== attribute), :]
    return Dict((row.component_name, Int(row.timestep_index)) => row.value for row in eachrow(rows))
end

is_within_parity(value, reference) = abs(value - reference) <= max(1e-6 * abs(reference), 1e-6)

scenario("the c_sys5 solve equals the direct reference solve") do
    reference = solve_c_sys5_directly()
    run = c_sys5_run()
    @test run.exit_code == 0
    result = read_result(run.directory)
    @test isapprox(result["objective"], reference.objective; rtol = 1e-6)

    outputs = read_outputs(run.directory)
    for (attribute, component_type, frame) in (
        ("active_power_dispatch", "ThermalStandard", reference.dispatch),
        ("flow", "Line", reference.flow),
    )
        expected = index_by_name_and_timestep(frame)
        actual = index_outputs(outputs, component_type, attribute)
        @test keys(actual) == keys(expected)
        @test all(is_within_parity(actual[key], expected[key]) for key in keys(expected))
    end
end
