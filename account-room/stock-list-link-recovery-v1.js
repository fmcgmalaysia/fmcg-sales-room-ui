// Read-only Finance pane. Cost authorization remains exclusively on the server.
(() => {
 let frame = null, company = '', activeRequest = '', busy = false, openingRequest = null;
 const stockRoot=document.getElementById('financeStockApp'), app=document.getElementById('app');
 let active=false, outlook=false, pageTop=0;
 const openingTypes = new Set(['ACCESS', 'PREVIEW', 'SAVE'].map(kind => 'FINANCE_OPENING_STOCK_' + kind + '_REQUEST'));
 const origin = location.origin, targetOrigin = origin === 'null' ? '*' : origin;
 function visibility(){
  const visible=active&&!outlook;
  app.hidden=active;
  stockRoot.hidden=!visible;
  frame?.contentWindow?.postMessage({type:'FINANCE_STOCK_VISIBILITY',company,visible},targetOrigin);
 }
 window.accountStockList = {
  render({company: selectedCompany, view}) {
   const wasVisible=active&&!outlook;
   if(company!==selectedCompany){
    frame?.remove();frame=null;activeRequest='';busy=false;openingRequest=null;pageTop=0;outlook=false;
    company=selectedCompany;
   }else if(wasVisible&&view!=='stock')pageTop=scrollY;
   active=view==='stock';
   visibility();
   if (!active) return false;
   if (!['NCT','GHR'].includes(selectedCompany)) return true;
   if (frame?.isConnected) {
    if(!wasVisible&&!outlook&&scrollY!==pageTop)window.scrollTo(0,pageTop);
    return true;
   }
   company = selectedCompany; activeRequest = ''; busy = false; openingRequest = null;
   frame = document.createElement('iframe'); frame.title = 'Finance Stock List';
   frame.src = 'stock-list-recovery-v1.html?v=packing-stock-save-recovery-v1&embedded=account&company=' + company;
   frame.style.cssText = 'display:block;width:100%;height:560px;border:0;background:transparent';
   frame.addEventListener('load',visibility);
   stockRoot.replaceChildren(frame); return true;
  },
  setOutlook(visible) { if(active&&outlook!==visible){outlook=visible;visibility();} },
  refresh() { if (frame?.isConnected && !busy) frame.contentWindow.postMessage({type:'STOCK_CONTROL_REFRESH',company},targetOrigin); }
 };
 window.addEventListener('message', event => {
  const message = event.data || {};
  if (frame?.isConnected && event.source === frame.contentWindow && event.origin === origin) {
   if (message.company !== company) return;
   if (message.type === 'FINANCE_OPENING_STOCK_REFRESH') {
    window.accountStockList.refresh(); return;
   }
   if (openingTypes.has(message.type)) {
    if (!/^[a-f0-9-]{36}$/i.test(message.requestId || '') || JSON.stringify(message).length > 2000) return;
    openingRequest = { id: message.requestId, type: message.type.replace('_REQUEST', '_RESULT') };
    parent.postMessage({type:message.type,company,requestId:message.requestId,input:message.input || {}},'*'); return;
   }
   if (message.type === 'STOCK_CONTROL_LAYOUT') {
    if (!frame.hasAttribute('data-finance-stock-dialog-frame') && Number.isFinite(message.height)) frame.style.height = Math.max(560,Math.min(20000,Math.ceil(message.height)))+'px';
    if (typeof message.busy === 'boolean') busy = message.busy; return;
   }
   if (message.type === 'ACCOUNT_LOGIN_REQUEST') { parent.postMessage({type:message.type},'*'); return; }
   if (message.type !== 'FINANCE_STOCK_LIST_READ_REQUEST' || typeof message.requestId !== 'string' || !message.requestId || message.requestId.length > 100 || JSON.stringify(message).length > 2000) return;
   activeRequest = message.requestId; parent.postMessage({type:message.type,company,requestId:activeRequest,input:message.input || {}},'*'); return;
  }
  if (event.source !== parent || !frame?.isConnected) return;
  if (openingRequest && message.type === openingRequest.type && message.requestId === openingRequest.id && message.company === company) {
   openingRequest = null;
   frame.contentWindow.postMessage(message,targetOrigin); return;
  }
  if (message.type === 'ACCOUNT_LOGIN_RESULT') { frame.contentWindow.postMessage(message,targetOrigin); return; }
  if (message.type !== 'FINANCE_STOCK_LIST_READ_RESULT' || message.company !== company || !activeRequest || message.requestId !== activeRequest) return;
  activeRequest=''; frame.contentWindow.postMessage(message,targetOrigin);
 });
})();
