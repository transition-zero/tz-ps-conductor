const INITIAL_ENERGY_MWH = 10.0
const STORAGE_EFFICIENCY = 0.95

scenario("the storage fixture balances energy") do
    for (resolution, hours) in ((Hour(1), 1.0), (Minute(30), 0.5))
        directory = build_storage_run_directory(resolution; use_slacks = false)
        @test SiennaRuntime.main([directory]) == 0
        outputs = read_outputs(directory)
        charge = sum_by_timestep(outputs, "EnergyReservoirStorage", "charge_power")
        discharge = sum_by_timestep(outputs, "EnergyReservoirStorage", "discharge_power")
        energy = sum_by_timestep(outputs, "EnergyReservoirStorage", "energy_stored")
        @test length(energy) == 6
        # The fixture makes the battery both charge and discharge, so neither term is idle.
        @test maximum(charge) > 1.0
        @test maximum(discharge) > 1.0
        previous = [INITIAL_ENERGY_MWH; energy[1:(end - 1)]]
        expected = previous .+ (STORAGE_EFFICIENCY .* charge .- discharge ./ STORAGE_EFFICIENCY) .* hours
        @test all(
            abs(energy[step] - expected[step]) <= max(1e-6 * abs(expected[step]), 1e-6)
            for step in eachindex(energy)
        )
    end
end
