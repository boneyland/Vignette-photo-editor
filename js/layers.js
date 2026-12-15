// Image layers: pictures stacked over the photo, Photoshop style. Each has a blend mode, an opacity, its own placement
// (centre, scale, rotation, flip), a little tone of its own (exposure, contrast, saturation) and an optional mask. The
// mask is one of the photo's own masks, marked as belonging to the layer, so every mask tool (brush, gradients, sky,
// subject, luminance, colour, add / subtract / intersect) shapes a layer too.
//
// Layers are composited on the GPU straight after the geometry pass, in the photo's source coordinates: crop, straighten
// and perspective move them with the photo, and every develop setting, look and local mask then applies to the
// composite as a whole, as it would to a double exposure made in the camera. The Before view stays the photo alone.
// Blending is done on gamma-encoded values (as Photoshop does in 8 and 16 bits); text layers stay on top of everything.
//
// This file holds what is self-contained (the shader, blend modes, validation, placement maths and presets); js/vignette.js
// owns the recipe, the pipeline, the UI and the stored originals. Loaded before js/vignette.js.
(() => {
  'use strict';
  const BLENDS = [['normal', 'Normal'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay'], ['soft', 'Soft light'], ['hard', 'Hard light'],
    ['lighten', 'Lighten'], ['darken', 'Darken'], ['difference', 'Difference'], ['add', 'Add'], ['color', 'Colour'], ['luminosity', 'Luminosity']];
  const MAX = 6;                       // image layers per photo
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const num = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? clamp(v, lo, hi) : d; };

  // a layer as the recipe keeps it; src is the key of its original in the library's blob store
  function make(o) {
    return Object.assign({ id: 1, src: '', name: 'Layer', w: 1, h: 1, on: true, blend: 'normal', opacity: 100, x: 0.5, y: 0.5, scale: 1, rot: 0, flipH: false, exposure: 0, contrast: 0, saturation: 0 }, o || {});
  }
  // validate layers that arrive from outside (storage, an agent); unknown keys are dropped
  function sanitize(list) {
    if (!Array.isArray(list)) return [];
    const out = [], ids = new Set();
    for (const s of list.slice(0, MAX)) {
      if (!s || typeof s !== 'object' || typeof s.src !== 'string' || !/^layer:[\w-]{1,80}$/.test(s.src)) continue;
      let id = Math.round(num(s.id, 1, 1e6, 0)); while (!id || ids.has(id)) id++; ids.add(id);
      out.push(make({ id, src: s.src, name: typeof s.name === 'string' && s.name.trim() ? s.name.slice(0, 60) : 'Layer', w: Math.round(num(s.w, 1, 1e5, 1)), h: Math.round(num(s.h, 1, 1e5, 1)),
        on: s.on !== false, blend: BLENDS.some(b => b[0] === s.blend) ? s.blend : 'normal', opacity: num(s.opacity, 0, 100, 100),
        x: num(s.x, -1, 2, 0.5), y: num(s.y, -1, 2, 0.5), scale: num(s.scale, 0.05, 8, 1), rot: num(s.rot, -180, 180, 0), flipH: !!s.flipH,
        exposure: num(s.exposure, -3, 3, 0), contrast: num(s.contrast, -100, 100, 0), saturation: num(s.saturation, -100, 100, 0) }));
    }
    return out;
  }
  // the layer's size in the photo's aspect units (the photo is A wide and 1 high): scale 1 covers the photo
  function size(L, A) {
    const la = L.w / L.h, s = L.scale; return la > A ? [la * s, s] : [A * s, A / la * s];
  }
  // the scale at which the whole layer fits inside the photo
  function fitScale(L, A) { const la = L.w / L.h; return la > A ? A / la : la / A; }
  // a point in the layer (u, v in 0..1, v down) -> source uv of the photo
  function toSrc(L, A, u, v) {
    const [w, h] = size(L, A), t = L.rot * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
    const x = (L.flipH ? 0.5 - u : u - 0.5) * w, y = (v - 0.5) * h;
    return [L.x + (c * x - s * y) / A, L.y + (s * x + c * y)];
  }
  // source uv -> layer uv
  function fromSrc(L, A, sx, sy) {
    const [w, h] = size(L, A), t = L.rot * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
    const X = (sx - L.x) * A, Y = sy - L.y, x = c * X + s * Y, y = -s * X + c * Y;
    const u = x / w + 0.5; return [L.flipH ? 1 - u : u, y / h + 0.5];
  }

  // Presets: blend, opacity and, where it helps, a mask made from the photo. The double exposure puts the layer inside
  // the subject's silhouette in Screen, so it shows through the darker parts of the figure and the background stays.
  const PRESETS = [
    { id: 'double', name: 'Double exposure', tip: 'The layer inside the subject’s silhouette, in Screen', blend: 'screen', opacity: 100, mask: 'subject', contrast: 15, saturation: -30 },
    { id: 'incamera', name: 'In-camera double', tip: 'Both frames over the whole picture, as two exposures on one frame of film', blend: 'screen', opacity: 75, mask: 'none' },
    { id: 'sky', name: 'Sky replacement', tip: 'The layer only where the sky is', blend: 'normal', opacity: 100, mask: 'sky' },
    { id: 'texture', name: 'Texture', tip: 'Paper, film or grunge over the picture, in Overlay', blend: 'overlay', opacity: 55, mask: 'none', saturation: -100 }
  ];

  // ---- GPU --------------------------------------------------------------------------------------------------------
  // one pass per layer, ping-ponging between two targets. The mask evaluation mirrors maskW() in FS_DEV of vignette.js:
  // the same uniforms (uMA, uMB, uMC) and the same group arithmetic, over the group [uMH, uME)
  const fs = MAXM => `
uniform sampler2D uBase,uLay; uniform sampler2DArray uMaskTex; uniform mat3 uH; uniform float uSrcAspect;
uniform vec2 uLC,uLS,uLR; uniform float uFlip; uniform int uMode; uniform float uOpac; uniform vec3 uAdj;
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
  vec2 q=(s-uLC)*vec2(uSrcAspect,1.); q=vec2(uLR.x*q.x+uLR.y*q.y,-uLR.y*q.x+uLR.x*q.y); vec2 lu=q/uLS+.5; if(uFlip>.5) lu.x=1.-lu.x;
  float ins=step(0.,s.x)*step(s.x,1.)*step(0.,s.y)*step(s.y,1.);   // inside the frame; b0.a is also less where a transparent photo is
  float a=uOpac*ins*step(0.,lu.x)*step(lu.x,1.)*step(0.,lu.y)*step(lu.y,1.);
  vec4 L=a>0.?texture(uLay,clamp(lu,0.,1.)):vec4(0.); a*=L.a;
  if(a>0.&&uMH>=0) a*=clamp(groupW(s,c),0.,1.);
  if(a<=0.){ o=vec4(ST(c),b0.a); return; }
  vec3 l=L.rgb*exp2(uAdj.x);
  vec3 S=toSRGB(l); S=clamp((S-.5)*(1.+uAdj.y)+.5,0.,1.); S=clamp(mix(vec3(lum(S)),S,1.+uAdj.z),0.,1.);
  vec3 B=toSRGB(c);
  vec3 r=toLin(clamp(blend(uMode,B,S),0.,1.));
  r=mix(toLin(S),r,b0.a);   // where the photo is transparent the layer shows as it is, as over nothing
  o=vec4(ST(mix(c,r,a)),b0.a+a*(1.-b0.a));
}`;
  // run the layer passes of u.layers over src (the geometry pass's target) into the pipe's own targets; returns the result
  function passes(E, p, u, src, MAXM) {
    if (!E.progLayer) E.progLayer = E.prog(fs(MAXM));
    const gl = E.gl, U = E.U; let cur = src;
    for (let k = 0; k < u.layers.length; k++) {
      const L = u.layers[k], key = k % 2 ? 'LY1' : 'LY0';
      if (!p[key] || p[key].w !== p.w || p[key].h !== p.h) { E.freeTarget(p[key]); p[key] = E.target(p.w, p.h, 'f'); }
      E.use(E.progLayer); E.bind(p[key]);
      U.t('uBase', 0, cur.tex); U.t('uLay', 1, L.tex); U.t('uMaskTex', 2, E.maskTex, gl.TEXTURE_2D_ARRAY);
      U.m3('uH', u.H); U.f('uSrcAspect', u.srcAspect);
      U.v2('uLC', L.c[0], L.c[1]); U.v2('uLS', L.size[0], L.size[1]); U.v2('uLR', L.cs[0], L.cs[1]); U.f('uFlip', L.flip ? 1 : 0);
      U.i('uMode', L.mode); U.f('uOpac', L.opac); U.v3('uAdj', L.adj); U.i('uMH', L.mh); U.i('uME', L.me);
      U.a4('uMA[0]', u.MA); U.a4('uMB[0]', u.MB); U.a4('uMC[0]', u.MC);
      E.draw(); cur = p[key];
    }
    return cur;
  }
  // the per-layer uniforms; tex(L) gives a loaded texture or null (that layer is left out until it loads)
  function uniforms(layers, masks, A, tex, maskOk) {
    const out = [];
    for (const L of layers) {
      if (!L.on || L.opacity <= 0) continue; const t = tex(L); if (!t) continue;
      const r = L.rot * Math.PI / 180; let mh = -1, me = -1;
      const hi = masks.findIndex((m, i) => m.layer === L.id && !(i > 0 && m.op));
      if (hi >= 0 && masks[hi].on !== false && maskOk(masks[hi])) { mh = hi; me = hi + 1; while (me < masks.length && me < 10 && masks[me].op) me++; }
      out.push({ tex: t.tex, c: [L.x, L.y], size: size(L, A), cs: [Math.cos(r), Math.sin(r)], flip: L.flipH, mode: Math.max(0, BLENDS.findIndex(b => b[0] === L.blend)), opac: L.opacity / 100,
        adj: [L.exposure, L.contrast / 100, L.saturation / 100], mh, me });
    }
    return out;
  }
  // the indices of masks that belong to a layer (a layer's mask and the shapes combined with it)
  function maskIndices(masks) {
    const s = new Set(); let on = false;
    masks.forEach((m, i) => { if (!(i > 0 && m.op)) on = m.layer != null; if (on) s.add(i); });
    return s;
  }

  window.VignetteLayers = { BLENDS, MAX, PRESETS, make, sanitize, size, fitScale, toSrc, fromSrc, passes, uniforms, maskIndices, fs };
})();
