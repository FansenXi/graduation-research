"""Run the production v2 worker against a checked synthetic test directory."""
import argparse
from pathlib import Path
import sys
from types import SimpleNamespace

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
import development_behavior as v1
import development_behavior_v2 as v2
import secure_development_input as secure


class SyntheticMetadataInputs:
    """Test-only injection; paths are confined to this run's synthetic directory."""
    def __init__(self, temp):
        self.temp = temp

    def fixed(self, role, path):
        names = {"manifest": "manifest.json", "catalog": "catalog.json", "base_protocol": "base-protocol.json", "protocol": "protocol.json"}
        if path != self.temp / names[role]:
            raise ValueError("synthetic metadata input path mismatch")
        return path.read_bytes()

    def provenance(self, args):
        if args.cache_provenance != self.temp / "provenance.json":
            raise ValueError("synthetic provenance path mismatch")
        return args.cache_provenance.read_bytes()

    def write_ledger(self, data):
        with (self.temp / "ledger.json").open("xb") as stream:
            stream.write(data)
        return {"volume": "synthetic", "file_id_128": "0" * 32}

    def write_output(self, path, role, data):
        if not path.resolve().is_relative_to((BASE / "runs").resolve(strict=True)):
            raise ValueError("synthetic output outside B100 runs")
        with path.open("xb") as stream:
            stream.write(data)
        return {"volume": "synthetic", "file_id_128": "1" * 32}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--worker-report", type=Path)
    parser.add_argument("--worker-pairs", type=Path)
    parser.add_argument("--real-metadata-run-dir", type=Path)
    args = parser.parse_args()
    root = args.root.resolve(strict=True)
    temp = root.parent
    if temp.parent != (BASE / "runs").resolve(strict=True) or not temp.name.startswith("guard_unit_"):
        raise ValueError("synthetic worker only accepts a checked B100 test directory")
    protocol, base = (temp / "protocol.json").read_bytes(), (temp / "base-protocol.json").read_bytes()
    # The test constructs all source bytes and both protocols inside this directory.
    secure.PROTOCOL_SHA256 = v2.PROTOCOL_SHA256 = secure._sha(protocol)
    v1.PROTOCOL_SHA256 = secure._sha(base)
    run_dir = secure._registration_dir(args.real_metadata_run_dir) if args.real_metadata_run_dir else temp
    paths = SimpleNamespace(protocol=temp / "protocol.json", base_protocol=temp / "base-protocol.json",
        manifest=temp / "manifest.json", catalog=temp / "catalog.json", cache_provenance=run_dir / "provenance.json",
        cache_provenance_sha256=secure._sha((run_dir / "provenance.json").read_bytes()), cache=root,
        identity_ledger_out=run_dir / "ledger.json", anchor_file=run_dir / "anchor.json",
        worker_report=args.worker_report or temp / "worker-report.json", worker_pairs=args.worker_pairs or temp / "worker-pairs.json")
    for path in (paths.worker_report, paths.worker_pairs):
        if not path.resolve().is_relative_to((BASE / "runs").resolve(strict=True)):
            raise ValueError("synthetic worker output must stay in B100 runs")
    if args.real_metadata_run_dir:
        registry = {}
        for role, path in (("manifest", paths.manifest), ("catalog", paths.catalog),
                           ("base_protocol", paths.base_protocol), ("protocol", paths.protocol)):
            identity = secure._metadata_handle(path)
            registry[role] = (path, identity["file_id_128"], secure._sha(path.read_bytes()))
        secure.REGISTERED_VOLUME = identity["volume"]
        secure.FIXED_METADATA = registry
        identity = secure.inspect_registration_metadata(run_dir, "provenance")
        paths.cache_provenance_volume = identity["volume"]
        paths.cache_provenance_file_id = identity["file_id_128"]
        v2._validate_cli_inputs = lambda unused: run_dir
        return v2._worker(paths)
    return v2._worker(paths, metadata_inputs=SyntheticMetadataInputs(temp))


if __name__ == "__main__":
    raise SystemExit(main())
