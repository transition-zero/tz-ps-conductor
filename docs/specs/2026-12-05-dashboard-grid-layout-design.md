# Dashboard grid layout

## Problem

A dashboard's cards were a list that a CSS grid wrapped into rows. Moving one card
changed its place in the list, so every card after it re-wrapped. Dragging a quarter-width
card down a column reshuffled the whole board, and a short delay or animation only made
the reshuffle calmer.

## Decision

Each card has a cell on a 12-column grid, and the grid packs cards upwards.
`react-grid-layout` draws the grid. It handles the drag, the resize, the placeholder and
the packing, and only the cards in a dragged card's path move.

- **Edit layout.** Cards move and resize only while Edit layout is on. Until then a card
  has no grip, no resize handles and no hover outline, so reading a dashboard cannot
  shift it. The button turns into Done while it is on. It starts off on every visit and
  is shown once the dashboard has a card. A card's ⋯ menu still changes its width and
  height either way.
- **Toolbar.** The dashboard's title row, with the page filter, Edit layout and Add card,
  is the shared sticky page header. On a network's pages only the top bar stays put, so
  the header pins directly under it, which keeps Done in reach while cards are moved far
  down the page.
- **Swapping.** react-grid-layout's vertical packing pushes a card that is dropped onto
  down, so two cards side by side stack instead of trading places.
  `swappingCompactor` (`layout.ts`) rebuilds the layout from the drag's start instead. A
  card that the dragged one covers by more than half of the smaller of the two takes the
  dragged card's old cell, or failing that its old row. Any other card it overlaps is
  pushed below it.
- **Widths.** A resize snaps to the six widths (¼, ⅓, ½, ⅔, ¾, full) through the
  `widthSteps` constraint. A table is never narrower than half the grid.
- **Heights.** A card's height is whole rows, a Markdown card's too: it is resized on
  every edge, and its text scrolls inside it.
- **Guides.** While a card is dragged or resized, the grid's columns show behind the
  cards, and a dashed placeholder shows where the card will land.
- **Escape.** Escape during a pointer drag or resize puts the card back and saves
  nothing.
- **Keyboard.** In Edit layout, on a card's grip, Space or Enter picks the card up, an
  arrow key moves it one place along the reading order (top to bottom, then left to
  right), Space or Enter drops it, and Escape puts it back. Each step is announced.
  `stepCard` swaps cells with the neighbour, or takes the neighbour's cell and pushes it
  on. When neither lands the card exactly one place along, the cards flow again in the
  new order.

## Saved format

A card's cell is saved as `cell: {x, y}` in its panel's `display`, next to `cols` and
`rows`. The server stores `display` whole and never reads it, so the API and the backend
are unchanged.

- A card saved before cells existed has none. `arrange` places such cards in their saved
  order, as the CSS grid did, then packs them upwards. Nothing is saved until a card is
  moved. A card with no cell saved before one with a cell, such as a chart hidden when
  the others were moved, goes after the card before it and pushes the rest down.
- A pointer or keyboard move saves the cards in reading order, so a client that reads
  only the order sees them as they are drawn. A width, height or Duplicate from the
  card's menu leaves the saved order as it was; the grid draws it the same on reload.
- A frontend from before this change reads such a dashboard by order, and drops the
  cells on its next save.

## Narrow windows

Below a grid 1024px wide, cards are drawn wider than their cells, at half or full width.
There the cards flow in reading order, and only the keyboard moves them; pointer drag and
resize are off.

## Left for later

- Pointer drag and resize on a narrow grid. A move there would have to be mapped back to
  the wide layout's cells.
