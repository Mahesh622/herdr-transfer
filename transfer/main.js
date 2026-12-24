import { View, div } from "gpui-kit";
import { Input, InputState, ScrollHandle, h_flex, v_flex } from "gpui-base";
import { openOverlay, appHome, checking, closeOverlay, exec, focused, machines, pickFiles, props,
         run, shared, setShared, spaces, terminals, theme, window } from "herdr";

const terminal = () => focused()?.shown || focused()?.terminal;
const compact = s => div().flex_1().min_w(0).truncate().child(s);
const row = () => h_flex().items_center().gap(8).flex_none();
const field = value => InputState.new({value});
const sizeText = n => n < 1024 ? n+" B" : n < 1048576 ? (n/1024).toFixed(0)+" KB" :
  n < 1073741824 ? (n/1048576).toFixed(1)+" MB" : (n/1073741824).toFixed(1)+" GB";
const dateText = seconds => new Date(seconds*1000).toLocaleDateString("en-CA");
const join = (dir,name) => dir.replace(/\/$/,"")+"/"+name;
// "10mb", "500 KB", "2g" or plain bytes. NaN means not understood, null means empty.
const parseSize = text => {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  const m = /^(\d+(?:\.\d+)?)\s*([kmg])?b?$/.exec(t);
  return m ? Number(m[1]) * ({k:1024, m:1048576, g:1073741824}[m[2]] || 1) : NaN;
};
// "2026-12-24", or "7d", "2w", "3m" meaning that long ago. Result is in seconds.
const parseDate = (text, endOfDay) => {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  const ago = /^(\d+)\s*([dwm])$/.exec(t);
  if (ago) return Date.now()/1000 - Number(ago[1]) * {d:86400, w:604800, m:2592000}[ago[2]];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return NaN;
  return new Date(t+(endOfDay ? "T23:59:59" : "T00:00:00")).getTime()/1000;
};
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
    this.note = "Choose a destination. Existing files are protected.";
    if (!checking() && this.rootInput.value() && shared(this.prefKey())) {
      this.openTree(cx,null,true);
    }
    if (!checking()) cx.spawn(async cx => {
      try { this.projects = await this.request({op:"projects"}); }
      catch(e) { this.note = String(e); }
      cx.notify();
    });
    this.initSimple(cx);
  }

  // Simple screen: this computer on the left, the server on the right.
  initSimple(cx) {
    this.advanced = false;
    const box = placeholder => InputState.new({value:"",placeholder});
    const side = path => ({input:field(path), path:"", parent:"", rows:[], limited:false, picked:new Set(),
      search:box("Search, then press Enter"), sort:"name", reverse:false, at:null, moved:false,
      minSize:box("Min size, e.g. 1mb"), maxSize:box("Max size, e.g. 20mb"),
      from:box("From: 2026-12-01 or 7d"), to:box("To: 2026-12-24 or 1d")});
    this.sides = {mine:side("~/Downloads"), theirs:side("~")};
    this.active = "theirs";
    this.filters = false;
    this.sent = [];
    this.status = "";
    for (const key of ["mine","theirs"]) {
      const side = this.sides[key];
      const focused = (_,c) => { if (this.active !== key && !this.busy) { this.active = key; this.remember(); c.notify(); } };
      side.input.on("submit",(e,c)=> e?.secondary ? this.transfer(c,key) : this.go(c,key));
      side.input.on("focus",focused);
      side.search.on("focus",focused);
      side.search.on("change",(_,c)=>{ side.at = null; side.moved = false; c.notify(); });
      side.search.on("submit",(e,c)=> e?.secondary ? this.transfer(c,key) : this.enter(c,key));
      for (const name of ["minSize","maxSize","from","to"]) {
        side[name].on("focus",focused);
        side[name].on("change",(_,c)=>{ side.at = null; c.notify(); });
        side[name].on("submit",(_,c)=>{ side.search.focus?.(); c.notify(); });
      }
    }
    if (!checking()) {
      this.handle = cx.focus_handle?.();
      for (const key of ["mine","theirs"]) this.sides[key].scroll = ScrollHandle.new();
    }
    if (checking()) return;
    if (this.target === "local") {
      const named = machines().filter(m => m.name), last = shared("transfer.last");
      const machine = named.find(m => "machine:"+m.name === last) || named[0];
      if (machine) this.choose("machine:"+machine.name);
    }
    this.shownTarget = this.target;
    this.step(cx,"Opening folders…",async () => {
      const active = shared("transfer.state")?.active || "theirs";
      await this.restore("mine","~/Downloads");
      if (this.target !== "local") await this.restore("theirs",this.startDir(this.target) || "~");
      this.active = active;
      this.remember();
      this.status = this.target === "local" ? "Choose a server above." : "";
      this.sides[this.active].search.focus?.();
    });
  }

  step(cx, message, fn) {
    if (this.busy) return;
    this.busy = true;
    this.status = message;
    cx.notify();
    cx.spawn(async c => {
      try { await fn(c); }
      catch(e) { this.status = String(e); }
      finally { this.busy = false; c.notify(); }
    });
  }

  // Rows after search, size/date filters and sort. Folders always come first.
  visibleRows(key) {
    const side = this.sides[key];
    const words = side.search.value().toLowerCase().split(/\s+/).filter(Boolean);
    const hidden = words.some(w=>w.startsWith("."));
    const value = v => Number.isNaN(v) ? null : v;
    const min = value(parseSize(side.minSize.value())), max = value(parseSize(side.maxSize.value()));
    const from = value(parseDate(side.from.value())), to = value(parseDate(side.to.value(),true));
    const byName = (a,b) => a[0].localeCompare(b[0],undefined,{numeric:true,sensitivity:"base"});
    const order = {name:byName, date:(a,b)=>b[3]-a[3] || byName(a,b), size:(a,b)=>b[2]-a[2] || byName(a,b)}[side.sort];
    return side.rows
      .filter(([name,folder,size,modified]) =>
        (hidden || !name.startsWith(".")) && words.every(w=>name.toLowerCase().includes(w)) &&
        (folder || ((min === null || size >= min) && (max === null || size <= max))) &&
        (from === null || modified >= from) && (to === null || modified <= to))
      .sort((a,b) => (b[1]-a[1]) || (side.reverse ? -order(a,b) : order(a,b)));
  }

  filtered(key) {
    const side = this.sides[key];
    return ["minSize","maxSize","from","to"].some(name => side[name].value().trim());
  }

  badFilter(key) {
    const side = this.sides[key];
    return [parseSize(side.minSize.value()), parseSize(side.maxSize.value()),
      parseDate(side.from.value()), parseDate(side.to.value())].some(Number.isNaN);
  }

  // Name starts A to Z; date and size start newest and largest. Picking it again reverses.
  sortBy(key, sort) {
    const side = this.sides[key];
    side.reverse = side.sort === sort && !side.reverse;
    side.sort = sort;
    side.at = null;
    this.remember();
  }

  sortLabel(side, sort) {
    const title = {name:"Name",date:"Date",size:"Size"}[sort];
    if (side.sort !== sort) return title;
    return title + ((sort === "name") !== side.reverse ? " ↑" : " ↓");
  }

  // What the list shows: ".." to go up (when not searching), then the rows.
  entries(key) {
    const side = this.sides[key];
    const rows = this.visibleRows(key).slice(0,300);
    return side.path && side.path !== side.parent && !side.search.value().trim() ? [["..",true], ...rows] : rows;
  }

  cursor(key, list=this.entries(key)) {
    const side = this.sides[key];
    const start = list[0]?.[0] === ".." && list.length > 1 ? 1 : 0;
    return Math.max(0, Math.min(side.at ?? start, list.length-1));
  }

  move(key, step) {
    const side = this.sides[key], list = this.entries(key);
    if (!list.length) return;
    side.at = (this.cursor(key,list) + step + list.length) % list.length;
    side.moved = true;
    side.scroll?.scroll_to_item(side.at);
    this.remember();
  }

  open(cx, key, [name,folder]) {
    const side = this.sides[key];
    if (!folder) {
      if (side.picked.has(name)) side.picked.delete(name);
      else side.picked.add(name);
      side.search.focus?.();
      return;
    }
    const path = name === ".." ? side.parent : join(side.path,name);
    this.step(cx,"Opening folder…",async () => {
      await this.load(key,path);
      this.status = "";
      side.search.focus?.();
    });
  }

  // Enter: an exact name or the only matching folder wins, otherwise the highlighted row.
  enter(cx, key) {
    const side = this.sides[key];
    if (this.busy) return;
    const typed = side.search.value().trim().toLowerCase();
    const list = this.entries(key);
    let hit = list[this.cursor(key,list)];
    if (typed && !side.moved) {
      const folders = list.filter(row => row[1]);
      hit = list.find(row => row[0].toLowerCase() === typed) || (folders.length === 1 ? folders[0] : hit);
    }
    if (!hit) this.status = "Nothing matches.";
    else this.open(cx,key,hit);
    cx.notify();
  }

  // Ctrl+Enter: copy what is ticked. After ticking on one side you can move to the
  // other to choose the folder, so ticks there count too. With none, the highlighted file.
  transfer(cx, key) {
    if (this.busy) return;
    const other = key === "mine" ? "theirs" : "mine";
    if (!this.sides[key].picked.size && this.sides[other].picked.size) key = other;
    const side = this.sides[key];
    if (!side.picked.size) {
      const list = this.entries(key), hit = list[this.cursor(key,list)];
      if (hit && !hit[1]) side.picked.add(hit[0]);
    }
    this.copyAcross(cx,key);
    cx.notify();
  }

  keypress(e, cx) {
    const key = this.active, side = this.sides[key], k = e.key, control = e.modifiers?.control;
    if (k === "down") this.move(key,1);
    else if (k === "up") this.move(key,-1);
    else if (k === "pagedown") this.move(key,10);
    else if (k === "pageup") this.move(key,-10);
    else if (k === "tab") {
      this.active = key === "mine" ? "theirs" : "mine";
      this.sides[this.active].search.focus?.();
      this.remember();
    } else if (control && k === "f") {
      this.filters = !this.filters;
      side.search.focus?.();
    } else if (control && k === "s") this.sortBy(key,{name:"date",date:"size",size:"name"}[side.sort]);
    else if (control && k === "r") this.sortBy(key,side.sort);
    else if (k === "escape") {
      if (side.search.value()) { side.search.set_value(""); side.at = null; }
      else if (this.filters) this.filters = false;
      else closeOverlay(props().overlay);
    } else return;
    cx.stop_propagation();
    cx.notify();
  }

  // The name under the highlight, so it can be found again.
  highlighted(key) {
    const list = this.entries(key);
    return list[this.cursor(key,list)]?.[0];
  }

  // Folders, highlight, sort and side, so the window reopens where it was closed.
  remember() {
    const {mine,theirs} = this.sides;
    const state = {...(shared("transfer.state") || {}), active:this.active};
    const keep = (side,key) => side.path && !side.missing ?
      {path:side.path, at:this.highlighted(key), sort:side.sort, reverse:side.reverse} : null;
    state.mine = keep(mine,"mine") || state.mine;
    if (this.target !== "local" && this.shownTarget === this.target)
      state[this.target] = keep(theirs,"theirs") || state[this.target];
    setShared("transfer.state",state);
  }

  // Open the remembered folder; fall back if it has gone.
  async restore(key, fallback) {
    const saved = shared("transfer.state")?.[key === "mine" ? "mine" : this.target];
    const side = this.sides[key];
    side.sort = saved?.sort || "name";
    side.reverse = !!saved?.reverse;
    if (saved) {
      try {
        await this.load(key,saved.path,saved.at);
        if (!side.missing) return;
      } catch(_) { /* The saved folder cannot be opened any more. */ }
    }
    await this.load(key,fallback);
  }

  async load(key, dir, focus) {
    const side = this.sides[key];
    const previous = side.path, before = previous ? this.highlighted(key) : null;
    const data = await this.request({op:"list", target:key === "mine" ? "local" : this.target, dir});
    side.path = data.path;
    side.parent = data.parent;
    side.rows = data.rows;
    side.limited = data.limited;
    side.missing = data.missing;
    side.picked.clear();
    side.at = null;
    side.moved = false;
    if (side.input.value() !== data.path || side.shown !== data.path) side.search.set_value("");
    side.shown = data.path;
    side.input.set_value(data.path);
    const below = data.path.replace(/\/$/,"")+"/";
    const name = focus || (previous === data.path ? before :
      previous?.startsWith(below) ? previous.slice(below.length).split("/")[0] : null);
    const at = name ? this.entries(key).findIndex(row => row[0] === name) : -1;
    if (at >= 0) { side.at = at; side.moved = true; }
    side.scroll?.scroll_to_item(at >= 0 ? at : 0);
    this.remember();
  }

  go(cx, key, dir) {
    if (key === "theirs" && this.target === "local") { this.status = "Choose a server first."; return; }
    this.step(cx,"Opening folder…",async () => {
      await this.load(key, dir || this.sides[key].input.value().trim() || "~");
      this.status = "";
    });
  }

  server(cx, target) {
    if (this.busy) return;
    this.choose(target);
    setShared("transfer.last",target);
    this.showServer(cx);
  }

  // A different server starts clean: nothing stays ticked for the previous one.
  showServer(cx) {
    this.shownTarget = this.target;
    const side = this.sides.theirs;
    side.path = ""; side.parent = ""; side.rows = []; side.missing = false; side.limited = false;
    side.search.set_value("");
    side.input.set_value("~");
    side.at = null;
    this.sides.mine.picked.clear();
    side.picked.clear();
    this.sent = [];
    this.status = "";
    if (this.target !== "local") this.step(cx,"Opening folder…",async () => {
      await this.restore("theirs",this.startDir(this.target) || "~");
      this.status = "";
    });
  }

  // from "mine" uploads to the server, from "theirs" downloads to this computer.
  copyAcross(cx, from, clipboard=false) {
    const up = from === "mine";
    const source = this.sides[from], dest = this.sides[up ? "theirs" : "mine"];
    if (this.target === "local") { this.status = "Choose a server first."; return; }
    if (!dest.path) { this.status = "Open the destination folder first."; return; }
    const files = [...source.picked].map(name => source.path.replace(/\/$/,"")+"/"+name);
    if (!clipboard && !files.length) { this.status = "Tick at least one file first."; return; }
    this.sent = [];
    this.step(cx, up ? "Sending to server… please wait." : "Getting from server… please wait.", async () => {
      const done = await this.request({op:clipboard ? "clip" : "files", files,
        src:up ? "local" : this.target, target:up ? this.target : "local", dir:dest.path, name:""});
      source.picked.clear();
      await this.load(up ? "theirs" : "mine", dest.path);
      this.sent = done;
      this.status = "Done. " + done.length + " file(s) " + (up ? "sent to the server" : "saved on this computer") +
        " in " + dest.path;
    });
  }

  renderSimple(cx) {
    const t = theme();
    const btn = (id,label,fn,hot=false,always=false) => div().id(id).rounded(7).px(11).py(7)
      .bg(hot?t.solid:t.raised).text_color(hot?t.solid_foreground:t.foreground)
      .cursor_pointer().hover(s=>s.opacity(0.8)).on_click((_,c)=>{
        if (always || !this.busy) { fn(c); c.notify(); }
      }).child(label);
    const remote = this.target !== "local";
    const serverName = remote ? this.target.slice(this.target.indexOf(":")+1) : "not chosen";
    const input = state => Input.new(state).flex_1().min_w(0).h(32).px(8).rounded(6)
      .bg(t.background).border_1().border_color(t.input).text_color(t.foreground);
    const column = (key, title, action) => {
      const side = this.sides[key], active = this.active === key;
      const entries = this.entries(key), at = this.cursor(key,entries);
      const list = v_flex().id("list-"+key).h(340).flex_none().gap(2).overflow_y_scrollbar();
      if (side.scroll) list.track_scroll(side.scroll);
      entries.forEach(([name,folder,size,modified],i) => {
        const picked = side.picked.has(name);
        // Size and date appear only while sorting or filtering by them.
        const dated = side.sort === "date" || side.from.value() || side.to.value();
        const sized = !folder && (side.sort === "size" || side.minSize.value() || side.maxSize.value());
        const detail = name === ".." ? "" :
          [sized ? sizeText(size) : "", dated ? dateText(modified) : ""].filter(Boolean).join("  ·  ");
        const item = row().id(key+"-"+i).rounded(6).px(8).py(4).cursor_pointer()
          .hover(s=>s.bg(t.raised))
          .on_click((_,c) => {
            if (this.busy) return;
            this.active = key;
            side.at = i;
            this.open(c,key,[name,folder]);
            c.notify();
          })
          .child(div().w(16).text_color(picked ? t.accent : t.muted).child(folder ? "▸" : picked ? "✓" : "□"))
          .child(compact(name === ".." ? ".. (up one folder)" : folder ? name+"/" : name));
        if (active && i === at) item.bg(t.raised).border_1().border_color(t.accent);
        else if (picked) item.bg(t.raised);
        if (detail) item.child(div().flex_none().text_size(11).text_color(t.muted).child(detail));
        list.child(item);
      });
      if (!entries.length) list.child(div().px(8).text_color(t.muted).child(
        side.missing ? "This folder does not exist" : side.search.value() || this.filtered(key) ? "No match" :
          side.path ? "Empty folder" : "Not opened yet"));
      if (side.rows.length > 300 || side.limited)
        list.child(div().px(8).text_color(t.muted).child("Long folder. Search to find more."));
      const search = input(side.search);
      if (active) search.border_color(t.accent);
      const panel = v_flex().flex_1().min_w(0).gap(8)
        .child(div().font_semibold().text_color(active ? t.accent : t.foreground).child(title))
        .child(row().child(input(side.input))
          .child(btn("up-"+key,"↑",c => { if (side.path) this.go(c,key,side.parent); })))
        .child(row().child(search)
          .child(btn("filter-"+key, this.sortLabel(side,side.sort) + (this.filtered(key) ? "  •" : ""),
            () => { this.active = key; this.filters = !this.filters; }, this.filtered(key))));
      if (this.filters) {
        const sorts = row().child(div().text_color(t.muted).child("Sort"));
        for (const sort of ["name","date","size"])
          sorts.child(btn("sort-"+sort+"-"+key, this.sortLabel(side,sort), () => this.sortBy(key,sort), side.sort === sort));
        sorts.child(btn("reset-"+key,"Reset",() => {
          for (const name of ["minSize","maxSize","from","to"]) side[name].set_value("");
          side.sort = "name"; side.reverse = false; side.at = null;
        }));
        panel.child(sorts)
          .child(row().child(input(side.minSize)).child(input(side.maxSize)))
          .child(row().child(input(side.from)).child(input(side.to)));
        if (this.badFilter(key)) panel.child(div().text_color(t.accent)
          .child("Use sizes like 500kb or 2mb, and dates like 2026-12-01 or 7d."));
      }
      panel.child(list);
      // The action appears once something is ticked.
      if (side.picked.size) panel.child(btn("copy-"+key, action+"  ("+side.picked.size+")", c => this.copyAcross(c,key), true));
      return panel;
    };
    const named = machines().filter(m => m.name);
    const body = v_flex().id("transfer-simple").size_full()
      .on_key_down((e,c) => this.keypress(e,c)).p(16).gap(12).bg(t.popover)
      .text_size(13).text_color(t.foreground).overflow_y_scrollbar()
      .child(row().child(compact("Transfer files").font_semibold().text_size(16))
        .child(btn("clip-send","Send clipboard",c => this.copyAcross(c,"mine",true)))
        .child(btn("more","More",() => this.advanced = true))
        .child(btn("close","✕",() => closeOverlay(props().overlay),false,true)));
    if (named.length > 1 || !remote || this.target !== "machine:"+named[0]?.name) {
      const servers = row();
      for (const m of named)
        servers.child(btn("s-"+m.name, m.name, c => this.server(c,"machine:"+m.name), this.target === "machine:"+m.name));
      if (!named.length) servers.child(compact("Connect a machine in Herdr, or add an SSH host under More."));
      body.child(servers);
    }
    body.child(h_flex().gap(16).items_start().flex_none()
      .child(column("mine","This computer","Send to server  →"))
      .child(column("theirs",serverName,"←  Get to this computer")));
    if (this.handle) body.track_focus(this.handle);
    body.child(div().text_size(11).text_color(t.muted)
      .child("↑↓ move · Enter open/tick · Ctrl+Enter copy · Tab switch side · Ctrl+F filter · Esc back/close"));
    // A message shows only when there is something to say.
    if (this.status) {
      const message = row().child(compact(this.status).text_color(this.busy ? t.accent : t.muted));
      if (this.sent.length) message.child(btn("copy-sent","Copy saved path",c => {
        c.write_to_clipboard(this.sent.join("\n"));
        this.status = "Path copied.";
      }));
      body.child(message);
    }
    return body;
  }

  async request(data) {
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
    this.note = "Destination selected for this transfer.";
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
    if (!this.advanced) return this.renderSimple(cx);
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
        .child(btn("simple","← Simple view",c=>{this.advanced=false; if (this.shownTarget!==this.target) this.showServer(c);}))
        .child(btn("downloads","Downloads",()=>{const source=this.target, start=this.rootInput.value();
          closeOverlay(props().overlay);
          openOverlay({mod:"transfer-download",kind:"popup",at:"top",offset:38,width:740,height:0.8,props:{source,start}});}))
        .child(btn("close","Close",()=>closeOverlay(props().overlay))))
      .child(row().child(label("Destination")).child(compact(this.target))
        .child(btn("choose","Change",()=>this.choices=!this.choices))
        .child(btn("remember","Remember",()=>{setShared(this.key,this.target); this.note="Saved for this space.";})));
    if (this.busy) body.child(div().text_color(t.accent).child(this.note));
    if (this.choices) {
      body.child(row().child(label("Paste format"))
        .child(btn("format",this.tag?"Claude @":"Plain path",()=>this.tag=!this.tag)));
      body.child(row().child(btn("here","This computer",()=>this.choose("local")))
        .child(label("SSH host")).child(input(this.host))
        .child(btn("use","Use SSH",()=>this.choose("ssh:"+this.host.value().trim()))));
      for (const m of machines()) if (m.name) body.child(btn("m"+m.name,m.name,()=>this.choose("machine:"+m.name)));
      for (const [name,dir,host] of this.projects) body.child(btn("p"+name,name+" · "+host,()=>this.choose("project:"+name,dir)));
    }
    body.child(row().child(label("Save to")).child(input(this.folder)))
      .child(row().child(label("Save As")).child(input(this.name))
        .child(btn("clip","Save only",c=>this.send(c,"clip")))
        .child(btn("clip-paste","Save & paste",c=>this.send(c,"clip",null,false,this.target,true),true)))
      .child(div().text_size(12).text_color(t.dim).child("Leave the filename blank for automatic naming. Save As applies to clipboard items."))
      .child(div().id("drop").rounded(8).border_1().border_color(t.border).p(12)
        .on_drop((e,c)=>this.send(c,"files",e.paths))
        .child(row().child(compact("Drop files here to send to "+this.target))
          .child(btn("files","Choose files",c=>this.send(c,"pick")))
          .child(btn("recent","Recent uploads",c=>this.showRecent(c),!!this.recent))));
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
    body
      .child(row().child(label("Project path")).child(input(this.rootInput))
        .child(btn("worktree","Worktree",c=>this.openTree(c),true))
      )
      .child(row().child(label("Local folder")).child(input(this.local))
        .child(btn("browse","Browse both",c=>this.list(c))))
      .child(div().text_color(this.busy?t.accent:t.muted).child(this.note));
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
      d.rows.slice(0,500).forEach(([name,folder],i)=>{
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
        d.rows.slice(0,500).forEach(([name,folder],j)=>{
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
