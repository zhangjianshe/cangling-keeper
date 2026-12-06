# GeoNeMo Sentinel → Keeper live validation

Implemented a project-scoped local MCP bridge around GeoNeMo's public Sentinel acquisition example and the official catalog/media client. The user explicitly selected the public data path because no CDSE S3 credentials were configured. The authenticated native CDSE full-SAFE collector was not tested or represented as working without credentials.

## Installed capability

Five tools: `sentinel_search`, `sentinel_download`, `sentinel_ingest`, `sentinel_job_status`, `sentinel_cancel_job`. Registered and enabled for project `358d2b3c-5f65-4f5b-b865-bc925f0337e7` (信阳水稻提取 202608). Installation is repeatable with `scripts/install-geonemo-sentinel.py`; the bridge is copied to Keeper's persistent user integrations directory. The model cannot select another project directory or another API host.

Search/download/ingest are durable, bounded host-local jobs to avoid Keeper's 60-second MCP-call limit. Polling has a bounded wait. Download validation uses the provider's immutable generation, size and MD5, retaining SHA-256 receipts; an equal-sized corrupted cache file is redownloaded. Duplicate in-progress starts reuse the job. Queued and running jobs can be cancelled explicitly; stopping a model reply does not cancel submitted jobs. Temporary files/logs stay under project `tmp/geonemo-sentinel/`.

GeoNeMo API, MCP and GKB worker were restarted as required by the user's integration request; its existing PostgreSQL container was resumed. The API already authorized this project's directory as a media root; that allowlist was not broadened. Keeper's updated built-in Sentinel skill prefers these tools and documents the public fallback and native CDSE distinction.

## Successful live run

- Actual Keeper conversation: `04323718-2223-4757-85ed-9564cfe4daf0`, Qwen Coder Next.
- 25 tool runs, all succeeded; task complete. The model used Sentinel MCP search → status → download → status → ingest → status, then read-only file checks and plan completion. Approved only the scoped acquisition tools and an exact five-second wait command; no global approval mode was changed.
- Tile 50SKA, 2026-08-31, max scene cloud 20%; one selected Sentinel-2B L2A scene, `S2B_MSIL2A_20260831T025519_N0512_R032_T50SKA_20260831T055325.SAFE`, cloud 10.593652%.
- Download: 19 files, 605,765,960 bytes; all 605,765,960 bytes actually fetched in this run and validated. Ten analysis bands, SCL, metadata: **not a complete SAFE**.
- Files: `resources/sentinel/<scene>.SAFE/`, acquisition receipt `keeper-acquisition.json`. Existing `data/`, original analysis products and Earth scene were left intact.
- Catalog: `xinyang-sentinel-public-e2e`, one persisted record `s2b_msil2a_20260831t025519_n0512_r032_t50ska_20260831t055325`.
- Verified API spatial search, media inspect and media preview read-back. RGB: 5490×5490, 20m, EPSG:32650. Sensing time from tile metadata: **2026-08-31T03:09:02.832870Z**, distinct from product-wide pass start.
- Preview: `resources/images/previews/s2b_msil2a_20260831t025519_n0512_r032_t50ska_20260831t055325.jpg`, actual JPEG/RGB, 1024×1024, 279,119 bytes. This preview is not automatically suitable as a WGS84 Earth overlay.
- Additional replay checks: all files reused after hash verification (`downloaded_bytes=0`); identical API ingestion returned `duplicate=true`.

The first exploratory conversation was interrupted after tool definitions changed during active evaluation: Keeper correctly rejected stale calls. Its successful discovery job was retained; a fresh conversation with fixed definitions performed the complete successful run above. This was configuration churn during development, not an external download failure.

## Checks and deployment

- Bridge offline suite: 8 passed, including bad-transfer cleanup, same-size cache tampering, duplicate starts, cancellation of queued/running real subprocesses, endpoint/path bounds and MCP discovery/errors.
- Keeper Rust library suite: 328 passed, 1 ignored.
- Release build and local update passed health checks after model tasks completed. MCP remains enabled after the update; no new dependencies were installed and no upstream GeoNeMo source change was needed.
- Structured evidence: `2026-12-03-geonemo-sentinel.json` alongside this report.

This validates data acquisition and registration, not rice classification, full-city coverage, full-SAFE closure, GPU retrieval, or authenticated CDSE access.
