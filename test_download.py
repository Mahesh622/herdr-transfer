import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parent/"transfer"))
import download as d


class Downloads(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        home=Path(tmp.name)
        env=patch.dict(os.environ,{"HOME":str(home)})
        env.start()
        self.addCleanup(env.stop)
        self.base=home/"work tree"
        self.dest=home/"downloads"
        self.folder=self.base/"docs"
        self.folder.mkdir(parents=True)
        self.file=self.folder/"test 'file'.pdf"
        self.file.write_bytes(bytes(range(256))*1024)
        self.req=dict(target="local",root=str(self.base),dest=str(self.dest),
                      job="download-1",op="download",files=[str(self.file)])

    def run_req(self,**args):
        return d.perform(dict(self.req,**args))

    def test_quick(self):
        paths=self.run_req(files=["docs/"+self.file.name],quick=True)
        self.assertEqual(Path(paths[0]).read_bytes(),self.file.read_bytes())
        with self.assertRaisesRegex(ValueError,"already in use"):
            self.run_req()
        self.run_req(name="renamed.pdf")
        self.assertEqual((self.dest/"renamed.pdf").read_bytes(),self.file.read_bytes())

    def test_folder(self):
        (self.folder/"link").symlink_to(self.file)
        (self.folder/"empty").mkdir()
        other=self.base/"another"
        other.write_text("two")
        self.run_req(files=[str(self.folder),str(other)])
        self.assertTrue((self.dest/"docs/empty").is_dir())
        self.assertFalse(os.path.lexists(self.dest/"docs/link"))
        self.assertEqual((self.dest/"docs"/self.file.name).read_bytes(),self.file.read_bytes())
        self.assertEqual((self.dest/"another").read_text(),"two")

    def test_cancel(self):
        self.run_req(op="cancel")
        with self.assertRaisesRegex(ValueError,"cancelled"):
            self.run_req()
        self.assertFalse(list(self.dest.iterdir()))

    def test_bad_paths(self):
        with self.assertRaisesRegex(ValueError,"Invalid filename"):
            self.run_req(name="../outside")
        with self.assertRaisesRegex(ValueError,"browser"):
            self.run_req(files=[str(self.folder)],quick=True)
        with self.assertRaises(ValueError):
            self.run_req(files=[str(self.file),str(self.base/"missing")])
        self.assertFalse(list(self.dest.iterdir()))

    def test_find(self):
        with self.assertRaisesRegex(ValueError,"No .claude/worktrees"):
            self.run_req(op="index")
        with self.assertRaisesRegex(ValueError,"No local file list"):
            self.run_req(op="find",query="test.pdf")
        trees=self.base/".claude/worktrees"
        docs=trees/"active/docs"
        docs.mkdir(parents=True)
        (docs/self.file.name).write_bytes(b"ok")
        for name in ("node_modules","build",".git",".venv"):
            hidden=trees/"active"/name
            hidden.mkdir()
            (hidden/"skip.pdf").touch()
        (trees/"linked").symlink_to(self.folder)
        self.run_req(op="index")
        for op in ("find","browse"):
            self.assertEqual(self.run_req(op=op,query=".PDF")["rows"],[["active/docs/"+self.file.name,False]])
        self.assertEqual(self.run_req(op="find",query=str(self.file))["exact"],str(self.file))
        with patch.object(d,"SCRIPT",d.SCRIPT.replace("budget = 30000","budget = 1")):
            self.run_req(op="index")
            partial=self.run_req(op="find",query=self.file.name)
            self.assertTrue(partial["partial"])
            self.assertNotIn("exact",partial)

    def test_ssh(self):
        import shlex
        original=d.command
        def ssh(*args,**kwargs):
            return shlex.split(original(*args,**kwargs)[-1])
        with patch.object(d,"command",ssh):
            self.run_req(target="ssh:user@host")
        self.assertEqual((self.dest/self.file.name).read_bytes(),self.file.read_bytes())

    def test_spreadsheet_across_worktrees(self):
        import subprocess
        trees = self.base/".claude/worktrees"
        active = trees/"other-checkout"
        target = trees/"example-feature"
        for path in (active,target):
            path.mkdir(parents=True)
            subprocess.run(["git","init","-q",str(path)],check=True)
        nested = active/"src"
        nested.mkdir()
        sheet = target/"docs/example-feature/sales-report-vs-monthly-budget-2026-12-10.xlsx"
        sheet.parent.mkdir(parents=True)
        sheet.write_bytes(b"example workbook")
        self.assertEqual(self.run_req(op="root",root=str(nested)),str(active))
        self.run_req(op="index",root=str(nested))
        for query in [sheet.name,str(sheet),"docs/example-feature/"+sheet.name]:
            data=self.run_req(op="find",root=str(nested)+"\n",query=query)
            self.assertEqual(data["exact"],str(sheet))
            self.assertEqual(data["root"],str(target))
        data=self.run_req(op="find",root=str(active/"missing"),query=str(sheet))
        self.run_req(op="download",root=data["root"],files=[data["exact"]],quick=True)
        self.assertEqual((self.dest/sheet.name).read_bytes(),sheet.read_bytes())
        for query in ["srvsmbxlsx","sales report xlsx","MONTHLY-BUDGET"]:
            result=self.run_req(op="find",root=str(nested),query=query)
            self.assertNotIn("exact",result)
            self.assertEqual(result["rows"][0][0],str(sheet.relative_to(trees)))
        (active/sheet.name).write_bytes(b"other workbook")
        self.run_req(op="index",root=str(nested))
        result=self.run_req(op="find",root=str(nested),query=sheet.name)
        self.assertNotIn("exact",result)
        self.assertEqual(result["duplicates"],2)
        self.assertEqual(result["rows"][0][0],"other-checkout/"+sheet.name)

    def test_git_root_ending_in_n(self):
        import subprocess
        path=self.base/"production"
        path.mkdir()
        subprocess.run(["git","init","-q",str(path)],check=True)
        self.assertEqual(self.run_req(op="root",root=str(path)),str(path))

    def test_no_server_calls_during_search(self):
        folder=self.base/".claude/worktrees/example"
        folder.mkdir(parents=True)
        (folder/"example.pdf").touch()
        self.run_req(op="index")
        with patch.object(d,"remote",side_effect=AssertionError("Unexpected remote access")):
            for q in ("example.pdf","exmpdf","other","/tmp/file.pdf"):
                self.run_req(op="find",query=q)
