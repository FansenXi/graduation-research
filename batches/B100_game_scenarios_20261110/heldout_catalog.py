"""List public AV2 source IDs and make a behavior-blind candidate catalog."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import re
from urllib.parse import urlencode
from urllib.request import urlopen
from xml.etree import ElementTree


BATCH = Path(__file__).resolve().parent
PROTOCOL_SHA256 = "0a3ed3977f5168198af3afff614f754276ce581a3fbfd5670bff7491e4598649"
UUID = re.compile(r"^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$")
PREFIXES = ("20", "30", "60", "70", "a0", "b0", "e0", "f0")


class IncompleteListing(Exception):
    def __init__(self, pages, cause, failed_request=None, failed_response_sha256=None):
        super().__init__(str(cause))
        self.pages = pages
        self.cause = cause
        self.failed_request = failed_request
        self.failed_response_sha256 = failed_response_sha256


def validate_protocol(raw):
    if sha256(raw).hexdigest() != PROTOCOL_SHA256:
        raise ValueError("source protocol differs from its pre-registered bytes")
    protocol = json.loads(raw)
    if (protocol.get("schema_version") != "b100.heldout_source_protocol.v1"
            or protocol.get("origin") != "https://argoverse.s3.us-east-1.amazonaws.com/"
            or protocol.get("listing_root") != "datasets/av2/motion-forecasting/val/"
            or tuple(protocol.get("uuid_prefixes", ())) != PREFIXES or protocol.get("per_prefix") != 8):
        raise ValueError("source protocol is not the approved AV2 listing")
    return protocol


def parse_page(raw, protocol, prefix):
    if not isinstance(raw, bytes):
        raise ValueError("directory response must be bytes")
    root = ElementTree.fromstring(raw)
    if root.tag.rsplit("}", 1)[-1] != "ListBucketResult" or root.findall("./{*}Contents"):
        raise ValueError("unexpected directory response")
    if (root.findtext("./{*}Prefix") != protocol["listing_root"] + prefix
            or root.findtext("./{*}Delimiter") != "/"):
        raise ValueError("directory response prefix or delimiter differs from request")
    truncated = root.findtext("./{*}IsTruncated")
    if truncated not in ("true", "false"):
        raise ValueError("missing directory pagination status")
    token = root.findtext("./{*}NextContinuationToken")
    if truncated == "true" and not token:
        raise ValueError("truncated listing lacks a continuation token")
    if truncated == "false" and token:
        raise ValueError("completed listing unexpectedly has a continuation token")
    listing_root = protocol["listing_root"]
    ids = []
    entries = root.findall("./{*}CommonPrefixes")
    if any(len(entry.findall("./{*}Prefix")) != 1 for entry in entries):
        raise ValueError("directory response contains a malformed prefix")
    for item in root.findall("./{*}CommonPrefixes/{*}Prefix"):
        path = item.text or ""
        if not path.startswith(listing_root) or not path.endswith("/"):
            raise ValueError("directory item is outside the approved root")
        identity = path[len(listing_root):-1]
        if not UUID.fullmatch(identity) or not identity.startswith(prefix):
            raise ValueError("directory item is not an approved source UUID")
        ids.append(identity)
    if len(ids) != len(set(ids)):
        raise ValueError("duplicate source UUID in directory page")
    return {"ids": ids, "truncated": truncated == "true", "next_token": token}


def collect_prefix(protocol, prefix, fetch):
    token, seen_tokens, seen_ids, pages = None, set(), set(), []
    for _ in range(1000):
        params = {"list-type": 2, "delimiter": "/", "max-keys": 1000,
                  "prefix": protocol["listing_root"] + prefix}
        if token is not None:
            params["continuation-token"] = token
        url = protocol["origin"] + "?" + urlencode(params)
        raw = None
        try:
            raw = fetch(url)
            parsed = parse_page(raw, protocol, prefix)
            if seen_ids.intersection(parsed["ids"]):
                raise ValueError("duplicate source UUID across directory pages")
            seen_ids.update(parsed["ids"])
            pages.append({"request_url": url, "response_sha256": sha256(raw).hexdigest(),
                          "response_xml_utf8": raw.decode("utf-8"), "ids": parsed["ids"],
                          "truncated": parsed["truncated"], "next_token": parsed["next_token"]})
        except (OSError, ValueError, UnicodeError, ElementTree.ParseError) as exc:
            raise IncompleteListing(pages, exc, url, sha256(raw).hexdigest() if isinstance(raw, bytes) else None) from exc
        if not parsed["truncated"]:
            return pages
        token = parsed["next_token"]
        if token in seen_tokens:
            raise IncompleteListing(pages, ValueError("directory pagination token repeated"))
        seen_tokens.add(token)
    raise IncompleteListing(pages, ValueError("directory pagination exceeded the safety bound"))


def select_ids(protocol, pages):
    if set(pages) != set(PREFIXES):
        raise ValueError("candidate selection requires all approved prefixes")
    selected, all_ids = [], set()
    for prefix in PREFIXES:
        listing = pages[prefix]
        if not listing or any(page["truncated"] != (index < len(listing) - 1) for index, page in enumerate(listing)):
            raise ValueError("candidate selection requires complete pages")
        identities = [identity for page in listing for identity in page["ids"]]
        if len(identities) != len(set(identities)) or any(not UUID.fullmatch(x) or not x.startswith(prefix) for x in identities):
            raise ValueError("candidate listing contains invalid or repeated IDs")
        if all_ids.intersection(identities) or len(identities) < protocol["per_prefix"]:
            raise ValueError("candidate listing overlaps or is smaller than its quota")
        all_ids.update(identities)
        ranked = sorted((sha256(("b100.av2.holdout.v1|" + identity).encode("ascii")).hexdigest(), identity)
                        for identity in identities)
        selected.extend({"source_id": identity, "uuid_prefix": prefix, "selection_rank_sha256": rank,
                         "status": "unverified_source_candidate", "behavior_inspected": False,
                         "scenario_verified": False} for rank, identity in ranked[:protocol["per_prefix"]])
    return selected


def validate_catalog(protocol, catalog):
    if (catalog.get("schema_version") != "b100.heldout_catalog.v1"
            or catalog.get("status") != "unverified_source_candidates" or catalog.get("protocol_sha256") != PROTOCOL_SHA256
            or catalog.get("behavior_inspected") is not False or catalog.get("verified_scenario_count") != 0
            or catalog.get("formal_heldout_source_count") != 0 or catalog.get("failures") != []):
        raise ValueError("candidate catalog is incomplete or has an unexpected status")
    pages = catalog.get("listing_pages")
    if not isinstance(pages, dict) or set(pages) != set(PREFIXES):
        raise ValueError("candidate catalog does not contain all listings")
    for prefix in PREFIXES:
        token, seen_tokens = None, set()
        for page in pages[prefix]:
            params = {"list-type": 2, "delimiter": "/", "max-keys": 1000, "prefix": protocol["listing_root"] + prefix}
            if token is not None:
                params["continuation-token"] = token
            expected_url = protocol["origin"] + "?" + urlencode(params)
            raw = page["response_xml_utf8"].encode("utf-8")
            parsed = parse_page(raw, protocol, prefix)
            if (page.get("request_url") != expected_url or page.get("response_sha256") != sha256(raw).hexdigest()
                    or any(page.get(key) != parsed[key] for key in ("ids", "truncated", "next_token"))):
                raise ValueError("candidate directory page does not match its snapshot")
            token = parsed["next_token"] if parsed["truncated"] else None
            if token is not None:
                if token in seen_tokens:
                    raise ValueError("candidate directory pagination token repeated")
                seen_tokens.add(token)
    chosen = select_ids(protocol, pages)
    if catalog.get("candidate_sources") != chosen or catalog.get("candidate_source_count") != len(chosen):
        raise ValueError("candidate catalog does not match the frozen ranking")
    return chosen


def fetch_https(url):
    error = None
    for _ in range(2):
        try:
            with urlopen(url, timeout=12) as response:
                if response.status != 200:
                    raise OSError(f"directory HTTP status {response.status}")
                return response.read()
        except OSError as exc:
            error = exc
    raise OSError(f"directory request failed after two attempts: {type(error).__name__}")


def build_catalog(protocol, fetch):
    pages, failures = {}, []
    with ThreadPoolExecutor(max_workers=4) as pool:
        futures = {prefix: pool.submit(collect_prefix, protocol, prefix, fetch) for prefix in PREFIXES}
        for prefix in PREFIXES:
            try:
                pages[prefix] = futures[prefix].result()
            except IncompleteListing as exc:
                pages[prefix] = exc.pages
                failures.append({"prefix": prefix, "reason": type(exc.cause).__name__, "detail": str(exc.cause)[:240],
                                 "failed_request_url": exc.failed_request, "failed_response_sha256": exc.failed_response_sha256})
    candidates = []
    if not failures:
        try:
            candidates = select_ids(protocol, pages)
        except ValueError as exc:
            failures.append({"prefix": "selection", "reason": type(exc).__name__, "detail": str(exc)[:240]})
    catalog = {"schema_version": "b100.heldout_catalog.v1", "status": "catalog_incomplete" if failures else "unverified_source_candidates",
            "dataset": protocol["dataset"], "split": protocol["split"], "license": protocol["license"],
            "official_dataset_page": "https://www.argoverse.org/av2.html",
            "official_terms": "https://github.com/argoverse/av2-api/blob/main/NOTICE",
            "protocol_sha256": PROTOCOL_SHA256, "retrieved_at_utc": datetime.now(timezone.utc).isoformat(),
            "listing_pages": pages, "candidate_sources": candidates, "candidate_source_count": len(candidates),
            "verified_scenario_count": 0, "formal_heldout_source_count": 0,
            "behavior_inspected": False, "physical_jobs": 0, "failures": failures}
    if not failures:
        validate_catalog(protocol, catalog)
    return catalog


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--protocol", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    out = args.out.resolve()
    if not out.is_relative_to(BATCH) or out.exists():
        raise ValueError("output must be a new path within B100")
    protocol = validate_protocol(args.protocol.read_bytes())
    result = build_catalog(protocol, fetch_https)
    result["producer_sha256"] = sha256(Path(__file__).read_bytes()).hexdigest()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps({"status": result["status"], "candidate_sources": len(result["candidate_sources"]),
                      "verified_scenarios": 0, "failed_prefixes": len(result["failures"])}))
    if result["failures"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
