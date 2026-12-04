/**
 * A conta do grid, sem áudio. Falha se a batida andar, dobrar ou furar.
 * Roda com: npx tsx scripts/check-beat.ts
 */
import { beatAt, fileAt, heardDelay, nextShotAt, timeOfBeat, wrapDelta, type BeatClock } from '../services/beatClock.ts';

let failed = 0;
function check(name: string, ok: boolean) {
    if (ok) return;
    failed++;
    console.error('FAIL', name);
}

const beat = 60 / 135;
const clock = (patch: Partial<BeatClock> = {}): BeatClock => ({
    anchorTime: 10,
    anchorFile: 0,
    beatSec: beat,
    rate: 1,
    grid: 1,
    phase: 0,
    pending: null,
    ...patch,
});

{
    const c = clock();
    for (let n = 0; n < 10000; n++) {
        const t = timeOfBeat(c, n);
        const back = beatAt(c, t);
        if (Math.abs(back - n) > 1e-6 || Math.abs(t - (10 + n * beat)) > 1e-9) {
            check('closed form', false);
            break;
        }
    }
    check('closed form', true);
}

{
    const c = clock({ phase: 0.02, anchorFile: 3 });
    const t = timeOfBeat(c, 4);
    check('phase delays the beat', Math.abs(t - (10 + (0.02 + 4 * beat - 3))) < 1e-9);
    check('inverse holds with phase', Math.abs(beatAt(c, t) - 4) < 1e-6);
}

{
    const c = clock();
    let t = 10;
    for (let n = 0; n < 4000; n++) {
        const next = nextShotAt(c, t + 1e-4);
        if (!(next > t) || Math.abs(next - timeOfBeat(c, n + 1)) > 1e-6) {
            check('no skipped or doubled shot', false);
            break;
        }
        t = next;
    }
    check('no skipped or doubled shot', true);
    check('exact beat is itself', Math.abs(nextShotAt(c, 10) - 10) < 1e-9);
    check('just after moves on', Math.abs(nextShotAt(c, 10 + 1e-4) - (10 + beat)) < 1e-6);
}

{
    const c = clock({ grid: 2, rate: 2 });
    const step = beat / 4;
    let t = 10;
    for (let n = 0; n < 2000; n++) {
        const next = nextShotAt(c, t + 1e-4);
        if (Math.abs(next - (10 + (n + 1) * step)) > 1e-6) {
            check('mitosis and oxygen share one grid', false);
            break;
        }
        t = next;
    }
    check('mitosis and oxygen share one grid', true);
}

{
    const when = 10 + 8 * beat;
    const c = clock({ pending: { rate: 1.5, grid: 2, when } });
    const before = fileAt(c, when - 0.01);
    const at = fileAt(c, when);
    const after = fileAt(c, when + 0.2);
    check('tempo change does not seek', Math.abs(at - (when - 10)) < 1e-9);
    check('file is continuous at the change', Math.abs(at - (before + 0.01)) < 1e-9);
    check('new rate advances the file', Math.abs(after - (at + 0.2 * 1.5)) < 1e-9);
    check('the change lands on its beat', Math.abs(timeOfBeat(c, 8) - when) < 1e-9);
    const firstAfter = nextShotAt(c, when + 1e-4);
    check('half-beat after the gear', Math.abs(firstAfter - (when + beat / 1.5 / 2)) < 1e-6);
}

{
    check('speaker delay uses the device', heardDelay(0.08, 0.02) === 0.08);
    check('silent device falls back to the buffer', heardDelay(0, 0.02) === 0.02);
    check('absurd delay is capped', heardDelay(2, 0) === 0.15);
    check('nan delay is zero', heardDelay(Number.NaN, Number.NaN) === 0);
    check('loop error folds', Math.abs(wrapDelta(0.01, 127.99, 128) - 0.02) < 1e-9);
}

{
    const attack = 0.099;
    const c = clock({ phase: attack });
    const first = nextShotAt(c, 10);
    check('heart attack is the first shot', Math.abs(first - (10 + attack)) < 1e-9);
    let prev = first;
    for (let n = 0; n < 32; n++) {
        const next = nextShotAt(c, prev + 1e-4);
        const file = fileAt(c, next);
        const k = Math.round((file - attack) / beat);
        if (Math.abs(next - prev - beat) > 1e-6 || Math.abs(file - (attack + k * beat)) > 1e-6) {
            check('heart stays on the measured attack', false);
            break;
        }
        prev = next;
    }
    check('heart stays on the measured attack', true);
    const saved = fileAt(c, 25);
    const resumed = clock({ phase: attack, anchorTime: 100, anchorFile: saved });
    const shot = nextShotAt(resumed, 100);
    const shotFile = fileAt(resumed, shot);
    const m = Math.round((shotFile - attack) / beat);
    check('pause resumes on the attack', Math.abs(shotFile - (attack + m * beat)) < 1e-6 && shotFile >= saved - 1e-6);
    const liver = clock({ phase: 0.216 });
    let p = nextShotAt(liver, 10);
    let liverOk = true;
    for (let n = 0; n < 8; n++) {
        const file = fileAt(liver, p);
        const k = Math.round((file - 0.216) / beat);
        const nxt = nextShotAt(liver, p + 1e-4);
        if (Math.abs(file - (0.216 + k * beat)) > 1e-6 || Math.abs(nxt - p - beat) > 1e-6) liverOk = false;
        p = nxt;
    }
    check('liver attack repeats every beat', liverOk);
    const lungBeat = 60 / 136;
    const lung = clock({ phase: 0.284, beatSec: lungBeat });
    const lungFirst = nextShotAt(lung, 10);
    check('lung attack is the first shot', Math.abs(lungFirst - (10 + 0.284)) < 1e-9);
    let lungPrev = lungFirst;
    let lungOk = true;
    for (let n = 0; n < 16; n++) {
        const next = nextShotAt(lung, lungPrev + 1e-4);
        const file = fileAt(lung, next);
        const k = Math.round((file - 0.284) / lungBeat);
        if (Math.abs(next - lungPrev - lungBeat) > 1e-6 || Math.abs(file - (0.284 + k * lungBeat)) > 1e-6) lungOk = false;
        lungPrev = next;
    }
    check('lung attack repeats every beat', lungOk);
}

if (failed) {
    console.error(failed, 'failed');
    process.exit(1);
}
console.log('beat grid holds');
