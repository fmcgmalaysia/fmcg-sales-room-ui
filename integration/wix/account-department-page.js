import { getPrivatePurchasePdf } from 'backend/privatePurchasePdf.web';
import { connectWorkroomAccount } from 'public/wix-workroom-account.js';
import { getStockSaveStatus } from 'backend/stockExceptions.web';
import { handleTaskChat } from 'public/taskChatBridge.js';
import { getCustomerFulfilment, confirmCustomerAccount } from 'backend/customerFulfilment.web';
import { getStockExceptions, saveStockException, getDepartmentMessages, saveDepartmentMessage } from 'backend/stockExceptions.web';
import { getAccountPurchaseOrders, getAccountSettlementStatus, queryAccountPurchaseOrders, planAccountReadIndex, maintainAccountReadIndex, saveAccountInvoiceCheck, saveAccountSettlement } from 'backend/accountPurchase.web';
import { authentication, currentMember } from 'wix-members-frontend';

async function stockReadStatus(error) {
  let timeout;
  try {
    const member = await Promise.race([
      currentMember.getMember(),
      new Promise(resolve => { timeout = setTimeout(() => resolve(null), 2500); })
    ]);
    if (member === undefined) return 'SIGN_IN_REQUIRED';
    if (!member?._id) return 'SESSION_UNCONFIRMED';
    return [error?.status, error?.statusCode, error?.httpStatus].includes(403)
      ? 'ACCESS_DENIED' : 'READ_UNAVAILABLE';
  } catch (_) {
    return 'SESSION_UNCONFIRMED';
  } finally {
    clearTimeout(timeout);
  }
}
import wixLocationFrontend from 'wix-location-frontend';
import { readFinanceInventoryOutlook, readFinanceMonthEnd, previewFinanceMonthEnd, saveFinanceMonthEnd } from 'backend/financeInventoryOutlook.web';
import { getFinanceStockList } from 'backend/stockValuation.web';
import { getOpeningStockAccess, previewOpeningStock, postOpeningStock } from 'backend/openingStock.web';
// PO read and final-Invoice review; payment ledger and Warehouse closure remain unconnected.
$w.onReady(() => {
  const room=$w('#html1');
  connectWorkroomAccount(room, 'finance');
  room.onMessage(async event=>{
    const message=event.data||{};
    if(message.type==='PRIVATE_PURCHASE_PDF_REQUEST'){
      if(!['NCT','GHR'].includes(message.company)||typeof message.requestId!=='string'||message.requestId.length>100||
        !/^[a-f0-9]{32}$/i.test(message.poId||'')||!/^[A-Za-z0-9_-]{10,200}$/.test(message.fileId||'')||
        message.paymentId!=null&&!/^[A-Za-z0-9_-]{1,160}$/.test(message.paymentId))return;
      const reply={type:'PRIVATE_PURCHASE_PDF_RESULT',company:message.company,requestId:message.requestId};
      try{
        const result=await getPrivatePurchasePdf(message.company,'ACCOUNT',{poId:message.poId,fileId:message.fileId,paymentId:message.paymentId});
        room.postMessage({...reply,ok:true,result});
      }catch(_){room.postMessage({...reply,ok:false});}
      return;
    }
    const openingKind = /^FINANCE_OPENING_STOCK_(ACCESS|PREVIEW|SAVE)_REQUEST$/.exec(message.type || '')?.[1];
    if(openingKind){
      const { company, requestId, input } = message;
      if(!['NCT','GHR'].includes(company) || !/^[a-f0-9-]{36}$/i.test(requestId || '') || JSON.stringify(message).length > 2000) return;
      const type = 'FINANCE_OPENING_STOCK_' + openingKind + '_RESULT';
      try {
        const result = openingKind === 'ACCESS' ? await getOpeningStockAccess(company) : openingKind === 'PREVIEW'
          ? await previewOpeningStock(company, input?.barcode, input?.stockAdjustment === true) : await postOpeningStock(company, requestId, input);
        room.postMessage({ type, company, requestId, ok:result.ok !== false, result, error:result.error });
      } catch (_) {
        const error = openingKind === 'SAVE' ? 'Receipt unconfirmed. Retry the same save.' : 'Opening Stock is unavailable. Check Finance access or try again.';
        room.postMessage({ type, company, requestId, ok:false, error });
      }
      return;
    }
    if(message.type==='FINANCE_INVENTORY_OUTLOOK_REQUEST'){
      const {company,requestId,asOf,month,kind,revision}=message;
      if(!['NCT','GHR'].includes(company)||!/^[a-f0-9-]{36}$/i.test(requestId||'')||JSON.stringify(message).length>500)return;
      const base={company,requestId,type:'FINANCE_INVENTORY_OUTLOOK_RESULT'};
      try {
        let result;
        switch(kind) {
          case 'READ': result=await readFinanceInventoryOutlook(company,asOf,month);break;
          case 'ORIGINAL': result=await readFinanceMonthEnd(company,asOf);break;
          case 'PREVIEW': result=await previewFinanceMonthEnd(company,asOf);break;
          case 'SAVE': result=await saveFinanceMonthEnd(company,asOf,revision);break;
          default:return;
        }
        room.postMessage({...base,ok:true,result});
      } catch(error) {
        room.postMessage({...base,ok:false,review:/requires review|requires reconciliation|reconcile stock|closing balance changed/i.test(error?.message||'')});
      }
      return;
    }
    if(message.type==='FINANCE_STOCK_LIST_READ_REQUEST'){
      if(!['NCT','GHR'].includes(message.company)||typeof message.requestId!=='string'||!message.requestId||message.requestId.length>100||JSON.stringify(message).length>2000)return;
      try{const result=await getFinanceStockList(message.company,message.input||{});room.postMessage({type:'FINANCE_STOCK_LIST_READ_RESULT',company:message.company,requestId:message.requestId,ok:true,result});}
      catch(error){room.postMessage({type:'FINANCE_STOCK_LIST_READ_RESULT',company:message.company,requestId:message.requestId,ok:false,error:'Stock could not be confirmed. Refresh the stock list or check your Finance access.',readStatus:await stockReadStatus(error)});}return;
    }
    if(['TASK_CHAT_LIST_REQUEST','TASK_CHAT_PAGE_REQUEST','TASK_CHAT_SAVE_REQUEST'].includes(message.type)&&await handleTaskChat(message,'ACCOUNT',result=>room.postMessage(result)))return;
    if(['DEPARTMENT_MESSAGES_REQUEST','DEPARTMENT_MESSAGE_SAVE_REQUEST'].includes(message.type)){
      if(!['NCT','GHR'].includes(message.company)||message.department!=='ACCOUNT'||typeof message.requestId!=='string'||message.requestId.length>100||JSON.stringify(message).length>200000)return;
      const type=message.type==='DEPARTMENT_MESSAGES_REQUEST'?'DEPARTMENT_MESSAGES_RESULT':'DEPARTMENT_MESSAGE_SAVE_RESULT';
      try{const result=message.type==='DEPARTMENT_MESSAGES_REQUEST'?await getDepartmentMessages(message.company,message.department):await saveDepartmentMessage(message.company,message.department,message.requestId,message.input);room.postMessage({type,company:message.company,requestId:message.requestId,ok:true,result});}
      catch(error){room.postMessage({type,company:message.company,requestId:message.requestId,ok:false,error:error?.message||'Messages could not be confirmed.'});}return;
    }
    if(message.type==='STOCK_SAVE_STATUS_REQUEST'){
      if(!['NCT','GHR'].includes(message.company)||typeof message.requestId!=='string'||message.requestId.length>100)return;
      const response={type:'STOCK_SAVE_STATUS_RESULT',company:message.company,requestId:message.requestId};
      try{room.postMessage({...response,ok:true,result:await getStockSaveStatus(message.company,message.saveRequestId,message.caseId)});}
      catch(_){room.postMessage({...response,ok:false});}
      return;
    }
    if(['STOCK_READ_REQUEST','STOCK_SAVE_REQUEST'].includes(message.type)){
      if(!['NCT','GHR'].includes(message.company)||typeof message.requestId!=='string'||message.requestId.length>100||JSON.stringify(message).length>200000)return;
      const type=message.type==='STOCK_READ_REQUEST'?'STOCK_READ_RESULT':'STOCK_SAVE_RESULT';
      try{const result=message.type==='STOCK_READ_REQUEST'?await getStockExceptions(message.company):await saveStockException(message.company,message.requestId,message.input);room.postMessage({type,company:message.company,requestId:message.requestId,ok:true,result});}
      catch(error){room.postMessage({type,company:message.company,requestId:message.requestId,ok:false,error:error?.message||'Stock request could not be confirmed.'});}return;
    }
    if(message.type==='ACCOUNT_LOGIN_REQUEST'){
      try{await authentication.promptLogin({mode:'login',modal:true});room.postMessage({type:'ACCOUNT_LOGIN_RESULT',ok:true});}
      catch(_){room.postMessage({type:'ACCOUNT_LOGIN_RESULT',ok:false});}return;
    }
    if(message.type==='ACCOUNT_CUSTOMER_CONFIRM_REQUEST'){
      if(!['NCT','GHR'].includes(message.company)||typeof message.requestId!=='string'||!/^[a-f0-9-]{36}$/i.test(message.requestId)||!message.input||JSON.stringify(message).length>5000)return;
      try{const result=await confirmCustomerAccount(message.company,message.requestId,message.input);room.postMessage({type:'ACCOUNT_CUSTOMER_CONFIRM_RESULT',company:message.company,requestId:message.requestId,ok:result.ok===true,result});}
      catch(error){room.postMessage({type:'ACCOUNT_CUSTOMER_CONFIRM_RESULT',company:message.company,requestId:message.requestId,ok:false,error:error?.message||'Customer confirmation could not be verified. Check the result before retrying the same confirmation.'});}return;
    }
    if(message.type==='ACCOUNT_CUSTOMER_LEDGER_REQUEST'){
      if(!['NCT','GHR'].includes(message.company)||typeof message.requestId!=='string'||message.requestId.length>100)return;
      try{const result=await getCustomerFulfilment(message.company);room.postMessage({type:'ACCOUNT_CUSTOMER_LEDGER_RESULT',company:message.company,requestId:message.requestId,ok:true,result});}catch(error){room.postMessage({type:'ACCOUNT_CUSTOMER_LEDGER_RESULT',company:message.company,requestId:message.requestId,ok:false,error:error?.message||'Customer ledger could not be loaded.'});}return;
    }
    if(message.type==='ACCOUNT_QUERY_REQUEST'){
      if(!['NCT','GHR'].includes(message.company)||typeof message.requestId!=='string'||message.requestId.length>100||!message.input||JSON.stringify(message.input).length>5000)return;
      try{const result=await queryAccountPurchaseOrders(message.company,message.input);room.postMessage({type:'ACCOUNT_QUERY_RESULT',company:message.company,requestId:message.requestId,ok:true,result});}
      catch(error){room.postMessage({type:'ACCOUNT_QUERY_RESULT',company:message.company,requestId:message.requestId,ok:false,error:error?.message||'Account records could not be loaded.'});}return;
    }
    if(['ACCOUNT_INDEX_PLAN_REQUEST','ACCOUNT_INDEX_MAINTAIN_REQUEST'].includes(message.type)){
      if(!['NCT','GHR'].includes(message.company)||typeof message.requestId!=='string'||message.requestId.length>100||JSON.stringify(message).length>1000)return;
      const type=message.type==='ACCOUNT_INDEX_PLAN_REQUEST'?'ACCOUNT_INDEX_PLAN_RESULT':'ACCOUNT_INDEX_MAINTAIN_RESULT';
      try{const result=message.type==='ACCOUNT_INDEX_PLAN_REQUEST'?await planAccountReadIndex(message.company):await maintainAccountReadIndex(message.company,message.action,message.generation);room.postMessage({type,company:message.company,requestId:message.requestId,ok:true,result});}
      catch(error){room.postMessage({type,company:message.company,requestId:message.requestId,ok:false,error:error?.message||'Account read index request could not be confirmed.'});}return;
    }
    if(message.type==='ACCOUNT_SETTLEMENT_STATUS_REQUEST'){
     if(!['NCT','GHR'].includes(message.company)||typeof message.requestId!=='string'||message.requestId.length>100)return;
     const {company,requestId,saveRequestId,poId}=message;
     const response={type:'ACCOUNT_SETTLEMENT_STATUS_RESULT',company,requestId};
     try{room.postMessage({...response,ok:true,result:await getAccountSettlementStatus(company,saveRequestId,poId)});}
     catch(_){room.postMessage({...response,ok:false});}
     return;
    }
    if(!['ACCOUNT_ORDERS_REQUEST','ACCOUNT_CHECK_REQUEST','ACCOUNT_SETTLEMENT_REQUEST'].includes(message.type)||!['NCT','GHR'].includes(message.company)||typeof message.requestId!=='string'||message.requestId.length>100||JSON.stringify(message).length>(message.type==='ACCOUNT_SETTLEMENT_REQUEST'&&message.input?.action==='DOCUMENT_UPLOAD'?4250000:200000))return;
    const type=message.type==='ACCOUNT_ORDERS_REQUEST'?'ACCOUNT_ORDERS_RESULT':message.type==='ACCOUNT_SETTLEMENT_REQUEST'?'ACCOUNT_SETTLEMENT_RESULT':'ACCOUNT_CHECK_RESULT';
    try{
      const result=message.type==='ACCOUNT_ORDERS_REQUEST'?await getAccountPurchaseOrders(message.company):message.type==='ACCOUNT_SETTLEMENT_REQUEST'?await saveAccountSettlement(message.company,message.requestId,message.input):await saveAccountInvoiceCheck(message.company,message.requestId,message.input);
      room.postMessage({type,ok:true,company:message.company,requestId:message.requestId,result});
    }catch(error){room.postMessage({type,ok:false,company:message.company,requestId:message.requestId,error:error?.message||'Account request could not be confirmed.'});}
  });
  const maintenanceAction=String(wixLocationFrontend.query.accountIndexAction||'').toUpperCase(),maintenanceCompany=String(wixLocationFrontend.query.accountIndexCompany||'').toUpperCase(),maintenanceGeneration=String(wixLocationFrontend.query.accountIndexGeneration||'').toLowerCase();
  const maintenance=['PLAN','STAGE','ACTIVATE'].includes(maintenanceAction)&&['NCT','GHR'].includes(maintenanceCompany)?`&accountIndexAction=${maintenanceAction}&accountIndexCompany=${maintenanceCompany}${maintenanceAction==='ACTIVATE'&&/^[a-f0-9]{32}$/.test(maintenanceGeneration)?`&accountIndexGeneration=${maintenanceGeneration}`:''}`:'';
  room.src = 'https://fmcgmalaysia.github.io/fmcg-sales-room-ui/account-room/purchase-order-audit-upload-width-20261213.html?v=20261213-finance-audit-upload-width-v1'+maintenance;
});
