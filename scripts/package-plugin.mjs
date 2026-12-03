import { execFileSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const [source, ...files] = process.argv.slice(2);
const { id, version } = JSON.parse(await readFile(path.join(source, 'plugin.json'), 'utf8'));
const archive = path.resolve('plugins', `${id}-${version}.zip`);
await mkdir('plugins', { recursive: true });
execFileSync('tar.exe', ['-acf', archive, ...files], { cwd: source, stdio: 'inherit' });
console.log(archive);
