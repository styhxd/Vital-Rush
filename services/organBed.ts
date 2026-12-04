/**
 * A faixa do órgão em arquivo. O relógio é a posição do arquivo no áudio,
 * numa conta fechada: não soma quadro a quadro.
 * O tiro cai numa subdivisão inteira desse tempo. O clique é marcado
 * antes da batida; o projétil só nasce quando o som chega no ouvido.
 * A mitose acelera a própria faixa, num passo travado, e o oxigênio
 * mete o tiro na colcheia sem criar um segundo relógio.
 * O kick só existe quando o tiro sai. Esquiva, surge e mira vazia não batem.
 * O loop é o do buffer: o JavaScript não reabre a faixa no meio do compasso.
 * O bounce começa no tempo forte. A fase fica nele: um detector ruidoso
 * não empurra o tiro para o meio do compasso.
 * Só a camada atual e a seguinte ficam na memória.
 */

import { beatAt, fileAt, heardDelay, nextShotAt, timeOfBeat, wrapDelta, type BeatClock } from './beatClock';

export type OrganBedSpec = {
    bpm: number;
    loopBeats: number;
    urls: string[];
    /** A sexta onda: câmara escura no coração e no fígado, ar claro no pulmão. */
    air: boolean;
    /** Onde o ataque cai dentro do arquivo, em ms, uma entrada por camada. */
    attackMs: number[];
};

export const HEART_BED: OrganBedSpec = {
    bpm: 135,
    loopBeats: 288,
    urls: [1, 2, 3, 4, 5].map(
        (n) => new URL(`../src/assets/music/heart/nivel-0${n}.ogg`, import.meta.url).href,
    ),
    air: false,
    attackMs: [0, 0, 0, 0, 0],
};

export const LUNG_BED: OrganBedSpec = {
    bpm: 136,
    loopBeats: 340,
    urls: [1, 2, 3, 4, 5].map(
        (n) => new URL(`../src/assets/music/lung/nivel-0${n}.ogg`, import.meta.url).href,
    ),
    air: true,
    attackMs: [0, 0, 0, 0, 0],
};

export const LIVER_BED: OrganBedSpec = {
    bpm: 135,
    loopBeats: 288,
    urls: [1, 2, 3, 4, 5].map(
        (n) => new URL(`../src/assets/music/liver/nivel-0${n}.ogg`, import.meta.url).href,
    ),
    air: false,
    attackMs: [0, 0, 0, 0, 0],
};

export class OrganBed {
    failed = false;

    private ctx: AudioContext | null = null;
    private bed: GainNode | null = null;
    private trim: GainNode | null = null;
    private pocketGain: GainNode | null = null;
    private reveal: GainNode | null = null;
    private open: BiquadFilterNode | null = null;
    private pocketUntil = 0;
    private kickGain: GainNode | null = null;
    private kickSoft: AudioBuffer | null = null;
    private kickHard: AudioBuffer | null = null;
    private verbSend: GainNode | null = null;
    private echoSend: GainNode | null = null;
    private pre: DelayNode | null = null;
    private verb: ConvolverNode | null = null;
    private impulse: AudioBuffer | null = null;
    private echo: DelayNode | null = null;
    private fxTone: AudioNode | null = null;
    private fxEcho: AudioNode | null = null;
    private musicNode: AudioNode | null = null;
    private fxLive = false;
    private onBar: ((time: number) => void) | null = null;

    private decoded: Array<AudioBuffer | null> = [null, null, null, null, null];
    private jobs: Array<Promise<AudioBuffer> | null> = [null, null, null, null, null];
    private rawJobs: Array<Promise<ArrayBuffer> | null> = [null, null, null, null, null];

    private layerWant = 0;
    private layerHave = 0;
    private swapLayer: number | null = null;
    private finale = false;
    private musicLevel = 1;
    private readonly beat0: number;
    private beatSec: number;
    private span = 0;
    private rate = 1;
    private grid = 1;
    private anchorTime = 0;
    private anchorFile = 0;
    private pending: { rate: number; grid: number; when: number } | null = null;
    private resumeFile = 0;
    private fresh = true;
    private want = false;
    private running = false;
    private token = 0;
    private voice: AudioBufferSourceNode | null = null;
    private voiceGain: GainNode | null = null;
    private kicks: AudioBufferSourceNode[] = [];
    private planned: { src: AudioBufferSourceNode; at: number }[] = [];
    private claimed = -1;
    private armedAt = 0;
    private lastBar = -1;
    private phase = 0;
    private home = 0;
    private segments: { t: number; file: number; rate: number }[] = [];

    constructor(private spec: OrganBedSpec) {
        this.beat0 = 60 / spec.bpm;
        this.beatSec = this.beat0;
        this.home = this.attackOf(0);
        this.phase = this.home;
    }

    /** O tempo da faixa em 1x. O dano usa este, não o passo acelerado. */
    beatMs(): number {
        return this.beatSec * 1000;
    }

    /** O intervalo real do tiro, já com a mitose e a colcheia do oxigênio. */
    shotMs(): number {
        return this.beatSec * 1000 / (this.rate * this.grid);
    }

    /** O instante do tiro que o quadro acabou de reservar, no relógio do áudio. */
    shotWhen(): number {
        return this.armedAt;
    }

    /** O agora que o ouvido escuta. O desenho espera este, não o render. */
    heardNow(): number {
        const ctx = this.ctx;
        if (!ctx) return 0;
        return ctx.currentTime - heardDelay(ctx.outputLatency, ctx.baseLatency);
    }

    attach(ctx: AudioContext, music: GainNode, master: GainNode, onBar: (time: number) => void) {
        if (this.ctx) return;
        this.ctx = ctx;
        this.onBar = onBar;

        this.bed = ctx.createGain();
        this.bed.gain.value = 1;
        // A faixa masterizada chega perto de -14 LUFS. Menos 6 dB deixa a cama
        // debaixo dos efeitos, em vez de no volume de streaming.
        this.trim = ctx.createGain();
        this.trim.gain.value = 0.251;
        this.pocketGain = ctx.createGain();
        this.pocketGain.gain.value = 1;
        this.reveal = ctx.createGain();
        this.reveal.gain.value = 1;
        this.open = ctx.createBiquadFilter();
        this.open.type = 'lowpass';
        this.open.frequency.value = 20000;
        this.open.Q.value = 0.7;
        this.bed.connect(this.trim);
        this.trim.connect(this.pocketGain);
        this.pocketGain.connect(this.reveal);
        this.reveal.connect(this.open);
        this.open.connect(music);

        this.kickGain = ctx.createGain();
        this.kickGain.gain.value = 0.34;
        this.kickGain.connect(master);

        this.verbSend = ctx.createGain();
        this.verbSend.gain.value = 0.0001;
        this.echoSend = ctx.createGain();
        this.echoSend.gain.value = 0.0001;

        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = this.spec.air ? 520 : 180;
        this.pre = ctx.createDelay(1);
        this.pre.delayTime.value = this.beat0 / (this.spec.air ? 8 : 4);
        const verb = ctx.createConvolver();
        this.verb = verb;
        this.impulse = this.chamber(ctx);
        this.mountImpulse();
        const tone = ctx.createBiquadFilter();
        tone.type = 'lowpass';
        tone.frequency.value = this.spec.air ? 7800 : 3200;

        this.verbSend.connect(hp);
        hp.connect(this.pre);
        this.pre.connect(verb);
        verb.connect(tone);
        this.fxTone = tone;
        this.musicNode = music;

        this.echo = ctx.createDelay(1.5);
        this.echo.delayTime.value = this.beat0;
        const echoHp = ctx.createBiquadFilter();
        echoHp.type = 'highpass';
        echoHp.frequency.value = this.spec.air ? 420 : 160;
        const echoLp = ctx.createBiquadFilter();
        echoLp.type = 'lowpass';
        echoLp.frequency.value = this.spec.air ? 5200 : 1600;
        const fb = ctx.createGain();
        fb.gain.value = this.spec.air ? 0.26 : 0.32;
        this.echoSend.connect(this.echo);
        this.echo.connect(echoHp);
        echoHp.connect(echoLp);
        echoLp.connect(fb);
        fb.connect(this.echo);
        this.fxEcho = echoLp;

        this.renderKick();
    }

    /** Baixa e converte a primeira camada em segundo plano, sem segurar o jogo. */
    prime(): Promise<void> {
        return this.decode(0).then(() => undefined, () => undefined);
    }

    /** O slider da música. O kick não passa pelo compressor, então o volume vem na mão. */
    setLevel(music: number) {
        this.musicLevel = music;
        this.applyKickBus(0.05);
    }

    prepareEntry() {
        this.resumeFile = 0;
        this.fresh = true;
        this.layerWant = 0;
        this.swapLayer = null;
        this.finale = false;
        this.pending = null;
        this.claimed = -1;
        this.armedAt = 0;
        this.pinPhase(0);
        this.applyFinale();
    }

    leave() {
        this.hold();
        this.prepareEntry();
    }

    setLayer(index: number, finale: boolean) {
        const next = Math.max(0, Math.min(4, index | 0));
        if (finale !== this.finale) {
            this.finale = finale;
            this.applyFinale();
        }
        this.layerWant = next;
        if (!this.running) this.layerHave = next;
        else if (next !== this.layerHave) this.swapLayer = next;
        void this.decode(next).then(() => {
            this.keepLoaded();
            this.prefetch(next + 1);
        }).catch(() => {});
    }

    /** A camada seguinte espera a abertura passar. A onda dura bem mais que isso. */
    private prefetch(index: number) {
        if (index < 0 || index >= this.spec.urls.length) return;
        const run = () => {
            if (!this.want && !this.running) return;
            void this.decode(index).catch(() => {});
        };
        window.setTimeout(() => {
            const idle = window.requestIdleCallback;
            if (typeof idle === 'function') idle(() => run(), { timeout: 5000 });
            else run();
        }, 3000);
    }

    driving(): boolean {
        return this.running;
    }

    hold() {
        this.want = false;
        this.token++;
        if (focusedBed === this) {
            focusedBed = null;
            pokeDecode();
        }
        if (this.running && this.ctx) {
            this.resumeFile = this.fileAt(this.ctx.currentTime);
            this.fresh = false;
        }
        this.running = false;
        this.pending = null;
        this.claimed = -1;
        this.armedAt = 0;
        this.segments = [];
        this.releaseBed();
        this.stopVoice(this.ctx ? this.ctx.currentTime : 0);
    }

    /** O sidechain não pode ficar no meio do mergulho quando a pausa solta a faixa. */
    private releaseBed() {
        const bed = this.bed;
        const ctx = this.ctx;
        if (!bed || !ctx) return;
        const now = ctx.currentTime;
        bed.gain.cancelScheduledValues(now);
        bed.gain.setValueAtTime(1, now);
        this.releasePocket();
        if (this.reveal) {
            this.reveal.gain.cancelScheduledValues(now);
            this.reveal.gain.setValueAtTime(1, now);
        }
        if (this.open) {
            this.open.frequency.cancelScheduledValues(now);
            this.open.frequency.setValueAtTime(20000, now);
        }
    }

    /** A coleta abre 6 dB na cama e devolve em 0,3 s. O kick fica no ganho dele. */
    pocket() {
        const g = this.pocketGain;
        const ctx = this.ctx;
        if (!g || !ctx || !this.running) return;
        const now = ctx.currentTime;
        const depth = 0.501;
        const from = this.pocketUntil > now ? depth : 1;
        const level = g.gain;
        level.cancelScheduledValues(now);
        level.setValueAtTime(from, now);
        level.linearRampToValueAtTime(depth, now + 0.008);
        level.linearRampToValueAtTime(1, now + 0.288);
        this.pocketUntil = now + 0.288;
    }

    private releasePocket() {
        const g = this.pocketGain;
        const ctx = this.ctx;
        if (!g || !ctx) return;
        const now = ctx.currentTime;
        g.gain.cancelScheduledValues(now);
        g.gain.setValueAtTime(1, now);
        this.pocketUntil = 0;
    }

    start() {
        if (!this.ctx || !this.bed) return;
        this.want = true;
        focusedBed = this;
        promoteDecode(this);
        const token = ++this.token;
        const layer = this.layerWant;
        if (!this.running) this.go();
        void this.decode(layer).then(() => {
            if (!this.want || token !== this.token || !this.ctx) return;
            this.failed = false;
                if (!this.voice) this.ensureVoice();
        }).catch(() => {
            if (token !== this.token) return;
            this.failed = true;
            this.hold();
        });
    }

    /**
     * A mitose manda o fator (1 a 2). O oxigênio manda 2 tiros por tempo.
     * Os dois trocam no tempo forte, no mesmo sample da faixa.
     */
    setDrive(rate: number, grid: number) {
        const r = Math.min(2, Math.max(1, rate));
        const g = grid >= 2 ? 2 : 1;
        const same = Math.abs(r - this.rate) < 1e-6 && g === this.grid;
        if (same && !this.pending) return;
        if (this.pending && Math.abs(this.pending.rate - r) < 1e-6 && this.pending.grid === g) return;
        const ctx = this.ctx;
        if (!this.running || !ctx || !this.voice) {
            this.rate = r;
            this.grid = g;
            this.pending = null;
            return;
        }
        const now = ctx.currentTime;
        if (now < this.anchorTime) {
            this.rate = r;
            this.grid = g;
            this.pending = null;
            this.voice.playbackRate.cancelScheduledValues(this.anchorTime);
            this.voice.playbackRate.setValueAtTime(r, this.anchorTime);
            if (this.segments.length) this.segments = [{ t: this.anchorTime, file: this.anchorFile, rate: r }];
            return;
        }
        let beat = Math.ceil(this.beatAt(now) - 1e-4);
        let when = this.timeOfBeat(beat);
        if (when < now + 0.012) {
            beat += 1;
            when = this.timeOfBeat(beat);
        }
        this.pending = { rate: r, grid: g, when };
        this.noteSegment(when, r);
        const param = this.voice.playbackRate;
        param.cancelScheduledValues(now);
        param.setValueAtTime(this.rate, now);
        if (Math.abs(r - this.rate) > 1e-6) param.setValueAtTime(r, when);
    }

    /** Segundos até a próxima marcação. O tiro sai na batida, não no quadro. */
    pump(): number {
        if (!this.running || !this.ctx) return 0.08;
        const now = this.ctx.currentTime;
        this.applyPending(now);
        this.ensureVoice();
        this.maybeSwap(now);
        this.markBars(now);
        this.guardClock(now);
        const wait = this.nextShotAt(now) - now;
        return Math.max(0.03, Math.min(0.08, wait));
    }

    take(lookahead = 0.12): 'kick' | null {
        if (!this.running || !this.ctx || !this.voice) return null;
        const now = this.ctx.currentTime;
        this.applyPending(now);
        this.guardClock(now);
        // O quadro reserva cedo o bastante para o clique entrar na fila do áudio.
        // 12 ms atrasado ainda sai agora. Mais que isso flambeia com a faixa e cai fora.
        const grace = 0.012;
        let t = this.claimed < 0 ? this.nextShotAt(now - grace) : this.nextShotAt(this.claimed + 1e-4);
        for (let i = 0; i < 8 && t < now - grace; i++) {
            this.claimed = t;
            const next = this.nextShotAt(t + 1e-4);
            if (next <= t) return null;
            t = next;
        }
        if (t > now + lookahead || t < now - grace) return null;
        this.claimed = t;
        this.armedAt = t;
        return 'kick';
    }

    /** O tiro saiu. O kick fica marcado na batida, não na hora em que o quadro acordou. */
    strike() {
        if (!this.ctx || !this.armedAt) return;
        const want = this.armedAt;
        const now = this.ctx.currentTime;
        this.armedAt = 0;
        if (want < now - 0.015) return;
        const when = Math.max(now, want);
        this.kick(when);
        this.duck(when);
    }

    /** A batida passou sem tiro: esquiva, surge, menu, ou ninguém na mira. */
    cancelStrike() {
        this.armedAt = 0;
        this.dropFutureKicks();
    }

    private go() {
        const ctx = this.ctx;
        if (!ctx) return;
        const when = ctx.currentTime + 0.05;
        const file = this.fresh ? 0 : this.resumeFile;
        this.fresh = false;
        this.anchorTime = when;
        this.anchorFile = file;
        this.pinPhase(this.layerWant);
        this.claimed = -1;
        this.armedAt = 0;
        this.pending = null;
        this.segments = [];
        this.lastBar = Math.floor(this.beatAt(when) / 4) - 1;
        this.running = true;
        this.stopVoice(when);
        this.ensureVoice();
    }

    private clock(): BeatClock {
        return {
            anchorTime: this.anchorTime,
            anchorFile: this.anchorFile,
            beatSec: this.beatSec,
            rate: this.rate,
            grid: this.grid,
            phase: this.phase,
            pending: this.pending,
        };
    }

    /** Segundos de arquivo. A troca de tempo entra na conta antes de ser cravada. */
    private fileAt(t: number): number {
        return fileAt(this.clock(), t);
    }

    private beatAt(t: number): number {
        return beatAt(this.clock(), t);
    }

    private timeOfBeat(beat: number): number {
        return timeOfBeat(this.clock(), beat);
    }

    private period(): number {
        return this.beatSec / (this.rate * this.grid);
    }

    private nextShotAt(t: number): number {
        return nextShotAt(this.clock(), t);
    }

    /** O mesmo instante em que o playbackRate muda. O vigia usa esta lista, não um segundo relógio. */
    private noteSegment(t: number, rate: number) {
        const file = this.trueFile(t);
        const last = this.segments[this.segments.length - 1];
        if (last && Math.abs(last.t - t) < 1e-4) {
            last.rate = rate;
            last.file = file;
            return;
        }
        this.segments.push({ t, file, rate });
        if (this.segments.length > 8) this.segments.splice(0, this.segments.length - 8);
    }

    private trueFile(t: number): number {
        const segs = this.segments;
        if (!segs.length) return this.fileAt(t);
        let i = segs.length - 1;
        while (i > 0 && segs[i].t > t) i--;
        const s = segs[i];
        return s.file + (t - s.t) * s.rate;
    }

    /** O ataque medido da camada, em segundos de arquivo. */
    private attackOf(layer: number): number {
        const list = this.spec.attackMs;
        const ms = list[layer] ?? list[0] ?? 0;
        return Number.isFinite(ms) ? Math.max(0, ms) / 1000 : 0;
    }

    /** A fase volta para o ataque da camada. Nada em runtime empurra ela. */
    private pinPhase(layer: number) {
        const home = this.attackOf(layer);
        this.home = home;
        this.phase = home;
    }

    /** Se a conta e a voz divergirem, a voz manda. A fase medida não se mexe. */
    private guardClock(now: number) {
        if (!(this.beatSec > 0.05)) this.beatSec = this.beat0;
        if (Math.abs(this.phase - this.home) > 0.0008) this.phase = this.home;
        const voice = this.voice;
        if (voice && !this.pending) {
            const live = voice.playbackRate.value;
            if (Number.isFinite(live) && Math.abs(live - this.rate) > 0.03) {
                voice.playbackRate.setValueAtTime(this.rate, now);
            }
        }
        if (!voice || !this.segments.length) return;
        const span = this.span || this.spec.loopBeats * this.beatSec;
        const err = wrapDelta(this.trueFile(now), this.fileAt(now), span);
        if (!Number.isFinite(err) || Math.abs(err) < 0.004) return;
        this.anchorTime = now;
        this.anchorFile = this.trueFile(now);
        const passed = this.timeOfBeat(Math.floor(this.beatAt(now) + 1e-6));
        this.claimed = passed <= now ? passed : now;
    }

    private applyPending(now: number) {
        const pending = this.pending;
        if (!pending || now + 0.0004 < pending.when) return;
        const when = pending.when;
        const file = this.fileAt(when);
        this.anchorFile = file;
        this.anchorTime = when;
        this.rate = pending.rate;
        this.grid = pending.grid;
        this.pending = null;
    }

    private wrap(file: number): number {
        const span = this.span || this.spec.loopBeats * this.beatSec;
        if (span <= 0) return 0;
        const m = file % span;
        return m < 0 ? m + span : m;
    }

    private ensureVoice() {
        const ctx = this.ctx;
        if (!ctx || this.voice || !this.running) return;
        const layer = this.swapLayer ?? this.layerWant;
        const buffer = this.decoded[layer];
        if (!buffer) {
            this.swapLayer = layer;
            return;
        }
        let when = this.anchorTime;
        if (when < ctx.currentTime + 0.005) {
            when = ctx.currentTime + 0.03;
            this.anchorTime = when;
        }
        this.spawn(when, buffer, layer, 0.02);
        this.swapLayer = null;
    }

    private maybeSwap(now: number) {
        if (this.swapLayer === null || !this.voice) return;
        const layer = this.swapLayer;
        const buffer = this.decoded[layer];
        if (!buffer) return;
        const barBeat = Math.ceil((this.beatAt(now) - 1e-4) / 4) * 4;
        const when = this.timeOfBeat(barBeat);
        if (when > now + 0.22) return;
        const fade = Math.max(0.35, this.beatSec * 2);
        this.spawn(when, buffer, layer, fade);
        this.markArrival(when, fade);
        this.swapLayer = null;
    }

    /** A camada nova entra no tempo forte: a cama fecha e abre em dois tempos. */
    private markArrival(time: number, fade: number) {
        const open = this.open;
        const reveal = this.reveal;
        if (!open || !reveal) return;
        open.frequency.cancelScheduledValues(time);
        open.frequency.setValueAtTime(680, time);
        open.frequency.exponentialRampToValueAtTime(18000, time + fade);
        const g = reveal.gain;
        g.cancelScheduledValues(time);
        g.setValueAtTime(Math.max(0.0001, g.value), time);
        g.linearRampToValueAtTime(0.46, time + 0.05);
        g.linearRampToValueAtTime(1, time + fade);
    }

    private markBars(now: number) {
        const bar = Math.floor(this.beatAt(now) / 4);
        if (bar < 0 || bar <= this.lastBar) return;
        this.onBar?.(this.timeOfBeat(bar * 4));
        this.lastBar = bar;
    }

    private spawn(time: number, buffer: AudioBuffer, layer: number, fade: number) {
        const ctx = this.ctx;
        const bed = this.bed;
        if (!ctx || !bed) return;
        if (!this.span) this.lockSpan(buffer);
        const src = ctx.createBufferSource();
        const gain = ctx.createGain();
        src.buffer = buffer;
        src.loop = true;
        const pending = this.pending;
        const rateAtStart = pending && pending.when <= time + 0.0004 ? pending.rate : this.rate;
        src.playbackRate.setValueAtTime(rateAtStart, time);
        if (pending && pending.when > time + 0.001 && Math.abs(pending.rate - rateAtStart) > 1e-6) {
            src.playbackRate.setValueAtTime(pending.rate, pending.when);
        }
        const offset = Math.min(this.wrap(this.fileAt(time)), Math.max(0, buffer.duration - 0.001));
        gain.gain.setValueAtTime(0.0001, time);
        gain.gain.linearRampToValueAtTime(1, time + fade);
        src.connect(gain);
        gain.connect(bed);
        const prev = this.voice;
        try { src.start(time, offset); } catch { return; }
        this.segments = [{ t: time, file: offset, rate: rateAtStart }];
        if (pending && pending.when > time + 0.001) this.noteSegment(pending.when, pending.rate);
        const prevGain = this.voiceGain;
        this.voice = src;
        this.voiceGain = gain;
        this.layerHave = layer;
        this.pinPhase(layer);
        if (prev && prevGain) {
            prevGain.gain.cancelScheduledValues(time);
            prevGain.gain.setValueAtTime(Math.max(0.0001, prevGain.gain.value), time);
            prevGain.gain.linearRampToValueAtTime(0.0001, time + fade);
            try { prev.stop(time + fade + 0.02); } catch { /* já no fim */ }
            prev.onended = () => {
                try { prev.disconnect(); prevGain.disconnect(); } catch { /* já solto */ }
            };
        }
    }

    private stopVoice(at: number) {
        const prev = this.voice;
        const prevGain = this.voiceGain;
        this.voice = null;
        this.voiceGain = null;
        this.stopKicks(at);
        if (!prev) return;
        const t = Math.max(at, this.ctx?.currentTime ?? at);
        try {
            if (prevGain && this.ctx) {
                prevGain.gain.cancelScheduledValues(t);
                prevGain.gain.setValueAtTime(0.0001, t);
            }
            prev.stop(t);
        } catch { /* já parou */ }
        try { prev.disconnect(); } catch { /* já solto */ }
        try { prevGain?.disconnect(); } catch { /* já solto */ }
    }

    private kick(time: number) {
        const ctx = this.ctx;
        const dest = this.kickGain;
        const buf = this.finale ? this.kickHard : this.kickSoft;
        if (!ctx || !dest || !buf) return;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(dest);
        try { src.start(time); } catch { /* contexto fechado */ }
        const planned = { src, at: time };
        this.planned.push(planned);
        src.onended = () => {
            try { src.disconnect(); } catch { /* já solto */ }
            const index = this.kicks.indexOf(src);
            if (index >= 0) this.kicks.splice(index, 1);
            const mark = this.planned.indexOf(planned);
            if (mark >= 0) this.planned.splice(mark, 1);
        };
        this.kicks.push(src);
        if (this.kicks.length > 12) {
            const dropped = this.kicks.splice(0, this.kicks.length - 12);
            for (const old of dropped) {
                try { old.disconnect(); } catch { /* já solto */ }
            }
        }
    }

    private stopKicks(at: number) {
        const t = Math.max(at, this.ctx?.currentTime ?? at);
        this.planned = [];
        const live = this.kicks.splice(0, this.kicks.length);
        for (const src of live) {
            try { src.onended = null; src.stop(t); } catch { /* já tocou */ }
            try { src.disconnect(); } catch { /* já solto */ }
        }
    }

    /** Um clique marcado e ainda não renderizado morre aqui. O que já saiu fica. */
    private dropFutureKicks() {
        const now = this.ctx?.currentTime ?? 0;
        const bed = this.bed;
        let dropped = false;
        const keep: { src: AudioBufferSourceNode; at: number }[] = [];
        for (const item of this.planned) {
            if (item.at <= now + 0.004) {
                keep.push(item);
                continue;
            }
            dropped = true;
            try { item.src.onended = null; item.src.stop(); } catch { /* ainda na fila */ }
            try { item.src.disconnect(); } catch { /* já solto */ }
            const index = this.kicks.indexOf(item.src);
            if (index >= 0) this.kicks.splice(index, 1);
        }
        this.planned = keep;
        if (!dropped || !bed || !this.ctx) return;
        const g = bed.gain;
        g.cancelScheduledValues(now);
        g.setValueAtTime(Math.max(0.0001, g.value), now);
        g.linearRampToValueAtTime(1, now + 0.03);
    }

    private duck(time: number) {
        const bed = this.bed;
        if (!bed) return;
        const at = time;
        const crowded = this.grid > 1 || this.rate > 1.2;
        const depth = crowded ? 0.9 : this.finale ? (this.spec.air ? 0.62 : 0.55) : 0.84;
        const back = Math.min(0.05, this.period() * 0.32);
        const g = bed.gain;
        // A batida anterior já voltou a 1. Limpar a lista evita o áudio andar num histórico enorme.
        g.cancelScheduledValues(at);
        g.setValueAtTime(1, at);
        g.linearRampToValueAtTime(depth, at + 0.008);
        g.linearRampToValueAtTime(1, at + 0.008 + back);
    }

    private applyKickBus(seconds: number) {
        const ctx = this.ctx;
        const node = this.kickGain;
        if (!ctx || !node) return;
        const base = this.finale ? 0.42 : 0.34;
        node.gain.setTargetAtTime(this.musicLevel * base, ctx.currentTime, seconds);
    }

    private applyFinale() {
        const ctx = this.ctx;
        if (!ctx || !this.verbSend || !this.echoSend) return;
        const now = ctx.currentTime;
        const wet = this.finale ? (this.spec.air ? 0.34 : 0.3) : 0.0001;
        const slap = this.finale ? (this.spec.air ? 0.18 : 0.16) : 0.0001;
        this.setFx(this.finale);
        if (this.finale) {
            this.verbSend.gain.setTargetAtTime(wet, now, 0.25);
            this.echoSend.gain.setTargetAtTime(slap, now, 0.25);
        }
        this.applyKickBus(0.2);
    }

    /** A câmara e o eco só entram na onda final. No resto, o grafo fica seco. */
    private setFx(on: boolean) {
        const bed = this.bed;
        const music = this.musicNode;
        if (!bed || !music || !this.verbSend || !this.echoSend || !this.fxTone || !this.fxEcho) return;
        if (on === this.fxLive) return;
        this.fxLive = on;
        if (on) {
            this.mountImpulse(true);
            bed.connect(this.verbSend);
            bed.connect(this.echoSend);
            this.fxTone.connect(music);
            this.fxEcho.connect(music);
            return;
        }
        try { bed.disconnect(this.verbSend); } catch { /* já solto */ }
        try { bed.disconnect(this.echoSend); } catch { /* já solto */ }
        try { this.fxTone.disconnect(music); } catch { /* já solto */ }
        try { this.fxEcho.disconnect(music); } catch { /* já solto */ }
    }

    /** A peça inteira são cinco buffers grandes. Fica a que toca e a seguinte. */
    private keepLoaded() {
        for (let i = 0; i < this.decoded.length; i++) {
            if (this.stillWanted(i)) continue;
            this.decoded[i] = null;
            const job = this.jobs[i];
            if (!job) continue;
            void job.then(() => {
                if (this.stillWanted(i)) return;
                if (this.jobs[i] === job) this.jobs[i] = null;
                this.decoded[i] = null;
                this.rawJobs[i] = null;
            }).catch(() => {});
        }
    }

    private stillWanted(index: number): boolean {
        if (index === this.layerHave || index === this.layerWant) return true;
        const ahead = Math.max(this.layerHave, this.layerWant) + 1;
        return index === ahead && ahead < this.spec.urls.length;
    }

    private decode(index: number): Promise<AudioBuffer> {
        const have = this.decoded[index];
        if (have) return Promise.resolve(have);
        const pending = this.jobs[index];
        if (pending) {
            return pending.then((buffer) => {
                this.decoded[index] = buffer;
                return buffer;
            });
        }
        const job = (async () => {
            const raw = await this.bytes(index);
            if (!this.ctx) throw new Error('organ bed');
            const decoded = await scheduleDecode(this, this.rank(), () => {
                if (!this.ctx) return Promise.reject(new Error('organ bed'));
                return this.ctx.decodeAudioData(raw);
            });
            const buffer = this.fitLoop(decoded);
            this.decoded[index] = buffer;
            this.rawJobs[index] = null;
            if (!this.running && !this.span) this.lockSpan(buffer);
            this.keepLoaded();
            return buffer;
        })();
        this.jobs[index] = job;
        job.catch(() => {
            this.jobs[index] = null;
            this.rawJobs[index] = null;
        });
        return job;
    }

    /** Quem está jogando decodifica na frente. O outro órgão espera a run acabar. */
    private rank(): number {
        return this.want || this.running ? 2 : 0;
    }

    private bytes(index: number): Promise<ArrayBuffer> {
        const pending = this.rawJobs[index];
        if (pending) return pending;
        const hot = index === this.layerWant;
        const job = fetch(this.spec.urls[index], { priority: hot ? 'high' : 'low' }).then((res) => {
            if (!res.ok) throw new Error('organ bed');
            return res.arrayBuffer();
        });
        this.rawJobs[index] = job;
        job.catch(() => { this.rawJobs[index] = null; });
        return job;
    }

    /** A FFT da câmara espera um intervalo. As amostras já estão prontas e não mudam. */
    private mountImpulse(now = false) {
        const verb = this.verb;
        const impulse = this.impulse;
        if (!verb || !impulse || verb.buffer === impulse) return;
        const assign = () => {
            if (this.verb && this.impulse && this.verb.buffer !== this.impulse) this.verb.buffer = this.impulse;
        };
        if (now) {
            assign();
            return;
        }
        const idle = window.requestIdleCallback;
        const wait = this.spec.air ? 1600 : 700;
        if (typeof idle === 'function') idle(() => assign(), { timeout: wait });
        else window.setTimeout(assign, this.spec.air ? 360 : 80);
    }

    private chamber(ctx: BaseAudioContext): AudioBuffer {
        const sr = ctx.sampleRate;
        const seconds = this.spec.air ? 3.2 : 2.6;
        const len = Math.floor(sr * seconds);
        const impulse = ctx.createBuffer(2, len, sr);
        const cutoff = this.spec.air ? 2400 : 1300;
        const coef = 1 - Math.exp((-2 * Math.PI * cutoff) / sr);
        const tilt = this.spec.air ? 1.7 : 2.45;
        for (let ch = 0; ch < 2; ch++) {
            const data = impulse.getChannelData(ch);
            let low = 0;
            for (let i = 0; i < len; i++) {
                const noise = Math.random() * 2 - 1;
                low += (noise - low) * coef;
                const t = i / len;
                const air = this.spec.air ? noise * 0.35 + low * 0.65 : low;
                data[i] = air * Math.pow(1 - t, tilt) * (ch === 0 ? 1 : 0.92);
            }
            const taps = this.spec.air ? [0.011, 0.023, 0.041, 0.067] : [0.013, 0.027, 0.043];
            for (const tap of taps) {
                const i = Math.floor(tap * sr * (ch === 0 ? 1 : 1.07));
                if (i > 0 && i < len) data[i] += this.spec.air ? 0.28 : 0.45;
            }
        }
        return impulse;
    }

    /**
     * O clique do tiro, não um 808. A primeira amostra é o estalo.
     * O corpo é curto e agudo, para não brigar com o bumbo da faixa.
     */
    private renderKick() {
        const ctx = this.ctx;
        if (!ctx) return;
        const sr = 44100;
        const n = Math.floor(sr * 0.042);
        const buf = ctx.createBuffer(1, n, sr);
        const out = buf.getChannelData(0);
        const raw = new Float32Array(n);
        let phase = 0;
        let color = 0;
        let peak = 0;
        for (let i = 0; i < n; i++) {
            const t = i / sr;
            const white = Math.random() * 2 - 1;
            color = color * 0.22 + white * 0.78;
            const crack = white * Math.exp(-t / 0.0014);
            const snap = color * Math.exp(-t / 0.0036);
            const f = 220 + 1400 * Math.exp(-t / 0.0032);
            phase += (2 * Math.PI * f) / sr;
            const body = Math.sin(phase) * Math.exp(-t / 0.009);
            const s = crack * 1.05 + snap * 0.62 + body * 0.22;
            raw[i] = Math.tanh(s * 1.15);
            if (Math.abs(raw[i]) > peak) peak = Math.abs(raw[i]);
        }
        raw[0] = Math.sign(raw[0] || 1) * Math.max(Math.abs(raw[0]), peak);
        peak = 0;
        for (let i = 0; i < n; i++) if (Math.abs(raw[i]) > peak) peak = Math.abs(raw[i]);
        const g = peak > 0 ? 0.9 / peak : 1;
        for (let i = 0; i < n; i++) out[i] = raw[i] * g;
        this.kickSoft = this.gainCopy(buf, 0.72);
        this.kickHard = this.gainCopy(buf, 0.86);
    }

    /** O decoder às vezes emenda um quadro. O loop fica no tamanho desenhado, senão a batida escorrega. */
    private fitLoop(buffer: AudioBuffer): AudioBuffer {
        const ctx = this.ctx;
        if (!ctx) return buffer;
        const seconds = this.spec.loopBeats * this.beat0;
        const want = Math.round(seconds * buffer.sampleRate);
        if (buffer.length === want) return buffer;
        if (Math.abs(buffer.length - want) > Math.round(buffer.sampleRate * 0.04)) return buffer;
        const copy = ctx.createBuffer(buffer.numberOfChannels, want, buffer.sampleRate);
        const n = Math.min(buffer.length, want);
        for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
            copy.getChannelData(ch).set(buffer.getChannelData(ch).subarray(0, n));
        }
        return copy;
    }

    private lockSpan(buffer: AudioBuffer) {
        const designed = this.spec.loopBeats * this.beat0;
        if (Math.abs(buffer.duration - designed) < 0.02) {
            this.span = designed;
            this.beatSec = this.beat0;
            return;
        }
        this.span = buffer.duration;
        this.beatSec = buffer.duration / this.spec.loopBeats;
    }

    /** O mesmo kick, com o ganho que antes nascia num nó novo a cada tiro. */
    private gainCopy(src: AudioBuffer, gain: number): AudioBuffer {
        const ctx = this.ctx;
        if (!ctx) return src;
        const copy = ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
        for (let ch = 0; ch < src.numberOfChannels; ch++) {
            const from = src.getChannelData(ch);
            const to = copy.getChannelData(ch);
            for (let i = 0; i < from.length; i++) to[i] = from[i] * gain;
        }
        return copy;
    }
}

/**
 * Uma decodificação por vez. O órgão que está no ar passa na frente.
 * O outro fica na fila e não entra no meio da run.
 */
type DecodeSlot = {
    bed: OrganBed;
    priority: number;
    seq: number;
    run: () => Promise<void>;
};

const decodeSlots: DecodeSlot[] = [];
let decodeSeq = 0;
let decodeBusy = false;
let focusedBed: OrganBed | null = null;
let decodeWake: (() => void) | null = null;

function pokeDecode() {
    const wake = decodeWake;
    decodeWake = null;
    wake?.();
}

function promoteDecode(bed: OrganBed) {
    for (const slot of decodeSlots) {
        if (slot.bed === bed) slot.priority = 2;
    }
    pokeDecode();
}

function scheduleDecode<T>(bed: OrganBed, priority: number, run: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        decodeSlots.push({
            bed,
            priority,
            seq: decodeSeq++,
            run: () => {
                let pending: Promise<T>;
                try {
                    pending = run();
                } catch (err) {
                    reject(err);
                    return Promise.resolve();
                }
                return pending.then(resolve, reject);
            },
        });
        pokeDecode();
        void pumpDecode();
    });
}

async function pumpDecode() {
    if (decodeBusy) return;
    decodeBusy = true;
    try {
        for (;;) {
            let best = -1;
            for (let i = 0; i < decodeSlots.length; i++) {
                const slot = decodeSlots[i];
                if (focusedBed && slot.bed !== focusedBed && slot.priority < 2) continue;
                if (
                    best < 0 ||
                    slot.priority > decodeSlots[best].priority ||
                    (slot.priority === decodeSlots[best].priority && slot.seq < decodeSlots[best].seq)
                ) best = i;
            }
            if (best < 0) {
                if (decodeSlots.length === 0) break;
                await new Promise<void>((resolve) => {
                    const finish = () => {
                        clearTimeout(timer);
                        resolve();
                    };
                    const timer = setTimeout(() => {
                        if (decodeWake === finish) decodeWake = null;
                        resolve();
                    }, 400);
                    decodeWake = finish;
                });
                continue;
            }
            await new Promise((resolve) => setTimeout(resolve, 0));
            if (decodeSlots.length === 0) break;
            let pick = -1;
            for (let i = 0; i < decodeSlots.length; i++) {
                const slot = decodeSlots[i];
                if (focusedBed && slot.bed !== focusedBed && slot.priority < 2) continue;
                if (
                    pick < 0 ||
                    slot.priority > decodeSlots[pick].priority ||
                    (slot.priority === decodeSlots[pick].priority && slot.seq < decodeSlots[pick].seq)
                ) pick = i;
            }
            if (pick < 0) continue;
            const [slot] = decodeSlots.splice(pick, 1);
            try { await slot.run(); } catch { /* o chamador já recebeu a falha */ }
        }
    } finally {
        decodeBusy = false;
        if (decodeSlots.length) void pumpDecode();
    }
}
