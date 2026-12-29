"""Opt-in real disk transfer test. Temporary files are removed on exit."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time

def digest(path):
    h=hashlib.sha256()
    with path.open("rb") as stream:
        while block:=stream.read(4*1024**2):
            h.update(block)
    return h.digest()

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--gib", type=int, default=5)
    parser.add_argument("--folder", type=Path, default=Path.cwd())
    parser.add_argument("--simulate-hc",action="store_true",help="Run hc commands on isolated local subprocesses")
    args=parser.parse_args()
    if args.gib<1: parser.error("Use a positive GiB value")
    size=args.gib*1024**3+137
    if shutil.disk_usage(args.folder).free < size*3+1024**3:
        parser.error("Need free space for three files plus 1 GiB")
    with tempfile.TemporaryDirectory(dir=args.folder,prefix=".transfer-stress-") as work:
        root=Path(work).resolve()
        os.environ["HOME"]=str(root)
        sys.path.insert(0,str(Path(__file__).resolve().parent/"transfer"))
        import worker
        target="local"
        if args.simulate_hc:
            hc=root/"hc"
            hc.write_text("#!/bin/sh\nset -eu\n[ \"$3\" = stress ] || exit 1\nwhile [ \"$1\" != -- ]; do shift; done\nshift\nexec \"$@\"\n")
            hc.chmod(0o700)
            os.environ["PATH"]=str(root)+":"+os.environ["PATH"]
            target="machine:stress"
        def execute(kind, req):
            reply=worker.run(req,kind)
            while isinstance(reply,dict) and "pending" in reply:
                reply=worker.run({"resume":reply["pending"]},kind)
            return reply
        src=root/"test data.bin"
        expected=hashlib.sha256()
        with src.open("wb") as stream:
            while stream.tell()<size:
                block=os.urandom(min(size-stream.tell(),4*1024**2))
                stream.write(block)
                expected.update(block)
        print("Source",size,"bytes",expected.hexdigest(),flush=True)
        start=time.monotonic()
        saved=execute("bridge",dict(op="files",target=target,dir=str(root/"uploaded"),files=[str(src)]))
        print("Uploaded in",round(time.monotonic()-start,2),"s",flush=True)
        start=time.monotonic()
        output=execute("download",dict(op="download",job="stress-test",target=target,
             root=str(root),files=saved,dest=str(root/"downloaded")))
        print("Downloaded in",round(time.monotonic()-start,2),"s",flush=True)
        for name in saved+output:
            if digest(Path(name))!=expected.digest(): raise ValueError("Checksum mismatch")
        print("Both SHA-256 checks passed",flush=True)

if __name__=="__main__":
    main()
