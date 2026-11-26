// Grid presets, matched by the map image's pixel dimensions.
//
// Grid model (all units are image pixels):
//   orientation "flat":   columns of flat-topped hexes; center(c, r) = (ox + c*dx, oy + r*dy [+ dy/2 if column shifted])
//   orientation "pointy": rows of pointy-topped hexes;  center(c, r) = (ox + c*dx [+ dx/2 if row shifted], oy + r*dy)
//   shiftOdd: true  -> odd columns (flat) / odd rows (pointy) are the shifted ones.
// Hex ids are column*100 + row, e.g. column 6 row 43 -> "643".
// prefix: the letter in front of bookmark ids that belong to this map ("" for none; e.g. "M" for M010).
// updated: when the grid last changed; calibrations a user saved before this are discarded.
// start: optional { hex, across } the map opens on: that hex centered, ~`across` hexes wide.
window.HEXMAP_PRESETS = [
  {
    name: "Western Reaches GM Map (A0)",
    width: 9933,
    height: 14043,
    grid: {
      orientation: "flat",
      shiftOdd: true,
      ox: 490,
      oy: 197.57,
      dx: 142.87,
      dy: 174.43,
      prefix: "",
    },
    start: { hex: 1334, across: 12 },   // The City of Masks
  },
  {
    // No numbers are printed on this map. Spacing measured from its grid lines; numbering
    // matched to the book's numbered version (and its 23 keyed hexes).
    name: "Morzomotha (Western Reaches underworld)",
    width: 4500,
    height: 3348,
    updated: "2026-11-26T20:05:00Z",
    grid: {
      orientation: "flat",
      shiftOdd: false,   // even columns sit half a hex lower
      ox: 289,
      oy: -23.2,
      dx: 244.5,
      dy: 282.2,
      prefix: "M",
    },
    start: { hex: 501, across: 8 },     // M501: "New arrivals enter through the tunnel in hex M501" (p. 72)
  },
];
