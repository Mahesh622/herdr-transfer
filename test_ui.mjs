// Exercise the real action handlers without connecting to the user's session.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const pickerSource=readFileSync(new URL("transfer/main.js",import.meta.url),"utf8");
assert.match(pickerSource,/import \{[^}]*\bwindow\b[^}]*\} from "herdr"/);
assert.ok(!pickerSource.includes("Copy & paste"));
const source = readFileSync(new URL("transfer/main.js", import.meta.url),"utf8")
  .replace(/^import [^;]+;/gm,"").replace("export default class Transfer","class Transfer");
let active = "build/t12";
const events = [];
const context = {
  View:class {}, InputState:{new:({value})=>({value:()=>value,on:()=>{}})},
  focused:()=>({space:"build/s1",terminal:active,pane:"build/p1"}),
  terminals:()=>[{address:active, program:{key:"claude"}}],
  spaces:()=>[{id:"build/s1",machine:"build"}],
  checking:()=>true,shared:()=>null,props:()=>({overlay:4}),
  closeOverlay:id=>events.push(id),run:name=>events.push(name)
};
const view = vm.runInNewContext(source+"\nnew Transfer()",context);
let pending, clipboard;
const cx = {write_to_clipboard:text=>{clipboard=text;events.push(text);},
  read_from_clipboard:()=>clipboard, sleep:async()=>{},timer:{every(){}},
  notify(){},spawn:fn=>pending=fn(cx)};
context.window=()=>({active:true});
context.nextCommand=()=>new Promise(()=>{});
view.init({},cx);
assert.equal(view.target,"machine:build");
view.paths=["/tmp/image.png"];
view.reference(cx,true);
await pending;
assert.deepEqual(events.splice(0),["@/tmp/image.png","pane.focus","terminal.paste",4]);
cx.sleep=async ms=>{if(ms===30)active="other/t1";};
view.reference(cx,true);
await pending;
assert.deepEqual(events.splice(0),["@/tmp/image.png","pane.focus"]);
active="build/t12";
cx.sleep=async()=>{};
view.tag=false;
view.reference(cx,false);
assert.deepEqual(events.splice(0),["/tmp/image.png"]);
active="other/t1";
view.reference(cx,true);
await pending;
assert.equal(events.length,0);
active="build/t12";
view.paths=["/tmp/evil\ncommand"];
view.reference(cx,true);
await pending;
assert.equal(events.length,0);
console.log("Reference, focus and paste checks passed");
const prefs = new Map();
context.shared=k=>prefs.get(k);
context.setShared=(k,v)=>prefs.set(k,v);
context.InputState.new=({value})=>({value:()=>value,set_value:v=>value=v,on:()=>{}});
context.focused=()=>({space:"build/s1",terminal:active,cwd:"/repo/feature/src"});
view.init({},cx);
cx.notify=()=>{};
cx.spawn=fn=>pending=fn(cx);
let root = "/repo/feature";
view.request=async req=>{
  assert.equal(req.target,"machine:build");
  return {path:root,rows:[]};
};
view.openTree(cx);
await pending;
view.setFolder("docs/screenshots");
assert.equal(view.folder.value(),root+"/docs/screenshots");
view.setFolder("../escape");
assert.equal(view.folder.value(),root+"/docs/screenshots");
view.init({},cx);
view.openTree(cx,null,true);
await pending;
assert.equal(view.folder.value(),root+"/docs/screenshots");
root="/repo/other";
view.openTree(cx);
await pending;
assert.equal(view.folder.value(),"~/.cache/herdr-uploads");
view.setFolder("docs");
view.setFolder("");
assert.equal(view.folder.value(),"~/.cache/herdr-uploads");
console.log("Per-worktree preference checks passed");

const quick = readFileSync(new URL("transfer-quick/main.js",import.meta.url),"utf8")
  .replace(/^import [^;]+;/gm,"").replace("export default class QuickPaste","class QuickPaste");
let program = "claude";
let moved = false;
context.terminals=()=>[{address:active,program:{key:program}}];
context.checking=()=>false;
context.window=()=>({active:true});
context.appHome=()=>"/test";
context.exec=async (_,args)=>{
  const req=JSON.parse(args[1]);
  assert.equal(req.op,"clip");
  assert.equal(req.target,"machine:build");
  assert.equal(req.folders["/repo/feature"],"docs/screenshots");
  if(moved) active="other/t1";
  return {code:0,stdout:'["/tmp/clip.png"]'};
};
const q = vm.runInNewContext(quick+"\nnew QuickPaste()",context);
q.init({},cx);
await pending;
assert.deepEqual(events.splice(0),["@/tmp/clip.png",4,"terminal.paste"]);
program="codex";
q.init({},cx);
await pending;
assert.deepEqual(events.splice(0),["/tmp/clip.png",4,"terminal.paste"]);
moved=true;
q.init({},cx);
await pending;
assert.equal(events.length,0);
assert.match(q.message,/focus/);
active="t1";
program="ssh";
q.init({},cx);
assert.deepEqual(events.splice(0),[4,"mod.open"]);
console.log("Quick paste, changed focus and unknown SSH checks passed");

function loadMod(folder, name, env) {
  const code = readFileSync(new URL(folder+"/main.js",import.meta.url),"utf8")
    .replace(/^import [^;]+;/gm,"").replace("export default class "+name,"class "+name);
  return vm.runInNewContext(code+"\nnew "+name+"()",{...env});
}
active="build/t12";
let options;
context.openOverlay=o=>options=o.props;
cx.timer={after:(_,fn)=>fn()};
cx.read_from_clipboard=()=>"@/srv/report.pdf";
loadMod("transfer-fetch","Fetch",context).init({},cx);
assert.equal(options.quick,true);
context.props=()=>options;
const downloads=loadMod("transfer-download","Downloads",context);
let request;
downloads.request=async (op,req)=>{
  if(op==="find"){
    assert.equal(req.query,"/srv/report.pdf");
    return {root:"/repo/feature",folder:"/srv",rows:[["report.pdf",false]],exact:req.query};
  }
  assert.equal(op,"download");
  request=req;
  return ["/tmp/here/report.pdf"];
};
prefs.set('transfer.download.["machine:build","/repo/feature"]',"/tmp/here");
const tasks=[];
const dc={notify(){},sleep:async()=>new Promise(r=>setTimeout(r,5)),spawn:fn=>tasks.push(fn(dc))};
downloads.init({},dc);
await tasks[0];
assert.equal(downloads.target,"machine:build");
assert.equal(request.files[0],"/srv/report.pdf");
assert.equal(request.dest,"/tmp/here");
assert.equal(request.quick,true);
assert.equal(downloads.results[0],"/tmp/here/report.pdf");
console.log("Quick download and saved directory checks passed");

context.focused=()=>({space:"build/s1",tab:"sample-tab",terminal:active,cwd:"/repo/other-checkout\n"});
const sheet="sales-report-vs-monthly-budget-2026-12-10.xlsx";
const full="/srv/example/.claude/worktrees/example-feature/docs/example-feature/"+sheet;
for (const path of [full,sheet,"srvsmbxlsx"]) {
  options={quick:true,path:path+"\n"};
  const popup=loadMod("transfer-download","Downloads",context);
  let downloaded=false;
  popup.request=async(op,req)=>{
    if(op==="find"){
      assert.equal(req.root,"/repo/other-checkout");
      assert.equal(req.query,path);
      return {root:"/repo",folder:"/repo",rows:[[sheet,false]],exact:path==="srvsmbxlsx"?null:full};
    }
    assert.equal(op,"download");
    assert.equal(req.files[0],full);
    downloaded=true;
    return ["/tmp/"+sheet];
  };
  const index=tasks.length;
  popup.init({},dc);
  await tasks[index];
  assert.equal(downloaded,path!=="srvsmbxlsx");
  assert.equal(popup.rows.length,1);
}
console.log("Custom tab, full spreadsheet path, basename and fuzzy-selection checks passed");

active="build/t12";
context.checking=()=>true;
context.props=()=>({overlay:4});
cx.read_from_clipboard=()=>clipboard;
const picker=loadMod("transfer","Transfer",context);
picker.init({},dc);
picker.request=async req=>{
  assert.equal(req.op,"recent");
  assert.equal(req.target,"machine:build");
  return ["/tmp/clip.png","/tmp/report.xlsx"];
};
const start=tasks.length;
picker.showRecent(dc);
assert.equal(picker.recent[0],"/tmp/clip.png");
await tasks[start];
assert.equal(picker.recent.length,2);
picker.toggleRecent("/tmp/report.xlsx");
picker.toggleRecent("/tmp/clip.png");
picker.tag=true;
picker.reference(cx,false);
assert.equal(events.at(-1),"/tmp/report.xlsx\n/tmp/clip.png");
events.length=0;
picker.reference(cx,true);
await pending;
assert.deepEqual(events.splice(0),["@/tmp/report.xlsx @/tmp/clip.png","terminal.paste",4]);
picker.choose("local");
assert.equal(picker.paths.length,0);
assert.equal(picker.recent,null);
console.log("Recent files, multi-select and destination isolation passed");

context.checking=()=>false;
context.props=()=>({overlay:77});
context.terminals=()=>[{address:active,program:{key:"codex"}}];
context.exec=async()=>({code:0,stdout:'["/tmp/Budget (2).xlsx"]'});
events.length=0;
const excel=loadMod("transfer-quick","QuickPaste",context);
cx.timer.every=()=>{};
let reads=0;
cx.read_from_clipboard=()=>++reads<3?"file:///local/Budget.xlsx":clipboard;
excel.init({},cx);
assert.equal(excel.waiting,true);
await pending;
assert.equal(excel.waiting,false);
assert.equal(reads,3);
assert.deepEqual(events.splice(0),['"/tmp/Budget (2).xlsx"',77,"terminal.paste"]);
cx.read_from_clipboard=()=>"changed";
excel.init({},cx);
await pending;
assert.match(excel.message,/Clipboard changed/);
assert.equal(events.includes("terminal.paste"),false);
console.log("Excel path quoting, delayed clipboard and stale clipboard checks passed");

const conflict=loadMod("transfer-download","Downloads",context);
context.checking=()=>true;
conflict.selected=new Set();
let suggested="", focusedName=false;
conflict.name={value:()=>suggested,set_value:v=>suggested=v,focus:()=>focusedName=true};
conflict.dest={value:()=>"/tmp"};
conflict.toggleSelection("/remote/report.xlsx");
assert.equal(suggested,"report.xlsx");
conflict.request=async(op,req)=>{
  if(op==="progress") return 0;
  if(req.name==="report.xlsx") throw Error("Name already in use: report.xlsx");
  return ["/tmp/"+req.name];
};
await conflict.download(dc,true);
assert.equal(suggested,"report (2).xlsx");
assert.ok(focusedName);
assert.equal(conflict.selected.size,1);
await conflict.download(dc);
assert.equal(conflict.results[0],"/tmp/report (2).xlsx");
assert.equal(conflict.selected.size,0);
console.log("Save As collision and retry passed");
