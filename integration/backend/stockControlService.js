import { operationId } from 'backend/purchaseOperationJournal.js';
import { requireWarehouseStaff } from 'backend/warehouseReceiving.js';
import { projectStockCard } from 'backend/stockCardProjection.js';

const filters = ['ON_HAND', 'AVAILABLE', 'ISOLATED', 'REVIEW', 'ALL'];
function criteria(input = {}) {
  const search = input.search ?? '', filter = input.filter ?? 'ON_HAND', pageSize = input.pageSize ?? 50;
  if (typeof search !== 'string' || search.length > 100 || !filters.includes(filter)
    || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) throw Error('Stock filters require review.');
  const cursor = input.cursor;
  if (cursor != null && (!cursor || !/^[a-f0-9]{32}$/.test(cursor.version || '') || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0)) throw Error('Stock page requires review.');
  return { search: search.trim().toLowerCase(), filter, pageSize, cursor };
}
const present = row => row.onHand === null || row.onHand > 0 || row.usableOnHand > 0 || row.awaitingDisposal > 0 || row.reviewRequired;
export function validateStockListInput(input) { criteria(input); }

// Pure current-stock response. Only quantity and source identity fields leave the server.
// Existing full-history replay is retained for correctness until a verified checkpoint
// replaces it; pagination bounds product count, not historical query cost or
// the number of sources within a single product.
export function projectStockControlPage(context, input = {}, readAt = new Date().toISOString(), extensions = null, warehouse = null) {
  const query = criteria(input), projected = warehouse?.projected || projectStockCard(context);
  const customers = new Map((context.customers || []).map(row => [row.id, row.name]));
  const tasksById = new Map(context.tasks.map(task => [task.id, task]));
  let items = projected.items.map(row => ({
    key: row.key, company: row.company, barcode: row.barcode, name: row.name, packing: row.packing, ea: row.ea,
    onHand: row.onHand, reservedUsable: row.reservedUsable, available: row.available, isolated: row.isolated,
    awaitingDisposal: row.awaitingDisposal, physicalCustody: row.physicalCustody,
    usableOnHand: row.usableOnHand, shortage: row.shortage, incoming: row.incoming, reviewRequired: row.reviewRequired,
    sources: row.sources.filter(source => source.onHand === null || source.onHand > 0 || source.shortage > 0 || source.awaitingDisposal > 0
      || source.issues.length > 0 || source.reservations.some(entry => entry.remaining > 0)).map(source => ({
      sourceTaskId: source.sourceTaskId, po: source.po, ...(source.sourceType ? { sourceType: source.sourceType } : {}),
      onHand: source.onHand, usableOnHand: source.usableOnHand,
      reservedUsable: source.reservedUsable, available: source.available, isolated: source.isolated,
      awaitingDisposal: source.awaitingDisposal, physicalCustody: source.physicalCustody,
      shortage: source.shortage, ownershipBasis: source.ownershipBasis, issues: [...source.issues],
      reservations: source.reservations.filter(entry => entry.remaining > 0).map(entry => ({
        taskId: entry.taskId, customerName: customers.get(tasksById.get(entry.taskId)?.customerId) || '',
        outstandingQuantity: entry.remaining
      }))
    }))
  }));
  const quantityVersion = operationId('STOCK_CONTROL', context.company, items);
  if (extensions) items = items.map(extensions.item);
  const version = warehouse ? operationId('WAREHOUSE_STOCK_LAYOUT', quantityVersion, warehouse.category, [...warehouse.products].sort()) : extensions ? operationId('STOCK_VALUATION', quantityVersion, items, ...(extensions.sortVersion ? [extensions.sortVersion] : [])) : quantityVersion;
  if (query.cursor && query.cursor.version !== version) throw Error('Stock changed while paging. Refresh the stock list.');
  const all = items.filter(row => !query.search || [row.barcode, row.name, row.packing].join(' ').toLowerCase().includes(query.search));
  let visible = all.filter(row => query.filter === 'ALL' || query.filter === 'ON_HAND' && present(row)
    || query.filter === 'AVAILABLE' && row.available !== null && row.available > 0
    || query.filter === 'ISOLATED' && (row.isolated === null || row.isolated > 0)
    || query.filter === 'REVIEW' && row.reviewRequired);
  const extra = extensions?.select?.(items, visible);
  if (extra) visible = extra.rows;
  if (extensions?.compare) visible.sort(extensions.compare);
  if (warehouse) {
    const { products, category } = warehouse;
    if (category) visible = visible.filter(row => products.get(row.barcode)?.category === category);
    visible.sort((left, right) => {
      const a = products.get(left.barcode)?.sortId, b = products.get(right.barcode)?.sortId;
      if (a && b) return stockSortOrder.compare(a, b);
      return Number(Boolean(b)) - Number(Boolean(a));
    });
  }
  const offset = query.cursor?.offset || 0;
  if (offset > visible.length) throw Error('Stock page changed. Refresh the stock list.');
  const projectedByKey = extensions ? null : new Map(projected.items.map(row => [row.key, row]));
  const page = visible.slice(offset, offset + query.pageSize).map(row => {
    if (extensions) return row;
    const sources = projectedByKey.get(row.key).sources;
    const productImageUrl = sources.flatMap(source => [tasksById.get(source.sourceTaskId), tasksById.get(source.customerDemandTaskId)])
      .filter(task => task?.barcode === row.barcode && task.packing === row.packing && task.ea === row.ea)
      .map(task => task.productImageUrl).find(url => typeof url === 'string' && /^https:\/\/[^\s<>"']+$/i.test(url));
    return { ...row, ...(productImageUrl ? { productImageUrl } : {}), ...warehouse?.products.get(row.barcode) };
  });
  const summary = { products: visible.length };
  for (const field of ['onHand', 'reservedUsable', 'available', 'isolated']) {
    summary[field] = { quantity: visible.reduce((total, row) => total + (row[field] ?? 0), 0),
      unknownProducts: visible.filter(row => row[field] === null).length };
  }
  return { company: context.company, version, quantityVersion, readAt, items: page, offset, total: visible.length,
    summary: { ...summary, ...(extensions ? extensions.summary(visible) : {}) },
    nextCursor: offset + page.length < visible.length ? { version, offset: offset + page.length } : null,
    counts: { onHandProducts: all.filter(present).length, availableProducts: all.filter(row => row.available > 0).length,
      isolatedProducts: all.filter(row => row.isolated === null || row.isolated > 0).length,
      reviewProducts: all.filter(row => row.reviewRequired).length },
    ...extra?.details,
    ...(warehouse ? { warehouseStockGrouping: true, warehouseSortUpdatedAt: warehouse.refreshedAt } : {}),
    completeness: 'RECORDED_SOURCES_ONLY', permissions: { read: true, adjust: false, count: false } };
}

export function createStockControlReader({ readMember, readStaffRecords, readContext, now = () => new Date() }) {
  return async (company, input = {}) => {
    if (!['NCT', 'GHR'].includes(company)) throw Error('Select NCT or GHR.');
    criteria(input);
    const member = await readMember();
    if (!member?._id || member.status !== 'APPROVED') throw Error('Please sign in with your approved Master staff account.');
    const staff = requireWarehouseStaff(member, await readStaffRecords());
    const context = await readContext(company, staff);
    if (context.company !== company) throw Error('Stock company mismatch.');
    const result = projectStockControlPage(context, input, now().toISOString());
    return { ...result, staff: { staffName: staff.staffName } };
  };
}

const stockSortOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export async function projectWarehouseStockPage(context, input, readProducts, readAt) {
  if (input?.warehouseStockCategory === undefined) return projectStockControlPage(context, input, readAt);
  const category = input.warehouseStockCategory;
  if (!['', 'FOOD', 'NON_FOOD'].includes(category)) throw Error('Choose Food or Non-food.');
  const projected = projectStockCard(context);
  const barcodes = [...new Set(projected.items.filter(present).map(row => row.barcode))];
  try {
    const { products, refreshedAt } = await readProducts(barcodes);
    return projectStockControlPage(context, input, readAt, null, { projected, products, category, refreshedAt });
  } catch (error) {
    if (input.cursor) throw error;
    if (category) throw Error('Product categories could not be loaded. The current stock list is retained.');
    return projectStockControlPage(context, input, readAt);
  }
}
