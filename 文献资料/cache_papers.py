"""Cache pinned public arXiv HTML for reproducible reading; standard library only."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
from urllib.request import Request, urlopen
import json
import re

PAPERS = [
    "2604.26689v4", "2606.29898v1", "2609.31760v1", "2609.27612v1",
    "2503.10966v4", "2603.13616v1", "2606.20754v3", "2608.26545v1",
    "2606.03598v2", "2203.00538v4", "2603.03818v2", "2605.26820v1",
    "2409.02561v2", "2412.04453v2", "2609.29389v1",
    "2603.11653v3", "2512.08333v3",
]
ROOT = Path(__file__).resolve().parent
SOURCES = ROOT / "原文缓存"


class PaperText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.chunks = []
        self.skip = 0
        self.math = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.skip += 1
        if self.skip:
            return
        if tag == "math":
            self.math += 1
            if self.math == 1:
                self.chunks.append(" $" + dict(attrs).get("alttext", "[math]") + "$ ")
        if self.math:
            return
        if tag in {"p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "figcaption"}:
            self.chunks.append("\n")
        if tag in {"td", "th"}:
            self.chunks.append(" | ")

    def handle_endtag(self, tag):
        if tag in {"script", "style"}:
            self.skip = max(0, self.skip - 1)
            return
        if self.skip:
            return
        if tag == "math":
            self.math = max(0, self.math - 1)
        if self.math:
            return
        if tag in {"p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "figcaption"}:
            self.chunks.append("\n")

    def handle_data(self, data):
        if not self.skip and not self.math:
            self.chunks.append(data)

    def text(self):
        lines = [re.sub(r"\s+", " ", line).strip() for line in "".join(self.chunks).splitlines()]
        return "\n".join(line for line in lines if line) + "\n"


def cache(paper_id):
    url = "https://arxiv.org/html/" + paper_id
    html_path = SOURCES / (paper_id + ".html")
    text_path = SOURCES / (paper_id + ".txt")
    try:
        if html_path.exists():
            raw = html_path.read_bytes()
        else:
            request = Request(url, headers={"User-Agent": "AcademicLiteratureReading/1.0"})
            with urlopen(request, timeout=25) as response:
                raw = response.read()
            if b"ltx_document" not in raw and b"ltx_title_document" not in raw:
                raise ValueError("Response is not a rendered arXiv paper")
            html_path.write_bytes(raw)
        parser = PaperText()
        parser.feed(raw.decode("utf-8"))
        text_path.write_text(parser.text(), encoding="utf-8")
        return {"id": paper_id, "url": url, "sha256": sha256(raw).hexdigest(),
                "html_file": html_path.name, "text_file": text_path.name,
                "lines": len(parser.text().splitlines()), "status": "cached"}
    except Exception as exc:
        return {"id": paper_id, "url": url, "status": "unavailable", "error": str(exc)}


if __name__ == "__main__":
    SOURCES.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=3) as pool:
        records = list(pool.map(cache, PAPERS))
    manifest = {"retrieved_at_utc": datetime.now(timezone.utc).isoformat(), "sources": records,
                "note": "Cached does not mean read. Formulas and tables should be checked against HTML."}
    (ROOT / "source_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    for record in records:
        print(record["id"], record["status"], record.get("lines", record.get("error")))
