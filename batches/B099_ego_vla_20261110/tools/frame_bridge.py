"""Synthetic, immutable frame conversion; this module does not attach to CARLA."""
import hashlib


def make_rgb_frame(sensor_id, capture_frame, native_frame, available_frame, width, height, calibration_sha256, bgr):
    if not isinstance(sensor_id, str) or not sensor_id:
        raise ValueError('sensor id required')
    if (type(capture_frame) is not int or type(native_frame) is not int or type(available_frame) is not int
            or not 0 <= capture_frame <= available_frame or native_frame < 0):
        raise ValueError('invalid frame timing')
    if type(width) is not int or type(height) is not int or width <= 0 or height <= 0:
        raise ValueError('invalid frame dimensions')
    if (not isinstance(calibration_sha256, str) or len(calibration_sha256) != 64
            or any(c not in '0123456789abcdef' for c in calibration_sha256)):
        raise ValueError('invalid calibration hash')
    if not isinstance(bgr, bytes) or len(bgr) != width*height*3:
        raise ValueError('BGR must be immutable packed bytes')
    rgb = bytearray(len(bgr))
    rgb[0::3], rgb[1::3], rgb[2::3] = bgr[2::3], bgr[1::3], bgr[0::3]
    rgb = bytes(rgb)
    return {'sensor_id': sensor_id, 'capture_frame': capture_frame, 'native_frame': native_frame,
            'available_frame': available_frame, 'capture_time_ns': capture_frame*50000000,
            'width': width, 'height': height, 'calibration_sha256': calibration_sha256,
            'source_bgr_sha256': hashlib.sha256(bgr).hexdigest(), 'rgb8': rgb,
            'sha256': hashlib.sha256(rgb).hexdigest()}
