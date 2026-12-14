# Purchase price origin caption — standalone visual release

Scope: compact `Reference` for Pointbase and `History` for paid purchase history. Desktop price inputs remain aligned, and the caption stays inside its row. Both labels retain source tooltips. Waiting, manual editing, first-open prices, calculations, FOC, source allocation, save/recovery, PO revision, private PDF delivery, locks and inventory mechanisms are unchanged.

This branch starts at public frontend 3cffec5b. It does not contain the separate five-change candidate 176ec2fa, company persistence, Withdraw P.O., Support Delete or Warehouse quantity composition.

Fresh evidence on 2026-12-14: the formal Purchase iframe uses workroom-po-mobile-workspace-20261214; fresh HTML, app and supplier module hashes matched the pinned public manifest. MASTER editor was opened through foreground UI after the user paused Chrome. Purchase page source length11043 (CRLF), normalized FNVc4893177 matched the repository source exactly after newline normalization. Only the local entry URL was changed; live Wix remained untouched during preparation. Exact before/after copies and hashes are retained in the private task folder.

Change boundary: only paintPriceOrigin differs in the new supplier module; all characters outside that display function match the live baseline. New HTML differs only in its version marker, allocation-module address and scoped desktop caption alignment CSS. The existing main app and all302 original public assets are unchanged. The deployment manifest adds two new resources (304 total).

Acceptance: eight isolated company/source/viewport combinations (NCT/GHR × Reference/History ×1440/390), each compared with the original module. First-open LP/EA and carton cost match; manually edited PLAN save requests are identical. Caption font10px, single line, desktop input offset≤1px, caption inside row, no horizontal page overflow, no browser errors. All external requests were blocked, and no real order or production QA record was created.

Recovery: unchanged current public entry and old supplier asset; fresh Wix page source; verified/warehouse-packing-sort-id-20261214 plus the recorded3cffec5b public release. No new user-verified tag or main promotion is claimed.

Publication state at preparation: local code complete; GitHub Pages not synchronized/deployed; Wix not synchronized/published; formal after-release verification pending. The original seven deployment rules were read and matched. This new branch is not allowlisted; any temporary release exception must be explicitly authorized for this release and removed immediately after one deployment, followed by seven-rule verification.
