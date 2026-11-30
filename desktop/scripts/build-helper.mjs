// Builds the Windows helper with the C# compiler that ships with .NET Framework 4.8 (part of Windows 10 and 11).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const windir = process.env.WINDIR ?? 'C:\\Windows';
const csc = join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const gac = join(windir, 'Microsoft.NET', 'assembly', 'GAC_MSIL');
const ref = (name) => join(gac, name, 'v4.0_4.0.0.0__31bf3856ad364e35', `${name}.dll`);
const refs = ['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'].map(ref);

if (process.platform !== 'win32') {
  console.log('Skipping the Windows helper: not on Windows.');
  process.exit(0);
}
for (const file of [csc, ...refs]) {
  if (!existsSync(file)) {
    console.error(`Missing ${file}. FloatAI needs .NET Framework 4.8 to build its helper.`);
    process.exit(1);
  }
}
const outDir = join(root, 'out', 'helper');
mkdirSync(outDir, { recursive: true });
execFileSync(csc, [
  '/nologo', '/noconfig', '/reference:System.dll', '/reference:System.Core.dll', `/reference:${join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'System.Web.Extensions.dll')}`, '/optimize+', '/target:exe', '/platform:anycpu', '/warn:4', '/warnaserror+',
  `/out:${join(outDir, 'FloatAIHelper.exe')}`,
  ...refs.map((r) => `/reference:${r}`),
  ...readdirSync(join(root, 'src', 'platform', 'windows', 'helper')).filter((f) => f.endsWith('.cs')).sort().map((f) => join(root, 'src', 'platform', 'windows', 'helper', f)),
], { stdio: 'inherit' });
console.log('Built out/helper/FloatAIHelper.exe');
