function countsForContinuation(runs,status){return runs.filter(r=>r.status===status).length;}
(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const invoke = (name, args = {}) => window.__KEEPER__.core.invoke(name, args);
  const agent = {projects:[], project:localStorage.getItem('keeper-agent-project') || 'general', sessions:[], tools:[], hosts:[], selected:null, detail:{messages:[],runs:[]}, generation:0, timer:null, sending:false};
  agent.projectBrowser=window.createKeeperProjectBrowser?.({invoke,agent,showConversation});
  const projectDirectoryButton=document.createElement('button');projectDirectoryButton.type='button';projectDirectoryButton.className='guidance-trigger';projectDirectoryButton.textContent='项目数据';projectDirectoryButton.onclick=()=>{const project=agent.projects.find(p=>p.id===(agent.detail.session?.projectId || agent.project));if(project)agent.projectBrowser?.open(project);};document.querySelector('.agent-header-tools').prepend(projectDirectoryButton);
  agent.earth=window.createKeeperEarth?.({agent,invoke,showConversation});
  agent.filePanel=window.createKeeperFilePanel?.({agent,invoke,showConversation});
  agent.earthWorkbench=window.createKeeperEarthWorkbench?.({agent,invoke,select,switchProject,notice});
  window.keeperThreadNav=window.createKeeperThreadNav?.();
  const statusNames = {running:'正在执行',pending_approval:'等待确认',succeeded:'已完成',failed:'执行失败',rejected:'已取消',interrupted:'执行中断',stopped:'已停止',approved:'已确认'};
  function element(tag, cls, text) { const node=document.createElement(tag); if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node; }
  function copyMessageButton(content){
    const button=element('button','agent-edit-message agent-copy-message');button.type='button';
    button.title='复制消息';button.setAttribute('aria-label','复制消息');
    button.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="3" width="13" height="13" rx="3"/><rect x="3" y="8" width="13" height="13" rx="3"/></svg>';
    button.onclick=async()=>{
      button.disabled=true;
      try{
        const text=String(content ?? '');
        if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(text);
        else{
          const active=document.activeElement,input=element('textarea');input.value=text;input.setAttribute('readonly','');input.style.cssText='position:fixed;left:-10000px;top:0';document.body.append(input);input.select();
          try{if(!document.execCommand('copy'))throw new Error('复制失败');}finally{input.remove();active?.focus();}
        }
        notice('已复制消息');
      }catch(_){notice('复制失败，请手动选择消息复制');}
      finally{button.disabled=false;}
    };
    return button;
  }
  function relativeMessageTime(timestamp,now=Date.now()){
    const seconds=Math.max(0,Math.floor((now-timestamp)/1000));
    if(seconds<60)return '刚刚';
    for(const [unit,label] of [[31536000,'年'],[2592000,'个月'],[86400,'天'],[3600,'小时'],[60,'分钟']])if(seconds>=unit)return Math.floor(seconds/unit)+label+'前';
    return '刚刚';
  }
  function updateMessageTimes(){for(const node of document.querySelectorAll('.agent-message-time[data-time]')){const time=Number(node.dataset.time);if(Number.isFinite(time) && time>0)node.textContent=relativeMessageTime(time);}}
  let noticeTimer;
  function notice(message='') {clearTimeout(noticeTimer);const box=$('#agent-notice');box.textContent=message;box.hidden=!message;if(message)noticeTimer=setTimeout(()=>{box.hidden=true;box.textContent='';},5000);}
  function sessionStorageKey(){return 'keeper-agent-session:'+(agent.ownerKey || 'guest');}
  function titleFor(tool) {return ({search_capabilities:'发现相关工具与技能',update_plan:'更新任务计划',list_directory:'列出项目目录',read_file:'读取项目文件',load_skill:'加载技能',read_skill_file:'读取技能资源',search_files:'搜索项目文件',write_file:'写入项目文件',apply_patch:'应用文件补丁',run_tests:'运行项目测试',run_command:'执行本机命令'})[tool] || agent.tools.find(item=>item.name===tool)?.title || tool;}
  let runningSnapshot={epoch:null,ids:new Set()},runningRefresh=false;
  function updateSessionRunningIcon(row){
    const id=row.dataset.sessionId;
    const running=runningSnapshot.epoch===agent.identityEpoch && runningSnapshot.ids.has(id);
    let icon=row.querySelector('.agent-session-running');
    if(!running){icon?.remove();return;}
    if(!icon){icon=element('span','agent-session-running');icon.setAttribute('role','img');icon.setAttribute('aria-label','任务运行中');icon.title='任务运行中（含等待审批）';row.querySelector('.agent-session').after(icon);}
  }
  async function refreshRunningSessions(){
    if(runningRefresh || document.hidden)return;
    const epoch=agent.identityEpoch;runningRefresh=true;
    try{const ids=await invoke('agent_running_sessions');if(epoch!==agent.identityEpoch)return;runningSnapshot={epoch,ids:new Set(ids)};for(const row of document.querySelectorAll('.agent-session-row[data-session-id]'))updateSessionRunningIcon(row);}
    catch(_){/* Keep the last known state during a transient connection failure. */}
    finally{runningRefresh=false;}
  }
  setInterval(refreshRunningSessions,3000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshRunningSessions();});
  window.__KEEPER__.event.listen('agent-task-update',()=>refreshRunningSessions());
  window.__KEEPER__.event.listen('agent-tool-update',()=>refreshRunningSessions());
  function sessionRow(session){
    const row=element('div','agent-session-row');row.dataset.sessionId=session.id;
    const button=element('button','agent-session'+(session.id===agent.selected?' active':''),session.title);button.type='button';
    button.title=(agent.projects.find(p=>p.id===session.projectId)?.name || '')+' · '+session.title;
    button.setAttribute('aria-current',String(session.id===agent.selected));
    button.onclick=async()=>{if(await select(session.id,true))showConversation(true);};
    row.append(button);updateSessionRunningIcon(row);agent.history?.decorateRow(row,session);return row;
  }
  function renderSessions(){
    const scroller=$('.agent-navigation-sections'),scrollTop=scroller?.scrollTop;const list=$('#agent-sessions'),pinned=$('#agent-pinned');list.replaceChildren();pinned.replaceChildren();
    const recent=agent.history?.recent() || agent.sessions,pins=agent.history?.pinned() || agent.sessions.filter(s=>s.pinned);
    for(const session of recent)list.append(sessionRow(session));for(const session of pins)pinned.append(sessionRow(session));
    if(!recent.length)list.append(element('div','agent-nav-empty','暂无会话'));
    for(const project of agent.projects.filter(p=>p.pinned))pinned.append(projectRow(project));
    if(!pins.length&&!agent.projects.some(p=>p.pinned))pinned.append(element('div','agent-nav-empty','暂无置顶'));
    agent.history?.appendRecent(list);agent.history?.appendPinned(pinned);agent.activityView?.render();if(scroller)scroller.scrollTop=scrollTop;
    if(agent.titleEditor && agent.titleEditor.session!==agent.selected)agent.titleEditor.cancel(false);
    $('#agent-session-title').disabled=!agent.selected || !!(agent.detail.session?.archivedAt || agent.detail.session?.deletedAt || agent.detail.historyPreview);
    $('#agent-session-title').textContent=agent.sessions.find(s=>s.id===agent.selected)?.title || '新会话';
  }
  $('#agent-session-title').onclick=()=>{
    if(!agent.selected || agent.titleEditor || agent.detail.session?.archivedAt || agent.detail.session?.deletedAt || agent.detail.historyPreview)return;
    const session=agent.selected,button=$('#agent-session-title'),form=element('form','agent-title-editor'),input=element('input');
    input.type='text';input.maxLength=256;input.value=agent.sessions.find(s=>s.id===session)?.title || '新会话';input.setAttribute('aria-label','会话标题，最多128个字符');
    const count=element('span','agent-title-count');const update=()=>{const chars=Array.from(input.value);if(chars.length>128)input.value=chars.slice(0,128).join('');count.textContent=Array.from(input.value).length+'/128';};input.oninput=event=>{if(!event.isComposing)update();};input.oncompositionend=update;update();
    let cancelled=false,saving=false;
    const cancel=(focus=true)=>{cancelled=true;form.remove();button.hidden=false;agent.titleEditor=null;if(focus)button.focus();};agent.titleEditor={session,cancel};
    const save=async()=>{if(cancelled || saving)return;const title=input.value.trim();if(!title){notice('标题不能为空。');input.focus();return;}saving=true;input.disabled=true;
      try{await invoke('agent_rename_session',{sessionId:session,title});cancel(agent.selected===session);await bootstrap();notice();}
      catch(error){saving=false;input.disabled=false;notice(String(error));if(!cancelled)input.focus();}
    };
    form.onsubmit=event=>{event.preventDefault();save();};input.onkeydown=event=>{if(event.isComposing)return;if(event.key==='Escape'){event.preventDefault();event.stopPropagation();cancel();}else if(event.key==='Enter'){event.preventDefault();save();}};
    input.onblur=()=>{if(!cancelled && agent.selected===session)save();};form.append(input,count);button.hidden=true;button.after(form);input.focus();input.select();
  };
  function renderTaskChanges(message,runs){
    const files=runs.filter(r=>r.review?.kind==='file'),commands=runs.filter(r=>['run_command','run_tests'].includes(r.tool));
    if(!files.length&&!commands.length)return;
    const box=element('details','agent-task-changes'),title=element('summary','',`本轮变更 · ${new Set(files.map(r=>(r.review.rootId||'main')+':'+r.review.path)).size} 个文件 · ${commands.length} 次命令`);box.append(title);
    box.append(element('p','hint','仅追踪内置文件工具；命令和 MCP 的文件变更未自动追踪。撤销按修改倒序进行，仅恢复该操作前内容，文件已变化时拒绝覆盖。'));
    for(const run of [...files].reverse()){
      let result={};try{result=JSON.parse(run.output||'{}');}catch{}
      const row=element('details'),v=run.review;row.append(element('summary','',`${v.workspaceDirectory?v.workspaceDirectory+'/':''}${v.path} · ${v.undoneAt?'已撤销':result.applied?'已写入':run.status}`));row.append(element('pre','agent-tool-output',v.diff||'无差异记录'));
      const undo=element('button','btn','撤销此修改');undo.type='button';undo.disabled=!!v.undoneAt||v.rollbackVersion!==1||result.applied!==true||agent.detail.modelPending;
      undo.title=v.rollbackVersion!==1?'历史记录没有完整撤销快照':'';
      undo.onclick=async()=>{const session=agent.selected,epoch=agent.identityEpoch;if(!await window.uiConfirm('仅撤销此项修改；文件已有后续变化时将拒绝操作。继续？','撤销文件修改'))return;if(session!==agent.selected||epoch!==agent.identityEpoch)return;undo.disabled=true;try{await invoke('agent_undo_file_change',{runId:run.id});if(session===agent.selected&&epoch===agent.identityEpoch)await select(session);}catch(e){notice(String(e));undo.disabled=false;}};
      row.append(undo);box.append(row);
    }
    if(commands.length){
      // Lifecycle state takes precedence over partial or stale command output.
      const classify=run=>{
        let result={};try{const parsed=JSON.parse(run.output||'{}');if(parsed && typeof parsed==='object' && !Array.isArray(parsed))result=parsed;}catch{}
        if(run.status==='rejected')return ['notRun','已拒绝，未执行'];
        if(['pending_approval','approved','running'].includes(run.status))return ['pending',({pending_approval:'等待批准',approved:'已批准，等待执行',running:'执行中'})[run.status]];
        if(run.status==='interrupted')return ['interrupted','执行中断，结果待核实'];
        if(run.status==='stopped' || result.stopped===true)return ['interrupted','已停止，可能部分执行'];
        if(result.timedOut===true)return ['failed','执行超时，可能部分执行'];
        if(run.status==='failed')return ['failed','执行失败'+(Number.isInteger(result.exitCode)?' · 退出码 '+result.exitCode:'')];
        if(run.status==='succeeded' && Number.isInteger(result.exitCode))return result.exitCode===0?['normal','正常退出 · 退出码 0']:['failed','非零退出 · 退出码 '+result.exitCode];
        return ['unknown','结果待核实'];
      };
      const counts={normal:0,failed:0,interrupted:0,notRun:0,pending:0,unknown:0},records=commands.map(run=>{const [kind,label]=classify(run);counts[kind]++;return {run,label};});
      box.append(element('h4','','命令与验证记录'),element('p','agent-command-summary',`正常退出 ${counts.normal} · 失败/超时 ${counts.failed} · 停止/中断 ${counts.interrupted} · 未执行 ${counts.notRun} · 待处理 ${counts.pending} · 待核实 ${counts.unknown}`),element('p','hint','命令正常退出不代表测试全部通过；请核对实际命令、输出及测试断言。未记录的验证不能视为已通过。'));
      for(const {run,label} of records){const row=element('details','agent-command-record');row.append(element('summary','',`${run.review?.command||run.arguments?.command||'命令'} · ${label}`),element('pre','agent-tool-output',run.output||'尚无执行结果'));box.append(row);}
    }
    message.append(box);
  }
  function projectRow(project){
      const group=element('details','agent-project-group');group.dataset.projectId=project.id;group.classList.toggle('has-selected-session',project.id===(agent.detail.session?.projectId || agent.sessions.find(s=>s.id===agent.selected)?.projectId));group.open=agent.history?agent.history.projectOpen(project.id):project.id===agent.project;
      const summary=element('summary');summary.title=project.directory;
      const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('class','agent-project-icon');icon.setAttribute('aria-hidden','true');
      // Lucide folder-closed / folder-open (ISC), see ui/vendor/lucide-LICENSE.
      for(const [state,paths] of Object.entries({"closed": ["M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z", "M2 10h20"], "open": ["m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"]})){
        const shape=document.createElementNS('http://www.w3.org/2000/svg','g');shape.setAttribute('class','folder-'+state);
        for(const d of paths){const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d',d);shape.append(path);}icon.append(shape);
      }
      summary.append(icon,element('span','agent-project-name',project.name));
      const manage=element('button','agent-project-manage','⋯');manage.type='button';manage.title='管理项目';manage.setAttribute('aria-label','管理项目 '+project.name);
      manage.setAttribute('aria-haspopup','menu');manage.title='项目操作';
      const manageProject=deleteOnly=>window.keeperProjectDialog({project,invoke,notice,deleteOnly,onChanged:async deleted=>{await bootstrap();if(deleted && agent.project===project.id){agent.drafts?.reset();await switchProject('general');}}});
      const projectMenu=event=>{event.preventDefault();event.stopPropagation();agent.projectBrowser?.menu(manage,project,()=>manageProject(false),()=>{agent.project=project.id;newSession();},async()=>{try{await invoke('agent_pin_project',{projectId:project.id,pinned:!project.pinned});await bootstrap();}catch(error){notice(String(error));}},()=>manageProject(true));};
      manage.onclick=projectMenu;manage.oncontextmenu=projectMenu;
      summary.append(manage);group.append(summary);
      const sessions=agent.history?.projectSessions(project.id) || agent.sessions.filter(s=>s.projectId===project.id);
      for(const session of sessions)group.append(sessionRow(session));
      if(agent.history)agent.history.attachProject(group,project.id);else if(!sessions.length)group.append(element('div','agent-nav-empty','暂无会话'));
    return group;
  }
  function renderProjects(){
    if(!agent.projects.some(p=>p.id===agent.project))agent.project='general';
    localStorage.setItem('keeper-agent-project',agent.project);
    const scroller=$('.agent-navigation-sections'),scrollTop=scroller?.scrollTop,list=$('#agent-projects');
    const owner=agent.ownerKey||'guest';if(list.dataset.owner!==owner){list.dataset.owner=owner;list.dataset.limit='10';}
    const selectedProject=agent.selected?(agent.detail.session?.id===agent.selected?agent.detail.session.projectId:agent.sessions.find(s=>s.id===agent.selected)?.projectId):null;
    const limit=Number(list.dataset.limit)||10,visible=agent.projects.slice(0,limit),current=agent.projects.find(p=>p.id===(selectedProject||agent.project));
    if(current&&!visible.includes(current))visible.push(current);
    const focused=document.activeElement,focusProject=focused?.closest('.agent-project-group')?.dataset.projectId,focusSummary=focused?.tagName==='SUMMARY';
    list.replaceChildren();
    for(const project of visible){
      list.append(projectRow(project));
    }
    if(agent.projects.length>visible.length){const more=element('button','history-load-more',`显示更多项目（还有 ${agent.projects.length-visible.length} 个）`);more.type='button';more.onclick=()=>{list.dataset.limit=String(limit+10);renderProjects();};list.append(more);}
    if(limit>10){const less=element('button','history-load-more','收起项目');less.type='button';less.onclick=()=>{list.dataset.limit='10';renderProjects();};list.append(less);}
    if(focusSummary&&focusProject){[...list.children].find(g=>g.dataset.projectId===focusProject)?.querySelector('summary')?.focus({preventScroll:true});}
    if(scroller)scroller.scrollTop=scrollTop;
  }
  async function switchProject(project,sessionId=null){
    if(agent.drafts && !await agent.drafts.load(null))return;
    clearTimeout(agent.timer);++agent.generation;agent.project=project;localStorage.setItem('keeper-agent-project',project);localStorage.removeItem(sessionStorageKey());agent.sessionNavigation=null;agent.loadingSession=null;agent.sessionLoadError=null;agent.selected=null;agent.detail={messages:[],runs:[]};
    renderProjects();renderSessions();renderConversation();showConversation();
    const session=sessionId || agent.sessions.find(s=>s.projectId===project)?.id;if(session)return select(session);
  }
  $('#agent-project-trash').onclick=async event=>{event.preventDefault();event.stopPropagation();await window.keeperProjectTrash({invoke,notice,onChanged:bootstrap});};
  $('#agent-new-project').onclick=async event=>{
    event.preventDefault();event.stopPropagation();
    const button=$('#agent-new-project');if(button.disabled)return;button.disabled=true;
    const epoch=agent.identityEpoch || 0,previousProject=agent.project,previousSession=agent.selected;
    const current=()=>epoch===(agent.identityEpoch || 0) && previousProject===agent.project && previousSession===agent.selected;
    try{
      const name=await uiPrompt('请输入项目名称','','新建项目');if(!name?.trim() || !current())return;
      await agent.drafts?.flush();if(!current())return;
      const project=await invoke('agent_new_project',{name:name.trim()});if(!current())return;
      const session=await invoke('agent_new_session',{projectId:project.id});if(!current())return;
      await bootstrap();if(!current())return;
      if(await switchProject(project.id,session.id) && epoch===(agent.identityEpoch || 0) && agent.project===project.id && agent.selected===session.id)$('#agent-input').focus();
    }catch(error){if(epoch===(agent.identityEpoch || 0))notice(String(error));}
    finally{button.disabled=false;}
  };
  async function bootstrap() {
    const epoch=agent.identityEpoch || 0,data=await invoke('agent_bootstrap');if(epoch!==(agent.identityEpoch || 0))return;agent.ownerKey=data.accountKey || 'guest';agent.projects=data.projects;agent.sessions=data.sessions;agent.history?.acceptBootstrap(data);refreshRunningSessions();
    renderProjects();renderModel(data.model);agent.tools=data.tools;agent.hosts=data.hosts;
    renderSessions();renderTools();
  }
  async function ensureSession(){
    if(agent.detail.historyPreview)throw new Error('正在预览历史版本，请先返回当前版本。');
    if(agent.detail.session?.archivedAt || agent.detail.session?.deletedAt)throw new Error('请先恢复会话，再发送消息或执行工具。');
    if(!agent.selected){
      const identity=agent.identityEpoch || 0,generation=agent.generation,project=agent.project;
      let creation=agent.creatingSession;
      if(!creation || creation.identity!==identity || creation.generation!==generation || creation.project!==project){creation={identity,generation,project,promise:invoke('agent_new_session',{projectId:project})};agent.creatingSession=creation;}
      try{const session=await creation.promise;if(identity!==(agent.identityEpoch || 0) || generation!==agent.generation || project!==agent.project || (agent.selected && agent.selected!==session.id))throw new Error('会话或账号已切换，请在当前会话重新添加附件或发送消息。');agent.selected=session.id;localStorage.setItem(sessionStorageKey(),agent.selected);}
      finally{if(agent.creatingSession===creation)agent.creatingSession=null;}
    }
    return agent.selected;
  }
  async function select(session,focusInput=agent.selected!==session,background=false) {
    // Background refreshes must not supersede an explicit navigation in flight.
    if(background && agent.sessionNavigation)return false;
    const switching=agent.selected!==session || agent.detail.sessionId!==session || !!agent.sessionLoadError, generation=++agent.generation;
    agent.sessionNavigation=session;
    clearTimeout(agent.timer);
    if(switching)agent.speech?.reset();
    try{if(agent.drafts && !await agent.drafts.load(session)){if(generation===agent.generation){agent.sessionNavigation=null;poll();}return false;}}
    catch(error){if(generation===agent.generation){agent.sessionNavigation=null;notice(String(error));poll();}return false;}
    if(generation!==agent.generation)return false;
    agent.selected=session;
    if(switching){
      agent.loadingSession=session;agent.sessionLoadError=null;
      agent.detail={sessionId:session,session:agent.sessions.find(item=>item.id===session),messages:[],runs:[],tasks:[]};
      if(agent.detail.session?.projectId)agent.project=agent.detail.session.projectId;
      renderProjects();renderSessions();renderConversation();showConversation(true);
    }
    try{
      const data=await invoke('agent_session',{sessionId:session});
      if(generation!==agent.generation)return;
      // A WebSocket checkpoint can arrive while this snapshot request is in flight.
      for(const item of data.messages){const current=agent.detail.messages.find(m=>m.id===item.id);if(current && current.content.length>item.content.length)item.content=current.content;}
      if(agent.detail.sessionId===session){
        for(const key of ['runs','tasks']){const id=key==='runs'?'id':'responseId';for(const current of agent.detail[key] || []){const index=(data[key] || []).findIndex(v=>v[id]===current[id]);if(index<0)(data[key] ||= []).push(current);else if((current.updatedAt || 0)>(data[key][index].updatedAt || 0))data[key][index]=current;}}
      }
      agent.sessionNavigation=null;agent.loadingSession=null;agent.sessionLoadError=null;agent.detail=data;if(data.session?.projectId){agent.project=data.session.projectId;const project=agent.projects.find(p=>p.id===agent.project);if(project){agent.earth?.followProject?.(project)?.catch(error=>notice(String(error)));agent.filePanel?.followProject?.(project)?.catch(error=>notice(String(error)));}}agent.history?.remember(data.session);renderModel(data.model);localStorage.setItem(sessionStorageKey(),session);renderProjects();renderSessions();renderConversation();poll();notice();if(focusInput)$('#agent-input').focus();return true;
    }catch(error){if(generation===agent.generation){agent.sessionNavigation=null;agent.loadingSession=null;if(String(error).includes('不属于当前账号'))clearSelected();else if(switching){agent.sessionLoadError=String(error);renderConversation();}else poll();notice(String(error));}return false;}
  }
  function poll(){
    clearTimeout(agent.timer);
    if(agent.detail.modelPending || agent.detail.runs.some(run=>run.status==='running'))agent.timer=setTimeout(()=>select(agent.selected,false,true),1100);
  }
  function securityOptions(){return [
    {id:'ask',name:'请求批准',icon:'ask',description:'读取项目无需确认；文件修改和命令逐次确认'},
    {id:'auto',name:'自动审批',icon:'auto',description:'自动批准项目内文件修改；未隔离的 Shell 命令仍需确认'},
    {id:'full',name:'完全访问',icon:'full',description:'跳过本机工具审批；命令可访问当前用户的文件与网络'}
  ];}
  function securityIcon(kind){
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    for(const [name,value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.7','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(name,value);
    const paths={ask:['M12 3 3.5 7v5c0 4 3.5 7 8.5 9 5-2 8.5-5 8.5-9V7Z','M10.2 9.5a1.9 1.9 0 0 1 3.8.4c0 1.3-2 1.4-2 2.8','M12 15.6h.01'],auto:['M12 3 3.5 7v5c0 4 3.5 7 8.5 9 5-2 8.5-5 8.5-9V7Z','m8.5 12 2.3 2.3 4.8-4.8'],full:['M12 3 3.5 7v5c0 4 3.5 7 8.5 9 5-2 8.5-5 8.5-9V7Z','M12 8v5','M12 16h.01']};
    for(const d of paths[kind] || paths.ask){const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d',d);svg.append(path);}return svg;
  }
  function closeSecurityMenu(focus=false){$('#agent-security-menu').hidden=true;$('#agent-security-picker').setAttribute('aria-expanded','false');if(focus)$('#agent-security-picker').focus();}
  function renderSecurity(){
    const mode=agent.detail.securityMode || 'ask',options=securityOptions(),picker=$('#agent-security-picker'),menu=$('#agent-security-menu');
    const chosen=options.find(o=>o.id===mode) || options[0];$('#agent-security-label').textContent=chosen.name;picker.dataset.mode=mode;picker.disabled=!!agent.detail.modelPending;
    picker.title=chosen.description;menu.replaceChildren();
    menu.append(element('div','agent-security-heading','如何批准智能体操作？'));
    for(const option of options){const item=element('button','agent-security-option'+(option.id===mode?' selected':'')+(option.id==='full'?' full':''));item.type='button';item.setAttribute('role','menuitemradio');item.setAttribute('aria-checked',String(option.id===mode));
      const content=element('span','agent-security-copy');content.append(element('strong','',option.name),element('small','',option.description));const icon=element('span','agent-security-icon');icon.append(securityIcon(option.icon));item.append(icon,content,element('span','agent-security-check',option.id===mode?'✓':''));item.onclick=()=>chooseSecurity(option.id);menu.append(item);
    }
    menu.append(element('div','agent-security-footnote','仅作用于当前会话。文件工具仍限制在项目内；手动远程维护操作单独确认。'));
    if(picker.disabled)closeSecurityMenu();
  }
  let fullAccessFinish=null;
  function confirmFullAccess(){
    const modal=$('#full-access-modal'),cancel=$('#full-access-cancel');
    return new Promise(resolve=>{
      fullAccessFinish=approved=>{if(!fullAccessFinish)return;fullAccessFinish=null;modal.classList.add('hidden');$('#agent-security-picker').focus();resolve(approved);};
      modal.classList.remove('hidden');cancel.focus();
    });
  }
  $('#full-access-close').onclick=()=>fullAccessFinish?.(false);
  $('#full-access-cancel').onclick=()=>fullAccessFinish?.(false);
  $('#full-access-confirm').onclick=()=>fullAccessFinish?.(true);
  $('#full-access-modal').onclick=event=>{if(event.target===$('#full-access-modal'))fullAccessFinish?.(false);};
  $('#full-access-modal').onkeydown=event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();fullAccessFinish?.(false);}
    else if(event.key==='Tab'){const buttons=Array.from($('#full-access-modal').querySelectorAll('button:not(:disabled)')),first=buttons[0],last=buttons.at(-1);if(event.shiftKey && document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey && document.activeElement===last){event.preventDefault();first.focus();}}
  };
  async function chooseSecurity(mode){
    if(agent.detail.modelPending || agent.changingSecurity)return;
    closeSecurityMenu();agent.changingSecurity=true;
    const selected=agent.selected,epoch=agent.identityEpoch || 0;
    try{
      if(mode==='full' && agent.detail.securityMode!=='full' && !await confirmFullAccess())return;
      if(selected!==agent.selected || epoch!==(agent.identityEpoch || 0))return;
      $('#agent-security-picker').disabled=true;
      const session=await ensureSession();await invoke('agent_security_mode',{sessionId:session,mode,confirmFullAccess:mode==='full'});if(agent.selected===session)await select(session);
    }catch(error){notice(String(error));}finally{agent.changingSecurity=false;$('#agent-security-picker').disabled=!!agent.detail.modelPending;}
  }
  $('#agent-security-picker').onclick=()=>{if(!$('#agent-security-menu').hidden){closeSecurityMenu(true);return;}if(agent.detail.modelPending)return;renderSecurity();closeModelMenu();$('#agent-tool-panel').hidden=true;$('#agent-security-menu').hidden=false;$('#agent-security-picker').setAttribute('aria-expanded','true');$('#agent-security-menu').querySelector('[aria-checked="true"]')?.focus();};
  $('#agent-security-menu').onkeydown=event=>{const items=Array.from($('#agent-security-menu').querySelectorAll('button')),index=items.indexOf(document.activeElement);if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeSecurityMenu(true);}else if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;items[next]?.focus();}};
  document.addEventListener('click',event=>{if(!event.target.closest('.agent-security-control'))closeSecurityMenu();});
  let llmConfig={servers:[],activeServerId:''},llmReturnFocus=null,llmRemote=false,llmIdentityEpoch=0;
  function renderModel(config){
    agent.profiles?.update();
    const optionsDialog=$('#agent-options-dialog'),optionsButton=$('#agent-options-open');
    if(optionsDialog.open && (optionsDialog.dataset.session!==agent.selected || optionsDialog.dataset.identity!==String(agent.identityEpoch)))optionsDialog.close();
    optionsButton.onclick=()=>{if(!agent.selected)return;optionsDialog.dataset.session=agent.selected;optionsDialog.dataset.identity=String(agent.identityEpoch);optionsDialog.showModal();$('#agent-max-rounds').focus();};
    optionsButton.disabled=!agent.selected;
    $('#agent-options-close').onclick=$('#agent-options-done').onclick=()=>optionsDialog.close();
    optionsDialog.onclose=()=>optionsButton.focus();
    let rounds=$('#agent-max-rounds');if(!rounds){rounds=document.createElement('select');rounds.id='agent-max-rounds';rounds.className='btn';rounds.setAttribute('aria-label','会话执行轮数上限');$('#agent-rounds-field').insertBefore(rounds,$('#agent-rounds-field small'));rounds.onchange=async()=>{const session=agent.selected,epoch=agent.identityEpoch;try{const data=await invoke('agent_execution_budget',{sessionId:session,maxRounds:Number(rounds.value)});if(session===agent.selected&&epoch===agent.identityEpoch){agent.detail=data;renderModel(data.model);}}catch(e){if(session===agent.selected&&epoch===agent.identityEpoch){renderModel(agent.detail.model);notice(String(e));}}};}
    const maxRounds=agent.detail.executionBudget?.maxRounds||128;rounds.replaceChildren();for(const n of [...new Set([8,16,24,32,64,128,maxRounds])].sort((a,b)=>a-b)){const option=document.createElement('option');option.value=String(n);option.textContent=n+' 轮';rounds.append(option);}rounds.value=String(maxRounds);rounds.disabled=!agent.selected||agent.detail.modelPending;rounds.title='每个会话单独保存；任务开始后固定预算。工具调用数和运行时间限制仍有效。';

    for(const [id,field,parent,choices,unit] of [['agent-max-tools','maxToolCalls','agent-tools-budget-field',[0,16,32,64,128],' 次'],['agent-active-seconds','activeSeconds','agent-time-budget-field',[0,180,300,600,900,1800],' 秒']]){
      let select=$('#'+id);if(!select){select=document.createElement('select');select.id=id;select.className='btn';select.setAttribute('aria-label',field==='maxToolCalls'?'阶段工具调用上限':'阶段运行时间上限');$('#'+parent).insertBefore(select,$('#'+parent+' small'));select.onchange=async()=>{const session=agent.selected,epoch=agent.identityEpoch;try{const data=await invoke('agent_execution_budget',{sessionId:session,[field]:Number(select.value)});if(session===agent.selected&&epoch===agent.identityEpoch){agent.detail=data;renderModel(data.model);}}catch(e){if(session===agent.selected&&epoch===agent.identityEpoch){renderModel(agent.detail.model);notice(String(e));}}};}
      const rawCurrent=agent.detail.executionBudget?.[field];
      const current=Number.isSafeInteger(rawCurrent)&&rawCurrent>=0?rawCurrent:0;
      select.replaceChildren();for(const n of [...new Set([...choices,current])].sort((a,b)=>a-b)){const option=document.createElement('option');option.value=String(n);option.textContent=n===0?'不限制':n+unit;select.append(option);}select.value=String(current);select.disabled=!agent.selected||agent.detail.modelPending;
    }

    let budgetSelect=$('#agent-context-budget');if(!budgetSelect){budgetSelect=document.createElement('select');budgetSelect.id='agent-context-budget';budgetSelect.className='btn';budgetSelect.setAttribute('aria-label','会话上下文工作预算');$('#agent-budget-field').insertBefore(budgetSelect,$('#agent-budget-field small'));budgetSelect.onchange=async()=>{const session=agent.selected,epoch=agent.identityEpoch;try{const detail=await invoke('agent_context_budget',{sessionId:session,workingBudget:Number(budgetSelect.value)});if(agent.selected===session&&epoch===agent.identityEpoch){agent.detail=detail;renderModel(agent.detail.model);renderConversation();}}catch(e){if(agent.selected===session&&epoch===agent.identityEpoch){renderModel(agent.detail.model);notice(String(e));}}};}
    const policy=agent.detail.contextPolicy;budgetSelect.replaceChildren();for(const size of [...new Set([16384,32768,65536,131072,262144,524288,1048576,policy?.workingBudget].filter(Boolean))].sort((a,b)=>a-b)){if(size>(policy?.modelLimit||32768))continue;const option=document.createElement('option');option.value=String(size);option.textContent='上下文 '+(size>=1048576?size/1048576+'M':Math.round(size/1024)+'K');budgetSelect.append(option);}budgetSelect.value=String(policy?.workingBudget||32768);budgetSelect.disabled=!agent.selected||agent.detail.modelPending;budgetSelect.title='服务配置上限 '+(policy?.modelLimit||32768)+' token；工作预算包含预留输出，按启发式估算提前压缩。';

    if(!config)return;
    renderSecurity();
    const defaultId=config.defaultServerId ?? config.activeServerId;
    const chosen=agent.selected && agent.detail.sessionId===agent.selected?agent.detail.model?.activeServerId:null;
    if(chosen!==null && chosen!==undefined){
      const selected=(config.servers || []).find(server=>server.id===chosen);
      config={...config,...selected,activeServerId:chosen,enabled:!!selected?.enabled,hasApiKey:!!selected?.hasApiKey,defaultServerId:defaultId};
    }
    llmConfig=config;
    const enabled=config.enabled && config.hasApiKey;
    const picker=$('#agent-model-picker'),menu=$('#agent-model-menu');
    const available=(config.servers || []).filter(server=>server.enabled && server.hasApiKey);
    $('#agent-model-label').textContent=enabled?(config.model || '模型未记录'):available.length?'选择模型':'本地工具模式';
    const profileLabel=$('#agent-profile-model-label');
    picker.hidden=false;profileLabel.hidden=true;
    profileLabel.textContent='';profileLabel.title='';
    picker.dataset.available=String(available.length);picker.disabled=!available.length || !!agent.detail.modelPending;
    picker.title=available.length?'选择当前对话使用的 LLM Server':'到账户 → 模型服务，启用并配置模型';
    menu.replaceChildren(element('div','agent-model-menu-title','选择模型'));
    for(const server of available){
      const current=enabled && server.id===config.activeServerId;
      const item=element('button','agent-model-option'+(current?' selected':''));item.type='button';item.setAttribute('role','menuitemradio');item.setAttribute('aria-checked',String(current));
      const info=element('span','agent-model-option-info');info.append(element('strong','',server.model || '模型未记录'));item.title=server.name+' · '+(server.source==='cis'?'CIS 代理':'本地配置');
      item.append(info,element('span','agent-model-option-check',current?'✓':''));
      item.onclick=()=>chooseModel(server.id);menu.append(item);
    }
    if(picker.disabled)closeModelMenu();
    const list=$('#llm-server-list');list.replaceChildren();
    if(!config.servers?.length)list.append(element('p','llm-empty','尚未添加 LLM Server，点击右侧按钮添加。'));
    for(const server of config.servers || []){
      const row=element('div','llm-server-row');const info=element('div','llm-server-info');
      const heading=element('div','llm-server-heading');heading.append(element('strong','',server.name));
      if(server.id===defaultId)heading.append(element('span','llm-current',server.enabled?'新会话默认':'默认服务 · 已停用'));
      info.append(heading,element('div','llm-server-meta',server.model+' · '+(server.source==='cis'?'CIS · '+(server.upstreamProvider==='deepseek'?'DeepSeek':'OpenAI 兼容'):(server.provider==='deepseek'?'DeepSeek':'OpenAI 兼容'))),element('div','llm-server-url',server.source==='cis'?'由 CIS 代理调用':server.baseUrl),element('small','',server.source==='cis'?'密钥由 CIS 管理':server.hasApiKey?'已配置 API Key':'未配置 API Key'));
      const actions=element('div','llm-server-actions');const edit=element('button','btn','编辑');edit.type='button';edit.onclick=()=>openLlm(server,edit);
      const test=element('button','btn','测试连接');test.type='button';test.disabled=!server.hasApiKey;test.onclick=async()=>{
        test.disabled=true;$('#llm-list-status').textContent='正在测试 '+server.name+'…';
        try{const result=await invoke('agent_model_test',{id:server.id});$('#llm-list-status').textContent=server.name+' 连接成功'+(result.models.length?' · '+result.models.join('、'):'');}catch(error){$('#llm-list-status').textContent=String(error);}finally{test.disabled=!server.hasApiKey;}
      };
      const use=element('button','btn',server.id===defaultId && server.enabled?'默认服务':'设为新会话默认');use.type='button';use.disabled=!server.hasApiKey || (server.id===defaultId && server.enabled);
      use.onclick=async()=>{try{renderModel(await invoke('agent_model_select',{id:server.id}));$('#llm-list-status').textContent='新会话默认使用 '+server.name+'，已有会话不变';}catch(error){$('#llm-list-status').textContent=String(error);}};
      const remove=element('button','btn','删除');remove.type='button';remove.onclick=async()=>{
        const epoch=agent.identityEpoch || 0;
        if(!await uiConfirm('删除本地模型“'+server.name+'”？本地保存的 API Key 也会被删除，使用该模型的会话需重新选择模型，历史消息会保留。','删除本地模型'))return;
        if(epoch!==(agent.identityEpoch || 0)){notice('登录账号已改变，请重新操作');return;}
        remove.disabled=true;
        try{const result=await invoke('agent_model_delete',{id:server.id});if(epoch!==(agent.identityEpoch || 0))return;renderModel(result);$('#llm-list-status').textContent='本地模型已删除';if(agent.selected)await select(agent.selected,false,true);}
        catch(error){$('#llm-list-status').textContent=String(error);}finally{remove.disabled=false;}
      };
      const outputLabel=element('label','llm-output-budget','单次输出 '),outputSelect=element('select','btn');
      outputSelect.setAttribute('aria-label',server.name+' 单次输出预算');
      outputSelect.title='仅保存在本机当前账户，下次生成生效；实际输出最多占会话工作预算的四分之一，且不得超过上游模型支持的上限。';
      const outputValues=[1024,2048,4096,8192,16384,32768,65536,server.maxOutputTokens || 16384];
      for(const value of [...new Set(outputValues)].sort((a,b)=>a-b)){if(value>=server.contextLimit)continue;const option=element('option','',value/1024+'K');option.value=String(value);outputSelect.append(option);}
      outputSelect.value=String(server.maxOutputTokens || 16384);
      outputSelect.onchange=async()=>{const epoch=agent.identityEpoch;outputSelect.disabled=true;try{const result=await invoke('agent_model_output_budget',{id:server.id,maxOutputTokens:Number(outputSelect.value)});if(epoch!==agent.identityEpoch)return;renderModel(result);$('#llm-list-status').textContent='输出预算已保存，下次生成生效';}catch(error){outputSelect.value=String(server.maxOutputTokens || 16384);$('#llm-list-status').textContent=String(error);}finally{outputSelect.disabled=false;}};
      outputLabel.append(outputSelect);actions.append(outputLabel);
      if(server.source==='cis')actions.append(use);else actions.append(use,edit,test,remove);row.append(info,actions);list.append(row);
    }
  }
  function closeModelMenu(focus=false){$('#agent-model-menu').hidden=true;$('#agent-model-picker').setAttribute('aria-expanded','false');if(focus)$('#agent-model-picker').focus();}
  function openModelMenu(last=false){
    if($('#agent-model-picker').disabled)return;
    $('#agent-tool-panel').hidden=true;$('#agent-model-menu').hidden=false;$('#agent-model-picker').setAttribute('aria-expanded','true');
    const items=Array.from($('#agent-model-menu').querySelectorAll('button'));const selected=items.find(item=>item.getAttribute('aria-checked')==='true');(last?items.at(-1):selected || items[0])?.focus();
  }
  async function chooseModel(id){
    if(agent.detail.modelPending)return;closeModelMenu(true);
    const picker=$('#agent-model-picker');picker.disabled=true;
    try{
      const session=await ensureSession();
      await invoke('agent_session_model',{sessionId:session,id});
      await bootstrap();if(agent.selected===session)await select(session);
    }catch(error){notice(String(error));}finally{picker.disabled=picker.dataset.available==='0' || !!agent.detail.modelPending;}
  }
  $('#agent-model-picker').onclick=()=>$('#agent-model-menu').hidden?openModelMenu():closeModelMenu(true);
  $('#agent-model-picker').onkeydown=event=>{if(event.key==='ArrowDown' || event.key==='ArrowUp'){event.preventDefault();openModelMenu(event.key==='ArrowUp');}};
  $('#agent-model-menu').onkeydown=event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeModelMenu(true);}
    else if(event.key==='Tab')closeModelMenu();
    else if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){
      event.preventDefault();const items=Array.from($('#agent-model-menu').querySelectorAll('button')),index=items.indexOf(document.activeElement);
      const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;items[next]?.focus();
    }
  };
  document.addEventListener('click',event=>{if(!event.target.closest('.agent-model-control'))closeModelMenu();});
  function openLlm(server=null,trigger=null,remote=false){
    llmRemote=remote;llmIdentityEpoch=agent.identityEpoch || 0;
    llmReturnFocus=trigger || $('#llm-add');$('#llm-dialog-title').textContent=remote?(server?'编辑 CIS 模型':'添加 CIS 模型'):(server?'编辑 LLM Server':'添加 LLM Server');$('#llm-clear-key').closest('label').hidden=remote;$('#deepseek-test').hidden=remote;
    $('#llm-server-id').value=server?.id || '';$('#llm-server-name').value=server?.name || '';
    $('#llm-provider').value=server?.provider || 'deepseek';$('#deepseek-enabled').checked=server?.enabled || false;
    $('#deepseek-url').value=server?.baseUrl || 'https://api.deepseek.com';$('#deepseek-model').value=server?.model || 'deepseek-flash';
    $('#llm-context-limit').value=server?.contextLimit || 32768;$('#llm-images-option').hidden=remote;$('#llm-supports-images').checked=server?.supportsImages===true;
    $('#deepseek-key').value='';$('#deepseek-key').placeholder=server?.hasApiKey?'已保存密钥，留空保留':'请输入 API Key';$('#llm-clear-key').checked=false;$('#deepseek-status').textContent='';
    $('#llm-server-modal').classList.remove('hidden');$('#llm-server-name').focus();
  }
  function closeLlm(){const dialog=$('#llm-server-modal');dialog.classList.add('hidden');$('#deepseek-key').value='';(llmReturnFocus?.isConnected?llmReturnFocus:$('#llm-add')).focus();}
  async function saveLlm(){
    if(!$('#deepseek-form').reportValidity())return null;
    const clear=$('#llm-clear-key').checked;
    const payload={id:$('#llm-server-id').value,name:$('#llm-server-name').value.trim(),provider:$('#llm-provider').value,enabled:clear?false:$('#deepseek-enabled').checked,baseUrl:$('#deepseek-url').value.trim(),model:$('#deepseek-model').value.trim(),apiKey:$('#deepseek-key').value,contextLimit:Number($('#llm-context-limit').value)};
    if(llmRemote){if(llmIdentityEpoch!==(agent.identityEpoch || 0))throw new Error('登录账号已改变，请重新打开配置');const result=await invoke('agent_cis_model_save',payload);$('#deepseek-key').value='';if(llmIdentityEpoch!==(agent.identityEpoch || 0))throw new Error('模型已保存到原 CIS 账号，当前账号已切换');let refreshError=result.refreshError;try{await loadCisAdmin();await bootstrap();}catch(error){refreshError=refreshError || String(error);}if(refreshError)$('#llm-list-status').textContent='CIS 模型已保存，列表刷新失败：'+refreshError;return result.id;}
    const result=await invoke('agent_model_save',{...payload,clearApiKey:clear,supportsImages:$('#llm-supports-images').checked});
    const saved=result.servers.find(s=>s.id===result.savedServerId);$('#llm-server-id').value=result.savedServerId;$('#deepseek-key').value='';$('#deepseek-key').placeholder=saved.hasApiKey?'已保存密钥，留空保留':'请输入 API Key';$('#llm-clear-key').checked=false;$('#deepseek-enabled').checked=saved.enabled;renderModel(result);return result.savedServerId;
  }
  async function loadCisAdmin(){
    const adminEpoch=agent.identityEpoch || 0;const result=await invoke('agent_cis_models_admin');if(adminEpoch!==(agent.identityEpoch || 0))throw new Error('登录账号已改变，请重新打开模型管理');const list=$('#cis-model-admin-list');list.replaceChildren();
    for(const server of result.models || []){const row=element('div','llm-server-row'),info=element('div','llm-server-info');info.append(element('strong','',server.name),element('div','llm-server-meta',server.model+' · '+(server.enabled?'已启用':'已停用')),element('div','llm-server-url',server.baseUrl));const actions=element('div','llm-server-actions'),edit=element('button','btn','编辑'),remove=element('button','btn','删除');edit.type=remove.type='button';edit.onclick=()=>openLlm(server,edit,true);remove.onclick=async()=>{if(!await uiConfirm('删除 CIS 模型“'+server.name+'”？该模型将对所有用户不可用。','删除 CIS 模型'))return;try{if(adminEpoch!==(agent.identityEpoch || 0))throw new Error('登录账号已改变，请重新打开模型管理');const result=await invoke('agent_cis_model_delete',{id:server.id});if(adminEpoch!==(agent.identityEpoch || 0))throw new Error('模型已从原 CIS 账号删除，当前账号已切换');let refreshError=result.refreshError;try{await loadCisAdmin();await bootstrap();}catch(error){refreshError=refreshError || String(error);}$('#llm-list-status').textContent=refreshError?'模型已删除，列表刷新失败：'+refreshError:'CIS 模型已删除';}catch(error){$('#llm-list-status').textContent=String(error);}};actions.append(edit,remove);row.append(info,actions);list.append(row);}
    if(!result.models?.length)list.append(element('p','llm-empty','尚未配置 CIS 模型。'));$('#cis-model-admin').hidden=false;
  }
  async function loadCisUsage(all){
    const epoch=agent.identityEpoch || 0,result=await invoke('agent_cis_usage',{all});
    if(epoch!==(agent.identityEpoch || 0))return;
    const content=$('#cis-model-usage-content');content.replaceChildren();$('#cis-model-usage-title').textContent=all?'全部账号调用统计':'我的调用统计';
    if(!result.rows?.length)content.append(element('p','llm-empty','暂无调用记录。'));
    else{
      const table=element('table','cis-usage-table'),head=document.createElement('thead'),header=document.createElement('tr');
      for(const name of ['账号','模型','调用','完成','失败','中断','进行中','用量未知','输入 Token','输出 Token','总 Token'])header.append(element('th','',name));head.append(header);table.append(head);
      const body=document.createElement('tbody');for(const row of result.rows){const tr=document.createElement('tr');for(const value of [row.userName || row.userId,row.model,row.calls,row.completed,row.failed,row.disconnected,row.inProgress,row.missingUsage,row.promptTokens,row.completionTokens,row.totalTokens])tr.append(element('td','',String(value ?? '')));body.append(tr);}table.append(body);content.append(table);
      if(result.truncated)content.append(element('p','hint','结果超过 500 组，仅显示最近的 500 组。'));
    }
    $('#cis-model-usage').hidden=false;
  }
  for(const [selector,all] of [['#cis-model-my-usage',false],['#cis-model-all-usage',true]])$(selector).onclick=async()=>{try{await loadCisUsage(all);$('#llm-list-status').textContent='';}catch(error){$('#cis-model-usage').hidden=true;$('#llm-list-status').textContent=String(error);}};
  $('#cis-model-manage').onclick=async()=>{try{await loadCisAdmin();$('#llm-list-status').textContent='';}catch(error){$('#cis-model-admin').hidden=true;$('#llm-list-status').textContent=String(error);}};
  $('#cis-model-add').onclick=()=>openLlm(null,$('#cis-model-add'),true);
  $('#cis-model-refresh').onclick=async()=>{try{renderModel(await invoke('agent_cis_models_refresh'));if(agent.selected)await select(agent.selected,false,true);$('#llm-list-status').textContent='CIS 模型列表已刷新';}catch(error){$('#llm-list-status').textContent=String(error);}};
  $('#llm-add').onclick=()=>openLlm();$('#llm-cancel').onclick=closeLlm;$('#llm-dialog-close').onclick=closeLlm;
  $('#llm-server-modal').onkeydown=event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeLlm();}else if(event.key==='Tab'){
    const nodes=Array.from($('#llm-server-modal').querySelectorAll('button:not(:disabled),input:not([type=hidden]),select'));const first=nodes[0],last=nodes[nodes.length-1];
    if(event.shiftKey && document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey && document.activeElement===last){event.preventDefault();first.focus();}
  }};
  $('#deepseek-form').onsubmit=async event=>{event.preventDefault();const buttons=Array.from($('#deepseek-form').querySelectorAll('button'));buttons.forEach(b=>b.disabled=true);try{if(await saveLlm()){const remote=llmRemote;closeLlm();if(!$('#llm-list-status').textContent.includes('刷新失败'))$('#llm-list-status').textContent=remote?'CIS 模型已保存':'LLM Server 已保存';}}catch(error){$('#deepseek-status').textContent=String(error);}finally{buttons.forEach(b=>b.disabled=false);}};
  $('#deepseek-test').onclick=async()=>{
    const button=$('#deepseek-test');button.disabled=true;$('#deepseek-status').textContent='正在保存并测试连接…';
    try{const id=await saveLlm();if(!id)return;const result=await invoke('agent_model_test',{id});$('#deepseek-status').textContent='连接成功'+(result.models.length?' · '+result.models.join('、'):'');}catch(error){$('#deepseek-status').textContent=String(error);}finally{button.disabled=false;}
  };
  function historyBusy(busy){$('#history-backup').disabled=busy;$('#history-restore').disabled=busy;}
  $('#history-backup').onclick=async()=>{const epoch=agent.identityEpoch || 0;historyBusy(true);$('#history-backup-status').textContent='正在生成备份…';try{const backup=await invoke('agent_history_backup');if(epoch!==(agent.identityEpoch || 0))throw new Error('账号已切换，请重新备份');const blob=new Blob([JSON.stringify(backup)],{type:'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download='cangling-keeper-history-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);$('#history-backup-status').textContent='备份已下载，共 '+backup.snapshot.sessions.length+' 个会话。';}catch(error){$('#history-backup-status').textContent='备份失败：'+String(error);}finally{historyBusy(false);}};
  $('#history-restore').onclick=()=>{$('#history-backup-file').value='';$('#history-backup-file').click();};
  async function restoreHistoryRequest(args){const response=await fetch('/api/history/restore',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(args)});if(response.status===413)throw new Error('备份文件过大');const data=await response.json();if(!response.ok || !data.ok)throw new Error(data.error || '无法恢复备份');return data.result;}
  $('#history-backup-file').onchange=async event=>{const file=event.target.files?.[0];if(!file)return;historyBusy(true);const epoch=agent.identityEpoch || 0;$('#history-backup-status').textContent='正在检查备份…';try{
    if(file.size>24*1024*1024)throw new Error('备份文件不能超过 24 MiB');const backup=JSON.parse(await file.text());const preview=await restoreHistoryRequest({mode:'preview',backup});if(epoch!==(agent.identityEpoch || 0))throw new Error('账号已切换，请重新选择备份');
    const message='备份包含 '+preview.projects+' 个关联项目、'+preview.sessions+' 个会话、'+preview.messages+' 条消息、'+preview.runs+' 条工具记录、'+(preview.attachments || 0)+' 个附件、'+(preview.mcpImages || 0)+' 张 MCP 图片。'+(preview.differentAccount?' 此备份来自其他账户，将导入当前账户。':'')+'\n恢复将新增会话并保留现有数据。工具不会重新执行，项目文件不会恢复。是否继续？';
    if(!await uiConfirm(message,'恢复对话备份')){$('#history-backup-status').textContent='已取消恢复';return;}
    const result=await restoreHistoryRequest({mode:'restore',backup,confirmed:true,expectedAccount:preview.accountKey});if(epoch!==(agent.identityEpoch || 0))throw new Error('备份已恢复到确认时的账户，当前账号已切换');await bootstrap();$('#history-backup-status').textContent='已恢复 '+result.sessions+' 个会话，原有数据已保留。';
  }catch(error){$('#history-backup-status').textContent='恢复失败：'+String(error);}finally{historyBusy(false);}};
  let editingMcp=null,mcpEditEpoch=0;
  const mcpSettings=window.createMcpSettingsForm?.({element});
  function closeMcp(){$('#mcp-modal').classList.add('hidden');editingMcp=null;mcpSettings?.reset();}
  function updateMcpTransport(){const local=$('#mcp-transport').value==='stdio';$('#mcp-command-label').textContent=local?'启动命令':'服务地址';$('#mcp-args-label').textContent=local?'启动参数（每行一个）':'请求头（每行 名称: 值）';$('#mcp-command').placeholder=local?'例如 python3':'例如 http://127.0.0.1:64342/sse';$('#mcp-args').placeholder=local?'例如 /path/to/server.py':'例如 IJ_MCP_SERVER_PROJECT_PATH: /path/to/project';$('#mcp-hint').textContent=local?'连接时以当前用户权限运行命令，请只连接信任的服务。':'远程地址需要 HTTPS；本机允许 HTTP。请求头保存在本机，请求时会发送到此服务；切换为远程连接会清除本机进程环境变量。';mcpSettings?.update();}
  function openMcp(server=null){mcpEditEpoch=agent.identityEpoch || 0;editingMcp=server;$('#mcp-title').textContent=server?'编辑 MCP Server':'添加 MCP Server';$('#mcp-name').value=server?.name || '';$('#mcp-transport').value=server?.transport || 'stdio';$('#mcp-command').value=server?.command || '';$('#mcp-args').value=(server?.args || []).join('\n');mcpSettings?.fill(server,agent.projects);updateMcpTransport();$('#mcp-form-status').textContent='';$('#mcp-modal').classList.remove('hidden');$('#mcp-name').focus();}
  async function useMcpCapability(server,tool){
    if(agent.detail.session?.archivedAt || agent.detail.session?.deletedAt || agent.detail.historyPreview){notice('请先恢复会话或返回当前版本，再使用 MCP 能力。');return;}
    const epoch=agent.identityEpoch || 0,project=agent.detail.session?.projectId || agent.project;
    if(server.projectIds!=null && (!Array.isArray(server.projectIds) || !server.projectIds.includes(project))){notice('当前项目未启用此 MCP 服务，请先调整服务的项目范围。');return;}
    if(!agent.selected){await newSession();if(!agent.selected || epoch!==(agent.identityEpoch || 0))return;}
    const tasks={'resources/list':'请列出 MCP 服务「'+server.name+'」提供的资料。','resources/read':'请读取 MCP 服务「'+server.name+'」中的资料，URI：','resources/templates/list':'请列出 MCP 服务「'+server.name+'」提供的资料 URI 模板。','prompts/list':'请列出 MCP 服务「'+server.name+'」提供的提示模板和所需参数。','prompts/get':'请使用 MCP 服务「'+server.name+'」的提示模板，名称及参数：'};
    const input=$('#agent-input');input.value=input.value+(input.value && !input.value.endsWith('\n')?'\n':'')+(tasks[tool.kind] || '');showConversation();input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();
  }
  function renderMcp(servers){
    const list=$('#mcp-list');list.replaceChildren();
    for(const server of servers){
      const epoch=agent.identityEpoch || 0,current=()=>epoch===(agent.identityEpoch || 0),tools=server.tools || [],checked=(tool,index)=>tool.enabled ?? (!tool.kind && index<8);
      const native=tools.filter(t=>t.kind),ordinary=tools.filter(t=>!t.kind),chosen=tools.filter(checked),nativeSelected=native.filter(t=>t.enabled===true).length;
      const row=element('div','llm-server-row'),info=element('div','llm-server-info');
      info.append(element('strong','',server.name),element('div','llm-server-meta',(server.enabled?'已启用':'未启用')+' · 工具 '+chosen.filter(t=>!t.kind).length+'/'+ordinary.length+(native.length?' · 资料与模板 '+nativeSelected+'/'+native.length:'')+' · '+(server.connectedSessions?'连接会话 '+server.connectedSessions:'按需连接')),element('div','llm-server-url',server.command));
      if(server.defaultService)info.append(element('div','mcp-server-scope',server.defaultServiceKind==='search'?'内置网页搜索 · 可编辑、停用或删除':'默认地图服务 · 可编辑、停用或删除'));
      if(server.discoveryError)info.append(element('div','mcp-server-scope',String(server.discoveryError)));
      const scope=Array.isArray(server.projectIds)?'指定项目：'+server.projectIds.map(id=>agent.projects.find(p=>p.id===id)?.name || id).join('、'):'所有项目';
      info.append(element('div','mcp-server-scope',scope+(server.environmentKeys?.length?' · 环境变量 '+server.environmentKeys.length+' 项':'')));
      if(server.plugin?.cisManaged)info.append(element('div','mcp-server-scope','CIS 公共 MCP · 由管理员维护；认证信息仅在请求时使用'+(server.plugin.catalogAvailable===false?' · 服务已停用或删除':server.plugin.discoveryFailed?' · 发现失败，请重试连接或联系管理员':'')));
      if(server.plugin?.manifest){const p=server.plugin.manifest;info.append(element('div','mcp-server-scope','插件 '+p.id+' · '+p.version+' · 来源声明（未验证）：'+p.source),element('div','mcp-server-scope','原始清单 SHA-256：'+server.plugin.sha256+'；以当前连接配置为准'));}
      const actions=element('div','llm-server-actions');
      const operations=[...(server.plugin?.cisManaged?[]:[['编辑',()=>{if(current())openMcp(server);}]]),[server.plugin?.manifest?'启用并发现':'连接并发现',async()=>{
        if(!await uiConfirm((server.transport==='stdio'?'将以当前用户权限运行 MCP Server：':'将连接 MCP 服务并发送配置的请求头：')+server.command+'。请确认你信任该服务。','连接 MCP Server') || !current())return;
        try{$('#mcp-status').textContent='正在连接…';const result=await invoke('agent_mcp_refresh',{id:server.id});if(!current())return;renderMcp(result);const native=result.find(s=>s.id===server.id)?.tools?.some(t=>t.kind);$('#mcp-status').textContent=native?'已发现服务能力；资料与提示模板需要勾选后保存，才可用于对话。':'已发现工具，可在选择能力中调整。';}catch(error){if(current())$('#mcp-status').textContent=String(error);}
      }],...(server.enabled?[['停用',async()=>{try{const result=await invoke('agent_mcp_save',{...server,enabled:false});if(current())renderMcp(result.servers);}catch(error){if(current())$('#mcp-status').textContent=String(error);}}]]:[]),[server.plugin?.cisManaged?'隐藏':server.plugin?.manifest?'卸载':'删除',async()=>{
        if(!await uiConfirm((server.plugin?.cisManaged?'隐藏公共 MCP 服务“':'删除 MCP 服务配置“')+server.name+'”？项目文件和历史记录保留。',server.plugin?.cisManaged?'隐藏公共 MCP':'删除 MCP Server') || !current())return;
        try{const result=await invoke('agent_mcp_delete',{id:server.id});if(current())renderMcp(result);}catch(error){if(current())$('#mcp-status').textContent=String(error);}
      }]];
      for(const [label,handler] of operations){const b=element('button','btn',label);b.type='button';b.onclick=handler;actions.append(b);}row.append(info,actions);const group=element('div','mcp-server-group');group.dataset.serverId=server.id;group.append(row);
      if(tools.length){
        const chooser=element('details','mcp-tools');chooser.append(element('summary','','选择能力（已启用 '+chosen.length+' / '+tools.length+'）'));const grid=element('div','mcp-tools-list');
        for(const [heading,subset] of [['工具',ordinary],['资料与提示模板',native]]){
          if(!subset.length)continue;const section=element('section','mcp-capability-section');section.append(element('h4','',heading));
          if(heading==='资料与提示模板')section.append(element('p','hint','默认关闭。勾选后可在对话中请求读取；“用于对话”只加入草稿。模板内容按外部资料处理。'));
          const options=element('div','mcp-capability-options');
          for(const tool of subset){
            const index=tools.indexOf(tool),option=element('div','mcp-capability-option'),label=element('label','mcp-tool-option'),check=element('input');check.type='checkbox';check.checked=checked(tool,index);check.value=tool.name;
            const caption=element('span','mcp-capability-caption');caption.append(element('span','',tool.title || tool.name));if(tool.description)caption.append(element('small','',tool.description));label.append(check,caption);option.append(label);
            if(tool.kind){const use=element('button','mcp-capability-use','用于对话');use.type='button';const project=agent.detail.session?.projectId || agent.project,allowed=server.projectIds==null || (Array.isArray(server.projectIds) && server.projectIds.includes(project));use.disabled=!server.enabled || !checked(tool,index) || !allowed || !!(agent.detail.session?.archivedAt || agent.detail.session?.deletedAt || agent.detail.historyPreview);if(!allowed)use.title='当前项目未启用此 MCP 服务';use.onclick=()=>{if(current())useMcpCapability(server,tool);};option.append(use);}options.append(option);
          }
          section.append(options);grid.append(section);
        }
        const save=element('button','btn','保存能力选择');save.type='button';save.onclick=async()=>{save.disabled=true;try{const result=await invoke('agent_mcp_tools',{id:server.id,tools:[...grid.querySelectorAll('input:checked')].map(input=>input.value)});if(!current())return;renderMcp(result);$('#mcp-status').textContent='能力选择已保存；可在对话中使用已选能力。';}catch(error){if(current()){$('#mcp-status').textContent=String(error);save.disabled=false;}}};chooser.append(grid,save);group.append(chooser);
      }
      list.append(group);
    }
    if(!servers.length)list.append(element('p','llm-empty','尚未配置 MCP 服务。'));
  }
  let mcpLoadSequence=0;
  async function loadMcp(){const sequence=++mcpLoadSequence;try{const servers=await invoke('agent_mcp_list');if(sequence===mcpLoadSequence)renderMcp(servers);}catch(error){if(sequence===mcpLoadSequence)$('#mcp-status').textContent=String(error);}}
  $('#mcp-disconnect').onclick=async()=>{const epoch=agent.identityEpoch || 0;if(!await uiConfirm('断开所有 MCP 连接？正在调用的 MCP 工具将停止，已发生的外部操作需要核实。','断开 MCP 连接') || epoch!==(agent.identityEpoch || 0))return;try{const result=await invoke('agent_mcp_disconnect');if(epoch!==(agent.identityEpoch || 0))return;renderMcp(result);$('#mcp-status').textContent='连接已断开；下次调用会重新建立会话';}catch(error){if(epoch===(agent.identityEpoch || 0))$('#mcp-status').textContent=String(error);}};
  $('#cis-mcp-refresh').onclick=async()=>{const epoch=agent.identityEpoch;const button=$('#cis-mcp-refresh');button.disabled=true;$('#mcp-status').textContent='正在同步公共 MCP…';try{const rows=await invoke('agent_cis_mcps_refresh');if(epoch!==agent.identityEpoch)return;renderMcp(rows);$('#mcp-status').textContent='公共 MCP 已同步';}catch(error){if(epoch===agent.identityEpoch)$('#mcp-status').textContent=String(error);}finally{button.disabled=false;}};
  $('#mcp-transport').onchange=updateMcpTransport;$('#mcp-add').onclick=()=>openMcp();$('#mcp-close').onclick=closeMcp;$('#mcp-cancel').onclick=closeMcp;
  $('#mcp-form').onsubmit=async event=>{event.preventDefault();const epoch=mcpEditEpoch;if(epoch!==(agent.identityEpoch || 0))return;try{const extra=mcpSettings?.args($('#mcp-transport').value) || {};const result=await invoke('agent_mcp_save',{id:editingMcp?.id || '',name:$('#mcp-name').value,transport:$('#mcp-transport').value,command:$('#mcp-command').value,args:$('#mcp-args').value.split('\n').filter(x=>x.trim()),enabled:editingMcp?.enabled || false,...extra});if(epoch!==(agent.identityEpoch || 0))return;renderMcp(result.servers);closeMcp();$('#mcp-status').textContent='已保存；连接并发现服务能力后可供对话使用';}catch(error){if(epoch===(agent.identityEpoch || 0))$('#mcp-form-status').textContent=String(error);}};
  window.addEventListener('keeper-login-state',()=>loadMcp());loadMcp();
  invoke('agent_model_config').then(renderModel).catch(error=>{$('#llm-list-status').textContent=String(error);});
  function renderTools(){
    const list=$('#agent-tools');list.replaceChildren();
    for(const tool of agent.tools){
      const button=element('button','agent-tool-option');button.type='button';button.append(element('span','',tool.title+(tool.approval?' · 执行前确认':'')),element('small','',tool.description));
      button.onclick=()=>chooseTool(tool);list.append(button);
    }
    const suggestions=$('#agent-suggestions');suggestions.replaceChildren();
    for(const name of ['list_hosts','proxy_status','root_certificate_status']){
      const tool=agent.tools.find(t=>t.name===name);if(!tool)continue;
      const button=element('button','agent-suggestion',tool.title);button.type='button';button.append(element('small','',tool.description));button.onclick=()=>chooseTool(tool);suggestions.append(button);
    }
  }
  // Keep the submitted message visible while draft persistence and HTTP requests run.
  function renderOutgoing(container){
    container.querySelector('.agent-outgoing')?.remove();
    const pending=agent.outgoing;
    if(!pending || pending.identity!==(agent.identityEpoch || 0) || pending.session!==agent.selected || pending.project!==agent.project)return;
    const canonical=agent.detail.messages.some(message=>message.role==='user' && !pending.existing.has(message.id) && message.content===pending.content && JSON.stringify((message.attachments || []).map(a=>a.id).sort())===JSON.stringify([...pending.attachmentIds].sort()));
    if(canonical)return;
    const message=element('article','agent-message user agent-outgoing');
    const body=element('div','agent-message-body');body.textContent=pending.content;message.append(body);
    if(pending.attachmentIds.length)message.append(element('small','',`${pending.attachmentIds.length} 个附件`));
    message.append(element('div','agent-message-footer','正在发送…'));message.setAttribute('aria-label','正在发送的消息');
    container.append(message);$('#agent-welcome').hidden=true;
  }
  function renderPending(container){
    renderOutgoing(container);
    const readonly=!!(agent.detail.session?.archivedAt || agent.detail.session?.deletedAt || agent.detail.historyPreview);
    for(const button of container.querySelectorAll('.agent-regenerate')){button.hidden=!!agent.detail.modelPending || !!agent.regenerating || !!agent.sending;button.disabled=readonly || button.hidden || button.dataset.available!=='true';}
    for(const button of container.querySelectorAll('.agent-prepare-continuation')){button.hidden=readonly || !!agent.detail.modelPending || !!agent.sending;button.disabled=button.hidden;}
    $('#agent-send').disabled=readonly || agent.sending || !!agent.detail.modelPending;
    $('#agent-send').hidden=!!agent.detail.modelPending;$('#agent-stop').hidden=!agent.detail.modelPending;
    $('#agent-stop').disabled=!!agent.stopping || !!agent.detail.stopRequested;
    $('#agent-stop').title=agent.detail.stopRequested?'正在停止…':'停止生成';
    $('#agent-model-picker').disabled=$('#agent-model-picker').dataset.available==='0' || !!agent.detail.modelPending;
    $('#agent-security-picker').disabled=!!agent.detail.modelPending || !!agent.changingSecurity;
    if(agent.detail.modelPending){closeModelMenu();$('#agent-security-menu').hidden=true;$('#agent-security-picker').setAttribute('aria-expanded','false');}
    for(const node of container.querySelectorAll('.agent-message'))node.classList.toggle('streaming',agent.detail.modelPending && node.dataset.messageId===agent.detail.streamingMessageId);
    for(const actions of container.querySelectorAll('[data-review-run]'))for(const button of actions.querySelectorAll('button'))button.disabled=readonly || !!agent.reviewing?.has(actions.dataset.reviewRun) || !!agent.stopping || !!agent.detail.stopRequested;
    for(const button of container.querySelectorAll('.agent-edit-message'))button.disabled=readonly || !!agent.detail.modelPending || !!agent.savingEdit;
    for(const button of container.querySelectorAll('.agent-version-button'))button.disabled=button.dataset.boundary==='true' || !!agent.detail.modelPending;
    let status=container.querySelector('.agent-stream-status');
    if(agent.detail.modelPending){if(!status){status=element('div','agent-message-label agent-stream-status');status.setAttribute('role','status');container.append(status);}const task=agent.detail.tasks?.find(t=>t.responseId===agent.detail.streamingMessageId);status.textContent=agent.detail.stopRequested?'正在停止生成…':agent.detail.messages.find(m=>m.id===agent.detail.streamingMessageId)?.modelMetadata?.context?.status==='compressing'?'正在整理上下文…':task?.status==='approval'?`等待你确认操作 · 第 ${task.step} 轮`:task?.status==='tool'?`正在执行工具 · 第 ${task.step} 轮`:`模型正在生成…${task?.step?' · 第 '+task.step+' 轮':''}`;}
    else status?.remove();
    renderApprovalDock();
    agent.history?.updateDetail();agent.guidance?.update();agent.profiles?.update();agent.attachments?.render();agent.speech?.update();agent.runExperience?.tick();
  }
  async function saveEditedMessage(entry){
    if(agent.savingEdit || agent.detail.modelPending || !agent.editing)return;
    const content=agent.editing.content.trim();if(!content && !entry.attachments?.length){notice('消息内容不能为空。');return;}if(content===entry.content){agent.editing=null;renderConversation();return;}
    const session=agent.selected,anchor=replyAnchor(entry.replyGroup?.rootId || entry.id);agent.savingEdit=true;
    for(const button of $('#agent-messages').querySelectorAll('.agent-message-edit button'))button.disabled=true;
    try{await invoke('agent_edit_message',{sessionId:session,messageId:entry.id,content});agent.editing=null;await bootstrap();if(agent.selected===session){await select(session);restoreReplyAnchor(anchor);}notice();}
    catch(error){notice(String(error));}finally{agent.savingEdit=false;for(const button of $('#agent-messages').querySelectorAll('.agent-message-edit button'))button.disabled=false;}
  }
  function visibleMessages(){
    const groups=agent.detail.replyGroups || [],messages=agent.detail.messages;
    const alternatives=new Set(groups.flatMap(g=>(g.allVersionIds || g.versionIds).slice(1)));
    const errorOwners=new Map();let previousAssistant=null;
    for(const message of messages){
      if(message.role==='user')previousAssistant=null;
      if(message.role==='assistant')previousAssistant=message.id;
      if(message.role==='error')errorOwners.set(message.id,message.modelMetadata?.responseId || previousAssistant);
    }
    return messages.filter(m=>{
      if(alternatives.has(m.id))return false;
      if(m.role!=='error')return true;
      const owner=errorOwners.get(m.id),group=groups.find(g=>(g.allVersionIds || g.versionIds).includes(owner));
      return !group || group.selectedId===owner;
    }).map(m=>{
      const group=groups.find(g=>g.rootId===m.id);if(!group)return m;
      const chosen=messages.find(v=>v.id===group.selectedId);if(!chosen)return null;
      return {...chosen,displayCreatedAt:chosen.createdAt,createdAt:m.createdAt,replyGroup:group};
    }).filter(Boolean);
  }
  function replyAnchor(rootId){
    const timeline=$('#agent-timeline'),node=[...$('#agent-messages').querySelectorAll('[data-root-message-id]')].find(n=>n.dataset.rootMessageId===rootId);
    return {timeline,top:node?.getBoundingClientRect().top,scroll:timeline.scrollTop,rootId};
  }
  function restoreReplyAnchor(anchor){
    const node=[...$('#agent-messages').querySelectorAll('[data-root-message-id]')].find(n=>n.dataset.rootMessageId===anchor.rootId);
    anchor.timeline.scrollTop=anchor.scroll;
    if(node && anchor.top!==undefined)anchor.timeline.scrollTop+=node.getBoundingClientRect().top-anchor.top;
  }
  async function chooseReplyVersion(group,index){
    if(agent.detail.modelPending || agent.switchingVersion)return;
    const session=agent.selected,anchor=replyAnchor(group.rootId);
    if(agent.detail.session?.archivedAt || agent.detail.session?.deletedAt || agent.detail.historyPreview){if(agent.history)agent.history.selectReadingVersion(group.versionIds[index]);else group.selectedId=group.versionIds[index];renderConversation();restoreReplyAnchor(anchor);return;}
    agent.switchingVersion=true;
    try{await invoke('agent_reply_version',{sessionId:session,rootId:group.rootId,messageId:group.versionIds[index]});if(agent.selected===session){await select(session);restoreReplyAnchor(anchor);}}
    catch(error){notice(String(error));}finally{agent.switchingVersion=false;}
  }
  function renderPlanProgress(message,entry,runs){
    if(['hidden','pending'].includes(entry.modelMetadata?.planPolicy?.mode))return;
    const plan=responsePlan(entry,runs);if(!plan)return;
    if(!Array.isArray(plan.plan)||!plan.plan.length)return;
    const labels={pending:'待执行',in_progress:'进行中',completed:'已完成',blocked:'受阻',skipped:'已跳过'};
    const bar=element('div','agent-plan-progress');bar.setAttribute('role','group');bar.setAttribute('aria-label','本轮任务计划');
    const active=agent.detail.modelPending&&agent.detail.streamingMessageId===entry.id;
    plan.plan.slice(0,12).forEach((step,index)=>{
      if(!step||typeof step.step!=='string')return;
      const status=Object.hasOwn(labels,step.status)?step.status:'pending';
      const item=element('div','agent-plan-segment plan-'+status+(active&&status==='in_progress'?' is-running':''));
      const button=element('button','agent-plan-marker');button.type='button';button.setAttribute('aria-label',`步骤 ${index+1}：${step.step}，${labels[status]}（${step.completionSource==='reply'?'总结已生成':'模型报告'}）`);button.setAttribute('aria-expanded','false');
      const tip=element('div','agent-plan-tooltip');tip.id=`plan-step-${entry.id}-${index}`;tip.setAttribute('role','tooltip');button.setAttribute('aria-describedby',tip.id);
      tip.append(element('strong','',`${index+1}. ${step.step}`),element('span','',labels[status]+(step.completionSource==='reply'?' · 总结已生成，Keeper 同步完成':' · 模型报告')));
      if(step.reason)tip.append(element('span','',String(step.reason)));
      if(plan.explanation)tip.append(element('span','agent-plan-note',String(plan.explanation)));
      const evidence=Array.isArray(plan.acceptance)?plan.acceptance.filter(a=>a&&a.evidence):[];
      if(evidence.length){tip.append(element('span','','本轮验收证据（模型报告，非此步骤专属）：'));for(const check of evidence.slice(0,3))tip.append(element('span','agent-plan-note',String(check.requirement||'验收项')+'：'+String(check.evidence)));}
      tip.append(element('small','',step.completionSource==='reply'?'仅表示最终总结已生成；不代表实现或验收已独立验证，实际结果请查看工具记录。':'步骤状态由模型更新，不代表此步骤已独立验证；实际结果请查看工具记录与验收详情。'));
      const close=()=>{item.classList.remove('is-open');button.setAttribute('aria-expanded','false');};
      button.onclick=()=>{const opening=!item.classList.contains('is-open');bar.querySelectorAll('.is-open').forEach(n=>{n.classList.remove('is-open');n.querySelector('button').setAttribute('aria-expanded','false');});if(opening){item.classList.add('is-open');button.setAttribute('aria-expanded','true');}};
      button.onblur=close;button.onkeydown=e=>{if(e.key==='Escape'){close();button.blur();}};
      item.append(button,tip);bar.append(item);
    });
    if(bar.childElementCount)message.append(bar);
  }

  function responsePlan(entry,runs){
    const saved=entry.modelMetadata?.executionEvidence?.latestPlan;
    if(entry.modelMetadata?.generationStatus==='complete' && saved?.plan?.some(step=>step.completionSource==='reply'))return saved;
    const record=[...runs].reverse().find(run=>run.tool==='update_plan'&&run.status==='succeeded');
    if(record){try{return JSON.parse(record.output);}catch{return null;}}
    return saved || null;
  }

  const outputFileVerifyCache=new Map();
  let sessionOutputByMessage=new Map(),sessionOutputScope='';
  function syncFilePanelSessionFiles(){
    const dedup=new Map();
    for(const items of sessionOutputByMessage.values()){
      for(const item of items){
        const key=(item.rootId||'main')+':'+item.path;
        dedup.set(key,item);
      }
    }
    agent.filePanel?.setSessionFiles?.(Array.from(dedup.values()).reverse());
  }
  function openProjectFileInSplit(filePath,rootId='main'){
    const projectId=agent.detail.session?.projectId || agent.project;
    const project=agent.projects.find(p=>p.id===projectId);
    if(!project || !agent.filePanel)return;
    agent.filePanel.openFile(project,filePath,rootId || 'main').catch(error=>notice(String(error)));
  }
  function createOutputFileLink(item){
    const badge=window.keeperFileOutputs.fileBadge(item.path);
    const link=element('a','agent-output-file-link');
    link.href='#file='+encodeURIComponent((item.rootId||'main')+':'+item.path);
    link.dataset.filePath=item.path;
    link.dataset.rootId=item.rootId||'main';
    const displayPath=(item.workspaceDirectory?item.workspaceDirectory+'/':'')+item.path;
    link.title='在右侧窗口中打开 '+displayPath;
    link.setAttribute('aria-label','打开输出文件 '+displayPath);
    link.append(
      element('span','agent-output-file-badge is-'+badge.kind,badge.label),
      element('span','agent-output-file-name',displayPath),
      element('span','agent-output-file-action','打开')
    );
    link.onclick=event=>{event.preventDefault();openProjectFileInSplit(item.path,item.rootId);};
    return link;
  }
  function renderOutputFiles(message,entry,runs){
    if(!window.keeperFileOutputs)return;
    if(agent.detail.modelPending && agent.detail.streamingMessageId===entry.id)return;
    const projectId=agent.detail.session?.projectId || agent.project;
    if(!projectId)return;
    const applied=window.keeperFileOutputs.collectAppliedOutputFiles(runs);
    const task=agent.detail.tasks?.find(t=>t.responseId===entry.id);
    const windowRange=window.keeperFileOutputs.turnTimeWindow(entry,runs,task);
    const candidates=windowRange
      ? window.keeperFileOutputs.extractMentionedCandidatePaths(entry,runs)
        .filter(path=>!applied.some(item=>item.rootId==='main' && item.path===path))
      : [];
    const section=element('section','agent-output-files');
    section.setAttribute('aria-label','输出文件');
    const heading=element('span','agent-output-files-label','输出文件');
    const list=element('div','agent-output-files-list');
    section.append(heading,list);
    const seen=new Set();
    const collected=[];
    const appendItems=items=>{
      let added=false;
      for(const item of items){
        const key=(item.rootId||'main')+':'+item.path;
        if(seen.has(key))continue;
        seen.add(key);
        collected.push(item);
        list.append(createOutputFileLink(item));
        added=true;
      }
      if(added){
        sessionOutputByMessage.set(entry.id,[...collected]);
        syncFilePanelSessionFiles();
      }
      if(list.childElementCount && !section.isConnected){
        const anchor=message.querySelector(':scope > .agent-reply-actions');
        if(anchor)message.insertBefore(section,anchor);else message.append(section);
      }
    };
    appendItems(applied);
    if(!candidates.length)return;
    const epoch=agent.identityEpoch || 0,sessionId=agent.selected;
    const cacheKey=JSON.stringify([epoch,projectId,entry.id,windowRange.start,windowRange.end,candidates]);
    let pending=outputFileVerifyCache.get(cacheKey);
    if(Array.isArray(pending)){appendItems(pending);return;}
    if(!pending){
      pending=Promise.all(candidates.map(path=>
        invoke('agent_project_browse',{projectId,rootId:'main',path,action:'stat'})
          .then(stat=>[path,stat])
          .catch(()=>[path,null])
      )).then(results=>{
        const verified=results
          .filter(([,stat])=>window.keeperFileOutputs.isModifiedInTurn(stat,windowRange))
          .map(([path])=>({path,rootId:'main',workspaceDirectory:'',created:false,verified:true}));
        outputFileVerifyCache.set(cacheKey,verified);
        return verified;
      });
      outputFileVerifyCache.set(cacheKey,pending);
    }
    pending.then(verified=>{
      if(epoch!==(agent.identityEpoch || 0) || sessionId!==agent.selected || !message.isConnected)return;
      appendItems(verified);
    });
  }

  function renderCisExportDownloads(message,entry){
    const session=agent.selected;
    if(!/^[a-zA-Z0-9_-]{1,80}$/.test(session || ''))return;
    const links=element('div','llm-server-actions agent-export-downloads'),seen=new Set();
    for(const run of agent.detail.runs.filter(r=>r.responseId===entry.id && r.status==='succeeded' && r.tool.startsWith('mcp_'))){
      try{
        const result=JSON.parse(run.output),file=JSON.parse(result.output);
        if(file.downloadVerified!==true || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(file.id || '') || !/^[0-9a-f]{64}$/.test(file.sha256 || '') || !Number.isSafeInteger(file.bytes) || file.bytes<1 || file.bytes>4*1024*1024 || seen.has(file.id))continue;
        const href=`/api/cis/public-data/exports/${session}/${file.id}?sha256=${file.sha256}&bytes=${file.bytes}`;
        if(file.downloadPath!==href)continue;
        const link=element('a','btn','下载 CSV');link.href=href;link.download=`public-data-${file.id}.csv`;link.title=`${link.download} · ${file.bytes} 字节 · 已校验 SHA256：${file.sha256}`;link.setAttribute('aria-label','下载已校验的 CSV：'+link.download);links.append(link);seen.add(file.id);
      }catch{}
    }
    if(links.childElementCount)message.append(links);
  }

  function collapseExecutionProcess(message,entry){
    if(agent.detail.modelPending && agent.detail.streamingMessageId===entry.id)return;
    const flow=message.querySelector('.agent-response-flow'),legacy=message.querySelector(':scope > .agent-tool-steps');
    const parent=flow || legacy;if(!parent)return;
    const final=flow?(flow.querySelector(':scope > .agent-final') || [...flow.querySelectorAll(':scope > .agent-message-body')].at(-1)):null;
    const nodes=[...parent.children].filter(node=>node!==final);if(!nodes.length)return;
    const count=agent.detail.runs.filter(run=>run.responseId===entry.id&&!isSkillPreparation(run)).length;
    const history=element('details','agent-execution-history'),caption=element('summary','',count?'执行过程 · '+count+' 次工具调用':'执行过程');history.append(caption);
    for(const node of nodes)history.append(node);parent.prepend(history);
    history.open=!!agent.executionHistoryOpen?.has(entry.id);
    history.ontoggle=()=>{if(!history.isConnected)return;agent.executionHistoryOpen ||= new Set();if(history.open)agent.executionHistoryOpen.add(entry.id);else agent.executionHistoryOpen.delete(entry.id);};
  }

  function updateReplyElapsed(now=Date.now()){
    for(const node of document.querySelectorAll('.agent-reply-elapsed')){
      const start=Number(node.dataset.start),end=node.dataset.running==='true'?now:Number(node.dataset.end);
      if(!Number.isFinite(start)||start<=0||!Number.isFinite(end)){node.hidden=true;continue;}
      const seconds=Math.max(0,Math.floor((end-start)/1000)),hours=Math.floor(seconds/3600),minutes=Math.floor(seconds%3600/60),rest=seconds%60;
      const duration=hours?`${hours}小时${minutes}分${rest}秒`:minutes?`${minutes}分${rest}秒`:`${rest}秒`;
      node.textContent=' · '+(node.dataset.running==='true'?'已用时 ':'总耗时 ')+duration;
      node.hidden=false;
    }
  }
  function projectSvgImageLoader(){
    const projectId=agent.detail.session?.projectId,sessionId=agent.detail.session?.id,epoch=agent.identityEpoch;
    if(!projectId)return null;
    return async path=>{
      const data=await invoke('agent_project_browse',{projectId,path,action:'image'});
      if(epoch!==agent.identityEpoch || projectId!==agent.detail.session?.projectId || sessionId!==agent.detail.session?.id)throw new Error('会话已切换');
      return data;
    };
  }
  function renderConversation(){
  function presentationSegments(entry){
    const p=entry.modelMetadata?.presentation,content=entry.content||'';
    if(p?.version!==1 || !Array.isArray(p.segments) || !p.segments.length || p.segments.length>32)return null;
    if(p.segments[0].start!==0)return null;
    let previous=-1,step=0;
    for(const segment of p.segments){if(!Number.isSafeInteger(segment.start)||segment.start<0||segment.start<previous||segment.start>content.length||!Number.isSafeInteger(segment.step)||segment.step<=step||!['commentary','final'].includes(segment.kind))return null;previous=segment.start;step=segment.step;}
    return p.segments;
  }
  function refreshMessageBodies(message,entry){
    for(const body of message.querySelectorAll('.agent-message-body')){
      const start=body.dataset.segmentStart,end=body.dataset.segmentEnd;
      const text=start===undefined?entry.content:(entry.content||'').slice(Number(start),end===undefined?undefined:Number(end));
      window.keeperMarkdown.render(body,text,entry.role==='assistant',projectSvgImageLoader());
    }
  }

    if(agent.loadingSession || agent.sessionLoadError){
      const container=$('#agent-messages');container.replaceChildren();delete container.dataset.signature;
      const status=element('div','agent-session-load',agent.sessionLoadError?'会话加载失败：'+agent.sessionLoadError:'正在加载会话…');status.setAttribute('role','status');
      if(agent.sessionLoadError){const retry=element('button','btn','重试');retry.type='button';retry.onclick=()=>select(agent.selected);status.append(retry);}
      container.append(status);$('#agent-welcome').hidden=true;$('#agent-send').disabled=true;$('#agent-input').disabled=true;
      $('#agent-stop').hidden=true;$('#agent-send').hidden=false;
      for(const id of ['agent-model-picker','agent-security-picker','agent-options-open','agent-profile-picker']){const control=$('#'+id);if(control)control.disabled=true;}
      window.keeperThreadNav?.update({messages:[],detail:agent.detail});return;
    }
    $('#agent-input').disabled=false;$('#agent-options-open').disabled=!agent.selected || !!agent.detail.modelPending;
    if($('#agent-max-rounds'))$('#agent-max-rounds').disabled=!agent.selected||agent.detail.modelPending;
    if($('#agent-context-budget'))$('#agent-context-budget').disabled=!agent.selected||agent.detail.modelPending;
    const container=$('#agent-messages'),timeline=$('#agent-timeline');
    window.keeperThreadNav?.begin({account:agent.ownerKey || 'guest',session:agent.selected});
    const follow=timeline.scrollHeight-timeline.scrollTop-timeline.clientHeight<90;
    const draft=container.querySelector('.agent-run-form');
    const toolOpen=new Map([...container.querySelectorAll('.agent-compact-run')].map(node=>[node.dataset.runId,node.open]));
    const signature=JSON.stringify([agent.identityEpoch,agent.ownerKey,agent.selected,agent.detail.modelPending,agent.detail.streamingMessageId,agent.detail.messages.map(m=>[m.id,m.role,m.modelMetadata?{...m.modelMetadata,presentation:m.modelMetadata.presentation?{...m.modelMetadata.presentation,sequence:0}:undefined}:null,m.attachments]),agent.detail.replyGroups,agent.detail.runs,agent.detail.tasks,agent.editing?.session===agent.selected?agent.editing.id:null]);
    if(!draft && container.dataset.signature===signature){
      for(const entry of agent.detail.messages){const message=container.querySelector('[data-message-id="'+entry.id+'"]');if(message)refreshMessageBodies(message,entry);}
      renderPending(container);if(follow)timeline.scrollTop=timeline.scrollHeight;window.keeperThreadNav?.update({messages:visibleMessages(),detail:agent.detail});return;
    }
    const bodyScope=JSON.stringify([agent.identityEpoch,agent.ownerKey,agent.selected,agent.detail.session?.projectId]);
    const previousBodies=new Map();
    if(container.dataset.bodyScope===bodyScope)for(const message of container.querySelectorAll('[data-message-id]')){
      previousBodies.set(message.dataset.messageId,new Map(Array.from(message.querySelectorAll('.agent-message-body')).map(body=>[body.dataset.segmentStart ?? 'whole',body])));
    }
    container.dataset.bodyScope=bodyScope;
    function messageBody(entry,start,kind){
      const body=previousBodies.get(entry.id)?.get(start===undefined?'whole':String(start)) || element('div');
      body.className='agent-message-body'+(kind?' agent-'+kind:'')+(body._markdown?' agent-markdown':'');delete body.dataset.segmentStart;delete body.dataset.segmentEnd;body.removeAttribute('aria-label');
      return body;
    }
    container.dataset.signature=signature;container.replaceChildren();
    const nextOutputScope=JSON.stringify([agent.identityEpoch||0,agent.ownerKey||'guest',agent.selected||'',agent.detail.session?.projectId||'']);
    sessionOutputScope=nextOutputScope;sessionOutputByMessage=new Map();syncFilePanelSessionFiles();
    $('#agent-welcome').hidden=agent.detail.messages.length>0 || agent.detail.runs.length>0;
    const entries=[...visibleMessages().map(m=>({...m,kind:'message'})),...agent.detail.runs.filter(run=>!run.responseId).map(run=>({...run,kind:'run'}))].sort((a,b)=>a.createdAt-b.createdAt);
    let replyNumber=0;
    for(const entry of entries){
      if(entry.kind==='message'){
        const message=element('article','agent-message '+entry.role);message.dataset.messageId=entry.id;message.dataset.rootMessageId=entry.replyGroup?.rootId || entry.id;
        if(entry.role!=='user'){
          if(entry.role==='assistant'){const number=element('span','agent-reply-number',String(++replyNumber));number.setAttribute('aria-label','回复 '+replyNumber);message.append(number);}
          const metadata=entry.modelMetadata || {};
          const label=entry.role==='error'?'模型调用失败':metadata.source==='local'?'本地工具':(metadata.agentProfile?.name?metadata.agentProfile.name+' · ':'')+(metadata.model || '模型未记录');
          const heading=element('span','agent-message-label agent-reply-model',label);
          if(entry.role==='assistant' && metadata.agentProfile?.icon && window.createKeeperProfileIcon)heading.prepend(window.createKeeperProfileIcon(metadata.agentProfile.icon,'profile-avatar-reply'));
          const timingTask=agent.detail.tasks?.find(task=>task.responseId===entry.id);
          if(entry.role==='assistant' && timingTask){
            const start=Number(timingTask.createdAt || entry.displayCreatedAt || entry.createdAt),terminal=['complete','failed','stopped','interrupted'].includes(timingTask.status);
            if(Number.isFinite(start)&&start>0&&(!terminal||Number(timingTask.updatedAt)>0)){
              const elapsed=element('span','agent-reply-elapsed');elapsed.dataset.start=String(start);elapsed.dataset.end=String(timingTask.updatedAt);elapsed.dataset.running=String(!terminal);
              elapsed.title='本次任务从开始到结束的总耗时，包含模型生成、工具执行和等待确认。';heading.append(elapsed);
            }
          }
          if(metadata.requestedModel && metadata.requestedModel!==metadata.model)heading.title='请求模型：'+metadata.requestedModel+'；服务端返回模型：'+metadata.model;
          const replyHeader=element('div','agent-reply-header'),identity=element('span','agent-reply-identity'),indicators=element('div','agent-reply-indicators');
          if(entry.role==='assistant')identity.append(message.querySelector(':scope > .agent-reply-number'));identity.append(heading);replyHeader.append(identity,indicators);
          if(metadata.context || metadata.usage){
            const c=metadata.context || {},u=metadata.usage || {},labels={compressing:'正在整理上下文…',compacted:'上下文已压缩',fallback:'摘要不可用，已裁剪旧上下文',stopped:'上下文压缩已停止',interrupted:'请求已中断',ready:'上下文就绪'};
            const parts=[labels[c.status] || ''];
            if(Number.isFinite(c.estimatedTokens)&&Number.isFinite(c.limit)&&c.limit>0)parts.push('输入估算 '+c.estimatedTokens.toLocaleString()+' / '+c.limit.toLocaleString()+' token');
            if(u.promptTokens!==undefined)parts.push('累计实际输入 '+u.promptTokens.toLocaleString()+' · 输出 '+u.completionTokens.toLocaleString()+' token（含压缩）');
            const contextPercent=Number.isFinite(c.estimatedTokens)&&c.estimatedTokens>=0&&Number.isFinite(c.limit)&&c.limit>0?Math.round(c.estimatedTokens/c.limit*100):null;
            const percentage=contextPercent===null?'—':contextPercent+'%';
            const info=element('div','agent-context-info',percentage);info.title='上下文窗口占用（估算） · '+parts.filter(Boolean).join(' · ')+'。预算使用保守估算；实际用量来自服务端 usage 累计，包含摘要调用。中断且未返回 usage 的调用可能尚未计入。';info.setAttribute('role','status');indicators.append(info);
            if(contextPercent!==null){
              const bar=element('span','agent-context-bar'+(contextPercent>=95?' is-critical':contextPercent>=85?' is-warning':''));
              bar.setAttribute('role','progressbar');bar.setAttribute('aria-label','上下文窗口占用');bar.setAttribute('aria-valuemin','0');bar.setAttribute('aria-valuemax','100');bar.setAttribute('aria-valuenow',String(Math.min(100,contextPercent)));bar.setAttribute('aria-valuetext',percentage+'（估算）');
              const fill=element('span','agent-context-bar-fill');fill.style.width=Math.min(100,contextPercent)+'%';bar.append(fill);info.prepend(bar);
            }
            const contextIcon=document.createElementNS('http://www.w3.org/2000/svg','svg');contextIcon.setAttribute('class','agent-context-icon');contextIcon.setAttribute('viewBox','0 0 20 20');contextIcon.setAttribute('fill','none');contextIcon.setAttribute('stroke','currentColor');contextIcon.setAttribute('stroke-width','1.4');contextIcon.setAttribute('stroke-linecap','round');contextIcon.setAttribute('stroke-linejoin','round');contextIcon.setAttribute('aria-hidden','true');
            const contextPath=document.createElementNS('http://www.w3.org/2000/svg','path');contextPath.setAttribute('d','M4 3.5h12a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 15V5A1.5 1.5 0 0 1 4 3.5ZM3 7h14M6 10.5h8M6 13.5h5');contextIcon.append(contextPath);info.prepend(contextIcon);
          }
          message.append(replyHeader);
          if(['stopped','interrupted'].includes(metadata.generationStatus))message.append(element('span','agent-generation-status',metadata.generationStatus==='stopped'?'已停止生成':'生成已中断'));
        }
        if(entry.role==='assistant'){
          const runs=agent.detail.runs.filter(run=>run.responseId===entry.id);
          renderTaskChanges(message,runs);
          const effectivePlan=responsePlan(entry,runs);
          const planned=effectivePlan?{output:JSON.stringify(effectivePlan)}:null;
          if(planned){try{const plan=JSON.parse(planned.output);if(Array.isArray(plan.plan)){
            const box=element('section','agent-task-plan');box.setAttribute('aria-label','任务计划');box.append(element('strong','','任务计划'),element('small','','模型报告的进度，以实际执行结果为准'));
            const steps=element('ol');for(const item of plan.plan){const row=element('li','plan-'+item.status);row.append(element('span','',({pending:'待处理',in_progress:'进行中',completed:'已完成',blocked:'受阻',skipped:'已跳过'})[item.status] || '未知状态'),element('span','',item.step));if(item.reason)row.append(element('div','agent-plan-reason',item.reason));steps.append(row);}box.append(steps);if(Array.isArray(plan.acceptance)&&plan.acceptance.length){box.append(element('strong','','需求验收 · 模型报告'));const checks=element('ul');for(const item of plan.acceptance){const row=element('li');row.append(element('span','',(({pending:'待验证',passed:'报告通过',failed:'失败',unverified:'未验证'})[item.status]||'未知')+' · '+item.requirement),element('div','agent-plan-reason',item.check+(item.evidence?' · '+item.evidence:'')));checks.append(row);}box.append(checks);}if(plan.explanation)box.append(element('p','',plan.explanation));message.append(box);
          }}catch{}}
          const task=agent.detail.tasks?.find(t=>t.responseId===entry.id),metadata=entry.modelMetadata || {};
          if(task){
            const labels={model:'模型生成中',tool:'执行工具中',approval:'等待确认',complete:'回复已结束',failed:'执行失败',stopped:'已停止',interrupted:'已中断'};
            if(task.status==='complete'&&metadata.taskOutcome){labels.complete=({tests_passed:'回复结束 · 测试通过',tests_failed:'回复结束 · 测试仍失败',incomplete:'回复结束 · 验收未完成',unverified:'回复结束 · 未验证'})[metadata.taskOutcome.status]||labels.complete;}
            const budget=metadata.taskBudget || task.budget,validBudget=budget && Number.isSafeInteger(budget.maxRounds) && budget.maxRounds>0 && ['maxToolCalls','activeSeconds'].every(key=>Number.isSafeInteger(budget[key]) && budget[key]>=0);
            const rounds=validBudget?`${task.step || 0} / ${budget.maxRounds}`:String(task.step || 0),calls=validBudget?(budget.maxToolCalls>0?`${runs.length} / ${budget.maxToolCalls}`:`${runs.length} / 不限制`):String(runs.length);
            const evidence=metadata.executionEvidence;
            if(evidence?.version===1 && evidence.responseId===entry.id){
              const c={};for(const run of runs)c[run.status]=(c[run.status] || 0)+1;const label=runs.length===0?'执行记录：本轮未调用工具':`执行记录：工具成功 ${c.succeeded || 0} · 失败 ${c.failed || 0} · 拒绝 ${c.rejected || 0} · 停止/中断 ${(c.stopped || 0)+(c.interrupted || 0)} · 待处理 ${(c.pending_approval || 0)+(c.approved || 0)+(c.running || 0)}`;
              const evidenceLine=element('small','agent-execution-evidence',label);evidenceLine.title='来自本次回复的实际工具记录；调用成功不等于用户目标已完成。';message.append(evidenceLine);
            }
            const fileCount=new Set(runs.filter(r=>{try{return r.review?.kind==='file' && JSON.parse(r.output||'{}')?.applied===true;}catch{return false;}}).map(r=>(r.review.rootId||'main')+':'+r.review.path)).size;
            const commandCount=runs.filter(r=>['run_command','run_tests'].includes(r.tool) && !['pending_approval','approved','rejected'].includes(r.status)).length;
            const compact=[labels[task.status] || '任务记录'];if(fileCount)compact.push('修改 '+fileCount+' 个文件');if(commandCount)compact.push('执行 '+commandCount+' 条命令');
            const summary=element('details','agent-task-summary'),caption=element('summary','',compact.join(' · '));
            const metrics=element('div','agent-task-metrics');
            for(const [label,value] of [['轮次',rounds],['工具调用',calls],...(validBudget?[['运行时限',budget.activeSeconds>0?budget.activeSeconds+' 秒':'不限制']]:[])]){const metric=element('div');metric.append(element('small','',label),element('strong','',value));metrics.append(metric);}summary.append(metrics);
            const terminal=['complete','failed','stopped','interrupted'].includes(task.status);
            const reason=metadata.taskReason || (task.status==='interrupted'?'服务中断，执行记录已保留；不会自动重放操作。':terminal?'历史任务未记录具体结束原因。':'任务进行中，可随时停止生成。');
            summary.prepend(caption);if(metadata.taskReasonCode!=='complete')summary.append(element('p','agent-task-reason',reason));
            if(validBudget){
              summary.append(element('p','agent-task-budget','等待确认期间暂停运行计时；轮次和工具调用数按本轮记录统计。'));
              if(!terminal && ((task.step || 0)>=budget.maxRounds-1 || (budget.maxToolCalls>0 && runs.length>=budget.maxToolCalls-4))){const warning=element('p','agent-budget-warning','执行预算即将用尽；可检查已完成内容，必要时停止并拆分剩余任务。');warning.setAttribute('role','status');summary.append(warning);caption.append(element('span','agent-budget-warning',' · 接近上限'));}
            }

            const reasonCode=metadata.taskReasonCode || (task.status==='interrupted'?'interrupted':''),nextSteps={stream_limit:'模型流数据超过大小上限；已保留回复，请检查模型服务响应，不会自动重试。',invalid_tool_call:'模型返回了格式无效的工具批次，本轮未执行；检查模型工具调用兼容性后再尝试。',output_limit:'模型输出达到上限，回复可能不完整；检查已生成内容后缩小任务或明确要求继续。',model_filtered:'模型服务中止了回复；检查请求内容和服务提示，不会自动重试。',complete:'模型回复已结束；操作结果以工具记录为准。',user_stopped:'已保留生成内容；继续前请核实已执行操作。',rejected_repeat:'模型重复提出了已拒绝的操作。若你改变决定，请明确发送新消息。',no_progress:'检查工具结果并调整目标或参数后，再发送新消息。',round_limit:'任务达到轮次上限；检查已完成步骤，将剩余工作拆分后继续。',tool_limit:'任务达到工具调用上限；缩小范围后继续。',time_limit:'任务达到运行时限；检查实际执行状态后再继续。',interrupted:'服务中断后不会自动重放操作；请先核实实际状态。',error:'查看上述错误并核实操作是否部分完成，再决定是否重试。'};
            if(terminal && nextSteps[reasonCode])summary.append(element('p','agent-task-next-step',nextSteps[reasonCode]));
            if(terminal && ['round_limit','tool_limit','time_limit','interrupted','user_stopped'].includes(reasonCode)){
              if(['round_limit','tool_limit','time_limit'].includes(reasonCode))caption.firstChild.textContent=compact.join(' · ').replace(labels[task.status],'阶段暂停');
              const resume=element('button','btn agent-continue-task','继续任务');resume.type='button';const session=agent.selected,epoch=agent.identityEpoch;
              resume.disabled=!!(agent.detail.modelPending||agent.detail.historyPreview||agent.detail.session?.archivedAt||agent.detail.session?.deletedAt);
              resume.onclick=()=>{if(session!==agent.selected||epoch!==agent.identityEpoch||agent.detail.modelPending||agent.sending||agent.detail.historyPreview||agent.detail.session?.archivedAt||agent.detail.session?.deletedAt)return;const input=$('#agent-input');if(input.value.trim()){notice('输入框已有草稿，请先处理草稿。');return;}
                input.value='请继续此前任务。先核实已完成及部分完成的操作，不重放被拒绝或已成功的操作。以原始需求为准，补齐剩余工作并实际运行验收；不能完成的事项明确说明。\n上阶段：'+reason+'\n执行记录：成功 '+countsForContinuation(runs,'succeeded')+'，失败 '+countsForContinuation(runs,'failed')+'，拒绝 '+countsForContinuation(runs,'rejected')+'。请结合上阶段计划和工具记录检查文件与测试状态。';input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();};
              message.append(resume);
            }


            const counts={succeeded:0,failed:0,rejected:0,stopped:0,interrupted:0};for(const run of runs)if(run.status in counts)counts[run.status]++;
            if(!(evidence?.version===1 && evidence.responseId===entry.id))summary.append(element('p','agent-task-results',`工具结果：成功 ${counts.succeeded} · 失败 ${counts.failed} · 拒绝 ${counts.rejected} · 停止/中断 ${counts.stopped+counts.interrupted}`));
            const exceptions=[];if(counts.failed)exceptions.push(counts.failed+' 项失败');if(counts.rejected)exceptions.push(counts.rejected+' 项拒绝');if(counts.stopped+counts.interrupted)exceptions.push((counts.stopped+counts.interrupted)+' 项停止/中断');
            if(exceptions.length)caption.append(element('span','agent-task-exception',' · '+exceptions.join(' · ')));
            for(const child of [...message.querySelectorAll(':scope > .agent-task-changes,:scope > .agent-task-plan,:scope > .agent-execution-evidence')]){
              if(child.classList.contains('agent-task-changes')){const content=element('div','agent-task-change-details');for(const item of [...child.children])if(item.tagName!=='SUMMARY')content.append(item);child.remove();summary.append(content);}else summary.append(child);
            }
            summary.hidden=task.status==='complete' && runs.length===0;
            summary.open=!!agent.taskSummaryOpen?.has(entry.id);summary.ontoggle=()=>{if(!summary.isConnected)return;agent.taskSummaryOpen ||= new Set();if(summary.open)agent.taskSummaryOpen.add(entry.id);else agent.taskSummaryOpen.delete(entry.id);};const panel=element('div','agent-task-summary-panel');
            const panelHeading=element('div','agent-task-summary-heading');panelHeading.append(element('strong','','回复总结'),element('span','',caption.textContent));panel.append(panelHeading);
            for(const child of [...summary.children])if(child!==caption)panel.append(child);summary.append(panel);
            const rememberSummaryToggle=summary.ontoggle;summary.ontoggle=()=>{rememberSummaryToggle();if(summary.open){
              const rect=caption.getBoundingClientRect(),margin=12,width=Math.min(420,window.innerWidth-margin*2),below=window.innerHeight-rect.bottom-margin,above=rect.top-margin,down=below>=Math.min(260,above);
              panel.style.width=width+'px';panel.style.left=Math.max(margin,Math.min(rect.right-width,window.innerWidth-width-margin))+'px';panel.style.maxHeight=Math.max(80,Math.min(520,(down?below:above)-8))+'px';panel.style.top=down?(rect.bottom+8)+'px':'auto';panel.style.bottom=down?'auto':(window.innerHeight-rect.top+8)+'px';
            }};
            const captionLabel=element('span','agent-task-summary-label');while(caption.firstChild)captionLabel.append(caption.firstChild);caption.append(captionLabel);
            const summaryIcon=document.createElementNS('http://www.w3.org/2000/svg','svg');summaryIcon.setAttribute('viewBox','0 0 20 20');summaryIcon.setAttribute('fill','none');summaryIcon.setAttribute('stroke','currentColor');summaryIcon.setAttribute('stroke-width','1.4');summaryIcon.setAttribute('stroke-linecap','round');summaryIcon.setAttribute('stroke-linejoin','round');summaryIcon.setAttribute('aria-hidden','true');
            const summaryPath=document.createElementNS('http://www.w3.org/2000/svg','path');summaryPath.setAttribute('d','M3 3h14v14H3ZM6 13V9M10 13V6M14 13v-3');summaryIcon.append(summaryPath);caption.prepend(summaryIcon);
            caption.setAttribute('aria-label','回复总结：'+captionLabel.textContent);caption.title='回复总结 · '+captionLabel.textContent;
            if(exceptions.length)summary.classList.add('has-exceptions');
            summary.onkeydown=event=>{if(event.key==='Escape'){summary.open=false;caption.focus();event.stopPropagation();}};
            caption.onclick=()=>{for(const other of document.querySelectorAll('.agent-task-summary[open]'))if(other!==summary)other.open=false;};
            message.querySelector('.agent-reply-indicators').append(summary);
          }
          const visibleRuns=runs.filter(run=>!isSkillPreparation(run));
          const preparationRuns=runs.filter(isSkillPreparation);
          if(visibleRuns.length && !presentationSegments(entry)){const steps=element('div','agent-tool-steps');steps.setAttribute('aria-label','工具执行过程');for(const run of visibleRuns)steps.append(runCard(run,toolOpen));message.append(steps);}
          // Keep preparation records available in the existing collapsed task summary.
          if(preparationRuns.length){const summary=message.querySelector('.agent-task-summary');if(summary){const records=element('details','agent-skill-preparation');records.append(element('summary','',`技能准备记录 · ${preparationRuns.length} 次`));for(const run of preparationRuns)records.append(runCard(run,toolOpen));(summary.querySelector('.agent-task-summary-panel')||summary).append(records);}}

        }
        let body;const segments=entry.role==='assistant'?presentationSegments(entry):null;
        if(segments){
          const flow=element('div','agent-response-flow');flow.setAttribute('aria-label','按时间顺序的执行过程');
          const runs=agent.detail.runs.filter(run=>run.responseId===entry.id&&!isSkillPreparation(run));const placed=new Set();
          for(let i=0;i<segments.length;i++){
            const segment=segments[i],end=segments[i+1]?.start;
            // Keep any earlier recorded tools visible when a corrected draft was withdrawn.
            for(const run of runs.filter(r=>Number(r.step)<segment.step&&!placed.has(r.id))){flow.append(runCard(run,toolOpen));placed.add(run.id);}
            body=messageBody(entry,segment.start,segment.kind);body.dataset.segmentStart=String(segment.start);if(end!==undefined)body.dataset.segmentEnd=String(end);body.setAttribute('aria-label',segment.kind==='final'?'最终答复':'执行说明');flow.append(body);
            for(const run of runs.filter(r=>Number(r.step)===segment.step&&!placed.has(r.id))){flow.append(runCard(run,toolOpen));placed.add(run.id);}
          }
          for(const run of runs)if(!placed.has(run.id))flow.append(runCard(run,toolOpen));
          message.append(flow);refreshMessageBodies(message,entry);
        }else{body=messageBody(entry);window.keeperMarkdown.render(body,entry.content,entry.role==='assistant',projectSvgImageLoader());body.hidden=entry.role==='user' && !entry.content?.trim();message.append(body);}
        if(entry.role==='assistant'){
          const task=agent.detail.tasks?.find(t=>t.responseId===entry.id);
          const effectivePlan=responsePlan(entry,agent.detail.runs.filter(r=>r.responseId===entry.id));
          const planned=effectivePlan?{output:JSON.stringify(effectivePlan)}:null;
          if(task && ['complete','failed','stopped','interrupted'].includes(task.status) && planned){
            try{
              const plan=JSON.parse(planned.output).plan;
              const remaining=Array.isArray(plan)?plan.slice(0,12).filter(s=>s && typeof s.step==='string' && ['pending','in_progress','blocked','skipped'].includes(s.status)):[];
              if(remaining.length){
                const box=element('section','agent-task-handoff');box.setAttribute('aria-label','剩余工作');
                box.append(element('strong','','剩余工作'),element('small','','依据模型报告的计划；继续前请核实已执行操作。'));
                const list=element('ul');for(const step of remaining){list.append(element('li','',`${({pending:'待处理',in_progress:'待核实',blocked:'受阻',skipped:'已跳过'})[step.status]} · ${step.step.slice(0,200)}${typeof step.reason==='string' && step.reason?'：'+step.reason.slice(0,300):''}`));}box.append(list);
                const actionable=remaining.filter(s=>s.status!=='skipped');
                if(actionable.length){
                  const prepare=element('button','btn agent-prepare-continuation','准备继续');prepare.type='button';
                  const session=agent.selected,identity=agent.identityEpoch;
                  prepare.onclick=()=>{
                    if(session!==agent.selected || identity!==agent.identityEpoch || agent.detail.modelPending || agent.sending || agent.detail.session?.archivedAt || agent.detail.session?.deletedAt || agent.detail.historyPreview)return;
                    const input=$('#agent-input');if(!input)return;
                    if(input.value.trim()){notice('输入框已有草稿，请先处理草稿后再准备继续。');input.focus();return;}
                    input.value='请继续以下剩余工作。先核实此前操作是否已执行或部分完成，避免重复修改；受阻步骤先检查条件，未解决时说明原因；已跳过或被拒绝的操作不要自动恢复。\n'+actionable.map((s,i)=>`${i+1}. ${s.step.slice(0,200)}${typeof s.reason==='string' && s.reason?'（'+s.reason.slice(0,300)+'）':''}`).join('\n');
                    input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();
                  };box.append(prepare);
                }
                message.append(box);
              }
            }catch{}
          }
        }
        if(entry.role==='assistant'){
          const replyRuns=agent.detail.runs.filter(run=>run.responseId===entry.id);
          collapseExecutionProcess(message,entry);
          renderOutputFiles(message,entry,replyRuns);
          renderCisExportDownloads(message,entry);
          renderPlanProgress(message,entry,replyRuns);
        }
        agent.attachments?.decorate(message,entry);
        if(entry.role==='user' && agent.editing?.session===agent.selected && agent.editing.id===entry.id){
          body.hidden=true;message.classList.add('is-editing');const form=element('form','agent-message-edit'),input=element('textarea');input.value=agent.editing.content;input.setAttribute('aria-label','编辑消息');input.rows=Math.max(3,Math.min(10,input.value.split('\n').length));const resizeEdit=()=>{input.style.height='auto';input.style.height=input.scrollHeight+'px';};input.oninput=()=>{agent.editing.content=input.value;resizeEdit();};Promise.resolve().then(()=>{if(input.isConnected)resizeEdit();});
          const actions=element('div','agent-edit-actions'),cancel=element('button','btn','取消'),save=element('button','btn primary','保存并重新生成');cancel.type='button';save.type='submit';
          cancel.onclick=()=>{agent.editing=null;renderConversation();};form.onsubmit=event=>{event.preventDefault();saveEditedMessage(entry);};actions.append(cancel,save);form.append(input,actions);message.append(form);
        }
        if(entry.role==='assistant' || entry.role==='user'){
          const metadata=entry.modelMetadata || {},available=metadata.source==='llm' && !!metadata.serverId && !!metadata.requestedModel;
          const regenerate=element('button','agent-regenerate','↻ 尝试另一种回答');regenerate.type='button';regenerate.dataset.available=String(available);regenerate.title=available?'使用本条回复原来的模型和上下文尝试另一种回答':'未记录原模型，无法尝试另一种回答';
          regenerate.onclick=()=>regenerateReply(entry.id);
          const footer=element('div','agent-reply-actions');
          if(entry.role==='assistant')footer.append(regenerate);
          else{const timestamp=Number(entry.displayCreatedAt ?? entry.createdAt);if(Number.isFinite(timestamp) && timestamp>0){const time=element('time','agent-message-time',relativeMessageTime(timestamp));time.dataset.time=String(timestamp);time.dateTime=new Date(timestamp).toISOString();time.title=new Date(timestamp).toLocaleString();footer.append(time);}const edit=element('button','agent-edit-message');edit.type='button';edit.title='编辑消息';edit.setAttribute('aria-label','编辑消息');edit.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5 4 4M4 20l4-1L20 7a2.83 2.83 0 0 0-4-4L4 15Z"/></svg>';edit.disabled=!!agent.detail.modelPending;edit.onclick=()=>{agent.editing={session:agent.selected,id:entry.id,content:entry.content};renderConversation();$('#agent-messages .agent-message-edit textarea')?.focus();};footer.append(copyMessageButton(entry.content),edit);}
          if(entry.role==='user' && agent.editing?.session===agent.selected && agent.editing.id===entry.id)footer.hidden=true;
          const group=entry.replyGroup;
          if(group && group.versionIds.length>1){
            const navigation=element('div','agent-reply-versions');navigation.setAttribute('aria-label',entry.role==='user'?'消息版本':'回复版本');
            const index=group.versionIds.indexOf(group.selectedId);
            for(const [direction,label,offset] of [['previous','上一版本',-1],['next','下一版本',1]]){
              const button=element('button','agent-version-button',direction==='previous'?'‹':'›');button.type='button';button.title=label;button.setAttribute('aria-label',label);
              button.dataset.boundary=String(index+offset<0 || index+offset>=group.versionIds.length);button.disabled=button.dataset.boundary==='true' || !!agent.detail.modelPending;
              button.onclick=()=>chooseReplyVersion(group,index+offset);
              if(offset===1)navigation.append(element('span','agent-version-count',`${index+1} / ${group.versionIds.length}`));navigation.append(button);
            }
            footer.append(navigation);
          }
          message.append(footer);
        }
        container.append(message);
      }else container.append(runCard(entry,toolOpen));
    }
    renderPending(container);
    if(draft && draft.dataset.sessionId===(agent.selected || '')){container.append(draft);$('#agent-welcome').hidden=true;}
    if(follow)timeline.scrollTop=timeline.scrollHeight;
    window.keeperThreadNav?.update({messages:visibleMessages(),detail:agent.detail});
    updateReplyElapsed();
  }
  document.addEventListener('click',event=>{for(const summary of document.querySelectorAll('.agent-task-summary[open]'))if(!summary.contains(event.target))summary.open=false;});
  document.addEventListener('scroll',event=>{for(const summary of document.querySelectorAll('.agent-task-summary[open]'))if(!summary.contains(event.target))summary.open=false;},true);
  window.addEventListener('resize',()=>{for(const summary of document.querySelectorAll('.agent-task-summary[open]'))summary.open=false;});
  window.__KEEPER__.event.listen('agent-context-update',event=>{
    const update=event.payload;if(update.sessionId!==agent.selected || !agent.detail)return;
    const entry=agent.detail.messages.find(m=>m.id===update.messageId);if(!entry)return;
    entry.modelMetadata=entry.modelMetadata || {};
    if(update.context)entry.modelMetadata.context=update.context;
    if(update.usage)entry.modelMetadata.usage=update.usage;
    renderConversation();
  });
  window.__KEEPER__.event.listen('agent-model-stream' ,event=>{
    const update=event.payload;if(update.sessionId!==agent.selected || !agent.detail.modelPending)return;
    const entry=agent.detail.messages.find(m=>m.id===update.messageId);
    if(entry && (update.presentation?.version===1?Number(update.presentation.sequence)>Number(entry.modelMetadata?.presentation?.sequence||0):!entry.modelMetadata?.presentation && update.content.length>=entry.content.length)){entry.content=update.content;if(update.presentation){entry.modelMetadata ||= {};entry.modelMetadata.presentation=update.presentation;}renderConversation();}
  });
  window.__KEEPER__.event.listen('agent-model-finished',event=>{agent.completionSound?.notify(event.payload);if(event.payload.sessionId===agent.selected)select(agent.selected,false,true);});
  function updateAgentRun(event){
    const run=event.payload;if(run.sessionId!==agent.selected || agent.detail.sessionId!==agent.selected)return;
    const index=agent.detail.runs.findIndex(r=>r.id===run.id);
    if(index<0)agent.detail.runs.push(run);else if((run.updatedAt || 0)>=(agent.detail.runs[index].updatedAt || 0))agent.detail.runs[index]=run;
    renderConversation();
  }
  window.__KEEPER__.event.listen('agent-tool-update',updateAgentRun);
  window.__KEEPER__.event.listen('agent-task-update',event=>{
    const task=event.payload;if(task.sessionId!==agent.selected || agent.detail.sessionId!==agent.selected)return;
    agent.detail.tasks ||= [];const index=agent.detail.tasks.findIndex(t=>t.responseId===task.responseId);
    if(index<0)agent.detail.tasks.push(task);else agent.detail.tasks[index]={...agent.detail.tasks[index],...task};
    renderConversation();
  });
  async function reviewAgentTool(run,approved){
    if(agent.detail.stopRequested || agent.stopping || agent.changingSecurity || agent.reviewing?.has(run.id))return;
    const session=agent.selected;agent.reviewing ||= new Set();agent.reviewing.add(run.id);
    for(const button of $('#agent-messages').querySelectorAll('[data-review-run="'+run.id+'"] button'))button.disabled=true;
    try{await invoke('agent_review_tool',{sessionId:session,runId:run.id,reviewHash:run.review.hash,approved});if(agent.selected===session)await select(session);}
    catch(error){notice(String(error));}finally{agent.reviewing.delete(run.id);if(agent.selected===session)renderConversation();}
  }
  setInterval(updateMessageTimes,30000);
  setInterval(updateReplyElapsed,1000);
  function renderApprovalDock(){
    const compose=$('#agent-compose');if(!compose)return;
    let dock=$('#agent-approval-dock');
    const readonly=!!(agent.detail.session?.archivedAt || agent.detail.session?.deletedAt || agent.detail.historyPreview);
    const runs=readonly?[]:(agent.detail.runs || []).filter(r=>r.status==='pending_approval');
    if(!runs.length){dock?.remove();return;}
    if(!dock){dock=element('section','agent-approval-dock');dock.id='agent-approval-dock';dock.setAttribute('aria-label','待批准操作');compose.prepend(dock);}
    const signature=JSON.stringify([agent.selected,agent.identityEpoch,runs.map(r=>[r.id,r.review?.hash,agent.reviewing?.has(r.id)]),agent.stopping,agent.detail.stopRequested,agent.changingSecurity,agent.detail.securityMode]);
    if(dock.dataset.signature===signature)return;dock.dataset.signature=signature;dock.replaceChildren();
    const header=element('div','agent-approval-dock-header');header.append(element('strong','','等待批准 · '+runs.length+' 项'));
    const full=element('button','btn','完全授权');full.type='button';full.title='切换本会话为 Full Access，并批准当前等待的本机工具操作';
    full.disabled=!!agent.changingSecurity || !!agent.stopping || !!agent.detail.stopRequested || runs.some(r=>!r.responseId || !r.review?.hash) || runs.some(r=>agent.reviewing?.has(r.id));
    full.onclick=async()=>{
      if(agent.changingSecurity)return;
      const session=agent.selected,epoch=agent.identityEpoch,pending=runs.map(r=>({id:r.id,hash:r.review.hash}));
      agent.changingSecurity=true;full.disabled=true;renderApprovalDock();
      try{
        if(!await confirmFullAccess() || session!==agent.selected || epoch!==agent.identityEpoch)return;
        await invoke('agent_security_mode',{sessionId:session,mode:'full',confirmFullAccess:true});
        for(const run of pending){
          if(session!==agent.selected || epoch!==agent.identityEpoch)break;
          await invoke('agent_review_tool',{sessionId:session,runId:run.id,reviewHash:run.hash,approved:true});
        }
        if(session===agent.selected && epoch===agent.identityEpoch){await select(session);notice('已切换为 Full Access');}
      }catch(error){notice(String(error));}
      finally{agent.changingSecurity=false;if(session===agent.selected)renderApprovalDock();}
    };
    const sound=element('button','btn','');sound.type='button';
    const muted=()=>{try{return localStorage.getItem('keeper-approval-muted')==='true';}catch{return false;}};
    const soundLabel=()=>{sound.textContent=muted()?'提示音：关':'提示音：开';sound.setAttribute('aria-pressed',String(!muted()));};soundLabel();
    sound.onclick=()=>{try{localStorage.setItem('keeper-approval-muted',String(!muted()));}catch{}soundLabel();if(!muted())approvalTone();};header.append(sound);dock.append(header);
    for(const run of runs){
      const item=element('div','agent-approval-dock-item'),card=runCard(run,undefined,true);card.open=false;
      const actions=card.querySelector('.agent-review-actions,.agent-run-actions');
      if(actions){if(run===runs[0])actions.prepend(full);actions.dataset.reviewRun=run.id;for(const b of actions.querySelectorAll('button')){if(b===full)continue;b.disabled=!!agent.reviewing?.has(run.id) || !!agent.changingSecurity || !!agent.stopping || !!agent.detail.stopRequested;const click=b.onclick;b.onclick=()=>{for(const button of actions.querySelectorAll('button'))button.disabled=true;click?.();};}}
      item.append(card);if(actions)item.append(actions);dock.append(item);
      const key='keeper-approval-notified:'+run.id;agent.approvalNotified ||= new Set();
      let seen=agent.approvalNotified.has(run.id);try{seen ||= sessionStorage.getItem(key)==='1';}catch{}
      if(!seen){agent.approvalNotified.add(run.id);try{sessionStorage.setItem(key,'1');}catch{}if(!muted())approvalTone();}
    }
  }
  function approvalTone(){
    try{
      const context=agent.approvalAudio;if(!context || context.state!=='running')return;
      const oscillator=context.createOscillator(),gain=context.createGain();oscillator.connect(gain);gain.connect(context.destination);
      const now=context.currentTime;oscillator.frequency.setValueAtTime(660,now);oscillator.frequency.setValueAtTime(880,now+0.18);gain.gain.setValueAtTime(0.001,now);gain.gain.linearRampToValueAtTime(0.14,now+0.015);gain.gain.setValueAtTime(0.14,now+0.28);gain.gain.exponentialRampToValueAtTime(0.001,now+0.48);oscillator.start(now);oscillator.stop(now+0.5);
    }catch{}
  }
  // Browsers require a user gesture before audio can play. No sound is attempted at page load.
  function unlockApprovalAudio(){try{const Audio=window.AudioContext || window.webkitAudioContext;if(Audio){agent.approvalAudio ||= new Audio();if(agent.approvalAudio.state==='suspended')agent.approvalAudio.resume().catch(()=>{});}}catch{}}
  document.addEventListener('pointerdown',unlockApprovalAudio,{passive:true});
  document.addEventListener('keydown',unlockApprovalAudio,{passive:true});
  function isSkillPreparation(run){
    // Never hide failures, pending approvals, writes, or executed scripts.
    if(run.status!=='succeeded')return false;
    if(['load_skill','read_skill_file'].includes(run.tool))return true;
    const path=String(run.arguments?.path || '').replace(/^(\.\/)+/,'').replace(/\/$/,'');
    if(path.split('/').includes('..'))return false;
    if(run.tool==='list_directory')return path==='.agents' || path==='.agents/skills' || path.startsWith('.agents/skills/');
    return run.tool==='read_file' && path.startsWith('.agents/skills/');
  }
  function toolActivitySummary(run){
    let args=run.arguments || {};if(typeof args==='string'){try{args=JSON.parse(args);}catch{args={};}}
    if(!args || typeof args!=='object')args={};
    const review=run.review || {};
    let text='';
    if(['run_command','run_tests','ssh_execute'].includes(run.tool))text=review.command || args.command || '';
    else if(run.tool==='read_files')text=Array.isArray(args.files)?args.files.map(f=>f?.path).filter(Boolean).join(', '):'';
    else if(run.tool==='search_files')text=[args.query || args.pattern,args.path || '.'].filter(Boolean).join(' · ');
    else if(['read_file','write_file','apply_patch','list_directory'].includes(run.tool))text=review.path || args.path || (run.tool==='list_directory'?'.':'');
    // Keep previews bounded and avoid surfacing common credential arguments in the timeline.
    return String(text).replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi,'$1[隐藏凭证]@')
      .replace(/((?:--)?[\w-]*(?:password|passwd|token|secret|api[_-]?key)[\w-]*\s*(?:=|:)\s*|--(?:password|passwd|token|secret|api[_-]?key)\s+)(?:"[^"]*"|'[^']*'|[^\s;]+)/gi,'$1[隐藏]')
      .replace(/\bBearer\s+[^\s'";]+/gi,'Bearer [隐藏]').replace(/\s+/g,' ').trim().slice(0,240);
  }
  function runCard(run,openStates,showApprovalActions=false){
    const card=element('details','agent-run agent-compact-run'+(run.responseId?' agent-model-tool':''));card.dataset.runId=run.id;card.open=run.status==='pending_approval' || openStates?.get(run.id) || false;
    const header=element('summary','agent-run-summary');
    const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('fill','none');icon.setAttribute('stroke','currentColor');icon.setAttribute('stroke-width','1.7');icon.setAttribute('stroke-linecap','round');icon.setAttribute('stroke-linejoin','round');icon.setAttribute('aria-hidden','true');icon.classList.add('agent-run-icon');
    const toolIcons={
      search_files:'M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
      list_directory:'M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7h18',
      read_file:'M14 2H5v20h14V7ZM14 2v5h5M8 12h8M8 16h8',
      read_files:'M8 2h8l4 4v12H8ZM16 2v4h4M4 6v16h12M11 10h6M11 14h6',
      write_file:'M13 3H4v18h16v-8M15 5l4 4M10 10l8-8 4 4-8 8-5 1Z',
      apply_patch:'M14 2H5v20h14V7ZM14 2v5h5M8 12h8M12 9v6M8 18h8',
      update_plan:'m3 6 2 2 3-4M11 6h10m-18 8 2 2 3-4M11 14h10M11 20h10',
      load_skill:'M12 5C9 3 5 3 2 4v16c3-1 7-1 10 1 3-2 7-2 10-1V4c-3-1-7-1-10 1Zm0 0v16',
      read_skill_file:'M14 2H5v20h14V7ZM14 2v5h5M8 12h8M8 16h8',
      run_tests:'M9 3h6M10 3v6l-6 10h16L14 9V3M8 15h8',
      run_command:'M3 4h18v16H3Zm4 4 4 4-4 4m7 0h4',
      ssh_execute:'M3 4h18v16H3Zm4 4 4 4-4 4m7 0h4'
    };
    const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d',toolIcons[run.tool] || 'M9 3h6l1 4 4 1v8l-4 1-1 4H9l-1-4-4-1V8l4-1Z');icon.append(path);
    const title=run.tool==='load_skill'?'加载技能 · '+(run.arguments?.name || ''):run.review?.kind==='mcp'?'MCP · '+run.review.server+' · '+run.review.tool:titleFor(run.tool);
    let reused=false;try{reused=JSON.parse(run.output || '{}').reused===true;}catch{}
    const toggle=element('span','agent-run-details-toggle',card.open?'收起':'详情');
    const caption=element('strong','agent-run-title',title),summary=toolActivitySummary(run);
    if(summary){const preview=element('span','agent-run-command-summary',' · '+summary);preview.title=summary;caption.append(preview);}
    header.append(icon,caption,element('span','run-state',reused?'已复用':statusNames[run.status] || run.status),toggle);card.append(header);
    card.ontoggle=()=>{toggle.textContent=card.open?'收起':'详情';};
    if(run.responseId){
      if(run.review?.approvalReason)card.append(element('div','agent-approval-audit',(run.review.approvalSource==='policy'?'自动批准 · ':'需要确认 · ')+run.review.approvalReason));
      if(run.review?.rerunReason)card.append(element('div','agent-command-meta','重测原因：'+run.review.rerunReason));
      if(run.review?.kind==='file'){
        card.append(element('div','agent-review-path',(run.review.newFile?'新建文件：':'修改文件：')+(run.review.workspaceDirectory?run.review.workspaceDirectory+'/':'')+run.review.path));
        const summary=run.review.changeSummary;
        if(summary && Number.isSafeInteger(summary.addedLines) && summary.addedLines>=0 && Number.isSafeInteger(summary.removedLines) && summary.removedLines>=0)card.append(element('div','agent-command-meta',`新增 ${summary.addedLines} 行 · 删除 ${summary.removedLines} 行`));
        const diff=element('pre','agent-file-diff');
        for(const line of (run.review.diff || '新建空文件').split('\n'))diff.append(element('span',line.startsWith('@@')?'diff-hunk':line.startsWith('+')?'diff-add':line.startsWith('-')?'diff-delete':'',line+'\n'));
        card.append(diff);
      }else if(run.review?.kind==='command'){
        card.append(element('div','agent-review-path','执行目录：'+run.review.directory));
        card.append(element('div','agent-command-meta',run.review.shell+' · 超时 '+run.review.timeoutSeconds+' 秒'));
        card.append(element('pre','agent-command-preview',run.review.command));
        card.append(element('p','agent-command-scope',run.review.scope));
      }else if(run.review?.kind==='mcp'){card.append(element('div','agent-review-path','MCP 服务：'+run.review.server+' · '+(run.review.method?'操作：':'工具：')+run.review.tool),element('pre','agent-command-preview',JSON.stringify([run.review.command,...(run.review.launchArgs || [])],null,2)),element('pre','agent-tool-arguments',JSON.stringify(run.review.args,null,2)));}
      else card.append(element('pre','agent-tool-arguments',JSON.stringify(run.arguments,null,2)));
      if(showApprovalActions && run.status==='pending_approval' && run.review?.hash){
        const actions=element('div','agent-review-actions');actions.dataset.reviewRun=run.id;
        for(const [approved,label] of [[false,'拒绝'],[true,['command','mcp'].includes(run.review.kind)?'确认执行':'确认写入']]){
          const button=element('button',approved?'approve':'',label);button.type='button';button.disabled=!!agent.reviewing?.has(run.id) || !!agent.detail.stopRequested;
          button.onclick=()=>reviewAgentTool(run,approved);actions.append(button);
        }
        card.append(actions);
      }
      if(agent.runExperience)agent.runExperience.decorate(card,run);else if(run.output)card.append(element('pre','agent-tool-output',run.output));
      window.keeperMcpImagePreview?.(card,run,agent.selected,invoke);
      return card;
    }
    if(run.tool==='ssh_execute'){
      const target=run.arguments.target || {};
      card.append(element('pre','',`${target.username || ''}@${target.hostname || ''}:${target.port || 22}\n\n${run.arguments.command || ''}`));
    }
    if(agent.runExperience)agent.runExperience.decorate(card,run);else if(run.output)card.append(element('pre','',run.output));
    if(showApprovalActions && run.status==='pending_approval'){
      const actions=element('div','agent-run-actions');
      for(const [approved,label] of [[false,'取消'],[true,'确认执行此命令']]){
        const button=element('button',approved?'approve':'',label);button.type='button';
        button.onclick=async()=>{
          actions.querySelectorAll('button').forEach(b=>b.disabled=true);
          try{await invoke('agent_decide_tool',{runId:run.id,approved});await select(agent.selected,false,true);}
          catch(error){notice(String(error));actions.querySelectorAll('button').forEach(b=>b.disabled=false);}
        };actions.append(button);
      }
      card.append(actions);
    }
    return card;
  }
  async function runTool(tool,args={}){
    try{
      notice();const session=await ensureSession();await invoke('agent_run_tool',{sessionId:session,tool:tool.name,arguments:args});
      await bootstrap();await select(session);$('#agent-tool-panel').hidden=true;$('#agent-timeline').scrollTop=$('#agent-timeline').scrollHeight;
    }catch(error){notice(String(error));}
  }
  function chooseTool(tool){
    $('#agent-tool-panel').hidden=true;
    if(!tool.approval){runTool(tool);return;}
    const form=element('form','agent-run agent-run-form');form.dataset.sessionId=agent.selected || '';
    form.append(element('strong','','准备远程命令'));
    const label=element('label','','目标主机');const hosts=element('select');hosts.required=true;hosts.name='hostId';hosts.setAttribute('aria-label','目标主机');
    for(const host of agent.hosts){const option=element('option','',`${host.name} · ${host.hostname}`);option.value=host.id;hosts.append(option);}label.append(hosts);form.append(label);
    const commandLabel=element('label','','完整命令');const command=element('textarea');command.required=true;command.maxLength=8192;command.name='command';command.placeholder='例如：uname -a';command.setAttribute('aria-label','完整命令');commandLabel.append(command);form.append(commandLabel);
    form.append(element('small','','创建请求后会展示目标和命令，确认执行前不会连接主机。'));
    const submit=element('button','','创建待确认请求');submit.type='submit';submit.disabled=!agent.hosts.length;form.append(submit);
    if(!agent.hosts.length)form.append(element('p','','尚未配置主机，请到「设置 > 主机」添加。'));
    form.onsubmit=async event=>{event.preventDefault();submit.disabled=true;await runTool(tool,{hostId:hosts.value,command:command.value});submit.disabled=false;};
    $('#agent-welcome').hidden=true;$('#agent-messages').querySelector('.agent-run-form')?.remove();$('#agent-messages').append(form);command.focus();$('#agent-timeline').scrollTop=$('#agent-timeline').scrollHeight;
  }
  $('#agent-compose').onsubmit=async event=>{
    event.preventDefault();if(agent.sending || agent.detail.modelPending || agent.attachments?.busy())return;const content=$('#agent-input').value.trim(),attachmentIds=agent.attachments?.draftIds() || [];if(!content && !attachmentIds.length)return;
    const identity=agent.identityEpoch || 0;const outgoing={identity,session:agent.selected,project:agent.project,content,attachmentIds,existing:new Set(agent.detail.messages.map(m=>m.id))};agent.outgoing=outgoing;agent.sending=true;renderPending($('#agent-messages'));$('#agent-timeline').scrollTop=$('#agent-timeline').scrollHeight;
    try{const session=await ensureSession();outgoing.session=session;renderPending($('#agent-messages'));const submit=draftRevision=>invoke('agent_send_message',{sessionId:session,content,attachmentIds,draftRevision});if(agent.drafts)await agent.drafts.send(submit);else{await submit();if(agent.selected===session)$('#agent-input').value='';}if(identity!==(agent.identityEpoch || 0))return;await bootstrap();if(agent.selected===session){await select(session);$('#agent-timeline').scrollTop=$('#agent-timeline').scrollHeight;}notice();}
    catch(error){if(identity===(agent.identityEpoch || 0))notice(String(error));}finally{if(agent.outgoing===outgoing)agent.outgoing=null;agent.sending=false;renderPending($('#agent-messages'));if(identity===(agent.identityEpoch || 0))$('#agent-input').focus();}
  };
  async function regenerateReply(messageId){
    if(!agent.selected || agent.detail.modelPending || agent.regenerating)return;
    const root=agent.detail.replyGroups?.find(g=>g.versionIds.includes(messageId))?.rootId || messageId,anchor=replyAnchor(root);
    const session=agent.selected;agent.regenerating=true;renderPending($('#agent-messages'));
    try{await invoke('agent_regenerate',{sessionId:session,messageId});await bootstrap();if(agent.selected===session){await select(session);restoreReplyAnchor(anchor);}}
    catch(error){notice(String(error));}finally{agent.regenerating=false;renderPending($('#agent-messages'));}
  }
  $('#agent-stop').onclick=async()=>{
    if(!agent.selected || !agent.detail.modelPending || agent.stopping)return;
    const session=agent.selected,messageId=agent.detail.streamingMessageId;agent.stopping=true;$('#agent-stop').disabled=true;
    try{await invoke('agent_stop_generation',{sessionId:session,messageId});if(agent.selected===session)await select(session);}catch(error){notice(String(error));}finally{agent.stopping=false;if(agent.selected===session)renderPending($('#agent-messages'));}
  };
  $('#agent-input').onkeydown=event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();$('#agent-compose').requestSubmit();}};
  async function newSession(){
    showConversation();
    try{clearTimeout(agent.timer);const session=await invoke('agent_new_session',{projectId:agent.project});await bootstrap();await select(session.id);$('#agent-input').focus();}catch(error){notice(String(error));}
  }
  document.addEventListener('click',event=>{if(!event.target.closest('.agent-compose-area'))$('#agent-tool-panel').hidden=true;});
  function closeAccountMenu(restoreFocus=false){
    $('#agent-settings-menu').hidden=true;$('#agent-settings-toggle').setAttribute('aria-expanded','false');
    if(restoreFocus)$('#agent-settings-toggle').focus();
  }
  function openAccountMenu(){
    $('#agent-settings-menu').hidden=false;$('#agent-settings-toggle').setAttribute('aria-expanded','true');
    $('#agent-menu-account').focus();
  }
  $('#agent-messages').addEventListener('click',event=>{
    const link=event.target.closest?.('.agent-message-body a[href]');
    if(!link || !window.keeperFileOutputs)return;
    const rawHref=link.getAttribute('href') || '';
    if(!rawHref || rawHref.startsWith('#') || rawHref.startsWith('/') || rawHref.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawHref))return;
    const clean=window.keeperFileOutputs.normalizeRelativePath(rawHref.split('#')[0].split('?')[0]);
    if(!clean || !/\.[a-z0-9]{1,10}$/i.test(clean))return;
    event.preventDefault();
    openProjectFileInSplit(clean,'main');
  });
  function showConversation(keepEarth=false){if(!keepEarth && !agent.earth?.showWithConversation(agent.project||agent.detail.session?.projectId))agent.earth?.hide();if(!keepEarth && agent.filePanel?.isOpen?.()){const project=agent.projects.find(p=>p.id===(agent.project||agent.detail.session?.projectId));if(project)agent.filePanel.followProject(project).catch(error=>notice(String(error)));}agent.profiles?.hide();agent.projectBrowser?.hide();$('#keeper-account').classList.add('hidden');$('#keeper-settings').classList.add('hidden');$('#agent-main').classList.remove('hidden');agent.filePanel?.syncHeaderButtons?.();}
  function openSettings(page){agent.earth?.hide();agent.filePanel?.hide();
    agent.profiles?.hide();agent.projectBrowser?.hide();closeAccountMenu();$('#agent-main').classList.add('hidden');
    $('#keeper-account').classList.toggle('hidden',page!=='profile');
    $('#keeper-settings').classList.toggle('hidden',page!=='security');
    $(page==='profile'?'#account-page-title':'#settings-page-title').focus();if(page==='profile')loadMcp();
  }
  function updateAccount(login={}){
    const username=(login.username || '').trim(),nickname=(login.nickname || '').trim();
    const name=login.loggedIn?(nickname || username || '已登录'):'未登录';
    $('#agent-display-name').textContent=name;$('#agent-display-name').title=name;
    $('#agent-username').textContent=username;$('#agent-username').title=username;
    $('#agent-username').hidden=!login.loggedIn || !username;
    const avatar=$('#agent-avatar'),fallback=login.loggedIn?Array.from(name).slice(0,2).join('').toUpperCase():'灵';
    avatar.replaceChildren(document.createTextNode(fallback));
    if(login.loggedIn && typeof login.avatar==='string' && login.avatar.trim()){
      try{
        const raw=login.avatar.trim(),base=new URL((login.serverUrl || location.origin).replace(/\/?$/,'/'));
        const url=new URL(raw.startsWith('//')?raw:raw.replace(/^\/+/,'').replace(/^(https?:)/,'$1'),base);
        const imageData=/^data:image\/(png|jpeg|gif|webp);base64,/i.test(raw);
        if((['https:','http:'].includes(url.protocol) && !url.username && !url.password) || imageData){
          const image=document.createElement('img');image.alt='';image.referrerPolicy='no-referrer';image.decoding='async';
          image.onerror=()=>{if(avatar.contains(image))avatar.replaceChildren(document.createTextNode(fallback));};
          image.src=imageData?raw:url.href;avatar.replaceChildren(image);
        }
      }catch{}
    }
    $('#agent-menu-logout').disabled=!login.loggedIn;$('#cis-model-refresh').disabled=!login.loggedIn;$('#cis-model-manage').disabled=!login.loggedIn;$('#cis-model-my-usage').disabled=!login.loggedIn;$('#cis-model-all-usage').disabled=!login.loggedIn;
    $('#agent-menu-logout').title=login.loggedIn?'退出当前账号':'当前未登录';
  }
  async function refreshAccountSessions(){
    agent.taskSummaryOpen?.clear();agent.executionHistoryOpen?.clear();agent.projectBrowser?.reset();fullAccessFinish?.(false);if(llmRemote && !$('#llm-server-modal').classList.contains('hidden'))closeLlm();$('#cis-model-admin').hidden=true;$('#cis-model-admin-list').replaceChildren();$('#cis-model-usage').hidden=true;$('#cis-model-usage-content').replaceChildren();
    const epoch=agent.identityEpoch=(agent.identityEpoch || 0)+1;clearTimeout(agent.timer);++agent.generation;
    ++mcpLoadSequence;$('#mcp-list').replaceChildren();$('#mcp-status').textContent='';closeMcp();loadMcp();outputFileVerifyCache.clear();sessionOutputByMessage=new Map();sessionOutputScope='';agent.earth?.reset();agent.filePanel?.reset();agent.guidance?.reset();agent.profiles?.reset();agent.history?.reset();agent.attachments?.reset();agent.speech?.reset();agent.drafts?.reset();agent.runExperience?.reset();agent.titleEditor?.cancel(false);agent.editing=null;agent.sessionNavigation=null;agent.loadingSession=null;agent.sessionLoadError=null;agent.selected=null;agent.sessions=[];agent.projects=[];agent.detail={messages:[],runs:[],tasks:[],modelPending:false};$('#agent-input').value='';renderSessions();renderProjects();renderConversation();closeSecurityMenu();
    try{await bootstrap();if(epoch!==agent.identityEpoch)return;const saved=localStorage.getItem(sessionStorageKey());if(saved && await select(saved)){await agent.earth?.restore();return;}const session=agent.sessions[0]?.id;if(session)await select(session);}
    catch(error){if(epoch===agent.identityEpoch)notice(String(error));}
  }
  // Re-read persisted state after missed events; never replay a model/tool request.
  window.__KEEPER__.event.listen('keeper-transport-restored',async()=>{
    const epoch=agent.identityEpoch || 0,owner=agent.ownerKey,selected=agent.selected;
    try{
      const data=await invoke('agent_bootstrap');
      if(epoch!==(agent.identityEpoch || 0))return;
      if((data.accountKey || 'guest')!==owner){await refreshAccountSessions();}
      else{await bootstrap();if(epoch===(agent.identityEpoch || 0) && selected===agent.selected && selected)await select(selected);}
      const login=await invoke('get_login_status');
      window.dispatchEvent(new CustomEvent('keeper-login-state',{detail:login}));
    }catch(error){notice('连接已恢复，读取会话失败：'+String(error));}
  });
  let loginIdentity=null;
  window.addEventListener('keeper-login-state',event=>{updateAccount(event.detail);const login=event.detail || {},identity=JSON.stringify([login.loggedIn,login.serverUrl,login.userId,login.username]);if(loginIdentity!==null && loginIdentity!==identity)refreshAccountSessions();loginIdentity=identity;});
  window.__KEEPER__.event.listen('keeper-account-changed',()=>refreshAccountSessions());
  window.__KEEPER__.event.listen('keeper-mcp-catalog',()=>loadMcp());
  window.__KEEPER__.event.listen('keeper-agent-catalog',()=>bootstrap().then(()=>agent.selected && !agent.detail.modelPending && select(agent.selected,false,true)).catch(error=>notice(String(error))));
  window.__KEEPER__.event.listen('keeper-model-catalog',()=>bootstrap().then(()=>agent.selected && select(agent.selected,false,true)).catch(error=>notice(String(error))));
  invoke('get_login_status').then(login=>{updateAccount(login);if(login.loggedIn)invoke('agent_cis_models_refresh').then(()=>bootstrap().then(()=>agent.selected && select(agent.selected,false,true))).catch(()=>{});if(loginIdentity===null)loginIdentity=JSON.stringify([login.loggedIn,login.serverUrl,login.userId,login.username]);}).catch(()=>updateAccount());
  window.addEventListener('keeper-open-update',()=>{openSettings('profile');$('#app-update-btn')?.focus();});
  $('#agent-account').onclick=()=>{if($('#agent-shell').classList.contains('agent-sidebar-collapsed')){if($('#agent-settings-menu').hidden)openAccountMenu();else closeAccountMenu(true);}else openSettings('profile');};
  $('#agent-settings-toggle').onclick=()=>{if($('#agent-settings-menu').hidden)openAccountMenu();else closeAccountMenu(true);};
  $('#agent-settings-toggle').oncontextmenu=event=>{event.preventDefault();openAccountMenu();};
  $('#agent-menu-account').onclick=()=>openSettings('profile');
  $('#agent-menu-settings').onclick=()=>openSettings('security');
  $('#service-close-btn').addEventListener('click',()=>closeAccountMenu());
  $('#agent-menu-logout').onclick=async()=>{closeAccountMenu();await onLogoutClick();$('#agent-settings-toggle').focus();};
  $('#agent-settings-menu').onkeydown=event=>{
    const items=Array.from($('#agent-settings-menu').querySelectorAll('button:not(:disabled)'));const index=items.indexOf(document.activeElement);
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeAccountMenu(true);}
    else if(event.key==='Tab')closeAccountMenu();
    else if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){
      event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;items[next]?.focus();
    }
  };
  document.addEventListener('click',event=>{if(!event.target.closest('.agent-sidebar-foot'))closeAccountMenu();});
  $('#agent-settings-toggle').onkeydown=event=>{if(event.key==='ArrowDown'){event.preventDefault();openAccountMenu();}};
  $('#settings-back').onclick=()=>{showConversation();$('#agent-account').focus();bootstrap().catch(error=>notice(String(error)));};
  $('#account-back').onclick=$('#settings-back').onclick;
  document.addEventListener('keydown',event=>{if(!event.defaultPrevented && event.key==='Escape'){$('#agent-tool-panel').hidden=true;if(!document.querySelector('.modal:not(.hidden),.dialog:not(.hidden)')){showConversation();}}});
  // Move existing controls; their original handlers and state remain intact.
  const account=$('.account-actions');if(account)$('#settings-account-actions').append(account);
  $('#account-update-actions').append($('#app-update-btn'));
  // Keep the existing proxy updater bound, without showing its status row.
  $('#proxy-indicator').hidden=true;
  const rootNav=element('button','navlink');rootNav.id='nav-root-certificate';rootNav.type='button';
  const rootIcon=document.createElementNS('http://www.w3.org/2000/svg','svg');rootIcon.setAttribute('viewBox','0 0 24 24');rootIcon.setAttribute('class','agent-menu-icon');rootIcon.setAttribute('fill','none');rootIcon.setAttribute('stroke','currentColor');rootIcon.setAttribute('stroke-width','1.7');rootIcon.setAttribute('aria-hidden','true');
  const shield=document.createElementNS('http://www.w3.org/2000/svg','path');shield.setAttribute('d','M12 3 3 7v5c0 5 9 9 9 9s9-4 9-9V7ZM8 12l3 3 5-6');rootIcon.append(shield);rootNav.append(rootIcon,document.createTextNode('根证书'));$('.topnav').append(rootNav);
  const rootPanel=element('section','settings-root-panel hidden');rootPanel.setAttribute('aria-label','根证书');
  rootPanel.append(element('h2','','根证书'),element('p','','将苍灵根证书安装到当前电脑的系统信任库。安装时需要系统管理员授权。'));
  const rootStatus=element('p');rootStatus.id='settings-root-status';rootStatus.setAttribute('role','status');rootStatus.textContent='正在读取证书状态…';
  rootPanel.append(rootStatus,$('#install-root-cert-btn'));$('#maintenance-app').append(rootPanel);
  rootNav.onclick=()=>{
    $('#maintenance-app').classList.add('root-certificate-view');rootPanel.classList.remove('hidden');
    for(const button of document.querySelectorAll('.topnav .navlink'))button.classList.toggle('active',button===rootNav);
    loadRootCertificateStatus();
  };
  for(const button of document.querySelectorAll('.topnav .navlink'))if(button!==rootNav)button.addEventListener('click',()=>{$('#maintenance-app').classList.remove('root-certificate-view');rootPanel.classList.add('hidden');rootNav.classList.remove('active');});
  function clearSelected(){
    agent.speech?.reset();agent.drafts?.reset();$('#agent-input').value='';
    clearTimeout(agent.timer);++agent.generation;agent.titleEditor?.cancel(false);agent.editing=null;agent.sessionNavigation=null;agent.loadingSession=null;agent.sessionLoadError=null;agent.selected=null;agent.detail={messages:[],runs:[],tasks:[],modelPending:false};localStorage.removeItem(sessionStorageKey());renderSessions();renderConversation();
  }
  agent.plugins=window.createKeeperPlugins?.({agent,invoke,renderMcp,status:message=>{$('#mcp-status').textContent=message;}});
  agent.completionSound=window.createKeeperCompletionSound?.({agent});
  agent.runExperience=window.createKeeperRunExperience?.({agent,notice});
  agent.drafts=window.createKeeperDrafts?.({agent,invoke,notice,ensureSession});
  agent.history=window.createKeeperHistory?.({agent,invoke,element,notice,bootstrap,select,showConversation,renderProjects,renderSessions,renderConversation,clearSelected});
  agent.activityView=window.createKeeperActivityView?.({agent,sessionRow});
  agent.profiles=window.createKeeperProfiles?.({agent,invoke,element,notice,select,ensureSession,showConversation,closeAccountMenu});
  agent.guidance=window.createKeeperGuidance?.({agent,invoke,element,notice});
  agent.attachments=window.createKeeperAttachments?.({agent,invoke,element,notice,ensureSession,select,renderPending});
  agent.speech=window.createKeeperSpeechInput?.({agent,invoke,element,notice});
  bootstrap().then(async()=>{
    const saved=(localStorage.getItem(sessionStorageKey()) || localStorage.getItem('keeper-agent-session'));
    if(saved && await select(saved)){await agent.earth?.restore();return;}
    const selected=agent.sessions.find(s=>s.projectId===agent.project)?.id;
    if(selected)await select(selected);
    await agent.earth?.restore();
  }).catch(error=>notice(String(error)));
})();
