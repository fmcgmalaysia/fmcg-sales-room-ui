(() => {
  'use strict';

  const department = document.currentScript.dataset.department;
  const trigger = document.querySelector('[data-chat-history]');
  if (!trigger || !['PURCHASE', 'SUPPORT', 'WAREHOUSE'].includes(department)) return;

  const dialog = document.createElement('dialog');
  dialog.className = 'tc-dialog';
  dialog.setAttribute('aria-label', 'Chat history');
  document.body.append(dialog);

  const companyPicker = document.querySelector('#companySelect,#company');
  const selectedCompany = () => companyPicker?.value || 'NCT';
  const dateTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur', dateStyle: 'short', timeStyle: 'short'
  });
  const stamp = value => Number.isFinite(Date.parse(value)) ? dateTime.format(Date.parse(value)) : '';
  const threads = new Map();
  const messages = new Map();
  let company, pending, historyCursor, before, thread;

  function element(tag, text = '', className = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function button(label, action, className = '') {
    const node = element('button', label, className);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }

  function clearRequest() {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  }

  function show(title, content, actions = []) {
    const header = element('header');
    const heading = element('div');
    heading.append(element('strong', title), element('small', company + ' · Read only'));
    header.append(heading, button('Close', () => dialog.close()));
    const footer = element('footer');
    footer.append(...actions);
    dialog.replaceChildren(header, content, footer);
  }

  function showList() {
    const list = element('div', '', 'tc-history tc-list');
    for (const row of threads.values()) {
      const item = button('', () => {
        thread = row;
        messages.clear();
        before = null;
        request('PAGE');
      }, 'tc-thread');
      item.append(
        element('strong', [row.number || row.title || row.taskId, row.peer].filter(Boolean).join(' · ')),
        element('small', [stamp(row.lastIncoming?.at || row.updatedAt), row.lastIncoming?.body].filter(Boolean).join(' · '))
      );
      list.append(item);
    }
    if (!threads.size) list.append(element('p', 'No chat history found.'));
    show('Chat history', list, historyCursor ? [button('More threads', () => request('LIST', historyCursor))] : []);
  }

  function showThread() {
    const history = element('div', '', 'tc-history');
    const bubbles = element('div', '', 'tc-bubbles');
    const rows = [...messages.values()].sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
    for (const row of rows) {
      const bubble = element('article', '', 'tc-bubble ' + (row.from === department ? 'out' : 'in'));
      bubble.append(element('small', [row.by || row.from || row.displayFrom, stamp(row.at)].filter(Boolean).join(' · ')));
      bubble.append(element('p', [row.body, row.bodyZh].filter(Boolean).join(' ')));
      bubbles.append(bubble);
    }
    if (!rows.length) bubbles.append(element('p', 'No messages in this thread.'));
    history.append(bubbles);
    const back = button('Back to chat history', showList);
    const actions = before == null ? [back] : [back, button('Earlier messages', () => request('PAGE', before))];
    show(thread.number || thread.title || 'Chat history', history, actions);
  }

  function request(operation, cursor = null) {
    if (pending || selectedCompany() !== company) return;
    const requestId = crypto.randomUUID();
    const failed = error => {
      clearRequest();
      const status = element('p', error, 'tc-notice');
      status.setAttribute('role', 'alert');
      show('Chat history', status, [button('Retry', () => request(operation, cursor))]);
    };
    pending = { requestId, operation, cursor, failed, timer: setTimeout(
      () => failed('Chat history could not be loaded.'), 30000
    ) };
    const status = element('p', 'Loading chat history…', 'tc-notice');
    status.setAttribute('role', 'status');
    show('Chat history', status);
    const detail = operation === 'LIST'
      ? { historyCursor: cursor }
      : { input: { kind: thread.kind, taskId: thread.taskId, peer: thread.peer, legacyOnly: !!thread.legacyOnly, before: cursor } };
    parent.postMessage({ type: 'TASK_CHAT_' + operation + '_REQUEST', requestId, company, department, ...detail }, '*');
  }

  window.addEventListener('message', event => {
    const reply = event.data;
    if (event.source !== parent || !dialog.open || !pending || selectedCompany() !== company ||
      reply?.requestId !== pending.requestId || reply.company !== company || reply.department !== department ||
      reply.type !== 'TASK_CHAT_' + pending.operation + '_RESULT') return;
    if (reply.ok !== true || !reply.result) {
      pending.failed(reply.error || 'Chat history could not be loaded.');
      return;
    }
    const { operation } = pending;
    clearRequest();
    if (operation === 'LIST') {
      for (const row of [...(reply.result.threads || []), ...(reply.result.legacyArchive || [])]) {
        if (row.updatedAt || row.lastIncoming || row.sequence || row.legacyOnly || row.updates?.length) {
          threads.set(JSON.stringify([row.kind, row.taskId, row.peer, !!row.legacyOnly]), row);
        }
      }
      historyCursor = reply.result.nextHistory;
      showList();
    } else {
      for (const row of [...(reply.result.messages || []), ...(reply.result.updates || [])]) messages.set(row.id, row);
      before = reply.result.before;
      showThread();
    }
  });

  dialog.addEventListener('close', () => {
    if (!dialog.open) clearRequest();
  });
  companyPicker?.addEventListener('change', () => {
    if (dialog.open && selectedCompany() !== company) {
      clearRequest();
      dialog.close();
    }
  });
  trigger.addEventListener('click', () => {
    if (document.querySelector('dialog[open]')) return;
    clearRequest();
    company = selectedCompany();
    threads.clear();
    messages.clear();
    historyCursor = before = thread = null;
    dialog.showModal();
    request('LIST');
  });
})();
