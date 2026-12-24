import argparse, sys
sys.path.insert(0, "skills/transfer-files/scripts")
import sync

known = [{"name": "one", "target": "user@one"}, {"name": "two", "target": "two"}]
assert sync.resolve("one", known) == "user@one"
assert sync.resolve("other-host", known) == "other-host"
assert sync.resolve(None, known[:1]) == "user@one"
for bad in (lambda: sync.resolve(None, known), lambda: sync.resolve("-oProxyCommand=x", known)):
    try:
        bad()
        raise AssertionError("expected a refusal")
    except SystemExit:
        pass

def args(**kw):
    base = dict(direction="push", mode="copy", dry_run=False, exclude=[], paths=["a:b", "/srv/in"])
    return argparse.Namespace(**{**base, **kw})

cmd = sync.build(args(), "h")
assert "--ignore-existing" in cmd and not any(c.startswith("--delete") for c in cmd)
assert cmd[-3:] == ["--", "./a:b", "h:/srv/in/"]
cmd = sync.build(args(direction="pull", mode="sync", dry_run=True, paths=["/srv/x y", "out"]), "h")
assert "--ignore-existing" not in cmd and "--dry-run" in cmd
assert cmd[-3:] == ["--", "h:/srv/x y", "./out/"]
print("sync skill checks passed")
