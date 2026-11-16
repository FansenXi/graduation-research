"""Record identities of the four fixed non-trajectory metadata inputs, without reading content."""
import argparse
from pathlib import Path
import sys

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
import secure_development_input as secure


INPUTS = {
    "manifest": (Path("D:/Grad/轨迹博弈研究/batches/B083_av2_crossings_20261105/records/av2_val_expand_v2.json"),
                 "a87c5876baf2180f59f6131d419d40e40147c72172f221e4c189fee44191022e"),
    "catalog": (BASE / "results/heldout_catalog_attempt_01.json", "5864635a331b9295f285ab1bb5f51b861ae91ebcdce47e46b6ea855029ef33d8"),
    "base_protocol": (BASE / "configs/development_behavior_protocol_v1.json", "833b9479b23da171e6b9bc5c7c066dcdfc9041211f4c08c32b1b4265766522a0"),
    "protocol": (BASE / "configs/development_behavior_protocol_v2.json", "372e5fff74825b1784a8a3874a1c06bd0004bb6793f81131c6251f85d01dd1d3"),
}


def inspect(path):
    win = secure._Windows()
    guard = secure.GuardSession(win)
    try:
        drive, parts = secure._path_parts(path)
        flags = []
        for count in range(len(parts)):
            entry = guard._open_directory(drive, parts[:count], flags)
            flags.append(entry["metadata"]["case_sensitive"])
        handle = win.open_file(secure._join_parts(drive, parts))
        guard._handles.append(handle)
        metadata = win.metadata(handle, False)
        guard._check_path(secure._join_parts(drive, parts), win.path(handle), flags)
        win.ntfs(handle)
        return {"path": str(path), "volume": metadata["volume"], "file_id_128": metadata["file_id_128"],
                "size": metadata["size"], "link_count": metadata["links"]}
    finally:
        guard.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists() or not args.out.resolve().is_relative_to(BASE):
        raise ValueError("output must be a new B100 file")
    rows = {name: {**inspect(path), "registered_sha256": digest} for name, (path, digest) in INPUTS.items()}
    output = {"schema_version": "b100.fixed_metadata_identities.v1", "metadata_only": True, "files": rows,
              "development_behavior_inspected": False, "heldout_behavior_inspected": False}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("xb") as stream:
        stream.write(secure._canonical_json(output))
    print("inspected four fixed metadata file identities; no content read")


if __name__ == "__main__":
    main()
