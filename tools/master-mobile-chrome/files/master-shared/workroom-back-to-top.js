const main = document.querySelector('main');
const stockFrameSelector = 'iframe[title="Finance Stock List"], iframe[title^="Warehouse Stock List"]';
const overlaySelector = 'dialog, [role="dialog"], [role="listbox"], [role="menu"]';
const embeddedStock = ['account', 'warehouse'].includes(new URLSearchParams(location.search).get('embedded'));

if (main && !embeddedStock && !document.querySelector('[data-master-back-to-top]')) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.masterBackToTop = '';
  button.setAttribute('aria-label', 'Back to top');
  button.title = 'Back to top';
  button.hidden = true;
  document.body.append(button);

  const tracked = new Map();
  const listening = new WeakSet();
  const watchedFrames = new WeakSet();
  let updateFrame = 0;

  function activeScrollers() {
    const active = [];
    for (const [element, frame] of tracked) {
      if (!element.isConnected || (frame && (!frame.isConnected || frame.contentDocument !== element.ownerDocument))) {
        tracked.delete(element);
      } else if ((!frame || frame.getClientRects().length) && element.getClientRects().length) {
        active.push(element);
      }
    }
    return active;
  }

  function update() {
    updateFrame = 0;
    const active = activeScrollers();
    const stockDialogOpen = active.some(element => element.ownerDocument !== document &&
      element.ownerDocument.querySelector('dialog[open]'));
    button.hidden = stockDialogOpen || !active.some(element => element.scrollTop >= 240);
  }

  function scheduleUpdate() {
    if (!updateFrame) updateFrame = requestAnimationFrame(update);
  }

  function observeWorkroom(doc, frame = null) {
    if (!doc?.scrollingElement || doc.URL === 'about:blank' || listening.has(doc)) return;
    const area = frame ? doc.body : main;
    if (!area) return;
    listening.add(doc);
    tracked.set(doc.scrollingElement, frame);
    doc.addEventListener('scroll', ({ target }) => {
      if (target === doc || target === doc.scrollingElement) {
        scheduleUpdate();
        return;
      }
      if (!area.contains(target) && !target.contains?.(area)) return;
      if (target.closest?.(overlaySelector)) return;
      if (target.matches?.('main, [data-task-viewport], [role="grid"]') || target.querySelector?.('table, [role="grid"]')) {
        if (target.scrollHeight > target.clientHeight) {
          tracked.set(target, frame);
          scheduleUpdate();
        }
      }
    }, { capture: true, passive: true });
    new MutationObserver(records => {
      if (!frame) {
        for (const { addedNodes } of records) {
          for (const node of addedNodes) {
            if (node.matches?.(stockFrameSelector)) watchStockFrame(node);
            node.querySelectorAll?.(stockFrameSelector).forEach(watchStockFrame);
          }
        }
      }
      if (!button.hidden || records.some(record => record.attributeName === 'open')) scheduleUpdate();
    }).observe(area, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'open']
    });
    scheduleUpdate();
  }

  function watchStockFrame(frame) {
    if (watchedFrames.has(frame)) return;
    watchedFrames.add(frame);
    const observe = () => { if (main.contains(frame)) observeWorkroom(frame.contentDocument, frame); };
    frame.addEventListener('load', observe);
    observe();
  }

  observeWorkroom(document);
  main.querySelectorAll(stockFrameSelector).forEach(watchStockFrame);
  window.addEventListener('resize', scheduleUpdate, { passive: true });

  // Avoid taking focus from the current editor on a desktop click.
  // WebKit needs the default touch pointer event to produce its click.
  button.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' && event.button === 0) event.preventDefault();
  });
  button.addEventListener('click', event => {
    for (const element of activeScrollers()) {
      if (element.scrollTop > 0) element.scrollTo({ top: 0, left: element.scrollLeft, behavior: 'instant' });
    }
    if (event.detail === 0) {
      const heading = [...main.querySelectorAll('h1')].find(element => element.getClientRects().length);
      const focusTarget = heading || main;
      if (!focusTarget.hasAttribute('tabindex')) focusTarget.tabIndex = -1;
      focusTarget.focus({ preventScroll: true });
    }
    update();
  });
}
