"""Wrap pdf.js's worker as a JS string so the viewer can start it from a blob: URL.

Pages opened via file:// can't construct a Worker from a sibling file, so we ship
the worker source as a string and build the Worker from a Blob at runtime.
Usage: python tools/embed-worker.py path/to/pdf.worker.min.js vendor/pdf.worker.embed.js
"""
import json, sys
src = open(sys.argv[1], encoding="utf-8").read()
open(sys.argv[2], "w", encoding="utf-8").write("window.PDFJS_WORKER_CODE = " + json.dumps(src) + ";\n")
