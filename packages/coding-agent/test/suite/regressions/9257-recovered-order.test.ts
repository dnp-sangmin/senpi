import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, expect, it } from "vitest";
import { SessionManager } from "../../../src/core/session-manager.ts";
import type { Harness } from "../harness.ts";
import { createBoundLifecycleHarness } from "../lifecycle-test-harness.ts";
const hs: Harness[]=[]; afterEach(()=>hs.splice(0).forEach(h=>h.cleanup()));
async function run(interrupted=false){
 let s!: Harness["session"]; let ticket:any; let admit:any; let release!:()=>void; const held=new Promise<void>(r=>release=r);
 const h=await createBoundLifecycleHarness({persistSession:true,tools:[{name:"echo",label:"Echo",description:"",parameters:{type:"object",properties:{value:{type:"string"}}},execute:async()=>({content:[{type:"text",text:"x"}],details:{}})} as any],extensionFactories:[pi=>pi.on("message_end",async e=>{if(e.message.role==='toolResult') await held;})]}); hs.push(h); s=h.session; h.setResponses([fauxAssistantMessage([{...fauxToolCall('echo',{value:'x'}),id:'c'}],{stopReason:'toolUse'}),fauxAssistantMessage('ok')]); const src=s.workObligations.open('task','children'); ticket=src.transfer('q').ticket(); s.subscribe(e=>{if(e.type==='message_end'&&e.message.role==='toolResult') setImmediate(()=>{admit=s.sendCustomMessage({customType:'delivery',content:'d',display:false},{triggerTurn:true,ticket});}); if(interrupted&&e.type==='message_start'&&e.message.role==='custom') void s.abort();}); await s.prompt('p'); await new Promise(r=>setTimeout(r,100)); release(); await admit; const f=h.sessionManager.getSessionFile()!; const r=await SessionManager.open(f).buildSessionContext(); const vals=r.messages.filter(m=>m.role==='user'||m.role==='toolResult'||m.role==='custom').map(m=>m.role==='custom'?m.customType:m.role); expect(vals).toEqual(['user','toolResult','delivery']); expect(new Set(vals).size).toBe(vals.length);
}
it('flushes mixed toolResult before ticket message_start',()=>run(false));
it('recovers order after abort without duplicates',()=>run(true));
