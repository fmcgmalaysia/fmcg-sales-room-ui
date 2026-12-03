import { normalizeStaffAccess } from 'backend/staffManagementPolicy.js';
import { projectMasterSalesReport } from 'backend/masterSalesReportProjection.js';

// Bind these dependencies on MASTER only. Ownership must come from saved
// transaction evidence, independently of customer service assignments.
export function createMasterSalesReportReader({ readIdentity, readLedger, readTransactionOwners }) {
  return async function readReport(input) {
    const company = input?.company;
    const year = input?.year;
    if (!['NCT', 'GHR'].includes(company) || !Number.isInteger(year) || year < 2000 || year > 9999 ||
        Object.keys(input).some(key => key !== 'company' && key !== 'year')) return { accessDenied: true };
    let scope;
    try {
      const { record } = await readIdentity();
      if (!record?.title || String(record.staffStatus).toUpperCase() !== 'ACTIVE') return { accessDenied: true };
      if (String(record.role).toUpperCase() === 'SUPER ADMIN') {
        scope = { type: 'company' };
      } else {
        const access = normalizeStaffAccess(record.staffAccess ?? {});
        if (access.performanceAccess !== 'VIEW' || !access.companyIds.includes(company)) return { accessDenied: true };
        scope = { type: 'personal', staffId: record.title };
      }
    } catch {
      return { accessDenied: true };
    }
    const activity = await readLedger(company);
    const transactionOwners = await readTransactionOwners(company, activity);
    return {
      scope: scope.type,
      report: projectMasterSalesReport({ company, year, activity, transactionOwners, scope })
    };
  };
}
