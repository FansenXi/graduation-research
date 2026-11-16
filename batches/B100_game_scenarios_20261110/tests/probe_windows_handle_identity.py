"""Probe duplicated Windows kernel objects using only new synthetic files."""
import argparse
import ctypes
from ctypes import wintypes
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from probe_windows_guard_resources import api, handle_count, line_with_timeout, open_handle


BASE = Path(__file__).resolve().parents[1]
COUNT = 576


def object_api(kernel):
    duplicate = kernel.DuplicateHandle
    duplicate.argtypes = (wintypes.HANDLE, wintypes.HANDLE, wintypes.HANDLE, ctypes.POINTER(wintypes.HANDLE),
                          wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    duplicate.restype = wintypes.BOOL
    compare = ctypes.WinDLL("kernelbase", use_last_error=True).CompareObjectHandles
    compare.argtypes, compare.restype = (wintypes.HANDLE, wintypes.HANDLE), wintypes.BOOL
    def copy(handle):
        result = wintypes.HANDLE()
        process = kernel.GetCurrentProcess()
        if not duplicate(process, handle, process, ctypes.byref(result), 0, False, 2):
            raise OSError(ctypes.get_last_error(), "cannot duplicate synthetic handle")
        return result.value
    return copy, compare


def holder(root):
    kernel, create, close, read, count = api()
    duplicate, compare = object_api(kernel)
    held, originals, copies, files = [], [], [], []
    before = handle_count(kernel, count)
    def add(path, access, share, flags):
        first = open_handle(create, path, access, share, flags)
        held.append(first)
        other = duplicate(first)
        held.append(other)
        originals.append(first)
        copies.append(other)
        return first, other
    try:
        for directory in (root, root / "val"):
            add(directory, 0x80, 0x3, 0x02200000)
        for index in range(COUNT):
            directory = root / "val" / f"dev-{index:04d}"
            add(directory, 0x80, 0x3, 0x02200000)
            files.append(add(directory / "scenario.parquet", 0x80000000, 0x1, 0x00200000))
        print(json.dumps({"stage": "ready", "holder_pid": os.getpid(), "original_handles": len(originals),
                          "duplicate_handles": len(copies), "handle_count_before": before,
                          "handle_count_locked": handle_count(kernel, count)}), flush=True)
        if sys.stdin.readline().strip() != "compare":
            return 2
        matched = sum(bool(compare(a, b)) for a, b in zip(originals, copies))
        original, witness = files[0]
        original_path = root / "val" / "dev-0000" / "scenario.parquet"
        if not close(original):
            raise OSError(ctypes.get_last_error(), "cannot close synthetic original")
        held.remove(original)
        invalid_detected = not compare(original, witness)
        reopened = open_handle(create, original_path, 0x80000000, 0x1, 0x00200000)
        held.append(reopened)
        same_number = reopened == original
        reopened_rejected = not compare(reopened, witness)
        sample = ctypes.create_string_buffer(16)
        actual = wintypes.DWORD()
        if not read(files[1][0], sample, len(sample), ctypes.byref(actual), None):
            raise OSError(ctypes.get_last_error(), "cannot read synthetic original")
        print(json.dumps({"stage": "compared", "matched_object_pairs": matched,
                          "invalid_original_detected": invalid_detected,
                          "same_file_reopen_uses_same_integer": same_number,
                          "same_file_reopened_object_rejected": reopened_rejected,
                          "untouched_original_content_matches": sample.raw[:actual.value] == b"synthetic-0001"}), flush=True)
        sys.stdin.readline()
        return 0
    finally:
        for handle in reversed(held):
            close(handle)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--holder", type=Path)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    if args.holder is not None:
        return holder(args.holder)
    if args.out is None or args.out.exists() or not args.out.resolve().is_relative_to(BASE):
        raise ValueError("probe output must be a new B100 path")
    kernel, create, close, _, _ = api()
    object_api(kernel)
    runs = (BASE / "runs").resolve()
    runs.mkdir(parents=True, exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix="guard_identity_", dir=runs)).resolve(strict=True)
    if root.parent != runs or not root.name.startswith("guard_identity_"):
        raise ValueError("synthetic workspace identity mismatch")
    val, child = root / "val", None
    try:
        val.mkdir()
        for index in range(COUNT):
            directory = val / f"dev-{index:04d}"
            directory.mkdir()
            (directory / "scenario.parquet").write_bytes(f"synthetic-{index:04d}".encode("ascii"))
        command = [sys._base_executable, "-B", str(Path(__file__).resolve()), "--holder", str(root)]
        child = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                 text=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        ready = line_with_timeout(child.stdout)
        expected = 2 * COUNT + 2
        if (ready.get("holder_pid") != child.pid or ready.get("original_handles") != expected
                or ready.get("duplicate_handles") != expected):
            raise AssertionError("synthetic holder did not acquire all original and duplicate handles")
        child.stdin.write("compare\n")
        child.stdin.flush()
        checked = line_with_timeout(child.stdout)
        target = val / "dev-0000" / "scenario.parquet"
        try:
            writer = open_handle(create, target, 0x40000000, 0x7, 0x00200000)
        except OSError as exc:
            still_locked = exc.errno == 32
        else:
            close(writer)
            still_locked = False
        child.terminate()
        child.wait(timeout=15)
        child = None
        writer = open_handle(create, target, 0x40000000, 0x7, 0x00200000)
        close(writer)
        result = {"schema_version": "b100.windows_guard_object_identity_probe.v1", "input_kind": "synthetic_only",
                  "files": COUNT, "original_handles": expected, "duplicate_handles": expected,
                  "handle_count_before": ready["handle_count_before"], "handle_count_locked": ready["handle_count_locked"],
                  "all_original_duplicate_objects_match": checked.get("matched_object_pairs") == expected,
                  "invalid_original_detected": checked.get("invalid_original_detected") is True,
                  "same_file_reopen_uses_same_integer": checked.get("same_file_reopen_uses_same_integer"),
                  "same_file_reopened_object_rejected": checked.get("same_file_reopened_object_rejected") is True,
                  "duplicate_keeps_write_lock_after_original_closed": still_locked,
                  "untouched_original_content_matches": checked.get("untouched_original_content_matches") is True,
                  "write_open_succeeds_after_guard_termination": True,
                  "producer_sha256": sha256(Path(__file__).read_bytes()).hexdigest(),
                  "development_behavior_inspected": False, "heldout_behavior_inspected": False}
        keys = ("all_original_duplicate_objects_match", "invalid_original_detected", "same_file_reopened_object_rejected",
                "duplicate_keeps_write_lock_after_original_closed", "untouched_original_content_matches")
        if not all(result[key] for key in keys):
            raise AssertionError("synthetic object identity probe failed: " + json.dumps(result))
        args.out.parent.mkdir(parents=True, exist_ok=True)
        with args.out.open("x", encoding="utf-8", newline="\n") as stream:
            json.dump(result, stream, indent=2)
            stream.write("\n")
        print(json.dumps({"files": COUNT, "object_pairs": expected, "reopened_same_file_rejected": True,
                          "lock_retained_by_duplicate": True, "lock_released_after_exit": True}))
        return 0
    finally:
        if child is not None:
            child.terminate()
            child.wait(timeout=15)
        for index in range(COUNT):
            directory = val / f"dev-{index:04d}"
            if directory.parent != val or not directory.resolve().is_relative_to(root):
                raise ValueError("synthetic cleanup target outside workspace")
            (directory / "scenario.parquet").unlink(missing_ok=True)
            if directory.exists():
                directory.rmdir()
        if val.exists():
            val.rmdir()
        root.rmdir()


if __name__ == "__main__":
    raise SystemExit(main())
