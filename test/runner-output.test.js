'use strict';
// Exercise the real Inventory/Shared runner in separate, disposable suites with actual OS pipes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const dependencies = path.join(__dirname, '..', 'node_modules');

function makeSuite() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-runner-suite-'));
    try {
        fs.copyFileSync(path.join(__dirname, 'run.js'), path.join(dir, 'run.js'));
        fs.symlinkSync(dependencies, path.join(dir, 'node_modules'), 'junction');
        return dir;
    } catch (err) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw err;
    }
}

function payload(marker, rows = 1) {
    const rowsOf = (c) => Array.from({ length: rows }, (_, i) => `${marker} ${c.repeat(68)} ${i}\n`).join('');
    return `${marker} HEAD café\n${rowsOf('a')}${marker} MIDDLE\n${rowsOf('b')}${marker} END\n \t\n\n`;
}

function probe(dir, name, body, fd = 1, failure = '') {
    fs.writeFileSync(path.join(dir, `probe-${name}.test.js`), `
        'use strict';
        const stream = ${fd} === 2 ? process.stderr : process.stdout;
        // Await each write: a nonblocking pipe may accept only a prefix while its reader is paused.
        const write = (chunk) => new Promise((resolve, reject) => {
            stream.write(chunk, (err) => err ? reject(err) : resolve());
        });
        (async () => {
            const bytes = Buffer.from(${JSON.stringify(body)});
            for (let offset = 0; offset < bytes.length; offset += 16 * 1024) {
                await write(bytes.subarray(offset, offset + 16 * 1024));
            }
            ${failure ? 'await write(new Error(' + JSON.stringify(failure) + ').stack + String.fromCharCode(10)); process.exitCode = 1;' : ''}
        })().catch((err) => { console.error(err); process.exitCode = 1; });
    `);
}

function run(dir, name, { verbose = false, strict = null, stdout = 'active', stderr = 'active', requireFile = null } = {}) {
    return new Promise((resolve, reject) => {
        const env = { ...process.env };
        for (const key of ['VERBOSE', 'OV_TEST_STRICT', 'OV_TEST_ALLOW_EMPTY', 'OV_TEST_CACHE_DIR', 'OV_REQUIRE_CHROME']) delete env[key];
        if (verbose) env.VERBOSE = '1';
        if (strict === 'env') env.OV_TEST_STRICT = '1';
        const args = [...(requireFile ? ['--require', requireFile] : []), 'run.js', name];
        if (strict === 'flag') args.push('--strict');
        const child = spawn(process.execPath, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
        const timers = new Set();
        function later(fn, delay) {
            const t = setTimeout(() => { timers.delete(t); fn(); }, delay);
            timers.add(t);
        }
        function observe(stream, mode) {
            const chunks = [];
            if (mode === 'closed') { stream.destroy(); return chunks; }
            if (mode === 'close-on-data') {
                stream.once('data', () => stream.destroy());
                return chunks;
            }
            stream.on('data', (data) => {
                chunks.push(data);
                if (mode === 'throttled') {
                    stream.pause();
                    later(() => stream.resume(), 5);
                }
            });
            if (mode === 'delayed') {
                stream.pause();
                later(() => stream.resume(), 400);
            }
            return chunks;
        }
        const out = observe(child.stdout, stdout);
        const err = observe(child.stderr, stderr);
        later(() => child.kill(), 15000);
        child.once('error', (e) => {
            for (const t of timers) clearTimeout(t);
            reject(e);
        });
        child.once('close', (status, signal) => {
            for (const t of timers) clearTimeout(t);
            if (signal) return reject(new Error(`test runner closed by ${signal}`));
            resolve({ status, stdout: Buffer.concat(out), stderr: Buffer.concat(err) });
        });
    });
}

function expectPayload(actual, expected, label) {
    // Check the entire emitted payload, including the middle and trailing whitespace, not just marker substrings.
    assert.ok(actual.includes(Buffer.from(expected)), `${label}: all ${Buffer.byteLength(expected)} bytes survive`);
}

(async () => {
    const suites = [];
    try {
        const testDir = makeSuite();
        suites.push(testDir);
        const otherDir = makeSuite();
        suites.push(otherDir);

        const short = payload('SHORT');
        const long = payload('LONG', 3900);
        const passing = payload('PASS', 3900);
        probe(testDir, 'short-fail', short, 2, 'short assertion failure');
        probe(testDir, 'long-fail', long, 1, 'long assertion failure');
        probe(testDir, 'verbose-pass', passing, 2);
        fs.writeFileSync(path.join(testDir, 'probe-skip.test.js'), "console.log('probe: skipped (no fixture here)');\n");

        // The small real assertion and large payload actually cross stdout/stderr from their child.
        // Shared intentionally forwards a test file's combined stdout/stderr to the runner's stdout.
        for (const mode of ['active', 'throttled', 'delayed']) {
            const fail = await run(testDir, 'long-fail', { stdout: mode });
            assert.equal(fail.status, 1, `${mode} long failure`);
            expectPayload(fail.stdout, long, `${mode} failing stdout`);
            assert.match(fail.stdout.toString(), /long assertion failure/);
            assert.equal(fail.stderr.length, 0);

            const loud = await run(testDir, 'verbose-pass', { verbose: true, stdout: mode });
            assert.equal(loud.status, 0, `${mode} long verbose pass`);
            expectPayload(loud.stdout, passing, `${mode} successful test stderr`);
            assert.equal(loud.stderr.length, 0);
        }
        const early = await run(testDir, 'short-fail', { stdout: 'delayed' });
        assert.equal(early.status, 1);
        expectPayload(early.stdout, short, 'short failing test stderr');
        assert.match(early.stdout.toString(), /short assertion failure/);
        const quiet = await run(testDir, 'verbose-pass', { stdout: 'delayed' });
        assert.equal(quiet.status, 0);
        assert.match(quiet.stdout.toString(), /1\/1 test files passed/);
        assert.ok(!quiet.stdout.includes('PASS HEAD'), 'a quiet pass prints only the status and summary');

        for (const verbose of [false, true]) {
            const shutPass = await run(testDir, 'verbose-pass', { verbose, stdout: 'closed' });
            assert.equal(shutPass.status, 0, 'closing stdout preserves the real passing result');
            assert.equal(shutPass.stderr.length, 0, 'stdout closure is not an uncaught error');
        }
        const shutMidPass = await run(testDir, 'verbose-pass', { verbose: true, stdout: 'close-on-data' });
        assert.equal(shutMidPass.status, 0, 'closing stdout during output preserves the real passing result');
        assert.equal(shutMidPass.stderr.length, 0, 'mid-write EPIPE is not an uncaught error');
        const shutFail = await run(testDir, 'long-fail', { stdout: 'close-on-data' });
        assert.equal(shutFail.status, 1);
        assert.equal(shutFail.stderr.length, 0, 'failed test status is not an uncaught EPIPE on stdout');
        const shutStderrPass = await run(testDir, 'verbose-pass', { verbose: true, stderr: 'closed' });
        assert.equal(shutStderrPass.status, 0);
        expectPayload(shutStderrPass.stdout, passing, 'test output survives closing the runner’s stderr');

        // Make the actual Shared run reject early, driving the Inventory runner's own stderr path.
        const fatal = payload('TOPLEVEL', 3900);
        const failedScan = path.join(testDir, 'fail-scan.cjs');
        fs.writeFileSync(failedScan, `
            const fs = require('node:fs');
            const readDir = fs.readdirSync;
            fs.readdirSync = (dir, ...args) => {
                if (dir !== __dirname) return readDir(dir, ...args);
                const err = new Error('fixture scan failed');
                err.stack = ${JSON.stringify(fatal)};
                throw err;
            };
        `);
        for (const mode of ['active', 'throttled', 'delayed']) {
            const fail = await run(testDir, 'unused', { requireFile: failedScan, stderr: mode });
            assert.equal(fail.status, 1);
            assert.equal(fail.stdout.length, 0);
            expectPayload(fail.stderr, fatal, `${mode} runner stderr`);
        }
        for (const mode of ['closed', 'close-on-data']) {
            const closedStderr = await run(testDir, 'unused', { requireFile: failedScan, stderr: mode });
            assert.equal(closedStderr.status, 1);
            assert.equal(closedStderr.stdout.length, 0);
        }

        // EPIPE alone is benign. Other errors must continue to surface.
        const otherError = path.join(testDir, 'output-error.cjs');
        fs.writeFileSync(otherError, "setImmediate(() => process.stdout.emit('error', Object.assign(new Error('fixture EIO output failure'), {code:'EIO'})));\n");
        const unexpected = await run(testDir, 'verbose-pass', { requireFile: otherError });
        assert.equal(unexpected.status, 1);
        assert.match(unexpected.stderr.toString(), /fixture EIO output failure/);

        for (const [strict, status] of [[null, 0], ['flag', 1], ['env', 1]]) {
            const skip = await run(testDir, 'probe-skip', { strict });
            assert.equal(skip.status, status, `skip result in ${strict || 'ordinary'} mode`);
            assert.match(skip.stdout.toString(), /1 skipped/);
            assert.equal(skip.stdout.toString().includes('strict: skips fail the run'), Boolean(strict));
        }

        probe(testDir, 'isolated', 'isolated first suite\n');
        probe(otherDir, 'isolated', 'isolated second suite\n');
        const checks = await Promise.allSettled([
            run(testDir, 'probe-isolated', { verbose: true }),
            run(otherDir, 'probe-isolated', { verbose: true }),
        ]);
        for (const item of checks) if (item.status === 'rejected') throw item.reason;
        const [first, second] = checks.map(({ value }) => value);
        assert.equal(first.status, 0);
        assert.equal(second.status, 0);
        assert.match(first.stdout.toString(), /isolated first suite/);
        assert.doesNotMatch(first.stdout.toString(), /isolated second suite/);
        assert.match(second.stdout.toString(), /isolated second suite/);
        assert.doesNotMatch(second.stdout.toString(), /isolated first suite/);

        console.log('runner-output: quiet/verbose, intact pipes, closed pipes, strictness and parallel suites pass');
    } finally {
        for (const dir of suites) fs.rmSync(dir, { recursive: true, force: true });
    }
})().catch((err) => { console.error(err); process.exitCode = 1; });
