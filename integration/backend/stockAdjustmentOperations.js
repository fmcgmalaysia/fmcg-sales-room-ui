import { canonical, createOperationJournal, operationId } from 'backend/purchaseOperationJournal.js';
import { requireConfirmedProcurement } from 'backend/purchasePlan.js';
import { STOCK_ADJUSTMENT_SAVED } from 'backend/stockAdjustmentState.js';

const validId = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const quantity = value => Number.isSafeInteger(value) && value >= 0 && value <= 999999;
const amount = rows => rows.reduce((total, row) => total + row.quantity, 0);
const clean = value => typeof value === 'string' ? value.trim() : '';

function reject(message) {
  const error = Error(message);
  error.code = 'OPENING_STOCK_INPUT';
  throw error;
}

export function previewStockAdjustment(context, product) {
  const { allocationContext, tasks, company } = context;
  const customerNames = new Map((context.customers || []).map(row => [row.id, row.name]));
  const taskById = new Map(allocationContext.tasks.map(task => [task.id, task]));
  const sources = allocationContext.sources.filter(source => source.barcode === product.barcode).map(source => {
    const row = tasks.find(task => task.id === source.id);
    const stock = row?.warehouse?.stock;
    if (!stock || source.company !== company || source.packing !== product.packing || source.ea !== product.ea ||
        !quantity(source.availablePhysical) || !quantity(source.receivedTotal)) {
      reject('Stock source quantity or product identity needs review.');
    }
    const targets = source.targets.filter(target => target.quantity > 0).map(target => {
      const task = taskById.get(target.taskId);
      const protectedReason = !task || task.archived ? 'Order line needs review.' : task.invoiceLocked ? 'Sales invoice is locked.' :
        task.returnLocked || target.protectedQuantity > 0 ? 'Stock is loaded, dispatched or invoiced.' :
        task.held ? 'Stock is held by a packing list.' : '';
      return { taskId: target.taskId, quantity: target.quantity, batches: target.batches,
        orderId: target.orderId, sourceLineId: target.sourceLineId, customerId: target.customerId,
        customer: customerNames.get(task?.customerId) || task?.customerId || '', protectedReason };
    });
    const reserved = amount(targets);
    const loan = allocationContext.loans.some(entry => entry.outstanding > 0 &&
      entry.sources.some(link => link.sourceTaskId === source.id));
    const blocked = stock.shipped > 0 ? 'This source has loaded or dispatched cartons.' :
      stock.excluded > 0 || stock.held > 0 || source.quarantined ? 'Resolve the existing stock issue first.' :
      loan ? 'Resolve the outstanding stock loan first.' :
      source.availablePhysical < reserved ? 'Resolve the existing stock shortage first.' : '';
    return { id: source.id, label: row.openingLot?.number || row.po || (row.stockAdjustment ? 'Stock adjustment' : 'Opening stock'),
      onHand: source.availablePhysical, available: Math.max(0, source.availablePhysical - reserved),
      blocked, targets, revision: context.allocations.find(allocation => allocation.sourceTaskId === source.id)?.revision || '',
      received: source.receivedTotal };
  });
  return { sources, version: operationId('FINANCE_STOCK_ADJUSTMENT', company, product, sources) };
}

function releasedTargets(source, counted) {
  const release = Math.max(0, amount(source.targets) - counted);
  const targets = source.targets.map(({ customer, protectedReason, ...target }) =>
    Object.fromEntries(Object.entries(target).filter(([, value]) => value !== undefined)));
  if (!release) return { releases: [], targets };
  if (source.targets.some(target => target.protectedReason)) {
    reject('Cannot withdraw reserved stock. ' + source.targets.find(target => target.protectedReason).protectedReason);
  }
  if (source.targets.length > 1 && counted !== 0) {
    reject('This count would affect several customers. Review their reservations before reducing this source.');
  }
  const releases = source.targets.map(target => ({ taskId: target.taskId, customer: target.customer,
    quantity: counted === 0 ? target.quantity : release }));
  if (counted === 0) return { releases, targets: [] };
  const [target] = targets;
  if (!Array.isArray(target.batches) || target.batches.length !== 1) {
    reject('Review the shipment batches before partially reducing this reservation.');
  }
  target.quantity -= release;
  target.batches = [{ ...target.batches[0], quantity: target.quantity }];
  return { releases, targets };
}

export function createStockAdjustmentOperations({ store, names, readContext, previewProduct, now }) {
  const journal = createOperationJournal({ store, now });
  return async ({ company, staff, requestId, input }) => {
    if (!['NCT', 'GHR'].includes(company) || !names[company]?.activity || staff?.canPostOpeningStock !== true) {
      throw Error('Finance stock editing permission is required.');
    }
    const { barcode, adjustmentVersion, kind, sourceId = '', counted, added, unitCostScaled = null } = input || {};
    const reason = clean(input.reason);
    if (typeof barcode !== 'string' || !/^\d{6,24}$/.test(barcode) || !validId(adjustmentVersion) ||
        !['ADD', 'REDUCE'].includes(kind) || !reason || reason.length > 120 || input.confirmed !== true ||
        (kind === 'ADD' ? !quantity(added) || added < 1 || added > 9999 ||
          !Number.isSafeInteger(unitCostScaled) || unitCostScaled < 0 || unitCostScaled > 9999999999 :
          !validId(sourceId) || !quantity(counted) || unitCostScaled !== null)) {
      reject('Check and confirm the stock adjustment details.');
    }
    const collection = names[company].activity;
    const id = operationId(company, requestId, staff.memberId, STOCK_ADJUSTMENT_SAVED);
    async function prepare(savedProduct) {
      const context = await readContext(company, staff);
      const product = await previewProduct(context, barcode, savedProduct);
      const preview = previewStockAdjustment(context, product);
      if (preview.version !== adjustmentVersion) reject('Stock or allocations changed. Check the stock again.');
      const source = preview.sources.find(item => item.id === sourceId);
      const details = { company, kind, product, reason, allocations: [], releases: [] };
      if (kind === 'ADD') Object.assign(details, { quantity: added, unitCostScaled });
      else {
        if (!source || source.blocked || counted >= source.onHand) {
          reject(source?.blocked || 'Enter a lower physical count for the selected stock source.');
        }
        const { releases, targets } = releasedTargets(source, counted);
        requireConfirmedProcurement(context, [sourceId, ...releases.map(row => row.taskId)]);
        if (releases.length && input.confirmRelease !== true) reject('Confirm the customer reservation changes.');
        Object.assign(details, { quantity: source.onHand - counted, before: source.onHand, counted, releases });
        if (releases.length) details.allocations.push({ sourceTaskId: sourceId,
          beforeRevision: source.revision, receivedTotalAtSave: source.received, targets });
      }
      return { _id: id, title: id, action: STOCK_ADJUSTMENT_SAVED, result: 'SAVED', actorType: 'STAFF',
        imageAltText: kind === 'ADD' ? id : sourceId, description: barcode, activityTime: now().toISOString(),
        initiatedByStaffId: staff.staffId, initiatedByStaffName: staff.staffName, message: reason, details };
    }
    return journal({ collection, scope: company + '/PURCHASE', entityId: sourceId || barcode, requestId, staff,
      input: { stockAdjustment: input }, prepare: () => prepare(), apply: async event => {
        const existing = await store.read(collection, id);
        if (existing) {
          if (existing.action !== event.action || existing.imageAltText !== event.imageAltText ||
              canonical(existing.details) !== canonical(event.details)) throw Error('Stock adjustment receipt requires review.');
        } else {
          const checked = await prepare(event.details.product);
          if (canonical(checked.details) !== canonical(event.details)) reject('Stock changed while saving. Check the stock again.');
          await store.insert(collection, { ...event, activityTime: new Date(event.activityTime) });
        }
        return { ok: true, company, requestId, adjustmentId: id, kind, quantity: event.details.quantity,
          released: amount(event.details.releases) };
      }
    });
  };
}
