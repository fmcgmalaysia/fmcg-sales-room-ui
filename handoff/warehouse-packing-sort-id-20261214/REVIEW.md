# Packing List Sort ID candidate, 14 December 2026

## Scope and recovery

The formal Warehouse tab initially retained the older packing-controls embed. A clean reload loaded receipt-discard-packing-cbm-20261213.html with the actual desk-delivery-packing-cbm-20261213.js. The COVO list had 91 lines in its stored order, and the runtime mapped list.lines directly for cards, navigation and loading checks.

Fresh public HTML SHA-256 919aff036b2a2b9280bb53c6b0bbee128bcfcdcb069c9bee8c020023f1e1df27 and runtime SHA-256 418237c8b9acd58c02d3913a59a84732f936e0545443c8eccf00ca5aa9395972 matched the pinned 99336c9a release package.

Fresh Wix IDE full-code clipboard reads normalized to LF yielded Warehouse page 11305/f21ba8b2, packingLists.web.js 4555/1ba78dc0, packingListBridge.js 1726/a3af634f. The two server/public originals were reproduced from preserved release sources and fingerprint-verified before editing. The repository was missing two already-live changes (the Support view type guard and Warehouse receipt-status bridge); they are retained from the verified live originals. Publishing must use these captured originals, not overwrite the whole Wix files from an older checkout.

## Candidate behavior

The versioned Warehouse-only runtime requests Sort ID once per company, Desk identity and task membership. The read-only request uses existing authenticated packing reads, scoped to an active Warehouse Desk and customer VIEW permission. It reuses Support's existing sortByProductOrder and existing Pointbase client, batching unique barcodes in groups of 300. It returns task IDs only and creates no CMS records.

Confirmed order is used consistently by active cards, sequential row numbers, item navigation, Check Loaded Qty, and refreshed lists. Unknown products remain in stable order at the end per the existing comparator. Lookup failures retain the list with Retry Sort ID. Company changes clear the cache. Historical completed lists keep their stored order. An open item dialog keeps its current snapshot; its existing close path redraws the confirmed list.

New static entry is warehouse-room/packing-sort-20261214.html. New runtime is master-shared/desk-delivery-packing-sort-20261214.js. Its only base HTML differences are the sorting build marker and runtime reference. Existing save, photo, expiry, short-load and stock operations are unmodified.

## Acceptance

The task-local verify.cjs used the real existing Sort ID comparator with isolated data. It verified stable unknowns, unchanged input lists, department/company/customer/archive guards and 601-row batching. Headless Chromium at 1440 and 390 verified identical card ordering, item forward navigation, Check Loaded Qty order, refresh caching, GHR switch, failed lookup/retry, no application errors and zero business writes. Screenshots are packing-sorted-1440.png and packing-sorted-390.png in the private task handoff.

Six relevant existing Node suites reported 38 passed and one pre-existing failure. The failing packing-consumer-integration test expects a packing-hold error but receives "Allocation has not changed." The identical failure was reproduced with the unmodified 99336c9a baseline extracted into the private task handoff. The original two-argument packing read contract passed after ensuring the optional SORT input is passed only for sort requests.

No production order, stock, photo, QA record or permission was written. No GitHub push, Pages dispatch, Wix draft write or publish has occurred. Formal post-release verification and physical-device verification remain pending.

