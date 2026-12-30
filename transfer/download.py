"""Receive worktree files using the same machine and SSH transports as Transfer."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import time
from bridge import command, call, machine_download

SCRIPT = r'''
import os, sys, json, tarfile, shutil, subprocess
from pathlib import Path
op, raw, query, extra = sys.argv[1:]
base = Path(raw.strip() or "~").expanduser()

def project(folder):
    if shutil.which("git"):
        p = subprocess.run(["git","-C",str(folder),"rev-parse","--show-toplevel"],capture_output=True)
        if not p.returncode:
            folder = Path(os.fsdecode(p.stdout.rstrip(b"\r\n")))
    return folder.resolve(strict=True)

def scope(folder):
    folder = folder.absolute()
    for parent in (folder,*folder.parents):
        if parent.name=="worktrees" and parent.parent.name==".claude":
            candidate=parent
            break
    else:
        candidate=project(folder)/".claude"/"worktrees" if folder.is_dir() else folder/".claude"/"worktrees"
    if candidate.is_dir() and not candidate.is_symlink() and not candidate.parent.is_symlink():
        return candidate
    raise ValueError("No .claude/worktrees folder found. Set Project or paste an absolute file path.")

def index():
    import signal
    signal.alarm(3)
    folder=scope(base)
    current=folder
    if folder in base.absolute().parents:
        current=folder/base.absolute().relative_to(folder).parts[0]
    import time
    from collections import deque
    ignore = {".git", "node_modules", ".venv", "venv", "__pycache__", ".cache",
              ".next", ".turbo", ".pytest_cache", ".mypy_cache", ".gradle",
              "dist", "build", "target", "coverage", "vendor"}
    deadline = time.monotonic()+2
    budget = 30000
    names=[]
    skipped=0
    partial = False
    pending = deque([folder])
    # Read names and file types only. Visit docs before source trees.
    while pending and not partial:
        here = pending.popleft()
        prefix = "" if here==folder else here.relative_to(folder).as_posix()+"/"
        try:
            with os.scandir(here) as entries:
                for item in entries:
                    if budget<=0 or time.monotonic()>=deadline:
                        partial=True
                        break
                    budget-=1
                    name=item.name
                    if item.is_dir(follow_symlinks=False):
                        if name in ignore and here!=folder: continue
                        child=here/name
                        if child==current or name in ("docs","screenshots"):
                            pending.appendleft(child)
                        else:
                            pending.append(child)
                        continue
                    if not item.is_file(follow_symlinks=False): continue
                    names.append(prefix+name)
        except OSError:
            skipped+=1
        if time.monotonic()>=deadline: partial=True
    return dict(folder=str(folder),names=names,partial=partial,skipped=skipped)

if op == "root":
    print(json.dumps(str(project(base))))
elif op == "index":
    import zlib
    sys.stdout.buffer.write(zlib.compress(json.dumps(index()).encode(),1))
elif op == "browse":
    entries = []
    with os.scandir(base) as scan:
        for item in scan:
            if item.name==".git": continue
            directory=item.is_dir(follow_symlinks=False)
            if directory or item.is_file(follow_symlinks=False):
                entries.append([item.name,directory])
            if len(entries)>500: break
    entries.sort(key=lambda row:(not row[1],row[0].casefold()))
    print(json.dumps(dict(rows=entries[:500],limited=len(entries)>500)))
elif op == "archive":
    paths = json.loads(extra)
    def regular(item):
        if ".git" in Path(item.name).parts: return None
        # Send each hard-linked file as ordinary bytes.
        tar.inodes.clear()
        if item.isfile() or item.isdir(): return item
        return None
    with tarfile.open(fileobj=sys.stdout.buffer,mode="w|",dereference=False) as tar:
        for i,raw in enumerate(paths):
            p = Path(raw).expanduser()
            if not p.is_absolute(): p = base / p
            if p.is_symlink() or not (p.is_file() or p.is_dir()):
                raise ValueError("Not a regular file or folder: "+str(p))
            if p.is_dir() and query=="quick":
                raise ValueError("Use the browser to select folders explicitly")
            tar.inodes.clear()
            tar.add(p,arcname=str(i),filter=regular)
'''


def remote(target, op, folder, query="", extra=""):
    return command(target, op, folder, query, extra, script=SCRIPT)


def state(job):
    if not re.fullmatch(r"[a-zA-Z0-9-]{6,60}", job):
        raise ValueError("Invalid download ID")
    folder = Path.home()/".cache/herdr-transfer/jobs"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    return folder/job


def batches(names):
    start = size = 0
    for i, name in enumerate(names):
        length = len(json.dumps(name))*2+2
        if size and size+length > 64000:
            yield start,names[start:i]
            start,size = i,0
        size += length
    yield start,names[start:]


def unpack_stream(args, stage, start, count, job, check, received):
    import threading
    allowed = {str(i):str(i+start) for i in range(count)}
    last = 0
    with tempfile.TemporaryFile() as errors, subprocess.Popen(
            args,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=errors) as proc:
        finished = threading.Event()
        def watch_cancel():
            while not finished.wait(.25):
                if job.with_suffix(".cancel").exists():
                    proc.kill()
                    return
        watcher = threading.Thread(target=watch_cancel,daemon=True)
        watcher.start()
        try:
            try:
                with tarfile.open(fileobj=proc.stdout,mode="r|",bufsize=256*1024) as archive:
                    for member in archive:
                        check()
                        parts = Path(member.name).parts
                        if not parts or parts[0] not in allowed or ".." in parts:
                            raise ValueError("Invalid archive path")
                        path = stage.joinpath(allowed[parts[0]],*parts[1:])
                        if member.isdir():
                            path.mkdir(parents=True,exist_ok=True)
                        elif member.isfile():
                            path.parent.mkdir(parents=True,exist_ok=True)
                            with archive.extractfile(member) as src, path.open("xb") as out:
                                while block := src.read(1024*1024):
                                    out.write(block)
                                    received += len(block)
                                    if time.monotonic()-last>.25:
                                        check()
                                        job.write_text(str(received))
                                        last=time.monotonic()
                        else:
                            raise ValueError("Unexpected archive entry")
                # Consume tar padding before waiting so a writer cannot block.
                while proc.stdout.read(65536):
                    check()
            except tarfile.TarError as exc:
                check()
                errors.seek(0)
                raise ValueError(errors.read().decode(errors="replace")[-350:] or "Incomplete download") from exc
            code=proc.wait()
            check()
            if code:
                errors.seek(0)
                raise ValueError(errors.read().decode(errors="replace")[-350:] or "Download failed")
            return received
        finally:
            finished.set()
            watcher.join()
            if proc.poll() is None:
                proc.kill()


def receive(req, job):
    names = req["files"]
    if not names:
        raise ValueError("Select files or folders")
    if req.get("name") and len(names)!=1:
        raise ValueError("Save As requires one selection")
    dest = Path(req["dest"]).expanduser()
    if not dest.is_absolute():
        raise ValueError("Choose an absolute local folder")
    dest.mkdir(parents=True,exist_ok=True)
    outputs = []
    for raw in names:
        name = req.get("name") or Path(raw).name
        if name in ("", ".", "..") or "/" in name or any(ord(c)<32 for c in name):
            raise ValueError("Invalid filename")
        out = dest/name
        if os.path.lexists(out) or out in outputs:
            hint = "Edit Save As or choose another folder." if len(names)==1 else "Select this item alone to rename it, or choose another folder."
            raise ValueError("Name already in use: "+name+". "+hint)
        outputs.append(out)
    cancel = job.with_suffix(".cancel")
    def check():
        if cancel.exists():
            raise ValueError("Download cancelled")
    with tempfile.TemporaryDirectory(dir=dest) as tmp:
        stage = Path(tmp)
        received = 0
        # Bound the size of each command line independently of the selection count.
        for start, batch in batches(names):
            check()
            if req["target"].startswith("machine:"):
                for index, name in enumerate(batch,start):
                    check()
                    raw=name if name.startswith(("/","~/")) else str(Path(req["root"])/name)
                    def report(offset):
                        check()
                        job.write_text(str(received+offset))
                    length=machine_download(req["target"],raw,stage/str(index),report,not req.get("quick"))
                    if length is None:
                        raise ValueError("Use the browser to select folders explicitly")
                    received+=length
                continue
            args = remote(req["target"],"archive",req["root"],"quick" if req.get("quick") else "",json.dumps(batch))
            received = unpack_stream(args,stage,start,len(batch),job,check,received)
        check()
        for i, out in enumerate(outputs):
            if not (stage/str(i)).exists():
                raise ValueError("Incomplete transfer")
        # Linux renameat2 with RENAME_NOREPLACE protects even empty existing folders.
        import ctypes
        rename = ctypes.CDLL(None,use_errno=True).renameat2
        for i, out in enumerate(outputs):
            if rename(-100,os.fsencode(stage/str(i)),-100,os.fsencode(out),1):
                raise OSError(ctypes.get_errno(),os.strerror(ctypes.get_errno()),str(out))
    return list(map(str,outputs))


def score(needle, path):
    name = path.rsplit("/",1)[-1]
    if path==needle or name==needle: return 0
    n, f, p = needle.casefold(), name.casefold(), path.casefold()
    if n==f or n==p or p.endswith("/"+n): return 1
    if n in f: return 2
    if n in p: return 3
    words = n.split()
    if all(w in f for w in words): return 4
    if all(w in p for w in words): return 5
    # Reward consecutive letters and shorter gaps within the filename first.
    compact = "".join(words)
    for offset, text in ((6,f),(8,p)):
        pos = -1
        gaps = 0
        for ch in compact:
            next_pos = text.find(ch,pos+1)
            if next_pos<0: break
            if pos>=0: gaps += next_pos-pos-1
            pos = next_pos
        else: return offset + gaps/(len(text)+1)
    return None

def cache_path(target, base):
    import hashlib
    group = str(base).strip()
    marker = "/.claude/worktrees"
    if marker+"/" in group:
        group=group.split(marker+"/",1)[0]+marker
    key=hashlib.sha256(json.dumps([target,group]).encode()).hexdigest()
    return Path.home()/".cache/herdr-transfer/filenames"/key


def refresh(req):
    import zlib
    args=remote(req["target"],"index",req["root"])
    try:
        proc=subprocess.run(args,stdin=subprocess.DEVNULL,capture_output=True,timeout=9)
    except subprocess.TimeoutExpired:
        raise ValueError("Refresh timed out. Check the server connection.")
    if proc.returncode:
        raise ValueError(proc.stderr.decode(errors="replace").strip()[-240:] or "Refresh failed")
    raw=proc.stdout
    data=json.loads(zlib.decompress(raw))
    for base in {req["root"],data["folder"]}:
        cache=cache_path(req["target"],base)
        cache.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=cache.parent,delete=False) as f:
            f.write(raw)
        os.replace(f.name,cache)
    return dict(count=len(data["names"]),partial=data["partial"],skipped=data["skipped"])


def find_local(req):
    import heapq, zlib
    needle=req["query"].strip()
    def direct(file):
        path=Path(file)
        root=path.parent
        for p in path.parents:
            if p.parent.name=="worktrees" and p.parent.parent.name==".claude":
                root=p
                break
        return dict(root=str(root),folder=str(path.parent),rows=[[path.name,False]],
                    exact=str(file),limited=False)
    if needle.startswith(("/","~/")):
        return direct(needle)
    if not needle or ".." in Path(needle).parts:
        raise ValueError("Use a filename or a project-relative path")
    cache=cache_path(req["target"],req["root"])
    if not cache.exists():
        raise ValueError("No local file list yet. Click Refresh files once to load worktree names.")
    data=json.loads(zlib.decompress(cache.read_bytes()))
    folder=Path(data["folder"])
    base=Path(req["root"].strip())
    active=base.relative_to(folder).parts[0]+"/" if folder in base.parents else ""
    needle=str(Path(needle))
    if "/" in needle:
        for prefix in (active,""):
            if prefix+needle in data["names"]:
                return direct(folder/(prefix+needle))
    exact=[rel for rel in data["names"] if rel==needle or rel.endswith("/"+needle)]
    if len(exact)==1 and not data["skipped"] and not data["partial"]:
        return direct(folder/exact[0])
    if exact:
        ranked=sorted(exact,key=lambda rel:(not rel.startswith(active),len(rel),rel))
    else:
        def matches():
            for rel in data["names"]:
                rank=score(needle,rel)
                if rank is not None:
                    yield (rank,not rel.startswith(active),len(rel),rel)
        ranked=[entry[-1] for entry in heapq.nsmallest(101,matches())]
    return dict(root=str(folder),folder=str(folder),rows=[[rel,False] for rel in ranked[:100]],
                limited=len(ranked)>100,skipped=data["skipped"],duplicates=len(exact),
                partial=data["partial"],age=int(time.time()-cache.stat().st_mtime))


def perform(req):
    op = req["op"]
    if op=="index":
        return refresh(req)
    if op=="find" or (op=="browse" and req.get("query")):
        return find_local(req)
    if op in ("root","browse"):
        return json.loads(call(remote(req["target"],op,req["root"],req.get("query",""))))
    job = state(req["job"])
    if op == "cancel":
        job.with_suffix(".cancel").touch()
        return True
    if op == "progress":
        return int(job.read_text() or 0) if job.exists() else 0
    if op != "download":
        raise ValueError("Unknown action")
    os.umask(0o077)
    try:
        return receive(req,job)
    finally:
        job.unlink(missing_ok=True)
        job.with_suffix(".cancel").unlink(missing_ok=True)


if __name__ == "__main__":
    try:
        print(json.dumps(perform(json.loads(sys.argv[1]))))
    except Exception as error:
        sys.exit(str(error))
