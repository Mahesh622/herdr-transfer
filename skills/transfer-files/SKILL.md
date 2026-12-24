---
name: transfer-files
description: Copy or sync files and folders between this computer and a remote Herdr or SSH machine. Use when asked to send, push, upload, pull, fetch, download or sync files "to the server", "from the remote machine", "here to there" or "there to here".
---

# Transfer files

Run the script that sits next to this file. It uses rsync, so only what is missing or changed is sent.

```sh
python3 ${CLAUDE_SKILL_DIR}/scripts/sync.py push SOURCE... DEST_FOLDER --machine NAME
python3 ${CLAUDE_SKILL_DIR}/scripts/sync.py pull SOURCE... DEST_FOLDER --machine NAME
```

- `push` goes from this computer to the machine. `pull` comes back.
- The last path is always the destination **folder**. It is created if needed.
- A source folder `project` arrives as `DEST/project`. `project/` sends only its contents.
- `--machine` is a Herdr machine name (`hc machine ls`) or an SSH host. It can be left out when exactly one Herdr machine is connected. With several, ask which one unless the user already said.

## Choose the mode

- `--mode copy` (default): adds new files. Existing files are left as they are.
- `--mode sync`: also overwrites files that differ, including newer ones at the destination. Run it with `--dry-run` first, show what would change, and only then run it for real if the user wants that.

Nothing is ever deleted in either mode.

Some machines allow only one shared folder. Paths there are relative to it: use `.` as the destination for its top level.

## Efficient use

- Send only what the task needs, not the whole project.
- For a source tree add `--exclude=.git --exclude=node_modules --exclude=.venv`.
- Do not send secrets (`.env`, keys, credential files) unless the user asks for that file.

## Report

In the output, lines starting `<f` or `>f` are transferred files. Say how many went, where they went, and what was skipped. A `copy` run that transfers nothing usually means the files already exist there.

SSH must work with a key and an already trusted host. If it fails, show the error; do not turn off host key checking.
