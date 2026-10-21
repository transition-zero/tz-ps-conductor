# Runs every scenario, or only the scenarios whose titles are given as arguments.
using SiennaRuntime
using Test

include("support.jl")
include("runs.jl")

const SELECTED = copy(ARGS)

function scenario(body, title)
    if isempty(SELECTED) || title in SELECTED
        @testset "$title" begin
            body()
        end
    end
end

@testset "Sienna solver runtime" begin
    include("test_protocol.jl")
    include("test_parity.jl")
    include("test_storage.jl")
end
