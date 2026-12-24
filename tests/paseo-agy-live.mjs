// Exercise Paseo's real bundled Antigravity provider, replacing only the ACP child.
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {writeFileSync, readFileSync, mkdtempSync,mkdirSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import assert from "node:assert/strict";
import {run} from "../plugins/hooks/bridge.mjs";

const host=process.env.DIFFREPLAY_PASEO_TEST_HOST;
const home=process.env.DIFFREPLAY_PASEO_TEST_HOME;
assert.match(host??"",/^127\.0\.0\.1:\d+$/);
assert.ok(home?.startsWith("/private/tmp/")&&home.endsWith("/paseo-test"));
assert.ok(process.env.DIFFREPLAY_HOME);
const base=mkdtempSync(join(tmpdir(),"paseo-agy-"));
const cwd=join(base,"repo");
mkdirSync(cwd);
execFileSync("git",["init","-q"],{cwd});
const command=join(base,"agy");
writeFileSync(command,"#!"+process.execPath+"\n"+`
const {createInterface}=require("node:readline");
const fs=require("node:fs");
if(process.argv.includes("--version")){console.log("1.5.25");process.exit(0);}
const send=obj=>console.log(JSON.stringify({jsonrpc:"2.0",...obj}));
const select=(id,values)=>({id,name:id,category:id,type:"select",currentValue:values[0],options:values.map(value=>({name:value,value}))});
const configOptions=[select("model",["gemini"]),select("mode",["default","accept-edits","auto","plan"])];
let dir;
createInterface({input:process.stdin}).on("line",line=>{
 const {id,method,params}=JSON.parse(line);
 if(id===undefined)return;
 if(method==="initialize")return send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
 if(method==="session/prompt"){
   fs.writeFileSync(require("node:path").join(dir,"instant"),String(process.env.DIFFREPLAY_HOST_CAPTURE));
   send({method:"session/update",params:{sessionId:"agy-local",update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"Done"}}}});
   return send({id,result:{stopReason:"end_turn"}});
 }
 if(method==="session/new"||method==="session/load")dir=params.cwd;
 if(method==="session/set_config_option")configOptions.find(c=>c.id===params.configId).currentValue=params.value;
 send({id,result:{sessionId:"agy-local",configOptions}});
 if(method==="session/new")send({method:"session/update",params:{sessionId:"agy-local",update:{sessionUpdate:"available_commands_update",availableCommands:[]}}});
});
`,{mode:0o700});
const configFile=join(home,"config.json");
const config=JSON.parse(readFileSync(configFile,"utf8"));
assert.ok(config.plugins["diffreplay"].enabled);
config.agents={providers:{antigravity:{command:[command,"acp"],paseoTools:{enabled:false}}}};
writeFileSync(configFile,JSON.stringify(config,null,2));
function invoke(...args) {
 return JSON.parse(execFileSync("paseo",["--host",host,...args,"--json"],{cwd,encoding:"utf8",timeout:30000}));
}
assert.ok(invoke("reload").appliedPaths.includes("agents.providers"));
const agent=invoke("run","--provider","antigravity","--model","gemini","--cwd",cwd,"--title","DiffReplay fixture","--wait-timeout","20s","fixture");
assert.equal(agent.status,"completed",JSON.stringify(agent));
for(let i=0;i<30;i++){
 const {turns}=await run(cwd,{op:"history"});
 if(turns[0]?.ended){
   assert.equal(turns.length,1);
   const [turn]=turns;
   const diff=await run(cwd,{op:"diff",target:{turnId:turn.id},detail:true});
   assert.equal(turn.backend,"antigravity");
   assert.equal(diff.files.find(f=>f.path==="instant")?.after,"1",JSON.stringify({turn,diff}));
   console.log("Antigravity provider → immediate write → sealed turn",turn.session,turn.count,diff.warnings);
   break;
 }
 if(i===29)assert.fail("No sealed Antigravity turn");
 await delay(150);
}
