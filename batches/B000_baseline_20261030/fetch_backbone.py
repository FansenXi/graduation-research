"""Populate the standard Hugging Face cache for the published InternVL2 backbone."""
import argparse
import json
import os
import time
import traceback
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, required=True)
    args = parser.parse_args()
    os.environ['HF_ENDPOINT'] = 'https://hf-mirror.com'
    os.environ['HF_HUB_DISABLE_XET'] = '1'
    from huggingface_hub import HfApi, snapshot_download
    state = args.root / 'backbone_status.json'
    headers = {'User-Agent': 'Mozilla/5.0'}
    try:
        api = HfApi(endpoint=os.environ['HF_ENDPOINT'], headers=headers)
        info = api.model_info('OpenGVLab/InternVL2-1B')
        state.write_text(json.dumps({'stage': 'downloading', 'revision': info.sha,
            'repository': info.id, 'updated_unix': time.time()}, indent=2))
        local = snapshot_download('OpenGVLab/InternVL2-1B', revision=info.sha,
            cache_dir=str(args.root/'hf-cache'), headers=headers,
            allow_patterns=['*.json', '*.py', '*.safetensors', '*.model', '*.txt'],
            max_workers=2)
        # Keep the upstream identifier usable in offline mode.
        refs = args.root/'hf-cache/models--OpenGVLab--InternVL2-1B/refs'
        refs.mkdir(parents=True, exist_ok=True)
        (refs/'main').write_text(info.sha)
        state.write_text(json.dumps({'stage': 'downloaded', 'repository': info.id,
            'revision': info.sha, 'path': local, 'updated_unix': time.time()}, indent=2))
    except Exception:
        state.write_text(json.dumps({'stage': 'failed', 'error': traceback.format_exc(),
            'updated_unix': time.time()}, indent=2))
        raise


if __name__ == '__main__':
    main()
