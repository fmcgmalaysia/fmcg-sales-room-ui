const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const version = '20261129-warehouse-mobile-incoming-v1';
const input = path.resolve(process.argv[2]);
const output = path.resolve(process.argv[3]);

function edit(name, changes) {
  let source = fs.readFileSync(path.join(input, name), 'utf8');
  for (const [before, after] of changes) {
    assert.equal(source.split(before).length, 2, `Expected one Warehouse anchor in ${name}: ${before}`);
    source = source.replace(before, () => after);
  }
  fs.writeFileSync(path.join(output, name), source);
}

fs.mkdirSync(output, {recursive: true});
edit('index.html', [
  ['<meta name="build" content="20261120-warehouse-incoming-receipt-review-v1">', `<meta name="build" content="${version}">`],
  ['<script type="module" src="../account-menu/workroom-account.js', `<link rel="stylesheet" href="mobile-incoming.css?v=${version}">\n<script type="module" src="../account-menu/workroom-account.js`],
  ['<small>进行中</small>', ''],
  ['<small>本月完成</small>', ''],
  ['<option value="">All Suppliers 全部供应商</option>', '<option value="">All Suppliers</option>'],
  ['<p id="entryPo"></p>', '<p id="entryPo"></p><div class="incoming-entry-meta"><span id="entryDo" class="incoming-do"></span><button id="entryReview" class="wh-review" type="button">Review P.O.</button></div>'],
  ['workroom.js?v=20261114-warehouse-incoming-heading-v1', `workroom.js?v=${version}`],
  ['app.js?v=20261120-warehouse-incoming-receipt-review-v1', `app.js?v=${version}`],
]);
edit('workroom.js', [
  ['function incoming(rows,title){', `function incomingDocumentStatus(state) {
 const status={AVAILABLE:['blue','DO Uploaded'],MISSING:['orange','DO Pending'],PROBLEM:['red','DO Needs Review']};
 return status[state]||['gray','DO Status Unavailable'];
}
function incomingMobile(rows) {
 if (!rows.length) return '<p class="incoming-mobile-empty">No tasks 暂无任务</p>';
 return '<ul class="incoming-mobile-list" aria-label="Incoming purchase orders">'+rows.map((row,index)=>{
  const [tone,documentStatus]=incomingDocumentStatus(row.documentState);
  const last=row.history.findLast(event=>event.lines.some(line=>line.kind!=='CORRECTION'&&(line.accepted>line.beforeAccepted||line.rejected>line.beforeRejected)));
  const receivedAt=last&&stamp(last.at);
  const label=row.status==='COMPLETE'?'View receipt':'Open receipt';
  return '<li><button type="button" class="incoming-card" data-entry="'+esc(row.id)+'" aria-label="'+label+' '+esc(row.number)+' · '+esc(row.supplierName)+'"><span class="incoming-row"><small>Row</small><b>'+String(index+1).padStart(3,'0')+'</b></span><span class="incoming-card-content"><strong>'+esc(row.supplierName)+'</strong><span class="incoming-transport">'+(row.selfCollect?'Self Collect':'Deliver by Supplier')+'</span><span class="incoming-po"><small>Our P.O. No.</small><b>'+esc(row.number)+'</b></span><span class="incoming-meta"><span class="incoming-do '+tone+'">'+esc(documentStatus)+'</span>'+(receivedAt&&receivedAt!=='—'?'<time datetime="'+esc(last.at)+'">'+(row.status==='COMPLETE'?'Received ':'Last received ')+esc(receivedAt.split(' ')[0])+'</time>':'')+'</span></span><span class="incoming-chevron" aria-hidden="true">›</span></button></li>';
 }).join('')+'</ul>';
}
function incoming(rows,title){`],
  ['return \'<section class="warehouse-section panel">\'+(title.startsWith(\'Receiving History\')?', 'const history=title.startsWith(\'Receiving History\');\n return \'<section class="warehouse-section panel\'+(history?\'\':\' incoming-panel\')+\'">\'+(history?'],
  ["+'</tbody></table></div></section>';\n}\nfunction relative", "+'</tbody></table></div>'+(history?'':'<div class=\"incoming-mobile\">'+incomingMobile(visible)+'</div>')+'</section>';\n}\nfunction relative"],
  ["document.querySelectorAll('[data-wh-review]').forEach(b=>b.onclick=()=>review(b.dataset.whReview));", "document.querySelectorAll('[data-wh-review]').forEach(bindReview);"],
  ['function review(id){', "function bindReview(button){button.onclick=()=>review(button.dataset.whReview);}\nfunction review(id){"],
  ['{incoming,cards,', '{incoming,incomingDocumentStatus,bindReview,cards,'],
]);
edit('app.js', [
  ["function filtered(){const query=$('search').value.trim().toLowerCase(),supplier=$('supplier').value;return rows.filter(row=>(!supplier||row.supplierId===supplier)", `const supplierKey=value=>String(value??'').trim();
const mobileIncoming=window.matchMedia?.('(max-width:700px)');
function filtered(){const query=$('search').hidden?'':$('search').value.trim().toLowerCase(),supplier=$('supplier').value;return rows.filter(row=>(!supplier||supplierKey(row.supplierId)===supplier)`],
  ["function render(){const issues", "function render(){const narrowIncoming=view==='receiving'&&Boolean(mobileIncoming?.matches);$('search').hidden=narrowIncoming;const issues"],
  ["const chosen=$('supplier').value,suppliers=new Map(rows.map(row=>[row.supplierId,row.supplierShortName||row.supplierName]));$('supplier').innerHTML='<option value=\"\">All Suppliers 全部供应商</option>'+[...suppliers].map(([id,name])=>`<option value=\"${esc(id)}\">${esc(name)}</option>`).join('');$('supplier').value=suppliers.has(chosen)?chosen:'';", `const chosen=$('supplier').value;
 const suppliers=new Map(rows.map(row=>[supplierKey(row.supplierId),String(row.supplierName||row.supplierShortName||'').trim()]).filter(([id,name])=>id&&name));
 $('supplier').innerHTML='<option value="">All Suppliers</option>'+[...suppliers].sort(([aId,aName],[bId,bName])=>compareCustomerText(aName,bName)||compareCustomerText(aId,bId)).map(([id,name])=>\`<option value="\${esc(id)}">\${esc(name)}</option>\`).join('');
 $('supplier').value=suppliers.has(chosen)?chosen:'';`],
  ["$('supplier').innerHTML='<option value=\"\">All Suppliers 全部供应商</option>';", "$('supplier').innerHTML='<option value=\"\">All Suppliers</option>';"],
  ["$('search').oninput=render;$('supplier').onchange=render;", "$('search').oninput=render;$('supplier').onchange=render;mobileIncoming?.addEventListener('change',()=>{if(view==='receiving')render();});"],
  ['<label><span class="receipt-qty-label">${correcting?', '<label class="incoming-receipt-input"><span class="receipt-qty-label">${correcting?'],
  ['step="1" value="${correcting?line.accepted:\'\'}"></label>', 'step="1" value="${correcting?line.accepted:\'\'}"><span class="incoming-input-unit" aria-hidden="true">CTN</span></label>'],
  ['<div class="readonly"><span class="receipt-qty-label receipt-qty-saved">', '<div class="readonly incoming-received"><span class="receipt-qty-label receipt-qty-saved">'],
  ['<div class="readonly"><span class="receipt-qty-label">Pending 待收</span><b data-waiting>${line.remaining}</b></div>', '<div class="readonly incoming-pending"><span class="receipt-qty-label">Pending 待收</span><b data-waiting>${line.remaining}</b></div>${editable?`<div class="readonly incoming-received incoming-received-mobile"><span class="receipt-qty-label">Received 已收</span><b>${line.accepted}</b></div>`:\'\'}'],
  ['<input type="file" data-receipt-photo capture=', '<span class="incoming-photo-label">Take Photo</span><input type="file" data-receipt-photo capture='],
  ['<input type="file" data-receipt-photo accept=', '<span class="incoming-photo-label">Gallery</span><input type="file" data-receipt-photo accept='],
  ["$('entryPo').textContent=selected.number;receiptPhotos.clear();", `$('entryPo').textContent=selected.number;
 $('entry').classList.toggle('incoming-receipt',view==='receiving');
 const [documentTone,documentLabel]=window.warehouseWorkroom?.incomingDocumentStatus(selected.documentState)||['gray','DO Status Unavailable'];
 $('entryDo').className='incoming-do '+documentTone;
 $('entryDo').textContent=documentLabel;
 $('entryReview').dataset.whReview=selected.id;
 window.warehouseWorkroom?.bindReview?.($('entryReview'));
 receiptPhotos.clear();`],
  ["button.textContent=value?'Saving…':pending?'Retry':'Confirm';", "button.textContent=value?'Saving…':pending?'Retry':view==='receiving'&&mobileIncoming?.matches?'Confirm Receipt':'Confirm';"],
]);

fs.copyFileSync(path.join(__dirname, 'mobile-incoming.css'), path.join(output, 'mobile-incoming.css'));
