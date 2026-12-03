const assert = require('node:assert/strict');
const { createHash, createHmac, timingSafeEqual, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

function load(file, dependencies, names) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  return new Function(...Object.keys(dependencies), source + '\nreturn { ' + names.join(', ') + ' };')(...Object.values(dependencies));
}

function fakeWixData() {
  const collections = new Map();
  const rows = name => {
    if (!collections.has(name)) collections.set(name, []);
    return collections.get(name);
  };
  function page(items, size, offset = 0) {
    return { items: structuredClone(items.slice(offset, offset + size)),
      hasNext: () => offset + size < items.length,
      next: async () => page(items, size, offset + size) };
  }
  return {
    rows,
    query(name) {
      const predicates = [];
      let size = 50, sort;
      const query = {
        eq(key, value) { predicates.push(row => row[key] === value); return query; },
        hasSome(key, values) { predicates.push(row => values.includes(row[key])); return query; },
        startsWith(key, value) { predicates.push(row => String(row[key] || '').startsWith(value)); return query; },
        lt(key, value) { predicates.push(row => row[key] < value); return query; },
        descending(key) { sort = key; return query; },
        limit(count) { size = count; return query; },
        async find() {
          const found = rows(name).filter(row => predicates.every(predicate => predicate(row)));
          if (sort) found.sort((a, b) => String(b[sort]).localeCompare(String(a[sort])));
          return page(found, size);
        }
      };
      return query;
    },
    async get(name, id) {
      const item = rows(name).find(row => row._id === id);
      if (!item) throw new Error('Item was not found.');
      return structuredClone(item);
    },
    async insert(name, item) {
      const saved = { ...structuredClone(item), _id: item._id || randomUUID() };
      if (rows(name).some(row => row._id === saved._id)) throw new Error('Duplicate ID');
      rows(name).push(saved);
      return structuredClone(saved);
    },
    async update(name, item) {
      const index = rows(name).findIndex(row => row._id === item._id);
      if (index < 0) throw new Error('Item was not found.');
      rows(name)[index] = structuredClone(item);
      return structuredClone(item);
    },
    async remove(name, id) {
      const index = rows(name).findIndex(row => row._id === id);
      if (index < 0) throw new Error('Item was not found.');
      rows(name).splice(index, 1);
    }
  };
}

const email = 'buyer.qa@example.test';
const first = { buyerCompanyId: 'CUS-FIXTURE-YYY' };
const second = { buyerCompanyId: 'CUS-FIXTURE-ZZZ' };
const foreign = { buyerCompanyId: 'CUS-FIXTURE-UNRELATED' };

function fixture(setupMasterTransfer = () => ({})) {
  const wixData = fakeWixData();
  const ready = { quotationMode: 'WEB', webQuotationStatus: 'READY', lifecycleStatus: 'ACTIVE', accessStatus: 'ACTIVE' };
  wixData.rows('WixCustomers').push(
    { ...ready, _id: 'company-yyy', customerId: first.buyerCompanyId, title: 'Company YYY', preferredCurrency: 'USD', primaryUserId: 'buyer-yyy' },
    { ...ready, _id: 'company-zzz', customerId: second.buyerCompanyId, title: 'Company ZZZ', preferredCurrency: 'SGD' },
    { ...ready, _id: 'company-other', customerId: foreign.buyerCompanyId, title: 'Unrelated Company' });
  wixData.rows('WixCustomerUsers').push({ _id: 'login-buyer', userId: 'buyer-yyy', wixMemberId: 'wix-buyer',
    title: 'Test Buyer', email, customerId: first.buyerCompanyId, status: 'ACTIVE', primaryUser: true });
  wixData.rows('FMCGMALAYSIA').push(
    { _id: 'shared-product', barcode: '9550000000016', name: 'Shared product', description: '330ML x 12', ea: 12, pointBaseStatus: 'ACTIVE' },
    { _id: 'only-zzz', barcode: '9550000000023', name: 'Second company product', ea: 12, pointBaseStatus: 'ACTIVE' });
  let member = { _id: 'wix-buyer', loginEmail: email };
  let staffCustomerId = second.buyerCompanyId;
  let confirmInitialGrant = async () => {};
  let buyerMemberStatus = 'APPROVED';
  const prices = new Map();
  const readiness = load('backend/webQuotationCustomer.js', {}, ['isWebQuotationReady', 'isWebQuotationCustomer']);
  const common = {
    ...readiness, createHash, randomUUID, wixData, webMethod: (_permission, fn) => fn, Permissions: { SiteMember: 'SiteMember' },
    currentMember: { getMember: async () => member },
    getCurrentStaffContext: async () => ({ authorized: member?._id === 'wix-staff', staffId: 'STF-QA', memberId: 'wix-staff',
      loginEmail: 'staff.qa@example.test', staffName: 'Test Staff', role: 'SALES' }),
    requireStaffCustomerAccess(_staff, _action, id) {
      if (id !== staffCustomerId) throw new Error('Staff access denied.');
    },
    resolveMasterSalesCreationAssignee: async () => ({ staffId: 'STF-QA', grantRevision: 'a'.repeat(64) }),
    confirmMasterInitialSalesAccess: (...args) => confirmInitialGrant(...args),
    removedSelectionExpired: () => false,
    wixRealtimeBackend: { publish: async () => {} },
    getSecret: async () => 'test-export-secret',
    readMasterWebQuotationData: async ({ customerId, selectionId }) => {
      const customer = wixData.rows('WixCustomers').find(row => row.customerId === customerId);
      const item = wixData.rows('WixBuyerListItems').find(row => row.customerId === customerId && row._id === selectionId);
      return { customer, selection: item && { ...JSON.parse(item.payload), id: item._id } };
    },
    applyWebQuotations: async (customer, selections) => selections.map(selection => {
      const price = prices.get(customer.customerId + '|' + selection.id);
      return price ? { ...selection, quoteStatus: 'VIEW QUOTE', vipPriceEa: price / 12, vipPriceCtn: price,
        vipCurrency: customer.preferredCurrency } : selection;
    })
  };
  const access = load('backend/buyerCompanyAccess.js', common,
    ['companyUserEmail', 'findCompanyLogin', 'linkedAccessId', 'saveLinkedCompanyUser', 'resolveBuyerCompany',
      'getActiveLinkedBuyerCompany', 'listBuyerCompanies', 'checkBuyerDownloadGrant']);
  const provisioning = load('backend/buyerMemberProvisioning.js', {
    ...common, elevate: method => method, members: {
      createMember: async () => assert.fail('Linking an approved account must never create a Wix member'),
      getMember: async id => ({ _id: id, loginEmail: email, status: buyerMemberStatus })
    }
  }, ['hasApprovedBuyerMember', 'prepareActivatedBuyerMember']);
  const registration = load('backend/webQuotationRegistration.js', { ...common, ...access, ...provisioning },
    ['reserveWebQuotationCustomer', 'reserveWebQuotationPrimaryUser', 'reserveLinkedRegistrationPrimary', 'activateWebQuotationCustomer']);
  const tokenBindings = { createHmac, timingSafeEqual };
  const tokens = {
    ...load('backend/buyerSelectionExportToken.js', tokenBindings, ['createBuyerSelectionExportToken', 'verifyBuyerSelectionExportToken']),
    ...load('backend/buyerOrderExportToken.js', tokenBindings, ['createBuyerOrderExportToken', 'verifyBuyerOrderExportToken'])
  };
  const buyer = load('backend/catalogueAuth.web.js', { ...common, ...access, ...tokens },
    ['getBuyerCompanies', 'getCurrentBuyerContext', 'getBuyerWorkspace', 'saveBuyerQuantity', 'submitBuyerOrder',
      'createBuyerSelectionDownload', 'getBuyerOrderDetail', 'recoverBuyerItem',
      'previewUnavailableBuyerSelections', 'removeUnavailableBuyerSelections']);
  const catalogue = load('backend/catalogueSelection.web.js', { ...common, ...access }, ['getCatalogueSelectionState', 'addCatalogueSelection']);
  const sales = load('sales-room/wix/onboarding.web.js', { ...common, ...access, ...provisioning, ...registration, ...setupMasterTransfer(wixData) },
    ['createSalesRoomCustomer', 'addSalesRoomCustomerUser', 'reviewSalesRoomCustomerUser', 'submitSalesRoomOrder']);
  const http = load('backend/http-functions.js', { ...common, ...access, ...tokens, response: result => result,
    buildBuyerSelectionDownload: async (id, url) => ({ fileName: id + '.xlsx', bytes: Buffer.from(url) })
  }, ['get_buyerSelectionExcel', 'findAuthorizedBuyer']);
  return { wixData, buyer, catalogue, sales, http,
    quote: (customerId, selectionId, price) => prices.set(customerId + '|' + selectionId, price),
    setMember: next => { member = next; }, setStaffCustomer: id => { staffCustomerId = id; },
    setGrant: next => { confirmInitialGrant = next; }, setMemberStatus: status => { buyerMemberStatus = status; } };
}

const newCompany = { companyName: 'QA NEW COMPANY', customerShortName: 'QA NEW', country: 'MALAYSIA',
  natureOfBusiness: 'WHOLESALE', picTitle: 'MR', picName: 'QA BUYER', picEmail: email.toUpperCase(),
  picMobile: '+600000000000', whatsapp: 'NO', preferredCurrency: 'SGD', destinationPort: 'QA PORT' };
const operator = { _id: 'wix-staff', loginEmail: 'staff.qa@example.test' };

test('Sales Room links a new company only after staff confirmation and recovers the same pending registration', async () => {
  const f = fixture();
  const buyerMember = { _id: 'wix-buyer', loginEmail: email };
  const confirmed = { ...newCompany, linkExistingLogin: 'yes' };
  await assert.rejects(f.sales.createSalesRoomCustomer(confirmed), /staff/i);
  f.setMember(operator);
  const original = structuredClone(f.wixData.rows('WixCustomerUsers')[0]);
  assert.deepEqual(await f.sales.createSalesRoomCustomer(newCompany), { ok: false, requiresExistingBuyerLogin: true });
  f.setMemberStatus('BLOCKED');
  assert.equal((await f.sales.createSalesRoomCustomer(confirmed)).ok, false);
  assert.equal(f.wixData.rows('WixCustomers').length, 3);
  f.setMemberStatus('APPROVED');
  let grantCalls = 0;
  f.setGrant(async (_staffEmail, _customer, _owner, _revision) => {
    if (++grantCalls === 1) throw Error('Lost MASTER acknowledgement');
  });
  const pending = await f.sales.createSalesRoomCustomer(confirmed);
  assert.equal(pending.retryable, true);
  const id = pending.result.customerId;
  const company = f.wixData.rows('WixCustomers').find(row => row.customerId === id);
  const primary = f.wixData.rows('WixCustomerUsers').find(row => row.customerId === id);
  assert.equal(company.accessStatus, 'PENDING');
  assert.equal(primary.status, 'PENDING');
  assert.equal(primary.userId, company.primaryUserId);
  assert.equal(primary.linkedLoginId, original._id);
  assert.equal(primary.email, undefined);
  assert.equal(primary.wixMemberId, undefined);
  f.setMember(buyerMember);
  assert.deepEqual((await f.buyer.getBuyerCompanies()).companies.map(row => row.customerId), [first.buyerCompanyId]);
  await assert.rejects(f.buyer.getBuyerWorkspace({ buyerCompanyId: id }), /no longer available/);

  f.setMember(operator);
  const completed = await f.sales.createSalesRoomCustomer(confirmed);
  assert.equal(completed.ok, true);
  assert.equal(completed.result.customerId, id);
  assert.equal((await f.sales.createSalesRoomCustomer(confirmed)).result.customerId, id);
  assert.equal(f.wixData.rows('WixCustomers').length, 4);
  assert.equal(f.wixData.rows('WixCustomerUsers').length, 2);
  assert.equal(f.wixData.rows('CustomerAssignmentAudit').length, 1);
  assert.equal(f.wixData.rows('CustomerUserAudit').length, 3);
  assert.deepEqual(f.wixData.rows('WixCustomerUsers')[0], original);
  f.setMember(buyerMember);
  assert.deepEqual((await f.buyer.getBuyerCompanies()).companies.map(row => row.customerId), [first.buyerCompanyId, id]);
  const workspace = await f.buyer.getBuyerWorkspace({ buyerCompanyId: id });
  assert.equal(workspace.account.primary.email, email);
  assert.equal(workspace.account.users[0].primary, true);
  assert.equal((await f.buyer.getBuyerWorkspace(first)).context.currency, 'USD');
});

test('simultaneous linked registrations share a customer, primary authorization and audit', async () => {
  const f = fixture();
  f.setMember(operator);
  const confirmed = { ...newCompany, linkExistingLogin: 'yes' };
  const [first, retry] = await Promise.all([
    f.sales.createSalesRoomCustomer(confirmed), f.sales.createSalesRoomCustomer(confirmed)
  ]);
  assert.equal(first.ok, true);
  assert.equal(retry.ok, true);
  assert.equal(first.result.customerId, retry.result.customerId);
  assert.equal(f.wixData.rows('WixCustomers').length, 4);
  assert.equal(f.wixData.rows('WixCustomerUsers').length, 2);
  assert.equal(f.wixData.rows('CustomerAssignmentAudit').length, 1);
  assert.equal(f.wixData.rows('CustomerUserAudit').length, 3);
});

test('Chrome keeps Sales Room form values and requires an explicit association on every retry', { timeout: 15000 }, async () => {
  let playwright;
  try { playwright = require('playwright'); }
  catch (_) { playwright = require('C:/Users/User/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'); }
  const f = fixture();
  f.setMember(operator);
  let initialGrantCount = 0;
  f.setGrant(async () => {
    if (++initialGrantCount === 1) throw Error('Lost MASTER acknowledgement');
  });
  const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    const requests = [];
    await page.exposeBinding('createQaCustomer', async (_, fields) => {
      requests.push(fields);
      return f.sales.createSalesRoomCustomer(fields);
    });
    const html = fs.readFileSync(path.join(__dirname, '..', 'sales-room-20261124-company-switch.html'), 'utf8');
    await page.route('**/*', route => new URL(route.request().url()).pathname === '/sales-qa'
      ? route.fulfill({ contentType: 'text/html; charset=UTF-8', body: html }) : route.abort());
    await page.addInitScript(() => window.addEventListener('message', async ({ data }) => {
      if (data?.type !== 'SALES_ROOM_CREATE_CUSTOMER') return;
      const result = await window.createQaCustomer(data.payload);
      window.postMessage({ type: 'SALES_ROOM_CREATE_RESULT', ...result }, '*');
    }));
    await page.goto('http://fmcg-qa.invalid/sales-qa');
    await page.evaluate(fields => {
      showView('new');
      renderAssignableStaff({ ok: true, canCreate: true, staff: [], quotationMode: 'WEB' });
      for (const [field, value] of Object.entries(fields)) document.getElementById('customerForm').elements[field].value = value;
    }, newCompany);
    await page.locator('#createBtn').click();
    const confirm = page.getByRole('button', { name: 'Link existing login and create customer' });
    await confirm.waitFor();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].linkExistingLogin, undefined);
    assert.equal(f.wixData.rows('WixCustomers').length, 3);
    await confirm.click();
    await page.getByText(/Setup confirmation is pending/).waitFor();
    assert.equal(await page.locator('input[name="picEmail"]').inputValue(), newCompany.picEmail);
    assert.equal(await page.locator('input[name="companyName"]').inputValue(), newCompany.companyName);
    await confirm.click();
    await page.getByText(/Customer Successfully Created/).waitFor();
    assert.equal(requests.length, 3);
    assert.equal(requests[2].linkExistingLogin, 'yes');
    assert.equal(f.wixData.rows('WixCustomers').length, 4);
  } finally {
    await browser.close();
  }
});

test('the same buyer email yields two independent Sales transfers and Finance ledgers', async () => {
  const { createNctReceiver } = await import('../integration/backend/nctReceiver.js');
  const { createNctSubmissionDelivery } = await require('../integration/tests/load-nct-delivery.cjs')();
  const loadMaster = require('../integration/tests/load-master-module.cjs');
  const { createFinanceCustomerAccountOperations, customerAccountVersion } = loadMaster('customerAccountLedger.js');
  const { projectCustomerAccount } = loadMaster('customerDebtor.js');
  const master = fakeWixData(), secret = 'isolated-test-only';
  const store = {
    read: (collection, id) => master.get(collection, id).catch(() => null),
    insert: master.insert,
    remove: master.remove
  };
  const receive = createNctReceiver({ store, getIntakeSecret: async () => secret,
    captureCosts: async barcodes => Object.fromEntries(barcodes.map(unitBarcode => [unitBarcode, {
      unitBarcode, capturedAt: new Date().toISOString(), costCurrency: 'MYR', costStatus: 'CAPTURED',
      costIssues: [], lpPc: 2, lpCtn: 24, disc1: 0, disc2: 0, disc3: 0, netCostCtn: 24, cbmPerCtn: 0.02
    }]))
  });
  const { wixData, sales, buyer, catalogue, quote, setMember, setStaffCustomer } = fixture(source => {
    const fetch = async (_endpoint, options) => {
      const response = await receive({ headers: options.headers, body: { json: async () => JSON.parse(options.body) } });
      return { ok: response.status === 200, json: async () => response.body };
    };
    return load('backend/nctSalesIntake.js', { wixData: source, createHash, fetch,
      getSecret: async () => secret, createNctSubmissionDelivery }, ['submitNctSalesOrder']);
  });
  wixData.rows('WixFxRates').push({ currency: 'USD', active: true, rateToMyr: 4 }, { currency: 'SGD', active: true, rateToMyr: 3 });
  const staff = { _id: 'wix-staff', loginEmail: 'staff.qa@example.test' };
  setMember(staff);
  const created = await sales.createSalesRoomCustomer({ ...newCompany, linkExistingLogin: 'yes' });
  assert.equal(created.ok, true);
  const newBuyer = { buyerCompanyId: created.result.customerId };
  setStaffCustomer(newBuyer.buyerCompanyId);
  setMember({ _id: 'wix-buyer', loginEmail: email });
  assert.deepEqual((await buyer.getBuyerCompanies()).companies.map(row => row.customerId), [first.buyerCompanyId, newBuyer.buyerCompanyId]);
  async function placeOrder(company, price, quantityCtn, po) {
    const { selection } = await catalogue.addCatalogueSelection('shared-product', company);
    quote(company.buyerCompanyId, selection.id, price);
    return buyer.submitBuyerOrder([{ itemId: selection.id, quantityCtn }], company, randomUUID(), po);
  }
  const [alpha, beta] = await Promise.all([placeOrder(first, 24, 2, 'ALPHA-PO'), placeOrder(newBuyer, 36, 3, 'BETA-PO')]);
  setMember(staff);
  await assert.rejects(sales.submitSalesRoomOrder(alpha.orderId, 'NCT'), /Staff access denied/);
  assert.equal(master.rows('NCTOrders').length, 0);
  await sales.submitSalesRoomOrder(beta.orderId, 'NCT');
  setStaffCustomer(first.buyerCompanyId);
  await sales.submitSalesRoomOrder(alpha.orderId, 'NCT');
  await sales.submitSalesRoomOrder(alpha.orderId, 'NCT');
  assert.deepEqual(master.rows('NCTOrders').map(row => [row.customerId, row.title, row.transactionCurrency, row.orderQtyInCtn, row.customerPoNumber]), [
    [newBuyer.buyerCompanyId, beta.orderId, 'SGD', 3, 'BETA-PO'],
    [first.buyerCompanyId, alpha.orderId, 'USD', 2, 'ALPHA-PO']
  ]);
  assert.equal(master.rows('NCTTasks').length, 2);
  assert.equal(master.rows('NCTOrders1').length, 0);

  const at = '2026-11-25T00:30:00.000Z';
  const readContext = async company => {
    const suffix = company === 'NCT' ? '' : '1';
    return { company, customers: master.rows('NCTOrders' + suffix).map(row => ({ id: row.customerId, name: row.customerCompanyName })),
      tasks: [], activity: master.rows('NCTActivity' + suffix) };
  };
  const postPayment = createFinanceCustomerAccountOperations({ store, readContext,
    names: { NCT: { activity: 'NCTActivity' }, GHR: { activity: 'NCTActivity1' } }, now: () => new Date(at) });
  const paymentStaff = { memberId: 'FINANCE-QA', staffId: 'FINANCE-QA', staffName: 'QA Finance', canPostCustomerAccount: true };
  for (const [buyerId, order, currency, amountCents] of [[first.buyerCompanyId, alpha, 'USD', 4800], [newBuyer.buyerCompanyId, beta, 'SGD', 10800]]) {
    const id = 'QA-PROOF-' + buyerId;
    await store.insert('NCTActivity', { _id: id, action: 'SUPPORT_DOCUMENT_UPLOADED', result: 'SAVED',
      details: { document: { id, customerId: buyerId, orderId: order.orderId, company: 'NCT', scope: 'ORDER', code: '$',
        currency, amountCents, reference: id, fileId: 'QA-FILE-' + buyerId, name: id + '.pdf', size: 200,
        sha256: createHash('sha256').update(id).digest('hex'), at, by: 'QA Support', byStaffId: 'SUPPORT-QA' } } });
    const input = { action: 'CONFIRM_DOCUMENT', customerId: buyerId, sourceDocumentId: id,
      version: customerAccountVersion(await readContext('NCT')), number: 'BANK-' + buyerId, date: '2026-11-25', currency, amountCents };
    const wrongCustomerId = buyerId === first.buyerCompanyId ? newBuyer.buyerCompanyId : first.buyerCompanyId;
    await assert.rejects(postPayment({ company: 'NCT', staff: paymentStaff, requestId: randomUUID(),
      input: { ...input, customerId: wrongCustomerId } }), /unavailable/);
    const confirmation = { company: 'NCT', staff: paymentStaff, requestId: randomUUID(), input };
    await postPayment(confirmation);
    await postPayment(confirmation);
  }
  const context = await readContext('NCT');
  const proofOrders = new Map(context.activity.filter(row => row.action === 'SUPPORT_DOCUMENT_UPLOADED')
    .map(row => [row._id, row.details.document.orderId]));
  const account = projectCustomerAccount(context);
  assert.deepEqual(Array.from(account.entries, row => [row.customerId, proofOrders.get(row.sourceDocumentId), row.currency, row.amountCents]).sort(), [
    [first.buyerCompanyId, alpha.orderId, 'USD', 4800], [newBuyer.buyerCompanyId, beta.orderId, 'SGD', 10800]
  ].sort());
  assert.equal(projectCustomerAccount(await readContext('GHR')).entries.length, 0);
});

test('a reduced selection allowance blocks new orders but still permits recovery of the original request', async () => {
  const { wixData, buyer, catalogue, quote } = fixture();
  const customer = wixData.rows('WixCustomers').find(row => row.customerId === first.buyerCompanyId);
  customer.selectionLimit = 300;
  const lines = [];
  for (let index = 0; index < 101; index++) {
    const productId = 'allowance-product-' + index;
    wixData.rows('FMCGMALAYSIA').push({
      _id: productId, barcode: '955100000' + String(index).padStart(4, '0'), name: productId,
      description: '330ML x 12', ea: 12, pointBaseStatus: 'ACTIVE'
    });
    const { selection } = await catalogue.addCatalogueSelection(productId, first);
    quote(first.buyerCompanyId, selection.id, 24);
    lines.push({ itemId: selection.id, quantityCtn: 1 });
  }
  const original = randomUUID();
  const completed = await buyer.submitBuyerOrder(lines, first, original, 'OLD-ALLOWANCE');

  customer.selectionLimit = 100;
  const replay = await buyer.submitBuyerOrder(lines, first, original, 'OLD-ALLOWANCE');
  assert.equal(replay.orderId, completed.orderId);
  await assert.rejects(buyer.submitBuyerOrder(lines, first, original, 'DIFFERENT-PO'), /Order request conflict/);
  const rejected = randomUUID();
  await assert.rejects(buyer.submitBuyerOrder(lines, first, rejected, 'NEW-OVER-ALLOWANCE'), /Order lines are invalid/);
  assert.equal(wixData.rows('WixBuyerOrders').length, 1);
  assert.equal(wixData.rows('WixBuyerOrderLines').length, 101);

  customer.selectionLimit = 300;
  const incomplete = randomUUID();
  const insert = wixData.insert;
  wixData.insert = async (collection, row) => {
    if (collection === 'WixBuyerOrderLines') throw Error('QA interrupted while saving orders');
    return insert(collection, row);
  };
  try {
    await assert.rejects(buyer.submitBuyerOrder(lines, first, incomplete, 'INCOMPLETE-ALLOWANCE'), /QA interrupted/);
  } finally { wixData.insert = insert; }
  const originalRecord = wixData.rows('WixBuyerOrders').find(row => row._id === incomplete);
  assert.equal(originalRecord.isComplete, false);

  customer.selectionLimit = 100;
  const resumed = await buyer.submitBuyerOrder(lines, first, incomplete, 'INCOMPLETE-ALLOWANCE');
  assert.equal(resumed.orderId, originalRecord.orderId);
  assert.equal(wixData.rows('WixBuyerOrders').length, 2);
  assert.equal(wixData.rows('WixBuyerOrderLines').length, 202);
});

test('an interrupted request does not block the receipt of a completed order in another tab', async () => {
  const { wixData, buyer, catalogue, quote } = fixture();
  const { selection } = await catalogue.addCatalogueSelection('shared-product', first);
  quote(first.buyerCompanyId, selection.id, 24);
  const lines = [{ itemId: selection.id, quantityCtn: 2 }];
  const alreadyComplete = randomUUID();
  const completed = await buyer.submitBuyerOrder(lines, first, alreadyComplete, 'QA-SAME-PO');

  const interrupted = randomUUID();
  const insert = wixData.insert;
  wixData.insert = async (collection, row) => {
    if (collection === 'WixBuyerOrderLines') throw Error('QA interrupted second request');
    return insert(collection, row);
  };
  try {
    await assert.rejects(buyer.submitBuyerOrder(lines, first, interrupted, 'QA-SAME-PO'), /QA interrupted second request/);
  } finally { wixData.insert = insert; }
  const secondOrder = wixData.rows('WixBuyerOrders').find(row => row._id === interrupted);
  const targetLockId = 'ORDER-LOCK-' + completed.orderId;
  const targetLock = () => wixData.rows('WixOrderAudit').find(row => row._id === targetLockId);
  assert.equal(secondOrder.isComplete, false);
  assert.equal(JSON.parse(targetLock().payload).requestId, interrupted);

  const receipt = await buyer.submitBuyerOrder(lines, first, alreadyComplete, 'QA-SAME-PO');
  assert.equal(receipt.orderId, completed.orderId);
  assert.equal(receipt.status, 'CONFIRMED');
  assert.equal(JSON.parse(targetLock().payload).requestId, interrupted);
  assert.equal(wixData.rows('WixBuyerOrderLines').length, 1);
  await assert.rejects(buyer.submitBuyerOrder(lines, first, alreadyComplete, 'ALTERED-PO'), /Order request conflict/);
  await assert.rejects(buyer.submitBuyerOrder(lines, first, randomUUID(), 'THIRD-TAB'), /previous order request is still being saved/);

  const retried = await buyer.submitBuyerOrder(lines, first, interrupted, 'QA-SAME-PO');
  assert.equal(retried.orderId, secondOrder.orderId);
  assert.equal(retried.status, 'CONFIRMED');
  assert.equal(targetLock(), undefined);
  assert.equal(wixData.rows('WixBuyerOrders').length, 2);
});

test('an old quotation cannot order an inactive or missing Catalogue product, while confirmed receipts stay available', async () => {
  const { wixData, buyer, catalogue, quote } = fixture();
  const { selection } = await catalogue.addCatalogueSelection('shared-product', first);
  quote(first.buyerCompanyId, selection.id, 24);
  const lines = [{ itemId: selection.id, quantityCtn: 2 }];
  const requestId = randomUUID();
  const confirmed = await buyer.submitBuyerOrder(lines, first, requestId);
  const products = wixData.rows('FMCGMALAYSIA');
  const index = products.findIndex(row => row._id === 'shared-product');
  products[index].pointBaseStatus = 'INACTIVE';
  await assert.rejects(buyer.submitBuyerOrder(lines, first, randomUUID()), /unavailable for ordering/);
  assert.equal((await buyer.submitBuyerOrder(lines, first, requestId)).orderId, confirmed.orderId);
  products.splice(index, 1);
  await assert.rejects(buyer.submitBuyerOrder(lines, first, randomUUID()), /unavailable for ordering/);
  assert.equal(wixData.rows('WixBuyerOrders').length, 1);
  assert.equal(wixData.rows('WixBuyerOrderLines').length, 1);
  assert.equal(wixData.rows('WixBuyerListItems').length, 1);
});

async function linkBuyerToSecondCompany({ sales, setMember }) {
  setMember(operator);
  await sales.addSalesRoomCustomerUser(second.buyerCompanyId, {
    userName: 'Test Buyer', email, mobileNo: '+600000000000', linkExistingLogin: 'yes'
  }, randomUUID());
  setMember({ _id: 'wix-buyer', loginEmail: email });
}

test('confirmed unavailable items move to Removed for each customer while an issued order stays intact', async () => {
  const f = fixture();
  const { wixData, buyer, catalogue, quote } = f;
  await linkBuyerToSecondCompany(f);
  const firstShared = (await catalogue.addCatalogueSelection('shared-product', first)).selection;
  const secondShared = (await catalogue.addCatalogueSelection('shared-product', second)).selection;
  const secondOnly = (await catalogue.addCatalogueSelection('only-zzz', second)).selection;
  quote(first.buyerCompanyId, firstShared.id, 24);
  const requestId = randomUUID(), lines = [{ itemId: firstShared.id, quantityCtn: 2 }];
  const order = await buyer.submitBuyerOrder(lines, first, requestId);
  const orderBefore = structuredClone(wixData.rows('WixBuyerOrders'));
  const orderLinesBefore = structuredClone(wixData.rows('WixBuyerOrderLines'));
  const products = wixData.rows('FMCGMALAYSIA');
  products[0].pointBaseStatus = 'INACTIVE';
  products.splice(1, 1);
  assert.deepEqual(await buyer.previewUnavailableBuyerSelections(), { scanned: 3, unverified: 0, unavailable: 3 });
  assert.equal((await buyer.getBuyerWorkspace(first)).myList.length, 1);

  const firstSweep = await buyer.removeUnavailableBuyerSelections();
  assert.equal(firstSweep.removed, 3);
  assert.deepEqual(wixData.rows('WixBuyerOrders'), orderBefore);
  assert.deepEqual(wixData.rows('WixBuyerOrderLines'), orderLinesBefore);
  assert.equal((await buyer.submitBuyerOrder(lines, first, requestId)).orderId, order.orderId);
  const firstWorkspace = await buyer.getBuyerWorkspace(first);
  const secondWorkspace = await buyer.getBuyerWorkspace(second);
  assert.equal(firstWorkspace.myList.length, 0);
  assert.deepEqual(firstWorkspace.removed.map(row => [row.id, row.removalReason, row.lastEditedBy]), [
    [firstShared.id, 'CATALOGUE_INACTIVE', 'Catalogue']
  ]);
  assert.equal(firstWorkspace.removed[0].orderQtyCtn, 0);
  assert.ok(firstWorkspace.removed[0].removedTime);
  assert.deepEqual(Object.fromEntries(secondWorkspace.removed.map(row => [row.id, row.removalReason])), {
    [secondShared.id]: 'CATALOGUE_INACTIVE',
    [secondOnly.id]: 'CATALOGUE_MISSING'
  });
  assert.equal((await buyer.removeUnavailableBuyerSelections()).removed, 0);
  await assert.rejects(buyer.recoverBuyerItem(firstShared.id, first), /still unavailable/);
  products[0].pointBaseStatus = 'ACTIVE';
  assert.equal((await buyer.recoverBuyerItem(firstShared.id, first)).quoteStatus, 'RFQ');
  const restored = JSON.parse(wixData.rows('WixBuyerListItems').find(row => row._id === firstShared.id).payload);
  assert.equal(restored.removed, false);
  assert.equal(restored.orderQtyCtn, 0);
  assert.ok(restored.requoteRequestedAt);
});

test('a stale product ID, ambiguous barcode and Catalogue outage leave selections intact', async () => {
  const f = fixture();
  const { wixData, buyer, catalogue } = f;
  await linkBuyerToSecondCompany(f);
  await catalogue.addCatalogueSelection('shared-product', first);
  await catalogue.addCatalogueSelection('only-zzz', second);
  const products = wixData.rows('FMCGMALAYSIA');
  const stale = products.shift();
  products.push({ ...stale, _id: 'active-replacement', barcode: Number(stale.barcode) });
  products[0].pointBaseStatus = 'DISCONTINUED';
  products.push({ ...products[0], _id: 'ambiguous-active-record', pointBaseStatus: 'ACTIVE' });
  assert.deepEqual(await buyer.previewUnavailableBuyerSelections(), { scanned: 2, unverified: 1, unavailable: 0 });
  assert.equal((await buyer.removeUnavailableBuyerSelections()).removed, 0);
  const previous = structuredClone(wixData.rows('WixBuyerListItems'));
  const query = wixData.query;
  wixData.query = collection => {
    const result = query(collection);
    if (collection === 'FMCGMALAYSIA') result.find = async () => { throw Error('QA Catalogue read failure'); };
    return result;
  };
  await assert.rejects(buyer.removeUnavailableBuyerSelections(), /QA Catalogue read failure/);
  assert.deepEqual(wixData.rows('WixBuyerListItems'), previous);
  assert.equal(wixData.rows('WixOrderAudit').length, 0);
});

test('the scheduled removal rechecks Catalogue after acquiring the existing quantity lock', async () => {
  const { wixData, buyer, catalogue } = fixture();
  const { selection } = await catalogue.addCatalogueSelection('shared-product', first);
  const product = wixData.rows('FMCGMALAYSIA')[0];
  product.pointBaseStatus = 'INACTIVE';
  const lockId = 'BUYER-QTY-LOCK-' + selection.id;
  const insert = wixData.insert;
  wixData.insert = async (collection, record) => {
    const result = await insert(collection, record);
    if (collection === 'WixOrderAudit' && record._id === lockId) product.pointBaseStatus = 'ACTIVE';
    return result;
  };
  assert.equal((await buyer.removeUnavailableBuyerSelections()).removed, 0);
  assert.equal((await buyer.getBuyerWorkspace(first)).myList.length, 1);
  assert.equal(wixData.rows('WixOrderAudit').filter(row => row._id === lockId).length, 0);
});

test('the scheduled scan covers multiple pages and defers excess changes without touching normal selections', async () => {
  const { wixData, buyer } = fixture();
  const products = wixData.rows('FMCGMALAYSIA');
  const list = wixData.rows('WixBuyerListItems');
  for (let i = 0; i < 1002; i++) {
    const productId = 'catalogue-' + i;
    const barcode = String(9551000000000 + i);
    products.push({ _id: productId, barcode, pointBaseStatus: i < 989 ? 'ACTIVE' : 'DRAFT' });
    list.push({ _id: 'selected-' + i, title: 'selection-' + i, customerId: first.buyerCompanyId, removed: false,
      payload: JSON.stringify({ productId, barcode, customerId: first.buyerCompanyId, orderQtyCtn: 2 })
    });
  }
  const firstSweep = await buyer.removeUnavailableBuyerSelections();
  assert.deepEqual(firstSweep, { scanned: 1002, unverified: 0, unavailable: 13, removed: 12, retry: 0, waiting: 1 });
  assert.deepEqual(await buyer.removeUnavailableBuyerSelections(),
    { scanned: 990, unverified: 0, unavailable: 1, removed: 1, retry: 0, waiting: 0 });
  assert.equal(JSON.parse(list.find(row => row._id === 'selected-988').payload).orderQtyCtn, 2);
  assert.equal(JSON.parse(list.find(row => row._id === 'selected-989').payload).removalReason, 'CATALOGUE_DRAFT');
});

test('an unavailable order-status lookup never becomes a new order validation', async () => {
  const { wixData, buyer, catalogue, quote } = fixture();
  const { selection } = await catalogue.addCatalogueSelection('shared-product', first);
  quote(first.buyerCompanyId, selection.id, 24);
  const lines = [{ itemId: selection.id, quantityCtn: 2 }];
  const original = randomUUID();
  const order = await buyer.submitBuyerOrder(lines, first, original);
  quote(first.buyerCompanyId, selection.id, 0);

  const get = wixData.get;
  const query = wixData.query;
  const unavailable = () => { throw Error('QA primary order lookup unavailable'); };
  wixData.get = (collection, id) => collection === 'WixBuyerOrders' && id === original ? unavailable() : get(collection, id);
  wixData.query = collection => {
    const builder = query(collection);
    const eq = builder.eq;
    builder.eq = (field, value) => {
      if (collection === 'WixBuyerOrders' && field === '_id' && value === original) builder.find = unavailable;
      return eq(field, value);
    };
    return builder;
  };
  try {
    await assert.rejects(buyer.submitBuyerOrder(lines, first, original), /Order status could not be verified/);
  } finally { wixData.get = get; wixData.query = query; }

  assert.equal((await buyer.submitBuyerOrder(lines, first, original)).orderId, order.orderId);
  await assert.rejects(buyer.submitBuyerOrder(lines, first, randomUUID()), /must have a released V.I.P price/);
  assert.equal(wixData.rows('WixBuyerOrders').length, 1);
  assert.equal(wixData.rows('WixBuyerOrderLines').length, 1);
});

test('the entry stays closed while company access is unknown and opens only after an authorized choice', async () => {
  const { loadBuyerCompanyAccess } = load('buyer-room/wix/buyerCompanyNavigation.js', {}, ['loadBuyerCompanyAccess']);
  const unavailable = async () => { throw new Error('Temporary read failure'); };
  assert.deepEqual(await loadBuyerCompanyAccess(unavailable, ''), {
    companies: [], blocked: true, currentId: '', denied: true
  });
  const companies = [
    { customerId: 'CUS-TEST-1', companyName: 'Test Alpha' },
    { customerId: 'CUS-TEST-2', companyName: 'Test Beta' }
  ];
  const lookup = async () => ({ originalCompanyId: 'CUS-TEST-1', companies });
  assert.equal((await loadBuyerCompanyAccess(lookup, '')).blocked, true);
  assert.equal((await loadBuyerCompanyAccess(lookup, 'CUS-UNRELATED')).blocked, true);
  assert.deepEqual(await loadBuyerCompanyAccess(lookup, 'CUS-TEST-2'), {
    companies, blocked: false, currentId: 'CUS-TEST-2', scoped: true
  });
  assert.equal((await loadBuyerCompanyAccess(async () => ({
    originalCompanyId: 'CUS-TEST-1', companies: [companies[0]]
  }), '')).blocked, false);
});

test('one fake login can select and order separately in two companies, then loses only the revoked company', async () => {
  const { wixData, buyer, catalogue, sales, http, quote, setMember, setStaffCustomer } = fixture();
  const member = { _id: 'wix-buyer', loginEmail: email };
  const staff = { _id: 'wix-staff', loginEmail: 'staff.qa@example.test' };
  assert.deepEqual((await buyer.getBuyerCompanies()).companies.map(row => row.customerId), [first.buyerCompanyId]);
  assert.equal((await buyer.getCurrentBuyerContext()).buyer.customerId, first.buyerCompanyId);
  assert.equal((await http.findAuthorizedBuyer(email)).authorized, true);
  const details = { userName: 'Test Buyer', email, mobileNo: '+600000000000', linkExistingLogin: 'yes' };
  await assert.rejects(sales.addSalesRoomCustomerUser(second.buyerCompanyId, details, randomUUID()), /not authorized/);
  setMember(staff);
  await assert.rejects(sales.addSalesRoomCustomerUser(foreign.buyerCompanyId, details, randomUUID()), /Staff access denied/);
  const linkRequest = randomUUID();
  const linked = await sales.addSalesRoomCustomerUser(second.buyerCompanyId, details, linkRequest);
  assert.equal((await sales.addSalesRoomCustomerUser(second.buyerCompanyId, details, linkRequest)).duplicateRequest, true);
  assert.equal(wixData.rows('WixCustomerUsers').filter(row => row.email === email).length, 1);

  setMember(member);
  assert.deepEqual((await buyer.getBuyerCompanies()).companies.map(row => row.customerId), [first.buyerCompanyId, second.buyerCompanyId]);
  const firstCompany = wixData.rows('WixCustomers').find(row => row.customerId === first.buyerCompanyId);
  firstCompany.accessStatus = 'SUSPENDED';
  assert.equal((await http.findAuthorizedBuyer(email)).customer.customerId, second.buyerCompanyId);
  assert.equal((await buyer.getCurrentBuyerContext()).buyer.customerId, second.buyerCompanyId);
  await assert.rejects(buyer.getBuyerWorkspace(first), /no longer available/);
  firstCompany.accessStatus = 'ACTIVE';
  setMember({ _id: 'other-wix-member', loginEmail: email });
  await assert.rejects(buyer.getBuyerWorkspace(second), /not linked/);
  setMember(member);
  await assert.rejects(buyer.getBuyerWorkspace(foreign), /no longer available/);
  await assert.rejects(buyer.getBuyerWorkspace(second.buyerCompanyId), /staff authorization/);
  const [yyy, zzz] = await Promise.all([
    catalogue.addCatalogueSelection('shared-product', first),
    catalogue.addCatalogueSelection('shared-product', second)
  ]);
  await catalogue.addCatalogueSelection('only-zzz', second);
  assert.notEqual(yyy.selection.id, zzz.selection.id);
  assert.deepEqual((await catalogue.getCatalogueSelectionState(first)).activeSelectedProductIds, ['shared-product']);
  assert.deepEqual((await catalogue.getCatalogueSelectionState(second)).activeSelectedProductIds, ['shared-product', 'only-zzz']);
  quote(first.buyerCompanyId, yyy.selection.id, 24);
  quote(second.buyerCompanyId, zzz.selection.id, 36);
  const [workspaceYYY, workspaceZZZ] = await Promise.all([buyer.getBuyerWorkspace(first), buyer.getBuyerWorkspace(second)]);
  assert.equal(workspaceYYY.myList[0].vipPriceCtn, 24);
  assert.equal(workspaceZZZ.myList[0].vipPriceCtn, 36);
  assert.equal(workspaceYYY.context.currency, 'USD');
  assert.equal(workspaceZZZ.context.currency, 'SGD');
  await assert.rejects(buyer.saveBuyerQuantity(zzz.selection.id, 1, first), /item was not found/);
  const [orderYYY, orderZZZ] = await Promise.all([
    buyer.submitBuyerOrder([{ itemId: yyy.selection.id, quantityCtn: 2 }], first, randomUUID(), 'QA-YYY'),
    buyer.submitBuyerOrder([{ itemId: zzz.selection.id, quantityCtn: 3 }], second, randomUUID(), 'QA-ZZZ')
  ]);
  assert.equal(orderYYY.status, 'CONFIRMED');
  assert.equal(orderZZZ.status, 'CONFIRMED');
  assert.notEqual(orderYYY.orderId, orderZZZ.orderId);
  const lines = wixData.rows('WixBuyerOrderLines').map(row => JSON.parse(row.payload)).sort((a, b) => a.customerId.localeCompare(b.customerId));
  assert.deepEqual(lines.map(line => [line.customerId, line.lineAmount, line.currency]), [[first.buyerCompanyId, 48, 'USD'], [second.buyerCompanyId, 108, 'SGD']]);
  await assert.rejects(buyer.getBuyerOrderDetail(orderZZZ.orderId, first), /not found/);

  const download = await buyer.createBuyerSelectionDownload(second);
  const token = new URL(download.url, 'https://example.test').searchParams.get('token');
  const request = { query: { token }, baseUrl: 'https://www.fmcgmalaysia.com/_functions' };
  const initialDownload = await http.get_buyerSelectionExcel(request);
  assert.equal(initialDownload.status, 200);
  assert.equal(initialDownload.body.toString(), 'https://www.fmcgmalaysia.com/buyer-room?company=' + second.buyerCompanyId);

  setMember(staff);
  setStaffCustomer(first.buyerCompanyId);
  await assert.rejects(sales.reviewSalesRoomCustomerUser(second.buyerCompanyId, linked.userId, 'REVOKE', { reason: 'QA' }), /Staff access denied/);
  setStaffCustomer(second.buyerCompanyId);
  await sales.reviewSalesRoomCustomerUser(second.buyerCompanyId, linked.userId, 'REVOKE', { reason: 'QA' });
  setMember(member);
  await assert.rejects(buyer.getBuyerWorkspace(second), /no longer available/);
  await assert.rejects(catalogue.getCatalogueSelectionState(second), /no longer available/);
  await assert.rejects(catalogue.addCatalogueSelection('only-zzz', second), /no longer available/);
  await assert.rejects(buyer.submitBuyerOrder([{ itemId: zzz.selection.id, quantityCtn: 1 }], second, randomUUID()), /no longer available/);
  assert.equal((await http.get_buyerSelectionExcel(request)).status, 403);
  assert.equal((await buyer.getBuyerWorkspace(first)).context.customerId, first.buyerCompanyId);
  assert.equal(wixData.rows('WixBuyerOrders').length, 2);
});

test('Chrome switches both rooms, waits for quantity saves and retains separate companies in two open orders', { timeout: 60000 }, async () => {
  let playwright;
  try { playwright = require('playwright'); }
  catch (_) { playwright = require('C:/Users/User/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'); }
  const { wixData, buyer, catalogue, sales, quote, setMember } = fixture();
  const member = { _id: 'wix-buyer', loginEmail: email };
  const staff = { _id: 'wix-staff', loginEmail: 'staff.qa@example.test' };
  setMember(staff);
  const linked = await sales.addSalesRoomCustomerUser(second.buyerCompanyId,
    { userName: 'Test Buyer', email, mobileNo: '+600000000000', linkExistingLogin: 'yes' }, randomUUID());
  setMember(member);
  const original = await catalogue.addCatalogueSelection('shared-product', first);
  quote(first.buyerCompanyId, original.selection.id, 24);
  const navigation = load('buyer-room/wix/buyerCompanyNavigation.js', {}, ['buyerCompanyPath', 'buyerCompanyChooser']);
  const products = wixData.rows('FMCGMALAYSIA').map(product => ({ ...product, id: product._id, mainCategory: 'FOOD' }));
  let nextQuantityGate;
  function holdNextQuantity() {
    let started, resume;
    const requested = new Promise(resolve => { started = resolve; });
    const result = new Promise(resolve => { resume = resolve; });
    nextQuantityGate = { started, result };
    return { requested, resume };
  }

  function fixtureHost(isCatalogue) {
    const content = isCatalogue ? '/catalogue-frame' : '/buyer-frame';
    return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0}iframe{border:0;width:100%;height:100vh}</style>
<iframe src="${content}"></iframe><script>
const buyerCompanyPath = ${navigation.buyerCompanyPath};
const buyerCompanyChooser = ${navigation.buyerCompanyChooser};
const products = ${JSON.stringify(products)};
const company = new URL(location.href).searchParams.get('company') || '';
const inCatalogue = ${isCatalogue};
const child = document.querySelector('iframe').contentWindow;
const post = (type, props) => child.postMessage({type,...props}, '*');
const navigate = (page, id = company) => location.href = buyerCompanyPath(page,id);
let access;
async function refresh(denied = false) {
  access = buyerCompanyChooser(await window.qaRPC('companies'), company);
  if (denied) access = {...access, denied:true, blocked:true, currentId:''};
  post('BUYER_COMPANY_ACCESS',access);
  if (access.blocked) return;
  if (inCatalogue) {
    const state = await window.qaRPC('selection');
    post('catalogueWorkspaceData',{...state,products,selectionTotal:state.total,selectionReady:true,mode:'buyer',buyerRoomUrl:buyerCompanyPath('/buyer-room',company),context:{mode:'buyer'}});
  } else {
    const workspace = await window.qaRPC('workspace');
    post('BUYER_ROOM_DATA',{data:{...workspace,...workspace.context,catalogueUrl:buyerCompanyPath('/catalogue',company),memberName:'Test Buyer'}});
  }
}
window.addEventListener('message', async ({source,data}) => {
  if(source!==child || !data) return;
  try {
    if (['BUYER_ROOM_READY','BUYER_ROOM_REQUEST_DATA','catalogueWorkspaceReady'].includes(data.type)) { await refresh(); return; }
    if(data.type==='BUYER_COMPANY_SWITCH' && access?.companies.some(row=>row.customerId===data.customerId)){navigate(location.pathname,data.customerId);return}
    if (data.type==='BUYER_ROOM_BROWSE_CATALOGUE') {navigate('/catalogue');return}
    if (data.type==='catalogueWorkspaceSelect') {
      await window.qaRPC('add',data.productId);
      post('catalogueWorkspaceSelection',{ok:true,productId:data.productId});
      await refresh();
    }
    if (data.type==='BUYER_ROOM_SAVE_QTY') {
      const result=await window.qaRPC('quantity',data.itemId,data.quantityCtn);
      post('BUYER_ROOM_ACTION_RESULT',{ok:true,...result,itemId:data.itemId,action:'quantity'});
    }
    if(data.type==='BUYER_ROOM_SUBMIT_ORDER'){
      const result=await window.qaRPC('order',data.lines,data.requestId,data.customerPoNumber);
      post('BUYER_ROOM_ORDER_RESULT',result);
      await refresh();
    }
  } catch (error) {
    if(/no longer available/.test(error.message)){await refresh(true);return}
    window.qaError = error.message;
  }
});
</script>`;
  }
  const root = path.join(__dirname, '..');
  const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext();
    context.setDefaultTimeout(6500);
    const errors = [];
    context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
    await context.exposeBinding('qaRPC', async ({ page }, method, ...args) => {
      const id = new URL(page.url()).searchParams.get('company');
      const scope = id ? { buyerCompanyId: id } : '';
      if (method === 'companies') return buyer.getBuyerCompanies();
      if (method === 'selection') return catalogue.getCatalogueSelectionState(scope);
      if (method === 'workspace') return buyer.getBuyerWorkspace(scope);
      if (method === 'add') return catalogue.addCatalogueSelection(args[0], scope);
      if (method === 'quantity') {
        if (nextQuantityGate) {
          const gate = nextQuantityGate;
          nextQuantityGate = null;
          gate.started({ customerId: id, quantity: args[1] });
          if (!await gate.result) return { ok: false, message: 'QA save failed.' };
        }
        return buyer.saveBuyerQuantity(args[0], args[1], scope);
      }
      if (method === 'order') return buyer.submitBuyerOrder(args[0], scope, args[1], args[2] || '');
      throw new Error('Unknown fixture operation.');
    });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname === 'fmcgmalaysia.github.io' && /\/buyer-room\/company-switch(?:-20261125)?\.js$/.test(url.pathname)) {
        return route.fulfill({ path: path.join(root, 'buyer-room/company-switch.js'), contentType: 'application/javascript' });
      }
      if (url.hostname !== 'companies.example.test') return route.abort();
      if (['/buyer-room', '/catalogue'].includes(url.pathname)) {
        return route.fulfill({ body: fixtureHost(url.pathname === '/catalogue'), contentType: 'text/html' });
      }
      const assets = {
        '/buyer-frame': 'buyer-room-20261124-company-switch.html',
        '/catalogue-frame': 'buyer-room/catalogue/wix/catalogue-company-switch.inline.html',
        '/master-shared/shipment-batches.js': 'master-shared/shipment-batches.js',
        '/master-shared/mobile-menu.js': 'master-shared/mobile-menu.js',
        '/master-shared/mobile-menu.css': 'master-shared/mobile-menu.css'
      };
      return assets[url.pathname] ? route.fulfill({ path: path.join(root, assets[url.pathname]),
        contentType: url.pathname.endsWith('.js') ? 'application/javascript' : url.pathname.endsWith('.css') ? 'text/css' : 'text/html' }) : route.abort();
    });

    const origin = 'https://companies.example.test';
    const room = await context.newPage();
    const other = await context.newPage();
    const frame = page => page.frameLocator('iframe');
    await room.goto(origin + '/buyer-room');
    try { await frame(room).getByRole('dialog', { name: 'Choose a company' }).getByRole('button', { name: 'Company YYY' }).click(); }
    catch (error) {
      throw new Error(error.message + '\n' + JSON.stringify({ errors, host: await room.evaluate(() => window.qaError || ''),
        child: await frame(room).locator('body').evaluate(body => [...body.querySelectorAll('dialog')].map(item => item.textContent)) }));
    }
    await frame(room).locator('#myRows').getByText('Shared product', { exact: false }).waitFor();
    assert.equal(new URL(room.url()).searchParams.get('company'), first.buyerCompanyId);
    const changeCompany = frame(room).getByRole('button', { name: 'Switch Company' });
    await changeCompany.hover();
    await frame(room).locator('.buyer-company-switch-tip').waitFor({ state: 'visible' });
    assert.equal(await changeCompany.locator('svg').count(), 1);
    assert.equal((await changeCompany.textContent()).trim(), '');
    await changeCompany.click();
    await frame(room).getByRole('dialog', { name: 'Choose a company' }).getByRole('button', { name: 'Company ZZZ' }).click();
    await frame(room).locator('#companyName').filter({ hasText: 'Company ZZZ' }).waitFor();
    await frame(room).getByRole('button', { name: 'Return to your Catalogue' }).click();
    await frame(room).locator('.shell .toolbar').waitFor();
    const catalogueSwitch = frame(room).getByRole('button', { name: 'Switch Company' });
    await catalogueSwitch.waitFor();
    const desktopViewport = room.viewportSize();
    for (const viewport of [desktopViewport, { width: 390, height: 820 }]) {
      await room.setViewportSize(viewport);
      const layout = await frame(room).locator('.shell').evaluate(shell => {
        const toolbar = shell.querySelector('.toolbar');
        const icon = shell.querySelector('[aria-label="Switch Company"]');
        const toolbarBounds = toolbar.getBoundingClientRect();
        const iconBounds = icon.getBoundingClientRect();
        const workspaceBounds = shell.querySelector('.workspace').getBoundingClientRect();
        return {
          iconInToolbar: toolbar.contains(icon) && iconBounds.top >= toolbarBounds.top && iconBounds.bottom <= toolbarBounds.bottom,
          workspaceStartsAfterToolbar: Math.abs(workspaceBounds.top - toolbarBounds.bottom) < 2,
          workspaceHeight: workspaceBounds.height
        };
      });
      assert.ok(layout.iconInToolbar, `Catalogue switch must stay in its toolbar at ${viewport.width}px`);
      assert.ok(layout.workspaceStartsAfterToolbar);
      assert.ok(layout.workspaceHeight > 200);
    }
    await room.setViewportSize(desktopViewport);
    assert.equal(new URL(room.url()).searchParams.get('company'), second.buyerCompanyId);
    await catalogueSwitch.click();
    try { await frame(room).getByRole('dialog', { name: 'Choose a company' }).getByRole('button', { name: 'Company YYY' }).click(); }
    catch (error) {
      throw new Error(error.message + '\n' + JSON.stringify({ errors, host: await room.evaluate(() => window.qaError || ''),
        child: await frame(room).locator('body').evaluate(body => [...body.querySelectorAll('dialog')].map(item => ({ name: item.className, text: item.textContent, open: item.open, display: getComputedStyle(item).display, rect: item.getBoundingClientRect().toJSON() }))) }));
    }
    await frame(room).locator('#selectionCount').filter({ hasText: /^1$/ }).waitFor();
    assert.equal(new URL(room.url()).searchParams.get('company'), first.buyerCompanyId);

    await other.goto(origin + '/catalogue?company=' + second.buyerCompanyId);
    await frame(other).getByRole('button', { name: 'Select for Quote' }).click();
    await frame(other).locator('#selectionCount').filter({ hasText: /^1$/ }).waitFor();
    const [selection] = (await buyer.getBuyerWorkspace(second)).myList;
    quote(second.buyerCompanyId, selection.id, 36);
    await other.goto(origin + '/buyer-room?company=' + second.buyerCompanyId);
    await room.goto(origin + '/buyer-room?company=' + first.buyerCompanyId);
    await frame(room).locator('#prepareMobileOrder').click();
    const pendingSave = holdNextQuantity();
    const orderQty = frame(room).locator('#orderRows input[data-qty]').first();
    await orderQty.fill('4');
    await orderQty.press('Tab');
    assert.deepEqual(await pendingSave.requested, { customerId: first.buyerCompanyId, quantity: 4 });
    await changeCompany.click();
    await frame(room).getByRole('dialog', { name: 'Choose a company' }).getByRole('button', { name: 'Company ZZZ' }).click();
    await frame(room).getByText('Saving your quantities before switching companies…').waitFor();
    assert.equal(new URL(room.url()).searchParams.get('company'), first.buyerCompanyId);
    pendingSave.resume(true);
    await frame(room).locator('#companyName').filter({ hasText: /^Company ZZZ$/ }).waitFor();
    assert.equal((await buyer.getBuyerWorkspace(first)).myList[0].orderQtyCtn, 4);

    await room.setViewportSize({ width: 390, height: 820 });
    await room.goto(origin + '/buyer-room?company=' + first.buyerCompanyId);
    await frame(room).locator('#prepareMobileOrder').click();
    const failedSave = holdNextQuantity();
    await frame(room).locator('#orderRows [data-mobile-order-id]').first().click();
    await frame(room).locator('#mobileQtyInput').fill('9');
    await frame(room).locator('#mobileQtyForm .mobile-qty-save').click();
    assert.deepEqual(await failedSave.requested, { customerId: first.buyerCompanyId, quantity: 9 });
    await changeCompany.click();
    await frame(room).getByRole('dialog', { name: 'Choose a company' }).getByRole('button', { name: 'Company ZZZ' }).click();
    failedSave.resume(false);
    await frame(room).getByText('Quantity could not be saved. You are still in the current company. Please retry.').waitFor();
    assert.equal(new URL(room.url()).searchParams.get('company'), first.buyerCompanyId);
    await changeCompany.click();
    await frame(room).getByRole('dialog', { name: 'Choose a company' }).getByRole('button', { name: 'Company ZZZ' }).click();
    await frame(room).getByRole('dialog', { name: 'Unsaved quantities' }).getByRole('button', { name: 'Stay and edit quantities' }).click();
    await frame(room).locator('#orderRows [data-mobile-order-id]').first().click();
    assert.equal(await frame(room).locator('#mobileQtyInput').inputValue(), '9');
    await frame(room).locator('#mobileQtyClose').click();
    await changeCompany.click();
    await frame(room).getByRole('dialog', { name: 'Choose a company' }).getByRole('button', { name: 'Company ZZZ' }).click();
    await frame(room).getByRole('dialog', { name: 'Unsaved quantities' }).getByRole('button', { name: 'Discard and switch' }).click();
    await frame(room).locator('#mobileCompanyName').filter({ hasText: /^Company ZZZ$/ }).waitFor();
    assert.equal((await buyer.getBuyerWorkspace(first)).myList[0].orderQtyCtn, 4);
    await room.setViewportSize(desktopViewport);
    await room.goto(origin + '/buyer-room?company=' + first.buyerCompanyId);
    async function prepare(page, qty) {
      await frame(page).locator('#prepareMobileOrder').click();
      const input = frame(page).locator('#orderRows input[data-qty]').first();
      if (await input.evaluate(element => element.readOnly)) await frame(page).locator('[data-qty-edit]').first().click();
      await input.fill(String(qty));
      await input.press('Tab');
      await frame(page).locator('#submitOrder').click();
      try { await frame(page).locator('#confirmSubmit').waitFor(); }
      catch (error) { throw new Error(error.message + '\n' + JSON.stringify({ errors, host: await page.evaluate(() => window.qaError || '') })); }
    }
    await Promise.all([prepare(room, 2), prepare(other, 3)]);
    await Promise.all([frame(room).locator('#confirmSubmit').click(), frame(other).locator('#confirmSubmit').click()]);
    await Promise.all([frame(room).locator('#orderReceivedBg').waitFor(), frame(other).locator('#orderReceivedBg').waitFor()]);
    assert.deepEqual(wixData.rows('WixBuyerOrders').map(order => order.customerId).sort(), [first.buyerCompanyId, second.buyerCompanyId]);
    assert.equal(await room.evaluate(() => window.qaError || ''), '');
    assert.equal(await other.evaluate(() => window.qaError || ''), '');
    setMember(staff);
    await sales.reviewSalesRoomCustomerUser(second.buyerCompanyId, linked.userId, 'REVOKE', { reason: 'QA' });
    setMember(member);
    // The second tab is still open at the old address and sends the same order form message.
    await frame(other).locator('body').evaluate(body => body.ownerDocument.defaultView.parent.postMessage({
      type: 'BUYER_ROOM_SUBMIT_ORDER', lines: [{ itemId: 'old', quantityCtn: 1 }], requestId: '12345678-1234-4234-8234-123456789000'
    }, '*'));
    await frame(other).getByText('Access to this company has ended. Choose an available company.').waitFor();
    assert.equal(wixData.rows('WixBuyerOrders').length, 2);
    assert.equal(new URL(room.url()).searchParams.get('company'), first.buyerCompanyId);
    await room.goto(origin + '/buyer-room');
    await frame(room).locator('#companyName').filter({ hasText: /^Company YYY$/ }).waitFor();
    assert.equal(await frame(room).getByRole('button', { name: 'Switch Company' }).count(), 0);
  } finally { await browser.close(); }
});
