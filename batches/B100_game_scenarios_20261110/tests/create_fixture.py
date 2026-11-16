"""Write one explicitly synthetic B100 audit fixture."""
import argparse
import json
from pathlib import Path
from test_b100 import synthetic_sample


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists():
        raise FileExistsError(f"refusing to overwrite {args.out}")
    fixture = {"schema_version": "b100.bundle.v1", "samples": [synthetic_sample()]}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(fixture, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n", encoding="utf-8", newline="\n")
    print("one synthetic fixture; zero physical episodes")


if __name__ == "__main__":
    main()
