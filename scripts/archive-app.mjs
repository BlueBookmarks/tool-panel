import { copyFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const { productName, version } = JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8'));
const filename = `${productName}_${version}_${process.arch}-setup.exe`;
const destination = path.join('apps', filename);
await mkdir('apps', { recursive: true });
await copyFile(path.join('src-tauri/target/release/bundle/nsis', filename), destination);
console.log(destination);
