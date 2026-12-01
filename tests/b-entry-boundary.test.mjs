import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {fileURLToPath,pathToFileURL} from "node:url";
import path from "node:path";

test("B real entry and its module graph do not depend on historical UI controllers or styles",async()=>{
  const root=fileURLToPath(new URL("../",import.meta.url));
  const visited=new Set();
  const inspect=async(file)=>{
    const rel=path.relative(root,file).replaceAll("\\","/");
    assert.ok(!rel.startsWith("../")&&!/^(app|app-a|prototype)\//.test(rel),rel);
    if(visited.has(rel))return;visited.add(rel);
    const source=await readFile(file,"utf8");
    if(rel.startsWith("src/"))assert.ok(!/\bdocument\s*\.\s*(getElementById|querySelector|querySelectorAll)\s*\(/.test(source),rel+" must not address view DOM");
    const imports=rel.endsWith(".html")?[...source.matchAll(/(?:src|href)="([^"]+\.(?:mjs|css))"/g)]:
      rel.endsWith(".css")?[...source.matchAll(/@import\s+(?:url\()?["']([^"']+)["']/g)]:
      [...source.matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["']([^"']+)["']/g)];
    for(const match of imports)if(match[1].startsWith(".")||rel.endsWith(".html")){
      const next=new URL(match[1],pathToFileURL(file));if(next.protocol==="file:"&&/\.(mjs|js|css)$/.test(next.pathname))await inspect(fileURLToPath(next));
    }
  };
  await inspect(path.join(root,"app-b/index.html"));
  for(const required of ["app-b/main.mjs","app-b/workspace.mjs","app-b/workspace.css","src/audition/engine.mjs","src/audition/browser-backend.mjs"])
    assert.ok(visited.has(required),required+" must be reachable from actual entry");
});
