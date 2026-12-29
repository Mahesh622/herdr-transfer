"""Build the shareable ZIP from an explicit list of release files."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

base = Path(__file__).resolve().parent
files = ["README.md","install.py","stop_searches.py","transfer/bridge.py","transfer/download.py","transfer/worker.py"]
for mod in ["transfer","transfer-download","transfer-fetch","transfer-quick"]:
    files.extend([mod+"/main.js",mod+"/mod.json"])
output = base.parent/"herdr-transfer.zip"
with ZipFile(output,"w",compression=ZIP_DEFLATED) as z:
    for name in files:
        path = base/name
        if not path.resolve().is_relative_to(base):
            raise ValueError(name)
        z.write(path,"herdr-transfer/"+name)
print(output)
