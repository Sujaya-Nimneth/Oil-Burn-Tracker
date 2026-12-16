// Inspect the index so unstaged edits cannot hide a credential from the hook.
const { execFileSync, spawnSync } = require('node:child_process');
const tracked = execFileSync('git', ['ls-files', '-z'], {
  encoding: 'utf8'
}).split('\0');
const unsafe = tracked.filter((name) => /(^|\/)\.dev\.vars(\.|$)/.test(name));
if (tracked.includes('.env.example')) {
  const template = execFileSync('git', ['show', ':.env.example'], {
    encoding: 'utf8'
  });
  if (
    template
      .split(/\r?\n/)
      .some((line) => /^\s*(?:export\s+)?\w+\s*=\s*\S/.test(line))
  )
    unsafe.push('.env.example');
}
const patterns = [
  'gh[pousr]_[a-zA-Z0-9]{36,}',
  'github_pat_[a-zA-Z0-9_]{80,}',
  'BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----',
  'AKIA[A-Z0-9]{16}',
  'FIRMS_MAP_KEY[[:space:]]*[:=][[:space:]]*["\x27]?[a-zA-Z0-9]{32}'
];
const result = spawnSync(
  'git',
  ['grep', '--cached', '-IlE', '-e', patterns.join('|'), '--'],
  { encoding: 'utf8' }
);
if (result.error || ![0, 1].includes(result.status))
  throw result.error || new Error(result.stderr);
if (result.status === 0) unsafe.push(...result.stdout.trim().split('\n'));
if (unsafe.length) {
  console.error(
    'Possible credentials in tracked files:',
    [...new Set(unsafe)].join(', ')
  );
  process.exitCode = 1;
}
