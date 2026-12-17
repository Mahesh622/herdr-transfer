import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from transfer import bridge as b


class TransferTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        env = patch.dict("os.environ", {"HOME":str(self.root)})
        env.start()
        self.addCleanup(env.stop)
        self.req = dict(op="clip", dir=str(self.root/"save"),target="local")

    def clip(self, mime, payload, name=""):
        real = b.call
        def run(args, source=None, output=subprocess.PIPE):
            if args[0] != "wl-paste":
                return real(args,source,output)
            if args[1] == "--list-types":
                return mime.encode()
            if output == subprocess.PIPE:
                return payload
            output.write(payload)
        with patch.object(b,"call",run):
            return [Path(p) for p in b.perform(dict(self.req,name=name))]

    def test_image_and_collision(self):
        data = bytes(range(256))*1000
        saved, = self.clip("image/png",data,"screen.png")
        with self.assertRaisesRegex(ValueError,"File exists"):
            self.clip("image/png",b"new","screen.png")
        self.assertEqual(saved.read_bytes(),data)
        self.assertEqual(saved.stat().st_mode & 0o777,0o600)

    def test_text(self):
        saved, = self.clip("text/plain",b"line\n")
        self.assertEqual(saved.suffix,".txt")
        self.assertEqual(saved.read_bytes(),b"line\n")

    def test_multiple(self):
        files = [self.root/"a b",self.root/"z"]
        for f in files:
            f.write_text(f.name)
        result = self.clip("text/uri-list","\r\n".join(f.as_uri() for f in files).encode())
        self.assertEqual([p.read_text() for p in result],["a b","z"])
        listing = b.perform(dict(self.req,op="list"))
        self.assertEqual(listing["rows"],[["a b",False],["z",False]])

    def test_invalid_name(self):
        with self.assertRaises(ValueError):
            self.clip("text/plain",b"bad","../outside")

    def test_remote_roundtrip(self):
        # Run the actual remote Python protocol on a local subprocess.
        real = b.command
        def cmd(target,*args):
            argv = real(target,*args)
            if target.startswith("machine:"):
                return argv[argv.index("--")+1:]
            return argv
        src = self.root/"src"
        src.write_bytes(bytes(range(256))*512)
        with patch.object(b,"command",cmd):
            remote = b.copy("local",str(src),"machine:test",str(self.root/"remote"))
            dest = b.copy("machine:test",remote,"local",str(self.root/"copy"))
        self.assertEqual(Path(dest).read_bytes(),src.read_bytes())

    def test_truncation(self):
        target = self.root/"incomplete"
        p = subprocess.run(b.command("local","put",str(target),20),input=b"x",capture_output=True)
        self.assertNotEqual(p.returncode,0)
        self.assertFalse(target.exists())

    def test_ssh(self):
        with self.assertRaises(ValueError):
            b.command("ssh:-bad","list","~")
        argv = b.command("ssh:user@host","list","~/a b")
        self.assertIn("-oStrictHostKeyChecking=yes",argv)
        self.assertEqual(b.shlex.split(argv[-1])[-3],"~/a b")

    def test_linked_checkout(self):
        def git(*args):
            subprocess.run(["git","-C",str(self.root),*args],check=True,capture_output=True)
        git("init")
        git("-c","user.name=Test","-c","user.email=test@example.org","commit","--allow-empty","-m","init")
        checkout = self.root/"linked checkout"
        git("worktree","add","--detach",str(checkout))
        nested = checkout/"src"
        nested.mkdir()
        req = dict(target="local",dir=str(nested))
        for op in ["worktree","root"]:
            self.assertEqual(b.perform(dict(req,op=op))["path"],str(checkout))
        self.assertIn(["src",True],b.perform(dict(req,op="worktree"))["rows"])
        self.req.update(root=str(checkout),dir=str(checkout/"docs/screenshots"))
        image, = self.clip("image/png",b"img","clip.png")
        self.assertEqual(image,checkout/"docs/screenshots/clip.png")
        (checkout/"escape").symlink_to(self.root)
        self.req.update(dir=str(checkout/"escape"))
        with self.assertRaisesRegex(ValueError,"outside the worktree"):
            self.clip("image/png",b"img","outside.png")
        self.assertFalse((self.root/"outside.png").exists())

    def test_quick_paste_preference(self):
        self.req.update(cwd=str(self.root),folders={str(self.root):"docs/screenshots"})
        path, = self.clip("image/png",b"image")
        self.assertEqual(path.parent,self.root/"docs/screenshots")

    def test_cache_confirmation(self):
        import os
        with patch.dict(os.environ, {"HOME":str(self.root)}):
            cache = self.root/".cache/herdr-uploads"
            cache.mkdir(parents=True)
            clip = cache/"clip-20261215-120000-123abc.png"
            clip.write_bytes(b"old")
            saved = cache/"keep.png"
            saved.write_bytes(b"keep")
            link = cache/"clip-20261215-120001-123abc.png"
            link.symlink_to(saved)
            outside = self.root/"docs"/clip.name
            outside.parent.mkdir()
            outside.write_bytes(b"worktree")
            req = dict(target="local",dir=str(outside.parent))
            preview = b.perform(dict(req,op="cache-preview"))
            self.assertEqual(preview["count"],1)
            self.assertTrue(clip.exists())
            clip.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError,"Cache changed"):
                b.perform(dict(req,op="cache-clear",token=preview["token"]))
            preview = b.perform(dict(req,op="cache-preview"))
            b.perform(dict(req,op="cache-clear",token=preview["token"]))
            self.assertFalse(clip.exists())
            self.assertTrue(link.is_symlink())
            self.assertTrue(saved.exists() and outside.exists())
            self.assertEqual(b.perform(dict(req,op="cache-preview"))["count"],0)

    def test_repeated_excel_upload(self):
        import os
        with patch.dict(os.environ,{"HOME":str(self.root)}):
            self.req["dir"]="~/.cache/herdr-uploads"
            book=self.root/"example-workbook.xlsx"
            first=b"PK\x03\x04old"
            book.write_bytes(first)
            saved,=self.clip("text/uri-list",book.as_uri().encode())
            book.write_bytes(b"PK\x03\x04updated")
            next_file,=self.clip("text/uri-list",book.as_uri().encode())
            self.assertEqual(next_file.name,book.stem+"-2.xlsx")
            self.assertEqual(saved.read_bytes(),first)
            self.assertEqual(next_file.read_bytes(),book.read_bytes())
            with self.assertRaisesRegex(ValueError,"File exists"):
                self.clip("text/uri-list",book.as_uri().encode(),name=book.name)
            self.assertEqual(sorted(saved.parent.iterdir()),sorted([saved,next_file]))

    def test_recent_cache_picker(self):
        import os
        with patch.dict(os.environ,{"HOME":str(self.root)}):
            cache=self.root/".cache/herdr-uploads"
            self.assertEqual(b.perform(dict(op="recent",target="local")),[])
            cache.mkdir(parents=True)
            first=cache/"report.xls"
            second=cache/"report-2.xlsx"
            first.touch()
            os.utime(first,(100,100))
            second.touch()
            (cache/"link").symlink_to(first)
            (cache/"folder").mkdir()
            self.assertEqual(b.perform(dict(op="recent",target="local")),[str(second),str(first)])

    def test_upload_lock(self):
        import os,fcntl
        with patch.dict(os.environ,{"HOME":str(self.root)}):
            folder=self.root/".cache/herdr-transfer"
            folder.mkdir(parents=True)
            with (folder/"upload.lock").open("a") as lock:
                fcntl.flock(lock,fcntl.LOCK_EX)
                with self.assertRaisesRegex(ValueError,"already running"):
                    b.perform(self.req)
            self.clip("text/plain",b"released")
