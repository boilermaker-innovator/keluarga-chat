// Wrangler bundles these as text / bytes (see [[rules]] in wrangler.toml).
declare module "*.html" { const s: string; export default s; }
declare module "*.webmanifest" { const s: string; export default s; }
declare module "*.png" { const b: ArrayBuffer; export default b; }
