(() => {
  if(document.documentElement.dataset.masterMobileChrome)return;
  const header=document.querySelector('header[data-master-workroom-header]');
  const main=document.querySelector('main');
  if(!header||!main)return;
  void import('./mobile-workroom-select.js?v=20261129-master-mobile-wide-filters-v1');
  if(new URLSearchParams(location.search).has('embedded'))return;
  document.documentElement.dataset.masterMobileChrome='20261129-master-mobile-filter-labels-v1';
  document.body.classList.add('master-mobile-chrome');
  header.setAttribute('data-master-mobile-masthead','');
  header.querySelector(':scope > strong:first-child')?.setAttribute('data-master-mobile-brand','');
  header.querySelector(':scope > :is(.dept,.department,.department-name,span:not(#staff):not(.staff):not(.session))')?.setAttribute('data-master-mobile-department','');

  let staff=header.querySelector(':scope > :is(#staff,.staff,.session,.header-bottom)');
  if(!staff){
    staff=document.createElement('span');
    staff.dataset.masterMobileOnly='';
    header.append(staff);
    window.addEventListener('message',event=>{
      if(event.source!==window.parent)return;
      const account=event.data;
      if(account?.type==='HEADER_ACCOUNT_STATUS')staff.textContent=account.signedIn?account.name||'':'';
      else if(account?.type==='LTPOS_SESSION')staff.textContent=account.state==='ready'?account.name||'':'';
    });
  }
  staff.setAttribute('data-master-mobile-staff','');
  if(!document.querySelector('link[data-master-mobile-styles]')){
    const css=document.createElement('link');
    css.rel='stylesheet';
    css.dataset.masterMobileStyles='';
    css.href=new URL('master-mobile-chrome.css?v=20261129-master-mobile-filter-labels-v1',document.currentScript?.src||'https://fmcgmalaysia.github.io/fmcg-sales-room-ui/master-shared/').href;
    document.head.append(css);
  }

  const media=matchMedia('(max-width:1023px)');
  let nav=header.nextElementSibling?.matches('nav')?header.nextElementSibling:
    document.querySelector('[data-touch-menu-panel],nav.quotation-nav');
  const hasActions=nav?.querySelector('button[data-view],a[href]');
  if(!hasActions){
    const portal=document.createElement('a');
    portal.href='https://www.ltpos.ai/';
    portal.target='_top';
    portal.textContent='LTPOS Home';
    if(!nav){
      nav=document.createElement('nav');
      nav.dataset.masterMobileOnly='';
      nav.setAttribute('aria-label','Workspace navigation');
      header.after(nav);
    }
    portal.dataset.masterMobileOnly='';
    nav.append(portal);
  }
  nav.dataset.masterMobileNavigation='';
  nav.id||='masterMobileNavigation';
  const bar=document.createElement('div');
  bar.className='master-mobile-page-heading';
  bar.innerHTML='<button type="button" class="mobile-menu-toggle" aria-label="Menu" aria-expanded="false"><span class="mobile-menu-icon" aria-hidden="true"></span></button><div><h1></h1><p hidden></p></div>';
  nav.after(bar);
  const toggle=bar.querySelector('button');
  const title=bar.querySelector('h1');
  const caption=bar.querySelector('p');
  toggle.setAttribute('aria-controls',nav.id);
  document.body.classList.add('touch-menu-ready');

  const company=header.querySelector('select:is(#company,#companySelect)');
  const companyLabels={NCT:'North Cape Trading Sdn. Bhd.',GHR:'Global HR Sdn. Bhd.'};
  let sourceTitle,sourceCaption,expanded=false,syncPending=false;
  function visibleInView(element) {
    return !element.closest('[hidden]')&&(!element.parentElement||element.parentElement.getClientRects().length>0);
  }
  function setSource(previous,next) {
    if(previous!==next){
      previous?.removeAttribute('data-master-mobile-title-source');
      next?.setAttribute('data-master-mobile-title-source','');
    }
    return next;
  }
  function syncTitle() {
    const headings=document.querySelectorAll('#inventoryReport h1, main h1,.quotation-title-row h1');
    const nextTitle=[...headings].find(visibleInView);
    const nextCaption=nextTitle&&[...nextTitle.parentElement.querySelectorAll('p,.muted,.purchase-company-caption')].find(element=>
      /^(?:North Cape Trading|Global HR)(?: Sdn\. Bhd\.)?$/i.test(element.textContent.trim())&&visibleInView(element));
    const currentEntry=nav.querySelector('[aria-current="page"],button.active,button[aria-selected="true"]');
    const heading=nextTitle?.cloneNode(true);
    heading?.querySelectorAll('.company-tag').forEach(badge=>badge.remove());
    const label=heading?.textContent.trim()||currentEntry?.textContent.trim()||header.querySelector('[data-master-mobile-department]')?.textContent.trim()||'MASTER';
    title.textContent=label.replace(/([a-z0-9])(?=\p{Script=Han})/giu,'$1 ');
    caption.textContent=company ? (companyLabels[company.value]||nextCaption?.textContent.trim()||'') : companyLabels.NCT;
    caption.hidden=!caption.textContent;
    sourceTitle=setSource(sourceTitle,nextTitle);
    sourceCaption=setSource(sourceCaption,nextCaption);
  }
  function scheduleTitle() {
    if(syncPending)return;
    syncPending=true;
    requestAnimationFrame(()=>{syncPending=false;syncTitle();});
  }
  function setOpen(open,restoreFocus=false) {
    expanded=media.matches&&open;
    nav.inert=media.matches&&!expanded;
    document.body.classList.toggle('master-mobile-menu-open',expanded);
    document.body.classList.toggle('touch-menu-open',expanded);
    toggle.setAttribute('aria-expanded',String(expanded));
    if(expanded){
      const bounds=bar.getBoundingClientRect();
      nav.style.setProperty('--master-mobile-menu-top',Math.ceil(bounds.bottom+4)+'px');
    }else{
      for(const item of nav.querySelectorAll('details[open]'))item.open=false;
    }
    if(restoreFocus)toggle.focus();
  }
  toggle.addEventListener('click',event=>{
    setOpen(!expanded);
    if(expanded&&event.detail===0)nav.querySelector('button:not([disabled]),a[href],summary')?.focus();
  });
  nav.addEventListener('click',event=>{
    if(expanded&&event.target.closest('button,a[href]')){
      setOpen(false,event.detail===0);
      scheduleTitle();
    }
  });
  document.addEventListener('pointerdown',event=>{
    if(expanded&&!bar.contains(event.target)&&!nav.contains(event.target))setOpen(false);
  });
  document.addEventListener('keydown',event=>{
    if(expanded&&event.key==='Escape'&&!event.defaultPrevented)setOpen(false,true);
  });
  document.addEventListener('scroll',event=>{
    if(expanded&&!nav.contains(event.target))setOpen(false);
  },true);
  media.addEventListener('change',()=>{setOpen(false);scheduleTitle();});
  company?.addEventListener('change',scheduleTitle);
  const observer=new MutationObserver(scheduleTitle);
  if(company)observer.observe(company,{subtree:true,childList:true,attributes:true,attributeFilter:['selected','value']});
  for(const element of [main,nav,document.querySelector('#inventoryReport')]){
    if(element)observer.observe(element,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['hidden','class','aria-selected','aria-current']});
  }
  syncTitle();
  setOpen(false);
})();
