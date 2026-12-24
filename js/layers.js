// Layers: pictures, text and shapes stacked over the photo, Photoshop style. Each has a blend mode, an opacity, its own placement
// (centre, scale, rotation, flip), a little tone of its own (exposure, contrast, saturation) and an optional mask. The
// mask is one of the photo's own masks, marked as belonging to the layer, so every mask tool (brush, gradients, sky,
// subject, luminance, colour, add / subtract / intersect) shapes a layer too.
//
// Layers are composited on the GPU straight after the geometry pass, in the photo's source coordinates: crop, straighten
// and perspective move them with the photo, and every develop setting, look and local mask then applies to the
// composite as a whole, as it would to a double exposure made in the camera. The Before view stays the photo alone.
// Blending is done on gamma-encoded values (as Photoshop does in 8 and 16 bits); the frame's own text stays on top of everything.
//
// This file holds what is self-contained (the shader, blend modes, validation, placement maths and presets); js/vignette.js
// owns the recipe, the pipeline, the UI and the stored originals. A module: the editor imports VL.
export const VL = (() => {
  'use strict';
  const BLENDS = [
    ['normal', 'Normal'],
    ['multiply', 'Multiply'],
    ['screen', 'Screen'],
    ['overlay', 'Overlay'],
    ['soft', 'Soft light'],
    ['hard', 'Hard light'],
    ['lighten', 'Lighten'],
    ['darken', 'Darken'],
    ['difference', 'Difference'],
    ['add', 'Add'],
    ['color', 'Colour'],
    ['luminosity', 'Luminosity'],
    ['behind', 'Behind'], // under the picture, showing only where that is transparent; js/layers.js's shader knows it by its place, 12
  ];
  const MAX = 12; // layers per photo, of every kind
  const MAX_IMAGE = 6; // image layers per photo (each keeps a decoded picture on the GPU)
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const num = (v, lo, hi, d) => {
    v = Number(v);
    return Number.isFinite(v) ? clamp(v, lo, hi) : d;
  };
  const hex = (v, d) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : d);

  // Vector layers (kind 'text' or 'shape') carry their drawing instead of a picture: the page draws them again at the
  // size they cover, in the view and in every export, so type and edges stay sharp. Placement works as for a picture,
  // with one difference: a text layer's scale is its type size (the height of one em as a fraction of the photo's
  // height), and a shape's box is w x h in photo heights, times its scale.
  const FONTS = [
    ['sans', 'Grotesk', '600 {s}px "Inter", "Helvetica Neue", Arial, sans-serif'],
    ['serif', 'Didone', 'italic 400 {s}px "Playfair Display", "Didot", "Bodoni 72", Georgia, serif'],
    ['mono', 'Typewriter', '500 {s}px "Courier Prime", "American Typewriter", "Courier New", ui-monospace, monospace'],
    ['hand', 'Script', '500 {s}px "Caveat", "Bradley Hand", "Segoe Print", "Comic Sans MS", cursive'],
    ['wide', 'Display', '800 {s}px "Archivo", "Helvetica Neue", Arial Black, sans-serif'],
    ['mast', 'Masthead', '700 {s}px "Playfair Display", "Didot", "Bodoni 72", Georgia, serif'],
  ];
  const SHAPES = [
    ['rect', 'Rectangle'],
    ['ellipse', 'Ellipse'],
    ['line', 'Line'],
  ];
  const fontCss = (id, px) => (FONTS.find(f => f[0] === id) || FONTS[0])[2].replace('{s}', (+px).toFixed(2));
  const isVec = L => !!L && (L.kind === 'text' || L.kind === 'shape');
  const TEXT_DEF = { text: 'Your words', font: 'sans', color: '#ffffff', align: 'center', ls: 0, lh: 1.2, outline: '', outlineW: 0 };
  const SHAPE_DEF = { shape: 'rect', fill: '#ffffff', stroke: '', strokeW: 1, radius: 0 };
  // scale limits: an image's 1 covers the photo; a text's is its type size; a shape's multiplies its box. A piece of the photo
  // can start near an image's least scale (pieceAt), so it may go further down
  const scaleRange = L => (L && L.kind === 'text' ? [0.005, 1.5] : [L && !isVec(L) && L.piece === true ? 0.01 : 0.05, 8]);

  // a layer as the recipe keeps it; src is the key of its original in the library's blob store (image layers).
  // piece: it was copied out of the photo itself, so an export draws it at the photo's own resolution (sharpLayersAt)
  function make(o) {
    const base = {
      id: 1,
      name: 'Layer',
      on: true,
      blend: 'normal',
      opacity: 100,
      x: 0.5,
      y: 0.5,
      scale: 1,
      rot: 0,
      flipH: false,
      flipV: false,
      exposure: 0,
      contrast: 0,
      saturation: 0,
    };
    if (o && o.kind === 'text') return Object.assign(base, { kind: 'text', name: 'Text', scale: 0.08 }, TEXT_DEF, o);
    if (o && o.kind === 'shape') return Object.assign(base, { kind: 'shape', name: 'Shape', w: 0.4, h: 0.3 }, SHAPE_DEF, o);
    return Object.assign(base, { src: '', w: 1, h: 1 }, o || {});
  }
  // the vector part of a layer from outside, validated; prev gives the values not given
  function vecProps(s, prev) {
    const p = prev || {};
    if (s.kind === 'text') {
      const d = Object.assign({}, TEXT_DEF, p);
      return {
        text: typeof s.text === 'string' ? s.text.replace(/\r\n?/g, '\n').slice(0, 500) : d.text,
        font: FONTS.some(f => f[0] === s.font) ? s.font : d.font,
        color: hex(s.color, d.color),
        align: ['left', 'center', 'right'].includes(s.align) ? s.align : d.align,
        ls: num(s.ls, -0.1, 1, d.ls),
        lh: num(s.lh, 0.7, 3, d.lh),
        outline: s.outline === '' || s.outline === null || s.outline === false ? '' : hex(s.outline, d.outline),
        outlineW: num(s.outlineW, 0, 30, d.outlineW),
      };
    }
    const d = Object.assign({}, SHAPE_DEF, { w: 0.4, h: 0.3 }, p);
    const shape = SHAPES.some(x => x[0] === s.shape) ? s.shape : d.shape;
    const fill = s.fill === '' || s.fill === null || s.fill === false ? '' : hex(s.fill, d.fill),
      stroke = s.stroke === '' || s.stroke === null || s.stroke === false ? '' : hex(s.stroke, d.stroke);
    const strokeW = num(s.strokeW, 0, 20, d.strokeW),
      w = num(s.w, 0.002, 20, d.w);
    // a line is drawn along its box, as thick as its stroke: its box is exactly that high
    const h = shape === 'line' ? Math.max(0.002, strokeW / 100) : num(s.h, 0.002, 20, d.h);
    return { shape, fill, stroke, strokeW, radius: num(s.radius, 0, 50, d.radius), w, h };
  }
  // validate layers that arrive from outside (storage, an agent); unknown keys are dropped
  function sanitize(list) {
    if (!Array.isArray(list)) return [];
    const out = [],
      ids = new Set();
    let images = 0;
    for (const s of list.slice(0, MAX)) {
      if (!s || typeof s !== 'object') continue;
      const vec = s.kind === 'text' || s.kind === 'shape';
      if (!vec && (typeof s.src !== 'string' || !/^layer:[\w-]{1,80}$/.test(s.src) || images >= MAX_IMAGE)) continue;
      let id = Math.round(num(s.id, 1, 1e6, 0));
      while (!id || ids.has(id)) id++;
      ids.add(id);
      const sr = scaleRange(s);
      const common = {
        id,
        name: typeof s.name === 'string' && s.name.trim() ? s.name.slice(0, 60) : vec ? (s.kind === 'text' ? 'Text' : 'Shape') : 'Layer',
        on: s.on !== false,
        blend: BLENDS.some(b => b[0] === s.blend) ? s.blend : 'normal',
        opacity: num(s.opacity, 0, 100, 100),
        x: num(s.x, -1, 2, 0.5),
        y: num(s.y, -1, 2, 0.5),
        scale: num(s.scale, sr[0], sr[1], s.kind === 'text' ? 0.08 : 1),
        rot: num(s.rot, -180, 180, 0),
        flipH: !!s.flipH,
        flipV: !!s.flipV,
        exposure: num(s.exposure, -3, 3, 0),
        contrast: num(s.contrast, -100, 100, 0),
        saturation: num(s.saturation, -100, 100, 0),
      };
      if (vec) out.push(make(Object.assign({ kind: s.kind }, common, vecProps(s))));
      else {
        images++;
        const image = { src: s.src, w: Math.round(num(s.w, 1, 1e5, 1)), h: Math.round(num(s.h, 1, 1e5, 1)) };
        out.push(make(Object.assign(common, image, s.piece === true ? { piece: true } : {})));
      }
    }
    return out;
  }

  // what the photo itself takes once the Background is unlocked: these to begin with, and validated like a layer's; null: never unlocked
  const PHOTO = { on: true, opacity: 100, exposure: 0, contrast: 0, saturation: 0 };
  function photo(s) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
    return {
      on: s.on !== false,
      opacity: num(s.opacity, 0, 100, 100),
      exposure: num(s.exposure, -3, 3, 0),
      contrast: num(s.contrast, -100, 100, 0),
      saturation: num(s.saturation, -100, 100, 0),
      ...(s.lock === true ? { lock: true } : {}),
    };
  }

  // the layers as a panel lists them, each part from top to bottom: over the photo, and those with the blend mode Behind,
  // which are under it wherever they are in the list
  function stack(layers) {
    const under = layers.filter(l => l.blend === 'behind'),
      over = layers.filter(l => l.blend !== 'behind').reverse();
    return { over, under };
  }
  // the layers with L put over or behind the photo, `at` places from the top of that part, itself not counted; null when that is where
  // it is. Those behind come first, so that they are drawn as they are listed: nothing over the photo blends with them
  function restack(layers, L, behind, at) {
    const now = stack(layers),
      to = stack(layers.filter(l => l !== L)),
      side = behind ? to.under : to.over;
    at = clamp(at, 0, side.length);
    if ((behind ? now.under : now.over).indexOf(L) === at) return null;
    side.splice(at, 0, L);
    return [...to.under, ...to.over.reverse()];
  }

  // ---- text metrics: the block's size in ems, padded so outlines and overhanging letters stay inside it -----------
  /** @type {CanvasRenderingContext2D | null} */
  let mctx = null;
  const mcache = new Map();
  const ctx2d = () => mctx || (mctx = /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d')));
  const pad = L => 0.15 + (L.outline ? L.outlineW / 100 : 0);
  const lines = L => String(L.text || '').split('\n');
  function metrics(L) {
    const key = [L.font, L.text, L.ls, L.lh, L.outline ? L.outlineW : 0].join('\u0001');
    let m = mcache.get(key);
    if (m) return m;
    const x = ctx2d();
    x.font = fontCss(L.font, 100);
    if ('letterSpacing' in x) x.letterSpacing = (L.ls * 100).toFixed(2) + 'px';
    let w = 0;
    for (const l of lines(L)) w = Math.max(w, x.measureText(l).width);
    if ('letterSpacing' in x) x.letterSpacing = '0px';
    const p = pad(L);
    m = { w: Math.max(0.3, w / 100) + 2 * p, h: lines(L).length * L.lh + 2 * p };
    if (mcache.size > 200) mcache.clear();
    mcache.set(key, m);
    return m;
  }
  const clearMetrics = () => mcache.clear();
  // the unscaled box of a vector layer, in photo heights per unit of scale
  const box = L => (L.kind === 'text' ? metrics(L) : { w: L.w, h: L.h });

  // the layer's size in the photo's aspect units (the photo is A wide and 1 high): an image's scale 1 covers the photo
  function size(L, A) {
    if (isVec(L)) {
      const b = box(L);
      return [b.w * L.scale, b.h * L.scale];
    }
    const la = L.w / L.h,
      s = L.scale;
    return la > A ? [la * s, s] : [A * s, (A / la) * s];
  }
  // the scale at which the whole layer fits inside the photo, reaching its edges one way. see: the part of the layer that shows,
  // [left, top, right, bottom] in 0..1, when that is not all of it
  function fitScale(L, A, see) {
    const [w, h] = size(Object.assign({}, L, { scale: 1 }), A),
      [u0, v0, u1, v1] = see || [0, 0, 1, 1],
      r = scaleRange(L);
    return clamp(Math.min(A / (w * (u1 - u0)), 1 / (h * (v1 - v0))), r[0], r[1]);
  }
  // the middle of the part that shows, in the photo's source uv
  const middle = (L, A, see) => (see ? toSrc(L, A, (see[0] + see[2]) / 2, (see[1] + see[3]) / 2) : [L.x, L.y]);
  // Where a piece cut from the photo goes. box: [x, y, w, h], what the selection covers in a render of the whole photo at
  // W x H; A: the photo's aspect. Returns the box to keep, with a clear margin and wide enough for the smallest scale of
  // an image layer (a piece can then be made smaller still), and the placement that puts it exactly back: w and h only give the
  // layer its shape, so they are the whole numbers whose ratio comes nearest, as W / H can be a little off A and a large piece
  // shows a hundredth of a pixel.
  function pieceAt(box, W, H, A) {
    const min = scaleRange(null)[0] * 1.02,
      // on a grid of 16, so the smaller copies a view is drawn from fall on the photo's own
      grow = (at, n, all) => {
        const more = Math.max(2, (Math.ceil(all * min) - n) / 2),
          to = clamp(Math.ceil((at + n + more) / 16) * 16, Math.ceil(all * min), all),
          from = Math.max(0, Math.floor(Math.min(at - more, to - all * min) / 16) * 16);
        return [from, to - from];
      },
      [x, w] = grow(box[0], box[2], W),
      [y, h] = grow(box[1], box[3], H),
      pw = (w / W) * A,
      ph = h / H,
      L = { w: 1, h: 1, x: (x + w / 2) / W, y: (y + h / 2) / H, scale: 1 };
    for (let n = 1, off = Infinity, top = 1e5 * Math.min(1, ph / pw); n < top && off > 0; n++) {
      const m = Math.max(1, Math.round((n * pw) / ph)),
        e = Math.abs(m / n - pw / ph);
      if (e < off) {
        off = e;
        L.w = m;
        L.h = n;
      }
    }
    L.scale = L.w / L.h > A ? ph : w / W;
    return { box: [x, y, w, h], place: L };
  }
  // a point in the layer (u, v in 0..1, v down) -> source uv of the photo
  function toSrc(L, A, u, v) {
    const [w, h] = size(L, A),
      t = (L.rot * Math.PI) / 180,
      c = Math.cos(t),
      s = Math.sin(t);
    const x = (L.flipH ? 0.5 - u : u - 0.5) * w,
      y = (L.flipV ? 0.5 - v : v - 0.5) * h;
    return [L.x + (c * x - s * y) / A, L.y + (s * x + c * y)];
  }
  // source uv -> layer uv
  function fromSrc(L, A, sx, sy) {
    const [w, h] = size(L, A),
      t = (L.rot * Math.PI) / 180,
      c = Math.cos(t),
      s = Math.sin(t);
    const X = (sx - L.x) * A,
      Y = sy - L.y,
      x = c * X + s * Y,
      y = -s * X + c * Y;
    const u = x / w + 0.5,
      v = y / h + 0.5;
    return [L.flipH ? 1 - u : u, L.flipV ? 1 - v : v];
  }

  // Presets: blend, opacity and, where it helps, a mask made from the photo. The double exposure puts the layer inside
  // the subject's silhouette in Screen, so it shows through the darker parts of the figure and the background stays.
  const PRESETS = [
    {
      id: 'double',
      name: 'Double exposure',
      tip: 'The layer inside the subject’s silhouette, in Screen',
      blend: 'screen',
      opacity: 100,
      mask: 'subject',
      contrast: 15,
      saturation: -30,
    },
    {
      id: 'incamera',
      name: 'In-camera double',
      tip: 'Both frames over the whole picture, as two exposures on one frame of film',
      blend: 'screen',
      opacity: 75,
      mask: 'none',
    },
    { id: 'sky', name: 'Sky replacement', tip: 'The layer only where the sky is', blend: 'normal', opacity: 100, mask: 'sky' },
    {
      id: 'texture',
      name: 'Texture',
      tip: 'Paper, film or grunge over the picture, in Overlay',
      blend: 'overlay',
      opacity: 55,
      mask: 'none',
      saturation: -100,
    },
  ];

  // ---- GPU --------------------------------------------------------------------------------------------------------
  // one pass per layer, ping-ponging between two targets. The mask evaluation mirrors maskW() in FS_DEV of vignette.js:
  // the same uniforms (uMA, uMB, uMC) and the same group arithmetic, over the group [uMH, uME)
  const fs = MAXM => `
uniform sampler2D uBase,uLay; uniform sampler2DArray uMaskTex,uAreaTex; uniform mat3 uH; uniform float uSrcAspect;
uniform vec2 uLC,uLS,uLR,uFlip; uniform float uStraight,uPremul,uBare; uniform int uMode; uniform float uOpac; uniform vec3 uAdj;
uniform int uMH,uME; uniform vec4 uMA[${MAXM}],uMB[${MAXM}],uMC[${MAXM}];
vec2 suv(vec2 uv){vec3 p=uH*vec3(uv,1.);return p.xy/p.z;}
vec3 oklab(vec3 c){
  float l=0.4122214708*c.r+0.5363325363*c.g+0.0514459929*c.b, m=0.2119034982*c.r+0.6806995451*c.g+0.1073969566*c.b, s=0.0883024619*c.r+0.2817188376*c.g+0.6299787005*c.b;
  l=pow(max(l,0.),1./3.);m=pow(max(m,0.),1./3.);s=pow(max(s,0.),1./3.);
  return vec3(0.2104542553*l+0.7936177850*m-0.0040720468*s,1.9779984951*l-2.4285922050*m+0.4505937099*s,0.0259040371*l+0.7827717662*m-0.8086757660*s); }
float maskW(int i,vec2 s,vec3 lab,float lg){
  vec4 a=uMA[i],b=uMB[i],c=uMC[i]; int ty=int(a.x+.5); float w=0.; vec2 asp=vec2(uSrcAspect,1.); vec2 p=s*asp;
  if(ty==1){ w=texture(uMaskTex,vec3(s,a.y)).r; w*=step(0.,s.x)*step(s.x,1.)*step(0.,s.y)*step(s.y,1.); }
  else if(ty==2){ vec2 p0=b.xy*asp,p1=b.zw*asp; vec2 d=p1-p0; float t=dot(p-p0,d)/max(dot(d,d),1e-7); w=1.-smoothstep(0.,1.,t); }
  else if(ty==3){ vec2 q=p-b.xy*asp; float cs=cos(c.x),sn=sin(c.x); q=vec2(cs*q.x+sn*q.y,-sn*q.x+cs*q.y)/max(b.zw,vec2(1e-4)); w=1.-smoothstep(1.-clamp(c.y,0.01,1.),1.,length(q)); }
  else if(ty==4){ w=smoothstep(b.x-b.z-1e-4,b.x,lg)*(1.-smoothstep(b.y,b.y+b.z+1e-4,lg)); }
  else if(ty==5){ float d=length((lab-b.xyz)*vec3(.6,1.,1.)); w=1.-smoothstep(c.x*.55,c.x,d); }
  else if(ty==6){ w=texture(uAreaTex,vec3(vUv,a.y)).r; w*=step(0.,s.x)*step(s.x,1.)*step(0.,s.y)*step(s.y,1.); }
  if(a.z>.5) w=1.-w;
  return w*a.w; }
float groupW(vec2 s,vec3 c){ vec3 lab=oklab(c); float lg=pow(max(luma(c),0.),1./2.2); float gw=0.;
  for(int i=0;i<${MAXM};i++){ if(i<uMH) continue; if(i>=uME) break; float w=maskW(i,s,lab,lg); int op=int(uMC[i].w+.5);
    if(i==uMH) gw=w; else if(op==1) gw=max(gw,w); else if(op==2) gw*=1.-w; else gw*=w; }
  return gw; }
float lum(vec3 c){return dot(c,vec3(.3,.59,.11));}
vec3 clipC(vec3 c){ float l=lum(c),n=min(c.r,min(c.g,c.b)),x=max(c.r,max(c.g,c.b)); if(n<0.) c=l+(c-l)*l/max(l-n,1e-5); if(x>1.) c=l+(c-l)*(1.-l)/max(x-l,1e-5); return c; }
vec3 setLum(vec3 c,float l){ return clipC(c+(l-lum(c))); }
vec3 scr(vec3 b,vec3 s){return b+s-b*s;}
vec3 hardL(vec3 b,vec3 s){ return mix(2.*b*s, scr(b,2.*s-1.), step(.5,s)); }
vec3 softL(vec3 b,vec3 s){ vec3 d=mix(((16.*b-12.)*b+4.)*b, sqrt(b), step(.25,b)); return mix(b-(1.-2.*s)*b*(1.-b), b+(2.*s-1.)*(d-b), step(.5,s)); }
vec3 blend(int m,vec3 b,vec3 s){
  if(m==1) return b*s; if(m==2) return scr(b,s); if(m==3) return hardL(s,b); if(m==4) return softL(b,s); if(m==5) return hardL(b,s);
  if(m==6) return max(b,s); if(m==7) return min(b,s); if(m==8) return abs(b-s); if(m==9) return min(b+s,vec3(1.));
  if(m==10) return setLum(s,lum(b)); if(m==11) return setLum(b,lum(s)); return s; }
void main(){
  vec4 b0=rd(uBase,vUv); vec3 c=b0.rgb; vec2 s=suv(vUv);
  vec2 q=(s-uLC)*vec2(uSrcAspect,1.); q=vec2(uLR.x*q.x+uLR.y*q.y,-uLR.y*q.x+uLR.x*q.y); vec2 lu=q/uLS+.5; lu=mix(lu,1.-lu,uFlip);
  float ins=step(0.,s.x)*step(s.x,1.)*step(0.,s.y)*step(s.y,1.);   // inside the frame; b0.a is also less where a transparent photo is
  float a=uOpac*ins*step(0.,lu.x)*step(lu.x,1.)*step(0.,lu.y)*step(lu.y,1.);
  vec4 L=texture(uLay,clamp(lu,0.,1.)); a*=L.a;   // read outside the layer too: a read some pixels skip has no sure level of detail beside its edge
  if(uPremul>.5) L.rgb/=max(L.a,1e-4);
  if(a>0.&&uMH>=0) a*=clamp(groupW(s,c),0.,1.);
  if(a<=0.){ o=vec4(ST(uBare>.5&&b0.a<=0.?vec3(0.):c),b0.a); return; }   // uBare: a hidden photo's colours end here, or blurs and glows would bring them back round the layers
  vec3 l=L.rgb*exp2(uAdj.x);
  vec3 S=toSRGB(l); S=clamp((S-.5)*(1.+uAdj.y)+.5,0.,1.); S=clamp(mix(vec3(lum(S)),S,1.+uAdj.z),0.,1.);
  // a picture matted on black (uStraight: a mask made it transparent, and its colours are whole, not matted) is divided out
  // first, so it blends and counts by its own colour, and is matted again at the end
  bool part=uStraight<.5&&b0.a>0.&&b0.a<1.; vec3 B=toSRGB(c); if(part) B=min(B/b0.a,1.);
  vec3 r=toLin(clamp(blend(uMode,B,S),0.,1.));
  r=mix(toLin(S),r,b0.a);   // where the photo is transparent the layer shows as it is, as over nothing
  float ao=b0.a+a*(1.-b0.a);
  bool mat=uStraight<.5&&ao<1.; vec3 p=part?toLin(B):c;   // the colours count whole, each by its alpha
  if(uMode==12) p=p*b0.a+toLin(S)*a*(1.-b0.a);   // Behind: the picture over the layer
  else p=p*b0.a*(1.-a)+r*a;
  p/=max(ao,1e-5); o=vec4(ST(mat?toLin(toSRGB(p)*ao):p),ao);
}`;
  // run the layer passes of u.layers over src (the geometry pass's target) into the pipe's own targets; returns the result
  function passes(E, p, u, src, MAXM) {
    if (!E.progLayer) E.progLayer = E.prog(fs(MAXM));
    const gl = E.gl,
      U = E.U;
    let cur = src;
    for (let k = 0; k < u.layers.length; k++) {
      const L = u.layers[k],
        key = k % 2 ? 'LY1' : 'LY0';
      if (!p[key] || p[key].w !== p.w || p[key].h !== p.h) {
        E.freeTarget(p[key]);
        p[key] = E.target(p.w, p.h, 'f');
      }
      E.use(E.progLayer);
      E.bind(p[key]);
      U.t('uBase', 0, cur.tex);
      U.t('uLay', 1, L.tex);
      E.sharpAt(L.texW / (L.size[0] * u.srcH * u.scale));
      U.t('uMaskTex', 2, E.maskTex, gl.TEXTURE_2D_ARRAY);
      U.t('uAreaTex', 3, p.area ? p.area.tex : E.maskTex, gl.TEXTURE_2D_ARRAY);
      U.m3('uH', u.H);
      U.f('uSrcAspect', u.srcAspect);
      U.v2('uLC', L.c[0], L.c[1]);
      U.v2('uLS', L.size[0], L.size[1]);
      U.v2('uLR', L.cs[0], L.cs[1]);
      U.v2('uFlip', L.flip[0], L.flip[1]);
      U.f('uStraight', u.cut ? 1 : 0);
      U.f('uPremul', L.premul ? 1 : 0);
      U.f('uBare', u.bg && !u.bg.opac && k === u.layers.length - 1 ? 1 : 0); // the last one: until then a layer's mask may measure them
      U.i('uMode', L.mode);
      U.f('uOpac', L.opac);
      U.v3('uAdj', L.adj);
      U.i('uMH', L.mh);
      U.i('uME', L.me);
      U.a4('uMA[0]', u.MA);
      U.a4('uMB[0]', u.MB);
      U.a4('uMC[0]', u.MC);
      E.draw();
      cur = p[key];
    }
    return cur;
  }
  // the per-layer uniforms; tex(L) gives a loaded texture or null (that layer is left out until it loads)
  function uniforms(layers, masks, A, tex, maskOk) {
    const out = [];
    for (const L of layers) {
      if (!L.on || L.opacity <= 0) continue;
      const t = tex(L);
      if (!t) continue;
      const r = (L.rot * Math.PI) / 180;
      let mh = -1,
        me = -1;
      const hi = masks.findIndex((m, i) => m.layer === L.id && !(i > 0 && m.op));
      if (hi >= 0 && masks[hi].on !== false) {
        if (!maskOk(masks[hi])) continue; // its raster mask is not available here: leave the layer out, not drawn over the whole frame
        mh = hi;
        me = hi + 1;
        while (me < masks.length && me < 10 && masks[me].op) me++;
      }
      out.push({
        tex: t.tex,
        texW: t.w,
        premul: !!t.premul,
        c: [L.x, L.y],
        size: size(L, A),
        cs: [Math.cos(r), Math.sin(r)],
        flip: [L.flipH ? 1 : 0, L.flipV ? 1 : 0],
        mode: Math.max(
          0,
          BLENDS.findIndex(b => b[0] === L.blend),
        ),
        opac: L.opacity / 100,
        adj: [L.exposure, L.contrast / 100, L.saturation / 100],
        mh,
        me,
      });
    }
    return out;
  }
  // the indices of masks that belong to a layer (a layer's mask and the shapes combined with it)
  function maskIndices(masks) {
    const s = new Set();
    let on = false;
    masks.forEach((m, i) => {
      if (!(i > 0 && m.op)) on = m.layer != null;
      if (on) s.add(i);
    });
    return s;
  }

  // ---- drawing a vector layer ---------------------------------------------------------------------------------------
  // what the drawing depends on (not where the layer sits, its blend or its tone): two layers alike share a texture
  function vecKey(L) {
    return L.kind === 'text'
      ? JSON.stringify(['t', L.text, L.font, L.color, L.align, L.ls, L.lh, L.outline, L.outlineW])
      : JSON.stringify(['s', L.shape, L.fill, L.stroke, L.strokeW, L.radius, +L.w.toFixed(5), +L.h.toFixed(5)]);
  }
  // the texture size for a layer drawn at ppu pixels per photo height, at most maxPx on its long edge; the long edge
  // goes up in quarter octaves, so dragging a corner draws the layer again only now and then
  // (exact: the size it covers, for an export, where the texture then maps one texel to one pixel)
  function texSize(L, ppu, maxPx, exact) {
    const b = box(L),
      W = b.w * L.scale * ppu,
      H = b.h * L.scale * ppu,
      long = Math.max(W, H, 2);
    const q = Math.min(maxPx, exact ? long : Math.max(16, Math.pow(2, Math.ceil(Math.log2(long) * 4) / 4))),
      k = q / long;
    return [Math.max(2, Math.round(W * k)), Math.max(2, Math.round(H * k))];
  }
  function roundRect(x, X, Y, W, H, r) {
    r = Math.max(0, Math.min(r, W / 2, H / 2));
    x.beginPath();
    x.moveTo(X + r, Y);
    x.arcTo(X + W, Y, X + W, Y + H, r);
    x.arcTo(X + W, Y + H, X, Y + H, r);
    x.arcTo(X, Y + H, X, Y, r);
    x.arcTo(X, Y, X + W, Y, r);
    x.closePath();
  }
  // draw L into a w x h canvas; returns ImageData whose clear pixels carry the colour of the layer's outer edge, so the
  // GPU's filtering never pulls a dark fringe in from them
  function draw(L, w, h) {
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const x = /** @type {CanvasRenderingContext2D} */ (cv.getContext('2d', { willReadFrequently: true })); // a new canvas: never null
    /** @type {string | CanvasGradient | CanvasPattern} */
    let edge = '#ffffff';
    if (L.kind === 'text') {
      const b = box(L),
        k = h / b.h,
        p = pad(L) * k;
      x.font = fontCss(L.font, k);
      x.textBaseline = 'middle';
      x.textAlign = L.align;
      if ('letterSpacing' in x && L.ls) x.letterSpacing = (L.ls * k).toFixed(2) + 'px';
      const X = L.align === 'left' ? p : L.align === 'right' ? w - p : w / 2;
      const ls = lines(L),
        ow = L.outline ? (L.outlineW / 100) * k * 2 : 0;
      ls.forEach((l, i) => {
        const Y = p + (i + 0.5) * L.lh * k;
        // a trailing letter space would push centred and right-aligned lines off centre
        const sh = 'letterSpacing' in x && L.ls ? (L.align === 'center' ? (L.ls * k) / 2 : L.align === 'right' ? L.ls * k : 0) : 0;
        if (ow > 0) {
          x.lineJoin = 'round';
          x.lineWidth = ow;
          x.strokeStyle = L.outline;
          x.strokeText(l, X + sh, Y);
        }
        x.fillStyle = L.color;
        x.fillText(l, X + sh, Y);
      });
      edge = ow > 0 ? L.outline : L.color;
    } else {
      const sw = Math.max(0, (L.strokeW / 100 / L.h) * h); // the stroke, in pixels: strokeW is in hundredths of a photo height at scale 1
      if (L.shape === 'line') {
        x.lineCap = 'round';
        x.strokeStyle = L.stroke || L.fill || '#ffffff';
        x.lineWidth = h;
        x.beginPath();
        x.moveTo(h / 2, h / 2);
        x.lineTo(Math.max(h / 2, w - h / 2), h / 2);
        x.stroke();
        edge = x.strokeStyle;
      } else {
        const i = L.stroke ? sw / 2 : 0,
          path = () => {
            if (L.shape === 'ellipse') {
              x.beginPath();
              x.ellipse(w / 2, h / 2, Math.max(0.5, w / 2 - i), Math.max(0.5, h / 2 - i), 0, 0, Math.PI * 2);
            } else roundRect(x, i, i, w - 2 * i, h - 2 * i, (L.radius / 100) * Math.min(w, h));
          };
        path();
        if (L.fill) {
          x.fillStyle = L.fill;
          x.fill();
          edge = L.fill;
        }
        if (L.stroke && sw > 0) {
          x.lineJoin = 'round';
          x.lineWidth = sw;
          x.strokeStyle = L.stroke;
          x.stroke();
          edge = L.stroke;
        }
      }
    }
    const id = x.getImageData(0, 0, w, h),
      d = id.data,
      n = parseInt(String(edge).slice(1), 16),
      m = Number.isNaN(n) ? 0xffffff : n,
      r = m >> 16,
      g = (m >> 8) & 255,
      bl = m & 255;
    for (let i = 0; i < d.length; i += 4)
      if (!d[i + 3]) {
        d[i] = r;
        d[i + 1] = g;
        d[i + 2] = bl;
      }
    return id;
  }
  // the fonts a text layer uses, loaded (or given up on after a while)
  function fontsReady(L) {
    if (!L || L.kind !== 'text' || !document.fonts || !document.fonts.load) return Promise.resolve();
    return Promise.race([document.fonts.load(fontCss(L.font, 40), L.text || 'A').catch(() => {}), new Promise(r => setTimeout(r, 1500))]);
  }

  return {
    BLENDS,
    MAX,
    MAX_IMAGE,
    FONTS,
    SHAPES,
    fontCss,
    isVec,
    vecProps,
    scaleRange,
    metrics,
    clearMetrics,
    box,
    vecKey,
    texSize,
    draw,
    fontsReady,
    PRESETS,
    make,
    sanitize,
    PHOTO,
    photo,
    stack,
    restack,
    size,
    fitScale,
    middle,
    pieceAt,
    toSrc,
    fromSrc,
    passes,
    uniforms,
    maskIndices,
    fs,
  };
})();
