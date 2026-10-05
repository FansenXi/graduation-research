"""Supplementary public-paper cache for the 2026-09-30 review; no model downloads."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
import json
import re
import cache_papers

PAPERS = [
    '2605.30117v2', '2106.10251', '2105.10919v2', '2503.09722v2',
    '1011.0686', '1502.05477', '2306.03310', '2406.09246',
    '2502.19645', '2303.04137', '2304.13705', '2405.05941',
    '1810.08240', '1905.00414', '1711.06598',
]

def run(paper_id):
    record = cache_papers.cache(paper_id)
    if record['status'] == 'cached':
        text = (cache_papers.SOURCES / record['text_file']).read_text(encoding='utf-8')
        matches = re.findall(r'arXiv:(\d+\.\d+v\d+)', text)
        record['rendered_version'] = matches[0] if matches else None
    return record

if __name__ == '__main__':
    with ThreadPoolExecutor(max_workers=3) as pool:
        records = list(pool.map(run, PAPERS))
    target = Path(__file__).with_name('astra_source_manifest.json')
    target.write_text(json.dumps({
        'retrieved_at_utc': datetime.now(timezone.utc).isoformat(),
        'sources': records,
        'note': 'Cached is not read. Read scope is recorded in research note 06. Existing manifest is preserved.'
    }, ensure_ascii=False, indent=2), encoding='utf-8')
    for item in records:
        print(item['id'], item['status'], item.get('rendered_version'), item.get('error', ''))
