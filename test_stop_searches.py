import subprocess
import sys
import unittest
from stop_searches import CHECK

class SearchStop(unittest.TestCase):
    def test_escalate_only_searches(self):
        script="""import time,sys,signal
op, raw, query, extra = sys.argv[1:]
if op=="find": signal.signal(signal.SIGTERM,signal.SIG_IGN)
elif op == "archive": pass
print("ready",flush=True)
time.sleep(20)"""
        processes=[]
        try:
            for op in ["find","index","archive","browse"]:
                child=subprocess.Popen([sys.executable,"-c",script,op,"~","",""],stdout=subprocess.PIPE)
                processes.append(child)
                self.assertEqual(child.stdout.readline(),b"ready\n")
            scoped=CHECK.replace('Path("/proc").glob("[0-9]*")','[Path("/proc")/str(i) for i in '+str([p.pid for p in processes])+']')
            self.assertNotIn('.glob(',scoped)
            res=subprocess.run([sys.executable,"-c",scoped],capture_output=True,timeout=8,check=True)
            self.assertIn(b"No active",res.stdout)
            self.assertEqual([p.poll() for p in processes],[-9,-15,None,None])
        finally:
            for p in processes:
                if p.poll() is None: p.kill()
                p.wait()
                p.stdout.close()
