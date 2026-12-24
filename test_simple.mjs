// Run the new screen's search, sort and render with stand-in UI objects.
import {readFileSync} from "node:fs"; import vm from "node:vm"; import assert from "node:assert/strict";
const src=readFileSync(new URL("transfer/main.js",import.meta.url),"utf8").replace(/^import [^;]+;/gm,"").replace("export default class Transfer","class Transfer");
const any=()=>new Proxy(function(){},{get:(_,k)=>k===Symbol.toPrimitive?()=>"":any(),apply:()=>any()});
let task;
const ctx={View:class{},InputState:{new:({value})=>({value:()=>value,set_value:v=>value=v,on(){}})},Input:any(),ScrollHandle:{new:()=>({scroll_to_item(){}})},closeOverlay:()=>{},
  div:any(),h_flex:any(),v_flex:any(),theme:any(),focused:()=>({space:"s",terminal:"t1"}),terminals:()=>[],
  spaces:()=>[{id:"s"}],machines:()=>[{name:"box"}],shared:()=>null,setShared:()=>{},checking:()=>false,props:()=>({})};
const v=vm.runInNewContext(src+"\nnew Transfer()",{...ctx});
const rows=[["b10.txt",false,5,300],["b2.txt",false,900,100],["Zed",true,1,50],[".x",false,1,1],["a.log",false,50,200]];
v.request=async r=>r.op==="projects"?[]:{path:r.dir,rows:rows.map(x=>[...x])};
const cx={notify(){},spawn:f=>{task=f(cx);}};
v.init({},cx); await task;
const names=()=>v.visibleRows("mine").map(r=>r[0]).join(" ");
const press=(key,control=false)=>v.keypress({key,modifiers:{control}},{...cx,stop_propagation(){}});
const set=(n,x)=>v.sides.mine[n].set_value(x);
assert.equal(names(),"Zed a.log b2.txt b10.txt");
v.sortBy("mine","name"); assert.equal(names(),"Zed b10.txt b2.txt a.log");
v.sortBy("mine","date"); assert.equal(names(),"Zed b10.txt a.log b2.txt");
v.sortBy("mine","date"); assert.equal(names(),"Zed b2.txt a.log b10.txt");
v.sortBy("mine","size"); assert.equal(names(),"Zed b2.txt a.log b10.txt");
v.sortBy("mine","name");
set("minSize","10b"); assert.equal(names(),"Zed a.log b2.txt");
set("maxSize","0.5kb"); assert.equal(names(),"Zed a.log");
set("minSize",""); set("maxSize","junk"); assert.equal(v.badFilter("mine"),true); set("maxSize","");
set("from","2020-01-01"); assert.equal(names(),""); set("from","");
set("to","1d"); assert.equal(names(),"Zed a.log b2.txt b10.txt"); set("to","");
v.sides.mine.path="/h/d"; v.sides.mine.parent="/h"; v.active="mine";
assert.equal(v.entries("mine")[0][0],".."); assert.equal(v.cursor("mine"),1);
press("down"); v.enter(cx,"mine"); assert.ok(v.sides.mine.picked.has("a.log"));
press("up"); press("up"); v.enter(cx,"mine"); await task; assert.equal(v.sides.mine.path,"/h");
v.sides.mine.parent="/"; set("search","ze"); v.enter(cx,"mine"); await task;
assert.equal(v.sides.mine.path,"/h/Zed"); assert.equal(v.sides.mine.search.value(),"");
press("tab"); assert.equal(v.active,"theirs"); press("tab");
press("f",true); assert.equal(v.filters,true); v.render(cx);
press("s",true); assert.equal(v.sides.mine.sort,"date"); press("r",true); assert.equal(v.sides.mine.reverse,true);
set("search","x"); press("escape"); assert.equal(v.sides.mine.search.value(),"");
v.sides.theirs.path="/srv"; let sent; const real=v.request;
v.request=async r=>{if(r.op==="files"){sent=r;return ["/srv/b2.txt"];} return real(r);};
set("search","b2"); v.transfer(cx,"mine"); await task;
assert.equal(sent.files.join(),"/h/Zed/b2.txt"); assert.equal(sent.dir,"/srv");
console.log("search, filters, sort, keyboard and render passed");

// Several machines: a new server starts clean and is remembered.
const saved=new Map();
ctx.machines=()=>[{name:"one"},{name:"two"}];
ctx.shared=k=>saved.get(k); ctx.setShared=(k,val)=>saved.set(k,val);
const seen=[];
const multi=vm.runInNewContext(src+"\nnew Transfer()",{...ctx});
multi.request=async r=>{if(r.op==="projects")return [];seen.push(r.target);return {path:r.dir,parent:"/",rows:[]};};
multi.init({},cx); await task;
assert.equal(multi.target,"machine:one");
multi.sides.mine.picked.add("a.log"); multi.sides.theirs.picked.add("old.txt");
multi.server(cx,"machine:two"); await task;
assert.equal(seen.at(-1),"machine:two");
assert.equal(multi.sides.mine.picked.size+multi.sides.theirs.picked.size,0);
const again=vm.runInNewContext(src+"\nnew Transfer()",{...ctx});
again.request=multi.request; again.init({},cx); await task;
assert.equal(again.target,"machine:two");
again.choose("machine:one"); again.showServer(cx); await task;
assert.equal(again.shownTarget,"machine:one");
assert.equal(seen.at(-1),"machine:one");
// Getting copies only what is ticked on the server side.
again.sides.mine.picked.add("local.txt"); again.sides.theirs.picked.add("remote.txt");
again.sides.theirs.path="/srv";
let got; again.request=async r=>{if(r.op==="files"){got=r;return ["x"];} return {path:r.dir,parent:"/",rows:[]};};
again.copyAcross(cx,"theirs"); await task;
assert.equal(got.files.join(),"/srv/remote.txt");
assert.equal(got.src,"machine:one");
assert.equal(got.target,"local");
console.log("several machines and one-side copy passed");

// Tick on this computer, move to the server to pick the folder, then Ctrl+Enter.
again.sides.mine.picked.clear(); again.sides.theirs.picked.clear();
again.sides.mine.path="/home/me"; again.sides.mine.picked.add("report.pdf");
again.sides.theirs.path="/srv/inbox"; got=null;
again.transfer(cx,"theirs"); await task;
assert.equal(got.files.join(),"/home/me/report.pdf");
assert.equal(got.src,"local");
assert.equal(got.target,"machine:one");
assert.equal(got.dir,"/srv/inbox");
console.log("ticks sent from the destination side passed");

// Going up highlights the folder left, and reopening restores folders, highlight, sort and side.
const state=new Map();
ctx.shared=k=>state.get(k); ctx.setShared=(k,val)=>state.set(k,val);
const tree={"/h":[["alpha",true,0,1],["work",true,0,2]],"/h/work":[["a.txt",false,1,1],["b.txt",false,2,2]]};
const listing=async r=>{
  if(r.op==="projects")return [];
  const dir=r.dir.startsWith("~")?"/h":r.dir;
  return {path:dir,parent:dir.slice(0,dir.lastIndexOf("/"))||"/",rows:tree[dir]||[],missing:!tree[dir]};
};
const open=async()=>{const w=vm.runInNewContext(src+"\nnew Transfer()",{...ctx});w.request=listing;w.init({},cx);await task;return w;};
const first=await open();
first.go(cx,"theirs","/h/work"); await task;
first.go(cx,"theirs","/h"); await task;
assert.equal(first.highlighted("theirs"),"work");
first.go(cx,"theirs","/h/work"); await task;
first.active="theirs"; first.sortBy("theirs","size"); first.move("theirs",1);
const left=first.highlighted("theirs");
const second=await open();
assert.equal(second.sides.theirs.path,"/h/work");
assert.equal(second.sides.theirs.sort,"size");
assert.equal(second.highlighted("theirs"),left);
assert.equal(second.active,"theirs");
delete tree["/h/work"];
assert.equal((await open()).sides.theirs.path,"/h");
console.log("reopen and focus-on-up passed");

