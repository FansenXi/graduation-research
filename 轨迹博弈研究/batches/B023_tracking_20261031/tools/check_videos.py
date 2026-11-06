"""Decode every recorded calibration video and verify its raw-file hash and physical cadence."""
import argparse
import hashlib
import json
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--audit', type=Path, required=True); parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True); args = parser.parse_args()
    import cv2
    audit = json.loads(args.audit.read_text()); assert audit['status'] == 'passed' and audit['run_id'] == args.run.name
    manifest = {e['path']: e for e in json.loads(args.manifest.read_text())}; records = []
    for proof in audit['episodes']:
        relative = proof['episode_id'] + '/rgb.mp4'; path = args.run / relative
        digest = hashlib.sha256(path.read_bytes()).hexdigest(); assert digest == manifest[relative]['sha256']
        video = cv2.VideoCapture(str(path)); assert video.isOpened(); count = 0
        fps = video.get(cv2.CAP_PROP_FPS); assert abs(fps - 5.) < 1e-5
        while True:
            ok, frame = video.read()
            if not ok: break
            assert frame.shape == (320, 640, 3); count += 1
        video.release(); assert count == 60
        records.append({'episode_id': proof['episode_id'], 'video_sha256': digest, 'decoded_frames': count, 'fps': fps, 'dimensions': [640, 320]})
    value = {'status': 'passed', 'opencv': cv2.__version__, 'videos': records, 'total_decoded_frames': sum(r['decoded_frames'] for r in records)}
    with args.out.open('x') as file: file.write(json.dumps(value, indent=2) + '\n')
    print(json.dumps({'status': 'passed', 'videos': len(records), 'decoded_frames': value['total_decoded_frames']}))


if __name__ == '__main__': main()
