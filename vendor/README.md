# Vendored PDF.js

- `pdf.min.js`: `pdfjs-dist@3.11.174`, `legacy/build/pdf.min.js` (UMD build; v4+ ships only ES modules, which browsers refuse to load from `file://`).
- `pdf.worker.embed.js`: the same release's `legacy/build/pdf.worker.min.js`, wrapped as a JS string by `tools/embed-worker.py` so the app can start the worker from a `blob:` URL. That works from `file://` as well as over HTTPS.

The app opens PDFs with `isEvalSupported: false`, which closes the font-handling hole in this PDF.js release (CVE-2024-4367).

To update: `npm pack pdfjs-dist@<3.x version>`, copy `legacy/build/pdf.min.js` here, then run
`python tools/embed-worker.py path/to/legacy/build/pdf.worker.min.js vendor/pdf.worker.embed.js`.
