import { copyFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const destDir = join(root, 'dist', 'renderer');
mkdirSync(destDir, { recursive: true });

copyFileSync(join(root, 'src', 'renderer', 'index.html'), join(destDir, 'index.html'));
console.log('copied renderer/index.html -> dist/renderer/index.html');

copyFileSync(join(root, 'build', 'icon.png'), join(destDir, 'icon.png'));
console.log('copied build/icon.png -> dist/renderer/icon.png');
