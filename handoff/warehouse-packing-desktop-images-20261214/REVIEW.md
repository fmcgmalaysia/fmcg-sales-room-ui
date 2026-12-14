# Packing List desktop image sizing

Scope: desktop-only layout CSS in a new versioned Warehouse entry. Recovery: eca45338, annotated verified/warehouse-packing-sort-id-20261214. Fresh public HTML, sorting runtime and three existing CSS dependencies matched the prior release hashes.

Cause: packingWorkflow 2 uses fieldLine at all widths, but its original row/thumb/image styling is inside max-width:700px. A live 1024x1024 product image rendered at 1024x1024, making the first row about 2505px tall.

The new min-width:701px stylesheet bounds the thumbnail to 64px and lays out the same row elements as a compact desktop row. New HTML differs only by one build marker and stylesheet link. Sort ID runtime, existing mobile rules, handlers, photos, expiry, saving, loading and inventory code are byte-identical.

Acceptance uses isolated local browser fixtures, actual pinned production styles, 1024px square/wide/tall images and a missing image. Check desktop geometry, unchanged 390px screenshot/geometry, Sort ID order, sequential rows, item navigation and loading-dialog order without any business write. Formal production remains unchanged.

Completed acceptance: 1440px and 701px desktop images (square, wide, tall) all fit 64x64; long names and missing images remain inside rows. At 700px and 390px, screenshots and geometry match the original baseline. Existing mobile portrait behavior is unchanged, not newly fixed. Sort order A/B/C/D, sequential row IDs, Next item and Check Loaded Qty order passed; resize passed; no page errors or business writes. Real Chrome: desktop rows 81.6px with 64px images; actual innerWidth=390, row IDs 001–004, normal images 78px, no horizontal overflow or captured errors. Viewport reset to 1536px.

Packaging: 300 prior assets preserved by hash, only two new assets added (302 total). No JavaScript or backend changes. Local candidate only; no GitHub push, Pages deployment or Wix synchronization/publication. No production QA records created.
