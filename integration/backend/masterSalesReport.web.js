import { Permissions, webMethod } from 'wix-web-module';
import wixData from 'wix-data';
import { readManagedStaffIdentity } from 'backend/staffManagementAccess.js';
import { createMasterSalesReportReader, resolveMasterReportScope } from 'backend/masterSalesReportAccess.js';
import { readMasterReportActivity } from 'backend/masterSalesReportLedger.js';

const read = createMasterSalesReportReader({
  readIdentity: readManagedStaffIdentity,
  readLedger: company => readMasterReportActivity(wixData, company),
  // No verified transaction-to-seller records exist in the legacy system.
  readTransactionOwners: () => new Map()
});

export const readMasterSalesReport = webMethod(Permissions.SiteMember, read);

export const listMasterSalesReportCompanies = webMethod(Permissions.SiteMember, async () => {
  const access = await resolveMasterReportScope(readManagedStaffIdentity);
  return { companies: access?.companies ?? [] };
});
