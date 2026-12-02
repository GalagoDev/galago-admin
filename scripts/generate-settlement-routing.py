"""Build corroboration-only settlement data from the BH Post routing handbook.

Input PDF: https://www.posta.ba/wp-content/uploads/2018/05/prirunik-za-dijeljenje-i-usmjeravanje.pdf
Usage: python scripts/generate-settlement-routing.py /path/to/handbook.pdf
"""
import json
import re
import sys
import unicodedata
from pathlib import Path
from pypdf import PdfReader


def key(s):
    ascii_text = unicodedata.normalize("NFKD", s.lower().replace("đ", "dj"))
    return " ".join(re.findall("[a-z0-9]+", "".join(c for c in ascii_text if not unicodedata.combining(c))))


places = {}
for page in PdfReader(sys.argv[1]).pages[39:228]:
    for line in page.extract_text(extraction_mode="layout").splitlines():
        parts = re.split(r"\s{2,}", line.strip())
        if len(parts) != 6 or not parts[0].isdigit() or not re.match(r"^\d{5} ", parts[2]) or not re.match(r"^\d{5} ", parts[4]):
            continue
        places.setdefault(key(parts[1]), set()).add((parts[2][:5], key(parts[3])))
if len(places) < 4000:
    raise ValueError("Routing table was not extracted")
dest = Path(__file__).resolve().parents[1] / "src/lib/bih-settlement-routing.json"
dest.write_text(json.dumps({k: sorted(v) for k, v in sorted(places.items())}, separators=(",", ":")) + "\n")
print(len(places), "settlements")
