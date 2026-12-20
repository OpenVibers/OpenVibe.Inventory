#!/usr/bin/env node
/**
 * Runs every test/*.test.js in its own process and fails if any fails. They use temp PGlite
 * databases and an in-process mock of OpenVibe.Network; none needs the network or a running site.
 *
 *   npm test                 # everything
 *   npm test -- login        # only files whose name contains one of the words
 *   npm test -- --strict     # a skipped test fails the run too
 *
 * A test that cannot run something here prints `<label>: skipped (<why>)`: that file is listed with
 * ○ and not counted as passed (openvibe-shared/test-runner).
 */
'use strict';
const { run } = require('openvibe-shared/test-runner');

// VERBOSE=1 also prints every file's output, then the summary again. A failed file's output is
// always printed: an assertion failure must be readable without knowing to re-run with VERBOSE=1.
run({ dir: __dirname, timeoutMs: 60000, pad: 34, parallel: 1 }).then(async (r) => {
    // Flush before exiting: process.exit() right after console.log truncates piped output, and
    // writeSync throws on an active, slow or delayed pipe (turning a passing run into exit 1).
    // Awaiting the write callback waits for the drain instead; a reader that has already gone
    // (EPIPE, e.g. `| head`) keeps the run's own exit code rather than replacing it.
    const flush = (stream, text) => new Promise((resolve) => {
        if (!text) return resolve();
        stream.write(text, () => resolve());
    });
    let out = '';
    for (const t of r.results) {
        if (process.env.VERBOSE || t.state === 'fail') out += `\n── ${t.file} ──\n${t.output.trimEnd()}\n`;
    }
    if (process.env.VERBOSE) out += `\n${r.summary}\n`;
    await flush(process.stdout, out);
    process.exit(r.exitCode);
}, async (err) => { await new Promise((resolve) => process.stderr.write(`${(err && err.stack) || err}\n`, () => resolve())); process.exit(1); });
