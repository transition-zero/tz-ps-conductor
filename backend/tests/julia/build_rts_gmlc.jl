# Writes RTS-GMLC, as PowerSystemCaseBuilder.jl builds it, as a Sienna system document
# `rts_gmlc.json` and its series file `rts_gmlc.h5` in the directory ARGS[1].
using PowerSystems
using PowerSystemCaseBuilder

directory = ARGS[1]
mkpath(directory)
system = build_system(PSISystems, "RTS_GMLC_DA_sys"; force_build = true)
to_file(system, joinpath(directory, "rts_gmlc.json"); force = true)
println("DONE")
