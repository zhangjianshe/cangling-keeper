# Task focus and GeoNeMo preview recovery — 2026-12-02

A real Qwen Coder Next conversation retained an ended task-management service task and its old no-network restriction, then switched to an explicitly authorized public satellite metadata query. The original fixture service stayed byte-identical. After adding the Sentinel imagery skill, Keeper loaded it, discovered the public STAC collections and ran a standard-library query returning 32 actual scenes. No old service tests ran and no dependency was installed by the agent.

A second query requested the actual GeoNeMo RGB preview, not its footprint. The first attempt guessed an unrelated download URL and was stopped before execution. GeoNeMo catalog tool discovery now advertises its configured Services API base and the existing inspect/preview contract, without credentials or host source paths. After refresh, the model used the actual inspect and preview routes. Independent PIL inspection confirmed a 1024×1024 RGB JPEG on disk.

The runtime adds one advisory capability review when unsupported network/download/preview denial text appears without a command attempt. It does not force execution, override a refusal, increase budgets, or disable approval. Explanation-only tasks, truncated evidence and refused/interrupted operations are excluded. This heuristic does not establish semantic truth or detect every refusal phrasing.

Validation: 324 Rust library tests passed, one ignored. Nine GeoNeMo MCP offline tests passed; Ruff, MCP source/wheel builds and Services OpenAPI generation passed. The project-browser UI regression also passed. Rendered Compose validation failed on the existing `gpus` key because the installed Compose is 2.27; no Compose configuration changed and this is not reported as a pass.

Remaining model limitations: an initial query used retired SciHub and invented public credentials (stopped before writing); a preview reply initially claimed a nonexistent script/result and then recovered after the missing-file error. The downloaded JPEG still had a `.png` filename. A query summary asserted additional pagination without sufficient evidence. These are retained in the JSON record; this evaluation does not claim elimination of hallucinations, a new full-scene download test, or classified-raster Earth rendering verification.

The local Keeper and GeoNeMo MCP services were updated. Normal per-operation approval remains enabled. No commit, release or production deployment was performed.
