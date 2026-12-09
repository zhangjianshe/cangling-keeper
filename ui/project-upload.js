(() => {
 window.openKeeperProjectUpload=({target,isCurrent,onUploaded})=>{
  const el=(tag,cls,text)=>{const n=document.createElement(tag);n.className=cls||'';if(text!==undefined)n.textContent=text;return n;};
  const dialog=el('dialog','keeper-project-dialog project-upload-dialog'),heading=el('h2','','上传文件'),destination=el('p','','目标目录：'+target.display);
  const drop=el('button','project-upload-drop','选择文件，或拖拽文件到这里'),input=el('input');drop.type='button';input.type='file';input.multiple=true;input.hidden=true;
  const hint=el('p','','支持多选，每个文件最多 64 MiB；同名文件不会覆盖。'),list=el('div','project-upload-list'),summary=el('p');summary.setAttribute('role','status');
  const actions=el('div','project-upload-actions'),close=el('button','btn','关闭'),upload=el('button','btn primary','上传');close.type=upload.type='button';upload.disabled=true;actions.append(close,upload);
  dialog.append(heading,destination,drop,input,hint,list,summary,actions);document.body.append(dialog);
  let files=[],busy=false,xhr=null,closed=false;
  function add(incoming){if(busy)return;for(const file of incoming){if(files.length>=100){summary.textContent='一次最多选择100个文件';break;}if(!files.some(item=>item.file.name===file.name&&item.file.size===file.size&&item.file.lastModified===file.lastModified))files.push({file});}render();}
  function render(){list.replaceChildren();for(const item of files){const row=el('div','project-upload-item'),name=el('span','',item.file.name),progress=el('progress'),status=el('small','',item.file.size>64*1024*1024?'超过64 MiB，不能上传':'等待上传');progress.max=100;progress.value=0;progress.setAttribute('aria-label',item.file.name+' 上传进度');row.append(name,progress,status);list.append(row);item.progress=progress;item.status=status;}upload.disabled=!files.length||files.some(i=>i.file.size>64*1024*1024);}
  drop.onclick=()=>input.click();input.onchange=()=>{add(input.files);input.value='';};
  dialog.ondragover=e=>{e.preventDefault();if(!busy)drop.classList.add('dragging');};dialog.ondragleave=()=>drop.classList.remove('dragging');
  dialog.ondrop=e=>{e.preventDefault();drop.classList.remove('dragging');if(e.dataTransfer?.files)add(e.dataTransfer.files);};
  close.onclick=()=>dialog.close();dialog.oncancel=e=>{if(busy)e.preventDefault();};
  dialog.onclose=()=>{closed=true;xhr?.abort();dialog.remove();};
  const send=item=>new Promise((resolve,reject)=>{
   const request=xhr=new XMLHttpRequest(),query=new URLSearchParams({projectId:target.projectId,rootId:target.rootId||'main',parent:target.parent,name:item.file.name,account:target.account});
   request.open('POST','/api/projects/upload?'+query);request.setRequestHeader('Content-Type','application/octet-stream');request.timeout=10*60*1000;
   request.upload.onprogress=e=>{if(e.lengthComputable){const percent=Math.round(e.loaded/e.total*100);item.progress.value=percent;item.status.textContent=percent===100?'正在保存…':percent+'%';}};
   request.onload=()=>{let body;try{body=JSON.parse(request.responseText);}catch{}if(request.status>=200&&request.status<300&&body?.result?.uploaded)resolve();else reject(new Error(body?.error || '上传失败（HTTP '+request.status+'）'));};
   request.onerror=()=>reject(new Error('网络中断，请刷新目录确认文件是否已保存'));request.ontimeout=()=>reject(new Error('上传超时，请刷新目录确认文件是否已保存'));request.onabort=()=>reject(new Error('上传已取消'));request.send(item.file);
  });
  upload.onclick=async()=>{
   if(busy||!files.length)return;if(!isCurrent()){summary.textContent='目录或账号已切换，请重新打开上传窗口';return;}
   busy=true;drop.disabled=upload.disabled=close.disabled=true;let done=0,failed=0;
   try{for(const item of files){if(closed||!isCurrent()){summary.textContent='目录或账号已切换，后续文件停止上传';break;}if(item.done){done++;continue;}
    summary.textContent='正在上传 '+(done+failed+1)+' / '+files.length+'：'+item.file.name;
    try{await send(item);item.done=true;done++;item.progress.value=100;item.status.textContent='上传完成';}catch(error){failed++;item.status.textContent=error.message;}
   }}finally{busy=false;xhr=null;if(!closed){close.disabled=false;summary.textContent=`上传结束：完成 ${done}，失败 ${failed}，未上传 ${files.length-done-failed}`;if(done&&isCurrent())await onUploaded();}}
  };
  dialog.showModal();drop.focus();return {close:()=>dialog.close()};
 };
})();
