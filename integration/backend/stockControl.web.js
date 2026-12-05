import { webMethod, Permissions } from 'wix-web-module';
import { getManagedDepartmentContext } from 'backend/staffManagementAccess.js';
import { createOpeningStockLotOperations } from 'backend/openingStockLotOperations.js';
import { PURCHASE_COLLECTIONS } from 'backend/purchaseProjection.js';
import { fulfilmentStore, readFulfilmentContext } from 'backend/customerFulfilmentService.js';
import { projectWarehouseStockPage, validateStockListInput } from 'backend/stockControlService.js';
import { readWarehouseProductIndex } from 'backend/warehouseStockProductIndex.js';

const openingLots = createOpeningStockLotOperations({
  store: fulfilmentStore, names: PURCHASE_COLLECTIONS, readContext: readFulfilmentContext
});

async function warehouseOpeningLotsStaff(company) {
  return { ...await getManagedDepartmentContext('WAREHOUSE', company, 'EDIT'), canRecordOpeningLots: true };
}

export const previewWarehouseOpeningLots = webMethod(Permissions.SiteMember, async (company, barcode) => {
  const staff = await warehouseOpeningLotsStaff(company);
  try { return { ok: true, ...await openingLots.preview(company, staff, barcode) }; }
  catch (error) {
    if (error?.code === 'OPENING_STOCK_LOTS_INPUT') return { ok: false, rejected: true, error: error.message };
    throw error;
  }
});

export const saveWarehouseOpeningLots = webMethod(Permissions.SiteMember, async (company, requestId, input) => {
  const staff = await warehouseOpeningLotsStaff(company);
  try { return await openingLots.save({ company, staff, requestId, input }); }
  catch (error) {
    if (error?.code === 'OPENING_STOCK_LOTS_INPUT') return { ok: false, rejected: true, error: error.message };
    throw error;
  }
});

export const getWarehouseStockControl = webMethod(Permissions.SiteMember, async (company, input = {}) => {
  const staff = await getManagedDepartmentContext('WAREHOUSE', company);
  validateStockListInput(input);
  const context = await readFulfilmentContext(company, staff);
  if (context.company !== company) throw Error('Stock company mismatch.');
  return { ...await projectWarehouseStockPage(context, input, readWarehouseProductIndex, new Date().toISOString()), staff: { staffName: staff.staffName } };
});

// Dedicated Stock Control entry; Warehouse's existing embedded stock view is unchanged.
export const getStockControlWorkspace = webMethod(Permissions.SiteMember, async (company, input = {}) => {
  const staff = await getManagedDepartmentContext('STOCK CONTROL', company);
  validateStockListInput(input);
  const context = await readFulfilmentContext(company, staff);
  if (context.company !== company) throw Error('Stock company mismatch.');
  return { ...await projectWarehouseStockPage(context, input, readWarehouseProductIndex, new Date().toISOString()), staff: { staffName: staff.staffName } };
});
