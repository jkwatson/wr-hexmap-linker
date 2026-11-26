# Hexmap Linker

Click a hex on a hexcrawl map and read that hex's entry in the book.

**[Open the app](https://jkwatson.github.io/wr-hexmap-linker/)**

You supply the map image and the PDF. Both stay in your browser and nothing is uploaded. This repository contains no game content; you need your own copy of the book.

It was built for the *Game Master's Guide to the Western Reaches* (Shadowdark RPG, The Arcane Library). Grids for both of its maps are built in: the GM map of the Reaches and the Morzomotha underworld map (its `M`-numbered hexes). Other hexcrawls whose PDFs bookmark their hex entries work too, after a quick calibration.

## Using it

1. Open the app, then choose (or drag in) the map image and the guide PDF.
2. Click a hex to see its entry: the PDF page, scrolled to the heading.
3. Keyed hexes are tinted. Hover a hex for its name. Hexes without an entry list the nearest keyed hexes.
4. Press `/` to search. A name (`wyvern`) lists matching hexes first, then every place in the book's text that mentions it, grouped by hex entry with a snippet. A hex number (`1341`) jumps to that hex and lists the entries that refer to it. Picking a text result highlights the matches on the page. Other keys: `+` `-` `0` to zoom, `[` `]` to turn pages.

After the first visit, **Reopen** loads a copy saved in your browser's storage, along with the book's extracted text (about 1 MB) for search.

Very large maps (over ~20 megapixels, like the 140 MP Western Reaches GM map) are cut into a tile pyramid the first time they're opened. This takes a few seconds and stores about 40 MB in the browser. After that, only the tiles on screen are decoded. The map then needs tens of MB of memory instead of hundreds, so it works on a tablet, and Reopen is nearly instant. Tiling works on baseline JPEGs with a restart marker at every row band, which large-map exports usually have; other images are loaded whole.

The built-in maps open at a sensible spot: the Reaches at the City of Masks (1334), Morzomotha at its entrance tunnel (M501). Press `0` to see the whole map. **Forget saved copy** deletes it.

The app also works offline: download the repo and open `index.html` directly from disk.

## How hexes are found

- **Entries.** PDF bookmarks titled like `643. Rock Eaters` under a `Hex Key` bookmark; the bookmark above `Hex Key` names the region. The app then reads each Hex Key section's printed headings (`643. ROCK EATERS`). It fixes bookmarks whose numbers disagree with the heading and adds headed entries that have no bookmark.
- **Map.** Hex ids are `column × 100 + row` (`643` = column 6, row 43). The grid is either a preset matched by image size (`presets.js`) or calibrated in the app: click two hexes and type their numbers. Calibrations are saved per image size.
- **Prefixes.** Ids with a letter prefix (e.g. `M010`) belong to a separate map. Set the prefix during calibration to use that map.

## Adding a preset

Calibrate in the app, then copy the saved grid from the browser console:

```js
JSON.parse(localStorage.getItem("hexmap.grid.<width>x<height>"))
```

Add it to `presets.js` with the image's width and height. Pull requests welcome.

## Development

Plain HTML, CSS and JS with no build step. PDF.js is vendored in `vendor/`; see `vendor/README.md`.

`index.html` loads each file as `name.js?v=<content hash>` so browsers never mix stale and fresh files after a deploy. Run `python tools/stamp-assets.py` before committing changes to any JS or CSS file. `python tools/stamp-assets.py --check` exits non-zero if the hashes are stale.

## License

Apache-2.0, see `LICENSE` and `NOTICE`. Bundles PDF.js (Apache-2.0, Mozilla).

Not affiliated with or endorsed by The Arcane Library. Shadowdark and The Western Reaches are trademarks of The Arcane Library, LLC.
