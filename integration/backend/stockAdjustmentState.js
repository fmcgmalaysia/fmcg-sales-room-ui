export const STOCK_ADJUSTMENT_SAVED = 'FINANCE_STOCK_ADJUSTMENT_SAVED';

export function readStockAdjustments(activity) {
  return activity.filter(row => row.action === STOCK_ADJUSTMENT_SAVED && row.result === 'SAVED');
}

export function stockAdjustmentReduction(sourceId, activity) {
  return readStockAdjustments(activity)
    .filter(row => row.imageAltText === sourceId && row.details?.kind === 'REDUCE')
    .reduce((sum, row) => {
      const { before, counted, quantity } = row.details;
      if (!Number.isSafeInteger(counted) || counted < 0 || !Number.isSafeInteger(before) ||
          !Number.isSafeInteger(quantity) || quantity < 1 || before - counted !== quantity) {
        throw Error('Stock adjustment quantity requires review.');
      }
      return sum + quantity;
    }, 0);
}

export function stockAdjustmentAdditions(company, activity) {
  return readStockAdjustments(activity).filter(row => row.details?.kind === 'ADD').map(row => {
    const { product, company: eventCompany, quantity, unitCostScaled } = row.details;
    if (eventCompany !== company || row.title !== row.imageAltText || !/^[a-f0-9]{32}$/.test(row.title) ||
        !product || !/^\d{6,24}$/.test(product.barcode) || !product.packing || !product.name ||
        !Number.isSafeInteger(product.ea) || product.ea < 1 || !Number.isSafeInteger(quantity) || quantity < 1 ||
        (unitCostScaled !== null && (!Number.isSafeInteger(unitCostScaled) || unitCostScaled < 0))) {
      throw Error('Stock adjustment source requires review.');
    }
    return { ...product, id: row.title, added: quantity, unitCostScaled, stockAdjustment: true };
  });
}
