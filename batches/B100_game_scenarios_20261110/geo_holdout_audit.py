"""Audit open-road source reuse and conservative same-city map overlap."""
import argparse
from collections import defaultdict
from hashlib import sha256
from itertools import combinations
import json
import math
from pathlib import Path
import subprocess

PUBLIC_HISTORY_DIRS = (
    "batches/B083_av2_crossings_20261105",
    "batches/B085_av2_custom_crossings_20261105",
    "batches/B087_cyclist_response_capture_20261105",
    "batches/B088_targeted_game_production_20261105",
)
EXCLUDED_HISTORY_SEGMENTS = frozenset({
    "raw", "raw_data", "model_inputs", "runs", "data", "dataset", "datasets", "private", "internal",
    "training_data", "archives", "work", "b100_game_scenarios_20261110",
})
ALLOWED_HISTORY_SUBDIRS = frozenset({"configs", "records", "results"})
ALLOWED_HISTORY_SUFFIXES = frozenset({".json", ".md", ".py"})


def digest(path):
    h = sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def load_json(root, relative):
    path = (root / relative).resolve()
    if not path.is_relative_to(root.resolve()):
        raise ValueError("input outside declared root")
    return json.loads(path.read_text(encoding="utf-8"))


def map_geometry_equal(first, second, kind, tolerance):
    def coords(item):
        if kind == "lane_segments":
            return [(p["x"], p["y"]) for p in item["centerline"]]
        return sorted((p["x"], p["y"]) for side in ("edge1", "edge2") for p in item[side])
    try:
        a, b = coords(first), coords(second)
        if len(a) != len(b) or not a:
            return False
        if kind == "lane_segments":
            return any(all(math.dist(x, y) <= tolerance for x, y in zip(a, seq)) for seq in (b, list(reversed(b))))
        return all(math.dist(x, y) <= tolerance for x, y in zip(a, b))
    except (KeyError, TypeError, ValueError):
        return False


def compare_sites(first, second, thresholds, tolerance):
    if first["city"] != second["city"]:
        return {"comparable": False, "reason": "different_city"}
    points_a = first.get("points", [first["conflict_xy_m"]])
    points_b = second.get("points", [second["conflict_xy_m"]])
    distance = min(math.dist(a, b) for a in points_a for b in points_b)
    result = {"comparable": True, "distance_m": round(distance, 4),
              "within_m": {str(int(t)): distance <= t for t in thresholds}}
    if first.get("map") is None or second.get("map") is None:
        result.update(map_verified=False, shared_lanes=None, shared_crossings=None, inconsistent_shared_ids=None)
        return result
    shared, inconsistent = {}, []
    for kind in ("lane_segments", "pedestrian_crossings"):
        a, b = first["map"][kind], second["map"][kind]
        ids = sorted(set(a) & set(b))
        shared[kind] = ids
        inconsistent.extend({"kind": kind, "id": identity} for identity in ids if not map_geometry_equal(a[identity], b[identity], kind, tolerance))
    result.update(map_verified=True, shared_lanes=shared["lane_segments"], shared_crossings=shared["pedestrian_crossings"],
                  inconsistent_shared_ids=inconsistent)
    return result


def enumerate_history_files(history_root, directories):
    """Enumerate only explicitly approved public-derived metadata paths, without reading their contents."""
    history_root = Path(history_root).resolve()
    if len(directories) != len(PUBLIC_HISTORY_DIRS) or set(directories) != set(PUBLIC_HISTORY_DIRS):
        raise ValueError("history scan must use exactly the approved public-derived batches")
    for directory in PUBLIC_HISTORY_DIRS:
        path = history_root / directory
        if not path.is_dir() or not path.resolve().is_relative_to(history_root):
            raise ValueError("approved history directory is missing or outside the history root")
    command = ["rg", "--files", "--hidden", "-uuu"]
    for suffix in sorted(ALLOWED_HISTORY_SUFFIXES):
        command.extend(["--iglob", "*" + suffix])
    # Ripgrep's last matching override wins: exclusions must follow every inclusion.
    for segment in sorted(EXCLUDED_HISTORY_SEGMENTS):
        command.extend(["--iglob", f"!**/{segment}/**"])
    command.extend(PUBLIC_HISTORY_DIRS)
    process = subprocess.run(command, cwd=history_root, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if process.returncode not in (0, 1):
        raise RuntimeError("history path enumeration failed; no reuse conclusion can be made")
    files = []
    approved = {Path(p).as_posix() for p in PUBLIC_HISTORY_DIRS}
    for line in process.stdout.decode("utf-8").splitlines():
        rel = Path(line)
        if rel.is_absolute() or len(rel.parts) < 3 or ".." in rel.parts:
            raise ValueError("history enumeration returned an invalid path")
        if Path(*rel.parts[:2]).as_posix() not in approved:
            raise ValueError("history enumeration escaped the approved batches")
        tail = rel.parts[2:]
        if any(part.casefold() in EXCLUDED_HISTORY_SEGMENTS for part in tail[:-1]):
            raise ValueError("history enumeration returned an excluded directory")
        if rel.suffix.casefold() not in ALLOWED_HISTORY_SUFFIXES:
            raise ValueError("history enumeration returned an excluded file type")
        if len(tail) > 1 and tail[0].casefold() not in ALLOWED_HISTORY_SUBDIRS:
            continue
        current = history_root
        for part in rel.parts:
            current = current / part
            if current.is_symlink() or getattr(current, "is_junction", lambda: False)():
                raise ValueError("history enumeration returned a link")
        if not current.resolve().is_relative_to(history_root) or not current.is_file():
            raise ValueError("history enumeration returned a file outside the approved root")
        files.append(rel.as_posix())
    return sorted(set(files))


def scan_history(history_root, candidate_ids, directories):
    """Search only individually validated public-derived metadata files."""
    history_root = Path(history_root).resolve()
    if not candidate_ids:
        raise ValueError("at least one candidate source is required")
    files = enumerate_history_files(history_root, directories)
    matches = set()
    for start in range(0, len(files), 40):
        command = ["rg", "-l", "-F"]
        for identity in sorted(candidate_ids):
            command.extend(["-e", identity])
        command.extend(files[start:start + 40])
        process = subprocess.run(command, cwd=history_root, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if process.returncode not in (0, 1):
            raise RuntimeError("historical source search failed; no reuse conclusion can be made")
        matches.update(Path(line).as_posix() for line in process.stdout.decode("utf-8").splitlines())
    if not matches.issubset(files):
        raise ValueError("history search returned a path outside the enumerated whitelist")
    hits = []
    for line in sorted(matches):
        rel = Path(line)
        path = (history_root / rel).resolve()
        if not path.is_relative_to(history_root.resolve()) or not path.is_file():
            raise ValueError("history search returned an invalid path")
        text = path.read_text(encoding="utf-8", errors="replace")
        ids = [identity for identity in sorted(candidate_ids) if identity in text]
        name = rel.as_posix()
        if "B083_av2_crossings_20261105/records/av2_val_" in name or name.endswith("B085_av2_custom_crossings_20261105/results/road_approaches.json"):
            kind = "acquired_or_screened_catalog"
        elif "B085_av2_custom_crossings_20261105/results/point_v" in name or "B085_av2_custom_crossings_20261105/runs/point_v" in name:
            kind = "point_model_development"
        else:
            kind = "unclassified_reference"
        hits.append({"path": name, "sha256": digest(path), "candidate_sources": ids, "usage": kind})
    return {"scope": "approved B083/B085/B087/B088 public-derived metadata only; other histories unknown",
            "directories": list(PUBLIC_HISTORY_DIRS), "enumerated_eligible_files": len(files),
            "excluded_directory_segments_case_insensitive": sorted(EXCLUDED_HISTORY_SEGMENTS),
            "included_suffixes": sorted(ALLOWED_HISTORY_SUFFIXES), "matched_files": len(hits), "hits": hits}


def audit_geography(repo, cache, history_root, config):
    repo, cache, history_root = (Path(p).resolve() for p in (repo, cache, history_root))
    candidates_doc = load_json(repo, config["candidate_manifest"])
    catalog = load_json(repo, config["road_catalog"])
    manifest = load_json(repo, config["download_manifest"])
    candidate_views = defaultdict(list)
    for role, value in sorted(candidates_doc["roles"].items()):
        for row in value["candidates"]:
            matches = [r for r in catalog["roads"] if r["scenario_id"] == row["source_group"] and r["source_frame"] == row["source_frame"]
                       and r["crosswalk_id"] == row["crosswalk_id"] and r["source_lane_id"] == row["lane_id"]]
            if len(matches) != 1 or matches[0]["city"] != row["city"]:
                raise ValueError("candidate cannot be uniquely matched to its source road")
            candidate_views[row["source_group"]].append({"role": role, "source_frame": row["source_frame"],
                                                        "conflict_xy_m": matches[0]["conflict_xy_m"],
                                                        "crosswalk_id": row["crosswalk_id"], "lane_id": row["lane_id"],
                                                        "distance_m": row["distance_m"], "speed_mps": row["speed_mps"]})
    source_uses = defaultdict(list)
    def add(source, kind, path):
        source_uses[source["scenario_id"]].append({"kind": kind, "path": path, "city": source["city"],
                                                   "conflict_xy_m": source["conflict_xy_m"]})
    b083 = load_json(repo, config["b083_selected"])
    for row in b083["candidates"]:
        add(row, "b083_selected", config["b083_selected"])
    for relative in config["b085_point_results"]:
        for case in load_json(repo, relative)["cases"]:
            add(case["source"], "b085_point_development", relative)
    for relative in config["physical_configs"]:
        for case in load_json(repo, relative)["cases"]:
            sources = [arm["source_manifest"]["road_source"] for arm in case["arms"].values()]
            if len({x["scenario_id"] for x in sources}) != 1:
                raise ValueError("physical arms do not share a source")
            add(sources[0], "physical_case", relative)
    for item in load_json(repo, config["b088_physical_manifest"])["attempts"]:
        add(item["source"], "b088_physical", config["b088_physical_manifest"])
    history = scan_history(history_root, set(candidate_views), config["history_scan_directories"])
    for hit in history["hits"]:
        if hit["usage"] == "unclassified_reference":
            for identity in hit["candidate_sources"]:
                source_uses[identity].append({"kind": "unclassified_reference", "path": hit["path"]})
    records = {row["scenario_id"]: row for row in manifest["scenarios"]}
    all_ids = sorted(set(candidate_views) | set(source_uses))
    nodes, map_status = {}, {}
    for identity in all_ids:
        if identity not in records:
            raise ValueError("source absent from frozen AV2 download manifest")
        item = records[identity]["files"]["map"]
        path = (cache / item["relative_path"]).resolve()
        if not path.is_relative_to(cache) or not path.is_file():
            map_status[identity] = {"verified": False, "reason": "missing_map"}
            data = None
        elif digest(path) != item["sha256"]:
            map_status[identity] = {"verified": False, "reason": "map_hash_mismatch"}
            data = None
        else:
            data = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(data.get("lane_segments"), dict) or not isinstance(data.get("pedestrian_crossings"), dict):
                raise ValueError("invalid AV2 map structure")
            map_status[identity] = {"verified": True, "map_sha256": item["sha256"]}
        views = candidate_views.get(identity, [])
        if views:
            road = next(r for r in catalog["roads"] if r["scenario_id"] == identity and r["source_frame"] == views[0]["source_frame"]
                        and r["crosswalk_id"] == views[0]["crosswalk_id"])
            city, point = road["city"], road["conflict_xy_m"]
            for view in views:
                if data is not None and (str(view["crosswalk_id"]) not in data["pedestrian_crossings"] or str(view["lane_id"]) not in data["lane_segments"]):
                    raise ValueError("candidate crossing or lane is absent from its source map")
        else:
            located = next((entry for entry in source_uses[identity] if "city" in entry), None)
            if located is None:
                raise ValueError("unclassified source reference has no location")
            city, point = located["city"], located["conflict_xy_m"]
        used_points = [entry["conflict_xy_m"] for entry in source_uses.get(identity, []) if "conflict_xy_m" in entry]
        used_cities = {entry["city"] for entry in source_uses.get(identity, []) if "city" in entry}
        if used_cities and used_cities != {city}:
            raise ValueError("source is associated with different cities")
        points = [point, *[view["conflict_xy_m"] for view in views], *used_points]
        points = [list(x) for x in sorted({tuple(x) for x in points})]
        nodes[identity] = {"city": city, "conflict_xy_m": point, "points": points, "map": data}
    parent = {identity: identity for identity in all_ids}
    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    def union(a, b):
        x, y = find(a), find(b)
        if x != y:
            parent[max(x, y)] = min(x, y)
    comparisons = []
    for a, b in combinations(all_ids, 2):
        if a not in candidate_views and b not in candidate_views:
            continue
        row = compare_sites(nodes[a], nodes[b], config["distance_thresholds_m"], config["map_geometry_tolerance_m"])
        row.update(source_a=a, source_b=b, a_is_candidate=a in candidate_views, b_is_candidate=b in candidate_views,
                   a_used=a in source_uses, b_used=b in source_uses)
        if row["comparable"]:
            row["linked_for_screening"] = bool(min(math.dist(x, y) for x in nodes[a]["points"] for y in nodes[b]["points"]) <= config["grouping_radius_m"]
                                               or row["shared_lanes"] or row["shared_crossings"])
            if row["linked_for_screening"]:
                union(a, b)
        else:
            row["linked_for_screening"] = False
        comparisons.append(row)
    components = defaultdict(list)
    for identity in all_ids:
        components[find(identity)].append(identity)
    per_candidate = []
    for identity in sorted(candidate_views):
        relevant = [p for p in comparisons if identity in (p["source_a"], p["source_b"]) and p["comparable"]]
        used_pairs = [p for p in relevant if (p["source_b"] if p["source_a"] == identity else p["source_a"]) in source_uses]
        component = sorted(components[find(identity)])
        per_candidate.append({"source_group": identity, "city": nodes[identity]["city"], "views": candidate_views[identity],
                              "map": map_status[identity], "prior_uses": source_uses.get(identity, []),
                              "nearest_used_distance_m": 0.0 if identity in source_uses else min((p["distance_m"] for p in used_pairs), default=None),
                              "linked_used_sources": sorted(({identity} if identity in source_uses else set()) | {(p["source_b"] if p["source_a"] == identity else p["source_a"]) for p in used_pairs if p["linked_for_screening"]}),
                              "screening_component": component,
                              "component_has_prior_use": any(x in source_uses for x in component),
                              "current_split": "development_screened", "final_holdout_eligible": False})
    input_paths = [config["candidate_manifest"], config["road_catalog"], config["download_manifest"], config["b083_selected"],
                   *config["b085_point_results"], *config["physical_configs"], config["b088_physical_manifest"]]
    return {"schema_version": "b100.geo_audit_result.v2", "candidate_source_count": len(candidate_views),
            "prior_used_source_count": len(source_uses), "map_files_verified": sum(x["verified"] for x in map_status.values()),
            "map_files_expected": len(map_status), "grouping_radius_m": config["grouping_radius_m"],
            "candidate_sources_with_prior_use": [x["source_group"] for x in per_candidate if x["prior_uses"]],
            "candidate_sources_in_components_with_prior_use": [x["source_group"] for x in per_candidate if x["component_has_prior_use"]],
            "physical_samples": 0, "final_holdout_sources_assigned": 0,
            "input_sha256": {path: digest(repo / path) for path in input_paths}, "history_scan": history,
            "prior_sources": [{"source_group": identity, "city": nodes[identity]["city"], "conflict_points_xy_m": nodes[identity]["points"],
                               "uses": source_uses[identity], "map": map_status[identity]} for identity in sorted(source_uses)],
            "candidates": per_candidate, "comparisons": comparisons,
            "limitations": ["same-city map coordinates are compared; different cities are never subtracted",
                            "shared object IDs and geometric proximity identify review groups, not definitive road equivalence",
                            "history scan is restricted to metadata in four public-derived batches; all other uses remain unknown",
                            "all candidates have been development-screened; final holdout requires new independent sources and CARLA roads"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--history-root", type=Path, required=True)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists():
        raise FileExistsError(f"refusing to overwrite {args.out}")
    raw = args.config.read_bytes()
    result = audit_geography(args.repo, args.cache, args.history_root, json.loads(raw))
    result["config_sha256"] = sha256(raw).hexdigest()
    result["producer_sha256"] = digest(Path(__file__))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps({"candidate_sources": result["candidate_source_count"], "prior_used": len(result["candidate_sources_with_prior_use"]),
                      "linked_to_used_components": len(result["candidate_sources_in_components_with_prior_use"]),
                      "maps_verified": f"{result['map_files_verified']}/{result['map_files_expected']}", "physical_samples": 0}))


if __name__ == "__main__":
    main()
