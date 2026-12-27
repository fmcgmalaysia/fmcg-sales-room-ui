(() => {
  const purchaseApp=document.querySelector('body.purchase-shared-shell #app');
  if(purchaseApp){
    function showActiveNotices(){
      const table=purchaseApp.querySelector('table.active-order-table');
      const heading=table?.tHead?.rows?.[0];
      if(!heading||heading.cells.length<11)return;
      if(!heading.querySelector('.active-notice-heading')){
        const title=document.createElement('th');
        title.scope='col';title.textContent='Notice';title.className='active-notice-heading';
        heading.append(title);
        const widths=table.querySelector('colgroup');
        if(widths&&!widths.querySelector('.active-notice-col')){
          const width=document.createElement('col');width.className='active-notice-col';widths.append(width);
        }
      }
      for(const body of table.tBodies){
        for(const row of body.rows){
          if(row.cells.length<11)continue;
          const labels=[...row.querySelectorAll('[data-quantity-case][aria-label]')]
            .map(control=>control.getAttribute('aria-label'))
            .filter(label=>/^Receiving issue\b/.test(label));
          let cell=row.querySelector('.active-notice-cell');
          if(!cell){cell=row.insertCell();cell.className='active-notice-cell';}
          const notice=[...new Set(labels)].join(' · ');
          if(cell.textContent!==notice)cell.textContent=notice;
        }
      }
    }
    new MutationObserver(showActiveNotices).observe(purchaseApp,{childList:true,subtree:true});
    showActiveNotices();
  }
  const allowedParents=new Set(['https://ltpos.ai','https://www.ltpos.ai','https://fmcg999.wixstudio.com','https://fmcg999.wixsite.com']);
  const origin=document.referrer?new URL(document.referrer).origin:null;
  let current;
  function mount(root,company,save,openTask){
    const panel=document.createElement('section');
    panel.className='panel allocation-guided';
    panel.style.minHeight='0';
    const heading=document.createElement('h2');
    heading.textContent='Allocation';
    const content=document.createElement('div');
    content.setAttribute('role','status');
    const layout=document.createElement('div');
    layout.style.cssText='display:grid;gap:10px;align-items:start';
    const navigation=document.createElement('nav');
    navigation.setAttribute('aria-label','Allocation views');
    navigation.style.cssText='display:flex;flex-wrap:wrap;gap:8px';
    panel.append(heading,layout);
    layout.append(navigation,content);
    root.replaceChildren(panel);
    if(!allowedParents.has(origin)){
      content.textContent='Allocation workspace is unavailable.';
      return;
    }
    const state={content,company,save,openTask,
      preferredDemand:current?.company===company?current.preferredDemand:null,
      byCustomer:current?.company===company?current.byCustomer:true};
    current=state;
    function ask(cursor,selection={}){
      state.cursor=cursor;
      if(selection.demandId)state.preferredDemand=selection.demandId;
      state.requestId=crypto.randomUUID();
      content.textContent='Loading allocation…';
      window.parent.postMessage({type:'PURCHASE_ALLOCATION_PAGE_REQUEST',requestId:state.requestId,company,cursor,...selection},origin);
    }
    state.ask=ask;
    const controls=[['By customer 按客户',true],['By product 按商品',false]].map(([label,byCustomer])=>{
      const control=document.createElement('button');
      control.type='button';
      control.textContent=label;
      control.setAttribute('aria-pressed',String(byCustomer));
      control.onclick=()=>{
        if(state.byCustomer===byCustomer)return;
        state.byCustomer=byCustomer;
        controls.forEach(([button,value])=>button.setAttribute('aria-pressed',String(value===byCustomer)));
        ask(null);
      };
      navigation.append(control);
      return [control,byCustomer];
    });
    ask(null);
  }
  window.addEventListener('message',event=>{
    const response=event.data;
    if(event.source!==window.parent||event.origin!==origin||!current?.content.isConnected||
      response?.type!=='PURCHASE_ALLOCATION_PAGE_RESULT'||response.requestId!==current.requestId||
      response.company!==current.company)return;
    const {content,ask}=current;
    if(!response.ok){
      content.textContent='Allocation could not be loaded. ';
      const retry=document.createElement('button');
      retry.textContent='Reload';
      retry.onclick=()=>ask(null);
      content.append(retry);
      return;
    }
    content.replaceChildren();
    const button=(label,run)=>{
      const control=document.createElement('button');
      control.type='button';control.className='btn';control.textContent=label;control.onclick=run;return control;
    };
    const text=(label,tag='p')=>{
      const node=document.createElement(tag);node.textContent=label;return node;
    };
    const selector=(options,label)=>{
      const select=document.createElement('select');
      select.setAttribute('aria-label',label);
      for(const {id,name} of options){
        const option=document.createElement('option');
        option.value=id;option.textContent=name;select.append(option);
      }
      return select;
    };
    const integer=()=>{
      const field=document.createElement('input');
      field.type='number';field.min='1';field.step='1';field.setAttribute('aria-label','Cartons');
      return field;
    };
    const save=response.page.writeAllowed===false?null:current.save;
    const items=response.page.items??[];
    const hasNumber=Number.isSafeInteger;
    const short=notice=>notice!=null&&(typeof notice==='object'?hasNumber(notice.remaining):/^short delivery/i.test(notice));
    const sourceNotices=(row,customer)=>(row.notices??[]).filter(notice=>!customer||typeof notice!=='object'||
      !notice.customer||notice.customer==='demand:'+customer.order+':'+customer.id+':'+customer.desk);
    const orderChange=notice=>['DEMAND_CHANGE_REQUESTED','ETD_CHANGED'].includes(notice?.type);
    const urgent=notice=>notice?.severity==='URGENT'||notice?.severity==='CRITICAL';
    const predicates={
      urgent:({row,customer})=>sourceNotices(row,customer).some(urgent),
      allocate:({row,customer})=>(customer?[customer]:row.customers??[]).some(c=>hasNumber(c.active)&&c.active>0),
      receipt:({row,customer})=>sourceNotices(row,customer).some(short),
      change:({row,customer})=>sourceNotices(row,customer).some(orderChange),
    };
    const toolbar=document.createElement('div');
    toolbar.className='guided-task-controls';
    toolbar.setAttribute('aria-label','Allocation tasks on this page');
    const taskControls=[];
    for(const [label,key] of [['Urgent','urgent'],['To Allocate','allocate'],['Short Receipt','receipt'],['Order Changes','change']]){
      const control=button(label,()=>{current.filter=key;paint();});
      control.className='btn';
      toolbar.append(control);
      taskControls.push([control,key]);
    }
    const board=document.createElement('div');
    board.className='guided-allocation-board';
    const list=document.createElement('section');
    const results=document.createElement('div');
    const task=document.createElement('aside');
    task.className='guided-current-task';
    task.setAttribute('aria-label','Current task');
    const style=text(`
      .guided-allocation-board{display:grid;grid-template-columns:minmax(0,1fr) clamp(300px,22vw,340px);gap:16px;align-items:start;padding:0 12px 12px}
      .guided-current-task{position:sticky;top:10px;padding:14px;background:#f4f8fc;border:1px solid #d1deed;border-radius:8px}
      .guided-current-task ol{padding-left:24px;display:grid;gap:12px}.guided-current-task li p{margin:4px 0}
      .guided-tools{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 12px 11px}
      .guided-task-controls,.guided-search{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
      .guided-task-controls .btn{display:flex;gap:6px;align-items:center;padding:5px 8px;white-space:nowrap}
      .guided-search{flex:1 1 400px}
      .guided-search input[type=search]{flex:1 1 240px;min-width:min(100%,220px);padding:7px 10px}
      .guided-count{display:inline-grid;place-items:center;min-width:22px;padding:0 5px;height:20px;border-radius:10px;background:#e6eef7;color:#17354d;font-weight:600}
      .guided-customer-toggle{list-style:none;display:flex;align-items:center;gap:9px}
      .guided-customer-toggle::-webkit-details-marker{display:none}
      .guided-customer-toggle::before{content:"▸";font-size:14px}
      details[open]>.guided-customer-toggle::before{content:"▾"}
      .guided-summary{flex:1;display:grid;grid-template-columns:minmax(125px,2fr) repeat(5,minmax(48px,1fr));gap:6px;align-items:center}
      .guided-summary small{display:block;font-size:10px;line-height:1.1}
      .guided-notice{margin:0;padding:3px 7px;border-radius:5px;background:#eff4f8;color:#294c64}
      .guided-notice.is-exception{background:#fff0f1;color:#a51926}
      .guided-source-facts{margin:6px 0;color:#294c64}
      @media(max-width:1199px){.guided-allocation-board{grid-template-columns:minmax(0,1fr)}.guided-current-task{position:static}}
      @media(max-width:620px){.guided-summary{display:flex;flex-wrap:wrap}.guided-summary>strong{flex-basis:100%}.guided-search input[type=search]{flex-basis:100%}}
    `,'style');
    const search=document.createElement('input');
    search.type='search';search.placeholder='Search customer, product or barcode';
    search.setAttribute('aria-label','Search Allocation');
    const free=document.createElement('input');
    free.type='checkbox';
    const freeLabel=text('Free stock only','label');freeLabel.prepend(free);
    const filters=document.createElement('div');filters.className='guided-search';filters.append(search,freeLabel);
    search.addEventListener('input',paint);free.addEventListener('change',paint);
    const previous=button('‹ Previous',()=>navigate(-1));
    const next=button('Next task ›',()=>navigate(1));
    filters.append(previous,next);
    const all=button('Show all lines',()=>{current.filter='';paint();});
    const listHeader=text('Customer orders','h3');
    listHeader.append(all);
    list.append(listHeader,results);
    const tools=document.createElement('div');tools.className='guided-tools';tools.append(toolbar,filters);
    board.append(list,task);content.append(style,tools,board);
    let visibleLines=[],taskIndex=0;
    function navigate(delta){
      const index=taskIndex+delta;
      if(index>=0&&index<visibleLines.length)showTask(visibleLines[index],index,visibleLines.length);
    }
    const cartons=value=>hasNumber(value)?`${value} CTN`:'—';
    function showTask(line,index,total){
      taskIndex=index;
      previous.disabled=index===0;
      next.disabled=index+1>=total;
      task.replaceChildren(text('Current task','h3'));
      if(!line){task.append(text('Select a customer order line to review its allocation.'));return;}
      const {row,customer}=line;
      const notices=sourceNotices(row,customer);
      const shortage=notices.find(short);
      const change=notices.find(orderChange);
      const title=shortage?'Short receipt':change?'Order change':'Allocation';
      task.append(text(`${title} · ${index+1}/${total}`,'strong'),
        text([customer?.name,customer?.order,customer?.loadingDate].filter(Boolean).join(' · ')),
        text(row.name??row.sku,'h4'));
      const steps=document.createElement('ol');
      const choices=shortage?'Confirm whether to keep waiting for the supplier or close the shortage.':
        change?'Review what can be released. Ask Warehouse about cartons already packed.':
        row.sources.length?'Review available stock and confirmed incoming sources separately.':'No available stock or confirmed incoming source in this record.';
      const outcome=shortage?'Check the remaining demand and any released preallocation.':
        change?'Check the confirmed change, unlocked quantities and remaining demand.':
        'Check the remaining gap after the Allocation receipt is confirmed.';
      for(const [label,message] of [
        ['Review the issue',`Required ${cartons(customer?.requested)} · Gap ${cartons(customer?.active)} · Packed ${cartons(customer?.packed)} · Loaded ${cartons(customer?.loaded)}`],
        ['Choose an action',choices],['Check the result',outcome]
      ]){
        const step=document.createElement('li');step.append(text(label,'strong'),text(message));steps.append(step);
      }
      if(!save)task.append(text('Read-only review','strong'));
      task.append(steps);
    }
    const tableFor=container=>{
      const wrap=document.createElement('div');
      wrap.style.overflowX='auto';
      const table=document.createElement('table');
      table.style.cssText='width:100%;min-width:790px;table-layout:auto;border-collapse:collapse';
      const header=document.createElement('tr');
      for(const label of ['Product / Barcode','Req','Stock','Ord','Gap','Pk / Ld','Free supply','Notice','Action']){
        const cell=text(label,'th');cell.scope='col';cell.style.cssText='padding:6px;background:#edf3f9;color:#15334b;white-space:nowrap;text-align:left';
        header.append(cell);
      }
      const thead=document.createElement('thead'),body=document.createElement('tbody');
      thead.append(header);table.append(thead,body);wrap.append(table);container.append(wrap);
      return body;
    };
    function paint(){
    results.replaceChildren();
    for(const [control,key] of taskControls){
      const pressed=(current.filter??'')===key;
      control.setAttribute('aria-pressed',String(pressed));
      control.className=pressed?'btn primary':'btn';
      const count=items.reduce((total,row)=>total+(row.customers??[]).filter(customer=>predicates[key]({row,customer})).length,0);
      const label=control.dataset.label??control.textContent;
      control.dataset.label=label;
      const badge=text(String(count),'span');badge.className='guided-count';
      control.replaceChildren(badge,text(label,'span'));
    }
    const term=search.value.trim().toLowerCase();
    const matches=({row,customer})=>(!current.filter||predicates[current.filter]({row,customer}))&&
      (!free.checked||(hasNumber(row.available)&&row.available>0))&&
      (!term||[row.name,row.sku,customer?.name].some(value=>String(value??'').toLowerCase().includes(term)));
    const byCustomer=new Map();
    for(const row of items)for(const customer of row.customers??[]){
      const key=customer.customerId??customer.id;
      if(!key)continue;
      if(!byCustomer.has(key))byCustomer.set(key,{name:customer.name,lines:[]});
      byCustomer.get(key).lines.push({row,customer});
    }
    const preferred=response.page.selection?.demandId??current.preferredDemand;
    const hasPreferred=[...byCustomer.values()].some(group=>group.lines.some(({customer})=>customer.id===preferred));
    const groups=current.byCustomer?[...byCustomer.values()].map(group=>{
      const node=document.createElement('details');
      const visible=group.lines.filter(matches);
      if(!visible.length)return null;
      node.className='panel';
      node.open=visible.some(({customer})=>customer.id===preferred)||
        Boolean(current.filter)||!hasPreferred&&results.children.length===0;
      const summary=document.createElement('summary');
      summary.className='guided-customer-toggle';
      summary.style.cssText='background:#e8eff5;color:#17354d;border:1px solid #c7d7e3;border-radius:6px 6px 0 0;padding:7px 10px;cursor:pointer;line-height:20px';
      const count=predicate=>group.lines.filter(predicate).length;
      const covered=count(({customer})=>hasNumber(customer.active)&&customer.active===0);
      const summaryGroup=text('','span');summaryGroup.className='guided-summary';
      summaryGroup.append(text(group.name||'Customer','strong'));
      for(const [label,amount] of [['Items',group.lines.length],['To allocate',count(predicates.allocate)],
        ['Covered',covered],['Short receipt',count(predicates.receipt)],['Changes',count(predicates.change)]]){
        const item=text('','span'),badge=text(String(amount),'span');
        badge.className='guided-count';item.append(text(label,'small'),badge);summaryGroup.append(item);
      }
      summary.append(summaryGroup);
      node.append(summary);
      results.append(node);
      return {lines:visible,container:tableFor(node)};
    }).filter(Boolean):[{container:tableFor(results),lines:items.map(row=>({row})).filter(matches)}];
    visibleLines=groups.flatMap(group=>group.lines);
    showTask(visibleLines[0],0,visibleLines.length);
    if(!visibleLines.length)results.append(text('No matching lines on this page'));
    for(const group of groups)for(const {row,customer} of group.lines){
      const block=document.createElement('tr');
      const cell=()=>{
        const result=document.createElement('td');
        result.style.cssText='padding:6px;border-bottom:1px solid #e0e8f1;vertical-align:top';
        block.append(result);
        return result;
      };
      const product=cell();
      product.append(text(row.name??row.sku,'strong'));
      if(row.sku&&row.sku!==row.name)product.append(text(row.sku,'small'));
      const tally=key=>{
        if(customer)return customer[key];
        const source=row.customers??[];
        return source.length&&source.every(c=>hasNumber(c[key]))?source.reduce((sum,c)=>sum+c[key],0):null;
      };
      const selection=response.page.selection;
      const selectedPacked=customer&&selection?.demandId===customer.id&&selection.next===null&&
        selection.items?.every(entry=>hasNumber(entry.packed))&&
        selection.items.reduce((sum,entry)=>sum+entry.qty,0)===customer.stockAllocated?
        selection.items.reduce((sum,entry)=>sum+entry.packed,0):null;
      for(const [label,quantity] of [['Requested',tally('requested')],['Stock allocated',tally('stockAllocated')],
        ['Ordering allocated',tally('orderingAllocated')],['Gap',tally('active')],
        ['Packed and loaded',[customer?customer.packed??selectedPacked:row.packed,customer?customer.loaded:row.loaded]],['Free Supply',row.available]]){
        const format=value=>hasNumber(value)?value:'—';
        const value=Array.isArray(quantity)?quantity.map(format).join(' / '):format(quantity);
        const capsule=text(String(value),'span');
        capsule.setAttribute('aria-label',label+' '+value);
        capsule.style.cssText='display:inline-grid;place-items:center;min-width:24px;height:19px;border-radius:9px;background:#eef4fb;color:#163756;font-size:11px;font-weight:600';
        cell().append(capsule);
      }
      const notices=cell(),action=cell();
      const guidedIndex=visibleLines.findIndex(line=>line.row===row&&line.customer===customer);
      action.append(button('◎ View 查看',()=>showTask({row,customer},guidedIndex,visibleLines.length)));
      if(save&&customer&&typeof current.openTask==='function')
        action.append(button('Open task 打开任务',()=>current.openTask(customer.id)));
      const fold=document.createElement('details');
      const detail=document.createElement('div');
      fold.append(text('Sources 来源','summary'),detail);
      fold.open=Boolean(response.page.selection&&(!customer||response.page.selection.demandId===customer.id)&&
        row.sources.some(source=>source.id===response.page.selection.poLineId));
      if(row.sources.length)action.append(fold);

      for(const source of row.sources){
        detail.append(text([source.po,source.qty+' CTN','RM '+(source.cost/100).toFixed(2)+' / CTN'].join(' · ')));
        if(save){
          const customers=row.customers.map(customer=>({id:customer.id,name:customer.name}));
          if(source.secondaryDemandId&&(source.primary||source.secondary)){
            const mapping=customers.filter(customer=>[source.primaryDemandId,source.secondaryDemandId].includes(customer.id));
            const from=selector(mapping,'Current ordering customer'),amount=integer();
            detail.append(text('Ordering preallocation '+(source.primary??0)+' · '+(source.secondary??0)),from,amount,
              button('Move ordering 调整预配',()=>save('ALLOCATE',{allocationType:'ORDERING',poLineId:source.id,
                version:row.version,demandId:from.value,target:mapping.find(customer=>customer.id!==from.value)?.id,
                quantity:Number(amount.value)})));
          }
          const owner=selector(customers,'Current customer');
          if(customer)owner.value=customer.id;
          const openSource=button('◎ View source 查看来源',()=>ask(current.cursor,{sku:row.sku,po:source.po,
            poLineId:source.id,demandId:owner.value}));
          openSource.setAttribute('aria-label','View source for '+(customer?.name??row.sku)+' · '+source.po);
          detail.append(owner,openSource);
          if(source.canAllocateAvailable===true){
            const amount=integer();
            detail.append(amount,button('Allocate available 分配现货',()=>{
              const quantity=Number(amount.value);
              if(!owner.value||!Number.isSafeInteger(quantity)||quantity<=0){amount.reportValidity();return;}
              save('ALLOCATE',{allocationType:'NEW_AVAILABLE',poLineId:source.id,version:row.version,
                demandId:owner.value,quantity});
            }));
          }

          const selected=response.page.selection;
          if(selected?.poLineId===source.id&&(!customer||selected.demandId===customer.id)){
            for(const entry of selected.items??[]){
              if(!Number.isSafeInteger(entry.packed)||entry.qty<=entry.packed){
                if(entry.qty===0)continue;
                detail.append(text(Number.isSafeInteger(entry.packed)?entry.qty+' CTN · Packed lock':'Packed status unavailable'));
                continue;
              }
              const destination=selector(customers.filter(customer=>customer.id!==selected.demandId),'Target customer');
              const qty=integer();qty.max=String(entry.qty-entry.packed);
              detail.append(text(entry.qty+' allocated · '+entry.packed+' packed'),destination,qty,
                button('Reallocate 调配',()=>{
                  const quantity=Number(qty.value);
                  if(!destination.value||!Number.isSafeInteger(quantity)||quantity<1||quantity>entry.qty-entry.packed){
                    qty.reportValidity();
                    return;
                  }
                  save('ALLOCATE',{poLineId:source.id,version:row.version,demandId:selected.demandId,
                    target:destination.value,allocationId:entry.id,quantity});
                }));
              if(response.page.canReleaseAllocation===true){
                detail.append(button('Release to source 退回原货源',()=>{
                  const quantity=Number(qty.value);
                  if(!Number.isSafeInteger(quantity)||quantity<1||quantity>entry.qty-entry.packed){
                    qty.reportValidity();
                    return;
                  }
                  save('ALLOCATE',{allocationType:'RELEASE',poLineId:source.id,version:row.version,
                    demandId:selected.demandId,allocationId:entry.id,quantity});
                }));
              }
            }
          }
        }
      }
      for(const notice of sourceNotices(row,customer)){
        const shortDelivery=typeof notice==='object'&&Number.isSafeInteger(notice.remaining);
        const label=typeof notice==='string'?notice:shortDelivery?'Short delivery · '+notice.remaining+' CTN':
          notice.type==='ALLOCATION_RELEASED'?'Released to source · '+notice.qty+' CTN':
          notice.message || String(notice.type??'Allocation update').replaceAll('_',' ');
        if(typeof notice==='string'&&/ · Received \d+ CTN · Allocated \d+ CTN · /.test(notice)){
          const sourceFact=text(label);sourceFact.className='guided-source-facts';detail.append(sourceFact);
          continue;
        }
        const element=text(label);
        element.className='guided-notice';
        if(short(notice)||urgent(notice)||notice?.type==='DEMAND_CHANGE_LOCKED')element.classList.add('is-exception');
        notices.append(element);
        if(!save||!shortDelivery)continue;
        const date=document.createElement('input');
        date.type='date';date.setAttribute('aria-label','Confirmed delivery date');date.value=notice.confirmedDate??'';
        const primary=integer();primary.min='0';primary.value=notice.primary??notice.releaseQty??0;
        const secondary=integer();secondary.min='0';secondary.value=notice.secondary??0;
        notices.append(date,button('Keep waiting 继续等',()=>save('SHORTAGE',{poLineId:notice.poLineId,version:row.version,
          resolution:'WAIT_SHORT',confirmedDate:date.value})),primary,secondary,
          button('Close shortage 不再等',()=>save('SHORTAGE',{poLineId:notice.poLineId,version:row.version,
            resolution:'CLOSE_SHORT',releaseQty:Number(primary.value),secondaryReleaseQty:Number(secondary.value)})));
      }
      group.container.append(block);
    }
    }
    paint();
    if(response.page.next){
      const more=document.createElement('button');
      more.textContent='Next products';
      more.onclick=()=>ask(response.page.next);
      content.append(more);
    }
  });
  window.purchaseAllocationS3={mount};
})();
