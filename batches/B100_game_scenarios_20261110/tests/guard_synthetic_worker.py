"""Exercise the real guard/controller protocol using only test-created files."""
import argparse
import json
import os
from pathlib import Path
import queue
import subprocess
import sys
import threading
import time

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
import secure_development_input as secure


def emit(value):
    print(json.dumps(value, ensure_ascii=False, separators=(",", ":")), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--mode", choices=("normal", "reverse", "analysis_failed", "forged_complete", "duplicate_receipt",
        "crash", "crash_after_first", "channel_loss", "invalid_utf8", "unterminated", "extra_after_complete",
        "partial_after_complete", "exit_failed", "terminal_sleep", "inherited_pipe", "line_at_limit",
        "line_over_limit", "long_no_newline", "utf8_split", "flood_after_complete", "overflow_ready",
        "overflow_source", "overflow_complete", "source_before_ready", "duplicate_ready",
        "source_before_anchored", "ready_during_reads"), default="normal")
    args = parser.parse_args()
    root = args.root.resolve(strict=True)
    temp = root.parent
    if temp.parent != (BASE / "runs").resolve(strict=True) or not temp.name.startswith("guard_unit_"):
        raise ValueError("synthetic worker only accepts its checked B100 test directory")
    manifest, catalog, protocol, provenance = ((temp / name).read_bytes() for name in
                                              ("manifest.json", "catalog.json", "protocol.json", "provenance.json"))
    # Tests supply a temporary protocol for fabricated IDs and temporary bytes.
    secure.PROTOCOL_SHA256 = secure._sha(protocol)
    entries = secure._json_object(manifest)["scenarios"]
    alive, inbox = threading.Event(), queue.Queue()
    alive.set()
    def watch_control():
        try:
            first = sys.stdin.readline()
            if first:
                inbox.put(first)
            else:
                alive.clear()
                inbox.put(None)
                return
            if sys.stdin.readline():
                alive.clear()
        finally:
            alive.clear()
    threading.Thread(target=watch_control, daemon=True).start()
    guard, ledger = secure.GuardSession.acquire_all(manifest, catalog, protocol, root, provenance)
    try:
        guard._bind_control(alive.is_set)
        with (temp / "ledger.json").open("xb") as stream:
            stream.write(ledger)
        ready = {"event": "ready", "ledger_sha256": secure._sha(ledger), "guard_identity": guard._identity}
        if args.mode == "source_before_ready":
            emit({**ready, "event": "source", "receipt": {}})
        if args.mode == "overflow_ready":
            sys.stdout.buffer.write(json.dumps(ready, separators=(",", ":")).encode()[:-1] + b',"extra":1e999}\n')
            sys.stdout.buffer.flush()
        else:
            emit(ready)
            if args.mode == "duplicate_ready":
                emit(ready)
        line = inbox.get(timeout=30)
        if not line:
            raise RuntimeError("synthetic control channel closed")
        control = secure._json_object(line.encode("utf-8"))
        if control.get("command") != "anchor" or control.get("nonce") != guard._identity["nonce"]:
            raise ValueError("invalid synthetic control message")
        anchor = control["anchor_utf8"].encode("utf-8")
        anchor_sha = control["trusted_anchor_sha256"]
        guard.accept_frozen_anchor(anchor, anchor_sha)
        if args.mode == "source_before_anchored":
            emit({"event": "source", "receipt": {}})
        emit({"event": "anchored", "guard_identity": guard._identity, "anchor_sha256": anchor_sha})
        if args.mode == "ready_during_reads":
            emit(ready)
        if args.mode == "crash":
            os._exit(7)
        if args.mode == "channel_loss":
            time.sleep(0.3)
        if args.mode == "invalid_utf8":
            sys.stdout.buffer.write(b'{"event":"source","bad":"\xff"}\n')
            sys.stdout.buffer.flush()
            os._exit(7)
        if args.mode == "unterminated":
            sys.stdout.buffer.write(b'{"event":"source"')
            sys.stdout.buffer.flush()
            os._exit(0)
        for index, record in enumerate(reversed(entries) if args.mode == "reverse" else entries):
            _, receipt = guard.read_checked(record, anchor_sha)
            event = {"event": "source", "receipt": receipt, "synthetic_note": "连续帧"}
            if index == 0 and args.mode == "overflow_source":
                raw = json.dumps(event, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                sys.stdout.buffer.write(raw[:-1] + b',"extra":1e999}\n')
                sys.stdout.buffer.flush()
            elif index == 0 and args.mode in ("line_at_limit", "line_over_limit", "long_no_newline"):
                event["padding"] = ""
                encoded = json.dumps(event, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                extra = 0 if args.mode == "line_at_limit" else 1
                event["padding"] = "x" * (secure.MAX_EVENT_BYTES + extra - len(encoded) - 1)
                raw = json.dumps(event, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n"
                if args.mode == "long_no_newline":
                    raw = raw[:-1] + b"x"
                sys.stdout.buffer.write(raw)
                sys.stdout.buffer.flush()
                if args.mode == "long_no_newline":
                    time.sleep(2)
            elif index == 0 and args.mode == "utf8_split":
                raw = json.dumps(event, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n"
                cut = raw.index("连".encode("utf-8")) + 1
                sys.stdout.buffer.write(raw[:cut]); sys.stdout.buffer.flush()
                time.sleep(0.05)
                sys.stdout.buffer.write(raw[cut:]); sys.stdout.buffer.flush()
            else:
                emit(event)
            if index == 0 and args.mode == "crash_after_first":
                os._exit(8)
            if index == 0 and args.mode == "duplicate_receipt":
                emit({"event": "source", "receipt": receipt})
            if index == 0 and args.mode == "forged_complete":
                break
        if args.mode != "forged_complete":
            guard.finish()
        report = secure._canonical_json({"complete": args.mode != "analysis_failed", "scope": "synthetic"})
        pairs = b"synthetic pairs\n"
        (temp / "worker-report.json").write_bytes(report)
        (temp / "worker-pairs.json").write_bytes(pairs)
        terminal = {"event": "complete", "guard_state": "complete", "guard_identity": guard._identity,
                    "ledger_sha256": secure._sha(ledger), "anchor_sha256": anchor_sha,
                    "source_ids": sorted(record["scenario_id"] for record in entries),
                    "output_sha256": {"report": secure._sha(report), "pairs": secure._sha(pairs)}}
        if args.mode == "overflow_complete":
            sys.stdout.buffer.write(json.dumps(terminal, separators=(",", ":")).encode()[:-1] + b',"extra":1e999}\n')
            sys.stdout.buffer.flush()
        else:
            emit(terminal)
        if args.mode == "extra_after_complete":
            emit({"event": "unexpected"})
        if args.mode == "partial_after_complete":
            sys.stdout.buffer.write(b'{"unfinished"')
            sys.stdout.buffer.flush()
        if args.mode == "flood_after_complete":
            for _ in range(10000):
                emit({"event": "unexpected", "padding": "x" * 4096})
        if args.mode == "exit_failed":
            os._exit(9)
        if args.mode == "terminal_sleep":
            time.sleep(2)
        if args.mode == "inherited_pipe":
            subprocess.Popen([sys._base_executable, "-B", "-c", "import time; time.sleep(2)"],
                             stdin=subprocess.DEVNULL, close_fds=True,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return 0
    finally:
        guard.close()


if __name__ == "__main__":
    raise SystemExit(main())
