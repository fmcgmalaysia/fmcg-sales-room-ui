import { operationId } from 'backend/purchaseOperationJournal.js';
import { CBM_ACTION, indexWarehouseCbm, validCbm, warehouseCbm, warehouseCbmRecordId } from 'backend/warehouseCbm.js';

const norm = value => String(value || '').trim().toUpperCase().replace(/\u00d7/g, 'X').replace(/\s+/g, '');
const sourceIssue = /BARCODE|READ_FAILED|ROW_READ|HEADER/;

export async function incomingCbmBaseline(company, orders, activity, collection, store, activate = false) {
  const tag = 'WAREHOUSE_INCOMING_CBM_START';
  const id = operationId(company, tag);
  let record = activity.find(event => event._id === id);
  if (!record) {
    const ids = orders.filter(order => order.workroomStatus === 'COMPLETE').map(order => order.id);
    if (!activate) return new Set(ids);
    const event = { _id: id, title: id, action: tag, result: 'SAVED', actorType: 'SYSTEM',
      activityTime: new Date(), details: { company, ids } };
    if (JSON.stringify(event).length > 350000) throw Error('Warehouse historical CBM baseline exceeds the storage limit.');
    try { record = await store.insert(collection, event); }
    catch (error) { record = await store.read(collection, id); if (!record) throw error; }
  }
  if (record.action !== tag || record.result !== 'SAVED' || record.details?.company !== company ||
      !Array.isArray(record.details.ids) || record.details.ids.some(id => typeof id !== 'string'))
    throw Error('Warehouse CBM baseline needs review.');
  return new Set(record.details.ids);
}

function sourceTask(line, tasks) {
  const source = tasks.get(line.taskId);
  if (!source || source.orderId !== line.orderId || source.sourceLineId !== line.sourceLineId ||
      source.barcode !== line.barcode || norm(source.packing) !== norm(line.packing)) return null;
  const parent = source.procurementSource ? tasks.get(source.customerDemandTaskId) : source;
  return parent && parent.orderId === source.orderId && parent.customerId === source.customerId &&
    parent.sourceLineId === source.sourceLineId && parent.barcode === source.barcode &&
    norm(parent.packing) === norm(source.packing) ? parent : null;
}

export function incomingCbmView(company, orders, tasks, activity, historical) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  const evidence = indexWarehouseCbm(activity);
  const missing = new Map();
  const projected = orders.map(order => {
    if (historical.has(order.id)) return order;
    let waiting = false;
    let completedAt = order.workroomCompletedAt || order.completedAt;
    const physicallyDone = order.workroomStatus === 'COMPLETE';
    const lines = order.lines.map(line => {
      if (line.accepted === 0 && (line.receivingStoppedWaiting || physicallyDone)) return line;
      const task = sourceTask(line, byId);
      let cbm = null;
      let review = !task;
      if (task) {
        try { cbm = warehouseCbm(company, task, evidence); }
        catch (_) { review = true; }
      }
      if (validCbm(cbm)) {
        const confirmedAt = evidence.get(task.id)?.[0]?.activityTime;
        if (confirmedAt && (!completedAt || Date.parse(confirmedAt) > Date.parse(completedAt))) completedAt = confirmedAt;
        return { ...line, cbmPerCtn: cbm };
      }
      waiting = true;
      if (!review && !task.archived && task.barcode && task.packing) missing.set(task.id, task);
      return { ...line, cbmPending: true };
    });
    return { ...order, lines, ...(physicallyDone && waiting ? { cbmHold: true, workroomStatus: 'CBM_PENDING' }
      : physicallyDone && completedAt ? { workroomCompletedAt: completedAt } : {}) };
  });
  return { orders: projected, missing };
}

function verifiedVolume(task, row) {
  return row?.unitBarcode === task.barcode && Boolean(norm(task.packing)) && norm(row.packingSize) === norm(task.packing) &&
    validCbm(row.cbmPerCtn) && Boolean(row.source?.sheetName) && Number.isFinite(Date.parse(row.capturedAt)) &&
    Array.isArray(row.costIssues) && !row.costIssues.some(issue => sourceIssue.test(issue));
}

export async function recordIncomingCbm(company, tasks, records, collection, store, readCurrent) {
  const candidates = [...tasks.values()].filter(task => verifiedVolume(task, records[task.barcode]));
  if (!candidates.length) return 0;
  const current = await readCurrent();
  let confirmed = 0;
  for (const first of candidates) {
    const task = current.get(first.id);
    if (!task || task.orderId !== first.orderId || task.sourceLineId !== first.sourceLineId ||
        task.customerId !== first.customerId || task.barcode !== first.barcode || norm(task.packing) !== norm(first.packing)) continue;
    const row = records[task.barcode];
    const id = warehouseCbmRecordId(company, task.id);
    const event = { _id: id, title: id, description: task.orderId, imageAltText: task.id,
      action: CBM_ACTION, result: 'SAVED', actorType: 'SYSTEM', activityTime: new Date(),
      message: 'Missing carton CBM confirmed from Pointbase for receiving',
      details: { company, sourceLineId: task.sourceLineId, barcode: task.barcode, cbmPerCtn: row.cbmPerCtn,
        capturedAt: row.capturedAt, source: row.source } };
    try { await store.insert(collection, event); confirmed++; }
    catch (error) {
      const existing = await store.read(collection, id);
      if (!existing || !validCbm(warehouseCbm(company, task, [existing]))) throw error;
    }
  }
  return confirmed;
}
