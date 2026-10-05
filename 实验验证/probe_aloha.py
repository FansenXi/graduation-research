"""Public ALOHA environment probe; no learned policy or regression result."""
from pathlib import Path
from time import perf_counter
from datetime import datetime, timezone
import importlib.metadata
import json
import platform
import shutil
import tempfile

import gymnasium as gym
import gym_aloha  # noqa: F401 - environment registration
import gym_aloha.env as aloha_env_module
import mujoco
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "results"
OUT.mkdir(exist_ok=True)

# MuJoCo's native XML loader in this Windows configuration rejects Unicode paths.
# Copy packaged assets to a dedicated ASCII-path cache; preserve source files.
ASSET_CACHE = Path(tempfile.gettempdir()) / "codex_embodied_policy_probe" / "gym_aloha_assets_0_1_4"
str(ASSET_CACHE).encode("ascii")
ASSET_CACHE.parent.mkdir(parents=True, exist_ok=True)
shutil.copytree(aloha_env_module.ASSETS_DIR, ASSET_CACHE, dirs_exist_ok=True)
aloha_env_module.ASSETS_DIR = ASSET_CACHE


def rollout(env, actions):
    states = []
    rewards = []
    started = perf_counter()
    for action in actions:
        _, reward, terminated, truncated, _ = env.step(action)
        states.append(env.unwrapped._env.physics.get_state().copy())
        rewards.append(float(reward))
        if terminated or truncated:
            break
    return np.stack(states), rewards, perf_counter() - started


def probe(env_id, tag, count=60):
    env = gym.make(env_id, obs_type="pixels_agent_pos", render_mode="rgb_array")
    try:
        started = perf_counter()
        observation, _ = env.reset(seed=1701)
        reset_seconds = perf_counter() - started
        image = observation["pixels"]["top"]
        Image.fromarray(image).save(OUT / (tag + ".png"))
        physics = env.unwrapped._env.physics
        initial = physics.get_state().copy()
        # Small identical control sequence is a compatibility probe, not a policy.
        actions = np.zeros((count, *env.action_space.shape), dtype=np.float32)
        actions[:, 0] = 0.03 * np.sin(np.linspace(0, 2 * np.pi, count))
        first, _, seconds_a = rollout(env, actions)
        env.reset(seed=1701)
        reset_error = float(np.max(np.abs(physics.get_state() - initial)))
        second, _, seconds_b = rollout(env, actions)
        paired_error = float(np.max(np.abs(first - second))) if first.shape == second.shape else None

        # Restore simulator integration state, then repeat a short branch.
        env.reset(seed=1701)
        rollout(env, actions[:10])
        spec = mujoco.mjtState.mjSTATE_INTEGRATION
        snapshot = np.empty(mujoco.mj_stateSize(physics.model.ptr, spec), dtype=np.float64)
        mujoco.mj_getState(physics.model.ptr, physics.data.ptr, snapshot, spec)
        branch_a, _, _ = rollout(env, actions[10:30])
        mujoco.mj_setState(physics.model.ptr, physics.data.ptr, snapshot, spec)
        mujoco.mj_forward(physics.model.ptr, physics.data.ptr)
        branch_b, _, _ = rollout(env, actions[10:30])
        branch_error = float(np.max(np.abs(branch_a - branch_b))) if branch_a.shape == branch_b.shape else None
        return {
            "env_id": env_id, "seed": 1701, "control": "fixed small sinusoid, no learned policy",
            "image_shape": list(image.shape), "action_shape": list(env.action_space.shape),
            "reset_seconds": reset_seconds,
            "steps_per_pass": int(len(first)), "seconds_pass_a": seconds_a, "seconds_pass_b": seconds_b,
            "steps_per_second": (len(first) + len(second)) / (seconds_a + seconds_b),
            "same_seed_initial_state_max_abs_error": reset_error,
            "same_seed_trajectory_max_abs_error": paired_error,
            "restored_integration_state_branch_max_abs_error": branch_error,
            "render_file": tag + ".png", "status": "completed",
            "scope": "No policy inference, training, capability success measurement, or regression prediction. "
                     "Branch restores physical integration state only; full policy/wrapper histories need separate capture."
        }
    finally:
        # This pinned gym-aloha close is a no-op; explicitly release rendering contexts.
        env.unwrapped._env.physics.free()
        env.close()


if __name__ == "__main__":
    report = {
        "recorded_at_utc": datetime.now(timezone.utc).isoformat(),
        "platform": platform.platform(),
        "asset_cache": str(ASSET_CACHE),
        "versions": {name: importlib.metadata.version(name)
                     for name in ["gym-aloha", "gymnasium", "mujoco", "dm-control", "numpy"]},
        "experiments": [],
    }
    for env_id, tag in [("gym_aloha/AlohaTransferCube-v0", "transfer_cube"),
                        ("gym_aloha/AlohaInsertion-v0", "insertion")]:
        try:
            result = probe(env_id, tag)
        except Exception as exc:
            result = {"env_id": env_id, "status": "failed", "error": repr(exc)}
        report["experiments"].append(result)
        (OUT / "aloha_probe.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
        print(json.dumps(result, ensure_ascii=True), flush=True)
