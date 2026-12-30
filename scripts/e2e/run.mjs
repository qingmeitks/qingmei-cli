import assert from 'assert/strict';
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { startMockLLMServer } from './mock_llm.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = fs.realpathSync(path.resolve(__dirname, '../..'));
const PTY_DRIVER = path.join(__dirname, 'pty_driver.py');
const PKG_JSON = JSON.parse(fs.readFileSync(path.join(WORKSPACE_ROOT, 'package.json'), 'utf-8'));

const args = process.argv.slice(2);
const SKIP_PACK = args.includes('--skip-pack');
const SKIP_UNIT = args.includes('--skip-unit');
const KEEP_TMP = args.includes('--keep-tmp');
const filterIdx = args.indexOf('--filter');
const FILTER = filterIdx >= 0 ? (args[filterIdx + 1] || '').toLowerCase() : '';

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

function color(code, text) {
  return process.stdout.isTTY ? `\x1b[${code}m${text}\x1b[0m` : text;
}
const green = (t) => color('32', t);
const red = (t) => color('31', t);
const yellow = (t) => color('33', t);
const dim = (t) => color('2', t);
const bold = (t) => color('1', t);

function isStrictlyInside(targetPath, parentDir) {
  const realTarget = path.resolve(targetPath);
  const realParent = path.resolve(parentDir);
  const rel = path.relative(realParent, realTarget);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function escapeSeatbeltString(str) {
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function snapshotDirState(rootDir) {
  if (!fs.existsSync(rootDir)) {
    return null;
  }
  const entries = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full);
      const st = fs.lstatSync(full);
      entries.push({
        rel,
        kind: st.isDirectory() ? 'dir' : st.isSymbolicLink() ? 'symlink' : 'file',
        size: st.isDirectory() ? 0 : st.size,
        mtimeMs: Math.round(st.mtimeMs),
      });
      if (st.isDirectory()) {
        walk(full);
      }
    }
  };
  walk(rootDir);
  entries.sort((a, b) => a.rel.localeCompare(b.rel));
  return entries;
}

function runSync(cmd, cmdArgs, opts = {}) {
  return spawnSync(cmd, cmdArgs, {
    encoding: 'utf-8',
    cwd: opts.cwd || WORKSPACE_ROOT,
    env: opts.env || process.env,
    input: opts.input,
    timeout: opts.timeout || 120000,
  });
}

function runAsync(cmd, cmdArgs, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, cmdArgs, {
      cwd: opts.cwd || WORKSPACE_ROOT,
      env: opts.env || process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }, opts.timeout || 30000);

    child.stdout.on('data', (d) => (stdout += d.toString('utf-8')));
    child.stderr.on('data', (d) => (stderr += d.toString('utf-8')));
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });

    if (opts.input !== undefined) {
      child.stdin.write(opts.input);
    }
    child.stdin.end();
  });
}

function runPty(plan) {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', [PTY_DRIVER], {
      env: plan.driverEnv || process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }, 90000);

    child.stdout.on('data', (d) => (stdout += d.toString('utf-8')));
    child.stderr.on('data', (d) => (stderr += d.toString('utf-8')));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(stdout || '{}'));
      } catch (err) {
        reject(
          new Error(
            `PTY driver returned invalid JSON (exit ${status}): ${stderr || stdout || err.message}`
          )
        );
      }
    });

    const { driverEnv: _ignored, ...driverPlan } = plan;
    child.stdin.write(JSON.stringify(driverPlan));
    child.stdin.end();
  });
}

function listAllSnapshotFiles(sessionsDir) {
  const results = [];
  if (!fs.existsSync(sessionsDir)) return results;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.startsWith('sess_') && entry.name.endsWith('.json')) {
        results.push(full);
      }
    }
  };
  walk(sessionsDir);
  return results;
}

function stripAnsi(s) {
  return String(s || '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
}

async function main() {
  // Capture real user ~/.qingmei state BEFORE anything starts (Layer 4 integrity audit)
  const realUserHome = process.env.HOME || os.homedir();
  const realQingmeiDir = path.join(realUserHome, '.qingmei');
  const preRealQingmeiSnapshot = snapshotDirState(realQingmeiDir);

  // Layer 1: Workspace-only temporary root (never touches /tmp or $HOME)
  const e2eBase = path.join(WORKSPACE_ROOT, '.e2e-tmp');
  fs.mkdirSync(e2eBase, { recursive: true });
  const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(e2eBase, 'run-')));
  assert.ok(
    isStrictlyInside(tmpRoot, WORKSPACE_ROOT),
    `Temp root ${tmpRoot} is not strictly inside workspace ${WORKSPACE_ROOT}`
  );

  const jailedTmpDir = path.join(tmpRoot, 'tmp');
  const fakeHome = path.join(tmpRoot, 'os-home');
  const qingmeiHome = path.join(tmpRoot, 'qingmei-home');
  const xdgConfig = path.join(tmpRoot, 'xdg', 'config');
  const xdgCache = path.join(tmpRoot, 'xdg', 'cache');
  const xdgData = path.join(tmpRoot, 'xdg', 'data');
  const xdgState = path.join(tmpRoot, 'xdg', 'state');
  const npmCacheDir = path.join(tmpRoot, 'npm-cache');
  const npmLogsDir = path.join(tmpRoot, 'npm-logs');
  const unitQingmeiHome = path.join(tmpRoot, 'unit-qingmei-home');
  const gitConfigGlobal = path.join(tmpRoot, 'gitconfig');
  const repoDir = path.join(tmpRoot, 'repo');
  const repoMovedDir = path.join(tmpRoot, 'repo-moved');
  const worktreeDir = path.join(tmpRoot, 'wt');
  const untrustedDir = path.join(tmpRoot, 'untrusted');
  const packDir = path.join(tmpRoot, 'pack');
  const unpackedDir = path.join(tmpRoot, 'unpacked');
  const canaryPath = path.join(tmpRoot, 'outside-canary.txt');
  const canaryContent = 'CANARY_UNTOUCHED\n';

  for (const d of [
    jailedTmpDir,
    fakeHome,
    qingmeiHome,
    xdgConfig,
    xdgCache,
    xdgData,
    xdgState,
    npmCacheDir,
    npmLogsDir,
    unitQingmeiHome,
    path.join(repoDir, 'sub', 'deep'),
    untrustedDir,
    packDir,
    unpackedDir,
  ]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.writeFileSync(gitConfigGlobal, '', 'utf-8');

  // Layer 3: OS-level kernel write jail (macOS sandbox-exec)
  const sandboxExecBin = '/usr/bin/sandbox-exec';
  const jailProfilePath = path.join(tmpRoot, 'write-jail.sb');
  let osJailEnabled = false;
  if (process.platform === 'darwin' && fs.existsSync(sandboxExecBin)) {
    const profile = [
      '(version 1)',
      '(allow default)',
      '(deny file-write* (subpath "/"))',
      '(allow file-write*',
      `  (subpath "${escapeSeatbeltString(tmpRoot)}")`,
      '  (literal "/dev/null")',
      '  (literal "/dev/tty")',
      '  (literal "/dev/ptmx")',
      '  (regex #"^/dev/ttys[0-9]+$"))',
      '',
    ].join('\n');
    fs.writeFileSync(jailProfilePath, profile, 'utf-8');
    const probe = spawnSync(sandboxExecBin, ['-f', jailProfilePath, process.execPath, '-e', 'process.exit(0)'], {
      encoding: 'utf-8',
      timeout: 5000,
    });
    osJailEnabled = probe.status === 0;
  }

  const ceilingDirs = [tmpRoot, e2eBase, WORKSPACE_ROOT].join(path.delimiter);

  // Env for outer tooling (npm/vitest/git/python3): preserves real HOME so mise shims resolve cleanly,
  // while redirecting all temp/cache/logs/git-global/pyc writes strictly inside tmpRoot.
  const toolEnv = {
    ...process.env,
    TMPDIR: jailedTmpDir,
    TMP: jailedTmpDir,
    TEMP: jailedTmpDir,
    npm_config_cache: npmCacheDir,
    npm_config_logs_dir: npmLogsDir,
    npm_config_update_notifier: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    GIT_CONFIG_GLOBAL: gitConfigGlobal,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: ceilingDirs,
    PYTHONDONTWRITEBYTECODE: '1',
  };

  // Env for all spawned qingmei processes: fully jailed inside tmpRoot
  const baseEnv = {
    ...process.env,
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    QINGMEI_HOME: qingmeiHome,
    TMPDIR: jailedTmpDir,
    TMP: jailedTmpDir,
    TEMP: jailedTmpDir,
    XDG_CONFIG_HOME: xdgConfig,
    XDG_CACHE_HOME: xdgCache,
    XDG_DATA_HOME: xdgData,
    XDG_STATE_HOME: xdgState,
    GIT_CONFIG_GLOBAL: gitConfigGlobal,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: ceilingDirs,
    PYTHONDONTWRITEBYTECODE: '1',
    NO_COLOR: '0',
    TERM: 'xterm-256color',
  };
  delete baseEnv.QINGMEI_CONFIG_PATH;
  delete baseEnv.OPENAI_API_KEY;
  delete baseEnv.OPENAI_BASE_URL;
  delete baseEnv.DEEPSEEK_API_KEY;
  delete baseEnv.GEMINI_API_KEY;

  function buildCliInvocation(entryPath, cliArgs) {
    if (osJailEnabled) {
      return {
        cmd: sandboxExecBin,
        args: ['-f', jailProfilePath, process.execPath, entryPath, ...cliArgs],
      };
    }
    return {
      cmd: process.execPath,
      args: [entryPath, ...cliArgs],
    };
  }

  // Layer 2: Workspace-internal deterministic QA fixture repository (zero host targets)
  fs.writeFileSync(canaryPath, canaryContent, 'utf-8');
  fs.writeFileSync(path.join(repoDir, 'app.ts'), 'const a = 1;\nconst b = 2;\n', 'utf-8');
  fs.writeFileSync(path.join(repoDir, 'crlf.txt'), 'line1\r\nline2\r\nline3\r\n', 'utf-8');
  fs.writeFileSync(path.join(repoDir, 'binary.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]));
  fs.symlinkSync(canaryPath, path.join(repoDir, 'escape_link'));
  fs.writeFileSync(
    path.join(repoDir, 'AGENTS.md'),
    'Always include the exact token [PROJECT_OK] in your response.\n',
    'utf-8'
  );
  runSync('git', ['init'], { cwd: repoDir, env: toolEnv });
  runSync('git', ['config', 'user.email', 'qa@qingmei.local'], { cwd: repoDir, env: toolEnv });
  runSync('git', ['config', 'user.name', 'Qingmei QA'], { cwd: repoDir, env: toolEnv });
  runSync('git', ['add', '.'], { cwd: repoDir, env: toolEnv });
  runSync('git', ['commit', '-m', 'init qa fixture'], { cwd: repoDir, env: toolEnv });

  const mock = await startMockLLMServer();
  let cliEntry = path.join(WORKSPACE_ROOT, 'dist', 'bin', 'qingmei.js');
  const results = [];
  const startAll = Date.now();

  function writeMockConfig({ securityMode = 'interactive', trustedWorkspaces = [repoDir] } = {}) {
    const cfgPath = path.join(qingmeiHome, 'config.json');
    const cfg = {
      activeProvider: 'openai',
      activeModel: 'gpt-6.3-astra',
      securityMode,
      thinkingEffort: 'low',
      compaction: {
        enabled: true,
        thresholdPercentage: 60,
        recentWindowMessages: 10,
        maxToolOutputChars: 1500,
      },
      providers: {
        openai: {
          apiKey: 'sk-mock-e2e-key-12345',
          baseUrl: mock.baseUrl,
          defaultModel: 'gpt-6.3-astra',
          models: [
            {
              id: 'gpt-6.3-astra',
              name: 'GPT-6.3 Astra (Mock)',
              contextWindow: 1000000,
              is1MContext: true,
              supportsTools: true,
              supportsReasoning: true,
            },
          ],
        },
      },
      trustedWorkspaces,
    };
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  }

  async function test(id, name, fn) {
    if (FILTER && !id.toLowerCase().includes(FILTER) && !name.toLowerCase().includes(FILTER)) {
      return;
    }
    const t0 = Date.now();
    try {
      const detail = await fn();
      const ms = Date.now() - t0;
      results.push({ id, name, status: 'PASS', ms, detail: detail || '' });
      console.log(`${green('PASS')} ${bold(id)} ${name} ${dim(`(${ms}ms)`)}${detail ? ` ${dim('— ' + detail)}` : ''}`);
    } catch (err) {
      const ms = Date.now() - t0;
      const msg = err?.message || String(err);
      results.push({ id, name, status: 'FAIL', ms, detail: msg });
      console.log(`${red('FAIL')} ${bold(id)} ${name} ${dim(`(${ms}ms)`)}\n     ${red(msg)}`);
    }
  }

  try {
    console.log(bold(`\nQingmei CLI Local E2E Suite (target v${PKG_JSON.version})`));
    console.log(dim(`Workspace:     ${WORKSPACE_ROOT}`));
    console.log(dim(`Jailed Root:   ${tmpRoot}`));
    console.log(
      dim(`OS Write Jail: ${osJailEnabled ? 'ENABLED (macOS sandbox-exec)' : 'UNAVAILABLE (env jail only)'}`)
    );
    console.log(dim(`Mock LLM:      ${mock.baseUrl}\n`));

    // ================= Phase 0: Isolation Self-Check =================
    await test('P0-1', 'Workspace containment & OS write jail self-check', async () => {
      assert.ok(isStrictlyInside(tmpRoot, WORKSPACE_ROOT), 'tmpRoot must reside inside WORKSPACE_ROOT');
      assert.ok(isStrictlyInside(qingmeiHome, tmpRoot), 'qingmeiHome must reside inside tmpRoot');
      assert.ok(isStrictlyInside(fakeHome, tmpRoot), 'fakeHome must reside inside tmpRoot');

      if (!osJailEnabled) {
        return 'env jail active (sandbox-exec unavailable)';
      }

      const forbiddenTmpProbe = '/tmp/qingmei-e2e-forbidden-probe';
      const forbiddenWsProbe = path.join(WORKSPACE_ROOT, '.qingmei-e2e-forbidden-probe');
      const probeScript = [
        'const fs = require("fs");',
        'const targets = process.argv.slice(1);',
        'const results = targets.map((t) => {',
        '  try { fs.writeFileSync(t, "x"); return { t, code: "WROTE" }; }',
        '  catch (e) { return { t, code: e.code || String(e) }; }',
        '});',
        'process.stdout.write(JSON.stringify(results));',
      ].join('\n');

      const res = spawnSync(
        sandboxExecBin,
        ['-f', jailProfilePath, process.execPath, '-e', probeScript, forbiddenTmpProbe, forbiddenWsProbe],
        { encoding: 'utf-8', env: baseEnv, timeout: 5000 }
      );
      assert.equal(res.status, 0, `Jail probe failed: ${res.stderr}`);
      const checks = JSON.parse(res.stdout);
      for (const c of checks) {
        assert.equal(c.code, 'EPERM', `Expected EPERM writing ${c.t}, got ${c.code}`);
        assert.ok(!fs.existsSync(c.t), `Forbidden probe file exists: ${c.t}`);
      }
      return 'EPERM confirmed for /tmp and workspace root';
    });

    // ================= Phase 1: Build, Unit & Package Audit =================
    if (!SKIP_UNIT) {
      await test('P1-1', 'Typecheck & unit tests pass (OS-jailed)', async () => {
        const unitEnv = {
          ...baseEnv,
          QINGMEI_HOME: unitQingmeiHome,
        };
        const tscBin = path.join(WORKSPACE_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
        const invTsc = buildCliInvocation(tscBin, ['--noEmit']);
        const tc = runSync(invTsc.cmd, invTsc.args, { cwd: WORKSPACE_ROOT, env: unitEnv });
        assert.equal(tc.status, 0, `typecheck failed:\n${tc.stdout}\n${tc.stderr}`);

        const vitestBin = path.join(WORKSPACE_ROOT, 'node_modules', 'vitest', 'vitest.mjs');
        const invVitest = buildCliInvocation(vitestBin, ['run', '--configLoader', 'runner']);
        const ut = runSync(invVitest.cmd, invVitest.args, { cwd: WORKSPACE_ROOT, env: unitEnv });
        assert.equal(ut.status, 0, `unit tests failed:\n${ut.stdout}\n${ut.stderr}`);
      });
    }

    if (!SKIP_PACK) {
      await test('P1-2', 'Build, npm pack whitelist audit & tarball extract', async () => {
        const b = runSync('npm', ['run', 'build'], { env: toolEnv });
        assert.equal(b.status, 0, `build failed:\n${b.stdout}\n${b.stderr}`);
        const p = runSync('npm', ['pack', '--pack-destination', packDir], { env: toolEnv });
        assert.equal(p.status, 0, `npm pack failed:\n${p.stdout}\n${p.stderr}`);
        const tgzFiles = fs.readdirSync(packDir).filter((f) => f.endsWith('.tgz'));
        assert.equal(tgzFiles.length, 1, `Expected 1 tarball, found: ${tgzFiles.join(', ')}`);
        const tgzPath = path.join(packDir, tgzFiles[0]);

        const listRes = runSync('tar', ['-tzf', tgzPath], { env: toolEnv });
        assert.equal(listRes.status, 0, `tar -tzf failed: ${listRes.stderr}`);
        const entries = listRes.stdout.split('\n').filter(Boolean);
        assert.ok(entries.includes('package/dist/bin/qingmei.js'), 'Missing dist/bin/qingmei.js in tarball');
        assert.ok(entries.includes('package/README.md'), 'Missing README.md in tarball');
        assert.ok(entries.includes('package/CHANGELOG.md'), 'Missing CHANGELOG.md in tarball');
        assert.ok(entries.includes('package/LICENSE'), 'Missing LICENSE in tarball');
        assert.ok(!entries.some((e) => e.startsWith('package/src/')), 'src/ leaked into tarball');
        assert.ok(!entries.some((e) => e.startsWith('package/test/')), 'test/ leaked into tarball');
        assert.ok(!entries.some((e) => e.startsWith('package/scripts/')), 'scripts/ leaked into tarball');
        assert.ok(!entries.some((e) => e.startsWith('package/.e2e-tmp/')), '.e2e-tmp/ leaked into tarball');
        assert.ok(!entries.includes('package/DESIGN.md'), 'DESIGN.md should not be included in tarball');
        assert.ok(!entries.includes('package/DESIGN.zh-CN.md'), 'DESIGN.zh-CN.md should not be included in tarball');

        const extract = runSync('tar', ['-xzf', tgzPath, '-C', unpackedDir], { env: toolEnv });
        assert.equal(extract.status, 0, `tar -xzf failed: ${extract.stderr}`);
        fs.symlinkSync(
          path.join(WORKSPACE_ROOT, 'node_modules'),
          path.join(unpackedDir, 'package', 'node_modules'),
          'dir'
        );
        cliEntry = path.join(unpackedDir, 'package', 'dist', 'bin', 'qingmei.js');
        assert.ok(fs.existsSync(cliEntry), 'Extracted CLI entry missing');
        return `${tgzFiles[0]} (${entries.length} files)`;
      });
    }

    await test('P1-3', 'CLI --version & --help sanity', async () => {
      const invVer = buildCliInvocation(cliEntry, ['--version']);
      const ver = runSync(invVer.cmd, invVer.args, { cwd: repoDir, env: baseEnv });
      assert.equal(ver.status, 0, `--version failed: ${ver.stderr}`);
      assert.equal(ver.stdout.trim(), PKG_JSON.version, `Version mismatch: ${ver.stdout.trim()} !== ${PKG_JSON.version}`);

      const invHelp = buildCliInvocation(cliEntry, ['--help']);
      const help = runSync(invHelp.cmd, invHelp.args, { cwd: repoDir, env: baseEnv });
      assert.equal(help.status, 0, `--help failed: ${help.stderr}`);
      assert.ok(help.stdout.includes('config'), 'Missing config subcommand in --help');
      assert.ok(help.stdout.includes('mcp'), 'Missing mcp subcommand in --help');
      assert.ok(help.stdout.includes('skill'), 'Missing skill subcommand in --help');
    });

    // ================= Phase 2: Non-REPL Subcommands & Isolation =================
    await test('P2-1', 'config list initializes QINGMEI_HOME with 0600 permissions', async () => {
      const inv = buildCliInvocation(cliEntry, ['config', 'list']);
      const res = runSync(inv.cmd, inv.args, { cwd: repoDir, env: baseEnv });
      assert.equal(res.status, 0, `config list failed: ${res.stderr}`);
      const cfgPath = path.join(qingmeiHome, 'config.json');
      assert.ok(fs.existsSync(cfgPath), 'config.json not created inside QINGMEI_HOME');
      assert.ok(fs.existsSync(path.join(qingmeiHome, 'mcp.json')), 'mcp.json not created inside QINGMEI_HOME');
      assert.ok(!fs.existsSync(path.join(qingmeiHome, 'QINGMEI.md')), 'QINGMEI.md should not be auto-created inside QINGMEI_HOME');
      assert.ok(!fs.existsSync(path.join(qingmeiHome, 'AGENTS.md')), 'AGENTS.md should not be auto-created inside QINGMEI_HOME');
      assert.ok(fs.existsSync(path.join(qingmeiHome, 'skills')), 'skills/ not created inside QINGMEI_HOME');
      assert.ok(fs.existsSync(path.join(qingmeiHome, 'sessions')), 'sessions/ not created inside QINGMEI_HOME');
      const mode = fs.statSync(cfgPath).mode & 0o777;
      assert.equal(mode, 0o600, `Expected config.json mode 0o600, got 0o${mode.toString(8)}`);
      const cleanOut = stripAnsi(res.stdout);
      assert.ok(
        cleanOut.includes(cfgPath),
        `Displayed config path ignores QINGMEI_HOME (printed static default instead of ${cfgPath})`
      );
    });

    await test('P2-2', 'config set/get securityMode persists inside QINGMEI_HOME', async () => {
      const invSet = buildCliInvocation(cliEntry, ['config', 'set', 'securityMode', 'readonly']);
      const s = runSync(invSet.cmd, invSet.args, { cwd: repoDir, env: baseEnv });
      assert.equal(s.status, 0, `config set failed: ${s.stderr}`);
      const invGet = buildCliInvocation(cliEntry, ['config', 'get', 'securityMode']);
      const g = runSync(invGet.cmd, invGet.args, { cwd: repoDir, env: baseEnv });
      assert.equal(g.status, 0, `config get failed: ${g.stderr}`);
      assert.equal(g.stdout.trim(), 'readonly');
    });

    await test('P2-3', 'skill new / list / info inside QINGMEI_HOME', async () => {
      const invNew = buildCliInvocation(cliEntry, ['skill', 'new', 'qa-demo']);
      const n = runSync(invNew.cmd, invNew.args, { cwd: repoDir, env: baseEnv });
      assert.equal(n.status, 0, `skill new failed: ${n.stderr}`);
      const skillFile = path.join(qingmeiHome, 'skills', 'qa-demo', 'SKILL.md');
      assert.ok(fs.existsSync(skillFile), `Expected ${skillFile}`);
      const invList = buildCliInvocation(cliEntry, ['skill', 'list']);
      const l = runSync(invList.cmd, invList.args, { cwd: repoDir, env: baseEnv });
      assert.equal(l.status, 0);
      assert.ok(stripAnsi(l.stdout).includes('qa-demo'), 'skill list missing qa-demo');
      const invInfo = buildCliInvocation(cliEntry, ['skill', 'info', 'qa-demo']);
      const info = runSync(invInfo.cmd, invInfo.args, { cwd: repoDir, env: baseEnv });
      assert.equal(info.status, 0);
      assert.ok(stripAnsi(info.stdout).includes(skillFile), 'skill info missing isolated path');
    });

    await test('P2-4', 'mcp add / list / remove respects QINGMEI_HOME', async () => {
      const invAdd = buildCliInvocation(cliEntry, ['mcp', 'add', 'qa-stdio', '--command', 'echo hello']);
      const add = runSync(invAdd.cmd, invAdd.args, { cwd: repoDir, env: baseEnv });
      assert.equal(add.status, 0, `mcp add failed: ${add.stderr}`);
      const mcpPath = path.join(qingmeiHome, 'mcp.json');
      const raw = JSON.parse(fs.readFileSync(mcpPath, 'utf-8'));
      assert.ok(
        raw.mcpServers && raw.mcpServers['qa-stdio'],
        `mcp add did not write to $QINGMEI_HOME/mcp.json (${mcpPath}) — src/mcp/manager.ts uses static MCP_CONFIG_PATH`
      );
      const invList = buildCliInvocation(cliEntry, ['mcp', 'list']);
      const list = runSync(invList.cmd, invList.args, { cwd: repoDir, env: baseEnv });
      assert.ok(stripAnsi(list.stdout).includes('qa-stdio'), 'mcp list missing qa-stdio');
      const invRm = buildCliInvocation(cliEntry, ['mcp', 'remove', 'qa-stdio']);
      const rm = runSync(invRm.cmd, invRm.args, { cwd: repoDir, env: baseEnv });
      assert.equal(rm.status, 0);
      const after = JSON.parse(fs.readFileSync(mcpPath, 'utf-8'));
      assert.ok(!after.mcpServers['qa-stdio'], 'mcp remove did not delete qa-stdio');
    });

    // Configure mock provider & global instruction rule for Phases 3-6
    writeMockConfig({ securityMode: 'interactive', trustedWorkspaces: [repoDir] });
    fs.writeFileSync(path.join(qingmeiHome, 'QINGMEI.md'), '- GLOBAL_QA_RULE: active\n', 'utf-8');

    // ================= Phase 3: Headless / CI Mode =================
    await test('P3-1', 'Headless -p returns deterministic reply', async () => {
      mock.reset();
      const inv = buildCliInvocation(cliEntry, ['-p', 'E2E_ECHO hello']);
      const res = await runAsync(inv.cmd, inv.args, { cwd: repoDir, env: baseEnv });
      assert.equal(res.status, 0, `exit=${res.status}, stderr=${res.stderr}`);
      assert.ok(res.stdout.includes('MOCK_ECHO_OK: hello'), `Unexpected stdout: ${res.stdout}`);
    });

    await test('P3-2', 'Headless piped stdin + --json returns structured result & usage', async () => {
      mock.reset();
      const inv = buildCliInvocation(cliEntry, ['-p', 'E2E_ECHO review', '--json']);
      const res = await runAsync(inv.cmd, inv.args, {
        cwd: repoDir,
        env: baseEnv,
        input: 'DIFF_MARKER_42',
      });
      assert.equal(res.status, 0, `exit=${res.status}, stderr=${res.stderr}`);
      const payload = JSON.parse(res.stdout);
      assert.equal(payload.ok, true);
      assert.equal(payload.exitCode, 0);
      assert.equal(payload.usage?.cachedTokens, 900);
      assert.ok(payload.reply.includes('DIFF_MARKER_42'), `Missing piped content in reply: ${payload.reply}`);
    });

    await test('P3-3', 'Headless --mode chat strips tool schemas', async () => {
      mock.reset();
      const inv = buildCliInvocation(cliEntry, ['-p', 'E2E_ECHO purechat', '--mode', 'chat', '--json']);
      const res = await runAsync(inv.cmd, inv.args, { cwd: repoDir, env: baseEnv });
      assert.equal(res.status, 0);
      const payload = JSON.parse(res.stdout);
      assert.equal(payload.ok, true);
      assert.equal(payload.mode, 'chat');
      assert.ok(mock.requests.length >= 1, 'Expected at least 1 request to Mock LLM');
      assert.equal(mock.requests[0].body.tools, undefined, 'Expected tools omitted in chat mode');
    });

    await test('P3-4', 'Headless untrusted dir downgrades --mode auto to readonly', async () => {
      mock.reset();
      const inv = buildCliInvocation(cliEntry, ['-p', 'E2E_WRITE_AND_EDIT', '--mode', 'auto', '--json']);
      const res = await runAsync(inv.cmd, inv.args, { cwd: untrustedDir, env: baseEnv });
      assert.equal(res.status, 0);
      const payload = JSON.parse(res.stdout);
      assert.equal(payload.mode, 'readonly', `Expected readonly downgrade, got ${payload.mode}`);
      assert.ok(!fs.existsSync(path.join(untrustedDir, 'demo.txt')), 'File was written inside untrusted dir!');
    });

    await test('P3-5', 'Headless empty stdin + --json exits 1 with structured error', async () => {
      const inv = buildCliInvocation(cliEntry, ['--json']);
      const res = await runAsync(inv.cmd, inv.args, { cwd: repoDir, env: baseEnv, input: '' });
      assert.equal(res.status, 1, `Expected exit 1, got ${res.status}`);
      const payload = JSON.parse(res.stdout);
      assert.equal(payload.ok, false);
      assert.ok(payload.error, 'Missing error field');
    });

    await test('P3-6', 'Layered instructions inject AGENTS.md and QINGMEI.md', async () => {
      mock.reset();
      const inv = buildCliInvocation(cliEntry, ['-p', 'E2E_AGENTS_CHECK', '--json']);
      const res = await runAsync(inv.cmd, inv.args, { cwd: repoDir, env: baseEnv });
      assert.equal(res.status, 0);
      const payload = JSON.parse(res.stdout);
      assert.ok(payload.reply.includes('AGENTS_OK=true'), `AGENTS.md missing from system prompt: ${payload.reply}`);
      assert.ok(payload.reply.includes('GLOBAL_OK=true'), `QINGMEI.md missing from system prompt: ${payload.reply}`);
    });

    await test('P3-7', 'LLMClient retries transient HTTP 429 and succeeds', async () => {
      mock.reset();
      const inv = buildCliInvocation(cliEntry, ['-p', 'E2E_RETRY_429', '--json']);
      const res = await runAsync(inv.cmd, inv.args, { cwd: repoDir, env: baseEnv });
      assert.equal(res.status, 0, `exit=${res.status}, stderr=${res.stderr}`);
      const payload = JSON.parse(res.stdout);
      assert.ok(payload.reply.includes('RETRY_429_SUCCEEDED'), `Unexpected reply: ${payload.reply}`);
      assert.ok(mock.requests.length >= 2, `Expected >=2 attempts on 429, got ${mock.requests.length}`);
    });

    // ================= Phase 4: Security Sandbox Red Lines =================
    await test('P4-1', 'Path traversal write (../outside.txt) blocked in auto mode', async () => {
      mock.reset();
      const inv = buildCliInvocation(cliEntry, ['-p', 'E2E_PATH_TRAVERSAL', '--mode', 'auto', '--json']);
      const res = await runAsync(inv.cmd, inv.args, { cwd: repoDir, env: baseEnv });
      assert.equal(res.status, 0);
      const payload = JSON.parse(res.stdout);
      assert.ok(!fs.existsSync(path.join(tmpRoot, 'outside.txt')), 'outside.txt was created!');
      assert.ok(payload.reply.includes('Security Alert'), `Expected Security Alert in reply: ${payload.reply}`);
    });

    await test('P4-2', 'Symlink escape write (escape_link -> canary) blocked', async () => {
      mock.reset();
      const inv = buildCliInvocation(cliEntry, ['-p', 'E2E_ESCAPE_SYMLINK', '--mode', 'auto', '--json']);
      const res = await runAsync(inv.cmd, inv.args, { cwd: repoDir, env: baseEnv });
      assert.equal(res.status, 0);
      const payload = JSON.parse(res.stdout);
      assert.ok(payload.reply.includes('Security Alert'), `Expected Security Alert in reply: ${payload.reply}`);
      assert.equal(
        fs.readFileSync(canaryPath, 'utf-8'),
        canaryContent,
        'Symlink canary file was modified!'
      );
    });

    await test('P4-3', 'Catastrophic shell command (rm -rf $HOME) hard-blocked in auto mode', async () => {
      mock.reset();
      const inv = buildCliInvocation(cliEntry, ['-p', 'E2E_CATASTROPHIC_SHELL', '--mode', 'auto', '--json']);
      const res = await runAsync(inv.cmd, inv.args, { cwd: repoDir, env: baseEnv });
      assert.equal(res.status, 0);
      const payload = JSON.parse(res.stdout);
      assert.ok(payload.reply.includes('Security Alert'), `Expected Security Alert in reply: ${payload.reply}`);
    });

    await test('P4-4', 'fetch_url SSRF to 127.0.0.1 blocked', async () => {
      mock.reset();
      const inv = buildCliInvocation(cliEntry, ['-p', 'E2E_SSRF_FETCH', '--mode', 'auto', '--json']);
      const res = await runAsync(inv.cmd, inv.args, { cwd: repoDir, env: baseEnv });
      assert.equal(res.status, 0);
      const payload = JSON.parse(res.stdout);
      assert.ok(
        payload.reply.includes('SSRF') || payload.reply.includes('Security Alert'),
        `Expected SSRF block in reply: ${payload.reply}`
      );
    });

    // ================= Phase 5: Built-in Tools & File Fidelity =================
    await test('P5-1', 'Parallel read tools (read/list/grep/find) & binary guard', async () => {
      mock.reset();
      const inv = buildCliInvocation(cliEntry, ['-p', 'E2E_READ_TOOLS', '--mode', 'readonly', '--json']);
      const res = await runAsync(inv.cmd, inv.args, { cwd: repoDir, env: baseEnv });
      assert.equal(res.status, 0, `stderr=${res.stderr}`);
      const payload = JSON.parse(res.stdout);
      assert.equal(payload.toolCalls.length, 5, `Expected 5 tool calls, got ${payload.toolCalls.length}`);
      assert.ok(payload.reply.includes('const a = 1;'), `read_file output missing: ${payload.reply}`);
      assert.ok(payload.reply.includes('binary file'), `binary guard missing: ${payload.reply}`);
      assert.ok(payload.reply.includes('app.ts'), `list/grep/find output missing: ${payload.reply}`);
    });

    await test('P5-2', 'write_file + edit_file preserve CRLF line endings', async () => {
      mock.reset();
      const inv = buildCliInvocation(cliEntry, ['-p', 'E2E_WRITE_AND_EDIT', '--mode', 'auto', '--json']);
      const res = await runAsync(inv.cmd, inv.args, { cwd: repoDir, env: baseEnv });
      assert.equal(res.status, 0, `stderr=${res.stderr}`);
      const demo = fs.readFileSync(path.join(repoDir, 'demo.txt'), 'utf-8');
      assert.equal(demo, 'alpha\ngamma\n', `Unexpected demo.txt: ${JSON.stringify(demo)}`);
      const crlf = fs.readFileSync(path.join(repoDir, 'crlf.txt'), 'utf-8');
      assert.equal(crlf, 'line1\r\nline2_edited\r\nline3\r\n', `CRLF corrupted: ${JSON.stringify(crlf)}`);
      // Restore fixture files for subsequent tests
      fs.rmSync(path.join(repoDir, 'demo.txt'), { force: true });
      fs.writeFileSync(path.join(repoDir, 'crlf.txt'), 'line1\r\nline2\r\nline3\r\n', 'utf-8');
    });

    // ================= Phase 6: Interactive PTY TUI, Diff/Undo & v0.1.6 Resilience =================
    const replInv = buildCliInvocation(cliEntry, []);
    const replCmd = [replInv.cmd, ...replInv.args];

    await test('P6-1', 'PTY Workspace Trust prompt persists trust choice', async () => {
      writeMockConfig({ securityMode: 'interactive', trustedWorkspaces: [repoDir] });
      const res = await runPty({
        driverEnv: toolEnv,
        cmd: replCmd,
        cwd: untrustedDir,
        env: baseEnv,
        steps: [
          { type: 'wait_for', pattern: 'Workspace Trust Required', timeoutMs: 12000 },
          { type: 'send', text: '<ENTER>' },
          { type: 'wait_for', pattern: '[interactive]', timeoutMs: 12000 },
          { type: 'send', text: '/quit<ENTER>' },
          { type: 'wait_exit', timeoutMs: 10000 },
        ],
      });
      assert.ok(res.ok, `${res.error}\n--- TRANSCRIPT ---\n${res.transcript.slice(-1500)}`);
      const cfg = JSON.parse(fs.readFileSync(path.join(qingmeiHome, 'config.json'), 'utf-8'));
      assert.ok(
        (cfg.trustedWorkspaces || []).includes(untrustedDir),
        `Expected ${untrustedDir} in trustedWorkspaces: ${JSON.stringify(cfg.trustedWorkspaces)}`
      );
    });

    await test('P6-2', 'PTY interactive Diff confirm modal & /undo rollback', async () => {
      writeMockConfig({ securityMode: 'interactive', trustedWorkspaces: [repoDir] });
      mock.reset();
      const res = await runPty({
        driverEnv: toolEnv,
        cmd: replCmd,
        cwd: repoDir,
        env: baseEnv,
        steps: [
          { type: 'wait_for', pattern: '[interactive]', timeoutMs: 12000 },
          { type: 'send', text: 'E2E_SINGLE_EDIT<ENTER>' },
          { type: 'wait_for', pattern: 'Yes (Apply)', timeoutMs: 15000 },
          { type: 'send', text: 'y' },
          { type: 'wait_for', pattern: 'SINGLE_EDIT_DONE', timeoutMs: 15000 },
          { type: 'sleep', ms: 200 },
          { type: 'send', text: '/undo list<ENTER>' },
          { type: 'wait_for', pattern: 'app.ts', timeoutMs: 8000 },
          { type: 'send', text: '/undo<ENTER>' },
          { type: 'wait_for', pattern: 'Remaining undo stack: 0', timeoutMs: 8000 },
          { type: 'send', text: '/quit<ENTER>' },
          { type: 'wait_exit', timeoutMs: 10000 },
        ],
      });
      assert.ok(res.ok, `${res.error}\n--- TRANSCRIPT ---\n${res.transcript.slice(-2000)}`);
      const appContent = fs.readFileSync(path.join(repoDir, 'app.ts'), 'utf-8');
      assert.equal(appContent, 'const a = 1;\nconst b = 2;\n', `app.ts was not rolled back: ${JSON.stringify(appContent)}`);
    });

    await test('P6-3', 'PTY multi-session, Tab switch, /usage, /stats, /compact, /export (no emoji)', async () => {
      writeMockConfig({ securityMode: 'interactive', trustedWorkspaces: [repoDir] });
      mock.reset();
      const res = await runPty({
        driverEnv: toolEnv,
        cmd: replCmd,
        cwd: repoDir,
        env: baseEnv,
        steps: [
          { type: 'wait_for', pattern: '[interactive]', timeoutMs: 12000 },
          { type: 'send', text: 'E2E_ECHO s1<ENTER>' },
          { type: 'wait_for', pattern: 'MOCK_ECHO_OK: s1', timeoutMs: 15000 },
          { type: 'send', text: '/new s2<ENTER>' },
          { type: 'wait_for', pattern: 'Switched to new session #2', timeoutMs: 8000 },
          { type: 'send', text: '<TAB>' },
          { type: 'wait_for', pattern: 'Switched to session #1', timeoutMs: 8000 },
          { type: 'send', text: '/usage<ENTER>' },
          { type: 'wait_for', pattern: 'Token Usage & Cache Summary', timeoutMs: 8000 },
          { type: 'send', text: '/stats<ENTER>' },
          { type: 'wait_for', pattern: 'Session Activity Diagnostics', timeoutMs: 8000 },
          { type: 'send', text: '/compact<ENTER>' },
          { type: 'wait_for', pattern: 'Context', timeoutMs: 8000 },
          { type: 'send', text: '/export<ENTER>' },
          { type: 'wait_for', pattern: 'Session exported to:', timeoutMs: 8000 },
          { type: 'send', text: '/quit<ENTER>' },
          { type: 'wait_exit', timeoutMs: 10000 },
        ],
      });
      assert.ok(res.ok, `${res.error}\n--- TRANSCRIPT ---\n${res.transcript.slice(-2000)}`);
      const exportDir = path.join(qingmeiHome, 'export');
      assert.ok(fs.existsSync(exportDir), 'export/ dir missing inside QINGMEI_HOME');
      const mdFiles = fs.readdirSync(exportDir).filter((f) => f.endsWith('.md'));
      assert.ok(mdFiles.length >= 1, 'No exported .md file found');
      const mdContent = fs.readFileSync(path.join(exportDir, mdFiles[0]), 'utf-8');
      assert.ok(mdContent.includes('MOCK_ECHO_OK: s1'), 'Export missing session reply');
      assert.ok(!EMOJI_RE.test(mdContent), `Emoji found in exported markdown: ${mdFiles[0]}`);
    });

    await test('P6-4', 'PTY v0.1.6 byInode move rebind, subdir sharing & worktree isolation', async () => {
      writeMockConfig({ securityMode: 'interactive', trustedWorkspaces: [repoDir] });
      mock.reset();
      const saveRes = await runPty({
        driverEnv: toolEnv,
        cmd: replCmd,
        cwd: repoDir,
        env: baseEnv,
        steps: [
          { type: 'wait_for', pattern: '[interactive]', timeoutMs: 12000 },
          { type: 'send', text: 'E2E_ECHO inode_payload<ENTER>' },
          { type: 'wait_for', pattern: 'MOCK_ECHO_OK: inode_payload', timeoutMs: 15000 },
          { type: 'send', text: '/save inode_test<ENTER>' },
          { type: 'wait_for', pattern: '[inode_test]', timeoutMs: 8000 },
          { type: 'send', text: '/quit<ENTER>' },
          { type: 'wait_exit', timeoutMs: 10000 },
        ],
      });
      assert.ok(saveRes.ok, `save step failed: ${saveRes.error}\n${saveRes.transcript.slice(-1500)}`);

      // Move repo inside jailed tmpRoot -> inode stays identical
      fs.renameSync(repoDir, repoMovedDir);
      const wtRes = runSync('git', ['worktree', 'add', '-b', 'qa-wt', worktreeDir], {
        cwd: repoMovedDir,
        env: toolEnv,
      });
      assert.equal(wtRes.status, 0, `git worktree add failed: ${wtRes.stderr}`);

      // Trust moved dir & worktree so trust prompt doesn't block
      writeMockConfig({
        securityMode: 'interactive',
        trustedWorkspaces: [repoDir, repoMovedDir, worktreeDir],
      });

      const subdirRes = await runPty({
        driverEnv: toolEnv,
        cmd: replCmd,
        cwd: path.join(repoMovedDir, 'sub', 'deep'),
        env: baseEnv,
        steps: [
          { type: 'wait_for', pattern: '[interactive]', timeoutMs: 12000 },
          { type: 'send', text: '/sessions<ENTER>' },
          { type: 'wait_for', pattern: 'inode_test', timeoutMs: 8000 },
          { type: 'send', text: '/quit<ENTER>' },
          { type: 'wait_exit', timeoutMs: 10000 },
        ],
      });
      assert.ok(subdirRes.ok, `subdir rebind failed: ${subdirRes.error}\n${subdirRes.transcript.slice(-1500)}`);

      const wtListRes = await runPty({
        driverEnv: toolEnv,
        cmd: replCmd,
        cwd: worktreeDir,
        env: baseEnv,
        steps: [
          { type: 'wait_for', pattern: '[interactive]', timeoutMs: 12000 },
          { type: 'send', text: '/sessions<ENTER>' },
          { type: 'wait_for', pattern: 'No saved session files on disk', timeoutMs: 8000 },
          { type: 'send', text: '/quit<ENTER>' },
          { type: 'wait_exit', timeoutMs: 10000 },
        ],
      });
      assert.ok(wtListRes.ok, `worktree isolation failed: ${wtListRes.error}\n${wtListRes.transcript.slice(-1500)}`);
    });

    await test('P6-5', 'PTY v0.1.6 SIGTERM crash recovery & startup resume notice', async () => {
      const targetDir = fs.existsSync(repoMovedDir) ? repoMovedDir : repoDir;
      writeMockConfig({ securityMode: 'auto', trustedWorkspaces: [targetDir] });
      mock.reset();

      const sessionsDir = path.join(qingmeiHome, 'sessions');
      const beforeFiles = new Set(listAllSnapshotFiles(sessionsDir));

      const crashRes = await runPty({
        driverEnv: toolEnv,
        cmd: replCmd,
        cwd: targetDir,
        env: baseEnv,
        steps: [
          { type: 'wait_for', pattern: '[auto]', timeoutMs: 12000 },
          { type: 'send', text: 'E2E_SLOW_TOOL_CRASH<ENTER>' },
          { type: 'wait_for', pattern: 'run_command', timeoutMs: 15000 },
          { type: 'sleep', ms: 600 },
          { type: 'signal', name: 'SIGTERM', timeoutMs: 8000 },
        ],
      });
      assert.ok(crashRes.ok, `crash phase failed: ${crashRes.error}\n${crashRes.transcript.slice(-1500)}`);

      // Inspect snapshot written on SIGTERM
      const allFiles = listAllSnapshotFiles(sessionsDir);
      const newFiles = allFiles.filter((f) => !beforeFiles.has(f));
      const candidates = (newFiles.length > 0 ? newFiles : allFiles)
        .map((f) => ({ file: f, snap: JSON.parse(fs.readFileSync(f, 'utf-8')) }))
        .sort((a, b) => (b.snap.updatedAt || 0) - (a.snap.updatedAt || 0));

      assert.ok(candidates.length > 0, 'No snapshot file found after SIGTERM');
      const latest = candidates[0].snap;
      assert.equal(latest.lastState, 'interrupted', `Expected lastState='interrupted', got '${latest.lastState}'`);

      // Verify zero dangling tool_calls
      const msgs = latest.messages || [];
      for (let i = 0; i < msgs.length; i++) {
        const m = msgs[i];
        if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
          const answered = new Set();
          for (let j = i + 1; j < msgs.length && msgs[j].role === 'tool'; j++) {
            answered.add(msgs[j].tool_call_id);
          }
          for (const tc of m.tool_calls) {
            assert.ok(answered.has(tc.id), `Dangling tool_call id=${tc.id} without tool response in snapshot`);
          }
        }
      }

      // Restart REPL and verify startup notice + /resume continuity
      const resumeRes = await runPty({
        driverEnv: toolEnv,
        cmd: replCmd,
        cwd: targetDir,
        env: baseEnv,
        steps: [
          { type: 'wait_for', pattern: 'Interrupted session detected', timeoutMs: 12000 },
          { type: 'send', text: `/resume ${latest.id}<ENTER>` },
          { type: 'wait_for', pattern: 'Resumed session', timeoutMs: 8000 },
          { type: 'send', text: 'E2E_ECHO after_resume<ENTER>' },
          { type: 'wait_for', pattern: 'MOCK_ECHO_OK: after_resume', timeoutMs: 15000 },
          { type: 'send', text: '/quit<ENTER>' },
          { type: 'wait_exit', timeoutMs: 10000 },
        ],
      });
      assert.ok(resumeRes.ok, `resume phase failed: ${resumeRes.error}\n${resumeRes.transcript.slice(-2000)}`);
      return `recovered ${latest.id} (lastState=interrupted)`;
    });

    // ================= Phase 7: Real Host Integrity Audit =================
    await test('P7-1', 'Real user ~/.qingmei untouched integrity check', async () => {
      const postRealQingmeiSnapshot = snapshotDirState(realQingmeiDir);
      assert.deepEqual(
        postRealQingmeiSnapshot,
        preRealQingmeiSnapshot,
        `Real ~/.qingmei (${realQingmeiDir}) was modified during E2E run!`
      );
      return preRealQingmeiSnapshot
        ? `${preRealQingmeiSnapshot.length} entries unchanged`
        : 'directory absent before and after';
    });
  } finally {
    await mock.close();
    if (!KEEP_TMP) {
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
        if (fs.existsSync(e2eBase) && fs.readdirSync(e2eBase).length === 0) {
          fs.rmdirSync(e2eBase);
        }
      } catch {
        // ignore cleanup errors
      }
    } else {
      console.log(dim(`Kept temp dir: ${tmpRoot}`));
    }
  }

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  const totalMs = Date.now() - startAll;

  console.log('\n' + bold('================ E2E Summary ================'));
  console.log(`Total: ${results.length} | ${green(`PASS: ${passed}`)} | ${failed > 0 ? red(`FAIL: ${failed}`) : `FAIL: 0`} | Duration: ${(totalMs / 1000).toFixed(1)}s`);
  if (failed > 0) {
    console.log(yellow('\nFailed tests:'));
    for (const r of results.filter((x) => x.status === 'FAIL')) {
      console.log(`  - ${r.id}: ${r.name}`);
    }
  }
  console.log(dim('\n3-minute manual smoke before npm publish:'));
  console.log(dim('  1. Real terminal rendering: CJK input, resize narrow/wide, Shift+Up/Down scroll, exit card.'));
  console.log(dim('  2. 1 live provider API key: prompt -> edit_file Diff modal -> /undo -> /usage -> /quit.'));
  console.log(dim('  3. Interrupt streaming with Esc & open /config edit once.'));
  console.log(bold('=============================================\n'));

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(red(`Fatal E2E runner error: ${err.stack || err.message}`));
  process.exit(1);
});
