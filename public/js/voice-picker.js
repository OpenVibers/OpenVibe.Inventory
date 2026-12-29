/*
 * The voice picker on /me (server/http/pages.js voicePicker): hear a voice, find one, wear it in place. Without this
 * script every part still works: the forms post and come back to #k-live-voice, the search is a GET form.
 *   hear   OpenVibe.Chat's GET /api/tts/voices says which voices have a sample (a voice our server speaks is made on the
 *          first ask); only those get a play button. One plays at a time; pressing it again stops it; a sample that
 *          fails hides its button.
 *   find   filters the tiles as you type (name and how it sounds)
 *   wear   posts the tile's own form asking for JSON and marks the tile, the "Your voice now" block and the Voice slot
 */
(() => {
    'use strict';
    const root = document.querySelector('[data-picker][data-samples]');
    if (!root) return;
    const base = root.dataset.samples;
    const status = root.querySelector('.inv-voice-status');
    const now = root.querySelector('[data-now]');
    const say = (text, bad = false) => { if (status) { status.textContent = text; status.classList.toggle('is-bad', bad); } };
    let have = new Set();

    function showPlay() {
        for (const b of root.querySelectorAll('button[data-sample]')) b.hidden = !b.dataset.sample || !have.has(b.dataset.sample);
    }
    fetch(base, { credentials: 'omit' }).then((r) => (r.ok ? r.json() : null)).then((j) => {
        const list = (j && Array.isArray(j.voices)) ? j.voices : [];
        have = new Set(list.filter((v) => typeof v.sample === 'boolean' && (v.sample || v.kind === 'server')).map((v) => v.id));
        showPlay();
    }).catch(() => {});

    let audio = null; let playing = null;
    function stop() {
        if (audio) { audio.pause(); audio.removeAttribute('src'); audio = null; }
        if (playing) { playing.classList.remove('is-playing'); playing.setAttribute('aria-pressed', 'false'); playing = null; }
    }
    root.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-sample]');
        if (!b || !b.dataset.sample) return;
        e.preventDefault();
        if (playing === b) { stop(); return; }
        stop();
        const id = b.dataset.sample;
        audio = new Audio(`${base}/${encodeURIComponent(id)}/sample`);
        playing = b; b.classList.add('is-playing'); b.setAttribute('aria-pressed', 'true');
        const mine = audio;
        mine.addEventListener('ended', () => { if (audio === mine) stop(); });
        mine.addEventListener('error', () => { if (audio !== mine) return; stop(); have.delete(id); showPlay(); say('That voice cannot be heard yet.', true); });
        mine.play().catch(() => { if (audio === mine) stop(); });
    });

    const input = root.querySelector('input[name="voice"]');
    const empty = root.querySelector('.inv-voice-empty');
    function filter() {
        const q = (input.value || '').trim().toLowerCase();
        let shown = 0;
        for (const g of root.querySelectorAll('.inv-voice-group')) {
            let inGroup = 0;
            for (const li of g.querySelectorAll('li.inv-voice')) {
                const hit = !q || (li.dataset.search || '').includes(q);
                li.hidden = !hit;
                if (hit && !li.classList.contains('is-none')) inGroup++;
            }
            g.hidden = !inGroup && !(q === '' && g.querySelector('.is-none'));
            shown += inGroup;
        }
        if (empty) empty.hidden = !q || shown > 0;
    }
    if (input) {
        input.addEventListener('input', filter);
        input.form.addEventListener('submit', (e) => { e.preventDefault(); filter(); });
    }

    function mark(defId) {
        for (const li of root.querySelectorAll('li.inv-voice')) {
            const on = (li.dataset.def || '') === (defId || '');
            li.classList.toggle('is-worn', on);
            const btn = li.querySelector('.inv-voice-main');
            if (btn && btn.tagName === 'BUTTON') {
                btn.disabled = on; btn.setAttribute('aria-pressed', String(on));
                const act = btn.querySelector('.inv-voice-act'); if (act) act.textContent = on ? 'Wearing' : 'Wear';
            }
        }
        const li = root.querySelector(`li.inv-voice[data-def="${CSS.escape(defId || '')}"]`);
        if (!li || !now) return;
        const name = li.dataset.name; const sound = li.dataset.sound;
        now.classList.toggle('is-none', !defId);
        const pic = li.querySelector('.inv-art'); const oldPic = now.querySelector('.inv-art');
        if (pic && oldPic) { const copy = pic.cloneNode(true); copy.classList.replace('inv-art-sm', 'inv-art-md'); oldPic.replaceWith(copy); }
        now.querySelector('[data-now-name]').textContent = name;
        now.querySelector('[data-now-sound]').textContent = sound;
        const hear = now.querySelector('button[data-sample]'); const tilePlay = li.querySelector('button[data-sample]');
        if (hear) { hear.dataset.sample = tilePlay ? tilePlay.dataset.sample : ''; hear.setAttribute('aria-label', `Hear ${name}`); }
        showPlay();
        const slot = document.querySelector('[data-slot-voice]');
        if (slot) {
            slot.classList.toggle('is-empty', !defId);
            slot.querySelector('b').textContent = defId ? name : 'Nothing worn';
            const sp = slot.querySelector('.inv-art'); if (sp && pic) { const c = pic.cloneNode(true); c.classList.replace('inv-art-md', 'inv-art-sm'); sp.replaceWith(c); }
        }
        say(defId ? `You wear ${name} now. Chat reads what you write with it.` : 'No voice of your own: chat picks one for each name.');
    }

    root.addEventListener('submit', async (e) => {
        const form = e.target.closest('form.inv-voice-form');
        if (!form) return;
        e.preventDefault();
        const btn = form.querySelector('button'); if (btn) btn.disabled = true;
        try {
            const r = await fetch(form.action, { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json' }, body: new URLSearchParams(new FormData(form)) });
            const j = await r.json().catch(() => null);
            if (!r.ok || !j || !j.ok) { if (btn) btn.disabled = false; say((j && j.error) || 'That did not work. Try again.', true); return; }
            stop();
            mark(j.worn);
        } catch {
            if (btn) btn.disabled = false;
            say('That did not work. Check your connection and try again.', true);
        }
    });
})();
