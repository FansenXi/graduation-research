"""Submit controls together and retain server acknowledgments without advancing physics."""
import math
import time


def _number(value, lower, upper):
    return type(value) in [int, float] and math.isfinite(value) and lower <= value <= upper


def apply_controls(client, carla, actors, commands):
    if not isinstance(actors, dict) or not actors or not isinstance(commands, dict) or set(actors) != set(commands):
        raise ValueError('Every controlled actor needs exactly one command')
    identifiers = [a.id for a in actors.values()]
    if any(type(v) is not int or v < 1 for v in identifiers) or len(set(identifiers)) != len(identifiers):
        raise ValueError('Controlled actor IDs must be unique positive integers')
    batch = []
    requests = []
    for role, actor in actors.items():
        command = commands[role]
        if not isinstance(role, str) or not role or not isinstance(command, dict):
            raise ValueError('Named actor and structured control required')
        if set(command) == {'steer', 'throttle', 'brake'}:
            if not _number(command['steer'], -1., 1.) or any(not _number(command[k], 0., 1.) for k in ['throttle', 'brake']):
                raise ValueError('Vehicle control outside valid limits')
            control = carla.VehicleControl(**command)
            batch.append(carla.command.ApplyVehicleControl(actor.id, control))
            kind = 'vehicle'
        elif set(command) == {'speed', 'direction'}:
            direction = command['direction']
            if not _number(command['speed'], 0., 6.) or not isinstance(direction, (list, tuple)) or len(direction) != 3:
                raise ValueError('Invalid walker speed or direction')
            if any(not _number(v, -1., 1.) for v in direction) or not math.isclose(sum(v * v for v in direction), 1., abs_tol=1e-5):
                raise ValueError('Walker direction must be a unit vector')
            control = carla.WalkerControl(speed=command['speed'], direction=carla.Vector3D(x=direction[0], y=direction[1], z=direction[2]))
            batch.append(carla.command.ApplyWalkerControl(actor.id, control))
            kind = 'walker'
        else:
            raise ValueError('Unsupported control fields')
        requests.append({'role': role, 'actor_id': actor.id, 'kind': kind})
    started = time.monotonic()
    responses = []
    errors = []
    try:
        actual = client.apply_batch_sync(batch, False)
        if len(actual) != len(requests):
            errors.append('Response count differs from submitted controls')
        for index, response in enumerate(actual):
            requested = requests[index] if index < len(requests) else None
            item = {'role': requested['role'] if requested else None,
                    'requested_actor_id': requested['actor_id'] if requested else None,
                    'actor_id': response.actor_id, 'error': response.error}
            responses.append(item)
            if response.error or requested is None or response.actor_id != requested['actor_id']:
                errors.append(item)
    except Exception as error:
        errors.append({'RPC_error': repr(error)})
    return {'status': 'failed' if errors else 'passed', 'requested_world_tick': False,
            'requests': requests, 'responses': responses, 'errors': errors,
            'wall_duration_s': time.monotonic() - started}
