(() => {
  'use strict';
  window.createKeeperActivityView = ({agent,sessionRow}) => {
    const toggle=document.getElementById('agent-activity-toggle');
    const scroller=document.querySelector('.agent-navigation-sections');
    const host=document.getElementById('agent-activity-list');
    const key='keeper-sidebar-activity';
    let enabled=false,normalScroll=0,activityScroll=0;
    try{enabled=localStorage.getItem(key)==='true';}catch{}
    function group(timestamp){
      const date=new Date(Number(timestamp)||0),now=new Date();
      const day=new Date(now.getFullYear(),now.getMonth(),now.getDate());
      const yesterday=new Date(day);yesterday.setDate(day.getDate()-1);
      const week=new Date(day);week.setDate(day.getDate()-7);
      return date>=day?'今天':date>=yesterday?'昨天':date>=week?'近 7 天':'更早';
    }
    function render(){
      const top=scroller.scrollTop;
      scroller.classList.toggle('activity-view',enabled);host.hidden=!enabled;
      toggle.setAttribute('aria-pressed',String(enabled));toggle.title=enabled?'切换到正常视图':'切换到活动视图';
      host.replaceChildren();
      if(enabled){
        const heading=document.createElement('h2');heading.className='agent-activity-heading';heading.textContent='活动';host.append(heading);
        const sessions=[...(agent.history?.recent() || agent.sessions)].filter(s=>!s.archivedAt&&!s.deletedAt).sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0)||String(b.id).localeCompare(String(a.id)));
        let previous='';
        for(const session of sessions){
          const label=group(session.updatedAt);
          if(label!==previous){const title=document.createElement('h3');title.className='agent-activity-date';title.textContent=label;host.append(title);previous=label;}
          const row=sessionRow(session);row.title=(agent.projects.find(p=>p.id===session.projectId)?.name || '')+' · '+new Date(session.updatedAt||0).toLocaleString();host.append(row);
        }
        if(!sessions.length){const empty=document.createElement('div');empty.className='agent-nav-empty';empty.textContent='暂无会话';host.append(empty);}
        agent.history?.appendRecent(host);
      }
      scroller.scrollTop=top;
    }
    toggle.onclick=()=>{
      if(enabled)activityScroll=scroller.scrollTop;else normalScroll=scroller.scrollTop;
      enabled=!enabled;try{localStorage.setItem(key,String(enabled));}catch{}
      render();scroller.scrollTop=enabled?activityScroll:normalScroll;
    };
    render();return {render};
  };
})();
