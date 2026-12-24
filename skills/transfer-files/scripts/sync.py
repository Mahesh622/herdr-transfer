#!/usr/bin/env python3
"""Copy or sync files between this computer and a Herdr or SSH machine with rsync."""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys


def machines():
    if not shutil.which("hc"):
        return []
    result = subprocess.run(["hc", "machine", "ls"], capture_output=True, text=True, timeout=30)
    if result.returncode:
        return []
    return json.loads(result.stdout)["machines"]


def resolve(name, known):
    """A Herdr machine name, or an SSH alias / user@host. Never guess between several."""
    if not name:
        if len(known) != 1:
            names = ", ".join(m["name"] for m in known) or "none connected"
            sys.exit(f"Choose a machine with --machine. Herdr machines: {names}")
        name = known[0]["name"]
    target = next((m["target"] for m in known if m["name"] == name), name)
    if not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.@-]*", target):
        sys.exit("Use a Herdr machine name, an SSH alias or user@host")
    return target


def build(args, host):
    """rsync arguments. Nothing is ever deleted; copy also never overwrites."""
    cmd = ["rsync", "-rltz", "--partial", "--protect-args", "--itemize-changes", "--stats",
           "--mkpath", "-e", "ssh -oBatchMode=yes -oStrictHostKeyChecking=yes -oConnectTimeout=12"]
    if args.mode == "copy":
        cmd.append("--ignore-existing")
    if args.dry_run:
        cmd.append("--dry-run")
    cmd += [f"--exclude={pattern}" for pattern in args.exclude]
    # A leading "./" stops a local name containing ":" from being read as a host.
    local = lambda p: p if p.startswith(("/", "~", "./", "../")) else "./" + p
    sources = args.paths[:-1]
    dest = args.paths[-1].rstrip("/") + "/"
    if args.direction == "push":
        return cmd + ["--", *map(local, sources), f"{host}:{dest}"]
    return cmd + ["--", *[f"{host}:{p}" for p in sources], local(dest)]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("direction", choices=["push", "pull"], help="push: here to there")
    parser.add_argument("paths", nargs="+", help="one or more sources, then the destination folder")
    parser.add_argument("--machine", help="Herdr machine name or SSH host")
    parser.add_argument("--mode", choices=["copy", "sync"], default="copy",
                        help="copy: new files only (default). sync: also update changed files")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--exclude", action="append", default=[])
    args = parser.parse_args(argv)
    if len(args.paths) < 2:
        parser.error("give at least one source and a destination folder")
    if not shutil.which("rsync"):
        sys.exit("Install rsync on both machines.")
    host = resolve(args.machine, machines())
    command = build(args, host)
    # Expand ~ for local paths; the remote shell handles remote ones.
    command = [os.path.expanduser(part) if part.startswith("~") else part for part in command]
    sys.exit(subprocess.run(command).returncode)


if __name__ == "__main__":
    main()
