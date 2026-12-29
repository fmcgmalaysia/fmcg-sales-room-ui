(function (host) {
  'use strict';
  const integer=value=>Number.isSafeInteger(value)&&value>=0;
  const text=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const quantity=value=>integer(value)?value.toLocaleString('en-MY'):'—';
  const sum=(rows,key)=>rows.every(row=>integer(row[key]))?rows.reduce((total,row)=>total+row[key],0):null;
  const need=row=>[row.requested,row.allocated,row.incoming,row.loaded].every(integer)&&
    row.allocated+row.incoming+row.loaded<=row.requested?row.requested-row.allocated-row.incoming-row.loaded:null;
  const hasDesk=row=>integer(row.desk)&&row.desk>0&&row.pending!==true;
  const hasSource=row=>row.allocated>0||row.openingActions?.available>0||
    (row.sources??[]).some(source=>source.available>0||
      (source.kind==='INCOMING_PO'&&source.issued===true&&source.remaining>0));
  const canWork=row=>hasDesk(row)&&integer(row.requested)&&integer(row.loaded)&&
    row.requested>row.loaded&&hasSource(row);
  const sortRank=row=>row.sortId!=null&&String(row.sortId).trim()!==''&&
    Number.isFinite(Number(row.sortId))?Number(row.sortId):Infinity;
  const byProduct=(a,b)=>sortRank(a)-sortRank(b);
  const customerKey=row=>String(row.customerId??row.customer??'');
  const sourceActions=row=>{
    const actions=(row?.sources??[]).filter(source=>source.actions).map(source=>({...source.actions,
      sourceId:source.id,kind:source.kind,label:source.label}));
    if(row?.openingActions&&!actions.some(source=>source.sourceId===row.openingActions.sourceId)){
      actions.push({...row.openingActions,kind:'OPENING_STOCK',label:'Ready Stock'});
    }
    return actions.filter(source=>source.sourceId&&integer(source.version)&&
      (source.available>0||source.releasable>0));
  };

  host.mountAllocationWorkspace=function(root,model,state={}){
    const rows=Array.isArray(model?.lines)?model.lines:[];
    const work=rows.filter(canWork);
    const completed=rows.filter(row=>hasDesk(row)&&integer(row.requested)&&row.requested>0&&row.loaded===row.requested);
    const scope=state.history?completed:work;
    const customers=new Map(scope.map(row=>[customerKey(row),row.customer]));
    const customer=customers.has(state.customer)?state.customer:'';
    const query=(state.query??'').toLowerCase().trim();
    const shown=scope.filter(row=>(!customer||customerKey(row)===customer)&&
      (!query||[row.name,row.barcode,row.customer,row.desk].some(value=>String(value??'').toLowerCase().includes(query))));
    const groups=new Map();
    for(const row of shown){
      const key=customerKey(row);
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(row);
    }
    const selected=shown.find(row=>row.taskId===state.selected);
    const actions=sourceActions(selected);
    const job=state.job;
    const controls=source=>!state.history&&state.service?.canWrite?.(source)&&selected.canEdit?
      '<form class="al-actions" data-allocation-source="'+text(source.sourceId)+'"><label>Action<select name="action">'+
      (source.available>0?'<option value="ALLOCATE">'+(source.kind==='INCOMING_PO'?'Preallocate incoming':'Allocate stock')+'</option>':'')+
      (source.releasable>0?'<option value="RELEASE">Release allocation</option>':'')+'</select></label>'+
      '<label>Cartons<input name="quantity" type="number" min="1" step="1" required></label>'+
      '<button type="submit"'+(job?' disabled':'')+'>Save allocation</button></form>':'';
    const note=!model?'Allocation is not connected for this company.':
      state.history?'No fully loaded lines in this view.':'No allocation tasks match this view.';
    const metric=(label,value)=>'<div><span>'+label+'</span><strong>'+quantity(value)+'</strong><small> CTN</small></div>';
    const rowView=row=>{
      const missing=need(row), active=row===selected;
      const cells=[row.requested,row.allocated,row.incoming,missing];
      return '<tr class="'+(active?'selected':'')+'"><td><button class="al-product" type="button" data-allocation-task="'+text(row.taskId)+'" aria-pressed="'+active+'">'+
        '<strong>'+text(row.name)+'</strong><small>'+text(row.barcode)+' · '+text(row.customer)+' · Desk '+text(row.desk)+'</small></button></td>'+
        cells.map((value,i)=>'<td'+(i===3&&value>0?' class="al-open"':'')+'>'+quantity(value)+'</td>').join('')+'</tr>';
    };
    const detail=selected?
      '<h2>'+text(selected.name)+'</h2><p class="al-sub">'+text(selected.barcode)+' · '+text(selected.customer)+' · Desk '+text(selected.desk)+'</p>'+
      '<dl><dt>Allocated stock</dt><dd>'+quantity(selected.allocated)+' CTN</dd><dt>Incoming allocated</dt><dd>'+quantity(selected.incoming)+
      ' CTN</dd><dt>Packed</dt><dd>'+quantity(selected.packed)+' CTN</dd><dt>Loaded</dt><dd>'+quantity(selected.loaded)+' CTN</dd></dl>'+
      '<h3>Allocation sources</h3>'+
      (Array.isArray(selected.sources)&&selected.sources.length?'<ul class="al-sources">'+selected.sources.map(source=>
        '<li><span>'+(source.issued===true&&source.po&&state.service?.openPo?
          '<button class="al-po" type="button" data-allocation-po="'+text(source.po)+'">'+text(source.po)+'</button>':
          text(source.label))+'</span><strong>'+quantity(source.quantity)+' CTN</strong></li>').join('')+'</ul>':
        '<p class="al-sub">'+text(selected.po||'No confirmed allocation source.')+'</p>')+
      (state.history?'':actions.map(source=>'<section class="al-source-action"><h3>'+text(source.label)+'</h3>'+
        controls(source)+'</section>').join(''))+
      (!state.history&&!actions.some(source=>selected.canEdit&&state.service?.canWrite?.(source))?
        '<p class="al-warning" role="status">Allocation changes are unavailable for this line.</p>':''):
      '<p class="al-sub">Select a product to view its sources.</p>';
    root.innerHTML='<section class="al-workspace" aria-label="Allocation"><header class="al-heading"><h1>Allocation</h1>'+
      '<label class="al-customer"><span class="al-sr">Customer</span><select data-allocation-customer>'+
      '<option value="">ALL CUSTOMERS</option>'+[...customers].sort((a,b)=>String(a[1]).localeCompare(String(b[1])))
        .map(([id,name])=>'<option value="'+text(id)+'"'+(id===customer?' selected':'')+'>'+text(name)+'</option>').join('')+
      '</select></label>'+
      '<label class="al-search"><span class="al-sr">Search allocation</span><input type="search" placeholder="Search product, barcode or customer" value="'+text(state.query??'')+'"></label></header>'+
      '<div class="al-metrics">'+metric('Requested',sum(work,'requested'))+metric('Allocated stock',sum(work,'allocated'))+
      metric('Incoming allocated',sum(work,'incoming'))+metric('Uncovered',sum(work.map(row=>({remaining:need(row)})),'remaining'))+'</div>'+
      '<div class="al-split"><section class="al-list" aria-label="Allocation tasks"><div class="al-tabs">'+
      '<button type="button" data-allocation-history="false" aria-pressed="'+!state.history+'">Work queue <span>'+work.length+'</span></button>'+
      '<button type="button" data-allocation-history="true" aria-pressed="'+!!state.history+'">Loaded history <span>'+completed.length+'</span></button></div>'+
      (shown.length?[...groups].map(([id,lines])=>{
        const expanded=id===state.expandedCustomer||Boolean(customer)||Boolean(query);
        return '<section class="al-customer-group"><button type="button" data-allocation-customer-group="'+text(id)+
          '" aria-expanded="'+expanded+'"><strong>'+text(lines[0].customer)+'</strong><span>'+lines.length+' products</span></button>'+
          (expanded?'<div class="al-scroll"><table><thead><tr><th>Product and Desk</th><th>Requested</th><th>Stock</th><th>Incoming allocated</th><th>Uncovered</th></tr></thead><tbody>'+
            lines.slice().sort(byProduct).map(rowView).join('')+'</tbody></table></div>':'')+'</section>';
      }).join(''):'<p class="al-empty" role="status">'+note+'</p>')+
      '</section><aside class="al-detail" aria-label="Selected allocation">'+detail+'</aside></div></section>';
    const status=document.createElement('p');
    status.className='al-feedback';
    status.setAttribute('role','status');
    status.textContent=job?'Checking original allocation. Ref '+job.ref:state.feedback??'';
    const detailPanel=root.querySelector('.al-detail');
    if(status.textContent)detailPanel.append(status);
    async function finish(result,attempt){
      if(state.job!==attempt)return;
      const company=model?.company??state.company;
      if(result?.requestId===attempt.ref&&result?.company===company&&result.ok===true){
        let next;
        try{next=await state.service.refresh(attempt.ref,result.version);}catch{}
        if(state.job!==attempt)return;
        if(!next){
          attempt.checking=false;
          state.feedback='Allocation saved. Check the original Ref to refresh this line.';
          host.mountAllocationWorkspace(root,model,state);
          return;
        }
        state.job=null;
        state.service.clear?.();
        state.feedback='Allocation saved. Ref '+attempt.ref;
        host.mountAllocationWorkspace(root,next,state);
      }else if(result?.requestId===attempt.ref&&result?.company===company&&
        !result.pending&&(result.attemptNotStarted||result.status==='NOT_SAVED')){
        state.job=null;
        state.service.clear?.();
        state.feedback=(result.error||'Allocation was not saved.')+' Ref '+attempt.ref;
        host.mountAllocationWorkspace(root,model,state);
      }else{
        attempt.checking=false;
        host.mountAllocationWorkspace(root,model,state);
      }
    }
    if(job&&state.service){
      const check=document.createElement('button');
      check.type='button';check.className='al-check';check.textContent='Check original save';check.disabled=job.checking;
      detailPanel.append(check);
      check.addEventListener('click',()=>{
        if(job.checking)return;
        job.checking=true;check.disabled=true;
        state.service.check(job.ref).then(result=>finish(result,job),()=>finish(null,job));
      });
    }
    for(const form of root.querySelectorAll('.al-actions'))form.addEventListener('submit',event=>{
      event.preventDefault();
      if(state.job)return;
      const writable=actions.find(source=>source.sourceId===form.dataset.allocationSource);
      if(!writable||!state.service.canWrite(writable))return;
      const fields=new FormData(event.currentTarget),action=fields.get('action'),amount=Number(fields.get('quantity'));
      const cap=action==='ALLOCATE'?writable.available:action==='RELEASE'?writable.releasable:0;
      if(!integer(amount)||amount<1||!integer(cap)||amount>cap){
        state.feedback='Enter a quantity between 1 and '+quantity(cap)+' CTN.';
        host.mountAllocationWorkspace(root,model,state);return;
      }
      const attempt={ref:crypto.randomUUID(),checking:true};
      state.job=attempt;
      const input={action,taskId:selected.taskId,sourceId:writable.sourceId,quantity:amount,version:writable.version};
      host.mountAllocationWorkspace(root,model,state);
      Promise.resolve().then(()=>state.service.save(attempt.ref,input))
        .then(result=>finish(result,attempt),()=>finish(null,attempt));
    });
    root.querySelector('[data-allocation-customer]')?.addEventListener('change',event=>{
      state.customer=event.target.value;
      state.selected=null;
      host.mountAllocationWorkspace(root,model,state);
      root.querySelector('[data-allocation-customer]')?.focus();
    });
    for(const button of root.querySelectorAll('[data-allocation-customer-group]')){
      button.addEventListener('click',()=>{
        const key=button.dataset.allocationCustomerGroup;
        state.expandedCustomer=state.expandedCustomer===key?'':key;
        state.selected=null;
        host.mountAllocationWorkspace(root,model,state);
        [...root.querySelectorAll('[data-allocation-customer-group]')].find(control=>
          control.dataset.allocationCustomerGroup===key)?.focus();
      });
    }
    for(const button of root.querySelectorAll('[data-allocation-po]')){
      button.addEventListener('click',()=>state.service.openPo(button.dataset.allocationPo));
    }
    root.querySelector('[type="search"]')?.addEventListener('input',event=>{
      state.query=event.target.value;
      host.mountAllocationWorkspace(root,model,state);
      const search=root.querySelector('[type="search"]');
      search.focus();
    });
    for(const control of root.querySelectorAll('[data-allocation-task],[data-allocation-history]')){
      control.addEventListener('click',()=>{
        if(Object.hasOwn(control.dataset,'allocationTask'))state.selected=control.dataset.allocationTask;
        else state.history=control.dataset.allocationHistory==='true';
        const selector=Object.hasOwn(control.dataset,'allocationTask')?'[data-allocation-task]':'[data-allocation-history]';
        const value=control.dataset.allocationTask??control.dataset.allocationHistory;
        host.mountAllocationWorkspace(root,model,state);
        [...root.querySelectorAll(selector)].find(button=>
          (button.dataset.allocationTask??button.dataset.allocationHistory)===value)?.focus();
      });
    }
  };
})(window);
