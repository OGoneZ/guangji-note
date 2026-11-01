'use strict';
// Prototype-only adapter. Production uses Radix Select with onValueChange.
(()=>{
  let active=null;
  const descriptions={density:{comfortable:'大封面与宽松留白',compact:'在一屏内查看更多收藏'},'reading-size':{normal:'适合常规阅读',large:'更舒适的大字号'},quality:{'720p':'节省空间，优先流畅','1080p':'清晰度与空间的平衡','原始画质':'保留来源可获取的最高质量'}};
  function close(restore=false){if(!active)return;const previous=active;active=null;previous.menu.remove();previous.trigger.setAttribute('aria-expanded','false');previous.trigger.removeAttribute('aria-activedescendant');if(restore&&previous.trigger.isConnected)previous.trigger.focus();}
  function enhance(root){root.querySelectorAll('select:not([data-customized])').forEach(select=>{
    select.dataset.customized='true';select.classList.add('select-native');select.tabIndex=-1;select.setAttribute('aria-hidden','true');
    const wrapper=document.createElement('div');wrapper.className='select-field';select.before(wrapper);wrapper.append(select);
    const trigger=document.createElement('button');trigger.type='button';trigger.className='select-trigger';trigger.dataset.selectFor=select.id;trigger.id=select.id+'-trigger';trigger.setAttribute('role','combobox');trigger.setAttribute('aria-haspopup','listbox');trigger.setAttribute('aria-expanded','false');trigger.setAttribute('aria-controls',select.id+'-menu');
    const label=select.getAttribute('aria-label')||document.querySelector(`label[for="${select.id}"]`)?.textContent||'选择选项';trigger.setAttribute('aria-label',label);
    const text=document.createElement('span');text.className='select-value';const arrow=document.createElementNS('http://www.w3.org/2000/svg','svg');arrow.setAttribute('viewBox','0 0 24 24');arrow.setAttribute('aria-hidden','true');const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d','m7 10 5 5 5-5');arrow.append(path);trigger.append(text,arrow);wrapper.append(trigger);
    const sync=()=>{text.textContent=select.selectedOptions[0]?.textContent||'请选择';trigger.disabled=select.disabled;};sync();select.addEventListener('change',sync);
    trigger.addEventListener('click',()=>active?.trigger===trigger?close(true):open(select,trigger));
    trigger.addEventListener('keydown',event=>{
      if(event.key==='Escape'){if(active){event.preventDefault();event.stopPropagation();close(true);}return;}
      if(event.key==='Tab'){close();return;}
      if(['ArrowDown','ArrowUp','Enter',' ','Home','End'].includes(event.key)){event.preventDefault();event.stopPropagation();if(!active||active.trigger!==trigger){open(select,trigger);if(event.key==='Enter'||event.key===' ')return;}
        if(event.key==='Enter'||event.key===' '){choose(active.index);return;}
        if(event.key==='Home')highlight(0);else if(event.key==='End')highlight(active.options.length-1);else highlight((active.index+(event.key==='ArrowUp'?-1:1)+active.options.length)%active.options.length);
      }else if(event.key.length===1&&!event.metaKey&&!event.ctrlKey&&active?.trigger===trigger){const index=active.options.findIndex(option=>option.textContent.toLowerCase().startsWith(event.key.toLowerCase()));if(index>=0)highlight(index);}
    });
  });}
  function open(select,trigger){close();const menu=document.createElement('div');menu.className='select-menu';menu.id=select.id+'-menu';menu.setAttribute('role','listbox');menu.setAttribute('aria-label',trigger.getAttribute('aria-label'));const options=[...select.options].filter(option=>!option.disabled);if(!options.length)return;
    const caption=document.createElement('div');caption.className='select-caption';caption.textContent=trigger.getAttribute('aria-label');menu.append(caption);
    active={select,trigger,menu,options,index:Math.max(0,options.findIndex(o=>o.selected))};
    options.forEach((option,index)=>{const row=document.createElement('div');row.className='select-option';row.id=menu.id+'-'+index;row.setAttribute('role','option');row.setAttribute('aria-selected',String(option.selected));const copy=document.createElement('div');const title=document.createElement('span');title.textContent=option.textContent;copy.append(title);const description=descriptions[select.id]?.[option.value];if(description){const small=document.createElement('small');small.textContent=description;copy.append(small);}const check=document.createElement('span');check.className='select-check';check.textContent='✓';check.setAttribute('aria-hidden','true');row.append(copy,check);row.addEventListener('pointerenter',()=>highlight(index));row.addEventListener('pointerdown',e=>e.preventDefault());row.addEventListener('click',()=>choose(index));menu.append(row);});
    (select.closest('dialog')||document.body).append(menu);trigger.setAttribute('aria-expanded','true');highlight(active.index);position();trigger.focus();
  }
  function position(){if(!active)return;const rect=active.trigger.getBoundingClientRect();const menu=active.menu;const width=Math.min(Math.max(rect.width,210),innerWidth-24);menu.style.width=width+'px';menu.style.maxHeight=Math.min(320,innerHeight-28)+'px';const height=menu.getBoundingClientRect().height;const left=Math.min(Math.max(12,rect.left),innerWidth-width-12);const top=rect.bottom+height+8<=innerHeight?rect.bottom+6:Math.max(12,rect.top-height-6);menu.style.left=left+'px';menu.style.top=top+'px';}
  function highlight(index){if(!active)return;active.index=index;active.menu.querySelectorAll('.select-option').forEach((row,i)=>row.classList.toggle('highlighted',index===i));active.trigger.setAttribute('aria-activedescendant',active.menu.id+'-'+index);const row=active.menu.querySelectorAll('.select-option')[index];if(row){const top=row.offsetTop;const bottom=top+row.offsetHeight;if(top<active.menu.scrollTop)active.menu.scrollTop=top;if(bottom>active.menu.scrollTop+active.menu.clientHeight)active.menu.scrollTop=bottom-active.menu.clientHeight;}}
  function choose(index){if(!active)return;const {select,options,trigger}=active;select.value=options[index].value;close();select.dispatchEvent(new Event('change',{bubbles:true}));requestAnimationFrame(()=>document.getElementById(trigger.id)?.focus());}
  document.addEventListener('pointerdown',event=>{if(active&&!active.menu.contains(event.target)&&!active.trigger.contains(event.target))close();});
  document.addEventListener('keydown',event=>{if(active&&event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();close(true);}},true);
  document.addEventListener('click',event=>{const label=event.target.closest('label[for]');if(label){const trigger=document.getElementById(label.htmlFor+'-trigger');if(trigger){event.preventDefault();trigger.focus();}}});
  window.addEventListener('resize',position);window.addEventListener('scroll',position,true);
  document.querySelectorAll('dialog').forEach(dialog=>dialog.addEventListener('close',()=>close()));
  const observer=new MutationObserver(()=>{if(active&&!active.trigger.isConnected)close();enhance(document);});observer.observe(document.body,{subtree:true,childList:true});enhance(document);
})();
