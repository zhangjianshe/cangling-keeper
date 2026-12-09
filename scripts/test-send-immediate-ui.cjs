const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),{JSDOM}=require('jsdom');
const dom=new JSDOM('<form id="agent-compose"></form><textarea id="agent-input"></textarea><div id="agent-timeline"><div id="agent-welcome"></div><div id="agent-messages"></div></div>',{runScripts:'outside-only'}),c=dom.getInternalVMContext(),d=dom.window.document;
const source=fs.readFileSync('ui/agent.js','utf8'),agent={selected:'s',project:'p',identityEpoch:0,detail:{messages:[{id:'old',role:'user',content:'hello'}]}};
let resolve,reject,calls=0,notices=[];
Object.assign(c,{agent,$:s=>d.querySelector(s),element:(tag,cls='',text='')=>{const n=d.createElement(tag);n.className=cls;n.textContent=text;return n},ensureSession:async()=>agent.selected,invoke:()=>{calls++;return new Promise((a,b)=>{resolve=a;reject=b})},bootstrap:async()=>{},select:async()=>{},notice:e=>notices.push(e)});
vm.runInContext(source.slice(source.indexOf('  function renderOutgoing('),source.indexOf('  function renderPending('))+'\nfunction renderPending(container){renderOutgoing(container)}',c);
vm.runInContext(source.slice(source.indexOf("  $('#agent-compose').onsubmit="),source.indexOf('  async function regenerateReply(')),c);
const submit=()=>d.querySelector('form').onsubmit({preventDefault(){}}),tick=()=>new Promise(setImmediate),out=()=>d.querySelector('.agent-outgoing');
(async()=>{
 d.querySelector('textarea').value='hello';const pending=submit();assert(out(),'message appears synchronously before any HTTP response');await tick();assert.equal(calls,1);await submit();assert.equal(calls,1,'duplicate submit blocked');
 agent.detail.messages.push({id:'new',role:'user',content:'hello'});c.renderOutgoing(d.querySelector('#agent-messages'));assert(!out(),'server checkpoint replaces temporary message, even for repeated text');resolve();await pending;assert(!out());
 agent.detail.messages=[];d.querySelector('textarea').value='<img src=x onerror=alert(1)>';const failed=submit();assert(out());assert(!out().querySelector('img'),'untrusted text is escaped');await tick();reject(Error('offline'));await failed;assert(!out());assert.equal(d.querySelector('textarea').value,'<img src=x onerror=alert(1)>','failed send retains draft');
 d.querySelector('textarea').value='another';const switched=submit();await tick();agent.selected='other';c.renderOutgoing(d.querySelector('#agent-messages'));assert(!out(),'pending message never leaks across sessions');agent.identityEpoch++;reject(Error('offline'));await switched;assert(!out());
 console.log('PASS immediate display, repeated text reconciliation, duplicate submit, escaped text, failure draft preservation and session/account isolation');
})().catch(e=>{console.error(e);process.exitCode=1});
