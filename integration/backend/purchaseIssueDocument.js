import { PDFDocument, PageSizes, StandardFonts, rgb } from 'pdf-lib';
import { Buffer } from 'buffer';
import { PO_LOGOS } from 'backend/purchaseIssueLogos.js';

const companies = {
  NCT: { name: 'North Cape Trading Sdn. Bhd.', ink: '#19264c', accent: '#19264c' },
  GHR: { name: 'Global HR Holdings Sdn. Bhd.', ink: '#252321', accent: '#967139' }
};
const purchaserAddress = '2, Jalan Cenderai 27,\nTaman Perindustrian Kota Puteri,\n81750 Masai, Johor.';
const text = value => String(value ?? '').trim();
const money = value => (value / 100).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const invoiceDate = value => new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: 'short', year: 'numeric'
}).format(new Date(value));

export function purchaseIssueSupplier(supplier) {
  if (!supplier) throw Error('Issue P.O.: Supplier details are unavailable.');
  return {
    name: text(supplier.companyName),
    office: text(supplier.address),
    warehouse: text(supplier.warehouseSameAsOffice === true ? supplier.address : supplier.warehouseAddress)
  };
}

function commercialRows(row) {
  const { costing, totalCtn } = row.procurement ?? {};
  const paid = costing?.paidCtn ?? totalCtn;
  const free = costing?.freeCtn ?? 0;
  const prices = costing?.prices ?? row;
  const title = text(row.name), barcode = text(row.barcode), packing = text(row.packing);
  const unavailable = () => Error('Issue P.O.: Confirm the paid carton price and quantity for ' + (barcode || title || 'this item') + '.');
  if (!title || !barcode || !Number.isSafeInteger(paid) || paid < 0 || !Number.isSafeInteger(free) || free < 0 || paid + free !== totalCtn) throw unavailable();
  if (paid === 0) {
    if (costing?.mode !== 'FOC' || free < 1 || costing.amountCents !== 0 || costing.averageCostCtn !== 0) throw unavailable();
    return [{ title, barcode, packing, quantity: free, unitPrice: '0.00', listUnitPrice: '0.00', discount: '', amount: 0, free: true }];
  }
  const { lpCtn, disc1, disc2, disc3 } = prices;
  const havePrices = [lpCtn, disc1, disc2, disc3].every(Number.isFinite);
  const unit = havePrices ? lpCtn * (1 - disc1) * (1 - disc2) - disc3 : null;
  const amount = costing?.amountCents ?? (unit == null ? null : Math.round(unit * paid * 100));
  if (!Number.isSafeInteger(amount) || amount < 0 || unit != null && unit < 0) throw unavailable();
  const exact = unit != null && Math.round(unit * paid * 100) === amount ? unit : null;
  const rate = exact ?? (costing?.moneySource === 'TOTAL' && amount % paid === 0 ? amount / paid / 100 : null);
  if (rate == null) throw unavailable();
  let unitPrice = '';
  for (let decimals = 2; decimals <= 8; decimals++) {
    unitPrice = rate.toFixed(decimals);
    if (Math.round(Number(unitPrice) * paid * 100) === amount) break;
    if (decimals === 8) throw unavailable();
  }
  const percent = value => Number((value * 100).toFixed(10)) + '%';
  const discount = exact == null ? '' : [disc1 && percent(disc1), disc2 && percent(disc2), disc3 && disc3.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 8 })].filter(Boolean).join(' + ');
  const listUnitPrice = discount ? lpCtn.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 8 }) : unitPrice;
  const line = { title, barcode, packing, quantity: paid, unitPrice, listUnitPrice, discount, amount, free: false };
  return free ? [line, { ...line, quantity: free, unitPrice: '0.00', listUnitPrice: '0.00', discount: '', amount: 0, free: true }] : [line];
}

export function buildPurchaseIssue({ company, order, workspace, supplier, staff }) {
  const companyInfo = companies[company];
  if (!companyInfo || order.company !== company || workspace.company !== company || !text(order.number).startsWith(company + '-PO-')) throw Error('Issue P.O.: Company or order number does not match.');
  const included = new Set(order.taskIds);
  const rows = workspace.tasks.filter(row => included.has(row.id));
  if (rows.length !== included.size || rows.length === 0 || rows.some(row => row.po !== order.number || row.supplierId !== order.supplierId)) throw Error('Issue P.O.: The purchase lines changed. Reopen Review P.O.');
  const methods = new Set(rows.map(row => row.procurement?.transportMode).filter(Boolean));
  if (methods.has('SELF_COLLECT') && methods.size > 1) throw Error('Issue P.O.: Confirm a single delivery method for this purchase order.');
  const collectionAddressPending = order.selfCollect && !supplier.warehouse;
  if (!supplier.name) throw Error('Issue P.O.: Set the supplier company name before issuing.');
  if (!order.createdAt || !Number.isFinite(Date.parse(order.createdAt))) throw Error('Issue P.O.: The purchase order date is unavailable.');
  const groups = rows.map(commercialRows);
  if (groups.every(group => group.every(line => line.free))) throw Error('Issue P.O.: Include a paid product from the same supplier with FOC-only lines.');
  const total = groups.flat().reduce((sum, row) => sum + row.amount, 0);
  if (Math.round(order.amount * 100) !== total || !Number.isFinite(order.amount)) throw Error('Issue P.O.: The line amounts do not match the saved order total.');
  return {
    company, issuer: companyInfo.name, logo: PO_LOGOS[company], number: order.number, date: invoiceDate(order.createdAt),
    supplier: supplier.name, supplierAddress: supplier.office,
    transport: order.selfCollect ? 'Self Collection' : 'Deliver to',
    companyAddress: purchaserAddress,
    shippingAddress: order.selfCollect ? supplier.warehouse : purchaserAddress,
    ...(collectionAddressPending ? { collectionAddressPending: true } : {}),
    email: 'support@fmcgmalaysia.com', preparedBy: text(order.createdBy) || text(staff.staffName), total, groups
  };
}

const color = hex => {
  const [red, green, blue] = hex.match(/[a-f\d]{2}/gi).map(part => parseInt(part, 16) / 255);
  return rgb(red, green, blue);
};
const [width, height] = PageSizes.A4;
const margin = 32;
const tableBottom = 68, lastTableBottom = 133;
const paper = { plain: color('#ffffff'), line: color('#d7dce2'), cream: color('#f7f1df'), brown: color('#5b482b'), muted: color('#44536a') };
const columns = [37, 61, 286, 381, 452, 465, 558];
const headings = [['No.'], ['Descriptions'], ['Barcode'], ['Qty','Ctn'], ['Price','MYR/CTN'], ['Discount'], ['Total','MYR']];

export async function renderPurchaseIssue(model) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle(model.number);
  pdf.setAuthor(model.issuer);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logo = await pdf.embedPng(Buffer.from(model.logo, 'base64'));
  const theme = companies[model.company], nct = model.company === 'NCT';
  const ink = color(theme.ink), accent = color(theme.accent);
  let page, y = 0, pageNo = 0;
  /** @param {{bold?: boolean, align?: 'left'|'center'|'right', color?: ReturnType<typeof rgb>}} [options] */
  function drawText(value, x, top, size, options = {}) {
    const font = options.bold ? bold : regular;
    const run = String(value);
    let w;
    try { w = font.widthOfTextAtSize(run, size); }
    catch (_) { throw Error('Issue P.O.: A product name or address contains characters unsupported by the PDF font.'); }
    page.drawText(run, { x: options.align === 'right' ? x - w : options.align === 'center' ? x - w / 2 : x,
      y: height - top - size, font, size, color: options.color || ink });
  }
  function wrap(value, maxWidth, size, font = regular) {
    try {
      const runs = [];
      for (const paragraph of String(value).split(/\n/)) {
        let line = '';
        for (const word of paragraph.trim().split(/\s+/).filter(Boolean)) {
          if (line && font.widthOfTextAtSize(line + ' ' + word, size) <= maxWidth) { line += ' ' + word; continue; }
          if (line) runs.push(line);
          line = '';
          for (const char of word) {
            if (line && font.widthOfTextAtSize(line + char, size) > maxWidth) { runs.push(line); line = ''; }
            line += char;
          }
        }
        runs.push(line);
      }
      return runs;
    } catch (_) { throw Error('Issue P.O.: A product name or address contains characters unsupported by the PDF font.'); }
  }
  function line(top, inkColor = paper.line, weight = 0.55) {
    page.drawLine({ start: { x: margin, y: height - top }, end: { x: width - margin, y: height - top }, thickness: weight, color: inkColor });
  }
  function rect(top, rowHeight, fill) {
    page.drawRectangle({ x: margin, y: height - top - rowHeight, width: width - margin * 2, height: rowHeight, color: fill });
  }
  function address(label, value, x, top, maxWidth, name = '') {
    drawText(label, x, top, 9, { bold: true, color: accent });
    let next = top + 12;
    if (name) {
      for (const part of wrap(name, maxWidth, 9, bold)) {
        drawText(part, x, next, 9, { bold: true });
        next += 11;
      }
    }
    if (value) {
      for (const part of wrap(value, maxWidth, 9)) {
        drawText(part, x, next, 9);
        next += 11;
      }
    }
    return next;
  }
  function letterRecipient(label, value, top, name = '') {
    const x = margin + 93, available = width - margin - x;
    drawText(label, margin, top, 9, { bold: true, color: paper.muted });
    let next = top;
    if (name) {
      for (const part of wrap(name, available, 9, bold)) {
        drawText(part, x, next, 9, { bold: true });
        next += 11;
      }
    }
    for (const part of wrap(value.replace(/,?\s*\n\s*/g, ', '), available, 9)) {
      if (!part) continue;
      drawText(part, x, next, 9);
      next += 11;
    }
    return Math.max(next, top + 11);
  }
  function ghrOrderDetails() {
    const mark = logo.scaleToFit(64, 30);
    page.drawImage(logo, { ...mark, x: (width - mark.width) / 2, y: height - 23 - mark.height });
    drawText(model.issuer, width / 2, 55, 10, { bold: true, align: 'center' });
    line(71, accent, 1.1);
    line(74, accent, 0.55);
    drawText('Purchase Order', margin, 81, 20, { bold: true });
    drawText('PO No.: ' + model.number, width - margin, 81, 10, { bold: true, align: 'right' });
    drawText(model.date, width - margin, 96, 9, { align: 'right' });
    const belowSupplier = letterRecipient('Supplier', model.supplierAddress, 116, model.supplier);
    const selfCollect = model.transport === 'Self Collection';
    if (selfCollect) drawText('Self Collect', margin, belowSupplier + 5, 9, { bold: true, color: paper.muted });
    const topCompany = belowSupplier + (selfCollect ? 18 : 5);
    return letterRecipient(selfCollect ? 'Purchaser Address' : 'Shipping Address', model.companyAddress, topCompany) + 9;
  }
  function startPage() {
    page = pdf.addPage(PageSizes.A4);
    pageNo++;
    const right = width - margin;
    if (pageNo === 1) {
      if (nct) {
        const mark = logo.scaleToFit(116, 33);
        page.drawImage(logo, { ...mark, x: margin, y: height - 27 - mark.height });
        drawText(model.issuer, margin, 63, 10, { bold: true });
        drawText('PURCHASE ORDER', right, 28, 19, { bold: true, align: 'right' });
        drawText('PO No.: ' + model.number, right, 51, 10, { bold: true, align: 'right' });
        drawText(model.date, right, 65, 9, { align: 'right' });
        line(77, accent, 1.1);
        const top = 87;
        const supplierEnd = address('Supplier', model.supplierAddress, margin, top, 246, model.supplier);
        const selfCollect = model.transport === 'Self Collection';
        if (selfCollect) drawText('Self Collect', 306, top, 9, { bold: true, color: accent });
        const companyEnd = address(selfCollect ? 'Purchaser Address' : 'Shipping Address', model.companyAddress, 306, top + (selfCollect ? 13 : 0), 245);
        y = Math.max(supplierEnd, companyEnd) + 8;
      } else y = ghrOrderDetails();
      if (y > 390) throw Error('Issue P.O.: The supplier or purchaser address is too long for the document.');
    } else {
      if (nct) {
        drawText(model.issuer, margin, 36, 11, { bold: true });
        drawText('PO No.: ' + model.number, right, 36, 11, { bold: true, align: 'right' });
        drawText(model.supplier, margin, 52, 9);
        line(68, accent, 1.1);
      } else {
        drawText('PO No.: ' + model.number, margin, 36, 11, { bold: true });
        drawText(model.issuer, right, 36, 11, { bold: true, align: 'right' });
        drawText(model.supplier, margin, 52, 9);
        line(65, accent, 1.1);
        line(68, accent, 0.55);
      }
      y = 81;
    }
    if (nct) {
      rect(y, 26, color('#eef2f7'));
      line(y + 26, accent, 0.9);
    } else { line(y, accent, 1.05); line(y + 26, paper.line, 0.75); }
    headings.forEach((parts, i) => parts.forEach((label, j) =>
      drawText(label, columns[i], y + (parts.length === 1 ? 8 : 2) + j * 11, j ? 7.5 : 9,
        { bold: !j, color: ink, align: i < 3 || i === 5 ? 'left' : i === 3 ? 'center' : 'right' })));
    y += 26;
  }
  const groups = model.groups.map(group => group.map(row => {
    const title = wrap((row.free ? 'FOC ' : '') + row.title, 215, 9);
    const packing = row.packing ? wrap(row.packing, 215, 8) : [];
    const discount = row.discount ? wrap(row.discount, 59, 8) : [];
    return { ...row, titleLines: title, packingLines: packing, discountLines: discount,
      height: 10 + Math.max(title.length * 11 + packing.length * 10, discount.length * 10) };
  }));
  let index = 0;
  const footer = () => drawText('Page ' + pageNo, width - margin, height - 38, 8, { color: paper.muted, align: 'right' });
  startPage();
  for (const [groupIndex, group] of groups.entries()) {
    const required = group.reduce((sum, row) => sum + row.height, 0);
    const limit = height - (groupIndex === groups.length - 1 ? lastTableBottom : tableBottom);
    if (y + required > limit) { footer(); startPage(); }
    if (y + required > limit) throw Error('Issue P.O.: A product group is too tall for one page.');
    for (const entry of group) {
      if (entry.free) rect(y, entry.height, paper.cream);
      drawText(++index, columns[0], y + 6, 9);
      entry.titleLines.forEach((value, rowIndex) => {
        const x = columns[1], top = y + 6 + rowIndex * 11;
        if (entry.free && rowIndex === 0 && value.startsWith('FOC ')) {
          drawText('FOC', x, top, 9, { bold: true, color: paper.brown });
          drawText(value.slice(4), x + bold.widthOfTextAtSize('FOC ', 9) + 1.25, top, 9);
        } else drawText(value, x, top, 9);
      });
      entry.packingLines.forEach((value, rowIndex) => drawText(value, columns[1], y + 6 + entry.titleLines.length * 11 + rowIndex * 10, 8, { color: paper.muted }));
      drawText(entry.barcode, columns[2], y + 6, 8.5);
      drawText(entry.quantity, columns[3], y + 6, 9, { align: 'center' });
      drawText(entry.listUnitPrice, columns[4], y + 6, 9, { align: 'right' });
      entry.discountLines.forEach((value, index) => drawText(value, columns[5], y + 6 + index * 10, 8));
      drawText(money(entry.amount), columns[6], y + 6, 9, { bold: true, align: 'right' });
      y += entry.height;
      line(y);
    }
  }
  drawText('Prepared by: ' + model.preparedBy, margin, y + 22, 9);
  drawText('Purchasing contact: ' + model.email, margin, y + 35, 8, { color: paper.muted });
  drawText('Quote this P.O. number on the delivery order and invoice.', margin, y + 47, 8, { color: paper.muted });
  const totalRight = width - margin;
  if (!nct) pdf.getPage(pageNo - 1).drawLine({ start: { x: totalRight - 152, y: height - y - 11 }, end: { x: totalRight, y: height - y - 11 },
    thickness: 0.85, color: accent });
  drawText('ORDER TOTAL', totalRight, y + 17, 9, { bold: true, align: 'right', color: accent });
  drawText('MYR ' + money(model.total), totalRight, y + 31, 19, { bold: true, align: 'right' });
  footer();
  return Buffer.from(await pdf.save());
}
