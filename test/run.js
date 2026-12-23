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

// The reader may close before even Shared's first progress write (for example: npm test | head).
// Handle that on both streams for the entire run, but let any other I/O error fail visibly.
function outputError(err) {
    if (err.code !== 'EPIPE') throw err;
}
process.stdout.on('error', outputError);
process.stderr.on('error', outputError);

// Set exitCode instead of forcing process.exit(), so Node drains pending stdout/stderr writes,
// including the Shared runner's own summary, even if the downstream reader is slow.
run({ dir: __dirname, timeoutMs: 60000, pad: 34, parallel: 1 }).then((r) => {
    const verbose = Boolean(process.env.VERBOSE);
    for (const t of r.results) {
        if (verbose || t.state === 'fail') process.stdout.write(`\n── ${t.file} ──\n${t.output}\n`);
    }
    if (verbose) process.stdout.write(`\n${r.summary}\n`);
    process.exitCode = r.exitCode;
}, (err) => {
    process.exitCode = 1;
    process.stderr.write(`${(err && err.stack) || err}\n`);
});
