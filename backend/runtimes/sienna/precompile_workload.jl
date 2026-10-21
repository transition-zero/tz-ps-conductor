# What the sysimage build runs, so the sysimage holds the code a solve calls: every modelled
# type with an output, the balance slacks, and storage at a sub-hourly resolution.
using SiennaRuntime

include(joinpath(@__DIR__, "test", "support.jl"))

for directory in (
    build_every_type_run_directory(; use_slacks = true),
    build_storage_run_directory(Minute(30); use_slacks = false),
)
    SiennaRuntime.main([directory]) == 0 || error("the precompile workload did not solve $directory")
end
