const {JSDOM}=require('jsdom'),fs=require('fs'),assert=require('node:assert/strict');
const dom=new JSDOM('<textarea id="agent-input" maxlength="32000"></textarea><div class="agent-compose-toolbar"><button class="agent-attachment-add"></button></div>',{runScripts:'outside-only',url:'https://localhost'}),w=dom.window;
Object.defineProperty(w,'isSecureContext',{value:true});let stopped=0,records=[],capture=0,health=true,denied=false,resolveRecognition;
const stream=()=>({getTracks:()=>[{stop(){stopped++;}}]});
Object.defineProperty(w.navigator,'mediaDevices',{value:{async getUserMedia(){capture++;if(denied){const e=new Error('denied');e.name='NotAllowedError';throw e;}return stream();}}});
w.MediaRecorder=class{static isTypeSupported(){return true;}constructor(){this.state='inactive';records.push(this);}start(){this.state='recording';}stop(){this.state='inactive';this.ondataavailable?.({data:new w.Blob(['audio'])});this.onstop?.();}};
const notices=[],agent={selected:'one',project:'project',identityEpoch:0,detail:{session:{}}};
w.eval(fs.readFileSync('ui/speech-input.js','utf8'));
const controller=w.createKeeperSpeechInput({agent,element:(tag,c)=>{const e=w.document.createElement(tag);e.className=c||'';return e;},notice:m=>notices.push(m),invoke:async(n)=>n==='agent_speech_status'?{available:health,message:'offline'}:new Promise(r=>resolveRecognition=r)});
const mic=w.document.querySelector('#agent-speech-input'),input=w.document.querySelector('#agent-input');let inputs=0;input.addEventListener('input',()=>inputs++);
const settle=()=>new Promise(r=>setTimeout(r,20));
(async()=>{
 input.value='已有内容';input.setSelectionRange(4,4);await mic.onclick();assert.equal(mic.getAttribute('aria-pressed'),'true');mic.onclick();await settle();input.value+=' 继续编辑';input.setSelectionRange(input.value.length,input.value.length);resolveRecognition({text:'识别文字'});await settle();assert.equal(input.value,'已有内容 继续编辑\n识别文字');assert.equal(inputs,1);assert.equal(stopped,1);
 await mic.onclick();mic.onclick();await settle();agent.selected='two';controller.update();resolveRecognition({text:'不应写入其他会话'});await settle();assert(!input.value.includes('其他会话'));
 await mic.onclick();w.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape'}));assert.equal(mic.getAttribute('aria-pressed'),'false');assert(notices.some(m=>m.includes('取消')));
 health=false;const before=capture;await mic.onclick();assert.equal(capture,before);assert(notices.some(m=>m.includes('offline')));
 health=true;denied=true;await mic.onclick();assert(notices.some(m=>m.includes('权限被拒绝')));assert.equal(mic.disabled,false);
 dom.window.close();console.log('PASS: capture/stop/release, draft-only insertion, concurrent typing retained, input event, stale session discard, Escape cancel, service and permission failures; no automatic send.');
})().catch(e=>{console.error(e);dom.window.close();process.exitCode=1;});
