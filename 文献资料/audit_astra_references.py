"""Read-only source metadata check plus local citation integrity audit."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.request import Request, urlopen
import json
import re

ROOT = Path(__file__).resolve().parent
refs = json.loads((ROOT / 'astra_references.json').read_text(encoding='utf-8'))

class Metadata(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.data = {}
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'meta' and attrs.get('name', '').startswith('citation_'):
            self.data.setdefault(attrs['name'], []).append(attrs.get('content', ''))

def check(ref):
    result = {'n': ref['n'], 'url': ref['url'], 'expected_title': ref['title']}
    try:
        req = Request(ref['url'], headers={'User-Agent': 'AcademicLiteratureReading/1.0'})
        with urlopen(req, timeout=20) as response:
            result['http_status'] = response.status
            result['resolved_url'] = response.url
            raw = response.read()
        parser = Metadata()
        parser.feed(raw.decode('utf-8', errors='replace'))
        result['metadata'] = parser.data
        title = parser.data.get('citation_title', [''])[0]
        norm = lambda x: re.sub(r'[^a-z0-9]', '', x.lower())
        result['title_match'] = norm(title) == norm(ref['title']) if title else None
    except Exception as exc:
        result['error'] = str(exc)
    return result

if __name__ == '__main__':
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(check, refs))
    draft = (ROOT.parent / '开题文献综述_Astra初稿.md').read_text(encoding='utf-8')
    body = draft.split('\n## 参考文献\n')[0]
    cites = re.findall(r'\[\[(\d+)\]\]\((https?://[^)]+)\)', body)
    expected = {str(r['n']): r['url'] for r in refs}
    integrity = {
        'cited_numbers': sorted({int(n) for n,_ in cites}),
        'citation_url_errors': [(n,u) for n,u in cites if expected.get(n) != u],
        'missing_citations': sorted(set(expected) - {n for n,_ in cites}),
        'unfilled_markers': re.findall(r'〔[^〕]*(?:待补|占位)[^〕]*〕|TODO|TBD',body),
        'main_sections': re.findall(r'^## [1-6] .+', body, re.M),
        'body_chinese_chars':len(re.findall(r'[\u4e00-\u9fff]',body)),
    }
    output = {'checked_at_utc':datetime.now(timezone.utc).isoformat(), 'sources':results, 'local_integrity':integrity}
    (ROOT / 'astra_reference_audit.json').write_text(json.dumps(output,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(integrity,ensure_ascii=False))
    for r in results:
        if r.get('title_match') is not True:
            print(json.dumps({'n':r['n'],'http':r.get('http_status'),'title_match':r.get('title_match'),'metadata_title':r.get('metadata',{}).get('citation_title'), 'error':r.get('error')},ensure_ascii=False))
