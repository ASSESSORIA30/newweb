// Prepara `node --test` per carregar el TypeScript del projecte sense cap dependència nova (Node ≥ 22.18 elimina els
// tipus tot sol): resol l'àlies «@/», les importacions sense extensió i substitueix «server-only» per un mòdul buit.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: "data:text/javascript,", shortCircuit: true };
    let file = null;
    if (specifier.startsWith("@/")) file = path.join(src, specifier.slice(2));
    else if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) file = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
    if (file && !/\.(ts|tsx|js|mjs|cjs|json)$/.test(file)) {
      for (const candidate of [`${file}.ts`, path.join(file, "index.ts")]) if (existsSync(candidate)) return nextResolve(pathToFileURL(candidate).href, context);
    }
    return nextResolve(file && specifier.startsWith("@/") ? pathToFileURL(file).href : specifier, context);
  },
});
