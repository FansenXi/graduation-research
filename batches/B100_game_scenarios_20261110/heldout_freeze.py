"""Freeze AV2 source geography using static maps and the Parquet city column only."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from hashlib import sha256
import json
import math
from pathlib import Path
import re
from urllib.request import urlopen

import geo_holdout_audit as geo
import heldout_catalog as catalog


BATCH = Path(__file__).resolve().parent
CATALOG_SHA256 = "5864635a331b9295f285ab1bb5f51b861ae91ebcdce47e46b6ea855029ef33d8"
DEVELOPMENT_SHA256 = "a87c5876baf2180f59f6131d419d40e40147c72172f221e4c189fee44191022e"


def digest(path):
    h = sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def static_geometry(data):
    """Read only lane/crossing/drivable geometry and public object IDs."""
    if not isinstance(data, dict):
        raise ValueError("invalid_static_map")
    points = []
    objects = {"lane_segments": {}, "pedestrian_crossings": {}}
    kinds = (("lane_segments", ("centerline", "left_lane_boundary", "right_lane_boundary")),
             ("pedestrian_crossings", ("edge1", "edge2")), ("drivable_areas", ("area_boundary",)))
    for kind, fields in kinds:
        entries = data.get(kind)
        if not isinstance(entries, dict):
            raise ValueError("missing_map_geometry")
        for identity, value in entries.items():
            if not isinstance(identity, str) or not identity or not isinstance(value, dict):
                raise ValueError("invalid_map_object")
            if "id" in value and str(value["id"]) != identity:
                raise ValueError("invalid_map_object")
            item = {}
            for field in fields:
                coordinates = value.get(field)
                if not isinstance(coordinates, list) or not coordinates:
                    raise ValueError("missing_map_coordinates")
                row = []
                for point in coordinates:
                    if not isinstance(point, dict):
                        raise ValueError("invalid_map_coordinates")
                    x, y = point.get("x"), point.get("y")
                    if any(type(z) not in (int, float) or (type(z) is int and not -(1 << 63) <= z < (1 << 63))
                           or (type(z) is float and not math.isfinite(z)) for z in (x, y)):
                        raise ValueError("invalid_map_coordinates")
                    row.append({"x": x, "y": y})
                    points.append((x, y))
                item[field] = row
            if kind in objects:
                objects[kind][identity] = item
    if not points:
        raise ValueError("empty_map_geometry")
    xs, ys = zip(*points)
    return {"bbox": [min(xs), min(ys), max(xs), max(ys)], "objects": objects}


def city_column(path):
    import pyarrow.parquet as parquet
    # Projection is intentional: no participant or trajectory columns are read.
    values = parquet.read_table(path, columns=["city"]).column("city").to_pylist()
    cities = {value.strip().lower() for value in values if isinstance(value, str) and value.strip()}
    if len(cities) != 1 or len(cities) != len(set(values)):
        raise ValueError("city_not_unique_or_missing")
    return next(iter(cities))


def bbox_distance(first, second):
    dx = max(first[0] - second[2], second[0] - first[2], 0.0)
    dy = max(first[1] - second[3], second[1] - first[3], 0.0)
    return math.hypot(dx, dy)


def shared_geometry_equal(first, second, kind, tolerance):
    if kind != "lane_segments":
        return geo.map_geometry_equal(first, second, kind, tolerance)
    def matches(left, right, reverse=False):
        if not isinstance(left, list) or not isinstance(right, list) or not left or len(left) != len(right):
            return False
        if reverse:
            right = list(reversed(right))
        return all(math.dist((a["x"], a["y"]), (b["x"], b["y"])) <= tolerance for a, b in zip(left, right))
    try:
        direct = (matches(first["centerline"], second["centerline"])
                  and matches(first["left_lane_boundary"], second["left_lane_boundary"])
                  and matches(first["right_lane_boundary"], second["right_lane_boundary"]))
        reversed_lane = (matches(first["centerline"], second["centerline"], True)
                         and matches(first["left_lane_boundary"], second["right_lane_boundary"], True)
                         and matches(first["right_lane_boundary"], second["left_lane_boundary"], True))
        return direct or reversed_lane
    except (KeyError, TypeError, ValueError, OverflowError):
        return False


class Components:
    def __init__(self, identities):
        self.parents = {identity: identity for identity in identities}

    def find(self, identity):
        while self.parents[identity] != identity:
            self.parents[identity] = self.parents[self.parents[identity]]
            identity = self.parents[identity]
        return identity

    def join(self, first, second):
        left, right = self.find(first), self.find(second)
        if left != right:
            low, high = sorted((left, right))
            self.parents[high] = low


def group_metadata(protocol, candidates, development, metadata):
    """Build conservative same-city connected components without behavior inputs."""
    chosen = [row["source_id"] for row in candidates]
    development = list(development)
    if (len(chosen) != len(set(chosen)) or len(development) != len(set(development))
            or set(chosen).intersection(development)):
        raise ValueError("duplicate_source_id")
    ids = sorted(set(chosen) | set(development))
    if set(metadata) != set(ids):
        raise ValueError("metadata_coverage_mismatch")
    dev_set = set(development)
    radii = protocol["sensitivity_radii_m"]
    tolerance = protocol["shared_object_geometry_tolerance_m"]
    components = {radius: Components(ids) for radius in radii}
    edge_counts = Counter()
    conflicts, conflict_ids, bad_dev_cities = [], set(), set()
    nearest = {}
    by_city = defaultdict(list)
    for identity in ids:
        item = metadata[identity]
        if item.get("city") and item.get("geometry"):
            by_city[item["city"]].append(identity)
    for city, members in sorted(by_city.items()):
        for index, first in enumerate(members):
            for second in members[index + 1:]:
                a, b = metadata[first]["geometry"], metadata[second]["geometry"]
                distance = bbox_distance(a["bbox"], b["bbox"])
                for candidate, other in ((first, second), (second, first)):
                    if candidate in chosen and other in dev_set:
                        prev = nearest.get(candidate)
                        if prev is None or (distance, other) < (prev["distance_m"], prev["source_id"]):
                            nearest[candidate] = {"source_id": other, "distance_m": distance}
                shared_any, inconsistent = False, []
                for kind in ("lane_segments", "pedestrian_crossings"):
                    shared = sorted(set(a["objects"][kind]) & set(b["objects"][kind]))
                    shared_any = shared_any or bool(shared)
                    inconsistent.extend({"kind": kind, "id": identity} for identity in shared
                        if not shared_geometry_equal(a["objects"][kind][identity], b["objects"][kind][identity], kind, tolerance))
                if inconsistent:
                    conflicts.append({"city": city, "sources": [first, second], "objects": inconsistent})
                    conflict_ids.update((first, second))
                    if first in dev_set and second in dev_set:
                        bad_dev_cities.add(city)
                for radius in radii:
                    if distance <= radius or (shared_any and not inconsistent):
                        components[radius].join(first, second)
                        edge_counts[radius] += 1
    incomplete_all = any(not metadata[identity].get("city") for identity in development)
    incomplete_cities = {metadata[identity]["city"] for identity in development
                         if metadata[identity].get("city") and not metadata[identity].get("geometry")}
    incomplete_cities |= bad_dev_cities
    grouping = {}
    for radius in radii:
        groups = defaultdict(list)
        for identity in ids:
            groups[components[radius].find(identity)].append(identity)
        encoded, group_for = [], {}
        for members in sorted(groups.values()):
            group_id = "geo-" + sha256("\n".join(members).encode("ascii")).hexdigest()[:16]
            record = {"group_id": group_id, "members": members, "development_member_count": len(dev_set.intersection(members))}
            encoded.append(record)
            for identity in members:
                group_for[identity] = record
        grouping[radius] = {"groups": encoded, "source_groups": group_for, "edge_count": edge_counts[radius]}
    rows = []
    for identity in chosen:
        item = metadata[identity]
        city = item.get("city")
        reasons = []
        if not city: reasons.append("city_unknown")
        if not item.get("geometry"): reasons.append("static_map_unverified")
        if incomplete_all: reasons.append("development_city_unknown")
        if city in incomplete_cities: reasons.append("same_city_development_reference_incomplete")
        if identity in conflict_ids: reasons.append("shared_map_object_geometry_conflict")
        if city and not any(metadata[ref].get("city") == city for ref in development):
            reasons.append("no_same_city_development_reference")
        primary = grouping[protocol["grouping_radius_m"]]["source_groups"][identity]
        rows.append({"source_id": identity, "city": city, "bbox": item.get("geometry", {}).get("bbox") if item.get("geometry") else None,
                     "geographic_status": "unknown" if reasons else "development_neighbor" if primary["development_member_count"] else "separate_candidate_group",
                     "unknown_reasons": sorted(set(reasons)), "nearest_same_city_development": nearest.get(identity),
                     "groups_by_radius_m": {str(int(r)): grouping[r]["source_groups"][identity]["group_id"] for r in radii},
                     "files": item.get("files", {}), "formal_heldout_status": "unknown_prior_history_not_exhaustive"})
    return {"candidate_sources": rows,
            "groups_by_radius_m": {str(int(r)): {"groups": grouping[r]["groups"], "edge_count": grouping[r]["edge_count"]} for r in radii},
            "shared_geometry_conflicts": conflicts,
            "development_reference": {"source_count": len(development), "city_unknown": incomplete_all,
                                      "incomplete_cities": sorted(incomplete_cities),
                                      "city_counts": dict(sorted(Counter(metadata[x].get("city") or "unknown" for x in development).items()))}}


def inspect_files(identity, map_path, track_path, map_hash=None, track_hash=None):
    result = {"city": None, "geometry": None, "files": {}}
    for label, path, expected in (("map", map_path, map_hash), ("tracks", track_path, track_hash)):
        try:
            if not path.is_file():
                raise ValueError("missing_file")
            actual = digest(path)
            if expected is not None and actual != expected:
                raise ValueError("hash_mismatch")
            result["files"][label] = {"status": "sha256_verified" if expected else "downloaded", "sha256": actual, "bytes": path.stat().st_size}
            if label == "map":
                result["geometry"] = static_geometry(json.loads(path.read_text(encoding="utf-8")))
            else:
                result["city"] = city_column(path)
        except Exception as exc:
            known = {"missing_file", "hash_mismatch", "invalid_static_map", "missing_map_geometry", "invalid_map_object",
                     "missing_map_coordinates", "invalid_map_coordinates", "empty_map_geometry", "city_not_unique_or_missing"}
            reason = str(exc) if str(exc) in known else type(exc).__name__
            result["files"][label] = {"status": "unverified", "reason": reason}
    return result


def download_file(url, path):
    for attempt in range(2):
        try:
            with urlopen(url, timeout=15) as response:
                if response.status != 200 or response.geturl() != url:
                    raise OSError("unexpected_http_status")
                data = response.read(50 * 1024 * 1024 + 1)
            if len(data) > 50 * 1024 * 1024:
                raise OSError("file_size_limit")
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("xb") as stream:
                stream.write(data)
            return {"status": "downloaded", "sha256": sha256(data).hexdigest(), "bytes": len(data), "attempts": attempt + 1, "url": url}
        except OSError as exc:
            last_error = f"HTTP_{exc.code}" if type(getattr(exc, "code", None)) is int else type(exc).__name__
    return {"status": "unavailable", "reason": last_error, "attempts": 2, "url": url}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--protocol", type=Path, required=True)
    parser.add_argument("--catalog", type=Path, required=True)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    import pyarrow.parquet  # Ensure city projection is available before downloading.
    out, repo, cache = args.out.resolve(), args.repo.resolve(), args.cache.resolve()
    if not out.is_relative_to(BATCH) or out.exists() or not re.fullmatch(r"[A-Za-z0-9_-]+", out.stem):
        raise ValueError("output must be a new path within B100")
    output_cache = (BATCH / "runs" / out.stem).resolve()
    if not output_cache.is_relative_to(BATCH / "runs") or output_cache.exists():
        raise ValueError("download cache must be a new path within B100 runs")
    raw_protocol, raw_catalog = args.protocol.read_bytes(), args.catalog.read_bytes()
    protocol = catalog.validate_protocol(raw_protocol)
    if sha256(raw_catalog).hexdigest() != CATALOG_SHA256:
        raise ValueError("candidate catalog is not the committed frozen catalog")
    candidate_doc = json.loads(raw_catalog)
    candidates = catalog.validate_catalog(protocol, candidate_doc)
    manifest_path = (repo / protocol["development_manifest"]).resolve()
    if not manifest_path.is_relative_to(repo) or digest(manifest_path) != DEVELOPMENT_SHA256:
        raise ValueError("development manifest hash mismatch")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    source_rows = manifest["scenarios"]
    if len(source_rows) != 576 or len({row["scenario_id"] for row in source_rows}) != 576:
        raise ValueError("development manifest coverage mismatch")
    development, metadata = [], {}
    for row in source_rows:
        identity = row["scenario_id"]
        if not catalog.UUID.fullmatch(identity):
            raise ValueError("invalid_development_source")
        paths = [(cache / row["files"][kind]["relative_path"]).resolve() for kind in ("map", "tracks")]
        if any(not path.is_relative_to(cache) for path in paths):
            raise ValueError("development cache path escape")
        metadata[identity] = inspect_files(identity, paths[0], paths[1], row["files"]["map"]["sha256"], row["files"]["tracks"]["sha256"])
        for kind in ("map", "tracks"):
            metadata[identity]["files"][kind]["url"] = row["files"][kind]["url"]
        development.append(identity)
    if set(development).intersection(row["source_id"] for row in candidates):
        raise ValueError("candidate overlaps development source IDs")
    output_cache.mkdir(parents=True, exist_ok=False)
    jobs = {}
    for row in candidates:
        identity = row["source_id"]
        for kind, name in (("map", f"log_map_archive_{identity}.json"), ("tracks", f"scenario_{identity}.parquet")):
            path = output_cache / identity / name
            url = protocol["origin"] + protocol["listing_root"] + identity + "/" + name
            jobs[(identity, kind)] = (url, path)
    with ThreadPoolExecutor(max_workers=4) as pool:
        future = {key: pool.submit(download_file, url, path) for key, (url, path) in jobs.items()}
        downloaded = {key: future[key].result() for key in jobs}
    for row in candidates:
        identity = row["source_id"]
        item = inspect_files(identity, jobs[(identity, "map")][1], jobs[(identity, "tracks")][1],
                             downloaded[(identity, "map")].get("sha256"), downloaded[(identity, "tracks")].get("sha256"))
        for kind in ("map", "tracks"):
            item["files"][kind] = {**downloaded[(identity, kind)], "inspection": item["files"][kind]}
        metadata[identity] = item
    try:
        history = geo.scan_history(repo, {row["source_id"] for row in candidates}, protocol["history_roots"])
        history["status"] = "completed_limited_scope"
    except (OSError, ValueError, RuntimeError) as exc:
        history = {"status": "unavailable", "reason": type(exc).__name__, "hits": [],
                   "scope": "approved B083/B085/B087/B088 public-derived metadata only; other histories unknown"}
    groups = group_metadata(protocol, candidates, development, metadata)
    for row in groups["candidate_sources"]:
        row["history_matches"] = [hit for hit in history["hits"] if row["source_id"] in hit["candidate_sources"]]
        row["source_history_status"] = ("reference_found_in_approved_scope" if row["history_matches"]
                                        else "no_match_in_approved_scope_other_history_unknown" if history["status"] == "completed_limited_scope"
                                        else "history_scope_unavailable")
    result = {"schema_version": "b100.heldout_metadata_freeze.v1", "status": "pre_behavior_metadata_frozen",
              "dataset": protocol["dataset"], "split": protocol["split"], "license": protocol["license"],
              "protocol_sha256": catalog.PROTOCOL_SHA256, "candidate_catalog_sha256": CATALOG_SHA256,
              "development_manifest_sha256": DEVELOPMENT_SHA256, "producer_sha256": digest(Path(__file__)),
              "retrieved_at_utc": datetime.now(timezone.utc).isoformat(), "candidate_count": len(candidates),
              "behavior_inspected": False, "verified_scenario_count": 0, "formal_heldout_source_count": 0,
              "heldout_simulator_road": "unassigned", "heldout_participant_policy": "unassigned",
              "history_scope": history, "geography": groups,
              "development_file_status": [{"source_id": identity, "city": metadata[identity]["city"],
                                            "bbox": metadata[identity]["geometry"]["bbox"] if metadata[identity]["geometry"] else None,
                                            "files": metadata[identity]["files"]} for identity in development],
              "cache_path": output_cache.relative_to(BATCH).as_posix(), "physical_jobs": 0, "training_jobs": 0}
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")
    print(json.dumps({"status": result["status"], "candidates": len(candidates),
                      "geographic_status": dict(Counter(row["geographic_status"] for row in groups["candidate_sources"])),
                      "verified_scenarios": 0}))


if __name__ == "__main__":
    main()
