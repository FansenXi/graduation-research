"""Real Git hook checks using an isolated repository and staged bytes."""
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
        result = subprocess.run(["git", "-C", str(self.root), "commit", "-qm", "fixture"],
                                env=self.env, capture_output=True, text=True, encoding="utf-8", errors="replace")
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


if __name__ == "__main__":
    unittest.main()
