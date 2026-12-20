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
run({ dir: __dirname, timeoutMs: 60000, pad: 34, parallel: 1 }).then((r) => {
    // Synchronous writes: process.exit() right after console.log truncates piped output
    // (a long failure kept only part of its bytes through a CI-style pipe), so the promised
    // failure output must be flushed before exiting.
    const fs = require('fs');
    let out = '';
    for (const t of r.results) {
        if (process.env.VERBOSE || t.state === 'fail') out += `\n── ${t.file} ──\n${t.output.trimEnd()}\n`;
    }
    if (process.env.VERBOSE) out += `\n${r.summary}\n`;
    const writeAll = (fd, text) => { const buf = Buffer.from(text); let off = 0; while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off); };
    if (out) writeAll(1, out);
    process.exit(r.exitCode);
}, (err) => { const fs = require('fs'); const text = `${(err && err.stack) || err}\n`; const buf = Buffer.from(text); let off = 0; while (off < buf.length) off += fs.writeSync(2, buf, off, buf.length - off); process.exit(1); });
