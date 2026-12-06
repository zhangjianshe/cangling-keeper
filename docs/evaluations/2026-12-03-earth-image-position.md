# Xinyang geographic image position: WebGL regression

The WGS84 preview was correctly reprojected, but the live WebGL image was displaced. Switching visibility at a fixed camera revealed a large shift of the river and a red roof.

## Evidence

- Project: 749dad1f-79c4-4a81-af74-b9abab3f00e6; image: 4c0eb10e-be7e-41c3-9c68-2a1710ebcc5f.
- Fixed camera: 114.08513765441734E, 32.11781989357557N, height 13361.986m, heading 10.3131 degrees, tilt zero.
- Same WGS84 extent [113.98, 32.02, 114.20, 32.23] extracted independently from the preview and XYZ basemap. High-pass normalized correlation over the valid eastern area found a translation of (1, 0) pixels on an 800px-wide comparison (~26m/pixel). This is an approximate visual comparison, not a surveyed accuracy assessment.
- Live Chrome WebGL2 screenshots at the same camera and viewport were compared against the image-hidden basemap. High-pass correlation over the eastern city area found a translation from the old overlay to the basemap of (-18, +110) screen pixels. The displayed scale was ~80px/km: approximately 1.4km displacement.
- After the change the same comparison found (+2, +4) screen pixels. Remaining differences include preview resampling (~80m per source pixel), acquisition date, pixel rounding and image content. Do not interpret these screen estimates as a precise geolocation error.

## Change

The former fragment shader reconstructed longitude/latitude with `atan2` and `asin` from the interpolated terrain normal. Replacing that path eliminates the large browser-specific displacement. Geographic vertex attributes are now computed on the CPU and shared with the selected terrain mesh. Longitude is derived from tile UV to retain both dateline edges; latitude uses CPU double-precision inverse trig. Pole caps and skirts retain their surface coordinates. The image still uses exactly the basemap's terrain positions and index ranges, so the prior terrain-hole fix is preserved. No manual offset or change to the source georeferencing was applied.

## Validation

- cangling-desktop: cargo test --lib: 153 passed, 2 ignored.
- New coverage: city coordinates, both dateline edges, polar vertices, attribute count.
- Shader/pipeline and native image-upload validation passed.
- Built and imported WASM into Keeper, built release, updated local service with successful health check; no pending model tasks before restart.
- Reloaded actual Chrome Keeper WebGL2 and confirmed the river/red roof now align. Restored the image to visible and retained the camera.
- Local screenshots: /tmp/xinyang-runtime-base.png, /tmp/xinyang-runtime-before.png, /tmp/xinyang-runtime-after.png. Temporary comparison scripts/images remain in /tmp; no GeoNeMo services were started.

The 1600px full-scene image remains visibly coarse at city zoom. Higher-resolution imagery requires a tiled rendering path rather than treating this preview as a full-resolution analysis layer.
