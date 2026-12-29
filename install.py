#!/usr/bin/env python3
"""Install only this mod and its shortcut. Leave shipped layouts alone."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import sys

root = Path(os.environ.get("HERDR_APP_HOME", Path.home()/".config/herdr-app"))
base = Path(__file__).resolve().parent
mods = {"transfer": ["main.js","mod.json","bridge.py","download.py","worker.py"],
        "transfer-fetch": ["main.js","mod.json"],
        "transfer-download": ["main.js","mod.json"],
        "transfer-quick": ["main.js","mod.json"]}
keys = root / "keys.json"
bindings = {"ctrl-alt-d":"mod.open:transfer-fetch",
            "ctrl-alt-shift-d":"mod.open:transfer-download",
            "ctrl-alt-v":"mod.open:transfer-quick",
            "ctrl-alt-shift-v":"mod.open:transfer"}
scope = "mod:transfer-quick"
wait_action = "transfer-quick.wait"
marker = ".herdr-transfer"
if sys.argv[1:] not in ([], ["--uninstall"]):
    sys.exit("Usage: python3 install.py [--uninstall]")
if not keys.is_file() or not (root/"mods").is_dir():
    sys.exit("Open Herdr Desktop once first. Check HERDR_APP_HOME if you use a custom folder.")
original = keys.read_bytes()
data = json.loads(original)
if sys.argv[1:]:
    owned = {mod for mod in mods if not (root/"mods"/mod).is_symlink()
             and (root/"mods"/mod/marker).is_file()}
    if not owned:
        sys.exit("No managed Transfer mods found.")
    backup = root/f"transfer-backup-{time.time_ns()}"
    backup.mkdir(mode=0o700)
    shutil.copy2(keys,backup/"keys.json")
    for key, binding in bindings.items():
        if binding.split(":")[1] in owned and data["global"].get(key)==binding:
            del data["global"][key]
    if "transfer-quick" in owned and data.get(scope,{}).get("ctrl-alt-v")==wait_action:
        del data[scope]["ctrl-alt-v"]
        if not data[scope]: del data[scope]
    new = backup/"updated.json"
    new.write_text(json.dumps(data,indent=2,ensure_ascii=False)+"\n")
    shutil.copymode(keys,new)
    if keys.read_bytes()!=original:
        sys.exit("Keybindings changed during uninstall. Run again.")
    new.replace(keys)
    for mod in owned:
        (root/"mods"/mod).rename(backup/mod)
    print("Transfer removed. Backup saved in",backup)
    sys.exit(0)

if not shutil.which("herdr-app"):
    sys.exit("Add herdr-app to your PATH and try again.")
if not shutil.which("wl-paste"):
    print("Install wl-clipboard for clipboard uploads.")
for group, mappings in data.items():
    if not isinstance(mappings, dict):
        continue
    for key, binding in bindings.items():
        current = mappings.get(key)
        if group==scope and key=="ctrl-alt-v" and current==wait_action:
            continue
        if current is None or current == binding:
            continue
        if group == "global" and key == "ctrl-alt-v" and current == "mod.open:transfer":
            continue
        raise SystemExit(f"{key} is already used in {group}. No changes made.")
for mod in mods:
    dest = root / "mods" / mod
    if dest.is_symlink() or (dest.exists() and not (dest/marker).is_file()):
        raise SystemExit(f"Unmanaged mod exists at {dest}. No changes made.")
    subprocess.run(["herdr-app","check",str(base/mod)],check=True)
data["global"].update(bindings)
data.setdefault(scope,{})["ctrl-alt-v"]=wait_action
with tempfile.TemporaryDirectory(dir=root) as tmp:
    stage = Path(tmp)
    for mod, files in mods.items():
        (stage/mod).mkdir()
        for filename in files:
            shutil.copyfile(base/mod/filename,stage/mod/filename)
    new = stage/"keys.json"
    new.write_text(json.dumps(data,indent=2,ensure_ascii=False)+"\n")
    shutil.copymode(keys,new)
    if keys.read_bytes()!=original:
        raise SystemExit("Keybindings changed during install. Run again.")
    for mod, files in mods.items():
        dest = root/"mods"/mod
        dest.mkdir(exist_ok=True)
        (dest/marker).touch()
        for filename in files:
            (stage/mod/filename).replace(dest/filename)
    if new.read_bytes()!=original:
        shutil.copy2(keys,root/f"keys.before-transfer-{time.time_ns()}.json")
        new.replace(keys)
print("Ctrl+Alt+V pastes a reference. Ctrl+Alt+Shift+V opens Transfer. Ctrl+Alt+D downloads. Ctrl+Alt+Shift+D browses.")
