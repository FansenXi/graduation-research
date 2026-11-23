"""Real Git hook checks using an isolated repository and staged bytes."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

TOOLS = Path(__file__).resolve().parents[1]


class EditorStagedQualityTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="editor-quality-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.git("init", "-q")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "user.name", "Quality Test")
        (self.root / "tools/hooks").mkdir(parents=True)
        for name in ("engineering_quality.py", "check_staged_syntax.cjs", "hooks/pre-commit"):
            shutil.copyfile(TOOLS / name, self.root / "tools" / name)
        hook = self.root / ".git/hooks/pre-commit"
        shutil.copyfile(TOOLS / "hooks/pre-commit", hook)
        hook.chmod(0o755)
        self.env = dict(os.environ, ENGINEERING_PYTHON=sys.executable)
        self.assertTrue(self.env.get("ENGINEERING_TYPESCRIPT"), "set ENGINEERING_TYPESCRIPT to a TypeScript installation")
        self.write("README.md", "fixture\n")
        self.git("add", "README.md")
        self.commit(True)

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.root), *args], check=True, capture_output=True)

    def write(self, name, data):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(data, encoding="utf-8")

    def commit(self, expected):
        names = self.git("diff", "--cached", "--name-only", "-z").stdout.decode("utf-8").split("\0")
        result = subprocess.run(["git", "-C", str(self.root), "commit", "-qm", "fixture"],
                                env=self.env, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if trace := os.environ.get("ENGINEERING_QUALITY_TEST_LOG"):
            with open(trace, "a", encoding="utf-8") as stream:
                stream.write(json.dumps({"test": self.id(), "files": [n for n in names if n],
                                         "expected_success": expected, "exit": result.returncode,
                                         "stdout": result.stdout, "stderr": result.stderr}, ensure_ascii=False) + "\n")
        self.assertEqual(result.returncode == 0, expected, result.stdout + result.stderr)
        return result.stdout + result.stderr

    def test_script_kinds_and_index_bytes(self):
        for suffix, valid in (("ts", "const n: number = 1;"), ("tsx", "const n = <div />;"),
                              ("js", "const n = 1;"), ("cjs", "const n = 1;"),
                              ("mjs", "export const n = 1;")):
            with self.subTest(suffix=suffix):
                name = f"mailuo/sw/路径 含空格/sample.{suffix}"
                self.write(name, "const n = ;\n")
                self.git("add", "--", name)
                self.write(name, valid)
                output = self.commit(False)
                self.assertIn("sample.", output)
                self.git("add", "--", name)
                self.write(name, "const n = ;\n")
                self.assertIn("暂存文件", self.commit(True))

    def test_rename_deletion_and_unrelated(self):
        old, new = "mailuo/sw/旧 名.ts", "mailuo/sw/新 名.ts"
        self.write(old, "const n: number = 1;\n")
        self.git("add", old)
        self.commit(True)
        self.git("mv", old, new)
        self.assertIn("已检查 1", self.commit(True))
        self.git("rm", new)
        self.assertIn("没有需要检查", self.commit(True))

    def test_renamed_invalid_index_and_missing_node(self):
        old, new = "mailuo/sw/旧.js", "mailuo/sw/新 文件.js"
        self.write(old, "const x = 1;\n")
        self.git("add", old)
        self.commit(True)
        self.git("mv", old, new)
        self.write(new, "const x = ;\n")
        self.git("add", new)
        self.write(new, "const x = 2;\n")
        self.assertIn("新 文件.js", self.commit(False))
        self.git("add", new)
        self.env["ENGINEERING_NODE"] = str(self.root / "missing-node")
        self.assertIn("未完成", self.commit(False))
        del self.env["ENGINEERING_NODE"]
        self.commit(True)
        self.write("README.md", "different\n")
        self.git("add", "README.md")
        self.assertIn("没有需要检查", self.commit(True))

    def test_missing_typescript_blocks_and_json_python(self):
        self.write("mailuo/sw/a.ts", "const x = 1;\n")
        self.git("add", "mailuo/sw/a.ts")
        original = self.env["ENGINEERING_TYPESCRIPT"]
        self.env["ENGINEERING_TYPESCRIPT"] = str(self.root / "missing")
        self.assertIn("未运行", self.commit(False))
        self.env["ENGINEERING_TYPESCRIPT"] = original
        self.commit(True)
        self.write("mailuo/sw/package.json", "{bad}\n")
        self.git("add", "mailuo/sw/package.json")
        self.assertIn("package.json", self.commit(False))
        self.write("mailuo/sw/package.json", '{"name":"test"}\n')
        self.write("mailuo/sw/tsconfig.json", '{ // comment\n "compilerOptions": {},\n}\n')
        self.write("src/检验.py", "def invalid(:\n")
        self.write("src/configs/settings.json", "{bad}\n")
        self.git("add", "mailuo/sw/package.json", "mailuo/sw/tsconfig.json", "src/检验.py", "src/configs/settings.json")
        self.assertIn("检验.py", self.commit(False))
        self.write("src/检验.py", "value = 1\n")
        self.git("add", "src/检验.py")
        self.assertIn("settings.json", self.commit(False))
        self.write("src/configs/settings.json", '{"value":1}\n')
        self.git("add", "src/configs/settings.json")
        self.commit(True)

    def test_node_early_errors_are_rejected_by_real_commits(self):
        for name, invalid, valid in (
            ("duplicate-binding.js", "let duplicated = 1; let duplicated = 2;", "let duplicated = 1;"),
            ("uninitialized-const.js", "const n;", "const n = 1;"),
            ("invalid-break.cjs", "break;", "return 1;"),
            ("duplicate-export.mjs", "export default 1; export default 2;", "export default 1;"),
        ):
            with self.subTest(name=name):
                file = "mailuo/sw/反例 路径/" + name
                self.write(file, invalid)
                self.git("add", "--", file)
                self.write(file, valid)
                self.assertIn(name, self.commit(False))
                self.git("add", "--", file)
                self.write(file, invalid)
                self.commit(True)

    def test_js_modes_follow_staged_nearest_package(self):
        package = "mailuo/sw/模式/package.json"
        source = "mailuo/sw/模式/file.js"
        self.write(package, '{"type":"module"}')
        self.write(source, "export default 1; await Promise.resolve();")
        self.git("add", package, source)
        self.write(package, '{"type":"commonjs"}')
        self.write(source, "break;")
        self.commit(True)
        self.write(package, '{"type":"commonjs"}')
        self.write(source, "return 1;")
        self.git("add", package, source)
        self.write(package, '{"type":"module"}')
        self.commit(True)
        self.write(source, "export default 1;")
        self.git("add", source)
        self.assertIn("file.js", self.commit(False))
        self.write(source, "throw new Error('must not execute');")
        self.git("add", source)
        self.commit(True)
        nested = "mailuo/sw/模式/子/package.json"
        child = "mailuo/sw/模式/子/nested.js"
        self.write(nested, '{"type":"module"}')
        self.write(child, "return 1;")
        self.git("add", nested, child)
        self.assertIn("nested.js", self.commit(False))
        self.write(child, "export default 1;")
        self.git("add", child)
        self.commit(True)

    def test_unspecified_mode_and_typescript_are_not_typechecked(self):
        self.write("mailuo/sw/no-type.js", "export default 1; await Promise.resolve();")
        self.write("mailuo/sw/no-type.cjs", "return 1;")
        self.write("mailuo/sw/no-type.mjs", "await Promise.resolve(); export default 1;")
        self.write("mailuo/sw/type-only.ts", "const n: number = 'not a number';")
        self.write("mailuo/sw/view.jsx", "const view = <div />;")
        self.git("add", "mailuo/sw")
        self.commit(True)

    def test_javascript_needs_node_but_not_typescript(self):
        self.env["ENGINEERING_TYPESCRIPT"] = str(self.root / "missing")
        marker = self.root / "executed.txt"
        loader = self.root / "loader.cjs"
        loader.write_text("require('fs').writeFileSync(" + json.dumps(str(marker)) + ", 'executed');", encoding="utf-8")
        self.env["NODE_OPTIONS"] = '--require="' + str(loader) + '"'
        self.write("mailuo/sw/standalone.cjs", "return 1;")
        self.git("add", "mailuo/sw/standalone.cjs")
        self.commit(True)
        self.assertFalse(marker.exists(), "Node options must not execute a preload during syntax checks")


if __name__ == "__main__":
    unittest.main()
