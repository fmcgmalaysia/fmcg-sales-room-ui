// Warehouse-owned pane. The Wix page authenticates stock reads and lot saves.
(() => {
  let frame = null, company = '', activeRequest = '', busy = false, loginFrame = null;
  const origin = location.origin;
  const targetOrigin = origin === 'null' ? '*' : origin; // Local file previews have opaque origins; source checks remain mandatory.
  const openingLotRequests = new Map();
  const phone = matchMedia('(max-width: 700px)');
  const masthead = document.querySelector('body > header.department-header');
  let searchLayoutFrame = 0;

  function updateSearchPosition() {
    if (!phone.matches || !frame?.isConnected || searchLayoutFrame) return;
    searchLayoutFrame = requestAnimationFrame(() => {
      searchLayoutFrame = 0;
      if (!phone.matches || !frame?.isConnected) return;
      const stock = frame.contentDocument?.documentElement;
      if (!stock) return;
      // The outer workroom scrolls around a stock iframe sized to its content.
      const headerBottom = Math.max(0, masthead?.getBoundingClientRect().bottom || 0);
      const offset = Math.max(0, headerBottom - frame.getBoundingClientRect().top) + 'px';
      if (stock.style.getPropertyValue('--warehouse-stock-search-top') !== offset) {
        stock.style.setProperty('--warehouse-stock-search-top', offset);
      }
    });
  }
  document.addEventListener('scroll', updateSearchPosition, { capture: true, passive: true });
  window.addEventListener('resize', updateSearchPosition, { passive: true });
  if (masthead) new ResizeObserver(updateSearchPosition).observe(masthead);

  window.warehouseStockTab = {
    render(container, selectedCompany) {
      if (!['NCT', 'GHR'].includes(selectedCompany)) return;
      if (frame?.isConnected && company === selectedCompany) return;
      company = selectedCompany; activeRequest = ''; busy = false;
      openingLotRequests.clear();
      frame = document.createElement('iframe');
      frame.title = 'Warehouse Stock List 库存清单';
      frame.src = 'stock-control.html?v=20261210-warehouse-stock-sticky-search-v1&embedded=warehouse&company=' + company;
      frame.style.cssText = 'display:block;width:100%;height:560px;border:0;background:transparent';
      frame.addEventListener('load', updateSearchPosition);
      container.replaceChildren(frame);
    },
    isBusy: () => busy,
    refresh() {
      if (frame?.isConnected && !busy) frame.contentWindow.postMessage({ type: 'STOCK_CONTROL_REFRESH', company }, targetOrigin);
    }
  };
  window.addEventListener('message', event => {
    const message = event.data || {};
    if (frame?.isConnected && event.source === frame.contentWindow && event.origin === origin) {
      if (message.company !== company) return;
      if (message.type === 'WAREHOUSE_OPENING_LOTS_REFRESH') { window.warehouseStockTab.refresh(); return; }
      if (message.type === 'WAREHOUSE_STOCK_OPEN_ISSUES') {
        const ids = message.sourceIds;
        if (Array.isArray(ids) && ids.length && ids.length <= 500 &&
          ids.every(id => typeof id === 'string' && id.length > 0 && id.length <= 255)) {
          window.dispatchEvent(new CustomEvent('warehouse-stock-open-issues', { detail: { company, sourceIds: ids } }));
        }
        return;
      }
      if (message.type === 'STOCK_CONTROL_LAYOUT') {
        if (Number.isFinite(message.height)) frame.style.height = Math.max(560, Math.min(20000, Math.ceil(message.height))) + 'px';
        if (typeof message.busy === 'boolean') busy = message.busy;
        updateSearchPosition();
        return;
      }
      if (message.type === 'WAREHOUSE_LOGIN_REQUEST') {
        loginFrame = frame;
        parent.postMessage({ type: 'WAREHOUSE_LOGIN_REQUEST' }, '*'); return;
      }
      if (['WAREHOUSE_OPENING_LOTS_PREVIEW_REQUEST','WAREHOUSE_OPENING_LOTS_SAVE_REQUEST'].includes(message.type)) {
        if (!/^[-a-f0-9]{36}$/i.test(message.requestId||'') || JSON.stringify(message).length > 20000) return;
        openingLotRequests.set(message.type.replace('_REQUEST','_RESULT'), message.requestId);
        parent.postMessage(message, '*');
        return;
      }
      if (message.type !== 'STOCK_CONTROL_READ_REQUEST' || typeof message.requestId !== 'string'
        || !message.requestId || message.requestId.length > 100 || JSON.stringify(message).length > 2000) return;
      activeRequest = message.requestId;
      parent.postMessage({ type: message.type, company, requestId: activeRequest, input: message.input || {} }, '*');
      return;
    }
    if (event.source === parent && frame?.isConnected && message.company === company &&
      openingLotRequests.has(message.type) && openingLotRequests.get(message.type) === message.requestId) {
      openingLotRequests.delete(message.type);
      frame.contentWindow.postMessage(message, targetOrigin);
      return;
    }
    if (event.source === parent && message.type === 'WAREHOUSE_LOGIN_RESULT' && loginFrame) {
      const originalFrame = loginFrame;
      loginFrame = null;
      if (frame === originalFrame && frame.isConnected) frame.contentWindow.postMessage(message, targetOrigin);
      return;
    }
    if (event.source !== parent || !frame?.isConnected || message.type !== 'STOCK_CONTROL_READ_RESULT'
      || message.company !== company || !activeRequest || message.requestId !== activeRequest) return;
    activeRequest = '';
    frame.contentWindow.postMessage(message, targetOrigin);
  });
})();
