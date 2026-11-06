"""Fetch and fingerprint anonymous AV2 scenario pairs."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
import re
from time import sleep
from urllib.parse import urlencode
from urllib.request import urlopen
from xml.etree import ElementTree

BATCH = Path(__file__).resolve().parent
ORIGIN = 'https://argoverse.s3.us-east-1.amazonaws.com/'
LICENSE = 'CC BY-NC-SA 4.0'


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + '\n',
                         encoding='utf-8')
    temporary.replace(path)


def fetch(url):
    for attempt in range(3):
        try:
            with urlopen(url, timeout=25) as response:
                data = response.read()
                length = response.getheader('Content-Length')
                if length and len(data) != int(length):
                    raise OSError(f'Incomplete response: {url}')
                return data
        except OSError:
            if attempt == 2:
                raise
            sleep(attempt + 1)


def list_ids(split, prefix, count):
    query = urlencode({'list-type': 2, 'delimiter': '/', 'max-keys': count,
                       'prefix': f'datasets/av2/motion-forecasting/{split}/{prefix}'})
    xml = ElementTree.fromstring(fetch(ORIGIN + '?' + query))
    ids = [item.text.strip('/').rsplit('/', 1)[-1] for item in xml.findall('.//{*}CommonPrefixes/{*}Prefix')]
    if len(ids) != count or not all(re.fullmatch(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', i)
                                    for i in ids):
        raise ValueError(f'Unexpected listing for {split}/{prefix}')
    return ids


def acquire(scenario_id, split, cache):
    directory = cache / split / scenario_id
    directory.mkdir(parents=True, exist_ok=True)
    files = {}
    for key, name in [('tracks', f'scenario_{scenario_id}.parquet'),
                      ('map', f'log_map_archive_{scenario_id}.json')]:
        url = f'{ORIGIN}datasets/av2/motion-forecasting/{split}/{scenario_id}/{name}'
        path = directory / name
        if not path.is_file():
            data = fetch(url)
            if key == 'tracks' and (data[:4] != b'PAR1' or data[-4:] != b'PAR1'):
                raise ValueError(f'Invalid Parquet envelope: {url}')
            if key == 'map' and 'lane_segments' not in json.loads(data):
                raise ValueError(f'Invalid map: {url}')
            temporary = path.with_suffix('.download')
            temporary.write_bytes(data)
            temporary.replace(path)
        else:
            data = path.read_bytes()
        files[key] = {'relative_path': path.relative_to(cache).as_posix(), 'url': url,
                      'bytes': len(data), 'sha256': sha256(data).hexdigest()}
    return {'scenario_id': scenario_id, 'files': files}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--protocol', type=Path, default=BATCH / 'configs/protocol.json')
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--per-prefix', type=int, help='Expand each configured UUID prefix')
    args = parser.parse_args()
    if args.out.exists():
        parser.error('Use a new run manifest path')
    protocol = read_json(args.protocol)
    split = protocol['split']
    count = args.per_prefix or protocol['scenarios_per_prefix']
    if not 1 <= count <= 1000:
        parser.error('S3 listing count must be between 1 and 1000')
    with ThreadPoolExecutor(max_workers=protocol['download_workers']) as pool:
        listings = [pool.submit(list_ids, split, prefix, count)
                    for prefix in protocol['uuid_prefixes']]
        ids = [scenario_id for listing in listings for scenario_id in listing.result()]
        if len(ids) != len(set(ids)):
            raise ValueError('UUID prefix groups overlap')
        jobs = {scenario_id: pool.submit(acquire, scenario_id, split, args.cache)
                for scenario_id in ids}
        records, errors = [], []
        for scenario_id, job in jobs.items():
            try:
                records.append(job.result())
            except (OSError, ValueError) as error:
                errors.append({'scenario_id': scenario_id, 'error': str(error)})
    write_json(args.out, {'dataset': 'Argoverse 2 Motion Forecasting', 'split': split,
                          'license': LICENSE, 'access': 'anonymous HTTPS',
                          'protocol_sha256': sha256(args.protocol.read_bytes()).hexdigest(),
                          'scenarios_per_prefix': count, 'uuid_prefixes': protocol['uuid_prefixes'],
                          'sample_count': len(ids), 'scenarios': records, 'errors': errors})
    print(f'{len(records)}/{len(ids)} scene pairs, {len(errors)} errors')
    return bool(errors)


if __name__ == '__main__':
    raise SystemExit(main())
