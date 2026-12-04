/**
 * O grid do tiro. Conta fechada a partir da âncora: não soma quadro a quadro,
 * então pausa, hitch e troca de tempo não acumulam erro.
 * A fase é o ataque medido no arquivo. O projétil espera o som sair do alto-falante.
 */

export type Drive = { rate: number; grid: number; when: number };

export type BeatClock = {
    anchorTime: number;
    anchorFile: number;
    beatSec: number;
    rate: number;
    grid: number;
    phase: number;
    pending: Drive | null;
};

export function fileAt(c: BeatClock, t: number): number {
    const pending = c.pending;
    if (!pending || t < pending.when) {
        return c.anchorFile + (t - c.anchorTime) * c.rate;
    }
    const atChange = c.anchorFile + (pending.when - c.anchorTime) * c.rate;
    return atChange + (t - pending.when) * pending.rate;
}

export function beatAt(c: BeatClock, t: number): number {
    return (fileAt(c, t) - c.phase) / c.beatSec;
}

export function timeOfBeat(c: BeatClock, beat: number): number {
    const file = c.phase + beat * c.beatSec;
    const pending = c.pending;
    if (!pending) return c.anchorTime + (file - c.anchorFile) / c.rate;
    const atChange = c.anchorFile + (pending.when - c.anchorTime) * c.rate;
    if (file <= atChange) return c.anchorTime + (file - c.anchorFile) / c.rate;
    return pending.when + (file - atChange) / pending.rate;
}

export function nextShotAt(c: BeatClock, t: number): number {
    const pending = c.pending;
    if (pending && t < pending.when) {
        const step = 1 / c.grid;
        const n = Math.ceil(beatAt(c, t) / step - 1e-6);
        const shot = timeOfBeat(c, n * step);
        if (shot < pending.when - 1e-4) return shot;
        return pending.when;
    }
    const grid = pending && t >= pending.when ? pending.grid : c.grid;
    const step = 1 / grid;
    const n = Math.ceil(beatAt(c, t) / step - 1e-6);
    return timeOfBeat(c, n * step);
}

/** Atraso até o ouvido. O aparelho que mente com 0 cai no buffer interno. */
export function heardDelay(outputLatency: number, baseLatency: number): number {
    const out = Number.isFinite(outputLatency) ? outputLatency : 0;
    const base = Number.isFinite(baseLatency) ? baseLatency : 0;
    const delay = out > 0.008 ? out : Math.max(0, base);
    return Math.min(0.15, Math.max(0, delay));
}

/** Diferença de posição de arquivo, dobrada para o meio do loop. */
export function wrapDelta(a: number, b: number, span: number): number {
    if (!(span > 0)) return a - b;
    let d = (a - b) % span;
    if (d > span / 2) d -= span;
    if (d < -span / 2) d += span;
    return d;
}
