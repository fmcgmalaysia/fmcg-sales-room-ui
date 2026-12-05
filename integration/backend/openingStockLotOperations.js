import { canonical, createOperationJournal, operationId } from 'backend/purchaseOperationJournal.js';
import { readPhysicalOutflows } from 'backend/physicalOutflow.js';
import { readStockExceptions } from 'backend/inventoryExceptions.js';
import {
  isOpeningBarcode, OPENING_STOCK_LOTS_RECORDED, openingStockId, readOpeningStock, validOpeningLots
} from 'backend/openingStockState.js';

function reject(message) {
  const error = Error(message);
  error.code = 'OPENING_STOCK_LOTS_INPUT';
  throw error;
}

export function createOpeningStockLotOperations({ store, names, readContext, now = () => new Date() }) {
  const journal = createOperationJournal({ store, now });
  async function preview(company, staff, barcode) {
    if (!names[company]?.activity || staff?.canRecordOpeningLots !== true) {
      throw Error('Warehouse stock editing permission is required.');
    }
    if (!isOpeningBarcode(barcode)) reject('Enter a valid unit barcode.');
    const context = await readContext(company, staff);
    if (context.company !== company) throw Error('Stock company mismatch.');
    const opening = readOpeningStock(company, context.activity).get(barcode);
    if (!opening?.added) reject('No positive opening stock was recorded for this barcode.');
    const source = context.tasks.find(row => row.id === opening.id && row.openingStock);
    const hasHistory = context.allocations.some(allocation => allocation.sourceTaskId === opening.id) ||
      readPhysicalOutflows(context.activity).some(flow => flow.sources.some(row => row.sourceTaskId === opening.id)) ||
      readStockExceptions(context.activity).some(row => row.sourceTaskId === opening.id);
    const canRecord = !opening.lots && !hasHistory && source?.warehouse.stock?.availablePhysical === opening.added;
    return {
      barcode, name: opening.name, packing: opening.packing, quantity: opening.added,
      lots: opening.lots || [], canRecord,
      version: operationId(company, barcode, opening.added, opening.lots, canRecord)
    };
  }

  async function save({ company, staff, requestId, input }) {
    if (!names[company]?.activity || staff?.canRecordOpeningLots !== true) {
      throw Error('Warehouse stock editing permission is required.');
    }
    const { barcode, version, lots } = input || {};
    if (!isOpeningBarcode(barcode)) reject('Enter a valid unit barcode.');
    const collection = names[company].activity;
    const sourceId = openingStockId(company, barcode);
    const verify = async event => {
      const saved = await store.read(collection, event._id);
      if (!saved) return null;
      if (saved.action !== event.action || saved.imageAltText !== sourceId ||
          canonical(saved.details) !== canonical(event.details)) throw Error('Opening stock lot receipt requires review.');
      return { ok: true, company, requestId, barcode, lots: event.details.lots };
    };
    return journal({
      collection, scope: company + '/PURCHASE', entityId: sourceId, requestId, staff, input: { openingStockLots: input },
      recoverCompleted: ({ event }) => verify(event),
      prepare: async () => {
        const current = await preview(company, staff, barcode);
        if (!current.canRecord || current.version !== version) {
          reject('Opening stock changed or has allocation, loading or isolation history. Review the current stock.');
        }
        if (!validOpeningLots(lots, current.quantity)) {
          reject('Enter unique batch numbers, valid expiry dates and quantities that match the opening stock total.');
        }
        const id = operationId(company, requestId, staff.memberId, OPENING_STOCK_LOTS_RECORDED);
        return { event: { _id: id, title: id, imageAltText: sourceId, action: OPENING_STOCK_LOTS_RECORDED,
          actorType: 'STAFF', result: 'SAVED', initiatedByStaffId: staff.staffId, initiatedByStaffName: staff.staffName,
          activityTime: now().toISOString(),
          details: { company, barcode, lots: lots.map(({ number, expiryDate, quantity }) => ({ number, expiryDate, quantity })) } } };
      },
      apply: async ({ event }) => {
        const saved = await verify(event);
        if (saved) return saved;
        if ((await preview(company, staff, barcode)).version !== version) {
          reject('Opening stock changed while saving. Review the current stock.');
        }
        await store.insert(collection, { ...event, activityTime: new Date(event.activityTime) });
        return { ok: true, company, requestId, barcode, lots: event.details.lots };
      }
    });
  }
  return { preview, save };
}
