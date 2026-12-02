/**
 * O coração em arquivo. Cinco mixes da mesma peça, a 135 BPM.
 * O relógio é o do áudio: um tiro por batida, o kick no mesmo instante.
 * Se a cadência muda, a peça inteira muda de tempo no tempo seguinte.
 * O loop tem 72 compassos (288 batidas, 128s). A cauda depois disso fica de fora,
 * senão o tempo forte escorrega a cada volta.
 */

import { SHOT_BPM } from '../constants';

const BEAT_SEC = 60 / SHOT_BPM;
const LOOP_BEATS = 288;

const URLS = [1, 2, 3, 4, 5].map(
    (n) => new URL(`../src/assets/music/heart/nivel-0${n}.wav`, import.meta.url).href,
);

export class HeartBed {
    failed = false;

    private ctx: AudioContext | null = null;
    private music: GainNode | null = null;
    private bed: GainNode | null = null;
    private trim: GainNode | null = null;
    private kickGain: GainNode | null = null;
    private kickBuf: AudioBuffer | null = null;
    private verbSend: GainNode | null = null;
    private echoSend: GainNode | null = null;
    private pre: DelayNode | null = null;
    private echo: DelayNode | null = null;
    private onBar: ((time: number) => void) | null = null;

    private decoded: Array<AudioBuffer | null> = [null, null, null, null, null];
    private jobs: Array<Promise<AudioBuffer> | null> = [null, null, null, null, null];

    private layerWant = 0;
    private layerHave = 0;
    private swapLayer: number | null = null;
    private finale = false;
    private pending = 1;
    private rate = 1;
    private beatSec = 60 / SHOT_BPM;
    private origin = 0;
    private originBeat = 0;
    private nextBeat = 0;
    private nextTime = 0;
    private resumeBeat = 0;
    private fresh = true;
    private want = false;
    private running = false;
    private token = 0;
    private voice: AudioBufferSourceNode | null = null;
    private voiceGain: GainNode | null = null;
    private kicks: AudioBufferSourceNode[] = [];
    private due: number[] = [];

    attach(ctx: AudioContext, music: GainNode, onBar: (time: number) => void) {
        if (this.ctx) return;
        this.ctx = ctx;
        this.music = music;
        this.onBar = onBar;

        this.bed = ctx.createGain();
        this.bed.gain.value = 1;
        this.trim = ctx.createGain();
        this.trim.gain.value = 0.5;
        this.bed.connect(this.trim);
        this.trim.connect(music);

        this.kickGain = ctx.createGain();
        this.kickGain.gain.value = 0.8;
        this.kickGain.connect(music);

        this.verbSend = ctx.createGain();
        this.verbSend.gain.value = 0.0001;
        this.echoSend = ctx.createGain();
        this.echoSend.gain.value = 0.0001;

        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 180;
        this.pre = ctx.createDelay(1);
        this.pre.delayTime.value = BEAT_SEC / 4;
        const verb = ctx.createConvolver();
        verb.buffer = this.chamber(ctx);
        const tone = ctx.createBiquadFilter();
        tone.type = 'lowpass';
        tone.frequency.value = 3200;

        this.bed.connect(this.verbSend);
        this.verbSend.connect(hp);
        hp.connect(this.pre);
        this.pre.connect(verb);
        verb.connect(tone);
        tone.connect(music);

        this.echo = ctx.createDelay(1.5);
        this.echo.delayTime.value = BEAT_SEC;
        const echoHp = ctx.createBiquadFilter();
        echoHp.type = 'highpass';
        echoHp.frequency.value = 160;
        const echoLp = ctx.createBiquadFilter();
        echoLp.type = 'lowpass';
        echoLp.frequency.value = 1600;
        const fb = ctx.createGain();
        fb.gain.value = 0.32;
        this.bed.connect(this.echoSend);
        this.echoSend.connect(this.echo);
        this.echo.connect(echoHp);
        echoHp.connect(echoLp);
        echoLp.connect(fb);
        fb.connect(this.echo);
        echoLp.connect(music);

        void this.renderKick().then((buf) => { this.kickBuf = buf; });
        void this.decode(0);
    }

    /** Primeira onda do órgão. A peça começa do zero. */
    prepareEntry() {
        this.resumeBeat = 0;
        this.fresh = true;
        this.layerWant = 0;
        this.swapLayer = null;
        this.finale = false;
        this.applyFinale();
    }

    leave() {
        this.hold();
        this.prepareEntry();
    }

    /** Fase 0..4 usa o arquivo. A sexta onda repete a quinta, molhada. */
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
            if (next + 1 < URLS.length) void this.decode(next + 1);
        }).catch(() => {});
    }

    /** O intervalo do tiro, em ms. O tempo novo entra na batida seguinte. */
    setInterval(ms: number) {
        const span = Math.max(0.05, ms / 1000);
        const rate = this.beatSec / span;
        if (Math.abs(rate - this.pending) < 0.0008) return;
        this.pending = Math.max(0.5, Math.min(8, rate));
    }

    driving(): boolean {
        return this.running;
    }

    hold() {
        this.want = false;
        this.token++;
        if (this.running && this.ctx) {
            const now = this.ctx.currentTime;
            this.resumeBeat = this.originBeat + (now - this.origin) * this.rate / this.beatSec;
            this.fresh = false;
        }
        this.running = false;
        this.due.length = 0;
        this.stopVoice(this.ctx ? this.ctx.currentTime : 0);
    }

    start() {
        if (!this.ctx || !this.music) return;
        this.want = true;
        const token = ++this.token;
        const layer = this.layerWant;
        void this.decode(layer).then(() => {
            if (!this.want || token !== this.token || !this.ctx) return;
            this.failed = false;
            this.layerHave = layer;
            this.go();
        }).catch(() => {
            if (token === this.token) this.failed = true;
        });
    }

    pump() {
        if (!this.running || !this.ctx) return;
        const now = this.ctx.currentTime;
        if (this.nextTime < now - 0.03) {
            const beatNow = this.originBeat + (now - this.origin) * this.rate / this.beatSec;
            this.nextBeat = Math.ceil(beatNow - 0.0001);
            this.nextTime = this.timeOf(this.nextBeat);
            this.due.length = 0;
        }
        let guard = 0;
        while (this.nextTime <= now + 0.1 && guard++ < 6) {
            if (this.nextTime >= now - 0.02) this.commit(this.nextTime, this.nextBeat);
            this.nextBeat += 1;
            this.nextTime = this.timeOf(this.nextBeat);
        }
    }

    take(): 'kick' | null {
        if (!this.running || !this.ctx || this.due.length === 0) return null;
        const now = this.ctx.currentTime;
        while (this.due.length > 1 && this.due[0] < now - 0.05) this.due.shift();
        if (this.due[0] > now + 0.016) return null;
        this.due.shift();
        return 'kick';
    }

    private go() {
        const ctx = this.ctx;
        if (!ctx) return;
        const when = ctx.currentTime + 0.04;
        const beat = this.fresh ? 0 : Math.ceil(this.resumeBeat - 1e-4);
        this.fresh = false;
        this.rate = this.pending;
        this.origin = when;
        this.originBeat = beat;
        this.nextBeat = beat;
        this.nextTime = when;
        this.running = true;
        this.stopVoice(when);
        this.pump();
    }

    private timeOf(beat: number): number {
        return this.origin + (beat - this.originBeat) * this.beatSec / this.rate;
    }

    private commit(time: number, beat: number) {
        const ctx = this.ctx;
        if (!ctx) return;
        const when = time < ctx.currentTime ? ctx.currentTime + 0.005 : time;
        const wanted = this.swapLayer ?? this.layerHave;
        const ready = this.decoded[wanted];
        const layer = ready ? wanted : this.layerHave;
        const buffer = this.decoded[layer];
        const rateChanged = Math.abs(this.pending - this.rate) > 0.0015;
        const layerChanged = !!ready && this.swapLayer !== null && layer !== this.layerHave;
        const wrapped = ((beat % LOOP_BEATS) + LOOP_BEATS) % LOOP_BEATS;
        const loopEdge = wrapped === 0 && this.voice !== null && beat !== this.originBeat;
        if (buffer && (!this.voice || rateChanged || layerChanged || loopEdge)) {
            const fade = !this.voice ? 0.02 : layerChanged ? 0.09 : 0.012;
            if (layerChanged || this.swapLayer === null || layer === wanted) this.swapLayer = null;
            this.layerHave = layer;
            this.origin = when;
            this.originBeat = beat;
            this.rate = this.pending;
            this.tune(when, this.rate);
            this.spawn(when, beat, this.rate, buffer, fade);
        }
        this.kick(when);
        this.duck(when);
        if (((beat % 4) + 4) % 4 === 0) this.onBar?.(when);
        this.due.push(when);
        if (this.due.length > 8) this.due.splice(0, this.due.length - 8);
    }

    private spawn(time: number, beat: number, rate: number, buffer: AudioBuffer, fade: number) {
        const ctx = this.ctx;
        const bed = this.bed;
        if (!ctx || !bed) return;
        const src = ctx.createBufferSource();
        const gain = ctx.createGain();
        src.buffer = buffer;
        src.loop = true;
        src.playbackRate.value = rate;
        src.playbackRate.setValueAtTime(rate, time);
        const wrapped = ((beat % LOOP_BEATS) + LOOP_BEATS) % LOOP_BEATS;
        const offset = Math.min(Math.max(0, buffer.duration - 0.001), wrapped * this.beatSec);
        gain.gain.setValueAtTime(0.0001, time);
        gain.gain.linearRampToValueAtTime(1, time + fade);
        src.connect(gain);
        gain.connect(bed);
        try { src.start(time, offset); } catch { return; }
        const prev = this.voice;
        const prevGain = this.voiceGain;
        this.voice = src;
        this.voiceGain = gain;
        if (prev && prevGain) {
            prevGain.gain.cancelScheduledValues(time);
            prevGain.gain.setValueAtTime(Math.max(0.0001, prevGain.gain.value), time);
            prevGain.gain.linearRampToValueAtTime(0.0001, time + fade);
            try { prev.stop(time + fade + 0.02); } catch { /* já no fim */ }
        }
    }

    private stopVoice(at: number) {
        const prev = this.voice;
        const prevGain = this.voiceGain;
        this.voice = null;
        this.voiceGain = null;
        this.stopKicks(at);
        if (!prev) return;
        try {
            if (prevGain && this.ctx) {
                const t = Math.max(at, this.ctx.currentTime);
                prevGain.gain.cancelScheduledValues(t);
                prevGain.gain.setValueAtTime(0.0001, t);
            }
            prev.stop(Math.max(at, this.ctx?.currentTime ?? at));
        } catch { /* já parou */ }
    }

    private kick(time: number) {
        const ctx = this.ctx;
        const dest = this.kickGain;
        const buf = this.kickBuf;
        if (!ctx || !dest || !buf) return;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const g = ctx.createGain();
        g.gain.value = this.finale ? 1.12 : 0.9;
        src.connect(g);
        g.connect(dest);
        try { src.start(time); } catch { /* contexto fechado */ }
        this.kicks.push(src);
        if (this.kicks.length > 12) this.kicks.splice(0, this.kicks.length - 12);
    }

    private stopKicks(at: number) {
        const t = Math.max(at, this.ctx?.currentTime ?? at);
        for (const src of this.kicks) {
            try { src.stop(t); } catch { /* já tocou */ }
        }
        this.kicks.length = 0;
    }

    private duck(time: number) {
        const bed = this.bed;
        if (!bed) return;
        const span = this.beatSec / this.rate;
        const depth = this.finale ? 0.55 : 0.78;
        const back = Math.min(0.11, span * 0.4);
        const g = bed.gain;
        g.setValueAtTime(1, time);
        g.linearRampToValueAtTime(depth, time + 0.014);
        g.linearRampToValueAtTime(1, time + 0.014 + back);
    }

    private tune(time: number, rate: number) {
        const beat = this.beatSec / Math.max(0.25, rate);
        if (this.pre) this.pre.delayTime.setValueAtTime(Math.min(0.9, beat / 4), time);
        if (this.echo) this.echo.delayTime.setValueAtTime(Math.min(1.4, beat), time);
    }

    private applyFinale() {
        const ctx = this.ctx;
        if (!ctx || !this.verbSend || !this.echoSend || !this.kickGain) return;
        const now = ctx.currentTime;
        const wet = this.finale ? 0.3 : 0.0001;
        const slap = this.finale ? 0.16 : 0.0001;
        const kick = this.finale ? 0.96 : 0.8;
        this.verbSend.gain.setTargetAtTime(wet, now, 0.25);
        this.echoSend.gain.setTargetAtTime(slap, now, 0.25);
        this.kickGain.gain.setTargetAtTime(kick, now, 0.2);
    }

    private decode(index: number): Promise<AudioBuffer> {
        const have = this.decoded[index];
        if (have) return Promise.resolve(have);
        const pending = this.jobs[index];
        if (pending) return pending;
        const job = (async () => {
            const res = await fetch(URLS[index]);
            if (!res.ok || !this.ctx) throw new Error('heart bed');
            const raw = await res.arrayBuffer();
            const buffer = await this.ctx.decodeAudioData(raw.slice(0));
            this.decoded[index] = buffer;
            this.beatSec = buffer.duration / LOOP_BEATS;
            return buffer;
        })();
        this.jobs[index] = job;
        job.catch(() => { this.jobs[index] = null; });
        return job;
    }

    private chamber(ctx: BaseAudioContext): AudioBuffer {
        const sr = ctx.sampleRate;
        const len = Math.floor(sr * 2.6);
        const impulse = ctx.createBuffer(2, len, sr);
        const coef = 1 - Math.exp((-2 * Math.PI * 1300) / sr);
        for (let ch = 0; ch < 2; ch++) {
            const data = impulse.getChannelData(ch);
            let low = 0;
            for (let i = 0; i < len; i++) {
                const noise = Math.random() * 2 - 1;
                low += (noise - low) * coef;
                const t = i / len;
                data[i] = low * Math.pow(1 - t, 2.45) * (ch === 0 ? 1 : 0.9);
            }
            for (const tap of [0.013, 0.027, 0.043]) {
                const i = Math.floor(tap * sr * (ch === 0 ? 1 : 1.07));
                if (i > 0 && i < len) data[i] += 0.45;
            }
        }
        return impulse;
    }

    private renderKick(): Promise<AudioBuffer> {
        const sr = 44100;
        const dur = 0.12;
        const offline = new OfflineAudioContext(1, Math.ceil(sr * dur), sr);
        const osc = offline.createOscillator();
        const body = offline.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(172, 0);
        osc.frequency.exponentialRampToValueAtTime(47, 0.048);
        body.gain.setValueAtTime(0.86, 0);
        body.gain.exponentialRampToValueAtTime(0.001, 0.11);
        osc.connect(body);

        const clickLen = Math.floor(sr * 0.008);
        const noise = offline.createBuffer(1, clickLen, sr);
        const samples = noise.getChannelData(0);
        for (let i = 0; i < clickLen; i++) samples[i] = (Math.random() * 2 - 1) * (1 - i / clickLen);
        const click = offline.createBufferSource();
        click.buffer = noise;
        const clickHp = offline.createBiquadFilter();
        clickHp.type = 'highpass';
        clickHp.frequency.value = 1400;
        const clickG = offline.createGain();
        clickG.gain.setValueAtTime(0.42, 0);
        clickG.gain.exponentialRampToValueAtTime(0.001, 0.012);
        click.connect(clickHp);
        clickHp.connect(clickG);

        const sub = offline.createOscillator();
        const subG = offline.createGain();
        sub.type = 'sine';
        sub.frequency.setValueAtTime(54, 0);
        subG.gain.setValueAtTime(0.34, 0);
        subG.gain.exponentialRampToValueAtTime(0.001, 0.09);
        sub.connect(subG);

        const out = offline.createGain();
        out.gain.value = 0.92;
        body.connect(out);
        clickG.connect(out);
        subG.connect(out);
        out.connect(offline.destination);
        osc.start(0);
        sub.start(0);
        click.start(0);
        osc.stop(dur);
        sub.stop(dur);
        return offline.startRendering();
    }
}
