import { View, div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { appHome, checking, closeOverlay, exec, focused, pickFolder, props, run,
         shared, setShared, theme } from "herdr";

const field = value=>InputState.new({value});
const join = (dir,file)=>dir.replace(/\/$/,"")+"/"+file;
const parent = path=>path.slice(0,path.lastIndexOf("/")) || "/";
function parsePath(text) {
  let name = text.trim().replace(/^@/,"");
  if (name.length>1 && ["'",'"',"`"].includes(name[0]) && name.endsWith(name[0])) name=name.slice(1,-1);
  if (!name || /[\x00-\x1f]/.test(name) || name.includes("://") || name.split("/").includes(".."))
    throw Error("Copy one file path, then try again.");
  return name;
}

async function transferJob(data) {
  for (;;) {
    const result=await exec("python3",[appHome()+"/mods/transfer/worker.py",JSON.stringify(data),"download"],{timeout:60000});
    if(result.code) throw Error(result.stderr.trim().slice(-350) || "Transfer failed");
    const reply=JSON.parse(result.stdout);
    if(!reply.pending) return reply;
    data={resume:reply.pending};
  }
}

export default class Downloads extends View {
  init(_,cx) {
    const f=focused(), id=f?.shown || f?.terminal;
    const machine=id?.includes("/") ? id.split("/")[0] : null;
    const options=props() || {};
    this.target=options.source || (machine ? "machine:"+machine : shared("transfer.target."+f?.space));
    const saved=shared("transfer.root."+JSON.stringify([f?.space,this.target]));
    this.start=options.start || (this.target==="machine:"+machine ? f?.cwd : saved);
    this.rootField=field((this.start || "~").trim());
    this.dest=field("~/Downloads");
    this.name=field("");
    this.filter=field("");
    this.filter.on("submit",(_,c)=>this.task(c,a=>this.find(a)));
    this.selected=new Set();
    this.rows=[];
    this.results=[];
    this.note="Choose a folder or file.";
    if (checking()) return;
    if (!this.target || this.target==="local") {
      this.note="Select a server in Transfer and click Remember, then reopen Downloads.";
      return;
    }
    if (!options.quick) {
      this.note="Find searches the local list. Refresh files to include new worktree files.";
      return;
    }
    this.task(cx,async c=>{
      const quick=options.quick;
      const file=quick ? parsePath(options.path || "") : null;
      if (file) {
        this.filter.set_value(file);
        await this.find(c,true);
      } else {
        await this.resolveRoot();
        await this.read();
      }
    });
  }

  async request(op,options={}) {
    const data={op,target:this.target,...options};
    if (["clip","files","pick","download"].includes(data.op)) return transferJob(data);
    const res=await exec("python3",[appHome()+"/mods/transfer/download.py",JSON.stringify(data)],{timeout:600000});
    if(res.code) throw Error(res.stderr.trim().split("\n").pop() || "Request failed");
    return JSON.parse(res.stdout);
  }

  task(cx,fn) {
    if(this.busy) return;
    this.busy=true;
    this.note="Connecting…";
    cx.spawn(async c=>{
      try { await fn(c); }
      catch(e) { this.note=String(e); }
      finally { this.busy=false; c.notify(); }
    });
  }

  async resolveRoot() {
    const path=this.rootField.value().trim();
    if (!/^(\/|~(\/|$))/.test(path)) throw Error("Enter an absolute server path or ~/folder");
    this.useRoot(await this.request("root",{root:path}));
  }

  useRoot(root) {
    this.root=root;
    this.folder=this.root;
    this.rootField.set_value(this.root);
    this.key="transfer.download."+JSON.stringify([this.target,this.root]);
    this.dest.set_value(shared(this.key) || "~/Downloads");
    this.selected.clear();
    this.results=[];
    this.rows=[];
  }

  async refresh(cx) {
    const root=this.rootField.value().trim() || "~";
    this.note="Refreshing worktree filenames once…";
    cx.notify();
    const data=await this.request("index",{root});
    if (this.filter.value().trim()) return this.find(cx);
    this.note=data.count+" filenames cached locally."+(data.partial || data.skipped ? " Incomplete list." : "");
  }

  async find(cx,quick=false) {
    const query=parsePath(this.filter.value());
    const root=this.rootField.value().trim() || "~";
    this.note="Looking up "+query+" locally…";
    cx.notify();
    const data=await this.request("find",{root,query});
    if (this.root!==data.root) this.useRoot(data.root);
    this.folder=data.folder;
    this.rows=data.rows;
    if (quick && data.exact) {
      this.toggleSelection(data.exact);
      await this.download(cx,true);
      return;
    }
    this.note=data.partial ? "Search limit reached. Results may be incomplete. Paste the full path for a direct download." :
      data.duplicates>1 ? data.duplicates+" exact matches. Choose a worktree." :
      data.limited ? "Top 100 matches in .claude/worktrees. Narrow your search." :
      data.rows.length ? data.rows.length+" matches. Select files to download." : "No local matches. Try Refresh files.";
    if (data.age!==undefined) this.note+=" List age: "+Math.floor(data.age/60)+" min.";
    if (data.skipped) this.note+=" Some folders were inaccessible.";
  }

  async read(folder=this.folder,query="") {
    const data=await this.request("browse",{root:folder,query});
    this.folder=folder;
    this.rows=data.rows;
    this.note=data.limited ? "First 500 matches. Narrow your search." : this.rows.length+" entries";
  }

  toggleSelection(path) {
    if(this.selected.has(path)) this.selected.delete(path);
    else this.selected.add(path);
    this.name.set_value(this.selected.size===1 ? [...this.selected][0].split("/").pop() : "");
  }

  async download(cx,quick=false) {
    if (!this.selected.size) throw Error("Select files or folders first.");
    const files=[...this.selected],dest=this.dest.value();
    const job=Date.now()+"-"+Math.floor(Math.random()*1e9);
    this.job=job;
    this.cancelled=false;
    this.results=[];
    this.note="Downloading "+files.length+" item(s)…";
    cx.notify();
    cx.spawn(async c=>{
      while(this.job===job) {
        await c.sleep(650);
        if(this.job!==job) return;
        try {
          const bytes=await this.request("progress",{job});
          if(this.job===job && !this.cancelled) {this.note="Received "+(bytes/1048576).toFixed(1)+" MiB"; c.notify();}
        } catch(_) { /* The worker can finish while the progress query runs. */ }
      }
    });
    try {
      this.results=await this.request("download",{job,files,dest,quick,root:this.root,name:files.length===1?this.name.value():""});
      setShared(this.key,dest);
      this.note="Saved "+this.results.length+" item(s) · "+this.results[0];
      this.selected.clear();
      this.name.set_value("");
    } catch(error) {
      if(files.length!==1 || !String(error).includes("Name already in use:")) throw error;
      const original=this.name.value() || files[0].split("/").pop();
      const dot=original.lastIndexOf(".");
      const stem=dot>0 ? original.slice(0,dot) : original;
      const suffix=dot>0 ? original.slice(dot) : "";
      const match=stem.match(/^(.*) \((\d+)\)$/);
      const next=match ? match[1]+" ("+(Number(match[2])+1)+")" : stem+" (2)";
      this.name.set_value(next+suffix);
      this.note=original+" already exists. Edit Save As or click Download to try the suggested name.";
      this.name.focus();
    } finally { this.job=null; }
  }

  render() {
    const t=theme();
    const row=()=>h_flex().items_center().gap(8).flex_none();
    const button=(id,text,fn,hot=false)=>div().id(id).px(10).py(7).rounded(7)
      .bg(hot?t.solid:t.raised).text_color(hot?t.solid_foreground:t.foreground)
      .cursor_pointer().hover(s=>s.opacity(.8)).on_click((_,c)=>{
        if(!this.busy || id==="cancel"){fn(c); c.notify();}
      }).child(text);
    const input=s=>Input.new(s).flex_1().min_w(0).h(32).px(8).rounded(6).bg(t.background)
      .border_1().border_color(t.input).text_color(t.foreground);
    const text=s=>div().min_w(0).flex_1().truncate().child(s);
    const panel=v_flex().id("downloads").size_full().gap(10).p(16).bg(t.popover)
      .text_size(13).text_color(t.foreground).overflow_y_scrollbar()
      .child(row().child(div().font_semibold().text_size(17).child("Downloads"))
        .child(text(this.target || "No server selected"))
        .child(button("settings","Transfer",()=>{closeOverlay(props().overlay);run("mod.open",{name:"transfer"});}))
        .child(button("close","Close",()=>closeOverlay(props().overlay))));
    if(this.target && this.target!=="local") {
      panel.child(row().child("Find file").child(input(this.filter))
        .child(button("find","Find",c=>this.task(c,a=>this.find(a)),true))
        .child(button("refresh","Refresh files",c=>this.task(c,a=>this.refresh(a))))
        .child(button("options",this.options?"Less":"More",()=>this.options=!this.options)));
      if(this.options || !this.root) panel.child(row().child("Project").child(input(this.rootField))
        .child(button("browse","Browse",c=>this.task(c,async()=>{await this.resolveRoot();await this.read();}))));
      if(this.root) {
        const nav=row().child(text(this.folder));
        if(this.folder!==this.root && this.folder.startsWith(this.root.replace(/\/$/,"")+"/")) nav.child(button("up","↑ Parent",c=>this.task(c,()=>this.read(parent(this.folder)))));
        panel.child(nav);
        const list=v_flex().id("download-files").h(Math.min(210,this.rows.length*48+8)).flex_none().gap(3).overflow_y_scrollbar();
        this.rows.forEach(([name,dir],i)=>{
          const path=join(this.folder,name);
          const entry=v_flex().id("open"+i).cursor_pointer().min_w(0).flex_1().py(5)
            .child(div().truncate().text_color(dir?t.accent:t.foreground)
              .child((dir?"▸  ":"")+name.split("/").pop()));
          if(name.includes("/")) entry.child(div().truncate().text_size(11).text_color(t.muted).child(parent(name)));
          const toggle=()=>this.toggleSelection(path);
          list.child(row().child(button("sel"+i,this.selected.has(path)?"✓":"□",toggle,this.selected.has(path)))
            .child(entry
              .on_click((_,c)=>{if(!this.busy){if(dir){this.filter.set_value("");this.task(c,()=>this.read(path));}else toggle();c.notify();}})));
        });
        if(this.rows.length) panel.child(list);
        panel.child(row().child("Save to").child(input(this.dest))
          .child(button("pick","Choose folder",c=>c.spawn(async c=>{
            try {const p=await pickFolder();if(p)this.dest.set_value(p);}
            catch(e){this.note=String(e);} c.notify();
          }))));
        if(this.selected.size===1) panel.child(row().child("Save As").child(input(this.name)));
        const actions=row().child(text(this.selected.size===1?[...this.selected][0]:this.selected.size+" selected"));
        if(this.job) actions.child(button("cancel","Cancel",c=>{
          const job=this.job;this.cancelled=true;this.note="Cancelling…";
          c.spawn(async c=>{try{await this.request("cancel",{job});}catch(e){this.note=String(e);c.notify();}});
        }));
        else if(this.selected.size) actions.child(button("none","Deselect",()=>{this.selected.clear();this.name.set_value("");}))
          .child(button("get","Download",c=>this.task(c,a=>this.download(a)),true));
        if(this.selected.size || this.job) panel.child(actions);
      }
    }
    panel.child(div().text_color(t.muted).child(this.note));
    if(this.results.length) {
      const open=path=>c=>this.task(c,async()=>{
        const res=await exec("xdg-open",[path]);
        this.note=res.code?res.stderr:"Opened "+path;
      });
      const actions=row().child(button("folder","Open folder",open(parent(this.results[0]))));
      if(this.results.length===1) actions.child(button("file","Open item",open(this.results[0])));
      panel.child(actions);
    }
    return panel;
  }
}
