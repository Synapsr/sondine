// A .woff2 import is its bytes: wrangler.toml bundles it with the Data rule.
declare module "*.woff2" {
  const bytes: ArrayBuffer;
  export default bytes;
}
