import { receiptDocumentSnapshot, purchaseDocsStatus } from 'backend/purchaseDocsWorkflow.js';
import { requireConfirmedProcurement } from 'backend/purchasePlan.js';
import { canonical, operationId, createOperationJournal } from 'backend/purchaseOperationJournal.js';
import { createHash } from 'crypto';
import { Buffer } from 'buffer';
import { purchaseDocumentName, purchaseDocumentState, purchaseInvoiceDueDate, effectivePurchaseDocuments, purchaseDocumentStates, purchaseDocumentReview, PURCHASE_DOCUMENT_TYPES } from 'backend/purchaseDocumentPolicy.js';
import { projectInvoiceReview } from 'backend/accountPurchaseReview.js';
import { projectPaymentHandoff, projectProcurementHandoff, transitionProcurementHandoff, procurementSubmissionVersion, procurementContentLock } from 'backend/paymentHandoff.js';
export const PURCHASE_ORDER_COLLECTION = 'PurchaseOrders';
const text = value => String(value ?? '').trim();
const finite = value => typeof value === 'number' && Number.isFinite(value);
const date = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const groupKey = row => JSON.stringify([row.supplierId,row.po]);
export function receiptCnRequirements(cases,documents){
  return cases.filter(item=>item.kind==='RECEIPT'&&item.decision?.supplierDeliveryDecision==='STOP'&&item.decision.supplierDecision==='CN_PROMISED').map(item=>({
    caseId:item.id,signature:item.signature,decisionRevision:item.decision.revision,taskId:item.taskId,quantity:item.quantity,
    pending:!documents.some(doc=>doc.type==='CN'&&doc.linked===true&&!doc.superseded&&doc.fileId&&['SHORT_DELIVERY','GOODS_DAMAGED','GOODS_EXPIRED'].includes(doc.cnReason)&&doc.receiptCaseId===item.id&&doc.receiptCaseSignature===item.signature&&doc.receiptDecisionRevision===item.decision.revision)
  }));
}
export function purchaseDocumentDeleteBlocker(row,details,document,staff){
  if(row.supplierAccount?.closed)return 'This document is locked by a closed supplier account. Ask Finance to reopen it.';
  if(!document?.uploadedByStaffId||document.uploadedByStaffId!==staff?.staffId)return 'Only the original uploader can delete this document.';
  if(document.linked!==true||document.superseded||document.deletion)return 'This document is not available for deletion.';
  if(row.state==='HISTORY'||row.invoiceChecked||details.paymentHandoff?.review||(details.finance?.payments||[]).length||(details.finance?.amounts||[]).some(entry=>entry.fileId===document.fileId)||details.procurementHandoff&&!['WITHDRAWN','RETURNED'].includes(details.procurementHandoff.stage))return 'This document is locked by payment or Finance records.';
  if((details.documentIssues||[]).some(issue=>issue.status!=='RESOLVED'&&issue.fileId===document.fileId))return 'This document is locked by an unresolved Finance issue.';
  if(details.documentDeletion)return 'A document deletion is pending. Retry the original deletion.';
  if(!document.fileId||!document.sha256||!document.name)return 'Document identity is incomplete. Contact Admin.';
  return '';
}

// A stored identity survives number changes. Tasks and supplier plans remain authoritative.
export function projectPurchaseOrders({company,workspace,records,now=new Date(),includeCancelled=false}) {
  if(!['NCT','GHR'].includes(company)||workspace.company!==company)throw Error('Select NCT or GHR.');
  const groups=new Map(),used=new Set();
  for(const row of workspace.tasks.filter(row=>text(row.po))) {
    const key=groupKey(row);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row);
  }
  return [...groups.values()].map(allRows=>{
    const rows=allRows.filter(row=>!row.procurement?.cancelledPoLine);
    const cancelledTaskIds=allRows.filter(row=>row.procurement?.cancelledPoLine).map(row=>row.id);
    const cancelled=rows.length===0;
    if(cancelled&&!includeCancelled)return null;
    const allTaskIds=allRows.map(row=>row.id).sort(),taskIds=rows.map(row=>row.id).sort(),first=rows[0]||allRows[0];
    const matches=records.filter(record=>record.company===company&&record.details?.taskIds?.some(id=>allTaskIds.includes(id)));
    if(matches.length>1)throw Error('These tasks belong to different saved purchase orders. Review their P.O. association.');
    const record=matches[0],details=record?.details||{};
    if(record&&(used.has(record._id)||details.taskIds.some(id=>!allTaskIds.includes(id))))throw Error('A saved purchase order was split. Restore its task association before editing it.');
    if(record)used.add(record._id);
    const events=new Map();for(const row of allRows)for(const event of row.history||[])if(event.result==='SAVED'&&event.action.startsWith('PURCHASE_'))events.set(event.id,event);
    const history=[...events.values()].sort((a,b)=>String(a.time).localeCompare(String(b.time)));
    const assigned=history.find(event=>event.action==='PURCHASE_PO_ASSIGNED');
    const id=record?._id||operationId(company,'PURCHASE_ORDER',allTaskIds);
    const supplier=workspace.suppliers.find(item=>item.id===first.supplierId),customer=workspace.customers.find(item=>item.id===first.customerId);
    const complete=rows.every(row=>Number.isSafeInteger(row.procurement?.totalCtn)&&row.procurement.totalCtn>0&&['lpCtn','disc1','disc2','disc3'].every(key=>finite(row[key]))&&row.lpCtn*(1-row.disc1)*(1-row.disc2)-row.disc3>=0);
    const amount=complete?rows.reduce((sum,row)=>sum+(row.procurement.costing?.amountCents??Math.round((row.lpCtn*(1-row.disc1)*(1-row.disc2)-row.disc3)*row.procurement.totalCtn*100)),0)/100:null;
    const commercialEvents=history.filter(event=>event.commercialChanged===true||event.commercialChanged===undefined&&(['PURCHASE_PO_ASSIGNED','PURCHASE_AVERAGE_COST_APPLIED'].includes(event.action)||event.action==='PURCHASE_PLAN_SAVED'&&event.changes?.before!==event.changes?.after||event.action==='PURCHASE_PRICE_SAVED'&&Object.keys(event.changes?.after||{}).some(key=>key!=='manualCostField'&&event.changes.after[key]!==event.changes.before?.[key])));
    const procurementRevision=operationId(commercialEvents.map(event=>event.id).sort());
    const contentVersion=operationId(rows.map(row=>[row.id,row.barcode,row.packing,row.procurement?.totalCtn,row.lpCtn,row.disc1,row.disc2,row.disc3,...(row.procurement?.costing?[row.procurement.costing]:[])]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))));
    const documents=effectivePurchaseDocuments(details.documents||[],procurementRevision,contentVersion,commercialEvents),invoiceDates=documents.filter(doc=>doc.type==='INV'&&!doc.superseded).map(doc=>doc.date).sort();
    const invoiceDate=invoiceDates[0]||null,termDays=Number.isSafeInteger(details.termDays)?details.termDays:null;
    // Invoice dates, receipt closure and payment completion are not inferred from tasks.
    // Their department writers are not connected yet; never offer a premature archive.
    const shortageIssues=rows.filter(row=>row.warehouse?.issue||row.shortage?.financeRequired).map(row=>({taskId:row.id,barcode:row.barcode,name:row.name,customerId:row.customerId,decision:row.shortage||null,receivingIssue:row.warehouse?.issue===true}));
    const quantityCases=rows.flatMap(row=>row.quantityCases||[]).filter(item=>item.kind==='RECEIPT');
    const creditTransfers=(workspace.creditTransfers||[]).filter(entry=>entry.sourceId===id||entry.targetId===id);
    const cnRequirements=receiptCnRequirements(quantityCases,documents);
    const stockCases=rows.flatMap(row=>row.warehouse?.stock?.cases||[]),stockIssues=stockCases.filter(row=>row.status!=='RESOLVED');
    const projected={id,...(cancelledTaskIds.length?{allTaskIds,cancelledTaskIds,cancelled}:{}),...(allRows.some(row=>row.procurementSavePending)?{procurementSavePending:true}:{}),paymentRequestRevision:details.paymentRequestRevision||null,version:operationId(record||null,taskIds,rows.map(row=>row.editVersion),rows.map(row=>row.warehouse),shortageIssues,creditTransfers,...(quantityCases.length?[quantityCases.map(item=>[item.id,item.signature,item.decision?.revision||null])]:[]),...(rows.some(row=>row.procurement?.transportMode)?[rows.map(row=>[row.id,row.procurement?.transportMode||''])]:[])),contentVersion,taskIds,shortageIssues,quantityCases,cnRequirements,stockIssues,stockCases,creditTransfers,
      procurementRevision,procurementContentLocked:Boolean(procurementContentLock(details)),procurementLockReason:procurementContentLock(details),
      number:first.po,company,currency:'MYR',customerId:first.customerId,customerIds:[...new Set(rows.map(row=>row.customerId))],customers:[...new Set(rows.map(row=>row.customerId))].map(id=>({id,name:workspace.customers.find(customer=>customer.id===id)?.name||id})),customerName:[...new Set(rows.map(row=>{const item=workspace.customers.find(customer=>customer.id===row.customerId);return item?.shortName||item?.name||row.customerId;}))].join(' / '),
      shipmentDates:[...new Map(rows.map(row=>[row.orderId,{orderId:row.orderId,customerId:row.customerId,date:row.estimatedShipmentDate,updatedAt:row.shipmentDate?.at||'',updatedBy:row.shipmentDate?.by||''}])).values()],
      selfCollect:rows.some(row=>row.procurement?.transportMode==='SELF_COLLECT'),supplierId:first.supplierId,supplierShortName:supplier?.shortName||supplier?.name||'',supplierName:supplier?.name||'',
      createdAt:details.createdAt||date(assigned?.time),createdBy:details.createdBy||text(assigned?.actor),
      itemCount:new Set(rows.map(row=>JSON.stringify([row.barcode,row.packing]))).size,amount,salesInvoiceComplete:rows.every(row=>row.salesFulfilment?.sourceInvoicedQty>0?row.salesFulfilment.sourceInvoicedQty===(row.warehouse?.stock?.usableReceived??row.warehouse?.accepted):Boolean(text(row.salesInvoiceNumber))&&row.salesInvoiceLocked===true),
      receiptLines:rows.map(row=>({taskId:row.id,hasReceipt:Boolean(row.warehouse)&&row.warehouse.hasPhysicalReceipt!==false,planned:row.procurement?.totalCtn,accepted:row.warehouse?.accepted||0,issue:row.warehouse?.issue===true,decision:row.shortage||null})),
      warehouse:{connected:true,receivedCtn:rows.reduce((sum,row)=>sum+(row.warehouse?.accepted||0),0),complete:rows.every(row=>row.warehouse&&row.warehouse.accepted===row.procurement?.totalCtn&&!row.warehouse.issue),issues:rows.some(row=>row.warehouse?.issue===true)},
      termDays,invoiceDate,dueDate:purchaseInvoiceDueDate(invoiceDate||(details.documentWorkflowV2?documents.find(doc=>doc.fileId===details.procurementHandoff?.submission?.paymentRequest?.basisFileId)?.date:null),termDays),
      chasePayment:details.chasePayment===true,state:cancelled?'HISTORY':'ACTIVE',...(cancelled?{completedAt:history.at(-1)?.time||null}:{}),documents,documentStatus:purchaseDocumentState(documents,details.finalInvoiceComplete===true),
      status:'Awaiting payment records',canArchive:false,archiveBlockers:['Warehouse receipt closure','Completed supplier payment','Final Account verification'],
      history:[...history,...(details.audit||[])].sort((a,b)=>String(a.time).localeCompare(String(b.time))),
      updatedAt:date(details.updatedAt),readAt:now.toISOString()};
    const order={...projected,documentWorkflowV2:details.documentWorkflowV2===true,docsWorkflow:purchaseDocsStatus(projected,details)};
    const settlement={...order,...projectInvoiceReview(order,details)};
    const payment=projectPaymentHandoff(settlement,details,now),reviewed=payment.paymentHandoff.review?.confirmCurrentProcurement===true;
    const documentReviewRequired=reviewed?[]:purchaseDocumentReview(documents,procurementRevision,commercialEvents);
    const reviewedDocuments=documents.map(doc=>({...doc,requiresProcurementReview:documentReviewRequired.includes(doc.fileId)}));
    return {...settlement,...payment,documents:reviewedDocuments,documentReviewRequired,documentStates:purchaseDocumentStates(reviewedDocuments,details.documentIssues||[],cnRequirements),procurementHandoff:projectProcurementHandoff(settlement,details)};
  }).filter(Boolean).sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))||a.number.localeCompare(b.number));
}

export function purchaseOrderList({company,workspace,records,staff,now=new Date()}) {
  return projectPurchaseOrders({company,workspace,records,now,includeCancelled:true}).map(row=>{
    const details=records.find(record=>record._id===row.id)?.details||{};
    return {...row,documents:row.documents.map(document=>{const deleteBlocker=purchaseDocumentDeleteBlocker(row,details,document,staff);return {...document,deleteAllowed:!deleteBlocker,deleteBlocker};})};
  });
}
export function purchaseOrderReadResult({company,rows,names,customerNamesError}) {
  return {company,orders:rows.map(row=>({...row,customerName:(row.customers||[{id:row.customerId,name:row.customerName}]).map(customer=>names.find(item=>item.customerId===customer.id)?.shortName||customer.name).join(' / ')})),customerNamesError,documentsConnected:true,documentTypes:PURCHASE_DOCUMENT_TYPES,documentDeletionConnected:true,paymentConnected:true,paymentRequestsConnected:true,warehouseConnected:true};
}
export function createPurchaseOrderOperations({store,readWorkspace,names,documentService,issueDocument=null,now=()=>new Date()}) {
  const journal=createOperationJournal({store,now});
  async function list(company,staff,availableWorkspace=null){
    if(!names[company])throw Error('Select NCT or GHR.');
    const [workspace,records]=await Promise.all([availableWorkspace||readWorkspace(company,staff),store.all(PURCHASE_ORDER_COLLECTION)]);
    return purchaseOrderList({company,workspace,records,staff,now:now()});
  }
  const activePo = row => row.documents.find(doc => doc.type==='PO'&&doc.linked===true&&!doc.superseded&&doc.fileId);
  function poIssueBlocker(row){
    if(row.procurementLockReason)return row.procurementLockReason;
    if(row.state==='HISTORY'||row.supplierAccount?.closed)return 'The purchase order is closed.';
    if(row.documentIssues?.some(issue=>issue.type==='PO'&&issue.status!=='RESOLVED')||row.documents.some(doc=>doc.invalidatedReason==='Multiple PO files require one current replacement.'))return 'Review the existing P.O. document issue before issuing a PDF.';
    return '';
  }
  const makeIssueModel = (company,row,workspace,supplier,staff) => issueDocument.build({company,order:row,workspace,supplier,staff});
  const issueKey = (model,bytes) => operationId(canonical(model),createHash('sha256').update(bytes).digest('hex'));
  async function previewIssue(company,staff,taskId,canIssue=false){
    if(!issueDocument||!names[company]||typeof taskId!=='string'||!taskId||taskId.length>128)throw Error('Issue P.O.: Select an existing purchase order.');
    const workspace=await readWorkspace(company,staff);
    const row=(await list(company,staff,workspace)).find(item=>item.taskIds.includes(taskId)||item.cancelledTaskIds?.includes(taskId));
    if(!row)throw Error('Issue P.O.: The purchase order is unavailable.');
    if(row.cancelled)return {blocker:'This P.O. was cancelled.'};
    const document=activePo(row);
    if(document)return {fileId:document.fileId,number:row.number};
    requireConfirmedProcurement(row);
    const blocker=poIssueBlocker(row);
    if(blocker)return {blocker};
    const model=makeIssueModel(company,row,workspace,await issueDocument.readSupplier(row.supplierId),staff);
    const bytes=await issueDocument.render(model);
    if(bytes.length>3*1024*1024)throw Error('Issue P.O.: The generated PDF exceeds 3 MiB.');
    return {id:row.id,version:row.version,previewKey:issueKey(model,bytes),model,base64:bytes.toString('base64'),canIssue};
  }
  async function deleteDocument({company,staff,requestId,input}){
    if(!documentService)throw Error('Document deletion is not connected.');
    return journal({collection:names[company].activity,scope:company+'/PURCHASE',requestId,staff,recoverCompleted:undefined,input:{purchaseOrder:input},prepare:async()=>{
      const row=(await list(company,staff)).find(row=>row.id===input.id);requireConfirmedProcurement(row);
      if(!row||row.version!==input.version)throw Error('Purchase order changed. Refresh before saving; your input is retained.');
      const current=await store.read(PURCHASE_ORDER_COLLECTION,row.id),details=current?.details||{},document=details.documents?.find(doc=>doc.fileId===input.fileId);
      const blocker=purchaseDocumentDeleteBlocker(row,details,document,staff);if(blocker)throw Error(blocker);
      const reason=text(input.reason);if(!reason||reason.length>2000)throw Error('Please enter a reason.');
      return {expected:operationId(current),expectedVersion:row.version,document,taskIds:row.taskIds,startedAt:now().toISOString(),trash:{action:'TRASH',company,poId:row.id,fileId:document.fileId,sha256:document.sha256,name:document.name,type:document.type},event:{id:operationId(company,requestId,staff.memberId,'PO_DELETE_AUDIT'),action:'SUPPLIER_DOCUMENT_DELETED',actor:staff.staffName,actorStaffId:staff.staffId,result:'SAVED',message:reason,changes:{fileId:document.fileId,name:document.name,type:document.type,number:document.number,uploadedAt:document.uploadedAt,uploadedBy:document.uploadedBy,uploadedByStaffId:document.uploadedByStaffId,reason}}};
    },apply:async plan=>{
      let current=await store.read(PURCHASE_ORDER_COLLECTION,input.id);
      if(!current)throw Error('Purchase order changed while saving.');
      if(current.details.audit?.some(event=>event.id===plan.event.id))return {ok:true,company,requestId,poId:input.id};
      const pending=current.details.documentDeletion;
      if(!(pending?.requestId===requestId&&pending.fileId===input.fileId&&pending.byStaffId===staff.staffId)){
        const row=(await list(company,staff)).find(row=>row.id===input.id);requireConfirmedProcurement(row);
        if(operationId(current)!==plan.expected||row?.version!==plan.expectedVersion)throw Error('Purchase order changed while saving.');
        const blocker=purchaseDocumentDeleteBlocker(row,current.details,current.details.documents.find(doc=>doc.fileId===input.fileId),staff);if(blocker)throw Error(blocker);
        // Remove the financial association before the external side effect. The journal retains the exact file and request for recovery.
        const deletion={requestId,fileId:input.fileId,by:staff.staffName,byStaffId:staff.staffId,at:plan.startedAt};
        await store.update(PURCHASE_ORDER_COLLECTION,{...current,details:{...current.details,documentDeletion:deletion,documents:current.details.documents.map(doc=>doc.fileId===input.fileId?{...doc,linked:false,deletion:{...deletion,state:'PENDING'}}:doc)}});
      }
      const receipt=await documentService(plan.trash);
      if(receipt?.ok!==true||receipt.trashed!==true||receipt.fileId!==plan.trash.fileId||receipt.company!==company||receipt.poId!==input.id||receipt.sha256!==plan.trash.sha256||receipt.name!==plan.trash.name)throw Error('Document deletion could not be confirmed. Retry the same deletion.');
      current=await store.read(PURCHASE_ORDER_COLLECTION,input.id);
      if(current?.details.documentDeletion?.requestId!==requestId||current.details.documentDeletion.byStaffId!==staff.staffId)throw Error('Document deletion state changed. Contact Admin.');
      const at=now().toISOString(),event={...plan.event,time:at};
      await store.update(PURCHASE_ORDER_COLLECTION,{...current,details:{...current.details,documentDeletion:null,updatedAt:at,documents:current.details.documents.map(doc=>doc.fileId===input.fileId?{...doc,linked:false,deletion:{...doc.deletion,state:'DELETED',at}}:doc),audit:[...(current.details.audit||[]),event]}});
      return {ok:true,company,requestId,poId:input.id,savedAt:at};
    }});
  }
  async function save({company,staff,requestId,input}) {
    if(!names[company]||!input||!['DOCUMENT_ISSUE_RESPONSE','CHASE','TERM','DOCUMENT','ISSUE_PO','DELETE_DOCUMENT','ACK_PAYMENT','REQUEST_PAYMENT','SUBMIT_FINANCE','WITHDRAW_FINANCE','REQUEST_RETURN'].includes(input.action))throw Error('Unsupported purchase order action.');
    if(input.action==='CHASE'){
      const key=operationId(company+'/PURCHASE',requestId,staff?.memberId);
      const prior=await store.read(names[company].activity,operationId(key,'RESULT')),prepared=await store.read(names[company].activity,key);
      if(!prior&&!prepared)throw Error('Please use Messages to contact Account. The old payment reminder has been retired.');
    }
    if(input.action==='DELETE_DOCUMENT')return deleteDocument({company,staff,requestId,input});
    if(input.action==='TERM'&&/^[a-f0-9-]{36}$/i.test(requestId||'')&&staff?.memberId&&staff.staffId&&staff.staffName
      &&typeof input.id==='string'&&input.id&&Number.isSafeInteger(input.termDays)&&input.termDays>=0&&input.termDays<=3650){
      const stored=await store.read(PURCHASE_ORDER_COLLECTION,input.id);
      if(stored?.company===company&&stored.details?.termDays===input.termDays){
        const activity=names[company].activity,key=operationId(company+'/PURCHASE',requestId,staff.memberId);
        const [prepared,receipt]=await Promise.all([store.read(activity,key),store.read(activity,operationId(key,'RESULT'))]);
        if(!prepared&&!receipt){
          const row=(await list(company,staff)).find(item=>item.id===input.id);
          requireConfirmedProcurement(row);
          if(!row||row.version!==input.version)throw Error('Purchase order changed. Refresh before saving; your input is retained.');
          if(row.supplierAccount?.closed)throw Error('Purchase order changed. Ask Finance to reopen the closed supplier account before editing.');
          if(stored.details.documentDeletion)throw Error('A document deletion is pending. Retry the original deletion.');
          if(stored.details.procurementHandoff&&!row.procurementHandoff?.editable)throw Error('Procurement handoff has locked payment terms. Request return before editing.');
          if(row.termDays===input.termDays)return {ok:true,company,requestId,poId:row.id,unchanged:true};
        }
      }
    }
    const issuing=input.action==='ISSUE_PO';
    if(issuing&&(!documentService||!issueDocument||typeof input.id!=='string'||typeof input.version!=='string'||typeof input.previewKey!=='string'||!(/^[a-f0-9]{32}$/).test(input.previewKey)))throw Error('Issue P.O.: Open a fresh P.O. preview.');
    let payload=null,journalInput=issuing?{id:input.id,version:input.version,action:input.action,previewKey:input.previewKey}:input;
    if(input.action==='DOCUMENT'){
      if(!documentService)throw Error('Document upload is not connected.');
      if(typeof input.base64!=='string'||input.base64.length>4194304||!/^[A-Za-z0-9+/]+={0,2}$/.test(input.base64))throw Error('Select a PDF up to 3 MiB.');
      const bytes=Buffer.from(input.base64,'base64');
      if(bytes.length<5||bytes.length>3*1024*1024||bytes.subarray(0,5).toString()!=='%PDF-'||bytes.toString('base64')!==input.base64)throw Error('Select a valid PDF up to 3 MiB.');
      payload=input.base64;
      journalInput={id:input.id,version:input.version,action:'DOCUMENT',type:input.type,date:input.date,number:text(input.number),reason:text(input.reason),declaredCents:input.declaredCents,...(input.type==='GRN'?{receiptQuantity:input.receiptQuantity,receiptVersion:input.receiptVersion}:{}),sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length,...(input.type==='CN'?{cnReason:text(input.cnReason),receiptCaseId:text(input.receiptCaseId),receiptCaseSignature:text(input.receiptCaseSignature),receiptDecisionRevision:text(input.receiptDecisionRevision)}:{}),...(input.issueId?{issueId:input.issueId}:{})};
    }
    return journal({collection:names[company].activity,scope:company+'/PURCHASE',requestId,staff,recoverCompleted:undefined,input:{purchaseOrder:journalInput},prepare:async()=>{
      const workspace=issuing?await readWorkspace(company,staff):null;
      const rows=await list(company,staff,workspace),row=rows.find(row=>row.id===input.id&&!row.cancelled);
      requireConfirmedProcurement(row);
      if(!row||row.version!==input.version)throw Error('Purchase order changed. Refresh before saving; your input is retained.');
      const current=await store.read(PURCHASE_ORDER_COLLECTION,row.id),before=current?.details||{};
      if(row.supplierAccount?.closed&&input.action!=='ACK_PAYMENT')throw Error('Purchase order changed. Ask Finance to reopen the closed supplier account before editing.');
      if(before.documentDeletion)throw Error('A document deletion is pending. Retry the original deletion.');
      const reason=issuing?'Issued purchase order PDF.':text(input.reason);if(!reason||reason.length>2000)throw Error('Please enter a reason.');
      let documentInput=input;
      let documentDigest=journalInput;
      let issuedSupplier;
      if(issuing){
        if(activePo(row))throw Error('Issue P.O.: A current PDF is already stored. Reopen the P.O. button to view it.');
        const blocker=poIssueBlocker(row);
        if(blocker)throw Error('Issue P.O.: '+blocker);
        issuedSupplier=await issueDocument.readSupplier(row.supplierId);
        const model=makeIssueModel(company,row,workspace,issuedSupplier,staff);
        const bytes=await issueDocument.render(model);
        if(issueKey(model,bytes)!==input.previewKey)throw Error('Issue P.O.: The preview changed. Reopen Review P.O.');
        if(bytes.length>3*1024*1024)throw Error('Issue P.O.: The generated PDF exceeds 3 MiB.');
        payload=bytes.toString('base64');
        documentInput={type:'PO',number:row.number};
        documentDigest={sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length};
      }
      /** @type {Record<string, any>} */
      let patch;
      let upload;
      if(input.action==='DOCUMENT_ISSUE_RESPONSE'){
        const issue=(before.documentIssues||[]).find(item=>item.id===input.issueId);
        if(row.state==='HISTORY'||!issue||issue.status!=='OPEN'||!row.documents.some(doc=>doc.fileId===issue.fileId&&doc.sha256===issue.sha256&&!doc.superseded))throw Error('Purchase order changed. Select an open document issue.');
        patch={documentIssues:before.documentIssues.map(item=>item.id===issue.id?{...item,status:'AWAITING_REVIEW',response:{reason,at:now().toISOString(),by:staff.staffName,byStaffId:staff.staffId}}:item)};
      }else if(input.action==='REQUEST_PAYMENT'){
        const credits=row.documents.filter(doc=>doc.type==='CN'&&!doc.superseded);
        if(rows.some(other=>other.id!==row.id&&other.documents.some(doc=>doc.type==='CN'&&!doc.superseded&&credits.some(credit=>credit.fileId===doc.fileId||credit.sha256&&credit.sha256===doc.sha256))))throw Error('Payment request CN is also linked to another PO. Account must resolve its allocation.');
        const requestedRow={...row,documentWorkflowV2:true,termDays:input.termDays,paymentRequestRevision:requestId};
        patch={documentWorkflowV2:true,termDays:input.termDays,paymentRequestRevision:requestId,procurementHandoff:transitionProcurementHandoff(requestedRow,before,input,{at:now().toISOString(),by:staff.staffName,byStaffId:staff.staffId},'PURCHASE'),paymentHandoff:{...(before.paymentHandoff||{}),review:null}};
      }else if(['SUBMIT_FINANCE','WITHDRAW_FINANCE','REQUEST_RETURN'].includes(input.action)){
        patch={procurementHandoff:transitionProcurementHandoff(row,before,input,{at:now().toISOString(),by:staff.staffName,byStaffId:staff.staffId},'PURCHASE'),...(input.action==='SUBMIT_FINANCE'?{chasePayment:input.urgent===true}:{})};
      }else if(input.action==='DOCUMENT'||issuing){
        if(!row.supplierId)throw Error('Select a supplier before uploading documents.');
        if(!issuing&&row.documentWorkflowV2&&['DO','CN'].includes(documentInput.type))throw Error('Select the current document workflow. Finance records the supplier Credit Note.');
        const receipt=documentInput.type==='GRN'?receiptDocumentSnapshot(row):null;
        if(documentInput.type==='GRN'&&(!receipt||documentInput.receiptVersion!==receipt.version||documentInput.receiptQuantity!==receipt.quantity))throw Error('Purchase order changed. Confirm the actual Warehouse receipt before uploading GRN.');
        if(documentInput.type==='GRN'&&row.invoiceChecked)throw Error('Purchase order changed. Ask Finance to reopen the reconciliation before replacing GRN.');
        if(documentInput.type==='PO'&&procurementContentLock(before))throw Error(procurementContentLock(before));
        const issue=documentInput.issueId?(before.documentIssues||[]).find(item=>item.id===documentInput.issueId):null;
        if(documentInput.issueId&&(row.state==='HISTORY'||!issue||issue.status!=='OPEN'||issue.type!==documentInput.type||!row.documents.some(doc=>doc.fileId===issue.fileId&&doc.sha256===issue.sha256&&!doc.superseded)))throw Error('Purchase order changed. Select an open issue for this document type.');
        if(['INV','CN','GRN','REBATE'].includes(documentInput.type)&&(!Number.isSafeInteger(documentInput.declaredCents)||documentInput.declaredCents<=0||documentInput.declaredCents>999999999999))throw Error('Enter the supplier document amount in MYR.');
        let cnMetadata={};
        if(documentInput.type==='CN'){
          if(!['DISCOUNT_REBATE','SHORT_DELIVERY','GOODS_DAMAGED','GOODS_EXPIRED'].includes(documentInput.cnReason))throw Error('Purchase order changed. Select one CN reason.');
          if(documentInput.receiptCaseId){
            const required=row.cnRequirements.find(item=>item.caseId===documentInput.receiptCaseId);
            if(documentInput.cnReason==='DISCOUNT_REBATE'||!required||required.signature!==documentInput.receiptCaseSignature||required.decisionRevision!==documentInput.receiptDecisionRevision)throw Error('Purchase order changed. The CN shortfall decision changed. Refresh and select the current case.');
            cnMetadata={receiptCaseId:required.caseId,receiptCaseSignature:required.signature,receiptDecisionRevision:required.decisionRevision};
          }else if(documentInput.receiptCaseSignature||documentInput.receiptDecisionRevision)throw Error('Purchase order changed. Select the CN shortfall case.');
          cnMetadata={...cnMetadata,cnReason:documentInput.cnReason};
        }
        const uploadDate=now().toISOString();
        const localDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(uploadDate));
        const documentDate=documentInput.date||['year','month','day'].map(type=>localDate.find(part=>part.type===type).value).join('-');
        const name=purchaseDocumentName({date:documentDate,supplierShortName:row.supplierShortName,type:documentInput.type,number:documentInput.number});
        if(row.documents.some(doc=>doc.linked&&!doc.superseded&&doc.sha256===documentDigest.sha256&&doc.type===documentInput.type&&doc.number===text(documentInput.number)))throw Error('This document is already linked to the purchase order.');
        const allocated=await documentService({action:'ALLOCATE',company});
        upload={action:'UPLOAD',company,poId:row.id,fileId:allocated.fileId,name,type:documentInput.type,sha256:documentDigest.sha256};
        const document={fileId:allocated.fileId,name,type:documentInput.type,number:text(documentInput.number),date:documentDate,...cnMetadata,size:documentDigest.size,sha256:documentDigest.sha256,linked:true,...(receipt?{receiptQuantity:receipt.quantity,receiptVersion:receipt.version}:{}),...(Number.isSafeInteger(documentInput.declaredCents)?{declaredCents:documentInput.declaredCents}:{}),uploadedAt:uploadDate,uploadedBy:staff.staffName,uploadedByStaffId:staff.staffId,...(issuing?{systemIssued:true}:{}),
          ...(['PO','PI','SO','INV','CN'].includes(documentInput.type)?{procurementRevision:row.procurementRevision}:{}),
          ...(documentInput.type==='PO'?{contentVersion:row.contentVersion}:{}),
          ...(issue?{superseded:true,pendingIssueId:issue.id}:{})};
        patch={...(receipt?{documentWorkflowV2:true}:{}),documents:[...(before.documents||[]).map(doc=>['PO','GRN'].includes(documentInput.type)&&!issue&&doc.type===documentInput.type&&doc.linked?{...doc,superseded:true,supersededBy:document.fileId}:doc),document],...(documentInput.type==='INV'?{finalInvoiceComplete:true}:{}),...(issue?{documentIssues:before.documentIssues.map(item=>item.id===issue.id?{...item,status:'AWAITING_REVIEW',response:{reason,fileId:document.fileId,sha256:document.sha256,at:document.uploadedAt,by:staff.staffName,byStaffId:staff.staffId}}:item)}:{})};
      } else if(input.action==='ACK_PAYMENT'){
        const payment=row.finance.payments.find(payment=>payment.id===input.paymentId&&payment.confirmed&&payment.direction!=='REFUND'&&payment.proof?.linked);
        if(!payment)throw Error('Select an actual payment notification.');
        const acknowledgements=before.paymentHandoff?.acknowledgements||[];
        if(acknowledgements.some(entry=>entry.paymentId===payment.id&&entry.sha256===payment.proof.sha256))throw Error('This payment notification was already acknowledged.');
        patch={paymentHandoff:{...(before.paymentHandoff||{}),acknowledgements:[...acknowledgements,{paymentId:payment.id,sha256:payment.proof.sha256,by:staff.staffName,byStaffId:staff.staffId,at:now().toISOString()}]}};
      } else if(input.action==='CHASE'){
        if(before.procurementHandoff&&!row.procurementHandoff.submitted)throw Error('Procurement handoff must be submitted before chasing payment.');
        if(typeof input.enabled!=='boolean'||input.enabled===row.chasePayment)throw Error('Payment chase has not changed.');
        patch={chasePayment:input.enabled};
      } else {
        if(procurementContentLock(before))throw Error(procurementContentLock(before));
        if(before.procurementHandoff&&!row.procurementHandoff.editable)throw Error('Procurement handoff has locked payment terms. Request return before editing.');
        if(!Number.isSafeInteger(input.termDays)||input.termDays<0||input.termDays>3650)throw Error('Enter payment terms from 0 to 3650 days.');
        if(input.termDays===row.termDays)throw Error('Payment term has not changed.');
        patch={termDays:input.termDays};
      }
      const at=now().toISOString(),event={id:operationId(company,requestId,staff.memberId,'PO_AUDIT'),action:input.action==='ACK_PAYMENT'?'PAYMENT_NOTIFICATION_ACKNOWLEDGED':upload?'SUPPLIER_DOCUMENT_UPLOADED':input.action==='CHASE'?'PAYMENT_CHASE_CHANGED':'PAYMENT_TERM_CHANGED',time:at,actor:staff.staffName,actorStaffId:staff.staffId,result:'SAVED',message:reason,changes:upload?{type:documentInput.type,number:text(documentInput.number),date:patch.documents.at(-1).date,fileId:upload.fileId,name:upload.name,reason,...(input.type==='CN'?{cnReason:input.cnReason,receiptCaseId:text(input.receiptCaseId),receiptCaseSignature:text(input.receiptCaseSignature),receiptDecisionRevision:text(input.receiptDecisionRevision),date:patch.documents.at(-1).date}:{})}:{before:Object.fromEntries(Object.keys(patch).map(key=>[key,row[key]])),after:patch,reason}};
      const record={...(current||{}),_id:row.id,title:row.id,company,details:{...before,taskIds:row.allTaskIds||row.taskIds,createdAt:row.createdAt,createdBy:row.createdBy,...patch,updatedAt:at,audit:[...(before.audit||[]),event]}};
      if('procurementHandoff' in patch&&patch.procurementHandoff)event.action='PROCUREMENT_'+input.action;
      if(input.action==='DOCUMENT_ISSUE_RESPONSE')event.action='SUPPLIER_DOCUMENT_ISSUE_RESPONSE';
      return {record,expected:current?operationId(current):null,expectedVersion:row.version,expectedBasis:procurementSubmissionVersion(row),event,...(upload?{upload}:{}),...(issuedSupplier?{issuedSupplier}:{})};
    },apply:async plan=>{
      const current=await store.read(PURCHASE_ORDER_COLLECTION,plan.record._id);
      if(!current?.details?.audit?.some(event=>event.id===plan.event.id)) {
        if((current?operationId(current):null)!==plan.expected)throw Error('Purchase order changed while saving.');
        if(plan.expectedVersion){
          const workspace=plan.issuedSupplier?await readWorkspace(company,staff):null;
          const latest=(await list(company,staff,workspace)).find(row=>row.id===plan.record._id);
          requireConfirmedProcurement(latest);
          if(latest?.version!==plan.expectedVersion||plan.expectedBasis&&procurementSubmissionVersion(latest)!==plan.expectedBasis)throw Error('Purchase order changed while saving.');
          if(plan.issuedSupplier&&!payload){
            const model=makeIssueModel(company,latest,workspace,plan.issuedSupplier,staff);
            const bytes=await issueDocument.render(model);
            if(createHash('sha256').update(bytes).digest('hex')!==plan.upload.sha256)throw Error('Issue P.O.: The original PDF could not be reproduced. Retain this request.');
            payload=bytes.toString('base64');
          }
        }
        if(plan.upload){
          const receipt=await documentService({...plan.upload,base64:payload});
          if(receipt.ok!==true||receipt.fileId!==plan.upload.fileId||receipt.sha256!==plan.upload.sha256||receipt.company!==company||receipt.poId!==plan.record._id||receipt.name!==plan.upload.name)throw Error('Document upload receipt mismatch.');
          // Persist association only after Drive confirms the exact preallocated file.
          const document=plan.record.details.documents.find(doc=>doc.fileId===receipt.fileId);
          document.url='https://drive.google.com/file/d/'+receipt.fileId+'/view';
        }
        if(current)await store.update(PURCHASE_ORDER_COLLECTION,plan.record);else await store.insert(PURCHASE_ORDER_COLLECTION,plan.record);
      }
      return {ok:true,company,requestId,poId:plan.record._id,savedAt:plan.event.time};
    }});
  }
  return {list,save,previewIssue};
}
