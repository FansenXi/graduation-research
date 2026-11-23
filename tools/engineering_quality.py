"""Fast, scoped checks for changed project code and Codex lifecycle hooks."""
from __future__ import annotations

import argparse
import ast
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import tokenize


CONTINUATION = "[工程检查]"
SOURCE_ROOTS = ("src", "tools", "batches")
MEMORY_TESTS = (
    "batches/B098_action_memory_20261110/tests/test_action_memory.py",
    "batches/B098_action_memory_20261110/tests/test_runner_clock.py",
    "batches/B098_action_memory_20261110/tests/test_policy_executed.py",
    "tools/tests/test_repeated_action_history.py",
)
MEMORY_MODULES = {
    "src/trajectory_game/role_memory.py",
    "src/trajectory_game/scheduler.py",
    "src/trajectory_game/runtime.py",
    "src/trajectory_game/contracts.py",
    "src/trajectory_game/behavior.py",
    "src/trajectory_game/role_vision.py",
    *MEMORY_TESTS,
}
PROVENANCE_TEST = "tools/tests/test_runtime_provenance.py"
QUALITY_TEST = "tools/tests/test_engineering_quality.py"


def git(root: Path, *args: str) -> bytes:
    return subprocess.run(
        ["git", "-C", str(root), *args], capture_output=True, check=True, timeout=15
    ).stdout


def repository(cwd: str | Path) -> Path:
    return Path(os.fsdecode(git(Path(cwd), "rev-parse", "--show-toplevel")).strip()).resolve()


def relevant(path: str) -> bool:
    parts = Path(path).parts
    if not parts or parts[0] not in SOURCE_ROOTS:
        return False
    if any(part in {"runs", "records", "raw", "snapshots", "results", "qa", "output", "backup", "work"} for part in parts):
        return False
    return path.endswith(".py") or (path.endswith(".json") and "configs" in parts)


def source_snapshot(root: Path) -> dict[str, str]:
    names = git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", *SOURCE_ROOTS)
    result = {}
    for raw in names.split(b"\0"):
        if not raw:
            continue
        name = os.fsdecode(raw).replace("\\", "/")
        if not relevant(name):
            continue
        path = root / name
        if path.is_file() and not path.is_symlink():
            result[name] = hashlib.sha256(path.read_bytes()).hexdigest()
    return result


def head(root: Path) -> str:
    return git(root, "rev-parse", "--verify", "HEAD").decode("ascii").strip()


def state_path(root: Path, session: str) -> Path:
    identity = (str(root).casefold() + "\0" + session).encode("utf-8")
    return Path(tempfile.gettempdir()) / "codex-engineering-quality" / (hashlib.sha256(identity).hexdigest() + ".json")


def write_state(path: Path, state: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False) as stream:
        json.dump(state, stream, ensure_ascii=False)
        temporary = Path(stream.name)
    os.replace(temporary, path)


def changed_since(before: dict[str, str], after: dict[str, str]) -> list[str]:
    return sorted(name for name in before.keys() | after.keys() if before.get(name) != after.get(name))


def decode_python(data: bytes) -> str:
    encoding, _ = tokenize.detect_encoding(io.BytesIO(data).readline)
    return data.decode(encoding)


def validate_content(name: str, data: bytes) -> str | None:
    try:
        if name.endswith(".py"):
            ast.parse(decode_python(data), filename=name)
        elif name.endswith(".json"):
            json.loads(data)
    except (SyntaxError, UnicodeError, ValueError) as exc:
        return f"{name}: {exc}"
    return None


def jscpd_path(root: Path) -> Path | None:
    configured = os.environ.get("ENGINEERING_JSCPD")
    if configured and Path(configured).is_file():
        return Path(configured)
    found = shutil.which("jscpd")
    if found:
        return Path(found)
    common = Path(os.fsdecode(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")).strip())
    environment = common.parent / "work" / "agent_quality_env"
    for candidate in (environment / "Scripts" / "jscpd.exe", environment / "bin" / "jscpd"):
        if candidate.is_file():
            return candidate
    return None


def duplicate_warnings(root: Path, base: str, changed: list[str]) -> list[str]:
    production = [name for name in changed if name.endswith(".py") and "/tests/" not in name]
    if not production:
        return []
    executable = jscpd_path(root)
    if not executable:
        return ["重复代码检查未运行：未找到 jscpd。"]
    roots = [name for name in ("src", "tools") if (root / name).is_dir()]
    if any(name.startswith("batches/") for name in production) and (root / "batches").is_dir():
        roots.append("batches")
    if not roots:
        return []
    with tempfile.TemporaryDirectory(prefix="engineering-clones-") as folder:
        command = [str(executable), "--absolute", "--format", "python", "--min-lines", "20", "--min-tokens", "150",
                   "--reporters", "json", "--output", folder, "--baseline-from-ref", base,
                   "--ignore", "**/tests/**,**/records/**,**/results/**,**/runs/**,**/work/**,**/qa/**,**/output/**,**/backup/**,**/snapshots/**",
                   *roots]
        try:
            result = subprocess.run(command, cwd=root, capture_output=True, timeout=25)
            report = Path(folder) / "jscpd-report.json"
            if result.returncode or not report.is_file():
                return ["重复代码检查未完成，请单独检查 jscpd 的运行状态。"]
            duplicates = json.loads(report.read_text(encoding="utf-8")).get("duplicates", [])
        except (OSError, subprocess.TimeoutExpired, ValueError):
            return ["重复代码检查未完成，请单独检查 jscpd 的运行状态。"]
    changed_paths = {os.path.normcase(str((root / name).resolve())) for name in production}
    warnings = []
    for duplicate in duplicates:
        if duplicate.get("isNew") is False:
            continue
        first = duplicate.get("firstFile", {})
        second = duplicate.get("secondFile", {})
        first_name, second_name = first.get("name"), second.get("name")
        if not first_name or not second_name:
            continue
        names = [first_name, second_name]
        if os.name == "nt":
            names = ["\\\\" + name[8:] if name.startswith("\\\\?\\UNC\\") else
                     name[4:] if name.startswith("\\\\?\\") else name for name in names]
        paths = [Path(name) for name in names]
        paths = [path if path.is_absolute() else root / path for path in paths]
        if not changed_paths.intersection(os.path.normcase(str(path.resolve())) for path in paths):
            continue
        display = [path.resolve().relative_to(root).as_posix() if path.resolve().is_relative_to(root) else str(path)
                   for path in paths]
        warnings.append(f"疑似重复：{display[0]}:{first.get('start', '?')} 与 {display[1]}:{second.get('start', '?')}")
    return warnings[:5]


def run_checks(root: Path, changed: list[str], base: str, *, scan_duplicates: bool = True) -> tuple[list[str], list[str]]:
    errors = []
    for name in changed:
        path = root / name
        if path.is_file() and not path.is_symlink():
            problem = validate_content(name, path.read_bytes())
            if problem:
                errors.append(problem)
    tests = []
    if MEMORY_MODULES.intersection(changed):
        tests.extend(MEMORY_TESTS)
    if {"src/trajectory_game/cli.py", "tools/verify_run_source.py", PROVENANCE_TEST}.intersection(changed):
        tests.append(PROVENANCE_TEST)
    if {"tools/engineering_quality.py", QUALITY_TEST}.intersection(changed):
        tests.append(QUALITY_TEST)
    if not errors:
        for name in tests:
            test = root / name
            if not test.is_file():
                errors.append(f"相关行为测试不存在：{name}")
                continue
            try:
                environment = os.environ.copy()
                if name == QUALITY_TEST and (scanner := jscpd_path(root)):
                    environment["ENGINEERING_JSCPD"] = str(scanner)
                result = subprocess.run([sys.executable, "-B", str(test)], cwd=root, capture_output=True,
                                        text=True, encoding="utf-8", errors="replace", timeout=45, env=environment)
                if result.returncode:
                    errors.append(f"行为测试失败：{name}\n{(result.stderr or result.stdout)[-3000:]}")
            except (OSError, subprocess.TimeoutExpired) as exc:
                errors.append(f"行为测试未完成：{name}: {exc}")
    warnings = duplicate_warnings(root, base, changed) if scan_duplicates and not errors else []
    return errors, warnings


def staged_package(root: Path, name: str) -> bytes:
    """Resolve the closest package.json from the index, never from the worktree."""
    folder = Path(name).parent
    while True:
        candidate = (folder / "package.json").as_posix()
        exists = subprocess.run(["git", "-C", str(root), "cat-file", "-e", ":" + candidate],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
        if exists.returncode == 0:
            return git(root, "show", ":" + candidate)
        if folder == Path(".") or folder.name == "node_modules":
            return b"{}"
        folder = folder.parent


def check_staged_javascript(root: Path, node: str, files: list[tuple[str, bytes]]) -> list[str]:
    errors = []
    with tempfile.TemporaryDirectory(prefix="engineering-js-") as temporary:
        for index, (name, data) in enumerate(files):
            directory = Path(temporary) / str(index)
            directory.mkdir()
            source = directory / Path(name).name
            source.write_bytes(data)
            if name.endswith(".js"):
                (directory / "package.json").write_bytes(staged_package(root, name))
            try:
                environment = os.environ.copy()
                environment.pop("NODE_OPTIONS", None)
                result = subprocess.run([node, "--check", str(source)], capture_output=True, timeout=60, env=environment)
                if result.returncode:
                    detail = (result.stderr or result.stdout).decode("utf-8", errors="replace").strip()
                    errors.append(f"{name}: Node 语法检查失败：\n{detail[-4000:]}")
            except (OSError, subprocess.TimeoutExpired) as exc:
                errors.append(f"{name}: Node 语法检查未完成：{exc}")
    return errors


def staged_check(root: Path) -> list[str]:
    names = git(root, "diff", "--cached", "--no-renames", "--name-only", "--diff-filter=ACMT", "-z")
    errors = []
    scripts = []
    javascript = []
    checked = 0
    for raw in names.split(b"\0"):
        if not raw:
            continue
        name = os.fsdecode(raw).replace("\\", "/")
        if relevant(name):
            checked += 1
            problem = validate_content(name, git(root, "show", ":" + name))
            if problem:
                errors.append(problem)
        elif name.startswith("mailuo/sw/") and name.endswith((".ts", ".tsx", ".js", ".jsx", ".cjs", ".mjs", ".json")):
            checked += 1
            data = git(root, "show", ":" + name)
            if name.endswith(".json") and not Path(name).name.startswith("tsconfig"):
                problem = validate_content(name, data)
                if problem:
                    errors.append(problem)
            elif name.endswith((".js", ".cjs", ".mjs")):
                javascript.append((name, data))
            else:
                try:
                    scripts.append({"name": name, "text": data.decode("utf-8-sig")})
                except UnicodeError as exc:
                    errors.append(f"{name}: {exc}")
    if javascript or scripts:
        node = os.environ.get("ENGINEERING_NODE") or shutil.which("node")
        if not node:
            errors.append("编辑器语法检查未运行：需要 Node；相关提交已阻止。")
        elif javascript:
            errors.extend(check_staged_javascript(root, node, javascript))
    if scripts and node:
        typescript = Path(os.environ.get("ENGINEERING_TYPESCRIPT") or root / "mailuo/sw/node_modules/typescript")
        helper = Path(__file__).with_name("check_staged_syntax.cjs")
        if not (typescript / "lib/typescript.js").is_file() or not helper.is_file():
            errors.append("编辑器语法检查未运行：需要 Node、项目 TypeScript 和 tools/check_staged_syntax.cjs；相关提交已阻止。")
        else:
            try:
                environment = os.environ.copy()
                environment.pop("NODE_OPTIONS", None)
                result = subprocess.run([node, str(helper), str(typescript.resolve())], input=json.dumps(scripts, ensure_ascii=False),
                                        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60, env=environment)
                if result.returncode:
                    errors.append(f"编辑器语法检查未完成：{result.stderr.strip() or result.stdout.strip()}")
                else:
                    errors.extend(json.loads(result.stdout))
            except (OSError, subprocess.TimeoutExpired, ValueError) as exc:
                errors.append(f"编辑器语法检查未完成：{exc}")
    if not checked:
        print("工程检查：没有需要检查的暂存文件。")
    elif not errors:
        print(f"工程检查：已检查 {checked} 个暂存文件的语法；不包含完整类型检查或行为测试。")
    return errors


def handle_hook(event: dict) -> dict:
    root = repository(event["cwd"])
    path = state_path(root, event["session_id"])
    kind = event.get("hook_event_name")
    if kind == "UserPromptSubmit":
        if event.get("prompt", "").startswith(CONTINUATION) and path.is_file():
            return {}
        write_state(path, {"head": head(root), "files": source_snapshot(root), "continued": False})
        return {}
    if kind != "Stop" or not path.is_file():
        return {}
    state = json.loads(path.read_text(encoding="utf-8"))
    changed = changed_since(state["files"], source_snapshot(root))
    if not changed:
        return {}
    errors, warnings = run_checks(root, changed, state["head"])
    findings = errors + [warning for warning in warnings if warning.startswith("疑似重复：")]
    unavailable = [warning for warning in warnings if not warning.startswith("疑似重复：")]
    if not findings and unavailable:
        return {"systemMessage": "\n".join(unavailable)}
    if not findings:
        return {}
    details = "\n".join(findings + unavailable)
    if event.get("stop_hook_active") or state.get("continued"):
        return {"systemMessage": "工程检查仍有待处理事项：\n" + details}
    state["continued"] = True
    write_state(path, state)
    return {"decision": "block", "reason": CONTINUATION + "请核查并处理以下结果，保留已有工作；若无法处理，明确说明。\n" + details}


def main() -> int:
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("hook", "staged", "check"))
    parser.add_argument("--root", type=Path, default=Path.cwd())
    parser.add_argument("--base", help="Git commit to compare against in check mode")
    parser.add_argument("--require-duplicate-scan", action="store_true",
                        help="fail check mode if the duplicate scan cannot complete")
    args = parser.parse_args()
    if args.mode == "hook":
        try:
            print(json.dumps(handle_hook(json.load(sys.stdin)), ensure_ascii=False))
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
            print(json.dumps({"systemMessage": f"工程检查未完成：{exc}"}, ensure_ascii=False))
        return 0
    root = repository(args.root)
    if args.mode == "staged":
        errors = staged_check(root)
        for error in errors:
            print(error, file=sys.stderr)
        return int(bool(errors))
    base = args.base or head(root)
    names = git(root, "diff", "--name-only", "--diff-filter=ACMRD", "-z", base, "--", *SOURCE_ROOTS)
    names += git(root, "ls-files", "-z", "--others", "--exclude-standard", "--", *SOURCE_ROOTS)
    changed = sorted({os.fsdecode(item).replace("\\", "/") for item in names.split(b"\0") if item and relevant(os.fsdecode(item).replace("\\", "/"))})
    errors, warnings = run_checks(root, changed, base)
    print(json.dumps({"changed": changed, "errors": errors, "warnings": warnings}, ensure_ascii=False, indent=2))
    scan_unavailable = any(warning.startswith("重复代码检查未") for warning in warnings)
    return int(bool(errors) or (args.require_duplicate_scan and scan_unavailable))


if __name__ == "__main__":
    raise SystemExit(main())
