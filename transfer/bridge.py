"""Local Wayland clipboard and file transport for Herdr Transfer."""
import json
import os
from pathlib import Path
import secrets
import shlex
import subprocess as sp
import sys
import tempfile
import time
from urllib.parse import urlsplit, unquote

CHUNK = 4*1024*1024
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
            rows.append([p.name,p.is_dir()])
    rows.sort(key=lambda r:(not r[1],r[0].casefold()))
    print(json.dumps(dict(path=str(path),parent=str(path.parent),rows=rows[:500],limited=len(rows)>500)))
elif action=="range":
    if path.is_symlink(): raise ValueError("Choose a regular file")
    if path.is_dir():
        entries=[]
        with os.scandir(path) as scan:
            for item in scan:
                if item.name!=".git" and (item.is_file(follow_symlinks=False) or item.is_dir(follow_symlinks=False)):
                    entries.append(item.name)
        print("folder")
        print(json.dumps(entries))
        sys.exit(0)
    if not path.is_file(): raise ValueError("Choose a regular file")
    with path.open("rb") as f:
        info=os.fstat(f.fileno())
        stamp=[info.st_size,info.st_mtime_ns,info.st_ino,info.st_dev]
        f.seek(int(size))
        sys.stdout.buffer.write(json.dumps(stamp).encode()+b"\n"+f.read(int(root)))
elif action == "get":
    if not path.is_file() or path.is_symlink(): raise ValueError("Choose a regular file")
    with path.open("rb") as f:
        sys.stdout.buffer.write(os.fstat(f.fileno()).st_size.to_bytes(8,"big"))
        shutil.copyfileobj(f,sys.stdout.buffer)
elif action in ("put","put-cache"):
    if root and Path(root).resolve() not in path.resolve().parents:
        raise ValueError("Upload folder points outside the worktree")
    path.parent.mkdir(parents=True,exist_ok=True)
    keep=False
    if size.startswith("["):
        token,offset,end,total=json.loads(size)
        if len(token)!=32 or not token.isalnum(): raise ValueError("Invalid upload ID")
        tmp=path.parent/(".herdr-"+token+".part")
        if offset<0:
            tmp.unlink(missing_ok=True)
            sys.exit(0)
        flags=os.O_WRONLY|os.O_NOFOLLOW
        flags |= os.O_CREAT|os.O_EXCL if offset==0 else os.O_APPEND
        handle=os.fdopen(os.open(tmp,flags,0o600),"wb")
    else:
        handle=tempfile.NamedTemporaryFile(dir=path.parent,delete=False)
        tmp=Path(handle.name)
        offset,end,total=0,int(size),int(size)
    try:
        with handle as f:
            if os.fstat(f.fileno()).st_size!=offset: raise ValueError("Upload offset changed")
            shutil.copyfileobj(sys.stdin.buffer,f,1024*1024)
        if tmp.stat().st_size!=end: raise ValueError("Incomplete transfer")
        if end<total:
            keep=True
            print(json.dumps(end))
            sys.exit(0)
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
        if not keep: tmp.unlink(missing_ok=True)
'''


def projects():
    file = CONFIG / "projects.json"
    return json.loads(file.read_text())["projects"] if file.exists() else []


def command(target, action, path, size=0, root="", script=REMOTE):
    args = ["python3", "-c", script, action, path, str(size), root]
    if target == "local":
        return args
    kind, value = target.split(":", 1)
    if kind == "machine":
        return ["hc", "exec", "--on", value, "-i", "--timeout", "600", "--", *args]
    if kind == "ssh":
        import re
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
                    stderr=sp.PIPE)
    if result.returncode:
        raise ValueError(result.stderr.decode(errors="replace").strip()[-350:] or "Transfer failed")
    return result.stdout


def machine_upload(dest, action, new, stream, total, root):
    token=secrets.token_hex(16)
    def args(start,end):
        return command(dest,action,new,json.dumps([token,start,end,total]),root)
    try:
        offset=0
        while offset<total:
            block=stream.read(min(CHUNK,total-offset))
            if not block: raise ValueError("Source file was truncated")
            end=offset+len(block)
            reply=sp.run(args(offset,end),input=block,capture_output=True)
            if reply.returncode:
                raise ValueError(reply.stderr.decode(errors="replace")[-350:] or "Upload failed")
            value=json.loads(reply.stdout)
            if end==total:
                if not isinstance(value,str): raise ValueError("Missing upload result")
                return value
            if value!=end: raise ValueError("Unexpected upload offset")
            offset=end
    except Exception:
        sp.run(args(-1,0),stdin=sp.DEVNULL,capture_output=True)
        raise


def machine_download(src,path,out,progress=None,folders=False):
    stamp=None
    offset=0
    while True:
        if progress: progress(offset)
        raw=call(command(src,"range",path,offset,str(CHUNK)))
        header,_,block=raw.partition(b"\n")
        if header==b"folder" and not offset:
            if not folders: return None
            out.mkdir()
            for name in json.loads(block):
                if name in ("",".","..") or "/" in name:
                    raise ValueError("Invalid directory entry")
                def update(n):
                    if progress: progress(offset+n)
                offset+=machine_download(src,str(Path(path)/name),out/name,update,True)
            return offset
        current=json.loads(header)
        if stamp is not None and stamp!=current:
            raise ValueError("Source file changed during download")
        stamp=current
        if len(block)!=min(CHUNK,stamp[0]-offset):
            raise ValueError("Incomplete download")
        with out.open("ab" if offset else "wb") as f: f.write(block)
        offset+=len(block)
        if offset==stamp[0]:
            if progress: progress(offset)
            return offset


def copy(src, path, dest, new, root="", auto_cache=False):
    if src == "local":
        file = Path(path).expanduser()
        if file.is_symlink() or not file.is_file():
            raise ValueError("Choose a regular file")
        with file.open("rb") as f:
            action = "put-cache" if auto_cache else "put"
            total=os.fstat(f.fileno()).st_size
            if dest.startswith("machine:") and total>CHUNK:
                return machine_upload(dest,action,new,f,total,root)
            return json.loads(call(command(dest, action, new, total, root), f))
    # Stream downloads directly into a private file on the destination filesystem.
    if dest != "local":
        raise ValueError("Choose a local download folder")
    out=Path(new).expanduser().absolute()
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=out.parent, delete=False) as f:
        tmp=Path(f.name)
    try:
        if src.startswith("machine:"):
            if machine_download(src,path,tmp) is None: raise ValueError("Choose a regular file")
            os.link(tmp,out)
            return str(out)
        with tempfile.TemporaryFile() as errors, sp.Popen(command(src,"get",path),
                stdin=sp.DEVNULL,stdout=sp.PIPE,stderr=errors) as proc:
            try:
                size=proc.stdout.read(8)
                with tmp.open("wb") as stream:
                    import shutil
                    shutil.copyfileobj(proc.stdout,stream,1024*1024)
                if proc.wait():
                    errors.seek(0)
                    raise ValueError(errors.read().decode(errors="replace")[-350:] or "Download failed")
            finally:
                if proc.poll() is None: proc.kill()
        if len(size)!=8 or tmp.stat().st_size!=int.from_bytes(size,"big"):
            raise ValueError("Incomplete download")
        os.link(tmp,out)
        return str(out)
    finally:
        tmp.unlink(missing_ok=True)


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
