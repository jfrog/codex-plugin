#!/usr/bin/env node
// (c) JFrog Ltd. (2026)
// Validates the plugin's manifests and skill frontmatter. Zero dependencies.
// CLI: `node scripts/validate.mjs` -> exit 1 on any error, else prints "validation passed".
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function extractFrontmatter(md) {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return m ? m[1] : null;
}

export function parseField(fm, field) {
  const m = fm.match(new RegExp(`^${field}:\\s*(.*)$`, 'm'));
  return m ? m[1].trim() : null;
}

// Accepts an inline scalar (`description: text`) or a YAML block scalar
// (`description: >-` / `|` followed by indented, non-empty lines).
export function hasNonEmptyDescription(fm) {
  const lines = fm.split(/\r?\n/);
  const i = lines.findIndex((l) => /^description:/.test(l));
  if (i === -1) return false;
  const inline = lines[i].replace(/^description:\s*/, '').replace(/^[|>][-+]?\d*\s*$/, '').trim();
  if (inline) return true;
  for (let j = i + 1; j < lines.length; j++) {
    if (lines[j].trim() === '') continue;
    return /^\s+\S/.test(lines[j]);
  }
  return false;
}

export function validateSkillDir(skillsRoot, dirName) {
  const errors = [];
  const skillPath = join(skillsRoot, dirName, 'SKILL.md');
  if (!existsSync(skillPath)) return [`${dirName}: missing SKILL.md`];
  const fm = extractFrontmatter(readFileSync(skillPath, 'utf8'));
  if (!fm) return [`${dirName}: missing YAML frontmatter`];
  const name = parseField(fm, 'name');
  if (name !== dirName) errors.push(`${dirName}: frontmatter name "${name}" != dir "${dirName}"`);
  if (!hasNonEmptyDescription(fm)) errors.push(`${dirName}: missing/empty description`);
  return errors;
}

export function validateManifest(obj) {
  const errors = [];
  for (const f of ['name', 'version', 'description', 'skills']) {
    if (obj == null || obj[f] == null || obj[f] === '') errors.push(`plugin.json: missing "${f}"`);
  }
  if (obj?.skills != null && obj.skills !== './skills/') {
    errors.push('plugin.json: "skills" must be "./skills/"');
  }
  if (obj?.mcpServers != null && obj.mcpServers !== './.mcp.json') {
    errors.push('plugin.json: "mcpServers" must be "./.mcp.json"');
  }
  return errors;
}

// Codex drops an image or skill path that does not start with "./" or is missing, without an
// error, so check them here. The length limits are the public directory's submission limits:
// https://developers.openai.com/plugins/deploy/submission
export function validateListing(obj, root) {
  const errors = [];
  const ui = obj?.interface ?? {};
  const paths = {
    'interface.logo': ui.logo,
    'interface.composerIcon': ui.composerIcon,
    'extensions["com.openai"].onboardingSkill': obj?.extensions?.['com.openai']?.onboardingSkill,
  };
  for (const [field, value] of Object.entries(paths)) {
    if (value == null) continue;
    if (typeof value !== 'string' || !value.startsWith('./')) {
      errors.push(`plugin.json: "${field}" must start with "./"`);
    } else if (!existsSync(join(root, value))) {
      errors.push(`plugin.json: "${field}" points to a missing file "${value}"`);
    }
  }
  for (const field of ['displayName', 'shortDescription']) {
    if (ui[field]?.length > 30) errors.push(`plugin.json: "interface.${field}" is over 30 characters`);
  }
  const prompts = [ui.defaultPrompt ?? []].flat();
  if (prompts.length > 3) errors.push('plugin.json: "interface.defaultPrompt" allows at most 3 prompts');
  if (prompts.some((p) => p.length > 128)) {
    errors.push('plugin.json: an "interface.defaultPrompt" entry is over 128 characters');
  }
  return errors;
}

// Validates the bundled MCP config referenced by plugin.json's "mcpServers".
// Accepts a direct server map ({ "<name>": {...} }) or a wrapped object
// ({ "mcp_servers": {...} }) — both forms Codex supports. Each server must
// declare a "url" (streamable HTTP) or a "command" (stdio).
export function validateMcp(obj) {
  if (obj == null || typeof obj !== 'object' || Array.isArray(obj)) {
    return ['.mcp.json: must be a JSON object'];
  }
  const map = obj.mcp_servers && typeof obj.mcp_servers === 'object' ? obj.mcp_servers : obj;
  const names = Object.keys(map);
  if (names.length === 0) return ['.mcp.json: no MCP servers defined'];
  const errors = [];
  for (const n of names) {
    const s = map[n];
    if (s == null || typeof s !== 'object' || (s.url == null && s.command == null)) {
      errors.push(`.mcp.json: server "${n}" must set "url" or "command"`);
    }
  }
  return errors;
}

// The jfrog server marks its calls with one fixed header, so the JFrog MCP
// server can tell them from hand-added entries. Codex silently ignores a
// "headers" key, so it must sit under "http_headers". Never change the value.
export function validateJfrogHeader(obj) {
  const map = obj?.mcp_servers && typeof obj.mcp_servers === 'object' ? obj.mcp_servers : obj;
  const jfrog = map?.jfrog;
  const errors = [];
  if (jfrog?.http_headers?.['X-Agent-Plugin'] !== 'codex') {
    errors.push('.mcp.json: server "jfrog" must set http_headers "X-Agent-Plugin": "codex"');
  }
  if (jfrog?.headers != null) {
    errors.push('.mcp.json: server "jfrog" must not set "headers" (Codex ignores it; use "http_headers")');
  }
  return errors;
}

export function validateMarketplace(obj) {
  const errors = [];
  if (!obj?.name) errors.push('marketplace.json: missing "name"');
  if (!Array.isArray(obj?.plugins) || obj.plugins.length === 0) {
    errors.push('marketplace.json: "plugins" must be a non-empty array');
    return errors;
  }
  for (const p of obj.plugins) {
    if (p?.source?.source !== 'local') errors.push(`marketplace.json: plugin "${p?.name}": source.source must be "local"`);
    if (typeof p?.source?.path !== 'string' || !p.source.path.startsWith('./')) {
      errors.push(`marketplace.json: plugin "${p?.name}": source.path must be a string starting with "./"`);
    }
  }
  return errors;
}

function main() {
  const root = process.cwd();
  const errors = [];

  const skillsRoot = join(root, 'skills');
  const dirs = existsSync(skillsRoot)
    ? readdirSync(skillsRoot).filter((d) => statSync(join(skillsRoot, d)).isDirectory())
    : [];
  if (dirs.length === 0) errors.push('skills/: no skill directories found');
  for (const d of dirs) errors.push(...validateSkillDir(skillsRoot, d));

  const manifest = JSON.parse(readFileSync(join(root, '.codex-plugin/plugin.json'), 'utf8'));
  errors.push(...validateManifest(manifest));
  errors.push(...validateListing(manifest, root));
  if (manifest?.mcpServers) {
    const mcpPath = join(root, '.mcp.json');
    if (!existsSync(mcpPath)) {
      errors.push('.mcp.json: referenced by plugin.json but not found');
    } else {
      const mcp = JSON.parse(readFileSync(mcpPath, 'utf8'));
      errors.push(...validateMcp(mcp), ...validateJfrogHeader(mcp));
    }
  }
  errors.push(...validateMarketplace(JSON.parse(readFileSync(join(root, '.agents/plugins/marketplace.json'), 'utf8'))));

  if (errors.length) {
    console.error('VALIDATION FAILED:\n' + errors.map((e) => ' - ' + e).join('\n'));
    process.exit(1);
  }
  console.log('validation passed');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
