# Keeper ↔ GeoNeMo Sentinel

Project-scoped local MCP bridge for public Sentinel-2 L2A acquisition and GeoNeMo catalog publication. Uses `packs/sentinel/examples/similar-chips/fetch-scenes.py` from an operator-installed GeoNeMo checkout for public archive discovery, and the official GeoNeMo Python client for catalog/media API calls. It does not expose GeoNeMo database or destructive host administration.

## Install

Prerequisites: the existing GeoNeMo Python environment (Python 3.12+, rasterio, numpy and geonemo-client); local GeoNeMo API; the project's directory included in the API's configured media roots. No additional dependencies are installed. This bridge currently targets Linux (host job locks/signals). It is separately configured per project so a model cannot choose another project's root or API endpoint.

From the Keeper checkout:

```bash
python3 scripts/install-geonemo-sentinel.py \
  --project-id PROJECT_ID \
  --project-root /absolute/project/directory \
  --geonemo-root /absolute/geonemo/checkout
```

The installer copies the bridge into the user's Keeper integrations directory and registers/enables its five tools only for the given project. Re-run it after upgrading the bridge. GeoNeMo's existing environment is reused; no secrets are placed in skill text. The local API must already be configured for this project; the installer does not expand media roots or start privileged services.

## Workflow

1. `sentinel_search(tile, start, end, max_cloud=20)` starts a job. Date range is at most 32 days. A tile is not a city boundary. The result retains candidates and selects one lowest-cloud scene.
2. Poll `sentinel_job_status(job_id, wait_seconds=5)`. Only `succeeded` means completion. A successful search job ID is the `plan_id`.
3. `sentinel_download(plan_id)`, then poll. Each object is bound to the discovered GCS generation, byte size and provider MD5; cached files are revalidated. A SHA-256 manifest is retained. Failed files are not published. Default transfer is at most 2 GiB and reserves 5 GiB free disk space.
4. `sentinel_ingest(plan_id, collection)`, then poll. Reverify downloaded hashes, generate georeferenced 20m RGB with product BOA quantification/offset metadata, publish through the catalog API with a content-derived idempotency key, then read back spatial search, inspection and preview. Acquisition time comes from tile metadata, not the product-wide pass timestamp.
5. `sentinel_cancel_job(job_id)` cancels a submitted background job, preserving completed files. Stopping a model reply does not cancel already submitted durable jobs. Runtime is bounded to 1800 seconds per worker. In-progress duplicate requests reuse the same job; different operations are serialized per project.

Locations:

- `resources/sentinel/<scene>.SAFE/`: checksum-verified metadata and analysis bands, acquisition manifest, 20m RGB.
- `resources/images/previews/`: GeoNeMo-generated preview. It is not automatically suitable as a georeferenced Earth overlay; reproject from the actual raster for display.
- `tmp/geonemo-sentinel/`: job state, logs and incomplete transfers.

The download contains ten analysis bands plus SCL and metadata. **It is not a complete SAFE product.** Cloud cover is scene-wide; no water/rice classification or accuracy claim is made. Existing unrelated collections and files are preserved. Restart/retry ingestion without downloading again when only GeoNeMo publication failed.

## Native CDSE path

The GeoNeMo native `geonemo-services sentinel plan/sync/verify/catalog` workflow remains available separately. Its exact full-SAFE inventory/download needs operator-configured CDSE S3 credentials. This public bridge does not substitute invented credentials, relabel public subsets as CDSE-owned products, or claim to test that authenticated path.

## Checks

```bash
python3 integrations/geonemo/test_sentinel_mcp.py
```

Offline checks cover path/endpoint boundaries, bounded inputs, same-size cache tampering, failed-transfer cleanup, actual stdio protocol discovery and tool errors. Live validation is recorded separately under `docs/evaluations/`.
