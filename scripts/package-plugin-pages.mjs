import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const [pluginId] = process.argv.slice(2);
const source = fileURLToPath(new URL(`../examples/${pluginId}/`, import.meta.url));
const output = fileURLToPath(new URL(`../src-tauri/target/plugin-examples/${pluginId}/`, import.meta.url));
const manifest = JSON.parse(await readFile(path.join(source, 'plugin.json'), 'utf8'));
const pages = [[manifest.main, 'main.js']];
if (manifest.settingsPage) pages.push([manifest.settingsPage, 'settings.js']);
await mkdir(output, { recursive: true });
const css = await readFile(path.join(source, 'style.css'), 'utf8');

// The sandboxed WebView2 frame can render the HTML even when requests to
// panelpkg.localhost fail. Keep both installed pages self-contained.
for (const [page, entry] of pages) {
  const result = await build({
    root: source,
    configFile: false,
    build: {
      write: false, minify: false,
      lib: { entry: path.join(source, entry), name: 'ToolsPanelPlugin', formats: ['iife'] },
    },
  });
  const [{ output: [chunk] }] = result;
  const template = await readFile(path.join(source, page), 'utf8');
  const styleTag = '<link rel="stylesheet" href="style.css">';
  const scriptTag = '<script type="module" src="' + entry + '"></script>';
  if (!template.includes(styleTag) || !template.includes(scriptTag)) throw new Error('检查入口资源：' + page);
  const html = template
    .replace(styleTag, () => '<style>' + css + '</style>')
    .replace(scriptTag, () => '<script type="module">' + chunk.code.replace(/<\/script/gi, '<\\/script') + '</script>');
  await writeFile(path.join(output, page), html);
}
await copyFile(path.join(source, 'plugin.json'), path.join(output, 'plugin.json'));
const { icon } = manifest;
await mkdir(path.dirname(path.join(output, icon)), { recursive: true });
await copyFile(path.join(source, icon), path.join(output, icon));
execFileSync(process.execPath, ['scripts/package-plugin.mjs', output, 'plugin.json', ...pages.map(([page]) => page), icon],
  { stdio: 'inherit' });
