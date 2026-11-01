#!/usr/bin/python3
"""Tests scripts/remove-old-hook.py against throwaway copies; touches nothing real.

Usage: python3 plugins/plan-gate/tests/test_remove_old_hook.py
"""
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "scripts" / "remove-old-hook.py"
OLD_ENTRY = {
    "matcher": "ExitPlanMode",
    "hooks": [{"type": "command", "command": "/usr/bin/python3 /x/.claude/hooks/wait-for-subagents.py"}],
}
OTHER_ENTRY = {"matcher": "Bash", "hooks": [{"type": "command", "command": "/x/allow-readonly-bash.py"}]}


class RemoveOldHook(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = pathlib.Path(self.tmp.name) / ".claude"
        self.staging = pathlib.Path(self.tmp.name) / "staging"
        (self.home / "hooks").mkdir(parents=True)
        self.staging.mkdir()
        self.hook = self.home / "hooks" / "wait-for-subagents.py"
        self.staged = self.staging / "wait-for-subagents.py"
        self.other_hook = self.home / "hooks" / "allow-readonly-bash.py"
        for path in (self.hook, self.staged, self.other_hook):
            path.write_text("x")

    def tearDown(self):
        self.tmp.cleanup()

    def write_settings(self, enabled):
        settings = {
            "model": "keep-me",
            "enabledPlugins": {"plan-gate@claude-mods": enabled},
            "hooks": {"PreToolUse": [OTHER_ENTRY, OLD_ENTRY], "Stop": [{"hooks": []}]},
        }
        (self.home / "settings.json").write_text(json.dumps(settings))

    def run_script(self):
        env = {**os.environ, "CLAUDE_HOME": str(self.home), "STAGING_DIR": str(self.staging)}
        return subprocess.run([sys.executable, str(SCRIPT)], env=env, capture_output=True, text=True)

    def settings(self):
        return json.loads((self.home / "settings.json").read_text())

    def test_refuses_until_the_plugin_is_enabled(self):
        self.write_settings(enabled=False)
        before = (self.home / "settings.json").read_text()
        result = self.run_script()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.home / "settings.json").read_text(), before)
        self.assertTrue(self.hook.exists())

    def test_removes_only_the_old_gate(self):
        self.write_settings(enabled=True)
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        settings = self.settings()
        self.assertEqual(settings["hooks"]["PreToolUse"], [OTHER_ENTRY])
        self.assertEqual(settings["model"], "keep-me")
        self.assertIn("Stop", settings["hooks"])
        self.assertFalse(self.hook.exists())
        self.assertFalse(self.staging.exists())
        self.assertTrue(self.other_hook.exists())
        self.assertEqual(len(list(self.home.glob("settings.json.bak-*"))), 1)

    def test_safe_to_run_twice(self):
        self.write_settings(enabled=True)
        self.run_script()
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.settings()["hooks"]["PreToolUse"], [OTHER_ENTRY])
        self.assertEqual(len(list(self.home.glob("settings.json.bak-*"))), 1)


unittest.main()
