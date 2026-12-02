import { memo, useEffect, useRef } from "react";

// The site's moving sky (sondine-site, components/sky.tsx; ADR 033): the
// theme's orange (color-4), pale sky (color-3) and teal (color-2), slowly
// warped by noise, with a little grain, drawn with WebGL about 15 times a
// second while it is shown. Before the first frame, without WebGL, or under
// reduced motion (one still frame), the CSS gradient under it stays. Nothing
// runs on the GPU once it is gone, nor while the window is hidden or
// minimized: its frames stop with the page's visibility, and its WebGL
// context is let go when it unmounts (always-on budget, AGENTS.md). In
// dark mode (Téo, 2026-11-28) the pale sky gives way to the window's black,
// and slow holes open in the colors where the background shows through.
//
// The same sky in the site's other colors (its blog covers and home cards,
// Téo 2026-12-01): `colors` gives a palette, which looks the same in both
// modes. Each surface starts from its own place, turned its own way, and its
// pace drifts slowly, so no two loops look alike (ADR 054). It draws at the
// screen's density, about 15 times a second, and holds still while the
// window is behind others.

const VERTEX = `#version 300 es
in vec2 p;
void main(){gl_Position=vec4(p,0.,1.);}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 r;
uniform float t;
uniform vec3 a;
uniform vec3 b;
uniform vec3 c;
uniform float d;
uniform vec2 e;
uniform float g;
out vec4 o;
vec2 h(vec2 p){p=vec2(dot(p,vec2(127.1,311.7)),dot(p,vec2(269.5,183.3)));return fract(sin(p)*43758.5453)*2.-1.;}
float n(vec2 p){vec2 i=floor(p),f=fract(p),u=f*f*(3.-2.*f);
return mix(mix(dot(h(i),f),dot(h(i+vec2(1,0)),f-vec2(1,0)),u.x),mix(dot(h(i+vec2(0,1)),f-vec2(0,1)),dot(h(i+vec2(1,1)),f-vec2(1,1)),u.x),u.y)*.5+.5;}
void main(){
  vec2 uv=gl_FragCoord.xy/r;
  vec2 m=uv-.5;
  uv=vec2(cos(g)*m.x-sin(g)*m.y,sin(g)*m.x+cos(g)*m.y)+.5;
  vec2 q=uv*vec2(r.x/r.y,1.)*.9+e;
  float s=t*.18+.9*sin(t*.023+e.x)+.5*sin(t*.041+e.y);
  q+=.22*vec2(sin(q.y*3.1+s*2.),cos(q.x*2.3-s*1.6));
  float k=uv.x*.95+(n(q*1.6+s)-.5)*.9+.12*sin(s+uv.y*2.);
  vec4 pale=vec4(a,1.-d);
  vec4 col=mix(vec4(c,1.),pale,smoothstep(.12,.55,k));
  col=mix(col,vec4(b,1.),smoothstep(.55,.95,k));
  float hole=smoothstep(.38,.62,n(q*1.1-s*.7+vec2(4.2,1.3)));
  col.a*=1.-d*hole;
  col.rgb+=(fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-.5)*.06;
  o=vec4(col.rgb*col.a,col.a);
}`;

const FRAME_MS = 66;
/**
 * The canvas draws at the screen's own density (2 on a Retina display, at
 * most): at half its CSS size the noise and grain were scaled up and read
 * blurred (Téo, 2026-12-01: « de mauvaise qualité »).
 */
const density = () => Math.min(window.devicePixelRatio || 1, 2);

/** A sky of other colors: where it starts, its light in the middle, where it ends (hex). */
export type SkyColors = readonly [start: string, middle: string, end: string];

/** The site's palettes (sondine.app, landing/reading.tsx), the same in both modes. */
export const SKY_PLUM: SkyColors = ["#7a2a6b", "#d9839f", "#2a1238"];
export const SKY_JADE: SkyColors = ["#12705f", "#7fc9ab", "#0c2b30"];
export const SKY_VIOLET: SkyColors = ["#5a3fcf", "#a993ee", "#1c1640"];
export const SKY_MOSS: SkyColors = ["#4f6b3a", "#b5c788", "#1d2816"];

const rgbOf = (color: string) =>
  [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16) / 255);

/** Parses a `#hex` or `rgb(...)` string into 0–1 RGB channels without touching the DOM. */
function parseCssColor(raw: string): number[] | null {
  const value = raw.trim();
  if (value.startsWith("#")) {
    const hex = value.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      return [0, 1, 2].map((i) => Number.parseInt(hex[i]! + hex[i]!, 16) / 255);
    }
    if (hex.length === 6 || hex.length === 8) {
      return [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
    }
  }
  if (value.startsWith("rgb")) {
    const channels = value
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (channels !== undefined && channels.length === 3) {
      return channels.map((channel) => channel / 255);
    }
  }
  return null;
}

/** A theme color as RGB in 0–1, read from the element's computed style without DOM probes when possible. */
function themeColor(element: Element, computed: CSSStyleDeclaration, variable: string): number[] {
  const parsed = parseCssColor(computed.getPropertyValue(variable));
  if (parsed !== null) return parsed;
  const probe = document.createElement("span");
  probe.style.color = `var(${variable})`;
  element.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return parseCssColor(value) ?? [0, 0, 0];
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (shader === null) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return shader;
}

/** What the frames need from the page: its visibility, and the frame clock. */
export interface FramePage {
  readonly hidden: boolean;
  /** The window is behind others (data-still on the root, ADR 054). */
  readonly still?: boolean;
  /** Calls back when `still` changes; returns the stop. */
  watchStill?(listener: () => void): () => void;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
  requestAnimationFrame(callback: (now: number) => void): number;
  cancelAnimationFrame(handle: number): void;
}

const browserPage: FramePage = {
  get hidden() {
    return document.hidden;
  },
  get still() {
    return document.documentElement.hasAttribute("data-still");
  },
  watchStill(listener) {
    const observer = new MutationObserver(listener);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-still"],
    });
    return () => observer.disconnect();
  },
  addEventListener: (type, listener) => document.addEventListener(type, listener),
  removeEventListener: (type, listener) => document.removeEventListener(type, listener),
  requestAnimationFrame: (callback) => window.requestAnimationFrame(callback),
  cancelAnimationFrame: (handle) => window.cancelAnimationFrame(handle),
};

/**
 * Calls `draw` at each frame while the page shows, once only when `still`;
 * none while it is hidden, and again when it shows. Returns the stop.
 */
export function runFrames(
  draw: (now: number) => void,
  still: boolean,
  page: FramePage = browserPage,
): () => void {
  let frame: number | null = null;
  let drawn = false;
  const tick = (now: number) => {
    frame = null;
    draw(now);
    drawn = true;
    if (!still) schedule();
  };
  const schedule = () => {
    if (frame === null && !page.hidden && page.still !== true && !(still && drawn)) {
      frame = page.requestAnimationFrame(tick);
    }
  };
  const pause = () => {
    if (frame !== null) page.cancelAnimationFrame(frame);
    frame = null;
  };
  const onVisibility = () => (page.hidden || page.still === true ? pause() : schedule());
  page.addEventListener("visibilitychange", onVisibility);
  const unwatch = page.watchStill?.(onVisibility);
  schedule();
  return () => {
    page.removeEventListener("visibilitychange", onVisibility);
    unwatch?.();
    pause();
  };
}

/** Draws the sky in the canvas until stopped, then lets its context go; null without WebGL. */
function startSky(
  surface: HTMLDivElement,
  canvas: HTMLCanvasElement,
  still: boolean,
  palette: SkyColors | undefined,
): (() => void) | null {
  const gl = canvas.getContext("webgl2", { antialias: false });
  if (gl === null) return null;
  const program = gl.createProgram();
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  if (vertex === null || fragment === null) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(program, "p");
  gl.enableVertexAttribArray(at);
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  const colorA = gl.getUniformLocation(program, "a");
  const colorB = gl.getUniformLocation(program, "b");
  const colorC = gl.getUniformLocation(program, "c");
  // Its own place in the noise and its own direction, each time it mounts.
  gl.uniform2f(gl.getUniformLocation(program, "e"), Math.random() * 40, Math.random() * 40);
  gl.uniform1f(gl.getUniformLocation(program, "g"), (Math.random() - 0.5) * 1.4);
  const resolution = gl.getUniformLocation(program, "r");
  const time = gl.getUniformLocation(program, "t");
  const dark = gl.getUniformLocation(program, "d");

  // Read theme colors and dark-mode holes once, and refresh only when the theme attributes change,
  // avoiding per-frame getComputedStyle() recalcs during animations.
  let darkHoles = 0;
  const syncTheme = () => {
    const computed = getComputedStyle(canvas);
    // A palette: its light in the middle, then where it ends, then where it starts.
    gl.uniform3fv(
      colorA,
      palette === undefined ? themeColor(surface, computed, "--color-3") : rgbOf(palette[1]),
    );
    gl.uniform3fv(
      colorB,
      palette === undefined ? themeColor(surface, computed, "--color-2") : rgbOf(palette[2]),
    );
    gl.uniform3fv(
      colorC,
      palette === undefined ? themeColor(surface, computed, "--color-4") : rgbOf(palette[0]),
    );
    darkHoles = computed.getPropertyValue("--sondine-sky-holes").trim() === "1" ? 1 : 0;
  };
  syncTheme();

  // Track size via ResizeObserver instead of reading clientWidth/clientHeight on every frame.
  let width = Math.max(1, surface.clientWidth);
  let height = Math.max(1, surface.clientHeight);
  let marked = false;
  let last = -Infinity;
  const start = performance.now() - 8000 - Math.random() * 60_000;

  const paint = (now: number) => {
    // Sharp on a Retina screen, never past 2× (the GPU's cost grows with the pixels).
    const pixelWidth = Math.max(1, Math.round(width * density()));
    const pixelHeight = Math.max(1, Math.round(height * density()));
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    gl.viewport(0, 0, pixelWidth, pixelHeight);
    gl.uniform2f(resolution, pixelWidth, pixelHeight);
    gl.uniform1f(time, (now - start) / 1000);
    gl.uniform1f(dark, palette === undefined ? darkHoles : 0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!marked) {
      marked = true;
      // The CSS gradient under it would show through the holes.
      surface.setAttribute("data-drawn", "");
    }
  };

  const draw = (now: number) => {
    if (now - last > FRAME_MS) {
      last = now;
      paint(now);
    }
  };

  // With reduced motion the sky is one still frame: a theme or size change made while the
  // window is hidden is painted once, when it shows again.
  let stale = false;
  const repaintStill = () => {
    if (!still) return;
    if (document.hidden) stale = true;
    else paint(performance.now());
  };
  const onVisibility = () => {
    if (!stale || document.hidden) return;
    stale = false;
    paint(performance.now());
  };
  document.addEventListener("visibilitychange", onVisibility);

  let resized = false;
  const resizeObserver =
    typeof ResizeObserver === "function"
      ? new ResizeObserver((entries) => {
          const box = entries[0]?.contentBoxSize?.[0];
          const nextW = Math.max(1, Math.round(box ? box.inlineSize : surface.clientWidth));
          const nextH = Math.max(1, Math.round(box ? box.blockSize : surface.clientHeight));
          if (nextW === width && nextH === height) return;
          width = nextW;
          height = nextH;
          resized = true;
          repaintStill();
        })
      : null;
  resizeObserver?.observe(surface);

  const themeObserver =
    typeof MutationObserver === "function"
      ? new MutationObserver(() => {
          syncTheme();
          repaintStill();
        })
      : null;
  themeObserver?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme"],
  });
  const scope = surface.closest("[data-theme], .dark, .light");
  if (scope !== null && scope !== document.documentElement) {
    themeObserver?.observe(scope, { attributes: true, attributeFilter: ["class", "data-theme"] });
  }

  // Paint the first frame right away when visible, so once WebGL starts there is no blank frame.
  if (!document.hidden && surface.clientWidth > 0 && surface.clientHeight > 0) {
    last = performance.now();
    paint(last);
  }

  const stop =
    still && marked
      ? () => undefined
      : runFrames((now) => {
          if (resized) {
            resized = false;
            last = now;
            paint(now);
          } else {
            draw(now);
          }
        }, still);
  return () => {
    stop();
    document.removeEventListener("visibilitychange", onVisibility);
    resizeObserver?.disconnect();
    themeObserver?.disconnect();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  };
}

export const SkySurface = memo(function SkySurface({
  className,
  colors,
}: {
  className?: string;
  /** The site's other colors (SKY_VIOLET…); the theme's sky without. Kept the same between renders. */
  colors?: SkyColors;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const surface = box.current;
    if (surface === null) return;
    let cancelled = false;
    let stop: (() => void) | null = null;
    let canvas: HTMLCanvasElement | null = null;
    // Defer WebGL2 context creation by one frame so View Transition snapshot capture
    // (which runs synchronously right after flushSync) never blocks on GPU shader compilation.
    const frame = window.requestAnimationFrame(() => {
      if (cancelled) return;
      // A canvas of its own each time: a context let go cannot draw again.
      canvas = document.createElement("canvas");
      canvas.className = "block size-full [contain:strict]";
      surface.append(canvas);
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      stop = startSky(surface, canvas, still, colors);
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
      stop?.();
      canvas?.remove();
    };
  }, [colors]);
  return (
    <div
      ref={box}
      aria-hidden
      className={className}
      // Before the first frame, or without WebGL: the palette as a still gradient.
      style={
        colors === undefined
          ? undefined
          : { backgroundImage: `linear-gradient(100deg, ${colors.join(", ")})` }
      }
    />
  );
});
