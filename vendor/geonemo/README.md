# GeoNeMo companion patch

`media-api-discovery.patch` is the tested companion MCP discovery change, based on the local GeoNeMo checkout. It advertises the configured Services API base and existing inspect/preview routes without changing tool permissions, signatures or API authentication. Credential-bearing endpoint values are omitted. Two new offline tests cover the hint.

GeoNeMo local commit: `fe4b910` on `codex/geonemo-media-contract`. The upstream remote is NVIDIA's repository; this companion change is committed locally and supplied here rather than pushed to upstream main.

From a compatible GeoNeMo checkout, inspect and check the patch before applying:

```sh
git apply --check /path/to/cangling-keeper/vendor/geonemo/media-api-discovery.patch
git apply /path/to/cangling-keeper/vendor/geonemo/media-api-discovery.patch
```

Restart its MCP service, then refresh GeoNeMo tools in Keeper. Read scopes and independent API credentials remain unchanged. The local deployment used this change and successfully downloaded and verified an actual preview. Compose validation remains blocked by the local Compose 2.27 `gpus` parser limitation; see the evaluation record.
