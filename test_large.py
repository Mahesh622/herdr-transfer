"""Integration tests with an isolated local stand-in for hc exec."""
import hashlib
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent/"transfer"))
import bridge
import worker
import download


class LargeTransfers(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        env=patch.dict(os.environ,{"HOME":tmp.name,"PATH":tmp.name+":"+os.environ["PATH"]})
        env.start()
        self.addCleanup(env.stop)
        hc=self.root/"hc"
        hc.write_text("""#!/bin/sh
set -eu
[ "$1" = exec ] && [ "$3" = test ] || exit 1
while [ "$1" != -- ]; do shift; done
shift
exec "$@"
""")
        hc.chmod(0o700)
        self.dest=self.root/"out"

    def job(self,req,kind):
        response=worker.run(req,kind,wait=0)
        self.assertIn("pending",response)
        return worker.run({"resume":response["pending"]},kind,wait=30)

    def test_worker_native_large(self):
        path=self.root/"binary data"
        data=os.urandom(bridge.CHUNK*16+137)
        path.write_bytes(data)
        uploaded=self.job(dict(op="files",files=[str(path)],target="machine:test",dir=str(self.root/"remote")),"bridge")
        results=self.job(dict(op="download",target="machine:test",root="~",job="native-test",
                              files=uploaded,dest=str(self.dest)),"download")
        for f in uploaded+results:
            self.assertEqual(hashlib.sha256(Path(f).read_bytes()).digest(),hashlib.sha256(data).digest())
        self.assertFalse(list((self.root/"remote").glob("*.part")))

    def test_folder_native(self):
        tree=self.root/"folder"
        (tree/"sub").mkdir(parents=True)
        (tree/"sub/empty").touch()
        (tree/"a").write_bytes(b"hello")
        (tree/"link").symlink_to(tree/"a")
        self.job(dict(op="download",target="machine:test",root="~",job="folder-test",
                      files=[str(tree)],dest=str(self.dest)),"download")
        self.assertEqual((self.dest/"folder/a").read_bytes(),b"hello")
        self.assertTrue((self.dest/"folder/sub/empty").is_file())
        self.assertFalse((self.dest/"folder/link").exists())

    def test_over_500_selected(self):
        paths=[]
        for i in range(1001):
            path=self.root/("example-"+"a"*40+str(i))
            path.write_text(str(i))
            paths.append(str(path))
        download.perform(dict(op="download",target="local",root="~",job="large-batch",
                              files=paths,dest=str(self.dest)))
        self.assertEqual(len(list(self.dest.iterdir())),1001)
        self.assertTrue(all((self.dest/Path(p).name).read_text()==str(i) for i,p in enumerate(paths)))

    def test_cancel_between_chunks(self):
        src=self.root/"a"
        src.write_bytes(b"hello")
        token=download.state("cancel-test")
        def cancel(progress):
            if progress: token.with_suffix(".cancel").touch()
        original=download.machine_download
        def interrupt(target,path,out,report,folders):
            return original(target,path,out,lambda n:(cancel(n),report(n)),folders)
        with patch.object(download,"machine_download",interrupt), patch.object(bridge,"CHUNK",2):
            with self.assertRaisesRegex(ValueError,"cancelled"):
                download.perform(dict(op="download",target="machine:test",root="~",job="cancel-test",
                                      files=[str(src)],dest=str(self.dest)))
        self.assertFalse(list(self.dest.iterdir()))
