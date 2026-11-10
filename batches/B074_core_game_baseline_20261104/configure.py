"""Build the frozen B074 variants from the earlier scenario templates."""

from hashlib import sha256
import json
from pathlib import Path

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write(path, value):
    path.write_text(json.dumps(value, indent=2)+'\n', encoding='utf-8', newline='\n')


def main():
    base = ROOT/'batches/B070_follow_candidates_20261104/configs'
    short = ROOT/'batches/B065_n08_heldout_prediction_20261103/configs/scenes/merge_approach65_short_gap.json'
    cross = ROOT/'batches/B073_crossing_variation_20261104/configs'
    protocol = read(base/'protocol.json')
    crossing = read(cross/'protocol.json')
    protocol.pop('triad')
    protocol.update(protocol_id='b074_core_game_baseline', scenarios=[],
                    methods={'cv': 'cv', 'shared': 'open_loop', 'conditioned': 'conditioned'},
                    screen_actions={'hold': 4.5, 'slow': 2.25})
    protocol['target_speeds_mps']['vehicle_merge'] = read(short.parents[1]/'protocol.json')['target_speeds_mps']['vehicle_merge']

    def register(name, source, template, variation, **settings):
        path = BATCH/'configs/scenes'/f'{name}.json'
        write(path, template)
        protocol['scenarios'].append(dict(name=name, family=template['scene']['family'],
            template_sha256=sha256(path.read_bytes()).hexdigest(), source=source.relative_to(ROOT).as_posix(),
            source_sha256=sha256(source.read_bytes()).hexdigest(), variation=variation, **settings))

    triad = base/'scenes/triad_crossing.json'
    for name, role, delta in [('triad_reference', None, 0), ('triad_late_walk', 'crosser', 15),
                               ('triad_early_merge', 'merger', -15)]:
        template = read(triad)
        variation = {}
        if role is not None:
            actor = next(a for a in template['scene']['actors'] if a['actor_id'] == role)
            settings = actor['behavior']['mobil'] if role == 'merger' else actor['behavior']
            settings['decision_start_frame'] += delta
            variation = {'actor': role, 'decision_start_frame_delta': delta}
        register(name, triad, template, variation, planning_start_frame=40, recovery_frame=280,
                 merger_id='merger', crosser_id='crosser')

    for name, delta in [('merge_short_gap', 0), ('merge_shifted_gap', .55)]:
        template = read(short)
        actor = next(a for a in template['scene']['actors'] if a['role'] == 'npc')
        actor['initial_state']['position_sl_m'][0] += delta
        register(name, short, template, {'actor': actor['actor_id'], 'initial_s_delta_m': delta},
                 planning_start_frame=130, recovery_frame=250, merger_id=actor['actor_id'], crosser_id=None)

    for scene in crossing['scenes']:
        name = scene['kind']
        source = cross/'scenes'/f'{name}.json'
        template = read(source)
        ego, npc = template['scene']['actors']
        npc['behavior']['crossing_variation'] = dict(crossing['variation'],
            style_weights={style: float(style == 'hesitant') for style in crossing['styles']})
        begin, end = crossing['branch_frame'], crossing['recovery_frame']
        ego['ego_segments'] = [
            dict(from_frame=0, until_frame=begin, target_speed_mps=crossing['approach_speed_mps']),
            dict(from_frame=begin, until_frame=end, target_speed_mps=4.5),
            dict(from_frame=end, until_frame=template['scene']['timeout_frames']+template['scene']['tail_frames'],
                 target_speed_mps=4.5)]
        register(name, source, template, {'style': 'hesitant'}, screen=True,
                 planning_start_frame=begin, recovery_frame=end)

    write(BATCH/'configs/protocol.json', protocol)
    launch = read(cross/'server169.json')
    launch['remote_root'] = launch['remote_root'].rsplit('/',1)[0]+'/'+BATCH.name
    launch['source_files'] = ['client.py','configs/protocol.json','configs/server169.json'] + [
        f'configs/scenes/{scene["name"]}.json' for scene in protocol['scenarios']]
    launch['model_usage'] = 'Matched rolling forecasts and fixed-speed crossing probes, no model inference'
    write(BATCH/'configs/server169.json', launch)


if __name__ == '__main__':
    main()
