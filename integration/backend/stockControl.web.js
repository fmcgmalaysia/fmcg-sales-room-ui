import { webMethod, Permissions } from 'wix-web-module';
import { getManagedDepartmentContext } from 'backend/staffManagementAccess.js';
import { readFulfilmentContext } from 'backend/customerFulfilmentService.js';
import { projectWarehouseStockPage, validateStockListInput } from 'backend/stockControlService.js';
import { readWarehouseProductIndex } from 'backend/warehouseStockProductIndex.js';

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
