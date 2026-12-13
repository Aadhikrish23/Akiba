import { useEffect, useRef, useState, type ImgHTMLAttributes } from 'react';
import { useMediaQuery } from '../lib/media';
import { BANDS, HERO, STRIPS, WALL } from './authArtwork';

const STORE = 'akiba.authMotion';
const SHOT_MS = 3200;

function storedPause(): boolean {
  try {
    return window.localStorage.getItem(STORE) === 'off';
  } catch {
    return false;
  }
}

/** A picture that is only decoration: it sends no referrer and a missing file leaves no icon. */
function Art({ alt = '', ...rest }: ImgHTMLAttributes<HTMLImageElement>) {
  return (
    <img
      {...rest}
      alt={alt}
      decoding="async"
      draggable={false}
      referrerPolicy="no-referrer"
      onError={(event) => {
        event.currentTarget.style.visibility = 'hidden';
      }}
    />
  );
}

/** Falling petals, or the converging lines of a speed shot. */
function Particles({ kind, still }: { kind: 'petals' | 'speed'; still: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    // No canvas in the test environment; when still, the last frame simply stays.
    if (still || typeof CanvasRenderingContext2D === 'undefined') return;
    const canvas = ref.current;
    const g = canvas?.getContext('2d');
    if (!canvas || !g) return;
    const bits = Array.from({ length: kind === 'speed' ? 90 : 46 }, (_, p) => ({
      x: Math.random(),
      y: Math.random(),
      z: Math.random(),
      p,
    }));
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const t = now / 1000;
      const W = canvas.clientWidth;
      const H = canvas.clientHeight;
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
      }
      g.clearRect(0, 0, W, H);
      for (const b of bits) {
        if (kind === 'petals') {
          const s = 3 + b.z * b.z * 15;
          const x = (((b.x * W - t * (25 + b.z * 70)) % W) + W) % W;
          const y = ((b.y * H + t * (20 + b.z * 60)) % (H + 40)) - 20;
          g.save();
          g.translate(x + Math.sin(t + b.p) * 20, y);
          g.rotate(t * (b.z - 0.5) * 3 + b.p);
          g.scale(1, 0.4 + 0.6 * Math.abs(Math.cos(t * 2 + b.p)));
          g.globalAlpha = b.z > 0.85 ? 0.35 : 0.85;
          g.fillStyle = b.p % 3 === 0 ? '#ff9ab5' : '#ffc2d4';
          g.beginPath();
          g.moveTo(0, -s);
          g.bezierCurveTo(s, -s * 0.6, s * 0.7, s * 0.8, 0, s);
          g.bezierCurveTo(-s * 0.7, s * 0.8, -s, -s * 0.6, 0, -s);
          g.fill();
          g.restore();
        } else {
          const a = (b.p / bits.length) * Math.PI * 2 + Math.floor(t * 14) * 0.13;
          const d = Math.max(W, H) * (0.45 + b.z * 0.25);
          g.globalAlpha = 0.5 * b.z;
          g.strokeStyle = '#fff';
          g.lineWidth = 1 + b.y * 3;
          g.beginPath();
          g.moveTo(W / 2 + Math.cos(a) * d, H / 2 + Math.sin(a) * d);
          g.lineTo(W / 2 + Math.cos(a) * W, H / 2 + Math.sin(a) * W);
          g.stroke();
        }
      }
      g.globalAlpha = 1;
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [kind, still]);
  return <canvas ref={ref} className={`auth-particles auth-particles--${kind}`} />;
}

/** Log in: columns of posters drifting past; one steps forward at a time, typing hurries them. */
function PosterWall({ still }: { still: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = ref.current;
    if (still || root === null) return;
    let lit: Element | undefined;
    const spotlight = window.setInterval(() => {
      const box = root.getBoundingClientRect();
      const seen = [...root.querySelectorAll('.auth-card')].filter((card) => {
        const b = card.getBoundingClientRect();
        return b.left > box.left && b.right < box.right && b.top > 0 && b.bottom < box.bottom;
      });
      lit?.classList.remove('is-lit');
      lit = seen[Math.floor(Math.random() * seen.length)];
      lit?.classList.add('is-lit');
    }, 1500);

    let calm = 0;
    const speed = (rate: number) => {
      if (typeof root.getAnimations !== 'function') return;
      for (const animation of root.getAnimations({ subtree: true })) {
        animation.updatePlaybackRate(rate);
      }
    };
    const hurry = () => {
      speed(5);
      window.clearTimeout(calm);
      calm = window.setTimeout(() => {
        speed(1);
      }, 500);
    };
    const page = root.closest('.auth-split');
    page?.addEventListener('input', hurry);
    return () => {
      window.clearInterval(spotlight);
      window.clearTimeout(calm);
      page?.removeEventListener('input', hurry);
      lit?.classList.remove('is-lit');
    };
  }, [still]);

  return (
    <div ref={ref} data-art="wall" className="auth-fill">
      <div className="auth-wall">
        {[0, 1, 2, 3].map((column) => {
          const picks = Array.from(
            { length: 6 },
            (_, i) => WALL[(column * 5 + i) % WALL.length] ?? '',
          );
          return (
            <div
              key={column}
              className={`auth-reel${column % 2 === 1 ? ' auth-reel--down' : ''}`}
              style={{ animationDuration: `${34 + column * 7}s` }}
            >
              {/* twice over, so that half way down the strip looks like its start */}
              {[...picks, ...picks].map((src, i) => (
                <div key={i} className="auth-card">
                  <Art src={src} />
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <div className="auth-shade" />
      <Particles kind="petals" still={still} />
    </div>
  );
}

/** Sign up: three shots cut like the opening of a show. */
function Opening({ still }: { still: boolean }) {
  const [cut, setCut] = useState(0);
  useEffect(() => {
    if (still) return;
    const timer = window.setInterval(() => {
      setCut((n) => n + 1);
    }, SHOT_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [still]);
  const shot = cut % 3;
  const on = (n: number) => `auth-shot${shot === n ? ' is-on' : ''}`;

  return (
    <div data-art="opening" className="auth-fill">
      <div className={on(0)}>
        {STRIPS.map((src, i) => (
          <div key={src} className="auth-strip" style={{ left: `${i * 30 - 4}%` }}>
            <Art src={src} />
          </div>
        ))}
      </div>
      <div className={on(1)}>
        <div className="auth-full">
          <Art src={HERO} className="auth-full__blur" />
          <Art src={HERO} className="auth-full__key" />
        </div>
        <p className="auth-title-card">
          Your story
          <br />
          starts here
        </p>
      </div>
      <div className={on(2)}>
        {BANDS.map((band, i) => (
          <div key={band.src} className="auth-band" style={{ top: `${6 + i * 31}%` }}>
            <Art src={band.src} style={{ objectPosition: band.position }} />
          </div>
        ))}
      </div>
      <Particles kind="speed" still={still} />
      {cut > 0 && <div key={cut} className="auth-flash" />}
    </div>
  );
}

/** The picture half of a signed-out screen, with the switch that holds it still. */
export function AuthArt({ kind }: { kind: 'wall' | 'opening' }) {
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [paused, setPaused] = useState(storedPause);
  const still = reduced || paused;

  const toggle = () => {
    setPaused(!paused);
    try {
      window.localStorage.setItem(STORE, paused ? 'on' : 'off');
    } catch {
      // Private windows may refuse to store it; the choice still holds for this screen.
    }
  };

  return (
    <div className={`auth-art${paused ? ' is-paused' : ''}`}>
      <div className="auth-fill" aria-hidden="true">
        {kind === 'wall' ? <PosterWall still={still} /> : <Opening still={still} />}
      </div>
      {!reduced && (
        <button type="button" className="auth-pause" onClick={toggle}>
          {paused ? 'Play animation' : 'Pause animation'}
        </button>
      )}
    </div>
  );
}
