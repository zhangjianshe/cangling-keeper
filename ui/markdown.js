// Local-only Markdown dependencies; never execute HTML supplied by a model.
(() => {
  'use strict';
  const escape = value => String(value || '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  // Keep image loads on this Keeper origin; never accept executable/data URLs from HTML.
  const imageHtml=(src,alt='图片')=>{
    try{const url=new URL(src,location.href);if(url.origin!==location.origin || !['http:','https:'].includes(url.protocol) || url.username || url.password)return escape(alt);
      return '<img src="'+escape(url.href)+'" alt="'+escape(alt)+'">';
    }catch(_){return escape(alt);}
  };
  let math=[];
  const mathSlot=(text,display)=>{const index=math.push({text,display})-1;return '<'+(display?'div':'span')+' class="agent-math-slot-'+index+'"></'+(display?'div':'span')+'>';};
  const safeHtml=text=>String(text).split(/(\\?<\/?(?:details|summary)(?:\s+open)?\s*>)/ig).map(part=>/^\\?<\/?(?:details|summary)(?:\s+open)?\s*>$/i.test(part)?part.replace(/^\\/,''):escape(part)).join('');
  const parser = new marked.Marked({gfm:true,breaks:false,renderer:{
    html(token){
      if(/^\s*<img\b[^>]*>\s*$/i.test(token.text)){
        const doc=new DOMParser().parseFromString(token.text,'text/html'),img=doc.body.firstElementChild;
        if(img?.tagName==='IMG')return imageHtml(img.getAttribute('src') || '',img.getAttribute('alt') || '图片');
      }
      return safeHtml(token.text);
    },
    image(token){return imageHtml(token.href,token.text || '图片');},
  },extensions:[{
    name:'safeDetails',level:'block',start(source){const index=source.search(/\\?<details(?:\s+open)?\s*>/i);return index<0?undefined:index;},
    tokenizer(source){
      const opening=/^\\?<details(\s+open)?\s*>\s*\\?<summary\s*>/i.exec(source);if(!opening)return;
      const summaryEnd=/\\?<\/summary\s*>/i.exec(source.slice(opening[0].length));if(!summaryEnd)return;
      const titleEnd=opening[0].length+summaryEnd.index,bodyStart=titleEnd+summaryEnd[0].length;
      const tags=/\\?<\/?details(?:\s+open)?\s*>/ig;tags.lastIndex=bodyStart;let depth=1,closing;
      while((closing=tags.exec(source))){depth+=/<\//.test(closing[0])?-1:1;if(depth===0)break;}
      if(depth!==0 || !closing)return;
      return {type:'safeDetails',raw:source.slice(0,tags.lastIndex),open:!!opening[1],title:this.lexer.inlineTokens(source.slice(opening[0].length,titleEnd)),tokens:this.lexer.blockTokens(source.slice(bodyStart,closing.index))};
    },
    renderer(token){return '<details'+(token.open?' open':'')+'><summary>'+this.parser.parseInline(token.title)+'</summary>'+this.parser.parse(token.tokens)+'</details>';},
  },{
    name:'blockMath',level:'block',start(source){const index=source.search(/\$\$|\\\[/);return index<0?undefined:index;},
    tokenizer(source){const match=/^\$\$([\s\S]+?)\$\$(?:[ \t]*\n)?/.exec(source) || /^\\\[([\s\S]+?)\\\](?:[ \t]*\n)?/.exec(source);if(match)return {type:'blockMath',raw:match[0],text:match[1]};},
    renderer(token){return mathSlot(token.text,true);},
  },{
    name:'inlineMath',level:'inline',start(source){const index=source.search(/\$|\\\(/);return index<0?undefined:index;},
    tokenizer(source){const match=/^\$(?!\$|\s)((?:\\.|[^$\n])+?\S|[^$\s])\$(?!\$)/.exec(source) || /^\\\(([\s\S]+?)\\\)/.exec(source);if(match)return {type:'inlineMath',raw:match[0],text:match[1]};},
    renderer(token){return mathSlot(token.text,false);},
  }]});
  const allowedTags=['p','br','h1','h2','h3','h4','h5','h6','strong','em','del','blockquote','ul','ol','li','pre','code','hr','a','table','thead','tbody','tr','th','td','details','summary','span','div','img'];
  async function copy(text){
    if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(text);return;}
    const active=document.activeElement,input=document.createElement('textarea');input.value=text;input.style.cssText='position:fixed;left:-10000px;top:0';input.setAttribute('readonly','');document.body.append(input);input.select();
    try{if(!document.execCommand('copy'))throw new Error('复制失败');}finally{input.remove();active?.focus();}
  }
  function codeBlock(pre,previous){
    const code=pre.querySelector('code');if(!code)return pre;
    const source=code.textContent,token=(code.className.match(/language-([^\s]+)/) || [,''])[1].toLowerCase();
    const language=/^[a-z0-9_+#.-]{1,32}$/.test(token)?token:'';
    if(previous?.source===source && previous.language===language)return previous.node;
    code.className='';
    let detected=language;
    if(source.length<=60000){
      try{
        const aliases={shell:'bash',console:'bash',sh:'bash'};const lang=aliases[language] || language;
        const result=hljs.getLanguage(lang)?hljs.highlight(source,{language:lang,ignoreIllegals:true}):!language && source.length<=12000?hljs.highlightAuto(source,['javascript','typescript','python','java','bash','json','sql','xml','css']):null;
        if(result){code.innerHTML=DOMPurify.sanitize(result.value,{ALLOWED_TAGS:['span'],ALLOWED_ATTR:['class'],ALLOW_DATA_ATTR:false,ALLOW_ARIA_ATTR:false});detected=language || result.language || '';}
      }catch(_){code.textContent=source;}
    }
    code.classList.add('hljs');
    const wrapper=document.createElement('div');wrapper.className='agent-code-block';
    if(language==='svg' && source.length<=1000000){
      const doc=new DOMParser().parseFromString(source,'image/svg+xml');
      if(!doc.querySelector('parsererror') && doc.documentElement.localName==='svg' && doc.documentElement.namespaceURI==='http://www.w3.org/2000/svg'){
        const clean=DOMPurify.sanitize(source,{USE_PROFILES:{svg:true,svgFilters:true},FORBID_TAGS:['foreignObject','script','style','image','use','animate','animateMotion','animateTransform','set'],FORBID_ATTR:['href','xlink:href','style']});
        const preview=document.createElement('img');preview.alt='SVG 预览';preview.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(clean);
        preview.style.cssText='display:block;max-width:100%;height:auto;max-height:640px;margin:12px auto';
        wrapper.append(preview);
      }
    }
    const header=document.createElement('div');header.className='agent-code-header';
    const label=document.createElement('span');label.textContent=detected || '纯文本';
    const button=document.createElement('button');button.type='button';button.className='agent-code-copy';
    const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');
    for(const [name,value] of Object.entries({class:'agent-copy-icon',viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.7','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))icon.setAttribute(name,value);
    const shape=document.createElementNS(icon.namespaceURI,'path');icon.append(shape);
    const feedback=document.createElement('span');feedback.className='sr-only';feedback.setAttribute('aria-live','polite');button.append(icon,feedback);
    const setState=state=>{const text=state==='copied'?'已复制':state==='failed'?'复制失败，请手动选择':'复制代码';button.title=text;button.setAttribute('aria-label',text);feedback.textContent=text;button.dataset.state=state;shape.setAttribute('d',state==='copied'?'m5 12 4 4L19 6':state==='failed'?'m6 6 12 12M6 18 18 6':'M9 8V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-4M4 8h10a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z');};
    setState('copy');
    button.onclick=async()=>{button.disabled=true;try{await copy(source);setState('copied');}catch(_){setState('failed');}finally{button.disabled=false;setTimeout(()=>setState('copy'),1800);}};
    header.append(label,button);wrapper.append(header);wrapper._pre=pre;
    if(previous)pre.scrollLeft=previous.node.querySelector('pre')?.scrollLeft || 0;
    wrapper._codeSnapshot={source,language,node:wrapper};return wrapper;
  }
  // Patch sanitized markup in place so streaming tokens do not reload existing images.
  function reconcile(parent,next){
    let current=parent.firstChild;
    for(const incoming of Array.from(next.childNodes)){
      if(current===incoming){current=current.nextSibling;continue;}
      if(incoming._codeSnapshot || incoming.dataset?.projectImage){parent.insertBefore(incoming,current);continue;}
      if(current && !current._codeSnapshot && !current.dataset?.projectImage && current.nodeType===incoming.nodeType && current.nodeName===incoming.nodeName){
        if(current.nodeType===Node.TEXT_NODE){current.nodeValue=incoming.nodeValue;}
        else if(current.nodeType===Node.ELEMENT_NODE){
          for(const attr of Array.from(current.attributes))if(!incoming.hasAttribute(attr.name))current.removeAttribute(attr.name);
          for(const attr of Array.from(incoming.attributes))if(current.getAttribute(attr.name)!==attr.value)current.setAttribute(attr.name,attr.value);
          reconcile(current,incoming);
        }
        current=current.nextSibling;
      }else parent.insertBefore(incoming,current);
    }
    while(current){const next=current.nextSibling;current.remove();current=next;}
  }
  function render(body,source,markdown=true,loadProjectImage=null){
    if(body._source===source && body._markdown===markdown)return;
    body._source=source;body._markdown=markdown;
    body.classList.toggle('agent-markdown',markdown);
    if(!markdown){body.textContent=source;return;}
    const previous=Array.from(body.querySelectorAll('.agent-code-block')).map(node=>node._codeSnapshot);
    const figures=new Map(Array.from(body.querySelectorAll('figure[data-project-image]')).map(node=>[node.dataset.projectImage,node]));
    const expanded=Array.from(body.querySelectorAll('details')).map(node=>({title:node.querySelector('summary')?.textContent,open:node.open}));
    try{
      math=[];
      const stage=document.createElement('div');
      stage.innerHTML=DOMPurify.sanitize(parser.parse(source),{ALLOWED_TAGS:allowedTags,ALLOWED_ATTR:['href','title','class','start','align','open','src','alt'],ALLOW_DATA_ATTR:false,ALLOW_ARIA_ATTR:false});
      for(const img of stage.querySelectorAll('img')){img.style.cssText='max-width:100%;height:auto';img.loading='lazy';}
      for(const link of stage.querySelectorAll('a')){
        const href=link.getAttribute('href') || '';
        try{if(!['http:','https:','mailto:'].includes(new URL(href,location.href).protocol))link.removeAttribute('href');}catch(_){link.removeAttribute('href');}
        link.target='_blank';link.rel='noopener noreferrer';
      }
      Array.from(stage.querySelectorAll('pre')).forEach((pre,index)=>{const block=codeBlock(pre,previous[index]);if(block!==pre){pre.replaceWith(block);if(block._pre){block.append(block._pre);delete block._pre;}}});
      for(const slot of stage.querySelectorAll('[class^="agent-math-slot-"]')){
        const index=Number(slot.className.slice('agent-math-slot-'.length)),formula=math[index];if(!formula)continue;
        slot.className=formula.display?'agent-math-block':'agent-math-inline';
        katex.render(formula.text,slot,{displayMode:formula.display,throwOnError:false,trust:false,maxExpand:1000,maxSize:20,strict:'ignore',macros:{}});
      }
      Array.from(stage.querySelectorAll('details')).forEach((node,index)=>{if(expanded[index]?.title===node.querySelector('summary')?.textContent)node.open=expanded[index].open;});
      if(loadProjectImage){
        const paths=new Set();
        for(const ref of stage.querySelectorAll('code,a')){
          if(ref.closest('pre'))continue;
          const path=(ref.tagName==='A'?ref.getAttribute('href'):ref.textContent) || '';
          if(/^resources\/(?:[\p{L}\p{N}_. -]+\/)*[\p{L}\p{N}_. -]+\.svg$/iu.test(path) && !path.split('/').some(p=>p==='.'||p==='..'))paths.add(path);
        }
        for(const path of Array.from(paths).slice(0,8)){
          const existing=figures.get(path);if(existing){stage.append(existing);continue;}
          const figure=document.createElement('figure'),caption=document.createElement('figcaption');figure.dataset.projectImage=path;caption.textContent=path;figure.append(caption);stage.append(figure);
          Promise.resolve().then(()=>loadProjectImage(path)).then(data=>{
            if(!body.contains(figure) || data.mimeType!=='image/svg+xml')return;
            const svg=new TextDecoder().decode(Uint8Array.from(atob(data.data),c=>c.charCodeAt(0)));
            const doc=new DOMParser().parseFromString(svg,'image/svg+xml');
            if(doc.querySelector('parsererror') || doc.documentElement.localName!=='svg')throw new Error('Invalid SVG');
            const clean=DOMPurify.sanitize(svg,{USE_PROFILES:{svg:true,svgFilters:true},FORBID_TAGS:['foreignObject','script','style','image','use','animate','animateMotion','animateTransform','set'],FORBID_ATTR:['href','xlink:href','style']});
            const img=document.createElement('img');img.alt=path;img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(clean);img.style.cssText='display:block;max-width:100%;height:auto;max-height:640px;margin:auto';figure.prepend(img);
          }).catch(()=>{if(body.contains(figure))caption.textContent=path+'（预览不可用）';});
        }
      }
      for(const table of stage.querySelectorAll('table')){const wrapper=document.createElement('div');wrapper.className='agent-markdown-table';table.replaceWith(wrapper);wrapper.append(table);}
      reconcile(body,stage);
    }catch(_){body.textContent=source;}
  }
  window.keeperMarkdown={render};
})();
