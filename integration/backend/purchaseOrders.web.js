import { PROCUREMENT_SAVE_PENDING } from 'backend/purchasePlan.js';
import { webMethod, Permissions } from 'wix-web-module';
import wixData from 'wix-data';
import { getPurchaseStaffContext } from 'backend/purchaseAccess.js';
import { PURCHASE_COLLECTIONS, projectPurchaseWorkspace } from 'backend/purchaseProjection.js';
import { createPurchaseOrderOperations, purchaseOrderReadResult } from 'backend/purchaseOrderWorkflow.js';
import { requestPurchaseDocument } from 'backend/purchaseDocumentClient.js';
import { readCustomerShortNames } from 'backend/customerNamesClient.js';
import { buildPurchaseIssue, purchaseIssueSupplier, renderPurchaseIssue } from 'backend/purchaseIssueDocument.js';
const options={suppressAuth:true,consistentRead:true};
const store={
  async all(collection){let page=await wixData.query(collection).limit(1000).find(options),rows=[...page.items];while(page.hasNext()){page=await page.next();rows.push(...page.items);}return rows;},
  async read(collection,id){const page=await wixData.query(collection).eq('_id',id).limit(2).find(options);if(page.items.length>1)throw Error('Duplicate purchase order record.');return page.items[0]||null;},
  insert:(collection,row)=>wixData.insert(collection,row,{suppressAuth:true}),
  update:(collection,row)=>wixData.update(collection,row,{suppressAuth:true}),
  remove:(collection,id)=>wixData.remove(collection,id,{suppressAuth:true})
};
const orders=createPurchaseOrderOperations({store,names:PURCHASE_COLLECTIONS,documentService:requestPurchaseDocument,issueDocument:{
  readSupplier:async id=>{
    const page=await wixData.query('SharedSuppliers').eq('title',id).limit(2).find(options);
    if(page.items.length!==1)throw Error('Issue P.O.: Confirm a unique supplier profile.');
    return purchaseIssueSupplier(page.items[0]);
  },
  build:buildPurchaseIssue,render:renderPurchaseIssue
},readWorkspace:async(company,staff)=>{
  const names=PURCHASE_COLLECTIONS[company];
  const [orderRows,tasks,activity,suppliers]=await Promise.all([store.all(names.orders),store.all(names.tasks),store.all(names.activity),store.all('SharedSuppliers')]);
  return projectPurchaseWorkspace({company,orders:orderRows,tasks,activity,suppliers,staff,confirmedState:undefined});
}});
export const getPurchaseOrders=webMethod(Permissions.SiteMember,async(company,previewTaskId=undefined)=>{
  const staff=await getPurchaseStaffContext(company,'VIEW');
  if(previewTaskId!==undefined){
    const canIssue=await getPurchaseStaffContext(company,'EDIT').then(()=>true,()=>false);
    return orders.previewIssue(company,staff,previewTaskId,canIssue);
  }
  const rows=await orders.list(company,staff);
  let names=[],customerNamesError='';
  try {names=await readCustomerShortNames([...new Set(rows.flatMap(row=>row.customerIds||[row.customerId]))]);if(names.some(row=>!row.shortName))customerNamesError='客户 Short Name 尚未填写；该客户暂显示已保存名称。';}
  catch (_){customerNamesError='客户 Short Name 暂时无法读取，采购单保留已保存名称。';}
  return purchaseOrderReadResult({company,rows,names,customerNamesError});
});
export const savePurchaseOrder=webMethod(Permissions.SiteMember,async(company,requestId,input)=>{
  const staff=await getPurchaseStaffContext(company,'EDIT');
  try{return await orders.save({company,requestId,input,staff});}
  catch(error){if(error?.message===PROCUREMENT_SAVE_PENDING)return {ok:false,requestId,retryable:true,error:PROCUREMENT_SAVE_PENDING};
    const message=String(error?.message||'');
    const safe=/^(Issue P\.O\.: |Payment request |Only the original uploader can delete this document\.|This document is (not available for deletion|locked by payment or Finance records)\.|A document deletion is pending\.|Document identity is incomplete\.|Document deletion (is not connected|could not be confirmed|state changed)\.|Procurement handoff |Select an actual payment notification|This payment notification was already acknowledged|Unsupported purchase order action\.|Document upload is not connected\.|Select a (valid )?PDF up to 3 MiB\.|Purchase order changed\.|Purchase order changed while saving\.|Please enter a reason\.|Select a supplier before uploading documents\.|This document is already linked to the purchase order\.|Payment chase has not changed\.|Enter payment terms from 0 to 3650 days\.|Payment term has not changed\.|Enter the supplier document date\.|Select (PO, )?INV, CN, SO, PI or DO\.|Enter the supplier document amount in MYR\.|Supplier short name and document number are required\.|Purchase document service is not configured\.|Upload credentials do not match\.|Document service unavailable\.|Document upload could not be confirmed\.|A save is still processing\.)/.test(message);
    return {ok:false,requestId,error:safe?message:'Purchase order save could not be confirmed. Retry the same save.'};
  }
});
