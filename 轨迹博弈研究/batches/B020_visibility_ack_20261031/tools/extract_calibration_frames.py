"""Extract the same audited physical instant from clear and occluded RGB videos."""
from pathlib import Path
import argparse
import hashlib
import json


def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--audit', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    import cv2
    audit = json.loads(args.audit.read_text())
    assert audit['checks']['status'] == 'passed' and audit['visibility_acceptance_passed']
    assert audit['run_id'] == args.run.name
    manifest = json.loads((args.run.parents[1] / 'exports' / (args.run.name + '.manifest.json')).read_text())
    expected = {item['path']: item for item in manifest}
    args.out.mkdir(parents=True, exist_ok=True)
    frames = []
    for case in ['clear', 'blink']:
        proof = next(c for c in audit['cases'] if c['case'] == case)
        folder = args.run / proof['episode_id']; video = folder / 'rgb.mp4'
        assert sha(video) == expected[video.relative_to(args.run).as_posix()]['sha256']
        assert sha(folder / 'steps.jsonl') == proof['steps_sha256']
        rows = [json.loads(line) for line in (folder / 'steps.jsonl').read_text().splitlines()]
        row = rows[48]; assert abs(row['time_s'] - 2.4) < 1e-8
        capture = cv2.VideoCapture(str(video))
        assert capture.isOpened() and abs(capture.get(cv2.CAP_PROP_FPS) - 5.) < 1e-6
        assert round(capture.get(cv2.CAP_PROP_FRAME_COUNT)) == 60
        capture.set(cv2.CAP_PROP_POS_FRAMES, 12); ok, pixels = capture.read(); capture.release()
        assert ok and pixels.shape == (512, 1024, 3)
        output = args.out / (case + '_2_4s.png'); assert cv2.imwrite(str(output), pixels)
        frames.append({'case': case, 'episode_id': proof['episode_id'], 'physical_step': 48,
                       'world_frame': row['frame'], 'simulation_time_s': row['time_s'], 'video_frame_index': 12,
                       'visible_pixels': row['pixel_measurement']['pixel_count'],
                       'observation_visible': row['observation']['visible'], 'age_s': row['observation']['age_s'],
                       'video_sha256': sha(video), 'output_file': output.name, 'output_sha256': sha(output),
                       'ego_position_m': row['actors']['ego']['position_m'],
                       'pedestrian_position_m': row['actors']['crosser']['position_m']})
    assert frames[0]['ego_position_m'] == frames[1]['ego_position_m']
    assert frames[0]['pedestrian_position_m'] == frames[1]['pedestrian_position_m']
    receipt = {'status': 'passed', 'frames': frames, 'audit_sha256': sha(args.audit),
               'extractor_sha256': sha(Path(__file__)), 'image_source': 'Decoded recorded RGB video; pixel gating comes from lossless instance PNGs.'}
    (args.out / 'frame_receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(json.dumps({'status': 'passed', 'extracted_frames': len(frames)}))


if __name__ == '__main__': main()
