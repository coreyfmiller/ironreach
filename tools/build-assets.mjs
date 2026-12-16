#!/usr/bin/env node
/**
 * Runs the Blender asset build.
 *
 * Blender is not on PATH on a normal Windows install, so this looks in the
 * usual places and fails with a useful message rather than "command not found".
 * Set IRONREACH_BLENDER to override.
 *
 *   pnpm run assets            # everything
 *   pnpm run assets -- tank    # one model
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const OUT = 'src/assets/models';

const candidates = () => {
  const found = [];
  if (process.env.IRONREACH_BLENDER) found.push(process.env.IRONREACH_BLENDER);
  const roots = [
    'C:/Program Files/Blender Foundation',
    `${process.env.LOCALAPPDATA ?? ''}/Programs/Blender Foundation`,
    '/Applications/Blender.app/Contents/MacOS',
    '/usr/bin',
    '/usr/local/bin',
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    // Newest version first, so a machine with several installs uses the latest.
    const versions = readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
      .reverse();
    for (const v of versions) found.push(join(root, v, 'blender.exe'));
    found.push(join(root, 'blender'), join(root, 'Blender'));
  }
  return found;
};

const blender = candidates().find((p) => existsSync(p));
if (!blender) {
  console.error(
    'Blender not found. Install it, or set IRONREACH_BLENDER to the executable.\n' +
      'Looked in:\n  ' +
      candidates().join('\n  '),
  );
  process.exit(1);
}

const only = process.argv.slice(2).join(',');
const args = [
  '--background',
  '--factory-startup',
  '--python',
  'tools/blender/build.py',
  '--',
  '--out',
  OUT,
];
if (only) args.push('--only', only);

console.log(`blender: ${blender}`);
const run = spawnSync(blender, args, { encoding: 'utf8' });
const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;

// Blender prints a great deal that is not about this build. Keep the tagged
// lines and anything that looks like a Python failure.
const interesting = output
  .split(/\r?\n/)
  .filter((l) => /\[ironreach\]|Error|Traceback|^\s+File "|^\s{4}\S/.test(l));
console.log(interesting.join('\n'));

const failed = /\[ironreach\] FAIL/.test(output) || run.status !== 0;
process.exit(failed ? 1 : 0);
