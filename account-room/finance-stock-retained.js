(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search), finance = document.body.dataset.department === 'ACCOUNT';
  const embedded = ['warehouse', 'account'].includes(params.get('embedded'));
  const label = (en, zh) => finance ? en : en + ' ' + zh;
  const stockHoldLabel = finance ? 'Isolated' : 'Do not use 先别用';
  const readType = finance ? 'FINANCE_STOCK_LIST' : 'STOCK_CONTROL';
  const loginType = finance ? 'ACCOUNT' : 'WAREHOUSE';
  const money = value => Number.isSafeInteger(value) ? (value / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
  const unitCost = (value, digits = 4) => Number.isFinite(value) ? value.toLocaleString('en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '—';
  if (embedded) document.documentElement.classList.add('warehouse-embedded');
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const showProductImages = !finance && Boolean($('stock-image-preview'));
  const mobileStock = showProductImages ? matchMedia('(max-width: 700px)') : null;
  const batchDialog = params.get('embedded') === 'warehouse' ? $('opening-lots-dialog') : null;
  const categoryControl = document.querySelector('.warehouse-stock-categories');
  const reservedFor = finance ? $('reserved-for') : null;
  let stockCategory = '', categoryUnavailable = false, expandedProduct = null;
  const productImage = (row, phone = false) => /^https:\/\/[^\s<>"']+$/i.test(row.productImageUrl || '')
    ? '<img class="stock-thumbnail" loading="lazy" referrerpolicy="no-referrer" src="' + esc(row.productImageUrl) + '" alt="">'
    : phone ? '<span class="stock-thumbnail warehouse-stock-no-photo" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 7l9-4 9 4v11l-9 4-9-4z M3 7l9 4 9-4 M12 11v11"/></svg></span>' : '—';
  const amount = value => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString('en-GB') : '<span class="unknown">' + label('Review Required', '待核对') + '</span>';
  const issueLabels = { OWNERSHIP_NOT_CONFIRMED: 'Customer allocation requires review 客户分配需核对',
    RESERVED_STOCK_SHORTAGE: 'Customer claim exceeds usable stock 客户需求超过可用货物',
    SETTLED_GOODS_LOCATION_REQUIRES_REVIEW: 'Physical location of settled goods is unconfirmed 已结案货物的实物去向未确认',
    ALLOCATION_TARGET_REQUIRES_REVIEW: 'Customer or product identity requires review 客户或产品身份需核对',
    SHIPMENT_EXCEEDS_ALLOCATION: 'Shipment exceeds recorded customer allocation 发货超过已记录分配',
    STOCK_SNAPSHOT_MISMATCH: 'Stock quantities require reconciliation 库存数量需核对' };
  const initialCompany = new URLSearchParams(location.search).get('company');
  let company = ['NCT', 'GHR'].includes(initialCompany) ? initialCompany : 'NCT', data = null, requestId = '', pending = null, timer = null, searchTimer = null;
  $('company').value = company;
  $('login').hidden = embedded;
  let cursor = null, previous = [], queued = null, shownCriteria = null;
  let failedRead = null, lastRead = 0;
  const pageSize = 50, refreshInterval = 30000;
  let financePaneVisible=true;
  const continuation = $('stock-continuation');
  const continuationStatus = $('stock-continuation-status');
  const continuationRetry = $('stock-continuation-retry');
  const setRetry = attempt => { failedRead = attempt; $('refresh').hidden = !attempt || attempt.continuing; };
  const continuationObserver = continuation && new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting) && canContinue()) request(data.nextCursor, [], true);
  }, { rootMargin: '160px 0px' });
  function canContinue() {
    return Boolean(mobileStock?.matches && data?.nextCursor && !pending && !failedRead && matchesShownCriteria());
  }
  function updateContinuation() {
    if (!continuation) return;
    const more = mobileStock?.matches && matchesShownCriteria() && data?.nextCursor;
    continuation.hidden = !more;
    continuationStatus.textContent = pending?.continuing ? 'Loading more stock… 正在读取更多库存…' : '';
    continuationRetry.hidden = !failedRead?.continuing;
    continuationRetry.textContent = failedRead?.restart ? 'Refresh stock list 刷新库存清单' : 'Retry loading more 重试';
    continuationObserver.unobserve(continuation);
    if (canContinue()) continuationObserver.observe(continuation);
  }
  const dialogOpen = () => $('source-dialog').open || Boolean($('reservation-dialog')?.open || batchDialog?.open);
  const editing = () => document.querySelector('dialog[open]:not(#source-dialog):not(#reservation-dialog)')
    || document.activeElement?.matches('input,select,textarea,[contenteditable]');
  function layout() {
    if (embedded) parent.postMessage({ type: 'STOCK_CONTROL_LAYOUT', company,
      height: document.body.scrollHeight, busy: dialogOpen() }, location.origin === 'null' ? '*' : location.origin);
  }
  if (embedded) new ResizeObserver(layout).observe(document.body);
  function onDialogClose() { layout(); drainQueued(); }
  $('source-dialog').addEventListener('close', onDialogClose);
  $('reservation-dialog')?.addEventListener('close', onDialogClose);
  batchDialog?.addEventListener('close', onDialogClose);
  function notice(message, error = false) { $('notice').textContent = message; $('notice').classList.toggle('error', error); }
  const criteria = () => {
    const search = $('search').value.trim();
    const filter = $('filter').value;
    if (reservedFor?.value) return { search, filter: 'ALL', reservedForCustomerId: reservedFor.value };
    if (!categoryControl) return { search, filter };
    // Warehouse requests the same Pointbase order before pagination on all screen sizes.
    return mobileStock?.matches && !categoryUnavailable
      ? { search, filter: 'ON_HAND', warehouseStockCategory: stockCategory }
      : { search, filter, warehouseStockCategory: '' };
  };
  const sameCriteria = (first, second) => first?.search === second.search && first.filter === second.filter
    && (first.reservedForCustomerId || '') === (second.reservedForCustomerId || '')
    && (first.warehouseStockCategory || '') === (second.warehouseStockCategory || '');
  const hasCompleteWarehouseStock = () => mobileStock?.matches && data?.warehouseStockGrouping === true
    && shownCriteria?.warehouseStockCategory === '' && shownCriteria.search === $('search').value.trim()
    && data.offset === 0 && !data.nextCursor && data.items.length === data.total;
  const matchesShownCriteria = () => {
    const current = criteria();
    return hasCompleteWarehouseStock() || sameCriteria(shownCriteria, current);
  };
  function paging() {
    const pageUnavailable = Boolean(pending) || !matchesShownCriteria();
    $('previous').disabled = pageUnavailable || !previous.length;
    $('next').disabled = pageUnavailable || !data?.nextCursor;
    $('refresh').disabled = !!pending;
    updateContinuation();
  }
  function request(nextCursor = null, nextPrevious = [], continuing = false, refresh = null) {
    if (refresh ? editing() : dialogOpen()) return;
    if (pending && !pending.refresh) { queued = { cursor: nextCursor, previous: nextPrevious }; return; }
    const query = refresh?.query ?? criteria();
    requestId = crypto.randomUUID(); pending = { id: requestId, company, cursor: nextCursor, previous: nextPrevious, query, continuing, refresh };
    if (!refresh) {
      setRetry(null);
      if (embedded) $('login').hidden = true;
      if (!continuing) notice(label('Reading stock…', '正在读取库存…'));
      paging();
    }
    clearTimeout(timer);
    parent.postMessage({ type: readType + '_READ_REQUEST', company, requestId,
      input: { ...query, cursor: nextCursor, pageSize } }, '*');
    const id = requestId;
    timer = setTimeout(() => { if (pending?.id !== id) return; const failed = pending; pending = null; requestId = '';
      if (drainQueued()) return;
      if (failed.refresh) { paging(); return; }
      setRetry(failed);
      if (!failed.continuing) notice(label('Stock read is unconfirmed. Previous results are retained.', '库存读取尚未确认，原结果保留。'), true);
      paging();
    }, 30000);
  }
  function drainQueued() {
    if (!queued || pending) return false;
    if (dialogOpen()) { paging(); return true; }
    const next = queued; queued = null; request(next.cursor, next.previous); return true;
  }
  const canOpenBatches = row => Boolean(batchDialog && /^\d{6,24}$/.test(row.barcode)
    && row.sources.some(source => source.sourceType === 'OPENING_STOCK' && source.onHand > 0));
  function openBatches(row) {
    if (!row || !canOpenBatches(row) || !matchesShownCriteria()) return;
    if ($('source-dialog').open) $('source-dialog').close();
    batchDialog.dispatchEvent(new CustomEvent('open-stock-batches', { detail: row.barcode }));
    layout();
  }
  // Claims may exceed usable stock. Keep demand separate from confirmed physical stock.
  function mobileDetails(row) {
    const customers = new Map();
    let unnamed = 0;
    let confirmed = !row.reviewRequired && row.reservedUsable !== null;
    for (const source of row.sources) {
      const totalClaims = source.reservations.reduce((sum, order) => sum + order.outstandingQuantity, 0);
      if (source.reservedUsable !== totalClaims) confirmed = false;
      for (const order of source.reservations) {
        if (!order.customerName) unnamed += order.outstandingQuantity;
        else customers.set(order.customerName, (customers.get(order.customerName) || 0) + order.outstandingQuantity);
      }
    }
    const line = (name, quantity, customer = false) => '<div class="warehouse-stock-detail-line"><span>'
      + (customer ? '<span aria-hidden="true">↳</span> ' : '') + esc(name) + '</span><b>'
      + amount(quantity) + (Number.isSafeInteger(quantity) ? ' <small>CTN</small>' : '') + '</b></div>';
    const orders = [...customers].map(([name, quantity]) => line(name, quantity, true)).join('')
      + (unnamed ? line('Customer pending review 客户待核对', unnamed) : '');
    return '<div class="warehouse-stock-detail">' + (orders
      ? '<strong>' + (confirmed ? 'Customer Reservation 客户备货' : 'Order demand 客户需求量') + '</strong>' + orders : '')
      + (!confirmed && orders ? line('Usable stock reserved 已留可用货', row.reservedUsable) : '')
      + (row.available !== 0 ? line(row.available > 0 ? company + ' · Free Stock 公司可调度' : 'Available stock 可调度库存', row.available) : '')
      + (row.isolated > 0 ? '<div class="warehouse-stock-hold">' + line(stockHoldLabel, row.isolated)
        + '<small>Set aside until cleared. 放一边，等处理。</small></div>'
        : row.isolated !== 0 ? line(stockHoldLabel, row.isolated) : '')
      + (row.awaitingDisposal > 0 ? line('Awaiting disposal 待处置', row.awaitingDisposal) : '')
      + (row.reviewRequired ? '<small class="unknown">Review Required 待核对</small>' : '')
      + (canOpenBatches(row) ? '<button type="button" class="warehouse-stock-issue-action" data-stock-batch-product="' + esc(row.key)
        + '">Batch &amp; expiry 批号和到期日 <span aria-hidden="true">›</span></button>' : '')
      + (params.get('embedded') === 'warehouse' && row.sources.some(source => source.sourceTaskId)
        ? '<button type="button" class="warehouse-stock-issue-action" data-stock-issue-product="' + esc(row.key)
          + '">Report issue 报告异常 <span aria-hidden="true">›</span></button>' : '')
      + '</div>';
  }

  function render(appendFrom = 0) {
    const items = hasCompleteWarehouseStock() && stockCategory
      ? data.items.filter(row => row.category === stockCategory) : data?.items || [];
    if (showProductImages) $('stock-image-preview').hidden = true;
    if (categoryControl) {
      categoryControl.hidden = !mobileStock?.matches || data?.warehouseStockGrouping !== true;
      categoryUnavailable = Boolean(mobileStock?.matches && data && data.warehouseStockGrouping !== true);
      if (categoryUnavailable) stockCategory = '';
      document.body.classList.toggle('warehouse-grouping-ready', !categoryControl.hidden);
      for (const button of categoryControl.querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.dataset.stockCategory === stockCategory));
      }
    }
    if (!items.some(row => row.key === expandedProduct)) expandedProduct = null;
    const rows = items.slice(appendFrom).map((row, index) => {
      if (mobileStock?.matches) {
        const expanded = expandedProduct === row.key, detailsId = 'warehouse-stock-detail-' + (appendFrom + index);
        return (appendFrom + index ? '<tr class="warehouse-stock-spacing" aria-hidden="true"><td colspan="3"></td></tr>' : '')
          + '<tr data-stock-row="' + esc(row.key) + '"><td class="stock-image">' + productImage(row, true) + '</td>'
          + '<td><button type="button" class="product" data-key="' + esc(row.key) + '" aria-expanded="' + expanded
          + '" aria-controls="' + detailsId + '">' + esc(row.name) + '<small>' + esc(row.packing)
          + '</small><small class="warehouse-stock-barcode">' + esc(row.barcode) + '</small></button></td>'
          + '<td class="num warehouse-stock-on-hand"><span class="warehouse-stock-count'
          + (row.onHand >= 10000 ? ' warehouse-stock-count-compact' : '') + '">' + amount(row.onHand) + '</span>'
          + (Number.isSafeInteger(row.onHand) ? '<small>CTN</small>' : '') + '</td></tr>'
          + '<tr class="warehouse-stock-child" id="' + detailsId + '"' + (expanded ? '' : ' hidden') + '><td colspan="3">'
          + (expanded ? mobileDetails(row) : '') + '</td></tr>';
      }
      return '<tr>' + (showProductImages ? '<td class="stock-image">' + productImage(row) + '</td>' : '')
      + '<td><button class="product" data-key="' + esc(row.key) + '">' + (finance ? esc(row.name) + '<small>' + esc(row.barcode) + ' · ' + esc(row.packing) : '<small>' + esc(row.barcode) + '</small>' + esc(row.name) + '<small>' + esc(row.packing)) + '</small></button>'
      + (row.awaitingDisposal > 0 ? '<small class="stock-row-note">' + label('Awaiting disposal', '待处置') + ': ' + amount(row.awaitingDisposal) + ' CTN</small>' : '')
      + (row.reviewRequired ? '<small class="unknown stock-row-note">' + label('Review Required', '待核对') + '</small>' : '') + '</td>'
      + [row.onHand, row.reservedUsable, row.available, row.isolated].map((value, index) => '<td class="num">'
        + (index === 1 && data?.reservedForCustomerId
          ? amount(row.customerReserved.review && !row.customerReserved.quantity ? null : row.customerReserved.quantity)
            + (row.customerReserved.review ? '<small class="unknown stock-row-note">'
              + (row.customerReserved.quantity ? 'Partial · Review required' : 'Review required') + '</small>' : '')
          : $('reservation-dialog') && !finance && index === 1 && row.sources.some(source => source.reservations.length) ? '<button type="button" class="stock-reserved" data-reserved="' + esc(row.key) + '" aria-label="View customer reservations for ' + esc(row.name) + '">' + amount(value) + '</button>' : amount(value)) + '</td>').join('')
      + (finance ? '<td class="num">' + unitCost(row.valuation?.averageCost, 2) + '</td><td class="num">' + money(row.valuation?.valueCents) + '</td><td>'
        + (row.openingCostPending === true ? '<button type="button" class="opening-cost-action" data-opening-cost="' + esc(row.barcode) + '">Add opening cost</button>'
          : '<span class="stock-status ' + (row.valuation?.status === 'CONFIRMED' ? 'confirmed' : 'pending') + '">' + (row.valuation?.status === 'CONFIRMED' ? 'Confirmed' : 'Cost review') + '</span>')
        + '</td>' : '') + '</tr>';
    }).join('')
      || '<tr><td colspan="' + (finance ? 8 : mobileStock?.matches ? 3 : showProductImages ? 6 : 5) + '" class="empty">' + (data ? label('No matching stock records', '没有符合条件的库存记录') : label('Waiting for verified stock data', '等待已确认的库存资料')) + '</td></tr>';
    if (appendFrom) $('stock-rows').insertAdjacentHTML('beforeend', rows);
    else $('stock-rows').innerHTML = rows;
    $('total').textContent = data ? data.total + label(' products', '项产品') : '';
    $('page-label').textContent = data && data.total ? (data.offset + 1) + '–' + (data.offset + items.length) + ' of ' + data.total : '';
    const counts = data?.counts;
    for (const [id, key] of [['count-stock', 'onHand'], ['count-free', 'available'], ['count-isolated', 'isolated'], ['count-review', 'reservedUsable']]) {
      const summary = data?.summary?.[key];
      $(id).textContent = summary ? summary.quantity.toLocaleString('en-GB') + (summary.unknownProducts ? '+' : '') : '—';
      $(id).nextElementSibling.textContent = summary?.unknownProducts ? label('Partial · unknown quantities', '部分汇总 · 含待核对数量') : 'CTN';
    }
    if (finance) { const v = data?.summary?.valuation;
      $('stock-value').textContent = v ? 'MYR ' + money(v.knownValueCents) : '—';
      $('cost-coverage').textContent = v ? v.complete ? 'All shown stock valued' : 'Partial value · ' + v.unvaluedQuantity + ' CTN pending' + (v.unknownQuantitySources ? ' · unknown quantities' : '') : '';
    }
    if (reservedFor) renderCustomerReservations();
    for (const button of document.querySelectorAll('[data-filter]')) {
      button.classList.toggle('active', button.dataset.filter === $('filter').value);
      if (button.dataset.filter === 'REVIEW') button.classList.toggle('has-issues', (counts?.reviewProducts || 0) > 0);
    }
    paging();
  }
  function renderCustomerReservations() {
    const customers = data?.reservationCustomers || [], selectedId = data?.reservedForCustomerId || '';
    const selection = reservedFor.value;
    const options = Array.from(reservedFor.options).slice(1);
    if (options.length !== customers.length || options.some((option, index) =>
      option.value !== customers[index].id || option.text !== customers[index].name)) {
      reservedFor.replaceChildren(new Option('All customers', ''),
        ...customers.map(customer => new Option(customer.name, customer.id)));
    }
    reservedFor.value = customers.some(customer => customer.id === selection) ? selection : selectedId;
    reservedFor.disabled = !customers.length;
    $('filter').disabled = Boolean(reservedFor.value);
    const name = customers.find(customer => customer.id === selectedId)?.name;
    const label = name ? 'Reserved for ' + name : 'Reserved';
    $('reserved-column-label').textContent = label;
    $('reserved-total-label').textContent = label;
    const count = $('count-review');
    count.closest('.stock-summary').toggleAttribute('data-customer-reservations', Boolean(selectedId));
    const summary = data?.summary?.customerReserved;
    if (!summary) return;
    count.textContent = summary.quantity.toLocaleString('en-GB');
    count.nextElementSibling.textContent = summary.reviewProducts
      ? 'CTN confirmed · ' + summary.reviewProducts + ' products need review'
      : 'CTN · All matching products';
  }
  function showSources(row) {
    const dialog = $('source-dialog');
    dialog.dataset.stockKey = row.key;
    $('source-name').textContent = row.name;
    $('source-product').textContent = row.barcode + ' · ' + row.packing;
    if ($('source-batches')) $('source-batches').hidden = !canOpenBatches(row);
    $('source-summary').innerHTML = [label('On Hand', '在仓') + ': ' + amount(row.onHand), label('Reserved', '已预留') + ': ' + amount(row.reservedUsable),
      label('Available', '可分配') + ': ' + amount(row.available), stockHoldLabel + ': ' + amount(row.isolated)].map(text => '<span>' + text + '</span>').join('');
    $('sources').innerHTML = row.sources.map(source => '<tr><td><b>' + esc(source.openingLot?.number || source.po || source.sourceTaskId) + '</b><small>' + esc(source.openingLot?.expiryDate || source.sourceTaskId) + '</small></td><td class="num">'
      + amount(source.onHand) + '</td><td>' + source.reservations.map(entry => '<div>' + esc(entry.customerName || entry.taskId) + ': ' + amount(entry.outstandingQuantity) + '</div>').join('')
      + '</td><td class="num">' + amount(source.available) + '</td><td class="num">' + amount(source.isolated) + '</td>'
      + (finance ? '<td class="num">' + unitCost(source.valuation?.unitCost) + '</td><td class="num">' + money(source.valuation?.valueCents) + '</td>' : '') + '</tr>').join('')
      || '<tr><td colspan="' + (finance ? 7 : 5) + '" class="empty">' + label('No remaining source quantity', '暂无剩余来源数量') + '</td></tr>';
    const issues = [...new Set(row.sources.flatMap(source => source.issues))];
    const notes = issues.map(code => finance ? (issueLabels[code] || code).replace(/\s*[\u3400-\u9fff].*$/, '') : issueLabels[code] || code);
    if (row.awaitingDisposal > 0) notes.push(label('Written off; awaiting physical disposal', '已结损，等待实物处置') + ': ' + row.awaitingDisposal + ' CTN. ' + label('Physical custody', '实物在仓') + ': ' + row.physicalCustody + ' CTN.');
    if (finance && row.valuation?.status !== 'CONFIRMED') notes.push('Unconfirmed costs or quantities are excluded from the known value. Partial FOC receipts require paid/free composition confirmation.');
    $('source-review').textContent = notes.join('\n');
    if (!dialog.open) dialog.showModal();
    layout();
  }
  function showReservations(row) {
    const dialog = $('reservation-dialog');
    dialog.dataset.stockKey = row.key;
    $('reservation-product').textContent = row.name;
    $('reservation-rows').innerHTML = row.sources.flatMap(source => source.reservations.map(entry => '<tr><td>'
      + esc(entry.customerName || 'Customer pending review') + '</td><td>' + esc(source.po || '—')
      + '</td><td class="num">' + amount(entry.outstandingQuantity) + '</td></tr>')).join('');
    if (!dialog.open) dialog.showModal();
    layout();
  }
  function refreshDetails() {
    for (const [id, draw, rowsId, columns] of [
      ['source-dialog', showSources, 'sources', finance ? 7 : 5],
      ['reservation-dialog', showReservations, 'reservation-rows', 3]
    ]) {
      const dialog = $(id);
      if (!dialog?.open) continue;
      const row = data.items.find(item => item.key === dialog.dataset.stockKey);
      if (row) { draw(row); continue; }
      if (id === 'source-dialog') {
        $('source-summary').replaceChildren();
        $('source-review').textContent = '';
        if ($('source-batches')) $('source-batches').hidden = true;
      }
      $(rowsId).innerHTML = '<tr><td colspan="' + columns + '" class="empty">'
        + label('This product is outside the current stock results.', '此产品不在当前库存结果中。') + '</td></tr>';
    }
  }
  if (showProductImages) {
    const thumbnailPreview = $('stock-image-preview');
    $('stock-rows').addEventListener('pointermove', event => {
      const image = event.target.closest('.stock-thumbnail');
      if (mobileStock?.matches || event.pointerType !== 'mouse' || !image?.complete || !image.naturalWidth) { thumbnailPreview.hidden = true; return; }
      if (thumbnailPreview.firstElementChild.src !== image.src) thumbnailPreview.firstElementChild.src = image.src;
      thumbnailPreview.hidden = false;
      const { width, height } = thumbnailPreview.getBoundingClientRect();
      const left = event.clientX + 14 + width > innerWidth - 10 ? event.clientX - width - 14 : event.clientX + 14;
      const top = event.clientY + 14 + height > innerHeight - 10 ? event.clientY - height - 14 : event.clientY + 14;
      thumbnailPreview.style.left = Math.max(10, left) + 'px';
      thumbnailPreview.style.top = Math.max(10, top) + 'px';
    });
    $('stock-rows').addEventListener('pointerleave', () => { thumbnailPreview.hidden = true; });
    mobileStock?.addEventListener('change', () => { thumbnailPreview.hidden = true; });
  }
  $('stock-rows').onclick = event => {
    const batches = event.target.closest('[data-stock-batch-product]');
    if (batches) {
      openBatches(data?.items.find(item => item.key === batches.dataset.stockBatchProduct));
      return;
    }
    const issue = event.target.closest('[data-stock-issue-product]');
    if (issue) {
      const product = data?.items.find(item => item.key === issue.dataset.stockIssueProduct);
      if (!product || !mobileStock?.matches || !matchesShownCriteria()) return;
      const sourceIds = [...new Set(product.sources.map(source => source.sourceTaskId).filter(Boolean))];
      if (sourceIds.length) parent.postMessage({ type: 'WAREHOUSE_STOCK_OPEN_ISSUES', company, sourceIds },
        location.origin === 'null' ? '*' : location.origin);
      return;
    }
    const button = event.target.closest('[data-key],[data-reserved],[data-stock-row]');
    if (!button) return;
    const row = data?.items.find(item => item.key === (button.dataset.key ?? button.dataset.reserved ?? button.dataset.stockRow));
    if (!row) return;
    if (!mobileStock?.matches) {
      (button.dataset.reserved === undefined ? showSources : showReservations)(row);
      return;
    }
    const rowButton = button.matches('tr') ? button.querySelector('[data-key]') : button;
    const wasOpen = expandedProduct === row.key;
    const openButton = $('stock-rows').querySelector('[aria-expanded="true"]');
    if (openButton) {
      openButton.setAttribute('aria-expanded', 'false');
      const child = $(openButton.getAttribute('aria-controls'));
      child.hidden = true;
      child.firstElementChild.replaceChildren();
    }
    expandedProduct = wasOpen ? null : row.key;
    if (!wasOpen) {
      rowButton.setAttribute('aria-expanded', 'true');
      const child = $(rowButton.getAttribute('aria-controls'));
      child.firstElementChild.innerHTML = mobileDetails(row);
      child.hidden = false;
    }
    layout();
  };
  $('close-source').onclick = $('done-source').onclick = () => $('source-dialog').close();
  if ($('source-batches')) $('source-batches').onclick = () => openBatches(data?.items.find(item => item.key === $('source-dialog').dataset.stockKey));
  function retryStockRead() {
    if (!failedRead || pending || dialogOpen()) return;
    const current = criteria();
    const sameQuery = failedRead.company === company && sameCriteria(failedRead.query, current);
    clearTimeout(searchTimer);
    if (sameQuery && !failedRead.restart) request(failedRead.cursor, failedRead.previous, failedRead.continuing);
    else request();
  }
  $('refresh').onclick = retryStockRead;
  if (continuationRetry) continuationRetry.onclick = retryStockRead;
  if (categoryControl) {
    categoryControl.onclick = event => {
      const button = event.target.closest('[data-stock-category]');
      if (!button || !mobileStock?.matches || dialogOpen()) return;
      if (stockCategory === button.dataset.stockCategory) return;
      stockCategory = button.dataset.stockCategory;
      expandedProduct = null;
      if (hasCompleteWarehouseStock() && !pending && !failedRead) {
        render();
        layout();
        if (Date.now() - lastRead < 60000) return;
      }
      request();
    };
    mobileStock?.addEventListener('change', () => { stockCategory = ''; if (!dialogOpen()) request(); });
  }
  function refreshVisibleStock() {
    if (!financePaneVisible || !data || document.hidden || navigator.onLine === false || pending || queued || (failedRead && !failedRead.restart)
      || editing() || !matchesShownCriteria()) return;
    request(null, [], false, {
      original: data, filters: criteria(), query: shownCriteria, items: [],
      mobile: Boolean(mobileStock?.matches)
    });
  }
  function stockPageAfterRefresh(result, current) {
    const refresh = current.refresh;
    if (document.hidden || editing() || data !== refresh.original
      || !sameCriteria(refresh.filters, criteria()) || refresh.mobile !== Boolean(mobileStock?.matches)
      || (data.warehouseStockGrouping === true && result.warehouseStockGrouping !== true)) return null;
    if (!current.cursor && result.version === data.version && !failedRead?.restart) { lastRead = Date.now(); return null; }
    if (current.cursor && current.cursor.version !== result.version) return null;
    if (!refresh.mobile) {
      const offset = Math.min(data.offset, Math.floor(Math.max(0, result.total - 1) / pageSize) * pageSize);
      if (!current.cursor && offset > 0) {
        const back = previous.filter(page => !page || page.offset < offset)
          .map(page => page ? { ...page, version: result.version } : null);
        request({ version: result.version, offset }, back, false, refresh);
        return null;
      }
      return result.offset === (current.cursor?.offset ?? 0) ? result : null;
    }
    // Rebuild the already-loaded mobile list with cursors from one stock version.
    if (result.offset !== refresh.items.length || (current.cursor && !result.items.length)) return null;
    refresh.items.push(...result.items);
    if (refresh.items.length < data.items.length && result.nextCursor) {
      if (result.nextCursor.offset === refresh.items.length) request(result.nextCursor, [], false, refresh);
      return null;
    }
    return { ...result, offset: 0, items: refresh.items };
  }
  setInterval(refreshVisibleStock, refreshInterval);
  document.addEventListener('visibilitychange', () => {
    if (!financePaneVisible||document.hidden || pending || queued || editing()) return;
    if (failedRead) retryStockRead();
    else if (lastRead && Date.now() - lastRead >= refreshInterval) refreshVisibleStock();
  });
  $('login').onclick = () => parent.postMessage({ type: loginType + '_LOGIN_REQUEST', company }, '*');
  $('next').onclick = () => { if (matchesShownCriteria() && data?.nextCursor) request(data.nextCursor, [...previous, cursor]); };
  $('previous').onclick = () => { if (matchesShownCriteria() && previous.length) request(previous[previous.length - 1], previous.slice(0, -1)); };
  $('search').oninput = () => { paging(); clearTimeout(searchTimer); searchTimer = setTimeout(() => request(), 400); };
  $('filter').onchange = () => { clearTimeout(searchTimer); request(); };
  if (reservedFor) reservedFor.onchange = () => {
    $('filter').disabled = Boolean(reservedFor.value);
    clearTimeout(searchTimer);
    request();
  };
  document.querySelectorAll('[data-filter]').forEach(button => button.onclick = () => { $('filter').value = button.dataset.filter; request(); });
  $('company').onchange = () => { if (dialogOpen()) { $('company').value = company; return; }
    clearTimeout(timer); clearTimeout(searchTimer); pending = null; queued = null;
    company = $('company').value; lastRead = 0; data = null; cursor = null; previous = []; shownCriteria = null; $('staff').textContent = ''; $('read-at').textContent = '';
    stockCategory = ''; $('search').value = ''; $('filter').value = 'ON_HAND';
    if (reservedFor) reservedFor.value = '';
    $('login').hidden = embedded; render(); request(); };
  window.addEventListener('message', event => {
    if (event.source !== parent) return;
    const message = event.data || {};
    if (finance&&embedded&&message.type==='FINANCE_STOCK_VISIBILITY'&&message.company===company&&event.origin===location.origin){
      financePaneVisible=message.visible===true;
      if(financePaneVisible&&lastRead&&Date.now()-lastRead>=refreshInterval)refreshVisibleStock();
      return;
    }
    if (embedded && message.type === 'STOCK_CONTROL_REFRESH' && message.company === company) { request(); return; }
    if (message.type === loginType + '_LOGIN_RESULT') { if (message.ok) request(); return; }
    if (message.type !== readType + '_READ_RESULT' || message.company !== company || message.requestId !== pending?.id) return;
    clearTimeout(timer); const current = pending; pending = null;
    if (drainQueued()) return;
    if (!message.ok) {
      if (current.refresh && !['SIGN_IN_REQUIRED', 'ACCESS_DENIED'].includes(message.readStatus)) { paging(); return; }
      let error = message.error;
      if (embedded) {
        $('login').hidden = message.readStatus !== 'SIGN_IN_REQUIRED';
        if (message.readStatus === 'SIGN_IN_REQUIRED' || message.readStatus === 'ACCESS_DENIED') {
          error = message.readStatus === 'SIGN_IN_REQUIRED'
            ? label('Sign in to continue.', '请登入后继续。')
            : label('You do not have access to this stock list.', '你没有此库存清单的访问权限。');
          if (current.refresh) {
            $('source-dialog').close();
            $('reservation-dialog')?.close();
          }
          data = null; cursor = null; previous = []; shownCriteria = null;
          $('staff').textContent = ''; $('read-at').textContent = ''; render(); layout();
        }
      }
      if (!['SIGN_IN_REQUIRED', 'ACCESS_DENIED'].includes(message.readStatus)) {
        const restart = Boolean(current.cursor) && /Stock (changed while paging|page changed)\./.test(error || '');
        setRetry({ ...current, restart });
      }
      if (!failedRead?.continuing) notice(error || label('Stock could not be read', '库存读取未完成'), true);
      paging();
      return;
    }
    let result = message.result;
    if (result?.company !== company || !Array.isArray(result.items) || !result.counts || !Number.isSafeInteger(result.total)
      || result.permissions?.read !== true || !result.summary || finance && !result.summary.valuation) {
      if (!current.refresh) { setRetry(current); notice(label('Stock response requires review', '库存回执需核对'), true); }
      paging(); return;
    }
    if (current.refresh) {
      result = stockPageAfterRefresh(result, current);
      if (!result) { paging(); return; }
      setRetry(null);
    }
    lastRead = Date.now();
    let appendFrom = 0;
    if (current.continuing) {
      if (result.offset !== data.items.length || result.items.length === 0
        || result.nextCursor && result.nextCursor.offset !== result.offset + result.items.length) {
        setRetry({ ...current, restart: true });
        paging();
        return;
      }
      appendFrom = data.items.length;
      data = { ...result, items: [...data.items, ...result.items], offset: 0 };
    } else {
      data = result;
      cursor = current.refresh?.mobile ? null : current.cursor;
      previous = current.previous;
    }
    shownCriteria = current.query;
    $('staff').textContent = result.staff?.staffName || ''; $('login').hidden = embedded || !!result.staff?.staffName;
    const at = new Date(result.readAt);
    $('read-at').textContent = Number.isFinite(at.getTime()) ? label('Updated', '更新时间') + ' ' + new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(at) : '';
    notice(categoryControl && result.warehouseStockGrouping !== true
      ? 'Pointbase order unavailable. 库存排序暂未核对。' : '');
    render(appendFrom);
    if (current.refresh) refreshDetails();
    layout();
  });
  render(); request();
})();
