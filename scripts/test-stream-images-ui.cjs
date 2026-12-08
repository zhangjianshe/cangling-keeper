const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {JSDOM}=require('jsdom');
const dom=new JSDOM(fs.readFileSync('ui/index.html','utf8'),{runScripts:'outside-only'}),context=dom.getInternalVMContext(),document=dom.window.document;
const style=document.createElement('style');style.textContent=fs.readFileSync('ui/agent.css','utf8');document.head.append(style);
const source=fs.readFileSync('ui/agent.js','utf8');
vm.runInContext(source.slice(source.indexOf('  function renderTaskChanges('),source.indexOf('  function renderProjects()')),context);
const messages=[{id:'question',role:'user',content:'读取项目',createdAt:1},{id:'old',role:'assistant',content:'旧回复',createdAt:2,modelMetadata:{source:'llm',model:'fixture',serverId:'fixture',requestedModel:'fixture'}},{id:'new',role:'assistant',content:'新回复',createdAt:3,modelMetadata:{source:'llm',model:'fixture',serverId:'fixture',requestedModel:'fixture',serverName:'Friendly model name',agentProfile:{name:'Agent name'},regenerateOf:'old'}}];
const run=(id,responseId)=>({id,responseId,tool:'read_file',arguments:{path:'README.md'},status:'succeeded',output:'file content',createdAt:3,updatedAt:1});
Object.assign(context,{$:s=>document.querySelector(s),agent:{selected:'session',detail:{sessionId:'session',messages,replyGroups:[{rootId:'old',versionIds:['old','new'],selectedId:'new'}],runs:[run('old-run','old'),run('new-run','new')],modelPending:true,streamingMessageId:'new',tasks:[{responseId:'new',status:'tool',step:2,createdAt:Date.now()-65000}]}},titleFor:()=> '读取项目文件',statusNames:{succeeded:'已完成',running:'正在执行'},closeModelMenu(){},regenerateReply(){},chooseReplyVersion(){},notice(){}});
context.window.keeperMarkdown={render:(node,text)=>{node.textContent=text;}};
for(const [start,end] of [['  function element(', '  function notice('],['  function renderPending(', '  async function saveEditedMessage('],['  function visibleMessages(', '  function replyAnchor('],['  function renderPlanProgress(', "  window.__KEEPER__.event.listen('agent-context-update'"],['  function updateAgentRun(',"  window.__KEEPER__.event.listen('agent-tool-update'"],['  async function reviewAgentTool(', '  async function runTool(']])vm.runInContext(source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start))),context);

dom.reconfigure({url:'http://127.0.0.1/'});
for(const file of ['vendor/marked.js','vendor/purify.min.js','vendor/highlight.min.js','vendor/katex/katex.min.js','markdown.js'])vm.runInContext(fs.readFileSync('ui/'+file,'utf8'),context);
const answer=context.agent.detail.messages.find(m=>m.id==='new');answer.content='![preview](/api/result.svg)';
context.renderConversation();
const originalBody=document.querySelector('[data-message-id="new"] .agent-message-body'),image=originalBody.querySelector('img');assert.ok(image);
for(let i=0;i<20;i++){
 answer.content+=' token';context.agent.detail.tasks[0].step=i+1;context.renderConversation();
 assert.equal(document.querySelector('[data-message-id="new"] .agent-message-body'),originalBody);
 assert.equal(document.querySelector('[data-message-id="new"] img'),image,'task updates must not recreate loaded images');
 assert.ok(originalBody.classList.contains('agent-markdown'));
}
context.agent.detail.modelPending=false;context.agent.detail.tasks[0].status='stopped';context.renderConversation();assert.equal(document.querySelector('[data-message-id="new"] img'),image,'stop retains preview');
context.agent.identityEpoch=1;context.agent.ownerKey='another-account';context.renderConversation();assert.notEqual(document.querySelector('[data-message-id="new"] img'),image,'no reuse across accounts');
console.log('PASS: streaming/task updates retain message bodies and images, stopping and account isolation');dom.window.close();
