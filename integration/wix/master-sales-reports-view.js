const monthNames = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const amounts = new Intl.NumberFormat('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const axisAmounts = new Intl.NumberFormat('en-MY', { maximumFractionDigits: 2, notation: 'compact' });
const money = cents => Number.isSafeInteger(cents) ? amounts.format(cents / 100) : '—';
const shortMoney = cents => axisAmounts.format(cents / 100000);
const escapeHtml = value => String(value).replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

function axis(values) {
  const known = values.filter(Number.isSafeInteger);
  const largest = Math.max(100, ...known.map(Math.abs));
  const step = 10 ** Math.floor(Math.log10(largest)) / 2;
  const maximum = Math.max(0, Math.ceil(Math.max(0, ...known) / step) * step);
  const minimum = Math.min(0, Math.floor(Math.min(0, ...known) / step) * step);
  return { maximum: maximum || (minimum ? 0 : step), minimum };
}

function series(label, periods, field, active, line) {
  const { maximum, minimum } = axis(periods.map(period => period[field]));
  const y = cents => (maximum - cents) / (maximum - minimum) * 100;
  const zero = y(0);
  let path = '', lastKnown = false;
  const controls = periods.map((period, index) => {
    const cents = period[field];
    const known = Number.isSafeInteger(cents);
    const x = (index + .5) * 100 / periods.length;
    if (known) path += (lastKnown ? ' L ' : ' M ') + x + ' ' + y(cents);
    lastKnown = known;
    const labelText = known ? 'MYR ' + money(cents) : 'unverified';
    const bar = known && !line && cents ? `<span style="top:${Math.min(zero, y(cents))}%;height:${Math.abs(zero-y(cents))}%"></span>` : '';
    return `<button type="button" class="report-bar" data-${period.kind}="${period.index}" ${known ? '' : 'data-unverified'}
      aria-label="${period.label} ${label} ${labelText}" aria-pressed="${period.kind === 'month' && active === period.index}">${bar}</button>`;
  }).join('');
  const plot = line && path ? `<svg class="report-line-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
    <path d="${path}" fill="none" stroke="#087b70" stroke-width="2" vector-effect="non-scaling-stroke"/>
    ${periods.map((period, index) => Number.isSafeInteger(period[field])
      ? `<circle cx="${(index + .5) * 100 / periods.length}" cy="${y(period[field])}" r="1.15" fill="#087b70"/>` : '').join('')}</svg>` : '';
  return `<div class="report-series ${field === 'grossProfitCents' ? 'gross' : ''}"><h3>${label}</h3><div class="report-plot">
    <span class="report-ticks" aria-hidden="true"><span>${shortMoney(maximum)}</span><span>${shortMoney(minimum)}</span></span>
    <div class="report-marks"><span class="report-zero" aria-hidden="true" style="top:${zero}%"></span>${controls}${plot}</div></div></div>`;
}

// Mount only with a report already authorized and calculated by MASTER.
export function mountMasterSalesReports(root, report, { scopeLabel, customerName = id => id }) {
  const find = id => root.querySelector('#' + id);
  if (!Number.isInteger(report?.year) || report.months?.length !== 12 || report.quarters?.length !== 4 ||
      !Array.isArray(report.annual?.customers)) throw Error('The Sales Reports data could not be confirmed.');
  const months = report.months.map((month, index) => ({ ...month, index, kind: 'month', label: monthNames[index] }));
  const quarters = report.quarters.map((quarter, index) => ({ ...quarter, index, kind: 'quarter', label: 'Q' + (index + 1) }));
  let view = 'monthly', quarter = -1, activeMonth = -1;

  function render() {
    const selectedQuarter = quarters[quarter];
    const summary = selectedQuarter || report.annual;
    const quarterlyOverview = view === 'quarterly' && !selectedQuarter;
    const first = quarter * 3;
    const chart = quarterlyOverview ? quarters : selectedQuarter ? months.slice(first, first + 3) : months;
    find('report-scope').textContent = scopeLabel;
    find('report-period').textContent = (selectedQuarter ? monthNames[first] + '–' + monthNames[first + 2] : 'Jan–Dec') + ' ' + report.year;
    root.querySelectorAll('.report-tabs button').forEach(button =>
      button.setAttribute('aria-pressed', String(button.dataset.view === view)));
    find('report-layout').dataset.layout = view;
    find('report-trend').hidden = view === 'customers';
    find('report-quarters').hidden = view !== 'quarterly';
    find('report-all-quarters').hidden = !selectedQuarter;
    find('report-all-customers').hidden = view === 'customers';
    find('report-customer-title').textContent = selectedQuarter ? 'Customer performance · ' + selectedQuarter.label : 'Customer performance';
    const metrics = [
      ['Net sales', summary.netSalesCents, summary.salesPending ? summary.salesPending + ' unverified' : 'After posted adjustments'],
      ['Gross profit', summary.grossProfitCents, summary.profitPending ? summary.profitPending + ' unverified' : 'Invoice-matched costs']
    ];
    find('report-kpis').innerHTML = metrics.map(([label, cents, note], index) => `<div class="report-kpi">
      <span>${label}</span><strong class="${index ? 'report-gp' : ''}">${cents === null ? '—' : 'MYR ' + money(cents)}</strong>
      <small>${note}</small></div>`).join('') + `<div class="report-kpi"><span>Confirmed orders</span>
      <strong>${summary.orders ?? '—'}</strong><small>${summary.orderIdentityPending ? 'Order references awaiting verification' : 'Distinct orders'}</small></div>`;
    const notices = [];
    if (summary.salesPending || summary.profitPending) notices.push('Some amounts are awaiting Finance verification.');
    const review = report.attributionReview || [];
    find('report-attribution').hidden = !review.length;
    find('report-attribution-label').textContent = 'Sales attribution to review · ' + review.length + ' · ' + report.year;
    find('report-attribution-rows').innerHTML = review.map(row => `<tr>
      <td>${escapeHtml(customerName(row.customerId))}</td><td>${escapeHtml(row.invoiceNumber)}<br>${escapeHtml(row.invoiceDate)}</td>
      <td>${row.orderIds.map(escapeHtml).join('<br>') || '—'}</td><td>${escapeHtml(row.reason)}</td></tr>`).join('');
    const status = find('report-status');
    status.textContent = notices.join(' ');
    status.hidden = !notices.length;
    find('report-chart-title').textContent = quarterlyOverview ? 'Quarterly comparison' : 'Monthly sales and gross profit';
    find('report-chart').style.setProperty('--periods', chart.length);
    find('report-chart').innerHTML = series('Net sales', chart, 'netSalesCents', activeMonth, false) +
      series('Gross profit', chart, 'grossProfitCents', activeMonth, !quarterlyOverview) +
      '<div class="report-labels" aria-hidden="true">' + chart.map(period => '<span>' + period.label + '</span>').join('') + '</div>';
    const detail = find('report-chart-selection');
    const month = months[activeMonth];
    detail.hidden = !month;
    detail.textContent = month ? `${month.label} · Net sales MYR ${money(month.netSalesCents)} · Gross profit MYR ${money(month.grossProfitCents)}` : '';
    find('report-quarter-rows').innerHTML = quarters.map(row => `<tr aria-selected="${row.index === quarter}">
      <td><button type="button" data-quarter="${row.index}">${row.label} ${report.year}</button></td>
      <td>${money(row.netSalesCents)}</td><td class="report-gp">${money(row.grossProfitCents)}</td></tr>`).join('');
    const shown = view === 'customers' ? summary.customers : summary.customers.slice(0, view === 'quarterly' ? 4 : 5);
    find('report-customer-rows').innerHTML = shown.length ? shown.map(row => `<tr>
      <td>${escapeHtml(customerName(row.customerId))}</td><td>${row.orders ?? '—'}</td><td>${money(row.netSalesCents)}</td>
      <td class="report-gp">${money(row.grossProfitCents)}</td><td>${row.margin === null ? '—' : (100 * row.margin).toFixed(1) + '%'}</td></tr>`).join('')
      : '<tr><td colspan="5">' + (report.attributionReview ? 'No invoiced sales in this period.' :
        'No invoiced sales attributed to you in this period.') + '</td></tr>';
  }

  function switchView(event) {
    const button = event.target.closest('button');
    if (!button) return;
    const next = button.dataset;
    if (next.view) {
      view = next.view;
      if (view === 'monthly') quarter = -1;
      activeMonth = -1;
    }
    if (next.quarter !== undefined) {
      quarter = Number(next.quarter);
      activeMonth = -1;
    }
    if (next.month !== undefined) activeMonth = Number(next.month);
    render();
    if (next.month !== undefined) find('report-chart').querySelector(`[data-month="${activeMonth}"]`)?.focus();
    if (next.quarter !== undefined) find('report-quarter-rows').querySelector(`[data-quarter="${Math.max(0, quarter)}"]`)?.focus();
  }

  render();
  root.hidden = false;
  root.addEventListener('click', switchView);
  return () => root.removeEventListener('click', switchView);
}
