const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function desktopEntry(root, background = false, container = false) {
  if (/[\r\n\0=%]/.test(root)) throw new Error('Desktop entry paths cannot contain a newline, NUL, equal sign, or percent sign. Move the checkout to a simpler path.');
  // Desktop Entry Exec parsing has two escape layers; it is not a shell command.
  const executable = path.join(root, container ? 'voxtux-container' : 'voxtux').replace(/%/g, '%%').replace(/[\\"`$]/g, char => '\\' + char).replace(/\\/g, '\\\\');
  const icon = path.join(root, 'assets/icon.png').replace(/\\/g, '\\\\');
  return `[Desktop Entry]\nType=Application\nName=VoxTux\nComment=Offline voice dictation for Linux\nExec="${executable}"${background ? ' --background' : ''}\nIcon=${icon}\nTerminal=false\nCategories=AudioVideo;Audio;Utility;\nStartupNotify=false\n`;
}
function install({ root = path.resolve(__dirname, '..'), data = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'), config = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), autostart = false, container = false } = {}) {
  const launcher = fs.statSync(path.join(root, container ? 'voxtux-container' : 'voxtux'));
  if (!launcher.isFile() || !(launcher.mode & 0o111)) throw new Error('The voxtux launcher must be an executable file.');
  fs.accessSync(path.join(root, 'assets/icon.png'));
  const files = [[path.join(data, 'applications/voxtux.desktop'), false]];
  if (autostart) files.push([path.join(config, 'autostart/voxtux.desktop'), true]);
  for (const [file, background] of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, desktopEntry(root, background, container), { mode: 0o644 });
  }
  return files.map(([file]) => file);
}
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.some(arg => !['--autostart', '--container'].includes(arg))) throw new Error('Usage: npm run install:desktop -- [--autostart] [--container]');
  for (const file of install({ autostart: args.includes('--autostart'), container: args.includes('--container') })) console.log(`Installed ${file}`);
  console.log('Run this command again after moving the checkout. Autostart is enabled only with --autostart.');
}
module.exports = { desktopEntry, install };
