/* Shared Purchase Room / Active Orders presentation; mutations remain in app.js. */
(() => {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const number = value => Number.isFinite(value) ? value.toLocaleString('en-MY',{minimumFractionDigits:2,maximumFractionDigits:2}) : '—';
  const quantity = value => Number.isSafeInteger(value) ? value : '—';
  const labels = ['P.O. / 采购单','Documents / 文件核齐','Payment / 付款','Receiving / 收货','Allocation / 分货','Sales INV / 销售发票','Dispatch / 发货'];
  const localDay=value=>{if(!value||!Number.isFinite(Date.parse(value)))return '';return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));};
  const receivedDate=value=>{const day=localDay(value);return day?day.slice(8,10)+'-'+day.slice(5,7)+'-'+day.slice(2,4):'';};
  const sinceDetails=row=>{
    if(!localDay(row.masterReceivedAt))return '';
    const actor=String(row.submittedByName??'').trim();
    return actor?'<small class="task-received-actor" title="Submitted by Sales 销售提交人">by '+escape(actor)+'</small>':'';
  };
  const poLeadTime=(received,assigned)=>{const start=localDay(received),end=localDay(assigned);if(!start||!end||Date.parse(assigned)<Date.parse(received))return '';const days=(Date.parse(end+'T00:00:00Z')-Date.parse(start+'T00:00:00Z'))/86400000;return days===0?'Same day':'In '+days+(days===1?' Day':' Days');};
  const extraBadge=n=>'<span class="extra-stock-badge" role="img" aria-label="Extra purchased 额外采购 '+n+' CTN" title="Purchased above customer demand 采购超过客户需求；不代表当前可用库存"><svg viewBox="0 0 50 22" aria-hidden="true"><path d="M4 1h34l11 10-11 10H4a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3Z"/><circle cx="40" cy="11" r="1.7"/><text x="5" y="14.5">EXTRA</text></svg><b>'+n+'</b></span>';
  function sources(row,tasks) {const added=item=>(item.history||[]).find(event=>event.action==='PURCHASE_SOURCE_ADDED')?.time||'';return [row,...tasks.filter(item=>item.customerDemandTaskId===row.id).sort((a,b)=>added(a).localeCompare(added(b))||a.id.localeCompare(b.id))];}
  function cost(row){return row.procurement?.costing?.averageCostCtn??(['lpCtn','disc1','disc2','disc3'].every(key=>Number.isFinite(row[key]))?row.lpCtn*(1-row.disc1)*(1-row.disc2)-row.disc3:row.netCostCtn);}
  function totals(rows) {
    const valid = rows.every(row => Number.isSafeInteger(row.procurement?.totalCtn) && Number.isFinite(cost(row)));
    const ordered = rows.reduce((sum,row) => sum + (row.procurement?.totalCtn || 0),0);
    const cents = valid ? rows.reduce((sum,row) => sum + (row.procurement.costing?.amountCents??Math.round(cost(row) * row.procurement.totalCtn * 100)),0) : null;
    const customerQty=rows.reduce((sum,row)=>sum+Math.max(0,(row.procurement?.totalCtn||0)-(row.procurement?.expectedExtra||0)),0),customerCents=valid?rows.reduce((sum,row)=>sum+Math.round(cost(row)*Math.max(0,row.procurement.totalCtn-(row.procurement.expectedExtra||0))*100),0):null;
    return {ordered,customerQty,amount:cents === null ? null : cents / 100,cost:customerQty && customerCents !== null ? customerCents / 100 / customerQty : null};
  }
  const cartonCount=value=>Number.isSafeInteger(value)&&value>=0;
  function supplierDelivery(source,orders){
    const warehouse=source.warehouse,hasReceipt=warehouse?.hasPhysicalReceipt===true;
    const received=hasReceipt&&cartonCount(warehouse.accepted)?warehouse.accepted:null;
    const issue=source.quantityCases?.find(item=>item.kind==='RECEIPT');
    const order=orders?.find(item=>item.taskIds.includes(source.id));
    // A superseded PDF still establishes that this P.O. was issued. The existing reissue warning stays visible.
    const issued=hasReceipt||order?.documents?.some(doc=>doc.type==='PO'&&doc.linked===true&&doc.fileId);
    const stopped=issue?.decision?.supplierDeliveryDecision==='STOP';
    const ordered=source.procurement?.totalCtn;
    const due=issued&&cartonCount(ordered)&&(!hasReceipt||received!==null)
      ?Math.max(0,ordered-(received??0)):null;
    return {hasReceipt,received,issued,knownOrder:Boolean(order),due,stopped,issue};
  }
  function plannedStock(parent,source,cover,assigned,claimed){
    const demand=parent.requested??parent.ord,total=source.procurement?.totalCtn;
    if(![demand,assigned,total,claimed].every(cartonCount)||assigned>demand||
      !cover.stock||!cover.purchase||cover.covered<=demand)return 0;
    // Exclude cartons already assigned to customers. This is an estimate, not stock on hand.
    return Math.min(cover.covered-demand,Math.max(0,total-claimed-Math.max(0,demand-assigned)));
  }
  function expectedStock(parent,source,tasks,delivery){
    if(!delivery.due||delivery.stopped||parent.procurementSavePending||source.procurementSavePending||
      parent.borrowingOutstanding>0||source.warehouse?.issue&&delivery.issue?.decision?.supplierDeliveryDecision!=='WAIT')return 0;
    // A shared customer shortage cannot be assigned to several supplier forecasts at once.
    const purchaseSources=sources(parent,tasks).filter(item=>item.po&&!item.procurement?.cancelledPoLine&&item.procurement?.totalCtn>0);
    if(purchaseSources.length!==1||purchaseSources[0].id!==source.id)return 0;
    const demand=parent.requested??parent.ord,onHand=parent.supplyAllocation?.received;
    if(!cartonCount(demand)||!cartonCount(onHand)||onHand>demand)return 0;
    return Math.max(0,delivery.due-(demand-onHand));
  }
  // Display coverage only: procurement and confirmed ownership overlap by source.
  // Never add an allocation to the same source's already planned cartons twice.
  function stockCoverage(row,tasks,allocations=[],batchId='') {
    const group=sources(row,tasks),entitlement=batchId?row.batchEntitlements?.find(item=>item.id===batchId):null;
    const sourceAssigned={},originalPurchase=group.reduce((n,source)=>n+totals([source]).customerQty,0);
    const planned=new Map(group.map(source=>{
      const saved=allocations.find(item=>item.sourceTaskId===source.id),target=saved?.targets?.find(item=>item.taskId===row.id),original=totals([source]).customerQty;
      const elsewhere=(saved?.targets||[]).filter(item=>item.taskId!==row.id).reduce((n,item)=>n+item.quantity,0);
      const redirected=Math.max(0,elsewhere-Math.max(0,(source.procurement?.totalCtn||0)-original));
      const hasIncoming=allocations.some(item=>!group.some(own=>own.id===item.sourceTaskId)&&item.targets?.some(target=>target.taskId===row.id&&target.quantity>0));
      const ownedPlan=Math.min(Math.max(0,original-redirected),hasIncoming&&saved?(target?.quantity||0):original),earmark=batchId?(entitlement?.sources||[]).filter(item=>item.id===source.id).reduce((n,item)=>n+item.quantity,0):original;
      sourceAssigned[source.id]=target?.quantity??(saved?0:original);
      const contribution=batchId&&redirected>0?Math.min(earmark,(target?.batches||[]).filter(item=>item.id===batchId).reduce((n,item)=>n+item.quantity,0)):Math.min(earmark,ownedPlan);
      return [source.id,contribution];
    }));
    const entries=allocations.flatMap(allocation=>{
      const target=allocation.targets?.find(item=>item.taskId===row.id);if(!target)return [];
      const assigned=batchId?(target.batches||[]).filter(item=>item.id===batchId).reduce((n,item)=>n+item.quantity,0):target.quantity;
      const own=group.find(item=>item.id===allocation.sourceTaskId),extra=Math.max(0,target.quantity-(own?totals([own]).customerQty:0));
      let quantity=extra;
      if(batchId){let left=extra;quantity=0;for(const batch of row.batchEntitlements||[]){const saved=target.batches?.find(item=>item.id===batch.id)?.quantity||0,earmark=(batch.sources||[]).filter(item=>item.id===allocation.sourceTaskId).reduce((n,item)=>n+item.quantity,0),portion=Math.min(left,Math.max(0,saved-earmark));if(batch.id===batchId)quantity=portion;left-=portion;}}
      return Number.isSafeInteger(quantity)&&quantity>0?[{sourceTaskId:allocation.sourceTaskId,quantity,assigned,at:allocation.at,by:allocation.by}]:[];
    });
    const stock=entries.reduce((n,item)=>n+item.quantity,0),purchase=[...planned.values()].reduce((n,value)=>n+value,0);
    const demand=batchId?(entitlement?.quantity??row.ord):row.ord;
    return {entries,stock,purchase,originalPurchase,sourceAssigned,covered:purchase+stock,remaining:Math.max(0,demand-purchase-stock)};
  }
  function progress(rows,orders) {
    const related = orders.filter(po => rows.some(row => po.taskIds.includes(row.id)));
    const allOrders = related.length > 0 && rows.every(row => related.some(po => po.taskIds.includes(row.id)));
    return [rows.every(row=>Boolean(row.po)),allOrders && related.every(po=>po.invoiceChecked),allOrders && related.every(po=>po.paymentCompleted),rows.every(row=>!(row.warehouse?.stock?.cases||[]).some(item=>item.status!=='RESOLVED')&&(row.progressFacts?.receiptResolved||row.warehouse?.hasPhysicalReceipt && row.warehouse.accepted===row.procurement?.totalCtn && !row.warehouse.issue)),rows.every(row=>row.procurement?.availableCtn>=0 && row.procurement.availableCtn<=(row.procurement.expectedExtra||0) && row.warehouse?.accepted>0),rows.every(row=>row.salesInvoiceLocked || row.salesFulfilment?.sourceInvoicedQty>0 && row.salesFulfilment.sourceInvoicedQty===(row.warehouse?.stock?.usableReceived??row.warehouse?.accepted)),rows.every(row=>row.progressFacts?.sourceRequired>0&&row.progressFacts.sourceDispatchedQty===row.progressFacts.sourceRequired||row.archived)];
  }
  function progressStates(rows,orders){
    const receiptProblem=rows.some(row=>row.warehouse?.issue||(row.warehouse?.stock?.cases||[]).some(item=>item.status!=='RESOLVED'));
    const reviewProblem=orders.some(po=>po.reviewRequired&&rows.some(row=>po.taskIds.includes(row.id)));
    return progress(rows,orders).map((done,i)=>(i===3&&receiptProblem||i===1&&reviewProblem)?'problem':done?'complete':'pending');
  }
  function summaryProgressStates(root,rows,orders){return progressStates(rows,orders).map(state=>totals(rows).customerQty<root.ord&&state==='complete'?'pending':state);}
  function inquiryQuantity(row, remaining) {
    if(row.archived||row.specialPurchase||row.salesInvoiceLocked||row.salesInvoiceNumber||row.procurementSavePending||
       !row.barcode||!row.name||!Number.isSafeInteger(remaining)||remaining<=0||row.supplyAllocation?.unplaced===0)return 0;
    const savedUnplaced=row.supplyAllocation?.unplaced;
    return Number.isSafeInteger(savedUnplaced)&&savedUnplaced>0?Math.min(remaining,savedUnplaced):remaining;
  }
  function inquiryText(rows) {
    const clean=value=>String(value??'').replace(/\s+/g,' ').trim();
    return rows.map(row=>[clean(row.name),clean(row.packing)].filter(Boolean).join(' · ')+'\n'+clean(row.barcode)+' · '+row.qty+' CTN').join('\n\n');
  }
  function render({rows,tasks,stopWaitingPreviews=null,allocations=[],allocationContext=null,allocationOrigins=null,deskDeliveries=[],customers,suppliers,selected,selectedSources,selectionIssue=()=>'',canOpenPo=()=>true,newPoLabel='P.O.',expanded,active,collapseUnissuedSources=false,canMove,orders,age,shipmentDate=value=>value||'—',quantityCells,drafts,riskDeal,supplierIcon,shipmentPlans=[],purchaseDisplayOrder={},displayDraft=null,selectedDisplayRows=new Set(),inquiry=null}) {
    if(active)window.purchaseTaskInfo?.setContext({tasks,allocations,allocationContext,allocationOrigins,deskDeliveries,customers,orders});
    if(active){
      // A cancelled purchase may occupy the original demand row. Keep that demand visible.
      const activeRows=list=>list.filter(row=>!row.procurementSource||!row.procurement?.cancelledPoLine)
        .map(row=>row.procurement?.cancelledPoLine?{...row,po:'',supplierId:''}:row);
      rows=activeRows(rows);
      tasks=activeRows(tasks);
    }
    const roots = rows.filter(row=>!row.procurementSource), name = id=>suppliers.find(row=>row.id===id)?.shortName || suppliers.find(row=>row.id===id)?.name || (active?'Select Supplier':'Select Supplier 选择供应商');
    const shortName = row=>customers.find(item=>item.id===row.customerId)?.shortName || customers.find(item=>item.id===row.customerId)?.name || row.customerId;
    const person=(state,source)=>'<span class="supplier-head '+state+'" '+(source?.procurement?.transportMode==='SELF_COLLECT'?'data-self-collect="true"':'')+' aria-hidden="true"><svg viewBox="0 0 20 20"><circle cx="10" cy="5" r="4"/><path d="M2 19v-3a8 7 0 0 1 16 0v3z"/></svg></span>';
    const supplierLockAttrs=row=>' data-po-supplier-task="'+escape(row.id)+'"'+(row.archived?' data-po-supplier-archived':'');
    const assigned=row=>Boolean(row.supplierId&&row.procurement?.revision&&row.procurement.totalCtn>0&&(!drafts.get(row.id)?.changes?.supplierId||row.supplierId===tasks.find(item=>item.id===row.id)?.supplierId));
    function activeColumns(html){html=html.replaceAll("aria-label=\"Supplier sources / 采购来源\"","aria-label=\"Supplier sources 采购来源\"").replaceAll("aria-label=\"Unplaced / 未采购 ","aria-label=\"Unplaced 未采购 ").replaceAll("aria-label=\"Receiving issue / 收货异常 ","aria-label=\"Receiving issue 收货异常 ").replaceAll("aria-description=\"Resolved / 已解决\"","aria-description=\"Resolved 已解决\"").replaceAll("aria-label=\"Resolve shortage / 处理差额\"","aria-label=\"Resolve shortage 处理差额\"");if(!active)return html;const cells=html.match(/<td\b[\s\S]*?<\/td>/g);return html.replace(/(<tr\b[^>]*>)[\s\S]*(<\/tr>)$/,(_,open,close)=>open+[0,1,2,3,4,5,7,8,6,9,10].map(i=>cells[i]).join('')+close);}
    const childMarker='<span class="ao-child-marker" role="img" aria-label="Sub-row 子行"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2v7h8m-3-3 3 3-3 3"/></svg></span>';
    const coverageCache=new WeakMap();
    const coverage=(row,batch='')=>{
      let cached=coverageCache.get(row);
      if(!cached){cached=new Map();coverageCache.set(row,cached);}
      if(!cached.has(batch))cached.set(batch,stockCoverage(row,tasks,allocations,batch));
      return cached.get(batch);
    };
    const box='<span class="stock-source-icon" aria-hidden="true"></span>';
    function inquiryCheck(row) {
      if(!inquiry)return '';
      const qty=inquiryQuantity(row,coverage(row).remaining);
      if(!qty)return '';
      inquiry.rows.set(row.id,{name:row.name,packing:row.packing,barcode:row.barcode,qty});
      return '<input class="check rowcheck" type="checkbox" data-inquiry-select="'+escape(row.id)+'" aria-label="Select for inquiry '+escape(row.name)+' · '+qty+' CTN" '+(inquiry.selected.has(row.id)?'checked':'')+'>';
    }
    function stockRows(row,batch=''){
      const cover=coverage(row,batch);
      const stockOnly=active&&!batch&&cover.stock>0&&cover.purchase===0&&cover.remaining===0;
      const groups=[],readyByCost=new Map();
      for(const entry of cover.entries){
        const source=tasks.find(item=>item.id===entry.sourceTaskId),position=allocationContext?.sources?.find(item=>item.id===entry.sourceTaskId);
        const loans=(allocationContext?.loans||[]).filter(loan=>loan.borrowerTaskId===row.id&&loan.sources.some(item=>item.sourceTaskId===entry.sourceTaskId));
        const replenished=(allocationContext?.loans||[]).some(loan=>loan.lenderTaskId===row.id&&loan.borrowerTaskId===(source?.customerDemandTaskId||source?.id)&&loan.quantity-loan.outstanding>=entry.quantity);
        const origin=loans.length?window.purchaseTaskInfo?.model(row.id,batch)?.sources.filter(item=>item.id===entry.sourceTaskId):null,known=origin?.length>0&&origin.every(item=>item.kind!=='Source')&&origin.reduce((sum,item)=>sum+item.quantity,0)===entry.quantity;
        const borrowed=known&&origin.some(item=>item.kind==='Borrowed'),mixed=borrowed&&origin.some(item=>item.kind!=='Borrowed');
        const stockLabel=(english,chinese)=>active?english:english+' '+chinese;
        const ready=stockLabel('Ready Stock','现有库存');
        const problem=position?.quarantined===true,label=problem?stockLabel('Stock review','库存待核对'):loans.length?(!known?stockLabel('Stock source','库存来源'):mixed?stockLabel('Mixed Stock','混合来源'):borrowed?(loans.every(loan=>loan.outstanding===0)?stockLabel('Borrowed · Repaid','借入已补回'):stockLabel('Borrowed Stock','借入库存')):ready):replenished?stockLabel('Replenished Stock','补回库存'):ready;
        const confirmed=allocationContext?.verifiedStockCosts?.find(cost=>
          cost.sourceTaskId===entry.sourceTaskId&&cost.taskId===row.id&&cost.currency==='MYR'&&
          Number.isSafeInteger(cost.unitCostCents)&&cost.unitCostCents>=0);
        const unitCost=confirmed?confirmed.unitCostCents/100:source?.costCurrency==='MYR'&&Number.isFinite(source.netCostCtn)&&source.netCostCtn>=0
          ?source.netCostCtn:null;
        const mergeable=active&&label===ready&&unitCost!==null;
        const cents=mergeable?Math.round(entry.quantity*unitCost*100):null;
        const group=mergeable?readyByCost.get(unitCost):null;
        if(group){
          group.quantity+=entry.quantity;
          group.cents+=cents;
          group.sourceIds.push(entry.sourceTaskId);
        }else{
          const stock={label,ready,problem,unitCost,cents,quantity:entry.quantity,sourceIds:[entry.sourceTaskId]};
          groups.push(stock);
          if(mergeable)readyByCost.set(unitCost,stock);
        }
      }
      return groups.map(stock=>{
        const {label,ready,problem,unitCost,cents,quantity:cartons,sourceIds}=stock;
        const sourceTaskId=sourceIds[0];
        const groupAttribute=sourceIds.length>1?' data-stock-sources="'+escape(JSON.stringify(sourceIds))+'"':'';
        let stockCostCell='<td></td>',stockTotalCell='<td></td>';
        if(active&&label===ready){
          if(cents!==null){
            const unitText=unitCost.toLocaleString('en-MY',{minimumFractionDigits:2,maximumFractionDigits:4});
            stockCostCell='<td class="amount stock-allocation-cost"><span title="MYR per CTN">'+unitText+'<small> MYR/CTN</small></span></td>';
            stockTotalCell='<td class="amount"><span title="Total allocated stock cost in MYR">'+number(cents/100)+'<small> MYR total</small></span></td>';
          }else{
            stockCostCell='<td class="amount stock-allocation-cost"><span class="stock-cost-pending">Cost pending</span></td>';
          }
        }
        return activeColumns('<tr class="source-row ready-stock-row" '+(stockOnly?'data-mobile-reserved-source ':'')+'data-stock-for="'+escape(row.id)+'" data-stock-source="'+escape(sourceTaskId)+'"><td></td><td></td><td></td>'+(active?'<td class="customer-child">'+childMarker+'</td>':'')+'<td class="product-stack"><span class="stock-source-label '+(problem?'problem':'complete')+'">'+(stockOnly&&label===ready?'<span class="purchase-wide-only">'+label+'</span><span class="purchase-mobile-only">Stock source</span>':label)+'</span></td><td class="order-quantity">'+quantity(cartons)+'</td><td class="received-quantity stock-fulfilled-quantity">'+(active&&label===ready?'<span class="stock-fulfilled-pill" aria-label="'+quantity(cartons)+' cartons allocated from stock"><span aria-hidden="true">✓ </span>'+quantity(cartons)+'</span>':'')+'</td><td class="supplier-cell"><button type="button" class="stock-source-view" data-stock-detail="'+escape(row.id)+'" data-stock-source="'+escape(sourceTaskId)+'" data-stock-batch="'+escape(batch)+'"'+groupAttribute+' aria-label="'+(active?'View stock source':'View stock source 查看库存来源')+' '+escape(row.barcode)+'">'+box+'<span>Info</span></button></td>'+stockCostCell+stockTotalCell+'<td></td><td></td><td></td></tr>');
      }).join('');
    }
    // Use confirmed physical coverage for the card. A supplier plan or a loan balance alone cannot complete it.
    function stockCompletion(row,batchId=''){
      const cover=coverage(row,batchId);
      const supply=batchId?row.supplyAllocation?.batches?.find(batch=>batch.id===batchId):row.supplyAllocation;
      const demand=batchId?row.batchEntitlements?.find(batch=>batch.id===batchId)?.quantity:row.requested??row.ord;
      if(!Number.isSafeInteger(demand)||demand<=0||supply?.received!==demand||cover.stock<=0)return 0;
      const sources=allocationContext?.sources||[];
      return cover.entries.some(entry=>sources.find(source=>source.id===entry.sourceTaskId)?.quarantined===true)?0:demand;
    }
    // Count saved customer claims independently from supplier plans.
    const assignedByTask=new Map(), assignedBySource=new Map(), assignedByBatch=new Map();
    for(const source of allocations){
      for(const target of source.targets||[]){
        const add=(map,key,qty)=>map.set(key,(map.get(key)??0)+(Number.isSafeInteger(qty)&&qty>=0?qty:NaN));
        add(assignedByTask,target.taskId,target.quantity);
        add(assignedBySource,source.sourceTaskId,target.quantity);
        for(const binding of target.batches||[])add(assignedByBatch,JSON.stringify([target.taskId,binding.id]),binding.quantity);
      }
    }
    function assignedExcess(row,demand,batch=''){
      const total=batch?assignedByBatch.get(JSON.stringify([row.id,batch])):assignedByTask.get(row.id);
      return Number.isSafeInteger(total)&&Number.isSafeInteger(demand)?Math.max(0,total-demand):0;
    }
    function orderQtyCovered(row,demand,batchId=''){
      const cover=coverage(row,batchId);
      if(!Number.isSafeInteger(demand)||demand<=0||cover.covered<demand||assignedExcess(row,demand,batchId)||
        cover.entries.some(entry=>allocationContext?.sources?.some(source=>source.id===entry.sourceTaskId&&source.quarantined===true)))return false;
      const supply=batchId?row.supplyAllocation?.batches?.find(batch=>batch.id===batchId):row.supplyAllocation;
      if(row.customerShortfall&&(supply?.gap>0||row.customerShortfall.route==='SUPPORT_SPLIT'))return false;
      return sources(row,tasks).filter(source=>source.procurement?.totalCtn>0).every(source=>
        source.supplierId&&(source.po||source.procurement.revision)&&!source.procurementSavePending&&!drafts.has(source.id));
    }
    function forStock(parent,source){
      if(!parent||!active||!source.procurement||source.procurementSavePending||drafts.has(source.id))return 0;
      return plannedStock(parent,source,coverage(parent),assignedByTask.get(parent.id)??0,assignedBySource.get(source.id)??0);
    }
    function mobileCardQuantity(row,{issued,toPurchase,received,stock,stockOnly,complete,problem,hasReceipt,status}){
      const pending=Math.max(0,toPurchase-issued);
      const knownReceived=hasReceipt&&Number.isSafeInteger(received)&&received>0;
      const stopped=row.customerShortfall?.route==='SUPPORT_SPLIT'||row.customerShortfall?.arranged===true&&!row.supplyAllocation?.gap;
      const detail=value=>'<small class="mobile-card-receipt">'+escape(value)+'</small>';
      if(complete) return '<b>'+received+'</b><small class="mobile-card-quantity-label">Received in full</small>'+(problem?detail('Receiving issue'):'');
      if(stockOnly) return '<b>'+stock+'</b><small class="mobile-card-quantity-label">Reserved from stock</small>';
      const showToOrder=pending>0&&!problem&&!stopped;
      const primary=showToOrder?pending:issued;
      const label=showToOrder?'To order':'Ordered';
      return '<b>'+primary+'</b><small class="mobile-card-quantity-label">'+label+'</small>'+
        (showToOrder&&issued?detail(issued+' of '+toPurchase+' ordered'):'')+
        (problem?detail('Receiving issue'):stopped?detail('Check allocation'):'')+
        (knownReceived?detail(received+' received'):!problem&&!stopped&&status?detail(status):'')+
        (stock&&status!==stock+' reserved'?detail(stock+' from stock'):'')+
        (!status&&!knownReceived&&!problem&&!stopped?'<small class="mobile-card-receipt" data-mobile-card-stock></small>':'');
    }
    function mobileCard(original,row,group,{child,hasReceipt,problem,received,stockOnly,multiple,assignedSource,supplier,position,transport,batchId='',split=false,lockable=false,covered=false,stoppedReceived=null,sourceSummary=false,supplierTask=row}){
      const {stock}=coverage(original,batchId);
      const stockComplete=(!split||batchId)&&!child?stockCompletion(original,batchId):0;
      const toPurchase=Math.max(0,row.ord-stock);
      const issued=totals(group.filter(source=>source.po)).customerQty;
      const complete=stock>0?Boolean(stockComplete):toPurchase>0&&issued>=toPurchase&&hasReceipt&&received>=toPurchase&&!problem;
      const tone=complete?'complete':problem?'problem':stockOnly?'stock':issued?'ordered':'pending';
      const label=complete?'Completed':stockOnly?'Covered by stock':issued?'Purchase Details':group.some(assigned)?'Edit Supplier':'Appoint Supplier';
      const actionTone=complete?'complete':assignedSource||group.some(item=>item.supplierId)?'work':'pending';
      const status=problem?'Receiving issue':hasReceipt&&Number.isFinite(received)&&received>0?quantity(received)+' received':issued?'Awaiting delivery':stock?quantity(stock)+' reserved':assignedSource?'P.O. ready':'';
      const picture=/^https:\/\/[^\s<>"']+$/i.test(row.productImageUrl||'')
        ?'<img src="'+escape(row.productImageUrl)+'" loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="">'
        :'<span class="mobile-no-picture" aria-hidden="true">□</span>';
      const singleSource=assignedSource&&!multiple&&!child&&!stockOnly&&!hasSourceRows(original);
      const showSource=child||singleSource;
      const primaryCovered=covered&&(stockOnly||stockComplete||complete||issued===row.ord);
      const coverageNote=covered&&!primaryCovered?'<small class="mobile-order-covered">'+row.ord+' CTN covered</small>':'';
      const details='<span class="mobile-card-media"><span class="mobile-card-position">'+escape(position)+'</span>'+picture+'</span>'+
        '<span class="mobile-card-description"><small class="mobile-card-barcode">'+escape(row.barcode)+'</small>'+
        '<span class="mobile-card-name-size"><strong>'+escape(row.name)+'</strong> <small class="mobile-card-packing">'+escape(row.packing)+'</small></span>'+
        '<span class="mobile-card-action" data-tone="'+(stockOnly&&!complete?'stock':actionTone)+'">'+
        (stockOnly&&!complete?'No purchase needed':person(actionTone==='pending'?'pending':'complete')+label)+'</span></span>'+
        '<span class="mobile-card-amounts"'+(primaryCovered?' data-mobile-order-covered':'')+'>'+mobileCardQuantity(row,{issued,toPurchase,received:stockComplete||received,stock,stockOnly,complete,problem,hasReceipt,status})+coverageNote+'</span>'+
        (!child&&assignedExcess(original,batchId?row.ord:(original.requested??row.ord),batchId)?'<small class="stock-coverage-excess mobile-stock-coverage-excess">'+assignedExcess(original,batchId?row.ord:(original.requested??row.ord),batchId)+' CTN over demand</small>':'')+
        '<span class="mobile-card-chevron" aria-hidden="true">'+(stockOnly||row.archived?'':'›')+'</span>';
      const card=child?'':sourceSummary||stockOnly||row.archived?'<div class="purchase-mobile-hide mobile-confirmed-card">'+details+'</div>':
        '<button type="button" class="purchase-mobile-hide mobile-confirmed-card" data-plan-task="'+escape(row.id)+'"'+(batchId?' data-plan-batch="'+escape(batchId)+'"':'')+(lockable?supplierLockAttrs(supplierTask):'')+' aria-label="Supplier plan '+escape(row.barcode)+'">'+details+'</button>';
      const source=(child||assignedSource&&!multiple)?'<span class="purchase-mobile-only mobile-task-source">'+escape(supplier)+'</span>':'';
      return {
        attrs:'data-mobile-task="'+tone+'" '+(singleSource?'data-mobile-single ':'')+(row.po?'data-mobile-issued ':'')+(stockComplete&&problem?'data-mobile-receipt-issue ':''),
        card,
        footer:showSource?'<span class="purchase-mobile-hide mobile-card-source-name">'+(stoppedReceived!==null?person('complete',row):'')+escape(supplier)+'</span>'+
          '<span class="purchase-mobile-hide mobile-card-source-ctn">'+(stoppedReceived!==null?'<span aria-label="Received '+stoppedReceived+' cartons">'+stoppedReceived+' CTN</span>':quantity(row.procurement?.totalCtn??totals([row]).ordered)+' CTN')+
          (transport?' <small>'+transport+'</small>':'')+'</span>':'',
        picture:child?'':'<span class="purchase-mobile-only mobile-task-image">'+picture+'</span>',
        action:child?'':'<span class="purchase-mobile-only mobile-task-action" data-mobile-action="'+actionTone+'">'+person(actionTone==='pending'?'pending':'complete')+label+'</span>',
        source,
        qty:child?'':'<span class="purchase-mobile-only mobile-task-quantity"><b aria-label="Ordered '+issued+' cartons">'+issued+'</b><span aria-label="To purchase '+toPurchase+' cartons">'+toPurchase+'</span>'+(status?'<small>'+status+'</small>':'')+'</span>'
      };
    }
    function mobileQuantityCells(markup,mobile){
      return mobile.qty?markup.replace('</td>',mobile.qty+'</td>'):markup;
    }
    function line(original,index,parent,sourceIndex,split=false) {
      const child=Boolean(parent),inlineSource=child||split?null:singleIssuedSource(original);
      const supplierFields=inlineSource?{supplierId:inlineSource.supplierId,po:inlineSource.po,procurement:inlineSource.procurement,
        warehouse:inlineSource.warehouse,inc:inlineSource.inc}:null;
      const row={...original,...supplierFields,...drafts.get(original.id)?.changes},supplierTask=inlineSource||row;
      const group=(child?[row]:inlineSource?[inlineSource]:sources(row,tasks)).map(item=>({...item,...drafts.get(item.id)?.changes})),sum=totals(group),states=child?progressStates(group,orders):summaryProgressStates(row,group,orders),pos=String(index+1).padStart(3,'0')+(child?'-'+String.fromCharCode(65+sourceIndex):'');
      const draftSources=child||split?null:unissuedDraftSources(original);
      const draftSource=draftSources?.length===1?draftSources[0]:null;
      const showDraftSources=draftSources?.length>1&&expanded?.has(original.id);
      const savedRows=child?[original]:inlineSource?[inlineSource]:draftSources?.length?draftSources:sources(original,tasks),savedTotals=totals(savedRows),costsReady=savedTotals.ordered>0&&savedRows.every(item=>(item.procurement?.revision||item.po)&&(item.procurement?.costing?Number.isSafeInteger(item.procurement.costing.amountCents):['lpCtn','disc1','disc2','disc3'].every(key=>Number.isFinite(item[key])))),purchaseAmount=costsReady?savedTotals.amount:null,purchaseCost=Number.isFinite(purchaseAmount)?purchaseAmount/savedTotals.ordered:null;
      const ids=[...new Set(group.map(item=>item.supplierId).filter(Boolean))],posNumbers=[...new Set(group.map(item=>item.po).filter(Boolean))],multiple=!child&&(group.length>1||active&&row.procurement?.revision&&sum.customerQty>0&&sum.customerQty<row.ord);
      const purchaseGroup=active?group.filter(item=>!item.procurement?.cancelledPoLine):group;
      const mixedStock=active&&!split&&coverage(parent||original).stock>0&&savedRows.some(source=>source.po&&source.procurement?.totalCtn>0);
      const stoppedReceived=active&&child?stoppedReceipt(original):null;
      const supplierBreakdown=stoppedReceived===null&&mixedStock&&child&&!drafts.has(original.id)&&!original.procurementSavePending;
      const hasStoppedSource=active&&!child&&!split&&group.some(source=>stoppedReceipt(source)!==null);
      const customerBreakdown=!child&&(mixedStock||hasStoppedSource);
      const sourceSummary=active&&!child&&!split&&hasSourceRows(original);
      const remaining=!child?coverage(original).remaining:0;
      const parts=original.supportDeskParts||[];
      const allPartsPlanned=parts.length>0&&parts.every(part=>part.quantity>0&&part.planned===part.quantity)&&
        parts.reduce((total,part)=>total+part.quantity,0)===original.ord;
      const childPlansComplete=active&&!child&&!split&&Number.isSafeInteger(original.ord)&&original.ord>0&&
        coverage(original).covered===original.ord&&hasSourceRows(original)&&
        (!parts.length||allPartsPlanned)&&savedRows.every(item=>!drafts.has(item.id)&&!item.procurementSavePending&&
          (!item.procurement?.totalCtn||item.supplierId&&(item.po||item.procurement.revision)));
      const needsSupplier=remaining>0&&!(active&&(original.supplyAllocation?.unplaced===0||original.customerShortfall?.route==='SUPPORT_SPLIT'));
      const savedSupplier=item=>assigned(item)||Boolean(item.po&&item.supplierId);
      const supplierMarkup=multiple?'<span class="supplier-heads">'+group.filter(savedSupplier).map(source=>person('complete',source)+escape(name(source.supplierId))).join(' ')+(needsSupplier?person('pending'):'')+'</span>':savedSupplier(row)?person('complete',row)+escape(name(row.supplierId))+(!child&&needsSupplier?person('pending'):''):needsSupplier||child?person('pending'):'';
      const received=group.length===1&&!row.warehouse?row.inc:group.reduce((n,item)=>n+(item.warehouse?.stock?.usableReceived??item.warehouse?.accepted??0),0),hasReceipt=group.some(item=>item.warehouse?.hasPhysicalReceipt)||group.length===1&&Number.isFinite(row.inc),problem=group.some(item=>item.warehouse?.issue||(item.warehouse?.stock?.cases||[]).some(stock=>stock.status!=='RESOLVED')),done=progress(group,orders);
      let product=child?'<span class="source-label">'+(row.procurement?.costing?.mode==='FOC'?(active?'FOC purchase':'FOC 采购'):(active?'Standard purchase':'普通采购'))+'</span>'+(row.procurement?.costing?.mode==='FOC'?'<small class="source-costing">'+(active?'Paid ':'付费 ')+quantity(row.procurement.costing.paidCtn)+' + FOC '+quantity(row.procurement.costing.freeCtn)+' CTN</small>':''):'<span class="barcode">'+escape(row.barcode)+(!active&&riskDeal(row)?'<span class="risk-deal">⚠ Risk Deal</span>':'')+'</span><b class="itemname" aria-description="'+escape(row.name)+'">'+escape(row.name)+'</b><span class="packing">'+escape(row.packing)+'</span>';
      const poEvent=(supplierTask.history||[]).filter(event=>event.action==='PURCHASE_PO_ASSIGNED'&&event.result==='SAVED'&&Number.isFinite(Date.parse(event.time))).sort((a,b)=>Date.parse(b.time)-Date.parse(a.time))[0],poEntered=poEvent?.time,poTime=active?(poEntered?receivedDate(poEntered):''):poEntered&&Number.isFinite(Date.parse(poEntered))?new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(poEntered)):'';
      const partialSource=child&&totals(sources(parent,tasks)).customerQty<parent.ord,shownGp=child?row.sourceGp:row.gp;
      const gp = (!child||partialSource)&&costsReady&&Number.isFinite(purchaseCost)&&(child?savedTotals.customerQty>0:savedTotals.customerQty>=row.ord)&&!group.some(item=>drafts.has(item.id))&&Number.isFinite(shownGp)?number(shownGp*100)+'%':child?'':'—';
      if(active&&gp!==''&&gp!=='—'){const percent=gp,badge='<span class="gp gp-badge '+(shownGp<0.06?'gp-low':'gp-good')+'" aria-description="GP" aria-label="GP '+escape(percent)+'">'+escape(percent)+'</span>';product=child?product.replace('</span>','</span>'+badge):product.replace('<span class="barcode">'+escape(row.barcode),'<span class="barcode">'+escape(row.barcode)+badge);}
      if(row.procurementSavePending)product+='<small class="procurement-save-pending" role="status">'+(active?'Save pending':'Save pending 保存待恢复')+'</small>';
      if(stoppedReceived!==null)product='<span class="source-label">Received</span><small class="source-costing">P.O. ordered '+row.procurement.totalCtn+' CTN</small>';
      const fixedShares=group.some(item=>Number.isSafeInteger(item.procurement?.customerCtn)),customerReceived=fixedShares?group.reduce((n,item)=>n+Math.min(item.warehouse?.stock?.usableReceived??item.warehouse?.accepted??0,item.procurement?.customerCtn??Math.max(0,(item.procurement?.totalCtn||0)-(item.procurement?.expectedExtra||0))),0):received;
      const shownReceived=active&&!child&&row.customerShortfall&&row.po?row.warehouse?.accepted:!child&&Number.isSafeInteger(row.ord)&&Number.isFinite(received)?Math.min(customerReceived,row.ord,fixedShares?sum.customerQty:sum.ordered):received;const stockIssues=group.flatMap(item=>item.warehouse?.stock?.cases||[]).filter(item=>item.status!=='RESOLVED'),stockQty=stockIssues.reduce((n,item)=>n+item.quantity,0);
      let qtyMarkup=quantityCells({...row,procurementSource:child||row.procurementSource,quantityCases:child?row.quantityCases:group.some(item=>Array.isArray(item.quantityCases))?group.flatMap(item=>item.quantityCases||[]):undefined,sourcing:child?null:{orderedCtn:active&&row.customerShortfall&&row.po?row.procurement.totalCtn:active&&sum.ordered>row.ord?sum.ordered:Math.min(row.ord,coverage(original).covered),hasReceipt,receivedCtn:shownReceived,sourceIds:group.map(item=>item.id)},warehouse:!child&&(hasReceipt||problem)?{...(row.warehouse||{}),issue:problem}:row.warehouse}).replace('</td>',(!active&&!child&&remaining>0?'<small class="waiting-demand">WAITING '+quantity(remaining)+' CTN</small>':'')+(!child&&sum.ordered>row.ord&&!(active&&row.customerShortfall)?active?'<small class="extra-stock">Stock +'+(sum.ordered-row.ord)+'</small>':'<small class="extra-stock">Stock 库存 +'+(sum.ordered-row.ord)+'</small>':'')+'</td>').replace(/<small>(?:This P.O. (?:\/ )?本单|Extra P.O. (?:\/ )?补采购|本单)[^<]*<\/small>/g,'').replace(/<\/td>$/,(stockQty?'<button class="quantity-case pending" data-stock-task="'+escape(row.id)+'" aria-label="Stock issues 库存异常 '+stockQty+'">−'+stockQty+'</button>':'')+(!child&&!(active&&row.customerShortfall)&&Number.isFinite(received)&&received>shownReceived?'<small class="extra-stock">'+(active?'Stock received +':'Stock rcv 库存实收 +')+(received-shownReceived)+'</small>':'')+'</td>');
      const excessStock=active&&!child&&!split?assignedExcess(original,original.requested??original.ord):0;
      if(excessStock)qtyMarkup=qtyMarkup.replace('</td>','<small class="stock-coverage-excess purchase-wide-only" title="Confirmed customer allocation exceeds demand">'+excessStock+' CTN over demand</small></td>');
      if(stoppedReceived!==null)qtyMarkup=qtyMarkup.replace(/(<td class="order-quantity">)[\s\S]*?(<\/td>)/,(_,open,close)=>open+'<span aria-label="Received '+stoppedReceived+' cartons">'+stoppedReceived+'</span>'+close);
      else if(child&&!supplierBreakdown&&!(active&&parent.customerShortfall&&row.po)){const actual=coverage(parent).sourceAssigned[original.id],ordered=totals([original]).customerQty;if(Number.isSafeInteger(actual)&&actual!==ordered){qtyMarkup=qtyMarkup.replace(/(<td class="order-quantity">)([\s\S]*?)(<\/td>)/,(_,open,value,close)=>open+'<span class="source-actual" aria-label="Customer source 本客户来源 '+quantity(actual)+' CTN">'+quantity(actual)+'</span>'+close);}}
      const surplus=stoppedReceived===null?forStock(parent,original):0;
      const forecastNote='<small class="purchase-for-stock" data-stock-forecast hidden></small>';
      const stockNote=supplierBreakdown?forecastNote:surplus?'<small class="purchase-for-stock">+'+surplus+' CTN for stock</small>':'';
      if(stockNote)qtyMarkup=qtyMarkup.replace('</td>','<span class="purchase-wide-only">'+(supplierBreakdown?forecastNote:'<small class="purchase-for-stock" title="Planned for stock">+'+surplus+' Stock</small>')+'</span></td>');
      if(active)qtyMarkup=qtyMarkup.replace(/<button class="quantity-case [^"]*" data-quantity-case="[^"]*" aria-label="Unplaced \/ 未采购 [^"]*"[^>]*>[\s\S]*?<\/button>/g,'');
      if(active)qtyMarkup=qtyMarkup.replace(/<button class="(quantity-reference[^"]*)" data-sources="[^"]*" aria-label="Supplier sources \/ 采购来源">([\s\S]*?)<\/button>/,'<span class="$1" aria-description="Demand / Planned · 需求 / 已安排">$2</span>');
      if(active)qtyMarkup=qtyMarkup.replace(/(<td class="received-quantity">)<button class="(quantity-reference[^"]*)" data-sources="[^"]*">([\s\S]*?)<\/button>/,'$1<span class="$2" aria-description="Received 实收">$3</span>');

      const stockOnly=!child&&coverage(original).stock>0&&coverage(original).purchase===0&&remaining===0;
      const lockable=active&&row.po&&(child||!multiple&&!hasSourceRows(original)&&!remaining);
      const splitPerson=active&&!child&&!sourceSummary&&!inlineSource?person(group.some(savedSupplier)?'complete':'pending'):'';
      const selectable=draftSource||supplierTask,selectSource=child||Boolean(inlineSource)||selectable.id!==row.id,selectGroup=multiple&&!draftSource;
      const selectionReason=active&&selectable.procurement?.cancelledPoLine?'Save a new supplier source before issuing a P.O.':selectionIssue(selectable);
      const checked=selectSource?selectedSources.has(selectable.id):!selectGroup&&selected.has(selectable.id)&&!selectedSources.has(selectable.id);
      const checkbox=inquiry?'':'<input class="check rowcheck" type="checkbox" data-select="'+escape(selectable.id)+'" data-select-kind="'+(selectSource?'source':'demand')+'" '+(row.archived||selectable.archived||selectGroup||selectionReason?'disabled ':'')+(selectionReason?'aria-description="'+escape(selectionReason)+'" ':'')+(selectGroup?'title="请选择下方供应商来源" ':'')+'aria-label="Select '+(selectSource?'supplier source ':'')+escape(selectable.id)+'" '+(checked?'checked':'')+'>';
      let draftPoAction;
      if(draftSource){
        draftPoAction=canOpenPo(draftSource)?'<button class="po-reference pending" '+(selectSource?'data-source-po-task':'data-po-task')+'="'+escape(draftSource.id)+'">'+escape(newPoLabel)+'</button>':'';
      }else if(draftSources?.length>1){
        draftPoAction='<button type="button" class="po-summary pending draft-source-toggle" data-expand-task="'+escape(row.id)+'" aria-expanded="'+Boolean(showDraftSources)+'">'+(showDraftSources?'Hide sources':'View '+draftSources.length+' sources')+'</button>';
      }
      const mobile=active?mobileCard(original,row,group,{child,hasReceipt,problem,received:shownReceived,stockOnly,multiple,split,lockable:!!lockable,covered:!child&&orderQtyCovered(original,row.ord),assignedSource:Boolean(inlineSource)||assigned(row),supplier:name(row.supplierId),position:pos,stoppedReceived,sourceSummary,supplierTask,
        transport:child&&!row.po&&row.procurement?.transportMode&&sources(parent,tasks).some(source=>source.supplierId===row.supplierId&&source.procurement?.transportMode&&source.procurement.transportMode!==row.procurement.transportMode)
          ?(row.procurement.transportMode==='SELF_COLLECT'?'Self Collect':'Supplier Deliver'):''}):{};
      if(sourceSummary)mobile.attrs+='data-source-summary ';
      if(childPlansComplete||hasStoppedSource)mobile.attrs+='data-plans-on-children ';
      if(hasStoppedSource&&!group.some(source=>
        source.warehouse?.issue&&stoppedReceipt(source)===null||
        (source.warehouse?.stock?.cases||[]).some(issue=>issue.status!=='RESOLVED')))mobile.attrs+='data-stopped-demand ';
      if(stoppedReceived!==null)mobile.attrs+='data-stopped-receipt ';
      const partialReceipt=active&&(child||!split&&!sourceSummary)&&
        row.quantityCases?.some(item=>item.kind==='RECEIPT'&&item.receivingIssue===true&&item.accepted>0&&item.quantity>0);
      if(supplierBreakdown||stoppedReceived!==null||partialReceipt)mobile.attrs+='data-purchase-supplier-qty ';
      if(customerBreakdown||sourceSummary)mobile.attrs+='data-purchase-customer-qty ';
      return activeColumns('<tr '+(mobile.attrs||'')+(inlineSource?'data-receipt-source-id="'+escape(inlineSource.id)+'" ':'')+(child?'data-source-id':'data-id')+'="'+escape(row.id)+'" class="'+(child?'source-row ':'')+(checked?'selected':'')+'"><td><div class="row-controls">'+(!child&&canMove?'<button class="handle" draggable="true" aria-description="Drag to move · 拖动排列" data-drag="'+escape(row.id)+'" aria-label="Move '+escape(row.id)+'">⠿</button>':'')+(child?'':inquiry&&!hasSourceRows(original)?inquiryCheck(original):checkbox)+'</div></td><td class="row-number">'+(child?checkbox:pos)+'</td><td class="received-age">'+(active&&child?'':escape(age(row.masterReceivedAt))+(active?sinceDetails(row):''))+'</td>'+(active?'<td class="customer-short" aria-description="'+escape(child?'Supplier source 供应商子行':shortName(row))+'">'+(child?childMarker:escape(shortName(row))+'<small class="customer-shipment" aria-description="Est. Shipment 预计发货">ETD: '+escape(shipmentDate(row.estimatedShipmentDate||'—'))+'</small>')+'</td>':'')+'<td class="product-stack">'+(mobile.picture||'')+(mobile.card||'')+product+'</td>'+mobileQuantityCells(qtyMarkup,mobile)+'<td class="supplier-cell">'+(sourceSummary?'':stockOnly?'<span class="stock-source-label">'+(active?'Stock supplied':'Stock supplied 库存供货')+'</span>':'<button class="supplier-plan-link" '+(child?'data-plan-source':'data-plan-task')+'="'+escape(row.id)+'"'+(lockable?supplierLockAttrs(supplierTask):'')+' aria-label="Supplier plan '+escape(row.barcode)+'" '+(row.archived?'disabled':'')+'>'+'<span class="purchase-wide-only">'+supplierMarkup+'</span>'+(splitPerson?'<span class="purchase-wide-only ao-source-person">'+splitPerson+'</span>':'')+(mobile.action||'')+'</button>')+(mobile.source||'')+(stockNote&&mobile.footer?mobile.footer.replace(/<\/span>$/,stockNote+'</span>'):(mobile.footer||''))+'</td><td class="amount net-cost-cell" aria-description="已保存采购 '+quantity(savedTotals.ordered)+' CTN · 含 FOC 与库存余量">'+number(purchaseCost)+'</td><td class="amount">'+number(purchaseAmount)+'</td><td>'+(draftPoAction??(stockOnly||active&&!multiple&&!row.po&&!canOpenPo(original)?'':multiple?'<span class="po-summary '+(purchaseGroup.every(item=>item.po)?'complete':'pending')+'">'+escape(posNumbers.length?posNumbers.length+' P.O.':purchaseGroup.length+(purchaseGroup.length===1?' Source':' Sources'))+'</span>':'<button class="po-reference '+(row.po?'complete':'pending')+'" '+(child||inlineSource?'data-source-po-task':'data-po-task')+'="'+escape(supplierTask.id)+'">'+escape(row.po||newPoLabel)+'</button>'))+(!multiple&&row.po&&poTime?'<small class="po-entered-time" aria-description="Task received to first PO 收任务至首次开单用时">'+escape(poTime)+'</small>'+(active?'<small class="po-entered-actor">by '+escape(poEvent?.actor||'—')+'</small>':''):'')+'</td><td class="amount"><b class="gp'+(active&&!child&&gp!=='—'&&row.gp<0.06?' gp-low':'')+'">'+gp+'</b></td><td>'+(multiple?'':'<div class="row-progress" aria-label="Progress '+escape(row.barcode)+'">'+labels.map((label,i)=>'<button class="progress-node '+states[i]+'" data-progress-task="'+escape(row.id)+'" data-progress-index="'+i+'" data-progress-is-source="'+child+'" aria-label="'+escape(label.replace(' / ',' '))+(states[i]==='problem'?' · Problem':states[i]==='complete'?' · Completed':' · Pending')+'" aria-description="'+escape(label.replace(' / ',' '))+'">'+(active?'<span aria-hidden="true">'+(i+1)+'</span>':'')+'</button>').join('')+'</div>')+'</td></tr>');
    }
    const physicalProducts=new Set((allocationContext?.sources||[]).filter(source=>source.received===true&&source.availablePhysical>0).map(source=>JSON.stringify([source.barcode,source.packing,source.ea])));
    const borrowOnly=new Set();
    function stoppedReceipt(row){
      const delivery=supplierDelivery(row,orders);
      return row.po&&!row.procurement?.cancelledPoLine&&delivery.stopped&&cartonCount(delivery.received)&&delivery.due>0?delivery.received:null;
    }
    const unissuedDrafts=new Map();
    function unissuedDraftSources(row){
      if(!collapseUnissuedSources||!active||row.customerShortfall||coverage(row).stock>0||stopWaitingPreviews?.has(row.id))return null;
      if(!unissuedDrafts.has(row.id)){
        const current=sources(row,tasks).filter(source=>!source.procurement?.cancelledPoLine);
        const draftOnly=!current.some(source=>source.po||source.warehouse?.hasPhysicalReceipt||source.inc>0);
        unissuedDrafts.set(row.id,draftOnly?current.filter(assigned):null);
      }
      return unissuedDrafts.get(row.id);
    }
    const inlineIssuedSources=new Map();
    function singleIssuedSource(row){
      if(!active||!collapseUnissuedSources||row.customerShortfall||row.borrowingOutstanding>0||
        stopWaitingPreviews?.has(row.id)||!Number.isSafeInteger(row.ord)||row.ord<=0)return null;
      if(!inlineIssuedSources.has(row.id)){
        // The demand can remain as a shell when the issued P.O. belongs to a separate source.
        const group=sources(row,tasks);
        const contributing=group.filter(source=>!source.procurement?.cancelledPoLine&&source.procurement?.totalCtn>0);
        const purchase=contributing.length===1?contributing[0]:null;
        const cover=coverage(row);
        const fits=group.length>1&&purchase?.po&&purchase.supplierId&&purchase.procurement.totalCtn===row.ord&&
          (purchase.procurement.customerCtn??row.ord)===row.ord&&!purchase.procurement.expectedExtra&&
          purchase.procurement.costing?.mode!=='FOC'&&cover.stock===0&&cover.purchase===row.ord&&
          cover.sourceAssigned[purchase.id]===row.ord&&!assignedExcess(row,row.requested??row.ord)&&
          group.every(source=>!drafts.has(source.id)&&!source.procurementSavePending&&!source.warehouse?.issue&&
            (source.id===purchase.id||(!source.po&&!source.warehouse?.hasPhysicalReceipt&&!(source.warehouse?.accepted>0)&&!source.receiptHistory?.length))&&
            !(source.warehouse?.stock?.cases||[]).some(item=>item.status!=='RESOLVED')&&
            !source.quantityCases?.some(item=>item.kind==='RECEIPT'&&
              (item.decision?.supplierDeliveryDecision==='STOP'||item.receivingIssue===true)));
        inlineIssuedSources.set(row.id,fits?purchase:null);
      }
      return inlineIssuedSources.get(row.id);
    }
    function hasSourceRows(row){
      if(singleIssuedSource(row))return false;
      const unissued=unissuedDraftSources(row);
      if(unissued)return unissued.length>1&&Boolean(expanded?.has(row.id));
      return coverage(row).stock>0||sources(row,tasks).length>1||
        active&&sources(row,tasks).some(source=>stoppedReceipt(source)!==null)||
        active&&row.procurement?.revision&&totals(sources(row,tasks)).customerQty>0&&totals(sources(row,tasks)).customerQty<row.ord;
    }
    function waiting(row,onlyConfirmed=false){
      const stopWaitingPreview=active&&stopWaitingPreviews?.get(row.id);
      if(stopWaitingPreview){
        const {quantity:remaining,label}=stopWaitingPreview;
        return activeColumns('<tr class="source-row waiting-row" data-stop-waiting-preview data-waiting-for="'+escape(row.id)+'">'+
          '<td></td><td></td><td></td><td class="customer-child">'+childMarker+'</td><td class="product-stack"><span class="source-label">'+
          (remaining?'To arrange':'Stop Waiting')+'</span></td><td class="order-quantity">'+(remaining?quantity(remaining):'')+
          '</td><td class="received-quantity"></td><td class="supplier-cell"><span data-stop-waiting-status class="allocation-task-status pending" role="status">'+escape(label)+
          '</span></td><td></td><td></td><td></td><td></td><td></td></tr>');
      }
      const shortfall=row.customerShortfall;
      if(active&&shortfall?.splitRequired)return '';
      const remainder=active&&shortfall?.remainder;
      if(active&&shortfall?.arranged&&!remainder)return '';
      if(remainder){
        const id=escape(row.id);
        const actions=!row.archived&&window.purchaseCustomerAllocation?.remainderActions?.(allocationContext,row.id,remainder.missing);
        const revision=escape(shortfall.revision);
        const stock=actions?.stock?'<button class="btn remainder-stock-action" data-customer-allocate="'+id+'" data-allocation-batch="WHOLE" data-shortfall-remainder="'+revision+'">Use Stock</button>':'';
        const borrow=actions?.borrow?'<button class="btn remainder-stock-action" data-customer-borrow="'+id+'" data-shortfall-remainder="'+revision+'">Borrow</button>':'';
        return activeColumns('<tr class="source-row waiting-row" data-waiting-for="'+id+'"><td></td><td></td><td></td><td class="customer-child">'+childMarker+'</td><td class="product-stack"><span class="source-label">Remainder</span><small>Covered '+quantity(remainder.covered)+' · To arrange '+quantity(remainder.missing)+'</small></td><td class="order-quantity">'+quantity(remainder.quantity)+'</td><td class="received-quantity"></td><td class="supplier-cell">'+stock+' '+borrow+'</td><td></td><td></td><td></td><td></td><td></td></tr>');
      }
      const unplaced=coverage(row).remaining,supply=row.supplyAllocation;
      const confirmedShort=active&&Number.isSafeInteger(supply?.gap)&&supply.gap>0&&sources(row,tasks).some(source=>source.warehouse?.hasPhysicalReceipt===true&&source.warehouse.accepted<source.procurement?.totalCtn&&(source.warehouse.issue||source.quantityCases?.some(item=>item.kind==='RECEIPT'&&item.quantity>0)));
      const buyUnplaced=!onlyConfirmed&&unplaced>0&&!(active&&supply?.unplaced===0);
      const stoppedGap=confirmedShort&&shortfall?.route==='ALLOCATE'&&!row.procurementSavePending&&!row.archived&&
        !row.borrowingOutstanding&&sources(row,tasks).some(source=>stoppedReceipt(source)!==null);
      const draftReplacement=stoppedGap?sources(row,tasks).filter(source=>source.id!==row.id&&source.supplyPurpose==='REPLACE_GAP'&&
        !source.po&&!source.archived&&!source.procurement?.cancelledPoLine&&cartonCount(source.procurement?.totalCtn)&&cartonCount(source.replacementLimit))
        .reduce((sum,source)=>sum+Math.min(source.procurement.totalCtn,source.replacementLimit),0):0;
      const toReplace=stoppedGap?Math.max(0,supply.gap-draftReplacement):0;
      const buy=buyUnplaced||toReplace>0,gapOnly=!buy&&confirmedShort;
      const remaining=buy?(buyUnplaced?unplaced:0)+toReplace:gapOnly?supply.gap:0;
      if(!remaining)return '';
      const quote=active&&!row.archived&&physicalProducts.has(JSON.stringify([row.barcode,row.packing,row.ea]))&&window.purchaseCustomerAllocation?.borrowQuote(allocationContext,row.id);
      const borrow=quote&&quote.demand-quote.assigned===remaining;
      if(gapOnly&&!borrow)return '';
      const waitingLabel=active?(gapOnly?'Shortfall to replenish':'To arrange'):(gapOnly?'少收待补':'待安排需求');
      if(borrow&&!quote.useFree&&!quote.availableLots?.length)borrowOnly.add(row.id);
      return activeColumns('<tr class="source-row waiting-row" data-waiting-for="'+escape(row.id)+'"><td>'+ (inquiry&&buy?inquiryCheck(row):'')+'</td><td></td><td></td>'+(active?'<td class="customer-child">'+childMarker+'</td>':'')+'<td class="product-stack"><span class="source-label">'+waitingLabel+'</span></td><td class="order-quantity">'+quantity(remaining)+'</td><td class="received-quantity">—</td><td class="supplier-cell">'+(buy?'<button class="supplier-plan-link" data-plan-task="'+escape(row.id)+'" aria-label="Arrange remaining demand '+escape(row.barcode)+'" '+(row.archived?'disabled':'')+'>'+person('pending')+'</button>':'')+(borrow?'<button type="button" class="borrow-source-action" data-customer-borrow="'+escape(row.id)+'" title="Borrow stock 借货补足" aria-label="Borrow stock 借货补足"><span class="stock-source-icon" aria-hidden="true"></span></button>':'')+'</td><td></td><td></td><td></td><td></td><td></td></tr>');
    }
    function splitRows(row,index,plan){
      const batches=plan.batches.flatMap(batch=>{const entry=batch.lines.find(entry=>entry.taskId===row.id);return entry?[{...batch,quantity:entry.quantity}]:[];});
      if(batches.length<2)return null;
      const original=line(row,index,null,0,true),cells=original.match(/<td\b[\s\S]*?<\/td>/g),group=sources(row,tasks),sum=totals(group),received=group.reduce((n,source)=>n+(source.warehouse?.stock?.usableReceived??source.warehouse?.accepted??0),0);
      let offset=0;const shownSources=new Set();
      return batches.map((batch,batchIndex)=>{
        const copy=[...cells],take=total=>Math.min(batch.quantity,Math.max(0,total-offset)),batchId=plan.id+'|'+batch.sequence,entitlement=row.batchEntitlements?.find(entry=>entry.id===batchId),planned=entitlement?(entitlement.sources||[]).reduce((sum,source)=>sum+source.quantity,0):take(sum.customerQty);
        copy[0]='<td>'+(inquiry&&batchIndex===0?inquiryCheck(row):'')+'</td>';copy[1]='<td class="row-number">'+String(index+1).padStart(3,'0')+'-'+batch.sequence+'</td>';
        const splitOrigin=batchIndex?'<small><button class="split-origin-link" data-split-origin="'+escape(plan.id)+'" data-split-task="'+escape(row.id)+'">Split Row</button></small>':'';
        copy[4]=copy[4].replace('</td>','<small class="split-batch-label">'+escape(batch.label)+'</small>'+splitOrigin+'</td>');
        copy[5]='<td class="order-quantity"><span class="qty-pair"><span>'+batch.quantity+'</span><span class="quantity-divider" aria-hidden="true">|</span><span>'+(entitlement?Math.min(batch.quantity,coverage(row,batchId).covered):planned)+'</span></span></td>';
        const assignedHere=entitlement?group.filter(source=>entitlement.sources.some(item=>item.id===source.id&&item.quantity>0)):group.filter(assigned);
        copy[6]='<td class="supplier-cell"><button class="supplier-plan-link" data-plan-task="'+escape(row.id)+'" data-plan-batch="'+escape(batchId)+'" aria-label="Supplier plan '+escape(batch.label)+'" '+(row.archived?'disabled':'')+'>'+assignedHere.map(source=>person('complete',source)+escape(name(source.supplierId))).join(' ')+(coverage(row,batchId).remaining>0?person('pending'):'')+'</button></td>';
        copy[7]='<td class="amount net-cost-cell">—</td>';copy[8]='<td class="received-quantity">'+(group.some(source=>source.warehouse?.hasPhysicalReceipt)?entitlement?.metrics.received??take(Math.min(received,row.ord)):'—')+'</td>';copy[9]='<td class="amount">—</td>';
        const inline=entitlement&&assignedHere.length===1&&planned===batch.quantity&&assigned(assignedHere[0])&&assignedHere[0].procurement.totalCtn===batch.quantity&&totals(assignedHere).customerQty===batch.quantity&&(row.batchEntitlements||[]).filter(entry=>entry.sources?.some(source=>source.id===assignedHere[0].id&&source.quantity>0)).length===1?assignedHere[0]:null;
        if(entitlement){const numbers=[...new Set(assignedHere.map(source=>source.po).filter(Boolean))];copy[10]='<td>'+(assignedHere.length?'<span class="po-summary '+(assignedHere.every(source=>source.po)?'complete':'pending')+'">'+escape(numbers.length?numbers.length+' P.O.':assignedHere.length+' Sources')+'</span>':'')+'</td>';}
        if(inline){
          copy[6]=copy[6].replace('class="supplier-plan-link"','class="supplier-plan-link"'+(inline.po?supplierLockAttrs(inline):''));
          const sourceCells=line(inline,index,row,0).match(/<td\b[\s\S]*?<\/td>/g);for(const position of [7,8,9,10])copy[position]=sourceCells[position];shownSources.add(inline.id);
          copy[4]=copy[4].replace(/<span class="gp gp-badge [^"]*"[\s\S]*?<\/span>/g,'');
          const saved=inline.procurement.costing?Number.isSafeInteger(inline.procurement.costing.amountCents):['lpCtn','disc1','disc2','disc3'].every(key=>Number.isFinite(inline[key]));
          if(saved&&!drafts.has(inline.id)&&Number.isFinite(inline.sourceGp)){const badge='<span class="gp gp-badge '+(inline.sourceGp<0.06?'gp-low':'gp-good')+'" aria-description="GP" aria-label="GP '+escape(number(inline.sourceGp*100)+'%')+'">'+escape(number(inline.sourceGp*100)+'%')+'</span>';copy[4]=copy[4].replace('<span class="barcode">'+escape(row.barcode),'<span class="barcode">'+escape(row.barcode)+badge);}
          const foc=sourceCells[4].match(/<small class="source-costing">[\s\S]*?<\/small>/)?.[0];if(foc)copy[4]=copy[4].replace('</td>',foc+'</td>');
        }
        offset+=batch.quantity;
        const stockBatchComplete=stockCompletion(row,batchId)>0;
        if(stockBatchComplete){
          const cover=coverage(row,batchId);
          const mobile=mobileCard(row,{...row,ord:batch.quantity},assignedHere,{
            batchId,position:String(index+1).padStart(3,'0')+'-'+batch.sequence,covered:orderQtyCovered(row,batch.quantity,batchId),
            stockOnly:cover.purchase===0,assignedSource:false,multiple:true,
            problem:assignedHere.some(source=>source.warehouse?.issue||(source.warehouse?.stock?.cases||[]).some(item=>item.status!=='RESOLVED'))
          });
          const desktopProduct=copy[4].slice(copy[4].indexOf('<span class="barcode">'));
          copy[4]='<td class="product-stack">'+mobile.card+desktopProduct;
        }
        const html='<tr class="split-demand-row" '+(stockBatchComplete?'data-mobile-task="complete" data-mobile-stock-batch ':'')+'data-split-parent="'+escape(row.id)+'" data-split-batch="'+escape(plan.id+'|'+batch.sequence)+'"'+(inline?' data-receipt-source-id="'+escape(inline.id)+'"':'')+'>'+copy.join('')+'</tr>';
        const children=(entitlement?assignedHere:batchIndex===0?group:[]).filter(source=>source.procurement?.totalCtn>0&&!shownSources.has(source.id));for(const source of children)shownSources.add(source.id);
        return html+children.map((source,i)=>line(source,index,row,i)).join('')+stockRows(row,batchId);
      }).join('');
    }
    let markup=roots.map((row,index)=>{
      const plan=active&&shipmentPlans.find(plan=>plan.customerId===row.customerId&&plan.orderId===row.orderId&&plan.batches.some(batch=>batch.lines.some(line=>line.taskId===row.id)));
      const split=plan&&splitRows(row,index,plan);
      return split?(split+(stopWaitingPreviews?.has(row.id)?waiting(row):'')):line(row,index,null,0)+(hasSourceRows(row)?(unissuedDraftSources(row)||sources(row,tasks)).filter(source=>(!active||!source.procurement?.cancelledPoLine)&&(!coverage(row).stock||source.procurement?.totalCtn>0)).map((source,i)=>line(source,index,row,i)).join('')+stockRows(row)+waiting(row):waiting(row,true));
    }).join('').replace(/>—</g,'><');
    if(active)markup=markup.replace(/<tr\b([^>]*)>/g,(all,attrs)=>{
      const id=(attrs.match(/data-id="([^"]+)"/)||attrs.match(/data-split-parent="([^"]+)"/))?.[1];
      const row=tasks.find(task=>escape(task.id)===id);if(!row)return all;
      const batchId=attrs.match(/data-split-batch="([^"]+)"/)?.[1];
      const supply=batchId?row.supplyAllocation?.batches?.find(batch=>escape(batch.id)===batchId):row.supplyAllocation;
      const demand=batchId?row.batchEntitlements?.find(batch=>escape(batch.id)===batchId)?.quantity:row.ord;
      const covered=orderQtyCovered(row,demand,batchId||'');
      const allocated=(row.customerShortfall&&!batchId?supply?.received:supply?.planned)??(batchId?row.batchEntitlements?.find(batch=>escape(batch.id)===batchId)?.metrics?.received:row.inc);
      const intent=batchId?null:(row.requested??row.ord);
      const handoff=row.customerShortfall?.route==='SUPPORT_SPLIT';
      let action='none',freeStock=0;
      if(!handoff&&!borrowOnly.has(row.id)&&allocationContext&&window.customerAllocationPlan&&physicalProducts.has(JSON.stringify([row.barcode,row.packing,row.ea]))){try{
        const input={taskId:row.id,batchId:batchId||'WHOLE',version:allocationContext.version,fulfilNow:true};
        const quote=window.customerAllocationPlan.quoteCustomerAllocation(allocationContext,input);
        const firstLot=quote.demand>quote.assigned&&quote.availableLots?.[0];
        if(quote.useFree>0||firstLot)freeStock=quote.freeQuantity+(quote.availableLots||[]).reduce((sum,lot)=>sum+lot.quantity,0);
        const donor=quote.shortage>0&&quote.donors.find(donor=>donor.quantity>=quote.shortage);
        const candidate=firstLot?{...input,stockLots:[{sourceId:firstLot.sourceId,quantity:1}]}:
          quote.useFree>0?input:donor?{...input,borrow:true,donorTaskId:donor.taskId}:input;
        try{window.customerAllocationPlan.planCustomerAllocation(allocationContext,candidate);action='ready';}catch{action='none';}
      }catch{action='none';}}

      const hasOpenLoan=allocationContext?.loans?.some(loan=>loan.outstanding>0&&(loan.lenderTaskId===row.id||loan.borrowerTaskId===row.id));
      return '<tr'+attrs+(covered?' data-order-qty-covered':'')+(hasOpenLoan&&!batchId?' data-open-stock-loan="true"':'')+(borrowOnly.has(row.id)&&!batchId?' data-layout-borrow-only="true"':'')+' data-layout-action="'+action+'"'+(Number.isSafeInteger(allocated)&&allocated>=0?' data-layout-allocation="'+allocated+'"':'')
        +(supply&&!handoff?' data-layout-gap="'+Math.max(0,supply.gap??(supply.planned-supply.received-supply.waiting))+'" data-layout-waiting="'+supply.waiting+'"':'')
        +(Number.isSafeInteger(intent)&&intent>=0?' data-layout-intent="'+intent+'"':'')+
        (action==='ready'&&freeStock>0?' data-free-stock="'+freeStock+'"':'')+'>';
    });
    return active&&window.purchaseDisplayRows?window.purchaseDisplayRows.decorate(markup,{tasks,shipmentPlans,purchaseDisplayOrder,draft:displayDraft,selected:selectedDisplayRows,canMove,inquiry:Boolean(inquiry)}):markup;
  }
  window.purchaseTaskGrid={receivedDate,poLeadTime,stockCoverage,render,totals,sources,progress,progressStates,summaryProgressStates,labels,cost,inquiryText,supplierDelivery,expectedStock};
})();
