import { normalizeStaffAccess } from 'backend/staffManagementPolicy.js';
import { projectMasterSalesReport } from 'backend/masterSalesReportProjection.js';

// Bind these dependencies on MASTER only. Ownership must come from saved
// transaction evidence, independently of customer service assignments.
export async function resolveMasterReportScope(readIdentity) {
  try {
    const { record } = await readIdentity();
    if (!record?.title || String(record.staffStatus).toUpperCase() !== 'ACTIVE') return null;
    if (String(record.role).toUpperCase() === 'SUPER ADMIN') {
      return { scope: { type: 'company' }, companies: ['NCT', 'GHR'] };
    }
    const access = normalizeStaffAccess(record.staffAccess ?? {});
    if (access.performanceAccess !== 'VIEW' || !access.companyIds.length) return null;
    return { scope: { type: 'personal', staffId: record.title }, companies: access.companyIds };
  } catch {
    return null;
  }
}

export function createMasterSalesReportReader({ readIdentity, readLedger, readTransactionOwners }) {
  return async function readReport(input) {
    const company = input?.company;
    const year = input?.year;
    if (!['NCT', 'GHR'].includes(company) || !Number.isInteger(year) || year < 2000 || year > 9999 ||
        Object.keys(input).some(key => key !== 'company' && key !== 'year')) return { accessDenied: true };
    const access = await resolveMasterReportScope(readIdentity);
    if (!access?.companies.includes(company)) return { accessDenied: true };
    const { scope } = access;
    const activity = await readLedger(company);
    const transactionOwners = await readTransactionOwners(company, activity);
    return {
      scope: scope.type,
      report: projectMasterSalesReport({ company, year, activity, transactionOwners, scope })
    };
  };
}
