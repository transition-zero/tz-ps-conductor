# Builds the runtime's sysimage at the path given:
#   JULIA_LOAD_PATH=@:<this directory>/sysimage:@stdlib \
#     julia --project=<this directory> build_sysimage.jl <sysimage path>
# PackageCompiler stays out of the runtime's manifest: it comes from the pinned environment
# in sysimage/, stacked on the load path, which must be instantiated first. The build takes
# about ten to twenty minutes and 10 to 12 GB of memory.
using PackageCompiler

create_sysimage(
    [
        :DataFrames,
        :HiGHS,
        :InfrastructureOptimizationModels,
        :JSON,
        :JuMP,
        :Parquet2,
        :PowerOperationsModels,
        :PowerSystems,
    ];
    sysimage_path = only(ARGS),
    project = @__DIR__,
    precompile_execution_file = joinpath(@__DIR__, "precompile_workload.jl"),
)
