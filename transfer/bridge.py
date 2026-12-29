"""Local Wayland clipboard and file transport for Herdr Transfer."""
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import subprocess as sp
import sys
import tempfile
import time
from urllib.parse import urlsplit, unquote

CONFIG = Path.home() / ".config/scp-select"
REMOTE = r'''
import json, os, sys, tempfile, shutil, stat
from pathlib import Path
action, raw, size, root = sys.argv[1:]
path = Path(raw).expanduser().absolute()
os.umask(0o077)
if action in ("worktree","root"):
    import subprocess
    path = path.resolve(strict=True)
    if not path.is_dir(): raise ValueError("Choose a project directory")
    if shutil.which("git"):
        result = subprocess.run(["git", "-C", str(path), "rev-parse", "--show-toplevel"],
                                capture_output=True)
        if result.returncode == 0:
            path = Path(os.fsdecode(result.stdout.removesuffix(b"\n")))
if action == "recent":
    import heapq
    cache = Path.home()/".cache/herdr-uploads"
    def cached():
        if cache.is_symlink() or not cache.is_dir(): return
        with os.scandir(cache) as entries:
            for entry in entries:
                if entry.name.startswith(".") or entry.name.startswith("tmp") and "." not in entry.name: continue
                try:
                    info=entry.stat(follow_symlinks=False)
                    if stat.S_ISREG(info.st_mode):
                        yield info.st_mtime_ns,entry.path
                except FileNotFoundError:
                    continue
    print(json.dumps([p for _,p in heapq.nlargest(100,cached())]))
elif action in ("cache-preview", "cache-clear"):
    import hashlib, re
    cache = Path.home()/".cache"/"herdr-uploads"
    if cache.is_symlink() or cache.parent.is_symlink():
        raise ValueError("Refusing to clear a linked cache")
    items = []
    if cache.exists():
        with os.scandir(cache) as entries:
            for entry in entries:
                if not re.fullmatch(r"clip-[0-9]{8}-[0-9]{6}-[0-9a-f]{6}\.(png|jpg|webp|txt)",entry.name):
                    continue
                info = entry.stat(follow_symlinks=False)
                if stat.S_ISREG(info.st_mode):
                    items.append((entry.name, info.st_dev, info.st_ino, info.st_ctime_ns))
    token = hashlib.sha256(json.dumps(sorted(items)).encode()).hexdigest()
    if action == "cache-clear":
        if token != size:
            raise ValueError("Cache changed. Preview it again before clearing.")
        for name, *_ in items:
            (cache/name).unlink()
    print(json.dumps(dict(count=len(items),token=token)))
elif action == "root":
    print(json.dumps(dict(path=str(path))))
elif action in ("list", "worktree"):
    if not path.exists() and path.parent.is_dir():
        print(json.dumps(dict(path=str(path),parent=str(path.parent),rows=[],missing=True)))
        sys.exit(0)
    rows = []
    for p in path.iterdir():
        if not p.is_symlink() and (p.is_dir() or p.is_file()):
            info = p.stat()
            rows.append([p.name,p.is_dir(),info.st_size,int(info.st_mtime)])
    rows.sort(key=lambda r:(not r[1],r[0].casefold()))
    print(json.dumps(dict(path=str(path),parent=str(path.parent),rows=rows[:5000],limited=len(rows)>5000)))
elif action == "get":
    if not path.is_file() or path.is_symlink(): raise ValueError("Choose a regular file")
    with path.open("rb") as f:
        sys.stdout.buffer.write(os.fstat(f.fileno()).st_size.to_bytes(8,"big"))
        shutil.copyfileobj(f,sys.stdout.buffer)
elif action in ("put","put-cache"):
    if root and Path(root).resolve() not in path.resolve().parents:
        raise ValueError("Upload folder points outside the worktree")
    path.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
        tmp = Path(f.name)
    try:
        with tmp.open("wb") as f:
            shutil.copyfileobj(sys.stdin.buffer,f)
        if tmp.stat().st_size != int(size): raise ValueError("Incomplete transfer")
        cache_upload = action=="put-cache" and path.parent==Path.home()/".cache/herdr-uploads"
        for number in range(1,10001):
            candidate = path if number==1 else path.with_name(f"{path.stem}-{number}{path.suffix}")
            try:
                os.link(tmp,candidate)
            except FileExistsError:
                if not cache_upload:
                    sys.exit(f"File exists: {path.name}. Choose a different filename.")
                continue
            print(json.dumps(str(candidate)))
            break
        else:
            sys.exit("Too many copies. Choose a different filename.")
    finally:
        tmp.unlink(missing_ok=True)
'''


def projects():
    file = CONFIG / "projects.json"
    return json.loads(file.read_text())["projects"] if file.exists() else []


def ssh_target(machine):
    """The SSH address Herdr uses for a machine, if plain ssh can use it."""
    try:
        found = sp.run(["hc", "machine", "ls"], capture_output=True, timeout=20)
        for m in json.loads(found.stdout)["machines"]:
            if m["name"] == machine and re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.@-]*", m["target"]):
                return m["target"]
    except (OSError, ValueError, KeyError, sp.TimeoutExpired):
        pass
    return None


def command(target, action, path, size=0, root="", script=REMOTE):
    args = ["python3", "-c", script, action, path, str(size), root]
    if target == "local":
        return args
    kind, value = target.split(":", 1)
    # hc exec keeps only the first 8 MB of output, so file contents go over SSH.
    if kind == "machine" and action in ("get", "archive"):
        host = ssh_target(value)
        if host:
            kind, value = "ssh", host
    if kind == "machine":
        return ["hc", "exec", "--on", value, "-i", "--timeout", "540", "--", *args]
    if kind == "ssh":
        if not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.@-]*", value):
            raise ValueError("Use a host alias or user@host")
        return ["ssh", "-T", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes",
                "-oConnectTimeout=12", "--", value, shlex.join(args)]
    if kind == "project":
        p = next(p for p in projects() if p["name"] == value)
        host = p["host"]
        if "@" not in host:
            host = "root@" + host
        ssh = ["ssh", "-T", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes",
               "-oConnectTimeout=12", "-p", str(int(p.get("port") or 22))]
        if (CONFIG / "known_hosts").exists():
            ssh += ["-o", f'UserKnownHostsFile=~/.ssh/known_hosts {CONFIG}/known_hosts']
        if p.get("identity_file"):
            ssh += ["-i", os.path.expanduser(p["identity_file"])]
        if not p.get("use_agent", True):
            ssh += ["-oIdentityAgent=none"]
        return [*ssh, "--", host, shlex.join(args)]
    raise ValueError("Select a destination")


def call(args, source=None, output=sp.PIPE):
    result = sp.run(args, stdin=source or sp.DEVNULL, stdout=output,
                    stderr=sp.PIPE, timeout=555)
    if result.returncode:
        raise ValueError(result.stderr.decode(errors="replace").strip()[-350:] or "Transfer failed")
    return result.stdout


def copy(src, path, dest, new, root="", auto_cache=False):
    if src == "local":
        file = Path(path).expanduser()
        if file.is_symlink() or not file.is_file():
            raise ValueError("Choose a regular file")
        with file.open("rb") as f:
            action = "put-cache" if auto_cache else "put"
            return json.loads(call(command(dest, action, new, os.fstat(f.fileno()).st_size, root), f))
    with tempfile.TemporaryFile(buffering=0) as f:
        call(command(src, "get", path), output=f)
        f.seek(0)
        size = f.read(8)
        if len(size) != 8 or os.fstat(f.fileno()).st_size != int.from_bytes(size, "big")+8:
            raise ValueError("Incomplete download")
        return json.loads(call(command(dest, "put", new, int.from_bytes(size, "big")), f))


def clipboard(folder):
    types = call(["wl-paste", "--list-types"]).decode().splitlines()
    if "text/uri-list" in types:
        files = []
        for line in call(["wl-paste", "-n", "-t", "text/uri-list"]).decode().splitlines():
            if not line or line.startswith("#"):
                continue
            u = urlsplit(line)
            if u.scheme != "file" or u.netloc not in ("", "localhost"):
                raise ValueError("Only local files can be uploaded")
            files.append(unquote(u.path))
        if not files:
            raise ValueError("No files found")
        return files
    for mime, ext in [("image/png","png"),("image/jpeg","jpg"),("image/webp","webp"),
                      ("text/plain;charset=utf-8","txt"),("text/plain","txt")]:
        if mime in types:
            path = folder / (time.strftime("clip-%Y%m%d-%H%M%S-")+secrets.token_hex(3)+"."+ext)
            with path.open("wb") as f:
                call(["wl-paste", "-n", "-t", mime], output=f)
            return [str(path)]
    raise ValueError("Copy an image, text or files first")


def perform(req):
    if req["op"] not in ("clip","files","pick") or req.get("src","local")!="local":
        return transfer(req)
    import fcntl
    folder=Path.home()/".cache/herdr-transfer"
    folder.mkdir(parents=True,exist_ok=True,mode=0o700)
    with (folder/"upload.lock").open("a") as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("An upload is already running. Please wait.")
        return transfer(req)


def transfer(req):
    op = req["op"]
    if op in ("recent","cache-preview","cache-clear"):
        return json.loads(call(command(req["target"],op,"~",req.get("token",""))))
    if op == "projects":
        return [[p["name"],p.get("remote_dir") or "~",p["host"]] for p in projects()]
    if op in ("list", "worktree", "root"):
        return json.loads(call(command(req["target"], op, req["dir"])))
    with tempfile.TemporaryDirectory() as tmp:
        files = clipboard(Path(tmp)) if op == "clip" else req["files"]
        # Snapshot the clipboard before a potentially slow remote Git lookup.
        if op == "clip" and req.get("folders") and req.get("cwd"):
            root = json.loads(call(command(req["target"], "root", req["cwd"])))["path"]
            relative = req["folders"].get(root)
            if relative:
                if Path(relative).is_absolute() or ".." in Path(relative).parts:
                    raise ValueError("Invalid saved worktree folder")
                req = dict(req, root=root, dir=str(Path(root)/relative))
        name = req.get("name","")
        if name and (len(files)!=1 or "/" in name or name in (".","..")):
            raise ValueError("Save As needs one file and a filename without slashes")
        done = []
        for path in files:
            new = req["dir"].rstrip("/")+"/"+(name or Path(path).name)
            try:
                src = req.get("src","local")
                auto_cache = not name and not req.get("root") and (op=="clip" or req["target"]!="local")
                done.append(copy(src,path,req["target"],new,req.get("root",""),auto_cache))
            except Exception as e:
                raise ValueError(f"{len(done)} saved before error. {e}") from e
        return done


if __name__ == "__main__":
    try:
        print(json.dumps(perform(json.loads(sys.argv[1]))))
    except Exception as e:
        sys.exit(str(e) or "Check the saved project and connection")
