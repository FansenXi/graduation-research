"""Derive view-dependent body motion features from a COCO17 joint sequence."""
import argparse
from pathlib import Path

import numpy as np


def derive_features(xy, valid, timestamps):
    xy = np.asarray(xy, dtype=float)
    valid = np.asarray(valid)
    timestamps = np.asarray(timestamps, dtype=float)
    if xy.ndim != 3 or xy.shape[1:] != (17, 2) or valid.shape != xy.shape[:2]:
        raise ValueError("Expected xy[T,17,2] and valid[T,17]")
    if timestamps.shape != (len(xy),) or not np.isfinite(timestamps).all() or np.any(np.diff(timestamps) <= 0):
        raise ValueError("Timestamps must be finite and strictly increasing")
    if not np.isin(valid, (0, 1)).all():
        raise ValueError("Joint validity must be binary")
    valid = valid.astype(bool) & np.isfinite(xy).all(axis=-1)
    clean = np.where(valid[..., None], xy, 0.0)
    root = clean[:, [11, 12]].mean(axis=1)
    shoulder = clean[:, [5, 6]].mean(axis=1)
    torso = shoulder - root
    scale = np.linalg.norm(torso, axis=1)
    torso_valid = valid[:, [5, 6, 11, 12]].all(axis=1) & (scale > np.finfo(float).eps)
    mask = valid & torso_valid[:, None]
    normalized = np.zeros_like(clean)
    np.divide(clean - root[:, None, :], scale[:, None, None], out=normalized, where=mask[..., None])

    velocity = np.zeros_like(clean)
    velocity_mask = np.zeros_like(mask)
    if len(xy) > 1:
        velocity_mask[1:] = mask[1:] & mask[:-1]
        velocity[1:] = np.where(velocity_mask[1:, :, None], np.diff(normalized, axis=0) / np.diff(timestamps)[:, None, None], 0.0)

    angles = np.zeros((len(xy), 4), dtype=float)
    angle_mask = np.zeros((len(xy), 4), dtype=bool)
    for column, (a, b, c) in enumerate([(5, 7, 9), (6, 8, 10), (11, 13, 15), (12, 14, 16)]):
        u, v = clean[:, a] - clean[:, b], clean[:, c] - clean[:, b]
        denominator = np.linalg.norm(u, axis=1) * np.linalg.norm(v, axis=1)
        ok = valid[:, [a, b, c]].all(axis=1) & (denominator > np.finfo(float).eps)
        cosine = np.ones(len(xy))
        np.divide((u * v).sum(axis=1), denominator, out=cosine, where=ok)
        angles[ok, column] = np.arccos(np.clip(cosine[ok], -1.0, 1.0))
        angle_mask[:, column] = ok
    tilt = np.where(torso_valid, np.arctan2(torso[:, 0], -torso[:, 1]), 0.0)
    return {
        "timestamp_s": timestamps, "joint_xy_body": normalized,
        "joint_xy_body_mask": mask, "joint_velocity_per_s": velocity,
        "joint_velocity_mask": velocity_mask,
        "joint_angle_rad": angles, "joint_angle_mask": angle_mask,
        "joint_angle_names": np.asarray(["left_elbow", "right_elbow", "left_knee", "right_knee"]),
        "torso_tilt_rad": tilt, "torso_tilt_mask": torso_valid,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    with np.load(args.input, allow_pickle=False) as source:
        result = derive_features(source["keypoints_xy"], source["keypoint_valid_mask"], source["timestamp_s"])
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("xb") as handle:
        np.savez_compressed(handle, **result)


if __name__ == "__main__":
    main()
