(() => {
 const formatFileSize=value=>{
  const bytes=Number(value);if(!Number.isFinite(bytes)||bytes<0)return '—';
  const units=['B','KB','MB','GB','TB'];let size=bytes,index=0;
  while(size>=1024&&index<units.length-1){size/=1024;index++;}
  return `${Number(size.toFixed(index?2:0))} ${units[index]}`;
 };
 window.createKeeperProjectBrowser=({invoke,agent,showConversation})=>{
  let rootId='main';
  const originalInvoke=invoke;
  invoke=(command,args)=>originalInvoke(command,args&&['agent_project_browse','agent_project_file_save','agent_project_entry_create','agent_project_entry_trash'].includes(command)?{...args,rootId}:args);
  const node=(tag,cls,text)=>{const el=document.createElement(tag);el.className=cls||'';if(text!==undefined)el.textContent=text;return el;};
  function entryIcon(entry){
   const ext=entry.name.includes('.')?entry.name.toLowerCase().split('.').pop():'';
   const types=[
    ['图片','#528c62','jpg jpeg png gif webp svg bmp ico tif tiff avif','M4 17l5-5 4 4 3-3 4 4M8 8h.01'],
    ['代码','#537cc0','js jsx ts tsx py java rs c cpp h hpp cs go rb php sh bash vue html htm css scss sql','M9 10l-3 3 3 3m6-6 3 3-3 3'],
    ['数据','#4d8b8b','json geojson topojson csv tsv xls xlsx parquet db sqlite sqlite3 xml yaml yml toml ini','M7 9h10M7 13h10M7 17h10M11 9v8'],
    ['压缩包','#a28151','zip rar gz tar tgz bz2 xz 7z zst','M12 3v3m0 2v2m0 2v2m-2 2h4v4h-4z'],
    ['PDF','#bc6565','pdf','M7 16v-6h3v3H7m5 3v-6h2l2 3-2 3z'],
    ['文档','#7281a2','md markdown txt log rst doc docx odt rtf','M7 10h10M7 14h10M7 18h6'],
    ['音频','#9a78ac','mp3 wav ogg flac aac m4a opus','M10 17V9l7-2v8m-7 0c-4-1-4 4 0 2m7-4c-4-1-4 4 0 2'],
    ['视频','#998066','mp4 mkv webm mov avi mpeg mpg','M10 9l6 4-6 4z']
   ];
   const type=entry.type==='directory'?['目录','#a7864b','', 'M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7h18']:types.find(t=>t[2].split(' ').includes(ext))||['文件','#858b94','','M7 11h10M7 15h7'];
   const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
   for(const [k,v] of Object.entries({viewBox:'0 0 24 24',width:'18',height:'18',fill:'none',stroke:'currentColor','stroke-width':'1.5','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true','data-file-type':type[0]}))svg.setAttribute(k,v);
   svg.style.flex='none';svg.style.color=type[1];
   const shape=document.createElementNS(svg.namespaceURI,'path');shape.setAttribute('d',(entry.type==='directory'?'':'M14 2H5a1 1 0 0 0-1 1v18a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V8l-6-6v6h6 ')+type[3]);svg.append(shape);return svg;
  }
  const iconButton=(label,path,primary=false)=>{
   const button=node('button','btn project-browser-icon-button'+(primary?' primary':''));button.type='button';button.title=label;button.setAttribute('aria-label',label);
   const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');for(const [key,value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.7','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(key,value);
   const shape=document.createElementNS(svg.namespaceURI,'path');shape.setAttribute('d',path);svg.append(shape);button.append(svg);return button;
  };
  const panel=node('section','keeper-project-browser hidden');panel.setAttribute('aria-label','项目数据');
  const location=node('p','project-browser-location'),bar=node('div','project-browser-bar'),up=iconButton('上级目录','m6 10 6-6 6 6M12 4v16'),refresh=iconButton('刷新','M20 7v5h-5M4 17v-5h5M6.1 6.1A8 8 0 0 1 20 12M4 12a8 8 0 0 0 13.9 5.9'),status=node('p','project-browser-status');status.setAttribute('role','status');bar.append(up,location,status,refresh);
  const rootSelect=node('select','project-browser-root-select');rootSelect.setAttribute('aria-label','工作目录');bar.insertBefore(rootSelect,location);
  let availableRoots=[];
  const rootDirectory=()=>availableRoots.find(r=>r.id===rootId)?.directory||project?.directory||'';
  async function updateRoots(){const selected=project,epoch=agent.identityEpoch,version=seq;const roots=await originalInvoke('agent_project_roots',{projectId:selected.id});if(project!==selected||epoch!==agent.identityEpoch||version!==seq)return false;availableRoots=roots;rootSelect.replaceChildren();for(const root of roots){const option=node('option','',root.name);option.value=root.id;option.title=root.directory;rootSelect.append(option);}if(!roots.some(r=>r.id===rootId))rootId='main';rootSelect.value=rootId;rootSelect.hidden=guidanceMode||roots.length<2;return true;}
  rootSelect.onchange=async()=>{const next=rootSelect.value;rootSelect.value=rootId;if(saving||creating||!await discard())return;uploadDialog?.close();recycleDialog?.close();rootId=next;rootSelect.value=rootId;clearPreview();await loadDirectory('.');};
  const layout=node('div','project-browser-layout'),list=node('nav','project-browser-list'),preview=node('section','project-browser-preview'),code=node('div','project-code-editor');list.setAttribute('aria-label','目录内容');preview.append(code);layout.append(list,preview);panel.append(bar,layout);document.querySelector('#agent-main').append(panel);
  const save=iconButton('保存文件','M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2ZM7 3v6h10V3M7 21v-8h10v8',true);bar.append(save);save.disabled=true;
  const editor=window.ace.edit(code);window.ace.config.set('basePath','/vendor/ace');editor.setTheme('ace/theme/github');editor.session.setUseWorker(false);editor.setOptions({fontSize:'var(--agent-list-font-size, 14px)',showPrintMargin:false});editor.setReadOnly(true);
  const modes=node('div','project-markdown-modes'),workspace=node('div','project-document-workspace'),rendered=node('article','project-markdown-preview');
  modes.setAttribute('role','group');modes.setAttribute('aria-label','Markdown 显示模式');modes.hidden=true;rendered.hidden=true;
  preview.replaceChildren(modes,workspace);workspace.append(code,rendered);
  const imageView=node('div','project-image-preview'),image=node('img');imageView.hidden=true;imageView.append(image);workspace.append(imageView);
  let imageUrl=null;
  function clearImage(){image.onload=image.onerror=null;image.removeAttribute('src');imageView.hidden=true;if(imageUrl)URL.revokeObjectURL(imageUrl);imageUrl=null;}
  let viewMode='edit';
  for(const [value,label] of [['edit','编辑'],['preview','预览'],['split','分屏']]){const b=node('button','btn',label);b.type='button';b.dataset.mode=value;b.onclick=()=>{viewMode=value;updateView();};modes.append(b);}
  function updateView(){
   if(!imageView.hidden){modes.hidden=true;code.hidden=rendered.hidden=true;return;}
   const markdown=!!file&&/\.(md|markdown)$/i.test(file);modes.hidden=!markdown;
   const mode=markdown?viewMode:'edit';workspace.dataset.mode=mode;code.hidden=mode==='preview';rendered.hidden=mode==='edit';
   for(const b of modes.children)b.setAttribute('aria-pressed',String(b.dataset.mode===mode));
   if(!rendered.hidden){if(window.keeperMarkdown)window.keeperMarkdown.render(rendered,editor.getValue());else rendered.textContent=editor.getValue();}
   else {rendered.replaceChildren();delete rendered._source;}
   editor.resize();
  }
  let guidanceMode=false,guidanceSession=null;
  let project=null,path='.',file=null,seq=0,popup=null,trigger=null,original='',hash='',editable=false,saving=false,creating=false;
  const dirty=()=>imageView.hidden&&!!file&&editor.getValue()!==original;
  function updateSave(){save.disabled=!editable||!dirty()||saving;const label=saving?'正在保存…':dirty()?'保存文件（有未保存修改）':'保存文件';save.title=label;save.setAttribute('aria-label',label);save.setAttribute('aria-busy',String(saving));}
  editor.session.on('change',()=>{updateSave();updateView();});
  const discard=async()=>!dirty()||await window.uiConfirm('当前文件有未保存的修改，放弃修改并继续？','未保存的修改');
  window.addEventListener('beforeunload',e=>{if(dirty()){e.preventDefault();e.returnValue='';}});
  save.onclick=async()=>{if(save.disabled)return;const ownerProject=project,ownerFile=file,epoch=agent.identityEpoch,text=editor.getValue();saving=true;updateSave();try{const data=await invoke('agent_project_file_save',{projectId:project.id,path:file,content:text,sha256:hash});if(project!==ownerProject||file!==ownerFile||epoch!==agent.identityEpoch)return;original=text;hash=data.sha256;status.textContent='已保存';}catch(e){if(project===ownerProject&&file===ownerFile&&epoch===agent.identityEpoch)status.textContent=String(e);}finally{saving=false;updateSave();}};
  const newFile=iconButton('新建文件','M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8ZM14 2v6h6M12 12v6M9 15h6'),newDirectory=iconButton('新建目录','M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM12 10v7M8.5 13.5h7');bar.insertBefore(newFile,refresh);bar.insertBefore(newDirectory,refresh);newFile.type=newDirectory.type='button';
  async function create(kind){
   if(creating||saving||!project)return;const version=seq,epoch=agent.identityEpoch,selected=project,parent=path;creating=true;newFile.disabled=newDirectory.disabled=true;
   try{const name=await window.uiPrompt(kind==='file'?'请输入文件名称':'请输入目录名称','',kind==='file'?'新建文件':'新建目录');if(name===null||name===undefined||version!==seq||epoch!==agent.identityEpoch)return;
    if(!name||name.trim()!==name||/[\\/:\x00-\x1f]/.test(name)||name==='.'||name==='..'){status.textContent='请输入有效名称，不能包含路径分隔符或首尾空格。';return;}
    if(!await discard()||version!==seq||epoch!==agent.identityEpoch)return;
    await invoke('agent_project_entry_create',{projectId:selected.id,parent,name,kind});if(version!==seq||epoch!==agent.identityEpoch)return;
    creating=false;clearPreview();await loadDirectory(parent);if(seq===version+1&&project===selected&&epoch===agent.identityEpoch&&!panel.classList.contains('hidden')){if(kind==='file')await loadFile(parent==='.'?name:parent+'/'+name);status.textContent=kind==='file'?'文件已创建':'目录已创建';}
   }catch(e){if(version===seq&&epoch===agent.identityEpoch)status.textContent=String(e);}finally{creating=false;newFile.disabled=newDirectory.disabled=false;}
  }
  let uploadDialog=null;
  const uploadButton=iconButton('上传文件','M12 16V3m-5 5 5-5 5 5M4 15v6h16v-6');bar.insertBefore(uploadButton,refresh);
  uploadButton.onclick=()=>{if(!project||saving||creating)return;const selected=project,parent=path,epoch=agent.identityEpoch,selectedRoot=rootId;
   uploadDialog?.close();uploadDialog=window.openKeeperProjectUpload?.({target:{projectId:selected.id,rootId,parent,account:agent.ownerKey||'guest',display:rootDirectory()+(parent==='.'?'':'/'+parent)},isCurrent:()=>project===selected&&rootId===selectedRoot&&path===parent&&agent.identityEpoch===epoch&&!panel.classList.contains('hidden'),onUploaded:()=>loadDirectory(parent)});
  };
  newFile.onclick=()=>guidanceMode?createSkillEntry('file'):create('file');newDirectory.onclick=()=>guidanceMode?createSkillEntry('directory'):create('directory');
  editor.commands.addCommand({name:'saveProjectFile',bindKey:{win:'Ctrl-S',mac:'Command-S'},exec:()=>save.click()});

  function closeMenu(focus=false){popup?.remove();popup=null;if(trigger){trigger.setAttribute('aria-expanded','false');if(focus)trigger.focus();}trigger=null;}
  function hide(){closeFileMenu();recycleDialog?.close();uploadDialog?.close();uploadDialog=null;clearImage();panel.classList.add('hidden');document.getElementById('agent-main').classList.remove('project-content-view');seq++;closeMenu();}
  function reset(){hide();project=null;file=null;list.replaceChildren();original='';editor.setValue('',-1);editor.setReadOnly(true);editable=false;updateSave();location.textContent='';location.title='';}
  function clearPreview(){clearImage();file=null;original='';hash='';editable=false;editor.setValue('',-1);editor.setReadOnly(true);updateSave();code.setAttribute('aria-label','文件编辑器');}
  function renderBreadcrumbs(target){
   location.replaceChildren();location.setAttribute('role','navigation');location.setAttribute('aria-label','目录路径');location.title=rootDirectory()+(target==='.'?'':(rootDirectory().endsWith('/')?'':'/')+target);
   const parts=target==='.'?[]:target.split('/');
   for(let i=0;i<=parts.length;i++){const destination=i?parts.slice(0,i).join('/'):'.';if(i){const separator=node('span','project-path-separator',' / ');separator.setAttribute('aria-hidden','true');location.append(separator);}const crumb=node('button','project-path-segment',i?parts[i-1]:'根目录');crumb.type='button';crumb.dataset.path=destination;crumb.title=rootDirectory()+(i?(rootDirectory().endsWith('/')?'':'/')+destination:'');if(i===parts.length)crumb.setAttribute('aria-current','location');crumb.onclick=()=>loadDirectory(destination);location.append(crumb);}
  }
  let fileMenu=null,recycleDialog=null;
  function closeFileMenu(){fileMenu?.remove();fileMenu=null;}
  async function trashEntry(entry,target){
   closeFileMenu();if(saving||creating)return;
   const selected=project,epoch=agent.identityEpoch,parent=path;
   const valid=()=>project===selected&&epoch===agent.identityEpoch&&!panel.classList.contains('hidden');
   if(!await discard()||!valid())return;
   if(!await window.uiConfirm(`将“${entry.name}”移到项目文件回收站？`+(entry.type==='directory'?'目录及其全部子目录、文件将一起移入，可在回收站恢复。':'可以在回收站恢复。'),'移到回收站')||!valid())return;
   let confirmed=false;
   if(entry.type==='directory'){
    if(!await window.uiConfirm('请再次确认：目录内的所有文件和子目录将一起移入回收站。','确认移动整个目录')||!valid())return;
    confirmed=true;
   }
   creating=true;
   try{await invoke('agent_project_entry_trash',{projectId:selected.id,action:'delete',path:target,confirmed,account:agent.ownerKey||'guest'});
    if(valid()){clearPreview();creating=false;await loadDirectory(parent);status.textContent='已移到文件回收站，可点击工具栏回收站按钮恢复';}
   }catch(e){if(valid())status.textContent=String(e);}finally{creating=false;}
  }
  function entryMenu(button,entry,target,event){
   closeFileMenu();fileMenu=node('div','project-context-menu');fileMenu.setAttribute('role','menu');
   const remove=node('button','danger');remove.append(recycleButton.querySelector('svg').cloneNode(true),node('span','','移到回收站'));remove.type='button';remove.setAttribute('role','menuitem');remove.onclick=()=>trashEntry(entry,target);fileMenu.append(remove);document.body.append(fileMenu);
   const rect=button.getBoundingClientRect();fileMenu.style.left=Math.max(8,Math.min(event?.clientX??rect.left,innerWidth-fileMenu.offsetWidth-8))+'px';fileMenu.style.top=Math.max(8,Math.min(event?.clientY??rect.bottom,innerHeight-fileMenu.offsetHeight-8))+'px';remove.focus();
   fileMenu.onkeydown=e=>{if(e.key==='Escape'){closeFileMenu();button.focus();}};
  }
  document.addEventListener('click',e=>{if(fileMenu&&!fileMenu.contains(e.target)&&!e.target.closest('.project-entry-more'))closeFileMenu();});
  const recycleButton=iconButton('文件回收站','M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7');bar.insertBefore(recycleButton,refresh);
  recycleButton.onclick=async()=>{
   if(!project||saving||creating)return;const selected=project,epoch=agent.identityEpoch;
   const valid=()=>project===selected&&epoch===agent.identityEpoch&&!panel.classList.contains('hidden');
   recycleDialog?.close();const dialog=node('dialog','keeper-project-dialog project-file-recycle'),heading=node('h2','','文件回收站'),items=node('div','project-recycle-list'),message=node('p'),actions=node('div','project-upload-actions'),close=node('button','btn','关闭');
   dialog.setAttribute('aria-label','文件回收站');message.setAttribute('role','status');close.onclick=()=>dialog.close();actions.append(close);dialog.append(heading,node('p','','恢复到原目录；同名文件不会覆盖。'),items,message,actions);document.body.append(dialog);recycleDialog=dialog;dialog.onclose=()=>dialog.remove();dialog.showModal();
   const refreshTrash=async()=>{try{const data=await invoke('agent_project_entry_trash',{projectId:selected.id,action:'list',account:agent.ownerKey||'guest'});if(!valid()||!dialog.open)return;items.replaceChildren();if(!data.entries.length)items.append(node('p','','回收站为空'));
    for(const entry of data.entries){const row=node('div','project-recycle-row'),label=node('span','',entry.path),restore=node('button','btn','恢复');label.title=entry.path;row.append(label,restore);items.append(row);
     restore.onclick=async()=>{if(!valid()||saving||creating||!await discard()||!valid())return;restore.disabled=true;creating=true;
      try{await invoke('agent_project_entry_trash',{projectId:selected.id,action:'restore',path:entry.id,account:agent.ownerKey||'guest'});if(valid()){message.textContent='已恢复：'+entry.path;clearPreview();creating=false;await loadDirectory(path);await refreshTrash();}}
      catch(e){if(valid())message.textContent=String(e);}finally{creating=false;restore.disabled=false;}
     };
    }
   }catch(e){if(valid())message.textContent=String(e);}};await refreshTrash();
  };
  async function loadDirectory(target){
   const before=seq,identity=agent.identityEpoch;if(saving||creating||!await discard()||before!==seq||identity!==agent.identityEpoch)return;
   const version=++seq,epoch=agent.identityEpoch,selected=project;path=target;clearPreview();status.textContent='正在读取目录…';list.replaceChildren();up.disabled=target==='.';renderBreadcrumbs(target);
   try{const data=await invoke('agent_project_browse',{projectId:selected.id,path:target,action:'list'});if(version!==seq||epoch!==agent.identityEpoch)return;
    status.textContent=data.truncated?`目录条目较多，仅显示前 ${data.entries.length} 项。`:`${data.entries.length} 项 · 隐藏敏感文件、链接及构建缓存`;
    for(const entry of data.entries){const row=node('button','project-browser-entry');row.type='button';row.append(entryIcon(entry),node('span','project-browser-name',entry.name),node('small','',entry.type==='directory'?'目录':formatFileSize(entry.size)));const child=target==='.'?entry.name:target+'/'+entry.name;row.dataset.path=child;row.onclick=()=>{if(entry.type==='directory')loadDirectory(child);else loadFile(child);};const wrap=node('div','project-entry-wrap'),more=node('button','project-entry-more','⋯');more.type='button';more.title='更多操作';more.setAttribute('aria-label','文件操作：'+entry.name);more.setAttribute('aria-haspopup','menu');more.onclick=e=>{e.stopPropagation();entryMenu(more,entry,child);};wrap.oncontextmenu=e=>{e.preventDefault();entryMenu(more,entry,child,e);};wrap.append(row,more);list.append(wrap);}
    if(!data.entries.length)list.append(node('p','','此目录为空。'));
   }catch(e){if(version===seq)status.textContent=String(e);}
  }
  async function loadFile(target){
   const before=seq,identity=agent.identityEpoch;if(saving||creating||!await discard()||before!==seq||identity!==agent.identityEpoch)return;
   const version=++seq,epoch=agent.identityEpoch;clearPreview();code.setAttribute('aria-label',target);status.textContent='正在读取…';
   try{
    if(/\.(svg|jpe?g|png|gif|webp|bmp|avif)$/i.test(target)){
     const data=await invoke('agent_project_browse',{projectId:project.id,path:target,action:'image'});if(version!==seq||epoch!==agent.identityEpoch)return;
     const raw=Uint8Array.from(atob(data.data),c=>c.charCodeAt(0));imageUrl=URL.createObjectURL(new Blob([raw],{type:data.mimeType}));
     file=target;image.alt=target;imageView.hidden=false;updateView();
     list.querySelectorAll('button').forEach(b=>b.classList.toggle('active',b.dataset.path===target));
     image.onload=()=>{if(version===seq&&epoch===agent.identityEpoch)status.textContent=`${image.naturalWidth} × ${image.naturalHeight} · ${formatFileSize(data.size)}`;};
     image.onerror=()=>{if(version===seq&&epoch===agent.identityEpoch)status.textContent='图片无法显示，文件可能损坏或格式不受浏览器支持。';};
     image.src=imageUrl;updateSave();return;
    }
    const data=await invoke('agent_project_browse',{projectId:project.id,path:target,action:'edit'});if(version!==seq||epoch!==agent.identityEpoch)return;
    file=target;list.querySelectorAll('button').forEach(b=>b.classList.toggle('active',b.dataset.path===target));original=data.content;hash=data.sha256;editable=data.editable;editor.setValue(original,-1);editor.setReadOnly(!editable);
    const ext=target.split('.').pop().toLowerCase(),modes={js:'javascript',ts:'typescript',json:'json',html:'html',htm:'html',css:'css',py:'python',java:'java',rs:'rust',c:'c_cpp',cpp:'c_cpp',h:'c_cpp',sh:'sh',yaml:'yaml',yml:'yaml',xml:'xml',md:'markdown',sql:'sql',ini:'ini'};editor.session.setMode('ace/mode/'+(modes[ext]||'text'));editor.resize();
    status.textContent=editable?'':'文件超过128 KiB，只读预览';updateSave();updateView();
   }catch(e){if(version===seq)status.textContent='不可预览：'+String(e);}
  }
  up.onclick=()=>loadDirectory(path.includes('/')?path.slice(0,path.lastIndexOf('/')):'.');refresh.onclick=()=>guidanceMode?loadGuidance():loadDirectory(path);
  async function open(value){agent.earth?.hide();agent.filePanel?.hide();guidanceMode=false;recycleButton.hidden=false;uploadButton.hidden=false;newFile.disabled=newDirectory.disabled=false;up.hidden=newFile.hidden=newDirectory.hidden=false;addSkill.hidden=true;closeMenu();const before=seq,identity=agent.identityEpoch;const changed=project?.id!==value.id;if(changed&&(saving||creating||!await discard()||before!==seq||identity!==agent.identityEpoch))return;const resume=!changed&&dirty();if(changed){clearPreview();rootId='main';}project=value;if(!await updateRoots())return;agent.profiles?.hide();for(const id of ['keeper-account','keeper-settings'])document.getElementById(id).classList.add('hidden');const main=document.getElementById('agent-main');main.append(panel);main.classList.remove('hidden');main.classList.add('project-content-view');panel.classList.remove('hidden');panel.setAttribute('aria-label',value.name+' · 项目数据');if(resume)editor.resize();else await loadDirectory('.');}
  async function openFile(value,target,targetRootId){const epoch=agent.identityEpoch;await open(value);if(epoch!==agent.identityEpoch||project?.id!==value.id||panel.classList.contains('hidden'))return;if(targetRootId&&availableRoots.some(r=>r.id===targetRootId)&&rootId!==targetRootId){rootId=targetRootId;rootSelect.value=rootId;}await loadFile(target);}
  const addSkill=iconButton('添加技能','M12 5v14M5 12h14');addSkill.type='button';addSkill.hidden=true;bar.insertBefore(addSkill,refresh);
  function validGuidance(version,epoch){return guidanceMode&&version===seq&&epoch===agent.identityEpoch&&guidanceSession===agent.selected;}
  async function loadGuidance(){
   if(saving||creating||!await discard())return;
   const version=++seq,epoch=agent.identityEpoch;clearPreview();list.replaceChildren();status.textContent='正在读取技能列表…';
   try{const data=await invoke('agent_project_guidance_by_project',{projectId:project.id});if(!validGuidance(version,epoch))return;
    const row=(label,target,missing=false)=>{const b=node('button','project-browser-entry',label);b.type='button';b.dataset.path=target;b.onclick=async()=>{if(missing){try{await invoke('agent_project_entry_create',{projectId:project.id,parent:'.',name:'AGENTS.md',kind:'file'});missing=false;}catch(e){status.textContent=String(e);return;}}await loadFile(target);};list.append(b);return b;};
    row('项目规则 · AGENTS.md','AGENTS.md',data.rules?.status==='missing');list.append(node('h3','guidance-list-heading','技能列表'));
    path='.';newFile.disabled=newDirectory.disabled=true;
    for(const skill of data.skills||[])skillTree(list,skill.name,skill.path.slice(0,skill.path.lastIndexOf('/')),0);
    if(!data.skills?.length)list.append(node('p','guidance-list-empty','暂无技能，点击“添加技能”创建。'));
    status.textContent=(data.warnings||[]).join(' · ')||(data.catalogTruncated?'技能目录超出扫描上限':'');
    if(data.rules?.status!=='missing')await loadFile('AGENTS.md');
   }catch(e){if(validGuidance(version,epoch))status.textContent=String(e);}
  }
  function skillTree(container,label,target,depth){
   const row=node('button','project-browser-entry','▸ '+label),children=node('div','skill-tree-children');row.type='button';row.dataset.path=target;row.style.paddingLeft=(10+depth*16)+'px';row.setAttribute('aria-expanded','false');row.title=target;children.hidden=true;container.append(row,children);
   let loading=false;
   row.onclick=async()=>{
    if(loading)return;path=target;newFile.disabled=newDirectory.disabled=false;location.textContent=target;location.title=rootDirectory()+'/'+target;
    list.querySelectorAll('button').forEach(b=>b.classList.toggle('active',b===row));
    if(!children.hidden){children.hidden=true;row.setAttribute('aria-expanded','false');row.textContent='▸ '+label;return;}
    const epoch=agent.identityEpoch,owner=project,session=agent.selected;loading=true;row.disabled=true;
    try{const data=await invoke('agent_project_browse',{projectId:owner.id,path:target,action:'list'});
     if(epoch!==agent.identityEpoch||project!==owner||agent.selected!==session||!list.contains(row)||!guidanceMode)return;
     children.replaceChildren();
     for(const entry of data.entries){const child=target+'/'+entry.name;if(entry.type==='directory')skillTree(children,entry.name,child,depth+1);else{const b=node('button','project-browser-entry','▤ '+entry.name);b.type='button';b.dataset.path=child;b.title=child;b.style.paddingLeft=(26+depth*16)+'px';b.onclick=()=>{path=target;newFile.disabled=newDirectory.disabled=false;loadFile(child);};children.append(b);}}
     if(data.truncated)children.append(node('p','guidance-list-empty','目录内容过多，仅显示部分条目。'));
     children.hidden=false;row.setAttribute('aria-expanded','true');row.textContent='▾ '+label;
    }catch(e){if(list.contains(row))status.textContent=String(e);}finally{loading=false;row.disabled=false;}
   };
  }
  async function createSkillEntry(kind){
   if(creating||saving||!path.startsWith('.agents/skills/')||!await discard())return;
   const owner=project,parent=path,epoch=agent.identityEpoch,session=agent.selected;
   const name=await window.uiPrompt(kind==='file'?'文件名称':'目录名称','',kind==='file'?'新建文件':'新建目录');
   if(name==null||owner!==project||epoch!==agent.identityEpoch||session!==agent.selected||!guidanceMode)return;
   if(!name||name.trim()!==name||/[\\/:\x00-\x1f]/.test(name)||name==='.'||name==='..'){status.textContent='请输入有效名称。';return;}
   creating=true;
   try{await invoke('agent_project_entry_create',{projectId:owner.id,parent,name,kind});if(owner!==project||epoch!==agent.identityEpoch||session!==agent.selected||!guidanceMode)return;
    creating=false;await loadGuidance();if(owner!==project||epoch!==agent.identityEpoch||session!==agent.selected||!guidanceMode)return;
    const parts=parent.split('/');for(let n=3;n<=parts.length;n++){const target=parts.slice(0,n).join('/');const b=[...list.querySelectorAll('button')].find(b=>b.dataset.path===target);if(b)await b.onclick();}
    if(kind==='file')await loadFile(parent+'/'+name);
   }catch(e){if(owner===project&&epoch===agent.identityEpoch)status.textContent=String(e);}finally{creating=false;}
  }
  async function openGuidance(value){agent.earth?.hide();agent.filePanel?.hide();
   if(saving||creating||!await discard())return;
   await open(value);guidanceMode=true;rootId='main';rootSelect.value=rootId;rootSelect.hidden=true;recycleButton.hidden=true;uploadButton.hidden=true;guidanceSession=agent.selected;up.hidden=true;newFile.hidden=newDirectory.hidden=false;addSkill.hidden=false;
   panel.setAttribute('aria-label',value.name+' · 技能列表');location.textContent='技能列表';location.title=value.directory;await loadGuidance();
  }
  addSkill.onclick=async()=>{
   if(creating||saving||!await discard())return;
   const version=seq,epoch=agent.identityEpoch,owner=project;
   const name=await window.uiPrompt('技能名称（小写字母、数字和连字符，最多64字符）','','添加技能');
   if(name==null||!validGuidance(version,epoch))return;
   if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)||name.length>64){status.textContent='请输入有效的技能名称。';return;}
   creating=true;addSkill.disabled=true;
   try{
    for(const [parent,leaf] of [['.','.agents'],['.agents','skills']]){
     try{await invoke('agent_project_browse',{projectId:owner.id,path:parent==='.'?leaf:parent+'/'+leaf,action:'list'});}
     catch{await invoke('agent_project_entry_create',{projectId:owner.id,parent,name:leaf,kind:'directory'});}
     if(!validGuidance(version,epoch))return;
    }
    await invoke('agent_project_entry_create',{projectId:owner.id,parent:'.agents/skills',name,kind:'directory'});
    if(!validGuidance(version,epoch))return;
    const target='.agents/skills/'+name+'/SKILL.md';await invoke('agent_project_entry_create',{projectId:owner.id,parent:'.agents/skills/'+name,name:'SKILL.md',kind:'file'});
    if(!validGuidance(version,epoch))return;
    const data=await invoke('agent_project_browse',{projectId:owner.id,path:target,action:'edit'});
    if(!validGuidance(version,epoch))return;
    await invoke('agent_project_file_save',{projectId:owner.id,path:target,sha256:data.sha256,content:'---\nname: '+name+'\ndescription: 请填写技能的用途和适用场景\n---\n\n# '+name+'\n\n请填写执行步骤。\n'});
    if(!validGuidance(version,epoch))return;
    creating=false;await loadGuidance();if(guidanceMode&&epoch===agent.identityEpoch&&project===owner)await loadFile(target);
   }catch(e){if(validGuidance(version,epoch))status.textContent='创建失败：'+String(e);}
   finally{creating=false;addSkill.disabled=false;}
  };
  function menu(button,value,manage,newChat,pin,remove){closeMenu();trigger=button;button.setAttribute('aria-expanded','true');popup=node('div','project-context-menu');popup.setAttribute('role','menu');
   for(const [label,action] of [['新建会话',()=>newChat?.()],[value.pinned?'取消置顶':'置顶项目',()=>pin?.()],['管理项目',manage],['删除项目',()=>remove?.()]]){const item=node('button');const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');for(const [key,val] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.7','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))icon.setAttribute(key,val);const shape=document.createElementNS(icon.namespaceURI,'path');shape.setAttribute('d',label.includes('置顶')?'m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z':label==='新建会话'?'M12 5v14M5 12h14':label==='删除项目'?'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7':label==='管理项目'?'m9 3-.6 2-2 .9-1.9-.5-2 3.4L4 10.5v3l-1.5 1.7 2 3.4 1.9-.5 2 .9.6 2h6l.6-2 2-.9 1.9.5 2-3.4-1.5-1.7v-3l1.5-1.7-2-3.4-1.9.5-2-.9-.6-2ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0':'M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v2M3 7v12a2 2 0 0 0 2 2h14l3-11H8l-3 7');icon.append(shape);item.append(icon,node('span','',label));item.type='button';item.setAttribute('role','menuitem');if(label==='删除项目'){item.classList.add('danger');item.disabled=value.id==='general';}item.onclick=()=>{closeMenu();action();};popup.append(item);}
   document.body.append(popup);const rect=button.getBoundingClientRect();popup.style.left=Math.max(8,Math.min(rect.right-popup.offsetWidth,innerWidth-popup.offsetWidth-8))+'px';popup.style.top=Math.max(8,Math.min(rect.bottom+4,innerHeight-popup.offsetHeight-8))+'px';popup.firstChild.focus();
   popup.onkeydown=e=>{const items=[...popup.children].filter(item=>!item.disabled),i=items.indexOf(document.activeElement);if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeMenu(true);}else if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();items[(i+(e.key==='ArrowDown'?1:items.length-1))%items.length].focus();}};
  }
  document.addEventListener('click',e=>{if(popup&&!popup.contains(e.target)&&!trigger?.contains(e.target))closeMenu();});window.addEventListener('resize',()=>closeMenu());
  return {menu,open,openFile,openGuidance,hide,reset};
 };
})();
