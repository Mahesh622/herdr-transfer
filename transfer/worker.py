"""Run large jobs independently of Herdr's per-command timeout."""
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import threading
import time

def run(req, kind, wait=15):
    folder=Path.home()/".cache/herdr-transfer/workers"
    folder.mkdir(mode=0o700,parents=True,exist_ok=True)
    if "resume" in req:
        token=req["resume"]
        if not re.fullmatch("[a-f0-9]{32}",token): raise ValueError("Invalid transfer ID")
        job=folder/token
    else:
        token=secrets.token_hex(16)
        job=folder/token
        job.mkdir(mode=0o700)
        (job/"request").write_text(json.dumps(req))
        proc=subprocess.Popen([sys.executable,__file__,"work",kind,str(job)],
                              stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL,start_new_session=True)
        (job/"pid").write_text(str(proc.pid))
        threading.Thread(target=proc.wait,daemon=True).start()
    end=time.monotonic()+wait
    while not (job/"result").exists():
        if "resume" not in req and proc.returncode is not None:
            if (job/"result").exists(): break
            raise RuntimeError("Transfer worker stopped unexpectedly")
        if "resume" in req:
            try: os.kill(int((job/"pid").read_text()),0)
            except ProcessLookupError:
                if (job/"result").exists(): break
                raise RuntimeError("Transfer worker is no longer running")
        if time.monotonic()>=end: return {"pending":token}
        time.sleep(.08)
    data=json.loads((job/"result").read_text())
    for name in ("result","pid","request"):
        (job/name).unlink(missing_ok=True)
    job.rmdir()
    if "error" in data: raise ValueError(data["error"])
    return data["value"]

def work(kind,job):
    try:
        if kind=="download":
            from download import perform
        else:
            from bridge import perform
        req=json.loads((job/"request").read_text())
        (job/"request").unlink()
        result={"value":perform(req)}
    except Exception as e:
        result={"error":str(e) or "Transfer failed"}
    (job/"out").write_text(json.dumps(result))
    (job/"out").replace(job/"result")

if __name__=="__main__":
    os.umask(0o077)
    if sys.argv[1]=="work":
        work(sys.argv[2],Path(sys.argv[3]))
    else:
        try: print(json.dumps(run(json.loads(sys.argv[1]),sys.argv[2])))
        except Exception as e: sys.exit(str(e))
