const fs=require('node:fs'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom');
for(const collapsed of [false,true]){
  const dom=new JSDOM(fs.readFileSync('ui/index.html','utf8'),{runScripts:'outside-only',url:'http://localhost/'}),w=dom.window,d=w.document;
  const logo=d.querySelector('.agent-brand-logo');assert.equal(logo.getAttribute('width'),'200');assert.equal(logo.getAttribute('height'),'75');
  assert.equal(d.querySelectorAll('#agent-brand-version').length,1);assert.ok(d.querySelector('.agent-account-login-version #agent-brand-version'));
  assert.equal(d.querySelector('.agent-account button'),null,'account actions are not nested');
  w.localStorage.setItem('keeper-sidebar-collapsed',String(collapsed));w.eval(fs.readFileSync('ui/sidebar-toggle.js','utf8'));
  const button=d.querySelector('#agent-sidebar-toggle'),row=button.parentElement,content=d.querySelector('#agent-sidebar-content');
  const launch=d.createElement('button');launch.className='history-launch';row.prepend(launch);
  for(const state of [collapsed,!collapsed,collapsed]){
    assert.equal(content.hidden,state);assert.equal(row.parentElement.id,state?'agent-sidebar':'agent-sidebar-content');
    assert.equal(button.getAttribute('aria-expanded'),String(!state));assert.equal(d.querySelector('.agent-sidebar-foot').parentElement.id,'agent-sidebar');
    assert.equal(launch.parentElement,button.parentElement,'search and collapse share a row');button.click();
  }
  dom.window.close();
}
console.log('PASS: logo sizing, account version, shared search row, collapse/expand and saved state');
