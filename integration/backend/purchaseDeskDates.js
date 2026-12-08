import { readSupportDesks, currentSupportDeskState, readSupportDeskLocks } from 'backend/supportDesk.js';
import { deskTaskPortions } from 'backend/shortloadResolutionModel.js';
import { readPhysicalOutflows } from 'backend/physicalOutflow.js';

// Expose only the current Desk number and Support ETD, never its commercial details.
export function purchaseDeskDates(workspace, activity) {
  const result = new Map();
  const context = { company: workspace.company, tasks: workspace.tasks, activity };
  const stored = readSupportDesks(activity, context.company);
  if (!stored.length) return result;
  const locks = readSupportDeskLocks(context);
  const states = new Map(stored.map(row => [row.customerId,currentSupportDeskState(context,row,locks)]));
  const flows = readPhysicalOutflows(activity);
  for (const task of workspace.tasks) {
    const state = states.get(task.customerId);
    if (!state || task.archived || task.procurementSource || task.specialPurchase) continue;
    try {
      const parts = deskTaskPortions(activity,state,task,flows);
      const desks = parts.map(part => ({
        desk: part.desk,
        date: state.shipments.find(shipment => shipment.desk === part.desk)?.date || null
      }));
      result.set(task.id,desks.some(part => part.desk) ? desks : []);
    } catch (error) {
      // Unreconciled membership must not hide the rest of the purchasing queue.
      console.warn('Purchase Desk ETD needs review',task.id,error.message);
      result.set(task.id,null);
    }
  }
  return result;
}
