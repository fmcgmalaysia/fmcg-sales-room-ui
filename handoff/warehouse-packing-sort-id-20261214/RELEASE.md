# Packing List Sort ID release

Functional commit: dfbe0015. This release adds only the deployment manifest and this evidence; no additional functional changes. Existing 298 production assets retain their SHA-256 values, with two versioned Warehouse sorting assets added.

The original planner assertion reproduces on the unchanged baseline: an already-identical allocation rejects with a different message, while implicit allocation can be materialized without changing packing holds or physical stock. Save/dispatch and stock modules remain byte-identical.

The wider Desk regression initially reported 86/87. Its transfer-notice test mixed a fixed 12 December packing timestamp with the machine's current Support timestamp. Aligning the isolated test fixture clocks yielded 87/87, including packing, split to Desk 2, photo evidence, actual-loaded invoicing, departure and duplicate-outflow prevention. Production code and assertions were unchanged.

Desktop/390 sorting, read-only guards and no-business-write checks passed in the task-local sorting acceptance. All test data stayed in local memory; no production QA records were created.

Pages, Wix publishing and formal read-only acceptance remain pending.
