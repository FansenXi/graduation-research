import copy
from hashlib import sha256
import json
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse
from uuid import uuid4
from xml.sax.saxutils import escape

import test_b100 as fixture


catalog = fixture.module("heldout_catalog")
PROTOCOL_PATH = fixture.BASE / "configs/heldout_source_protocol_v1.json"
PROTOCOL = catalog.validate_protocol(PROTOCOL_PATH.read_bytes())


def identities(prefix, count=12):
    return [f"{prefix}{index:06x}-0000-0000-0000-{index:012x}" for index in range(count)]


def page(prefix, ids, next_token=None, *, listing_prefix=None, delimiter="/", extra=""):
    listed = "".join(f"<CommonPrefixes><Prefix>{escape(PROTOCOL['listing_root'] + identity)}/</Prefix></CommonPrefixes>"
                     for identity in ids)
    next_tag = f"<NextContinuationToken>{escape(next_token)}</NextContinuationToken>" if next_token else ""
    root_prefix = PROTOCOL["listing_root"] + prefix if listing_prefix is None else listing_prefix
    return (f'<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
            f'<Prefix>{escape(root_prefix)}</Prefix><Delimiter>{escape(delimiter)}</Delimiter>'
            f'<IsTruncated>{str(next_token is not None).lower()}</IsTruncated>{next_tag}{listed}{extra}'
            f'</ListBucketResult>').encode("utf-8")


def fetch_two_pages(url):
    query = parse_qs(urlparse(url).query)
    prefix = query["prefix"][0][-2:]
    token = query.get("continuation-token", [None])[0]
    available = identities(prefix)
    if token is None:
        return page(prefix, available[:5], "continue-" + prefix)
    if token == "continue-" + prefix:
        return page(prefix, available[5:])
    raise OSError("unexpected continuation")


class HeldoutCatalogTests(unittest.TestCase):
    def test_full_directory_replays_and_ranks_all_prefixes(self):
        result = catalog.build_catalog(PROTOCOL, fetch_two_pages)
        self.assertEqual(result["status"], "unverified_source_candidates")
        self.assertEqual(result["candidate_source_count"], 64)
        self.assertEqual(result["verified_scenario_count"], 0)
        self.assertFalse(result["behavior_inspected"])
        self.assertEqual(catalog.validate_catalog(PROTOCOL, result), result["candidate_sources"])
        for prefix in catalog.PREFIXES:
            chosen = [item for item in result["candidate_sources"] if item["uuid_prefix"] == prefix]
            ranked = sorted(identities(prefix), key=lambda item: (sha256(("b100.av2.holdout.v1|" + item).encode("ascii")).hexdigest(), item))
            self.assertEqual([item["source_id"] for item in chosen], ranked[:8])
            self.assertEqual(len(result["listing_pages"][prefix]), 2)

    def test_wrong_root_delimiter_uuid_and_malformed_prefix_are_rejected(self):
        valid = identities("20")
        variants = (
            page("20", valid, listing_prefix=PROTOCOL["listing_root"] + "201"),
            page("20", valid, delimiter="-"),
            page("20", valid + identities("30")[:1]),
            page("20", valid + ["20not-a-uuid"]),
            page("20", valid + [valid[0]]),
            page("20", valid, extra="<CommonPrefixes/>"),
            page("20", valid, extra="<Contents><Key>unexpected</Key></Contents>"),
            page("20", valid).replace(b"<IsTruncated>false</IsTruncated>", b"<IsTruncated>true</IsTruncated>"),
        )
        for index, raw in enumerate(variants):
            with self.subTest(index=index), self.assertRaises(ValueError):
                catalog.parse_page(raw, PROTOCOL, "20")

    def test_incomplete_listing_retains_partial_pages_and_no_candidates(self):
        def broken(url):
            query = parse_qs(urlparse(url).query)
            prefix = query["prefix"][0][-2:]
            if prefix == "20" and "continuation-token" in query:
                raise OSError("connection failed")
            return fetch_two_pages(url)
        result = catalog.build_catalog(PROTOCOL, broken)
        self.assertEqual(result["status"], "catalog_incomplete")
        self.assertEqual(result["candidate_sources"], [])
        self.assertEqual(len(result["listing_pages"]["20"]), 1)
        self.assertEqual(result["failures"][0]["prefix"], "20")
        self.assertIn("continuation-token", result["failures"][0]["failed_request_url"])
        self.assertIsNone(result["failures"][0]["failed_response_sha256"])
        with self.assertRaises(ValueError):
            catalog.validate_catalog(PROTOCOL, result)

    def test_duplicate_pages_and_repeated_tokens_fail_closed(self):
        for mode in ("duplicate", "repeated_token"):
            def bad(url):
                query = parse_qs(urlparse(url).query)
                prefix = query["prefix"][0][-2:]
                token = query.get("continuation-token", [None])[0]
                if prefix != "20":
                    return fetch_two_pages(url)
                if token is None:
                    return page(prefix, identities(prefix)[:5], "repeat")
                if mode == "duplicate":
                    return page(prefix, identities(prefix)[4:])
                return page(prefix, identities(prefix)[5:9], "repeat")
            with self.subTest(mode=mode):
                result = catalog.build_catalog(PROTOCOL, bad)
                self.assertEqual(result["status"], "catalog_incomplete")
                self.assertEqual(result["candidate_source_count"], 0)
                self.assertEqual(result["failures"][0]["prefix"], "20")

    def test_short_listing_and_failed_response_hash_are_preserved(self):
        def short(url):
            prefix = parse_qs(urlparse(url).query)["prefix"][0][-2:]
            return page(prefix, identities(prefix, 7 if prefix == "20" else 12))
        result = catalog.build_catalog(PROTOCOL, short)
        self.assertEqual(result["status"], "catalog_incomplete")
        self.assertEqual(result["failures"][0]["prefix"], "selection")
        def malformed(url):
            prefix = parse_qs(urlparse(url).query)["prefix"][0][-2:]
            return page(prefix, identities(prefix), delimiter="-") if prefix == "20" else fetch_two_pages(url)
        result = catalog.build_catalog(PROTOCOL, malformed)
        bad_response = page("20", identities("20"), delimiter="-")
        self.assertEqual(result["failures"][0]["failed_response_sha256"], sha256(bad_response).hexdigest())

    def test_replay_rejects_tampering_and_protocol_hash_changes(self):
        result = catalog.build_catalog(PROTOCOL, fetch_two_pages)
        variants = []
        changed = copy.deepcopy(result); changed["listing_pages"]["20"][0]["request_url"] += "x"; variants.append(changed)
        changed = copy.deepcopy(result); changed["listing_pages"]["20"][0]["response_xml_utf8"] += " "; variants.append(changed)
        changed = copy.deepcopy(result); changed["listing_pages"]["20"][0]["ids"].pop(); variants.append(changed)
        changed = copy.deepcopy(result); changed["candidate_sources"][0]["source_id"] = identities("20")[-1]; variants.append(changed)
        changed = copy.deepcopy(result); changed["behavior_inspected"] = True; variants.append(changed)
        for index, changed in enumerate(variants):
            with self.subTest(index=index), self.assertRaises(ValueError):
                catalog.validate_catalog(PROTOCOL, changed)
        with self.assertRaises(ValueError):
            catalog.validate_protocol(PROTOCOL_PATH.read_bytes() + b" ")

    def test_cli_rejects_existing_or_outside_output_before_network(self):
        outside = fixture.BASE.parent / ("_b100_outside_" + uuid4().hex) / "catalog.json"
        self.assertFalse(outside.exists())
        with patch("sys.argv", ["heldout_catalog", "--protocol", str(PROTOCOL_PATH), "--out", str(outside)]), \
                patch.object(catalog, "fetch_https", side_effect=AssertionError("unexpected network")):
            with self.assertRaises(ValueError):
                catalog.main()
        self.assertFalse(outside.exists())
        existing = fixture.BASE / "configs/heldout_source_protocol_v1.json"
        with patch("sys.argv", ["heldout_catalog", "--protocol", str(PROTOCOL_PATH), "--out", str(existing)]), \
                patch.object(catalog, "fetch_https", side_effect=AssertionError("unexpected network")):
            with self.assertRaises(ValueError):
                catalog.main()


if __name__ == "__main__":
    unittest.main()
