class PurchasePdfShare extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        dialog { width: min(430px, calc(100% - 32px)); box-sizing: border-box; border: 0;
          border-radius: 12px; padding: 0; color: #17344b; background: white;
          font: 16px/1.5 system-ui, sans-serif; }
        dialog::backdrop { background: rgba(12, 27, 43, .68); }
        h2 { margin: 0; padding: 14px 20px; background: #13344d; color: white; font-size: 22px; }
        section { padding: 18px 20px 20px; }
        p { margin: 0 0 14px; overflow-wrap: anywhere; }
        .actions { display: flex; gap: 10px; }
        button { min-height: 46px; padding: 8px 14px; border-radius: 7px;
          border: 1px solid #b7c8d9; background: white; color: inherit; font: inherit; font-weight: 700; }
        .share { flex: 1; background: #2563eb; color: white; border-color: #2563eb; }
        button:disabled { opacity: .6; }
      </style>
      <dialog aria-labelledby="share-title">
        <h2 id="share-title">Share Purchase Order</h2>
        <section>
          <p class="filename"></p>
          <p class="status" role="status">Choose WhatsApp and select the group.</p>
          <div class="actions">
            <button type="button" class="cancel">Cancel</button>
            <button type="button" class="share">Share PDF</button>
          </div>
        </section>
      </dialog>`;
    this.dialog = root.querySelector('dialog');
    this.filename = root.querySelector('.filename');
    this.status = root.querySelector('.status');
    this.shareButton = root.querySelector('.share');
    this.onMessage = this.onMessage.bind(this);
    this.clearFile = this.clearFile.bind(this);
    root.querySelector('.cancel').addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('close', this.clearFile);
    this.shareButton.addEventListener('click', () => this.share());
  }

  connectedCallback() {
    window.addEventListener('message', this.onMessage);
    window.addEventListener('pagehide', this.clearFile);
  }

  disconnectedCallback() {
    window.removeEventListener('message', this.onMessage);
    window.removeEventListener('pagehide', this.clearFile);
    this.clearFile();
  }

  onMessage(event) {
    const message = event.data;
    const expected = this.getAttribute('data-workroom');
    if (message?.type !== 'PURCHASE_SHARE_ATTACHMENT' || !expected || !event.source ||
        typeof message.requestId !== 'string' || message.requestId.length > 80) return;
    const workroom = new URL(expected, location.href);
    if (event.origin !== workroom.origin) return;
    const frame = Array.from(document.querySelectorAll('iframe')).find(item => item.contentWindow === event.source);
    if (!frame?.src) return;
    const source = new URL(frame.src);
    if (source.origin !== workroom.origin || source.pathname !== workroom.pathname) return;

    const reply = status => event.source.postMessage({
      type: 'PURCHASE_SHARE_ATTACHMENT_RESULT', requestId: message.requestId, status
    }, workroom.origin);
    if (this.dialog.open) return reply('BUSY');
    const file = message.file;
    if (!(file instanceof File) || file.type !== 'application/pdf' ||
        !file.name.endsWith('.pdf') || file.size < 5 || file.size > 3 * 1024 * 1024) return reply('UNAVAILABLE');
    const data = { files: [file] };
    if (typeof navigator.share !== 'function' || !navigator.canShare?.(data)) return reply('UNSUPPORTED');
    this.data = data;
    this.filename.textContent = file.name;
    this.status.textContent = 'Choose WhatsApp and select the group.';
    this.shareButton.disabled = false;
    this.dialog.showModal();
    this.expiry = setTimeout(() => this.clearFile(), 60000);
    reply('READY');
  }

  async share() {
    const data = this.data;
    if (!data || this.shareButton.disabled) return;
    this.shareButton.disabled = true;
    try {
      await navigator.share(data);
      if (this.data === data) this.dialog.close();
    } catch (error) {
      if (this.data !== data || error.name === 'AbortError') return;
      this.status.textContent = 'Could not open sharing. Try again or download the PDF from Purchase.';
    } finally {
      if (this.data === data) this.shareButton.disabled = false;
    }
  }

  clearFile() {
    clearTimeout(this.expiry);
    this.data = null;
    this.filename.textContent = '';
    if (this.dialog.open) this.dialog.close();
  }
}

customElements.define('ltp-purchase-pdf-share', PurchasePdfShare);
