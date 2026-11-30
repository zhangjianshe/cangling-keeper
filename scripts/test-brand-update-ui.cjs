const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),{JSDOM}=require('jsdom');
const dom=new JSDOM(fs.readFileSync('ui/index.html','utf8'),{runScripts:'outside-only'}),c=dom.getInternalVMContext(),d=dom.window.document,source=fs.readFileSync('ui/main.js','utf8');
Object.assign(c,{state:{},appUpdateBtnEl:d.querySelector('#app-update-btn')});vm.runInContext(source.slice(source.indexOf('function renderBrandUpdate('),source.indexOf('function applyAppUpdateProgress(')),c);
(async()=>{
 const hint=d.querySelector('#agent-brand-update'),version=d.querySelector('#agent-brand-version');version.textContent='v0.0.144';let resolve;c.invoke=()=>new Promise(r=>resolve=r);const pending=c.checkAppUpdate();assert.equal(hint.hidden,true);assert.equal(version.textContent,'v0.0.144','network check does not block or erase current version');
 resolve({current:'v0.0.144',latest:'v0.0.145',updateAvailable:true});await pending;assert.equal(hint.hidden,false);assert.match(hint.title,/v0.0.145/);
 let opened=0;dom.window.addEventListener('keeper-open-update',()=>opened++);vm.runInContext(source.slice(source.lastIndexOf("document.getElementById('agent-brand-update')")),c);hint.click();assert.equal(opened,1);
 c.invoke=async()=>({current:'v0.0.144',latest:'v0.0.144',updateAvailable:false});await c.checkAppUpdate();assert.equal(hint.hidden,true);
 c.invoke=async()=>{throw Error('offline');};await c.checkAppUpdate();assert.equal(hint.hidden,true);assert.equal(version.textContent,'v0.0.144');dom.window.close();console.log('PASS async brand updates: pending, newer version, open action, current version and offline fallback');
})().catch(e=>{console.error(e);process.exitCode=1});
