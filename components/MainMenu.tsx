
import React, { useEffect, useLayoutEffect, useState } from 'react';
import { Difficulty, Language } from '../types';
import { TEXTS } from '../constants';
import { audioManager } from '../services/audioManager';
import { IntroSequence } from './IntroSequence';
import { useScreenPresence } from './screenPresence';
import vitalRaw from '../src/vectors/vital.svg?raw';

// Vectors live in src/vectors. The virus stays an image so the idle motion
// and the button hit-test keep the same element. Vital is inline so the eye
// bloom and the charge in the guns actually run.
const VIRUS = new URL('../src/vectors/virus.svg', import.meta.url).href;
const VITAL_HREF = new URL('../src/vectors/vital.svg', import.meta.url).href;
const BACKGROUND = new URL('../src/assets/background.jpg', import.meta.url).href;
const VITAL_MARKUP = vitalRaw
    .replace(/^<\?xml[^>]*>\s*/, '')
    .replace(
        /<svg\b[^>]*>/,
        '<svg class="vital-hero" viewBox="0 0 1289 1221" role="img" aria-label="Vital" xmlns="http://www.w3.org/2000/svg">'
    );

const MenuButton = ({ onClick, children, variant = 'primary', selected = false }: any) => {
    const base = "w-full py-2 lg:py-4 font-bold text-[10px] lg:text-xl tracking-widest uppercase clip-path-polygon transition-all hover:scale-105 shadow-[0_0_10px_rgba(0,0,0,0.4)] lg:shadow-[0_0_20px_rgba(0,0,0,0.4)] relative overflow-hidden group";
    let colors = "";
    
    if (variant === 'primary') {
        colors = "bg-red-600 hover:bg-red-500 text-black shadow-[0_0_10px_rgba(255,0,0,0.4)]";
    } else if (variant === 'secondary') {
        colors = selected 
          ? "bg-white text-black border border-white shadow-[0_0_10px_white]"
          : "bg-white/10 hover:bg-white/20 text-white border border-white/10";
    } else if (variant === 'success') {
        colors = "bg-green-600 hover:bg-green-500 text-black shadow-[0_0_10px_rgba(0,255,0,0.4)]";
    }
    
    return (
      <button onClick={onClick} data-menu-hit={variant === 'secondary' ? '' : undefined} className={`${base} ${colors}`} style={{clipPath: 'polygon(5% 0, 100% 0, 100% 70%, 95% 100%, 0 100%, 0 30%)'}}>
        <span className="relative z-10">{children}</span>
        <div className="absolute inset-0 bg-white/10 translate-x-[-100%] group-hover:translate-x-[100%] transition-transform duration-500"></div>
      </button>
    );
};

type VirusSlot = { x: number; y: number };

const FALLBACK_SLOTS: VirusSlot[] = [
    { x: 58, y: 14 },
    { x: 90, y: 11 },
    { x: 56, y: 78 },
    { x: 95, y: 60 },
];

// Pockets around Vital: above the left gun, the top-right corner, the dark
// gap left of his hip, and the open flank beside his right arm. Measured from
// his sprite so the same composition holds on a phone and on a wide screen.
const layoutBox = (el: HTMLElement, stage: HTMLElement) => {
    let x = 0;
    let y = 0;
    let node: HTMLElement | null = el;
    while (node && node !== stage) {
        x += node.offsetLeft;
        y += node.offsetTop;
        node = node.offsetParent as HTMLElement | null;
    }
    return { left: x, top: y, width: el.offsetWidth, height: el.offsetHeight, right: x + el.offsetWidth };
};

const measureVirusSlots = (): VirusSlot[] | null => {
    const stage = document.querySelector('.menu-stage') as HTMLElement | null;
    const vital = document.querySelector('.vital-anchor') as HTMLElement | null;
    if (!stage || !vital) return null;
    const s = {
        left: 0,
        top: 0,
        width: stage.clientWidth,
        height: stage.clientHeight,
        right: stage.clientWidth,
        bottom: stage.clientHeight,
    };
    const v = layoutBox(vital, stage);
    if (s.width < 10 || v.width < 10) return null;

    const menuRight = [...document.querySelectorAll<HTMLElement>('[data-menu-hit]')]
        .reduce((max, el) => Math.max(max, layoutBox(el, stage).right), 0);
    const pct = (x: number, y: number): VirusSlot => ({
        x: ((x - s.left) / s.width) * 100,
        y: ((y - s.top) / s.height) * 100,
    });
    const radii = [0.09, 0.07, 0.06, 0.065].map((part) => s.height * part);
    const clearOfMenu = (x: number, radius: number) => Math.max(x, menuRight + radius + 10);
    const onScreen = (slot: VirusSlot, radius: number): VirusSlot => ({
        x: Math.min(98, Math.max((radius / s.width) * 100 + 1, slot.x)),
        y: Math.min(96, Math.max((radius / s.height) * 100 + 1, slot.y)),
    });

    const gap = v.left - menuRight;
    const sky = pct(
        clearOfMenu(menuRight + Math.max(gap * 0.72, radii[0]), radii[0]),
        Math.max(s.top + radii[0] * 0.45, v.top - radii[0] * 0.45)
    );
    const corner = pct(
        Math.min(s.right - radii[1] - 8, v.right - v.width * 0.18),
        Math.max(s.top + radii[1] * 0.4, v.top - s.height * 0.05)
    );
    const hip = pct(
        clearOfMenu((menuRight + v.left) / 2, radii[2]),
        v.top + v.height * 0.7
    );
    const flank = pct(
        Math.min(s.right - radii[3] - 6, v.left + v.width * 0.93),
        v.top + v.height * 0.48
    );

    return [sky, corner, hip, flank].map((slot, index) => onScreen(slot, radii[index]));
};

const useVirusSlots = (active: boolean) => {
    const [slots, setSlots] = useState<VirusSlot[]>(FALLBACK_SLOTS);
    const [placed, setPlaced] = useState(false);
    const [order, setOrder] = useState([0, 1, 2, 3]);

    useEffect(() => {
        if (!active) return;
        let frame = 0;
        const measure = () => {
            const next = measureVirusSlots();
            if (next) {
                setSlots(next);
                setPlaced(true);
            }
        };
        frame = requestAnimationFrame(() => requestAnimationFrame(measure));
        window.addEventListener('resize', measure);
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener('resize', measure);
        };
    }, [active]);

    useEffect(() => {
        if (!active) return;
        let timer = 0;
        const hop = () => {
            setOrder((prev) => {
                const next = [...prev];
                const a = Math.floor(Math.random() * next.length);
                let b = Math.floor(Math.random() * (next.length - 1));
                if (b >= a) b += 1;
                [next[a], next[b]] = [next[b], next[a]];
                return next;
            });
            timer = window.setTimeout(hop, 20000 + Math.random() * 16000);
        };
        timer = window.setTimeout(hop, 22000 + Math.random() * 8000);
        return () => window.clearTimeout(timer);
    }, [active]);

    return { slots: order.map((index) => slots[index]), placed };
};

interface MainMenuProps {
    isVisible: boolean;
    language: Language;
    difficulty: Difficulty;
    isPlatinum: boolean;
    onStart: () => void;
    onManual: () => void;
    onSettings: () => void;
    onAchievements: () => void;
    onRanking: () => void;
    onLanguageChange: (lang: Language) => void;
    onDifficultyChange: (diff: Difficulty) => void;
}

export const MainMenu: React.FC<MainMenuProps> = (props) => {
    const { isVisible, isPlatinum } = props;
    
    const [showIntro, setShowIntro] = useState(true);
    const [warm, setWarm] = useState(false);
    const [shout, setShout] = useState(false);
    const [cast, setCast] = useState<'hold' | 'play' | 'set'>('hold');
    const present = useScreenPresence(isVisible && !showIntro);
    const viruses = useVirusSlots(warm);

    useEffect(() => {
        const preload = [BACKGROUND, VIRUS, VITAL_HREF];
        for (const src of preload) {
            const img = new Image();
            img.decoding = 'async';
            img.src = src;
            img.decode?.().catch(() => {});
        }
        const fonts = document.fonts;
        if (fonts?.load) {
            void fonts.load('700 96px Impact').catch(() => {});
            void fonts.load('700 48px "Chakra Petch"').catch(() => {});
            void fonts.load('500 48px Teko').catch(() => {});
        }
        // O logo pinta primeiro. O menu monta no preto, antes do grito, e já está quente quando aparece.
        const id = window.setTimeout(() => setWarm(true), 360);
        return () => window.clearTimeout(id);
    }, []);

    useLayoutEffect(() => {
        if (showIntro || !isVisible) return;
        let timers: number[] = [];
        let safety = 0;
        const clear = () => {
            timers.forEach((id) => window.clearTimeout(id));
            timers = [];
            window.clearTimeout(safety);
            safety = 0;
        };
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const arm = (delayMs: number) => {
            clear();
            if (reduced || delayMs <= -40) {
                setShout(true);
                setCast('set');
                return;
            }
            setShout(false);
            setCast('hold');
            timers.push(window.setTimeout(() => {
                setShout(true);
                setCast('play');
            }, delayMs));
        };
        audioManager.bindMenuIntro(arm);
        const already = audioManager.menuIntroDelay();
        if (reduced) {
            setShout(true);
            setCast('set');
        } else if (already === null) {
            setShout(false);
            setCast('hold');
            safety = window.setTimeout(() => {
                setShout(true);
                setCast('play');
            }, 2800);
        } else {
            arm(already);
        }
        audioManager.startMenuMusic();
        audioManager.setMenuMuffle(false);
        return () => {
            clear();
            audioManager.bindMenuIntro(null);
        };
    }, [showIntro, isVisible]);

    useEffect(() => {
        if (showIntro || !isVisible || cast === 'hold') return;
        let frame = 0;
        let last = 0;
        const tick = (now: number) => {
            frame = requestAnimationFrame(tick);
            if (now - last < 90) return;
            last = now;
            const viruses = document.querySelectorAll('.virus-route img');
            const buttons = document.querySelectorAll('[data-menu-hit]');
            const boxes: DOMRect[] = [];
            viruses.forEach((el) => boxes.push(el.getBoundingClientRect()));
            buttons.forEach((btn) => {
                const b = btn.getBoundingClientRect();
                const hit = boxes.some((v) => v.left < b.right - 6 && v.right > b.left + 6 && v.top < b.bottom - 6 && v.bottom > b.top + 6);
                btn.classList.toggle('menu-hit', hit);
            });
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [showIntro, isVisible, cast]);

    // FAILSAFE: Trigger Fullscreen on Start
    const handleStartWithFullscreen = () => {
        // Tentativa de Modo Imersivo via Web API
        const elem = document.documentElement;
        if (elem.requestFullscreen) {
            elem.requestFullscreen().catch(() => {});
        } else if ((elem as any).webkitRequestFullscreen) {
            (elem as any).webkitRequestFullscreen();
        }
        
        audioManager.menuAccent('play');
        props.onStart();
    };

    const menuLive = warm && (isVisible || present.alive);
    if (!showIntro && !menuLive) return null;

    return (
        <>
        {showIntro && <IntroSequence onComplete={() => setShowIntro(false)} />}
        {menuLive && (
        <div
            className={`absolute inset-0 bg-black flex items-center justify-center z-50 overflow-hidden ${!showIntro && present.phase === 'out' ? 'screen-out' : ''}`}
            aria-hidden={showIntro}
            style={showIntro ? { pointerEvents: 'none' } : undefined}
        >
            <style>{`
                @keyframes vital-breath {
                    0%, 100% { transform: scaleX(1) scaleY(1) rotate(0deg); }
                    22% { transform: scaleX(0.96) scaleY(1.07) rotate(-0.75deg); }
                    48% { transform: scaleX(1.02) scaleY(0.982) rotate(0.35deg); }
                    74% { transform: scaleX(1.065) scaleY(0.955) rotate(1deg); }
                }
                @keyframes vital-dash {
                    0% { opacity: 0; transform: translate3d(46%, 8%, 0) skewX(-8deg); }
                    14% { opacity: 1; transform: translate3d(22%, 3%, 0) skewX(-6deg); }
                    68% { opacity: 1; transform: translate3d(-2.4%, -0.8%, 0) skewX(2deg); }
                    100% { opacity: 1; transform: translate3d(0, 0, 0) skewX(0deg); }
                }
                @keyframes vital-echo {
                    0% { opacity: 0; transform: translate3d(62%, 12%, 0) skewX(-10deg); }
                    24% { opacity: 0.38; }
                    100% { opacity: 0; transform: translate3d(16%, 3%, 0) skewX(-2deg); }
                }
                @keyframes dash-streak {
                    0% { opacity: 0; transform: scaleX(0.18) translateX(18%); }
                    26% { opacity: 0.95; }
                    100% { opacity: 0; transform: scaleX(1) translateX(-10%); }
                }
                @keyframes virus-from-top {
                    0% { opacity: 0; transform: translate3d(2vw, -42vh, 0) skewY(7deg) scale(0.82); }
                    22% { opacity: 1; }
                    70% { transform: translate3d(0, 1.6vh, 0) skewY(-1deg) scale(1.03); }
                    100% { opacity: 1; transform: none; }
                }
                @keyframes virus-from-right {
                    0% { opacity: 0; transform: translate3d(40vw, 6vh, 0) skewX(-14deg) scale(0.78); }
                    18% { opacity: 1; }
                    72% { transform: translate3d(-1.4vw, 0, 0) skewX(2deg) scale(1.04); }
                    100% { opacity: 1; transform: none; }
                }
                @keyframes virus-from-low {
                    0% { opacity: 0; transform: translate3d(10vw, 36vh, 0) skewX(-8deg) scale(0.84); }
                    24% { opacity: 1; }
                    100% { opacity: 1; transform: none; }
                }
                @keyframes virus-smear {
                    0% { opacity: 0; transform: translate(-88%, -50%) scaleX(0.2); }
                    32% { opacity: 0.92; transform: translate(-72%, -50%) scaleX(1); }
                    100% { opacity: 0; transform: translate(-42%, -50%) scaleX(1.25); }
                }
                @keyframes bg-arrive {
                    from { opacity: 0; transform: scale(1.06); }
                    to { opacity: 1; transform: scale(1); }
                }
                @keyframes menu-arrive {
                    from { opacity: 0; transform: translate3d(-96px, 18px, 0); }
                    to { opacity: 1; transform: translate3d(0, 0, 0); }
                }
                @keyframes virus-idle-a {
                    0%, 68% { transform: translate(-50%, -50%) rotate(-3deg); }
                    84% { transform: translate(-50%, -50%) translate3d(5px, -7px, 0) rotate(2deg); }
                    100% { transform: translate(-50%, -50%) rotate(-3deg); }
                }
                @keyframes virus-idle-b {
                    0%, 74% { transform: translate(-50%, -50%) rotate(4deg); }
                    88% { transform: translate(-50%, -50%) translate3d(-6px, 5px, 0) rotate(-1deg); }
                    100% { transform: translate(-50%, -50%) rotate(4deg); }
                }
                @keyframes virus-idle-c {
                    0%, 62% { transform: translate(-50%, -50%) rotate(1deg); }
                    80% { transform: translate(-50%, -50%) translate3d(4px, 8px, 0) rotate(-3deg); }
                    100% { transform: translate(-50%, -50%) rotate(1deg); }
                }
                @keyframes virus-idle-d {
                    0%, 78% { transform: translate(-50%, -50%) rotate(-2deg); }
                    90% { transform: translate(-50%, -50%) translate3d(-4px, -6px, 0) rotate(3deg); }
                    100% { transform: translate(-50%, -50%) rotate(-2deg); }
                }
                .anim-vital { animation: vital-breath 6.5s linear infinite; transform-origin: center bottom; animation-play-state: paused; }
                .vital-slot.is-set .anim-vital { animation-play-state: running; }
                .vital-slot.is-in .anim-vital { animation-play-state: running; animation-delay: 1.25s; }
                .vital-hero { height: 100%; width: auto; display: block; overflow: visible; }
                .vital-anchor { opacity: 0; }
                .vital-slot.is-set .vital-anchor { opacity: 1; }
                .vital-slot.is-in .vital-anchor { animation: vital-dash 0.5s cubic-bezier(0.08, 0.72, 0.16, 1) 0.7s both; will-change: transform, opacity; }
                .vital-echo {
                    position: absolute;
                    right: 0;
                    bottom: 0;
                    height: 100%;
                    aspect-ratio: 1289 / 1221;
                    background-repeat: no-repeat;
                    background-position: right bottom;
                    background-size: contain;
                    pointer-events: none;
                    opacity: 0;
                    filter: blur(1.5px);
                    will-change: transform, opacity;
                }
                .vital-slot.is-in .echo-a { animation: vital-echo 0.52s cubic-bezier(0.12, 0.7, 0.2, 1) 0.78s both; }
                .vital-slot.is-in .echo-b { animation: vital-echo 0.52s cubic-bezier(0.12, 0.7, 0.2, 1) 0.88s both; }
                .dash-streak {
                    position: absolute;
                    right: -6%;
                    bottom: 16%;
                    width: min(68vw, 880px);
                    height: 24%;
                    z-index: 19;
                    pointer-events: none;
                    opacity: 0;
                    background: linear-gradient(90deg, transparent 0%, rgba(120, 230, 255, 0) 16%, rgba(186, 246, 255, 0.55) 64%, rgba(255, 255, 255, 0.95) 100%);
                    filter: blur(11px);
                    mix-blend-mode: screen;
                    will-change: transform, opacity;
                    transform-origin: right center;
                }
                .dash-streak.is-platinum {
                    background: linear-gradient(90deg, transparent 0%, rgba(255, 196, 80, 0) 16%, rgba(255, 214, 120, 0.55) 64%, rgba(255, 248, 220, 0.95) 100%);
                }
                .dash-streak.is-in { animation: dash-streak 0.48s ease-out 0.7s both; }
                .bg-arrive { animation: bg-arrive 1.2s cubic-bezier(0.16, 1, 0.3, 1) both; }
                .menu-arrive { animation: menu-arrive 0.95s cubic-bezier(0.16, 1, 0.3, 1) 0.22s both; }
                .title-vital, .title-rush { opacity: 0; }
                .title-rush { transform-origin: left center; }
                .title-vital.is-on { animation: vital-hit 0.48s cubic-bezier(0.16, 1.15, 0.3, 1) both; }
                .title-rush.is-on { animation: rush-hold 0.82s cubic-bezier(0.16, 1, 0.3, 1) 0.32s both; }
                .shout-wash {
                    position: absolute;
                    inset: -30% -8% -55% -6%;
                    pointer-events: none;
                    background: radial-gradient(ellipse at 28% 45%, rgba(255, 24, 24, 0.5), rgba(255, 0, 0, 0) 68%);
                    opacity: 0;
                    z-index: 0;
                }
                .shout-wash.is-on { animation: shout-wash 0.64s ease-out both; }
                .title-vital, .title-rush { position: relative; z-index: 1; }
                @keyframes vital-hit {
                    0% { opacity: 0; transform: translate3d(0, 16px, 0) scale(1.14); }
                    42% { opacity: 1; transform: translate3d(0, -2px, 0) scale(1.03); }
                    100% { opacity: 1; transform: none; }
                }
                @keyframes rush-hold {
                    0% { opacity: 0; transform: scaleX(1.34) translate3d(0, 8px, 0); }
                    100% { opacity: 0.8; transform: scaleX(1) translate3d(0, 0, 0); }
                }
                @keyframes shout-wash {
                    0% { opacity: 0; transform: scale(0.9); }
                    24% { opacity: 1; transform: scale(1); }
                    100% { opacity: 0; transform: scale(1.06); }
                }
                .virus-route {
                    position: absolute;
                    left: 0;
                    top: 0;
                    z-index: 16;
                    width: 100%;
                    height: 100%;
                    pointer-events: none;
                }
                .virus-route.is-settled {
                    transition: transform 7.5s cubic-bezier(0.45, 0.02, 0.2, 1);
                }
                .virus-dash { opacity: 0; }
                .virus-dash.is-set { opacity: 1; }
                .virus-dash.is-in { will-change: transform, opacity; }
                .virus-from-0.is-in { animation: virus-from-top 0.48s cubic-bezier(0.08, 0.74, 0.18, 1) 1.16s both; }
                .virus-from-1.is-in { animation: virus-from-right 0.44s cubic-bezier(0.08, 0.74, 0.18, 1) 1.28s both; }
                .virus-from-2.is-in { animation: virus-from-low 0.5s cubic-bezier(0.08, 0.74, 0.18, 1) 1.4s both; }
                .virus-from-3.is-in { animation: virus-from-right 0.42s cubic-bezier(0.08, 0.74, 0.18, 1) 1.52s both; }
                .virus-smear {
                    position: absolute;
                    left: 0;
                    top: 0;
                    border-radius: 999px;
                    background: linear-gradient(90deg, transparent, rgba(80, 255, 130, 0.08) 18%, rgba(220, 255, 230, 0.95));
                    filter: blur(7px);
                    opacity: 0;
                    will-change: transform, opacity;
                    pointer-events: none;
                    transform-origin: right center;
                }
                .virus-dash.is-in .virus-smear { animation: virus-smear 0.4s ease-out both; }
                .virus-from-0.is-in .virus-smear { animation-delay: 1.16s; }
                .virus-from-1.is-in .virus-smear { animation-delay: 1.28s; }
                .virus-from-2.is-in .virus-smear { animation-delay: 1.4s; }
                .virus-from-3.is-in .virus-smear { animation-delay: 1.52s; }
                .virus-idle-a { animation: virus-idle-a 11s ease-in-out infinite; }
                .virus-idle-b { animation: virus-idle-b 13.5s ease-in-out infinite; }
                .virus-idle-c { animation: virus-idle-c 9.5s ease-in-out infinite; }
                .virus-idle-d { animation: virus-idle-d 15s ease-in-out infinite; }
                @media (prefers-reduced-motion: reduce) {
                    .title-vital.is-on, .title-rush.is-on,
                    .menu-arrive, .vital-slot.is-in .vital-anchor, .virus-dash.is-in, .shout-wash.is-on,
                    .bg-arrive, .anim-vital, .dash-streak.is-in, .vital-echo {
                        animation: none !important;
                        transform: none !important;
                        filter: none !important;
                    }
                    .title-vital.is-on, .menu-arrive, .vital-slot.is-in .vital-anchor, .vital-slot.is-set .vital-anchor,
                    .virus-dash.is-in, .virus-dash.is-set { opacity: 1 !important; }
                    .dash-streak, .vital-echo, .virus-smear { display: none !important; }
                    .title-rush.is-on { opacity: 0.8 !important; }
                    .shout-wash.is-on { opacity: 0 !important; }
                }
                [data-menu-hit] { transition: background-color 180ms ease, border-color 180ms ease, color 180ms ease; }
                [data-menu-hit].menu-hit {
                    background-color: rgba(12, 8, 10, 0.94) !important;
                    border-color: rgba(255, 255, 255, 0.38) !important;
                    color: #fff !important;
                }
            `}</style>

            <div className="menu-stage absolute inset-0 w-full h-full">
                    <div className="absolute inset-0 bg-cover bg-center z-0 bg-arrive" style={{ backgroundImage: `url(${BACKGROUND})` }} />
                    <div className="absolute inset-0 bg-gradient-to-r from-black via-black/80 to-transparent z-10 bg-arrive"></div>

                    {([
                        { size: 'clamp(58px, 18vh, 210px)', idle: 'virus-idle-a' },
                        { size: 'clamp(46px, 14vh, 160px)', idle: 'virus-idle-b' },
                        { size: 'clamp(42px, 12vh, 142px)', idle: 'virus-idle-c' },
                        { size: 'clamp(44px, 13vh, 150px)', idle: 'virus-idle-d' },
                    ] as const).map((virus, index) => (
                        <div
                            key={virus.idle}
                            className={`virus-route${viruses.placed ? ' is-settled' : ''}`}
                            style={{ transform: `translate3d(${viruses.slots[index].x}%, ${viruses.slots[index].y}%, 0)` }}
                        >
                            <div className={`virus-dash virus-from-${index}${cast === 'play' ? ' is-in' : ''}${cast === 'set' ? ' is-set' : ''}`}>
                                <i className="virus-smear" style={{ width: virus.size, height: `calc(${virus.size} * 0.22)` }} aria-hidden />
                                <img
                                    src={VIRUS}
                                    alt=""
                                    style={{ width: virus.size }}
                                    className={`absolute left-0 top-0 max-w-none h-auto ${virus.idle} drop-shadow-[0_0_22px_rgba(0,255,0,0.5)]`}
                                />
                            </div>
                        </div>
                    ))}

                    <div className={`dash-streak${isPlatinum ? ' is-platinum' : ''}${cast === 'play' ? ' is-in' : ''}`} aria-hidden />
                    <div className={`vital-slot absolute right-[2%] lg:right-[5%] bottom-0 lg:bottom-[-5%] h-[76%] lg:h-[90%] z-20 pointer-events-none${cast === 'play' ? ' is-in' : ''}${cast === 'set' ? ' is-set' : ''}`}>
                        <div className="vital-echo echo-a" style={{ backgroundImage: `url(${VITAL_HREF})` }} aria-hidden />
                        <div className="vital-echo echo-b" style={{ backgroundImage: `url(${VITAL_HREF})` }} aria-hidden />
                        <div className="vital-anchor absolute inset-0 flex items-end justify-end">
                         <div
                            className="h-full anim-vital"
                            style={{ filter: isPlatinum ? 'drop-shadow(0 0 30px rgba(255, 215, 0, 0.4))' : 'drop-shadow(0 0 30px rgba(0, 255, 255, 0.3))' }}
                            dangerouslySetInnerHTML={{ __html: VITAL_MARKUP }}
                         />
                        </div>
                    </div>

                    <div className="absolute left-0 top-0 h-full w-full lg:w-[45%] z-30 flex flex-col justify-center p-4 lg:p-16 scale-90 lg:scale-100 origin-left">
                        <div className="w-full">
                            <MenuContent {...props} onStart={handleStartWithFullscreen} align="left" shout={shout} />
                        </div>
                    </div>
                </div>
        </div>
        )}
        </>
    );
};

const MenuContent = (props: MainMenuProps & { align: 'left' | 'center'; shout: boolean }) => {
    const { 
        language, difficulty, isPlatinum, align, shout,
        onStart, onManual, onSettings, onAchievements, onRanking, 
        onLanguageChange, onDifficultyChange 
    } = props;
    
    const t = (key: string) => TEXTS[language][key] || key;
    const isLeft = align === 'left';

    return (
        <div className={`flex flex-col ${isLeft ? 'items-start text-left' : 'items-center text-center'}`}>
            <div className="relative">
                <div className={`shout-wash ${shout ? 'is-on' : ''}`} aria-hidden="true" />
                <h1 className={`title-vital ${shout ? 'is-on' : ''} text-5xl lg:text-9xl font-bold mb-0 lg:mb-0 tracking-tighter mix-blend-screen leading-none ${isPlatinum ? 'text-amber-400 shadow-[0_0_30px_rgba(255,170,0,0.5)]' : 'text-red-600 red-glow'}`} style={{fontFamily: 'Impact, sans-serif'}}>
                    {t('TITLE_MAIN')}
                </h1>
                <h2 className={`title-rush ${shout ? 'is-on' : ''} text-lg lg:text-5xl font-light text-white mb-2 lg:mb-8 tracking-[0.5em] -mt-1 lg:-mt-2 ${isLeft ? 'ml-1' : ''}`}>
                    {t('TITLE_SUB')}
                </h2>
            </div>

            <div className="menu-arrive w-full">
            {isPlatinum && <div className="text-[8px] lg:text-xs tracking-[0.5em] text-purple-400 mb-1 lg:mb-4 animate-pulse">{t('ACH_PLATINUM_MSG')}</div>}

            <div className={`mb-2 lg:mb-8 w-full ${isLeft ? 'max-w-md' : ''}`}>
                <div className={`text-[10px] lg:text-xs text-gray-500 tracking-widest mb-0.5 lg:mb-2 ${isLeft ? 'text-left' : 'text-center'}`}>{t('DIFFICULTY')}</div>
                <div className="grid grid-cols-4 gap-1.5 lg:gap-2">
                    {Object.values(Difficulty).map(d => (
                        <button key={d} data-menu-hit="" onClick={() => { audioManager.menuAccent('diff'); onDifficultyChange(d); }} className={`text-[9px] lg:text-[10px] font-bold py-1 lg:py-2 border transition-all ${difficulty === d ? 'bg-red-600 text-black border-red-600' : 'bg-transparent text-gray-500 border-gray-800'}`}>
                            {t(`DIFF_${d}`)}
                        </button>
                    ))}
                </div>
            </div>

            <div className={`space-y-1.5 lg:space-y-4 w-full ${isLeft ? 'max-w-md' : ''}`}>
                <MenuButton onClick={onStart}>{t('START')}</MenuButton>
                <div className="grid grid-cols-2 gap-2 lg:gap-4">
                  <MenuButton variant="secondary" onClick={() => { audioManager.menuAccent('config'); onSettings(); }}>{t('MENU_CONFIG')}</MenuButton>
                  <MenuButton variant="secondary" onClick={() => { audioManager.menuAccent('extras'); onAchievements(); }}>{t('MENU_EXTRAS')}</MenuButton>
                </div>
                <div className="grid grid-cols-2 gap-2 lg:gap-4">
                  <MenuButton variant="secondary" onClick={() => { audioManager.menuAccent('info'); onManual(); }}>{t('MENU_INFO')}</MenuButton>
                  <MenuButton variant="secondary" onClick={() => { audioManager.menuAccent('ranking'); onRanking(); }}>{t('MENU_RANKING')}</MenuButton>
                </div>
                
                <div className={`flex gap-2 lg:gap-2 mt-2 lg:mt-6 ${isLeft ? 'justify-start' : 'justify-center'}`}>
                    {(['EN', 'PT', 'ES'] as Language[]).map(l => (
                      <button key={l} data-menu-hit="" onClick={() => { audioManager.menuAccent('lang'); onLanguageChange(l); }} className={`text-[10px] lg:text-sm font-bold tracking-widest px-3 lg:px-3 py-1 lg:py-2 border-b-2 transition-all flex items-center gap-2 ${language === l ? 'text-white border-red-500 bg-red-900/20' : 'text-gray-600 border-transparent hover:text-gray-400'}`}>
                        {l}
                      </button>
                    ))}
                </div>
            </div>
            </div>
        </div>
    );
};