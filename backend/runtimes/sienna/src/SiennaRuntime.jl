module SiennaRuntime

using Dates
using HiGHS
using InfrastructureOptimizationModels
using JSON
using JuMP
using PowerOperationsModels
using PowerSystems
using TOML

const PSY = PowerSystems
const IOM = InfrastructureOptimizationModels

# The launcher reads the outcome from these alone.
const EXIT_OPTIMAL = 0
const EXIT_ERROR = 1
const EXIT_INFEASIBLE = 2
const EXIT_TIME_LIMIT = 3
const EXIT_OUT_OF_MEMORY = 4

include("outputs.jl")

function print_phase(name)
    println(stdout, "::phase ", name)
    flush(stdout)
end

read_params(run_directory) = JSON.parsefile(joinpath(run_directory, "params.json"))

function read_system(run_directory)
    return PSY.from_file(
        joinpath(run_directory, "system.json"); time_series_directory = run_directory)
end

# A DecisionModel reads forecasts, so the whole axis becomes one forecast window. A single
# window's interval is zero: an interval equal to the horizon is refused.
function add_single_window!(sys)
    series = first(PSY.get_time_series_multiple(sys; type = PSY.SingleTimeSeries))
    horizon = PSY.get_resolution(series) * length(series)
    PSY.transform_single_time_series!(sys, horizon, Dates.Millisecond(0))
    return horizon
end

function build_template(params)
    template = PowerOperationsProblemTemplate(
        NetworkModel(PTDFNetworkModel; use_slacks = get(params, "use_slacks", false)))
    set_device_model!(template, PSY.ThermalStandard, ThermalBasicDispatch)
    set_device_model!(template, PSY.RenewableDispatch, RenewableFullDispatch)
    set_device_model!(template, PSY.RenewableNonDispatch, IOM.FixedOutput)
    set_device_model!(template, PSY.PowerLoad, StaticPowerLoad)
    set_device_model!(template, PSY.Line, StaticBranch)
    set_device_model!(template, PSY.TwoWindingTransformer, StaticBranch)
    set_device_model!(template, PSY.HydroDispatch, HydroDispatchRunOfRiver)
    set_device_model!(
        template,
        DeviceModel(
            PSY.EnergyReservoirStorage,
            StorageDispatchWithReserves;
            attributes = Dict{String, Any}(
                "reservation" => false,
                "cycling_limits" => false,
                "energy_target" => false,
                "complete_coverage" => false,
                "regularization" => false,
            ),
        ),
    )
    return template
end

function build_optimizer(params)
    attributes = Pair{String, Any}["output_flag" => true]
    time_limit = get(params, "time_limit", nothing)
    if time_limit !== nothing
        push!(attributes, "time_limit" => Float64(time_limit))
    end
    # Passed to HiGHS unchecked, and some HiGHS options write files: the caller must allow
    # only the keys it has checked.
    for (key, value) in get(params, "solver_options", Dict{String, Any}())
        push!(attributes, key => value)
    end
    return optimizer_with_attributes(HiGHS.Optimizer, attributes...)
end

function build_model(sys, params, horizon, run_directory)
    model = DecisionModel(
        build_template(params), sys; optimizer = build_optimizer(params), horizon = horizon)
    status = build!(model; output_dir = joinpath(run_directory, "model"))
    status == IOM.ModelBuildStatus.BUILT || error("the model did not build: $status")
    return model
end

const RECORDED_PACKAGES = (
    PowerSystems, PowerOperationsModels, InfrastructureOptimizationModels, HiGHS)

function read_package_versions()
    manifest = TOML.parsefile(joinpath(dirname(Base.active_project()), "Manifest.toml"))
    return Dict(
        string(package) => Dict(
            "version" => string(pkgversion(package)),
            "git_tree_sha1" => only(manifest["deps"][string(package)])["git-tree-sha1"],
        ) for package in RECORDED_PACKAGES
    )
end

function print_package_versions(versions)
    for (name, version) in sort(collect(versions); by = first)
        println(stdout, name, " ", version["version"], " ", version["git_tree_sha1"])
    end
end

get_jump_model(model) = IOM.get_jump_model(IOM.get_optimization_container(model))

function write_result(run_directory, jump_model, versions)
    status = termination_status(jump_model)
    result = Dict(
        "status" => string(status),
        "highs_model_status" => raw_status(jump_model),
        "objective" => status == OPTIMAL ? objective_value(jump_model) : nothing,
        "solve_time" => solve_time(jump_model),
        "versions" => versions,
    )
    open(joinpath(run_directory, "result.json"), "w") do io
        JSON.print(io, result, 2)
    end
end

function solve_run_directory(run_directory)
    print_phase("started")
    versions = read_package_versions()
    print_package_versions(versions)
    params = read_params(run_directory)
    sys = read_system(run_directory)
    horizon = add_single_window!(sys)
    model = build_model(sys, params, horizon, run_directory)
    print_phase("built")
    print_phase("solving")
    solve!(model)
    print_phase("writing")
    jump_model = get_jump_model(model)
    write_result(run_directory, jump_model, versions)
    if termination_status(jump_model) == OPTIMAL
        write_outputs(run_directory, model, sys)
    end
    print_phase("done")
    return build_exit_status(termination_status(jump_model))
end

function build_exit_status(status)
    status == OPTIMAL && return EXIT_OPTIMAL
    status in (INFEASIBLE, INFEASIBLE_OR_UNBOUNDED) && return EXIT_INFEASIBLE
    status == TIME_LIMIT && return EXIT_TIME_LIMIT
    return EXIT_ERROR
end

# `solve` is replaceable so that a test can make the runtime run out of memory.
function main(arguments; solve = solve_run_directory)
    try
        return solve(only(arguments))
    catch error
        showerror(stderr, error, catch_backtrace())
        println(stderr)
        return error isa OutOfMemoryError ? EXIT_OUT_OF_MEMORY : EXIT_ERROR
    end
end

end
