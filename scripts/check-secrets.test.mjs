import { it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

it('checks staged credential files, template values and tokens without printing secrets', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'obt-index-'));
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (key.startsWith('GIT_')) delete env[key];
  const git = (...args) => execFileSync('git', args, { cwd, env });
  const check = () =>
    spawnSync(process.execPath, [resolve('scripts/check-secrets.js')], {
      cwd,
      env,
      encoding: 'utf8'
    });
  try {
    git('init', '-q');
    writeFileSync(join(cwd, '.env.example'), 'GITHUB_TOKEN=\n');
    git('add', '-f', '.env.example');
    expect(check().status).toBe(0);
    const token = 'ghp_' + 'x'.repeat(36);
    for (const [file, content] of [
      ['.dev.vars.preview', ''],
      ['.env.example', 'GITHUB_TOKEN=value'],
      ['example.js', token]
    ]) {
      writeFileSync(join(cwd, file), content);
      git('add', '-f', file);
      writeFileSync(join(cwd, file), '');
      const result = check();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(file);
      expect(result.stderr).not.toContain(token);
      git('rm', '--cached', '-f', file);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
