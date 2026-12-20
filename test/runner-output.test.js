'use strict';
// The runner's own output contract (test/run.js): a failed file's output is shown without
// VERBOSE — completely, through active/slow pipes, even when long or the failure is an early
// error far above the tail — a passing file stays quiet unless VERBOSE (and a long verbose
// pass still exits 0), and exit codes do not change with printing. Exercised by spawning the
// real runner over probe files in an isolated temporary suite: probes never live in this
// repo's test/ directory, so an overlapping full-suite run cannot discover them mid-test.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const suiteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-runner-suite-'));
fs.copyFileSync(path.join(__dirname, 'run.js'), path.join(suiteDir, 'run.js'));
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(suiteDir, 'node_modules'), 'dir');

function probe(name, body) {
    fs.writeFileSync(path.join(suiteDir, `zz-runner-probe-${name}.test.js`), body);
}

/** Spawn the copied runner, holding its stdout paused briefly so the pipe backs up mid-write. */
function runSlow(word, { verbose = false, strict = false, delayMs = 400 } = {}) {
    return new Promise((resolve, reject) => {
        const env = { ...process.env };
        if (verbose) env.VERBOSE = '1'; else delete env.VERBOSE;
        const child = spawn(process.execPath, ['run.js', word, ...(strict ? ['--strict'] : [])], { cwd: suiteDir, env });
        let out = '';
        child.stdout.setEncoding('utf8');
        child.stdout.pause();
        const timer = setTimeout(() => child.stdout.resume(), delayMs);
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { out += d; });
        child.on('error', reject);
        child.on('close', (code) => { clearTimeout(timer); resolve({ status: code, stdout: out }); });
    });
}

(async () => {
    try {
        probe('early', `'use strict';\nconst fs = require('fs');\nlet s = 'EARLY_MARKER\\n';\nfor (let i = 0; i < 200; i++) s += 'filler ' + i + '\\n';\nfs.writeSync(1, s);\nthrow new Error('early boom');\n`);
        const early = await runSlow('zz-runner-probe-early');
        assert.strictEqual(early.status, 1, 'early-error run exits 1');
        assert.ok(early.stdout.includes('EARLY_MARKER'), 'early error shown without VERBOSE through a delayed pipe');
        assert.ok(early.stdout.includes('early boom'), 'early error stack shown without VERBOSE');

        probe('long', `'use strict';\nconst fs = require('fs');\nlet big = 'HEAD_MARKER\\n';\nfor (let i = 0; i < 4000; i++) big += 'y'.repeat(64) + i + '\\n';\nbig += 'MIDDLE_MARKER\\n';\nfor (let i = 0; i < 4000; i++) big += 'z'.repeat(64) + i + '\\n';\nbig += 'TAIL_MARKER\\n';\nconst buf = Buffer.from(big); let off = 0; while (off < buf.length) off += fs.writeSync(1, buf, off, buf.length - off);\nthrow new Error('long boom');\n`);
        const long = await runSlow('zz-runner-probe-long');
        assert.strictEqual(long.status, 1, 'long-failure run exits 1');
        for (const marker of ['HEAD_MARKER', 'MIDDLE_MARKER', 'TAIL_MARKER']) {
            assert.ok(long.stdout.includes(marker), `${marker} survives the flush through a delayed pipe`);
        }

        probe('pass', `'use strict';\nconst fs = require('fs');\nlet s = 'PASS_MARKER\\n';\nfor (let i = 0; i < 4000; i++) s += 'p'.repeat(64) + i + '\\n';\ns += 'PASS_TAIL\\n';\nconst buf = Buffer.from(s); let off = 0; while (off < buf.length) off += fs.writeSync(1, buf, off, buf.length - off);\n`);
        const quiet = await runSlow('zz-runner-probe-pass');
        assert.strictEqual(quiet.status, 0, 'passing run exits 0');
        assert.ok(!quiet.stdout.includes('PASS_MARKER'), 'passing file output stays quiet without VERBOSE');
        const loud = await runSlow('zz-runner-probe-pass', { verbose: true });
        assert.strictEqual(loud.status, 0, 'a long verbose pass still exits 0 (flush must not become the failure)');
        assert.ok(loud.stdout.includes('PASS_MARKER') && loud.stdout.includes('PASS_TAIL'), 'VERBOSE prints the long passing output completely');

        probe('skip', `'use strict';\nconsole.log('probe: skipped (no fixture here)');\n`);
        const lenient = await runSlow('zz-runner-probe-skip');
        assert.strictEqual(lenient.status, 0, 'a skip alone exits 0 without --strict');
        const strict = await runSlow('zz-runner-probe-skip', { strict: true });
        assert.strictEqual(strict.status, 1, 'a skip exits 1 with --strict');

        console.log('runner-output: ok');
    } finally {
        fs.rmSync(suiteDir, { recursive: true, force: true });
    }
})().catch((e) => { console.error(e); process.exit(1); });
