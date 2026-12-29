import sys
sys.path.insert(0, "transfer")
import bridge

bridge.ssh_target = lambda name: "user@host" if name == "box" else None
for action in ("get", "archive"):
    assert bridge.command("machine:box", action, "/f")[0] == "ssh"
    # No SSH address: stay on Herdr's transport.
    assert bridge.command("machine:other", action, "/f")[0] == "hc"
assert bridge.command("machine:box", "list", "/f")[0] == "hc"
assert bridge.command("machine:box", "put", "/f")[0] == "hc"
print("large download routing passed")
