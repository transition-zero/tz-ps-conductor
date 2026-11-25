struct RuntimeRun
    directory::String
    exit_code::Int
    stdout::String
    stderr::String
end

# Starts the runtime as the launcher does, as its own Julia process, and waits for it.
function run_runtime(directory; program = [ENTRY_POINT])
    stdout_path = tempname()
    stderr_path = tempname()
    command = `$(Base.julia_cmd()) --startup-file=no --project=$RUNTIME_PROJECT
        --compiled-modules=existing --pkgimages=existing $program $directory`
    process = run(pipeline(ignorestatus(command); stdout = stdout_path, stderr = stderr_path))
    return RuntimeRun(directory, process.exitcode, read(stdout_path, String), read(stderr_path, String))
end

const RUNS = Dict{Symbol, RuntimeRun}()

# One runtime process per fixture, shared by the scenarios that read the same run.
remember_run(build, key) = get!(build, RUNS, key)

c_sys5_run() = remember_run(:c_sys5) do
    run_runtime(build_c_sys5_run_directory(; use_slacks = false))
end

phase_lines(run) = filter(startswith("::phase "), split(run.stdout, '\n'))
