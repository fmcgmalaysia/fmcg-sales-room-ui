import { webMethod, Permissions } from 'wix-web-module';
import wixData from 'wix-data';
import { readManagedStaffIdentity } from 'backend/staffManagementAccess.js';
import { canEnterDepartment } from 'backend/staffManagementPolicy.js';
import { requestPurchaseDocument } from 'backend/purchaseDocumentClient.js';
import { readPrivatePurchasePdf } from 'backend/privatePurchasePdf.js';

export const getPrivatePurchasePdf = webMethod(Permissions.SiteMember, async (company, department, input) => {
  try {
    return await readPrivatePurchasePdf({
      company, department, poId: input?.poId, fileId: input?.fileId, paymentId: input?.paymentId,
      readStaff: readManagedStaffIdentity, canEnter: canEnterDepartment, requestPdf: requestPurchaseDocument,
      readOrder: async id => {
        const result = await wixData.query('PurchaseOrders').eq('_id', id).limit(2).find({ suppressAuth: true, consistentRead: true });
        return result.items.length === 1 ? result.items[0] : null;
      }
    });
  } catch (_) {
    throw Error('Unable to open this private purchase PDF. Check your department access or ask Finance to verify the file.');
  }
});
