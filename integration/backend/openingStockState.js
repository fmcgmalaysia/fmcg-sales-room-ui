import { stockPosition } from 'backend/inventoryExceptions.js';
import { operationId } from 'backend/purchaseOperationJournal.js';
import { stockAdjustmentAdditions } from 'backend/stockAdjustmentState.js';

export const OPENING_STOCK_POSTED = 'OPENING_STOCK_POSTED';
export const OPENING_STOCK_COST_CONFIRMED = 'OPENING_STOCK_COST_CONFIRMED';
export const OPENING_STOCK_LOTS_RECORDED = 'OPENING_STOCK_LOTS_RECORDED';
export const openingStockId = (company, barcode) => operationId('OPENING_STOCK', company, barcode);
export const isOpeningBarcode = value => typeof value === 'string' && /^\d{6,24}$/.test(value);
export const isOpeningQuantity = value => Number.isSafeInteger(value) && value >= 0 && value <= 999999;
export const isOpeningAddition = value => isOpeningQuantity(value) && value <= 9999;
export const isOpeningCost = value => Number.isSafeInteger(value) && value >= 0 && value <= 9999999999;

export function validOpeningLots(lots, quantity) {
  return Array.isArray(lots) && lots.length > 0 && lots.length <= 100 &&
    lots.every(lot => {
      if (!lot || typeof lot.number !== 'string' || !lot.number || lot.number !== lot.number.trim() ||
          lot.number.length > 80 || !Number.isSafeInteger(lot.quantity) || lot.quantity <= 0 ||
          typeof lot.expiryDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(lot.expiryDate) ||
          !Number.isFinite(Date.parse(lot.expiryDate))) return false;
      return new Date(lot.expiryDate).toISOString().slice(0, 10) === lot.expiryDate;
    }) &&
    new Set(lots.map(lot => lot.number.toUpperCase())).size === lots.length &&
    lots.reduce((total, lot) => total + lot.quantity, 0) === quantity;
}

export function readOpeningStock(company, activity) {
  const entries = new Map();
  const costEntries = [];
  const lotEntries = [];
  for (const event of activity) {
    if (event.result !== 'SAVED' ||
        ![OPENING_STOCK_POSTED, OPENING_STOCK_COST_CONFIRMED, OPENING_STOCK_LOTS_RECORDED].includes(event.action)) continue;
    const fact = event.details;
    if (!fact || fact.company !== company || !isOpeningBarcode(fact.barcode) ||
        event.imageAltText !== openingStockId(company, fact.barcode) || !event.initiatedByStaffId ||
        !Number.isFinite(Date.parse(event.activityTime))) throw Error('Opening stock record requires review.');
    if (event.action === OPENING_STOCK_COST_CONFIRMED) {
      costEntries.push(event);
      continue;
    }
    if (event.action === OPENING_STOCK_LOTS_RECORDED) {
      lotEntries.push(event);
      continue;
    }
    if (entries.has(fact.barcode) || !fact.name || !fact.packing || !isOpeningQuantity(fact.ea) || !fact.ea ||
        !isOpeningQuantity(fact.counted) || !isOpeningQuantity(fact.before) ||
        !isOpeningAddition(fact.added) || fact.counted - fact.before !== fact.added ||
        (fact.unitCostScaled !== null && !isOpeningCost(fact.unitCostScaled)) ||
        (!fact.added && fact.unitCostScaled !== null) || !fact.reference || !Number.isFinite(Date.parse(fact.countedAt))) {
      throw Error('Opening stock record requires review.');
    }
    entries.set(fact.barcode, { ...fact, id: event.imageAltText, recordedAt: new Date(event.activityTime).toISOString() });
  }
  for (const event of costEntries) {
    const { barcode, unitCostScaled, reference } = event.details;
    const opening = entries.get(barcode);
    if (!opening?.added || opening.unitCostScaled !== null || !isOpeningCost(unitCostScaled) || !reference) {
      throw Error('Opening stock valuation record requires review.');
    }
    opening.unitCostScaled = unitCostScaled;
  }
  for (const { details } of lotEntries) {
    const opening = entries.get(details.barcode);
    if (!opening?.added || opening.lots || !validOpeningLots(details.lots, opening.added)) {
      throw Error('Opening stock lot record requires review.');
    }
    opening.lots = details.lots;
  }
  return entries;
}

// Keep opening balances out of customer demand, supplier P.O.s and payment review.
// These derived sources use the existing physical outflow and allocation records.
export function projectOpeningStockSources(company, activity) {
  return [...readOpeningStock(company, activity).values(), ...stockAdjustmentAdditions(company, activity)].flatMap(entry => {
    const lots = entry.lots || [{ quantity: entry.added }];
    return lots.map(lot => {
      const id = entry.lots ? operationId('OPENING_STOCK_LOT', entry.id, lot.number) : entry.id;
      return {
        id, orderId: '', sourceLineId: id, customerId: '', name: entry.name,
        barcode: entry.barcode, packing: entry.packing, ea: entry.ea, specialPurchase: true,
        openingStock: true, ...(entry.stockAdjustment ? { stockAdjustment: true } : {}), archived: true, history: [], requested: 0, ord: 0,
        ...(entry.lots ? { openingLot: { number: lot.number, expiryDate: lot.expiryDate } } : {}),
        procurement: { totalCtn: 0, customerCtn: 0, expectedExtra: 0 },
        warehouse: { accepted: lot.quantity, hasPhysicalReceipt: true, stock: stockPosition(id, lot.quantity, activity) },
        netCostCtn: entry.unitCostScaled === null ? null : entry.unitCostScaled / 10000,
        costCurrency: 'MYR'
      };
    });
  });
}
