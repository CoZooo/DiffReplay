"""Read the same catalogs as the bundled command-line client."""

import json
from pathlib import Path

DIR = Path(__file__).resolve().parent.parent / "locales"
TEXT = {lang: json.loads((DIR / f"{lang}.json").read_text("utf8")) for lang in ("zh", "en")}
