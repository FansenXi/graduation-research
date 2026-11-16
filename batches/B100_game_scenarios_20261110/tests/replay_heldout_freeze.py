"""Recompute a frozen source/geography manifest from permitted metadata only."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import sys


BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
import geo_holdout_audit as geo
import heldout_catalog as catalog
import heldout_freeze as freeze


def replay(path, protocol_path, catalog_path, repo, cache):
    raw = path.read_bytes()
    result = json.loads(raw)
    protocol = catalog.validate_protocol(protocol_path.read_bytes())
    catalog_raw = catalog_path.read_bytes()
    if sha256(catalog_raw).hexdigest() != freeze.CATALOG_SHA256:
        raise ValueError("candidate_catalog_hash_mismatch")
    candidates = catalog.validate_catalog(protocol, json.loads(catalog_raw))
    if (result.get("status") != "pre_behavior_metadata_frozen" or result.get("behavior_inspected") is not False
            or result.get("verified_scenario_count") != 0 or result.get("formal_heldout_source_count") != 0
            or result.get("producer_sha256") != freeze.digest(BASE / "heldout_freeze.py")
            or result.get("candidate_catalog_sha256") != freeze.CATALOG_SHA256
            or result.get("protocol_sha256") != catalog.PROTOCOL_SHA256
            or result.get("development_manifest_sha256") != freeze.DEVELOPMENT_SHA256
            or result.get("candidate_count") != len(candidates)):
        raise ValueError("freeze_status_or_producer_mismatch")
    manifest_path = (repo / protocol["development_manifest"]).resolve()
    if not manifest_path.is_relative_to(repo) or freeze.digest(manifest_path) != freeze.DEVELOPMENT_SHA256:
        raise ValueError("development_manifest_mismatch")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    expected_dev = {row["source_id"]: row for row in result["development_file_status"]}
    if len(expected_dev) != 576 or set(expected_dev) != {row["scenario_id"] for row in manifest["scenarios"]}:
        raise ValueError("development_coverage_mismatch")
    metadata, development = {}, []
    for row in manifest["scenarios"]:
        identity = row["scenario_id"]
        paths = [(cache / row["files"][kind]["relative_path"]).resolve() for kind in ("map", "tracks")]
        if any(not item.is_relative_to(cache) for item in paths):
            raise ValueError("development_cache_path_escape")
        item = freeze.inspect_files(identity, *paths, row["files"]["map"]["sha256"], row["files"]["tracks"]["sha256"])
        expected = expected_dev[identity]
        if (any(item["files"][kind].get("sha256") != expected["files"][kind].get("sha256")
                or item["files"][kind]["status"] != "sha256_verified" for kind in ("map", "tracks"))
                or item["city"] != expected["city"] or item["geometry"]["bbox"] != expected["bbox"]):
            raise ValueError("development_metadata_mismatch")
        item["files"] = expected["files"]
        metadata[identity] = item
        development.append(identity)
    source_cache = (BASE / result["cache_path"]).resolve()
    if not source_cache.is_relative_to((BASE / "runs").resolve()):
        raise ValueError("candidate_cache_path_escape")
    expected_candidates = {row["source_id"]: row for row in result["geography"]["candidate_sources"]}
    if len(expected_candidates) != len(candidates) or set(expected_candidates) != {row["source_id"] for row in candidates}:
        raise ValueError("candidate_coverage_mismatch")
    for row in candidates:
        identity = row["source_id"]
        expected = expected_candidates[identity]
        paths = [(source_cache / identity / f"log_map_archive_{identity}.json").resolve(),
                 (source_cache / identity / f"scenario_{identity}.parquet").resolve()]
        if any(not item.is_relative_to(source_cache) for item in paths):
            raise ValueError("candidate_cache_path_escape")
        item = freeze.inspect_files(identity, *paths, expected["files"]["map"]["sha256"], expected["files"]["tracks"]["sha256"])
        if (any(item["files"][kind].get("sha256") != expected["files"][kind]["sha256"]
                or item["files"][kind]["status"] != "sha256_verified" for kind in ("map", "tracks"))
                or item["city"] != expected["city"] or item["geometry"]["bbox"] != expected["bbox"]):
            raise ValueError("candidate_metadata_mismatch")
        item["files"] = expected["files"]
        metadata[identity] = item
    recomputed = freeze.group_metadata(protocol, candidates, development, metadata)
    expected_geo = json.loads(json.dumps(result["geography"]))
    for row in expected_geo["candidate_sources"]:
        row.pop("history_matches")
        row.pop("source_history_status")
    if recomputed != expected_geo:
        raise ValueError("geographic_replay_mismatch")
    history = geo.scan_history(repo, {row["source_id"] for row in candidates}, protocol["history_roots"])
    history["status"] = "completed_limited_scope"
    if history != result["history_scope"]:
        raise ValueError("history_scope_replay_mismatch")
    for row in result["geography"]["candidate_sources"]:
        hits = [hit for hit in history["hits"] if row["source_id"] in hit["candidate_sources"]]
        status = "reference_found_in_approved_scope" if hits else "no_match_in_approved_scope_other_history_unknown"
        if row["history_matches"] != hits or row["source_history_status"] != status:
            raise ValueError("candidate_history_annotation_mismatch")
    return {"schema_version": "b100.heldout_metadata_replay.v1", "freeze_sha256": sha256(raw).hexdigest(),
            "producer_sha256": result["producer_sha256"], "candidate_catalog_sha256": freeze.CATALOG_SHA256,
            "development_sources_rechecked": len(development), "candidate_sources_rechecked": len(candidates),
            "geography_recomputed_identical": True, "limited_history_recomputed_identical": True,
            "geographic_status": dict(Counter(row["geographic_status"] for row in recomputed["candidate_sources"])),
            "parquet_projection": ["city"], "behavior_inspected": False, "verified_scenario_count": 0,
            "formal_heldout_source_count": 0, "physical_jobs": 0, "gpu_jobs": 0, "training_jobs": 0}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--freeze", type=Path, required=True)
    parser.add_argument("--protocol", type=Path, required=True)
    parser.add_argument("--catalog", type=Path, required=True)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    out = args.out.resolve()
    if not out.is_relative_to(BASE) or out.exists():
        raise ValueError("output must be a new path within B100")
    result = replay(args.freeze, args.protocol, args.catalog, args.repo.resolve(), args.cache.resolve())
    with out.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(result, stream, indent=2)
        stream.write("\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
