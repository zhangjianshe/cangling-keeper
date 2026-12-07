/* Self-hosted dictation: user-controlled recording, draft-only insertion, no automatic send. */
(() => {
  'use strict';
  window.createKeeperSpeechInput=({agent,invoke,element,notice})=>{
    const input=document.querySelector('#agent-input'),toolbar=document.querySelector('.agent-compose-toolbar');
    const button=element('button','agent-speech-input');button.type='button';button.id='agent-speech-input';
    button.innerHTML='<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/></svg>';
    toolbar.querySelector('.agent-attachment-add')?.after(button);if(!button.isConnected)toolbar.prepend(button);
    const status=element('span','agent-speech-status');status.id='agent-speech-status';status.setAttribute('role','status');status.hidden=true;input.after(status);
    let generation=0,stream=null,recorder=null,timer=null,chunks=[],bytes=0,start=0,state='idle',capturedScope='';
    const supported=!!(window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
    const scope=()=>[agent.identityEpoch||0,agent.ownerKey||'',agent.project||'',agent.selected||''].join('|');
    function update(){
      const readonly=!!(agent.detail?.session?.archivedAt || agent.detail?.session?.deletedAt || agent.detail?.historyPreview);
      if(state!=='idle' && (scope()!==capturedScope || readonly))reset();
      button.disabled=!supported || readonly || state==='requesting' || state==='transcribing';
      const label=state==='recording'?'停止录音并转为文字':state==='transcribing'?'正在识别语音':state==='requesting'?'正在请求麦克风':'语音输入（自建识别，最多90秒）';
      button.title=supported?label:'语音输入需要 HTTPS 或 localhost，以及支持录音的浏览器';
      button.setAttribute('aria-label',button.title);button.setAttribute('aria-pressed',String(state==='recording'));
      button.classList.toggle('is-recording',state==='recording');status.hidden=state==='idle';
      if(state==='requesting')status.textContent='正在准备语音输入…';
      if(state==='transcribing')status.textContent='正在转为文字，可继续编辑输入框…';
    }
    function release(){clearInterval(timer);timer=null;stream?.getTracks().forEach(t=>t.stop());stream=null;}
    function reset(){++generation;const old=recorder;recorder=null;release();if(old && old.state!=='inactive'){old.onstop=null;try{old.stop();}catch{}}chunks=[];bytes=0;state='idle';status.hidden=true;update();}
    function stop(){if(recorder?.state==='recording')recorder.stop();}
    async function transcribe(blob,epoch){
      state='transcribing';update();
      try{
        const encoded=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('无法读取录音'));reader.readAsDataURL(blob);});
        if(epoch!==generation || scope()!==capturedScope)return;
        const result=await invoke('agent_transcribe_audio',{audio:encoded,mimeType:blob.type});
        if(epoch!==generation || scope()!==capturedScope)return;
        const text=String(result.text||'').trim();if(!text){notice('没有识别到语音，请重试。');return;}
        const pos=input.selectionEnd??input.value.length;
        const prefix=pos>0&&!/\s$/.test(input.value.slice(0,pos))?'\n':'';
        const suffix=pos<input.value.length&&!/^\s/.test(input.value.slice(pos))?'\n':'';
        if(input.value.length+text.length+prefix.length+suffix.length>(input.maxLength>0?input.maxLength:32000)){notice('识别结果超过输入框长度限制，未修改原文字。');return;}
        input.setRangeText(prefix+text+suffix,pos,pos,'end');input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();
      }catch(error){if(epoch===generation)notice('语音识别失败：'+String(error));}
      finally{if(epoch===generation){state='idle';update();}}
    }
    button.onclick=async()=>{
      if(state==='recording'){stop();return;}if(state!=='idle' || !supported)return;
      const epoch=++generation;capturedScope=scope();state='requesting';update();
      try{
        const health=await invoke('agent_speech_status');if(epoch!==generation)return;if(!health.available)throw new Error(health.message);
        const media=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true}});
        if(epoch!==generation || scope()!==capturedScope){media.getTracks().forEach(t=>t.stop());return;}
        stream=media;
        const mime=['audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/mp4'].find(t=>MediaRecorder.isTypeSupported(t));
        if(!mime)throw new Error('浏览器没有兼容的录音格式');
        recorder=new MediaRecorder(stream,{mimeType:mime,audioBitsPerSecond:24000});chunks=[];bytes=0;
        recorder.ondataavailable=event=>{if(epoch!==generation || !event.data.size)return;chunks.push(event.data);bytes+=event.data.size;if(bytes>1024*1024){reset();notice('录音超过1 MiB，已取消；请缩短录音。');}};
        recorder.onerror=()=>{if(epoch===generation){reset();notice('录音失败，请检查麦克风。');}};
        recorder.onstop=()=>{if(epoch!==generation)return;release();recorder=null;const blob=new Blob(chunks,{type:mime});chunks=[];if(!blob.size){state='idle';update();notice('录音为空，请重试。');return;}transcribe(blob,epoch);};
        recorder.start(500);start=Date.now();state='recording';update();
        const tick=()=>{if(epoch!==generation)return;update();const elapsed=Math.floor((Date.now()-start)/1000);status.textContent='录音中 '+elapsed+'秒 · 点击麦克风停止，Esc取消';if(elapsed>=90)stop();};
        timer=setInterval(tick,250);tick();
      }catch(error){if(epoch===generation){reset();notice(error?.name==='NotAllowedError'?'麦克风权限被拒绝，请在浏览器中允许麦克风。':'无法开始语音输入：'+String(error));}}
    };
    window.addEventListener('keydown',event=>{if(event.key==='Escape' && state!=='idle'){event.preventDefault();reset();notice('语音输入已取消。');}});
    window.addEventListener('pagehide',reset);update();
    return {reset,update};
  };
})();
