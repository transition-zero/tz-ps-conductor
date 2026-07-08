## Transition Zero Power System Composer

[![Backend](https://github.com/transition-zero/tz-ps-composer/actions/workflows/backend.yml/badge.svg?branch=main)](https://github.com/transition-zero/tz-ps-composer/actions/workflows/backend.yml?query=branch%3Amain)

A data warehouse and orchestration platform for energy-modelling. It allows creating and editing
networks as well as running the model optimisation and analysing the results. Networks and results
are pesisted in either a database or object/file store.

It is designed to have a modular architecture allowing it run on a single laptop with no external
dependencies through to be in configured to use cloud-based databases and object storage with various
options for executing models.

## Goals

- **Make the modelling workflow standardised and reproducible.** Provide a shared way to organise inputs,
  define and run scenarios, track assumptions, and produce comparable results, so that a published study
  can be reproduced or rerun under different assumptions by a third party.
- **Solve orchestration.** Deliver a workflow and framework agnostic orchestration layer that handles
  single-run traceability and multi-run feedback loops.
- **Be PyPSA-native at launch, framework-agnostic by design.** Ship with full PyPSA support. Architect
  components so OSeMOSYS, Sienna, PLEXOS and others can be added with an interopability layer providing
  conversion between models.
- **Run fully locally with no dependency.** A developer can install, run, and complete a full workflow
  on their own machine without cloud resources or any connecting to any other services. The tool should
  work on Windows, ARM Mac and Linux easily.
- **Python native.** All backend code will be developed in Python.
- Has both a CLI (via Python) and UI (React-based front-end).
