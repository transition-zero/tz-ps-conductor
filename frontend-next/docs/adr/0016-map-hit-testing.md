# 0016 Map hit testing

Status: accepted, recorded 2026-11-24 from the code as built

## The features under the pointer are queried, not taken from the event

`pickAt` in `src/features/map/map-hits.ts` calls `queryRenderedFeatures` at the
pointer's position. It does not read `event.features`, which can still hold the last
feature hovered.
