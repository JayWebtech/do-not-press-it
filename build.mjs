// Bundles the browser TypeScript into public/app.js. Wrangler bundles the Worker itself.
import { build } from "esbuild";

await build({
  entryPoints: ["src/client/main.ts"],
  outfile: "public/app.js",
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  sourcemap: true,
});
console.log("Built public/app.js");
