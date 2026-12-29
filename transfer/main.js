import { View, div } from "gpui-kit";
import { Input, InputState, h_flex, v_flex } from "gpui-base";
import { openOverlay, appHome, checking, closeOverlay, exec, focused, machines, pickFiles, props,
         run, shared, setShared, spaces, terminals, theme, window } from "herdr";

const terminal = () => focused()?.shown || focused()?.terminal;
const compact = s => div().flex_1().min_w(0).truncate().child(s);
const row = () => h_flex().items_center().gap(8).flex_none();
const field = value => InputState.new({value});
const cache = "~/.cache/herdr-uploads";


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

export default class Transfer extends View {
  init(_, cx) {
    this.space = focused()?.space;
    this.id = terminal();
    const machine = spaces().find(s => s.id === this.space)?.machine;
    this.agent = terminals().find(t => t.address === this.id)?.program?.key || "terminal";
    this.tag = this.agent.includes("claude");
    this.key = "transfer.target." + this.space;
    this.target = this.id?.includes("/") ? "machine:"+this.id.split("/")[0] : shared(this.key) || (machine ? "machine:"+machine : "local");
    this.host = field(this.target.startsWith("ssh:") ? this.target.slice(4) : "");
    this.folder = field(cache);
    this.native = this.id?.includes("/") ? "machine:"+this.id.split("/")[0] : "local";
    this.rootInput = field(this.startDir(this.target));
    this.relative = field("screenshots");
    this.pref = null;
    this.local = field("~/Downloads");
    this.name = field("");
    this.search = field("");
    this.search.on("change",(_,c)=>c.notify());
    this.recent = null;
    this.choices = false;
    this.tree = null;
    this.projects = [];
    this.paths = [];
    this.note = "Save & paste uploads the clipboard and inserts its path.";
    if (!checking() && this.rootInput.value() && shared(this.prefKey())) {
      this.openTree(cx,null,true);
    }
    if (!checking()) cx.spawn(async cx => {
      try { this.projects = await this.request({op:"projects"}); }
      catch(e) { this.note = String(e); }
      cx.notify();
    });
  }

  async request(data) {
    if (["clip","files","pick","download"].includes(data.op)) return transferJob(data);
    const res = await exec("python3", [appHome()+"/mods/transfer/bridge.py", JSON.stringify(data)], {timeout:600000});
    if (res.code) throw Error(res.stderr.trim() || "Transfer failed");
    return JSON.parse(res.stdout);
  }

  work(cx, message, fn) {
    if (this.busy) return;
    this.busy = true;
    this.recent = null;
    this.note = message;
    this.paths = [];
    cx.notify();
    cx.spawn(async cx => {
      try { await fn(cx); }
      catch(e) { this.note = String(e); }
      finally { this.busy = false; cx.notify(); }
    });
  }

  choose(target, dir=cache) {
    this.tree = null;
    this.pref = null;
    this.rootInput.set_value(this.startDir(target) || (dir === cache ? "" : dir));
    this.cachePreview = null;
    this.target = target;
    this.recent = null;
    this.folder.set_value(dir);
    this.paths = [];
    this.browse = null;
    this.choices = false;
    this.note = "Destination changed. Open Change to remember it for this space.";
  }

  cacheAction(cx, preview=null) {
    const target = this.target;
    if (this.busy || (preview && preview.target !== target)) return;
    this.cachePreview = null;
    this.busy = true;
    this.note = preview ? "Clearing temporary clips…" : "Checking temporary clips…";
    cx.spawn(async cx => {
      try {
        const result = await this.request({op:preview ? "cache-clear" : "cache-preview",
          target, token:preview?.token});
        if (preview) {
          this.note = "Removed "+result.count+" temporary clip(s) from "+target+".";
          this.paths = [];
          this.recent = null;
          const key="transfer.recent."+target;
          setShared(key,(shared(key)||[]).filter(p=>!p.match(/\/\.cache\/herdr-uploads\/clip-\d{8}-\d{6}-[a-f0-9]{6}\.(png|jpg|webp|txt)$/)));
          this.browse = null;
        } else if (result.count) {
          this.cachePreview = {...result,target};
          this.note = "Only automatically named clips in "+cache+" will be removed.";
        } else this.note = "No temporary clips in "+cache+" on "+target+".";
      } catch (e) { this.note = String(e); }
      finally { this.busy = false; cx.notify(); }
    });
  }

  startDir(target) {
    if (target === this.native) return focused()?.cwd || "";
    return shared("transfer.root."+JSON.stringify([this.space,target])) || "";
  }

  prefKey() { return "transfer.folders."+this.target; }

  setFolder(value) {
    const rel = value.trim().replace(/\/+$/, "");
    if (value && (!rel || rel.startsWith("~") || rel.split("/").some(x=>!x || x==="." || x===".."))) {
      this.note = "Use a relative folder such as docs/screenshots."; return;
    }
    const {root,target} = this.tree;
    const prefs = {...(shared(this.prefKey()) || {})};
    if (rel) prefs[root] = rel;
    else delete prefs[root];
    setShared(this.prefKey(),prefs);
    if (target !== this.native) {
      setShared("transfer.root."+JSON.stringify([this.space,target]),root);
      setShared(this.key,target);
    }
    this.relative.set_value(rel || "screenshots");
    this.folder.set_value(rel ? root.replace(/\/$/,"")+"/"+rel : cache);
    this.pref = rel ? {root,dir:this.folder.value()} : null;
    this.note = rel ? "Saved upload folder for this worktree." : "Restored the default cache folder.";
  }

  openTree(cx, subdir, restore=false) {
    if (!this.id || this.id !== terminal() || focused()?.space !== this.space) {
      this.note = "Reopen Transfer in the desired agent terminal."; return;
    }
    const target = this.target;
    const cwd = this.rootInput.value();
    if (!subdir && !/^(\/|~\/)/.test(cwd)) {
      this.note = "Enter the project path on the selected destination."; return;
    }
    this.work(cx,"Finding project files…",async () => {
      const data = await this.request({op:subdir ? "list" : restore ? "root" : "worktree",target,dir:subdir || cwd});
      if (!subdir) {
        const rel = shared(this.prefKey())?.[data.path];
        this.relative.set_value(rel || "screenshots");
        if (rel) {
          const dir = data.path.replace(/\/$/,"")+"/"+rel;
          this.folder.set_value(dir);
          this.pref = {root:data.path,dir};
        } else if (this.pref) {
          this.folder.set_value(cache);
          this.pref = null;
        }
        if (restore) {
          this.note = rel ? "Using your saved worktree folder." : "No saved folder for this worktree.";
          return;
        }
      }
      this.browse = null;
      this.tree = {target,root:subdir ? this.tree.root : data.path, ...data};
      this.note = "Click a file to download it to the local folder.";
    });
  }

  send(cx, op, files, download=false, source=this.target, paste=false) {
    const req = {op, files, src:download ? source : "local",
      target:download ? "local" : this.target,
      dir:(download ? this.local : this.folder).value(),
      name:op === "clip" ? this.name.value() : ""};
    if (!download && req.dir === this.pref?.dir) req.root = this.pref.root;
    this.work(cx, download?"Downloading…":"Uploading… Please wait.", async c => {
      if (!req.dir.startsWith("/") && !/^~(\/|$)/.test(req.dir)) throw Error("Use an absolute directory or ~/folder");
      if (op === "pick") req.files = await pickFiles({multiple:true, prompt:"Transfer"});
      if (!req.files?.length && op !== "clip") { this.note="Cancelled"; return; }
      this.paths = await this.request(req);
      if (!download) {
        const key="transfer.recent."+req.target;
        setShared(key,[...new Set([...this.paths,...(shared(key)||[])])].slice(0,50));
      }
      if(paste) {await this.pastePaths(c);return;}
      this.note = "Saved " + this.paths.length + "  ·  " + this.paths[0];
      this.browse = null;
      this.name.set_value("");
    });
  }

  list(cx, left, path) {
    this.work(cx, "Reading folders…", async () => {
      const dirs = [this.local, this.folder];
      if (path) dirs[left ? 0 : 1].set_value(path);
      this.browse = null;
      const data = await Promise.all(dirs.map((d,i) =>
        this.request({op:"list",target:i ? this.target : "local",dir:d.value()})));
      data.forEach((d,i) => dirs[i].set_value(d.path));
      this.tree = null;
      this.browse = data;
      this.note = "Click a folder to open it or a file to transfer it.";
    });
  }

  showRecent(cx) {
    const target=this.target;
    const history=shared("transfer.recent."+target)||[];
    this.paths=[];
    this.search.set_value("");
    this.recent=history;
    this.note="Select previous uploads to copy or paste their paths.";
    this.loadingRecent=true;
    const token=this.recentRequest={};
    cx.spawn(async c=>{
      try {
        const cached=await this.request({op:"recent",target});
        if (this.recentRequest===token && this.recent && this.target===target)
          this.recent=[...new Set([...history,...cached])];
      } catch(e) {
        if(this.recentRequest===token && this.recent) this.note="Showing saved history. Cache unavailable: "+e;
      } finally {
        if(this.recentRequest===token) this.loadingRecent=false;
        c.notify();
      }
    });
  }

  toggleRecent(path) {
    if (this.busy) return;
    this.paths=this.paths.includes(path)?this.paths.filter(p=>p!==path):[...this.paths,path];
  }

  async pastePaths(cx) {
    const check=()=>{
      if(!this.id || this.id!==terminal() || this.space!==focused()?.space || window()?.active===false)
        throw Error("Terminal changed. Copy the saved reference instead.");
    };
    check();
    this.note="Pasting into "+this.agent+"…";
    cx.notify();
    const expected=referenceText(this.paths,this.tag);
    await clipboardReady(cx,expected);
    check();
    // Keep the popup alive until Herdr has accepted the terminal command.
    if (focused()?.pane && !focused()?.shown) {
      run("pane.focus",{terminal:this.id});
      await cx.sleep(30);
      check();
    }
    if (cx.read_from_clipboard()!==expected) throw Error("Clipboard changed. Select Paste to retry.");
    run("terminal.paste");
    closeOverlay(props().overlay);
  }

  reference(cx,paste) {
    if (this.busy || !this.paths.length) return;
    if (!paste) {
      cx.write_to_clipboard(this.paths.join("\n"));
      this.note="Copied to clipboard.";
      return;
    }
    this.busy=true;
    cx.spawn(async c=>{
      try {await this.pastePaths(c);}
      catch(e) {this.note=String(e);}
      finally {this.busy=false;c.notify();}
    });
  }

  render(cx) {
    const t = theme();
    const btn = (id,label,fn,hot=false) => div().id(id).rounded(7).px(11).py(7)
      .bg(hot?t.solid:t.raised).text_color(hot?t.solid_foreground:t.foreground)
      .cursor_pointer().hover(s=>s.opacity(0.8)).on_click((_,c)=>{
        if (!this.busy) { fn(c); c.notify(); }
      }).child(label);
    const input = state => Input.new(state).flex_1().min_w(0).h(32).px(8).rounded(6)
      .bg(t.background).border_1().border_color(t.input).text_color(t.foreground);
    const label = name => div().w(104).text_color(t.muted).child(name);
    const body = v_flex().id("transfer").size_full().p(18).gap(10).bg(t.popover)
      .text_size(13).text_color(t.foreground).overflow_y_scrollbar()
      .child(row().child(div().font_semibold().text_size(17).child("Transfer"))
        .child(compact(this.agent+"  ·  "+(this.id || "no terminal")))
        .child(btn("downloads","Downloads",()=>{const source=this.target, start=this.rootInput.value();
          closeOverlay(props().overlay);
          openOverlay({mod:"transfer-download",kind:"popup",at:"top",offset:38,width:740,height:0.8,props:{source,start}});}))
        .child(btn("close","Close",()=>closeOverlay(props().overlay))))
      .child(row().child(label("Destination")).child(compact(this.target))
        .child(btn("choose","Change",()=>this.choices=!this.choices))
        .child(btn("more",this.more?"Less":"More",()=>this.more=!this.more,this.more)));

    if (this.choices) {
      body.child(row().child(compact(this.target))
        .child(btn("remember","Remember for this space",()=>{setShared(this.key,this.target); this.note="Saved for this space.";this.choices=false;})));
      body.child(row().child(label("Paste format"))
        .child(btn("format",this.tag?"Claude @":"Plain path",()=>this.tag=!this.tag)));
      body.child(row().child(btn("here","This computer",()=>this.choose("local")))
        .child(label("SSH host")).child(input(this.host))
        .child(btn("use","Use SSH",()=>this.choose("ssh:"+this.host.value().trim()))));
      for (const m of machines()) if (m.name) body.child(btn("m"+m.name,m.name,()=>this.choose("machine:"+m.name)));
      for (const [name,dir,host] of this.projects) body.child(btn("p"+name,name+" · "+host,()=>this.choose("project:"+name,dir)));
    }
    body.child(row().child(label("Save to")).child(input(this.folder)));
    if (this.more || this.name.value()) {
      body.child(row().child(label("Save As")).child(input(this.name))
        .child(btn("clip","Save only",c=>this.send(c,"clip"))));
    }
    body.child(div().id("drop").rounded(9).border_1().border_color(t.border).p(14)
      .on_drop((e,c)=>this.send(c,"files",e.paths))
      .child(row().child(compact("Drop files here"))
        .child(btn("recent","Recent",c=>this.recent?this.recent=null:this.showRecent(c),!!this.recent))
        .child(btn("files","Choose files",c=>this.send(c,"pick")))
        .child(btn("clip-paste","Save & paste",c=>this.send(c,"clip",null,false,this.target,true),true))));
    body.child(div().text_color(this.busy?t.accent:t.muted).child(this.note));
    if (this.recent) {
      const q=this.search.value().toLowerCase().trim();
      const matches=this.recent.filter(p=>p.toLowerCase().includes(q));
      body.child(row().child(label("Filter files")).child(input(this.search))
        .child(btn("deselect","Clear selection",()=>this.paths=[]))
        .child(btn("hide-recent","Done",()=>this.recent=null)));
      const items=v_flex().id("recent-items").h(166).flex_none().gap(3).overflow_y_scrollbar();
      matches.forEach((path,i)=>{
        const cut=path.lastIndexOf("/");
        const selected=this.paths.includes(path);
        items.child(row().id("recent-"+i).rounded(6).px(8).py(5).cursor_pointer()
          .bg(selected?t.raised:t.background).on_click((_,c)=>{this.toggleRecent(path);c.notify();})
          .child(div().text_color(selected?t.accent:t.muted).child(selected?"✓":"□"))
          .child(v_flex().flex_1().min_w(0)
            .child(div().truncate().child(path.slice(cut+1)))
            .child(div().text_size(11).text_color(t.dim).truncate().child(path.slice(0,cut)||"/"))));
      });
      if(this.loadingRecent) items.child("Loading older cached files…");
      else if(!matches.length) items.child(q?"No matching files":"No previous uploads on this destination.");
      body.child(items);
    }
    if (this.paths.length) {
      body.child(row().child(compact(this.paths.length>1?this.paths.length+" files selected":(this.tag?"@":"")+this.paths[0]))
        .child(btn("copy","Copy path",c=>this.reference(c,false)))
        .child(btn("paste",this.busy?"Pasting…":"Paste",c=>this.reference(c,true),true)));
    }
    if (!this.more) return body;
    body
      .child(row().child(label("Project path")).child(input(this.rootInput))
        .child(btn("worktree","Worktree",c=>this.openTree(c),true))
      )
      .child(row().child(label("Local folder")).child(input(this.local))
        .child(btn("browse","Browse both",c=>this.list(c))));
    const preview = this.cachePreview;
    if (preview) {
      body.child(row().child(compact("Delete "+preview.count+" temporary clip(s) on "+preview.target+"?"))
        .child(btn("cancel-clear","Cancel",()=>{this.cachePreview=null;this.note="Cache unchanged.";}))
        .child(btn("confirm-clear","Delete "+preview.count,c=>this.cacheAction(c,preview),true)));
    } else {
      body.child(row().child(compact(cache+"  ·  "+this.target))
        .child(btn("preview-clear","Clear cache now",c=>this.cacheAction(c))));
    }
    if (this.tree) {
      const d = this.tree;
      body.child(row().child(label("Upload into")).child(input(this.relative))
        .child(btn("docs","docs",()=>this.setFolder("docs")))
        .child(btn("shots","screenshots",()=>this.setFolder("screenshots")))
        .child(btn("custom","Save folder",()=>this.setFolder(this.relative.value()),true))
        .child(btn("reset","Reset",()=>this.setFolder(""))));
      const header = row().child(compact(d.target+"  ·  "+d.path));
      if (d.path !== d.root) header.child(btn("parent","↑ Parent",c=>this.openTree(c,d.parent)));
      body.child(header.child(btn("hide-tree","Hide",()=>this.tree=null)));
      const entries = v_flex().id("tree-list").h(220).flex_none().gap(3).overflow_y_scrollbar();
      d.rows.forEach(([name,folder],i)=>{
        const path = d.path.replace(/\/$/,"")+"/"+name;
        entries.child(btn("tree-"+i,(folder?"▸  ":"↓  ")+name,c=>
          folder ? this.openTree(c,path) : this.send(c,"files",[path],true,d.target)));
      });
      if (!d.rows.length) entries.child("No files in this folder");
      if (d.limited) entries.child("First 500 entries");
      body.child(entries);
    }
    if (this.browse) {
      const pair = h_flex().gap(10).h(235).flex_none();
      this.browse.forEach((d,i)=>{
        const col = v_flex().id("col"+i).flex_1().min_w(0).gap(3).overflow_y_scrollbar();
        col.child(btn("up"+i,(i?"Destination":"Local")+"  ↑  Parent",c=>this.list(c,!i,d.parent)));
        d.rows.forEach(([name,folder],j)=>{
          const path = d.path.replace(/\/$/,"")+"/"+name;
          col.child(btn("entry"+i+"-"+j,(folder?"▸  ":i?"←  ":"→  ")+name,c=>
            folder?this.list(c,!i,path):this.send(c,"files",[path],!!i)));
        });
        if(d.missing) col.child("Folder will be created on save");
        if(d.limited) col.child("First 500 entries");
        pair.child(col);
      });
      body.child(pair);
    }
    return body;
  }
}
