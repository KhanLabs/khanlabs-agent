const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const svgContent = fs.readFileSync(path.join(__dirname, 'icon-source.svg'), 'utf8');
const MASTER_SIZE = 256;
const sizes = [16, 32, 48, 256];

const html = `<!doctype html><html><head><style>
  html,body{margin:0;padding:0;background:transparent;overflow:hidden;}
  svg{display:block;width:${MASTER_SIZE}px;height:${MASTER_SIZE}px;}
</style></head><body>${svgContent}</body></html>`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: MASTER_SIZE,
    height: MASTER_SIZE,
    x: -3000,
    y: -3000,
    frame: false,
    show: false,
    transparent: true,
    resizable: false,
    webPreferences: { offscreen: false },
  });

  const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
  await win.loadURL(dataUrl);
  await new Promise((r) => setTimeout(r, 400));
  const masterImage = await win.webContents.capturePage();
  win.destroy();

  const results = {};
  for (const size of sizes) {
    results[size] = size === MASTER_SIZE
      ? masterImage.toPNG()
      : masterImage.resize({ width: size, height: size, quality: 'best' }).toPNG();
  }

  fs.writeFileSync(path.join(__dirname, 'icon.png'), results[256]);

  const headerSize = 6;
  const dirEntrySize = 16;
  let offset = headerSize + dirEntrySize * sizes.length;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);

  const dirEntries = [];
  const imageBuffers = [];
  for (const size of sizes) {
    const png = results[size];
    const entry = Buffer.alloc(dirEntrySize);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    dirEntries.push(entry);
    imageBuffers.push(png);
  }

  fs.writeFileSync(path.join(__dirname, 'icon.ico'), Buffer.concat([header, ...dirEntries, ...imageBuffers]));

  console.log('OK: wrote build/icon.png and build/icon.ico');
  app.quit();
});
