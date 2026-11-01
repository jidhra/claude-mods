#!/usr/bin/python3
"""Remove the old wait-for-subagents.py plan gate, once Plan Gate is installed.

Usage: remove-old-hook.py
Run once, by hand, outside the agent sandbox: the sandbox blocks writes to
~/.claude/settings.json and ~/.claude/hooks. Written 2026-11-01.

It refuses to run unless plan-gate@claude-mods is enabled, so there is never a
moment with no gate. It keeps a dated backup of settings.json and changes only
the ExitPlanMode entry that runs the old script. The hook and its staged copy
are deleted. Safe to run twice.

CLAUDE_HOME and STAGING_DIR override the default paths, for testing.
"""
import datetime
import json
import os
import shutil
import sys

HOME = os.path.expanduser("~")
CLAUDE_HOME = os.environ.get("CLAUDE_HOME", os.path.join(HOME, ".claude"))
STAGING_DIR = os.environ.get("STAGING_DIR", os.path.join(HOME, ".local/share/claude-hooks-staging"))
OLD_HOOK = "wait-for-subagents.py"
PLUGIN = "plan-gate@claude-mods"


def is_old_gate(entry):
    return entry.get("matcher") == "ExitPlanMode" and any(
        OLD_HOOK in hook.get("command", "") for hook in entry.get("hooks", [])
    )


def main():
    settings_path = os.path.join(CLAUDE_HOME, "settings.json")
    with open(settings_path, encoding="utf-8") as fh:
        settings = json.load(fh)

    if not settings.get("enabledPlugins", {}).get(PLUGIN):
        sys.exit(f"Stopped: {PLUGIN} isn't enabled. Install it first, so there's never a moment with no gate.")

    entries = settings.get("hooks", {}).get("PreToolUse", [])
    kept = [entry for entry in entries if not is_old_gate(entry)]
    if len(kept) != len(entries):
        stamp = datetime.datetime.now().strftime("%Y-%m-%d-%H%M%S")
        shutil.copy2(settings_path, f"{settings_path}.bak-{stamp}")
        settings["hooks"]["PreToolUse"] = kept
        temp_path = f"{settings_path}.tmp"
        with open(temp_path, "w", encoding="utf-8") as fh:
            json.dump(settings, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
        shutil.copymode(settings_path, temp_path)
        os.replace(temp_path, settings_path)
        print(f"Removed the old gate from settings.json (backup: {settings_path}.bak-{stamp})")
    else:
        print("settings.json had no old gate entry")

    for path in (os.path.join(CLAUDE_HOME, "hooks", OLD_HOOK), os.path.join(STAGING_DIR, OLD_HOOK)):
        if os.path.exists(path):
            os.remove(path)
            print(f"Deleted {path}")
    if os.path.isdir(STAGING_DIR) and not os.listdir(STAGING_DIR):
        os.rmdir(STAGING_DIR)
        print(f"Deleted empty folder {STAGING_DIR}")
    print("Done. Plan Gate is the only plan gate now. Restart open sessions to drop the old entry.")


main()
