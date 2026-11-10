"""Build anonymous decision inputs from vision-only clips and tracking output."""
import argparse
from hashlib import sha256
import json
from pathlib import Path


def digest(path):
    return sha256(Path(path).read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--tracks', type=Path, required=True)
    parser.add_argument('--structure', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    manifest = json.loads(args.manifest.read_bytes())
    tracking = json.loads(args.tracks.read_bytes())
    structure = json.loads(args.structure.read_bytes())
    assert manifest['schema'] == 'pedestrian_rgb_clips.v1'
    assert tracking['input_manifest_sha256'] == digest(args.manifest)
    assert tracking['detector'] == 'fasterrcnn' and not tracking['training_performed']
    assert structure['schema'] == 'anonymous_episode_structure.v1'
    index = [(f'seq_{i:03d}', end) for i, group in enumerate(structure['groups']) for end in group['ends']]
    assert len(index) == len(manifest['clips']) == len(tracking['predictions'])
    visual_root = args.manifest.parent.resolve()
    clips = []
    for (sequence_id, end), clip, prediction in zip(index, manifest['clips'], tracking['predictions']):
        assert clip['clip_id'] == prediction['clip_id'] and clip['frames'][-1]['source_frame'] == end
        frames = []
        for frame in clip['frames']:
            path = (visual_root / frame['path']).resolve()
            assert path.is_relative_to(visual_root) and digest(path) == frame['sha256']
            frames.append({**frame, 'path': str(path)})
        tracks = []
        for track in prediction['all_tracks']:
            samples = []
            for sample in track['samples']:
                assert 0 <= sample['frame_index'] < len(frames)
                assert abs(sample['offset_seconds'] - frames[sample['frame_index']]['offset_seconds']) < 1e-6
                samples.append({key: sample[key] for key in ('frame_index', 'offset_seconds', 'box', 'label', 'score')})
            tracks.append({'track_id': track['track_id'], 'samples': samples})
        clips.append({'clip_id': clip['clip_id'], 'sequence_id': sequence_id,
                      'decision_time_s': end / structure['fps'], 'frames': frames,
                      'camera': clip['camera'], 'tracks': tracks})
    args.out.mkdir(parents=True, exist_ok=False)
    result = {'schema': 'pedestrian_visual_decision_inputs.v1', 'clips': clips,
              'input_permission': 'role RGB, image-derived tracks, timing, own goals and memory',
              'source_manifest_sha256': digest(args.manifest), 'tracking_sha256': digest(args.tracks),
              'structure_sha256': digest(args.structure), 'training_performed': False}
    (args.out / 'manifest.json').write_text(json.dumps(result, indent=2, allow_nan=False)+'\n', encoding='utf-8')
    summary = {'status': 'passed', 'clips': len(clips), 'sequences': len(structure['groups']),
               'manifest_sha256': digest(args.out/'manifest.json'), 'training_performed': False}
    (args.out/'result.json').write_text(json.dumps(summary, indent=2)+'\n', encoding='utf-8')
    print(json.dumps(summary))


if __name__ == '__main__':
    main()
