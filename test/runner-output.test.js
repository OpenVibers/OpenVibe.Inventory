'use strict';
// The runner's own output contract (test/run.js): a failed file's output is shown without
// VERBOSE — completely, even when it is long or the failure is an early error far above the
// tail — a passing file stays quiet unless VERBOSE, and exit codes do not change with printing.
// Exercised by spawning the real runner over probe files written for the duration of the test.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const probes = [];
function probe(name, body) {
    const file = path.join(__dirname, `zz-runner-probe-${name}.test.js`);
    fs.writeFileSync(file, body);
    probes.push(file);
    return file;
}
function runRunner(word, { verbose = false, strict = false } = {}) {
    const env = { ...process.env };
    if (verbose) env.VERBOSE = '1'; else delete env.VERBOSE;
    const args = ['test/run.js', word, ...(strict ? ['--strict'] : [])];
    return spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env, timeout: 120000 });
}

try {
    probe('early', `'use strict';\nconsole.log('EARLY_MARKER');\nfor (let i = 0; i < 200; i++) console.log('filler ' + i);\nthrow new Error('early boom');\n`);
    const early = runRunner('zz-runner-probe-early');
    assert.strictEqual(early.status, 1, 'early-error run exits 1');
    assert.ok(early.stdout.includes('EARLY_MARKER'), 'early error shown without VERBOSE');
    assert.ok(early.stdout.includes('early boom'), 'early error stack shown without VERBOSE');

    probe('long', `'use strict';\nconst fs = require('fs');\nlet big = '';\nfor (let i = 0; i < 4000; i++) big += 'y'.repeat(64) + i + '\\n';\nbig += 'TAIL_MARKER\\n';\nconst buf = Buffer.from(big); let off = 0; while (off < buf.length) off += fs.writeSync(1, buf, off, buf.length - off);\nthrow new Error('long boom');\n`);
    const long = runRunner('zz-runner-probe-long');
    assert.strictEqual(long.status, 1, 'long-failure run exits 1');
    assert.ok(long.stdout.includes('TAIL_MARKER'), 'long captured failure is not truncated by exit');

    probe('pass', `'use strict';\nconsole.log('PASS_MARKER');\n`);
    const quiet = runRunner('zz-runner-probe-pass');
    assert.strictEqual(quiet.status, 0, 'passing run exits 0');
    assert.ok(!quiet.stdout.includes('PASS_MARKER'), 'passing file output stays quiet without VERBOSE');
    const loud = runRunner('zz-runner-probe-pass', { verbose: true });
    assert.strictEqual(loud.status, 0, 'verbose passing run exits 0');
    assert.ok(loud.stdout.includes('PASS_MARKER'), 'VERBOSE prints passing file output');

    probe('skip', `'use strict';\nconsole.log('probe: skipped (no fixture here)');\n`);
    const lenient = runRunner('zz-runner-probe-skip');
    assert.strictEqual(lenient.status, 0, 'a skip alone exits 0 without --strict');
    const strict = runRunner('zz-runner-probe-skip', { strict: true });
    assert.strictEqual(strict.status, 1, 'a skip exits 1 with --strict');

    console.log('runner-output: ok');
} finally {
    for (const f of probes) { try { fs.unlinkSync(f); } catch { /* already gone */ } }
}
