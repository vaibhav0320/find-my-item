# Vendored libraries (no build step for the app itself)

- `jsQR.js` (+ `jsQR.LICENSE`): QR code reader for the scanner.
- `three-bundle.js` (+ `three.LICENSE`, MIT): three.js 0.187.0 with `GLTFLoader` and `OrbitControls`, tree-shaken to the
  names listed in `three-entry.js.txt`. Only the 3D model pages load it (dynamic `import()`), so other pages stay light.

Rebuild (needs Node, only when upgrading three.js):

```
npm pack three@<version> && tar xzf three-<version>.tgz package
cp frontend/vendor/three-entry.js.txt entry.js
npx esbuild entry.js --bundle --minify --format=esm --alias:three=./package/build/three.module.js \
  --legal-comments=none --outfile=frontend/vendor/three-bundle.js
```

The bundle contains no `eval` / `new Function`, so the strict page policy (`script-src 'self'`) accepts it.
Compressed models (Draco, Meshopt, KTX2) need WebAssembly and are not supported on purpose.
