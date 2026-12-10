/* Keep workspace navigation separate from the Earth display controls. */
(() => {
  const main=document.getElementById('agent-main'),tools=main?.querySelector('.agent-header-tools');
  const skills=document.getElementById('agent-guidance-open');
  const data=tools?.querySelector('.guidance-trigger:not(#agent-guidance-open)');
  const chat=main?.querySelector('.earth-mode-option[aria-label="仅对话"]');
  if(!tools || !skills || !data || !chat)return;
  const group=document.createElement('div');group.className='earth-mode-options agent-workspace-options';group.setAttribute('role','group');group.setAttribute('aria-label','工作区视图');
  function icon(button,label,path){
    button.className='earth-mode-option';button.title=label;button.setAttribute('aria-label',label);button.setAttribute('aria-pressed','false');
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
    const shape=document.createElementNS(svg.namespaceURI,'path');shape.setAttribute('d',path);svg.append(shape);button.replaceChildren(svg);
  }
  icon(skills,'技能列表','M12 5C9 3 5 3 2 4v16c3-1 7-1 10 1 3-2 7-2 10-1V4c-3-1-7-1-10 1Zm0 0v16M5 8h4m-4 4h4m6-4h4m-4 4h4');
  icon(data,'项目数据','M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7h18');
  group.append(chat,skills,data);tools.prepend(group);
  const panel=main.querySelector('.keeper-project-browser');
  const workspace=main.querySelector('.agent-content-workspace');
  function sync(){
    const files=main.classList.contains('project-content-view');
    const guidance=files && panel?.getAttribute('aria-label')?.endsWith('技能列表');
    const fileSplit=!!workspace?.classList.contains('has-file-panel');
    skills.setAttribute('aria-pressed',String(!!guidance));data.setAttribute('aria-pressed',String(files&&!guidance));
    if(files || fileSplit)chat.setAttribute('aria-pressed','false');
  }
  new MutationObserver(sync).observe(main,{attributes:true,attributeFilter:['class']});
  if(panel)new MutationObserver(sync).observe(panel,{attributes:true,attributeFilter:['aria-label']});
  if(workspace)new MutationObserver(sync).observe(workspace,{attributes:true,attributeFilter:['class']});
  sync();
})();
