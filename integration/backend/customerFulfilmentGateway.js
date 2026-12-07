import wixData from 'wix-data';
import { auth } from '@wix/essentials';
import { items } from '@wix/data';
import { createMasterQuotationHistoryWixStore } from 'backend/masterQuotationHistoryWixStore.js';
import { timingSafeEqual } from 'crypto';
import { getSecret } from 'wix-secrets-backend';
import { handleSalesTaskChat } from 'backend/taskChat.web.js';
import { readCustomerFulfilment, readCustomerTransactionHistory, saveCustomerFulfilment, saveCustomerAccountDocument, readSalesAdjustmentStatus } from 'backend/customerFulfilmentService.js';
async function readPublishedNotes(customerId, lines) {
  if (!Array.isArray(lines) || lines.length > 100 ||
      lines.some(line => typeof line?.id !== 'string' || !line.id || line.id.length > 120 ||
        !Number.isSafeInteger(line.version) || line.version < 1 || typeof line.epoch !== 'string' || line.epoch.length > 40)) {
    throw Error('Invalid quotation note request.');
  }
  const { revisions: store } = createMasterQuotationHistoryWixStore(wixData, auth.elevate(items.patch));
  const ids = lines.map(line => line.id);
  const [revisions, currentNotes] = await Promise.all([store.latestFor(customerId, ids), store.notesFor(customerId, ids)]);
  const notes = [];
  for (const { id, version, epoch } of lines) {
    const record = revisions.get(id);
    if (record?.customerId !== customerId || record.selectionId !== id) continue;
    const { published, pending } = record.snapshot || {};
    const staffNote = currentNotes.get(id) ?? record.snapshot?.staffNote;
    if (pending || !published?.enabled || published.version !== version ||
        (published.selectionEpoch || '') !== epoch || staffNote?.selectionEpoch !== epoch) continue;
    if (typeof staffNote.text === 'string' && staffNote.text.trim()) {
      notes.push({ id, text: staffNote.text.slice(0, 160) });
    }
  }
  return { customerId, notes };
}

export async function handleSalesFulfilment(request){
 const secret=await getSecret('MASTER_INTAKE_SHARED_SECRET'),keys=Object.keys(request.headers||{}).filter(key=>key.toLowerCase()==='authorization'),expected=Buffer.from('Bearer '+secret),actual=Buffer.from(keys.length===1?String(request.headers[keys[0]]):'');
 if(!secret||actual.length!==expected.length||!timingSafeEqual(actual,expected))return {status:401,body:{ok:false,error:'Unauthorized request.'}};
 try{const body=await request.body.json();
 if(!['NCT','GHR'].includes(body.company)||typeof body.customerId!=='string'||!body.customerId||body.customerId.length>100||typeof body.customerName!=='string'||!body.customerName||body.customerName.length>200||typeof body.staff?.staffId!=='string'||!body.staff.staffId||body.staff.staffId.length>100||typeof body.staff?.staffName!=='string'||!body.staff.staffName||body.staff.staffName.length>200||!['QUOTATION_NOTES','HISTORY','READ','SELECT','CANCEL','DOCUMENT','PLAN','ORDER_DATE','ADJUST','ADJUST_STATUS','CHAT_LIST','CHAT_PAGE','CHAT_SAVE'].includes(body.action))throw Error('Invalid Sales fulfilment request.');
 if(body.action==='QUOTATION_NOTES')return {status:200,body:{ok:true,result:await readPublishedNotes(body.customerId,body.input?.lines)}};
 const staff={memberId:'SOURCE_SALES/'+body.staff.staffId,staffId:body.staff.staffId,staffName:body.staff.staffName,customerId:body.customerId,customerName:body.customerName,canSelectShipment:true,canUploadCustomerDocument:false,canPostCustomerAccount:false,canEditShipmentDate:true};
 if(body.action.startsWith('CHAT_'))return {status:200,body:{ok:true,result:await handleSalesTaskChat({company:body.company,staff,action:body.action,requestId:body.requestId,input:body.input})}};
 if(body.action==='ADJUST_STATUS')return {status:200,body:{ok:true,result:await readSalesAdjustmentStatus({company:body.company,staff,input:body.input})}};
 const result=body.action==='HISTORY'?await readCustomerTransactionHistory(body.company,staff,body.customerId):body.action==='READ'?await readCustomerFulfilment(body.company,staff,body.customerId):await (body.action==='DOCUMENT'?saveCustomerAccountDocument:saveCustomerFulfilment)({company:body.company,staff,requestId:body.requestId,input:{...body.input,action:body.action,customerId:body.customerId}});return {status:200,body:{ok:true,result}};
 }catch(error){return {status:400,body:{ok:false,error:String(error?.message||'Sales fulfilment could not be confirmed.')}};}
}
