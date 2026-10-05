"""Read public model/data metadata only; do not download weights or datasets."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen
import json

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "results"
OUT.mkdir(exist_ok=True)

SOURCES = {
    "act_model_metadata": "https://huggingface.co/api/models/lerobot/act_aloha_sim_transfer_cube_human?blobs=true",
    "act_config": "https://huggingface.co/lerobot/act_aloha_sim_transfer_cube_human/resolve/main/config.json",
    "aloha_data_metadata": "https://huggingface.co/api/datasets/lerobot/aloha_sim_transfer_cube_human?blobs=true",
    "aloha_data_info": "https://huggingface.co/datasets/lerobot/aloha_sim_transfer_cube_human/resolve/main/meta/info.json",
}


def fetch(item):
    label, url = item
    try:
        request = Request(url, headers={"User-Agent": "AcademicResourceAudit/1.0"})
        with urlopen(request, timeout=25) as response:
            value = json.load(response)
        if label.endswith("metadata"):
            siblings = value.get("siblings", [])
            value = {"id": value.get("id"), "sha": value.get("sha"), "gated": value.get("gated"),
                     "private": value.get("private"), "files": siblings,
                     "total_reported_file_bytes": sum(x.get("size", 0) for x in siblings)}
        return {"label": label, "url": url, "status": "fetched", "value": value}
    except Exception as exc:
        return {"label": label, "url": url, "status": "unavailable", "error": str(exc)}


if __name__ == "__main__":
    with ThreadPoolExecutor(max_workers=3) as pool:
        records = list(pool.map(fetch, SOURCES.items()))
    report = {"recorded_at_utc": datetime.now(timezone.utc).isoformat(), "resources": records,
              "scope": "Metadata only; no checkpoint, demonstration, or media downloaded."}
    (OUT / "public_resource_audit.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    for record in records:
        value = record.get("value", {})
        if record["label"].endswith("metadata"):
            summary = {k: v for k, v in value.items() if k != "files"}
            summary["file_count"] = len(value.get("files", []))
        elif record["label"] == "aloha_data_info":
            summary = {k: value.get(k) for k in ["codebase_version", "total_episodes", "total_frames", "fps"]}
        else:
            summary = {k: value.get(k) for k in ["type", "chunk_size", "n_action_steps", "dim_model"]}
        print(json.dumps({"label": record["label"], "status": record["status"], "summary": summary,
                          "error": record.get("error")}, ensure_ascii=False))
