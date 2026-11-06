"""Create a source-role view of released data through the existing dataset API."""
import argparse
from array import array
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import torch
from torch.utils.data import DataLoader, Subset


def digest(path):
    checksum = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            checksum.update(block)
    return checksum.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--research-source", required=True, type=Path)
    parser.add_argument("--quality-summary", required=True, type=Path)
    parser.add_argument("--quality-sha256", required=True)
    parser.add_argument("--roles", required=True, type=Path)
    parser.add_argument("--roles-sha256", required=True)
    parser.add_argument("--data-root", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--base-index", type=Path)
    parser.add_argument("--expected-samples", required=True, type=int)
    parser.add_argument("--expected-nonempty-groups", required=True, type=int)
    args = parser.parse_args()
    torch.set_num_threads(1)
    assert digest(args.quality_summary) == args.quality_sha256
    assert digest(args.roles) == args.roles_sha256
    summary = json.loads(args.quality_summary.read_text())
    role_policy = json.loads(args.roles.read_text())
    roles = {row["source_group"].encode(): row["learning_role"] for row in role_policy["groups"]}
    expected = summary["manifests"]["target_clean_train"]
    assert expected["released"] and expected["samples"] == 19_846_447
    manifest = Path(expected["path"])
    args.output.mkdir(parents=True, exist_ok=False)
    sys.path.insert(0, str(args.research_source / "training"))
    from data_and_metrics import PedestrianDataset, index_manifest

    started = datetime.now(timezone.utc).isoformat(timespec="seconds")
    if args.base_index:
        base_index = json.loads(args.base_index.read_text())
        assert base_index["samples"] == expected["samples"]
        assert base_index["sha256"] == expected["sha256"]
        assert Path(base_index["manifest"]) == manifest
    else:
        base_index = index_manifest(manifest, args.output / "original_manifest", expected)
    original = manifest.stat()
    rows, counts, groups = array("q"), Counter(), set()
    second_checksum = hashlib.sha256()
    with manifest.open("rb") as stream:
        for index, line in enumerate(stream):
            second_checksum.update(line)
            parts = line.split(b"/", 3)
            if len(parts) != 4 or parts[0] != b"raw" or not line.endswith(b".npz\n"):
                raise ValueError("Unexpected released sample path")
            group = b"/".join(parts[1:3]).upper()
            role = roles[group]
            counts[role] += 1
            if role == "response_fit_candidate":
                rows.append(index)
                groups.add(group)
    current = manifest.stat()
    assert (original.st_size, original.st_mtime_ns) == (current.st_size, current.st_mtime_ns)
    assert second_checksum.hexdigest() == expected["sha256"]
    assert sum(counts.values()) == expected["samples"]
    expected_groups = {group for group, role in roles.items() if role == "response_fit_candidate"}
    observed = dict(selected_samples=len(rows), nonempty_groups=len(groups),
                    role_groups=len(expected_groups), empty_groups=sorted(x.decode() for x in expected_groups - groups),
                    window_counts_by_learning_role=dict(counts))
    (args.output / "selection_scan.json").write_text(json.dumps(observed, indent=2) + "\n")
    print(json.dumps(observed), flush=True)
    assert len(rows) == args.expected_samples
    assert len(groups) == args.expected_nonempty_groups
    selection = args.output / "fit_rows.npy"
    np.save(selection, np.frombuffer(rows, dtype=np.int64), allow_pickle=False)
    del rows
    selected = np.load(selection, mmap_mode="r", allow_pickle=False)
    base = PedestrianDataset(args.data_root, base_index)
    view = Subset(base, selected)
    assert len(view) == args.expected_samples
    probe_rows = [0, len(view) - 1]
    probes = []
    for index in probe_rows:
        values = view[index]
        path = base.path_at(int(selected[index]))
        probes.append(dict(view_row=index, original_row=int(selected[index]), path=str(path),
                           sample_sha256=digest(path), shapes=[list(value.shape) for value in values],
                           observed_future_points=int(values[-1].sum())))
    batch = next(iter(DataLoader(Subset(view, probe_rows), batch_size=2, num_workers=0)))
    assert len(batch) == 10 and batch[0].shape[0] == 2
    report = dict(
        status="SOURCE_ROLE_VIEW_INDEXED_AND_LOADED", started_at=started,
        ended_at=datetime.now(timezone.utc).isoformat(timespec="seconds"),
        dataset_type="torch.utils.data.Subset(PedestrianDataset, mmap_int64_rows)",
        data_root=str(args.data_root), base_index=base_index,
        role_policy=dict(path=str(args.roles), sha256=args.roles_sha256),
        quality_summary=dict(path=str(args.quality_summary), sha256=args.quality_sha256),
        selection=dict(path=str(selection), sha256=digest(selection), samples=len(view), nonempty_groups=len(groups),
                       eligible_role_groups=len(expected_groups), empty_groups=observed["empty_groups"]),
        window_counts_by_learning_role=dict(counts), probes=probes,
        normal_dataloader_batch_shapes=[list(value.shape) for value in batch],
        reused_source=dict(path=str(args.research_source / "training/data_and_metrics.py"),
                           sha256=digest(args.research_source / "training/data_and_metrics.py")),
        validation_scope="All released manifest lines and role assignments; native dataset and DataLoader on first/last selected records. Response context eligibility remains separate.",
        optimizer_steps=0, physical_gpus=[],
    )
    (args.output / "candidate_view.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({key: report[key] for key in ("status", "window_counts_by_learning_role", "selection")}))


if __name__ == "__main__":
    main()
