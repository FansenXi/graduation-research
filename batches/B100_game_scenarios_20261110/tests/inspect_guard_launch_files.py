"""Freeze fixed metadata and code-file identities without opening trajectory data."""
import argparse
from pathlib import Path
import subprocess
import sys

BASE = Path(__file__).resolve().parents[1]
ROOT = BASE.parents[1]
sys.path.insert(0, str(BASE))
import secure_development_input as secure


CODE = {
    "guard": (BASE / "secure_development_input.py", "53ec13652ab37fd8dfd87ced6b3667492d94c3e9692f630e42a7df8cc9cd9a5f"),
    "analysis": (BASE / "development_behavior_v2.py", "cc2c73f2b6852622a4bdf219a8db28697688f751822e303edcc0a700fb51bd92"),
    "v1_functions": (BASE / "development_behavior.py", "4a215af565cc8b848ff02d77974444259e8d721f54ebbcab8b12676b5db1e864"),
}


def git(*args):
    return subprocess.check_output(["git", "-C", str(ROOT), *args], text=True, encoding="utf-8").strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists() or not args.out.resolve().is_relative_to(BASE):
        raise ValueError("preflight output must be a new B100 file")
    if git("status", "--porcelain", "--", "batches/B100_game_scenarios_20261110"):
        raise ValueError("B100 worktree must be clean before preflight")
    files = {}
    for role, (path, file_id, digest) in secure.FIXED_METADATA.items():
        data = secure._read_fixed_metadata(role, path)
        files[role] = {"path": str(path), "volume": secure.REGISTERED_VOLUME, "file_id_128": file_id,
                       "sha256": secure._sha(data), "matches_registered_sha256": secure._sha(data) == digest}
    for role, (path, expected) in CODE.items():
        identity = secure._metadata_handle(path)
        data = secure._metadata_handle(path, identity["volume"], identity["file_id_128"], expected, read_content=True)
        files[role] = {"path": str(path), **identity, "sha256_after_import": secure._sha(data),
                       "matches_registered_sha256": secure._sha(data) == expected}
    output = {"schema_version": "b100.development_guard_launch_preflight.v1", "worktree": str(ROOT),
              "branch": git("branch", "--show-current"), "code_commit": git("rev-parse", "HEAD"),
              "files": files, "python_executable": sys.executable, "python_base_executable": sys._base_executable,
              "code_identity_semantics": "on_disk_hash_after_import_trusted_host_assumption",
              "cache_integrity_before_lock": "center_accepted_trust_assumption_intervening_writes_unknown",
              "development_behavior_inspected": False, "heldout_behavior_inspected": False}
    if not all(item["matches_registered_sha256"] for item in files.values()):
        raise ValueError("preflight file SHA-256 mismatch")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("xb") as stream:
        stream.write(secure._canonical_json(output))
    print("frozen seven fixed metadata/code file identities; no trajectory data read")


if __name__ == "__main__":
    main()
