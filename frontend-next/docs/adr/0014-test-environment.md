# 0014 The test environment

Status: accepted, recorded 2026-11-24 from the code as built

Unit tests run in jsdom. `src/test/` and `src/components/data-grid/testing.ts` supply
what jsdom lacks.

## AG Grid in jsdom

`configureGridForTests` sets up every grid a test mounts:

- Row and column virtualisation are off. jsdom has no layout, so a virtualised grid
  renders only its buffer. jsdom does resolve CSS variables, so AG Grid takes it for a
  browser and would keep column virtualisation on over a viewport that measures zero
  wide.
- Validation errors throw. An option the edition lacks must fail the run rather than
  log and do nothing.
- A cell reports a size. Every 200 ms AG Grid closes a popup editor whose cell measures
  0x0, taking the cell to have left the page, and in jsdom every element measures 0x0.

`src/test/setup.ts` defines `document.fonts` before AG Grid is first imported. Where it
is missing AG Grid assumes server rendering and injects no theme CSS.

## What `setup.ts` adds to jsdom

- `matchMedia`, which the theme provider reads.
- `ResizeObserver`, `scrollIntoView` and `getAnimations`: Base UI popups observe sizes,
  scroll their active item into view and poll running animations.
- `scrollTo`, which jsdom defines only to report that it is not implemented. The router
  calls it on every navigation.

## IndexedDB is a fake in this tree

jsdom has no IndexedDB. `src/test/indexed-db.ts` answers the calls the app makes,
asynchronously and with structured-cloned values, as a browser does. It also lets a
test do what a browser cannot be asked to do on demand:

- hold reads or writes back;
- refuse a write, or abort a commit;
- fail an open or a read;
- keep another tab's connection open through an upgrade.

It keeps the real `setTimeout` from import time. A test may switch to fake timers, and
a request queued under them would never answer once real timers are back.

## Downloads are captured

jsdom has no `createObjectURL` and cannot follow a download link. It also refuses
Vitest's window as the view of the click AG Grid sends that link. `captureDownloads`
records each download in its place.

## A screen test runs the app's router

`renderWithRouter` builds the app's own router, so a test runs its route's loader and
layout under the app's options. A feature test may not import `src/router.tsx` itself.

## One end-to-end test answers a route itself

The backend cannot hold a run in the running state on demand, so
`e2e/run-controls.spec.ts` answers the runs list from the test.
