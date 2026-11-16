"""Reclassify frozen sources from the same hash-checked static and city metadata."""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import sys

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
import geo_holdout_audit as geo
import heldout_catalog as catalog
import heldout_freeze as freeze

PREVIOUS_SHA256 = "7a86a19df2b5f4f23a3aa8cebaac2092dd85e528af68bdc76168224be390a008"
PREVIOUS_PRODUCER = "eab0b030b4d3277394273a68bf0d08d50e6e1dbe8e7f0b9d66d5bc441b5e7a2d"


def reclassify(previous, protocol_path, catalog_path, repo, cache):
    raw = previous.read_bytes()
    old = json.loads(raw)
    if (sha256(raw).hexdigest() != PREVIOUS_SHA256 or old.get("producer_sha256") != PREVIOUS_PRODUCER
            or old.get("behavior_inspected") is not False or old.get("candidate_catalog_sha256") != freeze.CATALOG_SHA256):
        raise ValueError("previous_metadata_freeze_mismatch")
    protocol = catalog.validate_protocol(protocol_path.read_bytes())
    catalog_raw = catalog_path.read_bytes()
    if sha256(catalog_raw).hexdigest() != freeze.CATALOG_SHA256:
        raise ValueError("candidate_catalog_mismatch")
    candidates = catalog.validate_catalog(protocol, json.loads(catalog_raw))
    manifest_path = (repo / protocol["development_manifest"]).resolve()
    if not manifest_path.is_relative_to(repo) or freeze.digest(manifest_path) != freeze.DEVELOPMENT_SHA256:
        raise ValueError("development_manifest_mismatch")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    expected_dev = {row["source_id"]: row for row in old["development_file_status"]}
    if len(expected_dev) != 576 or set(expected_dev) != {row["scenario_id"] for row in manifest["scenarios"]}:
        raise ValueError("development_coverage_mismatch")
    development, metadata = [], {}
    for row in manifest["scenarios"]:
        identity = row["scenario_id"]
        paths = [(cache / row["files"][kind]["relative_path"]).resolve() for kind in ("map", "tracks")]
        if any(not path.is_relative_to(cache) for path in paths):
            raise ValueError("development_cache_path_escape")
        item = freeze.inspect_files(identity, *paths, row["files"]["map"]["sha256"], row["files"]["tracks"]["sha256"])
        expected = expected_dev[identity]
        if (any(item["files"][kind].get("sha256") != expected["files"][kind].get("sha256")
                or item["files"][kind]["status"] != "sha256_verified" for kind in ("map", "tracks"))
                or item["city"] != expected["city"] or item["geometry"]["bbox"] != expected["bbox"]):
            raise ValueError("development_metadata_mismatch")
        item["files"] = expected["files"]
        development.append(identity)
        metadata[identity] = item
    source_cache = (BASE / old["cache_path"]).resolve()
    if not source_cache.is_relative_to((BASE / "runs").resolve()):
        raise ValueError("candidate_cache_path_escape")
    previous_candidates = {row["source_id"]: row for row in old["geography"]["candidate_sources"]}
    if set(previous_candidates) != {row["source_id"] for row in candidates}:
        raise ValueError("candidate_coverage_mismatch")
    for row in candidates:
        identity = row["source_id"]
        expected = previous_candidates[identity]
        paths = [(source_cache / identity / f"log_map_archive_{identity}.json").resolve(),
                 (source_cache / identity / f"scenario_{identity}.parquet").resolve()]
        if any(not path.is_relative_to(source_cache) for path in paths):
            raise ValueError("candidate_cache_path_escape")
        item = freeze.inspect_files(identity, *paths, expected["files"]["map"]["sha256"], expected["files"]["tracks"]["sha256"])
        if (any(item["files"][kind].get("sha256") != expected["files"][kind]["sha256"]
                or item["files"][kind]["status"] != "sha256_verified" for kind in ("map", "tracks"))
                or item["city"] != expected["city"] or item["geometry"]["bbox"] != expected["bbox"]):
            raise ValueError("candidate_metadata_mismatch")
        item["files"] = expected["files"]
        metadata[identity] = item
    history = geo.scan_history(repo, {row["source_id"] for row in candidates}, protocol["history_roots"])
    history["status"] = "completed_limited_scope"
    if history != old["history_scope"]:
        raise ValueError("history_scope_changed")
    groups = freeze.group_metadata(protocol, candidates, development, metadata)
    for row in groups["candidate_sources"]:
        hits = [hit for hit in history["hits"] if row["source_id"] in hit["candidate_sources"]]
        row["history_matches"] = hits
        row["source_history_status"] = "reference_found_in_approved_scope" if hits else "no_match_in_approved_scope_other_history_unknown"
    old["geography"] = groups
    old["previous_metadata_freeze_sha256"] = PREVIOUS_SHA256
    old["producer_sha256"] = freeze.digest(BASE / "heldout_freeze.py")
    old["reclassified_at_utc"] = datetime.now(timezone.utc).isoformat()
    old["reclassification_reason"] = "compare centerline and both boundaries of shared lane IDs"
    return old


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", type=Path, required=True)
    parser.add_argument("--protocol", type=Path, required=True)
    parser.add_argument("--catalog", type=Path, required=True)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    out = args.out.resolve()
    if not out.is_relative_to(BASE) or out.exists():
        raise ValueError("output must be a new path within B100")
    result = reclassify(args.previous, args.protocol, args.catalog, args.repo.resolve(), args.cache.resolve())
    with out.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")
    print(json.dumps({"status": result["status"], "conflicts": len(result["geography"]["shared_geometry_conflicts"]),
                      "candidates": len(result["geography"]["candidate_sources"]), "behavior_inspected": False}))


if __name__ == "__main__":
    main()
