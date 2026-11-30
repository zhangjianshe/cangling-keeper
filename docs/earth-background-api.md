# Earth background API

Set the current Earth viewport background at runtime, without rebuilding WASM:

```js
await earth.setBackground('#181818');
// earth is the object returned by createKeeperEarth(...).
```

The existing same-origin Earth message bridge also accepts:

```js
{ earth: true, id: requestId, method: 'set_background', args: { color: '#181818' } }
```

The renderer command is `keeper_command('set_background', JSON.stringify({color:'#181818'}))`.
Only six-digit `#RRGGBB` is accepted. Invalid input returns an error without changing the color.
The bridge updates the GPU background and document background, then acknowledges after a rendered frame.
Default: `#181818`. Settings apply to the current viewport lifetime; they do not alter project layers,
camera position, or walking-mode atmospheric sky. Caller code must await Earth readiness.
