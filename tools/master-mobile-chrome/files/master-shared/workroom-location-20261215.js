(() => {
  'use strict';

  const key = workspace => 'fmcg.master.workroom-location.v1:' + workspace;
  const validCompany = company => company === 'NCT' || company === 'GHR';

  const locationStore = {
    read(workspace) {
      try {
        const saved = JSON.parse(sessionStorage.getItem(key(workspace)) || 'null');
        return validCompany(saved?.company) ? saved : null;
      } catch {
        return null;
      }
    },
    save(workspace, location) {
      if (!validCompany(location.company)) return;
      try {
        sessionStorage.setItem(key(workspace), JSON.stringify(location));
      } catch {
        // The workroom remains usable when the browser disables storage.
      }
    }
  };
  locationStore.prepare = (workspace, selectId) => {
    let saved = locationStore.read(workspace);
    if (!saved && workspace === 'purchase') {
      try {
        const previous = JSON.parse(sessionStorage.getItem('fmcg-purchase-workspace-view-v1') || 'null');
        if (validCompany(previous?.company) && typeof previous.memberId === 'string' &&
          typeof previous.customerId === 'string') saved = previous;
      } catch {
        // The previous Purchase view is optional.
      }
    }
    const selected = saved?.company || (workspace === 'support' && new URLSearchParams(location.search).get('company') === 'GHR' ? 'GHR' : '');
    if (selected) document.getElementById(selectId).value = selected;
  };
  window.masterWorkroomLocation = locationStore;
})();
