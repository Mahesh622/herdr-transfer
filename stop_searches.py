"""Stop only this user's Herdr Transfer file searches on the saved Herdr SSH machine."""
import json
from pathlib import Path
import subprocess
import sys

CHECK = r'''
import os, signal, time
from pathlib import Path
def identify(pid):
    entry=Path("/proc")/str(pid)
    try:
        if entry.stat().st_uid != os.getuid(): return None
        fields=(entry/"stat").read_bytes().rsplit(b") ",1)[1].split()
        args=(entry/"cmdline").read_bytes().split(b"\0")
        if len(args)<7 or args[1]!=b"-c" or args[3] not in (b"find",b"index",b"browse"): return None
        if not args[0].split(b"/")[-1].startswith(b"python"): return None
        if b"op, raw, query, extra = sys.argv[1:]" not in args[2] or b'elif op == "archive":' not in args[2]: return None
        if args[3]==b"browse" and not args[5]: return None
        return (pid,fields[19]),fields[0].decode()
    except (FileNotFoundError,ProcessLookupError,PermissionError):
        return None

def searches():
    found={}
    for entry in Path("/proc").glob("[0-9]*"):
        info=identify(int(entry.name))
        if info: found[info[0]]=info[1]
    return found

def send(key, sig):
    pid=key[0]
    fd=None
    try:
        if hasattr(os,"pidfd_open") and hasattr(signal,"pidfd_send_signal"):
            try: fd=os.pidfd_open(pid)
            except OSError: pass
        current=identify(pid)
        if not current or current[0]!=key: return
        if fd is None: os.kill(pid,sig)
        else: signal.pidfd_send_signal(fd,sig)
        print("Sent",sig.name,"to Transfer search",pid,flush=True)
    except ProcessLookupError:
        pass
    finally:
        if fd is not None: os.close(fd)

def wait_for_exit(keys, seconds):
    deadline=time.monotonic()+seconds
    while keys:
        keys={key for key in keys if (identify(key[0]) or (None,))[0]==key}
        if time.monotonic()>=deadline: break
        if keys: time.sleep(.1)
    return keys

if not Path("/proc/self/cmdline").exists(): raise SystemExit("Cannot verify processes without Linux /proc")
original=set(searches())
for key in original: send(key,signal.SIGTERM)
pending=wait_for_exit(original,2)
for key in pending: send(key,signal.SIGKILL)
wait_for_exit(pending,3)
remaining=searches()
for key,state in remaining.items():
    detail="new search" if key not in original else "still present"
    if state=="D": detail+=" in uninterruptible wait, typically I/O. Signals may take effect only after the wait ends."
    print("PID",key[0],"state",state,detail,flush=True)
if remaining: raise SystemExit("Some Transfer searches remain. See process states above.")
print("No active Transfer searches found for this user.")
'''

if __name__=="__main__":
    machines=json.loads((Path.home()/".local/state/herdr-core/default/machines.json").read_text())
    if len(sys.argv)>1:
        machines=[m for m in machines if m["name"]==sys.argv[1]]
    if len(machines)!=1:
        sys.exit("Specify a single Herdr machine name.")
    result=subprocess.run(["hc","exec","--on",machines[0]["name"],"--timeout","10","--","python3","-c",CHECK])
    sys.exit(result.returncode)
