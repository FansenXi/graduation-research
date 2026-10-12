"""Document structure/integrity checks only; no model, simulation or training imports."""
from pathlib import Path
from datetime import datetime, timezone
from collections import Counter
import hashlib
import json
import os
import re
import tarfile
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parents[2]
DOCROOT = ROOT / "执行反馈适应"
OUT = Path(__file__).with_name("文档核验_2026-10-11.json")
ARCHIVE = ROOT / "归档/2026-10-11_机器人学习策略更新验证"
NAMES = ["文献综述.md", "开题报告.md", "研究计划.md", "README.md", "文献证据表.md"]
TITLE = "基于执行反馈的具身策略适应方法研究与实现"
errors = []


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def issue(kind, path, detail):
    errors.append({"kind": kind, "path": str(path.relative_to(ROOT)), "detail": detail})


def norm(label):
    return " ".join(label.split()).casefold()


def bib_structure(text):
    """A restricted brace/field structural validator, not a full BibTeX parser."""
    clean = re.sub(r"(?m)^\s*%[^\n]*", "", text)
    entries = []
    for match in re.finditer(r"@([A-Za-z]+)\s*\{\s*([^,\s]+)\s*,", clean):
        start = match.end()
        depth, quoted, escaped, end = 1, False, False, None
        for i in range(start, len(clean)):
            c = clean[i]
            if escaped:
                escaped = False
                continue
            if c == "\\":
                escaped = True
                continue
            if c == '"' and depth == 1:
                quoted = not quoted
            if not quoted:
                depth += c == "{"
                depth -= c == "}"
            if depth == 0:
                end = i
                break
        if end is None:
            raise ValueError("Unbalanced entry: " + match.group(2))
        body = clean[start:end]
        fields, pos = {}, 0
        while pos < len(body):
            while pos < len(body) and (body[pos].isspace() or body[pos] == ","):
                pos += 1
            if pos == len(body):
                break
            f = re.match(r"([A-Za-z][A-Za-z0-9_-]*)\s*=\s*", body[pos:])
            if not f:
                raise ValueError("Invalid field syntax: " + match.group(2))
            name = f.group(1).lower()
            pos += f.end()
            first = pos
            if pos >= len(body):
                raise ValueError("Missing field value: " + match.group(2))
            if body[pos] == "{":
                nesting, pos = 1, pos + 1
                while pos < len(body) and nesting:
                    if body[pos] == "\\":
                        pos += 2
                        continue
                    nesting += body[pos] == "{"
                    nesting -= body[pos] == "}"
                    pos += 1
                if nesting:
                    raise ValueError("Unbalanced field: " + match.group(2))
            elif body[pos] == '"':
                pos += 1
                while pos < len(body):
                    if body[pos] == "\\":
                        pos += 2
                    elif body[pos] == '"':
                        pos += 1
                        break
                    else:
                        pos += 1
            else:
                while pos < len(body) and body[pos] != ",":
                    pos += 1
            if name in fields:
                raise ValueError("Duplicate field: " + match.group(2) + "/" + name)
            fields[name] = body[first:pos].strip().strip('{}"').strip()
            tail = pos
            while tail < len(body) and body[tail].isspace():
                tail += 1
            if tail < len(body) and body[tail] != ",":
                raise ValueError("Unsupported field concatenation or missing comma: " + match.group(2))
            pos = tail
        entries.append({"type": match.group(1).lower(), "key": match.group(2), "fields": fields})
    # Ensure no extra non-comment text occurs outside entries.
    if len(entries) != len(re.findall(r"(?m)^\s*@", clean)):
        raise ValueError("Unsupported BibTeX directive or malformed entry header")
    return entries


bibpath = DOCROOT / "参考文献.bib"
entries = bib_structure(bibpath.read_text())
keys = {x["key"] for x in entries}
duplicates = [k for k, v in Counter(x["key"] for x in entries).items() if v > 1]
if duplicates:
    issue("duplicate_bib_key", bibpath, duplicates)
for entry in entries:
    required = ["title", "author", "year"]
    if entry["type"] == "article":
        required.append("journal")
    if entry["type"] == "inproceedings":
        required.append("booktitle")
    missing = [k for k in required if not entry["fields"].get(k)]
    if missing:
        issue("missing_bib_fields", bibpath, {"key": entry["key"], "fields": missing})
    if not re.fullmatch(r"\d{4}", entry["fields"].get("year", "")):
        issue("invalid_bib_year_structure", bibpath, entry["key"])

texts = {name: (DOCROOT / name).read_text() for name in NAMES}
rmapping = {}
sections = re.split(r"(?m)^###\s+(R\d+)\b[^\n]*\n", texts["文献证据表.md"])
for pos in range(1, len(sections), 2):
    number, body = sections[pos:pos + 2]
    match = re.search(r"\*\*Bibkey[：:]\*\*\s*`([^`]+)`", body)
    if match:
        rmapping[number] = match.group(1)
        if match.group(1) not in keys:
            issue("numeric_mapping_key_not_in_bib", DOCROOT / "文献证据表.md", number)
for line in texts["文献证据表.md"].splitlines():
    if "|" not in line:
        continue
    nums = re.findall(r"\bR\d+\b", line)
    present = [k for k in keys if re.search(r"(?<![A-Za-z0-9_])" + re.escape(k) + r"(?![A-Za-z0-9_])", line)]
    if len(nums) == 1 and len(present) == 1:
        old = rmapping.get(nums[0])
        if old and old != present[0]:
            issue("conflicting_numeric_mapping", DOCROOT / "文献证据表.md", nums[0])
        rmapping[nums[0]] = present[0]

checks = {}
secret = re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----|(?<![A-Za-z0-9_-])(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16})|(?i:password|passwd|api[_-]?key|access[_-]?token)\s*[=:]\s*[\"'][^\"'\n]{6,}")
endpoint = re.compile(r"(?im)^\s*(?:ssh|scp|sftp)\s+.*?[\w.-]+@[\w.-]+|ssh://|\b(?:pingfan|vanpc)\b|(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)(?:\d{1,3}\.){1,2}\d{1,3}")
for name, text in texts.items():
    path = DOCROOT / name
    defs = {}
    for label, url in re.findall(r"(?m)^\s*\[([^\]]+)\]:\s*(\S+)", text):
        if norm(label) in defs:
            issue("duplicate_reference_definition", path, label)
        defs[norm(label)] = url.strip("<>")
    explicit = re.findall(r"\[([^\]\n]*)\]\[([^\]\n]*)\]", text)
    used = [norm(b or a) for a, b in explicit]
    used += [norm(x) for x in re.findall(r"\[(R\d+)\](?![(:])", text)]
    used += [norm(k) for k in keys if re.search(r"\[" + re.escape(k) + r"\](?![:(])", text)]
    for label in sorted(set(used)):
        if label not in defs:
            issue("undefined_markdown_reference", path, label)
    for label in defs:
        if re.fullmatch(r"r\d+", label):
            if label.upper() not in rmapping:
                issue("missing_numeric_bib_mapping", path, label.upper())
        elif label in {norm(k) for k in keys}:
            pass
        elif re.fullmatch(r"[a-z][a-z0-9]+\d{4}[a-z0-9]*", label):
            issue("reference_key_not_in_bib", path, label)
    adjacent = re.findall(r"\[R\d+\]\[R\d+\]", text)
    if adjacent:
        issue("adjacent_bare_numeric_references", path, len(adjacent))
    links = re.findall(r"\]\(([^\n)]*)\)", text) + list(defs.values())
    local = []
    for target in links:
        target = target.strip().split(' "', 1)[0].strip("<>")
        u = urlparse(target)
        if u.scheme or target.startswith("#"):
            if re.search(r"(?:google\.[^/]+/search|bing\.com/search|duckduckgo\.com/\?|example\.com|TODO|PLACEHOLDER)", target, re.I):
                issue("placeholder_or_search_link", path, "link category only")
            continue
        p = (path.parent / unquote(target.split("#", 1)[0])).resolve()
        local.append({"target": str(p), "exists": p.exists()})
        if not p.exists():
            issue("broken_local_link", path, str(p))
    pending = re.findall(r"(?i)\bTODO\b|\bTBD\b|待替换|占位符|待填正文", text)
    if pending:
        issue("unresolved_placeholder", path, len(pending))
    secret_hits = len(secret.findall(text))
    endpoint_hits = len(endpoint.findall(text))
    if secret_hits or endpoint_hits:
        issue("sensitive_pattern", path, {"credential_hits": secret_hits, "endpoint_hits": endpoint_hits})
    claim_hits = re.findall(r"(?:本研究|本方法|本课题)[^\n。]{0,45}(?:已证明|实验已表明|已显著提升|取得显著提升)", text)
    if claim_hits:
        issue("new_result_claim_requires_review", path, len(claim_hits))
    checks[name] = {
        "sha256": digest(path), "bytes": path.stat().st_size,
        "chinese_characters": len(re.findall(r"[\u4e00-\u9fff]", text)),
        "reference_definitions": len(defs), "unique_reference_uses": len(set(used)),
        "local_links": local, "adjacent_bare_numeric_references": len(adjacent),
        "sensitive_patterns": {"credentials": secret_hits, "server_endpoints": endpoint_hits},
        "placeholder_count": len(pending), "new_result_claim_pattern_count": len(claim_hits),
    }

markers = {}
for name in ["文献综述.md", "开题报告.md", "研究计划.md", "README.md"]:
    text = texts[name]
    flags = {"working_title_present": TITLE in text[:250], "public_assets_discussed": "公开" in text}
    if name != "文献综述.md":
        flags.update({
            "OFT_LIBERO10_present": "OFT" in text and bool(re.search(r"LIBERO[-／/]10|LIBERO-10|libero-10", text)),
            "deployment_frozen_context_marker": bool(re.search(r"部署[^\n。]{0,90}(?:不.*更新.*权重|无.*权重更新|只更新.*上下文|更新上下文|权重.*冻结|冻结.*权重)|部署[^\n。]{0,60}权重.*固定|固定权重|部署中的适应首先指上下文更新", text)),
            "2027_01_window_present": bool(re.search(r"2027[-年]0?1|2027\s*年\s*1", text)),
            "2027_11_midterm_present": bool(re.search(r"2027[-年]11|2027\s*年\s*11", text)),
        })
    markers[name] = flags
    for k, ok in flags.items():
        if not ok:
            issue("missing_consistency_marker", DOCROOT / name, k)

manifest = json.loads((ARCHIVE / "manifest.json").read_text())
exceptions = {"README.md", "研究工作台.md"}
changed, checked, code_count = [], 0, 0
for item in manifest["included_files"]:
    p = ROOT / item["path"]
    if item["path"] in exceptions:
        continue
    checked += 1
    code_count += p.suffix in {".py", ".sh", ".toml", ".yml"}
    if not p.is_file() or digest(p) != item["sha256"]:
        changed.append(item["path"])
if changed:
    issue("historical_source_hash_changed", ARCHIVE / "manifest.json", changed)
known_paths = {x["path"] for x in manifest["included_files"] + manifest["excluded_files"]}
unexpected = []
for base, dirs, files in os.walk(ROOT, followlinks=False):
    dirs[:] = [d for d in dirs if d not in {".git", "归档", "执行反馈适应"}]
    for name in files:
        rel = (Path(base) / name).relative_to(ROOT).as_posix()
        if rel not in known_paths:
            unexpected.append(rel)
if unexpected:
    issue("new_files_outside_authorized_scope", ARCHIVE / "manifest.json", unexpected)
archive_ok = True
for line in (ARCHIVE / "SHA256SUMS").read_text().splitlines():
    expected, name = line.split("  ", 1)
    archive_ok &= digest(ARCHIVE / name) == expected
if not archive_ok:
    issue("archive_material_changed", ARCHIVE / "SHA256SUMS", "checksum mismatch")
history = {}
with tarfile.open(ARCHIVE / "snapshot.tar.gz", "r:gz") as tf:
    for name in exceptions:
        history[name] = (ROOT / name).read_bytes().endswith(tf.extractfile("project/" + name).read())
        if not history[name]:
            issue("historical_entry_body_changed", ROOT / name, "original suffix mismatch")
for name in exceptions:
    text = (ROOT / name).read_text()
    for link in re.findall(r"\]\(([^)]+)\)", text.split("## 历史正文：", 1)[0]):
        if not (ROOT / link).exists():
            issue("broken_current_root_link", ROOT / name, link)

report = {
    "schema_version": 1, "checked_at_utc": datetime.now(timezone.utc).isoformat(),
    "status": "PASS" if not errors else "NEEDS_REVIEW", "errors": errors,
    "scope": [str(DOCROOT / n) for n in NAMES] + [str(bibpath)],
    "execution": "Standard-library document checks only; no model, data download, GPU, SSH, simulation or research experiment.",
    "bibtex_validation": {"level": "restricted structural validator, not full BibTeX parser or LaTeX compilation", "sha256": digest(bibpath), "bytes": bibpath.stat().st_size, "entries": len(entries), "keys": sorted(keys), "duplicate_keys": duplicates, "required_fields": "title/author/year; journal for article; booktitle for inproceedings; numeric four-digit year", "bibliographic_facts_automatically_verified": False},
    "numeric_reference_mapping_from_evidence_table": rmapping,
    "documents": checks, "consistency_marker_checks": markers,
    "current_root_entries": {name: {"sha256": digest(ROOT / name), "bytes": (ROOT / name).stat().st_size} for name in sorted(exceptions)},
    "historical_integrity": {"manifest_files_hash_checked_excluding_authorized_entries": checked, "code_or_config_files_among_checked": code_count, "changed": changed, "unexpected_new_files_outside_authorized_scope": unexpected, "archive_material_checksums_unchanged": archive_ok, "original_root_bodies_preserved": history, "excluded_files_not_content_hash_verified": len(manifest["excluded_files"]), "authorized_new_directory": str(DOCROOT)},
    "semantic_review": {"reviewer": "parent agent /root", "basis": "Parent reported full review of report, plan and review, and requested final terminology/citation corrections.", "automatic_checks": "Markers and suspicious-claim patterns only; not a factual or academic proof.", "not_automatically_verified": ["scientific originality", "paper claims and numerical provenance", "teacher/data feasibility", "statistical significance", "future experimental outcomes", "remote public URL availability"]},
}
# Add entry paths without altering their old content or the archive.
report["scope"] += [str(ROOT / n) for n in sorted(exceptions)]
OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
print(json.dumps({"status": report["status"], "errors": errors, "output": str(OUT), "bib_entries": len(entries), "numeric_mappings": len(rmapping), "source_files_hash_checked": checked}, ensure_ascii=False, indent=2))
