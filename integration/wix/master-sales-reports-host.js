// Runs inside the existing MASTER quotations iframe.
const reportRequests = new Map();
const reportRoot = $('#master-sales-reports');
const reportLink = $('#open-reports');
const reportCompany = $('#report-company');
const reportYear = $('#report-year');
const reportMessage = $('#report-load-status');
const reportContent = reportRoot.querySelector('.report-body');
let reportRequestSequence = 0;
let unmountReport;

function requestReport(input) {
  if (!trustedParent) return Promise.reject(Error('Open Reports from the MASTER workroom.'));
  const id = requestId();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reportRequests.delete(id);
      reject(Error('The report request timed out.'));
    }, 35000);
    reportRequests.set(id, { resolve, reject, timeout });
    parent.postMessage({ type: 'MASTER_REPORT_REQUEST', requestId: id, input }, trustedParent);
  });
}

window.addEventListener('message', event => {
  if (event.source !== parent || !trustedParent || event.origin !== trustedParent ||
      event.data?.type !== 'MASTER_REPORT_RESULT') return;
  const { requestId: id, result, unavailable } = event.data;
  const pending = reportRequests.get(id);
  if (!pending) return;
  reportRequests.delete(id);
  clearTimeout(pending.timeout);
  if (unavailable) pending.reject(Error('Reports could not be loaded.'));
  else pending.resolve(result);
});

async function initReportEntry() {
  try {
    const response = await requestReport();
    const companies = ['NCT', 'GHR'].filter(company => response?.companies?.includes(company));
    if (!companies.length) return;
    reportCompany.replaceChildren(...companies.map(company => new Option(company, company)));
    const year = Number(new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' }).format(new Date()));
    reportYear.replaceChildren(...Array.from({ length: year - 1999 }, (_, index) => new Option(year - index, year - index)));
    reportLink.hidden = false;
  } catch (error) {
    console.warn('MASTER_REPORT_ACCESS_UNAVAILABLE', error.message);
  }
}

async function loadReport() {
  const sequence = ++reportRequestSequence;
  const input = { company: reportCompany.value, year: Number(reportYear.value) };
  unmountReport?.();
  unmountReport = undefined;
  reportContent.hidden = true;
  reportMessage.textContent = 'Loading report…';
  try {
    const response = await requestReport(input);
    if (sequence !== reportRequestSequence || document.body.dataset.salesView !== 'reports') return;
    if (response?.accessDenied) {
      reportMessage.textContent = 'Your access to this report could not be confirmed.';
      return;
    }
    if (response?.report?.company !== input.company || response.report.year !== input.year) throw Error('Report scope changed.');
    const names = new Map(Array.from($('#customer').options, item => [item.value, item.dataset.name]));
    unmountReport = mountMasterSalesReports(reportRoot, response.report, {
      scopeLabel: response.scope === 'company' ? 'Company performance' : 'My performance',
      customerName: id => names.get(id) || id
    });
    reportContent.hidden = false;
    reportMessage.textContent = '';
  } catch {
    if (sequence === reportRequestSequence) reportMessage.textContent = 'Reports could not be loaded. Select Refresh to try again.';
  }
}

reportLink.onclick = () => {
  showSalesView('reports');
  void loadReport();
};

reportCompany.onchange = reportYear.onchange = $('#refresh-reports').onclick = () => { void loadReport(); };
