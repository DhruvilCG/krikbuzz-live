import { build } from 'esbuild';
// Bundles our own source (including @krikbuzz/shared); npm packages stay external.
await build({
  entryPoints: { index: 'src/index.ts', seed: 'src/prisma/seed.ts' }, outdir: 'dist', bundle: true, platform: 'node', format: 'esm', target: 'node20', sourcemap: true, splitting: true,
  plugins: [{ name: 'externals', setup(b) { b.onResolve({ filter: /^[^./]/ }, (a) => (a.kind === 'entry-point' || a.path.startsWith('@krikbuzz/') || /^[A-Za-z]:/.test(a.path) ? null : { path: a.path, external: true })); } }],
});
