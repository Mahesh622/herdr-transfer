# Transfer for Herdr

Move screenshots and files between a Linux desktop and remote Claude Code, Codex or shell sessions in Herdr.

## Install

Use Herdr Desktop on Linux with Wayland, Python 3.9+ on both machines, and wl-clipboard for clipboard uploads. Open Herdr once and make sure `herdr-app` is on your PATH. Use a connected Herdr machine with `hc` or an SSH host with working key authentication.

Extract the ZIP, open a terminal inside the extracted `herdr-transfer` folder and run the following as your regular user.

```sh
python3 install.py
```

| Shortcut | Action |
| --- | --- |
| Ctrl+Alt+Shift+V | Open Transfer and check the destination |
| Ctrl+Alt+V | Save clipboard contents and paste the reference |
| Ctrl+Alt+Shift+D | Browse server files and refresh the local filename list |
| Ctrl+Alt+D | Download a copied file path |

For a first test, open Transfer, verify the destination, copy a screenshot and choose **Save & paste**. Quick paste replaces the clipboard with the reference. Keep the extracted folder for updates or removal.

The installer checks the mod, copies it to Herdr's mods folder, backs up changed keybindings and installs four shortcuts. It stops on shortcut conflicts. Existing layouts and Ctrl+V stay intact.

## Downloads

Open **Ctrl+Alt+Shift+D**, verify the project and server, then press **Refresh files** once. Only this explicit action scans the server. It fetches a compressed list of filenames from .claude/worktrees and stores it privately under ~/.cache/herdr-transfer/filenames on this computer. New or removed files appear after the next manual refresh. There is no background refresh. Find and Ctrl+Alt+D filename matching run locally. A full path skips the list entirely. Browse and actual file transfers still contact the server.

To check for and stop older Transfer search jobs, run `python3 stop_searches.py` from the local terminal. This uses the sole configured Herdr machine by default. Supply a machine name as the first argument to choose one. It checks Linux processes owned by the connected account and excludes download and upload jobs.

- **Ctrl+Alt+D** downloads one copied file path from the focused Herdr machine or remembered SSH target. Absolute paths, ~/paths, Claude @ references and paths relative to the project root are supported. A full path works independently of the active checkout. A single exact filename match downloads automatically. Duplicates and fuzzy matches open a selection list. If no .claude/worktrees directory is available, set Project or supply an absolute file path. Absolute paths bypass search.
- **Ctrl+Alt+Shift+D** opens Downloads. Enter a server project folder and click Browse. Click a folder name to enter it, or its checkbox to select the whole directory. Paste a full path, filename, or abbreviated search into **Find file** and press Enter. Find returns up to 100 matches. Refresh reads names without reading file contents and skips symlinks and common dependency, build and cache directories. The scanner stops at 30,000 entries or roughly two seconds, excluding connection time. Partial searches require manual selection. Results show filenames and parent folders. The tab label is ignored. Select files across directories. Selecting one item shows **Save As** below **Save to**. If a name is taken, review the suggested numbered filename and click **Download** again. The local folder defaults to ~/Downloads and is remembered per server and resolved project root after success.
- For a manually opened SSH session, choose the SSH target in Transfer, reopen Change and click Remember for this space. Check the target when changing hosts. The Downloads button in Transfer uses the selected destination and Project path directly.
- Existing files are protected. Selected items need unique destination names. Recursive downloads skip links to other paths, special files and .git metadata. Keep the popup open and use Cancel to stop. The counter shows file bytes written to local staging. Downloads stream into the selected filesystem and are moved into place after validation.

## Reuse previous uploads

Open **Ctrl+Alt+Shift+V** and choose **Recent**. Filter by filename or directory, select one or more files and choose **Copy path** or **Paste**. This reuses existing paths without uploading again. **Choose files** opens the local file picker for new uploads.

Herdr stores the last 50 uploaded paths per destination locally. Opening the picker also lists up to 100 recent regular files directly in the destination upload cache. It does not scan worktrees. Older worktree uploads from before this update will only appear after you upload them again. A saved path may be stale if its file has been moved or deleted.

## Uploads

Press **Ctrl+Alt+V** in a terminal to save the clipboard and paste the resulting reference without Enter. Herdr briefly shows progress. Claude gets an @ prefix when detected. This replaces the clipboard with the generated reference. A focus change prevents insertion. Paths with spaces or parentheses are quoted automatically. Wait for the uploading and clipboard messages to finish. Repeating Ctrl+Alt+V while the quick popup is active is ignored.

Quick paste uses the native remote machine or a remembered destination for local terminals. Local Claude and Codex default to this computer. For other local terminals, including nested SSH, choose a destination once and open Change and press Remember for this space. Recheck this setting when changing SSH hosts in the same space. A saved worktree folder takes precedence over ~/.cache/herdr-uploads. Ctrl+V retains Herdr's existing behavior.

Open Transfer with **Ctrl+Alt+Shift+V** or find Transfer in the command palette.

1. Check the destination. Native Herdr machine spaces default to that machine. For SSH started inside a local terminal, use **Change**, enter an SSH config alias or user@host, then choose **Use SSH**. Reopen **Change** and select **Remember for this space**. This persists this choice for the space, including other tabs in it. Check it whenever switching hosts. Existing scp-select projects are also listed.
2. Copy a screenshot, files or plain text. Set the directory. Open **More** for Save As, Save only, worktree options and cache controls. Include the extension when naming a file. **Save only** saves without pasting. **Save & paste** also inserts the reference into the terminal. Both write the original bytes, without format conversion. A blank name generates a unique name for screenshots and text or preserves copied filenames. Files are private and existing paths are never replaced. Repeated automatic uploads to the cache keep both copies, for example report.xlsx and report-2.xlsx. Quick paste uses the new filename. Explicit Save As names and worktree files stay protected against duplicates. The default cache folder has no automatic cleanup.
3. **Copy path** copies the raw paths, one per line. **Paste** inserts references into the original terminal without Enter. Herdr automatically selects the @ prefix for Claude. For nested SSH, open **Change** and toggle **Paste format** if needed. A reference is plain prompt text and is not a guaranteed native image attachment. Use Ctrl+V for Herdr's built-in screenshot forwarding on native remote machines.
4. Alternatively drop local files onto the target or choose files. **Browse both** shows local and destination folders. Click a folder to enter it or a file to transfer immediately. Only regular files are supported. Listings show up to 500 entries. Keep the popup open during transfers. A batch can partly succeed.

The bridge needs Python 3 on both ends, wl-paste on Wayland, and either hc for Herdr machines or OpenSSH with a trusted key and noninteractive login. It runs a small Python helper over the connection. SFTP-only servers and password prompts are unsupported. The local worker continues beyond an individual UI call. Each native hc command has a ten-minute timeout. If interrupted, check the destination before retrying.

## Large transfers

There is no application file-size ceiling or overall transfer timer. Native Herdr machine transfers use 4 MiB blocks for large files. Direct SSH and local transfers stream through subprocesses. Available disk space, connection failures, per-command timeouts and operating system limits still apply. Folder listings display up to 500 entries. Long lists of selected paths must fit in the platform command-line argument limit.

Closing the popup can leave the worker running. Keep it open to see the result and use Cancel on the download screen to stop a download. Cancellation on a native machine takes effect between blocks. If the connection breaks during a chunked upload, a hidden .herdr-*.part file may remain in the destination. Restart interrupted transfers from the beginning.

From a source checkout, run `python3 -B -m unittest` and `node test_ui.mjs`. For an opt-in disk test, run `python3 -B stress_transfer.py --gib 5` or add `--simulate-hc` for the local Herdr transport simulator. The test writes random data and verifies SHA-256 on both copies. It needs space for three copies plus 1 GiB and removes the temporary directory on exit.

## Uninstall

From the extracted folder, run `python3 install.py --uninstall`. It backs up the managed mods and keybindings, removes the Transfer shortcuts that still have their installed values and leaves transferred files, cached filenames and preferences intact.

## Agent worktrees

After updating with the same install command, open Ctrl+Alt+Shift+V in the agent terminal. Check **Destination**, then open **More** for **Project path**. Native Herdr terminals use their reported current directory. For an SSH shell opened manually, select the SSH host and enter the remote project path. Click **Worktree** to find that checkout’s Git root. Without Git or outside a repository, the chosen folder becomes the root.

- Click a directory to browse or a file to download into **Local folder** (initially ~/Downloads).
- Choose **docs** or **screenshots**, or type a relative folder like docs/screenshots in **Upload into** and click **Save folder**. Folders are relative to the checkout root even when browsing a subdirectory. **Reset** returns to the cache.
- **Save to** shows the resolved destination. Save the clipboard, then choose **Paste** to insert its path. The folder is created on first use. Files remain until explicitly removed and may appear as untracked files in Git.
- Preferences are keyed by destination and checkout root. For manually selected SSH targets, saving a folder also remembers the host and project path for that space. Update the path yourself when changing checkouts inside nested SSH.

## Clear temporary clips

Open Ctrl+Alt+Shift+V, verify the destination, then choose **More → Clear cache now**. Review the count and confirm deletion. Only regular files matching Transfer’s generated clip-YYYYMMDD-HHMMSS-xxxxxx naming pattern (png, jpg, webp or txt) directly in ~/.cache/herdr-uploads on the selected machine are eligible. Avoid that naming pattern for permanent files. No subdirectories or links are followed. If the cache changes, preview again.
