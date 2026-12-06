import wixData from 'wix-data';
import { capturePointbaseCosts } from 'backend/pointbaseCostClient.js';
import { readFulfilmentContext } from 'backend/customerFulfilmentService.js';
import { projectStockCard } from 'backend/stockCardProjection.js';

const collection = 'WarehouseProductIndex';
const identifier = 'pointbase-stock-products';
const dataOptions = { suppressAuth: true };
const categories = { FOOD: 'FOOD', NONFOOD: 'NON_FOOD', OTHERS: 'NON_FOOD' };
const sourceFailure = /^(POINTBASE_READ_FAILED|POINTBASE_ROW_READ_FAILED)$/;

function productsInUse(context) {
  const stock = projectStockCard(context).items.filter(row => row.onHand === null || row.onHand > 0
    || row.usableOnHand > 0 || row.awaitingDisposal > 0 || row.reviewRequired);
  const openOrderLines = context.tasks.filter(task =>
    task.customerId && !task.archived && !task.procurementSource && !task.specialPurchase);
  return [...stock, ...openOrderLines].map(row => row.barcode)
    .filter(barcode => typeof barcode === 'string' && barcode.trim()).map(barcode => barcode.trim());
}

function parsePointbaseProduct(barcode, result) {
  const sheet = result?.source?.sheetName;
  if (result?.unitBarcode !== barcode || typeof sheet !== 'string') return null;
  const category = categories[sheet.toUpperCase().replace(/[\s_-]/g, '')];
  if (!category) return null;
  const sortId = typeof result.sortNo === 'string' && result.sortNo.length <= 64 ? result.sortNo.trim() : '';
  return { category, sortId };
}

async function readPointbaseProducts(barcodes) {
  if (!barcodes.length) return [];
  const records = await capturePointbaseCosts(barcodes);
  if (barcodes.some(barcode => !records[barcode] || records[barcode].costIssues?.some(code => sourceFailure.test(code)))) {
    throw Error('Pointbase product metadata source could not be fully read.');
  }
  return barcodes.map(barcode => [barcode, parsePointbaseProduct(barcode, records[barcode])]);
}

export async function refreshWarehouseProductIndex() {
  // The job runs server-side. It reads both company workspaces without acting as a staff member.
  const contexts = await Promise.all(['NCT', 'GHR'].map(company => readFulfilmentContext(company, {}, { includeSuppliers: false, activityRead: undefined })));
  const barcodes = [...new Set(contexts.flatMap(productsInUse))].sort();
  const products = await readPointbaseProducts(barcodes);
  const payload = JSON.stringify(products);
  if (Buffer.byteLength(payload, 'utf8') > 360000) throw Error('Warehouse product index size requires review.');
  const refreshedAt = new Date();
  await wixData.save(collection, { _id: identifier, payload, refreshedAt }, dataOptions);
  return { products: products.length, matched: products.filter(([, metadata]) => metadata).length, refreshedAt };
}

async function readIndexRecord() {
  const { items: [saved] } = await wixData.query(collection).eq('_id', identifier).limit(1)
    .find({ ...dataOptions, consistentRead: true });
  return { index: new Map(saved ? JSON.parse(saved.payload) : []), refreshedAt: saved?.refreshedAt || null };
}

export async function readWarehouseProductIndex(barcodes, { snapshotOnly = false } = {}) {
  const { index, refreshedAt } = await readIndexRecord();
  const missing = snapshotOnly ? [] : barcodes.filter(barcode => !index.has(barcode));
  if (missing.length) {
    try {
      for (const [barcode, item] of await readPointbaseProducts(missing)) index.set(barcode, item);
    } catch (error) {
      if (!refreshedAt) throw error;
    }
  }
  const products = new Map();
  for (const barcode of barcodes) {
    const metadata = index.get(barcode);
    if (metadata) products.set(barcode, { category: metadata.category, sortId: metadata.sortId ?? '' });
  }
  return { products, refreshedAt };
}
