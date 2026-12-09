# Conductor

**Conductor is an app for building models of power systems, solving them with
[PyPSA](https://pypsa.org), and keeping every version.** This distribution holds the web
app, its HTTP API and the Python library, with the PyPSA framework and the HiGHS solver.

The desktop app for Windows, macOS and Linux carries its own Python and needs none of
this. Its installers are on the
[Releases page](https://github.com/transition-zero/tz-ps-conductor/releases).

## Run the app

Install it with [uv](https://docs.astral.sh/uv/getting-started/installation/), which
fetches a supported Python when the machine has none, then serve it:

```bash
uv tool install tz-ps-conductor
tz-ps-conductor serve
```

It opens http://127.0.0.1:8080/ and keeps its data under `~/tz-ps-conductor`. The first
start writes a project named `Demo`. Install [git](https://git-scm.com) too, or each
network keeps only its latest version.

To keep the data in PostgreSQL, install the `postgresql` extra, which adds the driver:

```bash
uv tool install 'tz-ps-conductor[postgresql]'
```

[Running a release](https://github.com/transition-zero/tz-ps-conductor/blob/main/backend/README.md#running-a-release)
has the flags, the storage layout and the configuration.

## Use the Python library

Add it to a project with `uv add tz-ps-conductor` or `pip install tz-ps-conductor`. The
library reads and writes the same storage as the app. The app writes the `Demo` project
the first time it starts; without the app, `tz-ps-conductor seed` writes it:

```python
from tz_ps_conductor import Project

for project in Project.list_projects():
    print(project.name)

network = Project.get("Demo").get_network("dispatch")
print(network.version, len(network.timesteps))
```

The [example notebooks](https://github.com/transition-zero/tz-ps-conductor/tree/main/docs/examples)
build, solve and read networks from Python.

## Find out more

- [The repository](https://github.com/transition-zero/tz-ps-conductor), with the source
  and the desktop app.
- [The wiki](https://github.com/transition-zero/tz-ps-conductor/wiki), with walkthroughs,
  a glossary and the expression language.
- [Issues](https://github.com/transition-zero/tz-ps-conductor/issues) for a bug or a
  feature request, and
  [discussions](https://github.com/transition-zero/tz-ps-conductor/discussions) for a
  question.

Conductor is maintained by [TransitionZero](https://www.transitionzero.org) and licensed
under Apache-2.0. It includes component definitions from PyPSA, which are licensed under
MIT.
