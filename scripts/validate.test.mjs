// (c) JFrog Ltd. (2026)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractFrontmatter,
  parseField,
  hasNonEmptyDescription,
  validateSkillDir,
  validateManifest,
  validateListing,
  validateMarketplace,
  validateMcp,
} from './validate.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

function writeSkill(root, dir, body) {
  mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, dir, 'SKILL.md'), body);
}

test('extractFrontmatter returns the block between --- fences', () => {
  assert.equal(extractFrontmatter('---\nname: x\n---\nbody'), 'name: x');
  assert.equal(extractFrontmatter('no frontmatter'), null);
});

test('parseField reads an inline scalar', () => {
  assert.equal(parseField('name: jfrog', 'name'), 'jfrog');
  assert.equal(parseField('other: y', 'name'), null);
});

test('hasNonEmptyDescription accepts inline and block scalars, rejects missing/empty', () => {
  assert.equal(hasNonEmptyDescription('description: hello'), true);
  assert.equal(hasNonEmptyDescription('description: >-\n  wrapped text'), true);
  assert.equal(hasNonEmptyDescription('name: x'), false);
  assert.equal(hasNonEmptyDescription('description:\n'), false);
  assert.equal(hasNonEmptyDescription('description: >-\n'), false);
  assert.equal(hasNonEmptyDescription('description: |\n'), false);
});

test('validateSkillDir passes a well-formed skill', () => {
  const root = mkdtempSync(join(tmpdir(), 'skills-'));
  writeSkill(root, 'jfrog', '---\nname: jfrog\ndescription: does things\n---\nbody');
  assert.deepEqual(validateSkillDir(root, 'jfrog'), []);
});

test('validateSkillDir flags a name/dir mismatch and missing description', () => {
  const root = mkdtempSync(join(tmpdir(), 'skills-'));
  writeSkill(root, 'jfrog', '---\nname: wrong\n---\nbody');
  const errors = validateSkillDir(root, 'jfrog');
  assert.ok(errors.some((e) => e.includes('name')));
  assert.ok(errors.some((e) => e.includes('description')));
});

test('validateSkillDir flags an empty block-scalar description', () => {
  const root = mkdtempSync(join(tmpdir(), 'skills-'));
  writeSkill(root, 'jfrog', '---\nname: jfrog\ndescription: >-\n---\nbody');
  const errors = validateSkillDir(root, 'jfrog');
  assert.ok(errors.some((e) => e.includes('description')));
});

test('validateManifest requires fields, the skills pointer, and accepts the mcpServers pointer', () => {
  assert.deepEqual(
    validateManifest({ name: 'jfrog', version: '0.1.0', description: 'd', skills: './skills/' }),
    []
  );
  assert.ok(validateManifest({ name: 'jfrog' }).some((e) => e.includes('version')));
  assert.deepEqual(
    validateManifest({ name: 'jfrog', version: '0.1.0', description: 'd', skills: './skills/', mcpServers: './.mcp.json' }),
    []
  );
  assert.ok(
    validateManifest({ name: 'jfrog', version: '0.1.0', description: 'd', skills: './skills/', mcpServers: './mcp.json' })
      .some((e) => e.includes('mcpServers'))
  );
});

test('validateMcp accepts direct and wrapped server maps, flags servers without url/command', () => {
  assert.deepEqual(validateMcp({ jfrog: { url: 'https://x/mcp' } }), []);
  assert.deepEqual(validateMcp({ mcp_servers: { jfrog: { url: 'https://x/mcp' } } }), []);
  assert.deepEqual(validateMcp({ local: { command: 'node', args: ['s.js'] } }), []);
  assert.ok(validateMcp({}).some((e) => e.includes('no MCP servers')));
  assert.ok(validateMcp({ jfrog: {} }).some((e) => e.includes('url') && e.includes('command')));
});

test('APR SessionStart hook is the Codex plugin command with a 4000-token context limit', () => {
  assert.equal(existsSync(join(repoRoot, 'plugin.json')), false);
  const hooks = JSON.parse(readFileSync(join(repoRoot, 'hooks/hooks.json'), 'utf8'));
  const cmd = hooks.hooks.SessionStart[0].hooks[0];
  assert.equal(
    cmd.command,
    'node "${PLUGIN_ROOT}/modules/codex-session-start.mjs" package-resolution',
  );
  assert.equal(cmd.type, 'command');
  assert.equal(cmd.timeout, 7);
  assert.equal(cmd.additionalContextLimit, 4000);
  const manifest = JSON.parse(readFileSync(join(repoRoot, '.codex-plugin/plugin.json'), 'utf8'));
  assert.equal(manifest.hooks, './hooks/hooks.json');
  assert.ok(manifest.keywords.includes('package-resolution'));
  assert.ok(existsSync(join(repoRoot, 'modules/codex-session-start.mjs')));
});

test('validateMarketplace requires a local source with a ./ path', () => {
  assert.deepEqual(
    validateMarketplace({ name: 'm', plugins: [{ name: 'jfrog', source: { source: 'local', path: './' } }] }),
    []
  );
  assert.ok(
    validateMarketplace({ name: 'm', plugins: [{ name: 'jfrog', source: { source: 'remote', path: 'x' } }] })
      .some((e) => e.includes('local'))
  );
});

test('validateListing accepts the shipped manifest', () => {
  const manifest = JSON.parse(readFileSync(join(repoRoot, '.codex-plugin/plugin.json'), 'utf8'));
  assert.deepEqual(validateListing(manifest, repoRoot), []);
});

test('validateListing flags paths Codex would silently ignore', () => {
  const errors = validateListing(
    {
      interface: { logo: 'assets/logo.svg', composerIcon: './assets/missing.svg' },
      extensions: { 'com.openai': { onboardingSkill: './skills/missing/SKILL.md' } },
    },
    repoRoot
  );
  assert.equal(errors.length, 3);
});

test('validateListing flags text over the directory limits', () => {
  const errors = validateListing(
    { interface: { shortDescription: 'x'.repeat(31), defaultPrompt: ['a', 'b', 'c', 'x'.repeat(129)] } },
    repoRoot
  );
  assert.equal(errors.length, 3);
});
