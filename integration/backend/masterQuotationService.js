import { createHash } from 'crypto';
import { calculateGrossProfitMargin, calculateNetCartonCost } from 'backend/grossProfitMargin.js';
import { draftConflictMessage } from 'backend/masterQuotationCurrentDraftStore.js';

const blank = { costMyr: null, draft: null, published: null, pending: null };
const round = value => Number(value.toFixed(6));
const roundCartonCents = value => Math.round(Math.round(value * 1e6) / 1e4) / 100;
const digest = (...fields) => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const positive = value => Number.isFinite(value) && value > 0;
const buyerSelectionDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: 'numeric', day: 'numeric'
});
const requestKey = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;

function validateCommand(command) {
  if (typeof command?.selectionId !== 'string' || !/^[a-z\d_-]{1,120}$/i.test(command.selectionId) ||
      !Number.isSafeInteger(command.revision) || command.revision < 0 || command.revision > Number.MAX_SAFE_INTEGER - 2 ||
      typeof command.requestId !== 'string' || !requestKey.test(command.requestId)) throw Error('Invalid quotation command.');
}

function currentDraft(snapshot, epoch) {
  if (!epoch || (snapshot.draftSelectionEpoch ?? snapshot.published?.selectionEpoch ?? '') === epoch) return snapshot.draft;
  return null;
}

function requireSelectionEpoch(command, epoch) {
  if ((command.selectionEpoch ?? '') !== epoch) throw Error('This selection was restored. Reload the quotation and enter a new price.');
}

function expectedDraftRevision(command, draft) {
  const revision = command.draftRevision;
  if (revision === undefined) throw Error('Reload Quotations to use the current draft version.');
  if (!Number.isSafeInteger(revision) || revision < 0 || revision !== (draft?.revision ?? 0)) throw Error(draftConflictMessage);
  return revision;
}

function activeStaffDraft(draft, epoch) {
  return draft?.selectionEpoch === epoch ? draft : null;
}

function pickDraftCost(snapshot) {
  const fields = ['costMyr', 'costAt', 'costError', 'costDetails'];
  return Object.fromEntries(fields.filter(key => Object.prototype.hasOwnProperty.call(snapshot, key)).map(key => [key, snapshot[key]]));
}

function calculatePrice({ mode, value }, selection, customer, snapshot, useCartonCents = true) {
  const { ea } = selection;
  const { rateToMyr, preferredCurrency: currency } = customer;
  if (!Number.isFinite(value) || !Number.isSafeInteger(ea) || ea < 1 || !positive(rateToMyr) || !/^[A-Z]{3}$/.test(currency)) {
    throw Error('Confirm the unit price, carton packing and exchange rate.');
  }
  if (!['EA', 'GP'].includes(mode) || (mode === 'GP' && (value >= 100 || !positive(snapshot.costMyr)))) {
    throw Error('Catch Cost and enter a Target GP below 100%.');
  }
  const priceEa = round(mode === 'EA' ? value : snapshot.costMyr / (1 - value / 100) / rateToMyr / ea);
  const originalCarton = round(priceEa * ea);
  const priceCtn = useCartonCents ? roundCartonCents(priceEa * ea) : originalCarton;
  if (!positive(priceEa) || !positive(priceCtn)) throw Error('Enter a valid selling price.');
  const gp = calculateGrossProfitMargin({ sellingPricePc: priceCtn / ea, eaPerCtn: ea, netCostCtn: snapshot.costMyr, rateToMyr });
  return { mode, value, priceEa, priceCtn, currency, gp: gp === null ? null : round(gp * 100) };
}

function rowSnapshot(row, cost) {
  const valid = cost?.costStatus === 'CAPTURED' && cost.unitBarcode === row.barcode && cost.costCurrency === 'MYR' &&
    Number.isFinite(Date.parse(cost.capturedAt));
  let lpPc = cost?.lpPc;
  if (valid && lpPc == null && positive(cost.lpCtn) && Number.isSafeInteger(cost.eaPerCtn) && cost.eaPerCtn > 0) {
    lpPc = cost.lpCtn / cost.eaPerCtn;
  }
  const costMyr = valid && positive(lpPc) ? calculateNetCartonCost(cost) : null;
  if (!positive(costMyr)) return { costError: 'Point Base cost unavailable. Previous cost retained.' };
  return { costMyr, costAt: cost.capturedAt, costError: '', costDetails: {
    lpEa: lpPc, lpCtn: cost.lpCtn, disc1: cost.disc1 * 100, disc2: cost.disc2 * 100, disc3: cost.disc3,
    ...(typeof cost.priceStale === 'boolean' ? { priceStale: cost.priceStale } : {}),
    remark: typeof cost.note === 'string' ? cost.note.slice(0, 160) : ''
  } };
}

function dashboardRisk(row, quote, rate, costMyr) {
  if (!quote) return false;
  if (!positive(rate) || !positive(costMyr) || !Number.isSafeInteger(row.ea) || row.ea < 1) return null;
  const value = quote.value;
  if (!Number.isFinite(value) || (quote.mode === 'GP' && value >= 100)) return null;
  const unit = round(quote.mode === 'GP' ? costMyr / (1 - value / 100) / rate / row.ea :
    quote.mode === 'CTN' ? value / row.ea : value);
  if (!positive(unit)) return null;
  const rawCarton = unit * row.ea;
  const carton = quote.priceCtn ?? (quote.cartonCents ? roundCartonCents(rawCarton) : round(rawCarton));
  const revenue = carton * rate;
  return positive(revenue) ? Number(((revenue - costMyr) / revenue * 100).toFixed(2)) < 8 : null;
}

// Adapters run on MASTER only. deliver accepts a fixed customer-safe projection and
// must return a fresh or durable receipt for the same idempotency key.
export function createMasterQuotationService({ revisions, currentDrafts, readSelections, readSelection, readCosts, readCurrentCosts, readCostResult, deliver, readLastInvoicedPrices }) {
  async function selections(customerId, prepared) {
    const rows = prepared ?? await readSelections(customerId);
    if (!Array.isArray(rows) || rows.some(row => row.customerId !== customerId || row.removed)) throw Error('Selection scope could not be confirmed.');
    return rows;
  }

  async function selection(customerId, selectionId) {
    const row = await readSelection(customerId, selectionId);
    if (row?.id !== selectionId || row.customerId !== customerId || row.removed) throw Error('Selection is unavailable.');
    return row;
  }

  async function append(customerId, selectionId, expectedRevision, commandId, fingerprint, snapshot, expectedDraftRevision) {
    const { staffNote, ...quotation } = snapshot;
    if (staffNote?.text) await revisions.preserveLegacyNote(customerId, selectionId, staffNote);
    return revisions.append({ customerId, selectionId, expectedRevision, commandId, fingerprint, snapshot: quotation, expectedDraftRevision });
  }

  function sameFields(saved, next) {
    return saved && Object.keys(saved).length === Object.keys(next).length &&
      Object.keys(next).every(key => saved[key] === next[key]);
  }

  async function currentCosts(rows) {
    if (!readCurrentCosts || !rows.length) return null;
    try {
      return await readCurrentCosts([...new Set(rows.map(row => row.barcode))]);
    } catch (error) {
      console.error('MASTER_QUOTATION_COST_READ_FAILED', error?.code || 'UNCONFIRMED');
      return null;
    }
  }

  return {
    async dashboard(customers, rows, rates, now = Date.now(), { checkRisk = false } = {}) {
      const today = buyerSelectionDay.format(now);
      const byCustomer = new Map(customers.map(customer => [customer.customerId, []]));
      const ids = new Set();
      for (const row of rows) {
        if (!byCustomer.has(row.customerId) || ids.has(row.id)) throw Error('Dashboard quotation scope could not be confirmed.');
        ids.add(row.id);
        byCustomer.get(row.customerId).push(row);
      }
      const result = [];
      for (let offset = 0; offset < customers.length; offset += 3) {
        const group = customers.slice(offset, offset + 3);
        result.push(...await Promise.all(group.map(async customer => {
          const { customerId, name, preferredCurrency } = customer;
          const selections = byCustomer.get(customerId);
          const selectionIds = selections.map(row => row.id);
          const [versions, drafts] = await Promise.all([
            revisions.latestFor(customerId, selectionIds), currentDrafts.latestFor(customerId, selectionIds)
          ]);
          let awaiting = 0, newToday = 0, latestSelectionAt = null;
          const priced = [];
          for (const row of selections) {
            const epoch = row.selectionEpoch || '';
            const snapshot = versions.get(row.id)?.snapshot || blank;
            const staffDraft = activeStaffDraft(drafts.get(row.id), epoch);
            const published = snapshot.published;
            const visible = published?.enabled === true && (published.selectionEpoch || '') === epoch;
            if (!visible) awaiting++;
            const quote = visible ? { mode: 'EA', value: published.priceEa, priceCtn: published.priceCtn, cartonCents: true } :
              staffDraft?.draft ?? currentDraft(snapshot, epoch);
            if (quote) priced.push({ row, quote, savedCost: staffDraft?.cost?.costMyr ?? snapshot.costMyr });
            if (Number.isFinite(row.selectedAt) && row.selectedAt > 0 && row.selectedAt <= now) {
              latestSelectionAt = Math.max(latestSelectionAt ?? 0, row.selectedAt);
              if (buyerSelectionDay.format(row.selectedAt) === today) newToday++;
            }
          }
          if (!checkRisk) {
            return { customerId, name, awaiting, riskPending: priced.length, newToday, latestSelectionAt };
          }
          const rate = rates.get(preferredCurrency);
          // One cost request per customer. If the catalogue ever exceeds the
          // Pointbase limit, leave the remainder explicitly unverified.
          const checkable = priced.slice(0, 1000);
          const reference = positive(rate) ? await currentCosts(checkable.map(({ row }) => row)) : null;
          let risk = 0;
          let unverifiedRisk = priced.length - checkable.length;
          for (const { row, quote, savedCost } of checkable) {
            const cost = rowSnapshot(row, reference?.[row.barcode]).costMyr ?? savedCost;
            const highRisk = dashboardRisk(row, quote, rate, cost);
            if (highRisk === true) risk++;
            if (highRisk === null) unverifiedRisk++;
          }
          return { customerId, risk, unverifiedRisk };
        })));
      }
      return result;
    },

    async refreshScheduledCosts({ customerId, rows, costs, runDay }) {
      if (!Array.isArray(rows) || rows.some(row => row.customerId !== customerId || row.removed)) {
        throw Error('Scheduled quotation selection scope could not be confirmed.');
      }
      const result = { updated: 0, unchanged: 0, pending: 0, failed: 0 };
      for (const row of rows) rowSnapshot(row, costs.get(row.barcode)).costError ? result.failed++ : result.updated++;
      return result;
    },

    async list({ customer }, prepared, { deferCosts = false } = {}) {
      const { customerId } = customer;
      const rows = await selections(customerId, prepared);
      const [batched, lastSales, costs, notes, staffDrafts] = await Promise.all([
        revisions.latestFor ? revisions.latestFor(customerId, rows.map(row => row.id)) : null,
        readLastInvoicedPrices?.(customerId, rows).catch(error => {
          console.error('MASTER_QUOTATION_SI_READ_FAILED', error?.code || 'UNCONFIRMED');
          return new Map();
        }),
        deferCosts ? null : currentCosts(rows),
        revisions.notesFor(customerId, rows.map(row => row.id)),
        currentDrafts.latestFor(customerId, rows.map(row => row.id))
      ]);
      return Promise.all(rows.map(async row => {
        const last = batched ? batched.get(row.id) : await revisions.latest(customerId, row.id);
        const { pending, staffNote, ...snapshot } = last?.snapshot || blank;
        const currentNote = notes.get(row.id) ?? staffNote;
        const selectionEpoch = row.selectionEpoch || '';
        const storedDraft = staffDrafts.get(row.id);
        const activeDraft = activeStaffDraft(storedDraft, selectionEpoch);
        if (snapshot.published && (snapshot.published.selectionEpoch || '') !== selectionEpoch) {
          snapshot.published = { ...snapshot.published, enabled: false };
        }
        return { id: row.id, barcode: row.barcode, name: row.name, packing: row.packing, ea: row.ea, imageUrl: row.imageUrl,
          ...(row.sortId ? { sortId: row.sortId } : {}),
          ...(Number.isFinite(row.cbmPerCtn) ? { cbmPerCtn: row.cbmPerCtn } : {}),
          ...snapshot, ...activeDraft?.cost, selectionEpoch, draft: activeDraft?.draft ?? currentDraft(snapshot, selectionEpoch),
          draftRevision: storedDraft?.revision ?? 0,
          ...(activeDraft?.staffName ? { draftSavedBy: activeDraft.staffName } : {}),
          ...(activeDraft?.savedAt ? { draftSavedAt: activeDraft.savedAt } : {}),
          staffNote: currentNote?.selectionEpoch === selectionEpoch ? currentNote.text : '',
          ...(costs ? rowSnapshot(row, costs[row.barcode]) : {}),
          ...(readLastInvoicedPrices ? { lastSale: lastSales.get(row.barcode) ?? null } : {}),
          pending: Boolean(pending), revision: last?.revision ?? 0 };
      }));
    },

    async listCurrentCosts({ customer }, prepared) {
      const rows = await selections(customer.customerId, prepared);
      const costs = await currentCosts(rows);
      return costs ? rows.map(row => ({
        id: row.id, selectionEpoch: row.selectionEpoch || '', ...rowSnapshot(row, costs[row.barcode])
      })) : rows.length ? null : [];
    },

    async catchCost({ staffId, customer }, command) {
      const { customerId } = customer;
      if (!requestKey.test(command?.requestId || '')) throw Error('Invalid cost request.');
      const rows = await selections(customerId);
      if (!rows.length) return { pending: false, updated: 0, unchanged: 0, failed: 0, rows: [] };
      const result = await readCosts([...new Set(rows.map(row => row.barcode))], digest('cost-reference', staffId, customerId, command.requestId));
      if (result.pending) return { pending: true };
      const costs = result.costs || await readCurrentCosts(rows.map(row => row.barcode));
      return { pending: false, updated: result.updated, unchanged: result.unchanged, failed: result.failed,
        capturedAt: result.capturedAt, rows: rows.map(row => ({ id: row.id, ...rowSnapshot(row, costs[row.barcode]) })) };
    },

    async costResult({ staffId, customer }, command) {
      if (!requestKey.test(command?.requestId || '')) throw Error('Invalid cost request.');
      const result = await readCostResult(digest('cost-reference', staffId, customer.customerId, command.requestId));
      return result.pending ? { pending: true, missing: result.missing === true } : {
        pending: false, updated: result.updated, unchanged: result.unchanged, failed: result.failed, capturedAt: result.capturedAt
      };
    },

    async saveNote({ customer }, command) {
      validateCommand(command);
      const { customerId } = customer;
      const { selectionId, revision, text } = command;
      if (typeof text !== 'string' || text.length > 160) throw Error('Enter a note of up to 160 characters.');
      const row = await selection(customerId, selectionId);
      const selectionEpoch = row.selectionEpoch || '';
      requireSelectionEpoch(command, selectionEpoch);
      const [latest, notes] = await Promise.all([revisions.latest(customerId, selectionId), revisions.notesFor(customerId, [selectionId])]);
      if (latest?.snapshot.pending) throw Error('The previous quotation needs confirmation.');
      const saved = notes.get(selectionId) ?? latest?.snapshot.staffNote;
      const current = saved?.selectionEpoch === selectionEpoch ? saved.text : '';
      const note = text.replace(/\r\n?/g, '\n').trim();
      if (note !== current) {
        if (command.previousText !== current) throw Error('This note changed. Reload to review the latest text.');
        await revisions.writeNote(customerId, selectionId, selectionEpoch, note);
      }
      return { revision, text: note };
    },

    async saveDraft({ staffId, staffName, customer }, command) {
      validateCommand(command);
      const { customerId } = customer;
      const { selectionId, revision, requestId, input } = command;
      const row = await selection(customerId, selectionId);
      const selectionEpoch = row.selectionEpoch || '';
      requireSelectionEpoch(command, selectionEpoch);
      const [last, storedDraft] = await Promise.all([revisions.latest(customerId, selectionId), currentDrafts.latest(customerId, selectionId)]);
      const currentRevision = last?.revision ?? 0;
      const fingerprint = digest('draft', staffId, input?.mode, input?.value, selectionEpoch);
      if (storedDraft?.requestId === requestId && storedDraft.fingerprint === fingerprint &&
          Number.isSafeInteger(command.draftRevision) && storedDraft.revision === command.draftRevision + 1) {
        return { revision: currentRevision, draftRevision: storedDraft.revision };
      }
      if (currentRevision !== revision) throw Error(draftConflictMessage);
      const previous = last?.snapshot || blank;
      if (previous.pending) throw Error('The previous quotation needs confirmation.');
      const draftRevision = expectedDraftRevision(command, storedDraft);
      const activeDraft = activeStaffDraft(storedDraft, selectionEpoch);
      const cost = readCurrentCosts ? rowSnapshot(row, (await readCurrentCosts([row.barcode]))[row.barcode]) : {};
      const currentCost = { ...pickDraftCost(previous), ...activeDraft?.cost, ...cost };
      const previousCost = activeDraft?.cost ?? previous;
      const price = calculatePrice(input ?? {}, row, customer, currentCost);
      const existing = activeDraft?.draft ?? currentDraft(previous, selectionEpoch);
      const draft = { ...price, cartonCents: true };
      if ((sameFields(existing, draft) || sameFields(existing, price)) &&
          Object.keys(cost).every(key => key === 'costDetails'
            ? sameFields(previousCost.costDetails, cost.costDetails) : previousCost[key] === cost[key])) {
        const [latestRevision, latestDraft] = await Promise.all([revisions.latest(customerId, selectionId), currentDrafts.latest(customerId, selectionId)]);
        if ((latestRevision?.revision ?? 0) !== revision || (latestDraft?.revision ?? 0) !== draftRevision) throw Error(draftConflictMessage);
        return { revision, draftRevision };
      }
      const saved = await currentDrafts.write({ customerId, selectionId, selectionEpoch, expectedRevision: draftRevision, expectedQuoteRevision: revision,
        requestId, fingerprint, staffId, staffName: typeof staffName === 'string' ? staffName.trim() : '',
        savedAt: new Date().toISOString(), draft, cost: currentCost });
      return { revision, draftRevision: saved.revision };
    },

    async publish({ staffId, staffName, customer }, command) {
      validateCommand(command);
      const { customerId } = customer;
      const { selectionId, revision, requestId, enabled } = command;
      if (typeof enabled !== 'boolean') throw Error('Choose quote visibility.');
      const row = await selection(customerId, selectionId);
      const fingerprint = digest('publish', staffId, enabled);
      const reserved = await revisions.at(customerId, selectionId, revision + 1);
      let intent = reserved;
      if (!intent) {
        const selectionEpoch = row.selectionEpoch || '';
        requireSelectionEpoch(command, selectionEpoch);
        let previous = revision === 0 ? blank : (await revisions.at(customerId, selectionId, revision))?.snapshot;
        const storedDraft = enabled ? await currentDrafts.latest(customerId, selectionId) : null;
        const publishedDraftRevision = enabled ? expectedDraftRevision(command, storedDraft) : undefined;
        const activeDraft = activeStaffDraft(storedDraft, selectionEpoch);
        if (previous && enabled) {
          previous = { ...previous, ...activeDraft?.cost };
          if (readCurrentCosts) previous = { ...previous, ...rowSnapshot(row, (await readCurrentCosts([row.barcode]))[row.barcode]) };
        }
        const draft = previous && (activeDraft?.draft ?? currentDraft(previous, selectionEpoch));
        if (!previous || previous.pending || (enabled && (!draft || !positive(previous.costMyr)))) {
          throw Error('Save a draft with a confirmed cost first.');
        }
        const price = enabled ? calculatePrice(draft, row, customer, previous, draft.cartonCents === true) : previous.published;
        if (!price) throw Error('There is no customer quote to withdraw.');
        const version = (previous.published?.version ?? 0) + 1;
        const publishedByName = enabled && typeof staffName === 'string' ? staffName.trim() : '';
        const pending = { customerId, selectionId, barcode: row.barcode, requestId, version, enabled, currency: price.currency,
          priceEa: price.priceEa, priceCtn: price.priceCtn, ...(row.selectionEpoch ? { selectionEpoch: row.selectionEpoch } : {}),
          ...(publishedByName ? { publishedByName } : {}) };
        intent = await append(customerId, selectionId, revision, requestId, fingerprint, { ...previous, pending }, publishedDraftRevision);
      }
      const { pending, ...previous } = intent.snapshot;
      if (intent.commandId !== requestId || intent.fingerprint !== fingerprint || !pending) throw Error('This quotation changed.');

      const completed = await revisions.at(customerId, selectionId, revision + 2);
      const completionDigest = digest('acknowledged', fingerprint);
      if (completed) {
        if (completed.commandId !== requestId || completed.fingerprint !== completionDigest) throw Error('This quotation changed.');
        return { revision: completed.revision };
      }
      let receipt;
      const { publishedByName, ...projection } = pending;
      try {
        receipt = await deliver(projection);
        if (receipt?.ok !== true || receipt.customerId !== customerId || receipt.selectionId !== selectionId ||
            receipt.requestId !== requestId || receipt.version !== pending.version) throw Error('Quote receipt mismatch.');
      } catch { return { pending: true, message: 'Waiting for the customer quotation receipt.' }; }
      const { priceEa, priceCtn, currency, version } = pending;
      const visible = enabled && receipt.superseded !== true;
      const published = { priceEa, priceCtn, currency, version, enabled: visible,
        ...(visible && typeof receipt.publishedAt === 'string' && Number.isFinite(Date.parse(receipt.publishedAt))
          ? { publishedAt: receipt.publishedAt } : {}),
        ...(visible && publishedByName ? { publishedByName } : {}),
        ...(pending.selectionEpoch ? { selectionEpoch: pending.selectionEpoch } : {}) };
      const priorPrice = previous.published;
      const previousSp = visible && priorPrice?.enabled && Number.isFinite(priorPrice.priceCtn) &&
        (priorPrice.priceCtn !== priceCtn || priorPrice.currency !== currency)
        ? { priceCtn: priorPrice.priceCtn, currency: priorPrice.currency } : previous.previousSp;
      const saved = await append(customerId, selectionId, intent.revision, requestId, completionDigest,
        { ...previous, pending: null, published, ...(previousSp ? { previousSp } : {}) });
      return { revision: saved.revision };
    }
  };
}
