// Warehouse phone layout. All commands go through the existing workroom controls.
(() => {
  const phone = matchMedia('(max-width:700px)');
  const header = document.querySelector('body > .department-header');
  const nav = document.querySelector('nav[aria-label="Warehouse navigation"]');
  const company = document.getElementById('company');
  const title = document.getElementById('title');
  const tables = document.getElementById('tables');
  const views = [...nav.querySelectorAll('button')];
  const asset = new URL('mobile-navigation-v2.css', document.currentScript.src);
  let dispose;

  function editFields(doc, signal) {
    const date = field => field?.matches?.('input:not([disabled]):not([readonly])') &&
      (field.matches('[data-expiry-text],[data-receipt-expiry],#dd-expiry-input') || /^DD[\s/-]/i.test(field.placeholder));
    for (const type of ['focusin','click']) doc.addEventListener(type, event => {
      if (date(event.target)) event.target.select();
    }, { signal });
    doc.addEventListener('keydown', event => {
      if (event.target.matches?.('input[type="number"]') && ['ArrowUp','ArrowDown'].includes(event.key)) event.preventDefault();
    }, { signal });
  }

  function mount() {
    const lifecycle = new AbortController();
    const { signal } = lifecycle;
    editFields(document, signal);
    const bar = document.createElement('div');
    bar.className = 'wh-bar';
    bar.innerHTML = '<button class="wh-home" aria-label="Open Incoming Tasks"></button>' +
      '<h1></h1><span class="wh-code" aria-live="polite"></span>' +
      '<button class="wh-toggle" aria-label="Menu" aria-haspopup="dialog" aria-controls="wh-menu" aria-expanded="false"><span class="mobile-menu-icon"></span></button>';
    const logo = header.querySelector('[data-ltpos-brand-mark]');
    bar.firstChild.append(logo.cloneNode());
    bar.firstChild.onclick = () => header.querySelector('[data-master-department-home]').click();
    const heading = bar.querySelector('h1');
    const toggle = bar.querySelector('.wh-toggle');
    const code = bar.querySelector('.wh-code');
    header.prepend(bar);
    const menu = document.createElement('dialog');
    menu.id = 'wh-menu';
    menu.setAttribute('aria-label', 'Warehouse Department');
    menu.innerHTML = `
      <div class="wh-scroll">
        <section aria-label="Switch company"><h2>Switch company</h2><div class="wh-companies"></div></section>
        <div role="navigation" aria-label="Workspace"><h2>Workspace</h2></div>
      </div>
      <footer><button class="wh-profile" aria-label="Account menu"></button>
        <button class="wh-session"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 4H4v16h6m0-8h11m-4-4 4 4-4 4"/></svg><span></span></button>
      </footer>`;
    document.body.append(menu);
    const choices = menu.querySelector('.wh-companies');
    const workspace = menu.querySelector('[role=navigation]');
    const profile = menu.querySelector('.wh-profile');
    const session = menu.querySelector('.wh-session');
    const history = document.createElement('details');
    history.innerHTML = '<summary><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12A9 9 0 1 1 6 19M3 6v6h6m3-5v5l4 2"/></svg>History</summary>';
    const itemFor = new Map();
    const labels = { history: 'Incoming History', delivery: 'Delivery History' };
    const symbols = {receiving:'incoming', history:'incoming', customers:'packing', delivery:'outgoing', loading:'outgoing', stock:'stock', issues:'issues'};
    for (const control of views) {
      const key = control.dataset.view || 'delivery';
      const row = document.createElement('button');
      row.dataset.symbol = symbols[key];
      row.textContent = labels[key] || control.firstChild.textContent.trim();
      if (labels[key]) {
        if (!history.isConnected) workspace.append(history);
        history.append(row);
      } else workspace.append(row);
      itemFor.set(control, row);
      row.onclick = () => {
        if (control.disabled || control.hidden) return;
        menu.close();
        control.click();
        if (control.matches('.active') || (key === 'delivery' && window.warehousePackingTab?.state.history)) {
          window.scrollTo({ top: 0, behavior: 'instant' });
        }
        sync();
      };
    }
    function sync() {
      const active = nav.querySelector('button.active') || views[0];
      const selected = active.dataset.view === 'customers' && window.warehousePackingTab?.state.history
        ? nav.querySelector('[data-delivery-history]') : active;
      const current = itemFor.get(selected);
      heading.textContent = current.firstChild.textContent;
      heading.dataset.symbol = current.dataset.symbol;
      code.textContent = company.value;
      code.title = company.selectedOptions[0]?.textContent || '';
      document.body.style.setProperty('--wh-company', JSON.stringify(company.value));
      for (const [control, row] of itemFor) {
        const count = control.querySelector('.stock-count')?.textContent;
        if (count) row.dataset.count = count;
        else delete row.dataset.count;
        row.hidden = control.hidden;
        row.disabled = control.disabled;
        if (row === current) row.setAttribute('aria-current', 'page');
        else row.removeAttribute('aria-current');
      }
    }
    function available(option) {
      return option.value && !company.matches(':disabled') && !company.hidden &&
        !company.closest('label[hidden]') && !option.matches(':disabled,[hidden]') &&
        !option.closest('optgroup[hidden], optgroup[disabled]');
    }
    function fillCompanies() {
      choices.replaceChildren();
      for (const option of company.options) {
        if (!available(option) && option.value !== company.value) continue;
        const row = document.createElement('button');
        row.innerHTML = '<span class="wh-code"></span><span></span>';
        row.firstChild.textContent = option.value;
        row.lastChild.textContent = option.textContent.split(' · ')[0];
        row.setAttribute('aria-current', String(option.selected));
        row.disabled = option.selected || !available(option);
        row.onclick = () => {
          if (!available(option) || option.selected || !company.contains(option)) return;
          menu.close();
          company.value = option.value;
          company.dispatchEvent(new Event('change', { bubbles: true }));
          // The original handler may have rejected the change (busy or unsaved).
          sync();
        };
        choices.append(row);
      }
    }
    const account = () => header.querySelector('.account-menu-trigger:not([hidden]):enabled');
    const staff = document.getElementById('staff');
    let accountName = '';
    window.addEventListener('message', event => {
      if (event.source !== parent) return;
      const data = event.data;
      if (data?.type === 'HEADER_ACCOUNT_STATUS') accountName = data.signedIn ? data.name || '' : '';
      else if (data?.type === 'LTPOS_SESSION') accountName = data.state === 'ready' ? data.name || '' : '';
      else return;
      if (menu.open) showAccount();
    }, { signal });
    function showAccount() {
      const guest = !accountName && !document.getElementById('login').hidden;
      profile.textContent = guest ? 'Account' : accountName || staff.textContent;
      profile.disabled = !account();
      session.hidden = !account() && !guest;
      session.lastChild.textContent = guest ? 'Sign In' : 'Log Out';
    }
    profile.onclick = () => { menu.close(); account()?.click(); };
    session.onclick = () => {
      menu.close();
      const trigger = account();
      if (!trigger) {
        if (!document.getElementById('login').hidden) document.getElementById('login').click();
        return;
      }
      trigger.click();
      const action = session.textContent.trim() === 'Log Out' ? '.account-menu-logout' : '.account-menu-signin';
      document.querySelector('dialog.account-menu-panel[open] ' + action + ':not([hidden]):enabled')?.click();
    };
    toggle.onclick = () => {
      if (menu.open) { menu.close(); return; }
      sync();
      history.open = !!history.querySelector('[aria-current]');
      fillCompanies();
      showAccount();
      menu.show();
      toggle.setAttribute('aria-label', 'Close menu');
      menu.querySelector('.wh-scroll').scrollTop = 0;
      toggle.setAttribute('aria-expanded', 'true');
    };
    document.addEventListener('pointerdown', event => {
      if (menu.open && !menu.contains(event.target) && !toggle.contains(event.target)) menu.close();
    }, { signal });
    document.addEventListener('keydown', event => {
      if (menu.open && event.key === 'Escape') { event.preventDefault(); menu.close(); }
    }, { signal });
    menu.onclose = () => { toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-label', 'Menu'); };
    const changes = new MutationObserver(sync);
    changes.observe(nav, { childList:true, subtree:true, attributes:true, attributeFilter:['class','hidden','disabled'] });
    changes.observe(title, { childList:true });
    changes.observe(company, { subtree:true, childList:true, attributes:true });
    company.addEventListener('change', sync, { signal });
    const identity = new MutationObserver(() => { if (menu.open) showAccount(); });
    identity.observe(staff, { childList:true });
    identity.observe(header, { subtree:true, attributes:true, attributeFilter:['hidden','disabled'] });
    document.body.classList.add('wh-mobile');
    sync();

    // Sticky offsets follow wrapped customer names. Stock List measures the same header.
    let desk;
    const size = new ResizeObserver(() => {
      if (desk) document.body.style.setProperty('--wh-desk-height', desk.offsetHeight + 'px');
    });
    function updateDesk() {
      const next = tables.querySelector('.dd-field-desk-header');
      if (next === desk) return;
      size.disconnect();
      desk = next;
      if (desk) size.observe(desk);
      onScroll();
    }
    function onScroll(event) {
      if (menu.open && event?.type === 'scroll') menu.close();
      document.body.classList.toggle('wh-away', window.scrollY >= 20);
    }
    const contents = new MutationObserver(() => {
      updateDesk();
      if (nav.querySelector('[data-view="customers"].active') &&
          Boolean(window.warehousePackingTab?.state.history) !== (heading.textContent === labels.delivery)) sync();
    });
    contents.observe(tables, { childList:true, subtree:true });
    updateDesk();
    onScroll();
    window.addEventListener('scroll', onScroll, { passive:true, signal });

    // Only this Warehouse pane shares the phone dialog styling.
    function stockHeight() {
      const frame = tables.querySelector('iframe[title^="Warehouse Stock List"]');
      const root = frame?.contentDocument?.documentElement;
      if (root) {
        const hostHeight = parseFloat(document.documentElement.style.getPropertyValue('--wh-host-height'));
        root.style.setProperty('--wh-outer-height', (hostHeight || window.visualViewport?.height || innerHeight) + 'px');
      }
    }
    window.addEventListener('resize', stockHeight, { signal });
    window.addEventListener('message', event => {
      if (event.source === parent && event.data?.type === 'WAREHOUSE_LOADING_LAYOUT_RESULT') queueMicrotask(stockHeight);
    }, { signal });
    window.visualViewport?.addEventListener('resize', stockHeight, { signal });
    function styleStock(frame) {
      if (!frame?.matches?.('iframe[title^="Warehouse Stock List"]')) return;
      const doc = frame.contentDocument;
      if (!doc?.body?.classList.contains('warehouse-stock-list') || doc.querySelector('[data-wh-dialogs]')) return;
      const link = doc.createElement('link');
      link.rel = 'stylesheet';
      link.href = asset.href;
      link.media = '(max-width:700px)';
      link.dataset.whDialogs = '';
      doc.head.append(link);
      stockHeight();
      editFields(doc, signal);
      const form = doc.querySelector('#opening-lots-dialog form');
      const rows = form?.querySelector('[data-lot-rows]');
      if (!rows) return;
      const copy = [doc.querySelector('#opening-lots-title'),form.querySelector('legend'),form.elements.add]
        .map(element => [element,element.textContent]);
      const feedback = doc.createElement('p');
      feedback.className = 'wh-expiry-feedback';
      feedback.setAttribute('role','status');
      feedback.hidden = true;
      doc.querySelector('#warehouse-opening-lots').before(feedback);
      const status = form.querySelector('[role=status]');
      let savingExpiry = false;
      form.addEventListener('submit', () => {
        queueMicrotask(() => {
          if (!form.elements.save.disabled || !status.textContent.startsWith('Waiting for save confirmation')) return;
          savingExpiry = true;
          feedback.hidden = false;
          feedback.classList.remove('wh-expiry-error');
          feedback.textContent = 'Saving expiry… 正在保存到期日…';
          doc.querySelector('#opening-lots-dialog').close();
        });
      }, { signal });
      const progress = new MutationObserver(() => {
        if (!savingExpiry) return;
        feedback.hidden = false;
        feedback.textContent = status.textContent;
        feedback.classList.toggle('wh-expiry-error', !/^(Saved|Waiting)/.test(status.textContent));
        if (status.textContent.startsWith('Saved')) savingExpiry = false;
      });
      progress.observe(status, { childList:true });
      const format = value => /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? value.slice(8) + '/' + value.slice(5,7) + '/' + value.slice(2,4) : value;
      const datesOnly = () => {
        doc.querySelector('#opening-lots-title').textContent = 'Expiry 到期日';
        form.querySelector('legend').textContent = 'Enter the expiry date 填写到期日';
        form.elements.add.textContent = 'Add another expiry 增加到期日';
        for (const row of rows.children) {
          const batch = row.querySelector('[data-number]');
          batch.required = false;
          batch.closest('label').hidden = true;
          const date = row.querySelector('[data-expiry]');
          if (row.querySelector('[data-expiry-text]')) continue;
          const field = doc.createElement('input');
          field.dataset.expiryText = '';
          field.placeholder = 'DD/MM/YY';
          field.setAttribute('aria-label','Expiry DD/MM/YY');
          field.inputMode = 'numeric';
          field.maxLength = 8;
          field.required = true;
          field.value = format(date.value);
          const update = () => {
            const parts = /^(\d{2})\/(\d{2})\/(\d{2})$/.exec(field.value);
            const value = parts ? '20' + parts[3] + '-' + parts[2] + '-' + parts[1] : '';
            date.value = value;
            const valid = value && Number.isFinite(Date.parse(value)) &&
              new Date(value).toISOString().slice(0,10) === value;
            field.setCustomValidity(valid ? '' : 'Enter a valid date as DD/MM/YY.');
          };
          field.oninput = () => {
            const value = field.value.replace(/\D/g,'').slice(0,6);
            field.value = value.slice(0,2) + (value.length>2 ? '/' + value.slice(2,4) : '') +
              (value.length>4 ? '/' + value.slice(4) : '');
            update();
          };
          date.hidden = true;
          date.required = false;
          date.after(field);
          if (field.value) update();
        }
      };
      const expiryRows = new MutationObserver(datesOnly);
      expiryRows.observe(rows, { childList:true });
      signal.addEventListener('abort', () => {
        expiryRows.disconnect();
        progress.disconnect();
        feedback.remove();
        for (const [element,text] of copy) element.textContent = text;
        for (const row of rows.children) {
          row.querySelector('[data-number]').required = true;
          row.querySelector('[data-number]').closest('label').hidden = false;
          row.querySelector('[data-expiry]').hidden = false;
          row.querySelector('[data-expiry]').required = true;
          row.querySelector('[data-expiry-text]')?.remove();
        }
      }, { once:true });
      datesOnly();
    }
    tables.addEventListener('load', event => styleStock(event.target), { capture:true, signal });
    styleStock(tables.querySelector('iframe'));
    return () => {
      lifecycle.abort();
      changes.disconnect();
      contents.disconnect();
      identity.disconnect();
      size.disconnect();
      const stockDoc = tables.querySelector('iframe[title^="Warehouse Stock List"]')?.contentDocument;
      stockDoc?.querySelector('[data-wh-dialogs]')?.remove();
      stockDoc?.documentElement.style.removeProperty('--wh-outer-height');
      document.body.classList.remove('wh-mobile','wh-away');
      document.body.style.removeProperty('--wh-desk-height');
      document.body.style.removeProperty('--wh-company');
      menu.close();
      menu.remove();
      bar.remove();
    };
  }
  function adapt() {
    if (phone.matches) dispose ??= mount();
    else if (dispose) { dispose(); dispose = null; }
  }
  phone.addEventListener('change', adapt);
  adapt();
})();
