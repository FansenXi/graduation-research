"""Three registered B067 control paths over the frozen B037 response planner."""
import math

import planning

METHODS = ("native_after_prefix", "proposal_pi", "response_pi")


def decide(method, scene, config, proposal):
    """Build the same response scores; only the selected control policy differs."""
    if method not in METHODS:
        raise ValueError("Unknown B067 control path")
    valid = isinstance(proposal, (int, float)) and math.isfinite(proposal)
    if not valid:
        if method == "native_after_prefix":
            return {"status": "proposal_unavailable", "options": [], "shadow_selected": None,
                    "selected_candidate": None, "target_speed_mps": None}
        raise ValueError("Shared PI control requires a finite model proposal")
    best, options = planning.choose(scene, "response", config, float(proposal))
    model = [option for option in options if option["candidate"].name == "model_proposal"]
    if len(model) != 1:
        raise RuntimeError("Exactly one model speed candidate is required")
    selected = best if method == "response_pi" else model[0] if method == "proposal_pi" else None
    return {"status": "ok", "options": options, "shadow_selected": best["candidate"].name,
            "selected_candidate": selected["candidate"].name if selected else None,
            "target_speed_mps": selected["candidate"].target_speed_mps if selected else None}


def control(method, in_prefix, native, shared, brake_reason):
    """Select actual actuator command and record a route-exit override separately."""
    if method not in METHODS:
        raise ValueError("Unknown B067 control path")
    if in_prefix or method != "native_after_prefix":
        if shared is None:
            raise ValueError("Shared controller command missing")
        return dict(shared), "shared_pi_prefix" if in_prefix else "shared_pi", brake_reason
    if not isinstance(native, dict) or set(native) != {"steer", "throttle", "brake"}:
        raise ValueError("Native vehicle control missing")
    if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in native.values()):
        raise ValueError("Native vehicle control is not finite")
    if not (-1 <= native["steer"] <= 1 and 0 <= native["throttle"] <= 1 and 0 <= native["brake"] <= 1):
        raise ValueError("Native vehicle control is outside actuator limits")
    if brake_reason:
        return {"steer": 0.0, "throttle": 0.0, "brake": 1.0}, "route_boundary_override", brake_reason
    return dict(native), "native_official", None
