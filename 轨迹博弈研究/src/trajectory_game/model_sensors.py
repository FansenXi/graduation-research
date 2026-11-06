"""Sensor blueprint attributes matching the pinned Bench2Drive wrapper."""


def sensor_attributes(spec, profile='bench2drive'):
    if profile not in ('bench2drive', 'carla_defaults'):
        raise ValueError('Unknown model sensor profile: '+str(profile))
    kind = spec['type']
    if kind == 'sensor.camera.rgb':
        return {'image_size_x': str(spec['width']), 'image_size_y': str(spec['height']),
                'fov': str(spec['fov'])}
    if kind not in ('sensor.other.gnss', 'sensor.other.imu'):
        raise ValueError('Unsupported physical model sensor: '+kind)
    if profile == 'carla_defaults':
        return {}
    if kind == 'sensor.other.gnss':
        return {**{'noise_'+axis+'_stddev': str(0.000005) for axis in ('alt', 'lat', 'lon')},
                **{'noise_'+axis+'_bias': str(0.0) for axis in ('alt', 'lat', 'lon')}}
    return {**{'noise_accel_stddev_'+axis: str(0.015 if axis == 'z' else 0.001)
               for axis in ('x', 'y', 'z')},
            **{'noise_gyro_stddev_'+axis: str(0.001) for axis in ('x', 'y', 'z')}}
