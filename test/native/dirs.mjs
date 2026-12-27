// 実行先ごとに作業フォルダを分けます。同じフォルダでは、同時に1つしか動かせないためです。
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
const here = import.meta.dirname;
export async function configFor(name) {
  const dir = path.join(here, '..', '.tmp', `run-${name}`); await mkdir(dir, { recursive: true }); const file = path.join(dir, 'anomalyhunt.config.mjs');
  await writeFile(file, `import c from ${JSON.stringify(path.join(here, 'anomalyhunt.config.mjs'))};
const at = (p) => new URL(p, ${JSON.stringify(`file://${here}/`)}).pathname; const t = c.targets[${JSON.stringify(name)}];
export default { ...c, scenarios: at('scenarios'), targets: { ${name}: { ...t, path: at(t.path), build: at(t.build.split(' ')[0]) + ' ' + t.build.split(' ')[1] } } };\n`);
  return file;
}
if (process.argv[2]) console.log(await configFor(process.argv[2]));
