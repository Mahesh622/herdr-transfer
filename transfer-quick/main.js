import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { nextCommand, appHome, checking, closeOverlay, exec, focused, props, run, shared, setShared,
         terminals, theme, window } from "herdr";

const address = f => f?.shown || f?.terminal;


function referenceText(paths,tag) {
  return paths.map(path=>{
    if (!path.startsWith("/") || /[\x00-\x1f\x7f]/.test(path))
      throw Error("Path contains unsafe characters. Use Copy path.");
    const value=(tag?"@":"")+path;
    if (/^\/[A-Za-z0-9_./:+-]+$/.test(path)) return value;
    return '"'+value.replace(/["\\$`]/g,c=>"\\"+c)+'"';
  }).join(" ");
}

async function clipboardReady(cx,text) {
  cx.write_to_clipboard(text);
  for(let i=0;i<6;i++) {
    await cx.sleep(50);
    if(cx.read_from_clipboard()===text) return;
  }
  throw Error("Clipboard changed. Copy the saved path to retry.");
}

async function transferJob(data) {
  for (;;) {
    const result=await exec("python3",[appHome()+"/mods/transfer/worker.py",JSON.stringify(data),"bridge"],{timeout:60000});
    if(result.code) throw Error(result.stderr.trim().slice(-350) || "Transfer failed");
    const reply=JSON.parse(result.stdout);
    if(!reply.pending) return reply;
    data={resume:reply.pending};
  }
}

export default class QuickPaste extends View {
  init(_, cx) {
    this.message = "Preparing upload…";
    this.started=Date.now();
    if (checking()) return;
    const focus = focused();
    const id = address(focus);
    const program = terminals().find(t=>t.address===id)?.program?.key;
    const saved = shared("transfer.target."+focus?.space);
    const native = id?.includes("/") ? "machine:"+id.split("/")[0] : "local";
    const target = native === "local" ? saved || native : native;
    if (!id || (!saved && native === "local" && !["codex","claude","claude-code"].includes(program))) {
      this.options();
      return;
    }
    const cwd = target === native ? focus.cwd :
      shared("transfer.root."+JSON.stringify([focus.space,target]));
    const folders = shared("transfer.folders."+target);
    const request = {op:"clip",target,dir:"~/.cache/herdr-uploads"};
    if (cwd && folders && Object.keys(folders).length) {
      request.cwd = cwd;
      request.folders = folders;
    }
    this.message = "Uploading to "+target;
    this.waiting=true;
    cx.spawn(async c=>{
      while(this.waiting) {
        await nextCommand();
        if(this.waiting) {this.repeated=true; c.notify();}
      }
    });
    cx.timer.every(500,c=>{if(this.waiting)c.notify();});
    cx.spawn(async cx=>{
      try {
        const paths = await transferJob(request);
        if (!paths.length) throw Error("No files saved");
        this.paths = paths;
        const key="transfer.recent."+target;
        setShared(key,[...new Set([...paths,...(shared(key)||[])])].slice(0,50));
        const stillFocused=()=>{
          const now = focused();
        if (address(now)!==id || now?.space!==focus.space || now?.cwd!==focus.cwd ||
            window()?.active===false || terminals().find(t=>t.address===id)?.program?.key!==program) {
          throw Error("Saved, but focus or program changed. Nothing pasted.");
        }
        };
        stillFocused();
        this.message="Uploaded · Waiting for the clipboard…";
        cx.notify();
        await clipboardReady(cx,referenceText(paths,program?.includes("claude")));
        stillFocused();
        this.waiting=false;
        closeOverlay(props().overlay);
        run("terminal.paste");
        return;
      } catch (e) {
        this.message = String(e);
        this.waiting=false;
        this.failed = true;
        cx.notify();
      }
    });
  }

  options() {
    closeOverlay(props().overlay);
    run("mod.open",{name:"transfer"});
  }

  render() {
    const t = theme();
    const panel = v_flex().id("quick").size_full().p(12).gap(6).text_size(13)
      .bg(t.popover).text_color(t.foreground).overflow_y_scrollbar().child(this.message);
    if(this.waiting) {
      const elapsed=Math.floor((Date.now()-this.started)/1000);
      if(this.repeated) panel.child("Already uploading. Repeat ignored.");
      panel.child(div().text_color(t.accent).child("Please wait · "+elapsed+"s · The path will paste automatically."));
    }
    if (this.paths && this.failed) panel.child(div().id("copy").cursor_pointer().text_color(t.accent)
      .on_click((_,cx)=>{cx.write_to_clipboard(this.paths.join(" ")); this.message="Copied"; cx.notify();})
      .child("Copy path · "+this.paths[0]));
    if (this.failed) panel.child(div().id("options").cursor_pointer().text_color(t.accent)
      .on_click(()=>this.options()).child("Open Transfer"));
    return panel;
  }
}
