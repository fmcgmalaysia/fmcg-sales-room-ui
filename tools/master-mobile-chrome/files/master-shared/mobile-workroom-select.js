const mobile = matchMedia('(max-width: 700px)');
const filters = `main select:is(#supplier,#customer,#customer-filter,#debtorCustomer,#accountSupplier,#poSupplier,#supplierFilter,#filter,[data-dd-select],[aria-label="Supplier"]), .quotation-title-row select#customer`;
const controls = new Map();
const panel = document.createElement('dialog');
panel.className = 'mobile-workroom-select-panel';
panel.id = 'mobileWorkroomSelectPanel';
const quotationLoading = document.getElementById('quote-cost-wait');
let current;

function available(option) {
  return option && !option.hidden && !option.disabled && !option.closest('optgroup:is([hidden],[disabled])');
}

function sync(source, control) {
  const label = source.selectedOptions[0]?.label || '';
  if (control.text.textContent !== label) control.text.textContent = label;
  const accessibleLabel = label ? `${control.name}: ${label}` : control.name;
  if (control.button.getAttribute('aria-label') !== accessibleLabel) control.button.setAttribute('aria-label', accessibleLabel);
  if (control.button.hidden !== source.hidden) control.button.hidden = source.hidden;
  const disabled = source.matches(':disabled') || !Array.from(source.options).some(available);
  if (control.button.disabled !== disabled) control.button.disabled = disabled;
}

function position() {
  if (!current || !panel.open) return;
  const anchor = current.button.getBoundingClientRect();
  const height = window.visualViewport?.height ?? window.innerHeight;
  const below = height - anchor.bottom - 14;
  const above = anchor.top - 14;
  const targetHeight = Math.min(panel.scrollHeight, height * .48, 340);
  const openBelow = below >= targetHeight || below >= above;
  panel.style.maxHeight = Math.max(44, Math.min(openBelow ? below : above, height * .48, 340)) + 'px';
  panel.style.top = (openBelow ? anchor.bottom + 6 : Math.max(8, anchor.top - panel.offsetHeight - 6)) + 'px';
}

function open(source, control) {
  if (!mobile.matches || control.button.disabled || panel.open) return;
  const options = Array.from(source.options);
  const choices = options.flatMap((option, index) => {
    if (option.hidden || option.closest('optgroup[hidden]')) return [];
    const choice = document.createElement('button');
    choice.type = 'button';
    choice.disabled = !available(option);
    choice.setAttribute('aria-pressed', String(option.selected));
    choice.dataset.optionIndex = index;
    const text = document.createElement('span');
    text.textContent = option.label;
    choice.append(text);
    return [choice];
  });
  panel.replaceChildren(...choices);
  panel.setAttribute('aria-label', control.name);
  current = { source, options, ...control };
  control.button.focus({ preventScroll: true });
  panel.showModal();
  control.button.setAttribute('aria-expanded', 'true');
  position();
  const active = panel.querySelector('[aria-pressed="true"]:not(:disabled)') || panel.querySelector('button:not(:disabled)');
  active?.focus({ preventScroll: true });
  if (active && active.offsetTop + active.offsetHeight > panel.clientHeight) panel.scrollTop = active.offsetTop;
}

function add(source) {
  const name = source.getAttribute('aria-label') || source.labels[0]?.textContent.trim() || 'Filter';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'mobile-workroom-select-trigger';
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-controls', panel.id);
  button.setAttribute('aria-expanded', 'false');
  const text = document.createElement('span');
  button.append(text);
  const control = { button, text, name };
  controls.set(source, control);
  sync(source, control);
  button.addEventListener('click', () => open(source, control));
  source.addEventListener('change', () => sync(source, control));
  const label = source.closest('label');
  (label || source).after(button);
  source.setAttribute('data-mobile-workroom-select', '');
  return control;
}

function update() {
  if (!mobile.matches || typeof panel.showModal !== 'function') return;
  if (current && (!current.source.isConnected || current.source.hidden || current.source.matches(':disabled'))) panel.close();
  for (const [source, control] of controls) {
    if (source.isConnected) continue;
    control.button.remove();
    controls.delete(source);
  }
  for (const source of document.querySelectorAll(filters)) {
    if (source.multiple || source.size > 1 || source.closest('dialog,table')) continue;
    const control = controls.get(source);
    if (control) sync(source, control);
    else if (!quotationLoading || (!quotationLoading.open && !source.disabled)) add(source);
  }
}

panel.addEventListener('click', event => {
  if (event.target === panel) {
    const bounds = panel.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX >= bounds.right || event.clientY < bounds.top || event.clientY >= bounds.bottom) panel.close();
    return;
  }
  const item = event.target.closest('button[data-option-index]');
  if (!item || !current) return;
  const { source } = current;
  const index = Number(item.dataset.optionIndex);
  const option = source.options[index];
  if (!source.isConnected || source.matches(':disabled') || option !== current.options[index] || !available(option)) {
    panel.close();
    return;
  }
  panel.close();
  if (source.selectedIndex === index) return;
  source.selectedIndex = index;
  source.dispatchEvent(new Event('input', { bubbles: true }));
  source.dispatchEvent(new Event('change', { bubbles: true }));
});
panel.addEventListener('close', () => {
  current?.button.setAttribute('aria-expanded', 'false');
  current = null;
});
panel.addEventListener('keydown', event => {
  if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
  event.preventDefault();
  const choices = [...panel.querySelectorAll('button:not(:disabled)')];
  const index = choices.indexOf(document.activeElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : index + (event.key === 'ArrowDown' ? 1 : -1);
  choices[Math.max(0, Math.min(choices.length - 1, next))]?.focus();
});

document.addEventListener('click', event => {
  if (!mobile.matches) return;
  const label = event.target.closest('label');
  const control = label && controls.get(label.control);
  if (!control) return;
  event.preventDefault();
  control.button.click();
});

document.body.append(panel);
let scheduled = false;
const observer = new MutationObserver(() => {
  if (scheduled || !mobile.matches) return;
  scheduled = true;
  requestAnimationFrame(() => { scheduled = false; update(); });
});
for (const scope of document.querySelectorAll('main,.quotation-title-row')) {
  observer.observe(scope, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled','hidden','selected','label','value'] });
}
quotationLoading?.addEventListener('close', update);
mobile.addEventListener('change', () => { if (!mobile.matches && panel.open) panel.close(); else update(); });
window.addEventListener('resize', position);
update();
