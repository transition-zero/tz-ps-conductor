# Builds the runtime's sysimage at the path given:
#   julia --project=<this directory> build_sysimage.jl <sysimage path>
# PackageCompiler is not a dependency of the runtime, so it must be on the load path from a
# stacked environment. The build takes about ten minutes and 12 GB of memory.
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
