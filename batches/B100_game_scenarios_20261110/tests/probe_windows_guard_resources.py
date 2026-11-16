"""Probe persistent Windows handles using only newly created synthetic files."""
import argparse
import ctypes
from ctypes import wintypes
from hashlib import sha256
import json
import os
from pathlib import Path
import queue
import subprocess
import sys
import tempfile
import threading


BASE = Path(__file__).resolve().parents[1]
COUNT = 576
INVALID = wintypes.HANDLE(-1).value


def api():
    if os.name != "nt":
        raise RuntimeError("synthetic guard probe requires Windows")
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    create = kernel.CreateFileW
    create.argtypes = (wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                       wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE)
    create.restype = wintypes.HANDLE
    close = kernel.CloseHandle
    close.argtypes, close.restype = (wintypes.HANDLE,), wintypes.BOOL
    read = kernel.ReadFile
    read.argtypes = (wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID)
    read.restype = wintypes.BOOL
    handles = kernel.GetProcessHandleCount
    handles.argtypes, handles.restype = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)), wintypes.BOOL
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    return kernel, create, close, read, handles


def open_handle(create, path, access, share, flags):
    handle = create(str(path), access, share, None, 3, flags, None)
    if handle == INVALID:
        raise OSError(ctypes.get_last_error(), "synthetic CreateFileW failed")
    return handle


def handle_count(kernel, count):
    value = wintypes.DWORD()
    if not count(kernel.GetCurrentProcess(), ctypes.byref(value)):
        raise OSError(ctypes.get_last_error(), "cannot count synthetic process handles")
    return value.value


def holder(root):
    kernel, create, close, read, count = api()
    held = []
    before = handle_count(kernel, count)
    try:
        for directory in (root, root / "val"):
            held.append(open_handle(create, directory, 0x80, 0x3, 0x02200000))
        files = []
        for index in range(COUNT):
            directory = root / "val" / f"dev-{index:04d}"
            held.append(open_handle(create, directory, 0x80, 0x3, 0x02200000))
            handle = open_handle(create, directory / "scenario.parquet", 0x80000000, 0x1, 0x00200000)
            held.append(handle)
            files.append(handle)
        locked = handle_count(kernel, count)
        print(json.dumps({"stage": "ready", "holder_pid": os.getpid(), "files_locked": len(files), "directories_locked": COUNT + 2,
                          "handle_count_before": before, "handle_count_locked": locked}), flush=True)
        if sys.stdin.readline().strip() != "read":
            return 2
        buffer = ctypes.create_string_buffer(16)
        actual = wintypes.DWORD()
        if not read(files[0], buffer, len(buffer), ctypes.byref(actual), None):
            raise OSError(ctypes.get_last_error(), "synthetic held-handle read failed")
        print(json.dumps({"stage": "read", "same_held_handle": True,
                          "synthetic_content_matches": buffer.raw[:actual.value] == b"synthetic-0000"}), flush=True)
        sys.stdin.readline()
        return 0
    finally:
        for handle in reversed(held):
            close(handle)


def line_with_timeout(stream, seconds=30):
    results = queue.Queue()
    def read_line():
        try:
            results.put((True, stream.readline()))
        except Exception as exc:
            results.put((False, str(exc)))
    thread = threading.Thread(target=read_line, daemon=True)
    thread.start()
    try:
        ok, value = results.get(timeout=seconds)
    except queue.Empty as exc:
        raise TimeoutError("synthetic holder did not respond") from exc
    if not ok or not value:
        raise RuntimeError("synthetic holder closed unexpectedly: " + str(value))
    return json.loads(value)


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
    runs = (BASE / "runs").resolve()
    runs.mkdir(parents=True, exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix="guard_synthetic_", dir=runs)).resolve(strict=True)
    if root.parent != runs or not root.name.startswith("guard_synthetic_"):
        raise ValueError("synthetic workspace identity mismatch")
    child = None
    val = root / "val"
    try:
        val.mkdir()
        for index in range(COUNT):
            directory = val / f"dev-{index:04d}"
            directory.mkdir()
            (directory / "scenario.parquet").write_bytes(f"synthetic-{index:04d}".encode("ascii"))
        # A Windows venv launcher can introduce a second process.  Start the
        # actual interpreter directly so the process we terminate is the holder.
        command = [sys._base_executable, "-B", str(Path(__file__).resolve()), "--holder", str(root)]
        child = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                 text=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        child_pid = child.pid
        ready = line_with_timeout(child.stdout)
        if (ready.get("stage") != "ready" or ready.get("files_locked") != COUNT
                or ready.get("holder_pid") != child.pid):
            raise AssertionError("not all synthetic files were held")
        target = val / "dev-0000" / "scenario.parquet"
        rejected_write = False
        try:
            attempt = open_handle(create, target, 0x40000000, 0x7, 0x00200000)
        except OSError as exc:
            rejected_write = exc.errno == 32
        else:
            close(attempt)
        original, renamed = val / "dev-0000", val / "dev-0000-renamed"
        if original.parent.resolve() != val.resolve() or renamed.parent.resolve() != val.resolve():
            raise ValueError("synthetic directory targets escape workspace")
        rejected_rename = False
        rename_error = None
        try:
            os.rename(original, renamed)
        except OSError as exc:
            rejected_rename = True
            rename_error = {"errno": exc.errno, "winerror": getattr(exc, "winerror", None)}
        else:
            os.rename(renamed, original)
        child.stdin.write("read\n")
        child.stdin.flush()
        readback = line_with_timeout(child.stdout)
        child.terminate()
        child.wait(timeout=15)
        child = None
        reopened = open_handle(create, target, 0x40000000, 0x7, 0x00200000)
        close(reopened)
        os.rename(original, renamed)
        os.rename(renamed, original)
        result = {"schema_version": "b100.windows_guard_resource_probe.v1", "input_kind": "synthetic_only",
                  "files_locked": ready["files_locked"], "directories_locked": ready["directories_locked"],
                  "holder_pid_matches_terminated_process": ready["holder_pid"] == child_pid,
                  "handle_count_before": ready["handle_count_before"], "handle_count_locked": ready["handle_count_locked"],
                  "write_open_blocked_while_held": rejected_write, "directory_rename_blocked_while_held": rejected_rename,
                  "directory_rename_error": rename_error,
                  "read_from_same_held_handle": readback.get("same_held_handle") is True,
                  "synthetic_content_matches": readback.get("synthetic_content_matches") is True,
                  "write_open_succeeds_after_process_termination": True,
                  "directory_rename_succeeds_after_process_termination": True,
                  "producer_sha256": sha256(Path(__file__).read_bytes()).hexdigest(),
                  "development_behavior_inspected": False, "heldout_behavior_inspected": False,
                  "physical_jobs": 0, "gpu_jobs": 0, "training_jobs": 0}
        if not all(result[key] for key in ("write_open_blocked_while_held", "directory_rename_blocked_while_held",
                                            "read_from_same_held_handle", "synthetic_content_matches")):
            raise AssertionError("synthetic guard protections did not all hold: " + json.dumps(result))
        args.out.parent.mkdir(parents=True, exist_ok=True)
        with args.out.open("x", encoding="utf-8", newline="\n") as stream:
            json.dump(result, stream, indent=2)
            stream.write("\n")
        print(json.dumps({"files_locked": result["files_locked"], "directories_locked": result["directories_locked"],
                          "handle_delta": result["handle_count_locked"] - result["handle_count_before"],
                          "write_and_rename_blocked": True, "released_after_termination": True}))
        return 0
    finally:
        if child is not None:
            child.terminate()
            child.wait(timeout=15)
        # Only remove individually named objects inside the explicitly checked synthetic root.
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
