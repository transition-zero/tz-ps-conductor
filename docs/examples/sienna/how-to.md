# How-to: import, edit, solve and write a Sienna network

This page takes you from a new machine to a solved Sienna network. It then shows how to import, edit, solve and write a network from Python and over HTTP, and how to use the result in the app.

The worked example is `c_sys5`, the Sienna test system. The notebook [`c_sys5_in_sienna_and_pypsa.ipynb`](c_sys5_in_sienna_and_pypsa.ipynb) does every step in Python and compares the result with PyPSA. To know what a run solves, read the [methodology](methodology.md). For the full lists, read the [reference](reference.md).

## 1. Set up a clean machine

You need `git`, [uv](https://docs.astral.sh/uv/), a connection to the internet, and a container runtime: [Docker Desktop](https://www.docker.com/products/docker-desktop/) or [Podman](https://podman.io/). The Sienna solver runtime runs as a container of a pinned image. Each Sienna solve needs 4 GiB of memory in the container runtime, so on macOS and Windows give its virtual machine at least that much.

The Sienna packages are not in the release wheel, so you install them from a checkout.

1. Clone the repository, and open the `backend` folder.

   ```text
   git clone https://github.com/transition-zero/tz-ps-composer.git
   cd tz-ps-composer/backend
   ```

2. Install the Sienna packages with the PyPSA ones, and start the API.

   ```text
   make serve SIENNA=1
   ```

   The command installs the packages first. It then serves the API at `http://localhost:8080`. Leave it running, or stop it with Ctrl-C, because the next step needs only the installed packages.

3. Start Docker Desktop, or run `podman machine start`. The image is private for now, so log in to GHCR once, with a GitHub token that has the `read:packages` scope:

   ```text
   docker login ghcr.io
   ```

   Use `podman login ghcr.io` with Podman. Then, in a second terminal, in `backend`, pull the solver runtime image.

   ```text
   uv run --no-sync tz-ps-composer provision sienna
   ```

   It pulls the image that `backend/runtimes/sienna/pins.toml` names by digest, through `docker`, or through `podman` when there is no `docker` on `PATH`. It builds nothing. Use `--no-sync` here and in every `uv run` that follows. A plain `uv run` makes the environment match the default packages again, and that removes the Sienna packages.

4. Copy the two files of `c_sys5` into `backend`, where sections 2 and 3 read them.

   ```text
   cp tests/fixtures/sienna/c_sys5.json tests/fixtures/sienna/c_sys5.h5 .
   ```

5. Solve `c_sys5` as section 3 shows. A run on a machine without the runtime fails with `solver_not_provisioned`, and its detail names the command in step 3.

To run the notebook, install the notebook tools too: `uv sync --all-packages --all-extras`. Then start the notebook with the backend's environment as its kernel.

**The PostgreSQL warehouse cannot save a Sienna network.** Keep the default warehouse, which is git, or use the JSON warehouse. See the [reference](reference.md#warehouses).

## 2. From Python

The calls are the ones for a PyPSA network. Only the component types and attributes are Sienna's.

### Import

A Sienna system is a JSON document and an HDF5 file of its series, which the document names. Keep them in one folder.

```python
from pathlib import Path

from tz_ps_composer import Network

net = Network.load_network_file("Sienna", Path("c_sys5.json"), name="c-sys5")
```

The import log names the carried data it keeps, such as components of types that Composer does not model. `net.list_carried()` lists it. See the [reference](reference.md#carried-data).

### Edit

```python
net.update_component("PowerLoad", "Bus2", set={"max_active_power": 3.3})
net.validate()
```

`validate()` raises one error that lists every problem. The units of each value are what the document states, and Composer does not convert or check them.

To add a component, use `net.add_component("ThermalStandard", "Gas 1", bus="nodeA", ...)` with every required attribute. To change the time axis of a network that has no series, use `net.set_time_axis(snapshots, resolution="PT1H")`.

### Solve

```python
run = await net.solve()                       # in a notebook
```

To let the model use slack variables, pass an option in the same call instead:

```python
run = await net.solve(params={"use_slacks": True})
```

Outside a notebook, wrap the call in `asyncio.run`, and put the code under `if __name__ == "__main__":`, because the solve starts a process that imports your script again. The solve options are `time_limit`, `use_slacks`, `solver` and `solver_options`. The [reference](reference.md#solve-options) lists them.

A run starts a solve process, which starts the Julia runtime. A run of `c_sys5` takes about 10 seconds on a laptop.

### Read the results

```python
results = net.get_results()
print(float(results.objective))
dispatch = results.build_frame("ThermalStandard")["active_power_dispatch"]
flows = results.build_frame("Line")["flow"]
```

A series result sits in one cell of the frame, as a tuple with a value for each snapshot. Dispatch and flows are in MW. A flow is positive from the line's `from` bus to its `to` bus. The solved network also records the versions of the Julia packages in `results.model.metadata`.

### Write

```python
results.write_network_file(Path("c_sys5_edited.json"))
```

This writes `c_sys5_edited.json` and, beside it, `c_sys5_edited.h5`. The network is validated first. A write holds the inputs and the carried data, and it holds no result. PowerSystems.jl reads the written document.

## 3. Over HTTP

Start the API (`make serve SIENNA=1`, or `uv run --no-sync tz-ps-http`). The examples use `localhost:8080`. A Sienna import takes two file parts in this order: `file` first, then `series_file`. The series file must have the name the document gives.

```text
curl -X POST localhost:8080/api/projects -H 'content-type: application/json' -d '{"name": "demo"}'

curl -X POST 'localhost:8080/api/projects/demo/networks:import?name=c-sys5&framework=Sienna' \
  -F file=@c_sys5.json -F series_file=@c_sys5.h5
```

The answer has status 202 and a `Location` header with the import. Poll it until its `status` is `succeeded`.

```text
curl localhost:8080/api/imports/<import id>
```

Then start a run, with the solve options in `solve_params`, and poll the run.

```text
curl -X POST localhost:8080/api/projects/demo/networks/c-sys5/runs \
  -H 'content-type: application/json' -d '{"solve_params": {"use_slacks": false}}'

curl localhost:8080/api/runs/<run id>
curl localhost:8080/api/runs/<run id>/log
curl localhost:8080/api/projects/demo/networks/c-sys5/results
```

The results hold the `objective`, the `snapshots`, and the `outputs` by component type: `thermal_standards` with `active_power_dispatch`, and `lines` with `flow`. To end a run, use `POST /api/runs/<run id>:cancel`.

## 4. From the app

The New network dialog of the app reads NetCDF files only, so it cannot import a Sienna document. Import with Python or HTTP, as above. The network then appears in its project. Open it to see its components by type, to edit them, and to start a run with **Run**. The run page shows the status of the run, its solver log and its results. The app uses the API that serves it, so the runtime must be installed on that machine.

## 5. Settings

The settings are in the configuration document. It is the JSON in `TZ_PS_COMPOSER_CONFIG`, or the file `~/tz-ps-composer/config.json`. A key that no package claims is ignored, so check the spelling.

```json
{
  "compute": {
    "runtime_allowances": {
      "start_up_seconds": 300,
      "writing_seconds": 60,
      "maximum_solve_seconds": 3600
    },
    "solve_grace_seconds": 30,
    "solve_memory_limit_bytes": 4294967296
  }
}
```

- `start_up_seconds` is how long the runtime may take to start solving. The default is 300 seconds: the runtime compiles its code each time it starts, and the first start on a machine reads the image from a cold disk. On a busy machine the runtime can take longer. The run then fails as `solver_error`, and its detail says the runtime did not reach "solving" within the start-up allowance. Raise this value.
- `writing_seconds` is how long the runtime may take to write its results after it starts writing. The default is 60 seconds.
- `maximum_solve_seconds` limits a run that sets no `time_limit`. By default there is no limit.
- `solve_grace_seconds` is how long a cancel waits after SIGTERM before it kills the runtime.
- `solve_memory_limit_bytes` limits the solve process. In the `-sienna` image the runtime is a subprocess that inherits this limit, so there it must be at least 3 GiB (`3221225472`).

The Sienna solver has its own section, `sienna`:

```json
{
  "sienna": {
    "runtime_memory_limit_bytes": 4294967296,
    "container_cli": "podman"
  }
}
```

- `runtime_memory_limit_bytes` is the memory limit of the runtime's container. The default is 4 GiB, and the minimum is 3 GiB. The runtime peaks at about 2.2 GiB on `c_sys5`. Each Sienna solve that runs at once needs this much in the container runtime, in addition to `solve_memory_limit_bytes` for its solve process. See the [reference](reference.md#memory).
- `container_cli` names the container CLI to use. Without it, Composer uses `docker` on `PATH`, then `podman`.

## 6. When a run fails

| What you see | What to do |
| --- | --- |
| `solver_not_provisioned` | Do what its detail says: install Docker Desktop or Podman, start it, or run `uv run --no-sync tz-ps-composer provision sienna`. |
| `invalid`, "the network has no time axis" | Import a document that has series, or set a time axis. |
| `invalid`, "the time axis needs timestamps and a resolution" | Call `net.set_time_axis(snapshots, resolution="PT1H")`. |
| `invalid`, "carried data holds ..." | The document has components that would take part in the dispatch and that Composer does not solve. See [the list](reference.md#carried-types-that-refuse-a-run). |
| `infeasible` | Demand is above supply, or a minimum output is above demand. Run again with `use_slacks` and read `unserved_power` and `excess_power`. |
| `solver_error`, "did not reach solving" | Raise `start_up_seconds`. |
| `solver_error`, "needs at least 3 GiB" | In the `-sienna` image, raise `solve_memory_limit_bytes`. |
| `out_of_memory` | On a laptop, raise `sienna.runtime_memory_limit_bytes`, and check that the container runtime's virtual machine has room for it. In the `-sienna` image, raise `solve_memory_limit_bytes`. |
| `timed_out` | Raise `time_limit` or use a smaller time axis. |

## 7. Use the image

To run Composer and the runtime together in one container, build the `-sienna` image from the checkout and run it as you run the main image. The image copies the runtime from the pinned runtime image, and runs it as a subprocess of each solve. The image needs no provisioning.

```text
docker build --target sienna -t tz-ps-composer:local-sienna .
```

Give the container enough memory for two processes for each solve, the solve process and the runtime, and keep `solve_memory_limit_bytes` at 3 GiB or more.
