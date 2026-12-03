// Render our editable SVG into the PNG needed by Electron's native tray.
import { _electron as electron } from 'playwright';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
const temporary = mkdtempSync(path.join(tmpdir(), 'voxtux-icon-'));
const main = path.join(temporary, 'render.cjs');
writeFileSync(main, `const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(temporary)});
app.whenReady().then(async()=>{global.iconWindow=new BrowserWindow({width:256,height:256,show:false,frame:false,transparent:true,webPreferences:{sandbox:true}}); await global.iconWindow.loadFile(${JSON.stringify(path.join(root, 'assets/icon.svg'))});});`);
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron'), args: [main], env });
  const window = await app.firstWindow();
  await window.locator('svg').waitFor({ state: 'attached' });
  const png = await window.evaluate(async () => {
    const svg = new XMLSerializer().serializeToString(document.documentElement);
    const image = new Image();
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await image.decode();
    const canvas = document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
    canvas.width = canvas.height = 256;
    canvas.getContext('2d').drawImage(image, 0, 0, 256, 256);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  writeFileSync(path.join(root, 'assets/icon.png'), Buffer.from(png, 'base64'));
  console.log('Generated assets/icon.png from assets/icon.svg');
} finally { if (app) await app.close(); rmSync(temporary, { recursive: true, force: true }); }
