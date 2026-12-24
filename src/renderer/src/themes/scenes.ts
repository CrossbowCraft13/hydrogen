import type { Skin } from '../../../shared/types';
import type { Colors } from './themes';

/**
 * The background of each theme, drawn by the graphics card. One small program per theme, and only the one in use is built.
 * `p` has the middle of the window at 0,0 and is 1 high in a 16 by 10 window. It covers the window like a picture would.
 */
const COMMON = `#version 300 es
precision highp float;
uniform vec2 R; uniform float T, D; uniform vec3 A, B, C, G;
out vec4 result;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec2 hash2(vec2 p) { float n = hash(p); return vec2(n, hash(p + n + 7.1)); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p) { float v = 0., a = .5; for (int i = 0; i < 4; i++) { v += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= .5; } return v; }
mat2 turn(float a) { float s = sin(a), c = cos(a); return mat2(c, s, -s, c); }
/** Adds light in dark mode and a tint in light mode. */
vec3 lay(vec3 col, vec3 tint, float k) { k = clamp(k, 0., 1.); return D > .5 ? 1. - (1. - col) * (1. - tint * k) : mix(col, tint, k * .62); }
vec3 scene(vec2 p);
void main() {
  vec2 p = (gl_FragCoord.xy - .5 * R) / max(R.x / 1.6, R.y);
  // A little noise hides the steps between nearly equal colors.
  result = vec4(scene(p) + (hash(gl_FragCoord.xy * .7) - .5) / 160., 1);
}
`;

const SCENES: Record<Skin, string> = {
  // Atoms: electrons on tilted orbits, with a fading trail behind each.
  hydrogen: `
vec3 atom(vec3 col, vec2 p, vec2 at, float size, float way) {
  vec2 q = (p - at) / size;
  col = lay(col, A, .34 * exp(-dot(q, q) * 1.1));
  col = lay(col, B, .75 * smoothstep(.062, .05, length(q)) + .3 * exp(-length(q) * 9.));
  for (int i = 0; i < 4; i++) {
    float n = float(i), r = .3 + n * .235;
    vec2 e = turn(.5 + n * .72 * way) * q; e.y /= .42 + .1 * n;
    float d = abs(length(e) - r);
    float behind = fract((atan(e.y, e.x) - T * way * (.42 - n * .075)) / 6.2832 * -way + n * .31);
    float trail = pow(1. - behind, 5.);
    vec3 tint = mix(A, n > 1.5 ? C : B, n / 3.);
    col = lay(col, tint, smoothstep(.007, .001, d) * (.16 + .75 * trail) + exp(-d * 34.) * trail * .3);
    float a = T * way * (.42 - n * .075) + 6.2832 * n * .31 * way;
    float dot_ = length((e - r * vec2(cos(a), sin(a))) * vec2(1, .42 + .1 * n)) * 1.25;
    col = lay(col, tint, smoothstep(.026, .016, dot_) + .5 * exp(-dot_ * 26.));
  }
  return col;
}
vec3 scene(vec2 p) {
  vec3 col = lay(G, B, .1 * smoothstep(1.1, 0., length(p - vec2(-.7, .5))));
  col = atom(col, p, vec2(.56, .2), .52, 1.);
  return atom(col, p, vec2(-.62, -.4), .34, -1.);
}`,
  // Curtains of light with fine rays, over a few stars.
  aurora: `
vec3 scene(vec2 p) {
  vec3 col = lay(G, C, .13 * smoothstep(-.6, .7, p.y));
  vec2 c = p * 34.; vec2 h = hash2(floor(c));
  col = lay(col, vec3(1), D * step(.86, h.x) * smoothstep(.09, .0, length(fract(c) - .25 - h * .5)) * .55);
  for (int i = 0; i < 3; i++) {
    float n = float(i);
    float x = p.x * (1. + n * .22) + n * 3.7;
    float edge = -.27 + n * .2 + (fbm(vec2(x * 1.15 + T * .035, T * .045 + n * 9.)) - .5) * .62 + .05 * sin(x * 3.1 - T * .13);
    float up = p.y - edge;
    float fold = fbm(vec2(x * 2.3 - T * .05, n * 5. + T * .03));
    float rays = .5 + .5 * noise(vec2(x * 21. + fold * 9., T * .22 + n * 4.));
    float light = smoothstep(-.035, .05, up) * exp(-max(up, 0.) * (3.4 + n * .8)) * rays * smoothstep(.2, .72, fold);
    col = lay(col, mix(mix(A, C, n * .3), B, smoothstep(.03, .42, up)), light * (1.05 - n * .17));
  }
  return col;
}`,
  // Light through the surface of the sea: a moving net of light, and rays that fan out from above.
  ocean: `
float net(vec2 p) {
  p = mod(p * 6.2832, 6.2832) - 250.; vec2 i = p; float c = 1., t = T * .28 + 23.;
  for (int n = 0; n < 4; n++) { float a = t * (1. - 3.5 / float(n + 1)); i = p + vec2(cos(a - i.x) + sin(a + i.y), sin(a - i.y) + cos(a + i.x)); c += 1. / length(vec2(p.x / (sin(i.x + a) / .005), p.y / (cos(i.y + a) / .005))); }
  return pow(abs(1.17 - pow(c / 4., 1.4)), 8.);
}
vec3 scene(vec2 p) {
  float deep = smoothstep(.65, -.6, p.y);
  vec3 col = lay(G, A, .34 * (1. - deep));
  col = lay(col, B, .2 * deep);
  vec2 q = vec2(p.x / (1.25 + p.y * .75), 1.4 / (1.35 + p.y * .8));
  float light = clamp(net(q * .62 + vec2(T * .006, 0)), 0., 1.);
  col = lay(col, mix(A, C, .5 + .5 * sin(p.x * 2. + T * .1)), light * (.24 + .6 * (1. - deep)));
  vec2 s = p - vec2(-.35, 1.15); float a = atan(s.x, -s.y);
  float rays = noise(vec2(a * 9. + T * .05, T * .07)) * noise(vec2(a * 21. - T * .06, 4.));
  return lay(col, C, rays * exp(-length(s) * 1.05) * 1.35);
}`,
  // The sun low over hills in the haze. The hills drift past, the near ones faster.
  sunset: `
vec3 scene(vec2 p) {
  float h = p.y + .5;
  vec3 col = lay(G, B, .5 * smoothstep(1.15, .3, h));
  col = lay(col, A, .5 * smoothstep(.75, .12, h));
  vec2 s = p - vec2(.34, .04 + .015 * sin(T * .05)); float d = length(s);
  col = lay(col, C, .55 * exp(-d * 2.6));
  col = lay(col, mix(C, A, smoothstep(.2, -.2, s.y)), smoothstep(.2, .194, d) * (D > .5 ? .8 : .95));
  float cloud = fbm(vec2(p.x * 1.3 - T * .012, p.y * 7. + 3.)); col = lay(col, mix(A, B, .5), smoothstep(.5, .8, cloud) * .3 * smoothstep(-.2, .25, p.y));
  for (int i = 0; i < 4; i++) {
    float n = float(i);
    float top = .02 - n * .135 + (fbm(vec2(p.x * (1.1 + n * .35) + n * 7.3 + T * .006 * (n + 1.), n * 3.)) - .5) * (.3 - n * .025);
    vec3 far = mix(mix(col, D > .5 ? mix(G, B, .3) : mix(G, B, .45), .6), D > .5 ? G : mix(mix(A, B, .5), G, .42), n * .3);
    far = lay(far, C, .16 * smoothstep(.16, 0., top - p.y) * (1. - n * .2));
    col = mix(col, far, smoothstep(-.0015, .0015, top - p.y));
  }
  return col;
}`,
  // Sparks rising from a glow, near and far.
  ember: `
vec3 scene(vec2 p) {
  float h = p.y + .5;
  float smoke = fbm(vec2(p.x * 2. + T * .02, p.y * 1.6 - T * .07));
  vec3 col = lay(G, C, .62 * smoothstep(.62, -.12, h + (smoke - .5) * .55));
  col = lay(col, A, .5 * smoothstep(.26, -.1, h + (smoke - .5) * .3));
  col = lay(col, B, .13 * smoothstep(.45, .8, smoke));
  for (int i = 0; i < 4; i++) {
    float n = float(i), size = 4.5 + n * 3.2;
    vec2 q = p * size; q.y -= T * (.34 + .1 * n); q.x += sin(q.y * .55 + n * 2. + T * .1) * .55 + n * 5.;
    vec2 cell = floor(q), r = hash2(cell + n * 17.);
    vec2 at = .5 + (r - .5) * .56 + .1 * vec2(sin(T * .9 + r.x * 40.), 0);
    float d = length((fract(q) - at) * vec2(1.25, .85)), life = smoothstep(1.15, .1, h) * (.55 + .45 * sin(T * (1. + r.y * 2.) + r.x * 30.));
    float on = step(.52, hash(cell + n * 3.3)) * life;
    col = lay(col, mix(A, C, r.y), on * (D > .5 ? smoothstep(.075, .03, d) + .34 * exp(-d * 11.) : .4 * smoothstep(.17, .11, d)));
  }
  return col;
}`,
  // Folds of silk.
  orchid: `
vec3 scene(vec2 p) {
  vec2 q = turn(-.5) * p * vec2(1.5, 2.1) + vec2(1.3, .4);
  for (int i = 1; i < 6; i++) { float n = float(i); q.x += .5 / n * cos(n * 1.7 * q.y + T * .08 + n); q.y += .4 / n * cos(n * 1.4 * q.x - T * .06 + n * 2.); }
  float fold = sin(q.y * 4.2 + q.x * 1.5), e = .5 + .5 * fold;
  vec3 tint = mix(A, B, .5 + .5 * sin(q.y * 1.3 + q.x + 1.));
  vec3 col = lay(G, mix(tint, C, .3), .1 + .34 * e * e);
  col = lay(col, tint, .42 * pow(e, 9.));
  return mix(col, D > .5 ? G * .75 : mix(G, C, .2), .55 * pow(1. - e, 4.));
}`,
  // Neon tubes in simple shapes, floating.
  neon: `
float poly(vec2 p, float n, float r) { float a = atan(p.x, p.y), s = 6.2832 / n; return cos(floor(.5 + a / s) * s - a) * length(p) - r; }
float shape(vec2 p, int k, float r) {
  if (k == 0) return poly(p, 3., r * .56);
  if (k == 1) return length(p) - r * .8;
  if (k == 2) { vec2 d = abs(p) - r * .62; return length(max(d, 0.)) + min(max(d.x, d.y), 0.) - r * .1; }
  if (k == 3) return poly(p, 6., r * .76);
  float x = clamp(p.x, -r, r); return length(vec2(p.x - x, (p.y - r * .3 * sin(x / r * 5.)) * .72));
}
vec3 scene(vec2 p) {
  vec3 col = lay(lay(G, B, .16 * exp(-length(p - vec2(.7, -.4)) * 1.7)), A, .14 * exp(-length(p - vec2(-.6, .4)) * 1.7));
  for (int i = 0; i < 10; i++) {
    float n = float(i);
    vec2 at = vec2(fract(n * .7549 + .12) - .5, fract(n * .5698 + .16) - .5) * vec2(1.6, .98);
    at += .065 * vec2(sin(T * (.11 + n * .009) + n * 2.), cos(T * (.09 + n * .011) + n));
    float r = .065 + .062 * fract(n * .73 + .2), blur = fract(n * .47);
    float d = abs(shape(turn(T * (.05 + .012 * n) * (mod(n, 2.) * 2. - 1.) + n) * (p - at), i % 5, r));
    vec3 tint = i % 3 == 0 ? A : i % 3 == 1 ? B : C;
    float w = .0022 + blur * .0012;
    col = lay(col, tint, (.3 * exp(-d * 24.) + .34 * exp(-d * 85.)) * (1. - blur * .45));
    col = lay(col, mix(tint, vec3(1), .5 * D), smoothstep(w + .0018, w, d) * (.92 - blur * .4));
  }
  return col;
}`,
  // Stars at three distances in front of a nebula. Now and then one falls.
  cosmos: `
vec3 scene(vec2 p) {
  vec2 q = turn(.5) * p * 1.35; float t = T * .012;
  float w = fbm(q + vec2(t, 3.)), v = fbm(q * 1.4 + w * 1.7 + vec2(-t, t * 2.));
  float band = exp(-pow(abs((turn(.5) * p).y + (w - .5) * .55) * 2.5, 2.));
  vec3 col = lay(G, A, band * smoothstep(.25, .85, v) * .62);
  col = lay(col, C, band * smoothstep(.5, .9, fbm(q * 2.1 - v * 1.3 + 8.)) * .5);
  col = lay(col, B, smoothstep(.55, .95, w) * .22);
  vec3 star = D > .5 ? vec3(1) : A;
  for (int i = 0; i < 3; i++) {
    float n = float(i), size = 11. + n * 11.;
    vec2 c = p * size + vec2(T * (.05 - n * .012) * 1.6, n * 9.); vec2 id = floor(c), r = hash2(id + n * 31.);
    float d = length(fract(c) - .2 - r * .6) / size;
    float on = step(D > .5 ? .64 : .8, hash(id * 1.3 + n)) * (.45 + .55 * sin(T * (.5 + r.x) + r.y * 40.) * .5 + .28);
    col = lay(col, mix(star, r.x > .5 ? B : A, .3), on * (smoothstep(.0026 - n * .0005, .0007, d) + .3 * exp(-d * 340.)));
  }
  float k = floor(T / 9.), f = fract(T / 9.) * 7.; vec2 r = hash2(vec2(k, 4.));
  vec2 way = normalize(vec2(-1., -.42)), s = p - vec2(r.x * 1.3 - .15, .1 + r.y * .4) - way * f * .9;
  float along = dot(s, -way), off = abs(dot(s, vec2(way.y, -way.x)));
  return lay(col, star, step(f, 1.) * smoothstep(0., .01, along) * smoothstep(.26, 0., along) * smoothstep(.0022, .0004, off) * sin(f * 3.14));
}`,
  // Height lines of a landscape that slowly changes.
  graphite: `
vec3 scene(vec2 p) {
  float h = fbm(p * 1.25 + vec2(T * .009, 2.)) + .35 * noise(p * 1.1 - T * .014);
  float x = h * 17., w = fwidth(x);
  float line = smoothstep(w * 1.25, w * .25, abs(fract(x) - .5)), major = step(3.5, mod(floor(x), 4.) + .6);
  vec3 col = lay(G, C, .2 * smoothstep(.3, 1.05, h));
  return lay(col, mix(C, A, .5), line * (.2 + .22 * major));
}`,
};

/** The moment shown in the picture, and where the moving background starts. */
export const START = 40;

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];

/** Prepares a canvas for one theme. Returns null where no graphics card can do it, and the picture stays. */
export function prepare(canvas: HTMLCanvasElement, skin: Skin, colors: Colors, dark: boolean, software = false): { draw: (seconds: number) => void; end: () => void } | null {
  const g = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power', failIfMajorPerformanceCaveat: !software, preserveDrawingBuffer: software });
  if (!g) return null;
  const program = g.createProgram();
  for (const [kind, source] of [[g.VERTEX_SHADER, '#version 300 es\nvoid main() { gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0, 1); }'], [g.FRAGMENT_SHADER, COMMON + SCENES[skin]]] as const) {
    const s = g.createShader(kind)!;
    g.shaderSource(s, source);
    g.compileShader(s);
    if (software && !g.getShaderParameter(s, g.COMPILE_STATUS)) throw new Error(`${skin}: ${g.getShaderInfoLog(s)}`);
    g.attachShader(program, s);
  }
  g.linkProgram(program);
  if (!g.getProgramParameter(program, g.LINK_STATUS)) return null;
  g.useProgram(program);
  const at = (name: string) => g.getUniformLocation(program, name);
  for (const [name, hex] of [['A', colors.accent], ['B', colors.accent2], ['C', colors.extra], ['G', colors.bg]]) g.uniform3f(at(name), ...rgb(hex));
  g.uniform1f(at('D'), dark ? 1 : 0);
  const size = at('R'), time = at('T');
  return {
    draw: (seconds) => { g.viewport(0, 0, canvas.width, canvas.height); g.uniform2f(size, canvas.width, canvas.height); g.uniform1f(time, seconds); g.drawArrays(g.TRIANGLES, 0, 3); },
    end: () => g.getExtension('WEBGL_lose_context')?.loseContext(),
  };
}
