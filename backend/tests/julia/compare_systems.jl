# Reads two Sienna system documents with PowerSystems.jl and prints one line per difference
# between them: `COMPONENTS <count of the second>`, then `DIFFERENCE <what>` for each, then
# `DONE`. tests/support/sienna_julia.py runs it and reads the lines; a document
# PowerSystems.jl cannot read ends the run with an error and no `DONE`.
using PowerSystems
using TimeSeries
const PSY = PowerSystems
const IS = PSY.IS

# The working copies PowerSystems.jl makes of a series file go in a directory of their own.
load(path) = PSY.from_file(path; time_series_directory = mktempdir())

label(component) = "$(nameof(typeof(component))) $(get_name(component))"

function series_of(component)
    held = Dict{Tuple{Symbol, String}, Any}()
    IS.supports_time_series(component) || return held
    for series in IS.get_time_series_multiple(component)
        data = get_data(series)
        value = if data isa TimeArray
            (timestamp(data), values(data))
        else
            [(key, data[key]) for key in sort(collect(keys(data)))]
        end
        held[(nameof(typeof(series)), get_name(series))] = value
    end
    return held
end

function compare(first, second)
    differences = String[]
    held = Dict(label(component) => component for component in get_components(Component, second))
    for component in sort(collect(get_components(Component, first)); by = label)
        other = pop!(held, label(component), nothing)
        if other === nothing
            push!(differences, "missing $(label(component))")
            continue
        end
        IS.compare_values(component, other; exclude = Set([:internal])) ||
            push!(differences, "attributes $(label(component))")
        series = series_of(component)
        others = series_of(other)
        for key in sort(collect(union(keys(series), keys(others))))
            get(series, key, nothing) == get(others, key, nothing) ||
                push!(differences, "series $(label(component)) $(key[1]) $(key[2])")
        end
    end
    for name in sort(collect(keys(held)))
        push!(differences, "added $name")
    end
    return differences
end

first_system = load(ARGS[1])
second_system = load(ARGS[2])
println("COMPONENTS ", length(collect(get_components(Component, second_system))))
for difference in compare(first_system, second_system)
    println("DIFFERENCE ", difference)
end
println("DONE")
