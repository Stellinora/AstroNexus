// Launcher used by the self-extracting installer (7zSD.sfx).
//
// The SFX stub runs `node\node.exe bootstrap.cjs` from its extraction directory. Windows
// PowerShell is then started by absolute path (derived from SystemRoot) so the installer
// works regardless of the system drive, PATH or registry policy. This file does not contain
// credentials and does not log environment values.
'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const here = __dirname;
const installer = path.join(here, 'install.ps1');
const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const args = [
  '-NoProfile',
  '-ExecutionPolicy',
  'Bypass',
  '-File',
  installer,
  ...process.argv.slice(2),
];

const child = spawnSync(powershell, args, {
  stdio: 'inherit',
  windowsHide: true,
});

if (child.error) {
  process.stderr.write(`Unable to start PowerShell: ${child.error.message}\n`);
  process.exit(1);
}
process.exit(child.status === null ? 1 : child.status);
