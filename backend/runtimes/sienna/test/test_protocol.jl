scenario("the runtime prints the five phase markers in order") do
    run = c_sys5_run()
    @test phase_lines(run) == [
        "::phase started",
        "::phase built",
        "::phase solving",
        "::phase writing",
        "::phase done",
    ]
end

scenario("an optimal solve exits 0 and writes its results") do
    run = c_sys5_run()
    @test run.exit_code == 0

    result = read_result(run.directory)
    @test result["status"] == "OPTIMAL"
    @test result["highs_model_status"] == "kHighsModelStatusOptimal"
    @test isapprox(result["objective"], C_SYS5_OBJECTIVE; rtol = 1e-6)
    @test result["solve_time"] >= 0
    manifest = read_manifest_entries()
    for package in ("PowerSystems", "PowerOperationsModels", "InfrastructureOptimizationModels", "HiGHS")
        @test result["versions"][package] == Dict(
            "version" => manifest[package]["version"],
            "git_tree_sha1" => manifest[package]["git-tree-sha1"],
        )
    end

    outputs = read_outputs(run.directory)
    @test names(outputs) == ["component_type", "component_name", "attribute", "timestep_index", "value"]
    @test eltype(outputs.timestep_index) == Int32
    @test count_rows(outputs) == Dict(
        ("ThermalStandard", "active_power_dispatch") => 5 * 48,
        ("Line", "flow") => 6 * 48,
    )
    @test sort(unique(outputs.timestep_index)) == 0:47
    # Generation meets demand in MW at every snapshot: the dispatch is in natural units.
    dispatch = sum_by_timestep(outputs, "ThermalStandard", "active_power_dispatch")
    @test isapprox(dispatch, read_c_sys5_demand_mw(run.directory); rtol = 1e-6)
end

scenario("an infeasible system exits 2") do
    # c_sys5's demand at 1.6 times exceeds what its generators can supply.
    directory = build_c_sys5_run_directory(; edit = document -> scale_loads!(document, 1.6), use_slacks = false)
    run = run_runtime(directory)
    @test run.exit_code == 2
    @test read_result(run.directory)["highs_model_status"] == "kHighsModelStatusInfeasible"
    @test !isfile(joinpath(run.directory, "results.parquet"))
end

# A limit of zero seconds stops HiGHS before its first iteration on any system, so the
# scenario does not depend on how fast this machine solves.
scenario("highs reaching its time limit exits 3") do
    run = run_runtime(build_c_sys5_run_directory(; use_slacks = false, time_limit = 0.0))
    @test run.exit_code == 3
    @test read_result(run.directory)["highs_model_status"] == "kHighsModelStatusTimeLimit"
    @test !isfile(joinpath(run.directory, "results.parquet"))
end

const RUNTIME_THAT_RUNS_OUT_OF_MEMORY = """
    using SiennaRuntime
    exit(SiennaRuntime.main(ARGS; solve = _ -> throw(OutOfMemoryError())))
    """

scenario("a runtime that runs out of memory exits 4") do
    run = run_runtime(build_c_sys5_run_directory(); program = ["-e", RUNTIME_THAT_RUNS_OUT_OF_MEMORY])
    @test run.exit_code == 4
    @test occursin("OutOfMemoryError", run.stderr)

    # Any other failure stays exit 1, so only memory is reported as out of memory.
    directory = build_c_sys5_run_directory()
    rm(joinpath(directory, "system.json"))
    run = run_runtime(directory)
    @test run.exit_code == 1
    @test occursin("system.json", run.stderr)
end

scenario("every modelled type with an output writes its rows") do
    directory = build_every_type_run_directory(; use_slacks = false)
    @test SiennaRuntime.main([directory]) == 0
    outputs = read_outputs(directory)
    @test count_rows(outputs) == Dict(
        ("ThermalStandard", "active_power_dispatch") => 4,
        ("HydroDispatch", "active_power_dispatch") => 4,
        ("RenewableDispatch", "active_power_dispatch") => 4,
        ("Line", "flow") => 4,
        ("TransformerCircuit", "flow") => 4,
        ("EnergyReservoirStorage", "charge_power") => 4,
        ("EnergyReservoirStorage", "discharge_power") => 4,
        ("EnergyReservoirStorage", "energy_stored") => 4,
    )
    # PowerSystems.jl gives new ids when it writes the fixture, so the id is read back.
    transformer = only(JSON.parsefile(joinpath(directory, "system.json"))["components"]["TwoWindingTransformer"])
    @test unique(outputs[outputs.component_type .== "TransformerCircuit", :component_name]) ==
        [string(transformer["circuit"])]
    # Everything the town takes in arrives through the transformer, from the hub to the town.
    houses_mw = [0.6, 0.8, 1.0, 0.7] .* 120.0
    rooftop_mw = [0.0, 1.0, 1.0, 0.0] .* 10.0
    battery = sum_by_timestep(outputs, "EnergyReservoirStorage", "discharge_power") .-
        sum_by_timestep(outputs, "EnergyReservoirStorage", "charge_power")
    @test isapprox(
        sum_by_timestep(outputs, "TransformerCircuit", "flow"),
        houses_mw .- rooftop_mw .- battery;
        atol = 1e-6,
    )
end

scenario("load the generators cannot meet is carried by the balance slacks") do
    directory = build_c_sys5_run_directory(; edit = document -> scale_loads!(document, 1.6), use_slacks = true)
    @test SiennaRuntime.main([directory]) == 0
    outputs = read_outputs(directory)
    slacks = outputs[outputs.component_type .== "ACBus", :]
    @test sort(unique(slacks.attribute)) == ["excess_power", "unserved_power"]
    @test unique(slacks.component_name) == ["nodeD"]
    supplied = sum_by_timestep(outputs, "ThermalStandard", "active_power_dispatch") .+
        sum_by_timestep(outputs, "ACBus", "unserved_power") .-
        sum_by_timestep(outputs, "ACBus", "excess_power")
    @test maximum(sum_by_timestep(outputs, "ACBus", "unserved_power")) > 1.0
    @test isapprox(supplied, read_c_sys5_demand_mw(directory); rtol = 1e-6)
end
