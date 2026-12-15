// keeps --toph equal to the top bar height (ran inline before the editor script)
(()=>{const t=document.getElementById('top');if(!t||!window.ResizeObserver)return;new ResizeObserver(()=>document.documentElement.style.setProperty('--toph',t.offsetHeight+'px')).observe(t);})();
(() => { 'use strict';
// ============================================================================
// GPU engine: non-destructive develop pipeline on half-float render targets.
// Convention: texture v=0 is the TOP image row in every offscreen pass, so
// readPixels row 0 is the top row. Only the on-screen view pass flips.
// ============================================================================
const MAXM = 10;           // local masks per photo (components that add to, subtract from or intersect a mask count too)
const MASK_RES = 768;      // raster mask layers are MASK_RES^2 over source uv
const LUT_N = 1024;
const FILM_W = 5.0;        // scene value that maps to display white
const PIVOT = 0.21716;     // scene value of display 18% grey = invFilm(0.18)

const GLSL_COMMON = `
const vec3 LW=vec3(0.2126,0.7152,0.0722);
float luma(vec3 c){return dot(c,LW);}
#ifdef ENC8
vec3 LD(vec3 c){return c*c;}
vec3 ST(vec3 c){return sqrt(clamp(c,0.,1.));}
#else
vec3 LD(vec3 c){return c;}
vec3 ST(vec3 c){return max(c,0.);}
#endif
vec4 rd(sampler2D t,vec2 uv){vec4 v=texture(t,uv);v.rgb=LD(v.rgb);return v;}
vec3 toSRGB(vec3 c){c=clamp(c,0.,1.);return mix(c*12.92,1.055*pow(c,vec3(1./2.4))-0.055,step(0.0031308,c));}
vec3 toLin(vec3 c){c=max(c,0.);return mix(c/12.92,pow((c+0.055)/1.055,vec3(2.4)),step(0.04045,c));}
vec3 tent(sampler2D t,vec2 uv,vec2 px){
  vec3 s=rd(t,uv).rgb*4.;
  s+=(rd(t,uv+vec2(px.x,0.)).rgb+rd(t,uv-vec2(px.x,0.)).rgb+rd(t,uv+vec2(0.,px.y)).rgb+rd(t,uv-vec2(0.,px.y)).rgb)*2.;
  s+=rd(t,uv+px).rgb+rd(t,uv-px).rgb+rd(t,uv+vec2(px.x,-px.y)).rgb+rd(t,uv+vec2(-px.x,px.y)).rgb;
  return s/16.;
}
float hash12(vec2 p){vec3 p3=fract(vec3(p.xyx)*.1031);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}
`;
const VS = `#version 300 es
layout(location=0) in vec2 aPos; out vec2 vUv;
void main(){vUv=aPos*.5+.5;gl_Position=vec4(aPos,0.,1.);}`;
const VS_VIEW = `#version 300 es
layout(location=0) in vec2 aPos; out vec2 vUv;
void main(){vec2 q=aPos*.5+.5;vUv=vec2(q.x,1.-q.y);gl_Position=vec4(aPos,0.,1.);}`;

const FS_GEOM = `
uniform sampler2D uSrc; uniform mat3 uH; uniform float uCA; uniform vec4 uTile; uniform vec4 uLens; uniform float uOutAsp;
uniform int uNS; uniform vec4 uSP[48],uSS[48]; uniform float uSA;
vec2 suv(vec2 uv){vec3 p=uH*vec3(uv,1.);return p.xy/p.z;}
// heal spots: inside a spot the pixels come from a nearby patch, tone-matched, with a soft edge
vec3 src(vec2 s){ vec3 c=texture(uSrc,s).rgb;
  for(int i=0;i<48;i++){ if(i>=uNS)break; vec4 a=uSP[i]; float d=length((s-a.xy)*vec2(uSA,1.))/a.z;
    if(d<1.){ vec3 q=texture(uSrc,s+uSS[i].xy).rgb; c=uSS[i].z>.5 ? mix(c,q,smoothstep(1.,.78,d)) : mix(c,q*a.w,smoothstep(1.,.45,d)); } }   // clone copies as is, with a firm edge; heal matches tone
  return c; }
// lens: x = distortion (+ barrel correction / - pincushion), y = vignette correction, z = purple defringe, w = green defringe
vec2 lensUv(vec2 t){ if(uLens.x==0.) return t; vec2 g=uTile.xy+t*uTile.zw; vec2 d=(g-.5)*vec2(uOutAsp,1.); float r2=dot(d,d)/(.25*(uOutAsp*uOutAsp+1.));
  vec2 g2=.5+d*(1.-uLens.x*.18*r2)/(1.-uLens.x*.09)/vec2(uOutAsp,1.); return (g2-uTile.xy)/uTile.zw; }
vec3 defringe(vec3 c,vec2 s){
  if(uLens.z<=0.&&uLens.w<=0.) return c; vec2 px=vec2(1.5)/vec2(textureSize(uSrc,0));
  vec3 a=texture(uSrc,s+vec2(px.x,0.)).rgb,b=texture(uSrc,s-vec2(px.x,0.)).rgb,e=texture(uSrc,s+vec2(0.,px.y)).rgb,f=texture(uSrc,s-vec2(0.,px.y)).rgb;
  float edge=clamp((abs(luma(a)-luma(b))+abs(luma(e)-luma(f)))*4.,0.,1.); float y=luma(c);
  float pu=clamp((c.b+c.r)*.5-c.g,0.,1.)*step(c.g,min(c.r,c.b)+.02)*smoothstep(.02,.12,(c.b-c.g));   // purple / magenta fringe
  float gr=clamp(c.g-max(c.r,c.b),0.,1.)*smoothstep(.02,.1,c.g-c.r);                                 // green fringe
  float k=edge*clamp(pu*6.*uLens.z+gr*6.*uLens.w,0.,1.);
  return mix(c,vec3(y),k); }
void main(){
  vec2 t=lensUv(vUv); vec2 s=suv(t); vec3 c;
  if(uCA!=0.){vec2 d=(uTile.xy+t*uTile.zw)-.5;vec2 off=d*dot(d,d)*uCA/uTile.zw;
    c=vec3(src(suv(t+off)).r,src(s).g,src(suv(t-off)).b);
  } else c=src(s);
  c=defringe(c,s);
  if(uLens.y!=0.){ vec2 d=(s-.5)*2.; float r2=dot(d,d)*.5; c*=1.+uLens.y*(r2*.9+r2*r2*.6); }
  float inside=step(0.,s.x)*step(s.x,1.)*step(0.,s.y)*step(s.y,1.);
  o=vec4(ST(c*inside),inside);
}`;
// edge-preserving denoise: joint bilateral on luma, wider chroma smoothing
const FS_NR = `
uniform sampler2D uT; uniform vec2 uPx; uniform vec2 uNR;
void main(){
  vec4 c0=rd(uT,vUv); vec3 c=c0.rgb; float y0=sqrt(luma(c)+1e-5);
  float sig=0.012+uNR.x*0.10; float is2=1./(2.*sig*sig);
  vec3 acc=vec3(0.); float wsum=0.; vec3 cacc=vec3(0.); float cw=0.;
  for(int j=-3;j<=3;j++)for(int i=-3;i<=3;i++){
    vec2 d=vec2(float(i),float(j));
    vec3 s=rd(uT,vUv+d*uPx*1.25).rgb; float ys=sqrt(luma(s)+1e-5);
    float dy=ys-y0; float sp=exp(-dot(d,d)*0.09);
    float w=sp*exp(-dy*dy*is2);
    acc+=s*w; wsum+=w;
    float w2=sp*exp(-dy*dy*is2*0.12); cacc+=s*w2; cw+=w2;
  }
  vec3 dn=acc/wsum; vec3 cs=cacc/cw;
  // luma from the tight bilateral, chroma from the loose one
  float yd=luma(dn); float yc=luma(cs);
  vec3 chroma=mix(c-luma(c), cs-yc, uNR.y);
  vec3 r=mix(luma(c),yd,uNR.x)+chroma;
  // keep a little fine structure so it does not go plastic
  o=vec4(ST(max(r,0.)),c0.a);
}`;
// Gradient debanding: the visible steps (posterisation) an 8-bit JPEG or a heavy edit leaves in a smooth sky, wall or
// vignette. Four rings of radius uR/4 .. uR, four point pairs each, mirrored about the pixel at a random angle and
// distance: on a smooth ramp a pair's midpoint is the ramp's true value at the pixel, whatever its slope, so a ring
// whose midpoints all stay within uTh (8-bit levels, gamma-encoded) of the pixel is a smooth place and the pixel takes
// their mean; the largest ring that passes wins. An edge, a wire, texture or noise puts some midpoint far from the
// pixel and the ring is refused, and a pixel only ever takes values from around itself, so nothing thin is smeared.
// Near the frame's edges a pair that would reach off the picture is shortened to fit (a clamped tap is not on the ramp
// and would refuse the ring), so the gradient is smoothed nearer the edges; a pair shorter than a pixel is skipped, and
// a ring needs two pairs. Within a band's width of an edge that a gradient runs into, the pairs are too short to span the
// steps, so some of them stay there.
// The random taps leave a fraction of a level of fine noise, which dithers the result; an 8-bit pipeline adds a level.
const FS_DEBAND = `
uniform sampler2D uT; uniform vec2 uPx; uniform float uR,uTh,uAmt;
vec3 enc(vec3 c){return pow(max(c,0.),vec3(1./2.2));}
vec3 dec(vec3 c){return pow(max(c,0.),vec3(2.2));}
void main(){
  vec4 c0=rd(uT,vUv); vec3 c=enc(c0.rgb), r=c;
  vec2 fc=gl_FragCoord.xy; float a0=hash12(fc)*3.14159;
  for(int k=1;k<=4;k++){
    float rad=uR*float(k)*.25; vec3 acc=vec3(0.); float ok=1., n=0.;
    for(int i=0;i<4;i++){
      float an=a0+float(i)*.785398+float(k)*1.1, rr=rad*(.4+.6*hash12(fc+float(k*4+i)*17.31));
      vec2 d=vec2(cos(an),sin(an))*rr*uPx, lim=min(vUv,1.-vUv), ad=max(abs(d),vec2(1e-9));
      d*=min(1.,min(lim.x/ad.x,lim.y/ad.y));
      if(length(d/uPx)<1.) continue;
      vec3 m=(enc(rd(uT,vUv+d).rgb)+enc(rd(uT,vUv-d).rgb))*.5, e=abs(m-c);
      ok=min(ok,1.-smoothstep(.55*uTh,uTh,max(e.r,max(e.g,e.b))));
      acc+=m; n+=1.;
    }
    if(n>=2.) r=mix(r,acc/n,ok*uAmt);
  }
  vec3 s=ST(dec(r));
#ifdef ENC8
  s+=(hash12(fc+7.7)-.5)/255.;
#endif
  o=vec4(s,c0.a);
}`;
// wide colour noise: the blotches a camera leaves after its own noise reduction and JPEG compression are tens of pixels
// across, far wider than FS_NR reaches. Chroma (OKLab a,b) is taken from two levels of the blur pyramid, 5x5 taps each,
// weighted by how close each tap is in lightness and in colour, so real colour edges keep theirs; lightness is untouched.
const FS_CNR = `
uniform sampler2D uT,uA,uB,uF,uG; uniform vec2 uPxA,uPxB,uPxF2,uPxG; uniform float uAmt,uMot;
vec3 oklab(vec3 c){
  float l=0.4122214708*c.r+0.5363325363*c.g+0.0514459929*c.b;
  float m=0.2119034982*c.r+0.6806995451*c.g+0.1073969566*c.b;
  float s=0.0883024619*c.r+0.2817188376*c.g+0.6299787005*c.b;
  l=pow(max(l,0.),1./3.);m=pow(max(m,0.),1./3.);s=pow(max(s,0.),1./3.);
  return vec3(0.2104542553*l+0.7936177850*m-0.0040720468*s,1.9779984951*l-2.4285922050*m+0.4505937099*s,0.0259040371*l+0.7827717662*m-0.8086757660*s);
}
vec3 unoklab(vec3 c){
  float l=c.x+0.3963377774*c.y+0.2158037573*c.z;
  float m=c.x-0.1055613458*c.y-0.0638541728*c.z;
  float s=c.x-0.0894841775*c.y-1.2914855480*c.z;
  l=l*l*l;m=m*m*m;s=s*s*s;
  return vec3(4.0767416621*l-3.3077115913*m+0.2309699292*s,-1.2684380046*l+2.6097574011*m-0.3413193965*s,-0.0041960863*l-0.7034186147*m+1.7076147010*s);
}
void lv(sampler2D t,vec2 px,vec3 l0,float sL,float sC,inout vec2 acc,inout float ws){
  for(int j=-2;j<=2;j++)for(int i=-2;i<=2;i++){ vec2 d=vec2(float(i),float(j)); vec3 lt=oklab(max(rd(t,vUv+d*px).rgb,0.));
    float dL=(lt.x-l0.x)/sL; vec2 dc=lt.yz-l0.yz; float w=exp(-dot(d,d)/4.5-dL*dL-dot(dc,dc)/(sC*sC)); acc+=lt.yz*w; ws+=w; }
}
void main(){
  vec4 c0=rd(uT,vUv); vec3 l0=oklab(max(c0.rgb,0.));
  float sL=.02+.03*uAmt, sC=.01+.05*uAmt;
  vec2 ab=l0.yz;
  if(uAmt>0.){ vec2 acc=l0.yz; float ws=1.; lv(uA,uPxA,l0,sL,sC,acc,ws); lv(uB,uPxB,l0,sL,sC,acc,ws); ab=mix(l0.yz,acc/ws,uAmt); }
  // brightness mottling: the band of lightness between about 0.2% and 2% of the long edge, removed only where it is
  // faint (soft blotches); stronger structure in that band (wood grain, shading, edges) is kept, and so is fine detail
  float Lx=l0.x;
  if(uMot>0.){ float la=oklab(max(tent(uF,vUv,uPxF2),0.)).x, lb=oklab(max(tent(uG,vUv,uPxG),0.)).x, band=la-lb, t=.004+.012*uMot;
    Lx-=band*(1.-smoothstep(t,2.*t,abs(band)))*min(1.,uMot*1.2); }
  o=vec4(ST(max(unoklab(vec3(Lx,ab)),0.)),c0.a);
}`;
// JPEG block clean-up, on the source itself (the 8x8 grid lives in source pixels): one direction per pass. Across each
// block edge the step is spread into a ramp over the two blocks, but only where both blocks are flat and the step is
// small: a real edge (a big step, or detail on either side) is left alone. Works in sRGB, where JPEG made its blocks.
// uB is the block size in source pixels (8, or less when the photo was scaled down to the working size).
const FS_DEBLOCK = `
uniform sampler2D uSrc; uniform vec2 uDir; uniform float uB; uniform float uAmt; uniform vec2 uSize;
vec3 S(float t,vec2 base){ return toSRGB(texture(uSrc,(base+uDir*t)/uSize).rgb); }
void main(){
  vec2 px=vUv*uSize; float x=dot(px,uDir); vec2 other=px-uDir*x;
  float bx=floor(x/uB+.5)*uB, d=x-bx;
  vec3 c=toSRGB(texture(uSrc,vUv).rgb);
  vec3 p0=S(bx-.5,other),p1=S(bx-1.5,other),p2=S(bx-2.5,other),q0=S(bx+.5,other),q1=S(bx+1.5,other),q2=S(bx+2.5,other);
  float dy=abs(luma(q0)-luma(p0)), ap=abs(luma(p1)-luma(p0))+abs(luma(p2)-luma(p1)), aq=abs(luma(q1)-luma(q0))+abs(luma(q2)-luma(q1));
  float T=(3.+14.*uAmt)/255., A=(2.+8.*uAmt)/255.;
  float w=(1.-smoothstep(.6*T,T,dy))*(1.-smoothstep(.6*A,A,max(ap,aq)))*smoothstep(0.,.3,uAmt);
  c+=-sign(d)*max(.5-abs(d)/uB,0.)*w*(q0-p0);
  o=vec4(toLin(c),1.);
}`;
// Source clean-up, second half (in sRGB, on the source): ringing and sharpening halos.
//  - ringing (JPEG mosquito noise): next to a strong edge but not on it, an edge-preserving 5x5 average; the tight
//    lightness weight never mixes across the edge itself
//  - halos (in-camera sharpening): a pixel brighter (or darker) than every sample on two rings around it, beside a
//    strong edge, is an overshoot: it is pulled back to the ring's range. Lone highlights away from edges are left alone
// uK scales the rings with the photo's working size against its original.
const FS_SRCFIX = `
uniform sampler2D uSrc; uniform vec2 uSize; uniform float uRing,uHalo,uK;
vec3 T(vec2 d){ return toSRGB(texture(uSrc,vUv+d/uSize).rgb); }
float Y(vec2 d){ return luma(T(d)); }
float G(vec2 q){ return max(abs(Y(q+vec2(-1.,0.))-Y(q+vec2(1.,0.))),abs(Y(q+vec2(0.,-1.))-Y(q+vec2(0.,1.)))); }
void main(){
  vec3 c=T(vec2(0.)); float y=luma(c); vec3 res=c;
  if(uRing>0.){
    float g=G(vec2(0.)), E=g;
    for(int j=-2;j<=2;j++)for(int i=-2;i<=2;i++) E=max(E,G(vec2(float(i),float(j))));
    float near=smoothstep(.06,.18,E)*(1.-smoothstep(.25,.6,g/max(E,1e-4)));
    if(near>.001){ float sr=(3.+9.*uRing)/255.; vec3 acc=vec3(0.); float ws=0.;
      for(int j=-2;j<=2;j++)for(int i=-2;i<=2;i++){ vec2 q=vec2(float(i),float(j)); vec3 t=T(q); float dl=(luma(t)-y)/sr; float w=exp(-dot(q,q)/4.5-dl*dl); acc+=t*w; ws+=w; }
      res=mix(res,acc/ws,near*min(1.,uRing*1.5)); }
  }
  if(uHalo>0.){
    float yo=luma(res), M=-1., m=2.;
    for(int i=0;i<8;i++){ float an=float(i)*.7853982; vec2 dd=vec2(cos(an),sin(an))*uK; float a=Y(dd*3.), b=Y(dd*5.); M=max(M,max(a,b)); m=min(m,min(a,b)); }
    float con=M-m, ov=max(yo-M,0.)-max(m-yo,0.);
    float gate=smoothstep(.08,.2,con)*(1.-smoothstep(.35,.6,abs(ov)/max(con,1e-4)));
    res-=ov*gate*uHalo;
  }
  o=vec4(toLin(res),1.);
}`;
// Colour moiré: rainbow bands and waves of colour where a fine pattern (fabric, a screen, a fence) beats against the
// sensor. Moiré changes colour without a matching change in lightness, so chroma (OKLab a,b) is fitted as a linear
// function of lightness over a window (a guided filter with lightness as the guide): colour edges that follow
// lightness edges are kept, and colour that swings on its own is replaced by the fit. The fit is used only where the
// chroma it cannot explain is strong (the gate), on a fine window (about 8 photo pixels) and, at higher amounts, a
// wide one (about 30) for broad bands. Lightness is untouched. uLocal: the copy a mask paints in, at full strength.
const FS_MOIRE = `
uniform sampler2D uT,uA,uB; uniform vec2 uPxA,uPxB; uniform float uAmt,uLocal;
vec3 oklab(vec3 c){
  float l=0.4122214708*c.r+0.5363325363*c.g+0.0514459929*c.b;
  float m=0.2119034982*c.r+0.6806995451*c.g+0.1073969566*c.b;
  float s=0.0883024619*c.r+0.2817188376*c.g+0.6299787005*c.b;
  l=pow(max(l,0.),1./3.);m=pow(max(m,0.),1./3.);s=pow(max(s,0.),1./3.);
  return vec3(0.2104542553*l+0.7936177850*m-0.0040720468*s,1.9779984951*l-2.4285922050*m+0.4505937099*s,0.0259040371*l+0.7827717662*m-0.8086757660*s);
}
vec3 unoklab(vec3 c){
  float l=c.x+0.3963377774*c.y+0.2158037573*c.z;
  float m=c.x-0.1055613458*c.y-0.0638541728*c.z;
  float s=c.x-0.0894841775*c.y-1.2914855480*c.z;
  l=l*l*l;m=m*m*m;s=s*s*s;
  return vec3(4.0767416621*l-3.3077115913*m+0.2309699292*s,-1.2684380046*l+2.6097574011*m-0.3413193965*s,-0.0041960863*l-0.7034186147*m+1.7076147010*s);
}
// fit ab = alpha*L + beta over 7x7 taps of one pyramid level; returns the fitted ab at lightness L0, and in rv how
// much moiré-like colour the fit leaves unexplained: the residual chroma covariance, its minor axis counted in full and
// its major axis in part, since moiré swings through hues (round) while real colour texture mostly varies along one
// line of hues (long and thin)
vec2 fit(sampler2D t,vec2 px,float L0,out float rv){
  float sw=0.,mL=0.,mLL=0.,mAB=0.; vec2 mC=vec2(0.),mLC=vec2(0.),mCC=vec2(0.);
  for(int j=-3;j<=3;j++)for(int i=-3;i<=3;i++){ vec2 d=vec2(float(i),float(j)); float w=exp(-dot(d,d)/8.);
    vec3 l=oklab(max(rd(t,vUv+d*px).rgb,0.)); sw+=w; mL+=w*l.x; mLL+=w*l.x*l.x; mC+=w*l.yz; mLC+=w*l.x*l.yz; mCC+=w*l.yz*l.yz; mAB+=w*l.y*l.z; }
  mL/=sw; mLL/=sw; mC/=sw; mLC/=sw; mCC/=sw; mAB/=sw;
  float vL=max(mLL-mL*mL,0.); vec2 cv=mLC-mL*mC, vC=max(mCC-mC*mC,0.);
  vec2 al=clamp(cv/(vL+.0004),-3.,3.);
  float x=max(vC.x-2.*al.x*cv.x+al.x*al.x*vL,0.), y=max(vC.y-2.*al.y*cv.y+al.y*al.y*vL,0.);
  float z=(mAB-mC.x*mC.y)-al.y*cv.x-al.x*cv.y+al.x*al.y*vL;
  float hm=.5*(x+y), dv=sqrt(.25*(x-y)*(x-y)+z*z);
  rv=max(hm-dv,0.)+.35*(hm+dv);
  return al*(L0-mL)+mC;
}
void main(){
  vec4 c0=rd(uT,vUv); vec3 l0=oklab(max(c0.rgb,0.));
  float a=uLocal>.5?1.:uAmt, t=.006*pow(.02,a);                // the unexplained chroma variance that counts as moiré
  float rF,rW; vec2 fF=fit(uA,uPxA,l0.x,rF);
  float gF=smoothstep(.4*t,t,rF), ww=uLocal>.5?1.:smoothstep(.25,.75,a);
  vec2 ab=mix(l0.yz,fF,gF);
  if(ww>0.){ vec2 fW=fit(uB,uPxB,l0.x,rW); ab=mix(ab,fW,smoothstep(.4*t,t,max(rF,rW))*ww); }   // fine moiré averages out at the wide level, so either level's evidence counts
  if(distance(ab,l0.yz)<1e-4){ o=vec4(ST(c0.rgb),c0.a); return; }
  o=vec4(ST(max(unoklab(vec3(l0.x,ab)),0.)),c0.a);
}`;
// Stripes and banding (fixed-pattern noise): every row (or column) of the sensor read out with its own small offset,
// which shows as fine lines once dark, noisy shots are brightened. Worked on the source, in sRGB-like gamma, in two
// passes per direction:
//  - estimate (FS_STRIPE_EST): one fragment per line and per tile of TILE pixels along it. The offset is a robust mean
//    of each pixel minus an edge-aware average of the lines beside it (1 to 20 lines away, times uSpan; lines across
//    an edge from the pixel are left out of the average), and pixels on edges and texture (a big residual, or a big
//    step across the line) carry almost no weight. The mean is shrunk by its own uncertainty, so
//    on a clean photo, where the true offset is nil, the estimate stays at nil instead of following the noise
//  - apply (FS_STRIPE_APPLY): each pixel loses its line's offset, interpolated between tile centres along the line
// Run three times, with spans of 1, 1 and 4 lines, so bands several lines wide are caught too. Between estimate and
// apply, each line's offset loses the average of the lines around it (about 3 spans either side): image content
// that leans the estimate (a curved gradient, a region brighter than the next) moves smoothly from line to line and
// goes, a real stripe pattern stays.
const GLSL_ENCU = `
vec3 encU(vec3 c){c=max(c,0.);return mix(c*12.92,1.055*pow(c,vec3(1./2.4))-0.055,step(0.0031308,c));}
vec3 decU(vec3 c){return mix(c/12.92,pow((max(c,0.)+0.055)/1.055,vec3(2.4)),step(0.04045,c));}
`;
const STRIPE_TILE = 512;
const FS_STRIPE_EST = GLSL_ENCU + `
uniform sampler2D uSrc; uniform vec2 uSize; uniform int uAxis; uniform float uT,uSpan;
vec3 S(vec2 p){ return encU(texelFetch(uSrc,ivec2(clamp(p,vec2(0.),uSize-1.)),0).rgb); }
const float KS[9]=float[9](1.,2.,3.,4.,6.,8.,11.,15.,20.);
void main(){
  vec2 f=floor(gl_FragCoord.xy); bool row=uAxis==0;
  float ti=row?f.x:f.y, line=row?f.y:f.x, len=row?uSize.x:uSize.y;
  vec2 A=row?vec2(1.,0.):vec2(0.,1.), N=row?vec2(0.,1.):vec2(1.,0.);
  float a0=ti*${STRIPE_TILE}., a1=min(len,a0+${STRIPE_TILE}.); float it2=1./(uT*uT);
  vec3 sw=vec3(0.),sr=vec3(0.),srr=vec3(0.); vec3 gw[8],gr[8]; for(int s=0;s<8;s++){ gw[s]=vec3(0.); gr[s]=vec3(0.); }
  for(int i=0;i<${STRIPE_TILE};i++){ float a=a0+float(i); if(a>=a1) break; int sg=i/${STRIPE_TILE / 8};
    vec2 p=A*a+N*line; vec3 c=S(p), rs=vec3(0.), rw=vec3(0.);
    for(int k=0;k<9;k++){ float dk=KS[k]*uSpan, s0=exp(-KS[k]*KS[k]/288.); vec3 q=S(p-N*dk), e=(q-c)*.5, wq=s0*exp(-e*e*it2); rs+=wq*q; rw+=wq;
      q=S(p+N*dk); e=(q-c)*.5; wq=s0*exp(-e*e*it2); rs+=wq*q; rw+=wq; }
    vec3 ok=step(vec3(1e-5),rw), r=(c-rs/max(rw,vec3(1e-5)))*ok, g=abs(S(p-N)-S(p+N));   // ok: no line nearby on its side of an edge
    vec3 w=ok*exp(-r*r*it2-g*g*it2*.25); sw+=w; sr+=w*r; srr+=w*r*r; gw[sg]+=w; gr[sg]+=w*r; }
  vec3 m=sr/max(sw,1e-6), v=max(srr/max(sw,1e-6)-m*m,0.)/max(sw,1.);
  // the eight segments of the tile must agree: a real stripe runs along the whole line, image texture does not, and
  // texture runs along a line too far for the pixel-to-pixel spread above to see it
  vec3 q=vec3(0.),qw=vec3(0.),ns=vec3(0.);
  for(int s=0;s<8;s++){ vec3 on=step(vec3(2.),gw[s]), ms=gr[s]/max(gw[s],vec3(1e-6)); q+=on*gw[s]*(ms-m)*(ms-m); qw+=on*gw[s]; ns+=on; }
  v=max(v,mix(vec3(1e9),q/max(qw,vec3(1e-6))/max(ns-1.,vec3(1.)),step(vec3(1.5),ns)));
  vec3 k=max(1.-2.*v/max(m*m,1e-12),0.)*step(vec3(8.),sw);
  o=vec4(m*k,1.);
}`;
const FS_STRIPE_APPLY = GLSL_ENCU + `
uniform sampler2D uSrc,uOff; uniform int uAxis; uniform float uNT;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy); bool row=uAxis==0; vec4 c=texelFetch(uSrc,p,0);
  float a=row?float(p.x):float(p.y); int line=row?p.y:p.x;
  float t=(a+.5)/${STRIPE_TILE}.-.5, t0=floor(t), fr=t-t0; int i0=int(clamp(t0,0.,uNT-1.)), i1=int(clamp(t0+1.,0.,uNT-1.));
  vec3 o0=texelFetch(uOff,row?ivec2(i0,line):ivec2(line,i0),0).rgb, o1=texelFetch(uOff,row?ivec2(i1,line):ivec2(line,i1),0).rgb;
  o=vec4(decU(encU(c.rgb)-mix(o0,o1,fr)),c.a);
}`;
// HDR look: tone mapping of one photo with the fast local Laplacian filter (Paris, Hasinoff and Kautz 2011; the fast
// version of Aubry et al. 2014). It works on log luminance, normalised to 0..1 over [uLo, uLo+uRng] stops: LLF_K levels
// g_j spread over that range, each remapping the image around g_j (details under uSig scaled by 1+uLam, edges above it
// by uBeta), and every Laplacian coefficient of the result is interpolated between the two levels nearest the input's
// own Gaussian value there. To keep half floats precise, the remapped pyramids are stored as their difference from the
// input's pyramid (R = G[r_j(I)] - G[I], small wherever the remapping leaves the pixel alone) and the collapse builds
// the change D = Out - G[I], in 32-bit floats. Colour comes back as ratios to luminance, raised to uSat.
const LLF_K = 12;
const GLSL_LLF = `
uniform float uLo,uRng,uEps,uSig,uLam,uBeta;
const int K=${LLF_K};
float nrm(vec3 c){ return clamp((log2(max(dot(c,LW),0.)+uEps)-uLo)/uRng,0.,1.); }
// the remapping about g, smooth everywhere (Paris et al.'s piecewise curve, with its kinks at 0 and +-sigma, leaves a
// ripple at the spacing of the levels in smooth gradients once the fast filter interpolates between them): differences
// well under sigma (detail) get slope 1+uLam, differences well over it (edges, large-scale range) slope uBeta
float rmp(float i,float g){ float d=i-g, e=exp(-d*d/(2.*uSig*uSig)); return g+d*(uBeta+(1.-uBeta+uLam)*e); }
float lev(int j){ return float(j)/float(K-1); }
vec4 tf(sampler2D t,ivec2 i,ivec2 s){ return texelFetch(t,clamp(i,ivec2(0),s-1),0); }
// the value of the next coarser level at this pixel: bilinear, texel centres aligned (coarse = fine/2 - .25)
vec4 upc(sampler2D t,ivec2 s,vec2 p){ vec2 c=p*.5-.25, f=floor(c), r=c-f; ivec2 i=ivec2(f);
  return mix(mix(tf(t,i,s),tf(t,i+ivec2(1,0),s),r.x),mix(tf(t,i+ivec2(0,1),s),tf(t,i+ivec2(1,1),s),r.x),r.y); }
float wd(int k){ return k==-1||k==2?1.:3.; }   // the 4-tap binomial [1 3 3 1]/8 of the 2:1 reduction
`;
// level 1: the input's Gaussian (uMode 0, into .r) or four remapped levels from uJ0 (uMode 1), less the input's own
const FS_LLF_DOWN0 = GLSL_LLF + `
uniform sampler2D uSrc; uniform ivec2 uS; uniform int uMode,uJ0;
void main(){ ivec2 c=ivec2(gl_FragCoord.xy)*2; float g=0.; vec4 r=vec4(0.);
  for(int y=-1;y<=2;y++) for(int x=-1;x<=2;x++){ float w=wd(x)*wd(y)/64., n=nrm(tf(uSrc,c+ivec2(x,y),uS).rgb); g+=w*n;
    if(uMode==1) r+=w*vec4(rmp(n,lev(uJ0)),rmp(n,lev(uJ0+1)),rmp(n,lev(uJ0+2)),rmp(n,lev(uJ0+3))); }
  o=uMode==1?r-g:vec4(g,0.,0.,1.); }`;
// the next level down of any pyramid (the R pyramids reduce like the input's: G[I] is linear in I)
const FS_LLF_DOWN = GLSL_LLF + `
uniform sampler2D uT; uniform ivec2 uS;
void main(){ ivec2 c=ivec2(gl_FragCoord.xy)*2; vec4 s=vec4(0.);
  for(int y=-1;y<=2;y++) for(int x=-1;x<=2;x++) s+=wd(x)*wd(y)*tf(uT,c+ivec2(x,y),uS);
  o=s/64.; }`;
// the coarsest level: the residual, its spread around the mean compressed by uBres
const FS_LLF_TOP = GLSL_LLF + `
uniform sampler2D uG; uniform float uBres,uMean;
void main(){ o=vec4((uBres-1.)*(texelFetch(uG,ivec2(gl_FragCoord.xy),0).r-uMean),0.,0.,1.); }`;
// one level of the collapse: D = up(D coarser) + the interpolated Laplacian coefficient of the remapped levels
const FS_LLF_COLLAPSE = GLSL_LLF + `
uniform sampler2D uR0,uR1,uR2,uQ0,uQ1,uQ2,uG,uD; uniform ivec2 uS,uSc;
void main(){ ivec2 p=ivec2(gl_FragCoord.xy); vec2 pf=vec2(p); float t=texelFetch(uG,p,0).r*float(K-1);
  vec4 j=vec4(0.,1.,2.,3.), w0=max(1.-abs(t-j),0.), w1=max(1.-abs(t-j-4.),0.), w2=max(1.-abs(t-j-8.),0.);
  float c=dot(w0,texelFetch(uR0,p,0)-upc(uQ0,uSc,pf))+dot(w1,texelFetch(uR1,p,0)-upc(uQ1,uSc,pf))+dot(w2,texelFetch(uR2,p,0)-upc(uQ2,uSc,pf));
  o=vec4(upc(uD,uSc,pf).r+c,0.,0.,1.); }`;
// full size: the finest coefficients from the pixel itself, then the S-curves and colour
const FS_LLF_OUT = GLSL_LLF + `
uniform sampler2D uSrc,uQ0,uQ1,uQ2,uD; uniform ivec2 uSc; uniform float uA,uBr,uCt,uSat,uTop;
void main(){ ivec2 p=ivec2(gl_FragCoord.xy); vec2 pf=vec2(p); vec4 c=texelFetch(uSrc,p,0); float Y=max(dot(c.rgb,LW),0.), n=nrm(c.rgb);
  float q[K]; vec4 a=upc(uQ0,uSc,pf), b=upc(uQ1,uSc,pf), e=upc(uQ2,uSc,pf);
  q[0]=a.x;q[1]=a.y;q[2]=a.z;q[3]=a.w;q[4]=b.x;q[5]=b.y;q[6]=b.z;q[7]=b.w;q[8]=e.x;q[9]=e.y;q[10]=e.z;q[11]=e.w;
  float t=n*float(K-1); int j0=int(min(floor(t),float(K-2))); float f=t-float(j0);
  float k0=rmp(n,lev(j0))-n-q[j0], k1=rmp(n,lev(j0+1))-n-q[j0+1];
  float n2=n+upc(uD,uSc,pf).r+mix(k0,k1,f);
  // the S-curves, in stops about the photo's mean: brightness lifts the middle and fades out towards both ends,
  // contrast adds a tanh S (steeper through the middle, back to the plain slope in deep shadow and bright highlight)
  float x=uLo+n2*uRng-uA;
  x+=uBr*1.5*exp(-x*x/18.);
  x+=uCt*2.*tanh(x*.5);
  // a photo with no headroom (8-bit, 16-bit TIFF and HEIF: white is 1) would be clipped flat wherever the mapping and the
  // curves push it past white, so the last half stop below white rolls off smoothly towards it instead (slope 1 where
  // it starts, nothing below it changes)
  float y=uA+x, s0=uTop-.5; if(y>s0) y=s0+.5*tanh((y-s0)*2.);
  float Yo=max(exp2(y)-uEps,0.);
  // colour as ratios to luminance; the floor keeps near-black pixels, whose ratios are mostly noise (JPEG chroma
  // blotches), from coming out of the lifted shadows as saturated colour
  vec3 r=pow((max(c.rgb,0.)+.004)/(Y+.004),vec3(uSat)); r/=max(dot(r,LW),1e-6);
  o=vec4(Yo*r,c.a); }`;
// separable gaussian of luma, for sharpening at a true radius (sigma in output pixels)
const FS_GAUSS = `
uniform sampler2D uT; uniform vec2 uDir; uniform float uSig; uniform float uFirst;
void main(){
  float acc=0., ws=0.; int R=int(min(ceil(uSig*2.6),18.)); float k=-.5/(uSig*uSig);
  for(int i=-18;i<=18;i++){ if(i<-R||i>R) continue; float fi=float(i); float w=exp(fi*fi*k); vec4 v=rd(uT,vUv+uDir*fi); acc+=(uFirst>.5?luma(v.rgb):v.r)*w; ws+=w; }
  float y=acc/ws; o=vec4(ST(vec3(y)),1.);
}`;
const FS_DOWN = `
uniform sampler2D uT; uniform vec2 uPx;
void main(){
  vec3 s=rd(uT,vUv).rgb*4.;
  s+=rd(uT,vUv+uPx).rgb+rd(uT,vUv-uPx).rgb+rd(uT,vUv+vec2(uPx.x,-uPx.y)).rgb+rd(uT,vUv+vec2(-uPx.x,uPx.y)).rgb;
  o=vec4(ST(s/8.),1.);
}`;
const FS_BRIGHT = `
uniform sampler2D uT; uniform vec2 uPx;
void main(){
  vec3 s=rd(uT,vUv+uPx*.5).rgb+rd(uT,vUv-uPx*.5).rgb+rd(uT,vUv+vec2(uPx.x,-uPx.y)*.5).rgb+rd(uT,vUv+vec2(-uPx.x,uPx.y)*.5).rgb;
  s*=.25; float l=max(s.r,max(s.g,s.b));
  float k=smoothstep(0.55,1.0,l);
  o=vec4(ST(s*k*k),1.);
}`;
const FS_UP = `
uniform sampler2D uT; uniform sampler2D uAdd; uniform vec2 uPx; uniform float uMix;
void main(){ vec3 a=tent(uT,vUv,uPx); vec3 b=rd(uAdd,vUv).rgb; o=vec4(ST(mix(b,a,uMix)),1.); }`;

const FS_DEV = `
uniform sampler2D uBase,uBf,uBm,uBc,uLut,uSharpB,uTrans,uMoT; uniform sampler2DArray uMaskTex; uniform vec2 uSharpD; uniform float uHasT;
uniform vec2 uPxF,uPxM,uPxC;
uniform mat3 uH; uniform float uSrcAspect; uniform float uHi;
uniform vec4 uLight; uniform vec3 uWB; uniform vec4 uDetail; uniform float uSharpMask; uniform vec3 uAir;
uniform vec2 uSatVib; uniform vec3 uHsl[8];
uniform vec3 uGrS,uGrM,uGrH; uniform vec2 uGrBB;
uniform mat3 uLookM; uniform float uLookAmt; uniform vec4 uLookMono; uniform float uLookSat; uniform vec3 uLookTS,uLookTH,uLookTM;
uniform int uNM; uniform int uSel; uniform vec4 uMA[${MAXM}],uMB[${MAXM}],uMC[${MAXM}],uM1[${MAXM}],uM2[${MAXM}],uM3[${MAXM}],uM4[${MAXM}],uM5[${MAXM}];
const float W2=${(FILM_W * FILM_W).toFixed(1)}; const float PIV=${PIVOT};
vec3 film(vec3 s){return s*(1.+s/W2)/(1.+s);}
vec3 invFilm(vec3 d){vec3 b=1.-d;return .5*W2*(-b+sqrt(b*b+4.*d/W2));}
vec3 oklab(vec3 c){
  float l=0.4122214708*c.r+0.5363325363*c.g+0.0514459929*c.b;
  float m=0.2119034982*c.r+0.6806995451*c.g+0.1073969566*c.b;
  float s=0.0883024619*c.r+0.2817188376*c.g+0.6299787005*c.b;
  l=pow(max(l,0.),1./3.);m=pow(max(m,0.),1./3.);s=pow(max(s,0.),1./3.);
  return vec3(0.2104542553*l+0.7936177850*m-0.0040720468*s,1.9779984951*l-2.4285922050*m+0.4505937099*s,0.0259040371*l+0.7827717662*m-0.8086757660*s);
}
vec3 unoklab(vec3 c){
  float l=c.x+0.3963377774*c.y+0.2158037573*c.z;
  float m=c.x-0.1055613458*c.y-0.0638541728*c.z;
  float s=c.x-0.0894841775*c.y-1.2914855480*c.z;
  l=l*l*l;m=m*m*m;s=s*s*s;
  return vec3(4.0767416621*l-3.3077115913*m+0.2309699292*s,-1.2684380046*l+2.6097574011*m-0.3413193965*s,-0.0041960863*l-0.7034186147*m+1.7076147010*s);
}
vec3 wbGain(float t,float ti){vec3 g=vec3(exp2(.5*t),exp2(-.5*ti),exp2(-.7*t));return g/dot(g,LW);}
vec2 suv(vec2 uv){vec3 p=uH*vec3(uv,1.);return p.xy/p.z;}
float maskW(int i,vec2 s,vec3 lab,float lg){
  vec4 a=uMA[i],b=uMB[i],c=uMC[i]; int ty=int(a.x+.5); float w=0.; vec2 asp=vec2(uSrcAspect,1.); vec2 p=s*asp;
  if(ty==1){ w=texture(uMaskTex,vec3(s,a.y)).r; w*=step(0.,s.x)*step(s.x,1.)*step(0.,s.y)*step(s.y,1.); }
  else if(ty==2){ vec2 p0=b.xy*asp,p1=b.zw*asp; vec2 d=p1-p0; float t=dot(p-p0,d)/max(dot(d,d),1e-7); w=1.-smoothstep(0.,1.,t); }
  else if(ty==3){ vec2 q=p-b.xy*asp; float cs=cos(c.x),sn=sin(c.x); q=vec2(cs*q.x+sn*q.y,-sn*q.x+cs*q.y)/max(b.zw,vec2(1e-4)); w=1.-smoothstep(1.-clamp(c.y,0.01,1.),1.,length(q)); }
  else if(ty==4){ w=smoothstep(b.x-b.z-1e-4,b.x,lg)*(1.-smoothstep(b.y,b.y+b.z+1e-4,lg)); }
  else if(ty==5){ float d=length((lab-b.xyz)*vec3(.6,1.,1.)); w=1.-smoothstep(c.x*.55,c.x,d); }
  if(a.z>.5) w=1.-w;
  return w*a.w;
}
const float HC[8]=float[8](28.,58.,100.,142.,196.,256.,304.,340.);
void main(){
  vec4 base=rd(uBase,vUv); vec3 c=base.rgb;
  if(base.a<.5){o=vec4(0.);return;}
  vec3 bf=tent(uBf,vUv,uPxF),bm=tent(uBm,vUv,uPxM),bc=tent(uBc,vUv,uPxC);
  vec2 s=suv(vUv);
  // ---- local masks: every mask adds its own deltas to the per-pixel parameters
  vec4 l1=uLight; vec4 l2=vec4(0.); vec4 l3=vec4(0.); vec4 l4=vec4(0.); vec4 l5=vec4(0.); float selW=0.;
  if(uNM>0){
    vec3 labm=oklab(bf); float lg=pow(max(luma(bf),0.),1./2.2);
    // masks come in groups: a mask, then components that add to it (1), subtract from it (2) or intersect it (3);
    // the group's combined weight carries the first mask's adjustments
    float gw=0.; int head=-1; bool hasSel=false;
    for(int i=0;i<${MAXM};i++){ if(i>=uNM)break; float w=maskW(i,s,labm,lg); int op=int(uMC[i].w+.5);
      if(op==0||head<0){ if(head>=0){ l1+=gw*uM1[head]; l2+=gw*uM2[head]; l3+=gw*uM3[head]; l4+=gw*uM4[head]; l5+=gw*uM5[head]; if(hasSel)selW=gw; } head=i; gw=w; hasSel=false; }
      else if(op==1) gw=max(gw,w); else if(op==2) gw*=1.-w; else gw*=w;
      if(i==uSel)hasSel=true; }
    if(head>=0){ l1+=gw*uM1[head]; l2+=gw*uM2[head]; l3+=gw*uM3[head]; l4+=gw*uM4[head]; l5+=gw*uM5[head]; if(hasSel)selW=gw; }
  }
  if(l4.w>0.){ float ed=abs(log2(luma(c)+.0025)-log2(luma(bf)+.0025)); c=mix(c,bf,clamp(l4.w,0.,1.)*.8*(1.-smoothstep(.04,.22,ed))); }   // local noise reduction
  if(l5.x>0.) c=mix(c,rd(uMoT,vUv).rgb,clamp(l5.x,0.,1.));   // local moiré removal: the demoiréd copy, painted in
  float lb=clamp(l3.z,0.,1.);                         // lens blur painted in by a mask: fall back through the blur pyramid
  if(lb>0.){ vec3 bl=lb<.5?mix(bf,bm,lb*2.):mix(bm,bc,(lb-.5)*.7); c=mix(c,bl,smoothstep(0.,.12,lb)); }
  float clarity=uDetail.y+l2.w, dehaze=uDetail.z+l3.x, sharp=max(uDetail.w+l3.y,-1.), tex=uDetail.x+l3.w;
  // ---- detail, in log luminance, split into three bands
  const float E=0.0025;
  float Y=luma(c), lY=log2(Y+E), lf=log2(luma(bf)+E), lm=log2(luma(bm)+E), lc=log2(luma(bc)+E);
  float dF=lY-lf, dM=lf-lm, dC=lm-lc;
  float sm=1.;
  if(uSharpMask>0.){ float edge=abs(dM)*1.6+abs(dF); sm=smoothstep(uSharpMask*.35,uSharpMask*1.2,edge); }
  float gmid=sqrt(clamp(Y,0.,1.)); float midw=mix(.45,1.,4.*gmid*(1.-gmid));
  float dS=dF; if(uSharpD.y>.5){ float yb=rd(uSharpB,vUv).r; dS=lY-log2(yb+E); }
  // Detail: low values sharpen only real edges and hold halos down; high values bring out fine texture too
  float gate=mix(smoothstep(.03,.12,abs(dS)),1.,uSharpD.x);
  float add=sharp*dS*sm*gate/(1.+abs(dS)*mix(4.,.9,uSharpD.x)) + tex*(dM*.9+dF*.4)/(1.+abs(dM)*3.);
  add+=clarity*(dC*.95+dM*.55)*midw/(1.+dC*dC*5.);
  c*=exp2(add*(1.-lb));
  // ---- dehaze: dark-channel transmission estimate against the airlight
  if(dehaze!=0.){
    vec3 A=uAir;
    float t;
    if(uHasT>.5) t=texture(uTrans,s).r;                // edge-aware transmission, guided-filtered on the CPU
    else { float dkB=min(min(bc.r/A.r,bc.g/A.g),bc.b/A.b), dkP=min(min(c.r/A.r,c.g/A.g),c.b/A.b); t=1.-.92*clamp(min(dkB,mix(dkB,dkP,.6)),0.,1.); }
    if(dehaze>0.){ float te=mix(1.,max(t,.35),dehaze*.85); vec3 hz=A*(1.-te);
      float toe=smoothstep(0.,1.6,luma(c)/max(luma(hz),1e-4));   // dark ground under a hazy sky is not pushed to black
      c=max((c-hz*toe)/mix(1.,te,toe),0.); }
    else { c=mix(c,A*.92,-dehaze*.55*(1.-.5*t)); }
  }
  // ---- scene-referred: undo the display curve, grade in linear light
  vec3 wb=uWB*wbGain(l2.x,l2.y);
  vec3 sc=invFilm(clamp(c,0.,uHi))*wb*exp2(l1.x);
  float Lp=log2(luma(sc)+1e-3)-log2(PIV);
  float Lbc=log2(luma(invFilm(clamp(bc,0.,uHi))*wb)*exp2(l1.x)+1e-3)-log2(PIV);
  float Lbm=log2(luma(invFilm(clamp(bm,0.,uHi))*wb)*exp2(l1.x)+1e-3)-log2(PIV);
  // edge-aware base: a blur level only counts where it is close to the pixel itself, so a bright sky
  // never bleeds into the dark ridge beside it (no halo), and flat areas get the smooth local base
  float dm=Lbm-Lp, wmb=exp(-dm*dm/.35); float Lb=mix(Lp,Lbm,wmb*.85);
  float dc=Lbc-Lb, wcb=exp(-dc*dc/.35); Lb=mix(Lb,Lbc,wcb*.8);
  const float LWH=4.52;
  float wS=(1.-smoothstep(-5.,.6,Lb))*smoothstep(-12.,-7.5,Lb);
  float wH=smoothstep(-.4,3.6,Lb);
  float st=l1.w*2.4*wS + l1.z*wH*(.72+.28*clamp((LWH-Lb)/2.5,0.,1.)) + min(l1.z,0.)*.9*max(Lb-LWH,0.);
  sc*=exp2(st);
  sc=PIV*pow(max(sc,0.)/PIV,vec3(exp2(l1.y*.72)));
  vec3 s0=max(sc,0.);
  sc=mix(sc,max(uLookM*sc,0.),uLookAmt);
  // ---- filmic shoulder back to display, then the display-space curves
  vec3 g=toSRGB(clamp(film(sc),0.,1.));
  const float LN=${LUT_N}.;
  vec3 gi=g*(LN-1.)/LN+.5/LN;
  g=vec3(texture(uLut,vec2(gi.r,.25)).r,texture(uLut,vec2(gi.g,.25)).g,texture(uLut,vec2(gi.b,.25)).b);
  gi=clamp(g,0.,1.)*(LN-1.)/LN+.5/LN;
  vec3 gl=vec3(texture(uLut,vec2(gi.r,.75)).r,texture(uLut,vec2(gi.g,.75)).g,texture(uLut,vec2(gi.b,.75)).b);
  g=mix(g,gl,uLookAmt);
  if(l4.x!=0.||l4.y!=0.) g=clamp(g+.25*l4.x*g*g+.25*l4.y*(1.-g)*(1.-g),0.,1.);   // local whites and blacks
  vec3 d=toLin(clamp(g,0.,1.));
  if(uLookMono.w>0.){ float ym=dot(d,uLookMono.rgb); d=mix(d,vec3(ym),uLookMono.w*smoothstep(0.,.06,uLookAmt)); }   // a mono look is mono at any strength; the strength blends its tone only
  // ---- colour, in OKLab
  vec3 lab=oklab(d); float C=length(lab.yz), C0=C; float h=atan(lab.z,lab.y); float mn0=max(min(d.r,min(d.g,d.b)),0.);
  float hd=degrees(h); if(hd<0.)hd+=360.;
  float hs=0.,ss=0.,ls=0.;
  for(int i=0;i<8;i++){
    float dd=mod(hd-HC[i]+540.,360.)-180.;
    float span=dd>=0.? mod(HC[(i+1)%8]-HC[i]+360.,360.) : mod(HC[i]-HC[(i+7)%8]+360.,360.);
    float w=clamp(1.-abs(dd)/span,0.,1.); w=w*w*(3.-2.*w);
    hs+=w*uHsl[i].x; ss+=w*uHsl[i].y; ls+=w*uHsl[i].z;
  }
  float cg=smoothstep(0.012,0.07,C);
  h+=radians(hs*36.+l4.z*30.)*cg;
  float skin=1.-.55*exp(-pow((hd-55.)/26.,2.));
  float satm=max(0.,1.+uSatVib.x+l2.z)*(1.+uSatVib.y*(1.-smoothstep(0.,.24,C))*skin*(uSatVib.y<0.?1.:1.))*(1.+uLookSat*uLookAmt)*max(0.,1.+ss*cg);
  C*=max(satm,0.);
  float Ck=max(.14,C0); if(C>Ck){ float x=C-Ck; C=Ck+x/(1.+x/.10); }   // added saturation rolls off instead of clipping a channel; the photo's own colours are kept
  float cl=smoothstep(.015,.11,length(lab.yz));
  float lr=1.+ls*.26*cl, L=lab.x*lr;
  if(lr<1.) C*=mix(1.,lr,.9);                                  // darkening a band takes its chroma down with it, so the colour stays inside the gamut instead of clipping a channel
  vec2 ab=C*vec2(cos(h),sin(h));
  // three-way grade
  float bw=.18+.5*uGrBB.x, bal=uGrBB.y*.3;
  float zs=1.-smoothstep(.5-bw-bal*1.,.5+bw*.2-bal,L), zh=smoothstep(.5-bw*.2-bal,.5+bw-bal,L), zm=clamp(1.-zs-zh,0.,1.);
  ab+=uGrS.xy*zs+uGrM.xy*zm+uGrH.xy*zh;
  L+=(uGrS.z*zs+uGrM.z*zm+uGrH.z*zh)*.12*smoothstep(0.,.08,L);
  ab+=(uLookTS.xy*(1.-L)*(1.-L)+uLookTH.xy*L*L)*uLookAmt*smoothstep(0.,.1,L);
  ab+=uLookTM.xy*4.*L*(1.-L)*(1.-smoothstep(.84,.97,L))*(1.-.6*smoothstep(.07,.16,length(ab)))*uLookAmt*smoothstep(0.,.1,L);   // the family's own colour, in the midtones: near-whites and saturated colours keep theirs
  // skin keeps its own hue under every look: the look may change its tone and depth, not turn it orange or green
  if(uLookAmt>0.){ vec3 l0=oklab(toLin(toSRGB(clamp(film(s0),0.,1.)))); float C0=length(l0.yz), r0=C0/max(l0.x,1e-3); float h0=degrees(atan(l0.z,l0.y)); if(h0<0.)h0+=360.;
    // skin likelihood, measured on the pre-look display colour: hue about 52 deg (sigma 12), chroma 0.035-0.17; saturated fruit and sauces are left to the look
    float sw=exp(-pow((h0-52.)/12.,2.))*smoothstep(.025,.05,C0)*(1.-smoothstep(.15,.2,C0))*smoothstep(.2,.35,l0.x)*uLookAmt*.8;
    if(sw>.002){ float ca=length(ab); vec2 dir0=l0.yz/max(C0,1e-5); float hr=radians(hs*36.)*cg; dir0=vec2(dir0.x*cos(hr)-dir0.y*sin(hr),dir0.x*sin(hr)+dir0.y*cos(hr));
      float cT=min(ca,max(r0*L*1.15,r0*L+.004)); ab=mix(ab,dir0*cT,sw); } }
  d=unoklab(vec3(L,ab));
  // soft gamut fit: pull out-of-range colours toward their own grey
  float yg=clamp(luma(d),0.,1.); float mn=min(d.r,min(d.g,d.b)), mx=max(d.r,max(d.g,d.b));
  float k=1., lo=min(yg*.06,mn0); if(mn<lo&&yg>1e-4){ float mt=lo*exp((mn-lo)/max(lo,1e-5)); k=min(k,(yg-mt)/(yg-mn+1e-5)); } if(mx>1.)k=min(k,(1.-yg)/(mx-yg+1e-5));   // a soft knee: saturated colours approach the gamut edge without flattening a channel to zero
  d=yg+(d-yg)*clamp(k,0.,1.);
  o=vec4(ST(clamp(d,0.,1.)),selW);
}`;

const FS_FIN = `
uniform sampler2D uDev,uBloom,uHal,uG0,uG1,uG2,uG3,uG4; uniform vec2 uPxD,uPxH; uniform vec2 uPG[5];
uniform vec4 uVig; uniform float uAspect; uniform vec3 uGrain; uniform vec2 uFull; uniform float uScale;
uniform vec2 uGlow; uniform float uOutSharp; uniform float uSeed; uniform float uDither; uniform vec4 uTile;
uniform vec4 uDust; uniform vec4 uLeak; uniform vec2 uDiff; uniform vec4 uTilt; uniform vec2 uMotion; uniform float uFxSeed;
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash12(i),hash12(i+vec2(1,0)),f.x),mix(hash12(i+vec2(0,1)),hash12(i+vec2(1,1)),f.x),f.y);}
float gn(vec2 p){ // near-gaussian grain: three decorrelated value-noise taps
  return (vn(p)+vn(p*1.37+41.7)+vn(p*.83+113.1)-1.5)*1.6; }
float fb(vec2 p){return vn(p)*.55+vn(p*2.1+5.2)*.3+vn(p*4.3+9.7)*.15;}
vec3 gs(int i,vec2 uv){ if(i<=0)return tent(uG0,uv,uPG[0]); if(i==1)return tent(uG1,uv,uPG[1]); if(i==2)return tent(uG2,uv,uPG[2]); if(i==3)return tent(uG3,uv,uPG[3]); return tent(uG4,uv,uPG[4]); }
// a continuous blur: lv -1 is the sharp frame, 0..4 the pyramid levels
vec3 blurAt(float lv,vec2 uv,vec3 c){ lv=clamp(lv,-1.,4.); if(lv<=-1.)return c; float f=floor(lv); int i=int(f); vec3 a=i<0?c:gs(i,uv); vec3 b=gs(i+1,uv); return mix(a,b,lv-f); }
// light leaks and film burns, in display space; q is the frame in -1..1 with the aspect kept
vec3 leakCol(float t){ t=clamp(t,0.,1.); return mix(mix(vec3(.55,.02,0.),vec3(1.,.32,.04),smoothstep(0.,.45,t)),vec3(1.,.86,.55),smoothstep(.45,1.,t)); }
vec3 leak(vec2 uv){
  int ty=int(uLeak.y+.5); float an=uLeak.z; vec2 q=(uv-.5)*2.; q.x*=uAspect; float cs=cos(an),sn=sin(an); q=vec2(cs*q.x+sn*q.y,-sn*q.x+cs*q.y);
  float E=max(uAspect,1.)+.05; float s=uFxSeed*.137; float n=fb(q*1.6+s*7.)*2.-1., n2=fb(q*3.1-s*3.);
  vec3 L=vec3(0.);
  if(ty==0){ float d=(E-q.x)+n*.22; float g=exp(-max(d,0.)*2.2)*(.75+.5*n2); L=leakCol(g*1.1)*g*1.5; }
  else if(ty==1){ vec2 cn=vec2(E,1.05); float d=length(q-cn)+n*.25; float g=exp(-d*1.25); L=mix(vec3(.9,.05,.18),vec3(1.,.55,.25),smoothstep(.25,.75,g))*g*1.6+vec3(1.,.95,.85)*smoothstep(.62,.95,g)*1.2; }
  else if(ty==2){ float d=q.x*.7+q.y*.7+n*.12-.25; float g=exp(-d*d*6.)*(.6+.6*n2); vec3 rb=.5+.5*cos(6.2832*(d*1.3+vec3(0.,.33,.67))); L=rb*g*.9; }
  else if(ty==3){ vec2 c0=vec2(.55*E,-.55); float d=length(q-c0); float g=exp(-d*d*2.8)*1.1+.35*exp(-pow((d-.55)*7.,2.))+.2*exp(-pow((length(q+c0*.6)-.12)*14.,2.)); L=vec3(1.,.78,.5)*g; }
  else if(ty==4){ float d=(E-q.x)*.85+n*.3+n2*.12; float g=1.-smoothstep(-.05,.95,d); L=leakCol(g*1.4)*g*2.2+vec3(1.)*smoothstep(.78,1.,g); }
  else { float d1=(E-q.x)+n*.2, d2=(q.x+E)+n2*.3; float g1=exp(-max(d1,0.)*2.6), g2=exp(-max(d2,0.)*3.); L=vec3(1.,.25,.06)*g1*1.4+vec3(1.,.6,.15)*g2*1.1; }
  return L*uLeak.x;
}
void main(){
  vec2 gUv=uTile.xy+vUv*uTile.zw;   // this pixel in the whole frame (an export may be rendered in tiles)
  vec4 dv=rd(uDev,vUv); vec3 c=dv.rgb;
  if(uOutSharp>0.){
    vec3 n=rd(uDev,vUv+vec2(uPxD.x,0.)).rgb+rd(uDev,vUv-vec2(uPxD.x,0.)).rgb+rd(uDev,vUv+vec2(0.,uPxD.y)).rgb+rd(uDev,vUv-vec2(0.,uPxD.y)).rgb;
    vec3 dd=c-n*.25; c=max(c+dd*uOutSharp/(1.+abs(luma(dd))*12.),0.);
  }
  // ---- blur: tilt-shift band and motion
  if(uTilt.x>0.){ vec2 q=gUv-vec2(.5,uTilt.y); q.x*=uAspect; float a=uTilt.w; float d=abs(-sin(a)*q.x+cos(a)*q.y);
    float k=smoothstep(uTilt.z*.5,uTilt.z*.5+.32,d); c=blurAt(k*uTilt.x*4.2-1.,vUv,c); }
  if(uMotion.x>0.){ vec2 dir=vec2(cos(uMotion.y),sin(uMotion.y)*uAspect)*uMotion.x*.07/uTile.zw; vec3 acc=vec3(0.); float ws=0.;
    for(int i=0;i<15;i++){ float t=float(i)/14.-.5; float w=1.-abs(t)*1.2; acc+=tent(uG0,vUv+dir*t,uPG[0])*w; ws+=w; }
    c=mix(c,acc/ws,smoothstep(0.,.15,uMotion.x)); }
  // ---- diffusion filter and glow, from the same pyramid
  if(uDiff.x>0.||uDiff.y>0.){
    vec3 b2=gs(2,vUv), b3=gs(3,vUv), bw=(b2+b3+gs(4,vUv))/3.;
    if(uDiff.x>0.){ vec3 b=mix(b2,b3,.5); float hi=smoothstep(.25,1.,luma(b)); c=mix(c,max(c,b),uDiff.x*.55)+b*hi*uDiff.x*.38; c=mix(c,c*.92+.025,uDiff.x*.35); }
    if(uDiff.y>0.){ vec3 g=bw*bw*1.6; c=1.-(1.-c)*(1.-clamp(g*uDiff.y*.9,0.,1.)); c*=1.+uDiff.y*.04; }
  }
  if(uGlow.x>0.||uGlow.y>0.){
    vec3 bl=rd(uBloom,vUv).rgb; vec3 hl=tent(uHal,vUv,uPxH);
    // halation: red-orange scatter from the film base, tight; bloom: wide, neutral
    vec3 hal=hl*vec3(1.,.28,.07)*uGlow.x*1.9;
    vec3 blo=bl*uGlow.y*1.5;
    c=c+hal*(1.-c*.6)+blo*(1.-c*.5);
  }
  if(uVig.x!=0.){
    vec2 q=(gUv-.5)*2.; float r=uVig.z;
    if(uAspect>1.) q.x*=mix(1.,uAspect,max(r,0.)); else q.y*=mix(1.,1./uAspect,max(r,0.));
    float dist=mix(length(q),max(abs(q.x),abs(q.y))*1.2,max(-r,0.))/1.4142;
    float v=smoothstep(uVig.y-uVig.w,uVig.y+uVig.w,dist);
    c*= uVig.x<0.? exp2(uVig.x*2.6*v) : 1.+uVig.x*1.4*v;
  }
  vec3 g=toSRGB(c);
  if(uLeak.x>0.){ vec3 L=clamp(leak(gUv),0.,4.); int bm=int(uLeak.w+.5);
    if(bm==0) g=1.-(1.-g)*exp(-L*1.15);
    else if(bm==1) g=g+L*.8;
    else { vec3 s=clamp(L,0.,1.); g=mix(g-(1.-2.*s)*g*(1.-g), g+(2.*s-1.)*(sqrt(g)-g), step(.5,s)); g=mix(g,g+L*.25,.5); }
    g=clamp(g,0.,1.); }
  // ---- dust, hairs and scratches: sparse, fixed to the frame, sized against the full output
  if(uDust.x>0.||uDust.z>0.){
    vec2 P=gUv*uFull; float sh=min(uFull.x,uFull.y); float cell=sh/26.; vec2 ci=floor(P/cell); float sp=0., dk=0.;
    for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){ vec2 cc=ci+vec2(i,j); float h=hash12(cc+uFxSeed*1.37);
      if(h<uDust.x*.55){ vec2 o=(cc+vec2(hash12(cc+3.7+uFxSeed),hash12(cc+9.1+uFxSeed)))*cell; float rr=cell*(.025+.11*pow(hash12(cc+5.3),3.));
        vec2 d=P-o; float sq=length(d*vec2(1.,1.+hash12(cc+1.9)*.8))/rr+(vn(d/rr*2.3+cc)-.5)*.6; float a=1.-smoothstep(.6,1.,sq);
        if(hash12(cc+7.7)<.72) sp=max(sp,a); else dk=max(dk,a);
        if(h<uDust.x*.014){ float t=hash12(cc+2.2)*6.2832; vec2 dd=vec2(cos(t),sin(t)); float L=cell*(.18+.3*hash12(cc+4.4)); float bend=sin(dot(d,dd)/L*3.)*cell*.06; float line=1.-smoothstep(.35,1.1,abs(dot(d,vec2(-dd.y,dd.x))+bend)/max(.6,sh/2400.)); line*=step(abs(dot(d,dd)),L); sp=max(sp,line*.85); }
      } }
    if(uDust.z>0.){ for(int k=0;k<5;k++){ float hx=hash12(vec2(float(k)*7.3,uFxSeed+2.)); if(hx>uDust.z*1.1)continue; float x0=hash12(vec2(float(k),uFxSeed+11.))*uFull.x+sin(gUv.y*(3.+float(k))+float(k))*sh*.004;
      float on=smoothstep(.35,.6,vn(vec2(gUv.y*6.+float(k)*3.,float(k)))); float wv=max(.5,sh/2600.); float l=(1.-smoothstep(wv*.4,wv*1.3,abs(P.x-x0)))*on; sp=max(sp,l*.7); } }
    g=mix(g,vec3(.96,.95,.92),sp*.9); g=mix(g,g*.25,dk*.85);
  }
  if(uGrain.x>0.){
    float cell=max(uGrain.y,.9/uScale);
    vec2 gp=gUv*uFull/cell+uSeed;
    float amp=uGrain.x*(1.-.42*uGrain.x)*.17*clamp(uGrain.y*uScale*1.15,.3,1.);
    float fine=gn(gp), coarse=gn(gp*.37+7.3), clump=gn(gp*.13+3.1);
    float n=mix(fine,fine*.7+coarse*.6+clump*.16,uGrain.z);
    vec3 nc=vec3(gn(gp+19.3),n,gn(gp+71.9)); nc=mix(vec3(n),nc,.09);
    float yl=dot(g,LW); float resp=mix(.35,1.,pow(clamp(4.*yl*(1.-yl),0.,1.),.6))*(1.-.5*smoothstep(.75,1.,yl));
    g+=nc*amp*resp;
  }
  g+=(hash12(gl_FragCoord.xy+uSeed)-.5)*uDither/255.;
  o=vec4(clamp(g,0.,1.),dv.a);
}`;

const FS_VIEW = `
uniform sampler2D uAfter,uBefore,uAfter2,uLeft; uniform float uSplit; uniform float uClip; uniform float uOverlay; uniform float uDim; uniform float uProof;
uniform float uMixB; uniform vec4 uWipe; uniform float uAsp; uniform vec2 uDevIn; uniform float uShim; uniform vec3 uOvCol; uniform float uOvMode; uniform float uOvT;
void main(){
  vec2 uv=vUv; float dt=uDevIn.x;
  if(dt<1.){ float k=1.-dt; uv=.5+(uv-.5)*(1.-.012*k*k); }   // a slight settle of scale as the light comes up
  vec4 a=texture(uAfter,uv); vec3 c=a.rgb;
  if(uMixB>0.) c=mix(c,texture(uAfter2,uv).rgb,uMixB);
  bool isB=uv.x<uSplit;
  float wb=0., rim=0.; vec2 wn=vec2(0.);
  if(uWipe.z>0.){ vec2 d=(uv-uWipe.xy)*vec2(uAsp,1.); float r=length(d), an=atan(d.y,d.x);
    float e=uWipe.z*(1.+.055*sin(an*5.+uWipe.w*2.6)+.035*sin(an*9.-uWipe.w*3.9)+.02*sin(an*14.+uWipe.w*5.3));
    wb=1.-smoothstep(e-.003,e+.003,r); rim=exp(-pow((r-e)/.02,2.)); wn=r>0.?d/r:vec2(0.); }
  if(isB){ c=texture(uLeft,uv).rgb; }   // the left of the split: the Before frame, or a snapshot being compared
  else {
    if(wb>0.||rim>.01){ vec3 bc=texture(uBefore,uv-wn*rim*.012/vec2(uAsp,1.)).rgb; c=mix(c,bc,wb); c*=1.-rim*.07; }   // a faint darkening at the edge of the pool, not a bright line across a face
    if(uOverlay>0.){ if(uOvMode<.5) c=mix(c,uOvCol,a.a*.6*uOverlay);
      else if(uOvMode<1.5) c=mix(c,vec3(a.a),uOverlay);
      else { float ed=clamp(length(vec2(dFdx(a.a),dFdy(a.a)))*9.,0.,1.); float d=step(.5,fract((gl_FragCoord.x+gl_FragCoord.y)/12.+uOvT)); c=mix(c,c*.55,(1.-a.a)*.4*uOverlay); c=mix(c,vec3(d),ed*uOverlay); } }
    else if(uOverlay<0.){ float ed=clamp(length(vec2(dFdx(a.a),dFdy(a.a)))*5.,0.,1.); float k=-uOverlay; c=mix(c,vec3(1.),clamp(ed*1.4+a.a*.07,0.,1.)*k); c+=ed*k*.25; }
    if(uClip>0.){
      int cm=int(uClip+.5);
      if((cm==1||cm==3)&&max(c.r,max(c.g,c.b))>=.996) c=vec3(.95,.13,.1);
      else if(cm>=2&&min(c.r,min(c.g,c.b))<=.004&&luma(c)<=.03) c=vec3(.12,.32,.98);
    }
    if(uProof>0.){   // soft proof, matte paper: paper white, lifted black, and a hatch over colours a print cannot hold
      float mx=max(c.r,max(c.g,c.b)), mn=min(c.r,min(c.g,c.b)); bool oog=mx>.4&&(mx-mn)/mx>.84;
      c=mix(vec3(.085,.08,.078),vec3(.965,.955,.925),c);
      if(oog&&mod(gl_FragCoord.x+gl_FragCoord.y,6.)<3.) c=vec3(.5);
    }
  }
  if(uShim>-1.){ float s=uv.x*.8+uv.y*.45-uShim; float k=exp(-s*s/.024); c+=k*.2*(1.-c)*vec3(1.,.9,.74); }
  if(dt<1.){ float Y=dot(c,vec3(.2126,.7152,.0722)); float e=smoothstep(0.,1.,dt*1.5-(1.-Y)*.5);   // light comes up: highlights first, the shadows last
    c*=e*(1.+.18*(1.-e)*Y); }
  o=vec4(c*uDim,1.);
}`;

// camera RAW: scene-linear half floats from the RAW developer -> display-linear values with the base curve
// fitted to the developer's own camera look (one curve on each channel), WITHOUT clipping at
// display white: what the camera rendering would have blown out stays above 1 for Highlights and Whites to recover
const FS_RAWDEV = `
uniform sampler2D uRaw; uniform sampler2D uCurve; uniform vec2 uCR; uniform vec2 uRPx; uniform float uTaps; uniform int uOri;
vec2 ori(vec2 u){ float x=u.x,y=u.y;   // EXIF orientation: where the displayed pixel sits in the sensor's frame
  if(uOri==2) return vec2(1.-x,y); if(uOri==3) return vec2(1.-x,1.-y); if(uOri==4) return vec2(x,1.-y);
  if(uOri==5) return vec2(y,x); if(uOri==6) return vec2(y,1.-x); if(uOri==7) return vec2(1.-y,1.-x); if(uOri==8) return vec2(1.-y,x); return u; }
vec3 rawAt(vec2 uv){ if(uTaps<.5) return texture(uRaw,uv).rgb;
  return .25*(texture(uRaw,uv+uRPx*vec2(-.5,-.5)).rgb+texture(uRaw,uv+uRPx*vec2(.5,-.5)).rgb+texture(uRaw,uv+uRPx*vec2(-.5,.5)).rgb+texture(uRaw,uv+uRPx*vec2(.5,.5)).rgb); }
float bc(float v){ float t=clamp((log2(max(v,1e-7))-uCR.x)/(uCR.y-uCR.x),0.,1.); return exp2(texture(uCurve,vec2(t*255./256.+.5/256.,.5)).r); }
void main(){ vec3 c=max(rawAt(ori(vUv)),0.); o=vec4(ST(vec3(bc(c.r),bc(c.g),bc(c.b))),1.); }`;
// a float source with a CPU clean-up made on its 8-bit sRGB readback: the source plus what the clean-up changed
// (cleaned less as read, both decoded to linear light), so where it changed nothing the source keeps every bit of
// its precision and the colours outside sRGB that the readback clipped
const FS_SRCDELTA = `
uniform sampler2D uSrc; uniform sampler2D uA; uniform sampler2D uB;
void main(){ ivec2 p=ivec2(gl_FragCoord.xy); o=vec4(ST(LD(texelFetch(uSrc,p,0).rgb)+texelFetch(uB,p,0).rgb-texelFetch(uA,p,0).rgb),1.); }`;
const FS_COPY = `
uniform sampler2D uT; uniform float uEnc;
void main(){ vec4 c=texture(uT,vUv); if(uEnc>.5) c.rgb=toSRGB(c.rgb); else if(uEnc<-.5) c.rgb=toSRGB(LD(c.rgb)); o=vec4(c.rgb,1.); }`;

function Engine(canvas, force) {
  const E = { ok: false, mode: '2d', float: false, lost: false };
  if (force === '2d') return E;
  let gl = null;
  try { gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' }); } catch (e) {}
  if (!gl) return E;
  E.gl = gl;
  const progs = {};
  let vao, hdrDefs = '';
  const MAXTEX = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  E.maxTex = MAXTEX;

  function sh(type, src) {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { const m = gl.getShaderInfoLog(s); console.error('shader compile', m, src.split('\n').slice(0, 4).join('\n')); throw new Error('shader: ' + m); }
    return s;
  }
  function prog(fs, vs, raw) {
    const p = gl.createProgram();
    const src = raw ? fs : '#version 300 es\nprecision highp float;precision highp sampler2DArray;\n' + hdrDefs + 'in vec2 vUv; out vec4 o;\n' + GLSL_COMMON + fs;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs || VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, src));
    gl.bindAttribLocation(p, 0, 'aPos'); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(p));
    const P = { p, u: {} };
    P.loc = n => (n in P.u) ? P.u[n] : (P.u[n] = gl.getUniformLocation(p, n));
    return P;
  }
  E.prog = prog;
  let cur = null;
  function use(P) { if (cur !== P) { gl.useProgram(P.p); cur = P; } return P; }
  const U = {
    f: (n, v) => gl.uniform1f(cur.loc(n), v), i: (n, v) => gl.uniform1i(cur.loc(n), v),
    v2: (n, a, b) => gl.uniform2f(cur.loc(n), a, b), v3: (n, v) => gl.uniform3f(cur.loc(n), v[0], v[1], v[2]),
    v4: (n, v) => gl.uniform4f(cur.loc(n), v[0], v[1], v[2], v[3]),
    m3: (n, m) => gl.uniformMatrix3fv(cur.loc(n), false, m),
    a3: (n, a) => gl.uniform3fv(cur.loc(n), a), a4: (n, a) => gl.uniform4fv(cur.loc(n), a),
    t: (n, unit, tex, target) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(target || gl.TEXTURE_2D, tex); gl.uniform1i(cur.loc(n), unit); }
  };
  E.use = use; E.U = U;

  function tex2d(w, h, ifmt, fmt, type, filter, data) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, data || null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  function target(w, h, kind) {
    w = Math.max(1, w | 0); h = Math.max(1, h | 0);
    const fl = kind === 'f' && E.float;
    const ifmt = kind === 's' ? gl.SRGB8_ALPHA8 : fl ? gl.RGBA16F : gl.RGBA8;
    const tex = tex2d(w, h, ifmt, gl.RGBA, fl ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, gl.LINEAR);
    const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    return { tex, fbo, w, h, ok };
  }
  function freeTarget(t) { if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); } }
  E.target = target; E.freeTarget = freeTarget;
  function bind(t) { gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fbo : null); if (t) gl.viewport(0, 0, t.w, t.h); }
  function draw() { gl.drawArrays(gl.TRIANGLES, 0, 3); }
  E.bind = bind; E.draw = draw;

  function init() {
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    // float render-target support, tested by actually completing a framebuffer
    E.float = false;
    if (force !== '8bit') {
      gl.getExtension('EXT_color_buffer_float'); gl.getExtension('EXT_color_buffer_half_float');
      const probe = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, probe);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null);
      const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, probe, 0);
      E.float = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(f); gl.deleteTexture(probe);
      while (gl.getError()) {}
    }
    hdrDefs = E.float ? '' : '#define ENC8\n';
    E.mode = E.float ? 'gl16' : 'gl8';
    cur = null;
    progs.geom = prog(FS_GEOM); progs.nr = prog(FS_NR); progs.deband = prog(FS_DEBAND); progs.cnr = prog(FS_CNR); progs.deblock = prog(FS_DEBLOCK); progs.srcfix = prog(FS_SRCFIX); progs.down = prog(FS_DOWN); progs.bright = prog(FS_BRIGHT);
    progs.up = prog(FS_UP); progs.dev = prog(FS_DEV); progs.fin = prog(FS_FIN); progs.view = prog(FS_VIEW, VS_VIEW); progs.copy = prog(FS_COPY); progs.rawdev = prog(FS_RAWDEV); progs.gauss = prog(FS_GAUSS); progs.srcdelta = prog(FS_SRCDELTA);
    progs.moire = prog(FS_MOIRE); progs.stest = prog(FS_STRIPE_EST); progs.sapply = prog(FS_STRIPE_APPLY);
    progs.llf0 = prog(FS_LLF_DOWN0); progs.llfd = prog(FS_LLF_DOWN); progs.llft = prog(FS_LLF_TOP); progs.llfc = prog(FS_LLF_COLLAPSE); progs.llfo = prog(FS_LLF_OUT);
    E.transTex = tex2d(4, 4, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR); E.transFor = null;
    // LUT: row 0 user curves, row 1 look curves
    E.lut = tex2d(LUT_N, 2, E.float ? gl.RGBA16F : gl.RGBA8, gl.RGBA, E.float ? gl.FLOAT : gl.UNSIGNED_BYTE, gl.LINEAR);
    E.maskTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, E.maskTex);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, MASK_RES, MASK_RES, MAXM, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    E.small = target(320, 214, '8');
    E.ok = true;
  }
  try { init(); } catch (e) { console.warn('GL init failed, using canvas fallback', e); E.ok = false; E.mode = '2d'; return E; }
  E.reinit = init;

  // ---- sources ------------------------------------------------------------
  E.sourceFrom = function (bmp, w, h) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    srcParams(); return { tex: t, w, h };
  };
  // RAW: rgb = Uint16Array of half floats (3 per pixel, scene-linear), sw x sh; curve = Float32Array(256) of log2
  // display values over log2 of each channel value in [range[0], range[1]]; developed into a w x h float source
  E.sourceFromRaw = function (rgb, sw, sh, curve, range, w, h, orient) {
    if (!E.float) return null;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const rt = tex2d(sw, sh, gl.RGB16F, gl.RGB, gl.HALF_FLOAT, gl.LINEAR, rgb);
    const ct = tex2d(256, 1, gl.R16F, gl.RED, gl.FLOAT, gl.LINEAR, curve);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    const T = target(w, h, 'f'); use(progs.rawdev); bind(T);
    U.t('uRaw', 0, rt); U.t('uCurve', 1, ct); U.v2('uCR', range[0], range[1]); U.v2('uRPx', 1 / sw, 1 / sh); U.f('uTaps', Math.max(sw, sh) > Math.max(w, h) * 1.25 ? 1 : 0); U.i('uOri', orient || 1); draw();
    gl.deleteTexture(rt); gl.deleteTexture(ct);
    gl.bindTexture(gl.TEXTURE_2D, T.tex); srcParams(); gl.deleteFramebuffer(T.fbo);
    return { tex: T.tex, w, h, hdr: true };
  };
  function srcParams() {
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    aniso(ANISO);
  }
  // anisotropic filtering of the bound source texture (keeps oblique downscales sharp when straightening)
  const ANISO = 4;
  function aniso(n) { const af = gl.getExtension('EXT_texture_filter_anisotropic'); if (af) gl.texParameterf(gl.TEXTURE_2D, af.TEXTURE_MAX_ANISOTROPY_EXT, n); }
  // a cleaned copy of a source texture: JPEG blocks (across vertical, then horizontal block edges), then ringing and halos
  // o: { block, B (block size in px), ring, halo, k (ring scale) }, amounts 0..1
  E.cleanSrc = function (src, o) {
    const w = src.w, h = src.h, kind = E.float ? 'f' : 's', made = []; let tex = src.tex;
    const next = () => { const T = target(w, h, kind); made.push(T); bind(T); return T; };
    if (o.block > 0) {
      use(progs.deblock); next(); U.t('uSrc', 0, tex); U.v2('uDir', 1, 0); U.f('uB', o.B); U.f('uAmt', o.block); U.v2('uSize', w, h); draw(); tex = made[made.length - 1].tex;
      next(); U.t('uSrc', 0, tex); U.v2('uDir', 0, 1); U.f('uB', o.B); U.f('uAmt', o.block); U.v2('uSize', w, h); draw(); tex = made[made.length - 1].tex;
    }
    if (o.ring > 0 || o.halo > 0) { use(progs.srcfix); next(); U.t('uSrc', 0, tex); U.v2('uSize', w, h); U.f('uRing', o.ring); U.f('uHalo', o.halo); U.f('uK', o.k || 1); draw(); }
    if (!made.length) return src;
    const last = made.pop(); made.forEach(freeTarget);
    gl.bindTexture(gl.TEXTURE_2D, last.tex); srcParams(); gl.deleteFramebuffer(last.fbo);
    return { tex: last.tex, w, h };
  };
  E.freeTex = t => { if (t) gl.deleteTexture(t); };
  // a float source changed by what a CPU clean-up did to its readback: a, b are w x h sRGB RGBA bytes as read
  // (E.readSource) and as cleaned. Returns a new float source; src is kept (Before shows it)
  E.sourceDelta = function (src, a, b) {
    const w = src.w, h = src.h; gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const ta = tex2d(w, h, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST, a), tb = tex2d(w, h, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST, b);
    const T = target(w, h, 'f'); use(progs.srcdelta); bind(T); U.t('uSrc', 0, src.tex); U.t('uA', 1, ta); U.t('uB', 2, tb); draw();
    gl.deleteTexture(ta); gl.deleteTexture(tb);
    gl.bindTexture(gl.TEXTURE_2D, T.tex); srcParams(); gl.deleteFramebuffer(T.fbo);
    return { tex: T.tex, w, h, hdr: src.hdr, fmt: src.fmt };
  };
  // Render a procedural scene (a fragment shader that writes linear light) into an sRGB texture, in strips
  // so a slow GPU never blocks the page. Resolves {tex,w,h}.
  const demoProgs = {};
  E.renderScene = function (key, fs, w, h, sync, onProgress) {
    let P = demoProgs[key]; if (!P) P = demoProgs[key] = prog(fs);
    const T = target(w, h, E.float ? 'f' : 's');   // half-float keeps the highlights the shader wrote above display white
    const step = (y0, y1) => {
      use(P); bind(T); gl.enable(gl.SCISSOR_TEST); gl.scissor(0, y0, w, y1 - y0);
      U.v2('uRes', w, h); draw(); gl.disable(gl.SCISSOR_TEST);
    };
    const finish = () => { gl.bindTexture(gl.TEXTURE_2D, T.tex); srcParams(); gl.deleteFramebuffer(T.fbo); return { tex: T.tex, w, h }; };
    if (sync) { step(0, h); return finish(); }
    return new Promise(res => {
      let y = 0, rows = 24;
      const tick = () => {
        if (E.lost) return;
        const t0 = performance.now(); let n = 0;
        while (y < h && performance.now() - t0 < 14) {
          const y1 = Math.min(h, y + rows); const s0 = performance.now();
          step(y, y1); gl.finish(); const dt = performance.now() - s0; y = y1; n++;
          rows = Math.max(4, Math.min(h, Math.round(rows * (dt > 10 ? 0.5 : dt < 3 ? 2 : 1))));
        }
        onProgress && onProgress(y / h);
        if (y < h) requestAnimationFrame(tick); else res(finish());
      };
      requestAnimationFrame(tick);
    });
  };
  // small sRGB readback of a source texture (stats, masks, eyedropper, thumbnails)
  E.readSource = function (src, w, h) {
    const T = target(w, h, '8'); use(progs.copy); bind(T); U.t('uT', 0, src.tex); U.f('uEnc', 1);
    // exact texels: some drivers (Mesa, which Firefox uses on Linux) blur with anisotropic filtering even at 1:1
    aniso(1); draw(); aniso(ANISO);
    const px = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    freeTarget(T); return px;
  };

  // ---- pipeline targets ---------------------------------------------------
  E.pipe = function () { return { w: 0, h: 0, D: [], B: [], Uc: [] }; };
  E.freePipe = function (p) {
    if (!p.shared) [p.L0, p.L1, p.LDb, p.L2, p.LMo, p.LB, p.bfin, p.LY0, p.LY1].forEach(freeTarget); freeTarget(p.LMl); p.LY0 = p.LY1 = null;
    [p.dev, p.fin, p.S1, p.S2].forEach(freeTarget); p.S1 = p.S2 = null; if (!p.shared) p.D.forEach(freeTarget); p.B.forEach(freeTarget); p.Uc.forEach(freeTarget); (p.G || []).forEach(freeTarget);
    p.L0 = p.L1 = p.LDb = p.L2 = p.LMo = p.LMl = p.LB = p.bfin = p.before = p.dev = p.fin = null; p.D = []; p.B = []; p.Uc = []; p.G = []; p.w = p.h = 0; p.shared = false; p.devOk = p.Gok = false; p.base = null;
  };
  function ensure(p, w, h) {
    if (p.w === w && p.h === h && !p.shared) return false;
    E.freePipe(p); p.w = w; p.h = h;
    p.L0 = target(w, h, 'f'); p.dev = target(w, h, 'f'); p.fin = target(w, h, '8');
    let cw = w, ch = h;
    for (let i = 0; i < 7; i++) { cw = Math.ceil(cw / 2); ch = Math.ceil(ch / 2); p.D.push(target(cw, ch, 'f')); if (Math.min(cw, ch) <= 6) break; }
    return true;
  }
  // a pipe that borrows another pipe's geometry pass and pyramid (the second look while scrubbing)
  function ensureShared(p, sh) {
    if (!(p.shared && p.w === sh.w && p.h === sh.h)) { E.freePipe(p); p.w = sh.w; p.h = sh.h; p.dev = target(p.w, p.h, 'f'); p.fin = target(p.w, p.h, '8'); p.shared = true; }
    p.L0 = sh.L0; p.base = sh.base; p.D = sh.D;
  }
  function ensureBloom(p) {
    if (p.B.length) return;
    let cw = p.w, ch = p.h;
    for (let i = 0; i < 6; i++) { cw = Math.ceil(cw / 2); ch = Math.ceil(ch / 2); p.B.push(target(cw, ch, 'f')); p.Uc.push(target(cw, ch, 'f')); if (Math.min(cw, ch) <= 8) break; }
  }
  function ensureG(p) { // blur pyramid of the developed frame: diffusion, glow, tilt-shift and motion blur
    if (!p.G) p.G = [];
    if (!p.G.length) { let cw = p.w, ch = p.h; for (let i = 0; i < 5; i++) { cw = Math.max(1, Math.ceil(cw / 2)); ch = Math.max(1, Math.ceil(ch / 2)); p.G.push(target(cw, ch, 'f')); } }
    use(progs.down); let prev = p.dev;
    for (const d of p.G) { bind(d); U.t('uT', 0, prev.tex); U.v2('uPx', 1 / prev.w, 1 / prev.h); draw(); prev = d; }
    p.Gok = true;
  }
  E.setLut = function (data) { // Float32Array LUT_N*2*4
    gl.bindTexture(gl.TEXTURE_2D, E.lut);
    if (E.float) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LUT_N, 2, gl.RGBA, gl.FLOAT, data);
    else { const b = new Uint8Array(data.length); for (let i = 0; i < data.length; i++) b[i] = Math.max(0, Math.min(255, Math.round(data[i] * 255))); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LUT_N, 2, gl.RGBA, gl.UNSIGNED_BYTE, b); }
  };
  E.setMaskLayer = function (layer, data, x, y, w, h) {
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, E.maskTex);
    if (x == null) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, MASK_RES, MASK_RES, 1, gl.RED, gl.UNSIGNED_BYTE, data);
    else {
      const sub = new Uint8Array(w * h);
      for (let j = 0; j < h; j++) sub.set(data.subarray((y + j) * MASK_RES + x, (y + j) * MASK_RES + x + w), j * w);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, x, y, layer, w, h, 1, gl.RED, gl.UNSIGNED_BYTE, sub);
    }
  };

  // colour moiré pass into T, from p.base and its pyramid. The windows are in photo pixels (about 8 and 30), so they
  // keep their true size at any zoom: a level whose taps are 2^(k+1) render pixels apart covers 3 taps each way
  function moirePass(p, T, u, local) {
    const sc = Math.max(1e-3, u.scale || 1), lv = s => Math.max(0, Math.min(p.D.length - 1, Math.round(Math.log2(Math.max(1, s))) - 1));
    const kA = lv(8 * sc / 3), A = p.D[kA], B = p.D[Math.max(lv(30 * sc / 3), Math.min(p.D.length - 1, kA + 1))];
    use(progs.moire); bind(T); U.t('uT', 0, p.base.tex); U.t('uA', 1, A.tex); U.t('uB', 2, B.tex);
    U.v2('uPxA', 1 / A.w, 1 / A.h); U.v2('uPxB', 1 / B.w, 1 / B.h); U.f('uAmt', u.moire || 0); U.f('uLocal', local ? 1 : 0); draw();
  }
  // stripes and banding removed from a source texture; o: { T (residual scale, sRGB 0..1), rows, cols }.
  // Returns { tex, w, h, stats } or the source itself when there is nothing to do (no float targets: the signed
  // offsets need them). stats: per direction, the rms and largest offset in 8-bit levels and the share of lines moved
  // by more than half a level.
  E.destripe = function (src, o) {
    if (!E.float || !(o.rows || o.cols)) return src;
    const w = src.w, h = src.h, made = [], stats = {}; let tex = src.tex;
    const axes = [o.rows ? 0 : -1, o.cols ? 1 : -1].filter(a => a >= 0);
    const acc = { 0: null, 1: null };
    for (const span of [1, 1, 4]) for (const ax of axes) {
      const nt = Math.ceil((ax === 0 ? w : h) / STRIPE_TILE), ow = ax === 0 ? nt : w, oh = ax === 0 ? h : nt;
      const off = target(ow, oh, 'f');
      use(progs.stest); bind(off); U.t('uSrc', 0, tex); U.v2('uSize', w, h); U.i('uAxis', ax); U.f('uT', o.T); U.f('uSpan', span); draw();
      while (gl.getError()) {}
      const buf = new Float32Array(ow * oh * 4); gl.readPixels(0, 0, ow, oh, gl.RGBA, gl.FLOAT, buf);
      let offTex = off.tex, hp = null;
      if (!gl.getError()) {   // the high-pass across lines, then the offsets go back up for the apply pass
        const lines = ax === 0 ? h : w, at = (l, t) => (ax === 0 ? l * nt + t : t * w + l) * 4, R = 3;
        hp = new Float32Array(buf.length); const wk = []; for (let k = -2 * R; k <= 2 * R; k++) wk.push(Math.exp(-k * k / (2 * R * R)));
        for (let t = 0; t < nt; t++) for (let l = 0; l < lines; l++) for (let c = 0; c < 3; c++) {
          let s = 0, ws = 0; for (let k = -2 * R; k <= 2 * R; k++) { const q = l + k * span; if (q < 0 || q >= lines) continue; const v = buf[at(q, t) + c]; if (v !== v) continue; s += wk[k + 2 * R] * v; ws += wk[k + 2 * R]; }
          const v = buf[at(l, t) + c]; hp[at(l, t) + c] = v === v && ws ? v - s / ws : 0;
        }
        offTex = tex2d(ow, oh, gl.RGBA16F, gl.RGBA, gl.FLOAT, gl.NEAREST, hp);
        if (!acc[ax]) acc[ax] = new Float32Array(ow * oh * 3);
        for (let i = 0, n = ow * oh; i < n; i++) for (let c = 0; c < 3; c++) acc[ax][i * 3 + c] += hp[i * 4 + c];
      }
      const T = target(w, h, 'f'); made.push(T);
      use(progs.sapply); bind(T); U.t('uSrc', 0, tex); U.t('uOff', 1, offTex); U.i('uAxis', ax); U.f('uNT', nt); draw();
      if (offTex !== off.tex) gl.deleteTexture(offTex); freeTarget(off); tex = T.tex;
    }
    for (const ax of axes) if (acc[ax]) {   // the total offset of each line, averaged over its tiles and channels
      const a = acc[ax], nt = Math.ceil((ax === 0 ? w : h) / STRIPE_TILE), lines = ax === 0 ? h : w;
      let s2 = 0, mx = 0, moved = 0;
      for (let l = 0; l < lines; l++) {
        let v = 0; for (let t = 0; t < nt; t++) { const i = (ax === 0 ? l * nt + t : t * w + l) * 3; v += (a[i] + a[i + 1] + a[i + 2]) / 3; }
        v = v / nt * 255; s2 += v * v; mx = Math.max(mx, Math.abs(v)); if (Math.abs(v) > 0.5) moved++;
      }
      stats[ax === 0 ? 'rows' : 'columns'] = { rms_levels: +Math.sqrt(s2 / lines).toFixed(3), max_levels: +mx.toFixed(2), percent_moved: +(moved / lines * 100).toFixed(2) };
    }
    const last = made.pop(); made.forEach(freeTarget);
    gl.bindTexture(gl.TEXTURE_2D, last.tex); srcParams(); gl.deleteFramebuffer(last.fbo);
    return { tex: last.tex, w, h, hdr: src.hdr, fmt: src.fmt, stats };
  };

  // HDR look on a source texture (see GLSL_LLF); o: { a (strength 0..1), detail (-1..1), bright, contrast, color (-1..1) }.
  // Returns a new float source (src is kept: Before shows it) or src itself without float targets.
  function targetR(w, h, ifmt) {   // one channel, exact texels; RGBA16F where the format cannot be rendered to
    const tex = tex2d(w, h, ifmt, gl.RED, gl.FLOAT, gl.NEAREST), fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) return { tex, fbo, w, h };
    gl.deleteTexture(tex); gl.deleteFramebuffer(fbo); return target(w, h, 'f');
  }
  E.toneMap = function (src, o) {
    if (!E.float || E.lost) return src;
    const t0 = performance.now(), w = src.w, h = src.h, made = [], mk = T => { made.push(T); return T; };
    const eps = 1 / 1024, lo = Math.log2(eps), hi = Math.log2((src.hdr && !src.fmt ? 64 : 1) + eps), rng = hi - lo;
    const a = clamp(o.a, 0, 1), d = clamp(o.detail, -1, 1);
    // the remapping's slope, uBeta + (1 - uBeta + uLam) e^(-u/2) (1 - u) with u = (d/sigma)^2, dips to
    // uBeta - 0.446 (1 - uBeta + uLam) at u = 3: near or past 0 it flattens or reverses edges about 2 stops tall (a
    // halo), so the detail boost is capped where the edge compression is strong, keeping that dip at 0.2 uBeta or more
    // (the one-click look is under the cap)
    const beta = 1 - 0.7 * a, lam = Math.min(clamp(0.4 * a + 0.8 * d, -0.9, 1.5), 2.8 * beta - 1);
    const set = () => { U.f('uLo', lo); U.f('uRng', rng); U.f('uEps', eps); U.f('uSig', 1.3 / rng); U.f('uLam', lam); U.f('uBeta', beta); };
    // the pyramid goes down to about 8 to 16 px on the short side, so its coarsest level covers the same share of the
    // photo at any size (the working copy and the full-size export agree)
    const nl = Math.max(1, Math.floor(Math.log2(Math.min(w, h) / 8)));
    const sz = [[w, h]]; for (let l = 1; l <= nl; l++) { const [pw, ph] = sz[l - 1]; sz.push([Math.ceil(pw / 2), Math.ceil(ph / 2)]); }
    const G = [null], R = [null];   // per level 1..nl: the input's Gaussian, and the three textures of remapped levels
    try {
      for (let l = 1; l <= nl; l++) {
        const [lw, lh] = sz[l], [pw, ph] = sz[l - 1];
        G[l] = mk(targetR(lw, lh, gl.R16F)); R[l] = [0, 1, 2].map(() => mk(target(lw, lh, 'f')));
        if (l === 1) {
          use(progs.llf0); set(); U.t('uSrc', 0, src.tex); gl.uniform2i(cur.loc('uS'), w, h);
          bind(G[1]); U.i('uMode', 0); draw();
          for (let k = 0; k < 3; k++) { bind(R[1][k]); U.i('uMode', 1); U.i('uJ0', k * 4); draw(); }
        } else {
          use(progs.llfd); gl.uniform2i(cur.loc('uS'), pw, ph);
          bind(G[l]); U.t('uT', 0, G[l - 1].tex); draw();
          for (let k = 0; k < 3; k++) { bind(R[l][k]); U.t('uT', 0, R[l - 1][k].tex); draw(); }
        }
      }
      // the anchor the residual is compressed about and the S-curves turn on: from the coarsest level, halfway between its
      // mean and its brightest, so a photo that is mostly shadow has its shadows lifted, not only its highlights lowered
      const [cw, ch] = sz[nl]; let mean = 0.6;
      bind(G[nl]); while (gl.getError()) {}
      const buf = new Float32Array(cw * ch * 4); gl.readPixels(0, 0, cw, ch, gl.RGBA, gl.FLOAT, buf);
      if (!gl.getError()) { let s = 0, mn = 1, mx = 0; for (let i = 0; i < cw * ch; i++) { const v = buf[i * 4]; s += v; mn = Math.min(mn, v); mx = Math.max(mx, v); } mean = 0.5 * s / (cw * ch) + 0.5 * mx; }
      let D = mk(targetR(cw, ch, gl.R32F));
      use(progs.llft); bind(D); U.t('uG', 0, G[nl].tex); U.f('uBres', 1 - 0.5 * a); U.f('uMean', mean); draw();
      for (let l = nl - 1; l >= 1; l--) {
        const [lw, lh] = sz[l], Dn = mk(targetR(lw, lh, gl.R32F));
        use(progs.llfc); set(); bind(Dn); gl.uniform2i(cur.loc('uS'), lw, lh); gl.uniform2i(cur.loc('uSc'), sz[l + 1][0], sz[l + 1][1]);
        for (let k = 0; k < 3; k++) { U.t('uR' + k, k, R[l][k].tex); U.t('uQ' + k, 3 + k, R[l + 1][k].tex); }
        U.t('uG', 6, G[l].tex); U.t('uD', 7, D.tex); draw(); D = Dn;
      }
      const T = target(w, h, 'f');
      use(progs.llfo); set(); bind(T); gl.uniform2i(cur.loc('uSc'), sz[1][0], sz[1][1]);
      U.t('uSrc', 0, src.tex); for (let k = 0; k < 3; k++) U.t('uQ' + k, 1 + k, R[1][k].tex); U.t('uD', 4, D.tex);
      U.f('uA', lo + mean * rng); U.f('uBr', clamp(o.bright, -1, 1)); U.f('uCt', 0.6 * clamp(o.contrast, -1, 1)); U.f('uSat', clamp((1 - 0.15 * a) * (1 + 0.7 * clamp(o.color, -1, 1)), 0, 3));
      U.f('uTop', src.hdr && !src.fmt ? 1e3 : Math.log2(1 + eps));
      draw();
      gl.bindTexture(gl.TEXTURE_2D, T.tex); srcParams(); gl.deleteFramebuffer(T.fbo);
      return { tex: T.tex, w, h, hdr: src.hdr, fmt: src.fmt, stats: { levels: nl + 1, mean_stops: +(lo + mean * rng).toFixed(2), ms: Math.round(performance.now() - t0) } };
    } finally { made.forEach(freeTarget); }
  };

  // ---- the pipeline -------------------------------------------------------
  // u: uniform bundle from buildUniforms(); stage: 0 = everything, 1 = develop onward, 2 = finish only
  // share: render the develop and finish passes on top of another pipe's geometry pass (same size)
  E.render = function (p, src, u, w, h, stage, share) {
    if (E.lost) return;
    if (share) { if (!share.base) return; ensureShared(p, share); stage = Math.max(1, stage); if (!p.devOk) stage = 1; }
    else if (ensure(p, w, h)) stage = 0;
    w = p.w; h = p.h;
    const long = Math.max(w, h);
    if (stage <= 0) p.hdr = !!(src && src.hdr); if (share) p.hdr = !!share.hdr;
    if (stage <= 0) {
      use(progs.geom); bind(p.L0); U.t('uSrc', 0, src.tex); aniso(u.fullW * (u.tile ? u.tile[2] : 1) / w > 1.25 ? ANISO : 1);   // near 1:1, anisotropic filtering only blurs (Mesa)
      U.m3('uH', u.H); U.f('uCA', u.ca); U.v4('uTile', u.tile || [0, 0, 1, 1]); U.v4('uLens', u.lens || [0, 0, 0, 0]); U.f('uOutAsp', u.fullW / u.fullH); U.i('uNS', u.ns || 0); if (u.ns) { U.a4('uSP[0]', u.SP); U.a4('uSS[0]', u.SS); } U.f('uSA', u.srcAspect); draw();
      // Before: the same framing of the untouched photo, without the source clean-ups (salt and pepper, stripes, JPEG
      // artefacts, halos) and pixel corrections (heal, fringing, lens vignetting and defringe) the edit made
      const lz = u.lens || [0, 0, 0, 0], raw = u.rawSrc && u.rawSrc !== src ? u.rawSrc : null;
      if (!share && (raw || u.ca || u.ns || lz[1] || lz[2] || lz[3])) {
        if (!p.LB) p.LB = target(w, h, 'f');
        bind(p.LB); U.t('uSrc', 0, (raw || src).tex); U.f('uCA', 0); U.v4('uLens', [lz[0], 0, 0, 0]); U.i('uNS', 0); draw();
        p.before = p.LB;
      } else p.before = p.L0;
      // and encoded for display exactly as the finished frame is, so both sides are filtered (zoomed in or out) alike
      if (!share) { if (!p.bfin) p.bfin = target(w, h, '8'); use(progs.copy); bind(p.bfin); U.t('uT', 0, p.before.tex); U.f('uEnc', -1); aniso(1); draw(); p.bmip = false; use(progs.geom); }
      // image layers over the framed photo (js/layers.js): everything after this develops the composite; Before stays the photo
      const g0 = u.layers && u.layers.length && !share ? window.VignetteLayers.passes(E, p, u, p.L0, MAXM) : p.L0;
      const nrOn = u.nr[0] > 0 || u.nr[1] > 0;
      if (nrOn) {
        if (!p.L1) p.L1 = target(w, h, 'f');
        use(progs.nr); bind(p.L1); U.t('uT', 0, g0.tex); U.v2('uPx', 1 / w, 1 / h); U.v2('uNR', u.nr[0], u.nr[1]); draw();
        p.base = p.L1;
      } else p.base = g0;
      if (u.deband > 0) {   // gradient banding: the rings reach about 1% to 4% of the frame's long edge
        if (!p.LDb) p.LDb = target(w, h, 'f');
        const a = u.deband, R = Math.max(3, (u.longPx || long) * (0.01 + 0.03 * a));
        use(progs.deband); bind(p.LDb); U.t('uT', 0, p.base.tex); U.v2('uPx', 1 / w, 1 / h); U.f('uR', R); U.f('uTh', (1.4 + 2.6 * a) / 255); U.f('uAmt', Math.min(1, a * 4)); draw();
        p.base = p.LDb;
      }
      use(progs.down); let prev = p.base;
      for (const d of p.D) { bind(d); U.t('uT', 0, prev.tex); U.v2('uPx', 1 / prev.w, 1 / prev.h); draw(); prev = d; }
      if ((u.nr[1] > 0 || u.mot > 0) && p.D.length > 2) {   // wide colour noise and brightness mottling, from the pyramid just built; then the pyramid again, from the cleaned frame
        if (!p.L2) p.L2 = target(w, h, 'f');
        const LG = u.longPx || long, lv = s => Math.max(0, Math.min(p.D.length - 1, Math.round(Math.log2(Math.max(1, s))) - 1));
        const A = p.D[lv(LG * 0.004)], B = p.D[lv(LG * 0.012)], F = p.D[lv(LG * 0.002)], G = p.D[lv(LG * 0.02)];
        use(progs.cnr); bind(p.L2); U.t('uT', 0, p.base.tex); U.t('uA', 1, A.tex); U.t('uB', 2, B.tex); U.t('uF', 3, F.tex); U.t('uG', 4, G.tex);
        U.v2('uPxA', 1 / A.w, 1 / A.h); U.v2('uPxB', 1 / B.w, 1 / B.h); U.v2('uPxF2', 1 / F.w, 1 / F.h); U.v2('uPxG', 1 / G.w, 1 / G.h); U.f('uAmt', u.nr[1]); U.f('uMot', u.mot || 0); draw();
        p.base = p.L2; use(progs.down); prev = p.base;
        for (const d of p.D) { bind(d); U.t('uT', 0, prev.tex); U.v2('uPx', 1 / prev.w, 1 / prev.h); draw(); prev = d; }
      }
      if (u.moire > 0 && p.D.length > 2) {   // colour moiré, from the pyramid just built; then the pyramid again
        if (!p.LMo) p.LMo = target(w, h, 'f');
        moirePass(p, p.LMo, u, false);
        p.base = p.LMo; use(progs.down); prev = p.base;
        for (const d of p.D) { bind(d); U.t('uT', 0, prev.tex); U.v2('uPx', 1 / prev.w, 1 / prev.h); draw(); prev = d; }
      }
    }
    if (stage <= 1) {
      const lvl = s => Math.max(0, Math.min(p.D.length - 1, Math.round(Math.log2(Math.max(1, s))) - 1));
      const LG = u.longPx || long;   // level choice follows the whole frame, not the tile
      const f = p.D[lvl(Math.max(1.6, u.sharpRadius * 1.5 * u.scale))], m = p.D[lvl(LG * 0.007)], c = p.D[lvl(LG * 0.035)];
      const gs = u.sharpSig >= 0.3 && u.sharpOn;
      if (gs) { // a true gaussian at the sharpening radius
        if (!p.S1 || p.S1.w !== w || p.S1.h !== h) { freeTarget(p.S1); freeTarget(p.S2); p.S1 = target(w, h, 'f'); p.S2 = target(w, h, 'f'); }
        use(progs.gauss); bind(p.S1); U.t('uT', 0, p.base.tex); U.v2('uDir', 1 / w, 0); U.f('uSig', u.sharpSig); U.f('uFirst', 1); draw();
        bind(p.S2); U.t('uT', 0, p.S1.tex); U.v2('uDir', 0, 1 / h); U.f('uSig', u.sharpSig); U.f('uFirst', 0); draw();
      }
      if (u.moLocal && p.D.length > 2) { if (!p.LMl) p.LMl = target(w, h, 'f'); moirePass(p, p.LMl, u, true); }   // the copy masks paint in
      use(progs.dev); bind(p.dev);
      U.t('uBase', 0, p.base.tex); U.t('uMoT', 8, u.moLocal && p.LMl ? p.LMl.tex : p.base.tex); U.t('uBf', 1, f.tex); U.t('uBm', 2, m.tex); U.t('uBc', 3, c.tex); U.t('uLut', 4, E.lut);
      U.t('uMaskTex', 5, E.maskTex, gl.TEXTURE_2D_ARRAY);
      U.t('uSharpB', 6, gs ? p.S2.tex : p.base.tex); U.v2('uSharpD', u.sharpDetail == null ? 0.25 : u.sharpDetail, gs ? 1 : 0);
      U.t('uTrans', 7, E.transTex); U.f('uHasT', u.hasTrans ? 1 : 0);
      U.v2('uPxF', 1 / f.w, 1 / f.h); U.v2('uPxM', 1 / m.w, 1 / m.h); U.v2('uPxC', 1 / c.w, 1 / c.h);
      U.m3('uH', u.H); U.f('uSrcAspect', u.srcAspect); U.f('uHi', p.hdr ? 64 : 1);
      U.v4('uLight', u.light); U.v3('uWB', u.wb); U.v4('uDetail', u.detail); U.f('uSharpMask', u.sharpMask); U.v3('uAir', u.air);
      U.v2('uSatVib', u.sat, u.vib); U.a3('uHsl[0]', u.hsl);
      U.v3('uGrS', u.grS); U.v3('uGrM', u.grM); U.v3('uGrH', u.grH); U.v2('uGrBB', u.grBlend, u.grBal);
      U.m3('uLookM', u.lookM); U.f('uLookAmt', u.lookAmt); U.v4('uLookMono', u.lookMono); U.f('uLookSat', u.lookSat); U.v3('uLookTS', u.lookTS); U.v3('uLookTH', u.lookTH); U.v3('uLookTM', u.lookTM || [0, 0, 0]);
      U.i('uNM', u.nm); U.i('uSel', u.sel);
      U.a4('uMA[0]', u.MA); U.a4('uMB[0]', u.MB); U.a4('uMC[0]', u.MC); U.a4('uM1[0]', u.M1); U.a4('uM2[0]', u.M2); U.a4('uM3[0]', u.M3); U.a4('uM4[0]', u.M4); U.a4('uM5[0]', u.M5);
      draw(); p.devOk = true; p.Gok = false;
      p.glow = (u.halation > 0 || u.bloom > 0) && Math.min(w, h) >= 48;
      if (p.glow) {
        ensureBloom(p);
        use(progs.bright); bind(p.B[0]); U.t('uT', 0, p.dev.tex); U.v2('uPx', 1 / w, 1 / h); draw();
        use(progs.down);
        for (let i = 1; i < p.B.length; i++) { bind(p.B[i]); U.t('uT', 0, p.B[i - 1].tex); U.v2('uPx', 1 / p.B[i - 1].w, 1 / p.B[i - 1].h); draw(); }
        use(progs.up); let prev = p.B[p.B.length - 1];
        for (let i = p.B.length - 2; i >= 0; i--) { bind(p.Uc[i]); U.t('uT', 0, prev.tex); U.t('uAdd', 1, p.B[i].tex); U.v2('uPx', 1 / prev.w, 1 / prev.h); U.f('uMix', 0.62); draw(); prev = p.Uc[i]; }
      }
    }
    // nothing to develop (no edits beyond the framing): the finished frame is the Before frame, made by the same pass,
    // so the two sides are the same pixels instead of a round trip through the develop maths, a level apart here and there
    if (u.ident && !share && p.before === p.L0) { use(progs.copy); bind(p.fin); U.t('uT', 0, p.before.tex); U.f('uEnc', -1); aniso(1); draw(); p.mip = false; return; }
    const needG = (u.diffuse > 0 || u.glowFx > 0 || u.tilt[0] > 0 || u.motion[0] > 0) && Math.min(w, h) >= 32;
    if (needG && !p.Gok) ensureG(p);
    use(progs.fin); bind(p.fin);
    U.t('uDev', 0, p.dev.tex);
    const hi = p.glow ? Math.min(p.B.length - 1, Math.max(0, Math.round(Math.log2(Math.max(2, (u.longPx || long) * 0.006))) - 1)) : 0;
    U.t('uBloom', 1, p.glow ? p.Uc[Math.min(1, p.Uc.length - 2)].tex : p.dev.tex); U.t('uHal', 2, p.glow ? p.B[hi].tex : p.dev.tex);
    const G = needG ? p.G : null, pg = new Float32Array(10);
    for (let i = 0; i < 5; i++) { const t = G ? G[i] : p.dev; U.t('uG' + i, 6 + i, t.tex); pg[i * 2] = 1 / t.w; pg[i * 2 + 1] = 1 / t.h; }
    gl.uniform2fv(cur.loc('uPG[0]'), pg);
    U.v2('uPxD', 1 / w, 1 / h); if (p.glow) U.v2('uPxH', 1 / p.B[hi].w, 1 / p.B[hi].h);
    U.v4('uVig', u.vig); U.f('uAspect', u.tile ? u.fullW / u.fullH : w / h); U.v4('uTile', u.tile || [0, 0, 1, 1]); U.v3('uGrain', u.grain); U.v2('uFull', u.fullW, u.fullH); U.f('uScale', u.scale);
    U.v2('uGlow', p.glow ? u.halation : 0, p.glow ? u.bloom : 0); U.f('uOutSharp', u.outSharp || 0); U.f('uSeed', u.seed || 0); U.f('uDither', E.float ? 1 : 0.5);
    U.v4('uDust', u.dust); U.v4('uLeak', u.leak); U.v2('uDiff', G ? u.diffuse : 0, G ? u.glowFx : 0); U.v4('uTilt', G ? u.tilt : [0, 0, 0, 0]); U.v2('uMotion', G ? u.motion[0] : 0, u.motion[1]); U.f('uFxSeed', u.fxSeed);
    draw();
    p.mip = false;
  };
  E.setTrans = function (data, w, h, key) { gl.bindTexture(gl.TEXTURE_2D, E.transTex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, data); E.transFor = key; };
  // the Before frame, read back like readFinal (tests: an unedited photo must give the same pixels on both sides)
  E.readBefore = function (p) {
    if (!p.bfin) return null; bind(p.bfin); const px = new Uint8Array(p.w * p.h * 4); gl.readPixels(0, 0, p.w, p.h, gl.RGBA, gl.UNSIGNED_BYTE, px); return px;
  };
  E.readFinal = function (p) {
    bind(p.fin); const px = new Uint8Array(p.w * p.h * 4); gl.readPixels(0, 0, p.w, p.h, gl.RGBA, gl.UNSIGNED_BYTE, px); return px;
  };
  // downsampled copy of the finished frame for the scopes
  E.readSmall = function (p) {
    const T = E.small; use(progs.copy); bind(T);
    if (!p.mip && (p.w > T.w * 2)) { gl.bindTexture(gl.TEXTURE_2D, p.fin.tex); gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); p.mip = true; }
    gl.bindTexture(gl.TEXTURE_2D, p.fin.tex); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, p.mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    U.t('uT', 0, p.fin.tex); U.f('uEnc', 0); draw();
    if (!E.smallPx) E.smallPx = new Uint8Array(T.w * T.h * 4);
    gl.readPixels(0, 0, T.w, T.h, gl.RGBA, gl.UNSIGNED_BYTE, E.smallPx);
    return { px: E.smallPx, w: T.w, h: T.h };
  };
  // ---- screen ---------------------------------------------------------------
  // rect: image rectangle in 0..1 canvas coords (y down). v: {split, clip, overlay, nearest, bg}
  E.view = function (p, rect, v) {
    if (E.lost) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height);
    const bg = v.bg; gl.clearColor(bg, bg, bg, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    if (!p || !p.fin) return;
    use(progs.view);
    const filt = t => { gl.bindTexture(gl.TEXTURE_2D, t.fin.tex); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, v.nearest ? gl.NEAREST : gl.LINEAR);
      if (v.minify && !t.mip) { gl.generateMipmap(gl.TEXTURE_2D); t.mip = true; } gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, v.minify && t.mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR); };   // as the Before side below: mipmaps made for the scopes must not soften After alone
    gl.activeTexture(gl.TEXTURE0); filt(p); gl.uniform1i(cur.loc('uAfter'), 0);
    const b2 = v.mixB > 0 && v.pipeB && v.pipeB.fin && v.pipeB.w === p.w ? v.pipeB : null;
    gl.activeTexture(gl.TEXTURE2); if (b2) filt(b2); else gl.bindTexture(gl.TEXTURE_2D, p.fin.tex); gl.uniform1i(cur.loc('uAfter2'), 2);
    // the before image is display-encoded and filtered exactly like the after image: crisp pixels when zoomed in, the
    // same mipmaps when zoomed out, so an unedited photo looks the same on both sides (the mipmaps of the linear-light
    // copy used to average fine specks brighter than the after side did)
    const bt = (p.bfin || p.fin).tex; U.t('uBefore', 1, bt);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, bt);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, v.nearest ? gl.NEAREST : gl.LINEAR);
    if (v.minify && !p.bmip) { gl.generateMipmap(gl.TEXTURE_2D); p.bmip = true; } gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, v.minify && p.bmip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    // left of the split: a snapshot's finished frame (v.left, rendered at the same size and filtered as After is), else Before
    const lp = v.left && v.left.fin && v.left.w === p.w && v.left.h === p.h ? v.left : null;
    gl.activeTexture(gl.TEXTURE3); if (lp) filt(lp); else gl.bindTexture(gl.TEXTURE_2D, bt); gl.uniform1i(cur.loc('uLeft'), 3);
    const cw = canvas.width, ch = canvas.height; gl.viewport(Math.round(rect[0] * cw), Math.round(ch - (rect[1] + rect[3]) * ch), Math.round(rect[2] * cw), Math.round(rect[3] * ch));
    U.f('uSplit', v.split); U.f('uClip', v.clip === true ? 3 : +v.clip || 0); U.f('uOverlay', v.overlay || 0); U.f('uProof', v.proof ? 1 : 0); U.f('uDim', v.dim == null ? 1 : v.dim);
    U.f('uMixB', b2 ? v.mixB : 0); U.v4('uWipe', v.wipe || [0, 0, 0, 0]); U.f('uAsp', p.w / p.h); U.v2('uDevIn', v.devIn == null ? 1 : v.devIn, 3.1); U.f('uShim', v.shim == null ? -9 : v.shim);
    U.v3('uOvCol', v.ovCol || [0.93, 0.16, 0.13]); U.f('uOvMode', v.ovMode || 0); U.f('uOvT', v.ovT || 0);
    draw();
    // the develop passes read the same texture pixel for pixel: give it back its plain linear filtering
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, bt);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  };
  canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); E.lost = true; E.onlost && E.onlost(); });
  canvas.addEventListener('webglcontextrestored', () => { E.lost = false; for (const k in demoProgs) delete demoProgs[k]; try { init(); E.onrestored && E.onrestored(); } catch (err) { console.warn(err); } });
  return E;
}
// ============================================================================
// Built-in photographs. Each is a fragment shader rendered once into an sRGB
// texture, deliberately "straight out of camera": a little flat, a little off,
// with sensor noise, so there is something to develop.
// ============================================================================
const DEMO_COMMON = `
uniform vec2 uRes;
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash12(i),hash12(i+vec2(1,0)),f.x),mix(hash12(i+vec2(0,1)),hash12(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<6;i++){s+=a*vn(p);p=p*2.03+vec2(17.1,9.3);a*=.5;}return s;}
float fbm3(vec2 p){float a=.5,s=0.;for(int i=0;i<3;i++){s+=a*vn(p);p=p*2.03+vec2(17.1,9.3);a*=.5;}return s;}
float ridge(vec2 p){float a=.5,s=0.;for(int i=0;i<6;i++){float n=1.-abs(vn(p)*2.-1.);s+=a*n*n;p=p*2.07+vec2(3.7,11.1);a*=.5;}return s;}
vec3 sensor(vec3 c,vec2 uv,float iso,float vig){   // c is scene-linear radiance (0.18 = mid grey); returns what the pipeline calls display-linear
  vec2 q=uv-.5; q.x*=uRes.x/uRes.y; float f=1.+vig*dot(q,q)*1.3; c/=f*f;
  vec2 px=floor(uv*uRes);
  float n1=hash12(px+3.1)+hash12(px+57.3)-1., n2=hash12(px+91.7)+hash12(px+13.9)-1., n3=hash12(px+41.1)+hash12(px+77.7)-1.;
  float l=luma(max(c,0.));
  vec3 n=vec3(n1)*.75+vec3(n2,-n2*.35,n3)*.42;
  c+=n*iso*min(1.,max(uRes.x,uRes.y)/2400.)*(.0035+sqrt(l)*.034);
  c=max(c,0.);
  return min(c*(1.+c/25.)/(1.+c),1.);
}
`;
const DEMO = {};
// --- 1. Ridge at first light ------------------------------------------------
DEMO.ridge = { name: 'Lake, first light', w: 2400, h: 1600, cost: 30, fs: DEMO_COMMON + `
const mat2 M2=mat2(.8,.6,-.6,.8);
const vec3 SD=normalize(vec3(.42,.135,1.));          // the sun, low, ahead and to the right
vec3 nd(vec2 x){ vec2 i=floor(x),f=fract(x); vec2 u=f*f*f*(f*(f*6.-15.)+10.), du=30.*f*f*(f*(f-2.)+1.);
  float a=hash12(i),b=hash12(i+vec2(1,0)),c=hash12(i+vec2(0,1)),d=hash12(i+vec2(1,1));
  return vec3(a+(b-a)*u.x+(c-a)*u.y+(a-b-c+d)*u.x*u.y, du*(vec2(b-a,c-a)+(a-b-c+d)*u.yx)); }
float terr(vec2 p,int oct){ p=p*.36+vec2(3.7,1.9); float a=0.,b=1.; vec2 d=vec2(0.);
  for(int i=0;i<oct;i++){ vec3 n=nd(p); d+=n.yz; a+=b*n.x/(1.+.7*dot(d,d)); b*=.5; p=M2*p*2.; }
  return a; }
float H(vec2 p,int oct){ float r=length((p-vec2(.3,1.4))/vec2(2.3,1.));
  float h=terr(p,oct)*2.0-.95+smoothstep(3.5,9.,p.y)*.75;
  return mix(-.30,h,smoothstep(2.3,4.4,r)); }
vec3 skyc(vec3 rd){ float mu=max(dot(rd,SD),0.), y=max(rd.y,0.);
  vec3 c=mix(vec3(.50,.52,.60),vec3(.07,.17,.46),pow(y,.45))*1.25;
  c=mix(c,vec3(1.9,1.0,.48),exp(-y*8.5)*(.22+.78*pow(mu,2.5)));
  c+=vec3(1.,.74,.46)*(pow(mu,8.)*1.1+pow(mu,60.)*5.+pow(mu,700.)*40.+smoothstep(.99985,.99995,mu)*400.);
  vec2 cp=rd.xz/(y+.07); float cl=smoothstep(.50,.86,fbm(cp*vec2(.55,1.25)+vec2(2.,5.)))*smoothstep(.015,.11,rd.y);
  float wisp=smoothstep(.55,.9,fbm(cp*vec2(1.3,3.4)+11.))*smoothstep(.03,.2,rd.y)*.5;
  vec3 cc=mix(vec3(.20,.21,.30),vec3(2.4,1.25,.62)*(.5+2.2*pow(mu,3.)),.5+.4*fbm3(cp*2.+1.));
  c=mix(c,cc,clamp(cl*.75+wisp*.4,0.,1.));
  return c; }
vec3 haze(vec3 col,vec3 rd,float t,float y){
  float mu=max(dot(normalize(vec3(rd.x,.06,rd.z)),SD),0.);
  vec3 hc=mix(vec3(.50,.52,.60)*1.1,vec3(1.7,.95,.5),.25+.6*pow(mu,3.))*.8+vec3(1.,.74,.46)*pow(mu,10.)*.9;
  float f=1.-exp(-t*.06);
  float m=1.-exp(-t*.5*exp(-max(y,0.)*16.));          // mist lying on the water
  col=mix(col,hc,f); col=mix(col,hc*vec3(.95,.97,1.05)+.04,m*.42);
  return col; }
vec3 land(vec3 p,float t,vec3 rd,bool hi){
  float e=.0016*t+.0007; int oc=hi?10:6;
  float h0=H(p.xz,oc); vec3 n=normalize(vec3(h0-H(p.xz+vec2(e,0.),oc),e,h0-H(p.xz+vec2(0.,e),oc)));
  float sh=1.; if(hi){ float tt=.03; for(int i=0;i<18;i++){ vec3 q=p+SD*tt; float d=q.y-H(q.xz,4); sh=min(sh,7.*d/tt); tt+=max(d*.7,.03); if(sh<.01||q.y>1.9)break; } sh=clamp(sh,0.,1.); }
  float g1=fbm(p.xz*23.), g2=vn(p.xz*140.), g3=fbm(p.xz*4.3+7.);
  vec3 rock=mix(vec3(.085,.075,.07),vec3(.14,.125,.11),g1)*(.75+.5*g2);
  float tree=smoothstep(.62,.50,p.y+.22*g3-.05)*smoothstep(.45,.72,n.y);
  vec3 forest=vec3(.012,.026,.012)*(.45+1.1*g2*g2)*(.7+.6*vn(p.xz*37.));
  float snow=smoothstep(.70,.86,p.y+.30*g3+.06*g1)*smoothstep(.50,.74,n.y+.12*g1);
  vec3 alb=mix(rock,forest,tree); alb=mix(alb,vec3(.80,.82,.86),snow);
  float shore=smoothstep(.035,.0,p.y); alb=mix(alb,vec3(.05,.045,.04)*(.6+.8*g2),shore*(1.-snow));
  float nl=max(dot(n,SD),0.);
  vec3 sun=vec3(7.5,3.9,1.9)*nl*sh;
  vec3 amb=vec3(.16,.25,.46)*(.45+.55*n.y)+vec3(.30,.20,.12)*max(dot(n,normalize(vec3(SD.x,0.,SD.z))),0.)*.35;
  vec3 c=alb*(sun+amb);
  c+=snow*vec3(7.5,3.9,1.9)*pow(max(dot(reflect(rd,n),SD),0.),24.)*sh*.12;
  return c; }
vec3 scene(vec3 ro,vec3 rd,bool hi,out float tH){
  float t=.25; bool hit=false; int N=hi?170:60;
  for(int i=0;i<N;i++){ vec3 p=ro+rd*t; float d=p.y-H(p.xz,hi?5:4); if(d<.0018*t){hit=true;break;} if(t>34.||p.y>2.6)break; t+=d*(hi?.28:.4)+.0015*t; }
  tH=hit?t:1e4;
  vec3 col=skyc(rd);
  if(hit){ vec3 p=ro+rd*t; col=haze(land(p,t,rd,hi),rd,t,p.y); }
  return col; }
void main(){
  float asp=uRes.x/uRes.y;
  vec3 ro=vec3(.3,.085,.0);
  vec3 rd=normalize(vec3((vUv.x-.5)*asp*.80+.05,(.5-vUv.y)*.80+.155,1.));
  float th; vec3 col=scene(ro,rd,true,th);
  if(rd.y<0.){ float tw=-ro.y/rd.y;
    if(tw<th){ vec3 p=ro+rd*tw;
      float calm=smoothstep(.25,.75,fbm(p.xz*vec2(.6,2.2)+4.));     // patches of breeze on still water
      float amp=mix(.003,.022,calm)*(.4+.6*smoothstep(0.,3.,tw));
      vec3 n=normalize(vec3((fbm(p.xz*vec2(9.,34.)+1.)-.5)*amp,1.,(fbm(p.xz*vec2(7.,41.)+9.)-.5)*amp*5.));
      vec3 rr=reflect(rd,n); rr.y=abs(rr.y)+.002; float t2;
      vec3 refl=scene(p+vec3(0.,.002,0.),normalize(rr),false,t2);
      float F=.02+.98*pow(1.-max(dot(-rd,n),0.),5.);
      vec3 body=vec3(.006,.016,.02);
      // pebbles through the shallows at the very front
      float sh=smoothstep(.9,.25,tw); vec2 c=floor(p.xz*26.), f=fract(p.xz*26.)-.5;
      float peb=smoothstep(.48,.2,length(f+ (vec2(hash12(c),hash12(c+7.))-.5)*.5));
      body=mix(body,vec3(.035,.032,.026)*(.4+peb*(.5+hash12(c+3.))),sh*.8);
      col=haze(mix(body,refl*.92,F),rd,tw,0.);
    } }
  col*=.62;                                            // metered for the sky, so the land sits two stops down
  o=vec4(sensor(col,vUv,.30,.5),1.);
}` };

// --- 2. Shop mannequin by a window --------------------------------------------
DEMO.bust = { name: 'Mannequin, against the window', w: 1600, h: 2000, cost: 14, fs: DEMO_COMMON + `
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
float smin(float a,float b,float k){float h=clamp(.5+.5*(b-a)/k,0.,1.);return mix(b,a,h)-k*h*(1.-h);}
float smax(float a,float b,float k){return -smin(-a,-b,k);}
float ell(vec3 p,vec3 r){float k0=length(p/r);float k1=length(p/(r*r));return k0*(k0-1.)/k1;}
float capsule(vec3 p,vec3 a,vec3 b,float r){vec3 pa=p-a,ba=b-a;float h=clamp(dot(pa,ba)/dot(ba,ba),0.,1.);return length(pa-ba*h)-r;}
vec2 mapS(vec3 p){
  vec3 hp=p-vec3(0.,1.55,0.); hp.xz=rot(.50)*hp.xz; hp.yz=rot(-.06)*hp.yz;
  float d=ell(hp,vec3(.335,.43,.40));
  d=smin(d,ell(hp-vec3(0.,-.23,-.06),vec3(.235,.29,.285)),.18);
  d=smin(d,ell(hp-vec3(0.,-.40,-.20),vec3(.09,.075,.09)),.14);
  d=smin(d,ell(hp-vec3(0.,.06,-.30),vec3(.24,.07,.10)),.16);
  vec3 np=hp-vec3(0.,-.085,-.385); np.yz=rot(.30)*np.yz;
  d=smin(d,ell(np,vec3(.042,.125,.07)),.075);
  vec3 ep=vec3(abs(hp.x),hp.yz);
  d=smax(d,-(length(ep-vec3(.16,-.02,-.56))-.11),.16);
  d=smin(d,ell(ep-vec3(.335,-.06,.03),vec3(.03,.095,.065)),.03);
  float neck=capsule(p,vec3(0.,.78,.03),vec3(0.,1.28,.0),.165);
  d=smin(d,neck,.11);
  vec2 res=vec2(d,1.);
  // knit beanie
  float ang=atan(hp.x,hp.z);
  float cap=ell(hp-vec3(0.,.09,.05),vec3(.385,.455,.445));
  float cut=-(hp.y-.13-.34*hp.z);
  cap=max(cap,cut);
  float brim=max(abs(cap)-.0,0.);
  float band=smoothstep(.20,.0,-cut);
  cap-=.013*band+.0022*sin(ang*46.)*(.5+band);
  if(cap<res.x) res=vec2(cap,2.);
  float pom=length(hp-vec3(-.02,.55,.09))-.08-.004*sin(hp.x*90.)*sin(hp.y*90.)*sin(hp.z*90.);
  if(pom<res.x) res=vec2(pom,2.);
  // scarf
  vec3 sp=p-vec3(0.,.93,.0); sp.xy=rot(.07)*sp.xy;
  float tr=length(vec2(length(sp.xz*vec2(1.,1.15))-.27,sp.y*.74))-.115;
  float sa=atan(sp.x,sp.z);
  tr-=.012*sin(sa*5.+sp.y*8.)+.0016*sin(sa*90.+sp.y*30.);
  vec3 tp=p-vec3(.17,.55,-.3); tp.xy=rot(-.12)*tp.xy;
  float tail=ell(tp,vec3(.11,.36,.05))-.0016*sin(tp.x*130.);
  tr=smin(tr,tail,.05);
  if(tr<res.x) res=vec2(tr,3.);
  // shoulders, coat
  float sh=ell(p-vec3(0.,.50,.05),vec3(.92,.34,.40));
  sh=smin(sh,ell(p-vec3(0.,.0,.03),vec3(.80,.66,.42)),.2);
  
  if(sh<res.x) res=vec2(sh,4.);
  return res;
}
float mapD(vec3 p){return mapS(p).x;}
vec3 nrm(vec3 p){vec2 e=vec2(.0012,0.);return normalize(vec3(mapD(p+e.xyy)-mapD(p-e.xyy),mapD(p+e.yxy)-mapD(p-e.yxy),mapD(p+e.yyx)-mapD(p-e.yyx)));}
float shadow(vec3 ro,vec3 rd,float k){float r=1.,t=.02;for(int i=0;i<26;i++){float h=mapD(ro+rd*t);r=min(r,k*h/t);t+=clamp(h,.012,.14);if(r<.004||t>2.6)break;}return clamp(r,0.,1.);}
float ao(vec3 p,vec3 n){float s=0.,w=1.;for(int i=1;i<=5;i++){float d=.035*float(i);s+=w*(d-mapD(p+n*d));w*=.62;}return clamp(1.-s*3.2,0.,1.);}
// the room behind: a tall window, far out of focus, four stops brighter than the figure
vec3 room(vec3 ro,vec3 rd,out float glare){
  float t=(3.0-ro.z)/rd.z; vec3 p=ro+rd*t;
  vec2 w=vec2(p.x+.42,p.y-1.72), hw=vec2(1.02,1.22); float bl=.085;
  float inside=smoothstep(hw.x,hw.x-bl,abs(w.x))*smoothstep(hw.y,hw.y-bl,abs(w.y));
  float mull=smoothstep(.0,bl,abs(w.x-.05)-.03)*smoothstep(.0,bl,abs(w.y-.30)-.025);
  float h=w.y/hw.y;
  vec3 sk=mix(vec3(8.,9.6,12.5),vec3(15.,15.5,16.5),smoothstep(-.3,1.,h))*(.85+.3*fbm3(p.xy*.9+2.));
  float tr=smoothstep(.12,-.22,h+.42*(vn(vec2(p.x*1.4,2.))-.5)+.2*(vn(vec2(p.x*4.3,7.))-.5)+.25);
  vec3 outd=mix(sk,vec3(1.5,2.6,1.1)*(.6+.9*vn(p.xy*4.)),tr*.9);
  float bd=smoothstep(.06,-.04,h-.18-.34*step(.45,vn(vec2(p.x*.8+5.,1.))))*(1.-tr);
  outd=mix(outd,vec3(6.2,5.2,4.2)*(.8+.3*vn(p.xy*vec2(6.,2.))),bd*.75);
  float dW=length(max(abs(w)-hw,0.));
  vec3 wall=vec3(.060,.052,.046)*(.75+.5*fbm3(p.xy*1.7));
  wall+=vec3(.55,.56,.60)*exp(-dW*2.6)*.16;
  wall*=1.-.35*smoothstep(.9,.2,p.y);                               // dado in shadow
  vec3 frame=vec3(.9,.9,.92)*.55;
  vec3 c=mix(wall,mix(frame,outd,mull),inside);
  glare=exp(-dW*1.1)*.5+inside*.5;
  return c;
}
void main(){
  float asp=uRes.x/uRes.y; vec2 uv=vUv;
  vec3 ro=vec3(.10,1.36,-3.5), ta=vec3(-.02,1.19,0.);
  vec3 f=normalize(ta-ro), r=normalize(cross(vec3(0,1,0),f)), u=cross(f,r);
  vec2 sc=vec2((uv.x-.5)*asp,.5-uv.y);
  vec3 rd=normalize(f*1.72+r*sc.x+u*sc.y);
  float glare; vec3 col=room(ro,rd,glare);
  float t=1.8; vec2 hit=vec2(1.,0.); bool ok=false;
  for(int i=0;i<90;i++){ vec3 p=ro+rd*t; if(abs(p.x)>1.5||p.y>2.5||t>5.2)break; hit=mapS(p); if(hit.x<.0009*t){ok=true;break;} t+=hit.x*.8; }
  if(ok){
    vec3 p=ro+rd*t, n=nrm(p);
    vec3 wd=normalize(vec3(-.30,.22,1.));  vec3 wc=vec3(10.5,11.2,12.6);     // the window, behind the figure
    vec3 ld=normalize(vec3(.75,.35,-.55)); vec3 lc=vec3(.070,.052,.032);      // a dim lamp somewhere in the room
    float a=ao(p,n); float sh=shadow(p+n*.004,wd,7.);
    float nb=dot(n,wd), nl=max(dot(n,ld),0.);
    vec3 alb; float rough=.6, sss=0., fuzz=0.;
    int id=int(hit.y+.5);
    if(id==1){ alb=vec3(.74,.50,.385); float fr=fbm(p.xy*38.+p.z*17.); alb*=.94+.12*fr; alb=mix(alb,vec3(.70,.40,.33),smoothstep(.62,.8,fbm(p.xy*9.+3.))*.35); rough=.5; sss=1.; }
    else if(id==2){ float kn=.5+.5*sin(p.y*240.)*sin(atan(p.x,p.z)*46.); alb=vec3(.42,.43,.44)*(.72+.4*kn)*(.85+.3*fbm(p.xy*60.)); rough=.95; fuzz=1.; }
    else if(id==3){ float kn=.5+.5*sin(p.y*170.+p.x*30.); alb=vec3(.78,.50,.085)*(.7+.42*kn)*(.85+.3*fbm(p.xy*70.+p.z*40.)); rough=.95; fuzz=1.; }
    else { alb=vec3(.045,.058,.085)*(.75+.5*fbm(p.xy*vec2(40.,160.))); rough=.85; fuzz=.5; }
    float fres=pow(1.-max(dot(n,-rd),0.),3.);
    vec3 rim=wc*(max(nb,0.)*sh+fres*smoothstep(-.6,.3,nb)*(.07+.09*fuzz));   // light wrapping round the edge, catching the knit
    if(sss>0.) rim+=wc*vec3(.9,.30,.16)*smoothstep(-.5,.15,nb)*smoothstep(.5,0.,nb)*.05;
    vec3 fill=lc*(nl*.9+.1)*a+vec3(.032,.030,.029)*a*(.55+.45*n.y)+vec3(.03,.035,.045)*a*max(-n.z,0.);
    vec3 lit=alb*(rim+fill);
    vec3 hv=normalize(wd-rd); lit+=wc*pow(max(dot(n,hv),0.),mix(60.,6.,rough))*sh*mix(.12,.02,rough);
    col=lit;
  }
  col+=vec3(.95,.97,1.)*glare*.035;                                    // veiling flare from the window
  // metered off the window: the room and the figure are left three stops under
  o=vec4(sensor(col*.60,vUv,.55,.45),1.);
}` };

// --- 4. Citrus, north light ----------------------------------------------------
DEMO.still = { name: 'Citrus, north light', w: 2100, h: 1500, cost: 18, fs: DEMO_COMMON + `
float smin(float a,float b,float k){float h=clamp(.5+.5*(b-a)/k,0.,1.);return mix(b,a,h)-k*h*(1.-h);}
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
const vec3 BC=vec3(-.32,.62,.12);
vec3 gpos(int k){ float fk=float(k); float a=fk*2.4; float r=.055+.035*sqrt(fk); float ly=fk<5.?.065:fk<10.?.165:.25; if(fk>=10.)r*=.55; if(fk>=5.&&fk<10.)r*=.8;
  return vec3(.98+cos(a)*r*1.5,ly,-.52+sin(a)*r*1.2); }
vec2 mapS(vec3 p){
  vec2 res=vec2(p.y,1.);
  // bowl
  vec3 q=p-BC; float sph=length(q);
  float bowl=max(abs(sph-.60)-.016,q.y+.10); bowl=min(bowl,max(length(vec2(length(p.xz-BC.xz)-.24,p.y-.02))-.022,-1.));
  if(bowl<res.x)res=vec2(bowl,2.);
  // oranges
  float pore=.0007*sin(p.x*300.)*sin(p.y*300.)*sin(p.z*300.);
  float o1=length(p-vec3(-.52,.36,.02))-.215, o2=length(p-vec3(-.13,.37,-.02))-.225, o3=length(p-vec3(-.33,.44,.34))-.21, o4=length(p-vec3(-.30,.62,.06))-.20;
  float og=min(min(o1,o2),min(o3,o4))+pore;
  if(og<res.x)res=vec2(og,3.);
  // lemon on the table
  vec3 lp=p-vec3(.42,.135,-.42); lp.xz=rot(.5)*lp.xz;
  float lem=length(lp*vec3(.72,1.,1.))-.135; lem=smin(lem,length(lp-vec3(.205,0.,0.))-.03,.07); lem=smin(lem,length(lp+vec3(.2,0.,0.))-.025,.06); lem+=pore*.7;
  if(lem<res.x)res=vec2(lem,4.);
  // pear
  vec3 pp=p-vec3(.93,0.,.10);
  float pear=smin(length(pp-vec3(0.,.205,0.))-.205,length(pp-vec3(.015,.47,0.))-.105,.17);
  if(pear<res.x)res=vec2(pear,5.);
  float stem=max(length(pp.xz-vec2(.02+pp.y*.05-.03,0.))-.012,abs(pp.y-.62)-.06);
  if(stem<res.x)res=vec2(stem,7.);
  // grapes
  float g=1e3; for(int k=0;k<13;k++){ g=min(g,length(p-gpos(k))-.066); }
  if(g<res.x)res=vec2(g,6.);
  // half orange, cut face up
  // back wall
  float wall=1.75-p.z; if(wall<res.x)res=vec2(wall,9.);
  return res;
}
float mapD(vec3 p){return mapS(p).x;}
vec3 nrm(vec3 p){vec2 e=vec2(.001,0.);return normalize(vec3(mapD(p+e.xyy)-mapD(p-e.xyy),mapD(p+e.yxy)-mapD(p-e.yxy),mapD(p+e.yyx)-mapD(p-e.yyx)));}
float shadow(vec3 ro,vec3 rd,float k){float r=1.,t=.015;for(int i=0;i<34;i++){float h=mapD(ro+rd*t);r=min(r,k*h/t);t+=clamp(h,.01,.12);if(r<.004||t>3.2)break;}return clamp(r,0.,1.);}
float ao(vec3 p,vec3 n){float s=0.,w=1.;for(int i=1;i<=5;i++){float d=.03*float(i);s+=w*(d-mapD(p+n*d));w*=.65;}return clamp(1.-s*3.6,0.,1.);}
void main(){
  float asp=uRes.x/uRes.y;
  vec3 ro=vec3(.55,1.05,-3.9), ta=vec3(.27,.36,0.);
  vec3 f=normalize(ta-ro), r=normalize(cross(vec3(0,1,0),f)), u=cross(f,r);
  vec3 rd=normalize(f*2.35+r*(vUv.x-.5)*asp+u*(.5-vUv.y));
  float t=1.5; vec2 hit=vec2(1.,0.);
  for(int i=0;i<110;i++){ hit=mapS(ro+rd*t); if(hit.x<.0008*t||t>9.)break; t+=hit.x*.9; }
  vec3 p=ro+rd*t, n=nrm(p);
  vec3 kd=normalize(vec3(-.72,.62,-.34)); vec3 kc=vec3(.86,.93,1.)*3.0;   // north window, upper left
  float sh=shadow(p+n*.003,kd,5.5); float a=ao(p,n);
  int id=int(hit.y+.5);
  vec3 alb=vec3(.2); float gloss=24., spec=.08, sss=0.;
  if(id==1){ // walnut table, linen runner under the bowl
    vec2 w=p.xz; float gr=fbm(vec2(w.x*2.2+fbm(w*1.3)*1.6,w.y*26.));
    alb=mix(vec3(.060,.034,.019),vec3(.17,.095,.048),gr); alb*=.8+.4*vn(vec2(w.x*.7,w.y*90.));
    float plank=smoothstep(.006,.0,abs(fract(w.y*1.25+.2)-.5)-.494); alb*=1.-.5*plank;
    spec=.22; gloss=38.;
    vec2 c=(p.xz-vec2(-.22,.05)); c=rot(.22)*c;
    float fold=.5+.5*sin(c.x*9.+sin(c.y*5.)*1.3);
    float inside=smoothstep(.02,.0,max(abs(c.x)-.95-.02*sin(c.y*17.),abs(c.y)-.58-.012*sin(c.x*23.)));
    float weave=.5+.5*sin(c.x*520.)*sin(c.y*520.);
    vec3 lin=vec3(.50,.47,.42)*(.72+.2*fold+.1*weave)*(.9+.2*fbm(c*30.));
    alb=mix(alb,lin,inside); spec=mix(spec,.02,inside);
    n=normalize(n+vec3(cos(c.x*9.+sin(c.y*5.)*1.3)*.28*inside,0.,0.));
  } else if(id==2){ // glazed bowl
    float hgt=(p.y-.02)/.52; alb=vec3(.80,.80,.76);
    float band=smoothstep(.03,.015,abs(hgt-.78))+smoothstep(.014,.006,abs(hgt-.66));
    float ang=atan(p.x-BC.x,p.z-BC.z); float dots=smoothstep(.34,.2,length(vec2(fract(ang*5.1)-.5,(hgt-.42)*4.2)));
    alb=mix(alb,vec3(.07,.15,.36),clamp(band+dots,0.,1.)*step(.6,length(p-BC)+.02));
    alb*=.94+.1*fbm(p.xy*40.); spec=.55; gloss=120.;
  } else if(id==3||id==8){
    alb=vec3(.93,.39,.035)*(.9+.2*fbm(p.xy*30.+p.z*20.)); spec=.3; gloss=46.; sss=.35;
    if(id==8&&p.y>.125){ vec2 c=p.xz-vec2(.15,-.72); float rr=length(c); float an=atan(c.y,c.x);
      float seg=smoothstep(.0,.07,abs(fract(an*10./6.2832)-.5))*smoothstep(.02,.05,rr)*smoothstep(.175,.16,rr);
      vec3 pulp=vec3(.97,.50,.06)*(.75+.35*vn(c*130.)); alb=mix(vec3(.93,.80,.58),pulp,seg); alb=mix(alb,vec3(.93,.39,.035),smoothstep(.185,.195,rr)); spec=.4; gloss=70.; }
  } else if(id==4){ alb=vec3(.90,.72,.10)*(.9+.2*fbm(p.xy*34.)); spec=.26; gloss=40.; sss=.3; }
  else if(id==5){ float bl=smoothstep(.2,.75,fbm(p.xy*3.+2.)+(p.x-.93)*1.4); alb=mix(vec3(.50,.52,.13),vec3(.62,.25,.10),bl*.55);
    alb*=.86+.3*step(.78,vn(p.xy*120.+p.z*70.)); spec=.18; gloss=30.; sss=.25; }
  else if(id==6){ alb=vec3(.085,.03,.075)*(.8+.5*fbm(p.xy*20.)); alb=mix(alb,vec3(.30,.26,.36),.24*smoothstep(.3,.8,fbm(p.xy*9.+p.z*9.))); spec=.5; gloss=90.; sss=.7; }
  else if(id==7){ alb=vec3(.10,.07,.04); }
  else if(id==9){ // plaster wall with the window's light falling across it
    alb=vec3(.20,.21,.19)*(.8+.4*fbm(p.xy*3.))*(.94+.12*fbm(p.xy*40.));
    vec2 w=vec2(p.x+.95-p.y*.55,p.y-1.05)*rot(.22);
    float pane=smoothstep(.82,.62,abs(w.x))*smoothstep(.66,.5,abs(w.y));
    float bars=smoothstep(.02,.07,abs(w.x))*smoothstep(.02,.06,abs(w.y+.02));
    sh=min(sh,.10+.9*pane*bars); spec=0.;
  }
  float nk=max(dot(n,kd),0.);
  vec3 col=alb*(kc*nk*sh + vec3(.035,.045,.06)*a*(.6+.4*n.y) + vec3(.16,.09,.04)*a*max(-n.y,0.)*.6 + vec3(.05,.035,.025)*a);
  if(sss>0.){ float back=pow(clamp(dot(rd,kd)*.5+.5,0.,1.),3.); col+=alb*kc*sss*(.25*back+.18*smoothstep(-.4,.2,dot(n,kd))*(1.-nk))*(.3+.7*sh); }
  vec3 hv=normalize(kd-rd); col+=kc*pow(max(dot(n,hv),0.),gloss)*spec*sh;
  float fres=pow(1.-max(dot(n,-rd),0.),4.); col+=vec3(.10,.12,.15)*fres*spec*a*2.;
  if(id==1&&spec>.1){ // table sheen picks up the fruit
    vec3 rr=reflect(rd,n); float tt=.03; vec2 hh=vec2(1.,0.); bool got=false;
    for(int i=0;i<28;i++){ hh=mapS(p+rr*tt); if(hh.x<.003){got=true;break;} tt+=hh.x; if(tt>1.6)break; }
    if(got){ int rid=int(hh.y+.5); vec3 rc=rid==3?vec3(.93,.39,.035):rid==4?vec3(.9,.72,.1):rid==2?vec3(.7):rid==5?vec3(.5,.45,.12):vec3(.06);
      col+=rc*(.05+.5*fres)*exp(-tt*2.2)*.5; }
  }
  col*=1.-smoothstep(4.5,9.,t)*.5;
  // a north window is blue; the camera was left on daylight and a stop under
  col*=vec3(.90,.98,1.12);
  col=col*.80+vec3(.010,.012,.016);
  { vec2 q=vec2((vUv.x-.5)*uRes.x/uRes.y,vUv.y-.5);   // two specks of sensor dust, for the heal tool
    col*=1.-.20*smoothstep(.013,.004,length(q-vec2(-.34,-.36)))-.15*smoothstep(.009,.003,length(q-vec2(.47,-.29))); }
  o=vec4(sensor(col,vUv,.5,.55),1.);
}` };
const DEMO_ORDER = ['ridge', 'bust', 'still'];
// ============================================================================
// Model: the edit recipe, looks, colour maths shared with the shaders,
// geometry, curves, image statistics, automatic masks, share links.
// ============================================================================
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const $ = s => document.querySelector(s);
const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
const icon = n => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', 'i'); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#i-' + n); s.appendChild(u); return s; };

const HSL_BANDS = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'];
const HSL_HUES = [28, 58, 100, 142, 196, 256, 304, 340];   // OKLab hue centres, same table as the shader
const MASK_ADJ = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'temp', 'tint', 'hue', 'saturation', 'texture', 'clarity', 'dehaze', 'sharpen', 'noise', 'moire', 'blur'];
const DEF = {
  exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  temp: 0, tint: 0, vibrance: 0, saturation: 0,
  texture: 0, clarity: 0, dehaze: 0, sharpen: 0, sharpRadius: 1, sharpDetail: 25, sharpMask: 0, nr: 0, nrColor: 0, deblock: 0, mottle: 0, halo: 0, impulse: 0, impulseWin: 3, moire: 0, stripes: 0, stripeDir: 0, descreen: 0, deband: 0,
  hdr: 0, hdrDetail: 0, hdrBright: 0, hdrContrast: 0, hdrColor: 0,
  lensDist: 0, lensVig: 0, defringeP: 0, defringeG: 0,
  pcHi: 0, pcLi: 0, pcDa: 0, pcSh: 0, pcS1: 25, pcS2: 50, pcS3: 75,
  vignette: 0, vigMid: 50, vigRound: 0, vigFeather: 50, grain: 0, grainSize: 25, grainRough: 50, ca: 0, halation: 0, bloom: 0,
  dust: 0, scratches: 0, leak: 0, leakType: 0, leakRot: 0, leakMode: 0, diffuse: 0, glow: 0,
  tilt: 0, tiltPos: 50, tiltWidth: 30, tiltAngle: 0, motion: 0, motionAngle: 0, fxSeed: 7,
  curve: { rgb: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] },
  hsl: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]],
  grade: { sh: [0, 0, 0], mid: [0, 0, 0], hi: [0, 0, 0], blend: 50, balance: 0 },
  look: 'none', lookAmt: 70, lookMood: 0,
  geo: { crop: [0, 0, 1, 1], angle: 0, rot: 0, flipH: false, flipV: false, perspV: 0, perspH: 0, aspect: 'orig' },
  masks: [],
  spots: [],     // heal spots: {x, y, r, dx, dy, g} in source coordinates
  frame: { style: 'none', size: 5, color: '#f3efe6', aspect: 'fit', date: false, dateText: '' },
  text: [],      // text layers: {t, font, size, x, y, color, align, hide}
  layers: []     // image layers, bottom to top (js/layers.js): {id, src, name, w, h, on, blend, opacity, x, y, scale, rot, flipH, exposure, contrast, saturation}
};
// slider ranges: [min, max, step, decimals]
const RANGE = {
  exposure: [-5, 5, 0.01, 2], sharpRadius: [0.5, 3, 0.1, 1], sharpDetail: [0, 100, 1, 0], defringeP: [0, 100, 1, 0], defringeG: [0, 100, 1, 0], pcS1: [5, 45, 1, 0], pcS2: [30, 70, 1, 0], pcS3: [55, 95, 1, 0], sharpen: [0, 150, 1, 0], sharpMask: [0, 100, 1, 0], nr: [0, 100, 1, 0], nrColor: [0, 100, 1, 0], deblock: [0, 100, 1, 0], mottle: [0, 100, 1, 0], halo: [0, 100, 1, 0], impulse: [0, 100, 1, 0], impulseWin: [3, 5, 2, 0], descreen: [0, 100, 1, 0], moire: [0, 100, 1, 0], stripes: [0, 100, 1, 0], stripeDir: [0, 2, 1, 0], deband: [0, 100, 1, 0], hdr: [0, 100, 1, 0],
  vigMid: [0, 100, 1, 0], vigFeather: [0, 100, 1, 0], grain: [0, 100, 1, 0], grainSize: [0, 100, 1, 0], grainRough: [0, 100, 1, 0],
  halation: [0, 100, 1, 0], bloom: [0, 100, 1, 0], lookAmt: [0, 100, 1, 0],
  dust: [0, 100, 1, 0], scratches: [0, 100, 1, 0], leak: [0, 100, 1, 0], leakType: [0, 5, 1, 0], leakRot: [0, 360, 1, 0], leakMode: [0, 2, 1, 0], diffuse: [0, 100, 1, 0], glow: [0, 100, 1, 0],
  tilt: [0, 100, 1, 0], tiltPos: [0, 100, 1, 0], tiltWidth: [0, 100, 1, 0], tiltAngle: [-90, 90, 1, 0], motion: [0, 100, 1, 0], motionAngle: [0, 180, 1, 0], fxSeed: [0, 999, 1, 0],
  _: [-100, 100, 1, 0]
};
const rangeOf = k => RANGE[k] || RANGE._;
const NAMES = {
  exposure: 'Exposure', contrast: 'Contrast', highlights: 'Highlights', shadows: 'Shadows', whites: 'Whites', blacks: 'Blacks',
  temp: 'Temp', tint: 'Tint', vibrance: 'Vibrance', saturation: 'Saturation', texture: 'Texture', clarity: 'Clarity', dehaze: 'Dehaze',
  sharpen: 'Sharpening', sharpRadius: 'Radius', sharpDetail: 'Detail', sharpMask: 'Masking', lensDist: 'Distortion', lensVig: 'Vignetting', defringeP: 'Purple fringe', defringeG: 'Green fringe',
  pcHi: 'Highlights', pcLi: 'Lights', pcDa: 'Darks', pcSh: 'Shadows', pcS1: 'Shadow split', pcS2: 'Middle split', pcS3: 'Highlight split', nr: 'Noise reduction', nrColor: 'Colour noise', deblock: 'JPEG clean-up', mottle: 'Mottling', halo: 'Halo reduction', impulse: 'Impulse noise', impulseWin: 'Impulse window', descreen: 'Descreen', moire: 'Moiré', stripes: 'Stripes', stripeDir: 'Stripe direction', deband: 'Gradient debanding',
  hdr: 'HDR', hdrDetail: 'HDR detail', hdrBright: 'HDR brightness', hdrContrast: 'HDR contrast', hdrColor: 'HDR colour',
  vignette: 'Vignette', vigMid: 'Midpoint', vigRound: 'Roundness', vigFeather: 'Feather', grain: 'Grain', grainSize: 'Size', grainRough: 'Roughness',
  ca: 'Fringing', halation: 'Halation', bloom: 'Bloom', lookAmt: 'Strength', lookMood: 'Mood', blur: 'Lens blur',
  dust: 'Dust', scratches: 'Scratches', leak: 'Light leak', leakType: 'Leak shape', leakRot: 'Leak angle', leakMode: 'Leak blend', diffuse: 'Diffusion', glow: 'Glow',
  tilt: 'Tilt-shift', tiltPos: 'Focus line', tiltWidth: 'Focus band', tiltAngle: 'Band angle', motion: 'Motion blur', motionAngle: 'Motion angle', fxSeed: 'Variation'
};
function cloneP(p) {
  const rs = p.masks.map(m => m.raster), bs = p.masks.map(m => m.base);
  const c = JSON.parse(JSON.stringify(p, (k, v) => k === 'raster' || k === 'base' ? undefined : v));
  c.masks.forEach((m, i) => { if (rs[i]) m.raster = rs[i]; if (bs[i]) m.base = bs[i]; });
  return c;
}
const newP = () => cloneP(DEF);

// ---- colour maths (mirrors the GLSL) -----------------------------------------
const toLin = c => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
const toSRGB = c => { c = clamp(c, 0, 1); return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055; };
const W2 = FILM_W * FILM_W;
const film = s => s * (1 + s / W2) / (1 + s);
const invFilm = d => { const b = 1 - d; return 0.5 * W2 * (-b + Math.sqrt(b * b + 4 * d / W2)); };
function oklab(r, g, b) {
  const l = Math.cbrt(Math.max(0, 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)), m = Math.cbrt(Math.max(0, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)), s = Math.cbrt(Math.max(0, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b));
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}
function unoklab(L, a, b) {
  let l = L + 0.3963377774 * a + 0.2158037573 * b, m = L - 0.1055613458 * a - 0.0638541728 * b, s = L - 0.0894841775 * a - 1.2914855480 * b;
  l = l * l * l; m = m * m * m; s = s * s * s;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s];
}
function wbGain(t, ti) { const g = [Math.pow(2, 0.5 * t), Math.pow(2, -0.5 * ti), Math.pow(2, -0.7 * t)]; const n = g[0] * 0.2126 + g[1] * 0.7152 + g[2] * 0.0722; return [g[0] / n, g[1] / n, g[2] / n]; }
// temp/tint (slider units) that make an sRGB colour neutral
function wbFromColor(r8, g8, b8) {
  const R = invFilm(toLin(r8 / 255)) + 1e-4, G = invFilm(toLin(g8 / 255)) + 1e-4, B = invFilm(toLin(b8 / 255)) + 1e-4;
  const t = (Math.log2(B) - Math.log2(R)) / 1.2, ti = 2 * (Math.log2(G) - Math.log2(R) - 0.5 * t);
  return [clamp(Math.round(t * 100), -100, 100), clamp(Math.round(ti * 100), -100, 100)];
}
const hueCss = (deg, L, C) => { const a = deg * Math.PI / 180; const c = unoklab(L == null ? 0.72 : L, (C == null ? 0.13 : C) * Math.cos(a), (C == null ? 0.13 : C) * Math.sin(a)); return 'rgb(' + c.map(v => Math.round(toSRGB(v) * 255)).join(',') + ')'; };

// ---- curves -------------------------------------------------------------------
function splineEval(pts) { // monotone cubic through sorted points, returns f(x)
  const n = pts.length; if (n === 1) return () => pts[0][1];
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) { if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; } const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b; if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; } }
  return x => {
    if (x <= xs[0]) return ys[0]; if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0; while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}
const isIdentCurve = c => c.length === 2 && c[0][0] === 0 && c[0][1] === 0 && c[1][0] === 1 && c[1][1] === 1;

// ---- looks: a parameter recipe plus a colour response (dye crosstalk matrix,
// per-channel characteristic curves, split tone) --------------------------------
const I3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const MAX_SPOTS = 48;
const xt = (a, b, c) => { // crosstalk helper: off-diagonal leak per channel, rows normalised
  const m = [1, a[0], a[1], b[0], 1, b[1], c[0], c[1], 1]; for (let r = 0; r < 3; r++) { const s = m[r * 3] + m[r * 3 + 1] + m[r * 3 + 2]; for (let k = 0; k < 3; k++) m[r * 3 + k] /= s; } return m;
};
const LOOKS = [
  { id: 'none', name: 'None', tag: '' },
  { id: 'marigold', legacy: true, fam: 'Classic', name: 'Marigold 64', tag: 'slide', adj: { contrast: 16, vibrance: 8 }, mtx: xt([-.06, -.02], [-.04, -.03], [-.02, -.08]), sat: .05,
    cm: [[0, 0], [.22, .17], [.5, .5], [.8, .86], [1, 1]], cr: [[0, .0], [.5, .52], [1, 1]], cb: [[0, .012], [.5, .47], [1, .965]], ts: [0.004, -0.012], th: [0.008, 0.018], fx: { grain: 10, grainSize: 14, grainRough: 30, vignette: -10 } },
  { id: 'verde', fam: 'Classic', name: 'Verde 400', tag: 'fresh greens', adj: { contrast: 4, highlights: -18, shadows: 10 }, mtx: xt([.06, 0], [.02, .04], [0, .10]), sat: -.06,
    cm: [[0, .025], [.25, .24], [.75, .78], [1, .975]], cg: [[0, 0], [.4, .425], [1, 1]], cb: [[0, .02], [.5, .47], [1, .95]], ts: [-0.012, 0.004], th: [0.004, 0.014], fx: { grain: 24, grainSize: 30, grainRough: 45 } },
  { id: 'pacific', fam: 'Classic', name: 'Pacific 160', tag: 'portrait', adj: { contrast: -8, highlights: -22, shadows: 16, vibrance: 6 }, mtx: xt([.05, .02], [.05, .03], [.03, .07]), sat: -.10,
    cm: [[0, .04], [.3, .31], [.7, .74], [1, .97]], cr: [[0, 0], [.6, .625], [1, 1]], ts: [-0.006, -0.014], th: [0.010, 0.012], fx: { grain: 12, grainSize: 22, grainRough: 35 } },
  { id: 'lamplight', fam: 'Night', name: 'Lamplight 800', tag: 'blue night', adj: { contrast: 8, shadows: 8, temp: -2, exposure: -0.15 }, mtx: xt([.04, -.02], [.02, .06], [-.02, .10]), sat: .04,
    cm: [[0, .03], [.2, .17], [.7, .74], [1, .945]], cb: [[0, .035], [.4, .43], [1, .94]], cr: [[0, 0], [.7, .735], [1, .965]], ts: [-0.022, -0.018], th: [0.008, 0.012], fx: { grain: 34, grainSize: 40, grainRough: 55, halation: 30, bloom: 8 } },
  { id: 'postcard', legacy: true, fam: 'Faded', name: 'Postcard 74', tag: 'faded', adj: { contrast: -16, highlights: -14, vibrance: -8, temp: 10 }, mtx: xt([.10, .03], [.08, .04], [.05, .12]), sat: -.18,
    cm: [[0, .105], [.3, .33], [.75, .76], [1, .925]], cb: [[0, .03], [.5, .45], [1, .88]], cg: [[0, .012], [1, .97]], ts: [0.010, 0.010], th: [0.006, 0.030], fx: { grain: 30, grainSize: 46, grainRough: 60, vignette: -16, bloom: 10 } },
  { id: 'cyanite', legacy: true, fam: 'Cinematic', name: 'Cyanite', tag: 'bleach bypass', adj: { contrast: 34, highlights: -10, clarity: 14 }, mtx: I3, sat: -.52,
    cm: [[0, 0], [.2, .13], [.8, .88], [1, 1]], ts: [-0.010, -0.012], th: [0, 0.004], fx: { grain: 26, grainSize: 30, grainRough: 50 } },
  { id: 'rosewater', legacy: true, fam: 'Faded', name: 'Rosewater', tag: 'pastel', adj: { contrast: -10, shadows: 20, highlights: -10, exposure: 0.15 }, mtx: xt([.04, .06], [.08, .06], [.06, .02]), sat: -.14,
    cm: [[0, .06], [.5, .54], [1, .985]], cr: [[0, .01], [.5, .525], [1, 1]], cg: [[0, 0], [.5, .49], [1, .985]], ts: [0.014, -0.006], th: [0.012, 0.008], fx: { grain: 8, grainSize: 18, grainRough: 30, bloom: 12 } },
  { id: 'crossbath', legacy: true, fam: 'Classic', name: 'Cross Bath', tag: 'cross process', adj: { contrast: 26, vibrance: 10 }, mtx: xt([-.06, .02], [.04, -.08], [.10, .02]), sat: .12,
    cm: [[0, 0], [.25, .19], [.75, .83], [1, 1]], cr: [[0, 0], [.35, .28], [.7, .78], [1, 1]], cg: [[0, .02], [.5, .56], [1, 1]], cb: [[0, .09], [.5, .44], [1, .82]], ts: [-0.016, 0.004], th: [-0.004, 0.034], fx: { grain: 18, grainSize: 26, grainRough: 50, vignette: -14 } },
  { id: 'peelapart', legacy: true, fam: 'Faded', name: 'Peel-Apart', tag: 'instant', adj: { contrast: 6, highlights: -26, shadows: 6 }, mtx: xt([.07, .05], [.06, .07], [.02, .12]), sat: -.12,
    cm: [[0, .07], [.25, .245], [.7, .78], [1, .955]], cb: [[0, .05], [.5, .47], [1, .90]], cr: [[0, 0], [.5, .51], [1, .985]], ts: [-0.008, -0.020], th: [0.012, 0.026], fx: { grain: 14, grainSize: 34, grainRough: 40, vignette: -22, bloom: 20, halation: 12 } },
  { id: 'ashgrove', fam: 'Mono', name: 'Ashgrove 100', tag: 'soft mono', adj: { contrast: 10 }, mtx: I3, sat: 0, mono: [.30, .56, .14],
    cm: [[0, .012], [.25, .22], [.75, .79], [1, .99]], ts: [0, 0], th: [0, 0], fx: { grain: 14, grainSize: 16, grainRough: 30 } },
  { id: 'cinder', legacy: true, fam: 'Mono', name: 'Cinder 400', tag: 'B&W punchy', adj: { contrast: 36, clarity: 12, blacks: -8 }, mtx: I3, sat: 0, mono: [.48, .44, .08],
    cm: [[0, 0], [.2, .12], [.5, .5], [.8, .89], [1, 1]], ts: [0, 0], th: [0, 0], fx: { grain: 52, grainSize: 44, grainRough: 70, vignette: -12 } },
  { id: 'selenium', legacy: true, fam: 'Mono', name: 'Selenium', tag: 'B&W toned', adj: { contrast: 16, shadows: 6 }, mtx: I3, sat: 0, mono: [.25, .60, .15],
    cm: [[0, .02], [.3, .27], [.75, .79], [1, .975]], ts: [0.006, -0.022], th: [0.006, 0.020], fx: { grain: 22, grainSize: 26, grainRough: 45 } },
  { id: 'amber', legacy: true, fam: 'Warm', name: 'Amberline', tag: 'warm print', adj: { contrast: 8, highlights: -12, shadows: 8, temp: 14, vibrance: 6 }, mtx: xt([.06, -.02], [.03, .02], [-.02, .08]), sat: .02,
    cm: [[0, .02], [.3, .29], [.75, .79], [1, .98]], cr: [[0, .01], [.5, .53], [1, 1]], cb: [[0, 0], [.5, .46], [1, .93]], ts: [0.010, 0.004], th: [0.004, 0.026], fx: { grain: 12, grainSize: 22, grainRough: 35, bloom: 8 } },
  // round 5: looks with a distinct sky and foliage response each (hsl bands: red, orange, yellow, green, aqua, blue, purple, magenta)
  { id: 'saturday', fam: 'Classic', name: 'Saturday 64', tag: 'rich colour', adj: { contrast: 14, highlights: -12, shadows: 4, vibrance: 6 }, mtx: xt([-.03, -.01], [-.02, -.02], [-.01, -.04]), sat: .02,
    hsl: [[2, 10, -4], [0, 0, 0], [-4, 6, -2], [-8, 10, -8], [0, 6, -4], [-4, 16, -8], [0, 0, 0], [0, 6, 0]],
    cm: [[0, 0], [.22, .19], [.5, .5], [.8, .84], [1, 1]], cb: [[0, .01], [.5, .49], [1, .98]], ts: [-0.004, -0.010], th: [0.004, 0.010], fx: { grain: 10, grainSize: 14, grainRough: 30, vignette: -12 } },
  { id: 'apricot', fam: 'Warm', name: 'Apricot 200', tag: 'soft warm', adj: { contrast: -4, highlights: -18, shadows: 12, exposure: 0.08, temp: 6 }, mtx: xt([.03, .0], [.02, .01], [.0, .05]), sat: -.04,
    hsl: [[0, 0, 0], [0, 4, 4], [-10, 8, 4], [-6, 8, 0], [-10, 10, 0], [-8, 10, -2], [0, 0, 0], [0, 0, 0]],
    cm: [[0, .03], [.3, .32], [.75, .78], [1, .975]], cr: [[0, .01], [.5, .52], [1, 1]], cb: [[0, .02], [.5, .47], [1, .94]], ts: [0.004, 0.002], th: [0.012, 0.016], fx: { grain: 10, grainSize: 22, grainRough: 30, bloom: 10 } },
  { id: 'nordlys', fam: 'Cool', name: 'Nordlys', tag: 'crisp cool', adj: { contrast: 10, highlights: -14, shadows: 6, temp: -8, vibrance: 6 }, mtx: I3, sat: 0,
    hsl: [[0, -4, 0], [0, 0, 0], [8, -14, 0], [14, 4, -6], [-6, 10, -4], [-8, 12, -8], [0, -6, 0], [0, -10, 0]],
    cm: [[0, .01], [.25, .22], [.75, .79], [1, 1]], cb: [[0, .02], [.5, .51], [1, 1]], ts: [-0.010, -0.014], th: [-0.002, -0.002], fx: { grain: 6, grainSize: 14, grainRough: 25 } },
  { id: 'paper', fam: 'Faded', name: 'Paper Moon', tag: 'pastel matte', adj: { contrast: -10, highlights: -16, shadows: 14, exposure: 0.06 }, mtx: xt([.03, .02], [.02, .02], [.02, .04]), sat: -.10,
    hsl: [[-4, -6, 2], [0, 0, 2], [6, -8, 2], [16, -18, 4], [0, -4, 2], [-6, -4, 6], [0, 0, 0], [-6, 0, 2]],
    cm: [[0, .08], [.3, .34], [.75, .78], [1, .965]], cr: [[0, 0], [.5, .51], [1, 1]], cg: [[0, .012], [.5, .5], [1, .985]], cb: [[0, .04], [.5, .5], [1, .97]], ts: [-0.016, -0.010], th: [0.010, 0.004], fx: { grain: 12, grainSize: 26, grainRough: 35, bloom: 8 } },
  { id: 'goldenhr', fam: 'Warm', name: 'Golden Hour', tag: 'late sun', adj: { contrast: 6, highlights: -20, shadows: 14, temp: 5, tint: 1, vibrance: 8 }, mtx: xt([.03, .0], [.02, .01], [.0, .04]), sat: .04,
    hsl: [[0, 4, 0], [0, 6, 2], [-6, 10, 2], [2, 6, -6], [-6, 12, -4], [-6, 24, -12], [0, 0, 0], [0, 0, 0]],
    cm: [[0, .03], [.25, .26], [.7, .75], [1, .975]], cr: [[0, .015], [.5, .54], [1, 1]], cb: [[0, 0], [.5, .465], [1, .93]], ts: [0.010, 0.008], th: [0.004, 0.014], fx: { grain: 8, grainSize: 18, grainRough: 30, bloom: 8, halation: 8 } },
  { id: 'sienna', fam: 'Warm', name: 'Sienna', tag: 'terracotta', adj: { contrast: 14, highlights: -10, temp: 4, vibrance: 2 }, mtx: xt([.06, .0], [.04, .01], [.01, .06]), sat: -.04,
    hsl: [[4, 12, -4], [0, 4, 0], [-6, 0, -4], [4, 6, -10], [0, 4, -6], [-4, 10, -10], [0, 0, 0], [0, 0, 0]],
    cm: [[0, .025], [.25, .22], [.75, .8], [1, .97]], cr: [[0, .02], [.45, .49], [1, 1]], cg: [[0, 0], [.5, .49], [1, .98]], cb: [[0, .01], [.5, .44], [1, .9]], ts: [0.018, 0.012], th: [0.006, 0.022], fx: { grain: 16, grainSize: 26, grainRough: 40, vignette: -10 } },
  { id: 'glacier', legacy: true, fam: 'Cool', name: 'Glacier', tag: 'clean cool', adj: { contrast: 10, highlights: -10, temp: -16, vibrance: 4, exposure: 0.05 }, mtx: xt([.02, .04], [.02, .02], [.04, .02]), sat: -.06,
    cm: [[0, .015], [.3, .29], [.75, .8], [1, 1]], cb: [[0, .025], [.5, .53], [1, 1]], cr: [[0, 0], [.5, .48], [1, .98]], ts: [-0.012, -0.010], th: [-0.006, -0.004], fx: { grain: 6, grainSize: 14, grainRough: 25 } },
  { id: 'nordic', legacy: true, fam: 'Cool', name: 'Fjord', tag: 'muted blue-green', adj: { contrast: -4, highlights: -18, shadows: 12, temp: -8, vibrance: -10 }, mtx: xt([.06, .04], [.03, .05], [.04, .06]), sat: -.22,
    cm: [[0, .05], [.3, .32], [.75, .77], [1, .96]], cg: [[0, .01], [.5, .51], [1, .99]], cb: [[0, .04], [.5, .51], [1, .97]], ts: [-0.016, -0.004], th: [-0.002, 0.006], fx: { grain: 14, grainSize: 24, grainRough: 40 } },
  { id: 'haze', legacy: true, fam: 'Cool', name: 'Overcast', tag: 'soft cool', adj: { contrast: -14, highlights: -16, shadows: 18, temp: -6, exposure: 0.1 }, mtx: xt([.05, .05], [.05, .05], [.05, .05]), sat: -.16,
    cm: [[0, .07], [.4, .43], [1, .96]], cb: [[0, .03], [1, .99]], ts: [-0.010, -0.008], th: [-0.002, 0.004], fx: { grain: 10, grainSize: 20, grainRough: 30, bloom: 10 } },
  { id: 'linen', legacy: true, fam: 'Faded', name: 'Linen', tag: 'airy matte', adj: { contrast: -18, highlights: -8, shadows: 22, exposure: 0.18, vibrance: -12, temp: 6 }, mtx: xt([.06, .05], [.05, .05], [.05, .07]), sat: -.2,
    cm: [[0, .11], [.35, .4], [.8, .83], [1, .97]], cr: [[0, .01], [1, 1]], cb: [[0, 0], [1, .95]], ts: [0.008, 0.004], th: [0.004, 0.014], fx: { grain: 10, grainSize: 22, grainRough: 30, bloom: 8 } },
  { id: 'tealhour', fam: 'Cinematic', name: 'Teal Hour', tag: 'teal and orange', adj: { contrast: 16, highlights: -14, shadows: 4, vibrance: 4 }, mtx: I3, sat: 0,
    hsl: [[8, 6, 0], [0, 4, 2], [-30, -30, -10], [40, -36, -12], [10, 14, -6], [-24, 6, -4], [0, -20, 0], [0, -10, 0]],
    cm: [[0, .015], [.25, .2], [.75, .8], [1, .98]], cb: [[0, .035], [.3, .32], [.7, .69], [1, .96]], ts: [-0.036, -0.022], th: [0.010, 0.024], fx: { grain: 12, grainSize: 24, grainRough: 40, vignette: -14, halation: 8 } },
  { id: 'dusk', legacy: true, fam: 'Night', name: 'Dusk Reel', tag: 'tungsten night', adj: { contrast: 12, highlights: -20, shadows: -4, temp: -18, tint: 6 }, mtx: xt([.04, .02], [.03, .05], [.02, .1]), sat: -.04,
    cm: [[0, .03], [.25, .2], [.7, .74], [1, .96]], cb: [[0, .06], [.4, .44], [1, .96]], cr: [[0, 0], [.6, .62], [1, 1]], ts: [-0.020, -0.026], th: [0.014, 0.020], fx: { grain: 30, grainSize: 36, grainRough: 50, halation: 40, bloom: 14, vignette: -18 } },
  { id: 'neon', fam: 'Night', name: 'Neon Rain', tag: 'night city', adj: { contrast: 22, highlights: -16, shadows: -6, blacks: -14, vibrance: 14 }, mtx: xt([.02, -.03], [.0, .03], [-.04, .04]), sat: .06,
    hsl: [[10, 10, 0], [-6, 0, 0], [0, -40, -10], [30, -30, -10], [0, 14, 0], [-10, 16, 4], [10, 18, 4], [8, 10, 0]],
    cm: [[0, 0], [.18, .1], [.6, .63], [1, .965]], cg: [[0, .012], [.35, .34], [1, .985]], cb: [[0, .045], [.3, .31], [1, .97]], ts: [-0.026, -0.016], th: [0.004, 0.004], fx: { grain: 18, grainSize: 30, grainRough: 45, halation: 35, bloom: 14, glow: 4, vignette: -16 } },
  { id: 'sodium', fam: 'Night', name: 'Sodium', tag: 'street light', adj: { contrast: 14, highlights: -22, blacks: -10, temp: 1 }, mtx: xt([.03, -.02], [.02, .02], [-.03, .04]), sat: -.02,
    hsl: [[0, 6, 0], [0, 8, 0], [-8, 10, 0], [20, -8, -14], [-10, 12, -8], [-10, 18, -14], [0, 0, 0], [0, 0, 0]],
    cm: [[0, 0], [.2, .14], [.7, .74], [1, .985]], cr: [[0, 0], [.5, .53], [1, 1]], cb: [[0, .03], [.4, .395], [1, .94]], ts: [-0.018, -0.020], th: [0.006, 0.010], fx: { grain: 26, grainSize: 36, grainRough: 55, halation: 25, bloom: 10, vignette: -20 } },
  { id: 'noir', fam: 'Mono', name: 'Noir', tag: 'hard mono', adj: { contrast: 48, clarity: 18, blacks: -16, highlights: -12 }, mtx: I3, sat: 0, mono: [.40, .50, .10],
    cm: [[0, 0], [.2, .08], [.5, .5], [.8, .92], [1, 1]], ts: [0, 0], th: [0, 0], fx: { grain: 30, grainSize: 30, grainRough: 60, vignette: -26 } }
];
const lookById = id => LOOKS.find(l => l.id === id) || LOOKS[0];
// each family's own signature, on top of each look's recipe, so that at full strength a Warm look is plainly warm, a Cool
// one plainly cool, Faded plainly lifted, Night plainly night, whatever the photo
const FAM_ADJ = { Warm: { temp: 10, tint: 2 }, Cool: { temp: -12, tint: -1, vibrance: 4 }, Faded: { blacks: 20, contrast: -12, saturation: -3 }, Cinematic: { contrast: 8, clarity: 4 }, Night: { exposure: -0.6, blacks: -8 } };
// and its colour: OKLab a/b added to the look's shadow and highlight tints (warm amber, cool blue, teal shadows with
// amber highlights, blue night shadows)
const FAM_TONE = { Warm: [0.012, 0.036], Cool: [-0.01, -0.036], Cinematic: [-0.042, -0.02], Night: [-0.004, -0.03] };
const lookTone = L => { const t = !L.mine && FAM_TONE[L.fam], s = L.ts || [0, 0], h = L.th || [0, 0]; return [[s[0], s[1], 0], [h[0], h[1], 0], t ? [t[0], t[1], 0] : [0, 0, 0]]; };

// effective scalar parameters = the viewer's sliders + look recipe * strength
function effective(P) {
  const L = lookById(P.look), a = P.look === 'none' ? 0 : P.lookAmt / 100, e = {};
  for (const k in DEF) if (typeof DEF[k] === 'number') e[k] = P[k];
  if (a > 0) {
    if (L.adj) for (const k in L.adj) { const r = rangeOf(k); e[k] = clamp(e[k] + L.adj[k] * a, r[0], r[1]); }
    const fa = !L.mine && FAM_ADJ[L.fam]; if (fa) for (const k in fa) { const r = rangeOf(k); e[k] = clamp(e[k] + fa[k] * a, r[0], r[1]); }
    if (L.fx) for (const k in L.fx) {
      if (k === 'grainSize' || k === 'grainRough') { if (P.grain === 0) e[k] = L.fx[k]; }
      else { const r = rangeOf(k); e[k] = clamp(e[k] + L.fx[k] * a, r[0], r[1]); }
    }
  }
  if (a > 0 && P.lookMood) moodInto(e, L, P.lookMood / 100);
  e._look = L; e._a = a; return e;
}
// steerable looks: a second axis per family, up = the first word, down = the second (the strength is the other axis)
const MOODS = {
  Classic: { up: 'Punchier', down: 'Softer', d: { contrast: 26, clarity: 10, vibrance: 10, highlights: -6, blacks: -8 } },
  Warm: { up: 'Warmer', down: 'Cooler', d: { temp: 20, tint: 3, vibrance: 4 } },
  Cool: { up: 'Colder', down: 'Milder', d: { temp: -18, tint: -2, contrast: 6 } },
  Faded: { up: 'More faded', down: 'Less faded', d: { blacks: 26, contrast: -16, saturation: -10 } },
  Cinematic: { up: 'Bolder', down: 'Subtler', d: { contrast: 16, vibrance: 16, clarity: 6 } },
  Night: { up: 'Brighter', down: 'Darker', d: { exposure: 0.35, shadows: 16, bloom: 14 } },
  Mono: { up: 'Harder', down: 'Softer', d: { contrast: 32, clarity: 14, blacks: -12 } },
  Mine: { up: 'Punchier', down: 'Softer', d: { contrast: 24, vibrance: 10, clarity: 8 } }
};
const moodOf = L => MOODS[L && L.fam] || MOODS.Mine;
function moodInto(e, L, m) { const M = moodOf(L).d; for (const k in M) { const r = rangeOf(k); e[k] = clamp(e[k] + M[k] * m, r[0], r[1]); } }

// ---- LUT: row 0 = whites/blacks + the viewer's curves, row 1 = the look's curves
const lutBuf = new Float32Array(LUT_N * 2 * 4);
let lutKey = '';
// the parametric tone curve: four regions bounded by three splits, each a smooth bump (Lightroom's model)
function paramCurve(P) {
  const a = [P.pcSh, P.pcDa, P.pcLi, P.pcHi].map(v => (v || 0) / 100);
  if (!a.some(v => v)) return x => x;
  const s1 = (P.pcS1 == null ? 25 : P.pcS1) / 100, s2 = (P.pcS2 == null ? 50 : P.pcS2) / 100, s3 = (P.pcS3 == null ? 75 : P.pcS3) / 100;
  const ed = [0, s1, s2, s3, 1];
  const bump = (x, l, r) => { if (x <= l || x >= r) return 0; const t = (x - l) / (r - l); return Math.sin(Math.PI * t) ** 1.5; };
  return x => { let y = x; for (let i = 0; i < 4; i++) { const l = i ? ed[i] - (ed[i] - ed[i - 1]) * 0.5 : 0, r = i < 3 ? ed[i + 1] + (ed[i + 2] - ed[i + 1]) * 0.5 : 1; y += a[i] * 0.16 * bump(x, l, r); } return clamp(y, 0, 1); };
}
function buildLut(P, e) {
  const st = S.cur && S.cur.stats, dk = st ? clamp((st.p50 - 0.06) / 0.22, 0.2, 1) : 1;   // night: a faded look keeps its blacks, so it does not turn to grey mud
  const key = JSON.stringify([P.curve, e.whites, e.blacks, P.look, dk, P.pcHi, P.pcLi, P.pcDa, P.pcSh, P.pcS1, P.pcS2, P.pcS3]);
  const pc = paramCurve(P);
  if (key === lutKey) return null; lutKey = key;
  const fm = splineEval(P.curve.rgb), fc = [splineEval(P.curve.r), splineEval(P.curve.g), splineEval(P.curve.b)];
  const wh = e.whites / 100, bl = e.blacks / 100, L = e._look;
  const one = [[0, 0], [1, 1]];
  const lm = splineEval(L.cm || one), lm0 = Math.max(0, splineEval(L.cm || one)(0)), lc = [splineEval(L.cr || one), splineEval(L.cg || one), splineEval(L.cb || one)];
  for (let i = 0; i < LUT_N; i++) {
    const x = i / (LUT_N - 1);
    let y = x + 0.25 * wh * x * x + 0.25 * bl * (1 - x) * (1 - x);
    y = fm(clamp(pc(clamp(y, 0, 1)), 0, 1));
    const ly = lm(x) - lm0 * (1 - dk) * (1 - x) * (1 - x);
    for (let c = 0; c < 3; c++) { lutBuf[i * 4 + c] = clamp(fc[c](clamp(y, 0, 1)), 0, 1); lutBuf[(LUT_N + i) * 4 + c] = clamp(lc[c](clamp(ly, 0, 1)), 0, 1); }
    lutBuf[i * 4 + 3] = 1; lutBuf[(LUT_N + i) * 4 + 3] = 1;
  }
  return lutBuf;
}

// ---- geometry --------------------------------------------------------------------
const m3mul = (a, b) => { const o = new Array(9); for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]; return o; };
const m3inv = m => { const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C; return [A / det, (c * h - b * i) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, (c * d - a * f) / det, C / det, (b * g - a * h) / det, (a * e - b * d) / det]; };
const m3ap = (m, x, y) => { const w = m[6] * x + m[7] * y + m[8]; return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w]; };
const m3gl = m => new Float32Array([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
const frameSize = (img, geo) => geo.rot % 2 ? [img.h, img.w] : [img.w, img.h];
// output uv (0..1, y down) -> source uv
function geoMatrix(img, geo, full) {
  const [fw, fh] = frameSize(img, geo), A = fw / fh, c = full ? [0, 0, 1, 1] : geo.crop;
  const th = geo.angle * Math.PI / 180, cs = Math.cos(th), sn = Math.sin(th);
  let M = [c[2], 0, c[0], 0, c[3], c[1], 0, 0, 1];
  M = m3mul([A, 0, -A / 2, 0, 1, -0.5, 0, 0, 1], M);
  M = m3mul([cs, -sn, 0, sn, cs, 0, 0, 0, 1], M);
  M = m3mul([1, 0, 0, 0, 1, 0, geo.perspH / 100 * 0.55 / A, geo.perspV / 100 * 0.55, 1], M);
  M = m3mul([1 / A, 0, 0.5, 0, 1, 0.5, 0, 0, 1], M);
  if (geo.flipH) M = m3mul([-1, 0, 1, 0, 1, 0, 0, 0, 1], M);
  if (geo.flipV) M = m3mul([1, 0, 0, 0, -1, 1, 0, 0, 1], M);
  const R = [[1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 1, 0, -1, 0, 1, 0, 0, 1], [-1, 0, 1, 0, -1, 1, 0, 0, 1], [0, -1, 1, 1, 0, 0, 0, 0, 1]][((geo.rot % 4) + 4) % 4];
  return m3mul(R, M);
}
function outSize(img, geo, full) {
  const [fw, fh] = frameSize(img, geo); const c = full ? [0, 0, 1, 1] : geo.crop;
  return [Math.max(8, Math.round(fw * c[2])), Math.max(8, Math.round(fh * c[3]))];
}
function cropInside(img, geo, crop) {
  const g = Object.assign({}, geo, { crop }); const M = geoMatrix(img, g), e = 1e-4;
  for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const s = m3ap(M, x, y); if (s[0] < -e || s[0] > 1 + e || s[1] < -e || s[1] > 1 + e) return false; }
  return true;
}
// shrink a crop about its centre until it sits inside the picture
function fitCrop(img, geo, base) {
  if (cropInside(img, geo, base)) return base.slice();
  const cx = base[0] + base[2] / 2, cy = base[1] + base[3] / 2; let lo = 0.02, hi = 1;
  for (let i = 0; i < 22; i++) { const k = (lo + hi) / 2; const c = [cx - base[2] * k / 2, cy - base[3] * k / 2, base[2] * k, base[3] * k]; if (cropInside(img, geo, c)) lo = k; else hi = k; }
  return [cx - base[2] * lo / 2, cy - base[3] * lo / 2, base[2] * lo, base[3] * lo];
}
const ASPECTS = [['orig', 'Original'], ['free', 'Free'], ['1:1', '1:1'], ['4:5', '4:5'], ['5:4', '5:4'], ['3:2', '3:2'], ['2:3', '2:3'], ['16:9', '16:9'], ['9:16', '9:16']];
function aspectValue(img, geo) { // desired crop width/height in pixels, or 0 for free
  const a = geo.aspect; if (a === 'free') return 0; const [fw, fh] = frameSize(img, geo);
  if (a === 'orig') return fw / fh; const [x, y] = a.split(':').map(Number); return x / y;
}

// ---- uniforms for one render ------------------------------------------------------
// o: {full (ignore crop), sel (mask index for overlay), scale, outSharp, seed}
function buildUniforms(img, P, o) {
  const e = effective(P), L = e._look, a = e._a, u = {};
  const geo = P.geo;
  { let GM = geoMatrix(img, geo, o.full); if (o.tile) GM = m3mul(GM, [o.tile[2], 0, o.tile[0], 0, o.tile[3], o.tile[1], 0, 0, 1]); u.H = m3gl(GM); }
  const [ow, oh] = outSize(img, geo, o.full); u.fullW = ow; u.fullH = oh; u.scale = o.scale;
  u.srcAspect = img.w / img.h;
  u.ca = e.ca / 100 * 0.014;
  u.nr = [e.nr / 100, e.nrColor / 100]; u.deband = (e.deband || 0) / 100; u.mot = (e.mottle || 0) / 100; u.moire = (e.moire || 0) / 100;
  u.moLocal = P.masks.some(m => m.on && m.adj && m.adj.moire > 0);
  u.light = [e.exposure, e.contrast / 100, e.highlights / 100, e.shadows / 100];
  u.wb = wbGain(e.temp / 100, e.tint / 100);
  u.detail = [e.texture / 100 * 0.9, e.clarity / 100 * 0.8, e.dehaze / 100, e.sharpen / 100 * 1.5];
  u.sharpRadius = e.sharpRadius; u.sharpMask = e.sharpMask / 100 * 0.5; u.sharpDetail = (e.sharpDetail == null ? 25 : e.sharpDetail) / 100;
  // the radius is in pixels of the original photo, so it has its true size in a full-resolution export
  u.sharpSig = Math.max(0.5, e.sharpRadius * o.scale * (img.w / Math.max(1, img.origW || img.w)) * (o.srcScale || 1));
  u.sharpOn = e.sharpen > 0 || P.masks.some(m => m.on !== false && m.adj && m.adj.sharpen);
  u.lens = [(e.lensDist || 0) / 100, (e.lensVig || 0) / 100, (e.defringeP || 0) / 100, (e.defringeG || 0) / 100];
  u.tile = o.tile || null; u.longPx = o.longPx || 0;
  u.hasTrans = !!(img.trans && GL && E.transFor === img.id + ':' + img.trans.k);
  u.air = img.stats ? img.stats.air : [0.9, 0.9, 0.9];
  u.sat = e.saturation / 100; u.vib = e.vibrance / 100;
  u.hsl = new Float32Array(24); { const Lh = e._a > 0 && e._look.hsl; P.hsl.forEach((b, i) => { for (let j = 0; j < 3; j++) u.hsl[i * 3 + j] = clamp(b[j] + (Lh ? Lh[i][j] * e._a : 0), -100, 100) / 100; }); }
  const gz = z => { const h = z[0] * Math.PI / 180, s = z[1] / 100 * 0.085; return [s * Math.cos(h), s * Math.sin(h), z[2] / 100]; };
  u.grS = gz(P.grade.sh); u.grM = gz(P.grade.mid); u.grH = gz(P.grade.hi); u.grBlend = P.grade.blend / 100; u.grBal = P.grade.balance / 100;
  u.lookM = m3gl(L.mtx || I3); u.lookAmt = a; u.lookMono = L.mono ? [L.mono[0], L.mono[1], L.mono[2], 1] : [0, 0, 0, 0];
  u.lookSat = L.sat || 0; { const t = lookTone(L); u.lookTS = t[0]; u.lookTH = t[1]; u.lookTM = t[2]; }
  u.vig = [e.vignette / 100, 0.15 + e.vigMid / 100 * 0.7, e.vigRound / 100, 0.04 + e.vigFeather / 100 * 0.5];
  u.grain = [e.grain / 100, 0.7 + e.grainSize / 100 * 2.8, e.grainRough / 100];
  u.halation = e.halation / 100; u.bloom = e.bloom / 100;
  u.dust = [e.dust / 100, 0, e.scratches / 100, 0]; u.leak = [e.leak / 100, e.leakType, e.leakRot * Math.PI / 180, e.leakMode]; u.fxSeed = e.fxSeed;
  u.diffuse = e.diffuse / 100; u.glowFx = e.glow / 100; u.tilt = [e.tilt / 100, e.tiltPos / 100, 0.04 + e.tiltWidth / 100 * 0.6, e.tiltAngle * Math.PI / 180]; u.motion = [e.motion / 100, e.motionAngle * Math.PI / 180];
  u.outSharp = o.outSharp || 0; u.seed = o.seed || 0;
  const n = Math.min(MAXM, P.masks.length);
  u.MA = new Float32Array(MAXM * 4); u.MB = new Float32Array(MAXM * 4); u.MC = new Float32Array(MAXM * 4);
  u.M1 = new Float32Array(MAXM * 4); u.M2 = new Float32Array(MAXM * 4); u.M3 = new Float32Array(MAXM * 4); u.M4 = new Float32Array(MAXM * 4); u.M5 = new Float32Array(MAXM * 4);
  u.nm = n; u.sel = o.sel == null ? -1 : o.sel;
  for (let i = 0; i < n; i++) {
    const m = P.masks[i], k = i * 4, raster = m.type === 'brush' || m.type === 'sky' || m.type === 'subject';
    const ty = raster ? 1 : m.type === 'linear' ? 2 : m.type === 'radial' ? 3 : m.type === 'lum' ? 4 : 5;
    const dead = !m.on || (raster && (!m.raster || o.noRaster));
    u.MA.set([dead ? 0 : ty, i, m.invert ? 1 : 0, m.opacity / 100], k);
    if (dead) { u.MA[k + 2] = 0; u.MA[k + 3] = 0; }
    if (ty === 2) u.MB.set([m.p0[0], m.p0[1], m.p1[0], m.p1[1]], k);
    else if (ty === 3) { u.MB.set([m.c[0], m.c[1], m.r[0], m.r[1]], k); u.MC.set([m.rot * Math.PI / 180, m.feather / 100, 0, 0], k); }
    else if (ty === 4) u.MB.set([m.lo / 100, m.hi / 100, 0.01 + m.smooth / 100 * 0.3, 0], k);
    else if (ty === 5) { u.MB.set([m.lab[0], m.lab[1], m.lab[2], 0], k); u.MC.set([0.03 + m.tol / 100 * 0.3, 0, 0, 0], k); }
    const A = m.layer != null ? ZERO_ADJ : m.adj;   // a layer's mask shapes the layer (js/layers.js), not the develop
    u.M1.set([A.exposure, A.contrast / 100, A.highlights / 100, A.shadows / 100], k);
    u.M2.set([A.temp / 100, A.tint / 100, A.saturation / 100, A.clarity / 100 * 0.8], k);
    u.M3.set([A.dehaze / 100, A.sharpen / 100 * 1.5, Math.max(0, A.blur || 0) / 100, (A.texture || 0) / 100], k);
    u.M4.set([(A.whites || 0) / 100, (A.blacks || 0) / 100, (A.hue || 0) / 100, Math.max(0, A.noise || 0) / 100], k);
    u.M5.set([Math.max(0, A.moire || 0) / 100, 0, 0, 0], k);
    u.MC[k + 3] = i > 0 ? ({ add: 1, sub: 2, int: 3 })[m.op] || 0 : 0;
  }
  const sp = P.spots || []; u.ns = Math.min(MAX_SPOTS, sp.length); u.SP = new Float32Array(MAX_SPOTS * 4); u.SS = new Float32Array(MAX_SPOTS * 4);
  for (let i = 0; i < u.ns; i++) { u.SP.set([sp[i].x, sp[i].y, sp[i].r, sp[i].c ? 1 : sp[i].g], i * 4); u.SS.set([sp[i].dx, sp[i].dy, sp[i].c ? 1 : 0, 0], i * 4); }
  u.layers = GL && P.layers && P.layers.length ? window.VignetteLayers.uniforms(P.layers, P.masks, u.srcAspect, o.layerTex || layerTex, m => !(isRaster(m) && (!m.raster || o.noRaster))) : [];
  u._e = e;
  return u;
}

// ---- image statistics on the small sRGB proxy -----------------------------------
function computeStats(px, w, h) {
  const n = w * h, hist = new Uint32Array(256); let sr = 0, sg = 0, sb = 0, sc = 0, nr = 0, ng = 0, nb = 0, nn = 0, nsky = 0, clip = 0;
  const dark = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    const y = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b); hist[y]++;
    dark[i] = Math.min(r, g, b);
    const lr = toLin(r / 255), lg = toLin(g / 255), lb = toLin(b / 255); sr += lr; sg += lg; sb += lb;
    const lab = oklab(lr, lg, lb), C = Math.hypot(lab[1], lab[2]); sc += C;
    // white balance evidence: only nearly grey pixels, mid tones, and never skin (skin is low chroma, warm and wrong to neutralise)
    if (C < 0.042 && y > 45 && y < 236) { let hd = Math.atan2(lab[2], lab[1]) * 180 / Math.PI; if (hd < 0) hd += 360; const skin = C > 0.016 && hd > 18 && hd < 88;
      if (!skin) { const w = 1 - C / 0.042; nr += invFilm(lr) * w; ng += invFilm(lg) * w; nb += invFilm(lb) * w; nn += w; if (i < n / 2 && lb > lr * 1.06) nsky += w; } }
    if (y >= 250) clip++;
  }
  const pct = p => { let acc = 0, t = n * p; for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= t) return i / 255; } return 1; };
  // airlight: mean colour of the haziest 0.5% (highest dark channel)
  const dh = new Uint32Array(256); for (let i = 0; i < n; i++) dh[dark[i]]++;
  let thr = 255, acc = 0; for (; thr > 0; thr--) { acc += dh[thr]; if (acc > n * 0.005) break; }
  let ar = 0, ag = 0, ab = 0, an = 0, dsum = 0;
  for (let i = 0; i < n; i++) { dsum += dark[i]; if (dark[i] >= thr) { ar += toLin(px[i * 4] / 255); ag += toLin(px[i * 4 + 1] / 255); ab += toLin(px[i * 4 + 2] / 255); an++; } }
  const air = an ? [ar / an, ag / an, ab / an].map(v => clamp(v, 0.35, 1)) : [0.9, 0.9, 0.9];
  let lo = 0, hi = 0; for (let i = 0; i < 40; i++) lo += hist[i]; for (let i = 216; i < 256; i++) hi += hist[i];
  let dmed = 0; acc = 0; for (let i = 0; i < 256; i++) { acc += dh[i]; if (acc >= n * 0.3) { dmed = i / 255; break; } }
  return { p01: pct(0.01), p10: pct(0.1), p50: pct(0.5), p90: pct(0.9), p99: pct(0.99), mean: [sr / n, sg / n, sb / n], chroma: sc / n,
    neutral: nn > n * 0.035 ? [nr / nn, ng / nn, nb / nn] : null, neutralFrac: nn / n, neutralSky: nn ? nsky / nn : 0, fracClip: clip / n, pCap: clip / n < 0.02 ? pct(Math.max(0.9, 0.985 - clip / n)) : pct(0.99), air, fracLo: lo / n, fracHi: hi / n, darkLow: dmed, hist };
}
// Full-resolution tails for Auto. The 320 px proxy averages a small blown highlight (a reflection, a lamp) or a
// small crushed black into its neighbours, so the proxy's brightest and darkest 1% and its clipped fraction can be
// wrong. Read once from the full source when Auto first needs them, then cached until the source changes.
const statsImg = new WeakMap(), tailCache = new WeakMap();
// Noise, measured on the full image (shrinking averages it away): Immerkær's 3x3 Laplacian estimator, robust (median)
// form, on 64 tiles spread over the frame, using only the flatter half of the pixels so edges and texture do not count.
// Returns the noise sigma in 8-bit levels for brightness and for colour, or null.
function noiseEst(px, w, h) {
  const T = Math.min(128, Math.floor(w / 8), Math.floor(h / 8)); if (T < 16) return null;
  const N = T * T, Y = new Float32Array(N), U = new Float32Array(N), V = new Float32Array(N);
  const M = 64 * (T - 4) * (T - 4), G = new Float32Array(M), CY = new Float32Array(M), CC = new Float32Array(M); let m = 0;
  const lp = (A, i) => A[i - T - 1] - 2 * A[i - T] + A[i - T + 1] - 2 * A[i - 1] + 4 * A[i] - 2 * A[i + 1] + A[i + T - 1] - 2 * A[i + T] + A[i + T + 1];
  const mean = j => (Y[j - T - 1] + Y[j - T] + Y[j - T + 1] + Y[j - 1] + Y[j] + Y[j + 1] + Y[j + T - 1] + Y[j + T] + Y[j + T + 1]) / 9;
  for (let ty = 0; ty < 8; ty++) for (let tx = 0; tx < 8; tx++) {
    const x0 = clamp(Math.floor((tx + 0.5) * w / 8 - T / 2), 0, w - T), y0 = clamp(Math.floor((ty + 0.5) * h / 8 - T / 2), 0, h - T);
    for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) { const k = ((y0 + y) * w + x0 + x) * 4, r = px[k], g = px[k + 1], b = px[k + 2], l = 0.2126 * r + 0.7152 * g + 0.0722 * b, i = y * T + x; Y[i] = l; U[i] = r - l; V[i] = b - l; }
    for (let y = 2; y < T - 2; y++) for (let x = 2; x < T - 2; x++) { const i = y * T + x;
      // structure from a difference of 3x3 means two pixels apart, so the flatness test does not pick out the quiet noise
      G[m] = Y[i] < 10 || Y[i] > 245 ? 1e9 : Math.abs(mean(i + 2) - mean(i - 2)) + Math.abs(mean(i + 2 * T) - mean(i - 2 * T));
      CY[m] = Math.abs(lp(Y, i)); const a = lp(U, i), c = lp(V, i); CC[m] = Math.sqrt((a * a + c * c) / 2); m++; }
  }
  const gh = new Uint32Array(1024); let cnt = 0; for (let i = 0; i < m; i++) if (G[i] < 1e8) { gh[Math.min(1023, (G[i] * 4) | 0)]++; cnt++; }
  if (cnt < 2000) return null;
  let acc = 0, thr = 0; for (; thr < 1023; thr++) { acc += gh[thr]; if (acc >= cnt * 0.5) break; }
  const hy = new Uint32Array(2048), hc = new Uint32Array(2048); let k2 = 0;
  for (let i = 0; i < m; i++) if (G[i] < (thr + 1) / 4) { hy[Math.min(2047, (CY[i] * 8) | 0)]++; hc[Math.min(2047, (CC[i] * 8) | 0)]++; k2++; }
  const med = hh => { let a = 0; for (let j = 0; j < 2048; j++) { a += hh[j]; if (a >= k2 / 2) return (j + 0.5) / 8; } return 256; };
  const K = 1 / (0.6745 * 6); return { y: med(hy) * K, c: med(hc) * K };
}
// Colour blotches: the wide, soft purple and green patches a camera leaves after its own noise reduction and JPEG
// compression. Pixel-to-pixel noise measures miss them, so this looks at colour at the blotch scale instead: chroma
// band-passed between about 0.4% and 1.2% of the long edge (on a copy near 1024 px), in the flattest 40% of the frame
// so real colour edges do not count. Returns the median blotch strength in 8-bit levels, or null.
function blotchEst(px, w, h) {
  const f = Math.max(1, Math.round(Math.max(w, h) / 1024)), sw = Math.floor(w / f), sh = Math.floor(h / f); if (sw < 64 || sh < 64) return null;
  const n = sw * sh, Y = new Float32Array(n), U = new Float32Array(n), V = new Float32Array(n), YY = new Float32Array(n), k = 1 / (f * f);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { let r = 0, g = 0, b = 0;
    for (let j = 0; j < f; j++) { let q = ((y * f + j) * w + x * f) * 4; for (let i = 0; i < f; i++, q += 4) { r += px[q]; g += px[q + 1]; b += px[q + 2]; } }
    r *= k; g *= k; b *= k; const l = 0.2126 * r + 0.7152 * g + 0.0722 * b, o = y * sw + x; Y[o] = l; YY[o] = l * l; U[o] = r - l; V[o] = b - l; }
  const L = Math.max(sw, sh), r1 = Math.max(1, Math.round(L * 0.004)), r2 = Math.max(2, Math.round(L * 0.012));
  const u1 = boxBlur(U, sw, sh, r1), u2 = boxBlur(U, sw, sh, r2), v1 = boxBlur(V, sw, sh, r1), v2 = boxBlur(V, sw, sh, r2), my = boxBlur(Y, sw, sh, r2), myy = boxBlur(YY, sw, sh, r2);
  const sd = new Float32Array(n), ok = new Uint8Array(n), sh2 = new Uint32Array(512); let cnt = 0;
  for (let i = 0; i < n; i++) if (my[i] > 12 && my[i] < 235) { ok[i] = 1; sd[i] = Math.sqrt(Math.max(0, myy[i] - my[i] * my[i])); sh2[Math.min(511, (sd[i] * 8) | 0)]++; cnt++; }
  if (cnt < 1000) return null;
  let acc = 0, t = 0; for (; t < 511; t++) { acc += sh2[t]; if (acc >= cnt * 0.4) break; }
  const lim = (t + 1) / 8, mh = new Uint32Array(1024); let m = 0;
  for (let i = 0; i < n; i++) if (ok[i] && sd[i] < lim) { const a = u1[i] - u2[i], b = v1[i] - v2[i]; mh[Math.min(1023, (Math.sqrt(a * a + b * b) * 64) | 0)]++; m++; }
  if (m < 500) return null;
  let a2 = 0; for (let j = 0; j < 1024; j++) { a2 += mh[j]; if (a2 >= m / 2) return (j + 0.5) / 64; } return 16;
}
// JPEG blockiness: the average brightness step across the 8-pixel grid against the steps inside the blocks, in flat-ish
// places. About 1.0 for a photo without visible blocks; 1.4 and up for a heavily compressed JPEG. Null without enough data.
function blockEst(px, w, h) {
  const sH = new Float64Array(8), nH = new Float64Array(8), sV = new Float64Array(8), nV = new Float64Array(8);
  const Y = k => 0.2126 * px[k] + 0.7152 * px[k + 1] + 0.0722 * px[k + 2];
  for (let y = 0; y < h; y += 2) { let k = y * w * 4, a = Y(k); for (let x = 0; x < w - 1; x++) { const b = Y(k + 4), d = Math.abs(b - a); if (d < 12) { sH[x & 7] += d; nH[x & 7]++; } a = b; k += 4; } }
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w; x += 2) { const k = (y * w + x) * 4, d = Math.abs(Y(k + w * 4) - Y(k)); if (d < 12) { sV[y & 7] += d; nV[y & 7]++; } }
  const r = (s, n) => { if (n[7] < 500) return null; let o = 0, c = 0; for (let i = 0; i < 7; i++) if (n[i]) { o += s[i] / n[i]; c++; } return c ? (s[7] / n[7]) / Math.max(1e-3, o / c) : null; };
  const a = r(sH, nH), b = r(sV, nV); return a == null || b == null ? null : (a + b) / 2;
}
// Impulse (salt-and-pepper) noise, on a sparse grid. r: the share of pixels that stand alone in some channel, with no
// 3x3 neighbour within 12 levels and far (5 robust sigmas, at least 40 levels) from the neighbours' median: about 0 to
// 0.05% on a clean photo, 0.2% and up with real impulse noise. Impulse noise is as often dark as bright, while spray,
// stars, glints and hot pixels are bright only, so r counts the rarer sign twice. It saturates near 7% because dense
// noise has noisy neighbours, so x adds the share of pure black or white pixels with at most 3 of 8 neighbours alike
// (a clipped sky or shadow has most of them alike): about the salt-and-pepper density. Null without enough data.
function impulseEst(px, w, h) {
  if (w < 16 || h < 16) return null;
  const st = Math.max(1, Math.round(Math.sqrt(w * h / 1.5e6))), v = new Int32Array(8), d = new Float64Array(8), w4 = w * 4;
  const OFF = [-w4 - 4, -w4, -w4 + 4, -4, 4, w4 - 4, w4, w4 + 4]; let n = 0, hi = 0, lo = 0, ext = 0;
  for (let y = 1; y < h - 1; y += st) for (let x = 1 + (y % st); x < w - 1; x += st) { const k = (y * w + x) * 4; n++; let hit = 0, ex = false;
    for (let c = 0; c < 3; c++) { const cv = px[k + c]; let near = false, same = 0;
      if (cv === 0 || cv === 255) { for (let j = 0; j < 8; j++) if (px[k + OFF[j] + c] === cv) same++; if (same <= 3) ex = true; }
      if (hit) continue;
      for (let j = 0; j < 8; j++) { const t = px[k + OFF[j] + c] - cv; if (t <= 12 && t >= -12) { near = true; break; } v[j] = px[k + OFF[j] + c]; }
      if (near) continue;
      v.sort(); const md = (v[3] + v[4]) / 2; for (let j = 0; j < 8; j++) d[j] = Math.abs(v[j] - md); d.sort();
      if (Math.abs(cv - md) > Math.max(40, 1.4826 * (d[3] + d[4]) / 2 * 5)) hit = cv > md ? 1 : -1; }
    if (hit > 0) hi++; else if (hit < 0) lo++; if (ex) ext++; }
  return n < 2000 ? null : { r: 2 * Math.min(hi, lo) / n, x: ext / n };   // twice the rarer sign: spray, stars and glints are all bright
}
// Stripes (row and column offsets, fixed-pattern noise): each line's mean step against the two lines beside it, in
// flat places, measured separately in eight segments along the line. A real stripe runs the whole line, so the
// segments agree; image content and random noise do not, so each segment's product with the others' average estimates
// the stripe variance alone, and a texture in only part of the frame leaves the segments outside it near nil. The 8-line JPEG grid is taken out first. Returns the offset spread in 8-bit levels for rows and for
// columns ({ r, c }): about 0 to 0.2 on a clean photo, 1 and up for visible banding. Null without enough data.
function stripeEst(px, w, h) {
  if (w < 64 || h < 64) return null;
  const Y = k => 0.2126 * px[k] + 0.7152 * px[k + 1] + 0.0722 * px[k + 2];
  const S = 8, acc = (lines, along) => ({ lines, along, sum: new Float64Array(lines * S), cnt: new Float64Array(lines * S) });
  const add = (o, l, a, y0, y1, y2) => { if (y1 < 6 || y1 > 249 || Math.abs(y2 - y0) > 24) return; const d = y1 - (y0 + y2) / 2; if (d > 24 || d < -24) return;
    const i = l * S + Math.min(S - 1, (a * S / o.along) | 0); o.sum[i] += d; o.cnt[i]++; };
  const R = acc(h, w), C = acc(w, h), sx = Math.max(1, Math.round(w / 1024)), sy = Math.max(1, Math.round(h / 1024)), w4 = w * 4;
  for (let y = 1; y < h - 1; y++) for (let x = 0; x < w; x += sx) { const k = (y * w + x) * 4; add(R, y, x, Y(k - w4), Y(k), Y(k + w4)); }   // rows: every row, a sample along it
  for (let y = 0; y < h; y += sy) { let k = (y * w + 1) * 4, a = Y(k - 4), b = Y(k); for (let x = 1; x < w - 1; x++, k += 4) { const c = Y(k + 4); add(C, x, y, a, b, c); a = b; b = c; } }   // columns, row by row
  const fin = o => {
    const { lines, sum, cnt } = o, m = new Float64Array(lines * S), ok = new Uint8Array(lines * S), ph = new Float64Array(8 * S), pn = new Float64Array(8 * S);
    for (let i = 0; i < lines * S; i++) if (cnt[i] >= 24) { ok[i] = 1; m[i] = sum[i] / cnt[i]; const q = ((i / S | 0) % 8) * S + i % S; ph[q] += m[i]; pn[q]++; }
    for (let i = 0; i < lines * S; i++) if (ok[i]) { const q = ((i / S | 0) % 8) * S + i % S; m[i] -= ph[q] / pn[q]; }
    // each segment's agreement with the others' average: a stripe runs the whole line, so every segment agrees; a
    // texture (grass, a fence) fills only part of the frame, so the segments outside it do not. The second lowest counts
    // and line to line: offsets are independent from one line to the next, so a line's step d = o - (o1 + o2) / 2
    // has 1.5 times their variance and minus 1 times it with the next line's step; a soft texture (rows of a crop, a
    // fence in fog) changes smoothly between lines and fails that second test. The smaller of the two counts
    const oth = new Float64Array(lines), oh = new Uint8Array(lines), cv = [];
    for (let a = 0; a < S; a++) { let p0 = 0, n0 = 0, p1 = 0, n1 = 0;
      for (let l = 0; l < lines; l++) { let o = 0, no = 0; for (let b = 0; b < S; b++) if (b !== a && ok[l * S + b]) { o += m[l * S + b]; no++; } oh[l] = no ? 1 : 0; oth[l] = no ? o / no : 0; }
      for (let l = 0; l < lines; l++) { const i = l * S + a; if (!ok[i]) continue; if (oh[l]) { p0 += m[i] * oth[l]; n0++; } if (l + 1 < lines && oh[l + 1]) { p1 += m[i] * oth[l + 1]; n1++; } }
      if (n0 >= 50 && n1 >= 50) cv.push(Math.min(p0 / n0 / 1.5, -p1 / n1)); }
    if (cv.length < 3) return null; cv.sort((a, b) => a - b);
    return Math.sqrt(Math.max(0, cv[1]));
  };
  const r = fin(R), c = fin(C);
  return r == null && c == null ? null : { r: r || 0, c: c || 0 };
}
function fullTails(st) {
  const img = statsImg.get(st); if (!img) return null;
  const key = GL ? img.src : img.bitmap; if (!key) return null;
  const c = tailCache.get(st); if (c && c.k === key) return c.t;
  let px, w, h;
  try {
    if (GL) { w = img.src.w; h = img.src.h || Math.round(img.src.w * img.h / img.w); px = E.readSource(img.src, w, h); }
    else { w = img.bitmap.width; h = img.bitmap.height; const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const x = cv.getContext('2d', { willReadFrequently: true }); x.drawImage(img.bitmap, 0, 0); px = x.getImageData(0, 0, w, h).data; }
  } catch (e) { return null; }
  if (!px || !w || !h || px.length < w * h * 4) return null;
  const n = w * h, hist = new Uint32Array(256); let clip = 0;
  for (let i = 0; i < n; i++) { const k = i * 4, y = Math.round(0.2126 * px[k] + 0.7152 * px[k + 1] + 0.0722 * px[k + 2]); hist[y]++; if (y >= 250) clip++; }
  const pct = p => { let acc = 0, t = n * p; for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= t) return i / 255; } return 1; };
  const fc = clip / n;
  const t = { p01: pct(0.01), p99: pct(0.99), fracClip: fc, pCap: fc < 0.02 ? pct(Math.max(0.9, 0.985 - fc)) : pct(0.99) };
  Object.assign(t, printPeaks(hist, n));
  try { const ns = noiseEst(px, w, h); if (ns) { t.noiseY = ns.y; t.noiseC = ns.c; } } catch (e) {}
  try { const bl = blotchEst(px, w, h); if (bl != null) t.blotch = bl; } catch (e) {}
  try { if (!(img.src && img.src.hdr) && Math.abs((img.origW || img.w) - img.w) <= 1) { const bk = blockEst(px, w, h); if (bk != null) t.block = bk; } } catch (e) {}   // the grid is only where it was saved: not after a resize, not in a RAW
  try { const im = impulseEst(px, w, h); if (im) { t.imp = im.r; t.impX = im.x; } } catch (e) {}
  if (GL && cpuReadable(img.src)) { const sc = screenFor(img, img.src, px, w, h); if (sc) t.screen = { pitch: sc.pitch, screens: sc.fund.length / 2, share: sc.share }; }
  try { const sp = stripeEst(px, w, h); if (sp) { t.stripeR = sp.r; t.stripeC = sp.c; } } catch (e) {}
  if (img.exif && img.exif.iso) t.iso = img.exif.iso;
  if (img.exif && img.exif.raw) t.raw = true;
  tailCache.set(st, { k: key, t }); return t;
}
// A print (a scanned page, magazine page, poster, a product on white): white paper and black ink are its full range,
// with no detail to recover in either, so Auto maps the paper to white and the ink to black instead of keeping the
// photo's highlight headroom. Seen as two narrow peaks, white and black. On test pages the paper peak is 0.63 to 1
// narrow and a dark ink peak (under 64) holds 63 to 89% of everything under 80. A photo as shot has a spread bright
// end (0.4 to 0.75), and one pushed a stop or two over piles its clipped sky or skin at 255 just as narrowly, but its
// darks spread: 11 to 47% of them sit at its darkest peak, so the ink decides. And the paper is the page: its peak outweighs the ink's (a dark frame or UI background with a clipped highlight is not a page). Returns the paper and ink levels to
// stretch to, or null for a photo
function printRange(st) { const ft = fullTails(st); return printLevels(ft ? Object.assign({}, st, ft) : st); }
// a print's two peaks in a 256-bin luminance histogram of n pixels. paper: the brightest peak (from 200 up), its share
// within 4 levels and how narrow it is (that share over the share within 12 levels). ink: the darkest peak (under 80),
// its share within 6 levels, and how much of everything under 80 that is. mid: the share from 64 to just under the paper
function printPeaks(hist, n) {
  let m = 200; for (let i = 201; i < 256; i++) if (hist[i] > hist[m]) m = i; let a = 0, b = 0;
  for (let i = m - 12; i <= Math.min(255, m + 12); i++) { b += hist[i]; if (i >= m - 4 && i <= m + 4) a += hist[i]; }
  let k = 0; for (let i = 1; i < 80; i++) if (hist[i] > hist[k]) k = i;
  let d = 0, kp = 0, mid = 0; for (let i = 0; i < 80; i++) { d += hist[i]; if (i >= k - 6 && i <= k + 6) kp += hist[i]; }
  for (let i = 64; i < m - 24; i++) mid += hist[i];
  return { paperY: m / 255, paper: a / n, paperFlat: b ? a / b : 0, inkY: k / 255, ink: kp / n, inkFlat: d ? kp / d : 0, mid: mid / n };
}
function printLevels(st) {
  if (st.paper == null || st.inkY == null) return null;
  const ok = st.paperY >= 0.82 && st.paper >= 0.15 && st.paperFlat >= 0.6 && st.inkY <= 0.25 && st.ink >= 0.03 && st.inkFlat >= 0.55 && st.mid <= 0.4 && st.paper >= st.ink;
  // the peaks' centres, two levels in, so the paper's grain lands on white and the ink's on black
  return ok ? { white: Math.max(st.paperY - 2 / 255, 0.5), black: Math.min(st.inkY + 2 / 255, 0.3) } : null;
}
// Whites and Blacks for a print's levels (printLevels). They bend the display curve as y = x + a x^2 + b (1 - x)^2
// (a = whites / 400, 0 to 0.25; b = blacks / 400, -0.25 to 0): the a and b that put the paper at 1 and the ink at 0,
// with the other tone sliders at 0. Greyish ink needs more than Blacks has (with the paper near white, ink over about
// 0.17 cannot reach 0): Blacks then stops at its end and Whites is solved again with it there, so the paper still lands
// on white (and the same the other way, for a grey paper). black: whether the ink reaches black
function printTone(pr) {
  const W = pr.white, K = pr.black, det = W * W * (1 - K) * (1 - K) - K * K * (1 - W) * (1 - W);
  let a = ((1 - W) * (1 - K) * (1 - K) + K * (1 - W) * (1 - W)) / det, b = (-K * W * W - K * K * (1 - W)) / det;
  if (b < -0.25) { b = -0.25; a = (1 - W - b * (1 - W) * (1 - W)) / (W * W); }
  if (a > 0.25) { a = 0.25; b = Math.max(-0.25, -(K + a * K * K) / ((1 - K) * (1 - K))); }
  const whites = Math.round(clamp(a * 400, 0, 100)), blacks = Math.round(clamp(b * 400, -100, 0));
  return { whites, blacks, black: K + whites / 400 * K * K + blacks / 400 * (1 - K) * (1 - K) <= 1.5 / 255 };
}
// Auto: a tone and colour starting point from the statistics alone
function autoParams(st) {
  const o = {};
  { const ft = fullTails(st); if (ft) st = Object.assign({}, st, ft); }   // the tails from the full image, the rest from the proxy
  const sh = (v, e) => toSRGB(film(invFilm(toLin(v)) * Math.pow(2, e)));
  // exposure: put the middle near 47%, but never push the brightest 1% past about 93% (a window, a sky)
  // a veiled (hazy) frame is bright because of the veil: dehaze and blacks fix it, exposure should barely drop
  const hazy = (st.p90 - st.p10) < 0.42 && st.darkLow > 0.24;
  let ev = clamp(Math.log2(toLin(0.47) / Math.max(1e-3, toLin(st.p50))) * 0.6, hazy ? -0.2 : -1.5, 1.5);
  // the cap ignores a small clipped specular (the sun, a lamp): under 2% of the frame it uses the brightest tone below it
  const cap = st.pCap != null ? st.pCap : st.p99;
  for (let k = 0; k < 24 && ev > 0 && sh(cap, ev) > 0.93; k++) ev -= 0.05;
  // a bright frame whose highlights hold is high key by choice (a pale wall, snow, a white studio): pull it down only
  // as far as the brightest tones need, plus a touch, instead of dragging the middle to 47%
  if (ev < 0 && !hazy) { let need = 0; for (let k = 0; k < 30 && sh(cap, need) > 0.95; k++) need -= 0.05; ev = Math.max(ev, need - 0.15); }
  // a print: the photo rules (keep the brightest tones under 95%, recover highlights and shadows, soften a wide range)
  // would only grey the paper and lift the ink. Exposure stays at 0 so the tones reach Whites and Blacks unchanged
  const pr = printRange(st), print = !!pr;
  if (print) ev = 0;
  ev = Math.round(ev * 20) / 20; o.exposure = ev;
  const p99 = sh(st.p99, ev), p01 = sh(st.p01, ev), p10 = sh(st.p10, ev), p90 = sh(st.p90, ev);
  const lowKeyLift = Math.max(0, Math.log2(toLin(0.47) / Math.max(1e-3, toLin(st.p50))) * 0.6 - ev); // light the exposure could not give
  o.whites = Math.round(clamp((0.955 - p99) / 0.25 * 70, -30, 40));
  o.blacks = Math.round(clamp(-(p01 - 0.025) / 0.25 * 80, hazy ? -18 : -30, 20));   // dehaze does the heavy lifting on a veiled frame; blacks never crush foliage
  o.highlights = Math.round(-clamp((p99 - 0.88) * 300 + st.fracHi * 160 + Math.max(0, ev) * 18, 0, 70));
  o.shadows = Math.round(clamp(st.fracLo * 80 + (0.2 - p10) * 110 + lowKeyLift * 40, 0, 65));
  o.contrast = Math.round(clamp((0.56 - (p90 - p10)) * 80, -5, 28));
  // Whites and Blacks put the paper on white and the ink on black (as far as they reach: printTone)
  if (print) { const tn = printTone(pr); o.whites = tn.whites; o.blacks = tn.blacks; o.highlights = 0; o.shadows = 0; o.contrast = 0; }
  o.vibrance = Math.round(clamp((0.075 - st.chroma) * 400, 0, 24));
  // dehaze only for a frame that is really flat and veiled: a lifted dark channel and a narrow tonal range
  const flat = (st.p90 - st.p10) < 0.42 && st.darkLow > 0.24;
  o.dehaze = flat ? Math.round(clamp((st.darkLow - 0.22) * 150, 0, 30)) : 0;
  o.temp = 0; o.tint = 0;
  if (st.neutral) {
    const [R, G, B] = st.neutral, t = (Math.log2(B) - Math.log2(R)) / 1.2, ti = 2 * (Math.log2(G) - Math.log2(R) - 0.5 * t);
    const conf = clamp((st.neutralFrac - 0.035) / 0.12, 0.3, 1) * 0.85;   // more grey evidence, more correction
    let T = t * 100 * conf, Ti = ti * 100 * conf;
    if (Math.hypot(T, Ti) < 2.5) T = Ti = 0;                               // dead zone: a neutral photo stays untouched
    if (st.neutralSky > 0.5 || (hazy && T > 0)) T = Ti = 0;                // the grey evidence is blue haze or sky in the top half: that blue is the light, not a cast
    o.temp = Math.round(clamp(T, -40, 40)); o.tint = Math.round(clamp(Ti, -25, 25));
  }
  // noise reduction, only when the full image shows real noise. Brightening (exposure, shadows) makes noise more
  // visible, so it counts; a low ISO says that apparent "noise" is more likely fine texture. Colour noise is removed
  // more firmly than brightness noise, which turns plastic when overdone.
  const lift = Math.pow(2, 0.45 * Math.max(0, ev)) * (1 + o.shadows / 250);
  if (st.noiseY != null) {
    let sy = st.noiseY * lift, sc = st.noiseC * lift;
    if (st.iso && st.iso <= 200) { sy *= 0.6; sc *= 0.7; }
    o.nr = sy < 1.6 ? 0 : Math.round(clamp((2.5 * sy / 255 - 0.012) / 0.10 * 100, 0, 45));
    o.nrColor = sc < 1.2 ? 0 : Math.round(clamp((sc - 1.2) * 14, 0, 60));
  }
  // wide colour blotches drive the same Colour slider (it runs the wide filter too); the stronger of the two wins.
  // A clean photo measures about 0.0 to 0.3, heavy fine noise about 0.5, a blotchy phone JPEG about 1.0
  if (st.blotch != null) { const nb = Math.round(clamp((st.blotch * lift - 0.45) * 70, 0, 60)); o.nrColor = Math.max(o.nrColor || 0, nb); }
  // JPEG blocks: clean-up in proportion to how much stronger the steps on the 8-pixel grid are than those inside the blocks
  if (st.block != null) o.deblock = Math.round(clamp((st.block - 1.1) * 100, 0, 60));
  // impulse (salt and pepper): only when the photo really has it, since a clean photo measures about 0.02% isolated
  // pixels; dense noise (a fifth of the pixels and more) needs the 5x5 window, whose median outvotes noisy neighbours
  // a print's halftone screen is full of lone dots, so impulse noise is not looked for there (the tool is there by hand)
  // a halftone screen (a printed picture, scanned): descreen. Its dots also read as noise, specks and JPEG blocks, which
  // are not looked for then (the tools are there by hand)
  const screen = !!st.screen; if (screen) { o.descreen = 60; delete o.nr; delete o.nrColor; delete o.deblock; }
  if (!print && !screen && st.imp != null && st.imp >= 0.0015) { const D = Math.max(st.imp, st.imp > 0.01 ? st.impX : 0); o.impulse = D < 0.02 ? 45 : 55; o.impulseWin = D > 0.2 ? 5 : 3; }
  // stripes and banding: line offsets as they will look after the brightening; a clean photo measures under about 0.1
  // levels, banding starts to show near 0.5. Both directions when the weaker is at least 60% of the stronger
  if (st.stripeR != null) { const r = st.stripeR * lift, c = st.stripeC * lift, A = Math.max(r, c);
    if (A >= 0.5) { o.stripes = Math.round(clamp(25 + 20 * A, 30, 70)); o.stripeDir = Math.min(r, c) >= 0.6 * A ? 0 : r > c ? 1 : 2; } }
  // a RAW file has had no sharpening in the camera: a modest capture sharpen, masked off the flat areas so noise stays put
  if (st.raw) { o.sharpen = 30; o.sharpMask = 25; }
  o.clarity = 0; o.texture = 0;
  return o;
}
// ---- automatic masks, computed on the proxy --------------------------------------
function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) { let s = 0; const o = y * w;
    for (let x = -r; x <= r; x++) s += src[o + clamp(x, 0, w - 1)];
    for (let x = 0; x < w; x++) { tmp[o + x] = s / (2 * r + 1); s += src[o + clamp(x + r + 1, 0, w - 1)] - src[o + clamp(x - r, 0, w - 1)]; } }
  for (let x = 0; x < w; x++) { let s = 0;
    for (let y = -r; y <= r; y++) s += tmp[clamp(y, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) { out[y * w + x] = s / (2 * r + 1); s += tmp[clamp(y + r + 1, 0, h - 1) * w + x] - tmp[clamp(y - r, 0, h - 1) * w + x]; } }
  return out;
}
// guided filter (He et al.): refine a rough mask so its edges follow the image's
function guided(I, p, w, h, r, eps) {
  const n = w * h, Ip = new Float32Array(n), II = new Float32Array(n);
  for (let i = 0; i < n; i++) { Ip[i] = I[i] * p[i]; II[i] = I[i] * I[i]; }
  const mI = boxBlur(I, w, h, r), mp = boxBlur(p, w, h, r), mIp = boxBlur(Ip, w, h, r), mII = boxBlur(II, w, h, r);
  const a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) { const v = mII[i] - mI[i] * mI[i]; a[i] = (mIp[i] - mI[i] * mp[i]) / (v + eps); b[i] = mp[i] - a[i] * mI[i]; }
  const ma = boxBlur(a, w, h, r), mb = boxBlur(b, w, h, r), q = new Float32Array(n);
  for (let i = 0; i < n; i++) q[i] = clamp(ma[i] * I[i] + mb[i], 0, 1);
  return q;
}
function proxyPlanes(img) {
  const { px, w, h } = img.proxy, n = w * h, Y = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n), L = new Float32Array(n);
  for (let i = 0; i < n; i++) { const lab = oklab(toLin(px[i * 4] / 255), toLin(px[i * 4 + 1] / 255), toLin(px[i * 4 + 2] / 255)); L[i] = lab[0]; A[i] = lab[1]; B[i] = lab[2]; Y[i] = (0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) / 255; }
  return { Y, L, A, B, w, h };
}
function upsampleMask(q, w, h) {
  const out = new Uint8Array(MASK_RES * MASK_RES);
  for (let y = 0; y < MASK_RES; y++) { const fy = (y + 0.5) / MASK_RES * h - 0.5, y0 = clamp(Math.floor(fy), 0, h - 1), y1 = Math.min(h - 1, y0 + 1), ty = clamp(fy - y0, 0, 1);
    for (let x = 0; x < MASK_RES; x++) { const fx = (x + 0.5) / MASK_RES * w - 0.5, x0 = clamp(Math.floor(fx), 0, w - 1), x1 = Math.min(w - 1, x0 + 1), tx = clamp(fx - x0, 0, 1);
      const v = (q[y0 * w + x0] * (1 - tx) + q[y0 * w + x1] * tx) * (1 - ty) + (q[y1 * w + x0] * (1 - tx) + q[y1 * w + x1] * tx) * ty;
      out[y * MASK_RES + x] = Math.round(clamp(v, 0, 1) * 255); } }
  return out;
}
// Sky: grow from the top edge through smooth, similar-coloured, low-texture pixels
// Subject: colour contrast against the frame's border + centre prior + local sharpness
function subjectMask(img, o) {
  const { Y, L, A, B, w, h } = proxyPlanes(img), n = w * h;
  // three border colour clusters (k-means on the outer 8%)
  const bw = Math.max(2, Math.round(Math.min(w, h) * 0.08)), bs = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < bw || x >= w - bw || y < bw) bs.push(y * w + x);   // not the bottom edge: subjects usually run off it
  let cen = [bs[0], bs[(bs.length / 3) | 0], bs[(2 * bs.length / 3) | 0]].map(i => [L[i], A[i], B[i]]);
  for (let it = 0; it < 8; it++) { const acc = cen.map(() => [0, 0, 0, 0]);
    for (const i of bs) { let bk = 0, bd = 1e9; for (let k = 0; k < 3; k++) { const d = (L[i] - cen[k][0]) ** 2 + (A[i] - cen[k][1]) ** 2 * 4 + (B[i] - cen[k][2]) ** 2 * 4; if (d < bd) { bd = d; bk = k; } } acc[bk][0] += L[i]; acc[bk][1] += A[i]; acc[bk][2] += B[i]; acc[bk][3]++; }
    cen = acc.map((a, k) => a[3] ? [a[0] / a[3], a[1] / a[3], a[2] / a[3]] : cen[k]); }
  const grad = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; grad[i] = Math.abs(Y[i + 1] - Y[i - 1]) + Math.abs(Y[i + w] - Y[i - w]); }
  const focus = boxBlur(grad, w, h, Math.max(3, Math.round(w / 40)));
  let fmax = 1e-6; for (let i = 0; i < n; i++) fmax = Math.max(fmax, focus[i]);
  const s = new Float32Array(n); let smax = 1e-6;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; let bd = 1e9;
    for (let k = 0; k < 3; k++) bd = Math.min(bd, Math.sqrt((L[i] - cen[k][0]) ** 2 * 0.6 + (A[i] - cen[k][1]) ** 2 * 4 + (B[i] - cen[k][2]) ** 2 * 4));
    const dx = (x / w - 0.5) / 0.42, dy = (y / h - 0.55) / 0.5, prior = Math.exp(-(dx * dx + dy * dy) * 0.9);
    s[i] = (bd * 0.75 + focus[i] / fmax * 0.12) * (0.35 + 0.65 * prior) * (1 - 0.92 * clamp((Y[i] - 0.88) / 0.09, 0, 1)); smax = Math.max(smax, s[i]); }   // a blown window or sky is light, not a subject
  // Otsu threshold on the saliency
  const hs = new Float32Array(64); for (let i = 0; i < n; i++) hs[Math.min(63, (s[i] / smax * 64) | 0)]++;
  let best = 0, bt = 20, sumAll = 0; for (let i = 0; i < 64; i++) sumAll += i * hs[i];
  let wB = 0, sumB = 0; for (let t = 0; t < 64; t++) { wB += hs[t]; if (!wB) continue; const wF = n - wB; if (!wF) break; sumB += t * hs[t]; const mB = sumB / wB, mF = (sumAll - sumB) / wF, v = wB * wF * (mB - mF) * (mB - mF); if (v > best) { best = v; bt = t; } }
  const thr = (bt + 0.5) / 64 * smax * 0.9, bin = new Float32Array(n);
  for (let i = 0; i < n; i++) bin[i] = s[i] > thr ? 1 : 0;
  const sm = boxBlur(boxBlur(bin, w, h, 2), w, h, 2); for (let i = 0; i < n; i++) sm[i] = sm[i] > 0.45 ? 1 : 0;
  keepLargest(sm, w, h);
  if (!(o && o.raw)) subjectRefine(sm, { Y, L, A, B, w, h }, img);
  let g = guided(Y, boxBlur(sm, w, h, 1), w, h, Math.max(3, Math.round(w / 56)), 0.0006);
  for (let i = 0; i < n; i++) g[i] = clamp((g[i] - 0.3) / 0.4, 0, 1);
  g = finishMask(Y, g, w, h, o);
  let cover = 0, ys = 0; for (let i = 0; i < n; i++) { cover += g[i]; ys += g[i] * Y[i]; }
  return { raster: upsampleMask(g, w, h), cover: cover / n, ym: cover > 0 ? ys / cover : 0.5 };
}
// The first guess above (colour against the border) misses whatever is coloured like the background: a pale face
// against a pale wall, a grey jacket that also runs off the frame's sides. A GrabCut-style pass mends it: colour models
// of the subject (the guess) and of the background (the top and the upper sides, which a subject seldom fills), and each
// pixel joins the model it is closer to, smoothed; then skin (faces, hands) joins the subject, the largest blob is kept
// and holes inside it (eyes, a mouth, a neck between hair and collar) are filled. sm: 0/1 on the proxy grid, changed in place.
function subjectRefine(sm, pl, img) {
  const { L, A, B, w, h } = pl, n = w * h, d2 = (i, c) => (L[i] - c[0]) ** 2 * 0.6 + (A[i] - c[1]) ** 2 * 4 + (B[i] - c[2]) ** 2 * 4;
  const kmeans = (idx, k) => { if (idx.length < k * 4) return null; let cen = Array.from({ length: k }, (_, j) => { const i = idx[Math.floor((j + 0.5) / k * idx.length)]; return [L[i], A[i], B[i]]; });
    for (let it = 0; it < 8; it++) { const acc = cen.map(() => [0, 0, 0, 0]); for (const i of idx) { let bk = 0, bd = 1e9; for (let j = 0; j < k; j++) { const d = d2(i, cen[j]); if (d < bd) { bd = d; bk = j; } } const a = acc[bk]; a[0] += L[i]; a[1] += A[i]; a[2] += B[i]; a[3]++; }
      cen = acc.map((a, j) => a[3] ? [a[0] / a[3], a[1] / a[3], a[2] / a[3]] : cen[j]); }
    return cen; };
  const near = (i, cen) => { let bd = 1e9; for (const c of cen) bd = Math.min(bd, d2(i, c)); return Math.sqrt(bd); };
  const bw = Math.max(2, Math.round(Math.min(w, h) * 0.06)), bgIdx = [];
  for (let y = 0; y < h * 0.6; y++) for (let x = 0; x < w; x++) if ((y < bw || x < bw || x >= w - bw) && !sm[y * w + x]) bgIdx.push(y * w + x);
  // the subject may only grow to about a tenth of the frame beyond the first guess
  const reach = boxBlur(boxBlur(sm, w, h, Math.max(2, Math.round(Math.max(w, h) / 20))), w, h, Math.max(2, Math.round(Math.max(w, h) / 20)));
  for (let i = 0; i < n; i += 3) if (reach[i] < 0.005) bgIdx.push(i);   // and whatever lies well away from it
  const bgC = kmeans(bgIdx, 6); if (!bgC) return;
  const before = sm.slice(); let cover0 = 0; for (let i = 0; i < n; i++) cover0 += sm[i];
  for (let pass = 0; pass < 2; pass++) {
    const fgIdx = []; for (let i = 0; i < n; i += 2) if (sm[i]) fgIdx.push(i);
    const fgC = kmeans(fgIdx, 6); if (!fgC) return;
    const p = new Float32Array(n); for (let i = 0; i < n; i++) { const f = near(i, fgC), b = near(i, bgC); p[i] = b / (f + b + 1e-6); }
    const ps = boxBlur(p, w, h, 2); for (let i = 0; i < n; i++) sm[i] = ps[i] > 0.5 && reach[i] > 0.02 ? 1 : 0;
  }
  // skin: the face and hands of a person, whatever the background
  const sk = skinMask(img).raster; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (reach[y * w + x] > 0.02 && sk[Math.floor((y + 0.5) / h * MASK_RES) * MASK_RES + Math.floor((x + 0.5) / w * MASK_RES)] > 127) sm[y * w + x] = 1;
  const cl = boxBlur(boxBlur(sm, w, h, 1), w, h, 1); for (let i = 0; i < n; i++) sm[i] = cl[i] > 0.5 ? 1 : 0;
  keepLargest(sm, w, h);
  // fill holes: background that cannot be reached from the frame's edges
  const seen = new Uint8Array(n), q = new Int32Array(n); let qt = 0;
  for (let x = 0; x < w; x++) for (const i of [x, (h - 1) * w + x]) if (!sm[i] && !seen[i]) { seen[i] = 1; q[qt++] = i; }
  for (let y = 0; y < h; y++) for (const i of [y * w, y * w + w - 1]) if (!sm[i] && !seen[i]) { seen[i] = 1; q[qt++] = i; }
  for (let qh = 0; qh < qt; qh++) { const i = q[qh], x = i % w; for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < n && !sm[j] && !seen[j]) { seen[j] = 1; q[qt++] = j; } }
  let cover = 0; for (let i = 0; i < n; i++) { if (!sm[i] && !seen[i]) sm[i] = 1; cover += sm[i]; }
  // a refinement that swallows most of the frame has lost the subject: keep the first guess
  if (cover > n * 0.85 || cover < cover0 * 0.4) sm.set(before);
}
const ZERO_ADJ = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, temp: 0, tint: 0, hue: 0, saturation: 0, texture: 0, clarity: 0, dehaze: 0, sharpen: 0, noise: 0, moire: 0, blur: 0 };
const newAdj = () => ({ exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, temp: 0, tint: 0, hue: 0, saturation: 0, texture: 0, clarity: 0, dehaze: 0, sharpen: 0, noise: 0, moire: 0, blur: 0 });
const MASK_TYPES = { brush: 'Brush', linear: 'Linear gradient', radial: 'Radial gradient', sky: 'Sky', subject: 'Subject', lum: 'Luminance range', color: 'Colour range' };
let maskSeq = 1;
function newMask(type, extra) {
  const m = { id: maskSeq++, type, name: MASK_TYPES[type], on: true, invert: false, opacity: 100, adj: newAdj() };
  if (type === 'linear') { m.p0 = [0.5, 0.2]; m.p1 = [0.5, 0.55]; }
  if (type === 'radial') { m.c = [0.5, 0.5]; m.r = [0.3, 0.3]; m.rot = 0; m.feather = 55; }
  if (type === 'sky' || type === 'subject') m.feather = 15;
  if (type === 'lum') { m.lo = 60; m.hi = 100; m.smooth = 30; }
  if (type === 'color') { m.lab = [0.6, 0, 0]; m.tol = 30; }
  return Object.assign(m, extra || {});
}

// ---- recipe <-> share hash ---------------------------------------------------------
const B62 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
function b62enc(bytes) {
  let out = ''; for (let i = 0; i < bytes.length; i += 4) {
    const n = Math.min(4, bytes.length - i); let v = 0; for (let k = 0; k < n; k++) v = v * 256 + bytes[i + k];
    const len = [0, 2, 3, 5, 6][n]; let s = ''; for (let k = 0; k < len; k++) { s = B62[v % 62] + s; v = Math.floor(v / 62); } out += s;
  } return out;
}
function b62dec(str) {
  const out = []; for (let i = 0; i < str.length; i += 6) {
    const chunk = str.slice(i, i + 6); const n = [0, 0, 1, 2, 0, 3, 4][chunk.length]; if (!n) throw new Error('bad length');
    let v = 0; for (const ch of chunk) { const d = B62.indexOf(ch); if (d < 0) throw new Error('bad char'); v = v * 62 + d; }
    const b = []; for (let k = 0; k < n; k++) { b.unshift(v % 256); v = Math.floor(v / 256); } out.push(...b);
  } return new Uint8Array(out);
}
const rnd = v => Math.round(v * 1000) / 1000;
function recipeDiff(P) { // only what differs from the defaults; painted masks, image layers and their masks are left out (a link cannot carry the pictures)
  const d = {}, lm = window.VignetteLayers.maskIndices(P.masks);
  for (const k in DEF) {
    if (k === 'masks' || k === 'layers') continue;
    if (JSON.stringify(P[k]) !== JSON.stringify(DEF[k])) d[k] = P[k];
  }
  const ms = P.masks.filter((m, i) => m.type !== 'brush' && !lm.has(i)).map(m => { const c = JSON.parse(JSON.stringify(m, (k, v) => k === 'raster' ? undefined : typeof v === 'number' ? rnd(v) : v)); delete c.id; return c; });
  if (ms.length) d.masks = ms;
  return JSON.parse(JSON.stringify(d, (k, v) => typeof v === 'number' ? rnd(v) : v));
}
function encodeRecipe(P) { return b62enc(new TextEncoder().encode(JSON.stringify(recipeDiff(P)))); }
// Validate anything that arrives from outside (a link, Claude, storage) against the schema; unknown keys are dropped.
function sanitizeRecipe(d, base) {
  const P = base ? cloneP(base) : newP(); if (!d || typeof d !== 'object') return P;
  const num = (v, lo, hi, def) => { v = Number(v); return Number.isFinite(v) ? clamp(v, lo, hi) : def; };
  for (const k in DEF) if (typeof DEF[k] === 'number' && k in d) { const r = rangeOf(k); P[k] = num(d[k], r[0], r[1], P[k]); }
  const curve = (c, def) => { if (!Array.isArray(c) || c.length < 2 || c.length > 12) return def; const o = []; for (const p of c) { if (!Array.isArray(p)) return def; o.push([num(p[0], 0, 1, 0), num(p[1], 0, 1, 0)]); } o.sort((a, b) => a[0] - b[0]); for (let i = 1; i < o.length; i++) if (o[i][0] - o[i - 1][0] < 0.004) o[i][0] = Math.min(1, o[i - 1][0] + 0.004); return o; };
  if (d.curve && typeof d.curve === 'object') for (const ch of ['rgb', 'r', 'g', 'b']) if (d.curve[ch]) P.curve[ch] = curve(d.curve[ch], P.curve[ch]);
  if (Array.isArray(d.hsl)) for (let i = 0; i < 8; i++) if (Array.isArray(d.hsl[i])) P.hsl[i] = [0, 1, 2].map(j => num(d.hsl[i][j], -100, 100, 0));
  if (d.grade && typeof d.grade === 'object') {
    for (const z of ['sh', 'mid', 'hi']) if (Array.isArray(d.grade[z])) P.grade[z] = [((num(d.grade[z][0], -3600, 3600, 0) % 360) + 360) % 360, num(d.grade[z][1], 0, 100, 0), num(d.grade[z][2], -100, 100, 0)];
    if ('blend' in d.grade) P.grade.blend = num(d.grade.blend, 0, 100, 50); if ('balance' in d.grade) P.grade.balance = num(d.grade.balance, -100, 100, 0);
  }
  if (typeof d.look === 'string' && (LOOKS.some(l => l.id === d.look) || /^(my|cl)-[\w-]{1,60}$/.test(d.look))) P.look = d.look;   // a kept look may load from IndexedDB a moment later
  if (d.geo && typeof d.geo === 'object') {
    const g = d.geo, G = P.geo;
    if (Array.isArray(g.crop) && g.crop.length === 4) { const x = num(g.crop[0], 0, 0.98, 0), y = num(g.crop[1], 0, 0.98, 0); G.crop = [x, y, num(g.crop[2], 0.02, 1 - x, 1 - x), num(g.crop[3], 0.02, 1 - y, 1 - y)]; }
    G.angle = num(g.angle, -45, 45, G.angle); G.rot = ((Math.round(num(g.rot, -8, 8, G.rot)) % 4) + 4) % 4; G.flipH = !!g.flipH; G.flipV = !!g.flipV;
    G.perspV = num(g.perspV, -100, 100, G.perspV); G.perspH = num(g.perspH, -100, 100, G.perspH);
    if (ASPECTS.some(a => a[0] === g.aspect)) G.aspect = g.aspect;
  }
  if (Array.isArray(d.spots)) P.spots = d.spots.slice(0, MAX_SPOTS).filter(o => o && typeof o === 'object').map(o => { const q = { x: num(o.x, 0, 1, 0.5), y: num(o.y, 0, 1, 0.5), r: num(o.r, 0.003, 0.2, 0.02), dx: num(o.dx, -0.5, 0.5, 0.05), dy: num(o.dy, -0.5, 0.5, 0), g: num(o.g, 0.5, 2, 1) }; if (o.c) q.c = 1; return q; });
  if (d.frame && typeof d.frame === 'object') { const f = d.frame, F = P.frame;
    if (FRAME_STYLES.some(x => x[0] === f.style)) F.style = f.style; F.size = num(f.size, 0, 30, F.size);
    if (typeof f.color === 'string' && /^#[0-9a-f]{6}$/i.test(f.color)) F.color = f.color.toLowerCase();
    if (FRAME_ASPECTS.some(x => x[0] === f.aspect)) F.aspect = f.aspect; F.date = !!f.date; if (typeof f.dateText === 'string') F.dateText = f.dateText.replace(/[^0-9 '.\/-]/g, '').slice(0, 12); }
  if (Array.isArray(d.text)) P.text = d.text.slice(0, 4).filter(t => t && typeof t === 'object' && typeof t.t === 'string').map(t => ({ t: t.t.slice(0, 80), font: TEXT_FONTS.some(f => f[0] === t.font) ? t.font : 'sans', size: num(t.size, 2, 30, 7), x: num(t.x, 0, 1, 0.5), y: num(t.y, 0, 1, 0.85), color: typeof t.color === 'string' && /^#[0-9a-f]{6}$/i.test(t.color) ? t.color.toLowerCase() : '#ffffff', align: ['left', 'center', 'right'].includes(t.align) ? t.align : 'center', ls: num(t.ls, 0, 0.6, 0), up: !!t.up, ...(t.hide ? { hide: true } : {}) }));
  if (Array.isArray(d.layers)) P.layers = window.VignetteLayers.sanitize(d.layers);
  if (Array.isArray(d.masks)) { P.masks = []; for (const s of d.masks.slice(0, MAXM)) { const m = sanitizeMask(s); if (m) P.masks.push(m); } }
  return P;
}
function sanitizeMask(s, brush) {   // brush: keep brush masks (their pixels are restored by the caller)
  if (!s || typeof s !== 'object' || !MASK_TYPES[s.type] || (s.type === 'brush' && !brush)) return null;
  const num = (v, lo, hi, def) => { v = Number(v); return Number.isFinite(v) ? clamp(v, lo, hi) : def; };
  const pt = (p, def) => Array.isArray(p) ? [num(p[0], -1, 2, def[0]), num(p[1], -1, 2, def[1])] : def;
  const m = newMask(s.type);
  if (typeof s.name === 'string') m.name = s.name.slice(0, 40);
  if (Number.isInteger(s.layer) && s.layer > 0) m.layer = s.layer;   // this mask shapes an image layer, not adjustments
  m.on = s.on !== false; m.invert = !!s.invert; m.opacity = num(s.opacity, 0, 100, 100); if (s.touch) m.touch = true; if (['add', 'sub', 'int'].includes(s.op)) m.op = s.op;
  if (m.type === 'linear') { m.p0 = pt(s.p0, m.p0); m.p1 = pt(s.p1, m.p1); }
  if (m.type === 'radial') { m.c = pt(s.c, m.c); m.r = Array.isArray(s.r) ? [num(s.r[0], 0.01, 3, 0.3), num(s.r[1], 0.01, 3, 0.3)] : m.r; m.rot = num(s.rot, -180, 180, 0); m.feather = num(s.feather, 0, 100, 55); }
  if (m.type === 'sky' || m.type === 'subject') m.feather = num(s.feather, 0, 100, 15);
  if (m.type === 'lum') { m.lo = num(s.lo, 0, 100, 60); m.hi = num(s.hi, 0, 100, 100); if (m.hi < m.lo) m.hi = m.lo; m.smooth = num(s.smooth, 0, 100, 30); }
  if (m.type === 'color') { if (Array.isArray(s.lab)) m.lab = [num(s.lab[0], 0, 1, 0.6), num(s.lab[1], -0.5, 0.5, 0), num(s.lab[2], -0.5, 0.5, 0)]; m.tol = num(s.tol, 1, 100, 30); }
  if (s.adj && typeof s.adj === 'object') for (const k of MASK_ADJ) if (k in s.adj) m.adj[k] = num(s.adj[k], k === 'exposure' ? -4 : k === 'noise' || k === 'moire' || k === 'blur' ? 0 : -100, k === 'exposure' ? 4 : 100, 0);
  return m;
}
function decodeRecipe(str) { try { return JSON.parse(new TextDecoder().decode(b62dec(str))); } catch (e) { return null; } }
// what "copy settings" carries: the look of the picture, not its framing or painted masks
const DEVELOP_KEYS = Object.keys(DEF).filter(k => k !== 'geo' && k !== 'masks' && k !== 'spots' && k !== 'frame' && k !== 'text' && k !== 'layers');
const FRAME_STYLES = [['none', 'None'], ['white', 'White'], ['black', 'Black'], ['color', 'Colour'], ['film', 'Strip'], ['instant', 'Instant'], ['rounded', 'Rounded'], ['ticket', 'Ticket'], ['scrap', 'Scrapbook'], ['gallery', 'Gallery']];
const FRAME_ASPECTS = [['fit', 'Fit'], ['1:1', '1:1'], ['4:5', '4:5'], ['9:16', '9:16'], ['3:2', '3:2']];
const TEXT_FONTS = [['sans', 'Grotesk', '600 {s}px "Inter", "Helvetica Neue", Arial, sans-serif'], ['serif', 'Didone', 'italic 400 {s}px "Playfair Display", "Didot", "Bodoni 72", Georgia, serif'],
  ['mono', 'Typewriter', '500 {s}px "Courier Prime", "American Typewriter", "Courier New", ui-monospace, monospace'], ['hand', 'Script', '500 {s}px "Caveat", "Bradley Hand", "Segoe Print", "Comic Sans MS", cursive'], ['wide', 'Display', '800 {s}px "Archivo", "Helvetica Neue", Arial Black, sans-serif'], ['mast', 'Masthead', '700 {s}px "Playfair Display", "Didot", "Bodoni 72", Georgia, serif']];
// ============================================================================
// Picture analysis that runs on the 320 px proxy: masks, horizon, heal sources, EXIF.
// ============================================================================
// second, tighter guided pass so the edge hugs the picture, then the user's feather
function finishMask(Y, g, w, h, o) {
  const n = w * h, hard = new Float32Array(n); for (let i = 0; i < n; i++) hard[i] = g[i] > 0.5 ? 1 : 0;
  let q = guided(Y, hard, w, h, 2, 0.0002);
  for (let i = 0; i < n; i++) q[i] = clamp((q[i] - 0.15) / 0.7, 0, 1) * 0.6 + g[i] * 0.4;
  const f = (o && o.feather != null ? o.feather : 15) / 100, r = Math.round(f * w / 36);
  if (r > 0) q = boxBlur(q, w, h, r);
  return q;
}
function keepLargest(m, w, h) { // drop stray islands: keep the biggest connected blob (and any at least a third its size)
  const n = w * h, lab = new Int32Array(n), sizes = [0], q = new Int32Array(n); let L = 0;
  for (let s = 0; s < n; s++) { if (!m[s] || lab[s]) continue; L++; let qh = 0, qt = 0, c = 0; q[qt++] = s; lab[s] = L;
    while (qh < qt) { const i = q[qh++], x = i % w; c++; for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < n && m[j] && !lab[j]) { lab[j] = L; q[qt++] = j; } }
    sizes.push(c); }
  const mx = Math.max.apply(null, sizes); for (let i = 0; i < n; i++) if (m[i] && sizes[lab[i]] < mx / 3) m[i] = 0;
}
// Sky: grow from the top edge through smooth, similar pixels; thresholds follow the photo's own noise; clouds
// (holes that do not reach the ground) are filled; the result must look like sky (bright or blue) to count.
function skyMask(img, o) {
  o = o || {}; const { Y, L, A, B, w, h } = proxyPlanes(img), n = w * h;
  const Ls = boxBlur(L, w, h, 1), As = boxBlur(A, w, h, 1), Bs = boxBlur(B, w, h, 1), grad = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; grad[i] = Math.abs(Ls[i + 1] - Ls[i - 1]) + Math.abs(Ls[i + w] - Ls[i - w]); }
  const tex = boxBlur(grad, w, h, 2);
  const top = []; for (let y = 1; y < Math.max(3, h * 0.1); y++) for (let x = 1; x < w - 1; x += 2) top.push(grad[y * w + x]); top.sort((a, b) => a - b);
  const nf = top[top.length >> 1] || 0, eT = o.e || Math.max(0.02, nf * 3.4), tT = Math.max(0.055, nf * 4.5), dT = o.d || Math.max(0.017, nf * 2.6);
  // an underexposed frame still has a sky: brightness tests are relative to the frame's own near-white
  const srt = Float32Array.from(L).sort(), sc = clamp(srt[(n * 0.98) | 0] / 0.9, 0.3, 1);
  const m = new Float32Array(n), q = new Int32Array(n); let qh = 0, qt = 0;
  for (let x = 0; x < w; x++) { const i = w + x; if (tex[i] < tT && Ls[i] > 0.25 * sc) { m[i] = 1; m[x] = 1; q[qt++] = i; } }
  while (qh < qt) { const i = q[qh++], x = i % w, y = (i / w) | 0;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) { if (j < 0 || m[j]) continue;
      const d = Math.abs(Ls[j] - Ls[i]) * 1.2 + Math.hypot(As[j] - As[i], Bs[j] - Bs[i]) * 2;
      if (d < dT && grad[j] < eT && tex[j] < tT && Ls[j] > 0.22 * sc) { m[j] = 1; q[qt++] = j; } } }
  // second, looser pass for soft-edged clouds that touch the skyline: only above the horizon the strict pass found,
  // only across soft edges (a roofline or a ridge is a hard step and still stops it)
  { const bot = []; for (let x = 0; x < w; x++) { let b = -1; for (let y = 0; y < h; y++) if (m[y * w + x]) b = y; if (b >= 0) bot.push(b); } bot.sort((a, b) => a - b);
    const hz = bot.length > w * 0.3 ? bot[(bot.length * 0.9) | 0] : -1; qh = qt = 0;
    if (hz > 0) { for (let i = 0; i < n; i++) if (m[i]) q[qt++] = i;
      while (qh < qt) { const i = q[qh++], x = i % w, y = (i / w) | 0;
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < hz ? i + w : -1]) { if (j < 0 || m[j]) continue;
          const d = Math.abs(Ls[j] - Ls[i]) * 1.2 + Math.hypot(As[j] - As[i], Bs[j] - Bs[i]) * 2;
          if (d < dT * 3.2 && grad[j] < eT * 2.6 && tex[j] < tT * 1.8 && Ls[j] > 0.22 * sc) { m[j] = 1; q[qt++] = j; } } } } }
  // anything that is not sky and cannot reach the bottom edge is a cloud: fill it
  const gnd = new Uint8Array(n); qh = qt = 0;
  for (let x = 0; x < w; x++) { const i = (h - 1) * w + x; if (!m[i]) { gnd[i] = 1; q[qt++] = i; } }
  while (qh < qt) { const i = q[qh++], x = i % w, y = (i / w) | 0; for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) if (j >= 0 && !m[j] && !gnd[j]) { gnd[j] = 1; q[qt++] = j; } }
  const pre = m.slice();
  let cover = 0, sl = 0, sb = 0; for (let i = 0; i < n; i++) { if (!gnd[i]) m[i] = 1; if (m[i]) { cover++; sl += L[i]; sb += B[i]; } }
  // a warm, mid-toned, even area at the top of the frame is a wall or a ceiling, not sky: a real warm sky varies a lot
  let warmFlat = false; if (cover && sb / cover > 0.015 && sl / cover < 0.88) { let c = 0, ml = 0, ma = 0, mb = 0, vl = 0, vc = 0;   // measured on the grown area, before clouds were filled in
    for (let i = 0; i < n; i++) if (pre[i]) { c++; ml += L[i]; ma += A[i]; mb += B[i]; } ml /= c; ma /= c; mb /= c;
    for (let i = 0; i < n; i++) if (pre[i]) { vl += (L[i] - ml) * (L[i] - ml); vc += (A[i] - ma) * (A[i] - ma) + (B[i] - mb) * (B[i] - mb); }
    warmFlat = Math.sqrt(vl / c) + Math.sqrt(vc / c) * 2 < 0.06 * sc; __last.skyVar = Math.sqrt(vl / c) + Math.sqrt(vc / c) * 2; }
  __last.sky = { cover: cover / n, L: cover ? sl / cover : 0, b: cover ? sb / cover : 0, warmFlat, sc };
  if (!cover || cover > n * 0.97 || (sl / cover < 0.42 * sc && sb / cover > -0.02) || warmFlat) return { raster: new Uint8Array(MASK_RES * MASK_RES), cover: 0 };
  let g = guided(Y, boxBlur(m, w, h, 1), w, h, Math.max(3, Math.round(w / 48)), 0.0008);
  for (let i = 0; i < n; i++) g[i] = clamp((g[i] - 0.25) / 0.5, 0, 1);
  g = finishMask(Y, g, w, h, o);
  return { raster: upsampleMask(g, w, h), cover: cover / n };
}
// Horizon: the tilt (within ±12°) at which horizontal edges line up best. Returns degrees to straighten by, or null.
function findHorizon(img, info) {   // info, if given, gets { conf }: how far the best angle's line energy beats level (1 = no better)
  const { L, w, h } = proxyPlanes(img), Ls = boxBlur(L, w, h, 1); const pts = [];
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) { const i = y * w + x, gy = Ls[i + w] - Ls[i - w], gx = Ls[i + 1] - Ls[i - 1]; const mag = Math.abs(gy); if (mag > 0.035 && mag > Math.abs(gx) * 1.6) pts.push(x - w / 2, y - h / 2, mag); }
  if (pts.length < 150) return null;
  let best = -1, ba = 0, flat = 0; const bins = new Float32Array(h * 2 + 8);
  for (let a = -12; a <= 12.001; a += 0.25) { const t = Math.tan(a * Math.PI / 180); bins.fill(0);
    for (let k = 0; k < pts.length; k += 3) { const r = pts[k + 1] - pts[k] * t + h; bins[clamp(Math.round(r), 0, bins.length - 1)] += pts[k + 2]; }
    let s = 0; for (let i = 0; i < bins.length; i++) s += bins[i] * bins[i];
    if (s > best) { best = s; ba = a; } if (Math.abs(a) < 0.01) flat = s; }
  if (info) info.conf = flat > 0 ? best / flat : 0;
  if (best < flat * 1.04 && Math.abs(ba) > 0.01) return 0;        // no clear winner: leave it level
  return ba;
}
// Heal: choose where to copy from. Try a ring of offsets around the spot and take the smoothest patch whose
// surroundings match the spot's surroundings; return the offset and the brightness ratio to blend it in.
function healSource(img, x, y, r) {
  const { px, w, h } = img.proxy, asp = img.w / img.h;
  const lum = (u, v) => { const X = clamp(Math.round(u * (w - 1)), 0, w - 1), Yy = clamp(Math.round(v * (h - 1)), 0, h - 1), i = (Yy * w + X) * 4; return (toLin(px[i] / 255) * 0.2126 + toLin(px[i + 1] / 255) * 0.7152 + toLin(px[i + 2] / 255) * 0.0722); };
  const ring = (cx, cy, rr) => { let s = 0, s2 = 0, n = 0; for (let k = 0; k < 12; k++) { const a = k / 12 * 6.2832, v = lum(cx + Math.cos(a) * rr / asp, cy + Math.sin(a) * rr); s += v; s2 += v * v; n++; } return [s / n, Math.sqrt(Math.max(0, s2 / n - s * s / n / n))]; };
  const patch = (cx, cy) => { let s = 0, s2 = 0, n = 0; for (let k = 0; k < 9; k++) { const v = lum(cx + ((k % 3) - 1) * r * 0.5 / asp, cy + (((k / 3) | 0) - 1) * r * 0.5); s += v; s2 += v * v; n++; } return [s / n, Math.sqrt(Math.max(0, s2 / n - s * s / n / n))]; };
  const around = ring(x, y, r * 1.5); let best = null;
  for (const d of [2.4, 3.4]) for (let k = 0; k < 12; k++) { const a = k / 12 * 6.2832, dx = Math.cos(a) * r * d / asp, dy = Math.sin(a) * r * d, sx = x + dx, sy = y + dy;
    if (sx < 0.01 || sx > 0.99 || sy < 0.01 || sy > 0.99) continue; const p = patch(sx, sy), cost = p[1] * 3 + Math.abs(p[0] - around[0]) + d * 0.002; if (!best || cost < best.cost) best = { cost, dx, dy, m: p[0] }; }
  if (!best) best = { dx: r * 2.4 / asp, dy: 0, m: around[0] };
  return { dx: best.dx, dy: best.dy, g: clamp(around[0] / Math.max(best.m, 1e-4), 0.7, 1.4) };
}
// EXIF, read from the JPEG's APP1 segment here in the page. Returns {} when there is none.
function readExif(buf) {
  const out = {}; try {
    const v = new DataView(buf), m0 = v.getUint16(0); if (m0 === 0x4949 || m0 === 0x4D4D) { parse(0); return out; }   // a TIFF is its own EXIF block
    if (m0 !== 0xFFD8) return out; let o = 2;
    while (o + 4 < v.byteLength) { const mk = v.getUint16(o), len = v.getUint16(o + 2); if ((mk & 0xFF00) !== 0xFF00) break;
      if (mk === 0xFFE1 && v.getUint32(o + 4) === 0x45786966) { parse(o + 10); break; } if (mk === 0xFFDA) break; o += 2 + len; }
    function parse(t) {
      const le = v.getUint16(t) === 0x4949, u16 = p => v.getUint16(p, le), u32 = p => v.getUint32(p, le);
      const str = (p, n) => { let s = ''; for (let i = 0; i < n && p + i < v.byteLength; i++) { const c = v.getUint8(p + i); if (!c) break; s += String.fromCharCode(c); } return s.replace(/[^\x20-\x7e]/g, '').trim().slice(0, 60); };
      const rat = (p, sg) => { const a = sg ? v.getInt32(p, le) : u32(p), b = sg ? v.getInt32(p + 4, le) : u32(p + 4); return b ? a / b : 0; };
      const ifd = (p, tags) => { if (p + 2 > v.byteLength) return; const n = Math.min(u16(p), 200);
        for (let i = 0; i < n; i++) { const e = p + 2 + i * 12; if (e + 12 > v.byteLength) return; const tag = u16(e), type = u16(e + 2), cnt = u32(e + 4), name = tags[tag]; if (!name) continue;
          const sz = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8][type] || 1, vp = cnt * sz > 4 ? t + u32(e + 8) : e + 8; if (vp + cnt * sz > v.byteLength) continue;
          out[name] = type === 2 ? str(vp, cnt) : type === 3 ? u16(vp) : type === 4 ? u32(vp) : type === 5 ? rat(vp) : type === 10 ? rat(vp, true) : v.getUint8(vp); } };
      ifd(t + u32(t + 4), { 0x010F: 'make', 0x0110: 'model', 0x0112: 'orientation', 0x8769: 'exifIFD', 0x0131: 'software' });
      if (out.exifIFD) ifd(t + out.exifIFD, { 0x829A: 'exposureTime', 0x829D: 'fNumber', 0x8827: 'iso', 0x9003: 'taken', 0x920A: 'focalLength', 0xA434: 'lens', 0xA405: 'focal35', 0x9204: 'bias' });
      delete out.exifIFD;
    }
  } catch (e) {}
  return out;
}
function exifLine(x) { // "Camera · lens · 1/250 s · f/2.8 · ISO 400 · 35 mm"
  if (!x) return ''; const a = [];
  const cam = [x.make, x.model].filter(Boolean).join(' ').replace(/^(\S+) \1/i, '$1'); if (cam) a.push(cam); if (x.lens) a.push(x.lens);
  if (x.exposureTime) a.push((x.exposureTime >= 0.4 ? +x.exposureTime.toFixed(1) : '1/' + Math.round(1 / x.exposureTime)) + ' s');
  if (x.fNumber) a.push('f/' + +x.fNumber.toFixed(1)); if (x.iso) a.push('ISO ' + x.iso); if (x.focalLength) a.push(Math.round(x.focalLength) + ' mm');
  return a.join('  ·  ');
}
// ============================================================================
// App core: state, photos, render scheduling, history, thumbnails, scopes.
// ============================================================================
const APP_NAME = 'Vignette';                     // the one place the name lives (build.sh puts it in <title> too)
const APP_SLUG = APP_NAME.toLowerCase();           // file names people see (exports, zips)
// where this browser keeps settings and the library: still under the round 5-13 name, so renaming the app never
// moves anyone's photos, linked folders or saved looks (nobody sees these keys)
const STORE_SLUG = 'lumens';
const OLD_SLUG = 'safelight';                      // the round 1-5 name: settings, the library and share links made under it still load
// settings move to the new prefix on first use; a key under the old prefix is copied once, then the old copy is left alone
(function migrateStore() { try { const ks = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.indexOf(OLD_SLUG + '.') === 0) ks.push(k); }
  for (const k of ks) { const n = STORE_SLUG + k.slice(OLD_SLUG.length); if (localStorage.getItem(n) == null) localStorage.setItem(n, localStorage.getItem(k)); localStorage.removeItem(k); } } catch (e) {} })();
const store = {
  get(k, d) { try { const v = localStorage.getItem(STORE_SLUG + '.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(STORE_SLUG + '.' + k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { localStorage.removeItem(STORE_SLUG + '.' + k); } catch (e) {} }
};
const FORCE = store.get('force', null);           // test hook: '2d' or '8bit'
const glc = $('#gl'), ovc = $('#ov'), viewEl = $('#view'), appEl = $('#app');
const E = Engine(glc, FORCE);
const GL = E.ok;
const phoneMQ = matchMedia('(max-width:820px), (pointer:coarse) and (max-height:500px)');   // a phone held sideways is still a phone
const isPhone = () => phoneMQ.matches;
const coarse = matchMedia('(pointer:coarse)').matches;
const REDUCE_MOTION0 = matchMedia('(prefers-reduced-motion:reduce)').matches;
let reduceMotion = REDUCE_MOTION0;   // an agent driving a hidden tab turns animations off (see __vignetteAgent)
const DPR = () => Math.min(window.devicePixelRatio || 1, 2);
const SRC_MAX = GL ? Math.min(E.maxTex, coarse ? 3072 : 4096) : 1600;
const PROXY_MAX = coarse ? 1280 : 1680;

const S = {
  imgs: [], cur: null, tool: 'view', splitOn: false, split: 0.5, cmpSnap: null, before: false, clip: false, overlay: true,
  zoom: null, pan: [0, 0], sel: -1, scope: 'hist', draft: false, clipboard: null, presets: store.get('presets', []),
  sample: null, downloads: null, brush: { size: 12, feather: 60, flow: 70, erase: false, snap: store.get('brushSnap', false) }, ovMode: store.get('ovMode', 'red'), intro: null, busy: 0, hsl: 0, curveCh: 'rgb',
  closed: new Set()          // photos you closed with the filmstrip's ×: left out of the strip until you open them again
};
let P = newP();
const mainPipe = GL ? E.pipe() : null, thumbPipe = GL ? E.pipe() : null, pipeB = GL ? E.pipe() : null, snapPipe = GL ? E.pipe() : null;
let uploaded = [];           // raster refs currently in each GPU mask layer
let slowN = 0, lastFrameTs = 0;
let dirtyStage = 3, raf = 0, scopeDirty = false, lastScope = 0, lastRenderMs = 0;
const syncers = [];
const syncAll = () => { for (const f of syncers) f(); };
const cropMode = () => S.tool === 'crop';

function toast(msg, ms) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), ms || 2200); }
function busy(on, label, frac) { const b = $('#busy'); if (on) { b.hidden = false; $('#busy-t').textContent = label || 'Rendering'; $('#busy-b').style.width = Math.round((frac || 0) * 100) + '%'; } else b.hidden = true; }

// ---- photos ---------------------------------------------------------------------
let imgSeq = 1;
function makeImage(o) {
  return Object.assign({ id: imgSeq++, name: 'Photo', kind: 'user', w: 1, h: 1, src: null, proxy: null, stats: null, P: newP(), hist: [], hi: -1, snaps: [], thumb: null, full: true }, o);
}
function setProxy(img) {
  const long = 320, s = long / Math.max(img.w, img.h), w = Math.max(8, Math.round(img.w * s)), h = Math.max(8, Math.round(img.h * s));
  let px;
  if (GL) px = E.readSource(img.src, w, h);
  else { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img.bitmap, 0, 0, w, h); px = x.getImageData(0, 0, w, h).data; }
  img.proxy = { px, w, h }; img.stats = computeStats(px, w, h); statsImg.set(img.stats, img);
}
// The starting grade each built-in photo opens with: deliberately half finished.
const DEMO_GRADE = {
  ridge: { exposure: 0.45, contrast: 16, highlights: -62, shadows: 44, whites: 8, blacks: -22, dehaze: 40, temp: 8, tint: 4, vibrance: 30, clarity: 14, texture: 6, vignette: -12, look: 'saturday', lookAmt: 45,
    masks: [{ type: 'linear', name: 'Sky', p0: [0.5, 0.05], p1: [0.5, 0.5], adj: { exposure: -0.35, dehaze: 18, contrast: 10 } }] },
  bust: { exposure: 1.25, contrast: 4, highlights: -88, shadows: 62, whites: -24, blacks: -6, temp: 6, vibrance: 14, nr: 20, nrColor: 30, look: 'pacific', lookAmt: 55,
    masks: [{ type: 'radial', name: 'Figure', c: [0.5, 0.5], r: [0.42, 0.5], feather: 80, adj: { exposure: 0.7, contrast: 8, clarity: 8 } }] },
  still: { exposure: 0.75, contrast: 14, temp: 16, tint: 3, shadows: 16, highlights: -14, vibrance: 20, texture: 14, vignette: -20, look: 'verde', lookAmt: 40 }
};
// A small placeholder of a built-in photo: quick to render, enough for the filmstrip and a first view.
function demoPlaceholder(img, long) {
  if (img.src || !GL) return;
  const d = DEMO[img.key], s = (long || 384) / Math.max(d.w, d.h), w = Math.round(d.w * s), h = Math.round(d.h * s);
  E.freeTex(E.renderScene(img.key, d.fs, 8, 8, true).tex); E.gl.finish();       // compile outside the timing
  const t0 = performance.now(); img.src = E.renderScene(img.key, d.fs, w, h, true);
  const one = new Uint8Array(4); E.readSource(img.src, 1, 1);                        // forces the GPU to finish
  img.cost = (performance.now() - t0) / (w * h);
  setProxy(img);
}
// ---- the sample photographs (real JPEGs from Unsplash, in samples/) ---------------------------------------
const SAMPLE_ORDER = ['portrait', 'skyline', 'waterfall', 'beach', 'camera'];
const SAMPLE_META = {
  portrait: { name: 'Portrait', about: 'a woman in a red patterned blouse, soft beige room' },
  skyline: { name: 'Manhattan', about: 'a Manhattan street looking toward One World Trade Center: red-brick walk-ups, a glass tower, the Manhattan Bridge overpass, a yellow cab and two cyclists, under a pale cloudy sky' },
  waterfall: { name: 'Waterfall', about: 'a twin waterfall in rainforest, from the air' },
  beach: { name: 'Beach', about: 'a Caribbean beach framed by two leaning palms: a tan umbrella over two wicker loungers and a small table, turquoise sea, pale blue sky, sea-grape leaves in the foreground' },
  camera: { name: 'Camera', about: 'flash-lit portrait of a person in a grey suit jacket hiding their face behind a cream compact film camera with a red lens ring, white wall' } };
// a sample whose photo was swapped gets a new storage name, so a recipe saved for the old photo is not laid on the new one
const SAMPLE_REV = { skyline: '.nyc2', beach: '.v2' }, sampleStore = key => 'img2.' + key + (SAMPLE_REV[key] || '');
// who took each sample (from Robert's Unsplash file names); the two older ones are credited to Unsplash until their names are known
const SAMPLE_BY = { skyline: 'Getty Images', beach: 'Luigi Comba', camera: 'Natalia Blauth' };
const sampleCredit = key => SAMPLE_BY[key] ? 'Photo by ' + SAMPLE_BY[key] + ' on Unsplash' : 'Photo from Unsplash';
const SAMPLE_SWAP = {};   // swapSample(key, base64) puts another JPEG in place of a sample's file
const sampleURL = key => SAMPLE_SWAP[key] ? 'data:image/jpeg;base64,' + SAMPLE_SWAP[key] : 'samples/' + key + '.jpg';
async function decodeSample(key) {
  try { const r = await fetch(sampleURL(key)); if (!r.ok) throw new Error('HTTP ' + r.status); return await createImageBitmap(await r.blob()); }
  catch (e) { return await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = sampleURL(key); }); }   // an older browser: an Image element
}
async function addSample(key) {
  const bmp = await decodeSample(key), bw = bmp.naturalWidth || bmp.width, bh = bmp.naturalHeight || bmp.height;
  let w = bw, h = bh, src = bmp;
  if (Math.max(w, h) > SRC_MAX || !(bmp instanceof ImageBitmap)) { const k = Math.min(1, SRC_MAX / Math.max(w, h)); w = Math.round(w * k); h = Math.round(h * k); const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(bmp, 0, 0, w, h); src = c; }
  const img = makeImage({ key, name: SAMPLE_META[key].name, kind: 'sample', w, h, bitmap: src, origW: bw, origH: bh });
  if (GL) { img.src = E.sourceFrom(src, w, h); setProxy(img); }
  else { const c = smallCanvas(src, w, h, 320), x = c.getContext('2d', { willReadFrequently: true }); img.stats = computeStats(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height); }
  const saved = store.get(sampleStore(key), null);
  img.P = sanitizeRecipe(saved && saved.P ? saved.P : {});
  if (saved && Array.isArray(saved.snaps)) img.snaps = saved.snaps.slice(0, 20).map(s => ({ name: String(s.name).slice(0, 40), P: sanitizeRecipe(s.P) }));
  img.hist = [{ label: saved && saved.P ? 'Restored from last visit' : 'Opened', P: cloneP(img.P), t: Date.now() }]; img.hi = 0;
  return img;
}
async function addSamples() {
  const got = await Promise.all(SAMPLE_ORDER.map(k => addSample(k).catch(e => { console.warn(e); return null; })));
  for (const img of got) if (img) S.imgs.push(img);
  return got.filter(Boolean).length;
}
function addDemo(key, lazy) {
  const d = DEMO[key];
  const img = makeImage({ key, name: d.name, kind: 'demo', w: d.w, h: d.h, full: false });
  if (GL) { if (!lazy) demoPlaceholder(img, 200); }
  else { img.bitmap = paintDemo2D(key, d.w / 2, d.h / 2); img.w = img.bitmap.width; img.h = img.bitmap.height; img.full = true; setProxy(img); }
  const saved = store.get('img2.' + key, null);
  img.P = sanitizeRecipe(saved && saved.P ? saved.P : DEMO_GRADE[key]);
  if (saved && Array.isArray(saved.snaps)) img.snaps = saved.snaps.slice(0, 20).map(s => ({ name: String(s.name).slice(0, 40), P: sanitizeRecipe(s.P) }));
  img.hist = [{ label: saved && saved.P ? 'Restored from last visit' : 'Opening grade', P: cloneP(img.P), t: Date.now() }]; img.hi = 0;
  S.imgs.push(img); return img;
}
// Render the full-size version of a built-in photo, in strips, then swap it in.
function upgradeDemo(img) {
  if (!GL || img.full || img.upgrading) return;
  img.upgrading = true;
  const d = DEMO[img.key]; let w = d.w, h = d.h;
  const est = img.cost * w * h;                       // ms, from the placeholder render
  if (est > 7000) { const k = Math.max(Math.sqrt(7000 / est), 960 / Math.max(w, h)); w = Math.round(w * k / 2) * 2; h = Math.round(h * k / 2) * 2; }
  const show = () => S.cur === img;
  E.renderScene(img.key, d.fs, w, h, false, f => { if (show() && est > 400) busy(true, 'Rendering the full-size frame', f); }).then(src => {
    E.freeTex(img.src.tex); img.src = src; img.trans = null; img.w = w; img.h = h; img.full = true; img.upgrading = false; setProxy(img);
    if (show()) { busy(false); invalidate(0); queueLooks(); renderStrip(); }
    queueThumb(img);
  });
}
// resolves the first photo opened (undefined if none could be: errors are toasted, not thrown)
// o.ask: a single SVG asks the size to open it at (the file picker, drop and paste); otherwise it opens at its default size
async function openFiles(files, o) {
  let first = null, n = 0; files = [...files]; o = o || {};
  const many = files.length > 1;
  for (let fi = 0; fi < files.length; fi++) {
    const f = files[fi];
    const isRaw = f && isRawName(f.name);
    if (!f || !isRaw && !/^image\//.test(f.type || '') && !/\.(jpe?g|png|webp|gif|avif|bmp|heic|heif|hif|tiff?|svg)$/i.test(f.name || '')) { toast('That file is not an image this browser can read'); continue; }
    try {
      const svg = !isRaw && await isSvgFile(f); let svgLong = 0;
      if (svg && !many && o.ask) { svgLong = await svgSizeDialog(f); if (!svgLong) continue; }
      busy(true, (many ? 'Importing ' + (fi + 1) + ' of ' + files.length : (isRaw ? 'Developing ' : 'Opening ') + (f.name || 'photo')), many ? (fi + 0.5) / files.length : 0.3);
      const dec = await decodeOriginal(f, SRC_MAX, first || svgLong ? Object.assign(first ? { eightBit: true } : {}, svgLong ? { svgLong } : null) : null); let bmp = dec.bmp;
      const fsrc = GL && !first ? sourceOfDecoded(dec, SRC_MAX) : null;   // a RAW or 16-bit TIFF, developed in float on the GPU
      let w = fsrc ? fsrc.w : bmp.width, h = fsrc ? fsrc.h : bmp.height, src = bmp, scaled = (fsrc ? fsrc.scaled : false) || !!dec.binned;
      if (!fsrc && Math.max(w, h) > SRC_MAX) { const k = SRC_MAX / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(bmp, 0, 0, w, h); src = c; scaled = true; }
      const name = (f.name || 'Pasted photo').replace(/\.[a-z0-9]+$/i, '');
      const img = makeImage({ name, kind: 'user', w, h, bitmap: src, origW: dec.size ? dec.size[0] : bmp.width, origH: dec.size ? dec.size[1] : bmp.height });
      if (dec.exif) img.exif = dec.exif; else if (/jpe?g$/i.test(f.type || '') || /\.jpe?g$/i.test(f.name || '')) { try { img.exif = readExif(await f.slice(0, 393216).arrayBuffer()); } catch (e) {} }

      if (GL && !first) img.src = fsrc ? fsrc.src : E.sourceFrom(src, w, h);
      if (GL && !first) setProxy(img); else { const c = smallCanvas(src, w, h, 320), x = c.getContext('2d', { willReadFrequently: true }); img.stats = computeStats(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height); }
      img.hist = [{ label: 'Opened', P: cloneP(img.P), t: Date.now() }]; img.hi = 0;
      await libAdd(img, f);
      if (!first) { first = img; img.fresh = true; S.imgs.push(img); } else { if (img.bitmap && img.bitmap.close) img.bitmap.close(); img.bitmap = null; }
      n++;
      if (isRaw && dec.preview && !many) toast('Opened the camera\'s built-in preview of this RAW file: its sensor data could not be developed here', 4200);
      else if (isRaw && !many) toast('Developed the ' + ((dec.exif && dec.exif.raw) || 'RAW') + ' file' + (dec.exif && dec.exif.model ? ' from the ' + [dec.exif.make, dec.exif.model].filter(Boolean).join(' ').replace(/^(\S+) \1/i, '$1') : '') + (scaled || dec.size && dec.size[0] > w ? ', working at ' + w + ' × ' + h : ''), 3200);
      else if (svg && !many) toast('Opened the SVG at ' + img.origW + ' × ' + img.origH + ' px' + (img.origW > w ? ', working at ' + w + ' × ' + h : ''), 3200);
      else if (dec.profile && !many) toast('Converted from its colour profile (' + dec.profile.slice(0, 40) + ') to sRGB' + (scaled ? ', working at ' + w + ' × ' + h : ''), 3200);
      else if (scaled && !many) toast('Opened at ' + w + ' × ' + h + ' (working limit ' + SRC_MAX + ' px)', 3200);
    } catch (e) { console.warn(e); toast('Could not decode ' + (f.name || 'that image')); }
  }
  busy(false); syncLibButton();
  if (!first) return;
  hideInvite(true);
  if (many && libVisible()) { renderLibrary(); for (const i of S.lib) if (i.lib.stale) libQueue(i); toast(n + ' photos added to your library'); libTrimOpen(S.cur); return first; }
  libTrimOpen(first); selectImage(first); renderStrip(); store.set('lastPhoto', first.dbid);
  if (many) toast(n + ' photos added to your library. Press the grid to see them all.', 3600);
  else if (isPhone() && appEl.dataset.mode !== 'simple') setMobileTab('light');
  openedHint(many ? 3600 : 0);
  if (libVisible()) closeLibrary();
  return first;   // the photo now open, or undefined when none could be
}
function closeImage(img, quiet) {
  const i = S.imgs.indexOf(img);
  if (img.dbid) {   // one of your photos: it leaves the filmstrip (it stays in the library with its edits)
    S.closed.add(img);
    if (i >= 0) {
      if (S.cur === img) { const o = S.imgs[i - 1] || S.imgs[i + 1];
        if (o) { selectImage(o); libUnload(img); }
        else { if (!quiet) renderStrip(); if (!libVisible()) $('#b-lib').click(); return; } }   // the last open photo: go to the library to pick the next
      else libUnload(img);
    }
    if (!quiet) renderStrip(); return;
  }
  if (i < 0) return;
  S.imgs.splice(i, 1); freeDeblock(img); freeStripes(img); freeImpulse(img); freeTone(img); if (GL && img.src) E.freeTex(img.src.tex);
  if (img.bitmap && img.bitmap.close) img.bitmap.close();
  if (S.cur === img) selectImage(S.imgs[Math.max(0, i - 1)]);
  if (!quiet) renderStrip();
}
function selectImage(img) {
  if (!img) return;
  endIntro(); demoPlaceholder(img);
  if (S.tool !== 'view') setTool('view');
  attachPhotoLooks(img);
  S.closed.delete(img); S.cur = img; P = img.P; S.cmpSnap = null; snapKey = ''; S.sel = P.masks.length ? 0 : -1; S.zoom = null; S.pan = [0, 0]; uploaded = [];
  maskSeq = Math.max(maskSeq, ...P.masks.map(m => m.id + 1), 1);
  syncAll(); renderStrip(); renderHistory(); renderSnaps(); invalidate(0); queueLooks();
  if (img.kind === 'demo' && !img.full) upgradeDemo(img);
  if (img.fresh) { img.fresh = false; lightUp(); }
  S.scrub = null; S.textSel = -1; S.layerSel = null; store.set('lastPhoto', img.dbid || null); if (S.cull) syncCullBadge();
  ghostArm(); if (S.pointMask) { S.pointMask = null; } if (S.sample) showAsk(true);
}

// ---- render scheduling ----------------------------------------------------------------
const STAGE0 = new Set(['ca', 'nr', 'nrColor', 'deblock', 'mottle', 'halo', 'impulse', 'impulseWin', 'descreen', 'moire', 'stripes', 'stripeDir', 'deband', 'hdr', 'hdrDetail', 'hdrBright', 'hdrContrast', 'hdrColor', 'lensDist', 'lensVig', 'defringeP', 'defringeG']), STAGE2 = new Set(['vignette', 'vigMid', 'vigRound', 'vigFeather', 'grain', 'grainSize', 'grainRough', 'dust', 'scratches', 'leak', 'leakType', 'leakRot', 'leakMode', 'diffuse', 'glow', 'tilt', 'tiltPos', 'tiltWidth', 'tiltAngle', 'motion', 'motionAngle', 'fxSeed']);
const stageFor = k => STAGE0.has(k) ? 0 : STAGE2.has(k) ? 2 : 1;
function invalidate(stage) { dirtyStage = Math.min(dirtyStage, stage == null ? 1 : stage); schedule(); }
function schedule() { if (!raf) raf = requestAnimationFrame(frame); }
const viewSize = () => [viewEl.clientWidth, viewEl.clientHeight];
function fullOut() { return outSize(S.cur, P.geo, cropMode()); }
function framedLayout() { if (cropMode() || !S.cur) return null; const [ow, oh] = fullOut(); return frameLayout(ow, oh, P.frame); }
function fitZoom() { const [vw, vh] = viewSize(), [ow, oh] = fullOut(), L = framedLayout(), W = L ? L.W : ow, H = L ? L.H : oh, pad = cropMode() ? (isPhone() ? 22 : 44) : L ? (isPhone() ? 14 : 34) : (isPhone() ? (appEl.dataset.mode === 'simple' ? 0 : 8) : 26); return Math.min((vw - pad * 2) / W, (vh - pad * 2) / H); }
const curZoom = () => S.zoom == null ? fitZoom() : S.zoom;
function viewRect() { // image rectangle in CSS px inside #view
  const [vw, vh] = viewSize(), [ow, oh] = fullOut(), z = curZoom(), w = ow * z, h = oh * z, L = framedLayout();
  // on a phone in Simple the top bar floats over the photo: a wide photo that has room is centred in the space below the bar
  const oy = isPhone() && appEl.dataset.mode === 'simple' && S.zoom == null && vh - (L ? L.H * z : h) >= 56 ? 28 : 0;
  if (L) { const W = L.W * z, H = L.H * z, x0 = (vw - W) / 2 + S.pan[0], y0 = (vh - H) / 2 + S.pan[1] + oy; return [Math.round(x0 + L.x * z), Math.round(y0 + L.y * z), w, h]; }
  return [Math.round((vw - w) / 2 + S.pan[0]), Math.round((vh - h) / 2 + S.pan[1] + oy), w, h];
}
function clampPan() {
  const [vw, vh] = viewSize(), [ow, oh] = fullOut(), z = curZoom(), mx = Math.max(0, (ow * z - vw) / 2 + 40), my = Math.max(0, (oh * z - vh) / 2 + 40);
  S.pan[0] = clamp(S.pan[0], -mx, mx); S.pan[1] = clamp(S.pan[1], -my, my);
}
function previewSize() {
  const [ow, oh] = fullOut(), full = Math.max(ow, oh), shown = full * curZoom() * DPR();
  const fitShown = full * fitZoom() * DPR();
  // three working sizes only, so zooming never thrashes the render targets: fit, proxy, full
  let long = S.zoom == null || shown <= fitShown * 1.05 ? clamp(fitShown, 360, PROXY_MAX) : shown <= PROXY_MAX * 1.1 ? PROXY_MAX : full;
  if (S.draft && long > PROXY_MAX) long = PROXY_MAX;
  long = Math.min(full, Math.ceil(long / 16) * 16);
  if (!S.cur.full) long = Math.min(long, Math.max(S.cur.src.w, S.cur.src.h) * 2);
  const s = long / full; return [Math.max(8, Math.round(ow * s)), Math.max(8, Math.round(oh * s)), s];
}
function syncMasks(img, p) {
  for (let i = 0; i < Math.min(MAXM, p.masks.length); i++) { const r = p.masks[i].raster; if (r && uploaded[i] !== r) { E.setMaskLayer(i, r); uploaded[i] = r; } }
}
// dehaze transmission: dark channel of the source against its airlight, refined by a guided filter so it
// follows edges (the land under a hazy sky keeps its own, high transmission), at about 480 px
function ensureTrans(img) {
  if (!GL || !img.src || E.lost) return;
  if (!img.trans) {
    const long = 480, sc = long / Math.max(img.w, img.h), w = Math.max(16, Math.round(img.w * sc)), h = Math.max(16, Math.round(img.h * sc));
    const px = E.readSource(img.src, w, h), n = w * h, A = (img.stats && img.stats.air) || [0.9, 0.9, 0.9];
    const dk = new Float32Array(n), Y = new Float32Array(n);
    for (let i = 0; i < n; i++) { const r = toLin(px[i * 4] / 255), g = toLin(px[i * 4 + 1] / 255), b = toLin(px[i * 4 + 2] / 255); dk[i] = Math.min(r / A[0], g / A[1], b / A[2]); Y[i] = Math.sqrt(0.2126 * r + 0.7152 * g + 0.0722 * b); }
    const R = 4, mn = new Float32Array(n), m2 = new Float32Array(n);   // min filter, separable
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = 9; for (let k = -R; k <= R; k++) v = Math.min(v, dk[y * w + clamp(x + k, 0, w - 1)]); mn[y * w + x] = v; }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = 9; for (let k = -R; k <= R; k++) v = Math.min(v, mn[clamp(y + k, 0, h - 1) * w + x]); m2[y * w + x] = 1 - 0.92 * clamp(v, 0, 1); }
    const t = guided(Y, m2, w, h, 10, 0.0015), out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = Math.round(clamp(t[i], 0.05, 1) * 255);
    img.trans = { k: ++transSeq, data: out, w, h };
  }
  const key = img.id + ':' + img.trans.k; if (E.transFor !== key) E.setTrans(img.trans.data, img.trans.w, img.trans.h, key);
}
let transSeq = 0;
const needsTrans = p => p.dehaze !== 0 || p.masks.some(m => m.adj && m.adj.dehaze) || (lookById(p.look).adj || {}).dehaze;
// Impulse (salt-and-pepper / random-valued) noise removal: a local median + MAD detector, then only the flagged
// pixels are restored from the median of their clean neighbours (the window grows when it has none).
// After "Impulse noise removal via local statistical analysis and vectorized matrix processing" (Frontiers in
// Applied Mathematics and Statistics, 2026), detection path C (MAD). Self-contained: it also runs in a worker.
// px: RGBA bytes, changed in place. k: threshold in robust sigmas (1.4826 * MAD). R: window radius, 1 (3x3) or 2 (5x5).
// Only rows r0..r1 are restored (a strip with a halo, for parallel workers). Returns the number of pixels restored.
function impulseDenoise(px, w, h, k, R, r0, r1) {
  if (r0 == null) { r0 = 0; r1 = h; }
  const n = w * h, side = 2 * R + 1, cap = side * side;
  const flag = new Uint8Array(n);
  const v = new Int32Array(cap), d = new Int32Array(cap);
  const S0 = 4;                       // sigma floor in 8-bit levels: flat areas measure MAD 0
  // the median of a[0..m) (lower middle when m is even), by Wirth's selection; reorders a
  const med = (a, m) => {
    const kk = (m - 1) >> 1; let l = 0, r = m - 1;
    while (l < r) {
      const x = a[kk]; let i = l, j = r;
      do { while (a[i] < x) i++; while (x < a[j]) j--; if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; } } while (i <= j);
      if (j < kk) l = i; if (kk < i) r = j;
    }
    return a[kk];
  };
  const xs = new Int32Array(w + 2 * R), ys = new Int32Array(h + 2 * R);   // clamped coordinates, offset by R
  for (let i = -R; i < w + R; i++) xs[i + R] = (i < 0 ? 0 : i >= w ? w - 1 : i) * 4;
  for (let i = -R; i < h + R; i++) ys[i + R] = (i < 0 ? 0 : i >= h ? h - 1 : i) * w * 4;
  const xs2 = new Int32Array(w + 4), ys2 = new Int32Array(h + 4);
  for (let i = -2; i < w + 2; i++) xs2[i + 2] = (i < 0 ? 0 : i >= w ? w - 1 : i) * 4;
  for (let i = -2; i < h + 2; i++) ys2[i + 2] = (i < 0 ? 0 : i >= h ? h - 1 : i) * w * 4;
  const w4 = w * 4, kExt = 0.5 * k, QT = Math.max(3, Math.round(k * 1.5));
  // 1. detection, channel by channel; a pixel is noise when any of its channels is
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < h; y++) {
      const row = y * w * 4;
      for (let x = 0; x < w; x++) {
        const i = y * w + x; if (flag[i]) continue;
        const cx = px[row + x * 4 + c], ext = cx === 0 || cx === 255;
        // quick accept: at least two of the 4 nearest neighbours agree with the centre; an impulse rarely has even one
        if (!ext) {
          const o = row + x * 4 + c, inner = x > 0 && x < w - 1 && y > 0 && y < h - 1;
          let t = (inner ? px[o - 4] : px[row + xs[x - 1 + R] + c]) - cx, a = (t <= QT && t >= -QT) ? 1 : 0;
          t = (inner ? px[o + 4] : px[row + xs[x + 1 + R] + c]) - cx; if (t <= QT && t >= -QT) a++;
          t = (inner ? px[o - w4] : px[ys[y - 1 + R] + x * 4 + c]) - cx; if (t <= QT && t >= -QT) a++;
          if (a < 2) { t = (inner ? px[o + w4] : px[ys[y + 1 + R] + x * 4 + c]) - cx; if (t <= QT && t >= -QT) a++; }
          if (a >= 2) continue;
        }
        // statistics from the window's non-extreme values: salt and pepper must not drag the median
        let m = 0, same = 0;
        if (ext) {                                       // a clipped area (blown sky, black shadow), not an impulse?
          for (let dy = -2; dy <= 2; dy++) { const ro = ys2[y + dy + 2]; for (let dx = -2; dx <= 2; dx++) if ((dx || dy) && px[ro + xs2[x + dx + 2] + c] === cx) same++; }
          if (same >= 12) continue;
        }
        for (let dy = -R; dy <= R; dy++) {
          const ro = ys[y + dy + R];
          for (let dx = -R; dx <= R; dx++) {
            const t = px[ro + xs[x + dx + R] + c];
            if (t !== 0 && t !== 255) v[m++] = t;
          }
        }
        if (ext) {
          if (!m) { flag[i] = 1; continue; }
        } else if (m < 3) continue;                     // too little to judge
        const md = med(v, m), dev = cx > md ? cx - md : md - cx, kt = ext ? kExt : k;
        if (dev <= kt * S0) continue;                   // within the floor: never noise
        for (let j = 0; j < m; j++) { const t = v[j] - md; d[j] = t < 0 ? -t : t; }
        let s = 1.4826 * med(d, m); if (s < S0) s = S0;
        if (dev > kt * s) flag[i] = 1;
      }
    }
  }
  // 2. restoration: each flagged pixel takes the per-channel median of its unflagged neighbours
  const RMAX = 6, big = new Int32Array((2 * RMAX + 1) ** 2), gb = new Int32Array((2 * RMAX + 1) ** 2), bb = new Int32Array((2 * RMAX + 1) ** 2);
  const out = new Uint8Array((r1 - r0) * w * 3), fixed = new Int32Array((r1 - r0) * w); let nf = 0;
  for (let y = r0; y < r1; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (!flag[i]) continue;
    for (let r = R; r <= RMAX; r++) {
      let m = 0;
      const y0 = y - r < 0 ? 0 : y - r, y1 = y + r >= h ? h - 1 : y + r, x0 = x - r < 0 ? 0 : x - r, x1 = x + r >= w ? w - 1 : x + r;
      for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) {
        const j = yy * w + xx; if (flag[j]) continue;
        const o = j * 4; big[m] = px[o]; gb[m] = px[o + 1]; bb[m] = px[o + 2]; m++;
      }
      if (m) { out[nf * 3] = med(big, m); out[nf * 3 + 1] = med(gb, m); out[nf * 3 + 2] = med(bb, m); fixed[nf++] = i; break; }
    }
  }
  for (let f = 0; f < nf; f++) { const o = fixed[f] * 4; px[o] = out[f * 3]; px[o + 1] = out[f * 3 + 1]; px[o + 2] = out[f * 3 + 2]; }
  return nf;
}
// ---- descreen: a printed halftone screen (the dot grid of a magazine, book or newspaper picture) and the moiré it makes
// when scanned or shown smaller, removed in the frequency domain. The screen is a lattice of sharp peaks in the spectrum
// (its two base frequencies, their harmonics and sums, folded back when the scan undersamples it); the picture's own
// content is spread out. In overlapping tiles, only those peaks are pulled down to the level of the spectrum around them,
// so text, edges and detail at every other frequency stay as they are. Self-contained: these also run in workers.
// a 2-D FFT of N x N complex values (N a power of two), in place on re and im, row-major; inv: the unscaled inverse.
// Butterflies run on whole rows (a constant twiddle along each, which is fast), then the arrays are transposed and it is
// done again. So the spectrum comes out transposed: bin (a, b) is at a * N + b, a across and b down. The inverse takes it
// that way and gives the picture back the right way round
function dsFFT(N) {
  const L = Math.round(Math.log2(N)), rev = new Uint32Array(N), cs = new Float64Array(N / 2), sn = new Float64Array(N / 2);
  for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < L; b++) r |= ((i >> b) & 1) << (L - 1 - b); rev[i] = r; }
  for (let i = 0; i < N / 2; i++) { cs[i] = Math.cos(2 * Math.PI * i / N); sn[i] = -Math.sin(2 * Math.PI * i / N); }
  const cols = (re, im, inv) => {   // a 1-D FFT down every column at once: radix-2 stages taken two at a time
    for (let i = 0; i < N; i++) { const j = rev[i]; if (j > i) for (let x = 0, a = i * N, b = j * N; x < N; x++, a++, b++) { let t = re[a]; re[a] = re[b]; re[b] = t; t = im[a]; im[a] = im[b]; im[b] = t; } }
    let s = 1;
    if (L & 1) { for (let a = 0; a < N; a += 2) { const oa = a * N, ob = oa + N; for (let x = 0; x < N; x++) { const p = ob + x, q = oa + x, xr = re[p], xi = im[p]; re[p] = re[q] - xr; im[p] = im[q] - xi; re[q] += xr; im[q] += xi; } } s = 2; }
    const sg = inv ? -1 : 1;
    for (; s < N; s <<= 2) { const t1 = N / (2 * s), t2 = N / (4 * s);
      for (let j = 0; j < s; j++) { const w1r = cs[j * t1], w1i = sg * sn[j * t1], w2r = cs[j * t2], w2i = sg * sn[j * t2], w3r = sg * w2i, w3i = -sg * w2r;   // w3 = w2 times -i (forward) or +i (inverse)
        for (let k = j; k < N; k += 4 * s) { const o0 = k * N, o1 = (k + s) * N, o2 = (k + 2 * s) * N, o3 = (k + 3 * s) * N;
          for (let x = 0; x < N; x++) {
            const a0r = re[o0 + x], a0i = im[o0 + x], b1r = re[o1 + x], b1i = im[o1 + x], a2r = re[o2 + x], a2i = im[o2 + x], b3r = re[o3 + x], b3i = im[o3 + x];
            const m1r = b1r * w1r - b1i * w1i, m1i = b1r * w1i + b1i * w1r, m3r = b3r * w1r - b3i * w1i, m3i = b3r * w1i + b3i * w1r;
            const y0r = a0r + m1r, y0i = a0i + m1i, y1r = a0r - m1r, y1i = a0i - m1i, y2r = a2r + m3r, y2i = a2i + m3i, y3r = a2r - m3r, y3i = a2i - m3i;
            const n2r = y2r * w2r - y2i * w2i, n2i = y2r * w2i + y2i * w2r, n3r = y3r * w3r - y3i * w3i, n3i = y3r * w3i + y3i * w3r;
            re[o0 + x] = y0r + n2r; im[o0 + x] = y0i + n2i; re[o2 + x] = y0r - n2r; im[o2 + x] = y0i - n2i;
            re[o1 + x] = y1r + n3r; im[o1 + x] = y1i + n3i; re[o3 + x] = y1r - n3r; im[o3 + x] = y1i - n3i; } } } }
  };
  const B = Math.min(16, N), tr = a => { for (let by = 0; by < N; by += B) for (let bx = by; bx < N; bx += B) for (let y = by; y < by + B; y++) for (let x = bx === by ? y + 1 : bx; x < bx + B; x++) { const p = y * N + x, q = x * N + y, t = a[p]; a[p] = a[q]; a[q] = t; } };
  return (re, im, inv) => { cols(re, im, inv); tr(re); tr(im); cols(re, im, inv); };
}
// one tile's spectrum: red + i green in (ar, ai), blue in (br, bi), each channel less its mean when demean, times a
// periodic Hann window (which sums to 1 over tiles half a tile apart). Rows and columns outside the image are mirrored.
// px holds rows oy.. of a w x H image (RGBA bytes)
function dsLoad(px, w, H, oy, x0, y0, N, win, ar, ai, br, bi, demean) {
  const m = [0, 0, 0];
  for (let y = 0; y < N; y++) { let yy = y0 + y; yy = yy < 0 ? -yy - 1 : yy >= H ? 2 * H - yy - 1 : yy; const ro = (yy - oy) * w;
    for (let x = 0; x < N; x++) { let xx = x0 + x; xx = xx < 0 ? -xx - 1 : xx >= w ? 2 * w - xx - 1 : xx; const k = (ro + xx) * 4, i = y * N + x;
      ar[i] = px[k]; ai[i] = px[k + 1]; br[i] = px[k + 2]; bi[i] = 0; } }
  if (demean) { const n = N * N; for (let i = 0; i < n; i++) { m[0] += ar[i]; m[1] += ai[i]; m[2] += br[i]; } m[0] /= n; m[1] /= n; m[2] /= n; }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const i = y * N + x, g = win[y] * win[x]; ar[i] = (ar[i] - m[0]) * g; ai[i] = (ai[i] - m[1]) * g; br[i] = (br[i] - m[2]) * g; }
  return m;
}
function dsWin(N) { return Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); }   // periodic Hann
// the rows a strip r0..r1 of the filter reads: its tiles start at -N/2 + k N/2, and a tile that hangs past the top or
// bottom edge reads the rows mirrored back in, as far in as it hangs over (a thin last strip's tiles reach well above it)
function dsSpan(r0, r1, N, H) {
  const S = N / 2, k0 = Math.floor((r0 - S) / S) + 1, k1 = Math.ceil((r1 + S) / S) - 1, lo = -S + k0 * S, hi = -S + k1 * S + N;
  return [Math.max(0, Math.min(lo, 2 * H - hi)), Math.min(H, Math.max(hi, -lo)), k0, k1];
}
// the summed power of the three channels at bin i (and its mirror j = -i): the red-green pair is untangled from the packed spectrum
function dsPow(ar, ai, br, bi, i, j) { return (ar[i] * ar[i] + ai[i] * ai[i] + ar[j] * ar[j] + ai[j] * ai[j]) / 2 + br[i] * br[i] + bi[i] * bi[i]; }
// Detection, on up to 64 tiles of the full-size image. A peak in a tile stands 10 times above the spectrum around it;
// the screen's peaks sit at the same place in most tiles with picture in them (flat paper has none), a picture's texture
// only in some. And a screen is a 2-D lattice of dots, not sine waves: two peaks off the axes and not in line, and a
// third off the axes at their sum, difference or double (folded back past the sampling rate when the scan undersamples
// the screen), with no peak halfway (then the lattice is finer and lies on the axes: lines of type, a table, a tiled
// floor). The 8-pixel JPEG grid's peaks are left out when grid is set. Returns { N, peaks: [[u, v], ...] in cycles per
// tile, one of each mirrored pair, strongest first, share (of the tiles with picture that show the strongest), pitch
// (of the screen, in pixels), tiles } or null
function screenEst(px, w, h, grid) {
  // tiles of 256, or of 128 when the picture holds fewer than 6 of those (a scan shrunk for the web); in a small
  // picture they overlap by half, so that enough of them can agree
  let N = Math.min(w, h) >= 384 ? 256 : Math.min(w, h) >= 128 ? 128 : 0; if (!N) return null;
  if (N === 256 && Math.floor(w / N) * Math.floor(h / N) < 6) N = 128;
  const S = Math.floor(w / N) * Math.floor(h / N) < 6 ? N / 2 : N, nx = Math.floor((w - N) / S) + 1, ny = Math.floor((h - N) / S) + 1, all = nx * ny, want = Math.min(all, 64), fft = dsFFT(N), win = dsWin(N), n2 = N * N;
  const ar = new Float64Array(n2), ai = new Float64Array(n2), br = new Float64Array(n2), bi = new Float64Array(n2), lp = new Float64Array(n2), I = new Float64Array((N + 1) * (N + 1));
  const votes = new Float32Array(n2), prom = new Float32Array(n2), mark = new Int32Array(n2).fill(-1), lo = new Uint32Array(n2), hi = new Uint32Array(n2), rmin = N / 32, R = 4, H0 = N / 2;
  const at = (u, v) => ((v % N + N) % N) * N + (u % N + N) % N;
  let tiles = 0;
  for (let t = 0; t < want; t++) { const q = Math.floor((t + 0.5) * all / want), tx = q % nx, ty = (q / nx) | 0;
    dsLoad(px, w, h, 0, tx * S, ty * S, N, win, ar, ai, br, bi, true);
    let e = 0; for (let i = 0; i < n2; i++) e += ar[i] * ar[i] + ai[i] * ai[i] + br[i] * br[i];
    if (e / n2 / 3 < 4 * 0.375) continue;   // flat (paper, sky): an sd under about 2 levels, once windowed
    fft(ar, ai, false); fft(br, bi, false);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const i = y * N + x, j = ((N - y) % N) * N + (N - x) % N; lp[i] = Math.log(dsPow(ar, ai, br, bi, i, j) + 1e-6); }
    // the spectrum around each bin: the mean log power over a 9 x 9 square (wrapped) less the 3 x 3 at its centre
    for (let y = 0; y < N; y++) { let s = 0; for (let x = 0; x < N; x++) { s += lp[y * N + x]; I[(y + 1) * (N + 1) + x + 1] = I[y * (N + 1) + x + 1] + s; } }
    const rect = (xa, ya, xb, yb) => I[(yb + 1) * (N + 1) + xb + 1] - I[ya * (N + 1) + xb + 1] - I[(yb + 1) * (N + 1) + xa] + I[ya * (N + 1) + xa];
    const box = (x0, y0, x1, y1) => { let s = 0;   // inclusive, wrapped
      for (const [ya, yb] of y0 < 0 ? [[y0 + N, N - 1], [0, y1]] : y1 >= N ? [[y0, N - 1], [0, y1 - N]] : [[y0, y1]])
        for (const [xa, xb] of x0 < 0 ? [[x0 + N, N - 1], [0, x1]] : x1 >= N ? [[x0, N - 1], [0, x1 - N]] : [[x0, x1]]) s += rect(xa, ya, xb, yb);
      return s; };
    tiles++;
    for (let v = 0; v <= H0; v++) for (let u = -H0 + 1; u <= H0; u++) { if ((v === 0 && u <= 0) || u * u + v * v < rmin * rmin) continue;
      const x = (u + N) % N, i = v * N + x, c = lp[i]; let mx = true;
      for (let dy = -1; dy <= 1 && mx; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && lp[at(u + dx, v + dy)] > c) { mx = false; break; }
      if (!mx) continue;
      const p = c - (box(x - R, v - R, x + R, v + R) - box(x - 1, v - 1, x + 1, v + 1)) / ((2 * R + 1) ** 2 - 9);
      if (p > Math.log(10)) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const k = at(u + dx, v + dy); if (mark[k] !== t) { mark[k] = t; votes[k]++; if (tiles - 1 < 32) lo[k] |= 1 << (tiles - 1); else hi[k] |= 1 << (tiles - 33); } if (!dx && !dy) prom[k] += p; } } }
  if (tiles < 3) return null;
  // the peaks most tiles agree on (within a bin), centred on their prominence
  const need = Math.max(3, Math.ceil(0.1 * tiles)), cand = [];
  for (let v = 0; v <= H0; v++) for (let u = -H0 + 1; u <= H0; u++) { if ((v === 0 && u <= 0) || u * u + v * v < rmin * rmin) continue;
    const s = votes[at(u, v)]; if (s < need) continue; let mx = true, cu = 0, cv = 0, cw = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const k = at(u + dx, v + dy), s2 = votes[k];
      if ((dx || dy) && (s2 > s || (s2 === s && prom[k] > prom[at(u, v)]))) mx = false; cu += prom[k] * (u + dx); cv += prom[k] * (v + dy); cw += prom[k]; }
    if (!mx || !cw) continue;
    const g = grid && [u, v].every(a => { const m = Math.abs(a) % (N / 8); return m <= 1 || m >= N / 8 - 1; });
    if (!g) cand.push({ u: cu / cw, v: cv / cw, s: s / tiles, p: cw, lo: lo[at(u, v)], hi: hi[at(u, v)] }); }
  if (cand.length < 3) return null;
  cand.sort((a, b) => b.p - a.p); cand.length = Math.min(cand.length, 1200);
  // the lattice: a frequency folded into [-N/2, N/2) on both axes, as sampling does, and into the half plane
  const fold = (u, v) => { u = ((u + H0) % N + N) % N - H0; v = ((v + H0) % N + N) % N - H0; return v < 0 || (v === 0 && u < 0) ? [-u, -v] : [u, v]; };
  const near = (f, c, tol = 1.6) => Math.hypot(f[0] - c.u, f[1] - c.v) <= tol || (Math.abs(f[1]) < tol + 1 && Math.hypot(-f[0] - c.u, -f[1] - c.v) <= tol);
  const has = (f, list, but) => list.some(c => !but.includes(c) && near(f, c));
  const axis = c => Math.abs(c.u) <= 1.5 || Math.abs(c.v) <= 1.5, off = cand.filter(c => !axis(c)), top = [];
  // the strongest overall, and the strongest where they show (so a small picture on a page of type counts too)
  for (const list of [off, off.slice().sort((a, b) => b.p / b.s - a.p / a.s)]) { let n = 0;
    for (const c of list) { if (n >= 16) break; if (!top.some(d => Math.hypot(d.u - c.u, d.v - c.v) < 2.5)) top.push(c); n++; } }
  // a screen: a square lattice of dots, so two of the strongest peaks off the axes at the same distance and at right
  // angles (its base), with two more at their sum, difference or doubles, and none stronger halfway (then the lattice is
  // finer: lines of type, a table, a tiled floor). Each of the up to four screens of a colour print gives a base
  const pc = x => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
  const with_ = (b0, c) => (pc(c.lo & b0.lo) + pc(c.hi & b0.hi)) >= 0.8 * (pc(c.lo) + pc(c.hi));
  const in_ = (b0, c) => (pc(c.lo & b0.lo) + pc(c.hi & b0.hi)) >= 0.6 * (pc(b0.lo) + pc(b0.hi));
  const fund = [], lone = [], bare = c => c.s >= 0.7 && c.p / c.s / tiles >= Math.log(40);   // lone: pairs short only of their mates
  for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) { const a = top[i], b = top[j], ra = Math.hypot(a.u, a.v), rb = Math.hypot(b.u, b.v);
    if (Math.abs(ra - rb) > 0.02 * Math.max(ra, rb) + 1 || Math.abs(a.u * b.u + a.v * b.v) / ra / rb > 0.06) continue;   // not the same pitch at right angles
    // a point of a lattice that lies on the axes (type set in a grid, a table): its projections on the axes are peaks too,
    // and about as strong (a screen folded back by a resize has weaker ones there, where its folded harmonics land)
    if ([a, b].some(c => [fold(c.u, 0), fold(0, c.v)].every(f => has(f, cand.filter(d => axis(d) && with_(c, d) && d.p / d.s >= 0.5 * c.p / c.s), [])))) continue;
    const strong = cand.filter(c => c.p / c.s >= 0.5 * Math.min(a.p / a.s, b.p / b.s) && in_(a, c));
    if (has(fold((a.u + b.u) / 2, (a.v + b.v) / 2), strong, [a, b]) || has(fold((a.u - b.u) / 2, (a.v - b.v) / 2), strong, [a, b])) continue;
    const mates = cand.filter(c => in_(a, c));
    if ([fold(a.u + b.u, a.v + b.v), fold(a.u - b.u, a.v - b.v), fold(2 * a.u, 2 * a.v), fold(2 * b.u, 2 * b.v)].filter(f => has(f, mates, [a, b])).length < 2) { if (bare(a) && bare(b)) lone.push([a, b]); continue; }
    for (const c of [a, b]) if (!fund.includes(c)) fund.push(c); }
  // a print in colour has up to four screens, each at its own angle. Making the scan smaller can wipe out the screens'
  // harmonics, sums and doubles (the check above), but not their base frequencies. A texture rarely makes two such
  // square lattices at different angles over most of the frame: so two or more pairs, at angles 5 degrees or more
  // apart, with no peak in common, all four peaks in 70% of the tiles with picture and 40 times above the spectrum
  // around them on average, are screens too
  if (!fund.length) { const pick = [], ang = c => ((Math.atan2(c.v, c.u) * 180 / Math.PI) % 90 + 90) % 90, apart = (x, y) => { const d = Math.abs(x - y); return Math.min(d, 90 - d) >= 5; };
    for (const [a, b] of lone) if (!pick.some(([c, d]) => c === a || c === b || d === a || d === b || !apart(ang(c), ang(a)))) pick.push([a, b]);
    if (pick.length >= 2) for (const [a, b] of pick) fund.push(a, b); }
  if (!fund.length) return null;
  // the peaks to remove: those that show in the same tiles as the screen's strongest (at least 80% of theirs do), so the
  // screen's harmonics and sums, and not a texture elsewhere, nor lines of type beside the picture
  const b0 = fund[0], with0 = c => with_(b0, c);
  const keep = cand.filter(with0).sort((a, b) => b.p / b.s - a.p / a.s), pr = c => [+c.u.toFixed(2), +c.v.toFixed(2)];
  return { N, peaks: keep.map(pr), fund: fund.map(pr), share: +b0.s.toFixed(3), pitch: +(N / Math.hypot(b0.u, b0.v)).toFixed(2), tiles };
}
// a (2r+1) square box mean of a, in place (t: scratch), edges clamped
function dsBox(a, t, N, r) {
  for (let y = 0; y < N; y++) { const o = y * N; let s = 0; for (let x = -r; x <= r; x++) s += a[o + Math.min(N - 1, Math.max(0, x))];
    for (let x = 0; x < N; x++) { t[o + x] = s / (2 * r + 1); s += a[o + Math.min(N - 1, x + r + 1)] - a[o + Math.max(0, x - r)]; } }
  for (let x = 0; x < N; x++) { let s = 0; for (let y = -r; y <= r; y++) s += t[Math.min(N - 1, Math.max(0, y)) * N + x];
    for (let y = 0; y < N; y++) { a[y * N + x] = s / (2 * r + 1); s += t[Math.min(N - 1, y + r + 1) * N + x] - t[Math.max(0, y - r) * N + x]; } }
}
// the bins the filter may touch: within r of a peak or its mirror, away from the picture's own broad shapes
function dsMask(N, peaks, r) {
  const m = new Uint8Array(N * N), E = Math.ceil(r);
  for (const [pu, pv] of peaks) for (let dv = -E; dv <= E; dv++) for (let du = -E; du <= E; du++) {
    const u = Math.round(pu) + du, v = Math.round(pv) + dv; if (Math.hypot(u - pu, v - pv) > r || u * u + v * v < (N / 40) ** 2) continue;
    const x = ((u % N) + N) % N, y = ((v % N) + N) % N; m[y * N + x] = 1; m[((N - y) % N) * N + (N - x) % N] = 1; }
  return m;
}
// the filter, on rows r0..r1 of a w x H image whose rows oy.. are in px (RGBA bytes; those rows are changed in place),
// px reaching the rows dsSpan gives. Tiles of N, half a tile apart, Hann windowed (so they sum to 1). The picture's own
// spectrum near a bin is the mean power of the bins around it that are not near a screen peak. A tile in which the
// screen's main peaks do not stand 20 times above that (paper, type, a picture that is not screened) is left as it is.
// In the others, the bins near the strongest 48 peaks up to a little past the screen's frequency f0 (the moiré, the
// screens' own frequencies) that stand more than twice above it are pulled down to that: all the way at strength s = 1,
// half way (in log power) at 0.5; and above 0.8 f0, where a halftone holds no picture, only more of the screen, a
// smooth roll-off (f0 = 0: none, for a screen the scan undersamples). Returns the number of tiles changed
// sRGB to linear light and back, on the scale 0..255, carried on past both ends (so that one undoes the other)
// (tables over 0..256 in steps of 1/16, read with linear interpolation; the formula past them)
function dsLinF(v) { const c = v / 255; return c <= 0.04045 ? v / 12.92 : 255 * ((c + 0.055) / 1.055) ** 2.4; }
function dsEncF(l) { const c = l / 255; return c <= 0.0031308 ? l * 12.92 : 255 * (1.055 * c ** (1 / 2.4) - 0.055); }
function dsTab(f) { const t = new Float64Array(4098); for (let i = 0; i < 4098; i++) t[i] = f(i / 16); return t; }
function descreenRows(px, w, H, oy, r0, r1, N, peaks, fund, s, f0) {
  const Rb = f0 > 0 ? Math.ceil(N / f0) : 3, TL = dsTab(dsLinF), TE = dsTab(dsEncF);
  const fft = dsFFT(N), win = dsWin(N), n2 = N * N, S = N / 2, [, , k0, k1] = dsSpan(r0, r1, N, H);
  const ar = new Float64Array(n2), ai = new Float64Array(n2), br = new Float64Array(n2), bi = new Float64Array(n2), P = new Float64Array(n2);
  const cr = new Float64Array(n2), ci = new Float64Array(n2), e = new Float64Array(n2), e2 = new Float64Array(n2), w2 = new Float64Array(n2), sc2 = new Float64Array(n2), ar0 = new Float64Array(n2), ai0 = new Float64Array(n2), br0 = new Float64Array(n2), bi0 = new Float64Array(n2);
  const acc = new Float32Array((r1 - r0) * w * 3);
  const lpOn = f0 > 0, mask = dsMask(N, peaks.filter(([a, b]) => !lpOn || Math.hypot(a, b) < 1.25 * f0).slice(0, lpOn ? 48 : 96), 1.5 + 2 * s), bins = []; for (let i = 0; i < n2; i++) if (mask[i]) bins.push(i);
  const R = 8, M = N + 2 * R + 1, IQ = new Float64Array(M * M), IM = new Float64Array(M * M), wrap = Int32Array.from({ length: M }, (_, x) => ((x - R) % N + N) % N);
  const fr = a => a < N / 2 ? a : a - N, mir = Int32Array.from({ length: n2 }, (_, i) => ((N - ((i / N) | 0)) % N) * N + (N - i % N) % N);
  // the ring the screen's own peaks lie in, searched in each tile too: peaks the page as a whole was too busy to show.
  // A screen the scan or a resize undersampled (f0 = 0) is folded all over the spectrum: then all of it but the
  // lowest frequencies (the picture's own broad shapes)
  const ring = [], hit = new Uint8Array(n2), D = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]], RA = f0 > 0 ? 0.6 * f0 : N / 16, RB = f0 > 0 ? 1.25 * f0 : N;
  for (let i = 0; i < n2; i++) { const y = (i / N) | 0, x = i % N, r = Math.hypot(fr(y), fr(x));
    if (r >= RA && r <= RB) ring.push(i, ...D.map(([dx, dy]) => ((y + dy + N) % N) * N + (x + dx + N) % N)); }
  const lpI = [], lpG = []; if (f0 > 0) { const ra = 0.7 * f0, wd = 0.25 * f0;
    for (let i = 0; i < n2; i++) { const r = Math.hypot(fr((i / N) | 0), fr(i % N)); if (r > ra) { lpI.push(i); lpG.push(1 - s * (1 - Math.exp(-(((r - ra) / wd) ** 2)))); } } }
  const key = fund.concat(peaks.filter(([u, v]) => Math.abs(u) > 1.5 && Math.abs(v) > 1.5).slice(0, 16));   // the screens' own frequencies and their strongest kin
  const main = key.map(([u, v]) => ((Math.round(v) % N + N) % N) * N + (Math.round(u) % N + N) % N);
  const fm = dsMask(N, key, 2.5), fbins = []; for (let i = 0; i < n2; i++) if (fm[i]) fbins.push(i);
  let changedTiles = 0;
  for (let ky = k0; ky <= k1; ky++) { const ys = -S + ky * S;
    for (let xs = -S; xs < w; xs += S) {
      dsLoad(px, w, H, oy, xs, ys, N, win, ar, ai, br, bi, false);
      let m0 = 0, m1 = 0; for (let i = 0; i < n2; i += 7) { const v = ar[i] + ai[i] + br[i]; m0 += v; m1 += v * v; }
      const cnt = Math.ceil(n2 / 7), flat = m1 / cnt - (m0 / cnt) ** 2 < 9 * 2.5;   // a sd under about 1.5 levels per channel: paper
      let changed = false;
      if (!flat && bins.length) {
        fft(ar, ai, false); fft(br, bi, false); ar0.set(ar); ai0.set(ai); br0.set(br); bi0.set(bi);
        for (let i = 0; i < n2; i++) { const j = mir[i]; P[i] = (ar[i] * ar[i] + ai[i] * ai[i] + ar[j] * ar[j] + ai[j] * ai[j]) / 2 + br[i] * br[i] + bi[i] * bi[i]; }
        // the unmasked power near each bin: integral images over the spectrum wrapped R bins past each edge
        for (let y = 0; y < M - 1; y++) { let q = 0, c = 0; const sy = wrap[y] * N;
          for (let x = 0; x < M - 1; x++) { const i = sy + wrap[x]; if (!mask[i]) { q += P[i]; c++; } const o = (y + 1) * M + x + 1; IQ[o] = IQ[o - M] + q; IM[o] = IM[o - M] + c; } }
        const box = (I, a, b, r) => { const y0 = a + R - r, y1 = a + R + r + 1, x0 = b + R - r, x1 = b + R + r + 1; return I[y1 * M + x1] - I[y0 * M + x1] - I[y1 * M + x0] + I[y0 * M + x0]; };
        const near = i => { const a = (i / N) | 0, b = i % N; let c = box(IM, a, b, 4); if (c >= 16) return box(IQ, a, b, 4) / c; c = box(IM, a, b, R); return c >= 16 ? box(IQ, a, b, R) / c : -1; };
        let on = false; for (const i of main) { const bg = near(i); if (bg > 0 && P[i] > 20 * bg) { on = true; break; } }
        if (on) for (const i of bins) { const bg = 2 * near(i); if (bg <= 0 || P[i] <= bg) continue;
          const g = Math.pow(bg / P[i], s / 2); ar[i] *= g; ai[i] *= g; br[i] *= g; bi[i] *= g; changed = true; }
        if (on && ring.length) { const extra = [];
          for (let q = 0; q < ring.length; q += 9) { const i = ring[q]; if (mask[i]) continue; const p = P[i]; let mx = true; for (let d = 1; d < 9; d++) if (P[ring[q + d]] > p) { mx = false; break; }
            if (!mx) continue; const bg = near(i); if (bg > 0 && p > 20 * bg) for (let d = 0; d < 9; d++) { const k = ring[q + d]; if (!mask[k] && !hit[k]) { hit[k] = 1; extra.push(k); } } }
          for (const i of extra) { hit[i] = 0; const bg = 2 * near(i); if (bg <= 0 || P[i] <= bg) continue;
            const g = Math.pow(bg / P[i], s / 2); ar[i] *= g; ai[i] *= g; br[i] *= g; bi[i] *= g; changed = true; } }
        // above the screen's own frequency a halftone carries no picture, only more of the screen: a smooth roll-off there
        if (on && lpI.length) { for (let k = 0; k < lpI.length; k++) { const i = lpI[k], g = lpG[k]; ar[i] *= g; ai[i] *= g; br[i] *= g; bi[i] *= g; } changed = true; }
        if (changed) {
          // where the screen is: the local strength of its own frequencies (red + green + blue), so type or a picture
          // beside it in the same tile is left as it was. cr, ci: those bins of the spectrum as it came, the rest 0
          cr.fill(0); ci.fill(0);
          for (const i of fbins) { const j = mir[i], rr = (ar0[i] + ar0[j]) / 2, ri = (ai0[i] - ai0[j]) / 2, gr = (ai0[i] + ai0[j]) / 2, gi = (ar0[j] - ar0[i]) / 2; cr[i] = rr + gr + br0[i]; ci[i] = ri + gi + bi0[i]; }
          fft(ar, ai, true); fft(br, bi, true); fft(cr, ci, true); changedTiles++;
          dsLoad(px, w, H, oy, xs, ys, N, win, P, e2, w2, e, false);   // P, e2, w2: the windowed tile as it was
          for (let i = 0; i < n2; i++) { const g = win[(i / N) | 0] * win[i % N], v = cr[i] / n2; e[i] = v * v / Math.max(g * g, 0.02); }
          dsBox(e, sc2, N, 8);
          for (let i = 0; i < n2; i++) { const t = Math.min(1, Math.max(0, (Math.sqrt(e[i]) - 8) / 16)), m = t * t * (3 - 2 * t), k = 1 - m;
            ar[i] = m * ar[i] / n2 + k * P[i]; ai[i] = m * ai[i] / n2 + k * e2[i]; br[i] = m * br[i] / n2 + k * w2[i]; e[i] = m; }
          // the light kept: smoothing a dot pattern in stored (gamma-encoded) values darkens it, as a pattern's tone is the
          // light its dots and paper reflect together. So in linear light the local mean (over about a screen period) is
          // brought back to the original's; where nothing was removed nothing changes
          let mm = 0; for (let i = 0; i < n2; i++) if (e[i] > mm) mm = e[i];
          if (mm > 0.01) for (const [o, f] of [[P, ar], [e2, ai], [w2, br]]) {
            for (let i = 0; i < n2; i++) { if (!(e[i] > 0)) { ar0[i] = 0; continue; } const g = Math.max(1e-3, win[(i / N) | 0] * win[i % N]); let v = f[i] / g, l;
              if (v >= 0 && v < 256) { const x = v * 16, j = x | 0; l = TL[j] + (x - j) * (TL[j + 1] - TL[j]); } else l = dsLinF(v); ai0[i] = l;
              v = o[i] / g; if (v >= 0 && v < 256) { const x = v * 16, j = x | 0; ar0[i] = TL[j] + (x - j) * (TL[j + 1] - TL[j]) - l; } else ar0[i] = dsLinF(v) - l; }
            dsBox(ar0, sc2, N, Rb);
            for (let i = 0; i < n2; i++) { const m = e[i]; if (!(m > 0)) continue; const g = win[(i / N) | 0] * win[i % N], wt = m * Math.min(1, g / 0.1), gg = Math.max(1e-3, g); if (!(wt > 0)) continue;
              const l = ai0[i] + wt * ar0[i]; let v; if (l >= 0 && l < 256) { const x = l * 16, j = x | 0; v = TE[j] + (x - j) * (TE[j + 1] - TE[j]); } else v = dsEncF(l); f[i] = v * gg; } }
        }
        else dsLoad(px, w, H, oy, xs, ys, N, win, ar, ai, br, bi, false);   // nothing to remove: the windowed tile as it was
      }
      const sc = 1;
      for (let y = Math.max(0, r0 - ys); y < Math.min(N, r1 - ys); y++) { const o = (ys + y - r0) * w;
        for (let x = Math.max(0, -xs); x < Math.min(N, w - xs); x++) { const i = y * N + x, k = (o + xs + x) * 3; acc[k] += ar[i] * sc; acc[k + 1] += ai[i] * sc; acc[k + 2] += br[i] * sc; } } } }
  for (let y = r0; y < r1; y++) for (let x = 0; x < w; x++) { const k = ((y - r0) * w + x) * 3, o = ((y - oy) * w + x) * 4;
    for (let c = 0; c < 3; c++) { const v = Math.round(acc[k + c]); px[o + c] = v < 0 ? 0 : v > 255 ? 255 : v; } }
  return changedTiles;
}
// ---- impulse noise (salt and pepper, dead and hot pixels) ------------------------------
// Made on the CPU, in workers (one strip each), once per setting, and kept on the photo as a cleaned source.
// strength 1..100 sets the detector threshold (7 robust sigmas down to 2); window 3 or 5 is the detection window.
const impulseOpts = p => !(p.impulse > 0) ? null : { k: +(7 - 5 * Math.min(100, p.impulse) / 100).toFixed(2), R: p.impulseWin === 5 ? 2 : 1 };
const IMP_HALO = 8;   // rows a strip needs around it: restoration looks up to 6 rows away, at flags that look 2 further
const IMP = { pool: null, failed: false };
function impulsePool() {
  if (IMP.pool || IMP.failed) return IMP.pool;
  try {
    const code = [impulseDenoise, dsFFT, dsLoad, dsWin, dsSpan, dsBox, dsMask, dsLinF, dsEncF, dsTab, descreenRows].map(f => f.toString()).join('\n') + '\nonmessage = e => { const d = e.data, px = new Uint8Array(d.buf); const n = d.op === "ds" ? descreenRows(px, d.w, d.H, d.oy, d.r0, d.r1, d.N, d.peaks, d.fund, d.s, d.f0) : impulseDenoise(px, d.w, d.h, d.k, d.R, d.r0, d.r1); postMessage({ id: d.id, buf: d.buf, n }, [d.buf]); };';
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
    IMP.pool = Array.from({ length: n }, () => new Worker(url)); IMP.seq = 0;
  } catch (e) { IMP.failed = true; IMP.pool = null; }
  return IMP.pool;
}
// cleans RGBA bytes in place; resolves the number of pixels restored. In workers, one strip of rows each, with the
// IMP_HALO rows around it that it reads. Every strip is worked on its own copy, and px is written only once all are
// done: a strip reads the rows of the strips beside it as they were. If a worker fails, the pool is stopped, and the
// strips not yet back are done here one at a time, so no strip is cleaned twice
async function impulseRun(px, w, h, k, R) {
  const pool = h >= 256 ? impulsePool() : null;
  if (!pool) return impulseDenoise(px, w, h, k, R);
  const rows = Math.ceil(h / pool.length), row = w * 4, strips = [];
  for (let y0 = 0; y0 < h; y0 += rows) strips.push([y0, Math.min(h, y0 + rows)]);
  const span = (y0, y1) => [Math.max(0, y0 - IMP_HALO), Math.min(h, y1 + IMP_HALO)];
  const here = (y0, y1) => { const [a, b] = span(y0, y1), q = px.slice(a * row, b * row); return { buf: q.buffer, a, n: impulseDenoise(q, w, b - a, k, R, y0 - a, y1 - a) }; };
  const stops = []; let dead = false;
  const kill = () => { if (dead) return; dead = true; IMP.failed = true; if (IMP.pool) IMP.pool.forEach(wk => wk.terminate()); IMP.pool = null; stops.forEach(f => f()); };
  const jobs = strips.map(([y0, y1], j) => new Promise(res => {   // null: the strip is to be done here
    const wk = pool[j], [a, b] = span(y0, y1), id = ++IMP.seq, buf = px.slice(a * row, b * row).buffer;
    const off = () => { wk.removeEventListener('message', on); wk.removeEventListener('error', err); };
    const on = e => { if (e.data.id !== id) return; off(); res({ buf: e.data.buf, a, n: e.data.n }); };
    const err = () => { off(); res(null); kill(); };
    stops.push(() => { off(); res(null); });
    wk.addEventListener('message', on); wk.addEventListener('error', err);
    try { wk.postMessage({ id, buf, w, h: b - a, k, R, r0: y0 - a, r1: y1 - a }, [buf]); } catch (e) { err(); }
  }));
  const out = await Promise.all(jobs);
  for (let j = 0; j < strips.length; j++) if (!out[j]) out[j] = here(...strips[j]);
  strips.forEach(([y0, y1], j) => px.set(new Uint8Array(out[j].buf, (y0 - out[j].a) * row, (y1 - y0) * row), y0 * row));
  return out.reduce((n, r) => n + r.n, 0);
}
// descreen in workers, one strip of rows each (on multiples of half a tile, with the rows around it that its tiles
// read); resolves the number of tiles changed. o: the screen (screenEst) with s (strength 0..1) and f0 (roll-off, bins).
// Every strip is worked on its own copy, and px is written only once all are done: a strip reads the rows of the strips
// beside it as they were. If a worker fails, the pool is stopped, and the strips not yet back are done here one at a
// time, so the main thread holds one strip's working memory, not the whole frame's
async function descreenRun(px, w, h, o) {
  const pool = h >= 512 && w * h >= 1e6 ? impulsePool() : null, S = o.N / 2, row = w * 4;
  if (!pool) return descreenRows(px, w, h, 0, 0, h, o.N, o.peaks, o.fund, o.s, o.f0);
  const rows = Math.ceil(h / pool.length / S) * S, strips = []; for (let r0 = 0; r0 < h; r0 += rows) strips.push([r0, Math.min(h, r0 + rows)]);
  const here = (r0, r1) => { const [a, b] = dsSpan(r0, r1, o.N, h), q = px.slice(a * row, b * row); return { buf: q.buffer, a, n: descreenRows(q, w, h, a, r0, r1, o.N, o.peaks, o.fund, o.s, o.f0) }; };
  const stops = []; let dead = false;
  const kill = () => { if (dead) return; dead = true; IMP.failed = true; if (IMP.pool) IMP.pool.forEach(wk => wk.terminate()); IMP.pool = null; stops.forEach(f => f()); };
  const jobs = strips.map(([r0, r1], j) => new Promise(res => {   // null: the strip is to be done here
    const wk = pool[j], [a, b] = dsSpan(r0, r1, o.N, h), id = ++IMP.seq, buf = px.slice(a * row, b * row).buffer;
    const off = () => { wk.removeEventListener('message', on); wk.removeEventListener('error', err); };
    const on = e => { if (e.data.id !== id) return; off(); res({ buf: e.data.buf, a, n: e.data.n }); };
    const err = () => { off(); res(null); kill(); };
    stops.push(() => { off(); res(null); });
    wk.addEventListener('message', on); wk.addEventListener('error', err);
    try { wk.postMessage({ op: 'ds', id, buf, w, H: h, oy: a, r0, r1, N: o.N, peaks: o.peaks, fund: o.fund, s: o.s, f0: o.f0 }, [buf]); } catch (e) { err(); }
  }));
  const out = await Promise.all(jobs);
  for (let j = 0; j < strips.length; j++) if (!out[j]) out[j] = here(...strips[j]);
  strips.forEach(([r0, r1], j) => px.set(new Uint8Array(out[j].buf, (r0 - out[j].a) * row, (r1 - r0) * row), r0 * row));
  return out.reduce((n, r) => n + r.n, 0);
}
// the halftone screen of a source, found once per source (Auto's statistics find it for the working copy). The 8-pixel
// JPEG grid is only where the file was saved: at its own size, not after a resize
function screenFor(img, src, px, w, h) {
  const c = img.scr; if (c && c.src === src) return c.r;
  let r = null; try { r = screenEst(px, w, h, !src.hdr && Math.abs((img.origW || img.w) - w) <= 1); } catch (e) { console.warn('halftone detection failed', e); }
  img.scr = { src, r }; return r;
}
// the screen's own frequency, where the roll-off starts; none when the scan undersamples the screen (under 2.6 px: what
// lies above it is folded back over the picture) or for a coarse one (over 12 px, a poster seen close)
const screenF0 = r => r.pitch >= 2.6 && r.pitch <= 12 ? r.N / r.pitch : 0;
const descreenOpts = p => !(p.descreen > 0) ? null : { s: +(Math.min(100, p.descreen) / 100).toFixed(2) };
// the CPU clean-ups of the source, as one job: descreen, then impulse noise
const cpuOpts = p => { const im = impulseOpts(p), ds = descreenOpts(p); return im || ds ? { key: (im ? impulseKey(im) : '-') + '|' + (ds ? ds.s : '-'), im, ds } : null; };
const impulseKey = o => o.k + ':' + o.R;
// a source the CPU clean-ups can read back as 8-bit sRGB and clean: an 8-bit one, or the float one of a 16-bit TIFF
// (display-referred, so its readback is the picture as shown); not a camera RAW's, whose float source keeps highlights
// above white for Highlights and Whites to bring back
const cpuReadable = src => !!src && (!src.hdr || !!src.fmt);
const impulseUsable = img => GL && img && img.id && cpuReadable(img.src) && !E.lost;
const impulseDone = (img, key) => img.imp && img.imp.src === img.src && img.imp.key === key;
// one job at a time per photo; a slider drag asks many times and only the latest setting is made next
async function impulsePump(img) {
  const q = img.impQ; if (q.busy) return; q.busy = true;
  try {
    while (q.want && impulseUsable(img) && !impulseDone(img, q.want.key)) {
      const { key, im, ds } = q.want, src = img.src, w = src.w, h = src.h;
      const show = S.cur === img && w * h > (ds ? 5e5 : 2e6); if (show) busy(true, ds ? 'Removing the halftone screen' : 'Removing impulse noise', 0.5);
      const px = E.readSource(src, w, h), px0 = src.hdr ? px.slice() : null, t0 = performance.now();
      let n = 0, dsr = null;
      try {
        if (ds) { const sc = screenFor(img, src, px, w, h), t1 = performance.now();
          dsr = sc ? { tiles: await descreenRun(px, w, h, Object.assign({ s: ds.s, f0: screenF0(sc) }, sc)), pitch: sc.pitch, screens: sc.fund.length / 2, ms: 0 } : { none: true };
          dsr.ms = Math.round(performance.now() - t1); }
        if (im) n = await impulseRun(px, w, h, im.k, im.R);
      } finally { if (show) busy(false); }
      const ms = Math.round(performance.now() - t0);
      if (img.src !== src || E.lost) continue;
      // a float source keeps its own pixels, and takes only what the clean-up changed
      const out = px0 ? E.sourceDelta(src, px0, px) : E.sourceFrom(new ImageData(new Uint8ClampedArray(px.buffer), w, h), w, h);
      if (img.imp) E.freeTex(img.imp.out.tex);
      img.imp = { src, key, out, n, ds: dsr, w, h, ms };
      if (S.cur === img) invalidate(0);
      q.waiters.splice(0).forEach(r => r());
    }
  } catch (e) { console.warn('source clean-up (descreen, impulse noise) failed', e); q.want = null; }
  finally { q.busy = false; q.waiters.splice(0).forEach(r => r()); }
}
const impQ = img => img.impQ || (img.impQ = { busy: false, want: null, waiters: [] });
function impulseAsk(img, o) {
  const q = impQ(img);
  q.want = o; impulsePump(img);
}
// the photo's source with impulse noise removed when the setting asks for it; until the worker is done, the last result
// made from this source (or the photo itself), and the view renders again when it lands
function impulseSrc(img, p) {
  const o = cpuOpts(p); if (!o || !impulseUsable(img)) return img && img.src;
  const key = o.key; if (impulseDone(img, key)) return img.imp.out;
  impulseAsk(img, o);
  return img.imp && img.imp.src === img.src ? img.imp.out : img.src;
}
// resolves once the source for p is ready (export, previews and agent tools wait for it); returns img.imp or null
async function impulseReady(img, p) {
  const o = cpuOpts(p); if (!o || !impulseUsable(img)) return null;
  const key = o.key;
  for (let tries = 0; tries < 4 && !impulseDone(img, key); tries++) {
    await new Promise(r => { impQ(img).waiters.push(r); impulseAsk(img, o); });
  }
  return impulseDone(img, key) ? img.imp : null;
}
function freeImpulse(img) { if (img && img.imp) { if (GL) E.freeTex(img.imp.out.tex); img.imp = null; } if (img && img.impQ) img.impQ.want = null; }
// the source the pipeline starts from: the photo itself, or its cleaned copy (impulse noise, JPEG blocks and ringing, sharpening halos),
// made once per setting and kept on the photo
// stripes and banding (row and column offsets), on the source; made once per setting and kept on the photo
const stripeOpts = p => !(p.stripes > 0) ? null : { T: (2 + 16 * Math.pow(Math.min(100, p.stripes) / 100, 2)) / 255, rows: p.stripeDir !== 2, cols: p.stripeDir !== 1 };
function stripeSrc(img, p, base) {
  const o = stripeOpts(p);
  if (!o || !GL || !E.float || !img || !img.id || !base || E.lost) return base;
  const key = o.T.toFixed(5) + ':' + o.rows + ':' + o.cols, d = img.stp;
  if (d && d.src === base && d.key === key) return d.out;
  if (d) freeStripes(img);
  const t0 = performance.now(), out = E.destripe(base, o);
  img.stp = { src: base, key, out, ms: Math.round(performance.now() - t0) }; return out;
}
function freeStripes(img) { if (img && img.stp) { if (GL && img.stp.out !== img.stp.src) E.freeTex(img.stp.out.tex); img.stp = null; } }
function deblockSrc(img, p) {
  const base = stripeSrc(img, p, impulseSrc(img, p));
  if (!GL || !img || !img.id || !img.src || img.src.hdr || base.hdr) return base;
  const B = 8 * img.w / (img.origW || img.w);
  const blk = B >= 4 && p.deblock > 0 ? Math.round(p.deblock) / 100 : 0;   // shrunk so far that the blocks are gone: nothing to do
  const halo = p.halo > 0 ? Math.round(p.halo) / 100 : 0;
  if (!blk && !halo) return base;
  const key = blk + ':' + halo, d = img.dbk;
  if (d && d.src === base && d.key === key) return d.out;
  if (d) E.freeTex(d.out.tex);
  img.dbk = { src: base, key, out: E.cleanSrc(base, { block: blk, B, ring: blk, halo, k: clamp(B / 8, 0.5, 1) }) }; return img.dbk.out;
}
function freeDeblock(img) { if (img && img.dbk) { if (GL) E.freeTex(img.dbk.out.tex); img.dbk = null; } }
// the HDR look (fast local Laplacian tone mapping), last of the source passes: on the cleaned source, made once per setting
const HDR_KEYS = ['hdr', 'hdrDetail', 'hdrBright', 'hdrContrast', 'hdrColor'];
const HDR_ONE_CLICK = { hdr: 65, hdrDetail: 30, hdrBright: 0, hdrContrast: 10, hdrColor: 15 };
const hdrOpts = p => !p.hdr ? null : { a: (p.hdr || 0) / 100, detail: (p.hdrDetail || 0) / 100, bright: (p.hdrBright || 0) / 100, contrast: (p.hdrContrast || 0) / 100, color: (p.hdrColor || 0) / 100 };
// A photo rendered through a stand-in with no id (Library thumbnails, compare and Sync previews of photos not open) gets
// its own uncached result, which renderWith frees after the render.
function toneSrc(img, p, base) {
  const o = hdrOpts(p);
  if (!o || !GL || !E.float || !img || !base || E.lost) { if (img && img.tmo) freeTone(img); return base; }
  if (!img.id) return E.toneMap(base, o);
  const key = HDR_KEYS.map(k => p[k] || 0).join(':'), d = img.tmo;
  if (d && d.src === base && d.key === key) return d.out;
  if (d) freeTone(img);
  const out = E.toneMap(base, o);
  img.tmo = { src: base, key, out }; return out;
}
function freeTone(img) { if (img && img.tmo) { if (GL && img.tmo.out !== img.tmo.src) E.freeTex(img.tmo.out.tex); img.tmo = null; } }
// every source pass, in order: impulse noise and descreen, stripes, JPEG blocks and halos, then the HDR look
const sourceFor = (img, p) => toneSrc(img, p, deblockSrc(img, p));
// true when the develop and finish passes would change nothing: no look, every tone, colour, detail and effect setting
// at rest, the curves straight and no masks (the source clean-ups and lens corrections are checked by the pipeline)
const DEV_KEYS = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'temp', 'tint', 'vibrance', 'saturation', 'texture', 'clarity', 'dehaze', 'sharpen', 'nr', 'nrColor', 'mottle', 'moire', 'deband',
  'pcHi', 'pcLi', 'pcDa', 'pcSh', 'vignette', 'grain', 'halation', 'bloom', 'dust', 'scratches', 'leak', 'diffuse', 'glow', 'tilt', 'motion'];
function devIdentity(p, e) {
  return !e._a && DEV_KEYS.every(k => !e[k]) && !p.masks.length && !(p.layers || []).some(l => l.on) && p.hsl.every(b => !b[0] && !b[1] && !b[2])
    && ['sh', 'mid', 'hi'].every(k => !p.grade[k][1] && !p.grade[k][2]) && ['rgb', 'r', 'g', 'b'].every(k => JSON.stringify(p.curve[k]) === '[[0,0],[1,1]]');
}
function renderWith(pipe, img, p, w, h, stage, o) {
  if (GL && needsTrans(p)) ensureTrans(img);
  const u = buildUniforms(img, p, o); const lut = buildLut(p, u._e); if (lut) E.setLut(lut); u.rawSrc = img.src; u.ident = !u.outSharp && devIdentity(p, u._e);
  const base = deblockSrc(img, p), src = toneSrc(img, p, base);
  E.render(pipe, src, u, w, h, stage, o.share); if (!img.id && src !== base) E.freeTex(src.tex); return u;
}
let lastPipeKey = '', snapKey = '', snapSeq = 0;
// what the image layers' masks look like now (their shapes, which raster, and every brush dab), so a change re-runs stage 0
const rasterIds = new WeakMap(); let rasterSeq = 0, stampGen = 0, layerMaskKey = '';
const rasterId = r => r ? (rasterIds.get(r) || (rasterIds.set(r, ++rasterSeq), rasterSeq)) : 0;
function layerMaskState(p) {
  if (!p.layers || !p.layers.some(l => l.on)) return ''; const ix = window.VignetteLayers.maskIndices(p.masks); if (!ix.size) return '';
  return JSON.stringify([[...ix].map(i => { const m = p.masks[i]; return [JSON.stringify(m, (k, v) => k === 'raster' || k === 'base' || k === 'adj' ? undefined : v), rasterId(m.raster)]; }), stampGen]);
}
// the snapshot shown left of the split, if any: its recipe with the current framing, so both halves line up
function cmpSnapP() {
  const c = S.cmpSnap, I = S.cur;
  if (!c || !I || !S.splitOn) return null;
  if (c.base) return S.baseCmp && S.baseCmp.for === I && S.baseCmp.b ? P : null;
  if (I.snaps.indexOf(c.snap) < 0) return null;
  return Object.assign({}, c.snap.P, { geo: P.geo });
}
function compareSnap(snap) {
  if (!snap || (S.cmpSnap && S.cmpSnap.snap === snap && S.splitOn)) { S.cmpSnap = null; snapKey = ''; if (S.splitOn) setSplit(false); }
  else { S.cmpSnap = { snap, seq: ++snapSeq }; snapKey = ''; if (!S.splitOn) setSplit(true); }
  renderSnaps(); invalidate(0);
}
function renderMain(stage) {
  const img = S.cur; if (!img) return;
  if (!GL) { render2D(); return; }
  const [w, h, s] = previewSize();
  const key = img.id + ':' + img.src.w + ':' + cropMode();
  if (key !== lastPipeKey) { stage = 0; lastPipeKey = key; }
  // a snapshot compared in the split: its own full render, at the same size and in the current framing, made again only
  // when the snapshot, the size or the framing changes; it may evict the source clean-up caches, so After then starts over
  if (S.cmpSnap && S.cmpSnap.base && S.splitOn) baseFor(img); else if (S.baseCmp) freeBase();
  const sp = cmpSnapP();
  // the base shot of a super-resolution: the current edit, so it renders whenever After does
  if (sp && S.cmpSnap.base) { const sk = JSON.stringify(['base', img.id, w, h, s, cropMode(), S.cmpSnap.seq]), st = sk === snapKey ? stage : 0;
    syncMasks(img, P); renderWith(snapPipe, S.baseCmp.b, P, w, h, st, { full: cropMode(), sel: -1, scale: s, seed: 0 }); snapKey = sk; stage = Math.min(stage, st); }
  else if (sp) { const sk = JSON.stringify([img.id, w, h, s, cropMode(), S.cmpSnap.seq, P.geo]);
    if (sk !== snapKey) { syncMasks(img, sp); renderWith(snapPipe, img, sp, w, h, 0, { full: cropMode(), sel: -1, scale: s, seed: 0 }); lutKey = ''; snapKey = sk; stage = 0; } }
  syncMasks(img, P);
  { const lk = layerMaskState(P); if (lk !== layerMaskKey) { layerMaskKey = lk; stage = 0; } }   // a layer's mask is applied in the first stage
  const t0 = performance.now(), sel = (S.overlay && showOverlayNow()) || S.flash || S.glow || S.touchOv || S.paintOv ? S.sel : -1;
  const sc = S.scrub, pa = sc ? Object.assign({}, P, { look: sc.a, lookAmt: sc.a === 'none' ? 0 : sc.amt }) : P;
  renderWith(mainPipe, img, pa, w, h, stage, { full: cropMode(), sel, scale: s, seed: 0 });
  if (sc && sc.b !== sc.a) renderWith(pipeB, img, Object.assign({}, P, { look: sc.b, lookAmt: sc.b === 'none' ? 0 : sc.amt }), w, h, 1, { full: cropMode(), sel, scale: s, seed: 0, share: mainPipe });
  lastRenderMs = performance.now() - t0;
}
const showOverlayNow = () => S.sel >= 0 && (S.tool === 'brush' || S.tool === 'linear' || S.tool === 'radial' || S.tool === 'pick' || S.maskPanel);
let viewGen = 0;
function frame(ts) {
  raf = 0; if (document.hidden || !S.cur) return;
  const [vw, vh] = viewSize(), dpr = DPR();
  const cw = Math.max(2, Math.round(vw * dpr)), ch = Math.max(2, Math.round(vh * dpr));
  if (glc.width !== cw || glc.height !== ch) { glc.width = cw; glc.height = ch; ovc.width = cw; ovc.height = ch; dirtyStage = Math.min(dirtyStage, 2); if (GL && mainPipe.w) { const [w, h] = previewSize(); if (w !== mainPipe.w || h !== mainPipe.h) dirtyStage = 0; } }
  let again = stepTweens(ts); const dt = clamp((ts - (frame.lt || ts)) / 1000, 0, 0.05); if (frame.lt && ts - frame.lt < 1500) S.frameMs = (S.frameMs || 16) * 0.7 + (ts - frame.lt) * 0.3; frame.lt = ts; // how long frames really take here
  if (S.intro) again = stepIntro(ts) || again;
  if (stepWipe(dt)) again = true; if (stepInertia(dt)) again = true;
  const fx = stepFx(ts); if (fx.again) again = true; S.fxu = fx;
  if (dirtyStage < 3) {
    if (GL) { const [w, h] = previewSize(); if (w !== mainPipe.w || h !== mainPipe.h) dirtyStage = 0; }
    const tr = performance.now(); S.fstat = { stage: dirtyStage }; renderMain(dirtyStage); viewGen++; dirtyStage = 3; scopeDirty = true; S.fstat.render = Math.round(performance.now() - tr);
    // a slider drag that cannot keep up at full resolution drops to the proxy until release
    if (S.dragging && GL && Math.max(mainPipe.w, mainPipe.h) > PROXY_MAX) { slowN = ts - lastFrameTs > 85 ? slowN + 1 : 0; if (slowN >= 3) { S.draft = true; slowN = 0; } }
    lastFrameTs = ts;
  } else if (thumbJobs.length) { const tt = performance.now(); runThumbJob(); again = true; S.fstat = { thumb: Math.round(performance.now() - tt) }; }
  const tv = performance.now(); drawView(); drawOverlay(); drawDirect(); drawExtra(); S.fview = Math.round(performance.now() - tv);
  if (S.wipe || S.touch || S.loupe || S.trail) again = true;
  // the scope readback stalls the GPU pipeline, so it runs only while something on screen shows it (histogram, curve,
  // a slider's drag histogram, a picker readout), and less often during a drag on a phone; anything else asks scopeFresh()
  if (scopeDirty && scopeLive()) { const busy = S.dragging || tweens.length || S.scrub || S.wipe;
    if (ts - lastScope > (busy && coarse ? 200 : 110)) { updateScope(); lastScope = ts; scopeDirty = false; } else again = true; }
  if (again || thumbJobs.length) schedule();
}
function drawView() {
  const r = viewRect(), [vw, vh] = viewSize();
  const split = S.before && !S.wipe && (reduceMotion || !S.cur) ? 2 : S.splitOn && !S.before ? S.split : -1;
  $('#lab-b').hidden = !(S.splitOn || S.before); $('#lab-a').hidden = !S.splitOn || S.before;
  const cs = S.splitOn && !S.before && GL && cmpSnapP() ? S.cmpSnap : null, bs = cs && cs.base && S.cur.lib.base;
  const lb = bs ? 'Base photo, bicubic ' + bs.scale + '×' : cs ? cs.snap.name : 'Before', la = bs ? 'Super-resolution' : cs ? 'Current' : 'After';
  if ($('#lab-b').textContent !== lb) $('#lab-b').textContent = lb; if ($('#lab-a').textContent !== la) $('#lab-a').textContent = la;
  $('#lab-b').style.top = $('#lab-a').style.top = Math.max(12, r[1] + 10) + 'px';
  if (S.splitOn && !S.before) { const sx = r[0] + r[2] * S.split; $('#lab-b').style.left = Math.max(12, r[0] + 10) + 'px'; $('#lab-a').style.right = Math.max(12, vw - r[0] - r[2] + 10) + 'px'; $('#lab-a').style.left = 'auto'; $('#lab-a').style.transform = 'none'; $('#lab-b').style.opacity = sx - r[0] < 70 ? 0 : 1; $('#lab-a').style.opacity = r[0] + r[2] - sx < 60 ? 0 : 1; }
  else { $('#lab-b').style.left = Math.max(12, r[0] + 10) + 'px'; $('#lab-b').style.opacity = 1; }
  if (!GL) { view2D(r, split); return; }
  const z = curZoom() * DPR(), pz = mainPipe.w / fullOut()[0];
  const pulse = 0.55 + 0.25 * Math.sin(performance.now() / 170), fxu = S.fxu || {};
  const ov = fxu.glow ? -fxu.glow : S.touchOv ? pulse : S.paintOv ? 0.45 : (S.overlay && showOverlayNow()) || S.flash ? 1 : 0, ovCol = S.touchOv ? [1, 0.97, 0.9] : S.paintOv ? (S.paint.mode === 'light' ? [1, 0.82, 0.5] : [0.4, 0.55, 1]) : null;
  const bk = fxu.breath || 1, rb = bk === 1 ? r : [r[0] - r[2] * (bk - 1) / 2, r[1] - r[3] * (bk - 1) / 2, r[2] * bk, r[3] * bk];
  const ovMode = !ovCol && ov > 0 && S.overlay ? ({ bw: 1, edge: 2 })[S.ovMode] || 0 : 0;
  const vo = { split, clip: S.clip === true ? 3 : S.clip || 0, overlay: ov, ovCol, ovMode, ovT: ovMode === 2 ? Math.round(performance.now() / 50) % 1000 / 20 : 0, proof: S.proof, nearest: z / pz > 2.5, minify: z / pz < 0.6, bg: appEl.dataset.theme === 'light' ? 0.42 : 0.062,
    mixB: S.scrub && S.scrub.b !== S.scrub.a ? S.scrub.t : 0, pipeB, left: cs ? snapPipe : null, wipe: wipeUniform(), devIn: fxu.devIn, shim: fxu.shim };
  // the GPU view pass is skipped when nothing it draws has changed (a tool switch or a panel change does not need it)
  const vr4 = [rb[0] / vw, rb[1] / vh, rb[2] / vw, rb[3] / vh], vkey = JSON.stringify([vr4, glc.width, glc.height, viewGen, Object.assign({}, vo, { pipeB: 0, left: cs ? snapKey : 0 })]);
  if (vkey !== drawView.key) { drawView.key = vkey; E.view(mainPipe, vr4, vo); }
  if (vo.ovMode === 2 && !reduceMotion) { clearTimeout(drawView.ant); drawView.ant = setTimeout(schedule, 60); }   // the marching edge marches
  const zt = S.zoom == null ? 'Fit' : Math.round(curZoom() * DPR() * 100) + '%'; const zv = $('#zoomv'); if (zv.textContent !== zt) zv.textContent = zt;
}

// ---- history ---------------------------------------------------------------------------
function commit(label, key) {
  const I = S.cur; if (!I) return;
  const top = I.hist[I.hi], now = Date.now();
  if (key && top && top.key === key && I.hi === I.hist.length - 1 && now - top.t < 1500) { top.P = cloneP(P); top.label = label; top.t = now; }
  else { I.hist.length = I.hi + 1; I.hist.push({ label, P: cloneP(P), t: now, key }); if (I.hist.length > 80) I.hist.shift(); I.hi = I.hist.length - 1; }
  afterChange();
}
// Undo and Redo say which history step they would take back or put back
function syncUndoTips() {
  const I = S.cur, u = $('#b-undo'), r = $('#b-redo'); if (!u || !r) return;
  const nm = s => { s = String(s || 'edit'); return s.length > 48 ? s.slice(0, 47) + '…' : s; };
  const ut = I && I.hi > 0 && I.hist[I.hi] ? 'Undo: ' + nm(I.hist[I.hi].label) : 'Nothing to undo';
  const rt = I && I.hi < I.hist.length - 1 && I.hist[I.hi + 1] ? 'Redo: ' + nm(I.hist[I.hi + 1].label) : 'Nothing to redo';
  const set = (b, t, k) => { const v = t + '  ' + k; if (b.dataset.tip !== v) { b.dataset.tip = v; b.setAttribute('aria-label', t); } };
  set(u, ut, 'Ctrl Z'); set(r, rt, 'Ctrl Shift Z');
}
syncers.push(syncUndoTips);
function afterChange() { syncUndoTips(); renderHistory(); persist(); queueThumb(S.cur); syncModDots(); if (!S.intro) hideInvite(true); dropReward(); syncCta(); }
function dropReward() { const r = $('#reward'); if (r) r.remove(); }
function setP(np) { const I = S.cur; I.P = P = np; S.sel = clamp(S.sel, P.masks.length ? 0 : -1, P.masks.length - 1); syncAll(); invalidate(0); }
function goHist(i) { const I = S.cur; if (i < 0 || i >= I.hist.length || i === I.hi) return; cancelTweens(); I.hi = i; setP(cloneP(I.hist[i].P)); afterChange(); }
const undo = () => { if (S.cur.hi > 0) { goHist(S.cur.hi - 1); toast('Undo: ' + S.cur.hist[S.cur.hi + 1].label, 1100); } };
const redo = () => { if (S.cur.hi < S.cur.hist.length - 1) { goHist(S.cur.hi + 1); toast('Redo: ' + S.cur.hist[S.cur.hi].label, 1100); } };
function persist() {
  const I = S.cur; if (I && I.dbid) { libSave(I); libDirty(I); return; } if (!I || (I.kind !== 'demo' && I.kind !== 'sample')) return;
  store.set(I.kind === 'sample' ? sampleStore(I.key) : 'img2.' + I.key, { P: recipeDiff(P), snaps: I.snaps.map(s => ({ name: s.name, P: recipeDiff(s.P) })) });
}
const fmtVal = (k, v) => { const d = rangeOf(k)[3]; const s = d ? v.toFixed(d) : String(Math.round(v)); return (v > 0 && rangeOf(k)[0] < 0 ? '+' : '') + s; };

// ---- tweens: sliders that move by themselves (Auto, Claude, paste, looks) ----------------
let tweens = [];
function tweenTo(target, ms) { // target: partial recipe of numeric leaves; resolves when done
  cancelTweens(true);
  if (reduceMotion) ms = 0;
  const items = [];
  // the HDR look is a full-size source pass, made once per setting: its keys jump to their value instead of tweening
  const walk = (dst, src, t) => { for (const k in t) { const v = t[k]; if (typeof v === 'number') { if (typeof src[k] === 'number' && src[k] !== v && !(dst === P && HDR_KEYS.includes(k))) items.push({ o: dst, k, a: src[k], b: v }); else dst[k] = v; } else if (v && typeof v === 'object' && !Array.isArray(v) && dst[k]) walk(dst[k], src[k], v); else if (Array.isArray(v) && Array.isArray(dst[k]) && dst[k].length === v.length && v.every(x => typeof x === 'number')) { v.forEach((x, i) => { if (dst[k][i] !== x) items.push({ o: dst[k], k: i, a: dst[k][i], b: x }); }); } else dst[k] = JSON.parse(JSON.stringify(v)); } };
  walk(P, P, target);
  return new Promise(res => {
    if (!items.length || !ms) { for (const it of items) it.o[it.k] = it.b; syncAll(); invalidate(0); res(); return; }
    tweens.push({ items, t0: 0, ms, res }); schedule();
  });
}
function stepTweens(ts) {
  if (!tweens.length) return false;
  for (const tw of tweens) {
    if (!tw.t0) tw.t0 = ts; const t = clamp((ts - tw.t0) / tw.ms, 0, 1), e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    for (const it of tw.items) it.o[it.k] = t >= 1 ? it.b : it.a + (it.b - it.a) * e;
    if (t >= 1) { tw.done = true; tw.res(); }
  }
  tweens = tweens.filter(t => !t.done); syncAll(); dirtyStage = 0; return tweens.length > 0;
}
function cancelTweens(finish) { for (const tw of tweens) { if (finish) for (const it of tw.items) it.o[it.k] = it.b; tw.res(); } tweens = []; }

// ---- thumbnails (filmstrip and looks) through the same pipeline ---------------------------
let thumbJobs = [];
function queueThumb(img) { if (!img) return; thumbJobs = thumbJobs.filter(j => !(j.kind === 'strip' && j.img === img)); thumbJobs.push({ kind: 'strip', img }); schedule(); }
function queueLooks() { thumbJobs = thumbJobs.filter(j => j.kind !== 'look'); for (const L of LOOKS) if (!L.legacy) thumbJobs.push({ kind: 'look', look: L.id }); schedule(); }
function runThumbJob() {
  const j = thumbJobs.shift(); if (!j) return;
  const img = j.kind === 'strip' ? j.img : S.cur; if (!img || S.imgs.indexOf(img) < 0) return; if (GL && img.kind === 'demo') demoPlaceholder(img); if (GL ? !img.src : !img.bitmap) return;
  let p = img.P, cv;
  if (j.kind === 'look') { p = cloneP(P); p.look = j.look; p.lookAmt = LOOK_AMT0; cv = lookCanvas[j.look] || (lookCanvas[j.look] = el('canvas')); } else cv = img.thumb;
  if (!cv) return;
  const [ow, oh] = outSize(img, p.geo), long = j.kind === 'look' ? 168 : 180, s = long / Math.max(ow, oh), w = Math.max(8, Math.round(ow * s)), h = Math.max(8, Math.round(oh * s));
  if (!GL) { const r = cpuRender(img, p, w, h, false); if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; } cv.getContext('2d').drawImage(r.after, 0, 0); return; }
  if (img === S.cur) syncMasks(img, p);
  renderWith(thumbPipe, img, p, w, h, 0, { scale: s, noRaster: img !== S.cur, sel: -1 });
  const px = E.readFinal(thumbPipe);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  const id = new ImageData(new Uint8ClampedArray(px.buffer), w, h); for (let i = 3; i < px.length; i += 4) px[i] = 255;
  cv.getContext('2d').putImageData(id, 0, 0);
  lutKey = ''; if (j.kind === 'look') lookThumbDone(j.look); else { inviteThumbs(); if (img === S.cur) refreshTemplateTiles(); }
}

// ---- scopes -------------------------------------------------------------------------------
const scopeC = $('#scope-c'), scopeX = scopeC.getContext('2d');
let scopeData = null, lumHist = new Float32Array(256);
// does anything visible need the scope live right now: the histogram, a slider's drag histogram, a picker readout
const shown = e => !!(e && e.offsetWidth && e.offsetHeight && !e.closest('[hidden]'));
const scopeLive = () => { const inv = $('#invite'); if (inv && !inv.hidden) return false;
  return shown($('#scope')) || shown($('#curve')) || !!document.querySelector('.sl.drag .shist') || !!S.touch || S.tool === 'pick' || S.tool === 'wb'; };
function scopeFresh() { if (scopeDirty && S.cur && (!GL || mainPipe.fin)) { updateScope(); scopeDirty = false; } return scopeData; }
// when the histogram or the curve comes into view, bring it up to date
if (window.IntersectionObserver) { const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) schedule(); }); requestAnimationFrame(() => ['#scope', '#curve'].forEach(q => { const e = $(q); if (e) io.observe(e); })); }
function updateScope() {
  let d;
  if (GL) { if (!mainPipe.fin) return; d = E.readSmall(mainPipe); } else d = small2D();
  if (!d) return; scopeData = d;
  const { px, w, h } = d, W = scopeC.width, H = scopeC.height;
  scopeX.globalCompositeOperation = 'source-over'; scopeX.fillStyle = '#0a0a0a'; scopeX.fillRect(0, 0, W, H);
  scopeX.strokeStyle = '#1e1e1e'; scopeX.lineWidth = 1; scopeX.beginPath(); for (let i = 1; i < 4; i++) { scopeX.moveTo(Math.round(W * i / 4) + .5, 0); scopeX.lineTo(Math.round(W * i / 4) + .5, H); } scopeX.stroke();
  const hr = new Uint32Array(256), hg = new Uint32Array(256), hb = new Uint32Array(256), hl = new Uint32Array(256); let cl = 0, chh = 0, n = 0;
  for (let i = 0; i < px.length; i += 4) { const r = px[i], g = px[i + 1], b = px[i + 2]; hr[r]++; hg[g]++; hb[b]++; hl[(r * 54 + g * 183 + b * 19) >> 8]++; n++; if (r >= 254 || g >= 254 || b >= 254) chh++; if (r <= 1 && g <= 1 && b <= 1) cl++; }
  for (let i = 0; i < 256; i++) lumHist[i] = hl[i];
  $('#clip-l').classList.toggle('hot', cl / n > 0.002); $('#clip-h').classList.toggle('hot', chh / n > 0.002); { const c = S.clip === true ? 3 : S.clip || 0; $('#clip-l').classList.toggle('on', !!(c & 2)); $('#clip-h').classList.toggle('on', !!(c & 1)); }
  if (S.scope === 'hist') {
    let mx = 1; for (let i = 2; i < 254; i++) mx = Math.max(mx, hr[i], hg[i], hb[i]); mx *= 1.08;
    scopeX.globalCompositeOperation = 'lighter';
    const drawH = (hh, col) => { scopeX.fillStyle = col; scopeX.beginPath(); scopeX.moveTo(0, H); for (let i = 0; i < 256; i++) scopeX.lineTo(i / 255 * W, H - Math.min(1, Math.sqrt(hh[i] / mx)) * (H - 6)); scopeX.lineTo(W, H); scopeX.fill(); };
    drawH(hr, 'rgb(128,52,48)'); drawH(hg, 'rgb(46,110,58)'); drawH(hb, 'rgb(50,70,138)');
    scopeX.globalCompositeOperation = 'source-over'; scopeX.strokeStyle = 'rgba(255,255,255,.55)'; scopeX.lineWidth = 1.5; scopeX.beginPath();
    for (let i = 0; i < 256; i++) { const y = H - Math.min(1, Math.sqrt(hl[i] / mx)) * (H - 6); i ? scopeX.lineTo(i / 255 * W, y) : scopeX.moveTo(0, y); } scopeX.stroke();
  } else {
    const WW = 300, HH = 112; if (!updateScope.id) { updateScope.id = new ImageData(WW, HH); updateScope.acc = new Uint16Array(WW * HH * 3); updateScope.cv = document.createElement('canvas'); updateScope.cv.width = WW; updateScope.cv.height = HH; }
    const acc = updateScope.acc, id = updateScope.id; acc.fill(0);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4, cx = (x * WW / w) | 0;
      for (let c = 0; c < 3; c++) { const yy = HH - 1 - ((px[i + c] * (HH - 1) / 255) | 0); acc[(yy * WW + cx) * 3 + c]++; } }
    const k = 255 / Math.max(6, h * 0.11);
    for (let i = 0; i < WW * HH; i++) { id.data[i * 4] = Math.min(255, 12 + acc[i * 3] * k); id.data[i * 4 + 1] = Math.min(255, 12 + acc[i * 3 + 1] * k); id.data[i * 4 + 2] = Math.min(255, 12 + acc[i * 3 + 2] * k); id.data[i * 4 + 3] = 255; }
    updateScope.cv.getContext('2d').putImageData(id, 0, 0); scopeX.imageSmoothingEnabled = true; scopeX.drawImage(updateScope.cv, 0, 0, W, H);
    scopeX.strokeStyle = 'rgba(255,255,255,.12)'; scopeX.beginPath(); for (const v of [0.25, 0.5, 0.75]) { scopeX.moveTo(0, Math.round(H * v) + .5); scopeX.lineTo(W, Math.round(H * v) + .5); } scopeX.stroke();
  }
  if (typeof drawCurve === 'function') drawCurve();
}
// RGB under the pointer, from the scope's downsampled frame
function readoutAt(u, v) {
  const sp = $('#scope-rd').querySelectorAll('b');
  if (u != null) scopeFresh();
  if (!scopeData || u == null || u < 0 || u > 1 || v < 0 || v > 1) { sp.forEach(b => b.textContent = '--'); readoutExtra(null); return null; }
  const { px, w, h } = scopeData, i = (clamp(Math.floor(v * h), 0, h - 1) * w + clamp(Math.floor(u * w), 0, w - 1)) * 4;
  sp[0].textContent = (px[i] / 2.55).toFixed(0); sp[1].textContent = (px[i + 1] / 2.55).toFixed(0); sp[2].textContent = (px[i + 2] / 2.55).toFixed(0); readoutExtra(px[i], px[i + 1], px[i + 2]);
  return [px[i], px[i + 1], px[i + 2]];
}

// ---- hint line ------------------------------------------------------------------------------
// one first hint for every way a photo arrives: single open, multi-import, the end of the intro
function openedHint(delay) { setTimeout(() => { if (appEl.dataset.mode === 'simple') { hint(store.get('nudged', false) ? null : 'Swipe for looks', 2600); nudgeStrip(); } else hint('Drag any slider. Fix it with Auto.', 3600); }, delay || 0); }
function hint(msg, ms) { const h = $('#hint'); if (!msg) { h.hidden = true; return; } h.textContent = msg; h.hidden = false; h.style.opacity = 1; clearTimeout(hint.t); if (ms) hint.t = setTimeout(() => { h.style.opacity = 0; setTimeout(() => { h.hidden = true; }, 300); }, ms); }

// ---- intro: the before/after wipe sweeps once ---------------------------------------------------
function startIntro() { S.intro = { t0: 0 }; S.splitOn = true; S.split = 1; $('#b-split').classList.add('on'); syncCta(); schedule(); }
function stepIntro(ts) {
  const I = S.intro; if (!I.t0) I.t0 = ts; const t = (ts - I.t0) / 1000;
  const ease = x => x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
  if (reduceMotion) { S.split = 0.5; if (t > 4) endIntro(); return true; }
  if (S.cur && S.cur.upgrading && t < 12) { I.t0 = ts; S.split = 1; return true; }   // hold on the raw until the full-size render is in
  if (t < 1.3) S.split = 1; else if (t < 4.7) S.split = lerp(1, 0, ease((t - 1.3) / 3.4)); else { endIntro(); return false; }
  return true;
}
function endIntro() { if (!S.intro) return; S.intro = null; S.splitOn = false; $('#b-split').classList.remove('on'); syncCta(); openedHint(0); schedule(); }
// ============================================================================
// The library: every photo you open is kept on this device (IndexedDB: the
// original file, its recipe, its ratings and two small thumbnails). Nothing is
// uploaded. When IndexedDB is missing or full, the library keeps working in
// memory for this visit and says so.
// ============================================================================
const LAST_PHOTO = store.get('lastPhoto', null);   // read before boot selects a built-in photo
const LIB = { db: null, full: false, memRecs: new Map(), memBlobs: new Map(), memLooks: new Map(), memFolders: new Map(), note: '', ready: null, saveT: new Map(), jobs: [], pumping: false };
S.lib = [];
const LABELS = [['', 'None'], ['red', '#d8584c'], ['amber', '#d9a441'], ['green', '#5fae6a'], ['blue', '#5a8fe0'], ['purple', '#9d74d6']];
const labelCol = id => (LABELS.find(l => l[0] === id) || LABELS[0])[1];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

function libOpenDB() {
  return new Promise(res => {
    let r, done = false, fresh = false; const fin = v => { if (!done) { done = true; res(v); } };
    try { r = indexedDB.open(STORE_SLUG + '-library', 3); } catch (e) { fin(null); return; }
    r.onupgradeneeded = e => { fresh = !e.oldVersion; const d = r.result; if (!d.objectStoreNames.contains('photos')) d.createObjectStore('photos', { keyPath: 'id' }); if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs'); if (!d.objectStoreNames.contains('looks')) d.createObjectStore('looks', { keyPath: 'id' }); if (!d.objectStoreNames.contains('folders')) d.createObjectStore('folders', { keyPath: 'id' }); };
    r.onsuccess = () => { const db = r.result; if (!fresh) { fin(db); return; } libMigrate(db).then(() => fin(db), () => fin(db)); };
    r.onerror = () => fin(null); r.onblocked = () => fin(null);
    setTimeout(() => fin(null), 8000);
  });
}
// a library made under the old name: copy its photos and originals into the new database once, so a returning viewer keeps everything.
// The old database is opened without being created (an upgrade from version 0 is aborted) and is left in place.
function libMigrate(db) {
  return new Promise(res => {
    let o; try { o = indexedDB.open(OLD_SLUG + '-library'); } catch (e) { res(0); return; }
    o.onupgradeneeded = () => { try { o.transaction.abort(); } catch (e) {} };
    o.onerror = () => res(0); o.onblocked = () => res(0);
    o.onsuccess = () => {
      const od = o.result; const names = ['photos', 'blobs'].filter(n => od.objectStoreNames.contains(n));
      if (!names.length) { od.close(); res(0); return; }
      const rt = od.transaction(names, 'readonly'), got = {};
      for (const nm of names) { const st = rt.objectStore(nm); got[nm] = {}; st.getAll().onsuccess = ev => { got[nm].v = ev.target.result; }; st.getAllKeys().onsuccess = ev => { got[nm].k = ev.target.result; }; }
      rt.onerror = rt.onabort = () => { od.close(); res(0); };
      rt.oncomplete = () => { od.close(); let n = 0;
        try { const wt = db.transaction(names, 'readwrite');
          for (const nm of names) { const dst = wt.objectStore(nm), g = got[nm]; (g.v || []).forEach((v, i) => { nm === 'photos' ? dst.put(v) : dst.put(v, g.k[i]); n++; }); }
          wt.oncomplete = () => { __last.libMigrated = n; res(n); }; wt.onerror = wt.onabort = () => res(0); } catch (e) { res(0); } };
    };
  });
}
function libTx(store, mode, fn) {
  return new Promise((res, rej) => {
    let out; try { const tx = LIB.db.transaction(store, mode), rq = fn(tx.objectStore(store)); if (rq) rq.onsuccess = () => { out = rq.result; }; tx.oncomplete = () => res(out); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('aborted')); }
    catch (e) { rej(e); }
  });
}
function libFail(e) {
  if (LIB.full) return; LIB.full = true;
  const quota = e && (e.name === 'QuotaExceededError' || /quota/i.test(String(e.message || '')));
  LIB.note = quota ? 'Storage for this page is full: new photos and edits are kept until you close the page. Delete a few photos to make room.' : 'This browser is not letting the page store photos: they are kept until you close the page.';
  toast(LIB.note, 5200); syncLibNote();
}
const memOf = store => store === 'blobs' ? LIB.memBlobs : store === 'looks' ? LIB.memLooks : store === 'folders' ? LIB.memFolders : LIB.memRecs;
async function dbPut(store, val, key) {
  if (LIB.db && !LIB.full) { try { await libTx(store, 'readwrite', st => key == null ? st.put(val) : st.put(val, key)); return true; } catch (e) { console.warn('library write', e); libFail(e); } }
  memOf(store).set(key == null ? val.id : key, val); return false;
}
async function dbGet(store, key) {
  const m = memOf(store); if (m.has(key)) return m.get(key);
  if (!LIB.db) return null; try { return await libTx(store, 'readonly', st => st.get(key)); } catch (e) { return null; }
}
async function dbDel(store, key) { memOf(store).delete(key); if (!LIB.db) return; try { await libTx(store, 'readwrite', st => st.delete(key)); } catch (e) {} }
async function dbAll() { if (!LIB.db) return []; try { return await libTx('photos', 'readonly', st => st.getAll()); } catch (e) { return []; } }
async function libUsage() { try { const e = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null; return e && e.quota ? e : null; } catch (e) { return null; } }

// ---- records ---------------------------------------------------------------------------------------
function libMeta(o) { return Object.assign({ rating: 0, flag: 0, label: '', albums: [], added: Date.now(), blob: null, vcOf: null, thumb: null, thumb0: null, stale: true, url: null, url0: null }, o); }
function recOf(img) {
  const m = img.lib;
  return { id: img.dbid, name: img.name, w: img.w, h: img.h, origW: img.origW || img.w, origH: img.origH || img.h, exif: img.exif || null, stats: img.stats || null,
    rating: m.rating, flag: m.flag, label: m.label, albums: m.albums.slice(0, 20), added: m.added, blob: m.blob, vcOf: m.vcOf, thumb: m.thumb, thumb0: m.thumb0,
    fsrc: m.fsrc || null, missing: !!m.missing, base: m.base || null, P: cloneP(img.P), snaps: img.snaps.map(s => ({ name: s.name, P: cloneP(s.P) })), v: 3 };
}
// a recipe kept in this browser's library: the masks come back with their painted and detected pixels, brush masks included
// (a link or a sidecar cannot carry those, so sanitizeRecipe leaves brush masks out)
function restoreP(raw) {
  const p = sanitizeRecipe(raw); if (!raw || !Array.isArray(raw.masks)) return p;
  const px = r => r instanceof Uint8Array && r.length === MASK_RES * MASK_RES;
  p.masks = [];
  for (const s of raw.masks.slice(0, MAXM)) { const m = sanitizeMask(s, true); if (!m) continue;
    if (px(s.raster)) m.raster = s.raster; else if (m.type === 'brush') m.raster = new Uint8Array(MASK_RES * MASK_RES);
    if (px(s.base)) m.base = s.base; if (s.refined) m.refined = true; for (const k of ['edgeShift', 'edgeFeather']) if (Number.isFinite(s[k])) m[k] = s[k];
    p.masks.push(m); }
  return p;
}
function imgFromRec(r) {
  const img = makeImage({ name: String(r.name || 'Photo').slice(0, 80), kind: 'user', w: r.w, h: r.h, origW: r.origW, origH: r.origH, exif: r.exif, stats: r.stats });
  img.dbid = r.id; img.P = restoreP(r.P); img.snaps = Array.isArray(r.snaps) ? r.snaps.slice(0, 20).map(s => ({ name: String(s.name).slice(0, 40), P: restoreP(s.P) })) : [];
  img.hist = [{ label: 'From your library', P: cloneP(img.P), t: Date.now() }]; img.hi = 0;
  img.lib = libMeta({ rating: clamp(r.rating | 0, 0, 5), flag: clamp(r.flag | 0, -1, 1), label: LABELS.some(l => l[0] === r.label) ? r.label : '', albums: Array.isArray(r.albums) ? r.albums.map(String) : [], added: r.added || Date.now(), blob: r.fsrc ? null : (r.blob || r.id), fsrc: r.fsrc && typeof r.fsrc.root === 'string' && typeof r.fsrc.path === 'string' ? { root: r.fsrc.root, path: r.fsrc.path } : null, missing: !!r.missing, pending: !!r.fsrc && !r.thumb0, vcOf: r.vcOf || null, thumb: r.thumb || null, thumb0: r.thumb0 || null, stale: !r.thumb,
    base: r.base && r.base.w > 0 && r.base.h > 0 && r.base.scale > 1 ? { w: r.base.w, h: r.base.h, scale: r.base.scale, name: String(r.base.name || '').slice(0, 80) } : null });
  return img;
}
function libSave(img, now) {
  if (!img || !img.dbid) return;
  clearTimeout(LIB.saveT.get(img.dbid));
  const go = () => { LIB.saveT.delete(img.dbid); if (img.lib.fsrc) sidecarQueue(img); return dbPut('photos', recOf(img)); };
  if (now) return go(); LIB.saveT.set(img.dbid, setTimeout(go, 600));
}
const smallCanvas = (src, sw, sh, long) => { const s = long / Math.max(sw, sh), c = document.createElement('canvas'); c.width = Math.max(8, Math.round(sw * s)); c.height = Math.max(8, Math.round(sh * s)); const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, c.width, c.height); return c; };
const blobOf = (cv, q) => new Promise(res => { try { cv.toBlob(b => res(b), 'image/jpeg', q || 0.86); } catch (e) { res(null); } });

// called by openFiles for every new photo: store the original and make it a library record
async function libAdd(img, file) {
  img.dbid = uid(); img.lib = libMeta({ blob: img.dbid });
  const t0 = smallCanvas(img.bitmap, img.w, img.h, 360); img.lib.thumb0 = await blobOf(t0, 0.84);
  await dbPut('blobs', file, img.dbid);
  S.lib.unshift(img); await libSave(img, true); libDirty(img);
}
// decode the stored original back into a working image
async function libLoad(img) {
  if (img.src || img.bitmap) return true;
  const blob = await libOriginal(img); if (!blob) { if (!img.lib.fsrc) toast('The original of ' + img.name + ' is missing from this device'); return false; }
  try {
    const dec = await decodeOriginal(blob, SRC_MAX, svgOpts(img)), bmp = dec.bmp, fsrc = GL ? sourceOfDecoded(dec, SRC_MAX) : null;
    if (fsrc) { img.w = fsrc.w; img.h = fsrc.h; img.bitmap = bmp; img.src = fsrc.src; img.trans = null; setProxy(img); return true; }
    let w = bmp.width, h = bmp.height, src = bmp;
    if (Math.max(w, h) > SRC_MAX) { const k = SRC_MAX / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); src = smallCanvas(bmp, bmp.width, bmp.height, Math.max(w, h)); }
    img.w = w; img.h = h; img.bitmap = src; if (GL) img.src = E.sourceFrom(src, w, h); img.trans = null; setProxy(img); return true;
  } catch (e) { console.warn(e); toast('Could not decode ' + img.name); return false; }
}
function libUnload(img) {
  const i = S.imgs.indexOf(img); if (i >= 0) S.imgs.splice(i, 1);
  freeDeblock(img); freeStripes(img); freeImpulse(img); freeTone(img); if (GL && img.src) E.freeTex(img.src.tex); if (img.bitmap && img.bitmap.close) img.bitmap.close();
  img.src = null; img.bitmap = null; img.proxy = null;
}
// keep at most five of your photos decoded at once (the filmstrip); the rest wait in the library
function libTrimOpen(keep) { const open = S.imgs.filter(i => i.kind === 'user' && i !== keep && i !== S.cur); while (open.length > 4) libUnload(open.shift()); }
async function libOpen(img) {
  if (!img) return; if (S.cur === img) { closeLibrary(); return; }
  busy(true, 'Opening ' + img.name, 0.4); const ok = await libLoad(img); busy(false); if (!ok) return;
  if (S.imgs.indexOf(img) < 0) S.imgs.push(img);
  libTrimOpen(img); closeLibrary(); selectImage(img); renderStrip(); store.set('lastPhoto', img.dbid);
}
// boot: read the library, reopen the photo you were last editing
async function libBoot() {
  LIB.db = await libOpenDB();
  if (!LIB.db) { LIB.note = 'This browser is not letting the page store photos: they are kept until you close the page.'; }
  const recs = (await dbAll()).filter(r => r && r.id && r.w && r.h).sort((a, b) => (b.added || 0) - (a.added || 0));
  for (const r of recs) { try { S.lib.push(imgFromRec(r)); } catch (e) { console.warn('skipped a damaged record', e); } }
  try { await loadSavedLooks(); } catch (e) { console.warn('saved looks', e); }
  try { await loadFolders(); } catch (e) { console.warn('folders', e); }
  syncLibNote(); syncLibButton();
  const last = LAST_PHOTO, img = last && S.lib.find(i => i.dbid === last);
  if (img && !location.hash) { hideInvite(true); await libOpen(img); }
  return S.lib.length;
}
function libDirty(img) { if (!img || !img.lib) return; img.lib.stale = true; if (LIB.el && !LIB.el.hidden) libQueue(img); }

// ---- grid thumbnails: rendered through the same pipeline, from the stored small original when the photo is not open ----
function libQueue(img) { if (LIB.jobs.indexOf(img) < 0) LIB.jobs.push(img); libPump(); }
function libPump() {
  if (LIB.pumping) return; LIB.pumping = true;
  const step = async () => {
    const img = LIB.jobs.shift(); if (!img) { LIB.pumping = false; return; }
    try { await libRenderThumb(img); } catch (e) { console.warn('thumb', e); }
    requestAnimationFrame(() => setTimeout(step, 0));
  };
  requestAnimationFrame(step);
}
// any library photo through the pipeline with any recipe, at a small size (thumbnails, set previews)
async function libCanvas(img, p, long) {
  const [ow, oh] = outSize(img, p.geo), s = long / Math.max(ow, oh), w = Math.max(8, Math.round(ow * s)), h = Math.max(8, Math.round(oh * s));
  let cv = null, tmp = null;
  if (GL) {
    let src = img.src;
    if (!src) { if (!img.lib.thumb0) return null; const b = await createImageBitmap(img.lib.thumb0); src = tmp = E.sourceFrom(b, b.width, b.height); b.close && b.close(); }
    const proxy = { w: img.w, h: img.h, src, stats: img.stats };
    renderWith(thumbPipe, img === S.cur ? img : proxy, p, w, h, 0, { scale: s, noRaster: img !== S.cur, sel: -1, seed: 0 });
    const px = E.readFinal(thumbPipe); for (let i = 3; i < px.length; i += 4) px[i] = 255;
    cv = document.createElement('canvas'); cv.width = w; cv.height = h; cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.buffer), w, h), 0, 0);
    if (tmp) E.freeTex(tmp.tex); lutKey = ''; invalidate(1);
  } else if (img.bitmap) { cv = cpuRender(img, p, w, h, false).after; }
  else if (img.lib.thumb0) { const b = await createImageBitmap(img.lib.thumb0); cv = smallCanvas(b, b.width, b.height, long); }
  return cv;
}
async function libRenderThumb(img) {
  if (!img.lib || S.lib.indexOf(img) < 0) return;
  const cv = await libCanvas(img, img.P, 360);
  if (!cv) return;
  img.lib.thumb = await blobOf(cv, 0.86); img.lib.stale = false;
  if (img.lib.url) URL.revokeObjectURL(img.lib.url); img.lib.url = null;
  libSave(img); libTile(img);
}

// ---- the grid ---------------------------------------------------------------------------------------
const LV = { filter: store.get('libFilter', 'all'), sort: store.get('libSort', 'added'), size: store.get(isPhone() ? 'libSizeM' : 'libSize', isPhone() ? 112 : 176), sizeNow: 0, album: '', label: '', selecting: false, sel: new Set(), before: false, last: null, tiles: new Map() };
function openLibrary() {
  if (!LIB.el) buildLibrary();
  hideInvite(true); LIB.el.hidden = false; appEl.classList.add('lib-on'); LIB.el.classList.remove('in'); void LIB.el.offsetWidth; LIB.el.classList.add('in');
  renderLibrary(); for (const img of S.lib) { if (img.lib.pending || img.lib.missing) continue; if (img.lib.fsrc && !img.lib.thumb && !Object.keys(recipeDiff(img.P)).length) continue; if (img.lib.stale || !img.lib.thumb) libQueue(img); }
}
function closeLibrary() { if (!LIB.el || LIB.el.hidden) return; LIB.el.hidden = true; appEl.classList.remove('lib-on'); setLibSelecting(false); invalidate(0); }
const libVisible = () => !!(LIB.el && !LIB.el.hidden);
// the Library button is a toggle: pressed while the Library is showing, it goes back to the photo being edited
document.getElementById('b-lib').addEventListener('click', e => { if (libVisible() && S.cur) { e.stopImmediatePropagation(); e.preventDefault(); closeLibrary(); } }, true);
function syncLibNote() { if (LIB.noteEl) { LIB.noteEl.textContent = LIB.note; LIB.noteEl.hidden = !LIB.note; } }
function syncLibButton() { const b = $('#b-lib'); if (b) b.classList.toggle('dot', S.lib.length > 0); }
function buildLibrary() {
  const L = el('div'); L.id = 'lib'; L.hidden = true; L.setAttribute('role', 'region'); L.setAttribute('aria-label', 'Library');
  const hd = el('div', 'lhd'), back = ibtn('back', 'Back to the photo', closeLibrary); back.id = 'lib-back';
  const ttl = el('div', 'lttl'); ttl.append(el('h3', null, 'Library'), LIB.countEl = el('span', 'num'));
  const imp = el('button', 'btn pri'); imp.type = 'button'; imp.id = 'lib-import'; imp.append(icon('open'), el('span', null, 'Import')); imp.onclick = () => $('#file').click();
  const selB = el('button', 'btn ln'); selB.type = 'button'; selB.id = 'lib-select'; selB.append(icon('select'), el('span', null, 'Select')); selB.onclick = () => setLibSelecting(!LV.selecting); LIB.selB = selB;
  const selM = el('button', 'btn ln'); selM.type = 'button'; selM.id = 'lib-selmenu'; selM.appendChild(icon('chev')); selM.title = 'Select all, none, invert, or by flag, rating, label'; selM.setAttribute('aria-label', 'Selection options'); selM.setAttribute('aria-haspopup', 'menu');
  selM.onclick = e => { e.stopPropagation(); libSelMenu(selM); };
  const selG = el('div', 'lselg'); selG.append(selB, selM);
  const ba = el('button', 'btn ln'); ba.type = 'button'; ba.id = 'lib-before'; ba.append(icon('before'), el('span', null, 'Before')); ba.title = 'Show the originals (hold, or click to toggle)';
  ba.onclick = () => { LV.before = !LV.before; ba.classList.toggle('on', LV.before); renderLibrary(); };
  hd.append(back, ttl, el('span', 'sp'), ba, selG, imp);
  const bar = el('div', 'lbar');
  const fil = el('div', 'lfil'); LIB.filEl = fil;
  const sortSel = el('select', 'lsel-s'); sortSel.id = 'lib-sort'; sortSel.setAttribute('aria-label', 'Sort');
  [['added', 'Newest first'], ['taken', 'Date taken'], ['rating', 'Rating'], ['name', 'Name']].forEach(([v, t]) => { const o = el('option', null, t); o.value = v; sortSel.appendChild(o); });
  sortSel.value = LV.sort; sortSel.onchange = () => { LV.sort = sortSel.value; store.set('libSort', LV.sort); renderLibrary(); };
  const zoom = el('input'); zoom.type = 'range'; zoom.min = 96; zoom.max = 320; zoom.value = LV.size; zoom.id = 'lib-zoom'; zoom.setAttribute('aria-label', 'Thumbnail size'); zoom.oninput = () => libZoomTo(+zoom.value); LIB.zoomEl = zoom;
  bar.append(fil, el('span', 'sp'), sortSel, zoom);
  const note = el('div', 'lnote'); LIB.noteEl = note; note.hidden = !LIB.note; note.textContent = LIB.note;
  const grid = el('div', 'lgrid'); grid.id = 'lib-grid'; LIB.grid = grid;
  const empty = el('div', 'lempty'); LIB.emptyEl = empty;
  const foot = el('div', 'lfoot'); foot.id = 'lib-foot'; foot.hidden = true; LIB.foot = foot;
  const askRow = el('div', 'laskw'); buildLibAsk(askRow);
  L.append(hd, askRow, bar, note, grid, empty, foot);
  // pinch and ctrl-wheel zoom the grid, smoothly
  grid.addEventListener('wheel', e => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); libZoomTo(LV.size * Math.exp(-e.deltaY * 0.004)); }, { passive: false });
  const pts = new Map(); let pd = 0, ps = 0;
  grid.addEventListener('pointerdown', e => { if (e.pointerType !== 'touch') return; pts.set(e.pointerId, [e.clientX, e.clientY]); if (pts.size === 2) { const [a, b] = [...pts.values()]; pd = Math.hypot(a[0] - b[0], a[1] - b[1]); ps = LV.size; } });
  grid.addEventListener('pointermove', e => { if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, [e.clientX, e.clientY]); if (pts.size === 2 && pd > 0) { const [a, b] = [...pts.values()]; libZoomTo(ps * Math.hypot(a[0] - b[0], a[1] - b[1]) / pd); } });
  const up = e => { pts.delete(e.pointerId); if (pts.size < 2) pd = 0; }; grid.addEventListener('pointerup', up); grid.addEventListener('pointercancel', up);
  grid.style.touchAction = 'pan-y';
  libMarquee(grid);
  appEl.appendChild(L); LIB.el = L; buildFolderSide(L); libZoomTo(LV.size, true);
}
function libZoomTo(v, instant) {
  LV.size = isPhone() ? clamp(v, 84, 240) : clamp(v, 96, 320); store.set(isPhone() ? 'libSizeM' : 'libSize', Math.round(LV.size)); if (LIB.zoomEl) LIB.zoomEl.value = LV.size;
  if (instant || reduceMotion) { LV.sizeNow = LV.size; LIB.grid.style.setProperty('--sz', LV.size + 'px'); return; }
  if (LV.zt) return;
  const tick = () => { LV.sizeNow += (LV.size - LV.sizeNow) * 0.32; if (Math.abs(LV.size - LV.sizeNow) < 0.5) LV.sizeNow = LV.size; LIB.grid.style.setProperty('--sz', LV.sizeNow.toFixed(1) + 'px'); LV.zt = LV.sizeNow !== LV.size ? requestAnimationFrame(tick) : 0; };
  LV.zt = requestAnimationFrame(tick);
}
function libAlbums() { const s = new Set(); S.lib.forEach(i => i.lib.albums.forEach(a => s.add(a))); return [...s].sort(); }
function libFiltered() {
  let a = S.lib.filter(i => {
    const m = i.lib;
    if (!inFolder(i)) return false;
    if (LV.filter === 'picks' && m.flag !== 1) return false;
    if (LV.filter === 'rated' && m.rating < 3) return false;
    if (LV.filter === 'rejected' ? m.flag !== -1 : (LV.filter !== 'all' && m.flag === -1)) return false;
    if (LV.filter === 'edited' && !Object.keys(recipeDiff(i.P)).length) return false;
    if (LV.label && m.label !== LV.label) return false;
    if (LV.album && m.albums.indexOf(LV.album) < 0) return false;
    return true;
  });
  const taken = i => (i.exif && i.exif.taken) || '';
  const cmp = { added: (x, y) => y.lib.added - x.lib.added, taken: (x, y) => String(taken(y)).localeCompare(String(taken(x))) || y.lib.added - x.lib.added, rating: (x, y) => y.lib.rating - x.lib.rating || y.lib.added - x.lib.added, name: (x, y) => x.name.localeCompare(y.name) }[LV.sort] || (() => 0);
  return a.sort(cmp);
}
function renderLibFilters() {
  const f = LIB.filEl; f.textContent = '';
  const chip = (id, label) => { const b = el('button', 'lchip' + (LV.filter === id ? ' on' : ''), label); b.type = 'button'; b.dataset.f = id; b.onclick = () => { LV.filter = id; store.set('libFilter', id); renderLibrary(); }; f.appendChild(b); };
  chip('all', 'All'); chip('picks', 'Picks'); chip('rated', '3 stars +'); chip('edited', 'Edited'); chip('rejected', 'Rejected');
  const dots = el('div', 'ldots'); LABELS.slice(1).forEach(([id, c]) => { const d = el('button', 'ldot' + (LV.label === id ? ' on' : '')); d.type = 'button'; d.style.background = c; d.title = 'Only ' + id; d.setAttribute('aria-label', 'Only ' + id + ' label'); d.onclick = () => { LV.label = LV.label === id ? '' : id; renderLibrary(); }; dots.appendChild(d); }); f.appendChild(dots);
  const al = libAlbums(); if (al.length) { const s = el('select', 'lsel-s'); s.setAttribute('aria-label', 'Album'); const o0 = el('option', null, 'All albums'); o0.value = ''; s.appendChild(o0); al.forEach(a => { const o = el('option', null, a); o.value = a; s.appendChild(o); }); s.value = LV.album; s.onchange = () => { LV.album = s.value; renderLibrary(); }; f.appendChild(s); }
}
function renderLibrary() {
  if (!LIB.el) return; renderLibFilters();
  const list = libFiltered(), g = LIB.grid; g.textContent = ''; LV.tiles.clear();
  LIB.countEl.textContent = S.lib.length ? (list.length === S.lib.length ? S.lib.length + (S.lib.length === 1 ? ' photo' : ' photos') : list.length + ' of ' + S.lib.length) : '';
  // large folders: the first screens at once, the rest in slices so the page never stalls; no entrance animation past 60 tiles
  const tok = LV.rtok = (LV.rtok || 0) + 1, first = 120; g.classList.toggle('many', list.length > 60);
  const frag = document.createDocumentFragment(); for (let i = 0; i < Math.min(first, list.length); i++) frag.appendChild(libTileEl(list[i])); g.appendChild(frag);
  if (list.length > first) { let i = first; const more = () => { if (LV.rtok !== tok) return; const f = document.createDocumentFragment(), end = Math.min(list.length, i + 200); for (; i < end; i++) f.appendChild(libTileEl(list[i])); g.appendChild(f); if (i < list.length) setTimeout(more, 16); else __last.libRendered = list.length; }; setTimeout(more, 16); } else __last.libRendered = list.length;
  LIB.emptyEl.hidden = list.length > 0; LIB.emptyEl.textContent = '';
  if (!list.length) {
    if (!S.lib.length) {
      const b = el('button', 'big'); b.type = 'button'; b.append(icon('open'), el('span', null, 'Open your photos')); b.onclick = () => $('#file').click();
      LIB.emptyEl.append(el('div', 'lart'), el('h4', null, 'Your library is empty'), el('p', null, 'Bring in a batch: pick many photos at once, drop a folder’s worth here, or paste one. They stay on this device.'), b);
    } else LIB.emptyEl.append(el('p', null, 'Nothing matches this filter.'));
  }
  renderLibFoot();
}
function libTileEl(img) {
  const t = el('div', 'ltile'); t.tabIndex = 0; t.setAttribute('role', 'button'); t.setAttribute('aria-label', img.name); t.dataset.id = img.dbid; t._img = img;
  const fr = el('div', 'lfr'), im = el('img'); im.alt = ''; im.draggable = false; fr.appendChild(im);
  const badges = el('div', 'lbad'), name = el('div', 'lnm'), chk = el('span', 'lchk');
  t.append(fr, chk, badges, name, moreBtn(img, 'lmore')); LV.tiles.set(img, t); libTile(img);
  t.onclick = e => {
    if (LV.selecting || e.shiftKey || e.metaKey || e.ctrlKey) { libToggleSel(img, e.shiftKey); return; }
    libOpen(img);
  };
  t.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); libOpen(img); } else if (e.key === ' ') { e.preventDefault(); libToggleSel(img); } };
  t.onmouseenter = () => { LV.hover = img; }; t.onfocus = () => { LV.hover = img; };
  // touch: long-press starts selecting
  // the press is also timed from the events themselves, so a busy main thread (thumbnails rendering) cannot turn a long press into a tap
  let lp = 0, lpT = 0; const lpFire = () => { lp = -1; if (!LV.selecting) setLibSelecting(true); libToggleSel(img); };
  t.addEventListener('pointerdown', e => { if (e.pointerType !== 'touch') return; lpT = e.timeStamp; lp = setTimeout(lpFire, 480); });
  const cl = () => { if (lp > 0) clearTimeout(lp); }; t.addEventListener('pointerup', e => { if (lp > 0 && e.pointerType === 'touch' && e.timeStamp - lpT >= 480) { clearTimeout(lp); lpFire(); return; } cl(); }); t.addEventListener('pointercancel', cl); t.addEventListener('pointermove', e => { if (e.pointerType === 'touch' && lp > 0 && (Math.abs(e.movementX) + Math.abs(e.movementY)) > 6) clearTimeout(lp); });
  t.addEventListener('click', e => { if (lp === -1) { e.stopImmediatePropagation(); lp = 0; } }, true);
  return t;
}
function libTile(img) {
  const t = LV.tiles.get(img); if (!t) return; const m = img.lib, im = t.querySelector('img');
  const blob = LV.before ? m.thumb0 : (m.thumb || m.thumb0), key = LV.before ? 'url0' : m.thumb ? 'url' : 'url0';
  if (blob && !m[key]) m[key] = URL.createObjectURL(blob);
  if (blob && im.src !== m[key]) { im.src = m[key]; }
  const ar = img.w / img.h; t.style.setProperty('--ar', String(clamp(ar, 0.5, 2)));
  t.classList.toggle('sel', LV.sel.has(img)); t.classList.toggle('rej', m.flag === -1); t.classList.toggle('cur', img === S.cur); t.classList.toggle('stale', !!m.stale && !LV.before); t.classList.toggle('pend', !!m.pending && !m.thumb0); t.classList.toggle('miss', !!m.missing);
  const b = t.querySelector('.lbad'); b.textContent = '';
  if (m.rating) { const st = el('span', 'lst', '★'.repeat(m.rating)); st.setAttribute('aria-label', m.rating + ' stars'); b.appendChild(st); }
  if (m.flag === 1) b.appendChild(el('span', 'lpk', 'Pick')); if (m.flag === -1) b.appendChild(el('span', 'lpk rj', 'Reject'));
  if (m.vcOf) b.appendChild(el('span', 'lpk', 'Copy'));
  if (m.missing) b.appendChild(el('span', 'lpk rj', 'Missing')); else if (m.bad) b.appendChild(el('span', 'lpk rj', 'Cannot read'));
  if (m.label) { const d = el('i', 'llb'); d.style.background = labelCol(m.label); b.appendChild(d); }
  const rf = (img.exif && img.exif.raw) || (m.fsrc && RAW_RX.test(m.fsrc.path) && m.fsrc.path.split('.').pop().toUpperCase()); if (rf) b.appendChild(el('span', 'lpk lraw', rf));
  t.querySelector('.lnm').textContent = img.name;
}
function setLibSelecting(on) { LV.selecting = on; if (!on) LV.sel.clear(); if (LIB.el) { LIB.el.classList.toggle('selecting', on); LIB.selB.classList.toggle('on', on); LIB.selB.querySelector('span').textContent = on ? 'Done' : 'Select'; for (const img of LV.tiles.keys()) libTile(img); renderLibFoot(); } }
function libToggleSel(img, range) {
  if (!LV.selecting) setLibSelecting(true);
  if (range && LV.last) { const list = libFiltered(), a = list.indexOf(LV.last), b = list.indexOf(img); if (a >= 0 && b >= 0) { for (let i = Math.min(a, b); i <= Math.max(a, b); i++) LV.sel.add(list[i]); } }
  else if (LV.sel.has(img)) LV.sel.delete(img); else LV.sel.add(img);
  LV.last = img; libTile(img); if (range) for (const i of LV.tiles.keys()) libTile(i); renderLibFoot();
}
// ---- choosing what is selected: all, none, invert, by flag, rating or label, and dragging a box ---------------------
// all of these work on the photos the filters show, and leave the library in select mode
function libSelSync() { for (const i of LV.tiles.keys()) libTile(i); renderLibFoot(); }
function libSelAll() { setLibSelecting(true); libFiltered().forEach(i => LV.sel.add(i)); libSelSync(); }
function libSelNone() { if (!LV.selecting) return; LV.sel.clear(); LV.last = null; libSelSync(); }
function libSelInvert() { setLibSelecting(true); for (const i of libFiltered()) { if (LV.sel.has(i)) LV.sel.delete(i); else LV.sel.add(i); } libSelSync(); }
// add: keep what is already selected (Shift-click in the menu)
function libSelBy(fn, add) { setLibSelecting(true); if (!add) LV.sel.clear(); let n = 0; for (const i of libFiltered()) if (fn(i)) { LV.sel.add(i); n++; } libSelSync(); toast(n ? (add ? 'Added ' : 'Selected ') + n + (n === 1 ? ' photo' : ' photos') : 'No photos here match', 1400); return n; }
const LIB_SEL_BY = [
  ['Picks', i => i.lib.flag === 1], ['Rejected', i => i.lib.flag === -1], ['Unflagged', i => !i.lib.flag],
  ['5 stars', i => i.lib.rating >= 5], ['4 stars or more', i => i.lib.rating >= 4], ['3 stars or more', i => i.lib.rating >= 3], ['Unrated', i => !i.lib.rating],
  ['Edited', i => Object.keys(recipeDiff(i.P)).length > 0], ['Not edited', i => !Object.keys(recipeDiff(i.P)).length],
  ...LABELS.slice(1).map(([id]) => [id[0].toUpperCase() + id.slice(1) + ' label', i => i.lib.label === id])
];
function libSelMenu(anchor) {
  const old = $('#menu'); const again = old && old._for === 'libsel'; if (old) old.remove(); if (again) return;
  const m = el('div'); m.id = 'menu'; m.classList.add('pmenu', 'lselmenu'); m._for = 'libsel'; m.setAttribute('role', 'menu'); m.setAttribute('aria-label', 'Selection options');
  const shown = libFiltered().length;
  const it = (ic, label, fn, id, kb, off) => { const b = el('button'); b.type = 'button'; if (id) b.id = id; b.setAttribute('role', 'menuitem'); if (ic) b.appendChild(icon(ic)); b.appendChild(el('span', null, label)); if (kb) b.appendChild(el('kbd', null, kb)); if (off) b.disabled = true; b.onclick = e => { e.stopPropagation(); m.remove(); fn(e); }; m.appendChild(b); return b; };
  it('select', 'Select all', libSelAll, 'ls-all', MODK + ' A', !shown);
  it('x', 'Select none', libSelNone, 'ls-none', MODK + ' D', !LV.sel.size);
  it('invert', 'Invert selection', libSelInvert, 'ls-inv', MODK + ' I', !shown);
  m.appendChild(el('div', 'msep')); m.appendChild(el('div', 'mhead', 'Select by · Shift-click adds'));
  const ic = { Picks: 'flag', Rejected: 'reject', Edited: 'wand' };
  LIB_SEL_BY.forEach(([name, fn], k) => {
    if (k === 3 || k === 7 || k === 9) m.appendChild(el('div', 'msep'));
    const b = it(ic[name] || (/star/.test(name) ? 'star' : null), name, e => libSelBy(fn, e.shiftKey), 'ls-by-' + k, '', !shown);
    if (!b.querySelector('svg')) { const lab = LABELS.find(([id]) => name.toLowerCase().startsWith(id) && id); const d = el('i', 'mdot'); if (lab) d.style.background = lab[1]; b.prepend(d); }
  });
  m.style.position = 'fixed'; m.style.visibility = 'hidden'; appEl.appendChild(m);
  const a = anchor.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight, W = innerWidth, H = innerHeight;
  const x = Math.min(Math.max(8, a.right - w), W - w - 8); let y = a.bottom + 6; if (y + h > H - 8) y = Math.max(8, H - h - 8);
  m.style.left = x + 'px'; m.style.top = y + 'px'; m.style.right = 'auto'; m.style.visibility = '';
  m.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.stopPropagation(); m.remove(); anchor.focus(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); const bs = [...m.querySelectorAll('button:not(:disabled)')], i = bs.indexOf(document.activeElement); const nx = bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length]; if (nx) nx.focus(); }
  });
  const f = m.querySelector('button:not(:disabled)'); if (f) f.focus({ preventScroll: true });
}
// drag a box over the grid with the mouse to select the photos it touches: Shift or Ctrl/Cmd adds to the selection,
// Alt takes away. A drag can start on a tile (tiles are not draggable: dropping files from the desktop goes through the
// window's drop handler, which this never touches). Touch keeps scrolling and long-press.
function libMarquee(grid) {
  let D = null;
  const box = el('div', 'lmarq'); box.hidden = true;
  const pt = e => { const r = grid.getBoundingClientRect(); return [e.clientX - r.left + grid.scrollLeft, e.clientY - r.top + grid.scrollTop]; };
  const rects = () => { const r = grid.getBoundingClientRect(), out = []; for (const [img, t] of LV.tiles) { if (!t.isConnected) continue; const b = t.getBoundingClientRect(); out.push([img, b.left - r.left + grid.scrollLeft, b.top - r.top + grid.scrollTop, b.right - r.left + grid.scrollLeft, b.bottom - r.top + grid.scrollTop]); } return out; };
  const update = () => {
    if (!D || !D.on) return;
    const [x0, y0] = D.a, [x1, y1] = D.b, l = Math.min(x0, x1), t = Math.min(y0, y1), r = Math.max(x0, x1), b = Math.max(y0, y1);
    Object.assign(box.style, { left: l + 'px', top: t + 'px', width: (r - l) + 'px', height: (b - t) + 'px' });
    if (D.rs.length !== LV.tiles.size) D.rs = rects();   // more tiles rendered in, or a re-render
    const next = new Set(D.base);
    for (const [img, a, c, d, e] of D.rs) if (a < r && d > l && c < b && e > t) { if (D.mode === 'sub') next.delete(img); else next.add(img); }
    const changed = []; for (const i of LV.tiles.keys()) if (next.has(i) !== LV.sel.has(i)) changed.push(i);
    if (changed.length) { LV.sel.clear(); next.forEach(i => LV.sel.add(i)); changed.forEach(libTile); renderLibFoot(); }
  };
  // scroll the grid when the pointer sits near its top or bottom edge
  const auto = () => {
    if (!D || !D.on) return; const r = grid.getBoundingClientRect(), y = D.cy, edge = 40; let v = 0;
    if (y < r.top + edge) v = -Math.ceil((r.top + edge - y) / 3); else if (y > r.bottom - edge) v = Math.ceil((y - r.bottom + edge) / 3);
    if (v) { const s0 = grid.scrollTop; grid.scrollTop += Math.max(-30, Math.min(30, v)); if (grid.scrollTop !== s0) { D.b = [D.cx - r.left + grid.scrollLeft, D.cy - r.top + grid.scrollTop]; update(); } }
    D.raf = requestAnimationFrame(auto);
  };
  grid.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || D) return;
    if (e.target.closest('button, input, select, a, .lmore')) return;
    // past the content on the right edge is the scrollbar
    if (e.offsetX > grid.clientWidth && e.target === grid) return;
    D = { id: e.pointerId, a: pt(e), b: pt(e), x: e.clientX, y: e.clientY, cx: e.clientX, cy: e.clientY, on: false, mode: e.altKey ? 'sub' : (e.shiftKey || e.ctrlKey || e.metaKey) ? 'add' : 'new', tile: e.target.closest('.ltile') };
  });
  grid.addEventListener('pointermove', e => {
    if (!D || e.pointerId !== D.id) return; D.cx = e.clientX; D.cy = e.clientY;
    if (!D.on) {
      if (Math.hypot(e.clientX - D.x, e.clientY - D.y) < 6) return;
      D.on = true; try { grid.setPointerCapture(e.pointerId); } catch (_) {}
      if (!LV.selecting) setLibSelecting(true);
      D.base = D.mode === 'new' ? new Set() : new Set(LV.sel); D.rs = rects();
      grid.classList.add('marq'); box.hidden = false; if (box.parentNode !== grid) grid.appendChild(box);
      D.raf = requestAnimationFrame(auto);
    }
    e.preventDefault(); D.b = pt(e);
    if (!D.q) D.q = requestAnimationFrame(() => { if (D) { D.q = 0; update(); } });
  });
  const end = e => {
    if (!D || e.pointerId !== D.id) return; const was = D;
    if (was.on) {
      cancelAnimationFrame(was.raf); cancelAnimationFrame(was.q); was.b = pt(e); update(); box.hidden = true; grid.classList.remove('marq');
      // the click that follows the drag must not open or toggle the tile under the pointer
      const eat = ev => { ev.stopImmediatePropagation(); ev.preventDefault(); }; window.addEventListener('click', eat, { capture: true, once: true }); setTimeout(() => window.removeEventListener('click', eat, true), 0);
      if (LV.sel.size) LV.last = null;
    } else if (e.type === 'pointerup' && !was.tile && e.target === grid && LV.selecting && was.mode === 'new') libSelNone();   // a plain click on the empty grid clears the selection
    D = null;
  };
  grid.addEventListener('pointerup', end); grid.addEventListener('pointercancel', end); grid.addEventListener('lostpointercapture', e => { if (D && D.on) end(e); });
}
const libTargets = () => LV.sel.size ? [...LV.sel] : LV.hover ? [LV.hover] : [];
function libSetMeta(list, fn, label) { for (const img of list) { fn(img.lib); libSave(img); libTile(img); } if (label) toast(label, 1200); if (LV.filter !== 'all' || LV.label) renderLibrary(); }
function libKey(e) {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
  const list = libTargets(); const k = e.key;
  if (k === 'Escape') { e.stopPropagation(); if (LV.selecting) setLibSelecting(false); else closeLibrary(); return; }
  if ((e.metaKey || e.ctrlKey) && k.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); if (!batchUndo()) toast('Nothing to undo here. Each photo keeps its own history.'); return; }
  if ((e.metaKey || e.ctrlKey) && k.toLowerCase() === 'a') { e.preventDefault(); if (e.shiftKey) libSelNone(); else libSelAll(); return; }
  if ((e.metaKey || e.ctrlKey) && k.toLowerCase() === 'd') { e.preventDefault(); libSelNone(); return; }
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && k.toLowerCase() === 'i') { e.preventDefault(); libSelInvert(); return; }
  if (!list.length) return;
  if (/^[0-5]$/.test(k)) { e.preventDefault(); libSetMeta(list, m => { m.rating = +k; }, k === '0' ? 'Rating cleared' : k + (k === '1' ? ' star' : ' stars')); }
  else if (k === 'p' || k === 'P') { libSetMeta(list, m => { m.flag = 1; }, 'Picked'); }
  else if (k === 'x' || k === 'X') { libSetMeta(list, m => { m.flag = -1; }, 'Rejected'); }
  else if (k === 'u' || k === 'U') { libSetMeta(list, m => { m.flag = 0; }, 'Flag cleared'); }
  else if (/^[6-9]$/.test(k)) { const id = LABELS[+k - 5][0]; libSetMeta(list, m => { m.label = m.label === id ? '' : id; }); }
  else return;
  e.stopPropagation();
}

// ---- the selection bar: rate, flag, label, album, sync, match, quick develop, export, copy, delete ----
function renderLibFoot() {
  const f = LIB.foot; if (!f) return; const n = LV.sel.size; f.hidden = !LV.selecting; f.textContent = ''; LIB.footItems = []; if (!LV.selecting) return;
  const list = [...LV.sel];
  f.appendChild(el('span', 'lcount', n ? n + ' selected' : 'Tap photos to select'));
  const shown = libFiltered().length, qs = el('div', 'lqsel'); qs.setAttribute('role', 'group'); qs.setAttribute('aria-label', 'Selection');
  [['select', 'All', libSelAll, 'lib-sel-all', n >= shown], ['x', 'None', libSelNone, 'lib-sel-none', !n], ['invert', 'Invert', libSelInvert, 'lib-sel-inv', !shown]].forEach(([ic, label, fn, id, off]) => { const b = el('button', 'lact'); b.type = 'button'; b.id = id; b.append(icon(ic), el('span', null, label)); b.disabled = off; b.onclick = fn; qs.appendChild(b); });
  f.appendChild(qs);
  // every action below can fold into More when the bar is too wide for the window (libFootFit)
  const act = (ic, label, fn, id, need) => { const b = el('button', 'lact'); b.type = 'button'; if (id) b.id = id; b.append(typeof ic === 'string' ? icon(ic) : ic, el('span', null, label)); b.disabled = n < (need || 1); b.onclick = fn; f.appendChild(b); LIB.footItems.push({ b, label }); return b; };
  // stars and colour labels fold into one button each, with a small menu
  const same = k => { const v = list.length ? list[0].lib[k] : null; return list.every(i => i.lib[k] === v) ? v : null; };
  const rate = act('star', 'Rate', () => libPop(rate, 'rate', it => {
    const r0 = same('rating');
    for (let r = 5; r >= 1; r--) it(null, '★'.repeat(r) + '☆'.repeat(5 - r), () => libSetMeta(list, m => { m.rating = r; }, r + (r === 1 ? ' star' : ' stars')), String(r), r0 === r, 'lstarrow');
    it(null, 'No rating', () => libSetMeta(list, m => { m.rating = 0; }, 'Rating cleared'), '0', r0 === 0);
  }), 'lib-rate');
  const dot = el('i', 'ldoti'); const l0 = same('label'); if (l0) dot.style.background = labelCol(l0);
  const lab = act(dot, 'Label', () => libPop(lab, 'label', it => {
    LABELS.forEach(([id, c], k) => { const d = el('i', 'mdot' + (id ? '' : ' none')); if (id) d.style.background = c; it(d, id ? id[0].toUpperCase() + id.slice(1) : 'No label', () => { libSetMeta(list, m => { m.label = id; }); renderLibFoot(); }, id ? String(k + 5) : '', l0 === id); });
  }), 'lib-label');
  act('flag', 'Pick', () => libSetMeta(list, m => { m.flag = m.flag === 1 ? 0 : 1; }), 'lib-pick');
  act('reject', 'Reject', () => libSetMeta(list, m => { m.flag = m.flag === -1 ? 0 : -1; }), 'lib-reject');
  // the everyday ones first, so they stay out of More longest
  act('export', 'Export', () => libExportDialog(list), 'lib-export');
  act('copy', 'Copy edits', () => copySettings(null, list[0]), 'lib-copy').disabled = n !== 1;
  act('paste', 'Paste edits', () => pasteMany(list), 'lib-paste').disabled = !n || !S.clipP;
  act('reset', 'Reset edits', () => resetMany(list), 'lib-reset');
  act('trash', 'Delete', () => libDeleteDialog(list), 'lib-del');
  act('album', 'Album', () => libAlbumDialog(list), 'lib-album');
  act('sync', 'Sync settings', () => libSyncDialog(list), 'lib-sync');
  act('sparkle', 'Match look', () => libMatchDialog(list), 'lib-match', 2);
  act('compare', 'Compare', () => openCompare(list), 'lib-compare', 2);
  act('grid', 'Survey', () => openSurvey(list), 'lib-survey', 2);
  act('stack', 'Stack', () => libStackDialog(list), 'lib-stack', 2);
  act('set', 'Edit as a set', () => { if (n > SET_MAX) { toast('Select up to ' + SET_MAX + ' photos for a set'); return; } openSet(list); }, 'lib-set', 2);
  act('wand', 'Quick develop', () => libQuickDialog(list), 'lib-quick');
  if (typeof cullAvailable === 'function' && cullAvailable()) act('sparkle', 'Suggest picks', () => cullDialog(list), 'lib-cull', 2);
  act('layout', 'Story', () => { if (n < 2 || n > 4) { toast('Select 2 to 4 photos for a story'); return; } openStory(list); }, 'lib-story', 2);
  act('layers', 'Virtual copy', () => libVirtualCopy(list), 'lib-vc');
  act('info', 'Info', () => libInfo(list[0]), 'lib-info');
  const more = el('button', 'lact lmorebtn'); more.type = 'button'; more.id = 'lib-more'; more.append(icon('more'), el('span', null, 'More')); more.setAttribute('aria-haspopup', 'menu'); more.hidden = true;
  more.onclick = e => { e.stopPropagation(); libPop(more, 'more', it => { for (const x of LIB.footItems) if (x.b.hidden) { const ic = x.b.querySelector('svg, i'); it(ic ? ic.cloneNode(true) : null, x.label, () => x.b.click(), '', false, '', x.b.disabled); } }); };
  f.appendChild(more); LIB.moreB = more;
  libFootFit();
  if (!LIB.footRO && window.ResizeObserver) { LIB.footRO = new ResizeObserver(() => { if (!LIB.foot.hidden) libFootFit(); }); LIB.footRO.observe(LIB.el); }
}
// the bar never scrolls or clips: the actions that do not fit go, last first, into More
function libFootFit() {
  const f = LIB.foot, items = LIB.footItems || [], more = LIB.moreB; if (!f || f.hidden || !more) return;
  items.forEach(x => { x.b.hidden = false; }); more.hidden = true;
  if (f.scrollWidth <= f.clientWidth + 1) return;
  more.hidden = false;
  for (let i = items.length - 1; i >= 0 && f.scrollWidth > f.clientWidth + 1; i--) items[i].b.hidden = true;
}
// a small menu over a button in the library: it(icon, label, run, key, checked, cls, disabled)
function libPop(anchor, key, build) {
  const old = $('#menu'); const again = old && old._for === key; if (old) old.remove(); if (again) return;
  const m = el('div'); m.id = 'menu'; m.classList.add('pmenu', 'lpop'); m._for = key; m.setAttribute('role', 'menu');
  build((ic, label, fn, kb, on, cls, off) => {
    const b = el('button'); b.type = 'button'; b.setAttribute('role', on != null ? 'menuitemradio' : 'menuitem'); if (on != null) b.setAttribute('aria-checked', on ? 'true' : 'false'); if (cls) b.classList.add(cls); if (on) b.classList.add('on');
    if (ic) b.appendChild(ic); b.appendChild(el('span', null, label)); if (kb) b.appendChild(el('kbd', null, kb)); if (off) b.disabled = true;
    b.onclick = e => { e.stopPropagation(); m.remove(); fn(e); }; m.appendChild(b); return b;
  });
  m.style.position = 'fixed'; m.style.visibility = 'hidden'; appEl.appendChild(m);
  const a = anchor.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight, W = innerWidth, H = innerHeight;
  const x = Math.min(Math.max(8, a.left + a.width / 2 - w / 2), W - w - 8); let y = a.top - h - 8; if (y < 8) y = Math.min(a.bottom + 6, H - h - 8);
  m.style.left = x + 'px'; m.style.top = Math.max(8, y) + 'px'; m.style.right = 'auto'; m.style.visibility = '';
  m.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.stopPropagation(); m.remove(); anchor.focus(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); const bs = [...m.querySelectorAll('button:not(:disabled)')], i = bs.indexOf(document.activeElement); const nx = bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length]; if (nx) nx.focus(); }
  });
  const fb = m.querySelector('button.on:not(:disabled)') || m.querySelector('button:not(:disabled)'); if (fb) fb.focus({ preventScroll: true });
}
function libAlbumDialog(list) {
  const b = el('div'), inp = el('input', 'tin'); inp.placeholder = 'New album name'; inp.maxLength = 40; inp.id = 'lib-album-in';
  const ex = el('div', 'lchips'); libAlbums().forEach(a => { const c = el('button', 'lchip', a); c.type = 'button'; c.onclick = () => { add(a); }; ex.appendChild(c); });
  const add = name => { name = String(name || '').trim().slice(0, 40); if (!name) return; libSetMeta(list, m => { if (m.albums.indexOf(name) < 0) m.albums.push(name); }); closeDialog(); toast('Added to ' + name); renderLibrary(); };
  b.append(el('p', 'note', 'Albums are just names: a photo can be in several.'), ex, inp);
  const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Add'); go.type = 'button'; go.id = 'lib-album-go'; go.onclick = () => add(inp.value); ft.appendChild(go);
  inp.onkeydown = e => { if (e.key === 'Enter') add(inp.value); };
  openDialog('Add ' + list.length + (list.length === 1 ? ' photo' : ' photos') + ' to an album', b, ft); inp.focus();
}
// what Sync can carry, grouped the way a photographer thinks about it
const SYNC_GROUPS = [
  ['light', 'Light', ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks']],
  ['hdr', 'HDR look', ['hdr', 'hdrDetail', 'hdrBright', 'hdrContrast', 'hdrColor']],
  ['wb', 'White balance', ['temp', 'tint']],
  ['color', 'Colour', ['vibrance', 'saturation', 'hsl']],
  ['curve', 'Tone curve', ['curve']],
  ['grade', 'Colour grading', ['grade']],
  ['look', 'Look', ['look', 'lookAmt', 'lookMood']],
  ['detail', 'Detail', ['texture', 'clarity', 'dehaze', 'sharpen', 'sharpRadius', 'sharpMask', 'nr', 'nrColor', 'ca']],
  ['fx', 'Effects', ['vignette', 'vigMid', 'vigRound', 'vigFeather', 'grain', 'grainSize', 'grainRough', 'halation', 'bloom', 'dust', 'scratches', 'leak', 'leakType', 'leakRot', 'leakMode', 'diffuse', 'glow', 'tilt', 'tiltPos', 'tiltWidth', 'tiltAngle', 'motion', 'motionAngle', 'fxSeed']],
  ['masks', 'Gradient masks', ['masks']],
  ['geo', 'Crop and straighten', ['geo']],
  ['frame', 'Frame and border', ['frame']],
  ['text', 'Text', ['text']]
];
const SYNC_DEFAULT = ['light', 'wb', 'color', 'curve', 'grade', 'look', 'detail', 'fx'];
function syncSource(list) { return list.length === 1 && S.cur && S.cur.kind === 'user' && S.cur !== list[0] ? S.cur : list[0]; }
function refPicker(list, get, set, max) {
  const row = el('div', 'lrefs');
  list.slice(0, max || 14).forEach(img => { const t = el('button', 'lref' + (img === get() ? ' on' : '')); t.type = 'button'; t.title = img.name; const im = el('img'); im.alt = img.name; const bl = img.lib.thumb || img.lib.thumb0; if (bl) im.src = img.lib.url || (img.lib.url = URL.createObjectURL(bl)); t.appendChild(im); t.onclick = () => { set(img); row.querySelectorAll('.lref').forEach(q => q.classList.toggle('on', q === t)); }; row.appendChild(t); });
  return row;
}
function applySync(src, targets, groups, label) {
  label = label || 'Synced from ' + src.name;
  const sp = src === S.cur ? P : src.P; let n = 0;
  for (const img of targets) {
    if (img === src) continue;
    const t = img === S.cur ? P : img.P;
    for (const g of SYNC_GROUPS) if (groups.indexOf(g[0]) >= 0) for (const k of g[2]) {
      if (k === 'masks') { t.masks = t.masks.filter(m => m.type === 'brush' || m.type === 'sky' || m.type === 'subject').concat(cloneP(sp).masks.filter(m => m.type === 'linear' || m.type === 'radial' || m.type === 'lum' || m.type === 'color').map(m => Object.assign(m, { id: maskSeq++ }))).slice(0, MAXM); }
      else t[k] = typeof sp[k] === 'object' ? JSON.parse(JSON.stringify(sp[k])) : sp[k];
    }
    if (img === S.cur) { syncAll(); invalidate(0); commit(label); } else { img.hist.push({ label, P: cloneP(img.P), t: Date.now() }); img.hi = img.hist.length - 1; }
    libSave(img); libDirty(img); n++;
  }
  return n;
}
function libSyncDialog(list, srcIn) {
  const src = srcIn || syncSource(list), targets = (list.length === 1 && src !== list[0] ? list : list.filter(i => i !== src)); if (!src) return;
  const b = el('div'), on = new Set(store.get('syncGroups', SYNC_DEFAULT));
  const head = el('div', 'lsrc'); const im = el('img'); im.alt = ''; if (src.lib.thumb || src.lib.thumb0) { const u = src.lib.url || (src.lib.url = URL.createObjectURL(src.lib.thumb || src.lib.thumb0)); im.src = u; }
  head.append(im, el('div', null, 'From ' + src.name + ' to ' + (targets.length || 'no') + (targets.length === 1 ? ' other photo' : ' other photos')));
  b.appendChild(head);
  if (list.length > 1) { b.appendChild(el('p', 'note', 'The settings come from the highlighted photo. Tap another to use it instead.')); b.appendChild(refPicker(list, () => src, img => libSyncDialog(list, img))); }
  const grid = el('div', 'lgroups');
  const diff = recipeDiff(src === S.cur ? P : src.P);
  for (const [id, name, keys] of SYNC_GROUPS) {
    const lab = el('label', 'lgrp'), cb = el('input'); cb.type = 'checkbox'; cb.checked = on.has(id); cb.dataset.g = id; cb.onchange = () => { if (cb.checked) on.add(id); else on.delete(id); };
    const used = keys.some(k => k in diff); lab.append(cb, el('span', null, name), el('i', null, used ? 'set' : 'default')); lab.classList.toggle('used', used); grid.appendChild(lab);
  }
  const quick = el('div', 'lchips'); const all = el('button', 'lchip', 'All'), none = el('button', 'lchip', 'None'), dev = el('button', 'lchip', 'Develop only');
  [all, none, dev].forEach(x => { x.type = 'button'; quick.appendChild(x); });
  const set = ids => { on.clear(); ids.forEach(i => on.add(i)); grid.querySelectorAll('input').forEach(c => { c.checked = on.has(c.dataset.g); }); };
  all.onclick = () => set(SYNC_GROUPS.map(g => g[0])); none.onclick = () => set([]); dev.onclick = () => set(SYNC_DEFAULT);
  b.append(quick, grid, el('p', 'note', 'Painted masks and heal spots belong to one photo and are never synced.'));
  const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Sync'); go.type = 'button'; go.id = 'lib-sync-go'; go.disabled = !targets.length;
  go.onclick = () => { const g = [...on]; store.set('syncGroups', g); const n = applySync(src, targets, g); closeDialog(); toast('Synced ' + n + (n === 1 ? ' photo' : ' photos') + ' from ' + src.name); };
  ft.appendChild(go); openDialog('Sync settings', b, ft);
}
// match look: each photo first gets its own neutral exposure and white balance, then the source's look on top,
// so a dark frame and a bright one end up looking like the same roll
async function libStats(img) {
  if (img.stats) return img.stats; if (!img.lib.thumb0) return null;
  const b = await createImageBitmap(img.lib.thumb0), c = smallCanvas(b, b.width, b.height, 200), x = c.getContext('2d', { willReadFrequently: true });
  img.stats = computeStats(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height); return img.stats;
}
async function matchLook(src, targets) {
  const ss = await libStats(src); if (!ss) return 0; const a0 = autoParams(ss), sp = src === S.cur ? P : src.P; let n = 0;
  for (const img of targets) {
    if (img === src) continue; const st = await libStats(img); if (!st) continue; const a1 = autoParams(st), t = img === S.cur ? P : img.P;
    for (const k of DEVELOP_KEYS) t[k] = typeof sp[k] === 'object' ? JSON.parse(JSON.stringify(sp[k])) : sp[k];
    for (const k of ['exposure', 'temp', 'tint']) t[k] = clamp(Math.round((a1[k] + (sp[k] - a0[k])) * 100) / 100, rangeOf(k)[0], rangeOf(k)[1]);
    for (const k of ['whites', 'blacks', 'shadows', 'highlights']) t[k] = clamp(Math.round(a1[k] + (sp[k] - a0[k])), rangeOf(k)[0], rangeOf(k)[1]);
    if (img === S.cur) { syncAll(); invalidate(0); commit('Matched to ' + src.name); } else { img.hist.push({ label: 'Matched to ' + src.name, P: cloneP(img.P), t: Date.now() }); img.hi = img.hist.length - 1; }
    libSave(img); libDirty(img); n++;
  }
  return n;
}
function libMatchDialog(list) {
  const b = el('div'); let src = syncSource(list);
  b.appendChild(el('p', 'note', 'Every photo is first balanced on its own (exposure, white balance, highlights and shadows), then the look of the reference goes on top. Pick the reference:'));
  b.appendChild(refPicker(list, () => src, img => { src = img; }));
  const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Match ' + (list.length - 1) + ' to the reference'); go.type = 'button'; go.id = 'lib-match-go';
  go.onclick = async () => { go.disabled = true; const n = await matchLook(src, list); closeDialog(); toast('Matched ' + n + (n === 1 ? ' photo' : ' photos') + ' to ' + src.name, 2600); };
  ft.appendChild(go); openDialog('Match look across these', b, ft);
}
// quick develop: relative nudges and a look, straight from the grid
function libQuick(list, fn, label) {
  for (const img of list) { const t = img === S.cur ? P : img.P; fn(t, img); if (img === S.cur) { syncAll(); invalidate(0); commit(label); } else { img.hist.push({ label, P: cloneP(img.P), t: Date.now() }); img.hi = img.hist.length - 1; } libSave(img); libDirty(img); }
}
function libQuickDialog(list) {
  const b = el('div', 'lquick');
  const nud = (name, k, steps) => { const r = el('div', 'frow'); r.appendChild(el('span', null, name)); const g = el('div', 'lchips'); steps.forEach(([lab, d]) => { const x = el('button', 'lchip', lab); x.type = 'button'; x.onclick = () => libQuick(list, t => { t[k] = clamp(Math.round((t[k] + d) * 100) / 100, rangeOf(k)[0], rangeOf(k)[1]); }, name + ' ' + lab); g.appendChild(x); }); r.appendChild(g); b.appendChild(r); };
  nud('Exposure', 'exposure', [['−⅓', -0.33], ['+⅓', 0.33], ['+1', 1]]);
  nud('Contrast', 'contrast', [['−10', -10], ['+10', 10]]);
  nud('Warmth', 'temp', [['Cooler', -8], ['Warmer', 8]]);
  nud('Vibrance', 'vibrance', [['−10', -10], ['+10', 10]]);
  const r = el('div', 'frow'); r.appendChild(el('span', null, 'Auto'));
  const au = el('button', 'lchip', 'Auto tone each'); au.type = 'button'; au.id = 'lib-quick-auto'; au.onclick = async () => { for (const img of list) { const st = await libStats(img); if (!st) continue; const a = autoParams(st); libQuick([img], t => Object.assign(t, a), 'Auto tone'); } toast('Auto tone on ' + list.length + (list.length === 1 ? ' photo' : ' photos')); };
  const rs = el('button', 'lchip', 'Reset'); rs.type = 'button'; rs.onclick = () => libQuick(list, t => { for (const k of DEVELOP_KEYS) t[k] = typeof DEF[k] === 'object' ? JSON.parse(JSON.stringify(DEF[k])) : DEF[k]; }, 'Reset develop');
  const g = el('div', 'lchips'); g.append(au, rs); r.appendChild(g); b.appendChild(r);
  const lr = el('div', 'frow'); lr.appendChild(el('span', null, 'Look')); const ls = el('select', 'lsel-s'); ls.id = 'lib-quick-look'; LOOKS.forEach(L => { const o = el('option', null, L.id === 'none' ? 'No look' : L.name + (L.fam ? '  ·  ' + L.fam : '')); o.value = L.id; ls.appendChild(o); });
  ls.onchange = () => libQuick(list, t => { t.look = ls.value; if (t.lookAmt < 30) t.lookAmt = 70; }, 'Look ' + lookById(ls.value).name); lr.appendChild(ls); b.appendChild(lr);
  b.appendChild(el('p', 'note', 'Each button nudges every selected photo from where it is now. Undo is per photo, in its history.'));
  openDialog('Quick develop: ' + list.length + (list.length === 1 ? ' photo' : ' photos'), b);
}
function libVirtualCopy(list) {
  for (const src of list) {
    const img = makeImage({ name: src.name + ' (copy)', kind: 'user', w: src.w, h: src.h, origW: src.origW, origH: src.origH, exif: src.exif, stats: src.stats });
    img.dbid = uid(); img.P = cloneP(src === S.cur ? P : src.P); img.hist = [{ label: 'Virtual copy of ' + src.name, P: cloneP(img.P), t: Date.now() }]; img.hi = 0;
    img.lib = libMeta({ blob: src.lib.blob, vcOf: src.dbid, thumb0: src.lib.thumb0, thumb: src.lib.thumb, label: src.lib.label, albums: src.lib.albums.slice(), added: src.lib.added + 1, stale: false });
    S.lib.splice(S.lib.indexOf(src), 0, img); libSave(img, true);
  }
  toast(list.length === 1 ? 'Virtual copy made: same original, its own recipe' : list.length + ' virtual copies made'); renderLibrary();
}
// ============================================================================
// Stacking: several shots of the same scene, lined up on one of them and merged pixel by pixel, so noise falls by about
// the square root of the number of shots. The work is js/stack.js, run in js/stack-worker.js (on the page if workers
// are unavailable). The result is a new 16-bit TIFF photo in the library; the originals are not touched.
// ============================================================================
// MEM: what the worker may hold at once (every frame, the alignment planes, the merged picture and its TIFF); IDLE: how
// long a call may go without a reply or progress before the worker is taken for dead (killed for memory, say) and replaced
const STACK = { worker: null, broken: false, seq: 0, wait: new Map(), MAX: 16, MEM: 480e6, ALIGN_MEM: 12e6, IDLE: 180000, busy: false };
function stackKill(w, why) {
  try { w.terminate(); } catch (x) {} if (STACK.worker === w) STACK.worker = null;
  for (const p of STACK.wait.values()) { clearTimeout(p.timer); p.rej(new Error(why)); } STACK.wait.clear();
}
// Super-resolution (js/superres.js): the same burst merged onto a grid 1.5 or 2 times finer, using the hand's sub-pixel
// shifts between shots. SR_MEM: what the worker may hold (every frame, the alignment's planes, the TIFF as it is
// written, about 3 bytes an output pixel); SR_OUT: the most output pixels, so the result still opens and exports.
const STACK_SCALES = [[1, 'Same size'], [1.5, '1.5×'], [2, '2×']], SR_MEM = 640e6, SR_OUT = 48e6;
const STACK_METHODS = [['robust', 'Average', 'Averages wherever the shots agree. Where something moved, it keeps the reference shot, so there are no ghosts.'],
  ['median', 'Median', 'Keeps what most shots agree on, so people or cars that pass through fewer than half of them disappear. Best with 5 or more shots; a little less smoothing than Average.'],
  ['mean', 'Plain average', 'Averages everything: the cleanest result for a tripod and a still scene, but anything that moved becomes a ghost.']];
function stackWorker() {
  if (STACK.worker || STACK.broken) return STACK.worker;
  try {
    const w = new Worker(new URL('js/stack-worker.js', document.baseURI));
    w.onmessage = e => { const m = e.data || {}, p = STACK.wait.get(m.id); if (!p) return; p.alive();
      if (m.progress) { if (p.prog) p.prog(m.progress); return; }
      clearTimeout(p.timer); STACK.wait.delete(m.id); if (m.ok) p.res(m.r); else p.rej(Object.assign(new Error(m.err), { report: m.report })); };
    w.onerror = e => { if (e.preventDefault) e.preventDefault(); console.warn('stack worker failed', e.message || e); STACK.broken = true; STACK.worker = null; try { w.terminate(); } catch (x) {}
      for (const p of STACK.wait.values()) { clearTimeout(p.timer); p.rej(Object.assign(new Error('the stacking worker stopped'), { load: true })); } STACK.wait.clear(); };
    STACK.worker = w;
  } catch (e) { console.warn('stack worker unavailable', e); STACK.broken = true; }
  return STACK.worker;
}
// a stacking job: add(rgba, w, h, name), run(o, progress) -> { report, w, h, tif }, free()
async function stackJob() {
  const w = stackWorker();
  if (w) {
    const call = (cmd, o, transfer, prog) => new Promise((res, rej) => { const id = ++STACK.seq, p = { res, rej, prog, timer: 0 };
      p.alive = () => { clearTimeout(p.timer); p.timer = setTimeout(() => stackKill(w, 'the stacking worker stopped responding (out of memory?); try fewer or smaller photos'), STACK.IDLE); };
      p.alive(); STACK.wait.set(id, p); w.postMessage(Object.assign({ id, cmd }, o), transfer || []); });
    try { await call('new', { o: {} });
      return { add: (px, pw, ph, name) => call('add', { buf: px.buffer, w: pw, h: ph, name }, [px.buffer]), run: (o, prog) => call('run', { o }, null, prog), free: () => call('free', {}).catch(() => {}) }; }
    catch (e) { if (!e.load) throw e; }
  }
  const load = f => new Promise((res, rej) => { const s = document.createElement('script'); s.src = new URL('js/' + f, document.baseURI).href; s.onload = res; s.onerror = () => rej(new Error('Could not load js/' + f)); document.head.appendChild(s); });
  if (!window.VignetteStack) await load('stack.js');
  if (!window.VignetteStack.Job.prototype.superres) await load('superres.js');
  const job = new window.VignetteStack.Job();
  return { add: async (px, pw, ph, name) => job.add(px, pw, ph, name), free: async () => {},
    run: async (o, prog) => { await new Promise(r => setTimeout(r, 30)); if (o.scale > 1) { const r = await job.superres(o, prog); return { report: r.report, w: r.w, h: r.h, tif: r.tif }; }
      const r = job.run(o, prog); return { report: r.report, w: r.w, h: r.h, tif: await window.VignetteStack.tiff16(r.px, r.w, r.h) }; } };
}
// srcs: [{ name, blob } or { name, get: async () => blob, exif }]; o: { method: robust | median | mean, ref: index into srcs
// (else the sharpest), scale: 1 (default), 1.5 or 2 for super-resolution (which has its own merge, so method is ignored) }
// resolves { report, skipped, photo }, with the stacked photo added to the library and open
async function stackPhotos(srcs, o) {
  o = o || {};
  if (STACK.busy) throw new Error('a stack is already being made');
  if (srcs.length < 2) throw new Error('select at least two photos of the same scene');
  if (srcs.length > STACK.MAX) throw new Error('stack at most ' + STACK.MAX + ' photos at a time');
  STACK.busy = true; const N = srcs.length, skipped = [], used = [], SR = STACK_SCALES.some(z => z[0] === +o.scale && z[0] > 1) ? +o.scale : 0;
  let job = null, W = 0, H = 0, aspect = 0, refAt = -1;
  try {
    job = await stackJob();
    for (let i = 0; i < N; i++) {
      const s = srcs[i];
      busy(true, 'Reading ' + (i + 1) + ' of ' + N, 0.4 * i / N);
      let dec = null, blob = null; try { blob = s.blob || await s.get(); if (blob) dec = await decodeOriginal(blob, SRC_MAX, { eightBit: true }); } catch (e) { console.warn(e); }
      if (!dec) { if (i === o.ref) throw new Error('the reference photo, ' + s.name + ', could not be read'); skipped.push(s.name + ' (could not be read)'); continue; }
      if (!s.exif) { s.exif = dec.exif || null; if (!s.exif && (/jpe?g$/i.test(blob.type || '') || /\.jpe?g$/i.test(s.name || ''))) { try { s.exif = readExif(await blob.slice(0, 393216).arrayBuffer()); } catch (e) {} } }
      blob = null;
      const bmp = dec.bmp, bw = bmp.width, bh = bmp.height;
      // the working size: the first photo's, within the editor's limit, and small enough that the worker's peak fits in
      // STACK.MEM: 3 bytes a pixel for each frame and its alignment planes (up to ALIGN_MEM each, whatever the size), then the
      // merged picture (6 bytes a pixel) and its TIFF (about 12 while it is written)
      // For super-resolution, frames are not shrunk unless they must be (what is between their pixels is the point): its
      // peak is the frames, two float planes while lining up, and the TIFF as it is written (about 3 bytes an output pixel)
      if (!W) { const k = Math.min(1, SRC_MAX / Math.max(bw, bh), SR ? Math.min(Math.sqrt(SR_MEM / (bw * bh * (3 * N + 8 + 3 * SR * SR))), Math.sqrt(SR_OUT / (bw * bh * SR * SR)))
          : Math.sqrt(Math.max(1e6, STACK.MEM - N * STACK.ALIGN_MEM) / (bw * bh * (3 * N + 18)))); W = Math.max(16, Math.round(bw * k)); H = Math.max(16, Math.round(bh * k)); aspect = bw / bh; }
      else if (Math.abs(bw / bh / aspect - 1) > 0.01) { if (bmp.close) bmp.close(); if (i === o.ref) throw new Error('the reference photo, ' + s.name + ', is a different shape from the first'); skipped.push(s.name + ' (a different shape, ' + bw + ' × ' + bh + ')'); continue; }
      const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(bmp, 0, 0, W, H); if (bmp.close) bmp.close();
      const px = x.getImageData(0, 0, W, H).data; c.width = c.height = 1;
      if (i === o.ref) refAt = used.length;
      used.push(s); await job.add(px, W, H, s.name);
    }
    if (used.length < 2) throw new Error('fewer than two of the photos could be read' + (skipped.length ? ': ' + skipped.join(', ') : ''));
    const method = STACK_METHODS.some(m => m[0] === o.method) ? o.method : 'robust';
    const r = await job.run({ method, ref: refAt >= 0 ? refAt : undefined, scale: SR || undefined }, p => busy(true,
      p.stage === 'align' ? 'Lining up ' + p.done + ' of ' + p.of : p.stage === 'refine' ? 'Lining up ' + (p.done + 1) + ' of ' + p.of + ' to a fraction of a pixel'
        : p.stage === 'merge' ? (SR ? 'Building the ' + SR + '× picture' : 'Merging ' + used.length + ' shots') : 'Saving the stack',
      SR ? (p.stage === 'align' ? 0.4 + 0.1 * p.done / p.of : p.stage === 'refine' ? 0.5 + 0.1 * (p.done + 1) / p.of : p.stage === 'merge' ? 0.6 + 0.37 * p.done / p.of : 0.97)
        : p.stage === 'align' ? 0.4 + 0.2 * p.done / p.of : p.stage === 'merge' ? 0.6 + 0.35 * p.done / p.of : 0.97));
    const ref = used[r.report.reference], name = ref.name + (SR ? ' (' + SR + '× from ' + r.report.used + ')' : ' (stack of ' + r.report.used + ')');
    busy(true, SR ? 'Opening the ' + SR + '× picture' : 'Opening the stack', 0.99);
    // the reference shot as the merge saw it (W x H), kept with a super-resolution so it can be compared with it
    let base = null; if (SR) { try { base = await stackBase(ref, W, H); } catch (e) { console.warn('base photo', e); } }
    const img = await openFiles([new File([r.tif], name + '.tif', { type: 'image/tiff' })]);
    if (!img) throw new Error('the stacked photo was made but could not be opened');
    if (base && img.dbid) { await dbPut('blobs', base, img.dbid + '.base'); img.lib.base = { w: W, h: H, scale: SR, name: ref.name }; renderSnaps(); }
    // the reference's camera, lens, exposure and date; not its orientation (already applied) or RAW format (this is a TIFF)
    if (ref.exif) { const e = Object.assign({}, ref.exif); delete e.orientation; delete e.raw; img.exif = Object.assign({}, img.exif, e); }
    img.hist[0].label = (SR ? 'Super-resolution ' + SR + '× from ' : 'Stacked from ') + r.report.used + ' photos'; libSave(img); renderHistory();
    return { report: r.report, skipped, photo: { name: img.name, width: img.w, height: img.h } };
  } finally { STACK.busy = false; busy(false); if (job) job.free(); }
}
async function stackBase(s, W, H) {
  const blob = s.blob || await s.get(), dec = await decodeOriginal(blob, SRC_MAX, { eightBit: true }), bmp = dec.bmp;
  const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(bmp, 0, 0, W, H); if (bmp.close) bmp.close();
  return await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('PNG')), 'image/png'));   // lossless: the comparison is with the shot itself
}
// Catmull-Rom bicubic from w x h to OW x OH, pixel centres lined up as the super-resolution grid is ((X + 0.5) / s - 0.5);
// a source row is interpolated across once and kept while four output rows need it
function bicubicUp(src, w, h, OW, OH) {
  const out = new Uint8ClampedArray(OW * OH * 4), sx = w / OW, sy = h / OH;
  const cub = t => { const a = Math.abs(t); return a < 1 ? (1.5 * a - 2.5) * a * a + 1 : a < 2 ? ((-0.5 * a + 2.5) * a - 4) * a + 2 : 0; };
  const XI = new Int32Array(OW * 4), XW = new Float32Array(OW * 4);
  for (let X = 0; X < OW; X++) { const u = (X + 0.5) * sx - 0.5, x0 = Math.floor(u); for (let k = 0; k < 4; k++) { const xi = x0 - 1 + k; XI[X * 4 + k] = Math.min(w - 1, Math.max(0, xi)) * 4; XW[X * 4 + k] = cub(u - xi); } }
  const rows = new Map(), row = y => { let r = rows.get(y); if (r) return r; r = new Float32Array(OW * 3); const o = y * w * 4;
    for (let X = 0; X < OW; X++) { let a = 0, b = 0, c = 0; for (let k = 0; k < 4; k++) { const q = o + XI[X * 4 + k], t = XW[X * 4 + k]; a += src[q] * t; b += src[q + 1] * t; c += src[q + 2] * t; } r[X * 3] = a; r[X * 3 + 1] = b; r[X * 3 + 2] = c; }
    rows.set(y, r); return r; };
  for (let Y = 0; Y < OH; Y++) {
    const v = (Y + 0.5) * sy - 0.5, y0 = Math.floor(v), R = [], T = [];
    for (let k = 0; k < 4; k++) { const yi = y0 - 1 + k; R.push(row(Math.min(h - 1, Math.max(0, yi)))); T.push(cub(v - yi)); }
    for (const y of rows.keys()) if (y < Math.max(0, y0 - 1)) rows.delete(y);
    const o = Y * OW * 4;
    for (let X = 0; X < OW; X++) { const i = X * 3; for (let ch = 0; ch < 3; ch++) out[o + X * 4 + ch] = R[0][i + ch] * T[0] + R[1][i + ch] * T[1] + R[2][i + ch] * T[2] + R[3][i + ch] * T[3]; out[o + X * 4 + 3] = 255; }
  }
  return out;
}
// the base shot of a super-resolution, enlarged by bicubic to the picture's working size: a stand-in photo the split view
// renders with the current edit, made when a comparison asks for it and freed when it ends
function baseFor(img) {
  const B = S.baseCmp;
  if (B && B.for === img) return B.b;
  if (B) freeBase();
  if (!GL || !img || !img.lib || !img.lib.base) return null;
  const me = S.baseCmp = { for: img, b: null };
  (async () => {
    const blob = await dbGet('blobs', img.dbid + '.base'); if (!blob) throw new Error('the base photo is missing');
    const bmp = await createImageBitmap(blob), w = bmp.width, h = bmp.height, c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bmp, 0, 0); if (bmp.close) bmp.close();
    const up = bicubicUp(x.getImageData(0, 0, w, h).data, w, h, img.w, img.h); c.width = img.w; c.height = img.h;
    c.getContext('2d').putImageData(new ImageData(up, img.w, img.h), 0, 0);
    if (S.baseCmp !== me) return;
    me.b = makeImage({ name: img.lib.base.name, kind: 'base', w: img.w, h: img.h, origW: img.origW, origH: img.origH, stats: img.stats, exif: img.exif, bitmap: c, src: E.sourceFrom(c, img.w, img.h) });
    snapKey = ''; invalidate(0);
  })().catch(e => { console.warn(e); if (S.baseCmp === me) { toast('Could not show the base photo: ' + e.message, 4000); compareBase(false); } });
  return null;
}
function freeBase() {
  const B = S.baseCmp; S.baseCmp = null; if (!B || !B.b) return;
  const b = B.b; freeDeblock(b); freeStripes(b); freeImpulse(b); freeTone(b); if (b.src) E.freeTex(b.src.tex); b.src = null; b.bitmap = null;
}
// compare a super-resolution with its base shot (enlarged by bicubic) in the split view, the current edit on both
function compareBase(on) {
  const now = !!(S.cmpSnap && S.cmpSnap.base && S.splitOn); if (on == null) on = !now;
  if (!on) { if (S.cmpSnap && S.cmpSnap.base) { S.cmpSnap = null; snapKey = ''; if (S.splitOn) setSplit(false); } }
  else if (S.cur && S.cur.lib && S.cur.lib.base && GL) { S.cmpSnap = { base: true, seq: ++snapSeq }; snapKey = ''; if (!S.splitOn) setSplit(true); }
  renderSnaps(); invalidate(0);
}
function stackSummary(r) {
  const R = r.report, out = R.frames.filter(f => !f.used);
  return (R.scale > 1 ? 'Super-resolution ' + R.scale + '× from ' + R.used + ' photos: ' + R.out_width + ' × ' + R.out_height
    : 'Stacked ' + R.used + ' photos: noise ' + (R.noise_reduction > 1.05 ? 'down ' + R.noise_reduction.toFixed(1) + '×' : 'about the same')) +
    (out.length ? '. Left out ' + out.map(f => f.name).join(', ') + ': ' + out[0].why_left_out : '') + (r.skipped.length ? '. Skipped ' + r.skipped.join(', ') : '');
}
function libStackDialog(list, st) {
  if (list.length > STACK.MAX) { toast('Select up to ' + STACK.MAX + ' photos to stack'); return; }
  st = st || { method: store.get('stackMethod', 'robust'), scale: +store.get('stackScale', 1) || 1, ref: null };
  const b = el('div');
  b.appendChild(el('p', 'note', 'For several shots of the same scene. They are lined up on one of them (handheld is fine) and merged, so noise falls by about the square root of the number of shots: 4 shots halve it. The result is a new photo; the originals are not changed.'));
  b.appendChild(sub('Size'));
  const sz = el('div', 'lchips'), szAbout = el('p', 'note'); sz.id = 'lib-stack-scale';
  for (const [k, label] of STACK_SCALES) { const c = el('button', 'lchip', label); c.type = 'button'; c.dataset.s = k; c.onclick = () => { st.scale = k; syncM(); }; sz.appendChild(c); }
  b.append(sz, szAbout, sub('Merge'));
  const about = el('p', 'note'), meth = el('div', 'lchips'); meth.id = 'lib-stack-method';
  const syncM = () => {
    const sr = st.scale > 1;
    sz.querySelectorAll('.lchip').forEach(c => c.classList.toggle('on', +c.dataset.s === st.scale));
    szAbout.textContent = sr ? 'Super-resolution: a handheld camera never sits still, so each shot samples the scene a fraction of a pixel apart. They are lined up to a tenth of a pixel or so and merged onto a ' + st.scale + '× finer grid, which recovers detail and removes the moiré that any one shot has, as well as noise. Works best with 8 or more shots of a still scene, taken by hand; on a tripod there is nothing between the pixels to recover.' : 'The stack is the size of one shot.';
    meth.querySelectorAll('.lchip').forEach(c => { c.classList.toggle('on', !sr && c.dataset.m === st.method); c.disabled = sr; });
    about.textContent = sr ? 'Super-resolution has its own merge: each shot counts where it agrees with the reference, so whatever moved comes from the reference alone and leaves no ghost.' : (STACK_METHODS.find(m => m[0] === st.method) || STACK_METHODS[0])[2];
    go.textContent = (sr ? 'Make ' + st.scale + '× from ' : 'Stack ') + list.length + ' photos';
  };
  for (const [id, label] of STACK_METHODS) { const c = el('button', 'lchip', label); c.type = 'button'; c.dataset.m = id; c.onclick = () => { st.method = id; syncM(); }; meth.appendChild(c); }
  const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Stack ' + list.length + ' photos'); go.type = 'button'; go.id = 'lib-stack-go';
  syncM(); b.append(meth, about, sub('Line up on'));
  const auto = el('div', 'lchips'), sharp = el('button', 'lchip' + (st.ref ? '' : ' on'), 'The sharpest'); sharp.type = 'button'; auto.appendChild(sharp);
  const refs = refPicker(list, () => st.ref, img => { st.ref = img; sharp.classList.remove('on'); }, STACK.MAX);
  sharp.onclick = () => { st.ref = null; sharp.classList.add('on'); refs.querySelectorAll('.lref').forEach(q => q.classList.remove('on')); };
  b.append(auto, refs, el('p', 'note', 'Anything that moved is taken from this shot.'));
  go.onclick = async () => {
    store.set('stackMethod', st.method); store.set('stackScale', st.scale); closeDialog(); setLibSelecting(false);
    try { const r = await stackPhotos(list.map(img => ({ name: img.name, exif: img.exif, get: () => libOriginal(img) })), { method: st.method, scale: st.scale, ref: st.ref ? list.indexOf(st.ref) : undefined }); S.lastStack = r; toast(stackSummary(r) + (st.scale > 1 && GL ? '. Compare it with the base photo under Snapshots.' : ''), 7000); }
    catch (e) { console.warn(e); toast('Could not stack: ' + e.message, 5000); }
  };
  ft.appendChild(go); openDialog('Stack ' + list.length + ' photos', b, ft);
}
function libDeleteDialog(list) {
  const b = el('div'); b.appendChild(el('p', 'note', 'This removes ' + (list.length === 1 ? 'the photo, its original and its edit' : 'these ' + list.length + ' photos, their originals and their edits') + ' from this device. It cannot be undone.' + (list.some(i => i.lib.fsrc) ? ' Files in linked folders are not touched.' : '')));
  const ft = el('div', 'ft'), go = el('button', 'btn pri danger', 'Delete'); go.type = 'button'; go.id = 'lib-del-go';
  go.onclick = async () => { go.disabled = true; await libDelete(list); closeDialog(); setLibSelecting(false); renderLibrary(); toast(list.length === 1 ? 'Deleted' : 'Deleted ' + list.length + ' photos'); };
  ft.appendChild(go); openDialog('Delete ' + (list.length === 1 ? list[0].name : list.length + ' photos') + '?', b, ft);
}
async function libDelete(list) {
  for (const img of list) {
    const i = S.lib.indexOf(img); if (i >= 0) S.lib.splice(i, 1);
    clearTimeout(LIB.saveT.get(img.dbid)); await dbDel('photos', img.dbid);
    if (img.lib.blob && !S.lib.some(o => o.lib.blob === img.lib.blob)) await dbDel('blobs', img.lib.blob);
    if (img.lib.base) { if (S.baseCmp && S.baseCmp.for === img) freeBase(); await dbDel('blobs', img.dbid + '.base'); }
    if (img.lib.url) URL.revokeObjectURL(img.lib.url); if (img.lib.url0) URL.revokeObjectURL(img.lib.url0);
    if (S.imgs.indexOf(img) >= 0) { if (S.cur === img) { const o = S.imgs.find(q => q !== img); libUnload(img); if (o) selectImage(o); } else libUnload(img); }
  }
  renderStrip(); syncLibButton();
}
// render any photo of the library through the full pipeline, at a size: used by batch export and templates
async function withPhoto(img, fn) {
  const ok = await libLoad(img); if (!ok) return null;
  const keepCur = S.cur, keepP = P, opened = S.imgs.indexOf(img) >= 0;
  S.cur = img; P = img === keepCur ? keepP : img.P; uploaded = [];
  try { return await fn(img); }
  finally { S.cur = keepCur; P = keepP; uploaded = []; lastPipeKey = ''; lutKey = ''; if (!opened && img !== keepCur) libUnload(img); invalidate(0); }
}
function libExportDialog(list) {
  const b = el('div'), msg = el('span', 'msg'); const o = { long: 2048, fmt: 'jpg', q: 88 };
  const row = (label, c) => { const r = el('div', 'frow'); r.append(el('span', null, label), c); b.appendChild(r); };
  row('Format', seg([['jpg', 'JPEG'], ['png', 'PNG'], ['webp', 'WebP']], () => o.fmt, v => { o.fmt = v; }));
  row('Long edge', seg([[0, 'Full'], [2048, '2048'], [1600, '1600'], [1080, '1080']], () => o.long, v => { o.long = v; }));
  b.appendChild(el('p', 'note', 'Each photo is rendered here through the full pipeline and packed into one zip. Nothing is uploaded.'));
  const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Export ' + list.length + ' as zip'); go.type = 'button'; go.id = 'lib-exp-go'; ft.append(msg, go);
  go.onclick = async () => {
    go.disabled = true; const files = [], names = new Set();
    for (let i = 0; i < list.length; i++) {
      msg.textContent = 'Rendering ' + (i + 1) + ' of ' + list.length + '…'; await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
      const r = await withPhoto(list[i], () => renderExport({ long: o.long, fmt: o.fmt, q: o.q, sharp: 1, layout: 'edit' }));
      if (!r) continue; let base = list[i].name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'photo', nm = base, k = 2; while (names.has(nm)) nm = base + '-' + k++; names.add(nm);
      files.push({ name: nm + '.' + r.fmt, data: new Uint8Array(await r.blob.arrayBuffer()) });
    }
    const zip = makeZip(files); __last.zip = { name: APP_SLUG + '-' + files.length + '-photos.zip', size: zip.size, files: files.map(f => f.name) };
    msg.textContent = await deliver(zip, __last.zip.name, b); go.disabled = false;
  };
  openDialog('Export ' + list.length + (list.length === 1 ? ' photo' : ' photos'), b, ft);
}
// one way out for every generated file: the downloads capability if granted, else an inline link to keep
async function deliver(blob, name, host) {
  const info = fmtBytes(blob.size);
  if (S.downloads) {
    try { const res = await S.downloads.save({ filename: name, data: blob }); return (res && res.status === 'delivered' ? 'Sent: ' : 'Saved: ') + name + ', ' + info; }
    catch (e) { const c = e && e.code; if (c === 'declined') return 'Not saved.'; if (c === 'rate_limited') return 'Another save is still open. Finish it, then try again.'; if (c === 'too_large') return 'That file is too large for this destination. Try a smaller size.'; }
  }
  if (host) { const u = URL.createObjectURL(blob); const a = el('a', 'btn ln', 'Open ' + name); a.href = u; a.target = '_blank'; a.rel = 'noopener'; a.setAttribute('download', name); host.appendChild(a); }
  return 'Ready: ' + name + ', ' + info + (S.downloads ? '' : '. Saving files is not available in this view.');
}
// ---- a small zip writer (stored, no compression: JPEG and PNG are already compressed) ----------------------
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function makeZip(files) {
  const enc = new TextEncoder(), parts = [], cen = []; let off = 0;
  const d = new Date(), dt = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF, dd = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;
  for (const f of files) {
    const nm = enc.encode(f.name), data = f.data, crc = crc32(data), h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true); h.setUint16(10, dt, true); h.setUint16(12, dd, true);
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nm.length, true); h.setUint16(28, 0, true);
    parts.push(h.buffer, nm, data);
    const c = new DataView(new ArrayBuffer(46)); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, dt, true); c.setUint16(14, dd, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
    cen.push(c.buffer, nm); off += 30 + nm.length + data.length;
  }
  const csize = cen.reduce((s, b) => s + (b.byteLength || b.length), 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...cen, e.buffer], { type: 'application/zip' });
}

function libInfo(img) {
  const b = el('div'), row = (k, v) => { if (!v) return; const r = el('div', 'frow sm'); r.append(el('span', null, k), el('span', 'num', String(v))); b.appendChild(r); };
  const x = img.exif || {};
  row('File', img.name); row('Size', (img.origW || img.w) + ' × ' + (img.origH || img.h) + ' px'); row('Added', new Date(img.lib.added).toLocaleString());
  row('Taken', x.taken); row('Camera', [x.make, x.model].filter(Boolean).join(' ')); row('Lens', x.lens); row('Exposure', exifLine(img.exif));
  row('Rating', img.lib.rating ? '★'.repeat(img.lib.rating) : 'none'); row('Albums', img.lib.albums.join(', ')); row('Edits', Object.keys(recipeDiff(img.P)).filter(k => k !== 'geo').length + ' settings changed');
  if (!img.exif) b.appendChild(el('p', 'note', 'This file carries no camera information (EXIF).'));
  openDialog(img.name, b);
}

// ---- cull: one photo at a time, full size, rate and flag from the keyboard, optionally move on by itself --
S.cullAdvance = store.get('cullAdvance', true);
function setCull(on) {
  if (on && !S.cur) return; appEl.classList.toggle('cull', !!on); S.cull = !!on;
  const h = $('#cullhud'); h.hidden = !on; if (on) { setTool('view'); zoomFit(); hideInvite(true); }
  const b = $('#b-cull'); if (b) b.classList.toggle('on', !!on);
  syncCullBadge(); invalidate(2); requestAnimationFrame(() => { invalidate(0); schedule(); });
}
function syncCullBadge() {
  const h = $('#cullhud'); if (!h || h.hidden || !S.cur) return; h.textContent = '';
  const L = stripList(), i = L.indexOf(S.cur), m = S.cur.lib || null;
  const nm = el('b', null, S.cur.name), pos = el('span', 'num', (i + 1) + ' / ' + L.length);
  const stars = el('span', 'cstars'); for (let k = 1; k <= 5; k++) { const st = el('button', 'cst' + (m && m.rating >= k ? ' on' : '')); st.type = 'button'; st.setAttribute('aria-label', k + ' stars'); st.appendChild(icon('star')); st.onclick = () => { if (S.cur.lib) rateCur(mm => { mm.rating = mm.rating === k ? 0 : k; }, String(k)); }; stars.appendChild(st); }
  const fl = el('span', 'cflag' + (m && m.flag === 1 ? ' pick' : m && m.flag === -1 ? ' rej' : ''), m ? (m.flag === 1 ? 'Pick' : m.flag === -1 ? 'Rejected' : 'Unflagged') : 'Built-in photo');
  const adv = el('button', 'chip' + (S.cullAdvance ? ' on' : '')); adv.type = 'button'; adv.id = 'cull-adv'; adv.textContent = 'Auto-advance ' + (S.cullAdvance ? 'on' : 'off'); adv.title = 'Move to the next photo after you rate or flag one  N';
  adv.onclick = () => { S.cullAdvance = !S.cullAdvance; store.set('cullAdvance', S.cullAdvance); syncCullBadge(); };
  const x = el('button', 'chip', 'Done'); x.type = 'button'; x.id = 'cull-done'; x.onclick = () => setCull(false);
  const keys = el('span', 'ckeys', '\u2190 \u2192 move  \u00b7  0\u20135 stars  \u00b7  P pick  \u00b7  X reject  \u00b7  U clear  \u00b7  Z zoom');
  h.append(nm, pos, stars, fl, el('span', 'sp'), keys, adv, x);
}
function cullFlash(txt) {
  let f = $('#cullflash'); if (!f) { f = el('div'); f.id = 'cullflash'; $('#view').appendChild(f); }
  f.textContent = txt; f.classList.remove('go'); void f.offsetWidth; f.classList.add('go');
}
// ============================================================================
// Camera RAW. Canon, Nikon, Sony, Fujifilm, Panasonic, OM System / Olympus,
// Pentax, Leica, Hasselblad, Phase One, Samsung, Sigma and DNG files are
// developed by FlashRaw (a RAW decoder compiled to WebAssembly, MIT licence),
// shipped next to the page in lib/flashraw/ and loaded only when a RAW file
// is opened. It runs in a worker so the page stays responsive; if workers are
// blocked it runs on the page; if WebAssembly is blocked too, the camera's own
// full-size JPEG preview is pulled out of the file in plain JavaScript.
// ============================================================================
const RAW_RX = /\.(cr2|cr3|crw|nef|nrw|arw|srf|sr2|arq|dng|raf|orf|ori|rw2|rwl|pef|srw|x3f|3fr|fff|iiq|mos|erf|kdc|dcr|dcs|mrw|mef|gpr|raw)$/i;
const RAW_ACCEPT = '.cr2,.cr3,.crw,.nef,.nrw,.arw,.srf,.sr2,.dng,.raf,.orf,.rw2,.rwl,.pef,.srw,.x3f,.3fr,.fff,.iiq,.mos,.erf,.kdc,.dcr,.mrw,.mef,.gpr';
const RAW = { lib: null, how: '', err: '' };
const isRawName = n => RAW_RX.test(n || '');
// a file is RAW by its name, or (for a stored original without one) by its first bytes
async function isRawFile(b) {
  if (!b) return false; if (b.name && isRawName(b.name)) return true;
  if (b.name && /\.(jpe?g|png|webp|gif|avif|bmp|heic|heif|hif|tiff?|svg)$/i.test(b.name)) return false;
  if (b.type && /^image\/(jpeg|png|webp|gif|avif|bmp|heic|heif|tiff|svg)/.test(b.type)) return false;
  try { const u = await headBytes(b, 65536), s = String.fromCharCode(...u.subarray(0, 16));
    if (u[0] === 0xFF && u[1] === 0xD8 || plainTiff(u)) return false;
    return /^(II\*\0|MM\0\*|IIRO|IIU\0|IIRS|FUJIFILM|FOVb|\0MRM)/.test(s) || /^....ftypcrx/.test(s);
  } catch (e) { return false; }
}
function rawLib() {
  if (RAW.lib) return RAW.lib;
  RAW.lib = (async () => {
    const base = new URL('lib/flashraw/', document.baseURI).href;
    try { const m = await import(base + 'worker.browser.js'); const pool = m.createWorkerPool({ size: 1 }); await pool.getCapabilities(); RAW.how = 'worker'; return { open: b => pool.open(b) }; }
    catch (e) { console.warn('RAW worker unavailable', e); RAW.err = String(e && e.message || e); }
    try { const m = await import(base + 'browser.js'); await m.FlashRaw.init({ threads: false }); RAW.how = 'page'; return { open: b => m.FlashRaw.open(b) }; }
    catch (e) { console.warn('RAW decoder unavailable', e); RAW.err = String(e && e.message || e); }
    RAW.how = 'preview'; return null;
  })();
  return RAW.lib;
}
function exifFromRaw(m) {
  if (!m) return null; const c = m.camera || {}, l = m.lens || {}, x = m.exposure || {}, o = {};
  if (c.make) o.make = c.canonicalMake || c.make; if (c.model) o.model = c.canonicalModel || c.model;
  if (l.model) o.lens = String(l.model).slice(0, 60);
  if (x.exposureTime) o.exposureTime = x.exposureTime; if (x.fNumber) o.fNumber = x.fNumber; if (x.iso) o.iso = x.iso;
  if (x.focalLength) o.focalLength = x.focalLength; if (x.focalLength35mm) o.focal35 = x.focalLength35mm; if (x.exposureBias != null) o.bias = x.exposureBias;
  if (m.captureTime) o.taken = String(m.captureTime).replace(/^(\d{4})-(\d\d)-(\d\d)T?/, '$1:$2:$3 ').slice(0, 19);
  o.raw = String(m.format || 'RAW').toUpperCase();
  return o;
}
// rotate or mirror a bitmap by an EXIF orientation code
async function orientBitmap(b, o) {
  if (!o || o === 1) return b;
  const sw = o >= 5, c = document.createElement('canvas'); c.width = sw ? b.height : b.width; c.height = sw ? b.width : b.height;
  const x = c.getContext('2d'), W = b.width, H = b.height;
  const T = { 2: [-1, 0, 0, 1, W, 0], 3: [-1, 0, 0, -1, W, H], 4: [1, 0, 0, -1, 0, H], 5: [0, 1, 1, 0, 0, 0], 6: [0, 1, -1, 0, H, 0], 7: [0, -1, -1, 0, H, W], 8: [0, -1, 1, 0, 0, W] }[o];
  if (!T) return b; x.setTransform(...T); x.drawImage(b, 0, 0); if (b.close) b.close();
  return createImageBitmap(c);
}
// the largest JPEG the camera embedded in the file, found by walking JPEG markers (no decoder needed)
function embeddedJpegs(u8) {
  const out = [], n = u8.length; let seen = 0;
  for (let i = 0; i < n - 4 && seen < 400; i++) {
    if (u8[i] !== 0xFF || u8[i + 1] !== 0xD8 || u8[i + 2] !== 0xFF) continue; seen++;
    let p = i + 2, w = 0, h = 0, end = 0;
    while (p + 4 < n) {
      if (u8[p] !== 0xFF) break; const mk = u8[p + 1]; if (mk === 0xFF) { p++; continue; }
      const len = (u8[p + 2] << 8) | u8[p + 3]; if (len < 2) break;
      if (mk >= 0xC0 && mk <= 0xCF && mk !== 0xC4 && mk !== 0xC8 && mk !== 0xCC) { h = (u8[p + 5] << 8) | u8[p + 6]; w = (u8[p + 7] << 8) | u8[p + 8]; }
      if (mk === 0xDA) { let q = p + 2 + len; while (q < n - 1) { if (u8[q] === 0xFF && u8[q + 1] === 0xD9) { end = q + 2; break; } q++; } break; }
      p += 2 + len;
    }
    if (end && w >= 160 && h >= 120) { out.push({ start: i, end, w, h }); i = end - 1; }
  }
  return out.sort((a, b) => b.w * b.h - a.w * a.h);
}
// TIFF orientation tag of a TIFF-based RAW (CR2, NEF, ARW, ORF, RW2, PEF, DNG...)
function tiffOrientation(u8) {
  try { const v = new DataView(u8.buffer, u8.byteOffset, Math.min(u8.length, 1 << 20)), le = v.getUint16(0) === 0x4949; if (!le && v.getUint16(0) !== 0x4D4D) return 1;
    const o = v.getUint32(4, le), cnt = v.getUint16(o, le);
    for (let k = 0; k < cnt; k++) { const e = o + 2 + k * 12; if (v.getUint16(e, le) === 0x0112) { const r = v.getUint16(e + 8, le); return r >= 1 && r <= 8 ? r : 1; } }
  } catch (e) {} return 1;
}
async function previewFromBytes(u8) {
  for (const j of embeddedJpegs(u8).slice(0, 3)) {
    try { const b = await createImageBitmap(new Blob([u8.subarray(j.start, j.end)], { type: 'image/jpeg' }), { imageOrientation: 'from-image' });
      return { bmp: await orientBitmap(b, tiffOrientation(u8)), preview: true }; } catch (e) {}
  }
  return null;
}
// ---- float RAW ---------------------------------------------------------------
// The developer's camera look only exists in its 8-bit output, so the app fits that look per file: a reference
// 8-bit rendering is compared with the scene-linear one, pixel by pixel, and a base curve on each channel
// is fitted to it (that model matches the developer to about 1.5 8-bit levels). Above the brightest point the
// reference could show, the curve keeps rising instead of clipping, so blown highlights keep their detail
// above display white, where Highlights, Whites and Exposure can bring it back.
const RAW_CR = [-16, 3], RAW_BINS = 72;
const h2f = (() => { const t = new Float32Array(65536); for (let h = 0; h < 65536; h++) { const e = (h >> 10) & 31, f = h & 1023, sg = h & 0x8000 ? -1 : 1; t[h] = e === 0 ? sg * f * 5.960464477539063e-8 : e === 31 ? (f ? NaN : sg * Infinity) : sg * Math.pow(2, e - 15) * (1 + f / 1024); } return t; })();
const s2l = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
function oriUV(o, x, y) { switch (o) { case 2: return [1 - x, y]; case 3: return [1 - x, 1 - y]; case 4: return [x, 1 - y]; case 5: return [y, x]; case 6: return [y, 1 - x]; case 7: return [1 - y, 1 - x]; case 8: return [1 - y, x]; default: return [x, y]; } }
// ref: oriented rgba8 frame; lin: sensor-oriented scene-linear f16 frame (3 channels); o: orientation still to apply to lin.
// The curve is per channel, one curve for all three (that model matches the developer's look to about 2 levels in
// 8-bit on Canon, Nikon and Sony files). Half the samples fit it, the other half check it: a file whose look the
// curve cannot reproduce closely is not given the float path at all, so the look of a RAW never changes.
function fitRawCurve(ref, lin, o) {
  const RW = ref.width, RH = ref.height, LW = lin.width, LH = lin.height, rd = ref.data, ld = lin.data, ch = lin.channels || 3;
  const block = Math.max(LW, LH) > Math.max(RW, RH) * 1.5 ? 2 : 1;
  const [a, b] = RAW_CR, bw = (b - a) / RAW_BINS, bins = Array.from({ length: RAW_BINS }, () => []), clipX = [], check = [];
  let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let k = 0; k < 40000; k++) {
    const x = Math.floor(rnd() * RW), y = Math.floor(rnd() * RH), ri = (y * RW + x) * 4;
    const [u, v] = oriUV(o, (x + 0.5) / RW, (y + 0.5) / RH); const lx = Math.min(LW - block, Math.max(0, Math.floor(u * LW - (block - 1) / 2))), ly = Math.min(LH - block, Math.max(0, Math.floor(v * LH - (block - 1) / 2)));
    for (let c = 0; c < 3; c++) {
      let sum = 0; for (let j = 0; j < block; j++) for (let i = 0; i < block; i++) sum += h2f[ld[((ly + j) * LW + lx + i) * ch + c]];
      const sv = sum / (block * block), r8 = rd[ri + c]; if (!(sv > 1e-6) || r8 <= 2) continue;
      const ls = Math.log2(sv);
      if (k & 1) { check.push(ls, r8); continue; }
      if (r8 >= 254) clipX.push(ls);
      const bi = Math.floor((ls - a) / bw); if (bi >= 0 && bi < RAW_BINS) bins[bi].push(r8 >= 254 ? 0 : Math.log2(s2l(r8)));
    }
  }
  const med = arr => { arr.sort((p, q) => p - q); return arr[arr.length >> 1]; };
  const X = [], Y = []; let n = 0;
  for (let i = 0; i < RAW_BINS; i++) { const B = bins[i]; if (B.length < 12) continue; const nc = B.filter(v => v === 0).length; if (nc > B.length * 0.45) continue; X.push(a + (i + 0.5) * bw); Y.push(med(B)); n += B.length; }
  if (X.length < 6 || n < 3000) return null;
  for (let i = 1; i < Y.length; i++) Y[i] = Math.max(Y[i], Y[i - 1] + 0.002);   // monotone
  // slope over the brightest 1.5 EV the reference could show, kept between 0.35 and 1
  const xe = X[X.length - 1]; let sx = 0, sy = 0, sxx = 0, sxy = 0, m = 0;
  for (let i = 0; i < X.length; i++) if (X[i] >= xe - 1.5) { sx += X[i]; sy += Y[i]; sxx += X[i] * X[i]; sxy += X[i] * Y[i]; m++; }
  let slope = m >= 2 ? (m * sxy - sx * sy) / Math.max(1e-6, m * sxx - sx * sx) : 1; slope = Math.min(1, Math.max(0.35, slope));
  // where the reference blew out, the curve must already be at display white, so an untouched edit clips the same
  let xc = null; if (clipX.length >= 20) { clipX.sort((p, q) => p - q); xc = clipX[Math.floor(clipX.length * 0.1)]; if (xc > xe && Y[Y.length - 1] + slope * (xc - xe) < 0) slope = Math.max(slope, -Y[Y.length - 1] / (xc - xe)); }
  const out = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const x = a + (b - a) * i / 255; let y;
    if (x <= X[0]) y = Y[0] + (x - X[0]);                        // shadows: a constant gain below the darkest bin
    else if (x >= xe) y = Y[Y.length - 1] + slope * (x - xe);
    else { let j = 1; while (X[j] < x) j++; const t = (x - X[j - 1]) / (X[j] - X[j - 1]); y = Y[j - 1] + (Y[j] - Y[j - 1]) * t; }
    out[i] = y;
  }
  // check on the other half: mean error in 8-bit levels where the reference is not blown out
  const enc = v => { v = Math.min(1, Math.max(0, v)); return 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055); };
  // noise makes single pixels disagree in a high-ISO frame, so what is judged is the systematic error: the mean
  // error at each brightness level, weighted by how much of the picture sits at that level
  let err = 0, ne = 0, clipOk = 0, clipN = 0; const lv = new Float64Array(32), lc = new Float64Array(32);
  for (let q = 0; q < check.length; q += 2) { const t = Math.min(1, Math.max(0, (check[q] - a) / (b - a))) * 255, i = Math.floor(t), fr = t - i, pv = enc(Math.pow(2, out[i] * (1 - fr) + out[Math.min(255, i + 1)] * fr)), r8 = check[q + 1];
    if (r8 >= 254) { clipN++; if (pv >= 250) clipOk++; } else { err += Math.abs(pv - r8); ne++; const L = r8 >> 3; lv[L] += pv - r8; lc[L]++; } }
  let bias = 0; for (let L = 0; L < 32; L++) if (lc[L]) bias += Math.abs(lv[L] / lc[L]) * lc[L]; bias = ne ? bias / ne : 99;
  const mad = ne ? err / ne : 99;
  return { curve: out, range: RAW_CR, slope, clipAt: xc, samples: n, mad, bias, clipOk: clipN ? clipOk / clipN : 1, ok: bias < 2.5 && (!clipN || clipOk / clipN > 0.8) };
}
const rawFloatOK = () => typeof GL !== 'undefined' && GL && E.float && !!E.sourceFromRaw;
// Develop a RAW file at least `long` pixels on its long side (when the sensor has them). Files twice that size are
// binned 2x2, which is both faster and cleaner than demosaicing and then shrinking. Returns an oriented 8-bit bitmap
// (always) and, where the GPU renders in float, `hdr`: the scene-linear frame and its fitted base curve.
async function decodeRaw(file, long, o) {
  o = o || {}; const t0 = performance.now(); let lib = null; try { lib = await rawLib(); } catch (e) {}
  if (lib) {
    let r = null;
    try {
      r = await lib.open(file); const m = r.metadata, big = Math.max(m.width || 0, m.height || 0);
      const exif = exifFromRaw(m), size = m.width && m.height ? ((m.orientation || 1) >= 5 ? [m.height, m.width] : [m.width, m.height]) : null;
      if (o.thumb) { const p = await r.preview(); if (p && p.data && /jpeg/.test(p.mimeType || '')) { const b = await createImageBitmap(new Blob([p.data], { type: 'image/jpeg' })); const bmp = await orientBitmap(b, p.orientation || 1); return { bmp, exif, size, preview: true, ms: performance.now() - t0 }; } }
      const half = !!long && big / 2 >= long * 0.7 || big > (E.maxTex || 4096);
      let hdr = null, f;
      if (rawFloatOK() && !o.eightBit && !RAW.force8) {
        f = await r.decode({ output: 'rgba8', demosaic: 'half-size', highlights: 'blend', previewFallback: true });
        if (f.source !== 'preview') {
          const lin = await r.decode({ output: 'linear-rgb', sampleType: 'f16', demosaic: half ? 'half-size' : 'auto', highlights: 'reconstruct' });
          const fit = fitRawCurve(f, lin, lin.orientation || 1); RAW.fit = fit && { bias: +fit.bias.toFixed(2), mad: +fit.mad.toFixed(2), clipOk: +fit.clipOk.toFixed(2), ok: fit.ok };
          if (fit && fit.ok) { const lo = lin.orientation || 1; hdr = { data: lin.data, w: lin.width, h: lin.height, orient: lo, ow: lo >= 5 ? lin.height : lin.width, oh: lo >= 5 ? lin.width : lin.height, curve: fit.curve, range: fit.range, fit }; }
          else if (!half) f = await r.decode({ output: 'rgba8', demosaic: 'auto', highlights: 'blend', previewFallback: true });
        }
      } else f = await r.decode({ output: 'rgba8', demosaic: half ? 'half-size' : 'auto', highlights: 'blend', previewFallback: true });
      const bmp = await createImageBitmap(new ImageData(new Uint8ClampedArray(f.data.buffer, f.data.byteOffset, f.width * f.height * 4), f.width, f.height));
      RAW.last = { format: m.format, camera: m.camera && m.camera.name, w: hdr ? hdr.ow : f.width, h: hdr ? hdr.oh : f.height, half, source: f.source || 'raw', float: !!hdr, how: RAW.how, ms: Math.round(performance.now() - t0), fit: RAW.fit || null };
      return { bmp, exif, size, hdr, preview: f.source === 'preview', ms: performance.now() - t0 };
    } catch (e) { console.warn('RAW decode failed, trying the embedded preview', e); RAW.err = String(e && e.message || e); }
    finally { try { r && r.close(); } catch (e) {} }
  }
  const u8 = new Uint8Array(await file.arrayBuffer()), p = await previewFromBytes(u8);
  if (p) { RAW.last = { source: 'embedded-jpeg', how: RAW.how, w: p.bmp.width, h: p.bmp.height, ms: Math.round(performance.now() - t0) }; return { bmp: p.bmp, exif: null, preview: true }; }
  throw new Error('This RAW file could not be read' + (RAW.err ? ': ' + RAW.err : ''));
}
// the GPU source of a decoded original no bigger than `lim` on its long side: float for a RAW with `hdr`, else from the bitmap
function sourceOfDecoded(dec, lim) {
  const H = dec.hdr;
  if (H && rawFloatOK()) { const k = Math.min(1, lim / Math.max(H.ow, H.oh)), w = Math.round(H.ow * k), h = Math.round(H.oh * k);
    try { const src = E.sourceFromRaw(H.data, H.w, H.h, H.curve, H.range, w, h, H.orient); if (src) { if (H.fmt) src.fmt = H.fmt; dec.hdr = null; return { src, w, h, scaled: k < 1 }; } } catch (e) { console.warn('float RAW source failed', e); } }
  return null;
}
// one door for every original the app decodes: RAW through the developer above, everything else through the browser
// TIFF through UTIF, and HEIF/HEIC through libheif when the browser cannot read it (both below)
async function decodeOriginal(file, long, o) {
  if (await isSvgFile(file)) return decodeSvg(file, long, o);
  if (await isRawFile(file)) return decodeRaw(file, long, o);
  if (await isTiffFile(file)) return decodeFormat('tiff', file, long, o);
  let bmp; try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) {
    try { bmp = await createImageBitmap(file); } catch (e2) { if (await isHeifFile(file)) return decodeFormat('heif', file, long, o); throw e2; } }
  return { bmp, exif: null, preview: false };
}
// ============================================================================
// TIFF and HEIF/HEIC (with their colour profiles, see js/formats.js). TIFF is decoded by UTIF.js (8- and 16-bit; uncompressed, LZW, Deflate or PackBits; RGB, grey,
// palette or CMYK). A 16-bit TIFF keeps its precision: it reaches the GPU as half floats through the RAW path, with a
// curve that changes nothing. HEIF/HEIC is decoded by the browser where it can (Safari), else by libheif compiled to
// WebAssembly. Both libraries are vendored (lib/utif, lib/libheif), load only when such a file is opened, and run in
// js/formats-worker.js, or on the page if workers are blocked.
// ============================================================================
const TIFF_RX = /\.tiff?$/i, HEIF_RX = /\.(heic|heif|hif)$/i;
// ---- SVG ---------------------------------------------------------------------------------------------------------------
// A vector picture is drawn by the browser through an image element (which runs no scripts and fetches nothing, so an
// SVG that links to outside images or fonts shows without them), at whatever size it is needed, so it stays sharp. It has
// no pixels of its own: its size as a photo is SVG_LONG px on the long edge (or the size it names, if larger), or the
// size chosen when it was opened (o.svgLong, which callers take from img.origW). o.alpha keeps it transparent (layers);
// otherwise it is drawn on white.
const SVG_RX = /\.svg$/i, SVG_LONG = 4000, SVG_UNITS = { '': 1, px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, em: 16, ex: 8 };
const svgMax = () => Math.min(E.maxTex || 4096, 8192);
async function isSvgFile(b) {
  if (!b) return false; if (b.type === 'image/svg+xml' || b.name && SVG_RX.test(b.name)) return true;
  if (b.type && !/xml|text|octet-stream/.test(b.type) || b.name && /\.[a-z0-9]{2,5}$/i.test(b.name)) return false;
  const s = new TextDecoder().decode(await headBytes(b, 4096)).replace(/^\uFEFF/, '');
  return /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/i.test(s);
}
// the parsed file and its size in CSS px: width and height (in any absolute unit), else from the viewBox
async function svgDoc(file) {
  const doc = new DOMParser().parseFromString(await file.text(), 'image/svg+xml'), root = doc.documentElement;
  if (!root || root.localName !== 'svg' || doc.getElementsByTagName('parsererror').length) throw new Error('not a readable SVG');
  const vb = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number), hasVB = vb.length === 4 && vb[2] > 0 && vb[3] > 0;
  const len = a => { const m = /^\s*([\d.]+(?:e[-+]?\d+)?)\s*([a-z]*)\s*$/i.exec(root.getAttribute(a) || ''), k = m && SVG_UNITS[m[2].toLowerCase()]; return k && +m[1] > 0 ? +m[1] * k : 0; };
  let w = len('width'), h = len('height');
  if (hasVB) { const ar = vb[2] / vb[3]; if (w && !h) h = w / ar; else if (h && !w) w = h * ar; else if (!w && !h) { w = vb[2]; h = vb[3]; } }
  if (!(w > 0 && h > 0)) { w = 300; h = 150; }   // what browsers use for an SVG that gives no size at all
  if (!hasVB) root.setAttribute('viewBox', '0 0 ' + w + ' ' + h);   // so it scales with the width and height set below
  return { doc, root, w, h };
}
// its size as a photo, [w, h], for a long edge of svgLong (or the default)
function svgSize(d, svgLong) {
  const L = Math.max(16, Math.min(svgMax(), Math.round(svgLong || Math.max(SVG_LONG, d.w, d.h)))), k = L / Math.max(d.w, d.h);
  return [Math.max(1, Math.round(d.w * k)), Math.max(1, Math.round(d.h * k))];
}
async function decodeSvg(file, long, o) {
  o = o || {}; const d = await svgDoc(file), size = svgSize(d, o.svgLong);
  const k = Math.min(1, long / Math.max(size[0], size[1])), w = Math.max(1, Math.round(size[0] * k)), h = Math.max(1, Math.round(size[1] * k));
  d.root.setAttribute('width', w); d.root.setAttribute('height', h);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(d.doc)], { type: 'image/svg+xml' }));
  try {
    const im = new Image(); im.src = url; await im.decode();
    const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d');
    if (!o.alpha) { x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); }
    x.drawImage(im, 0, 0, w, h);
    const bmp = await createImageBitmap(c); c.width = c.height = 0;
    return { bmp, exif: null, preview: false, size, svg: true };
  } finally { URL.revokeObjectURL(url); }
}
// an SVG photo decodes at the size it was opened at (other formats ignore this)
const svgOpts = img => img && img.origW ? { svgLong: Math.max(img.origW, img.origH || 0) } : null;
// asks the size to open an SVG at, as its long edge in px; resolves 0 if the dialog is closed
async function svgSizeDialog(f) {
  const d = await svgDoc(f), max = svgMax(), def = Math.max(...svgSize(d));
  return new Promise(res => {
    let done = false; const fin = v => { if (done) return; done = true; mo.disconnect(); res(v); };
    const b = el('div'), inp = el('input', 'tin'); inp.type = 'number'; inp.min = 16; inp.max = max; inp.step = 1; inp.value = def; inp.id = 'svg-long'; inp.setAttribute('aria-label', 'Long edge in pixels');
    const val = () => Math.max(16, Math.min(max, Math.round(+inp.value || def))), sz = el('p', 'note num');
    const upd = () => { const [w, h] = svgSize(d, val()); sz.textContent = w + ' × ' + h + ' px'; };
    const ch = el('div', 'lchips'); [1000, 2000, 4000, 6000, 8000].filter(v => v <= max).forEach(v => { const c = el('button', 'lchip', v + ' px'); c.type = 'button'; c.onclick = () => { inp.value = v; upd(); }; ch.appendChild(c); });
    b.append(el('p', 'note', 'A vector picture has no pixels of its own. Choose the size to draw it at, as its long edge: it stays sharp up to that size, and exports at it.'), ch, inp, sz);
    const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Open'); go.type = 'button'; go.id = 'svg-go';
    const ok = () => { const v = val(); fin(v); closeDialog(); };
    go.onclick = ok; ft.appendChild(go); inp.oninput = upd; inp.onkeydown = e => { if (e.key === 'Enter') ok(); }; upd();
    const dl = openDialog('Open ' + (f.name || 'the SVG') + ' at', b, ft); inp.focus(); inp.select();
    const mo = new MutationObserver(() => { if (!dl.isConnected) fin(0); }); mo.observe(appEl, { childList: true });
  });
}
const FMT = { worker: null, broken: false, seq: 0, wait: new Map(), how: '', last: null };
const IDENT_CURVE = (() => { const c = new Float32Array(256); for (let i = 0; i < 256; i++) c[i] = RAW_CR[0] + (RAW_CR[1] - RAW_CR[0]) * i / 255; return c; })();
async function headBytes(b, n) { try { return new Uint8Array(await b.slice(0, n).arrayBuffer()); } catch (e) { return new Uint8Array(0); } }
// a TIFF that is a picture, not a TIFF-based RAW: judged by its first IFD
function plainTiff(u) {
  if (u.length < 16) return false; const le = u[0] === 0x49 && u[1] === 0x49; if (!le && !(u[0] === 0x4D && u[1] === 0x4D)) return false;
  const v = new DataView(u.buffer, u.byteOffset, u.length); if (v.getUint16(2, le) !== 42 || u[8] === 0x43 && u[9] === 0x52) return false;   // CR2 says "CR" here
  const o = v.getUint32(4, le); if (o + 2 > u.length) return false; const n = v.getUint16(o, le), t = {};
  for (let k = 0; k < n && o + 14 + k * 12 <= u.length; k++) { const e = o + 2 + k * 12, ty = v.getUint16(e + 2, le); t[v.getUint16(e, le)] = ty === 3 ? v.getUint16(e + 8, le) : v.getUint32(e + 8, le); }
  if (t[50706] != null || t[330] != null || (t[254] || 0) & 1) return false;   // DNGVersion, SubIFDs or a preview first: a RAW's layout
  return [1, 5, 8, 32773, 32946].includes(t[259] == null ? 1 : t[259]) && [0, 1, 2, 3, 5].includes(t[262] == null ? 2 : t[262]);
}
// by name or type, or, for a stored original without them, by its first bytes
async function isTiffFile(b) {
  if (!b) return false; if (b.name && TIFF_RX.test(b.name) || b.type === 'image/tiff') return true;
  if (b.name && /\.[a-z0-9]+$/i.test(b.name) || b.type && b.type !== 'application/octet-stream') return false;
  return plainTiff(await headBytes(b, 65536));
}
async function isHeifFile(b) {
  if (!b) return false; if (b.name && HEIF_RX.test(b.name) || /^image\/hei[cf]/.test(b.type || '')) return true;
  const u = await headBytes(b, 64), s = String.fromCharCode(...u); if (s.slice(4, 8) !== 'ftyp') return false;
  const end = Math.min(u.length, ((u[0] << 24) | (u[1] << 16) | (u[2] << 8) | u[3]) >>> 0), brands = [];
  for (let i = 8; i + 4 <= end; i += 4) if (i !== 12) brands.push(s.slice(i, i + 4));
  return brands.some(x => /^(heic|heix|hevc|hevx|heim|heis|hevm|hevs)$/.test(x)) || brands.includes('mif1') && !brands.some(x => /^avi[fs]$/.test(x));
}
function fmtWorker() {
  if (FMT.worker || FMT.broken) return FMT.worker;
  try {
    const w = new Worker(new URL('js/formats-worker.js', document.baseURI));
    w.onmessage = e => { const m = e.data || {}, p = FMT.wait.get(m.id); if (!p) return; FMT.wait.delete(m.id); if (m.ok) p.res(m.r); else p.rej(Object.assign(new Error(m.err), { load: m.load })); };
    w.onerror = e => { if (e.preventDefault) e.preventDefault(); console.warn('format worker failed', e.message || e); FMT.broken = true; FMT.worker = null; try { w.terminate(); } catch (x) {}
      for (const p of FMT.wait.values()) p.rej(Object.assign(new Error('the decoder worker failed'), { load: true })); FMT.wait.clear(); };
    FMT.worker = w;
  } catch (e) { console.warn('format worker unavailable', e); FMT.broken = true; }
  return FMT.worker;
}
async function fmtPage() {
  if (!window.VignetteFormats) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = new URL('js/formats.js', document.baseURI).href; s.onload = res; s.onerror = () => rej(new Error('Could not load js/formats.js')); document.head.appendChild(s); });
  return window.VignetteFormats;
}
// decode in the worker; if it cannot start or load its library, on the page
async function fmtDecode(kind, file, o) {
  const w = fmtWorker();
  if (w) {
    const buf = await file.arrayBuffer(), exif = kind === 'tiff' ? readExif(buf) : null;
    // a damaged file can send a decoder round in circles: past a generous time, the worker is replaced
    const ms = 30000 + buf.byteLength / 2e5; let timer = 0;
    try { const r = await new Promise((res, rej) => { const id = ++FMT.seq; FMT.wait.set(id, { res, rej }); w.postMessage({ id, kind, buf, o }, [buf]);
        timer = setTimeout(() => { if (!FMT.wait.delete(id)) return; try { w.terminate(); } catch (e) {} if (FMT.worker === w) FMT.worker = null; for (const p of FMT.wait.values()) p.rej(new Error('the decoder was restarted')); FMT.wait.clear(); rej(new Error('Decoding took too long; the file may be damaged')); }, ms); });
      FMT.how = 'worker'; r.exif = exif; return r; }
    catch (e) { if (!e.load) throw e; console.warn('decoding ' + kind + ' on the page', e); FMT.broken = true; }
    finally { clearTimeout(timer); }
  }
  const V = await fmtPage(), base = new URL('.', document.baseURI).href; await V.load(kind, base);
  const buf = await file.arrayBuffer(), exif = kind === 'tiff' ? readExif(buf) : null, r = kind === 'tiff' ? V.tiff(buf, o) : await V.heif(buf, { ...o, base });
  FMT.how = 'page'; r.exif = exif; return r;
}
// same shape as decodeRaw's result: an oriented 8-bit bitmap, and for a 16-bit TIFF, `hdr` for the float source
async function decodeFormat(kind, file, long, o) {
  o = o || {}; const t0 = performance.now();
  const r = await fmtDecode(kind, file, { long: long || 0, maxTex: (GL && E.maxTex) || 4096, hdr: kind === 'tiff' && rawFloatOK() && !o.eightBit && !o.thumb });
  const bmp = await orientBitmap(await createImageBitmap(new ImageData(r.rgba, r.w8, r.h8)), r.orient);
  const sw = r.orient >= 5, size = sw ? [r.size[1], r.size[0]] : r.size;
  const hdr = r.lin ? { data: r.lin, w: r.w, h: r.h, orient: r.orient, ow: sw ? r.h : r.w, oh: sw ? r.w : r.h, curve: IDENT_CURVE, range: RAW_CR, fmt: kind } : null;
  const x = r.exif || {}; delete x.orientation; const exif = Object.keys(x).length ? x : null;
  FMT.last = { kind, w: r.w, h: r.h, size, bits: r.bits, binned: r.binned, float: !!hdr, profile: r.profile || null, how: FMT.how, ms: Math.round(performance.now() - t0) };
  return { bmp, exif, size, hdr, preview: false, binned: r.binned > 1, profile: r.profile || null };
}
// ============================================================================
// Panels and components
// ============================================================================
// ---- slider ---------------------------------------------------------------------------
function slider(o) {
  const min = o.min, max = o.max, step = o.step || 1, dec = o.dec || 0, def = o.def == null ? 0 : o.def, bip = min < 0 && max > 0;
  const root = el('div', 'sl' + (o.grad ? ' grad' : '')), lab = el('label', null, o.label), tr = el('div', 'tr'), fl = el('i', 'fl'), th = el('i', 'th'), inp = el('input', 'num');
  inp.type = 'text'; inp.inputMode = 'decimal'; inp.setAttribute('aria-label', o.label); inp.id = 'sl-' + (o.id || o.label).replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  tr.tabIndex = 0; tr.setAttribute('role', 'slider'); tr.setAttribute('aria-label', o.label); tr.setAttribute('aria-valuemin', min); tr.setAttribute('aria-valuemax', max);
  if (o.grad) tr.style.setProperty('--trk', o.grad);
  if (bip) { const ct = el('i', 'ct'); ct.style.left = (-min / (max - min) * 100) + '%'; tr.appendChild(ct); }
  const bub = el('i', 'bub'); tr.append(fl, th, bub); root.append(lab, tr, inp);
  // while dragging a tonal slider, the histogram above the track lights the tones it moves
  const zw = o.zone && ZONE_W[o.zone]; let hc = null; if (zw) { hc = el('canvas', 'shist'); hc.width = 220; hc.height = 30; tr.appendChild(hc); }
  const fmt = v => (bip && v > 0 ? '+' : '') + (dec ? v.toFixed(dec) : String(Math.round(v)));
  const q = v => clamp(+(Math.round(v / step) * step).toFixed(4), min, max);
  function sync() {
    let v = o.get(); if (v == null) v = def; const p = (v - min) / (max - min), z = (bip ? -min / (max - min) : 0);
    th.style.left = (p * 100) + '%'; fl.style.left = (Math.min(p, z) * 100) + '%'; fl.style.width = (Math.abs(p - z) * 100) + '%';
    if (document.activeElement !== inp) inp.value = fmt(v);
    root.classList.toggle('zero', Math.abs(v - def) < step / 2); tr.setAttribute('aria-valuenow', v);
    bub.style.left = (p * 100) + '%'; bub.textContent = fmt(v) + (drag && drag.k < 1 ? '  ×' + drag.k : '');
  }
  function drawHist() {
    if (!hc) return; const x = hc.getContext('2d'), W = hc.width, H = hc.height; x.clearRect(0, 0, W, H); let mx = 0; for (let i = 2; i < 254; i++) mx = Math.max(mx, lumHist[i]); if (!mx) return;
    for (let i = 0; i < W; i++) { const b = Math.floor(i / W * 256), v = Math.sqrt(lumHist[b] / mx), wgt = zw(b / 255); x.fillStyle = 'rgba(255,255,255,' + (0.1 + 0.62 * wgt).toFixed(3) + ')'; const hh = Math.max(1, v * (H - 2)); x.fillRect(i, H - hh, 1, hh); }
  }
  function springReset() {
    const v0 = o.get(); if (v0 == null || Math.abs(v0 - def) < step / 2) return;
    o.start && o.start(); const t0 = performance.now(), D = reduceMotion ? 0 : 340, c1 = 1.4, c3 = c1 + 1;
    const f = now => { const t = D ? Math.min(1, (now - t0) / D) : 1, e = 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
      o.set(t >= 1 ? def : clamp(v0 + (def - v0) * e, min, max)); sync();
      if (t < 1) requestAnimationFrame(f); else { o.end && o.end(); commit((o.name || o.label) + ' reset'); root.classList.add('sprung'); setTimeout(() => root.classList.remove('sprung'), 300); } };
    requestAnimationFrame(f);
  }
  const lbl = v => (o.name || o.label) + ' ' + fmt(v);
  let drag = null;
  tr.addEventListener('pointerdown', e => {
    if (e.button) return; e.preventDefault(); tr.setPointerCapture(e.pointerId); tr.focus({ preventScroll: true });
    const r = tr.getBoundingClientRect(), rel = e.pointerType === 'touch', now = performance.now();
    if (rel && now - (tr._tap || 0) < 320) { tr._tap = 0; springReset(); return; }
    tr._tap = now;
    drag = { x: e.clientX, v0: o.get(), orig: o.get(), w: r.width, l: r.left, cy: r.top + r.height / 2, rel, moved: false, k: 1, hn: 0 };
    root.classList.add('drag'); S.dragging = true; o.start && o.start(); drawHist();
    if (!rel) { const v = q(min + (e.clientX - r.left) / r.width * (max - min)); drag.v0 = v; drag.x = e.clientX; if (v !== o.get()) { o.set(v); sync(); drag.moved = true; } }
  });
  tr.addEventListener('pointermove', e => {
    if (!drag) return;
    // fine adjust: the further the finger travels away from the track, the slower the value moves
    const dy = Math.abs(e.clientY - drag.cy), k = e.shiftKey ? 0.2 : dy > 90 ? 0.1 : dy > 56 ? 0.25 : dy > 30 ? 0.5 : 1;
    if (k !== drag.k) { drag.v0 = o.get(); drag.x = e.clientX; drag.k = k; root.classList.toggle('fine', k < 1); sync(); }
    if (Math.abs(e.clientX - drag.x) > 3 || drag.moved) tr._tap = 0;
    const v = q(drag.v0 + (e.clientX - drag.x) / drag.w * (max - min) * k);
    if (v !== o.get()) { o.set(v); sync(); drag.moved = true; if (hc && !(drag.hn++ % 6)) drawHist(); }
  });
  const up = () => { if (!drag) return; const m = drag.moved; drag = null; root.classList.remove('drag', 'fine'); sync(); S.dragging = false; if (S.draft) { S.draft = false; invalidate(0); } o.end && o.end(); if (m) commit(lbl(o.get())); schedule(); };
  tr.addEventListener('pointerup', up);
  // the browser takes over a vertical swipe to scroll the drawer: put the value back and record nothing
  tr.addEventListener('pointercancel', () => { if (drag && drag.moved) { o.set(drag.orig); sync(); drag.moved = false; } up(); });
  const reset = () => springReset();
  tr.addEventListener('dblclick', reset); lab.addEventListener('dblclick', reset);
  // keyboard: arrows step, Shift coarse (x5), Alt fine (the smallest step), Page keys x10, Home the default,
  // Enter or a digit types a value in the box beside the track
  tr.addEventListener('keydown', e => {
    if (e.key === 'Enter' || /^[0-9.,+-]$/.test(e.key)) { e.preventDefault(); e.stopPropagation(); inp.focus(); if (e.key !== 'Enter') inp.value = e.key; return; }
    const pg = e.key === 'PageUp' ? 10 : e.key === 'PageDown' ? -10 : 0;
    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (e.key === 'Home') { e.preventDefault(); e.stopPropagation(); if (Math.abs(o.get() - def) >= step / 2) { o.start && o.start(); o.set(def); sync(); o.end && o.end(); commit((o.name || o.label) + ' reset'); } return; }
    if (!d && !pg) return;
    e.preventDefault(); e.stopPropagation(); const ks = Math.max(step, Math.round((max - min) / 200 / step) * step);
    const v = q(o.get() + (pg || d * (e.altKey ? step / ks : e.shiftKey ? 5 : 1)) * ks); if (v !== o.get()) { o.start && o.start(); o.set(v); sync(); o.end && o.end(); commit(lbl(v), 'k:' + o.label); }
  });
  inp.addEventListener('focus', () => inp.select());
  inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { inp.value = fmt(o.get()); inp.blur(); } });
  inp.addEventListener('change', () => { const n = parseFloat(inp.value.replace(',', '.')); if (Number.isFinite(n)) { const v = q(n); if (v !== o.get()) { o.start && o.start(); o.set(v); o.end && o.end(); commit(lbl(v)); } } sync(); });
  syncers.push(sync); root.sync = sync; return root;
}
// which tones each slider moves, for the histogram shown while dragging (x: 0 black .. 1 white)
const ZONE_W = {
  exposure: x => 0.55 + 0.45 * x, contrast: x => Math.min(1, Math.abs(x - 0.5) * 2.4), highlights: x => clamp((x - 0.45) / 0.35, 0, 1), shadows: x => clamp((0.55 - x) / 0.35, 0, 1),
  whites: x => clamp((x - 0.72) / 0.2, 0, 1), blacks: x => clamp((0.28 - x) / 0.2, 0, 1), dehaze: x => 0.4 + 0.6 * clamp((0.6 - x) / 0.6, 0, 1), clarity: x => 1 - Math.abs(x - 0.5) * 1.6
};
// slider bound to a top-level recipe value
function pslider(key, extra) {
  const r = rangeOf(key);
  return slider(Object.assign({ id: key, zone: key, label: NAMES[key], min: r[0], max: r[1], step: r[2], dec: r[3], def: DEF[key], get: () => P[key], set: v => { P[key] = v; invalidate(stageFor(key)); } }, extra || {}));
}
function seg(items, get, set) { // items: [[value,label]]
  const s = el('div', 'seg'); const bs = items.map(([v, l]) => { const b = el('button', null, l); b.type = 'button'; b.onclick = () => { set(v); sync(); }; s.appendChild(b); return [v, b]; });
  const sync = () => bs.forEach(([v, b]) => b.classList.toggle('on', v === get())); syncers.push(sync); sync(); return s;
}
function ibtn(ic, tip, fn) { const b = el('button', 'ib'); b.type = 'button'; b.appendChild(icon(ic)); b.title = tip; b.setAttribute('aria-label', tip); b.onclick = e => { e.stopPropagation(); fn(e); }; return b; }
function sub(t) { const d = el('div', 'sub'); d.append(el('span', null, t), el('i', 'ln')); return d; }

// ---- sections ---------------------------------------------------------------------------
const SEC = {};
function section(id, title, o) {
  const s = el('section', 'sec' + (o.plain ? ' plain' : '')), h = el('h3'), b = el('div', 'body');
  s.id = 'sec-' + id; const ch = icon('chev'); ch.classList.add('chev');
  h.append(ch, el('span', null, title), el('i', 'dot'));
  const hx = el('span', 'hx'); h.appendChild(hx);
  if (o.reset) hx.appendChild(ibtn('reset', 'Reset ' + title.toLowerCase(), o.reset));
  h.onclick = () => { s.classList.toggle('shut'); store.set('shut.' + id, s.classList.contains('shut')); };
  if (store.get('shut.' + id, !!o.shut)) s.classList.add('shut');
  s.append(h, b); SEC[id] = { el: s, body: b, title: o.short || title, keys: o.keys, home: o.home, glOnly: o.glOnly };
  return b;
}
function resetKeys(keys, label) { keys.forEach(k => { P[k] = JSON.parse(JSON.stringify(DEF[k])); }); syncAll(); invalidate(0); commit(label + ' reset'); }
function syncModDots() {
  for (const id in SEC) { const s = SEC[id]; if (!s.keys) continue; s.el.classList.toggle('mod', s.keys.some(k => JSON.stringify(P[k]) !== JSON.stringify(DEF[k]))); }
}
syncers.push(syncModDots);

// ---- Light / Colour / Detail / Effects ------------------------------------------------------
function buildDevelop() {
  let b = section('light', 'Light', { home: 'r:develop', keys: ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'], reset: () => resetKeys(SEC.light.keys, 'Light') });
  ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'].forEach(k => b.appendChild(pslider(k)));

  // HDR look: one photo with blown highlights and blocked shadows, tone-mapped with the fast local Laplacian filter
  b = section('hdr', 'HDR look', { home: 'r:develop', short: 'HDR', glOnly: true, shut: true, keys: HDR_KEYS.slice(), reset: () => resetKeys(SEC.hdr.keys, 'HDR look') });
  { const r = el('div', 'row'); r.style.margin = '2px 0 4px';
    const one = el('button', 'chip'); one.type = 'button'; one.id = 'b-hdr'; one.append(icon('sparkle'), el('span', null, 'One-click HDR'));
    one.title = 'Brings detail back into the bright and dark parts of the photo, without halos';
    one.onclick = () => { Object.assign(P, HDR_ONE_CLICK); syncAll(); invalidate(0); commit('HDR look'); };
    r.appendChild(one); b.appendChild(r); }
  b.appendChild(pslider('hdr', { label: 'Strength', name: 'HDR strength' }));
  b.appendChild(pslider('hdrDetail', { label: 'Detail' }));
  b.appendChild(sub('S-curves'));
  b.appendChild(pslider('hdrBright', { label: 'Brightness' })); b.appendChild(pslider('hdrContrast', { label: 'Contrast' })); b.appendChild(pslider('hdrColor', { label: 'Colour' }));
  if (!E || !E.float) b.appendChild(el('p', 'note', 'Needs float rendering, which this browser’s graphics do not offer.'));

  b = section('color', 'Colour', { home: 'r:develop', keys: ['temp', 'tint', 'vibrance', 'saturation'], reset: () => resetKeys(SEC.color.keys, 'Colour') });
  const wbRow = el('div', 'row'); wbRow.style.margin = '2px 0 4px';
  const wbB = el('button', 'chip'); wbB.type = 'button'; wbB.append(icon('drop'), el('span', null, 'Pick a neutral')); wbB.onclick = () => setTool(S.tool === 'wb' ? 'view' : 'wb');
  syncers.push(() => wbB.classList.toggle('on', S.tool === 'wb'));
  const wbA = el('button', 'chip', 'As shot'); wbA.type = 'button'; wbA.onclick = () => { if (P.temp || P.tint) { tweenTo({ temp: 0, tint: 0 }, 250).then(() => commit('White balance as shot')); } };
  wbRow.append(wbB, wbA); b.appendChild(wbRow);
  b.appendChild(pslider('temp', { grad: 'linear-gradient(90deg,#3c66b0,#8a8a8a 50%,#c79a3a)' }));
  b.appendChild(pslider('tint', { grad: 'linear-gradient(90deg,#3f9a4c,#8a8a8a 50%,#b44aa6)' }));
  b.appendChild(pslider('vibrance')); b.appendChild(pslider('saturation'));

  buildCurve(); buildHSL(); buildGrade();

  b = section('detail', 'Detail', { home: 'r:develop', glOnly: true, shut: false, keys: ['texture', 'clarity', 'dehaze', 'sharpen', 'sharpRadius', 'sharpDetail', 'sharpMask', 'nr', 'nrColor', 'deblock', 'mottle', 'moire', 'halo', 'impulse', 'impulseWin', 'stripes', 'stripeDir', 'deband', 'descreen'], reset: () => resetKeys(SEC.detail.keys, 'Detail') });
  ['texture', 'clarity', 'dehaze'].forEach(k => b.appendChild(pslider(k)));
  b.appendChild(sub('Sharpening')); ['sharpen', 'sharpRadius', 'sharpDetail', 'sharpMask'].forEach(k => b.appendChild(pslider(k, k === 'sharpen' ? { label: 'Amount', name: 'Sharpening' } : { name: 'Sharpening ' + NAMES[k].toLowerCase() })));
  { const r = el('div', 'frow sm'); const t = el('span', 'note', 'Judge sharpening and noise at 100%: at fit size they are scaled to the screen.'); const z = el('button', 'chip', 'View 100%'); z.type = 'button'; z.id = 'b-det100'; z.onclick = () => zoom100(); r.append(t, z); r.style.alignItems = 'center'; r.style.gap = '8px'; b.appendChild(r); }
  b.appendChild(sub('Noise reduction')); b.appendChild(pslider('nr', { label: 'Luminance', name: 'Noise reduction' })); b.appendChild(pslider('nrColor', { label: 'Colour', name: 'Colour noise reduction' })); b.appendChild(pslider('mottle', { label: 'Mottling', name: 'Brightness mottling' })); b.appendChild(pslider('moire', { label: 'Moiré', name: 'Moiré removal' }));
  b.appendChild(sub('Clean-up'));
  { const d = pslider('descreen', { label: 'Descreen', name: 'Descreen' }); d.title = 'Scans of printed pictures (magazines, books, newspapers): removes the halftone dot screen and the moiré it makes. Type and photo prints are left as they are'; b.appendChild(d); }
  b.appendChild(pslider('deblock', { label: 'JPEG artefacts', name: 'JPEG clean-up' })); b.appendChild(pslider('halo', { label: 'Halos', name: 'Halo reduction' }));
  b.appendChild(pslider('impulse', { label: 'Salt & pepper', name: 'Impulse noise removal' }));
  { const r = el('div', 'frow sm'); r.id = 'impulse-win'; r.append(el('span', null, 'Window'), seg([[3, '3×3'], [5, '5×5']], () => P.impulseWin, v => { if (P.impulseWin === v) return; P.impulseWin = v; invalidate(0); commit('Impulse window ' + v + '×' + v); })); r.title = '5×5 removes denser noise, 3×3 keeps finer detail'; b.appendChild(r); }
  b.appendChild(pslider('stripes', { label: 'Stripes', name: 'Stripe and banding removal' }));
  { const r = el('div', 'frow sm'); r.id = 'stripe-dir'; r.append(el('span', null, 'Lines'), seg([[0, 'Both'], [1, 'Rows'], [2, 'Columns']], () => P.stripeDir, v => { if (P.stripeDir === v) return; P.stripeDir = v; invalidate(0); commit('Stripes: ' + ['rows and columns', 'rows', 'columns'][v]); })); r.title = 'Rows removes horizontal lines, Columns vertical ones'; b.appendChild(r); }
  { const d = pslider('deband', { label: 'Gradient banding', name: 'Gradient debanding' }); d.title = 'Smooths the visible steps (posterisation) in skies, walls and other smooth gradients. Edges, texture and fine detail are left as they are'; b.appendChild(d); }

  b = section('lens', 'Lens corrections', { home: 'r:develop', short: 'Lens', glOnly: true, shut: true, keys: ['lensDist', 'lensVig', 'defringeP', 'defringeG'], reset: () => resetKeys(SEC.lens.keys, 'Lens corrections') });
  b.appendChild(sub('Profile, by hand')); b.appendChild(pslider('lensDist', { name: 'Lens distortion' })); b.appendChild(pslider('lensVig', { name: 'Lens vignetting' }));
  b.appendChild(sub('Defringe')); b.appendChild(pslider('defringeP')); b.appendChild(pslider('defringeG'));
  b.appendChild(el('p', 'note', 'Distortion: positive corrects barrel, negative corrects pincushion. Vignetting brightens the corners before any crop; the Effects vignette is applied after.'));
  b = section('fx', 'Effects', { home: 'r:develop', short: 'Effects', keys: ['vignette', 'vigMid', 'vigRound', 'vigFeather', 'grain', 'grainSize', 'grainRough', 'ca', 'halation', 'bloom'], reset: () => resetKeys(SEC.fx.keys, 'Effects') });
  b.appendChild(sub('Lens vignette')); ['vignette', 'vigMid', 'vigRound', 'vigFeather'].forEach(k => b.appendChild(pslider(k, k === 'vignette' ? { label: 'Amount' } : { name: 'Vignette ' + NAMES[k].toLowerCase() })));
  b.appendChild(sub('Grain')); ['grain', 'grainSize', 'grainRough'].forEach(k => b.appendChild(pslider(k, k === 'grain' ? { label: 'Amount', name: 'Grain' } : { name: 'Grain ' + NAMES[k].toLowerCase() })));
  const g = el('div'); g.dataset.gl = '1'; g.appendChild(sub('Optics')); ['ca', 'halation', 'bloom', 'diffuse', 'glow'].forEach(k => g.appendChild(pslider(k))); b.appendChild(g);
  const fx = el('div'); fx.dataset.gl = '1';
  fx.appendChild(sub('Film damage')); ['dust', 'scratches'].forEach(k => fx.appendChild(pslider(k)));
  fx.appendChild(sub('Light leak')); fx.appendChild(pslider('leak', { label: 'Amount', name: 'Light leak' }));
  const lr = el('div', 'frow sm'); lr.append(el('span', null, 'Shape'), seg(LEAK_NAMES.map((n, i) => [i, n.split(' ')[0]]), () => P.leakType, v => { P.leakType = v; if (!P.leak) P.leak = 60; invalidate(2); syncAll(); commit('Leak: ' + LEAK_NAMES[v]); })); fx.appendChild(lr);
  fx.appendChild(pslider('leakRot', { name: 'Leak angle' }));
  const lm = el('div', 'frow sm'); lm.append(el('span', null, 'Blend'), seg([[0, 'Screen'], [1, 'Add'], [2, 'Soft light']], () => P.leakMode, v => { P.leakMode = v; invalidate(2); commit('Leak blend'); })); fx.appendChild(lm);
  fx.appendChild(sub('Blur')); ['tilt', 'tiltPos', 'tiltWidth', 'tiltAngle', 'motion', 'motionAngle'].forEach(k => fx.appendChild(pslider(k)));
  const vr = el('div', 'frow sm'); const vb = el('button', 'chip'); vb.type = 'button'; vb.append(icon('dice'), el('span', null, 'Vary the dust, leaks and grain')); vb.onclick = () => { P.fxSeed = 1 + Math.floor(Math.random() * 997); invalidate(2); commit('Vary effects'); }; vr.append(el('span'), vb); fx.appendChild(vr);
  b.appendChild(fx);
  SEC.fx.keys.push('ca', 'halation', 'bloom', 'diffuse', 'glow', 'dust', 'scratches', 'leak', 'leakType', 'leakRot', 'leakMode', 'tilt', 'tiltPos', 'tiltWidth', 'tiltAngle', 'motion', 'motionAngle');
}

// ---- tone curve ------------------------------------------------------------------------------
let curveCv, curveX, curveSel = -1;
function buildCurve() {
  const b = section('curve', 'Tone curve', { home: 'r:develop', short: 'Curve', keys: ['curve', 'pcHi', 'pcLi', 'pcDa', 'pcSh', 'pcS1', 'pcS2', 'pcS3'], reset: () => resetKeys(SEC.curve.keys, 'Tone curve') });
  const row = el('div', 'row'); row.style.margin = '2px 0 8px';
  const sg = seg([['rgb', 'RGB'], ['r', 'Red'], ['g', 'Green'], ['b', 'Blue']], () => S.curveCh, v => { S.curveCh = v; curveSel = -1; drawCurve(); }); sg.style.flex = '1'; row.appendChild(sg); b.appendChild(row);
  curveCv = el('canvas'); curveCv.id = 'curve'; b.appendChild(curveCv); curveX = curveCv.getContext('2d');
  const note = el('p', 'note', coarse ? 'Tap to add a point, drag to shape. Double-tap a point to remove it.' : 'Click to add a point, drag to shape. Double-click a point to remove it.'); b.appendChild(note);
  // the selected point, by number
  const cpt = el('div', 'cpt'); const inI = el('input'), inO = el('input'); for (const n of [inI, inO]) { n.type = 'number'; n.min = 0; n.max = 255; n.step = 1; n.inputMode = 'numeric'; }
  inI.id = 'curve-in'; inO.id = 'curve-out'; const tg = el('button', 'chip'); tg.type = 'button'; tg.id = 'curve-target'; tg.append(icon('target'), el('span', null, 'Drag on photo'));
  tg.title = 'Drag up or down on the photo: the region of the curve under your finger moves'; tg.onclick = () => { if (S.tool === 'target' && S.targetMode === 'curve') setTool('view'); else { S.targetMode = 'curve'; setTool('target'); hint('Drag up or down on a tone in the photo to move that part of the curve', 3600); } };
  cpt.append(el('span', null, 'In'), inI, el('span', null, 'Out'), inO, el('span', 'sp'), tg); b.appendChild(cpt);
  const setPt = () => { const p = P.curve[S.curveCh], i = curveSel; if (i < 0 || !p[i]) return; const lo = i === 0 ? 0 : p[i - 1][0] + 0.012, hi = i === p.length - 1 ? 1 : p[i + 1][0] - 0.012;
    const x = clamp((+inI.value || 0) / 255, lo, hi), y = clamp((+inO.value || 0) / 255, 0, 1); p[i] = [x, y]; invalidate(1); drawCurve(); commit('Curve point ' + Math.round(x * 255) + ' / ' + Math.round(y * 255)); };
  for (const n of [inI, inO]) { n.addEventListener('change', setPt); n.addEventListener('keydown', e => e.stopPropagation()); }
  syncers.push(() => { const p = P.curve[S.curveCh] || [], q = p[curveSel]; inI.disabled = inO.disabled = !q; if (document.activeElement !== inI) inI.value = q ? Math.round(q[0] * 255) : ''; if (document.activeElement !== inO) inO.value = q ? Math.round(q[1] * 255) : ''; tg.classList.toggle('on', S.tool === 'target' && S.targetMode === 'curve'); });
  curveCv.addEventListener('pointerup', () => syncAll());
  // the parametric curve: four regions, three movable splits
  b.appendChild(sub('Parametric'));
  [['pcHi', 'Highlights'], ['pcLi', 'Lights'], ['pcDa', 'Darks'], ['pcSh', 'Shadows']].forEach(([k, n]) => b.appendChild(pslider(k, { label: n, name: 'Curve ' + n.toLowerCase(), set: v => { P[k] = v; invalidate(1); drawCurve(); } })));
  [['pcS1', 'Split 1'], ['pcS2', 'Split 2'], ['pcS3', 'Split 3']].forEach(([k, n]) => b.appendChild(pslider(k, { label: n, name: 'Curve ' + n.toLowerCase(), set: v => { P[k] = v; invalidate(1); drawCurve(); } })));
  const pts = () => P.curve[S.curveCh];
  const pos = e => { const r = curveCv.getBoundingClientRect(), pad = 8; return [clamp((e.clientX - r.left - pad) / (r.width - pad * 2), 0, 1), clamp(1 - (e.clientY - r.top - pad) / (r.height - pad * 2), 0, 1), r]; };
  const near = (x, y, r) => { let bi = -1, bd = 1e9; pts().forEach((p, i) => { const d = Math.hypot((p[0] - x) * r.width, (p[1] - y) * r.height); if (d < bd) { bd = d; bi = i; } }); return bd < (coarse ? 26 : 13) ? bi : -1; };
  let drag = null, lastTap = 0;
  curveCv.addEventListener('pointerdown', e => {
    if (e.button) return; e.preventDefault(); curveCv.setPointerCapture(e.pointerId);
    const [x, y, r] = pos(e); let i = near(x, y, r); const now = performance.now();
    if (i >= 0 && now - lastTap < 350 && i === curveSel) { if (i > 0 && i < pts().length - 1) { pts().splice(i, 1); curveSel = -1; invalidate(1); drawCurve(); commit('Curve point removed'); } lastTap = 0; return; }
    lastTap = now;
    if (i < 0) { if (pts().length >= 12) return; const p = pts(); let k = p.findIndex(q => q[0] > x); if (k < 0) k = p.length; if (k === 0) k = 1; p.splice(k, 0, [x, y]); i = k; invalidate(1); drag = { moved: true }; } else drag = { moved: false };
    curveSel = i; drawCurve();
  });
  curveCv.addEventListener('pointermove', e => {
    if (!drag || curveSel < 0) return; const [x, y] = pos(e), p = pts(), i = curveSel;
    const lo = i === 0 ? 0 : p[i - 1][0] + 0.012, hi = i === p.length - 1 ? 1 : p[i + 1][0] - 0.012;
    p[i] = [i === 0 || i === p.length - 1 ? clamp(x, i === 0 ? 0 : 0.5, i === 0 ? 0.5 : 1) : clamp(x, lo, hi), y];
    if (i === 0) p[i][0] = Math.min(p[i][0], hi); if (i === p.length - 1) p[i][0] = Math.max(p[i][0], lo);
    drag.moved = true; invalidate(1); drawCurve();
  });
  const up = () => { if (drag && drag.moved) commit('Tone curve ' + ({ rgb: 'RGB', r: 'red', g: 'green', b: 'blue' })[S.curveCh]); drag = null; };
  curveCv.addEventListener('pointerup', up); curveCv.addEventListener('pointercancel', up);
  syncers.push(drawCurve);
}
function drawCurve() {
  if (!curveCv || !curveCv.offsetParent) return;
  const r = curveCv.getBoundingClientRect(), d = DPR(), W = Math.round(r.width * d), H = Math.round(r.height * d);
  if (!W || !H) return; if (curveCv.width !== W || curveCv.height !== H) { curveCv.width = W; curveCv.height = H; }
  const x = curveX, pad = 8 * d, w = W - pad * 2, h = H - pad * 2;
  x.clearRect(0, 0, W, H); x.lineWidth = 1;
  // luminance histogram behind
  let mx = 1; for (let i = 2; i < 254; i++) mx = Math.max(mx, lumHist[i]);
  x.fillStyle = '#1b1b1b'; x.beginPath(); x.moveTo(pad, pad + h); for (let i = 0; i < 256; i++) x.lineTo(pad + i / 255 * w, pad + h - Math.min(1, Math.sqrt(lumHist[i] / mx)) * h * 0.9); x.lineTo(pad + w, pad + h); x.fill();
  x.strokeStyle = '#262626'; x.beginPath(); for (let i = 0; i <= 4; i++) { const p = Math.round(pad + w * i / 4) + .5, q = Math.round(pad + h * i / 4) + .5; x.moveTo(p, pad); x.lineTo(p, pad + h); x.moveTo(pad, q); x.lineTo(pad + w, q); } x.stroke();
  x.strokeStyle = '#333'; x.beginPath(); x.moveTo(pad, pad + h); x.lineTo(pad + w, pad); x.stroke();
  const cols = { rgb: '#f0f0f0', r: '#e2564a', g: '#58b368', b: '#5a8fe0' };
  const pc = paramCurve(P); const plot = (ch, a, lw) => { const f0 = splineEval(P.curve[ch]), f = ch === 'rgb' ? t => f0(pc(t)) : f0; x.strokeStyle = cols[ch]; x.globalAlpha = a; x.lineWidth = lw * d; x.beginPath(); for (let i = 0; i <= 128; i++) { const t = i / 128, y = clamp(f(t), 0, 1); i ? x.lineTo(pad + t * w, pad + h - y * h) : x.moveTo(pad, pad + h - y * h); } x.stroke(); x.globalAlpha = 1; };
  for (const ch of ['r', 'g', 'b', 'rgb']) if (ch !== S.curveCh && !isIdentCurve(P.curve[ch])) plot(ch, 0.38, 1);
  plot(S.curveCh, 1, 1.5);
  P.curve[S.curveCh].forEach((p, i) => { const px = pad + p[0] * w, py = pad + h - p[1] * h, s = (i === curveSel ? 4.5 : 3.5) * d; x.fillStyle = i === curveSel ? '#fff' : '#0a0a0a'; x.strokeStyle = cols[S.curveCh]; x.lineWidth = 1.5 * d; x.beginPath(); x.rect(px - s, py - s, s * 2, s * 2); x.fill(); x.stroke(); });
}

// ---- colour mixer (HSL per band) --------------------------------------------------------------------
function buildHSL() {
  const b = section('hsl', 'Colour mixer', { home: 'r:develop', short: 'Mixer', glOnly: true, shut: true, keys: ['hsl'], reset: () => resetKeys(['hsl'], 'Colour mixer') });
  const row = el('div', 'row'); row.style.margin = '2px 0 6px';
  const sg = seg([[0, 'Hue'], [1, 'Saturation'], [2, 'Luminance']], () => S.hsl, v => { S.hsl = v; rebuild(); }); sg.style.flex = '1'; row.appendChild(sg);
  const tg = el('button', 'ib'); tg.type = 'button'; tg.id = 'hsl-target'; tg.appendChild(icon('target')); tg.dataset.tip = 'Drag on a colour in the photo'; tg.setAttribute('aria-label', 'Targeted adjustment: drag on a colour in the photo');
  tg.onclick = () => { if (S.tool === 'target' && S.targetMode === 'color') setTool('view'); else { S.targetMode = 'color'; S.colorTouch = S.hsl === 2 ? 'l' : 'hs'; setTool('target'); hint(S.hsl === 2 ? 'Drag up or down on a colour to change its luminance' : 'Drag on a colour: sideways for hue, up and down for saturation', 3600); } };
  syncers.push(() => tg.classList.toggle('on', S.tool === 'target' && S.targetMode === 'color')); row.appendChild(tg); b.appendChild(row);
  const list = el('div'); b.appendChild(list);
  const sls = [];
  function rebuild() {
    for (const s of sls) { const i = syncers.indexOf(s.sync); if (i >= 0) syncers.splice(i, 1); } sls.length = 0; list.textContent = '';
    HSL_BANDS.forEach((name, i) => {
      const h = HSL_HUES[i], pv = HSL_HUES[(i + 7) % 8], nx = HSL_HUES[(i + 1) % 8];
      const grad = S.hsl === 0 ? `linear-gradient(90deg,${hueCss(h - 36)},${hueCss(h)},${hueCss(h + 36)})` : S.hsl === 1 ? `linear-gradient(90deg,#777,${hueCss(h, 0.7, 0.19)})` : `linear-gradient(90deg,${hueCss(h, 0.3, 0.1)},${hueCss(h, 0.9, 0.1)})`;
      const m = S.hsl;
      const s = slider({ id: 'hsl-' + m + '-' + i, label: name, name: name + ' ' + ['hue', 'saturation', 'luminance'][m], min: -100, max: 100, grad, get: () => P.hsl[i][m], set: v => { P.hsl[i][m] = v; invalidate(1); } });
      sls.push(s); list.appendChild(s); s.sync();
    });
  }
  rebuild();
}

// ---- colour grading wheels -----------------------------------------------------------------------------
const wheelDraws = [];
function buildGrade() {
  const b = section('grade', 'Colour grading', { home: 'r:develop', short: 'Grading', glOnly: true, shut: true, keys: ['grade'], reset: () => resetKeys(['grade'], 'Colour grading') });
  const ws = el('div', 'wheels'); b.appendChild(ws);
  [['sh', 'Shadows'], ['mid', 'Midtones'], ['hi', 'Highlights']].forEach(([z, name]) => {
    const wr = el('div', 'wheel'), cv = el('canvas'), x = cv.getContext('2d');
    wr.append(cv, el('div', 'lb', name));
    wr.appendChild(slider({ id: 'grade-' + z, label: name + ' luminance', min: -100, max: 100, get: () => P.grade[z][2], set: v => { P.grade[z][2] = v; invalidate(1); } }));
    ws.appendChild(wr);
    const draw = () => {
      const r = cv.getBoundingClientRect(), d = DPR(), W = Math.round(r.width * d); if (!W) return; if (cv.width !== W) { cv.width = W; cv.height = W; }
      const c = W / 2, R = c - 2 * d; x.clearRect(0, 0, W, W);
      for (let a = 0; a < 360; a += 3) { x.strokeStyle = hueCss(a, 0.68, 0.14); x.lineWidth = 3.2 * d; x.beginPath(); x.arc(c, c, R - 1.6 * d, -(a + 1.8) * Math.PI / 180, -(a - 1.8) * Math.PI / 180); x.stroke(); }
      x.fillStyle = '#111'; x.beginPath(); x.arc(c, c, R - 4.5 * d, 0, 7); x.fill();
      x.strokeStyle = '#272727'; x.lineWidth = 1; x.beginPath(); x.moveTo(c - R + 6 * d, c); x.lineTo(c + R - 6 * d, c); x.moveTo(c, c - R + 6 * d); x.lineTo(c, c + R - 6 * d); x.stroke();
      x.beginPath(); x.arc(c, c, (R - 6 * d) / 2, 0, 7); x.stroke();
      const [h, s] = P.grade[z], rr = s / 100 * (R - 9 * d), px = c + Math.cos(h * Math.PI / 180) * rr, py = c - Math.sin(h * Math.PI / 180) * rr;
      if (s > 0) { x.strokeStyle = hueCss(h, 0.7, 0.16); x.lineWidth = 1.5 * d; x.beginPath(); x.moveTo(c, c); x.lineTo(px, py); x.stroke(); }
      x.fillStyle = s > 0 ? hueCss(h, 0.72, 0.05 + s / 100 * 0.14) : '#888'; x.strokeStyle = '#fff'; x.lineWidth = 1.5 * d; x.beginPath(); x.arc(px, py, 4.5 * d, 0, 7); x.fill(); x.stroke();
    };
    wheelDraws.push(draw); syncers.push(draw);
    let drag = false, moved = false, last = 0;
    const set = e => { const r = cv.getBoundingClientRect(), c = r.width / 2, dx = e.clientX - r.left - c, dy = -(e.clientY - r.top - c), R = c - 11; let h = Math.atan2(dy, dx) * 180 / Math.PI; if (h < 0) h += 360; P.grade[z][0] = Math.round(h); P.grade[z][1] = Math.round(clamp(Math.hypot(dx, dy) / R, 0, 1) * 100); moved = true; invalidate(1); draw(); };
    cv.addEventListener('pointerdown', e => { if (e.button) return; e.preventDefault(); const now = performance.now(); if (now - last < 320) { P.grade[z][0] = 0; P.grade[z][1] = 0; invalidate(1); draw(); commit(name + ' tint reset'); last = 0; return; } last = now; cv.setPointerCapture(e.pointerId); drag = true; moved = false; set(e); });
    cv.addEventListener('pointermove', e => { if (drag) set(e); });
    const up = () => { if (drag && moved) commit(name + ' tint'); drag = false; };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  });
  const g2 = el('div'); g2.style.marginTop = '8px';
  g2.appendChild(slider({ id: 'grade-blend', label: 'Blending', min: 0, max: 100, def: 50, get: () => P.grade.blend, set: v => { P.grade.blend = v; invalidate(1); } }));
  g2.appendChild(slider({ id: 'grade-balance', label: 'Balance', min: -100, max: 100, get: () => P.grade.balance, set: v => { P.grade.balance = v; invalidate(1); } }));
  b.appendChild(g2);
}

// ---- looks, presets, history, snapshots -----------------------------------------------------------------------
const lookCanvas = {};
function buildLeft() {
  let b = section('looks', 'Looks', { home: 'l:looks', plain: true });
  b.appendChild(pslider('lookAmt')); b.appendChild(pslider('lookMood'));
  const grid = el('div', 'looks'); grid.id = 'look-grid'; grid.style.marginTop = '8px'; b.appendChild(grid);
  { const vb = el('button', 'btn ln', 'Match a vibe…'); vb.type = 'button'; vb.id = 'pro-vibe'; vb.title = 'Make a look from any picture: a film still, a screenshot'; vb.onclick = () => openVibe(); vb.style.marginTop = '8px'; b.insertBefore(vb, grid); wireVibeDrop(grid); }
  for (const L of LOOKS) { if (L.legacy) continue;
    const t = el('button', 'look'); t.type = 'button'; t.dataset.look = L.id; const cv = el('canvas'); cv.width = 168; cv.height = 112; lookCanvas[L.id] = cv;
    const sp = el('span', null, L.name); sp.appendChild(el('em', null, L.tag)); t.append(cv, sp);
    t.onclick = () => { if (P.look === L.id) return; P.look = L.id; if (L.id !== 'none') P.lookAmt = L.mine ? 100 : LOOK_AMT0; syncAll(); invalidate(1); commit('Look: ' + L.name); };
    grid.appendChild(t);
  }
  syncers.push(() => grid.querySelectorAll('.look').forEach(t => t.classList.toggle('on', t.dataset.look === P.look)));
  b.appendChild(el('p', 'note', 'Each look is a recipe of adjustments plus a colour response: dye crosstalk, per-channel curves and a split tone. Names are invented.'));

  b = section('presets', 'Presets', { home: 'l:presets', plain: true });
  const pl = el('div', 'list'); pl.id = 'preset-list'; b.appendChild(pl);
  const f = el('div', 'field'), pin = el('input'); pin.type = 'text'; pin.id = 'preset-name'; pin.placeholder = 'Name this preset'; pin.maxLength = 40;
  const pb = el('button', 'btn ln', 'Save'); pb.type = 'button';
  const save = () => { const name = pin.value.trim() || 'Preset ' + (S.presets.length + 1); const d = recipeDiff(P); delete d.geo; delete d.masks; delete d.spots; delete d.frame; delete d.text; S.presets.push({ name, P: d, group: (pgrp.value || '').trim().slice(0, 24) }); store.set('presets', S.presets); pin.value = ''; renderPresets(); toast('Preset saved'); };
  pb.onclick = save; pin.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') save(); });
  const nmB = ibtn('sparkle', 'Let Claude name it', () => suggestPresetName(pin)); nmB.dataset.claude = '1'; nmB.hidden = !S.sample; nmB.id = 'preset-ai';
  f.append(pin, nmB, pb); b.appendChild(f);
  const fg2 = el('div', 'field'), pgrp = el('input'); pgrp.type = 'text'; pgrp.id = 'preset-group'; pgrp.placeholder = 'Group (optional)'; pgrp.maxLength = 24; pgrp.addEventListener('keydown', e => e.stopPropagation()); fg2.appendChild(pgrp); b.appendChild(fg2);
  const fg3 = el('div', 'field'), pimp = el('input'); pimp.type = 'text'; pimp.id = 'preset-import'; pimp.placeholder = 'Paste a preset link to import it'; pimp.maxLength = 4000;
  const ib = el('button', 'btn ln', 'Import'); ib.type = 'button'; ib.id = 'preset-import-go'; const imp = () => { if (importPresetCode(pimp.value)) pimp.value = ''; else toast('That is not a ' + APP_NAME + ' preset link'); };
  ib.onclick = imp; pimp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') imp(); }); fg3.append(pimp, ib); b.appendChild(fg3);
  const refB = el('button', 'btn ln'); refB.type = 'button'; refB.id = 'b-reference'; refB.append(icon('sparkle'), el('span', null, 'Look from a reference photo')); refB.title = 'Pick a photo whose look you love: its grade is measured and copied onto this one'; refB.onclick = () => openReference(); refB.style.marginTop = '4px'; b.appendChild(refB);
  b.appendChild(el('p', 'note', 'A preset stores the develop settings (not crop, masks or frames). Saved in this browser; the link button copies one as a link anyone can import.'));

  b = section('history', 'History', { home: 'l:history', plain: true });
  const hl = el('div', 'list'); hl.id = 'hist-list'; b.appendChild(hl);
  const rr = el('div', 'field'); const rb = el('button', 'btn ln', 'Reset all adjustments'); rb.type = 'button';
  rb.onclick = () => { const g = P.geo; setP(newP()); commit('Reset all'); }; rr.appendChild(rb); b.appendChild(rr);

  b = section('snaps', 'Snapshots', { home: 'l:snaps', plain: true });
  const sl = el('div', 'list'); sl.id = 'snap-list'; b.appendChild(sl);
  const f2 = el('div', 'field'), sin = el('input'); sin.type = 'text'; sin.id = 'snap-name'; sin.placeholder = 'Name this state'; sin.maxLength = 40;
  const sb = el('button', 'btn ln', 'Take'); sb.type = 'button';
  const take = () => { const I = S.cur; I.snaps.push({ name: sin.value.trim() || 'Snapshot ' + (I.snaps.length + 1), P: cloneP(P) }); sin.value = ''; renderSnaps(); persist(); toast('Snapshot taken'); };
  sb.onclick = take; sin.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') take(); });
  f2.append(sin, sb); b.appendChild(f2);
  b.appendChild(el('p', 'note', 'A snapshot keeps the whole edit, masks included. The split button on a snapshot shows it beside the current edit; drag the line to compare.'));
}
const BUILTIN_PRESETS = [
  { name: 'Clear day', P: { contrast: 16, highlights: -30, shadows: 22, whites: 10, blacks: -12, dehaze: 22, vibrance: 26, clarity: 12 } },
  { name: 'Soft window light', P: { exposure: 0.2, contrast: -10, highlights: -26, shadows: 24, clarity: -14, vibrance: 8, grade: { sh: [250, 10, 0], mid: [0, 0, 0], hi: [70, 12, 0], blend: 60, balance: 0 } } },
  { name: 'Night clean-up', P: { shadows: 30, highlights: -40, nr: 45, nrColor: 60, clarity: 8, sharpen: 30, sharpMask: 45, halation: 24 } },
  { name: 'Matte fade', P: { contrast: -8, saturation: -14, curve: { rgb: [[0, 0.08], [0.28, 0.27], [0.75, 0.78], [1, 0.95]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0.03], [1, 0.96]] }, grain: 22, vignette: -12 } },
  { name: 'Teal and amber', P: { contrast: 12, vibrance: 14, hsl: [[0, 0, 0], [-6, 12, 0], [-14, -10, 0], [30, -30, -8], [8, 10, -6], [-12, 6, -8], [0, -30, 0], [0, -20, 0]], grade: { sh: [215, 22, 0], mid: [0, 0, 0], hi: [72, 18, 0], blend: 55, balance: 6 } } }
];
function applyDevelop(d, label) { // replace the develop settings, keep framing and masks, as one undoable step
  cancelTweens(); const base = newP(); base.geo = JSON.parse(JSON.stringify(P.geo)); base.masks = cloneP(P).masks; base.spots = cloneP(P).spots;
  const t = sanitizeRecipe(Object.assign({}, d, { geo: undefined, masks: undefined }), base); t.geo = base.geo; t.masks = base.masks;
  const tgt = {}; for (const k of DEVELOP_KEYS) tgt[k] = t[k];
  return tweenTo(tgt, 420).then(() => { syncAll(); commit(label); });
}
function presetCode(p) { return 'p-' + b62enc(new TextEncoder().encode(JSON.stringify({ n: p.name, g: p.group || '', P: p.P }))); }
function importPresetCode(code) {
  const m = /#?p-([0-9A-Za-z]+)/.exec(String(code || '').trim()); if (!m) return false;
  let d; try { d = JSON.parse(new TextDecoder().decode(b62dec(m[1]))); } catch (e) { return false; }
  if (!d || typeof d !== 'object' || typeof d.n !== 'string') return false;
  const clean = recipeDiff(sanitizeRecipe(d.P)); delete clean.geo; delete clean.masks; delete clean.spots; delete clean.frame; delete clean.text;
  const name = d.n.replace(/[<>]/g, '').trim().slice(0, 40) || 'Imported preset';
  S.presets.push({ name, P: clean, group: typeof d.g === 'string' ? d.g.slice(0, 24) : 'Imported' }); store.set('presets', S.presets); renderPresets(); toast('Preset imported: ' + name);
  return true;
}
function sharePreset(p) {
  const code = presetCode(p), url = location.href.split('#')[0] + '#' + code;
  const b = el('div'), inp = el('input', 'tin'); inp.value = url; inp.readOnly = true; inp.id = 'preset-link'; inp.style.width = '100%'; inp.onfocus = () => inp.select();
  b.append(el('p', 'note', 'Anyone who opens this link, or pastes it into Presets, gets "' + p.name + '". It carries settings only, no photo.'), inp);
  const ft = el('div', 'ft'), cp = el('button', 'btn pri', 'Copy link'); cp.type = 'button'; cp.onclick = async () => { try { await navigator.clipboard.writeText(url); cp.textContent = 'Copied'; } catch (e) { inp.focus(); inp.select(); cp.textContent = 'Select and copy'; } }; ft.appendChild(cp);
  openDialog('Share preset', b, ft); __last.presetLink = url;
}
function renderPresets() {
  const pl = $('#preset-list'); if (!pl) return; pl.textContent = '';
  const row = (p, user, i) => { const li = el('div', 'li'); li.append(el('span', 'nm', p.name)); if (user) { li.appendChild(ibtn('link', 'Share as a link', () => sharePreset(p))); li.appendChild(ibtn('trash', 'Delete preset', () => { S.presets.splice(i, 1); store.set('presets', S.presets); renderPresets(); })); } else li.appendChild(el('span', 'tm', 'built in')); if (p.note) li.title = p.note; li.onclick = () => applyDevelop(p.P, 'Preset: ' + p.name); pl.appendChild(li); };
  const groups = new Map(); S.presets.forEach((p, i) => { const g = p.group || 'Yours'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push([p, i]); });
  for (const [g, items] of groups) { pl.appendChild(el('div', 'pgh', g)); items.forEach(([p, i]) => row(p, true, i)); }
  pl.appendChild(el('div', 'pgh', 'Built in')); BUILTIN_PRESETS.forEach(p => row(p, false));
}
function renderHistory() {
  const hl = $('#hist-list'); if (!hl || !S.cur) return; hl.textContent = ''; const I = S.cur;
  for (let i = I.hist.length - 1; i >= 0; i--) { const h = I.hist[i], li = el('div', 'li' + (i === I.hi ? ' on' : i > I.hi ? ' fut' : '')); li.append(el('span', 'nm', h.label), el('span', 'tm num', String(i))); li.onclick = () => goHist(i); hl.appendChild(li); }
  $('#b-undo').disabled = I.hi <= 0; $('#b-redo').disabled = I.hi >= I.hist.length - 1;
}
function renderSnaps() {
  const sl = $('#snap-list'); if (!sl || !S.cur) return; sl.textContent = ''; const I = S.cur;
  const bs = GL && I.lib && I.lib.base;
  if (bs) { const on = !!(S.cmpSnap && S.cmpSnap.base && S.splitOn), li = el('div', 'li snap-base' + (on ? ' cmp' : '')); li.append(el('span', 'nm', 'Base photo, bicubic ' + bs.scale + '×'));
    const cb = ibtn('split', on ? 'Stop comparing' : 'Compare with the base photo, enlarged by bicubic, in a split view', () => compareBase()); cb.classList.add('snap-cmp'); cb.classList.toggle('on', on); cb.setAttribute('aria-pressed', on ? 'true' : 'false'); li.appendChild(cb);
    li.onclick = e => { if (e.target === li || e.target.classList.contains('nm')) compareBase(); }; sl.appendChild(li); }
  if (!I.snaps.length && !bs) sl.appendChild(el('p', 'note', 'No snapshots of this photo yet.'));
  I.snaps.forEach((s, i) => { const on = !!(S.cmpSnap && S.cmpSnap.snap === s && S.splitOn), li = el('div', 'li' + (on ? ' cmp' : '')); li.append(el('span', 'nm', s.name));
    if (GL) { const cb = ibtn('split', on ? 'Stop comparing' : 'Compare with the current edit in a split view', () => compareSnap(s)); cb.classList.add('snap-cmp'); cb.classList.toggle('on', on); cb.setAttribute('aria-pressed', on ? 'true' : 'false'); li.appendChild(cb); }
    li.appendChild(ibtn('trash', 'Delete snapshot', () => { I.snaps.splice(i, 1); if (S.cmpSnap && S.cmpSnap.snap === s) compareSnap(null); renderSnaps(); persist(); })); li.onclick = () => { cancelTweens(); setP(cloneP(s.P)); commit('Snapshot: ' + s.name); }; sl.appendChild(li); });
}

// ---- filmstrip ------------------------------------------------------------------------------------------
// the filmstrip: the photos that are open, then the rest of your library (newest first), opened on demand
function stripList() { const out = S.imgs.filter(i => i === S.cur || !S.closed.has(i)); const rest = S.lib.filter(i => S.imgs.indexOf(i) < 0 && !S.closed.has(i)).sort((a, b) => (b.lib.added || 0) - (a.lib.added || 0)).slice(0, 40); return out.concat(rest); }
function stripLibThumb(img) { const b = img.lib && (img.lib.thumb || img.lib.thumb0); if (!b) return; createImageBitmap(b).then(bm => { const c = img.thumb; if (!c) return; c.width = Math.round(60 * bm.width / bm.height); c.getContext('2d').drawImage(bm, 0, 0, c.width, 60); bm.close && bm.close(); }, () => {}); }
async function openImg(img) {
  if (!img || S.cur === img) return;
  if (img.dbid && (GL ? !img.src : !img.bitmap)) { busy(true, 'Opening ' + img.name, 0.4); const ok = await libLoad(img); busy(false); if (!ok) return; img.thumb = null; }
  if (S.imgs.indexOf(img) < 0) S.imgs.push(img);
  if (img.dbid) libTrimOpen(img); selectImage(img); renderStrip();
}
function renderStrip() {
  const st = $('#strip'); st.textContent = '';
  for (const img of stripList()) {
    const t = el('div', 'th-i' + (img === S.cur ? ' on' : '')); t.tabIndex = 0; t.setAttribute('role', 'button'); t.setAttribute('aria-label', img.name);
    if (!img.thumb) { img.thumb = el('canvas'); img.thumb.width = Math.round(60 * img.w / img.h); img.thumb.height = 60; if (S.imgs.indexOf(img) >= 0) queueThumb(img); else stripLibThumb(img); }
    t.append(img.thumb, el('span', 'nm', img.name));
    t.appendChild(moreBtn(img, 'more'));
    if (img.kind === 'user') { const x = el('button', 'x'); x.type = 'button'; x.appendChild(icon('x')); x.setAttribute('aria-label', 'Close ' + img.name); x.onclick = e => { e.stopPropagation(); closeImage(img); }; t.appendChild(x); }
    t.onclick = () => { if (S.cur !== img) openImg(img); };
    t.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); t.onclick(); } };
    st.appendChild(t);
  }
  const add = el('button', 'th-add'); add.type = 'button'; add.append(icon('plus'), el('span', null, 'Open')); add.onclick = () => $('#file').click(); st.appendChild(add);
  const info = el('div', 'info'); const I = S.cur;
  if (I) { const [ow, oh] = outSize(I, P.geo); info.append(el('b', null, I.name), el('span', 'num', (I.origW && I.origW > I.w ? Math.round(ow * I.origW / I.w) + ' × ' + Math.round(oh * I.origW / I.w) : ow + ' × ' + oh) + ' px  ·  ' + (I.kind === 'demo' ? 'rendered scene' : I.exif && I.exif.raw ? I.exif.raw + ' RAW, ' + (I.src && I.src.hdr ? 'developed in float' : 'developed to 8-bit') : I.src && I.src.hdr ? '16-bit source' : '8-bit source') + ', ' + (E.mode === 'gl16' ? 'float pipeline' : E.mode === 'gl8' ? '8-bit pipeline' : 'canvas mode'))); }
  if (I) { const xl = exifLine(I.exif); if (xl) info.appendChild(el('span', 'num', xl)); info.onclick = openInfo; info.style.cursor = 'pointer'; info.title = 'Photo info'; }
  st.appendChild(info);
}

// ---- tabs and layout -------------------------------------------------------------------------------------------
const LTABS = [['looks', 'Looks'], ['presets', 'Presets'], ['history', 'History'], ['snaps', 'Snapshots']];
const RTABS = [['develop', 'Develop'], ['masks', 'Masks'], ['layers', 'Layers'], ['geo', 'Crop'], ['frame', 'Frame']];
const MTABS = ['strip', 'looks', 'light', 'hdr', 'color', 'curve', 'hsl', 'grade', 'detail', 'lens', 'fx', 'masks', 'layers', 'geo', 'frame', 'presets', 'history', 'snaps'];
let ltab = store.get('ltab', 'looks'), rtab = 'develop', mtab = 'looks';
function buildTabs() {
  const mk = (host, tabs, get, set) => { tabs.forEach(([id, name]) => { const b = el('button', 'tab', name); b.type = 'button'; b.dataset.tab = id; b.onclick = () => set(id); host.appendChild(b); }); };
  mk($('#ltabs'), LTABS, () => ltab, id => { ltab = id; store.set('ltab', id); layout(); });
  mk($('#rtabs'), RTABS, () => rtab, id => setRightTab(id));
  const mt = $('#mtabs'); MTABS.forEach(id => { const b = el('button', 'tab', id === 'strip' ? 'Photos' : id === 'geo' ? 'Crop' : SEC[id].title); b.type = 'button'; b.dataset.tab = id; b.onclick = () => { if (appEl.dataset.drawer === 'min') setDrawer('mid'); setMobileTab(id); }; mt.appendChild(b); });
  buildDrawerHandle(mt);
}
// phone Pro: the controls are a bottom sheet. Its handle drags it down to just the tab row (the whole screen for the photo)
// or up for more rows; a tap toggles between the tab row and the normal height
const DRAWER = { min: 0, mid: 0.3, max: 0.58 };
function setDrawer(st, quiet) {
  if (!(st in DRAWER)) st = 'mid'; appEl.dataset.drawer = st; store.set('drawer', st); const d = $('#drawer'); if (d) d.style.flexBasis = '';
  const h = $('#dhandle'); if (h) { h.setAttribute('aria-expanded', st === 'min' ? 'false' : 'true'); h.setAttribute('aria-label', st === 'min' ? 'Show the controls' : 'Hide the controls'); }
  __last.drawer = st; if (!quiet) invalidate(2);
}
function buildDrawerHandle(mt) {
  const h = el('button'); h.type = 'button'; h.id = 'dhandle'; mt.parentNode.insertBefore(h, mt); setDrawer(store.get('drawer', 'mid'), true);
  let y0 = null, h0 = 0, moved = false; const main = $('#main'), dr = $('#drawer');
  h.addEventListener('pointerdown', e => { y0 = e.clientY; moved = false; h0 = appEl.dataset.drawer === 'min' ? 0 : dr.getBoundingClientRect().height; h.setPointerCapture(e.pointerId); });
  h.addEventListener('pointermove', e => { if (y0 == null) return; const dy = e.clientY - y0; if (Math.abs(dy) > 6) moved = true; if (!moved) return;
    const mh = main.getBoundingClientRect().height, nh = clamp(h0 - dy, 0, mh * 0.7); appEl.dataset.drawer = 'drag'; dr.style.flexBasis = nh + 'px'; invalidate(2); });
  const end = e => { if (y0 == null) return; const dy = e.clientY - y0; y0 = null;
    if (!moved) { setDrawer(appEl.dataset.drawer === 'min' ? 'mid' : 'min'); return; }
    const mh = main.getBoundingClientRect().height, f = clamp(h0 - dy, 0, mh) / mh; setDrawer(f < 0.15 ? 'min' : f < 0.44 ? 'mid' : 'max'); };
  h.addEventListener('pointerup', end); h.addEventListener('pointercancel', end);
}
function tabTool(id) {
  if (id === 'geo' && S.tool !== 'crop') setTool('crop'); else if (id === 'frame' && S.tool !== 'frame') setTool('frame', true);
  else if (id === 'layers' && S.tool !== 'layer' && GL) setTool('layer', true);
  else if ((id !== 'geo' && S.tool === 'crop') || (id !== 'frame' && S.tool === 'frame') || (id !== 'layers' && S.tool === 'layer')) setTool('view');
}
function setRightTab(id) { rtab = id; layout(); tabTool(id); }
function setMobileTab(id) {
  mtab = id; layout(); tabTool(id);
  const b = $('#mtabs').querySelector('[data-tab="' + id + '"]'); if (b && b.scrollIntoView) b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
}
const stripSec = el('section', 'sec'); stripSec.id = 'sec-strip';
function layout() {
  const ph = isPhone(), dr = $('#drawer'), ls = $('#lscroll'), rs = $('#rscroll');
  if (ph) {
    for (const id in SEC) { if (SEC[id].el.parentNode !== dr) dr.appendChild(SEC[id].el); SEC[id].el.classList.toggle('cur', id === mtab); }
    if (stripSec.parentNode !== dr) { dr.appendChild(stripSec); stripSec.appendChild($('#strip')); }
    stripSec.classList.toggle('cur', mtab === 'strip');
    if ($('#scope').parentNode !== viewEl) viewEl.appendChild($('#scope'));
    $('#mtabs').querySelectorAll('.tab').forEach(b => b.classList.toggle('on', b.dataset.tab === mtab));
  } else {
    for (const id in SEC) { const [side, tab] = SEC[id].home.split(':'), host = side === 'l' ? ls : rs; if (SEC[id].el.parentNode !== host) host.appendChild(SEC[id].el); SEC[id].el.classList.remove('cur'); SEC[id].el.hidden = tab !== (side === 'l' ? ltab : rtab); }
    if ($('#strip').parentNode !== $('#stage')) $('#stage').appendChild($('#strip'));
    if ($('#scope').parentNode !== $('#right')) $('#right').insertBefore($('#scope'), $('#rtabs'));
    $('#ltabs').querySelectorAll('.tab').forEach(b => b.classList.toggle('on', b.dataset.tab === ltab));
    $('#rtabs').querySelectorAll('.tab').forEach(b => b.classList.toggle('on', b.dataset.tab === rtab));
  }
  if (ph) for (const id in SEC) SEC[id].el.hidden = false;
  S.maskPanel = ph ? mtab === 'masks' : rtab === 'masks';
  if (!GL) for (const id in SEC) if (SEC[id].glOnly) { SEC[id].el.hidden = true; const t = $('#mtabs').querySelector('[data-tab="' + id + '"]'); if (t) t.hidden = true; }
  drawCurve(); wheelDraws.forEach(f => f()); invalidate(2);
}
const INK = () => appEl.dataset.theme === 'light' ? '20,20,20' : '255,255,255';
// ============================================================================
// Simple mode: the photo, a strip of looks you scrub through, a dial, five tools.
// Both modes drive the same recipe P; switching never loses work.
// ============================================================================

// ---- sound: soft mechanical ticks, only after a gesture, never required -----------------
const SFX = { on: store.get('sound', true), ctx: null, last: 0, noise: null };
function sfxInit() {
  if (SFX.ctx || !SFX.on) { if (SFX.ctx && SFX.ctx.state === 'suspended') SFX.ctx.resume().catch(() => {}); return; }
  try {
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    const c = new AC(), out = c.createGain(); out.gain.value = 0.8;
    const comp = c.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4; out.connect(comp); comp.connect(c.destination);
    const nb = c.createBuffer(1, Math.round(c.sampleRate * 0.08), c.sampleRate), d = nb.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    SFX.ctx = c; SFX.out = out; SFX.noise = nb;
  } catch (e) { SFX.ctx = null; }
}
document.addEventListener('pointerdown', sfxInit, true);
document.addEventListener('keydown', sfxInit, true);
function sfx(kind, k) { // kind: tick | detent | snap | shutter
  if (!SFX.on || !SFX.ctx || SFX.ctx.state !== 'running') return;
  const c = SFX.ctx, now = c.currentTime; if (kind === 'tick' && now - SFX.last < 0.028) return; SFX.last = now; k = k == null ? 1 : k;
  try {
    const src = c.createBufferSource(); src.buffer = SFX.noise;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = kind === 'snap' ? 1.4 : 2.6;
    bp.frequency.value = kind === 'tick' ? 3200 + 900 * k : kind === 'detent' ? 2100 : kind === 'shutter' ? 1500 : 1100;
    const g = c.createGain(), peak = (kind === 'tick' ? 0.16 : kind === 'detent' ? 0.3 : kind === 'shutter' ? 0.34 : 0.32) * k, dec = kind === 'tick' ? 0.018 : kind === 'detent' ? 0.035 : 0.06;
    g.gain.setValueAtTime(0.0001, now); g.gain.exponentialRampToValueAtTime(peak, now + 0.0015); g.gain.exponentialRampToValueAtTime(0.0001, now + dec);
    src.connect(bp); bp.connect(g); g.connect(SFX.out); src.start(now); src.stop(now + dec + 0.01);
    if (kind !== 'tick') { const o = c.createOscillator(), og = c.createGain(); o.frequency.value = kind === 'detent' ? 1250 : 640; og.gain.setValueAtTime(0.0001, now); og.gain.exponentialRampToValueAtTime(0.05 * k, now + 0.002); og.gain.exponentialRampToValueAtTime(0.0001, now + 0.03); o.connect(og); og.connect(SFX.out); o.start(now); o.stop(now + 0.04); }
  } catch (e) {}
}
function setSound(on) { SFX.on = on; store.set('sound', on); if (!on && SFX.ctx) { try { SFX.ctx.close(); } catch (e) {} SFX.ctx = null; } const b = $('#b-sound'); if (b) { b.textContent = ''; b.appendChild(icon(on ? 'sound' : 'mute')); b.setAttribute('data-tip', on ? 'Sound on' : 'Sound off'); } }

// ---- the dial: a curved ruler with momentum, detents and fine adjust ----------------------------
// o: {label, min, max, step, def, get, set, start, end, fmt, span, tick, major, detents, name, commitLabel}
function dial(o) {
  const w = el('div', 'dialw'), hd = el('div', 'dh'), lb = el('span', 'dl'), dv = el('span', 'dv num'), fn = el('span', 'df', 'Fine'), cv = el('canvas');
  hd.append(lb, dv); w.append(hd, fn, cv); const x = cv.getContext('2d');
  let cfg = null, anim = 0, drag = null, vel = 0, rv = 0, shown = null, lastDet = null, lastMaj = null;
  cv.tabIndex = 0; cv.setAttribute('role', 'slider');
  function bind(c) { cfg = Object.assign({ step: 1, def: 0, detents: [c.def || 0] }, c); if (!cfg.span) cfg.span = (cfg.max - cfg.min) * 0.6; if (!cfg.tick) cfg.tick = cfg.span / 50; if (!cfg.major) cfg.major = cfg.tick * 5; lb.textContent = cfg.label || ''; cv.setAttribute('aria-label', cfg.label || 'Dial'); shown = null; draw(); }
  const q = v => clamp(+(Math.round(v / cfg.step) * cfg.step).toFixed(4), cfg.min, cfg.max);
  const fmt = v => cfg.fmt ? cfg.fmt(v) : ((cfg.min < 0 && v > 0 ? '+' : '') + (cfg.step < 1 ? v.toFixed(cfg.step < 0.1 ? 2 : 1) : String(Math.round(v))));
  const ppu = () => cv.clientWidth / cfg.span;
  function draw() {
    if (!cfg) return; const W0 = cv.clientWidth, d = DPR(); if (!W0) return;
    const W = Math.round(W0 * d), H = Math.round(46 * d); if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const v = cfg.get(); dv.textContent = fmt(v); cv.setAttribute('aria-valuenow', v);
    x.clearRect(0, 0, W, H); const cx = W / 2, pu = W / cfg.span, half = cfg.span / 2, t0 = Math.floor((v - half) / cfg.tick) * cfg.tick;
    const lo = Math.min(cfg.def, v), hi = Math.max(cfg.def, v);
    for (let u = t0; u <= v + half + cfg.tick; u += cfg.tick) {
      const uu = +u.toFixed(5); if (uu < cfg.min - 1e-6 || uu > cfg.max + 1e-6) continue;
      const px = cx + (uu - v) * pu, nx = (px - cx) / (W / 2); if (Math.abs(nx) > 1.02) continue;
      const maj = Math.abs(uu / cfg.major - Math.round(uu / cfg.major)) < 1e-4, det = cfg.detents.some(dd => Math.abs(dd - uu) < cfg.tick * 0.5);
      const y0 = (7 + nx * nx * 11) * d, len = (maj ? 13 : 7) * d, ang = nx * 0.32, a = Math.pow(Math.max(0, 1 - nx * nx), 1.4);
      const inFill = uu >= lo - 1e-6 && uu <= hi + 1e-6 && Math.abs(hi - lo) > 1e-6;
      x.strokeStyle = inFill ? 'rgba(' + INK() + ',' + (0.95 * a).toFixed(3) + ')' : 'rgba(150,150,150,' + ((maj ? 0.75 : 0.42) * a).toFixed(3) + ')';
      x.lineWidth = (maj ? 1.5 : 1) * d; x.beginPath(); x.moveTo(px, y0); x.lineTo(px + Math.sin(ang) * len, y0 + Math.cos(ang) * len); x.stroke();
      if (det) { x.fillStyle = 'rgba(' + INK() + ',' + (0.9 * a).toFixed(3) + ')'; x.beginPath(); x.arc(px + Math.sin(ang) * (len + 6 * d), y0 + Math.cos(ang) * (len + 6 * d), 1.6 * d, 0, 7); x.fill(); }
    }
    x.fillStyle = 'rgb(' + INK() + ')'; x.beginPath(); x.roundRect ? x.roundRect(cx - 1.25 * d, 1 * d, 2.5 * d, 27 * d, 1.25 * d) : x.rect(cx - 1.25 * d, 1 * d, 2.5 * d, 27 * d); x.fill();
  }
  function setV(v, quiet) { // apply a raw value: magnet detents, quantise, ticks
    rv = clamp(v, cfg.min, cfg.max); let out = rv; const mag = 7 / ppu();
    let det = null; for (const dd of cfg.detents) if (Math.abs(rv - dd) < mag) { out = dd; det = dd; }
    out = q(out);
    if (det !== null && lastDet !== det && !quiet) sfx('detent'); lastDet = det;
    const mj = Math.floor(out / cfg.major + 1e-6); if (lastMaj !== null && mj !== lastMaj && det === null && !quiet) sfx('tick', 0.7); lastMaj = mj;
    if (out !== cfg.get()) { cfg.set(out); syncAll(); }
    draw();
  }
  const stopAnim = () => { if (anim) cancelAnimationFrame(anim); anim = 0; };
  const finish = (label) => { S.dragging = false; if (S.draft) { S.draft = false; invalidate(0); } cfg.end && cfg.end(); if (label !== false) commit(label || ((cfg.name || cfg.label) + ' ' + fmt(cfg.get()))); schedule(); };
  cv.addEventListener('pointerdown', e => {
    if (!cfg || e.button > 0) return; e.preventDefault(); stopAnim(); cv.setPointerCapture(e.pointerId); cv.focus({ preventScroll: true });
    const now = performance.now();
    if (drag === null && dial.lastTap && dial.lastTap.cv === cv && now - dial.lastTap.t < 300) { dial.lastTap = null; springTo(cfg.def, true); return; }
    dial.lastTap = { cv, t: now };
    drag = { x: e.clientX, t: e.timeStamp || now, v0: cfg.get(), moved: false, cy: cv.getBoundingClientRect().top + 23 }; rv = cfg.get(); vel = 0; lastMaj = Math.floor(rv / cfg.major + 1e-6); lastDet = cfg.detents.find(dd => dd === rv) ?? null;
    S.dragging = true; cfg.start && cfg.start(); endIntro();
  });
  cv.addEventListener('pointermove', e => {
    if (!drag) return; const now = e.timeStamp || performance.now(), dx = e.clientX - drag.x, dy = Math.abs(e.clientY - drag.cy); // event time, not handler time: a slow frame should not read as a slow finger
    const gain = clamp(1 - (dy - 40) / 130, 0.12, 1); w.classList.toggle('fine', gain < 0.95); if (gain < 0.95) fn.textContent = 'Fine ×' + gain.toFixed(2);
    const dv2 = -dx / ppu() * gain; if (Math.abs(dx) > 1) drag.moved = true;
    drag.gap = drag.gap == null ? now - drag.t : drag.gap * 0.6 + (now - drag.t) * 0.4; const dt = clamp(now - drag.t, 1, 48); vel = vel * 0.6 + (dv2 / dt) * 0.4; drag.x = e.clientX; drag.t = now; // dt capped: a janky frame should not kill a flick
    setV(rv + dv2);
  });
  const up = e => {
    if (!drag) return; const moved = drag.moved, v0 = drag.v0; if ((e.timeStamp || performance.now()) - drag.t > Math.max(160 + 2 * (S.frameMs || 0), 3 * (drag.gap || 0))) vel = 0; drag = null; w.classList.remove('fine'); // finger held still, then lifted: no coast (measured against how often this device delivered moves)
    if (!moved) { finish(false); return; }
    if (Math.abs(vel) * 16 > cfg.tick * 0.6 && !reduceMotion) { // momentum
      let last = performance.now();
      const step = ts => { const dt = Math.min(40, ts - last); last = ts; rv += vel * dt; vel *= Math.exp(-dt / 260);
        if (rv <= cfg.min || rv >= cfg.max) vel = 0; setV(rv);
        if (Math.abs(vel) * 16 > cfg.tick * 0.08) anim = requestAnimationFrame(step); else { anim = 0; if (cfg.get() !== v0) finish(); else finish(false); } };
      anim = requestAnimationFrame(step);
    } else if (cfg.get() !== v0) finish(); else finish(false);
  };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  function springTo(target, reset) { // a short ease-out with a little overshoot
    stopAnim(); const a = cfg.get(), t0 = performance.now(), ms = reduceMotion ? 1 : 260; cfg.start && cfg.start(); S.dragging = true;
    if (a === target) { finish(false); return; }
    const step = ts => { const t = clamp((ts - t0) / ms, 0, 1), k = 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2); const v = t >= 1 ? target : a + (target - a) * k;
      cfg.set(clamp(q(v), cfg.min, cfg.max)); syncAll(); draw(); if (t < 1) anim = requestAnimationFrame(step); else { anim = 0; sfx('detent'); finish(reset ? (cfg.name || cfg.label) + ' reset' : undefined); } };
    anim = requestAnimationFrame(step);
  }
  cv.addEventListener('keydown', e => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0; if (!d || !cfg) return;
    e.preventDefault(); e.stopPropagation(); cfg.start && cfg.start(); setV(cfg.get() + d * Math.max(cfg.step, cfg.tick) * (e.shiftKey ? 5 : 1), true); cfg.end && cfg.end(); commit((cfg.name || cfg.label) + ' ' + fmt(cfg.get()), 'k:' + cfg.label);
  });
  w.bind = bind; w.draw = draw; w.springTo = springTo; w.cfg = () => cfg;
  syncers.push(() => { if (cfg && w.offsetParent && !anim && !drag) { const v = cfg.get(); if (v !== shown) { shown = v; draw(); } } });
  if (o) bind(o);
  return w;
}
// dial settings for a top-level recipe key
function dialCfg(k, extra) {
  const r = rangeOf(k), span = k === 'exposure' ? 4 : r[0] < 0 ? 110 : (r[1] - r[0]) * 0.8;
  const tick = k === 'exposure' ? 0.1 : r[1] - r[0] > 150 ? 2 : 2, major = k === 'exposure' ? 1 : 10;
  return Object.assign({ label: SNAME[k] || NAMES[k], name: NAMES[k], min: r[0], max: r[1], step: r[2], def: DEF[k], span, tick, major, detents: [DEF[k]], get: () => P[k], set: v => { P[k] = v; invalidate(stageFor(k)); } }, extra || {});
}
const SNAME = { exposure: 'Brightness', temp: 'Warmth', lookAmt: 'Intensity', vignette: 'Vignette', ca: 'Fringe', diffuse: 'Soft focus', tilt: 'Tilt-shift', motion: 'Motion', leak: 'Light leak' };

// ---- looks in families ------------------------------------------------------------------------
const FAMS = ['Classic', 'Warm', 'Cool', 'Faded', 'Cinematic', 'Night', 'Mono'];
function stripLooks() { const out = [LOOKS[0]]; if (S.cur && S.cur.claudeLooks) out.push(...S.cur.claudeLooks); for (const L of LOOKS) if (L.fam === MY_FAM) out.push(L); for (const f of FAMS) for (const L of LOOKS) if (L.fam === f && !L.legacy && !L.mine) out.push(L); return out; }
let SL = null;   // the strip's state
function lookThumbDone(id) { if (!SL) return; const c = SL.cells.find(c => c.L.id === id); if (!c) return; const src = lookCanvas[id], x = c.cv.getContext('2d'); if (!src || !src.width) return;
  const s = Math.min(src.width, src.height), sx = (src.width - s) / 2, sy = (src.height - s) / 2; x.drawImage(src, sx, sy, s, s, 0, 0, c.cv.width, c.cv.height); }
const LOOK_AMT0 = 70;   // a new look lands at 70%: visible, not overpowering
function buildLookPane(host) {
  const pane = el('div', 'spane'); pane.dataset.pane = 'looks';
  const strip = el('div', 'lstrip'), track = el('div', 'ltrack'), mark = el('div', 'lmark');
  track.appendChild(mark); strip.append(track); strip.setAttribute('aria-label', 'Looks: swipe or tap');
  SL = { pos: 0, cells: [], looks: [], strip, track, mark, anim: 0, CW: 72, labs: [] };
  buildCells();
  const ib = intensityBar(); SL.amt = ib;
  pane.append(strip, ib); host.appendChild(pane);
  // scrubbing: the strip follows the finger; the look under the ring blends live on the photo
  let drag = null;
  strip.addEventListener('pointerdown', e => {
    if (e.button > 0 || e.target.closest('.sref,.lfam')) return; e.preventDefault(); strip.setPointerCapture(e.pointerId); stopGlide(); endIntro(); hideInvite(true); nudgeDone();
    drag = { x: e.clientX, x0: e.clientX, p0: SL.pos, t: e.timeStamp || performance.now(), v: 0, moved: false };
    startScrub(); strip.classList.add('drag');
  });
  strip.addEventListener('pointermove', e => {
    if (!drag) return; const now = e.timeStamp || performance.now(), dx = e.clientX - drag.x, dt = clamp(now - drag.t, 1, 48);
    drag.v = drag.v * 0.55 + (-dx / SL.CW / dt) * 0.45; drag.x = e.clientX; drag.t = now; if (Math.abs(e.clientX - drag.x0) > 4) drag.moved = true;
    if (drag.moved) setPos(SL.pos - dx / SL.CW);
  });
  const up = e => {
    if (!drag) return; const d = drag; drag = null; strip.classList.remove('drag');
    if (!d.moved) { const i = cellAt(e.clientX); if (i >= 0) glideTo(i, true); else { S.scrub = null; invalidate(1); } return; }
    if ((e.timeStamp || performance.now()) - d.t > 140) d.v = 0;
    const target = clamp(Math.round(SL.pos + (reduceMotion ? 0 : d.v * 200)), 0, SL.looks.length - 1); glideTo(target, true, d.v * 1000);
  };
  strip.addEventListener('pointerup', up); strip.addEventListener('pointercancel', up);
  strip.addEventListener('wheel', e => { e.preventDefault(); stopGlide(); startScrub(); setPos(SL.pos + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / SL.CW * 0.6); clearTimeout(SL.wt); SL.wt = setTimeout(() => glideTo(Math.round(SL.pos), true), 160); }, { passive: false });
  strip.tabIndex = 0; strip.addEventListener('keydown', e => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!d) return; e.preventDefault(); e.stopPropagation(); startScrub(); glideTo(clamp(Math.round(SL.pos) + d, 0, SL.looks.length - 1), true); });
  syncers.push(syncStrip); wireVibeDrop(strip);
  requestAnimationFrame(() => { SL.pos = Math.max(0, SL.looks.findIndex(L => L.id === P.look)); layoutStrip(); });
  return pane;
}
// (re)build the cells: Claude's looks for this photo first when there are any, then the families, then "From a photo"
function buildCells() {
  const looks = stripLooks(), CW = SL.CW, tr = SL.track;
  SL.cells.forEach(c => c.el.remove()); SL.labs.forEach(l => l.remove()); if (SL.ref) SL.ref.remove();
  SL.cells = []; SL.labs = []; SL.looks = looks;
  looks.forEach((L, i) => { const c = el('div', 'lcell'), cv = el('canvas'); cv.width = 112; cv.height = 112; c.style.left = (i * CW) + 'px';
    if (L.mine) c.classList.add('mine');
    c.append(cv, el('span', null, L.id === 'none' ? 'Original' : L.name)); tr.appendChild(c); SL.cells.push({ el: c, cv, L });
    const fam = L.fam || '';
    if (i > 0 && fam !== (looks[i - 1].fam || '')) { const lb = el('button', 'lfam', fam); lb.type = 'button'; lb.style.left = (i * CW) + 'px'; lb.title = fam; const pv = SL.labs[SL.labs.length - 1]; if (pv) pv.style.maxWidth = (i * CW - parseFloat(pv.style.left) - 6) + 'px'; lb.onclick = () => glideTo(i, true); tr.appendChild(lb); SL.labs.push(lb); c.classList.add('sep'); }
    if (lookCanvas[L.id] && lookCanvas[L.id].width) requestAnimationFrame(() => lookThumbDone(L.id)); });
  const rf = el('button', 'sref'); rf.type = 'button'; rf.id = 's-ref'; rf.style.left = (looks.length * CW + 6) + 'px'; rf.append(icon('plus'), el('span', null, 'Match a vibe')); rf.title = 'Make a look from any picture: a film still, a screenshot. You keep it.'; rf.onclick = () => openVibe();
  tr.appendChild(rf); SL.ref = rf; SL.totalW = looks.length * CW + 6 + 70;
  layoutStrip();
}
function cellAt(clientX) { const r = SL.strip.getBoundingClientRect(), x = clientX - r.left - SL.off; const i = Math.floor(x / SL.CW); return i >= 0 && i < SL.looks.length ? i : -1; }
function stripOff(pos) { const W = SL.strip.clientWidth || 360, g = 12, CW = SL.CW; return clamp(W / 2 - CW / 2 - pos * CW, Math.min(g, W - g - SL.totalW), g); }
function layoutStrip() {
  if (!SL) return; const CW = SL.CW, off = stripOff(SL.pos); SL.off = off;
  SL.track.style.transform = 'translate3d(' + off.toFixed(1) + 'px,0,0)';
  SL.mark.style.transform = 'translate3d(' + (SL.pos * CW + (CW - 62) / 2).toFixed(1) + 'px,' + (-3 * Math.max(0, 1 - Math.abs(SL.pos - Math.round(SL.pos)) * 2)).toFixed(2) + 'px,0)';
  const near = clamp(Math.round(SL.pos), 0, SL.looks.length - 1);
  SL.cells.forEach((c, i) => { const d = Math.abs(i - SL.pos), lift = 3 * Math.max(0, 1 - d); c.el.style.transform = lift > 0.01 ? 'translate3d(0,' + (-lift).toFixed(2) + 'px,0)' : ''; c.el.classList.toggle('cur', i === near); });
  if (SL.amt) SL.amt.sync();
}
function syncStrip() { if (!SL || S.scrub || SL.anim) return; if (SL.forImg !== S.cur) { const had = SL.looks.some(L => L.mine), has = !!(S.cur && S.cur.claudeLooks); SL.forImg = S.cur; if (had || has) buildCells(); } const i = Math.max(0, SL.looks.findIndex(L => L.id === P.look)); if (Math.abs(SL.pos - i) > 1e-3) { SL.pos = i; layoutStrip(); } if (SL.amt) SL.amt.sync(); }
function startScrub() {
  if (S.scrub) return; const amt = P.look === 'none' ? LOOK_AMT0 : P.lookAmt;
  S.scrub = { a: P.look, b: P.look, t: 0, amt, from: P.look, ka: null, kb: null }; SL.lastCell = Math.round(SL.pos);
}
function setPos(p) {
  const n = SL.looks.length; p = clamp(p, -0.35, n - 0.65); SL.pos = p; layoutStrip();
  const pc = clamp(p, 0, n - 1), f = Math.floor(pc), fr = pc - f, a = SL.looks[f].id, b = SL.looks[Math.min(n - 1, f + 1)].id;
  // detents: the blend rests on a whole look near each cell, and moves between them in the middle
  const t = fr < 0.18 ? 0 : fr > 0.82 ? 1 : (fr - 0.18) / 0.64, te = t * t * (3 - 2 * t);
  const sc = S.scrub; if (sc) { if (sc.a !== a || sc.b !== b) { sc.a = a; sc.b = b; invalidate(1); } sc.t = a === b ? 0 : te; }
  const cell = Math.round(pc); if (cell !== SL.lastCell) { SL.lastCell = cell; sfx('tick', 1); }
  const near = SL.looks[cell]; lookName(near.id === 'none' ? 'Original' : near.name, near.id === 'none' ? 'no look' : (near.fam || '') + (near.tag ? '  ·  ' + near.tag : ''));
  schedule();
}
function stopGlide() { if (SL && SL.anim) { cancelAnimationFrame(SL.anim); SL.anim = 0; } }
// a critically damped spring (zeta 0.85, settles in about 300 ms), carrying the finger's speed in
function glideTo(i, apply, v0) {
  stopGlide(); startScrub(); let x = SL.pos, v = v0 || 0, last = performance.now();
  const K = 246, C = 26.7;
  if (reduceMotion) { setPos(i); if (apply) landLook(SL.looks[i]); return; }
  const step = ts => { let dt = Math.min(0.034, Math.max(0, (ts - last) / 1000)); last = ts;
    while (dt > 0) { const h = Math.min(dt, 0.008); const a = -K * (x - i) - C * v; v += a * h; x += v * h; dt -= h; }
    setPos(x);
    if (Math.abs(x - i) > 0.003 || Math.abs(v) > 0.03) SL.anim = requestAnimationFrame(step); else { setPos(i); SL.anim = 0; sfx('snap', 0.8); if (apply) landLook(SL.looks[i]); else { S.scrub = null; invalidate(1); setTimeout(() => lookName(null), 700); } } };
  SL.anim = requestAnimationFrame(step);
}
function landLook(L) {
  const sc = S.scrub; S.scrub = null;
  if (L.id !== P.look) { const wasNone = P.look === 'none'; P.look = L.id; if (L.id !== 'none' && (wasNone || !sc)) P.lookAmt = sc ? sc.amt : LOOK_AMT0; if (L.mine) P.lookAmt = 100; syncAll(); invalidate(1); commit(L.id === 'none' ? 'Look: original' : 'Look: ' + L.name); shimmer(); }
  else invalidate(1);
  setTimeout(() => lookName(null), 700);
}
// intensity: a full-width bar, so it never shows an empty half; double tap returns to 70%
function intensityBar() {
  const w = el('div', 'ibar'), lb = el('span', null, 'Intensity'), tr = el('div', 'itr'), fill = el('i', 'ifill'), th = el('i', 'ithumb'), v = el('b', 'num');
  tr.append(fill, th); w.append(lb, tr, v); tr.setAttribute('role', 'slider'); tr.setAttribute('aria-label', 'Look intensity'); tr.tabIndex = 0;
  let drag = null, lastTap = 0;
  const val = () => P.look === 'none' ? 0 : P.lookAmt;
  w.sync = () => { const a = val(); fill.style.width = a + '%'; th.style.left = a + '%'; v.textContent = Math.round(a) + '%'; tr.setAttribute('aria-valuenow', Math.round(a)); w.classList.toggle('off', P.look === 'none' && !S.scrub); };
  const setFrom = x => { const r = tr.getBoundingClientRect(); const a = Math.round(clamp((x - r.left) / r.width, 0, 1) * 100); if (a !== P.lookAmt) { P.lookAmt = a; invalidate(1); w.sync(); const m = Math.round(a / 10); if (m !== drag.m) { drag.m = m; sfx('tick', 0.7); } } };
  tr.addEventListener('pointerdown', e => { if (P.look === 'none' || e.button > 0) return; e.preventDefault(); tr.setPointerCapture(e.pointerId); const now = performance.now();
    if (now - lastTap < 300) { lastTap = 0; P.lookAmt = LOOK_AMT0; invalidate(1); w.sync(); commit('Look strength ' + LOOK_AMT0 + '%'); sfx('detent'); return; } lastTap = now;
    drag = { a0: P.lookAmt, m: -1 }; S.dragging = true; setFrom(e.clientX); });
  tr.addEventListener('pointermove', e => { if (drag) setFrom(e.clientX); });
  const up = () => { if (!drag) return; const d = drag; drag = null; S.dragging = false; invalidate(0); if (P.lookAmt !== d.a0) commit('Look strength ' + Math.round(P.lookAmt) + '%'); };
  tr.addEventListener('pointerup', up); tr.addEventListener('pointercancel', up);
  tr.addEventListener('keydown', e => { const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0; if (!d || P.look === 'none') return; e.preventDefault(); e.stopPropagation(); P.lookAmt = clamp(P.lookAmt + d * (e.shiftKey ? 10 : 2), 0, 100); invalidate(1); w.sync(); commit('Look strength ' + Math.round(P.lookAmt) + '%', 'k:amt'); });
  syncers.push(w.sync); return w;
}
// the first time, the strip leans 24 px to show it moves
function nudgeStrip() {
  if (!SL || reduceMotion || store.get('nudged', false) || appEl.dataset.mode !== 'simple' || S.stool !== 'looks') return;
  store.set('nudged', true);
  try { SL.track.animate([{ translate: '0 0' }, { translate: '-24px 0', offset: 0.5, easing: 'cubic-bezier(.3,1.4,.5,1)' }, { translate: '0 0' }], { duration: 840, delay: 500, easing: 'cubic-bezier(.3,1.4,.5,1)' }); } catch (e) {}
}
function nudgeDone() { store.set('nudged', true); }
function lookName(name, sub) { const n = $('#lookname'); if (!name) { n.classList.remove('show'); return; } n.querySelector('b').textContent = name; n.querySelector('span').textContent = sub || ''; n.classList.add('show'); }

// ---- Simple tools -------------------------------------------------------------------------------
const STOOLS = [['looks', 'Looks', 'looks'], ['light', 'Light', 'sun'], ['color', 'Colour', 'drop2'], ['fx', 'Effects', 'fx'], ['crop', 'Crop', 'crop'], ['frame', 'Frame', 'frame']];
const SCTL = {
  light: [['exposure', 'sun'], ['contrast', 'contrast'], ['highlights', 'hi'], ['shadows', 'lo'], ['whites', 'whites'], ['blacks', 'blacks']],
  color: [['temp', 'temp'], ['tint', 'tint'], ['vibrance', 'vib'], ['saturation', 'sat']],
  fx: [['grain', 'grain'], ['dust', 'dust'], ['leak', 'leak'], ['tilt', 'blur'], ['halation', 'halo'], ['glow', 'glow'], ['diffuse', 'soft'], ['vignette', 'vig'], ['scratches', 'dust'], ['motion', 'blur'], ['ca', 'fringe']]
};
const STOOL_KEYS = { light: ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'], color: ['temp', 'tint', 'vibrance', 'saturation', 'hsl'], fx: ['grain', 'dust', 'scratches', 'leak', 'tilt', 'motion', 'halation', 'glow', 'diffuse', 'vignette', 'ca', 'bloom'], crop: ['geo'], frame: ['frame', 'text'], looks: ['look'] };
S.stool = 'looks'; S.sctl = { light: 'exposure', color: 'temp', fx: 'grain' }; S.targetMode = 'lum'; S.paint = { mode: 'light', size: 10, flow: 55 }; S.colorTouch = 'hs';
const PANES = {};
function buildSimple() {
  const host = $('#spanel'), bar = $('#stools');
  PANES.looks = buildLookPane(host);
  for (const t of ['light', 'color', 'fx']) PANES[t] = buildCtlPane(host, t);
  PANES.crop = buildCropPane(host); PANES.frame = buildFramePane(host);
  STOOLS.forEach(([id, name, ic]) => { const b = el('button', 'stool'); b.type = 'button'; b.dataset.st = id; b.append(icon(ic), el('span', null, name)); b.onclick = () => setSTool(id); bar.appendChild(b); });
  syncers.push(() => bar.querySelectorAll('.stool').forEach(b => { b.classList.toggle('on', b.dataset.st === S.stool); const ks = STOOL_KEYS[b.dataset.st]; b.classList.toggle('mod', ks.some(k => k === 'look' ? P.look !== 'none' : JSON.stringify(P[k]) !== JSON.stringify(DEF[k]))); }));
  setSTool('looks', true);
}
function paneGhost(old) {
  for (const g of old.parentNode.querySelectorAll('.spane.ghost')) g.remove();
  const g = old.cloneNode(true); g.classList.add('ghost'); g.classList.remove('off'); g.removeAttribute('data-pane'); g.querySelectorAll('[id]').forEach(n => n.removeAttribute('id')); g.setAttribute('aria-hidden', 'true');
  const src = old.querySelectorAll('canvas'), dst = g.querySelectorAll('canvas'); dst.forEach((c, i) => { try { c.getContext('2d').drawImage(src[i], 0, 0); } catch (e) { } });
  old.parentNode.appendChild(g); const kill = () => g.remove();
  try { g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, easing: 'linear', fill: 'forwards' }).onfinish = kill; } catch (e) { kill(); }
  setTimeout(kill, 160);
}
function setSTool(id, quiet) {
  const was = S.stool; S.stool = id;
  // the outgoing pane is hidden at once; a static copy of it fades out over 90 ms so nothing double-exposes
  const old = was !== id && PANES[was]; if (old && !reduceMotion && old.parentNode) paneGhost(old);
  for (const k in PANES) PANES[k].classList.toggle('off', k !== id);
  if (was !== id && !reduceMotion && PANES[id]) [...PANES[id].children].filter(c => !c.hidden).forEach((c, i) => { try { c.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 200, delay: 70 + i * 40, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'backwards' }); } catch (e) {} });   // old pane out in 90 ms, new rows rise in 200 ms, 40 ms apart
  if (appEl.dataset.mode === 'simple') applySToolMode();
  if (!quiet) { endIntro(); hideInvite(true); }
  syncAll(); requestAnimationFrame(() => { layoutStrip(); PANES[id].querySelectorAll('.dialw').forEach(d => d.draw()); });
  const hints = { light: coarse ? 'Press on the photo and drag: up and down for light, sideways for warmth' : 'Drag on the photo: up and down for light, sideways for warmth', color: 'Drag on a colour in the photo: sideways shifts its hue, up and down its saturation', crop: 'Drag the corners. Turn the dial to straighten.', frame: null, fx: null, looks: null };
  // the on-photo hint teaches the gesture the first two times; after that the line in the panel is enough
  const seen = store.get('hintN.' + id, 0);
  if (!quiet && hints[id] && seen < 2) { hint(hints[id], 4200); store.set('hintN.' + id, seen + 1); } else if (!quiet) hint(null);
}
function applySToolMode() { // which on-photo tool each Simple tool arms
  const id = S.stool;
  const want = id === 'crop' ? 'crop' : id === 'light' ? (S.paintOn ? 'paint' : 'target') : id === 'color' ? 'target' : id === 'frame' ? 'frame' : 'view';
  if (id === 'light') S.targetMode = 'lum'; if (id === 'color') S.targetMode = 'color';
  if (S.tool !== want) setTool(want, true);
}
function ctlChip(k, ic, onclick, label) {
  const c = el('button', 'cchip'); c.type = 'button'; c.dataset.k = k; const v = el('b');
  c.append(icon(ic), el('span', null, label || SNAME[k] || NAMES[k]), v); c.onclick = onclick;
  c.sync = () => { if (!(k in DEF)) return; const d = P[k] !== DEF[k]; c.classList.toggle('mod', d); v.textContent = d ? fmtVal(k, P[k]) : ''; };
  syncers.push(c.sync); return c;
}
function buildCtlPane(host, tool) {
  const pane = el('div', 'spane'); pane.dataset.pane = tool;
  const chips = el('div', 'cchips'), extra = el('div'), note = el('div', 'snote'), dl = dial(dialCfg(S.sctl[tool]));
  const pick = k => { S.sctl[tool] = k; dl.bind(dialCfg(k)); chips.querySelectorAll('.cchip[data-k]').forEach(c => c.classList.toggle('on', c.dataset.k === k)); syncExtra(); dl.hidden = false; };
  for (const [k, ic] of SCTL[tool]) chips.appendChild(ctlChip(k, ic, () => { if (tool === 'light' && S.paintOn) setPaint(false); pick(k); }));
  if (tool === 'light') {
    const pc = el('button', 'cchip tog'); pc.type = 'button'; pc.dataset.k = 'paint'; pc.append(icon('paint'), el('span', null, 'Paint light')); pc.onclick = () => setPaint(!S.paintOn); chips.appendChild(pc);
    syncers.push(() => { pc.classList.toggle('on', !!S.paintOn); });
    const pr = el('div', 'srow'); pr.dataset.for = 'paint';
    const seg2 = seg([['light', 'Light'], ['shadow', 'Shadow']], () => S.paint.mode, v => { S.paint.mode = v; }); seg2.style.minWidth = '150px';
    const er = el('button', 'chip', 'Erase'); er.type = 'button'; er.onclick = () => { S.paint.erase = !S.paint.erase; er.classList.toggle('on', S.paint.erase); };
    pr.append(seg2, er); extra.appendChild(pr);
    S.paintDial = dial({ label: 'Brush size', min: 2, max: 40, step: 1, def: 10, span: 30, tick: 1, major: 5, detents: [10], get: () => S.paint.size, set: v => { S.paint.size = v; schedule(); }, fmt: v => Math.round(v) + '' });
    S.paintDial.hidden = true; pane._pd = S.paintDial;
  }
  if (tool === 'color') {
    const cr = el('div', 'srow'); cr.dataset.for = 'touch'; cr.style.justifyContent = 'center';
    const s2 = seg([['hs', 'Touch: hue and saturation'], ['l', 'Touch: luminance']], () => S.colorTouch, v => { S.colorTouch = v; }); cr.appendChild(s2); extra.appendChild(cr);
  }
  if (tool === 'fx') {
    const lr = el('div', 'srow'); lr.dataset.for = 'leak';
    for (let i = 0; i < 6; i++) { const b = el('button', 'lk'); b.type = 'button'; b.title = LEAK_NAMES[i]; b.setAttribute('aria-label', 'Leak: ' + LEAK_NAMES[i]); b.style.background = LEAK_SW[i]; b.onclick = () => { P.leakType = i; if (!P.leak) P.leak = 60; invalidate(2); syncAll(); commit('Leak: ' + LEAK_NAMES[i]); }; lr.appendChild(b); syncers.push(() => b.classList.toggle('on', P.leakType === i && P.leak > 0)); }
    const rot = el('button', 'chip'); rot.type = 'button'; rot.append(icon('rotr'), el('span', null, 'Turn')); rot.onclick = () => { P.leakRot = (Math.round(P.leakRot / 45) * 45 + 90) % 360; invalidate(2); syncAll(); commit('Leak turned'); };
    const bl = el('button', 'chip'); bl.type = 'button'; bl.onclick = () => { P.leakMode = (P.leakMode + 1) % 3; invalidate(2); syncAll(); commit('Leak blend ' + ['screen', 'add', 'soft light'][P.leakMode]); }; syncers.push(() => { bl.textContent = ['Screen', 'Add', 'Soft light'][P.leakMode]; });
    const sd = el('button', 'chip'); sd.type = 'button'; sd.append(icon('dice'), el('span', null, 'Vary')); sd.title = 'Another variation of the leak and dust'; sd.onclick = () => { P.fxSeed = (P.fxSeed * 7 + 131) % 997; invalidate(2); syncAll(); commit('Effects varied'); };
    lr.append(rot, bl, sd); extra.appendChild(lr);
    const br = el('div', 'srow'); br.dataset.for = 'blur';
    const bseg = seg([['tilt', 'Tilt-shift'], ['motion', 'Motion'], ['bg', 'Background']], () => S.sctl.fx === 'motion' ? 'motion' : S.sctl.fx === 'tilt' ? 'tilt' : 'bg', v => { if (v === 'bg') { blurBackground(); } else pick(v); });
    bseg.style.minWidth = '250px'; br.appendChild(bseg); extra.appendChild(br);
  }
  const syncExtra = () => { extra.querySelectorAll('[data-for]').forEach(r => { const f = r.dataset.for; r.hidden = !(f === 'paint' ? S.paintOn : f === 'leak' ? S.sctl.fx === 'leak' : f === 'blur' ? S.sctl.fx === 'tilt' || S.sctl.fx === 'motion' : f === 'touch'); }); if (pane._pd) { pane._pd.hidden = !S.paintOn; dl.hidden = !!S.paintOn; } };
  syncers.push(syncExtra);
  pane.append(note, chips, extra, dl); if (pane._pd) pane.appendChild(pane._pd);
  if (tool === 'light') note.textContent = 'Or press on the photo and drag';
  if (tool === 'color') note.textContent = 'Or drag on a colour in the photo';
  host.appendChild(pane); pick(S.sctl[tool]); return pane;
}
const LEAK_NAMES = ['Edge', 'Corner burn', 'Prism', 'Flare', 'Long edge', 'Two edges'];
const LEAK_SW = ['linear-gradient(90deg,#2a1a12,#c8501a 70%,#ffd08a)', 'radial-gradient(circle at 100% 100%,#fff3d8,#e0303c 40%,#2a1414 80%)', 'linear-gradient(135deg,#222 20%,#e04a4a,#e8d040,#40c070,#4080e0,#222 80%)', 'radial-gradient(circle at 75% 25%,#fff1cc,#d08a40 35%,#241a14 70%)', 'linear-gradient(90deg,#2a1a12 20%,#ff8a2a 60%,#fff 95%)', 'linear-gradient(90deg,#ffb04a,#2a1a12 35%,#2a1a12 65%,#ff4a1a)'];
function setPaint(on) {
  S.paintOn = on; if (on) { hint(coarse ? 'Paint with a finger. Light brightens, Shadow darkens.' : 'Paint on the photo. Light brightens, Shadow darkens. A pen’s pressure sets the strength.', 4200); }
  applySToolMode(); syncAll();
}
function buildCropPane(host) {
  const pane = el('div', 'spane'); pane.dataset.pane = 'crop';
  const ar = el('div', 'srow');
  for (const [id, name] of [['orig', 'Original'], ['free', 'Free'], ['1:1', '1:1'], ['4:5', '4:5'], ['9:16', '9:16'], ['3:2', '3:2'], ['16:9', '16:9']]) {
    const c = el('button', 'chip', name); c.type = 'button'; c.onclick = () => { P.geo.aspect = id; S.cropManual = false; if (id !== 'free') P.geo.crop = fitCrop(S.cur, P.geo, maxCrop(S.cur, P.geo)); syncAll(); invalidate(0); commit('Aspect ' + name); };
    syncers.push(() => c.classList.toggle('on', P.geo.aspect === id)); ar.appendChild(c); }
  let base = null;
  const st = dial({ label: 'Straighten', name: 'Straighten', min: -45, max: 45, step: 0.1, def: 0, span: 24, tick: 0.5, major: 5, detents: [0], get: () => P.geo.angle, start: () => { base = S.cropManual ? P.geo.crop.slice() : null; }, set: v => { P.geo.angle = v; refitCrop(base); invalidate(0); }, fmt: v => (v > 0 ? '+' : '') + v.toFixed(1) + '°' });
  const act = el('div', 'srow'); act.style.justifyContent = 'center';
  const b = (ic, label, fn) => { const x = el('button', 'chip'); x.type = 'button'; x.append(icon(ic), el('span', null, label)); x.onclick = fn; act.appendChild(x); };
  b('rotl', 'Rotate', () => { const g = P.geo; g.rot = (g.rot + 3) % 4; if (g.aspect !== 'orig' && g.aspect !== 'free' && g.aspect !== '1:1') { const [a, c] = g.aspect.split(':'); const sw = c + ':' + a; if (ASPECTS.some(x => x[0] === sw)) g.aspect = sw; } S.cropManual = false; g.crop = fitCrop(S.cur, g, maxCrop(S.cur, g)); syncAll(); invalidate(0); commit('Rotate left'); });
  b('fliph', 'Flip', () => { const g = P.geo; g.flipH = !g.flipH; g.crop[0] = 1 - g.crop[0] - g.crop[2]; g.angle = -g.angle; g.perspH = -g.perspH; syncAll(); invalidate(0); commit('Flip horizontal'); });
  b('fit', 'Auto level', autoLevel);
  b('reset', 'Reset', () => { P.geo = JSON.parse(JSON.stringify(DEF.geo)); S.cropManual = false; syncAll(); invalidate(0); commit('Geometry reset'); });
  pane.append(ar, st, act); host.appendChild(pane); return pane;
}

// ---- modes ---------------------------------------------------------------------------------------
function setMode(m, quiet) {
  if (m !== 'simple' && m !== 'pro') m = 'pro';
  const prev = appEl.dataset.mode; appEl.dataset.mode = m; store.set('mode', m);
  $('#b-mode').textContent = m === 'simple' ? 'Pro' : 'Simple'; $('#b-mode').setAttribute('aria-label', m === 'simple' ? 'Switch to Pro' : 'Switch to Simple');
  $('#mode-seg').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.m === m));
  if (m === 'simple') { if (S.splitOn) setSplit(false); applySToolMode(); }
  else if (S.tool === 'frame' || (prev === 'simple' && (S.tool === 'target' || S.tool === 'paint'))) setTool('view', true);
  buildToolbar2(); layout(); syncCta(); S.zoom = null; S.pan = [0, 0]; syncFolders();
  requestAnimationFrame(() => { layoutStrip(); document.querySelectorAll('#simple .dialw').forEach(d => d.draw()); invalidate(0); });
  if (!quiet && prev && prev !== m) toast(m === 'simple' ? 'Simple: looks, a dial and five tools' : 'Pro: the full develop panel. Same edit.', 1800);
}
// ---- the invitation: open your own photos, or try one of ours ---------------------------------------
function showInvite() { // the first screen: your own photos first; three sample photographs to try; one of them cycling through looks at rest
  const v = $('#invite'); v.textContent = ''; v.classList.remove('gone'); v.hidden = false; appEl.classList.add('empty');
  const x = ibtn('x', 'Close', () => hideInvite(false)); x.classList.add('x');
  const big = el('button', 'big'); big.type = 'button'; big.id = 'inv-open'; big.append(icon('open'), el('span', null, 'Edit your own photos')); big.onclick = () => $('#file').click();
  const demos = el('div', 'demos'), tiles = el('div', 'itiles');
  const pool = S.imgs.filter(i => i.kind === 'sample'); const list = pool.length ? pool : S.imgs.filter(i => i.kind === 'demo').slice(0, 1);
  list.forEach((img, k) => { const b = el('button', 'itile'); b.type = 'button'; if (k === 0) b.id = 'inv-sample'; b.dataset.key = img.key; const cv = el('canvas'); cv.width = 240; cv.height = 180;
    b.append(cv, el('span', null, img.name)); b.setAttribute('aria-label', 'Try the sample photo: ' + img.name); b.onclick = () => { if (S.cur !== img) selectImage(img); hideInvite(false); }; b._img = img; tiles.appendChild(b); });
  demos.append(el('div', 'ilab', list.length > 1 ? 'Or try one of these' : 'Or try a sample photo'), tiles);
  const mark = el('div', 'imark'); mark.append(el('i'), el('span', null, APP_NAME));
  const hero = el('div', 'ihero'); hero.setAttribute('aria-hidden', 'true'); const hcap = el('div', 'ihcap'), hstrip = el('div', 'ihstrip'); hero.append(hcap);
  const body = el('div', 'ibody'); body.append(mark, el('h4', null, 'Edit your photos here'), el('p', null, 'Pick one, a few, or a whole folder. They stay on this device: nothing is uploaded.'), big, demos);
  const left = el('div', 'ileft'); left.append(hero, hstrip);
  v.append(left, x, body);
  inviteThumbs(); syncCta(); heroStart(hero, hcap, hstrip);
}
// the first frame at rest: one sample, printed large, moving through looks while a little strip scrubs beneath it
const HERO_KEY = 'camera';   // the welcome screen's big photo (Robert, 2026-12-07)
const HERO_LOOKS = { beach: ['goldenhr', 'tealhour', 'saturday', 'paper', 'nordlys'], camera: ['pacific', 'ashgrove', 'saturday', 'noir', 'apricot'], portrait: ['pacific', 'apricot', 'saturday', 'tealhour', 'ashgrove'], skyline: ['nordlys', 'saturday', 'goldenhr', 'tealhour', 'noir'], waterfall: ['verde', 'saturday', 'nordlys', 'paper', 'ashgrove'] };
const TILE_LOOK = { portrait: 'pacific', skyline: 'nordlys', waterfall: 'verde', beach: 'goldenhr', camera: 'ashgrove' };
function heroStart(hero, hcap, hstrip) {
  // One print is made at a time, each just before it is needed: the first one at once, then the three sample tiles,
  // then the next look a beat before the crossfade. Every print is a full render read back from the GPU, so making
  // all five up front used to hold the main thread for seconds while the first screen was meant to be calm.
  clearTimeout(heroStart.t); let k = 0, tries = 0, tiled = false; const frames = [];
  const make = (img, looks) => {
    const id = looks[frames.length], p = Object.assign(cloneP(img.P || newP()), { look: id, lookAmt: 70 });
    // sharp on the screen it is shown on: the hero is filled edge to edge (cover), at the device's pixel density, up to 3000 px
    const [ow, oh] = outSize(img, p.geo), hw = hero.clientWidth || 390, hh = hero.clientHeight || 300, dpr = Math.min(devicePixelRatio || 1, 3);
    const sc = Math.min(1, 3000 / Math.max(ow, oh), Math.max(hw / ow, hh / oh) * dpr * 1.05, EXPORT_TILE / Math.max(ow, oh));   // one GPU pass: up to the export tile size (1536)
    let cv = null; try { cv = renderTiledSync(img, p, Math.round(ow * sc), Math.round(oh * sc)); } catch (e) { cv = null; }
    if (!cv) return false;
    cv.className = 'ihf'; hero.insertBefore(cv, hcap); frames.push([cv, lookById(id).name]);
    const chip = el('canvas', 'ihc'); chip.width = 72; chip.height = 72; const cx = chip.getContext('2d'), s2 = Math.max(72 / cv.width, 72 / cv.height); cx.drawImage(cv, (72 - cv.width * s2) / 2, (72 - cv.height * s2) / 2, cv.width * s2, cv.height * s2); hstrip.appendChild(chip);
    if (frames.length === 1) { cv.classList.add('on'); chip.classList.add('on'); hcap.textContent = frames[0][1]; }
    return true;
  };
  const idle = fn => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 600 }) : setTimeout(fn, 60));
  const step = () => {
    if (!hero.isConnected || $('#invite').hidden) return;
    const img = S.imgs.find(i => i.key === HERO_KEY) || (S.cur && (S.cur.kind === 'sample' || S.cur.kind === 'demo') ? S.cur : S.imgs.find(i => i.kind === 'sample' || i.kind === 'demo'));
    if (!GL || !img || !img.src) { if (++tries < 40) heroStart.t = setTimeout(step, 250); return; }
    const looks = HERO_LOOKS[img.key] || ['saturday', 'nordlys', 'goldenhr', 'tealhour', 'noir'], n = reduceMotion ? 1 : looks.length;
    if (!frames.length) { make(img, looks); heroStart.t = setTimeout(step, 400); return; }
    if (!tiled) { tiled = true; idle(() => { if (hero.isConnected) inviteTiles(); }); heroStart.t = setTimeout(step, 1600); return; }
    if (frames.length < 2 && n > 1) { idle(() => { if (hero.isConnected && frames.length < 2) make(img, looks); }); heroStart.t = setTimeout(step, 900); return; }
    if (n > 1 && frames.length > 1) { const chips = hstrip.children, m = frames.length; frames[k % m][0].classList.remove('on'); chips[k % m].classList.remove('on'); k++; const [cv, name] = frames[k % m]; cv.classList.add('on'); chips[k % m].classList.add('on'); hcap.textContent = name;
      // the print after this one is made now, while this one is on screen for 2.4 s
      if (frames.length < n && k % m === m - 1) idle(() => { if (hero.isConnected && frames.length < n) make(img, looks); }); }
    if (n > 1) heroStart.t = setTimeout(step, 2400);
  };
  heroStart.t = setTimeout(step, 120);
}
function inviteTiles() { // each sample tile shows the photo in a look that suits it, rendered once
  document.querySelectorAll('#invite .itile').forEach(b => { if (b._done || !b._img || !b._img.src) return; b._done = true; const img = b._img, cv = b.querySelector('canvas');
    const p = Object.assign(cloneP(img.P || newP()), { look: TILE_LOOK[img.key] || 'saturday', lookAmt: 70 }), [ow, oh] = outSize(img, p.geo), sc = Math.min(1, 360 / Math.max(ow, oh));
    let r = null; try { r = renderTiledSync(img, p, Math.round(ow * sc), Math.round(oh * sc)); } catch (e) { r = null; } if (!r) { b._done = false; return; }
    const x = cv.getContext('2d'), s2 = Math.max(cv.width / r.width, cv.height / r.height); x.drawImage(r, (cv.width - r.width * s2) / 2, (cv.height - r.height * s2) / 2, r.width * s2, r.height * s2); });
}
function inviteThumbs() { const v = $('#invite'); if (v.hidden) return; v.querySelectorAll('.itile').forEach(b => { const t = b._img.thumb, cv = b.querySelector('canvas'); if (b._done || !t || !t.width) return; const x = cv.getContext('2d'), s = Math.max(cv.width / t.width, cv.height / t.height); x.drawImage(t, (cv.width - t.width * s) / 2, (cv.height - t.height * s) / 2, t.width * s, t.height * s); }); }
function hideInvite(soft) { const v = $('#invite'); if (v.hidden) return; if (soft && S.inviteKeep) return; v.classList.add('gone'); appEl.classList.remove('empty'); setTimeout(() => { v.hidden = true; syncCta(); }, 260); if (!soft) store.set('inviteOff', true); }
// ============================================================================
// Frames, borders, date stamp and text. One drawing routine serves the screen
// (on the overlay, around the GL picture) and the export (a 2-D canvas).
// ============================================================================
const PAPER = { white: '#f6f4ef', black: '#0b0b0b', film: '#0c0b0a', instant: '#f2efe7', rounded: '#f6f4ef', ticket: '#efe5cf', scrap: '#fbfaf6', gallery: '#f7f6f2' };
// frame geometry in photo pixels: outer W x H, photo at x,y (size ow x oh), corner radius r
function frameLayout(ow, oh, F) {
  if (!F || (F.style === 'none' && F.aspect === 'fit')) return null;
  const sh = Math.min(ow, oh), b = F.size / 100 * sh; let l = b, r = b, t = b, bt = b, rad = 0, orad = 0;
  if (F.style === 'none') l = r = t = bt = 0;
  if (F.style === 'film') { const v = Math.max(sh * 0.11, b); t = bt = v; l = r = Math.max(sh * 0.035, b * 0.4); }
  if (F.style === 'instant') { const s = Math.max(sh * 0.05, b); l = r = t = s; bt = s * 3.6; }
  if (F.style === 'rounded') { rad = sh * 0.035; orad = b > 0 ? sh * 0.045 : rad; }
  if (F.style === 'ticket') { const s = Math.max(sh * 0.04, b); l = t = bt = s; r = Math.max(sh * 0.36, s * 4); orad = sh * 0.03; }   // a stub on the right
  if (F.style === 'scrap') { const s = Math.max(sh * 0.035, b); l = r = t = s; bt = s * 1.6; }
  if (F.style === 'gallery') { const s = Math.max(sh * 0.13, b * 2.2); l = r = t = s; bt = s * 1.35; }   // a wide mat, a caption under
  let W = ow + l + r, H = oh + t + bt, x = l, y = t;
  if (F.aspect !== 'fit') { const [a, c] = F.aspect.split(':').map(Number), A = a / c;
    if (W / H < A) { const nW = H * A; x += (nW - W) / 2; W = nW; } else { const nH = W / A; y += (nH - H) / 2; H = nH; } }
  return { W, H, x, y, w: ow, h: oh, r: rad, or: orad };
}
const framePaper = F => F.style === 'color' ? F.color : F.style === 'none' ? '#ffffff' : PAPER[F.style] || '#f6f4ef';
function rrect(x, X, Y, W, H, r) { if (r <= 0) { x.rect(X, Y, W, H); return; } r = Math.min(r, W / 2, H / 2); x.moveTo(X + r, Y); x.arcTo(X + W, Y, X + W, Y + H, r); x.arcTo(X + W, Y + H, X, Y + H, r); x.arcTo(X, Y + H, X, Y, r); x.arcTo(X, Y, X + W, Y, r); x.closePath(); }
// o: outer rect [x,y,w,h] in canvas px; ph: photo rect; k: canvas px per photo px; meta: {date, frameNo}
function paintFrame(x, o, ph, F, L, k, meta, screen) {
  x.save();
  if (screen) { // a soft shadow on the bench, outside the paper only
    x.save(); x.beginPath(); x.rect(-1e4, -1e4, 3e4, 3e4); rrect(x, o[0], o[1], o[2], o[3], L.or * k); x.clip('evenodd');
    x.shadowColor = 'rgba(0,0,0,.55)'; x.shadowBlur = 26; x.shadowOffsetY = 8; x.fillStyle = '#000'; x.beginPath(); rrect(x, o[0], o[1], o[2], o[3], L.or * k); x.fill(); x.restore();
  }
  x.fillStyle = framePaper(F); x.beginPath(); rrect(x, o[0], o[1], o[2], o[3], L.or * k); rrect(x, ph[0], ph[1], ph[2], ph[3], L.r * k); x.fill('evenodd');
  if (F.style === 'film') paintRebate(x, o, ph, k, meta);
  if (F.style === 'ticket') paintTicket(x, o, ph, k);
  if (F.style === 'scrap') paintTape(x, o, ph);
  if (F.style === 'gallery') { x.strokeStyle = 'rgba(0,0,0,.22)'; x.lineWidth = Math.max(1, Math.min(ph[2], ph[3]) * 0.004); x.strokeRect(ph[0] - x.lineWidth * 3, ph[1] - x.lineWidth * 3, ph[2] + x.lineWidth * 6, ph[3] + x.lineWidth * 6); }
  if (F.style === 'instant') { x.strokeStyle = 'rgba(0,0,0,.18)'; x.lineWidth = Math.max(1, k * 1.2); x.strokeRect(ph[0] - 0.5, ph[1] - 0.5, ph[2] + 1, ph[3] + 1); }
  if (F.style !== 'film' && F.style !== 'none' && F.style !== 'black' && !(F.style === 'color' && lumHex(F.color) < 0.3)) { // paper tooth: a whisper of texture so it reads as paper
    const g = x.createLinearGradient(o[0], o[1], o[0] + o[2], o[1] + o[3]); g.addColorStop(0, 'rgba(255,255,255,.05)'); g.addColorStop(1, 'rgba(0,0,0,.05)');
    x.fillStyle = g; x.beginPath(); rrect(x, o[0], o[1], o[2], o[3], L.or * k); rrect(x, ph[0], ph[1], ph[2], ph[3], L.r * k); x.fill('evenodd'); }
  x.restore();
}
function paintTicket(x, o, ph, k) { // perforation between the photo and the stub, with a notch top and bottom
  const sx = ph[0] + ph[2] + (o[0] + o[2] - ph[0] - ph[2]) * 0.16, sh = Math.min(ph[2], ph[3]), nr = sh * 0.035;
  x.save(); x.globalCompositeOperation = 'destination-out'; x.beginPath(); x.arc(sx, o[1], nr, 0, 6.2832); x.arc(sx, o[1] + o[3], nr, 0, 6.2832); x.fill(); x.restore();
  x.save(); x.strokeStyle = 'rgba(60,40,20,.45)'; x.lineWidth = Math.max(1, sh * 0.004); x.setLineDash([sh * 0.012, sh * 0.012]); x.beginPath(); x.moveTo(sx, o[1] + nr * 1.4); x.lineTo(sx, o[1] + o[3] - nr * 1.4); x.stroke(); x.restore();
}
function paintTape(x, o, ph) { // two strips of paper tape holding the print down
  const sh = Math.min(ph[2], ph[3]), w = sh * 0.3, h = sh * 0.075;
  for (const [cx, cy, a] of [[ph[0] + sh * 0.02, ph[1] + sh * 0.01, -0.62], [ph[0] + ph[2] - sh * 0.02, ph[1] + sh * 0.01, 0.62]]) {
    x.save(); x.translate(cx, cy); x.rotate(a); x.fillStyle = 'rgba(236,226,196,.82)'; x.shadowColor = 'rgba(0,0,0,.18)'; x.shadowBlur = h * 0.3; x.beginPath();
    x.moveTo(-w / 2, -h / 2); for (let i = 0; i <= 6; i++) x.lineTo(-w / 2 + w * i / 6, -h / 2 + (i % 2 ? h * 0.06 : 0)); x.lineTo(w / 2, h / 2); for (let i = 6; i >= 0; i--) x.lineTo(-w / 2 + w * i / 6, h / 2 - (i % 2 ? h * 0.06 : 0)); x.closePath(); x.fill(); x.restore(); }
}
const lumHex = h => { const n = parseInt(h.slice(1), 16); return (0.2126 * (n >> 16) + 0.7152 * (n >> 8 & 255) + 0.0722 * (n & 255)) / 255; };
function paintRebate(x, o, ph, k, meta) { // 35 mm rebate: sprocket holes, edge print, frame numbers
  const top = ph[1] - o[1], bot = o[1] + o[3] - ph[1] - ph[3], sh = Math.min(ph[2], ph[3]);
  const hw = sh * 0.034, hh = Math.min(top, bot) * 0.42, pitch = sh * 0.0705, r = hw * 0.22;
  x.fillStyle = '#e9e4da';
  for (const yc of [o[1] + top * 0.5, o[1] + o[3] - bot * 0.5]) for (let xx = o[0] + pitch * 0.5; xx < o[0] + o[2] - hw; xx += pitch) { x.beginPath(); rrect(x, xx, yc - hh / 2, hw, hh, r); x.fill(); }
  const fs = Math.max(6, top * 0.17); x.font = '700 ' + fs + 'px ' + MONO_STACK; x.textBaseline = 'middle'; x.fillStyle = 'rgba(232,142,52,.88)';
  const y1 = o[1] + top * 0.12 + fs * 0.5, y2 = o[1] + o[3] - bot * 0.12 - fs * 0.5, n = (meta && meta.frameNo) || 12;
  x.textAlign = 'left'; x.fillText(APP_NAME.toUpperCase() + ' 400', ph[0] + sh * 0.04, y1); x.fillText(n + '   \u25B8 ' + n + 'A', ph[0] + ph[2] * 0.55, y1);
  x.textAlign = 'right'; x.fillText((n + 1) + 'A', ph[0] + ph[2] - sh * 0.02, y2);
  x.textAlign = 'left'; let bx = ph[0] + sh * 0.04; const bh = fs * 0.8; for (let i = 0; i < 22; i++) { const wd = ((i * 7 + n) % 3 + 1) * fs * 0.09; x.fillRect(bx, y2 - bh / 2, wd, bh); bx += wd + fs * 0.12; }
}
const MONO_STACK = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
function dateString(F, img) {
  if (F.dateText) return F.dateText;
  const t = img && img.exif && img.exif.taken; let d = null;
  if (t && /^\d{4}:\d\d:\d\d/.test(t)) d = new Date(+t.slice(0, 4), +t.slice(5, 7) - 1, +t.slice(8, 10)); if (!d || isNaN(d)) d = new Date();
  return "'" + String(d.getFullYear()).slice(2) + '  ' + (d.getMonth() + 1) + '  ' + d.getDate();
}
function paintDate(x, ph, F, img) { // the orange imprint of a compact camera's date back
  const sh = Math.min(ph[2], ph[3]), fs = Math.max(9, sh * 0.05, ph[2] * 0.034), s = dateString(F, img);
  x.save(); x.font = '600 ' + fs + 'px ' + MONO_STACK; x.textAlign = 'right'; x.textBaseline = 'alphabetic';
  const px = ph[0] + ph[2] - sh * 0.05, py = ph[1] + ph[3] - sh * 0.05;
  x.globalCompositeOperation = 'lighter'; x.shadowColor = 'rgba(255,110,20,.85)'; x.shadowBlur = fs * 0.55; x.fillStyle = 'rgba(255,140,40,.92)'; x.fillText(s, px, py);
  x.shadowBlur = 0; x.fillStyle = 'rgba(255,196,120,.55)'; x.fillText(s, px, py); x.restore();
}
const fontFor = (t, px) => (TEXT_FONTS.find(f => f[0] === t.font) || TEXT_FONTS[0])[2].replace('{s}', Math.round(px));
// text boxes, in outer-frame coordinates (0..1), for hit testing on screen
function paintText(x, o, P, hitOut) {
  const sh = Math.min(o[2], o[3]);
  P.text.forEach((t, i) => {
    if (t.hide) return;   // hidden in the Layers panel
    const px = t.size / 100 * sh; x.save(); x.font = fontFor(t, px); x.textAlign = t.align; x.textBaseline = 'middle'; if (t.ls && 'letterSpacing' in x) x.letterSpacing = (t.ls * px).toFixed(1) + 'px';
    const X = o[0] + t.x * o[2], Y = o[1] + t.y * o[3]; const lines = (t.up ? String(t.t).toUpperCase() : String(t.t)).split('\n'); let wmax = 0; for (const l of lines) wmax = Math.max(wmax, x.measureText(l).width);
    if (wmax > o[2] * 0.92) { const k = o[2] * 0.92 / wmax; wmax *= k; x.font = fontFor(t, px * k); if (t.ls && 'letterSpacing' in x) x.letterSpacing = (t.ls * px * k).toFixed(1) + 'px'; }
    const dark = lumHex(t.color) < 0.5; x.shadowColor = dark ? 'rgba(255,255,255,.25)' : 'rgba(0,0,0,.45)'; x.shadowBlur = px * 0.25; x.fillStyle = t.color;
    lines.forEach((l, j) => x.fillText(l, X, Y + (j - (lines.length - 1) / 2) * px * 1.15));
    x.restore();
    if (hitOut) { const hw = wmax, hh = px * 1.15 * lines.length, x0 = t.align === 'left' ? X : t.align === 'right' ? X - hw : X - hw / 2; hitOut.push({ i, r: [x0 - 8, Y - hh / 2 - 6, hw + 16, hh + 12] }); }
  });
}
// ---- on screen -------------------------------------------------------------------------------
let textHits = [];
function frameOnScreen() { // the outer paper rect on screen, or null
  if (cropMode() || !S.cur) return null; const [ow, oh] = fullOut(), L = frameLayout(ow, oh, P.frame); if (!L) return null;
  const r = viewRect(), z = r[2] / ow; return { L, o: [r[0] - L.x * z, r[1] - L.y * z, L.W * z, L.H * z], ph: r, k: z };
}
function drawFrameOverlay(x) {
  textHits = []; if (!S.cur || cropMode()) return;
  const f = frameOnScreen();
  if (f) { paintFrame(x, f.o, f.ph, P.frame, f.L, f.k, { frameNo: S.imgs.indexOf(S.cur) + 11 }, true); }
  const o = f ? f.o : viewRect();
  if (P.frame.date) paintDate(x, viewRect(), P.frame, S.cur);
  if (P.text.length) { paintText(x, o, P, textHits);
    if (S.tool === 'frame' && S.textSel >= 0) { const h = textHits.find(t => t.i === S.textSel); if (h) { x.save(); x.setLineDash([4, 3]); x.strokeStyle = 'rgba(255,255,255,.85)'; x.lineWidth = 1; x.strokeRect(h.r[0] + .5, h.r[1] + .5, h.r[2], h.r[3]); x.restore(); } } }
}
// ---- export: wrap a rendered photo canvas in its frame and text ---------------------------------------
async function composeFrame(photo, P, img) {
  const ow = photo.width, oh = photo.height, F = P.frame, L = frameLayout(ow, oh, F);
  if (!L && !F.date && !P.text.length) return photo;
  await loadFonts(P);
  const W = L ? Math.round(L.W) : ow, H = L ? Math.round(L.H) : oh, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const x = cv.getContext('2d');
  const ph = L ? [Math.round(L.x), Math.round(L.y), ow, oh] : [0, 0, ow, oh];
  if (L) { x.fillStyle = framePaper(F); x.fillRect(0, 0, W, H); }
  x.save(); if (L && L.r > 0) { x.beginPath(); rrect(x, ph[0], ph[1], ow, oh, L.r); x.clip(); } x.drawImage(photo, ph[0], ph[1]); x.restore();
  if (L) { x.save(); if (L.or > 0) { x.globalCompositeOperation = 'destination-in'; x.beginPath(); rrect(x, 0, 0, W, H, L.or); x.fill(); x.globalCompositeOperation = 'source-over'; } paintFrame(x, [0, 0, W, H], ph, F, L, 1, { frameNo: 12 }, false); x.restore(); }
  if (F.date) paintDate(x, ph, F, img);
  if (P.text.length) paintText(x, [0, 0, W, H], P, null);
  if (L && L.or > 0) { const c2 = document.createElement('canvas'); c2.width = W; c2.height = H; const y = c2.getContext('2d'); y.fillStyle = '#ffffff'; y.fillRect(0, 0, W, H); y.drawImage(cv, 0, 0); return c2; }
  return cv;
}
async function loadFonts(P) { if (!document.fonts || !document.fonts.load) return; try { await Promise.race([Promise.all(P.text.map(t => document.fonts.load(fontFor(t, 40), t.t || 'A'))), new Promise(r => setTimeout(r, 1200))]); } catch (e) {} }

// ---- the Frame pane (Simple) ----------------------------------------------------------------------
S.textSel = -1; S.fsub = 'style';
function frameTile(style) { // a tiny drawing of each frame style
  const cv = el('canvas'); cv.width = 112; cv.height = 112; const x = cv.getContext('2d');
  const F = Object.assign({}, DEF.frame, { style, size: style === 'none' ? 0 : 8, color: '#c9b79a' }), L = frameLayout(60, 40, F) || { W: 60, H: 40, x: 0, y: 0, w: 60, h: 40, r: 0, or: 0 };
  const k = Math.min(96 / L.W, 96 / L.H), ox = (112 - L.W * k) / 2, oy = (112 - L.H * k) / 2, ph = [ox + L.x * k, oy + L.y * k, 60 * k, 40 * k];
  const g = x.createLinearGradient(0, ph[1], 0, ph[1] + ph[3]); g.addColorStop(0, '#6b7c93'); g.addColorStop(0.55, '#c99a6a'); g.addColorStop(1, '#3b3a36');
  x.fillStyle = g; x.beginPath(); rrect(x, ph[0], ph[1], ph[2], ph[3], L.r * k); x.fill();
  if (style !== 'none') paintFrame(x, [ox, oy, L.W * k, L.H * k], ph, F, L, k, { frameNo: 7 }, false);
  else { x.strokeStyle = 'rgba(255,255,255,.35)'; x.setLineDash([3, 3]); x.strokeRect(ph[0] + .5, ph[1] + .5, ph[2] - 1, ph[3] - 1); }
  return cv;
}
const FRAME_COLORS = ['#f3efe6', '#e9dcc6', '#c8b49a', '#8a9a86', '#4c5a6e', '#a8473a', '#1c1c1c'];
function buildFramePane(host) {
  const pane = el('div', 'spane'); pane.dataset.pane = 'frame';
  const sr = el('div', 'srow ftiles');
  for (const T of TPL) { const b = el('button', 'ftile tpl'); b.type = 'button'; b.dataset.tpl = T.id; b.setAttribute('aria-label', 'Template: ' + T.name); b.append(templateTile(T), el('span', null, T.name)); b.onclick = () => { applyTemplate(T); S.fsub = 'style'; syncFrameSub(); }; sr.appendChild(b); }
  sr.appendChild(el('i', 'fsep'));
  for (const [id, name] of FRAME_STYLES) { const b = el('button', 'ftile'); b.type = 'button'; b.title = name; b.setAttribute('aria-label', 'Frame: ' + name); const cv = frameTile(id); b.append(cv, el('span', null, name));
    b.onclick = () => { P.frame.style = id; if (id !== 'none' && P.frame.size < 2 && id !== 'film') P.frame.size = 5; syncAll(); invalidate(2); commit('Frame: ' + name); S.fsub = id === 'color' ? 'color' : 'style'; syncFrameSub(); }; sr.appendChild(b); syncers.push(() => b.classList.toggle('on', P.frame.style === id && !P.text.length)); }
  const fr = el('div', 'srow');
  for (const [id, name] of FRAME_ASPECTS) { const c = el('button', 'chip', name); c.type = 'button'; c.onclick = () => { P.frame.aspect = id; syncAll(); invalidate(2); commit('Format ' + name); }; syncers.push(() => c.classList.toggle('on', P.frame.aspect === id)); fr.appendChild(c); }
  const dt = el('button', 'chip'); dt.type = 'button'; dt.append(icon('date'), el('span', null, 'Date')); dt.onclick = () => { P.frame.date = !P.frame.date; syncAll(); schedule(); commit(P.frame.date ? 'Date stamp on' : 'Date stamp off'); }; syncers.push(() => dt.classList.toggle('on', P.frame.date)); fr.appendChild(dt);
  const tx = el('button', 'chip'); tx.type = 'button'; tx.append(icon('text'), el('span', null, 'Text')); tx.onclick = () => { if (!P.text.length) addText(); else { S.textSel = Math.max(0, S.textSel); } S.fsub = 'text'; syncFrameSub(); syncAll(); schedule(); }; syncers.push(() => tx.classList.toggle('on', S.fsub === 'text')); fr.appendChild(tx);
  const sz = dial({ label: 'Border', name: 'Border', min: 0, max: 30, step: 0.5, def: 5, span: 24, tick: 0.5, major: 5, detents: [5], get: () => P.frame.size, set: v => { P.frame.size = v; schedule(); }, fmt: v => v.toFixed(1) + '%' });
  const cr = el('div', 'srow'); cr.style.justifyContent = 'center';
  FRAME_COLORS.forEach(c => { const b = el('button', 'sw'); b.type = 'button'; b.style.background = c; b.setAttribute('aria-label', 'Frame colour ' + c); b.onclick = () => { P.frame.color = c; if (P.frame.style !== 'color') P.frame.style = 'color'; syncAll(); schedule(); commit('Frame colour'); }; syncers.push(() => b.classList.toggle('on', P.frame.style === 'color' && P.frame.color === c)); cr.appendChild(b); });
  // text editor row
  const te = el('div'); const r1 = el('div', 'srow'), inp = el('input', 'tin'); inp.type = 'text'; inp.maxLength = 80; inp.placeholder = 'Your words'; inp.id = 'text-in';
  inp.addEventListener('input', () => { const t = P.text[S.textSel]; if (t) { t.t = inp.value; schedule(); } }); inp.addEventListener('change', () => commit('Text edited')); inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') inp.blur(); });
  const add = el('button', 'chip'); add.type = 'button'; add.appendChild(icon('plus')); add.title = 'Another line of text'; add.setAttribute('aria-label', 'Add text'); add.onclick = () => { addText(); syncFrameSub(); };
  const del = el('button', 'chip'); del.type = 'button'; del.appendChild(icon('trash')); del.setAttribute('aria-label', 'Delete text'); del.onclick = () => { if (S.textSel >= 0) { P.text.splice(S.textSel, 1); S.textSel = P.text.length - 1; if (S.textSel < 0) S.fsub = 'style'; syncFrameSub(); schedule(); commit('Text removed'); } };
  r1.append(inp, add, del);
  const r2 = el('div', 'srow');
  TEXT_FONTS.forEach(([id, name, css]) => { const b = el('button', 'chip', name); b.type = 'button'; b.style.font = css.replace('{s}', '13').replace(/^italic /, 'italic '); b.onclick = () => { const t = P.text[S.textSel]; if (t) { t.font = id; schedule(); syncAll(); commit('Typeface ' + name); } }; syncers.push(() => b.classList.toggle('on', !!P.text[S.textSel] && P.text[S.textSel].font === id)); r2.appendChild(b); });
  ['#ffffff', '#111111', '#f1e4c8', '#ff8a3a'].forEach(c => { const b = el('button', 'sw'); b.type = 'button'; b.style.cssText = 'width:24px;height:24px;background:' + c; b.setAttribute('aria-label', 'Text colour ' + c); b.onclick = () => { const t = P.text[S.textSel]; if (t) { t.color = c; schedule(); syncAll(); commit('Text colour'); } }; syncers.push(() => b.classList.toggle('on', !!P.text[S.textSel] && P.text[S.textSel].color === c)); r2.appendChild(b); });
  te.append(r1, r2);
  const tsz = dial({ label: 'Text size', min: 2, max: 30, step: 0.5, def: 7, span: 20, tick: 0.5, major: 5, detents: [7], get: () => P.text[S.textSel] ? P.text[S.textSel].size : 7, set: v => { const t = P.text[S.textSel]; if (t) { t.size = v; schedule(); } }, fmt: v => v.toFixed(1) });
  function syncFrameSub() {
    const txt = S.fsub === 'text' && P.text.length; te.hidden = !txt; sr.hidden = !!txt; tsz.hidden = !txt;
    cr.hidden = txt || P.frame.style !== 'color'; sz.hidden = txt || P.frame.style === 'none' || P.frame.style === 'color' && false;
    if (txt) { const t = P.text[S.textSel]; if (t && document.activeElement !== inp) inp.value = t.t; requestAnimationFrame(() => tsz.draw()); } else requestAnimationFrame(() => sz.draw());
  }
  S.syncFrameSub = syncFrameSub; syncers.push(syncFrameSub);
  pane.append(sr, te, fr, cr, sz, tsz); host.appendChild(pane); syncFrameSub(); return pane;
}
function addText(t) {
  if (P.text.length >= 4) { toast('Four text layers is the limit'); return; }
  const y = P.frame.style === 'instant' ? 0.92 : [0.86, 0.14, 0.5][P.text.length];
  P.text.push(Object.assign({ t: t || (S.cur && S.cur.kind === 'demo' ? S.cur.name : 'Your words'), font: P.frame.style === 'instant' ? 'hand' : 'serif', size: 7, x: 0.5, y, color: P.frame.style === 'instant' || P.frame.style === 'white' ? '#1c1c1c' : '#ffffff', align: 'center' }));
  S.textSel = P.text.length - 1; S.fsub = 'text'; syncAll(); schedule(); commit('Text added');
  setTimeout(() => { const i = $('#text-in'); if (i && !coarse) { i.focus(); i.select(); } }, 60);
}
// ---- designed templates: a frame and its type, set together --------------------------------------------
const TPL = [
  { id: 'cover', name: 'Cover', frame: { style: 'none', aspect: 'fit' }, geo: '4:5', text: [{ t: APP_NAME.toUpperCase(), font: 'mast', size: 17, y: 0.1, color: '#ffffff', ls: 0.06 }, { t: 'The light issue', font: 'serif', size: 5.2, y: 0.2, color: '#ffffff' }, { t: 'Twelve frames from a slow week', font: 'sans', size: 3.2, x: 0.07, y: 0.9, align: 'left', color: '#ffffff', up: true, ls: 0.12 }] },
  { id: 'ticket', name: 'Ticket', frame: { style: 'ticket', size: 3, aspect: 'fit' }, text: [{ t: 'ADMIT\nONE', font: 'wide', size: 6.5, x: 0.89, y: 0.42, color: '#5a3a22', ls: 0.04 }, { t: 'No. 0412', font: 'mono', size: 3.4, x: 0.89, y: 0.7, color: '#5a3a22' }] },
  { id: 'scrap', name: 'Scrapbook', frame: { style: 'scrap', size: 4, aspect: 'fit' }, text: [{ t: 'the good days', font: 'hand', size: 7.5, y: 0.955, color: '#2a2a2a' }] },
  { id: 'instant', name: 'Instant', frame: { style: 'instant', size: 5, aspect: 'fit' }, geo: '1:1', text: [{ t: 'summer, again', font: 'hand', size: 8, y: 0.9, color: '#1c1c1c' }] },
  { id: 'contact', name: 'Contact', frame: { style: 'film', size: 2, aspect: 'fit', date: false }, text: [] },
  { id: 'postcard', name: 'Postcard', frame: { style: 'white', size: 4, aspect: 'fit' }, text: [{ t: 'Greetings from', font: 'hand', size: 7, x: 0.08, y: 0.13, align: 'left', color: '#ffffff' }, { t: 'SOMEWHERE', font: 'wide', size: 13, x: 0.08, y: 0.25, align: 'left', color: '#ffffff', ls: 0.02 }] },
  { id: 'gallery', name: 'Gallery', frame: { style: 'gallery', size: 6, aspect: 'fit' }, text: [{ t: 'Untitled (morning), 2026', font: 'sans', size: 2.6, y: 0.935, color: '#3a3a3a', ls: 0.04 }] },
  { id: 'zine', name: 'Zine', frame: { style: 'black', size: 2.5, aspect: '4:5' }, text: [{ t: 'VOL. 03', font: 'mono', size: 3.4, x: 0.06, y: 0.045, align: 'left', color: '#f1e4c8', ls: 0.1 }, { t: 'night walks', font: 'serif', size: 6, x: 0.94, y: 0.955, align: 'right', color: '#f1e4c8' }] },
  { id: 'dateback', name: 'Date back', frame: { style: 'none', aspect: 'fit', date: true }, text: [] },
  { id: 'story', name: 'Story card', frame: { style: 'color', color: '#e9dcc6', size: 5, aspect: '9:16' }, text: [{ t: 'a little update', font: 'serif', size: 6.5, y: 0.1, color: '#2a2420' }, { t: '@yourname', font: 'sans', size: 2.8, y: 0.93, color: '#2a2420', ls: 0.14 }] }
];
function applyTemplate(T) {
  P.frame = Object.assign(JSON.parse(JSON.stringify(DEF.frame)), T.frame);
  P.text = T.text.map(t => Object.assign({ x: 0.5, align: 'center', ls: 0, up: false }, t));
  if (T.geo && S.cur) { P.geo.aspect = T.geo; S.cropManual = false; P.geo.crop = fitCrop(S.cur, P.geo, maxCrop(S.cur, P.geo)); invalidate(0); }
  S.textSel = P.text.length ? 0 : -1; syncAll(); invalidate(2); commit('Template: ' + T.name); shimmer();
}
function refreshTemplateTiles() { // the template tiles show the photo you are on
  document.querySelectorAll('canvas[data-tpl]').forEach(c => { const T = TPL.find(t => t.id === c.dataset.tpl); if (T) c.replaceWith(templateTile(T)); });
}
function templateTile(T) { // a small drawing of the template, with lines for its type
  const cv = el('canvas'); cv.width = 112; cv.height = 112; const x = cv.getContext('2d');
  const F = Object.assign({}, DEF.frame, T.frame), pw = T.geo === '4:5' ? 48 : 60, phh = T.geo === '1:1' || T.geo === '4:5' ? 60 : 40, L = frameLayout(pw, phh, F) || { W: pw, H: phh, x: 0, y: 0, w: pw, h: phh, r: 0, or: 0 };
  const k = Math.min(96 / L.W, 96 / L.H), ox = (112 - L.W * k) / 2, oy = (112 - L.H * k) / 2, ph = [ox + L.x * k, oy + L.y * k, pw * k, phh * k];
  if (!frameLayout(pw, phh, F)) { ph[0] = ox; ph[1] = oy; }
  cv.dataset.tpl = T.id;
  const th = S.cur && S.cur.thumb && S.cur.thumb.width > 1 ? S.cur.thumb : null;
  x.save(); x.beginPath(); rrect(x, ph[0], ph[1], ph[2], ph[3], L.r * k); x.clip();
  if (th) { const s = Math.max(ph[2] / th.width, ph[3] / th.height), dw = th.width * s, dh = th.height * s; x.drawImage(th, ph[0] + (ph[2] - dw) / 2, ph[1] + (ph[3] - dh) / 2, dw, dh); }   // your photo, not a stand-in
  else { const g = x.createLinearGradient(0, ph[1], 0, ph[1] + ph[3]); g.addColorStop(0, '#6b7c93'); g.addColorStop(0.55, '#c99a6a'); g.addColorStop(1, '#3b3a36'); x.fillStyle = g; x.fillRect(ph[0], ph[1], ph[2], ph[3]); }
  x.restore();
  if (F.style !== 'none') paintFrame(x, [ox, oy, L.W * k, L.H * k], ph, F, L, k, { frameNo: 7 }, false);
  const o = [ox, oy, L.W * k, L.H * k];
  for (const t of T.text) { const w = Math.min(o[2] * 0.7, t.t.length * t.size * 0.055 * o[2] / 10 + 6), hh = Math.max(1.5, t.size / 100 * Math.min(o[2], o[3]) * 0.6), X = o[0] + (t.x == null ? 0.5 : t.x) * o[2], Y = o[1] + t.y * o[3];
    x.fillStyle = t.color; x.globalAlpha = 0.9; const x0 = t.align === 'left' ? X : t.align === 'right' ? X - w : X - w / 2; x.fillRect(x0, Y - hh / 2, w, hh); x.globalAlpha = 1; }
  if (F.date) { x.fillStyle = '#ff8a3a'; x.fillRect(ph[0] + ph[2] * 0.62, ph[1] + ph[3] * 0.84, ph[2] * 0.3, ph[3] * 0.06); }
  return cv;
}
// ---- the same frame and text controls as a Pro panel section ------------------------------------------------
function buildFrameSection() {
  const b = section('frame', 'Frame and text', { home: 'r:frame', short: 'Frame', keys: ['frame', 'text'], reset: () => { P.frame = JSON.parse(JSON.stringify(DEF.frame)); P.text = []; S.textSel = -1; syncAll(); invalidate(2); commit('Frame reset'); } });
  const row = (label, c) => { const r = el('div', 'frow sm'); r.append(el('span', null, label), c); b.appendChild(r); return r; };
  { const tr = el('div', 'srow pro ftiles'); for (const T of TPL) { const bt = el('button', 'ftile tpl'); bt.type = 'button'; bt.append(templateTile(T), el('span', null, T.name)); bt.onclick = () => applyTemplate(T); tr.appendChild(bt); } b.appendChild(sub('Templates')); b.appendChild(tr); }
  row('Border', seg(FRAME_STYLES.map(([id, n]) => [id, n]), () => P.frame.style, v => { P.frame.style = v; if (v !== 'none' && P.frame.size < 2 && v !== 'film') P.frame.size = 5; syncAll(); invalidate(2); commit('Frame: ' + v); })).classList.add('wrap');
  row('Format', seg(FRAME_ASPECTS.map(([id, n]) => [id, n]), () => P.frame.aspect, v => { P.frame.aspect = v; syncAll(); invalidate(2); commit('Format ' + v); }));
  b.appendChild(slider({ id: 'frame-size', label: 'Width', min: 0, max: 30, step: 0.5, dec: 1, def: 5, get: () => P.frame.size, set: v => { P.frame.size = v; schedule(); } }));
  const cr = el('div', 'srow pro'); FRAME_COLORS.forEach(c => { const x = el('button', 'sw'); x.type = 'button'; x.style.background = c; x.setAttribute('aria-label', 'Frame colour ' + c); x.onclick = () => { P.frame.color = c; if (P.frame.style !== 'color') P.frame.style = 'color'; syncAll(); schedule(); commit('Frame colour'); }; syncers.push(() => x.classList.toggle('on', P.frame.style === 'color' && P.frame.color === c)); cr.appendChild(x); }); row('Colour', cr);
  row('Date stamp', seg([[false, 'Off'], [true, 'On']], () => P.frame.date, v => { P.frame.date = v; schedule(); commit(v ? 'Date stamp on' : 'Date stamp off'); }));
  const list = el('div', 'tlist'); b.appendChild(list);
  const add = el('button', 'chip'); add.type = 'button'; add.id = 'pro-add-text'; add.append(icon('text'), el('span', null, 'Add text')); add.onclick = () => { addText(); renderList(); };
  const ar = el('div', 'frow sm'); ar.append(el('span'), add); b.appendChild(ar);
  b.appendChild(el('p', 'note', 'Drag text on the photo to place it. Frames and text are part of the recipe and of every export.'));
  function renderList() {
    list.textContent = '';
    P.text.forEach((t, i) => {
      const r = el('div', 'trow' + (i === S.textSel ? ' on' : '')), inp = el('input', 'tin'); inp.value = t.t; inp.maxLength = 80; inp.setAttribute('aria-label', 'Text ' + (i + 1));
      inp.onfocus = () => { S.textSel = i; schedule(); list.querySelectorAll('.trow').forEach((q, j) => q.classList.toggle('on', j === i)); };
      inp.oninput = () => { t.t = inp.value; schedule(); }; inp.onchange = () => commit('Text edited'); inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') inp.blur(); };
      const f = el('select', 'lsel-s'); TEXT_FONTS.forEach(([id, n]) => { const o = el('option', null, n); o.value = id; f.appendChild(o); }); f.value = t.font; f.onchange = () => { t.font = f.value; schedule(); commit('Typeface'); };
      const sz = el('input'); sz.type = 'number'; sz.min = 2; sz.max = 30; sz.step = 0.5; sz.value = t.size; sz.className = 'tin num'; sz.style.width = '58px'; sz.setAttribute('aria-label', 'Text size'); sz.onchange = () => { t.size = clamp(+sz.value || 7, 2, 30); schedule(); commit('Text size'); };
      const col = el('input'); col.type = 'color'; col.value = /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : '#ffffff'; col.className = 'tcol'; col.setAttribute('aria-label', 'Text colour'); col.oninput = () => { t.color = col.value; schedule(); }; col.onchange = () => commit('Text colour');
      const del = ibtn('trash', 'Delete text', () => { P.text.splice(i, 1); S.textSel = P.text.length - 1; schedule(); commit('Text removed'); renderList(); });
      r.append(inp, f, sz, col, del); list.appendChild(r);
    });
  }
  syncers.push(() => { if (!list.contains(document.activeElement)) renderList(); });
}
// ============================================================================
// Masks, geometry, the viewport tools and the overlay drawn on top of the photo
// ============================================================================
const selMask = () => S.sel >= 0 ? P.masks[S.sel] : null;
const isRaster = m => m && (m.type === 'brush' || m.type === 'sky' || m.type === 'subject');
const TOOL_HINT = {
  crop: 'Drag the corners to crop. Use the sliders to straighten.', wb: 'Click something that should be neutral grey', pick: 'Click the colour you want to select',
  brush: coarse ? 'Paint with one finger, pinch to zoom' : 'Paint the area to adjust. [ and ] change the size, Alt erases.', linear: 'Drag to place the gradient', radial: 'Drag to draw the ellipse', heal: coarse ? 'Tap a spot to heal it. Drag a spot or its dashed source to move it; tap a spot to remove it.' : 'Click a spot to heal it. Drag a spot or its dashed source to move it; click a spot to remove it. Clone copies without blending.',
  target: 'Drag on the photo. Tone: up and down for light, sideways for warmth. Colour: sideways for hue, up and down for saturation.', paint: 'Paint light or shadow onto the photo. A pen’s pressure sets the strength.', frame: 'Drag text to move it', layer: 'Drag the layer to move it, a corner to scale it, the round handle to turn it (Shift snaps)', object: 'Tap an object to select it: the selection grows out to its edges'
};
function setTool(t, quiet) {
  if (S.tool === t) return; const prev = S.tool;
  if (!GL && t !== 'view' && t !== 'crop' && t !== 'wb' && t !== 'frame') { if (!quiet) toast('This tool needs WebGL2, which this browser does not have'); if (S.tool !== 'view') t = 'view'; else return; }
  endIntro(); S.tool = t; appEl.dataset.tool = t;
  if (t === 'crop' || prev === 'crop') { S.zoom = null; S.pan = [0, 0]; }
  if (t === 'crop') { if (isPhone()) { if (mtab !== 'geo') { mtab = 'geo'; layout(); } } else if (rtab !== 'geo') { rtab = 'geo'; layout(); } }
  else if (prev === 'crop') { if (isPhone()) { if (mtab === 'geo') { mtab = 'light'; layout(); } } else if (rtab === 'geo') { rtab = 'develop'; layout(); } }
  if (t === 'brush') { const m = selMask(); if (!m || m.type !== 'brush') { const i = P.masks.findIndex(x => x.type === 'brush'); if (i >= 0) S.sel = i; else if (!addMask('brush', true)) { S.tool = 'view'; appEl.dataset.tool = 'view'; } } }
  if ((t === 'linear' || t === 'radial') && !(selMask() && selMask().type === t)) { const i = P.masks.findIndex(x => x.type === t); if (i >= 0) S.sel = i; else if (!addMask(t, true)) { S.tool = 'view'; appEl.dataset.tool = 'view'; } }
  if (!quiet) { if (S.tool !== 'view' && TOOL_HINT[S.tool]) hint(TOOL_HINT[S.tool], 4200); else hint(null); }
  // only tools that change what is rendered (crop shows the whole frame, mask tools show the overlay) re-run the pipeline; a plain switch only redraws
  const re = t2 => /^(crop|brush|linear|radial|heal|pick|color|lum|subject|sky)$/.test(t2);
  buildToolbar2(); syncAll(); if (re(t) || re(prev)) invalidate(0); else schedule();
}
function buildToolbar2() {
  const tb = $('#toolbar2'); tb.textContent = ''; tb.dataset.k = ''; tb.hidden = appEl.dataset.mode === 'simple' || !(S.tool === 'brush' || S.tool === 'target' || S.tool === 'paint'); if (tb.hidden) return;
  if (S.tool === 'target' || S.tool === 'paint') { const done = el('button', 'btn ln', 'Done'); done.type = 'button'; done.onclick = () => setTool('view');
    if (S.tool === 'target') tb.append(seg([['lum', 'Tone'], ['color', 'Colour'], ['curve', 'Curve']], () => S.targetMode, v => { S.targetMode = v; syncAll(); }), done);
    else { const er = el('button', 'ib'); er.type = 'button'; er.appendChild(icon('erase')); er.title = 'Erase'; er.onclick = () => { S.paint.erase = !S.paint.erase; er.classList.toggle('on', S.paint.erase); }; er.classList.toggle('on', !!S.paint.erase);
      const sz = slider({ id: 'tb-psize', label: 'Size', min: 2, max: 40, def: -1, get: () => S.paint.size, set: v => { S.paint.size = v; schedule(); } }), fl = slider({ id: 'tb-pflow', label: 'Strength', min: 5, max: 100, def: -1, get: () => S.paint.flow, set: v => { S.paint.flow = v; } });
      tb.append(seg([['light', 'Light'], ['shadow', 'Shadow']], () => S.paint.mode, v => { S.paint.mode = v; }), sz, fl, er, done); sz.sync(); fl.sync(); }
    return; }
  const mk = (k, label, min, max) => slider({ id: 'tb-' + k, label, min, max, def: -1, get: () => S.brush[k], set: v => { S.brush[k] = v; schedule(); } });
  const er = el('button', 'ib'); er.type = 'button'; er.appendChild(icon('erase')); er.title = 'Erase'; er.setAttribute('aria-label', 'Erase'); er.onclick = () => { S.brush.erase = !S.brush.erase; er.classList.toggle('on', S.brush.erase); }; er.classList.toggle('on', S.brush.erase);
  const done = el('button', 'btn ln', 'Done'); done.type = 'button'; done.onclick = () => setTool('view');
  tb.append(mk('size', 'Size', 1, 60), mk('feather', 'Feather', 0, 100), mk('flow', 'Flow', 5, 100), er, done);
  tb.querySelectorAll('.sl').forEach(s => s.sync());
}

// ---- masks panel -----------------------------------------------------------------------
function addMask(type, quiet) {
  if (P.masks.length >= MAXM) { toast('A photo can carry ' + MAXM + ' masks. Delete one to add another.'); return null; }
  let m;
  if (type === 'sky' || type === 'subject') {
    const r = type === 'sky' ? skyMask(S.cur) : subjectMask(S.cur);
    if (r.cover < 0.01) { toast(type === 'sky' ? 'No sky found in this photo' : 'No clear subject found in this photo'); return null; }
    m = newMask(type, { raster: r.raster });
    toast((type === 'sky' ? 'Sky' : 'Subject') + ' mask covers ' + Math.round(r.cover * 100) + '% of the frame');
  } else if (type === 'brush') m = newMask('brush', { raster: new Uint8Array(MASK_RES * MASK_RES) });
  else m = newMask(type);
  const same = P.masks.filter(x => x.type === type).length; if (same) m.name += ' ' + (same + 1);
  P.masks.push(m); S.sel = P.masks.length - 1; S.overlay = true;
  if (!quiet) { if (type === 'brush') setTool('brush'); else if (type === 'linear' || type === 'radial') setTool(type); else if (type === 'color') setTool('pick'); else if (S.tool !== 'view') setTool('view'); }
  syncAll(); invalidate(1); commit('Add mask: ' + m.name);
  return m;
}
function buildMasks() {
  const b = section('masks', 'Masks', { home: 'r:masks', plain: true, glOnly: true });
  const add = el('div', 'madd');
  [['brush', 'brush', 'Brush'], ['linear', 'linear', 'Linear'], ['radial', 'radial', 'Radial'], ['sky', 'sky', 'Sky'], ['subject', 'subject', 'Subject'], ['lum', 'lum', 'Luminance'], ['color', 'color', 'Colour']].forEach(([t, ic, name]) => {
    const bt = el('button'); bt.type = 'button'; bt.dataset.add = t; bt.append(icon(ic), el('span', null, name)); bt.onclick = () => addMask(t); add.appendChild(bt);
  });
  { const bt = el('button'); bt.type = 'button'; bt.dataset.add = 'skin'; bt.append(icon('subject'), el('span', null, 'Skin')); bt.title = 'Skin tones, edges refined'; bt.onclick = () => addDetected('skin'); add.appendChild(bt); }
  { const bt = el('button'); bt.type = 'button'; bt.dataset.add = 'object'; bt.append(icon('target'), el('span', null, 'Object')); bt.title = 'Tap an object in the photo to select it'; bt.onclick = () => setTool(S.tool === 'object' ? 'view' : 'object'); add.appendChild(bt); syncers.push(() => bt.classList.toggle('on', S.tool === 'object')); }
  { const bt = el('button'); bt.type = 'button'; bt.dataset.add = 'blurbg'; bt.append(icon('radial'), el('span', null, 'Blur backgr.')); bt.title = 'Lens blur behind the subject'; bt.onclick = blurBackground; add.appendChild(bt); }
  b.appendChild(add);
  { const dr = el('div', 'descr'); dr.dataset.claude = '1'; dr.hidden = !S.sample; const inp = el('input', 'tin'); inp.id = 'sel-desc'; inp.placeholder = 'Select by description: the person, the red car…'; inp.maxLength = 120; inp.setAttribute('aria-label', 'Describe what to select');
    const go = el('button', 'chip'); go.type = 'button'; go.id = 'sel-go'; go.append(icon('sparkle'), el('span', null, 'Select')); const st = el('p', 'note'); st.id = 'sel-st'; st.hidden = true;
    const run = async () => { if (!inp.value.trim() || go.disabled) return; go.disabled = true; st.hidden = false; await selectByDescription(inp.value, t => { st.textContent = t; }); go.disabled = false; };
    go.onclick = run; inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') run(); });
    const r = el('div', 'row'); r.append(inp, go); dr.append(r, st); b.appendChild(dr); }
  const list = el('div', 'list'); list.id = 'mask-list'; list.style.marginTop = '10px'; b.appendChild(list);
  const ed = el('div'); ed.id = 'mask-edit'; b.appendChild(ed);
  const empty = el('p', 'note', 'A mask limits its own set of adjustments to part of the photo. Sky and Subject are worked out from the picture here in the page.'); b.appendChild(empty);
  // editor (built once, bound to whichever mask is selected)
  const row = el('div', 'row'); row.style.cssText = 'margin:10px 0 4px;flex-wrap:wrap';
  const chip = (label, ic, on, fn) => { const c = el('button', 'chip'); c.type = 'button'; if (ic) c.appendChild(icon(ic)); c.appendChild(el('span', null, label)); c.onclick = fn; syncers.push(() => c.classList.toggle('on', !!on())); return c; };
  row.append(chip('Overlay', 'overlay', () => S.overlay, () => { S.overlay = !S.overlay; syncAll(); invalidate(1); }),
    chip('Invert', 'invert', () => selMask() && selMask().invert, () => { const m = selMask(); m.invert = !m.invert; syncAll(); invalidate(1); commit(m.name + (m.invert ? ' inverted' : ' not inverted')); }));
  const tsp = el('span', 'row'); row.appendChild(tsp);
  const cPaint = chip('Paint', 'brush', () => S.tool === 'brush', () => setTool(S.tool === 'brush' ? 'view' : 'brush'));
  const cErase = chip('Erase', 'erase', () => S.brush.erase, () => { S.brush.erase = !S.brush.erase; syncAll(); buildToolbar2(); });
  const cPick = chip('Pick colour', 'drop', () => S.tool === 'pick', () => setTool(S.tool === 'pick' ? 'view' : 'pick'));
  const reMask = m => { const r = m.type === 'sky' ? skyMask(S.cur, { feather: m.feather }) : subjectMask(S.cur, { feather: m.feather }); m.raster = r.raster; invalidate(1); };
  const cRe = chip('Recompute', 'reset', () => false, () => { const m = selMask(); reMask(m); commit(m.name + ' recomputed'); });
  const cEdit = chip('Edit on photo', 'hand', () => S.tool === 'linear' || S.tool === 'radial', () => { const m = selMask(); setTool(S.tool === m.type ? 'view' : m.type); });
  tsp.append(cPaint, cErase, cPick, cRe, cEdit);
  ed.appendChild(row);
  const mset = (k, sub2) => v => { const m = selMask(); if (!m) return; if (sub2) m[sub2][k] = v; else m[k] = v; invalidate(1); };
  const hold = { start: () => { S.adjusting = true; invalidate(1); }, end: () => { S.adjusting = false; invalidate(1); } };
  const ms = (k, label, min, max, def, name) => slider(Object.assign({ id: 'mask-' + k, label, name: 'Mask ' + (name || label).toLowerCase(), min, max, def, get: () => selMask() ? selMask()[k] : def, set: mset(k) }));
  const tOpts = { radial: [ms('feather', 'Feather', 0, 100, 55), ms('rot', 'Angle', -90, 90, 0)], lum: [ms('lo', 'From', 0, 100, 60, 'range from'), ms('hi', 'To', 0, 100, 100, 'range to'), ms('smooth', 'Smoothness', 0, 100, 30)], color: [ms('tol', 'Tolerance', 1, 100, 30)] };
  for (const t of ['sky', 'subject']) tOpts[t] = [slider({ id: 'mask-edge-' + t, label: 'Edge feather', name: 'Mask edge feather', min: 0, max: 100, def: 15, get: () => selMask() && selMask().feather != null ? selMask().feather : 15, set: v => { const m = selMask(); if (m) m.feather = v; }, end: () => { const m = selMask(); if (m && (m.type === 'sky' || m.type === 'subject')) reMask(m); } })];
  const optWrap = {}; for (const t in tOpts) { const w = el('div'); tOpts[t].forEach(s => w.appendChild(s)); optWrap[t] = w; ed.appendChild(w); }
  const bw = el('div'); [['size', 'Brush size', 1, 60], ['feather', 'Brush feather', 0, 100], ['flow', 'Flow', 5, 100]].forEach(([k, l, a, z]) => bw.appendChild(slider({ id: 'brush-' + k, label: l, min: a, max: z, def: -1, get: () => S.brush[k], set: v => { S.brush[k] = v; } }))); ed.appendChild(bw);
  ed.appendChild(ms('opacity', 'Amount', 0, 100, 100, 'amount'));
  ed.appendChild(sub('Adjust inside the mask'));
  const AR = { exposure: [-4, 4, 0.01, 2], blur: [0, 100, 1, 0], noise: [0, 100, 1, 0], moire: [0, 100, 1, 0] }, ML = { hue: 'Hue', noise: 'Noise', moire: 'Moiré', sharpen: 'Sharpness', blur: 'Blur' };
  const adjWrap = el('div'); ed.appendChild(adjWrap); const compNote = el('p', 'note'); ed.appendChild(compNote);
  MASK_ADJ.forEach(k => { const r = AR[k] || [-100, 100, 1, 0]; adjWrap.appendChild(slider(Object.assign({ id: 'madj-' + k, label: ML[k] || NAMES[k], name: 'Mask ' + (ML[k] || NAMES[k]).toLowerCase(), min: r[0], max: r[1], step: r[2], dec: r[3], get: () => selMask() ? selMask().adj[k] : 0, set: v => { const m = selMask(); if (m) { m.adj[k] = v; invalidate(1); } }, grad: k === 'temp' ? 'linear-gradient(90deg,#3c66b0,#8a8a8a 50%,#c79a3a)' : k === 'tint' ? 'linear-gradient(90deg,#3f9a4c,#8a8a8a 50%,#b44aa6)' : null }, hold))); });
  // mask arithmetic: a mask can add to, subtract from, or intersect the mask above it
  const opRow = el('div', 'frow sm'); opRow.id = 'mask-op'; const opSeg = seg([['new', 'Own'], ['add', 'Add'], ['sub', 'Subtract'], ['int', 'Intersect']], () => (selMask() && selMask().op) || 'new', v => { const m = selMask(); if (!m) return; if (v === 'new') delete m.op; else m.op = v; syncAll(); invalidate(1); commit(m.name + (v === 'new' ? ': own mask' : v === 'add' ? ': added to the mask above' : v === 'sub' ? ': subtracted from the mask above' : ': intersected with the mask above')); });
  opRow.append(el('span', null, 'Combine'), opSeg); ed.insertBefore(opRow, ed.firstChild.nextSibling);
  function sync() {
    list.textContent = '';
    P.masks.forEach((m, i) => {
      const li = el('div', 'li mask' + (i === S.sel ? ' on' : '')); const sw = el('span', 'sw'); sw.appendChild(icon(m.type === 'lum' ? 'lum' : m.type));
      if (i > 0 && m.op) li.classList.add('comp'); li.append(sw, el('span', 'nm', (i > 0 && m.op ? ({ add: '+ ', sub: '− ', int: '∩ ' })[m.op] : '') + m.name));
      li.appendChild(ibtn(m.on ? 'eye' : 'eyeoff', m.on ? 'Hide mask' : 'Show mask', () => { m.on = !m.on; syncAll(); invalidate(1); commit(m.name + (m.on ? ' on' : ' off')); }));
      li.appendChild(ibtn('trash', 'Delete mask', () => { P.masks.splice(i, 1); uploaded = []; S.sel = Math.min(S.sel, P.masks.length - 1); if (S.tool !== 'view' && S.tool !== 'crop') setTool('view'); syncAll(); invalidate(1); commit('Delete mask: ' + m.name); }));
      li.onclick = () => { if (S.sel !== i) { S.sel = i; if (S.tool !== 'view' && S.tool !== 'crop') setTool('view'); syncAll(); invalidate(1); } };
      list.appendChild(li);
    });
    const m = selMask(); ed.hidden = !m; empty.hidden = !!m && P.masks.length > 0; if (P.masks.length && !m) empty.hidden = false;
    if (!m) return;
    for (const t in optWrap) optWrap[t].hidden = m.type !== t;
    const si = P.masks.indexOf(m), comp = si > 0 && !!m.op; opRow.hidden = si <= 0; adjWrap.hidden = comp; compNote.hidden = !comp; if (comp) { let h = si; while (h > 0 && P.masks[h].op) h--; compNote.textContent = 'This shape ' + ({ add: 'adds to', sub: 'is cut out of', int: 'intersects' })[m.op] + ' “' + P.masks[h].name + '”. Its adjustments are set there.'; }
    if (m.layer != null) { const L = P.layers.find(l => l.id === m.layer); adjWrap.hidden = true; compNote.hidden = false; compNote.textContent = 'This mask shapes the image layer “' + (L ? L.name : 'gone') + '”: the layer shows where the mask is. Set the layer itself in Layers.'; }
    bw.hidden = m.type !== 'brush'; cPaint.hidden = cErase.hidden = m.type !== 'brush'; cPick.hidden = m.type !== 'color'; cRe.hidden = !(m.type === 'sky' || m.type === 'subject'); cEdit.hidden = !(m.type === 'linear' || m.type === 'radial');
  }
  syncers.unshift(sync);
  buildMaskEdge(ed);
}

// ============================================================================
// Image layers: pictures over the photo with blend modes, opacity, placement and a mask (see js/layers.js). The
// originals are kept in the library's blob store; the recipe holds only their keys, so undo, snapshots and the library
// carry layers like any other setting.
// ============================================================================
const VL = window.VignetteLayers;
const LAYER_MAX = Math.min(SRC_MAX, 3072);   // a layer's working size (long edge); kept smaller than a photo to spare GPU memory
const layerTexes = new Map();   // blob key -> { src: {tex, w, h}, t } once decoded, { loading } meanwhile, { missing } if it is gone
function layerTex(L) { const e = layerTexes.get(L.src); if (e && e.src) { e.t = performance.now(); return e.src; } if (!e) loadLayer(L.src); return null; }
function loadLayer(key) {
  const had = layerTexes.get(key); if (had) return had.loading || Promise.resolve();
  const ent = {}; layerTexes.set(key, ent);
  ent.loading = (async () => {
    try { const blob = await dbGet('blobs', key); if (!blob) ent.missing = true; else ent.src = await layerSource(blob); }
    catch (e) { console.warn('layer', e); ent.missing = true; }
    ent.loading = null;
    if (ent.src) { ent.t = performance.now(); trimLayerTex(); invalidate(0); if (S.cur) queueThumb(S.cur); syncAll(); }
  })();
  return ent.loading;
}
// long: the long edge to decode at, LAYER_MAX unless an export asks for an SVG layer larger (svgLayersAt); an SVG keeps its transparency
async function layerSource(blob, long) {
  if (!GL) throw new Error('needs WebGL2');
  const lim = long || LAYER_MAX, svg = await isSvgFile(blob);
  const dec = await decodeOriginal(blob, lim, svg ? { alpha: true, svgLong: lim } : null), fsrc = sourceOfDecoded(dec, lim);
  if (fsrc) { if (dec.bmp && dec.bmp.close) dec.bmp.close(); return fsrc.src; }
  const bmp = dec.bmp; let w = bmp.width, h = bmp.height, src = bmp;
  if (Math.max(w, h) > lim) { src = smallCanvas(bmp, w, h, lim); w = src.width; h = src.height; }
  const t = E.sourceFrom(src, w, h); if (bmp.close) bmp.close(); return t;
}
// at most eight decoded layers stay on the GPU; the least recently drawn that the open photo does not use go first
function trimLayerTex() {
  const used = new Set(S.cur ? S.cur.P.layers.map(l => l.src) : []), ready = [...layerTexes].filter(([k, e]) => e.src && !used.has(k)).sort((a, b) => a[1].t - b[1].t);
  let n = [...layerTexes.values()].filter(e => e.src).length;
  for (const [k, e] of ready) { if (n <= 8) break; E.freeTex(e.src.tex); layerTexes.delete(k); n--; }
}
// An export draws each SVG layer again at the size it covers there (layers otherwise stop at LAYER_MAX), so a logo or
// watermark stays sharp. s: output px per working-copy px. Gives blob key -> texture, for renderWith's o.layerTex.
async function svgLayersAt(img, p, s) {
  const want = new Map(), out = new Map(); if (!GL) return out;
  for (const L of p.layers || []) {
    if (!L.on || L.opacity <= 0) continue; const e = layerTexes.get(L.src); if (!e || !e.src) continue;
    const px = Math.ceil(Math.max(...VL.size(L, img.w / img.h)) * img.h * s);
    if (px > Math.max(e.src.w, e.src.h) * 1.05) want.set(L.src, Math.max(want.get(L.src) || 0, Math.min(svgMax(), px)));
  }
  for (const [key, px] of want) {
    try { const blob = await dbGet('blobs', key); if (blob && await isSvgFile(blob)) out.set(key, await layerSource(blob, px)); } catch (e) { console.warn('svg layer', e); }
  }
  return out;
}
async function layersReady(p) { await Promise.all((p.layers || []).filter(l => l.on).map(l => { layerTex(l); const e = layerTexes.get(l.src); return e && e.loading; })); }
const selLayer = () => P.layers.find(l => l.id === S.layerSel) || P.layers[P.layers.length - 1] || null;
const layerName = n => String(n || 'Layer').replace(/\.[a-z0-9]+$/i, '').slice(0, 60) || 'Layer';
// a picture becomes the top layer, covering the photo; o: { preset, blend, opacity, mask, name }
async function addLayer(file, o) {
  o = o || {};
  if (!GL) { toast('Layers need WebGL2, which this browser does not have'); return null; }
  if (!S.cur) return null;
  if (P.layers.length >= VL.MAX) { toast('A photo can carry ' + VL.MAX + ' image layers'); return null; }
  const name = layerName(o.name || file.name);
  busy(true, 'Adding ' + name, 0.4);
  let src;
  try { src = await layerSource(file); } catch (e) { console.warn(e); busy(false); toast('Could not read ' + (file.name || 'that picture')); return null; }
  const key = 'layer:' + uid(); await dbPut('blobs', file, key); layerTexes.set(key, { src, t: performance.now() }); busy(false);
  const L = VL.make({ id: Math.max(0, ...P.layers.map(l => l.id)) + 1, src: key, name, w: src.w, h: src.h });
  P.layers.push(L); S.layerSel = L.id;
  if (o.preset) applyLayerPreset(L, o.preset);
  if (o.blend && VL.BLENDS.some(b => b[0] === o.blend)) L.blend = o.blend;
  if (o.opacity != null && Number.isFinite(+o.opacity)) L.opacity = clamp(+o.opacity, 0, 100);
  if (o.mask) setLayerMask(L, o.mask);
  trimLayerTex(); syncAll(); invalidate(0); commit('Add layer: ' + L.name + (o.preset ? ' (' + (VL.PRESETS.find(p => p.id === o.preset) || {}).name + ')' : ''));
  if (rtab !== 'layers' && !isPhone()) setRightTab('layers'); else if (S.tool !== 'layer') setTool('layer', true);
  return L;
}
function layerMaskHead(L) { return P.masks.findIndex((m, i) => m.layer === L.id && !(i > 0 && m.op)); }
function layerMaskEnd(h) { let e = h + 1; while (e < P.masks.length && P.masks[e].op) e++; return e; }
function dropLayerMask(L) { const h = layerMaskHead(L); if (h < 0) return; P.masks.splice(h, layerMaskEnd(h) - h); uploaded = []; S.sel = Math.min(S.sel, P.masks.length - 1); }
const LAYER_MASKS = [['none', 'No mask'], ['subject', 'Subject'], ['sky', 'Sky'], ['brush', 'Brush'], ['linear', 'Linear gradient'], ['radial', 'Radial gradient'], ['lum', 'Luminance range'], ['color', 'Colour range']];
// give a layer a new mask of one of the mask types (its old one goes); returns the mask, true for none, or null
function setLayerMask(L, type) {
  type = ({ luminance: 'lum', colour: 'color' })[type] || type;
  if (type === 'none') { dropLayerMask(L); return true; }
  if (!MASK_TYPES[type]) return null;
  const h = layerMaskHead(L), room = MAXM - P.masks.length + (h >= 0 ? layerMaskEnd(h) - h : 0);
  if (room < 1) { toast('A photo can carry ' + MAXM + ' masks. Delete one to give this layer a mask.'); return null; }
  let m;
  if (type === 'sky' || type === 'subject') {
    const r = type === 'sky' ? skyMask(S.cur) : subjectMask(S.cur);
    if (r.cover < 0.01) { toast(type === 'sky' ? 'No sky found in this photo' : 'No clear subject found in this photo'); return null; }
    let ras = r.raster; try { ras = refineRaster(S.cur, r.raster, { wide: 0.01 }); } catch (e) { console.warn('refine', e); }   // edges snapped to the picture, as the Masks panel does
    m = newMask(type, { raster: ras, base: ras });
  } else if (type === 'brush') m = newMask('brush', { raster: new Uint8Array(MASK_RES * MASK_RES) });
  else m = newMask(type);
  if (type === 'radial') m.c = [clamp(L.x, 0.05, 0.95), clamp(L.y, 0.05, 0.95)];
  dropLayerMask(L);
  m.layer = L.id; m.name = ('Layer mask: ' + L.name).slice(0, 40);
  P.masks.push(m); S.sel = P.masks.length - 1;
  return m;
}
function applyLayerPreset(L, id) {
  const pr = VL.PRESETS.find(p => p.id === id); if (!pr) return false;
  L.blend = pr.blend; L.opacity = pr.opacity; L.exposure = pr.exposure || 0; L.contrast = pr.contrast || 0; L.saturation = pr.saturation || 0; L.on = true;
  if (pr.mask) setLayerMask(L, pr.mask);
  return true;
}
function moveLayer(L, to) { const i = P.layers.indexOf(L), j = clamp(to, 0, P.layers.length - 1); if (i < 0 || i === j) return false; P.layers.splice(i, 1); P.layers.splice(j, 0, L); return true; }
function removeLayer(L) { const i = P.layers.indexOf(L); if (i < 0) return; dropLayerMask(L); P.layers.splice(i, 1); if (S.layerSel === L.id) S.layerSel = null; }
const layerAspect = () => S.cur.w / S.cur.h;
function buildLayers() {
  const b = section('layers', 'Layers', { home: 'r:layers', plain: true, glOnly: true, keys: ['layers'] });
  const ch = (id, label, ic, fn) => { const c = el('button', 'chip'); c.type = 'button'; c.id = id; if (ic) c.appendChild(icon(ic)); c.appendChild(el('span', null, label)); c.onclick = fn; return c; };
  const top = el('div', 'row'); top.style.cssText = 'flex-wrap:wrap;gap:6px';
  top.append(ch('layer-add', 'Add image…', 'plus', () => pickFile(f => addLayer(f))),
    ch('layer-double', 'Double exposure…', 'layers', () => { const L = selLayer(); if (L) { if (applyLayerPreset(L, 'double')) { syncAll(); invalidate(0); commit('Layer preset: Double exposure'); } } else pickFile(f => addLayer(f, { preset: 'double' })); }));
  b.appendChild(top);
  const list = el('div', 'list'); list.id = 'layer-list'; list.style.marginTop = '10px'; b.appendChild(list);
  const ed = el('div'); ed.id = 'layer-edit'; b.appendChild(ed);
  b.appendChild(el('p', 'note', 'Layers sit over the photo, under the text. Drag a layer on the photo to move it, its corners to scale and the round handle to turn it. Develop settings, looks and masks apply to the whole picture; Before shows the photo alone.'));
  const set = (k, inv) => v => { const L = selLayer(); if (!L) return; L[k] = v; invalidate(inv == null ? 0 : inv); };
  const lsl = (k, label, min, max, def, step, dec) => slider({ id: 'layer-' + k, label, name: 'Layer ' + label.toLowerCase(), min, max, def, step, dec, get: () => selLayer() ? selLayer()[k] : def, set: set(k) });
  const row = (label, c) => { const r = el('div', 'frow sm'); r.append(el('span', null, label), c); ed.appendChild(r); return r; };
  const bl = el('select', 'lsel-s'); bl.id = 'layer-blend'; bl.setAttribute('aria-label', 'Blend mode'); VL.BLENDS.forEach(([v, n]) => { const o = el('option', null, n); o.value = v; bl.appendChild(o); });
  bl.onchange = () => { const L = selLayer(); if (!L) return; L.blend = bl.value; invalidate(0); commit('Layer blend: ' + bl.selectedOptions[0].textContent); };
  row('Blend', bl);
  ed.appendChild(lsl('opacity', 'Opacity', 0, 100, 100));
  ed.appendChild(sub('Placement'));
  ed.appendChild(slider({ id: 'layer-scale', label: 'Scale', name: 'Layer scale', min: 5, max: 400, def: 100, get: () => selLayer() ? Math.round(selLayer().scale * 100) : 100, set: v => { const L = selLayer(); if (L) { L.scale = v / 100; invalidate(0); } } }));
  ed.appendChild(lsl('rot', 'Rotation', -180, 180, 0, 0.5, 1));
  const pr = el('div', 'row'); pr.style.cssText = 'flex-wrap:wrap;gap:6px;margin:6px 0';
  const place = (label, f) => { const L = selLayer(); if (!L) return; f(L); syncAll(); invalidate(0); commit('Layer: ' + label); };
  pr.append(ch('layer-fill', 'Fill', 'fit', () => place('fill', L => { L.scale = 1; L.x = 0.5; L.y = 0.5; L.rot = 0; })),
    ch('layer-fit', 'Fit inside', 'one', () => place('fit inside', L => { L.scale = VL.fitScale(L, layerAspect()); L.x = 0.5; L.y = 0.5; L.rot = 0; })),
    ch('layer-flip', 'Flip', 'fliph', () => place('flip', L => { L.flipH = !L.flipH; })));
  ed.appendChild(pr);
  ed.appendChild(sub('Tone of the layer'));
  ed.appendChild(lsl('exposure', 'Exposure', -3, 3, 0, 0.01, 2)); ed.appendChild(lsl('contrast', 'Contrast', -100, 100, 0)); ed.appendChild(lsl('saturation', 'Saturation', -100, 100, 0));
  ed.appendChild(sub('Mask'));
  const mk = el('select', 'lsel-s'); mk.id = 'layer-mask'; mk.setAttribute('aria-label', 'Layer mask'); LAYER_MASKS.forEach(([v, n]) => { const o = el('option', null, n); o.value = v; mk.appendChild(o); });
  mk.onchange = () => { const L = selLayer(); if (!L) return; const m = setLayerMask(L, mk.value); if (!m) { syncAll(); return; } S.overlay = mk.value !== 'none'; syncAll(); invalidate(0); commit(mk.value === 'none' ? 'Layer mask removed' : 'Layer mask: ' + mk.selectedOptions[0].textContent);
    if (mk.value === 'brush') { setTool('brush'); hint('Paint where the layer should show. Alt erases.', 4200); } };
  row('Shape', mk);
  const mr = el('div', 'row'); mr.style.cssText = 'flex-wrap:wrap;gap:6px;margin:6px 0';
  const lmask = () => { const L = selLayer(), h = L ? layerMaskHead(L) : -1; return h >= 0 ? P.masks[h] : null; };
  const cInv = ch('layer-mask-invert', 'Invert', 'invert', () => { const m = lmask(); if (!m) return; m.invert = !m.invert; syncAll(); invalidate(0); commit('Layer mask ' + (m.invert ? 'inverted' : 'not inverted')); });
  const cPaint = ch('layer-mask-paint', 'Paint', 'brush', () => { const m = lmask(); if (!m) return; S.sel = P.masks.indexOf(m); setTool(S.tool === 'brush' ? 'layer' : 'brush'); });
  const cEdit = ch('layer-mask-edit', 'Edit in Masks', 'overlay', () => { const m = lmask(); if (!m) return; S.sel = P.masks.indexOf(m); S.overlay = true; if (isPhone()) setMobileTab('masks'); else setRightTab('masks'); syncAll(); invalidate(1); });
  mr.append(cInv, cPaint, cEdit); ed.appendChild(mr);
  ed.appendChild(sub('Presets'));
  const ps = el('div', 'row'); ps.style.cssText = 'flex-wrap:wrap;gap:6px';
  for (const p of VL.PRESETS) { const c = ch('layer-preset-' + p.id, p.name, null, () => { const L = selLayer(); if (L && applyLayerPreset(L, p.id)) { syncAll(); invalidate(0); commit('Layer preset: ' + p.name); } }); c.title = p.tip; ps.appendChild(c); }
  ed.appendChild(ps);
  const rowOf = (cls, ic, name, on) => { const li = el('div', 'li ' + cls + (on ? ' on' : '')), sw = el('span', 'sw'); sw.appendChild(icon(ic)); li.append(sw, el('span', 'nm', name)); return li; };
  function sync() {
    list.textContent = '';
    P.text.map((t, i) => [t, i]).reverse().forEach(([t, i]) => {
      const li = rowOf('lay text', 'text', String(t.t).split('\n')[0].slice(0, 40) || 'Text', false); li.title = 'Text layer: edit it in Frame';
      li.appendChild(ibtn(t.hide ? 'eyeoff' : 'eye', t.hide ? 'Show text' : 'Hide text', () => { if (t.hide) delete t.hide; else t.hide = true; syncAll(); schedule(); commit('Text ' + (t.hide ? 'hidden' : 'shown')); }));
      li.onclick = () => { S.textSel = i; S.fsub = 'text'; if (isPhone()) setMobileTab('frame'); else setRightTab('frame'); syncAll(); schedule(); };
      list.appendChild(li);
    });
    const sl = selLayer();
    P.layers.map((L, i) => [L, i]).reverse().forEach(([L, i]) => {
      const e = layerTexes.get(L.src), li = rowOf('lay img', 'layers', L.name + (e && e.missing ? ' (missing)' : ''), L === sl);
      li.dataset.layer = L.id;
      const bn = el('em', 'lay-bl', (VL.BLENDS.find(b => b[0] === L.blend) || [0, ''])[1] + (L.opacity < 100 ? ' ' + Math.round(L.opacity) + '%' : '')); li.appendChild(bn);
      const mv = (d, tip) => { const bt = el('button', 'ib', d > 0 ? '↑' : '↓'); bt.type = 'button'; bt.title = tip; bt.setAttribute('aria-label', tip); bt.disabled = d > 0 ? i === P.layers.length - 1 : i === 0; bt.onclick = ev => { ev.stopPropagation(); if (moveLayer(L, i + d)) { syncAll(); invalidate(0); commit('Layer ' + (d > 0 ? 'up' : 'down') + ': ' + L.name); } }; return bt; };
      li.append(mv(1, 'Move layer up'), mv(-1, 'Move layer down'));
      li.appendChild(ibtn(L.on ? 'eye' : 'eyeoff', L.on ? 'Hide layer' : 'Show layer', () => { L.on = !L.on; syncAll(); invalidate(0); commit('Layer ' + (L.on ? 'shown' : 'hidden') + ': ' + L.name); }));
      li.appendChild(ibtn('trash', 'Delete layer', () => { removeLayer(L); syncAll(); invalidate(0); commit('Delete layer: ' + L.name); }));
      li.onclick = () => { if (S.layerSel !== L.id) { S.layerSel = L.id; syncAll(); schedule(); } if (S.tool !== 'layer' && S.tool !== 'brush') setTool('layer', true); };
      list.appendChild(li);
    });
    list.appendChild(rowOf('lay base', 'open', S.cur ? S.cur.name + ' (photo)' : 'Photo', false));
    ed.hidden = !sl; if (!sl) return;
    bl.value = sl.blend; const m = lmask(); mk.value = m ? m.type : 'none';
    cInv.hidden = cEdit.hidden = !m; cPaint.hidden = !m || m.type !== 'brush'; cInv.classList.toggle('on', !!(m && m.invert)); cPaint.classList.toggle('on', S.tool === 'brush');
  }
  syncers.unshift(sync);
}
// ---- on the photo: the selected layer's box, dragged to move, scaled from a corner, turned from the round handle ----
function layerBox(L) {
  const A = layerAspect(), c = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => src2scr(VL.toSrc(L, A, L.flipH ? 1 - u : u, v)));
  const ctr = src2scr([L.x, L.y]), tm = src2scr(VL.toSrc(L, A, 0.5, 0)), d = [tm[0] - ctr[0], tm[1] - ctr[1]], n = Math.hypot(d[0], d[1]) || 1;
  return { c, ctr, tm, rh: [tm[0] + d[0] / n * 26, tm[1] + d[1] / n * 26] };
}
function layerDown(x, y) {
  const L = selLayer(); if (!L || !L.on) return null; const bx = layerBox(L), R = coarse ? 22 : 11, near = p => Math.hypot(p[0] - x, p[1] - y) < R;
  const l0 = { x: L.x, y: L.y, scale: L.scale, rot: L.rot }, s0 = scr2src(x, y), A = layerAspect();
  if (near(bx.rh)) return { kind: 'layer', h: 'rot', L, l0, a0: Math.atan2(y - bx.ctr[1], x - bx.ctr[0]), ctr: bx.ctr };
  if (bx.c.some(near)) return { kind: 'layer', h: 'scale', L, l0, d0: Math.hypot((s0[0] - L.x) * A, s0[1] - L.y) };
  let inside = false; for (let i = 0, j = 3; i < 4; j = i++) { const a = bx.c[i], b = bx.c[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside; }
  return inside ? { kind: 'layer', h: 'move', L, l0, s0 } : null;
}
function layerMove(g, x, y, e) {
  const L = g.L, s = scr2src(x, y), A = layerAspect(); g.moved = true;
  if (g.h === 'move') { L.x = clamp(g.l0.x + s[0] - g.s0[0], -1, 2); L.y = clamp(g.l0.y + s[1] - g.s0[1], -1, 2); }
  else if (g.h === 'scale') L.scale = clamp(g.l0.scale * Math.hypot((s[0] - L.x) * A, s[1] - L.y) / Math.max(1e-4, g.d0), 0.05, 8);
  else { let r = g.l0.rot + (Math.atan2(y - g.ctr[1], x - g.ctr[0]) - g.a0) * 180 / Math.PI; r = ((r + 540) % 360) - 180; if (e && e.shiftKey) r = Math.round(r / 15) * 15; L.rot = Math.round(r * 10) / 10; }
  syncAll(); invalidate(0);
}
function drawLayerBox(x) {
  const L = selLayer(); if (!L || !L.on || !S.cur) return; const bx = layerBox(L);
  for (const [col, lw] of [['rgba(0,0,0,.55)', 3], ['#fff', 1]]) { x.strokeStyle = col; x.lineWidth = lw; x.beginPath(); bx.c.forEach((p, i) => i ? x.lineTo(p[0], p[1]) : x.moveTo(p[0], p[1])); x.closePath(); x.moveTo(bx.tm[0], bx.tm[1]); x.lineTo(bx.rh[0], bx.rh[1]); x.stroke(); }
  x.fillStyle = '#fff'; x.strokeStyle = 'rgba(0,0,0,.7)'; x.lineWidth = 1.5;
  for (const p of bx.c) { x.beginPath(); x.rect(p[0] - 4.5, p[1] - 4.5, 9, 9); x.fill(); x.stroke(); }
  x.beginPath(); x.arc(bx.rh[0], bx.rh[1], 5.5, 0, 7); x.fill(); x.stroke(); x.lineWidth = 1;
}

// ---- geometry panel ---------------------------------------------------------------------------
let cropBase = null;
function maxCrop(img, geo) {
  const ar = aspectValue(img, geo); if (!ar) return [0, 0, 1, 1];
  const [fw, fh] = frameSize(img, geo), k = ar / (fw / fh); const w = k >= 1 ? 1 : k, h = k >= 1 ? 1 / k : 1;
  return [(1 - w) / 2, (1 - h) / 2, w, h];
}
function refitCrop(fromBase) { const g = P.geo; g.crop = fitCrop(S.cur, g, fromBase || (S.cropManual ? g.crop : maxCrop(S.cur, g))); }
function buildGeo() {
  const b = section('geo', 'Crop and geometry', { home: 'r:geo', plain: true, short: 'Crop' });
  b.appendChild(sub('Aspect'));
  const as = el('div', 'aspects');
  ASPECTS.forEach(([id, name]) => { const c = el('button', 'chip', name); c.type = 'button'; c.dataset.aspect = id; c.onclick = () => { P.geo.aspect = id; S.cropManual = false; if (id !== 'free') P.geo.crop = fitCrop(S.cur, P.geo, maxCrop(S.cur, P.geo)); syncAll(); invalidate(0); commit('Aspect ' + name); }; as.appendChild(c); });
  syncers.push(() => as.querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c.dataset.aspect === P.geo.aspect)));
  b.appendChild(as);
  b.appendChild(sub('Straighten'));
  const gs = (k, label, min, max, step, dec) => slider({ id: 'geo-' + k, label, min, max, step, dec, get: () => P.geo[k], start: () => { cropBase = S.cropManual ? P.geo.crop.slice() : null; }, set: v => { P.geo[k] = v; refitCrop(cropBase); invalidate(0); } });
  b.appendChild(gs('angle', 'Angle', -45, 45, 0.1, 1));
  { const r = el('div', 'row'); r.style.margin = '2px 0 8px'; const c = el('button', 'chip'); c.type = 'button'; c.id = 'b-level'; c.append(icon('fit'), el('span', null, 'Auto level')); c.onclick = autoLevel; r.appendChild(c); b.appendChild(r); }
  const bt = el('div', 'geo-btns');
  const gb = (ic, tip, fn) => { const x = el('button', 'btn'); x.type = 'button'; x.appendChild(icon(ic)); x.title = tip; x.setAttribute('aria-label', tip); x.onclick = fn; bt.appendChild(x); };
  const rot = d => { const g = P.geo; g.rot = (g.rot + d + 4) % 4; if (g.aspect !== 'orig' && g.aspect !== 'free' && g.aspect !== '1:1') { const [a, c] = g.aspect.split(':'); const sw = c + ':' + a; if (ASPECTS.some(x => x[0] === sw)) g.aspect = sw; } S.cropManual = false; g.crop = fitCrop(S.cur, g, maxCrop(S.cur, g)); syncAll(); invalidate(0); commit(d > 0 ? 'Rotate right' : 'Rotate left'); };
  gb('rotl', 'Rotate left', () => rot(-1)); gb('rotr', 'Rotate right', () => rot(1));
  gb('fliph', 'Flip horizontal', () => { const g = P.geo; g.flipH = !g.flipH; g.crop[0] = 1 - g.crop[0] - g.crop[2]; g.angle = -g.angle; g.perspH = -g.perspH; syncAll(); invalidate(0); commit('Flip horizontal'); });
  gb('flipv', 'Flip vertical', () => { const g = P.geo; g.flipV = !g.flipV; g.crop[1] = 1 - g.crop[1] - g.crop[3]; g.angle = -g.angle; g.perspV = -g.perspV; syncAll(); invalidate(0); commit('Flip vertical'); });
  b.appendChild(bt);
  const pw = el('div'); pw.dataset.gl = '1'; pw.appendChild(sub('Perspective'));
  pw.appendChild(gs('perspV', 'Vertical', -100, 100, 1, 0)); pw.appendChild(gs('perspH', 'Horizontal', -100, 100, 1, 0)); b.appendChild(pw);
  const f = el('div', 'field'); const rs = el('button', 'btn ln', 'Reset'); rs.type = 'button'; rs.onclick = () => { P.geo = JSON.parse(JSON.stringify(DEF.geo)); S.cropManual = false; syncAll(); invalidate(0); commit('Geometry reset'); };
  const dn = el('button', 'btn pri', 'Done'); dn.type = 'button'; dn.onclick = () => setTool('view'); const sp = el('span'); sp.style.flex = '1'; f.append(rs, sp, dn); b.appendChild(f);
}

// ---- coordinates ------------------------------------------------------------------------------------
const Hcur = () => geoMatrix(S.cur, P.geo, cropMode());
const scr2out = (x, y) => { const r = viewRect(); return [(x - r[0]) / r[2], (y - r[1]) / r[3]]; };
const out2scr = (u, v) => { const r = viewRect(); return [r[0] + u * r[2], r[1] + v * r[3]]; };
const scr2src = (x, y) => { const o = scr2out(x, y); return m3ap(Hcur(), o[0], o[1]); };
const src2scr = s => { const o = m3ap(m3inv(Hcur()), s[0], s[1]); return out2scr(o[0], o[1]); };
function proxyColorAt(s) { // mean of a 5x5 patch of the proxy at source uv
  const { px, w, h } = S.cur.proxy, cx = Math.round(s[0] * w), cy = Math.round(s[1] * h); let r = 0, g = 0, b = 0, n = 0;
  for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 2; x <= cx + 2; x++) { if (x < 0 || y < 0 || x >= w || y >= h) continue; const i = (y * w + x) * 4; r += px[i]; g += px[i + 1]; b += px[i + 2]; n++; }
  return n ? [r / n, g / n, b / n] : null;
}
function setZoom(z, cx, cy, exact) { // exact: an explicit 100%, never snapped to Fit or clamped below it
  const [vw, vh] = viewSize(); if (cx == null) { cx = vw / 2; cy = vh / 2; }
  const fit = fitZoom(); z = clamp(z, exact ? Math.min(z, fit * 0.5) : fit * 0.5, 8 / DPR());
  const r = viewRect(), u = (cx - r[0]) / r[2], v = (cy - r[1]) / r[3];
  if (!exact && Math.abs(z - fit) < fit * 0.02) { S.zoom = null; S.pan = [0, 0]; }
  else { S.zoom = z; S.pan = [0, 0]; const r2 = viewRect(); S.pan = [cx - (r2[0] + u * r2[2]), cy - (r2[1] + v * r2[3])]; clampPan(); }
  viewEl.classList.toggle('pan', S.zoom != null); invalidate(2);
}
const zoomFit = () => { S.zoom = null; S.pan = [0, 0]; viewEl.classList.remove('pan'); invalidate(2); };
const zoom100 = (cx, cy) => setZoom(1 / DPR(), cx, cy, true);

// ---- brush ---------------------------------------------------------------------------------------------
function brushRadiusSrc() { return S.brush.size / 100 * Math.max(S.cur.w, S.cur.h) * 0.25; }
function stamp(m, layer, s) {
  stampGen++;
  const img = S.cur, rp = brushRadiusSrc(), rx = rp / img.w * MASK_RES, ry = rp / img.h * MASK_RES, cx = s[0] * MASK_RES, cy = s[1] * MASK_RES;
  const x0 = clamp(Math.floor(cx - rx - 1), 0, MASK_RES - 1), x1 = clamp(Math.ceil(cx + rx + 1), 0, MASK_RES - 1), y0 = clamp(Math.floor(cy - ry - 1), 0, MASK_RES - 1), y1 = clamp(Math.ceil(cy + ry + 1), 0, MASK_RES - 1);
  if (x1 < x0 || y1 < y0 || cx < -rx || cy < -ry || cx > MASK_RES + rx || cy > MASK_RES + ry) return;
  const hard = 1 - S.brush.feather / 100, flow = S.brush.flow / 100 * 0.45, er = S.brush.erase, d = m.raster;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const dd = Math.hypot((x + 0.5 - cx) / rx, (y + 0.5 - cy) / ry); if (dd >= 1) continue;
    let a = dd <= hard ? 1 : 1 - (dd - hard) / (1 - hard + 1e-4); a = a * a * (3 - 2 * a) * flow;
    const i = y * MASK_RES + x; d[i] = er ? d[i] * (1 - a) : d[i] + (255 - d[i]) * a;
  }
  E.setMaskLayer(layer, d, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
}

// ---- pointer handling on the photo ------------------------------------------------------------------------
const ptrs = new Map(); let gest = null, hover = null, lastTapT = 0, lastTapP = [0, 0];
const vpos = e => { const r = viewEl.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
function gizmoHit(x, y) {
  const m = selMask(); if (!m || !m.on || !showOverlayNow() && !(S.tool === 'linear' || S.tool === 'radial')) return null; const R = coarse ? 22 : 11;
  const near = p => Math.hypot(p[0] - x, p[1] - y) < R;
  if (m.type === 'linear') { const a = src2scr(m.p0), b = src2scr(m.p1), c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; if (near(a)) return 'p0'; if (near(b)) return 'p1'; if (near(c)) return 'mid'; }
  if (m.type === 'radial') { const h = radialHandles(m); if (near(h.c)) return 'c'; if (near(h.x1) || near(h.x0)) return 'rx'; if (near(h.y1) || near(h.y0)) return 'ry'; }
  return null;
}
function radialHandles(m) {
  const asp = S.cur.w / S.cur.h, t = m.rot * Math.PI / 180, cs = Math.cos(t), sn = Math.sin(t), pc = [m.c[0] * asp, m.c[1]];
  const at = (ax, ay) => src2scr([(pc[0] + ax * cs - ay * sn) / asp, pc[1] + ax * sn + ay * cs]);
  return { c: src2scr(m.c), x1: at(m.r[0], 0), x0: at(-m.r[0], 0), y1: at(0, m.r[1]), y0: at(0, -m.r[1]), at };
}
function cropHit(x, y) {
  const c = P.geo.crop, a = out2scr(c[0], c[1]), b = out2scr(c[0] + c[2], c[1] + c[3]), R = coarse ? 24 : 12;
  const nx0 = Math.abs(x - a[0]) < R, nx1 = Math.abs(x - b[0]) < R, ny0 = Math.abs(y - a[1]) < R, ny1 = Math.abs(y - b[1]) < R;
  const inx = x > a[0] - R && x < b[0] + R, iny = y > a[1] - R && y < b[1] + R;
  if (!inx || !iny) return null;
  if (nx0 && ny0) return 'nw'; if (nx1 && ny0) return 'ne'; if (nx0 && ny1) return 'sw'; if (nx1 && ny1) return 'se';
  if (nx0) return 'w'; if (nx1) return 'e'; if (ny0) return 'n'; if (ny1) return 's'; return 'move';
}
function dragCrop(g, x, y) {
  const o = scr2out(x, y), s = g.start, ar = aspectValue(S.cur, P.geo), [fw, fh] = frameSize(S.cur, P.geo), an = ar ? ar / (fw / fh) : 0, MIN = 0.06;
  let x0 = s[0], y0 = s[1], x1 = s[0] + s[2], y1 = s[1] + s[3]; const h = g.handle;
  if (h === 'move') { const dx = clamp(o[0] - g.o0[0], -x0, 1 - x1), dy = clamp(o[1] - g.o0[1], -y0, 1 - y1); x0 += dx; x1 += dx; y0 += dy; y1 += dy; }
  else {
    if (h.includes('w')) x0 = clamp(o[0], 0, x1 - MIN); if (h.includes('e')) x1 = clamp(o[0], x0 + MIN, 1);
    if (h.includes('n')) y0 = clamp(o[1], 0, y1 - MIN); if (h.includes('s')) y1 = clamp(o[1], y0 + MIN, 1);
    if (an) {
      let w = x1 - x0, hh = y1 - y0;
      if (h === 'n' || h === 's') { w = hh * an; const cx = (s[0] + s[0] + s[2]) / 2; x0 = cx - w / 2; x1 = cx + w / 2; }
      else if (h === 'e' || h === 'w') { hh = w / an; const cy = (s[1] + s[1] + s[3]) / 2; y0 = cy - hh / 2; y1 = cy + hh / 2; }
      else { if (w / an > hh) hh = w / an; else w = hh * an; if (h.includes('w')) x0 = x1 - w; else x1 = x0 + w; if (h.includes('n')) y0 = y1 - hh; else y1 = y0 + hh; }
      if (x0 < 0 || y0 < 0 || x1 > 1 || y1 > 1) return;
    }
  }
  const c = [x0, y0, x1 - x0, y1 - y0];
  if (!cropInside(S.cur, P.geo, c)) return;
  P.geo.crop = c; S.cropManual = true; g.moved = true; invalidate(0);
}
viewEl.addEventListener('pointerdown', e => {
  if (e.target.closest('#ask,#toolbar2,#scope')) return;
  if (e.pointerType === 'mouse' && e.button > 1) return;
  e.preventDefault(); endIntro(); hideInvite(true); if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  viewEl.setPointerCapture(e.pointerId);
  const p = vpos(e); ptrs.set(e.pointerId, p);
  if (ptrs.size === 2) { // pinch: abandon whatever one finger had started
    if (gest && gest.kind === 'brush' && gest.moved) commit('Brush stroke');
    if (gest) directUp(gest); S.panV = null;
    const [a, b] = [...ptrs.values()]; gest = { kind: 'pinch', d0: Math.hypot(a[0] - b[0], a[1] - b[1]), z0: curZoom(), mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
    // two fingers held still compare with the original, whatever tool is active; moving them apart pinches instead
    const g2 = gest; g2.cmp = setTimeout(() => { if (gest === g2 && !g2.moved && S.tool !== 'crop') { g2.kind = 'wipe2'; wipeStart(g2.mid[0], g2.mid[1], true); } }, 200); return;
  }
  if (ptrs.size > 2) return;
  const [x, y] = p, now = performance.now();
  const panNow = e.button === 1 || !!hDown;
  if (panNow && hDown) hPanned = true;
  if (panNow) { gest = { kind: 'pan', p0: p, pan0: S.pan.slice(), lt: performance.now(), lp: p, v: [0, 0] }; viewEl.classList.add('panning'); return; }
  // double click / tap: fit <-> 100%
  if ((S.tool === 'view') && now - lastTapT < 320 && Math.hypot(x - lastTapP[0], y - lastTapP[1]) < 24) { lastTapT = 0; if (steerResetTap()) { gest = null; return; } if (S.zoom == null) zoom100(x, y); else zoomFit(); gest = null; return; }
  lastTapT = now; lastTapP = p;
  if (S.splitOn && !S.before && S.tool !== 'crop') { const r = viewRect(), sx = r[0] + r[2] * S.split; if (Math.abs(x - sx) < (coarse ? 26 : 14)) { gest = { kind: 'split' }; return; } }
  if (S.devIn) S.devIn = null; S.panV = null;
  { const dg = directDown(e, x, y); if (dg) { gest = dg; return; } }
  if (S.tool === 'crop') { const h = cropHit(x, y); if (h) gest = { kind: 'crop', handle: h, start: P.geo.crop.slice(), o0: scr2out(x, y) }; return; }
  const gh = gizmoHit(x, y);
  if (gh) { const m = selMask(); gest = { kind: 'gizmo', h: gh, s0: scr2src(x, y), m0: JSON.parse(JSON.stringify(m, (k, v) => k === 'raster' ? undefined : v)) }; return; }
  if (S.tool === 'wb') {
    const c = proxyColorAt(scr2src(x, y)); if (!c) return; const [t, ti] = wbFromColor(c[0], c[1], c[2]);
    tweenTo({ temp: t, tint: ti }, 320).then(() => commit('White balance from picked neutral')); setTool('view'); return;
  }
  if (S.tool === 'pick') {
    const m = selMask(), c = proxyColorAt(scr2src(x, y)); if (!m || m.type !== 'color' || !c) return;
    m.lab = oklab(toLin(c[0] / 255), toLin(c[1] / 255), toLin(c[2] / 255)); invalidate(1); commit('Colour range picked'); setTool('view'); return;
  }
  if (S.tool === 'brush') {
    const m = selMask(); if (!m || m.type !== 'brush') return;
    const pre = m.raster; m.raster = new Uint8Array(m.raster); uploaded[S.sel] = null; syncMasks(S.cur, P);
    const s = scr2src(x, y); gest = { kind: 'brush', last: s, moved: true, alt: e.altKey, pre, path: [s] }; if (e.altKey) S.brush.erase = !S.brush.erase;
    stamp(m, S.sel, s); invalidate(1); return;
  }
  if (S.tool === 'linear' || S.tool === 'radial') {
    const m = selMask(); if (!m || m.type !== S.tool) return;
    gest = { kind: 'draw', s0: scr2src(x, y), moved: false }; return;
  }
  if (S.zoom != null) { gest = { kind: 'pan', p0: p, pan0: S.pan.slice(), lt: performance.now(), lp: p, v: [0, 0] }; viewEl.classList.add('panning'); }
});
viewEl.addEventListener('pointermove', e => {
  const p = vpos(e); hover = p;
  if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, p);
  if (!gest) { if (e.pointerType === 'mouse' && S.cur) { const o = scr2out(p[0], p[1]); readoutAt(cropMode() ? null : o[0], o[1]); if (S.tool === 'brush' || S.tool === 'crop' || selMask()) schedule(); } return; }
  const [x, y] = p;
  if (gest.kind === 'wipe2') return;
  if (gest.kind === 'pinch') { if (ptrs.size < 2) return; const [a, b] = [...ptrs.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]), mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (!gest.moved && (Math.abs(d - gest.d0) > 12 || Math.hypot(mid[0] - gest.mid[0], mid[1] - gest.mid[1]) > 12)) { gest.moved = true; clearTimeout(gest.cmp); }
    if (!gest.moved) return;
    if (S.tool !== 'crop') { let z = gest.z0 * d / gest.d0; const one = 1 / DPR();
      if (Math.abs(z / one - 1) < 0.07) { z = one; if (!gest.det) { gest.det = true; sfx('detent'); badge('100%'); } } else gest.det = false;
      setZoom(z, mid[0], mid[1]); if (S.zoom != null) { S.pan[0] += mid[0] - gest.mid[0]; S.pan[1] += mid[1] - gest.mid[1]; clampPan(); } gest.mid = mid; schedule(); } return; }
  if (gest.kind === 'pan') { S.pan = [gest.pan0[0] + x - gest.p0[0], gest.pan0[1] + y - gest.p0[1]]; clampPan(); const now = performance.now(), dt = Math.max(1, now - gest.lt); gest.v = [gest.v[0] * 0.5 + (x - gest.lp[0]) / dt * 0.5, gest.v[1] * 0.5 + (y - gest.lp[1]) / dt * 0.5]; gest.lt = now; gest.lp = p; schedule(); return; }
  if (directMove(gest, x, y, e)) return;
  if (gest.kind === 'split') { const r = viewRect(); S.split = clamp((x - r[0]) / r[2], 0, 1); schedule(); return; }
  if (gest.kind === 'crop') { dragCrop(gest, x, y); return; }
  if (gest.kind === 'brush') {
    const m = selMask(), s = scr2src(x, y), l = gest.last, rp = brushRadiusSrc(), dx = (s[0] - l[0]) * S.cur.w, dy = (s[1] - l[1]) * S.cur.h, dist = Math.hypot(dx, dy), stepLen = Math.max(1, rp * 0.3);
    if (dist < stepLen) return; const n = Math.floor(dist / stepLen);
    for (let i = 1; i <= n; i++) { const t = i * stepLen / dist, q = [l[0] + (s[0] - l[0]) * t, l[1] + (s[1] - l[1]) * t]; stamp(m, S.sel, q); if (gest.path && gest.path.length < 4000) gest.path.push(q); }
    gest.last = [l[0] + (s[0] - l[0]) * n * stepLen / dist, l[1] + (s[1] - l[1]) * n * stepLen / dist]; invalidate(1); return;
  }
  const m = selMask(); if (!m) return; const s = scr2src(x, y), asp = S.cur.w / S.cur.h;
  if (gest.kind === 'draw') {
    if (!gest.moved && Math.hypot((s[0] - gest.s0[0]) * asp, s[1] - gest.s0[1]) < 0.01) return; gest.moved = true;
    if (m.type === 'linear') { m.p0 = gest.s0; m.p1 = s; } else { m.c = gest.s0; m.r = [Math.max(0.02, Math.abs(s[0] - gest.s0[0]) * asp), Math.max(0.02, Math.abs(s[1] - gest.s0[1]))]; m.rot = 0; }
    syncAll(); invalidate(1); return;
  }
  if (gest.kind === 'gizmo') {
    const d = [s[0] - gest.s0[0], s[1] - gest.s0[1]], m0 = gest.m0; gest.moved = true;
    if (gest.h === 'p0') m.p0 = [m0.p0[0] + d[0], m0.p0[1] + d[1]]; else if (gest.h === 'p1') m.p1 = [m0.p1[0] + d[0], m0.p1[1] + d[1]];
    else if (gest.h === 'mid') { m.p0 = [m0.p0[0] + d[0], m0.p0[1] + d[1]]; m.p1 = [m0.p1[0] + d[0], m0.p1[1] + d[1]]; }
    else if (gest.h === 'c') m.c = [m0.c[0] + d[0], m0.c[1] + d[1]];
    else { const t = m.rot * Math.PI / 180, q = [(s[0] - m.c[0]) * asp, s[1] - m.c[1]]; if (gest.h === 'rx') m.r[0] = Math.max(0.02, Math.abs(q[0] * Math.cos(t) + q[1] * Math.sin(t))); else m.r[1] = Math.max(0.02, Math.abs(-q[0] * Math.sin(t) + q[1] * Math.cos(t))); }
    invalidate(1);
  }
});
function endPtr(e) {
  ptrs.delete(e.pointerId); viewEl.classList.remove('panning');
  const g = gest; if (!g) return;
  if (g.kind === 'pinch') { clearTimeout(g.cmp); if (ptrs.size < 2) gest = null; return; }
  if (g.kind === 'wipe2') { wipeEnd(); gest = null; schedule(); return; }
  gest = null;
  if (directUp(g)) { schedule(); return; }
  if (g.kind === 'pan' && performance.now() - g.lt < 60 && Math.hypot(g.v[0], g.v[1]) > 0.15 && !reduceMotion) { S.panV = g.v.slice(); schedule(); }
  if (g.kind === 'crop' && g.moved) { commit('Crop'); renderStrip(); }
  if (g.kind === 'brush') { if (g.alt) S.brush.erase = !S.brush.erase; const m = selMask(); if (S.brush.snap && m) snapStroke(m, g.pre, g.path); else if (m && m.base) { m.base = m.raster; m.edgeShift = 0; m.edgeFeather = 0; } commit((S.brush.erase ? 'Brush erase' : 'Brush stroke') + (S.brush.snap ? ', snapped' : '')); }
  if (g.kind === 'draw' && g.moved) commit(selMask().name + ' placed');
  if (g.kind === 'gizmo' && g.moved) commit(selMask().name + ' moved');
  schedule();
}
viewEl.addEventListener('pointerup', endPtr); viewEl.addEventListener('pointercancel', endPtr);
viewEl.addEventListener('pointerleave', () => { hover = null; readoutAt(null); schedule(); });
viewEl.addEventListener('wheel', e => {
  if (e.target.closest('#ask')) return; e.preventDefault(); endIntro(); if (S.tool === 'crop') return;
  const p = vpos(e); const k = Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0018)); setZoom(curZoom() * k, p[0], p[1]);
}, { passive: false });

// ---- overlay ------------------------------------------------------------------------------------------------
const ovx = ovc.getContext('2d');
function drawOverlay() {
  const d = DPR(), x = ovx, [vw, vh] = viewSize(); x.setTransform(d, 0, 0, d, 0, 0); x.clearRect(0, 0, vw, vh);
  if (!S.cur) return; const r = viewRect();
  x.lineWidth = 1; x.lineCap = 'round';
  if (S.tool === 'crop') {
    const c = P.geo.crop, a = out2scr(c[0], c[1]), b = out2scr(c[0] + c[2], c[1] + c[3]), w = b[0] - a[0], h = b[1] - a[1];
    x.fillStyle = 'rgba(8,8,8,.68)'; x.beginPath(); x.rect(0, 0, vw, vh); x.rect(a[0], a[1], w, h); x.fill('evenodd');
    x.strokeStyle = 'rgba(255,255,255,.28)'; x.beginPath();
    const div = gest && gest.kind === 'crop' || S.dragging ? (S.dragging ? 6 : 3) : 3;
    for (let i = 1; i < div; i++) { const px = Math.round(a[0] + w * i / div) + .5, py = Math.round(a[1] + h * i / div) + .5; x.moveTo(px, a[1]); x.lineTo(px, b[1]); x.moveTo(a[0], py); x.lineTo(b[0], py); } x.stroke();
    x.strokeStyle = 'rgba(255,255,255,.9)'; x.strokeRect(Math.round(a[0]) + .5, Math.round(a[1]) + .5, Math.round(w), Math.round(h));
    x.strokeStyle = '#fff'; x.lineWidth = 3; x.lineCap = 'square'; const L = Math.min(22, w / 4, h / 4); x.beginPath();
    for (const [cx, cy, sx, sy] of [[a[0], a[1], 1, 1], [b[0], a[1], -1, 1], [a[0], b[1], 1, -1], [b[0], b[1], -1, -1]]) { x.moveTo(cx + sx * L, cy); x.lineTo(cx, cy); x.lineTo(cx, cy + sy * L); }
    for (const [cx, cy, hz] of [[(a[0] + b[0]) / 2, a[1], 1], [(a[0] + b[0]) / 2, b[1], 1], [a[0], (a[1] + b[1]) / 2, 0], [b[0], (a[1] + b[1]) / 2, 0]]) { if (hz) { x.moveTo(cx - L / 2, cy); x.lineTo(cx + L / 2, cy); } else { x.moveTo(cx, cy - L / 2); x.lineTo(cx, cy + L / 2); } }
    x.stroke(); x.lineWidth = 1;
    const [ow, oh] = outSize(S.cur, P.geo); const lab = ow + ' × ' + oh + (P.geo.angle ? '   ' + (P.geo.angle > 0 ? '+' : '') + P.geo.angle.toFixed(1) + '°' : '');
    x.font = '500 11px ui-monospace,Menlo,Consolas,monospace'; const tw = x.measureText(lab).width + 12, tx = clamp((a[0] + b[0]) / 2 - tw / 2, 4, vw - tw - 4), ty = a[1] > 30 ? a[1] - 24 : a[1] + 8;
    x.fillStyle = 'rgba(0,0,0,.7)'; x.fillRect(tx, ty, tw, 18); x.fillStyle = '#eee'; x.textBaseline = 'middle'; x.fillText(lab, tx + 6, ty + 9.5);
    return;
  }
  if (S.splitOn && !S.before) {
    const sx = Math.round(r[0] + r[2] * S.split) + .5, y0 = Math.max(0, r[1]), y1 = Math.min(vh, r[1] + r[3]);
    x.strokeStyle = 'rgba(0,0,0,.5)'; x.lineWidth = 3; x.beginPath(); x.moveTo(sx, y0); x.lineTo(sx, y1); x.stroke();
    x.strokeStyle = '#fff'; x.lineWidth = 1; x.beginPath(); x.moveTo(sx, y0); x.lineTo(sx, y1); x.stroke();
    const cy = (y0 + y1) / 2; x.fillStyle = '#fff'; x.beginPath(); x.arc(sx, cy, 13, 0, 7); x.fill();
    x.strokeStyle = '#111'; x.lineWidth = 1.5; x.beginPath(); x.moveTo(sx - 3, cy - 4); x.lineTo(sx - 7, cy); x.lineTo(sx - 3, cy + 4); x.moveTo(sx + 3, cy - 4); x.lineTo(sx + 7, cy); x.lineTo(sx + 3, cy + 4); x.stroke(); x.lineWidth = 1;
  }
  const m = selMask();
  if (m && m.on && GL && (showOverlayNow() || S.tool === 'linear' || S.tool === 'radial') && !S.adjusting) {
    const line = (p, q, dash) => { x.setLineDash(dash ? [5, 4] : []); x.strokeStyle = 'rgba(0,0,0,.55)'; x.lineWidth = 3; x.beginPath(); x.moveTo(p[0], p[1]); x.lineTo(q[0], q[1]); x.stroke(); x.strokeStyle = '#fff'; x.lineWidth = 1; x.beginPath(); x.moveTo(p[0], p[1]); x.lineTo(q[0], q[1]); x.stroke(); x.setLineDash([]); };
    const dot = (p, big) => { x.fillStyle = '#fff'; x.strokeStyle = 'rgba(0,0,0,.7)'; x.lineWidth = 1.5; x.beginPath(); x.arc(p[0], p[1], big ? 6 : 4.5, 0, 7); x.fill(); x.stroke(); };
    if (m.type === 'linear') {
      const a = src2scr(m.p0), b = src2scr(m.p1), dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len, ext = Math.max(vw, vh) * 2;
      line([a[0] - nx * ext, a[1] - ny * ext], [a[0] + nx * ext, a[1] + ny * ext]); line([b[0] - nx * ext, b[1] - ny * ext], [b[0] + nx * ext, b[1] + ny * ext], true);
      line(a, b, true); dot(a, true); dot(b); dot([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    } else if (m.type === 'radial') {
      const h = radialHandles(m);
      const ell = (k, dash) => { x.setLineDash(dash ? [5, 4] : []); for (const [col, lw] of [['rgba(0,0,0,.55)', 3], ['#fff', 1]]) { x.strokeStyle = col; x.lineWidth = lw; x.beginPath(); for (let i = 0; i <= 72; i++) { const t = i / 72 * Math.PI * 2, p = h.at(Math.cos(t) * m.r[0] * k, Math.sin(t) * m.r[1] * k); i ? x.lineTo(p[0], p[1]) : x.moveTo(p[0], p[1]); } x.stroke(); } x.setLineDash([]); };
      ell(1); if (m.feather > 2) ell(1 - m.feather / 100, true);
      dot(h.c, true); dot(h.x0); dot(h.x1); dot(h.y0); dot(h.y1);
    }
  }
  if (S.tool === 'layer') drawLayerBox(x);
  if (S.tool === 'brush' && hover && !coarse) {
    const rr = brushRadiusSrc() * curZoom() * (r[2] / (fullOut()[0] * curZoom()));
    x.strokeStyle = 'rgba(0,0,0,.6)'; x.lineWidth = 3; x.beginPath(); x.arc(hover[0], hover[1], rr, 0, 7); x.stroke();
    x.strokeStyle = '#fff'; x.lineWidth = 1; x.beginPath(); x.arc(hover[0], hover[1], rr, 0, 7); x.stroke();
    x.setLineDash([3, 3]); x.beginPath(); x.arc(hover[0], hover[1], Math.max(1, rr * (1 - S.brush.feather / 100)), 0, 7); x.stroke(); x.setLineDash([]);
    if (S.brush.erase) { x.beginPath(); x.moveTo(hover[0] - 4, hover[1]); x.lineTo(hover[0] + 4, hover[1]); x.stroke(); } else { x.beginPath(); x.moveTo(hover[0] - 4, hover[1]); x.lineTo(hover[0] + 4, hover[1]); x.moveTo(hover[0], hover[1] - 4); x.lineTo(hover[0], hover[1] + 4); x.stroke(); }
  }
}

// ---- keyboard ----------------------------------------------------------------------------------------------------
// ---- side panels: hide either one, or both with Tab (Shift Tab also hides the filmstrip) ----
function setPanels(l, r, strip) {
  const c = appEl.classList; c.toggle('hide-l', !!l); c.toggle('hide-r', !!r); if (strip !== undefined) c.toggle('hide-strip', !!strip);
  try { store.set('panels', [!!l, !!r, c.contains('hide-strip')]); } catch (e) {}
  const bl = $('#b-pl'), br = $('#b-pr'); if (bl) bl.dataset.tip = (l ? 'Show' : 'Hide') + ' left panel'; if (br) br.dataset.tip = (r ? 'Show' : 'Hide') + ' right panel';
  requestAnimationFrame(() => { try { window.dispatchEvent(new Event('resize')); invalidate(1); schedule(); } catch (e) {} });
}
function togglePanels(withStrip) { const c = appEl.classList, any = !c.contains('hide-l') || !c.contains('hide-r') || (withStrip && !c.contains('hide-strip')); setPanels(any, any, withStrip ? any : undefined); }
$('#b-pl').onclick = () => setPanels(!appEl.classList.contains('hide-l'), appEl.classList.contains('hide-r'));
$('#b-pr').onclick = () => setPanels(appEl.classList.contains('hide-l'), !appEl.classList.contains('hide-r'));
{ let p = null; try { p = store.get('panels', null); } catch (e) {} if (Array.isArray(p)) setPanels(p[0], p[1], p[2]); }
let spaceDown = false, spaceAt = 0, spacePrev = false, hDown = 0, hPanned = false;   // spaceDown now means: H is held for panning
function setSplit(on) { endIntro(); S.splitOn = on; if (on) S.split = 0.5; $('#b-split').classList.toggle('on', on); if (!on && S.cmpSnap) { S.cmpSnap = null; snapKey = ''; renderSnaps(); } schedule(); }
function setBefore(on) { if (S.before === on) return; endIntro(); S.before = on; $('#b-before').classList.toggle('on', on);
  if (!reduceMotion && S.cur) { const r = viewRect(); if (on) wipeStart(r[0] + r[2] * 0.5, r[1] + r[3] * 0.5); else wipeEnd(); } schedule(); }
function setClip(on) { S.clip = on === true ? 3 : on || 0; $('#b-clip').classList.toggle('on', !!S.clip); schedule(); if (S.scopeDirty !== undefined) S.scopeDirty = true; }
window.addEventListener('keydown', e => {
  const t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  const mod = e.metaKey || e.ctrlKey, k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (document.querySelector('.dlg')) { if (e.key === 'Escape') closeDialog(); return; }
  if (document.querySelector('#cmpv,#pal')) return;
  if (libVisible()) { if (!typing && !mod && !e.altKey && k === 'g' && S.cur) { e.preventDefault(); closeLibrary(); return; } if (!typing) libKey(e); return; }
  if (e.key === 'Escape' && $('#reward')) { dropReward(); return; }
  if (!typing && !mod && e.key === '/') { e.preventDefault(); toggleClaude(); return; }
  if (!typing && !mod && (e.key === 'k' || e.key === 'K') && appEl.dataset.mode === 'simple') { e.preventDefault(); toggleClaude(); return; }   // in Pro, K stays the brush (the Lightroom key)
  if (e.key === 'Escape' && (askShown() || !$('#cap').hidden)) { askDismiss(); cap(null); if (S.claudeOpen) toggleClaude(false); return; }   // Escape puts every Claude surface away
  if (e.key === 'Escape' && S.claudeOpen && S.sample && !typing) { toggleClaude(false); return; }
  if (mod && k === 'z') { if (typing) return; e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && k === 'y') { if (typing) return; e.preventDefault(); redo(); return; }
  if (mod && (k === '0' || k === '1') && !typing) { e.preventDefault(); k === '0' ? zoomFit() : zoom100(); return; }
  if (mod && e.shiftKey && k === 'c') { e.preventDefault(); copySettings(); return; }
  if (mod && e.shiftKey && k === 'v') { e.preventDefault(); pasteSettings(); return; }
  if (typing || mod || e.altKey) return;
  if (e.key === 'Tab') { if (appEl.dataset.mode === 'pro' && !isPhone()) { e.preventDefault(); togglePanels(e.shiftKey); } return; }
  // Space: a tap toggles before/after, a hold shows the original only while held
  if (k === ' ') { e.preventDefault(); if (!e.repeat && !spaceAt) { spaceAt = performance.now(); spacePrev = S.before; setBefore(!S.before); } return; }
  // H: hold and drag to pan (as the middle button does); a quick tap still flips histogram and waveform
  if (k === 'h' && !e.shiftKey) { e.preventDefault(); if (!e.repeat && !hDown) { hDown = performance.now(); hPanned = false; } return; }
  if (k === '\\') { e.preventDefault(); setBefore(true); return; }
  if (e.repeat) return;
  const map = { v: () => setTool('view'), r: () => setTool(S.tool === 'crop' ? 'view' : 'crop'), w: () => setTool(S.tool === 'wb' ? 'view' : 'wb'), k: () => setTool(S.tool === 'brush' ? 'view' : 'brush'),
    m: () => setTool(e.shiftKey ? 'radial' : 'linear'), y: () => setSplit(!S.splitOn), j: () => setClip(S.clip ? 0 : 3), o: () => { S.overlay = !S.overlay; syncAll(); invalidate(1); },
    z: () => S.zoom == null ? zoom100(hover ? hover[0] : null, hover ? hover[1] : null) : zoomFit(), a: runAuto, e: () => openExport(),
    '[': () => { S.brush.size = clamp(S.brush.size - 2, 1, 60); buildToolbar2(); syncAll(); schedule(); }, ']': () => { S.brush.size = clamp(S.brush.size + 2, 1, 60); buildToolbar2(); syncAll(); schedule(); },
    x: () => { S.brush.erase = !S.brush.erase; buildToolbar2(); syncAll(); schedule(); }, '?': openKeys, '/': openKeys,
    c: () => setCull(!S.cull), n: () => { if (S.cull) { S.cullAdvance = !S.cullAdvance; store.set('cullAdvance', S.cullAdvance); syncCullBadge(); } }, t: () => setTool(S.tool === 'target' ? 'view' : 'target'), b: () => setTool(S.tool === 'paint' ? 'view' : 'paint'), g: () => openLibrary(),
    Escape: () => { if (S.cull) setCull(false); else if (S.tool !== 'view') setTool('view'); else if (S.splitOn) setSplit(false); },
    Enter: () => { if (S.tool === 'crop') setTool('view'); },
    ArrowLeft: () => stepPhoto(-1), ArrowRight: () => stepPhoto(1)
  };
  // culling in Develop, as in the library: 0-5 stars, P pick, X reject (brush erase while painting), U unflag, 6-9 colour labels
  if (S.cur && S.cur.lib && !(k === 'x' && S.tool === 'brush')) {
    const meta = { '0': m => { m.rating = 0; }, '1': m => { m.rating = 1; }, '2': m => { m.rating = 2; }, '3': m => { m.rating = 3; }, '4': m => { m.rating = 4; }, '5': m => { m.rating = 5; },
      p: m => { m.flag = 1; }, x: m => { m.flag = -1; }, u: m => { m.flag = 0; }, '6': m => { m.label = m.label === 'red' ? '' : 'red'; }, '7': m => { m.label = m.label === 'amber' ? '' : 'amber'; }, '8': m => { m.label = m.label === 'green' ? '' : 'green'; }, '9': m => { m.label = m.label === 'blue' ? '' : 'blue'; } };
    if (meta[k]) { e.preventDefault(); rateCur(meta[k], k); return; }
  }
  if (map[k]) { e.preventDefault(); map[k](); }
});
window.addEventListener('keyup', e => {
  if (e.key === ' ' && spaceAt) { const held = performance.now() - spaceAt; spaceAt = 0; if (held >= 300) setBefore(spacePrev); }
  if ((e.key === 'h' || e.key === 'H') && hDown) { const t = performance.now() - hDown; hDown = 0; spaceDown = false; if (!hPanned && t < 300) setScope(S.scope === 'hist' ? 'wave' : 'hist'); }
  if (e.key === '\\') setBefore(false); });
window.addEventListener('blur', () => { spaceDown = false; hDown = 0; if (spaceAt) { spaceAt = 0; setBefore(spacePrev); } setBefore(false); });
function stepPhoto(d) { const L = stripList(), i = L.indexOf(S.cur), j = i + d; if (i >= 0 && j >= 0 && j < L.length) openImg(L[j]); }
function rateCur(fn, k) {
  const img = S.cur; fn(img.lib); libSave(img); if (libVisible()) libTile(img);
  const m = img.lib, txt = /[0-5]/.test(k) ? (m.rating ? '\u2605'.repeat(m.rating) : 'No stars') : k === 'p' ? 'Pick' : k === 'x' ? 'Rejected' : k === 'u' ? 'Unflagged' : (m.label ? m.label[0].toUpperCase() + m.label.slice(1) + ' label' : 'No label');
  cullFlash(txt); syncCullBadge();
  if (S.cullAdvance && (/[1-5]/.test(k) || k === 'p' || k === 'x')) setTimeout(() => stepPhoto(1), 260);
}
function setScope(m) { S.scope = m; $('#scope-mode').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.m === m)); scopeDirty = true; schedule(); }
// ============================================================================
// Direct interactions on the photo: hold to compare (a liquid wipe), touch to
// adjust a tone or a colour, paint light and shadow, a 100% loupe, pan inertia,
// the develop-in animation and the shimmer when a look lands.
// ============================================================================
const spring = (s, target, dt, k, c) => { const a = k * (target - s.x) - c * s.v; s.v += a * dt; s.x += s.v * dt; return Math.abs(target - s.x) < 1e-3 && Math.abs(s.v) < 1e-3; };

// ---- hold to compare: the original flows in from under the finger --------------------------------
S.wipe = null;
// A press first opens a pool of the original (radius 0.28) that follows the finger; held for 700 ms it floods the frame.
function wipeFar(w) { const r = viewRect(), asp = r[2] / r[3], u = w.u, v = w.v; return Math.max(Math.hypot(u * asp, v), Math.hypot((1 - u) * asp, v), Math.hypot(u * asp, 1 - v), Math.hypot((1 - u) * asp, 1 - v)) + 0.04; }
function wipeStart(x, y, full) { // x, y: CSS px inside #view
  const r = viewRect(), u = (x - r[0]) / r[2], v = (y - r[1]) / r[3];
  if (!S.wipe) S.wipe = { s: { x: 0, v: 0 }, t0: performance.now() };
  Object.assign(S.wipe, { u, v, on: true, held: performance.now() }); S.wipe.target = full ? wipeFar(S.wipe) : 0.28;
  clearTimeout(S.wipe.ft); if (!full) S.wipe.ft = setTimeout(() => { if (S.wipe && S.wipe.on) { S.wipe.target = wipeFar(S.wipe); schedule(); } }, 700);
  if (reduceMotion) S.wipe.s.x = S.wipe.target; schedule();
}
function wipeMove(x, y) { if (!S.wipe) return; const r = viewRect(); S.wipe.u = (x - r[0]) / r[2]; S.wipe.v = (y - r[1]) / r[3]; schedule(); }
function wipeEnd() { if (!S.wipe) return; clearTimeout(S.wipe.ft); S.wipe.on = false; S.wipe.target = 0; if (reduceMotion) S.wipe = null; schedule(); }
function stepWipe(dt) {
  const w = S.wipe; if (!w) return false;
  const done = spring(w.s, w.target, dt, 220, 26);
  if (!w.on && (done || w.s.x <= 0.002)) { S.wipe = null; return false; }
  return !done || w.on;
}
const wipeUniform = () => S.wipe ? [S.wipe.u, S.wipe.v, Math.max(0, S.wipe.s.x), (performance.now() - S.wipe.t0) / 1000] : null;

// ---- touch to adjust ---------------------------------------------------------------------------------
function bandWeights(hd) { // same table and blend as the shader's colour mixer
  const w = new Array(8).fill(0);
  for (let i = 0; i < 8; i++) { const dd = ((hd - HSL_HUES[i] + 540) % 360) - 180, span = dd >= 0 ? (HSL_HUES[(i + 1) % 8] - HSL_HUES[i] + 360) % 360 : (HSL_HUES[i] - HSL_HUES[(i + 7) % 8] + 360) % 360; let t = clamp(1 - Math.abs(dd) / span, 0, 1); w[i] = t * t * (3 - 2 * t); }
  return w;
}
const isTouchMask = m => m.type === 'lum' && (m.touch || /^Tones near/.test(m.name));
function targetStart(x, y) {
  if (!S.cur || !S.cur.proxy) return null; const s = scr2src(x, y); if (s[0] < 0 || s[0] > 1 || s[1] < 0 || s[1] > 1) return null;
  const c = proxyColorAt(s); if (!c) return null; const lin = c.map(v => toLin(v / 255));
  if (S.targetMode === 'color') {
    const lab = oklab(lin[0], lin[1], lin[2]), C = Math.hypot(lab[1], lab[2]); let hd = Math.atan2(lab[2], lab[1]) * 180 / Math.PI; if (hd < 0) hd += 360;
    if (C < 0.022) { toast('That spot is nearly grey. Touch something with colour in it.', 2200); return null; }
    const w = bandWeights(hd), mx = Math.max(...w), bi = w.indexOf(mx);
    const g = { kind: 'target', mode: 'color', x0: x, y0: y, x, y, w: w.map(v => v / mx), h0: P.hsl.map(b => b.slice()), rgb: c, band: bi, hd, moved: false };
    g.ov = colorOverlay(w.map(v => v / mx)); S.touch = g; return g;
  }
  const Y = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2], lg = Math.pow(Y, 1 / 2.2) * 100;
  if (S.targetMode === 'curve') { // the parametric region under the finger: shadows, darks, lights or highlights
    const ks = ['pcSh', 'pcDa', 'pcLi', 'pcHi'], ri = lg < P.pcS1 ? 0 : lg < P.pcS2 ? 1 : lg < P.pcS3 ? 2 : 3;
    const g = { kind: 'target', mode: 'curve', x0: x, y0: y, x, y, k: ks[ri], v0: P[ks[ri]], lg, moved: false }; S.touch = g; return g; }
  let i = P.masks.findIndex(m => isTouchMask(m) && Math.abs((m.lo + m.hi) / 2 - lg) < 9), created = false;
  if (i < 0) {
    if (P.masks.length >= MAXM - 1) { const g = { kind: 'target', mode: 'global', x0: x, y0: y, x, y, e0: P.exposure, t0: P.temp, lg, moved: false }; S.touch = g; return g; }
    // a narrow band of tones, intersected with a soft circle around the press: the wall across the room is not the face under the finger
    const m = newMask('lum', { name: 'Tones near ' + Math.round(lg) + '%', lo: clamp(lg - 7, 0, 100), hi: clamp(lg + 7, 0, 100), smooth: 24, touch: true });
    const near = newMask('radial', { name: 'Near the press', c: [s[0], s[1]], r: [0.3, 0.3], feather: 85, op: 'int', touchPart: true });
    P.masks.push(m, near); i = P.masks.length - 2; created = true;
  }
  const m = P.masks[i]; S.sel = i; S.touchOv = true; syncAll(); invalidate(1);
  const g = { kind: 'target', mode: 'lum', m, x0: x, y0: y, x, y, e0: m.adj.exposure, t0: m.adj.temp, created, lg, moved: false }; S.touch = g; return g;
}
function targetMove(g, x, y) {
  const [vw, vh] = viewSize(); g.x = x; g.y = y; let dx = x - g.x0, dy = y - g.y0;
  if (!g.moved && Math.hypot(dx, dy) < 5) { schedule(); return; } g.moved = true;
  dx = Math.sign(dx) * Math.max(0, Math.abs(dx) - 4); dy = Math.sign(dy) * Math.max(0, Math.abs(dy) - 4);
  const ky = -dy / Math.max(220, vh * 0.42), kx = dx / Math.max(220, vw * 0.42);
  if (g.mode === 'color') {
    for (let i = 0; i < 8; i++) { const w = g.w[i]; if (w < 0.02) continue; const h = g.h0[i];
      if (S.colorTouch === 'l') P.hsl[i] = [h[0], h[1], clamp(Math.round(h[2] + ky * 90 * w), -100, 100)];
      else P.hsl[i] = [clamp(Math.round(h[0] + kx * 70 * w), -100, 100), clamp(Math.round(h[1] + ky * 90 * w), -100, 100), h[2]]; }
    invalidate(1);
  } else if (g.mode === 'curve') { P[g.k] = clamp(Math.round(g.v0 + ky * 120), -100, 100); invalidate(1); }
  else if (g.mode === 'lum') { g.m.adj.exposure = clamp(Math.round((g.e0 + ky * 1.8) * 100) / 100, -4, 4); g.m.adj.temp = clamp(Math.round(g.t0 + kx * 55), -100, 100); invalidate(1); }
  else { P.exposure = clamp(Math.round((g.e0 + ky * 1.5) * 100) / 100, -5, 5); P.temp = clamp(Math.round(g.t0 + kx * 50), -100, 100); invalidate(1); }
  syncAll(); schedule();
}
function targetEnd(g) {
  S.touch = null; S.touchOv = false; $('#readout').hidden = true;
  if (!g.moved) { if (g.mode === 'lum' && g.created) { P.masks.splice(P.masks.indexOf(g.m), 2); S.sel = P.masks.length - 1; syncAll(); } invalidate(1); return; }
  const lab = g.mode === 'color' ? HSL_BANDS[g.band] + 's ' + (S.colorTouch === 'l' ? 'luminance' : 'hue and saturation') : g.mode === 'curve' ? 'curve ' + NAMES[g.k].toLowerCase() : g.mode === 'lum' ? g.m.name : 'Exposure and warmth';
  invalidate(1); commit('Touch: ' + lab);
}
function readoutFor(g) {
  const ro = $('#readout'); ro.textContent = '';
  if (g.mode === 'color') { const i = el('i'); i.style.background = 'rgb(' + g.rgb.map(Math.round).join(',') + ')'; const b = el('span', null, HSL_BANDS[g.band] + 's'); ro.append(i, b);
    const h = P.hsl[g.band]; ro.appendChild(el('small', null, S.colorTouch === 'l' ? 'luminance ' + fmtS(h[2]) : 'hue ' + fmtS(h[0]) + '   sat ' + fmtS(h[1]))); }
  else if (g.mode === 'curve') { ro.append(el('span', null, 'Curve: ' + NAMES[g.k])); ro.appendChild(el('small', null, 'tone ' + Math.round(g.lg) + '%   ' + fmtS(P[g.k]))); }
  else if (g.mode === 'lum') { ro.append(el('span', null, g.m.name)); const e = g.m.adj.exposure, t = g.m.adj.temp; ro.appendChild(el('small', null, (e >= 0 ? '+' : '') + e.toFixed(2) + ' EV   ' + (t ? (t > 0 ? 'warmer ' : 'cooler ') + Math.abs(t) : 'neutral'))); }
  else { ro.append(el('span', null, 'Whole photo (' + MAXM + ' masks in use)')); ro.appendChild(el('small', null, (P.exposure >= 0 ? '+' : '') + P.exposure.toFixed(2) + ' EV   warmth ' + fmtS(P.temp))); }
  // beside the finger (not under it), and never under the top bar
  const [vw, vh] = viewSize(), vt = $('#view').getBoundingClientRect().top, tb = Math.max(8, ($('#top').getBoundingClientRect().bottom - vt) + 8);
  ro.hidden = false; const rw = ro.offsetWidth || 160, rh = ro.offsetHeight || 40, side = g.x + 56 + rw <= vw - 8 ? 1 : -1;
  ro.style.left = clamp(side > 0 ? g.x + 56 + rw / 2 : g.x - 56 - rw / 2, rw / 2 + 8, vw - rw / 2 - 8) + 'px'; ro.style.top = (clamp(g.y - rh / 2, tb, vh - rh - 8) + rh) + 'px';   // the box is drawn translate(-50%,-100%)
}
const fmtS = v => (v > 0 ? '+' : '') + Math.round(v);
// which pixels a colour touch moves: a small canvas in output space, drawn over the photo while held
function colorOverlay(w) {
  const img = S.cur, { px, w: pw, h: ph } = img.proxy, [ow, oh] = fullOut(), k = 220 / Math.max(ow, oh), W = Math.max(8, Math.round(ow * k)), H = Math.max(8, Math.round(oh * k));
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const x = cv.getContext('2d'), id = x.createImageData(W, H), M = Hcur();
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const s = m3ap(M, (i + 0.5) / W, (j + 0.5) / H); if (s[0] < 0 || s[0] > 1 || s[1] < 0 || s[1] > 1) continue;
    const q = (clamp(Math.floor(s[1] * ph), 0, ph - 1) * pw + clamp(Math.floor(s[0] * pw), 0, pw - 1)) * 4, l = oklab(toLin(px[q] / 255), toLin(px[q + 1] / 255), toLin(px[q + 2] / 255)), C = Math.hypot(l[1], l[2]);
    let hd = Math.atan2(l[2], l[1]) * 180 / Math.PI; if (hd < 0) hd += 360; const bw = bandWeights(hd); let a = 0; for (let b = 0; b < 8; b++) a += bw[b] * w[b];
    a *= clamp((C - 0.012) / 0.05, 0, 1); const o = (j * W + i) * 4; id.data[o] = 255; id.data[o + 1] = 250; id.data[o + 2] = 238; id.data[o + 3] = Math.round(clamp(a, 0, 1) * 255); }
  x.putImageData(id, 0, 0); return cv;
}
// ---- paint light and shadow ------------------------------------------------------------------------
function paintMask(mode) {
  let i = P.masks.findIndex(m => m.type === 'brush' && m.paint === mode);
  if (i < 0) { if (P.masks.length >= MAXM) { toast('A photo can carry ' + MAXM + ' masks. Delete one to paint.'); return -1; }
    const m = newMask('brush', { raster: new Uint8Array(MASK_RES * MASK_RES), name: mode === 'light' ? 'Painted light' : 'Painted shadow', paint: mode });
    if (mode === 'light') { m.adj.exposure = 0.6; m.adj.shadows = 10; } else { m.adj.exposure = -0.6; m.adj.highlights = -10; }
    P.masks.push(m); i = P.masks.length - 1; }
  return i;
}
function paintStamp(m, layer, s, pr) {
  const img = S.cur, rp = S.paint.size / 100 * Math.max(img.w, img.h) * 0.25, rx = rp / img.w * MASK_RES, ry = rp / img.h * MASK_RES, cx = s[0] * MASK_RES, cy = s[1] * MASK_RES;
  const x0 = clamp(Math.floor(cx - rx - 1), 0, MASK_RES - 1), x1 = clamp(Math.ceil(cx + rx + 1), 0, MASK_RES - 1), y0 = clamp(Math.floor(cy - ry - 1), 0, MASK_RES - 1), y1 = clamp(Math.ceil(cy + ry + 1), 0, MASK_RES - 1);
  if (x1 < x0 || y1 < y0) return; const flow = S.paint.flow / 100 * 0.32 * clamp(pr, 0.15, 1.4), d = m.raster, er = S.paint.erase;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const dd = Math.hypot((x + 0.5 - cx) / rx, (y + 0.5 - cy) / ry); if (dd >= 1) continue;
    let a = 1 - dd; a = a * a * (3 - 2 * a) * flow; const i = y * MASK_RES + x; d[i] = er ? d[i] * (1 - a) : d[i] + (255 - d[i]) * a; }
  E.setMaskLayer(layer, d, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
}
const pressureOf = e => e.pointerType === 'pen' ? (e.pressure || 0.5) * 1.2 : e.pointerType === 'touch' && e.pressure > 0 && e.pressure < 1 ? e.pressure * 1.3 : 0.75;
function paintStart(x, y, e) {
  if (!GL) return null; const i = paintMask(S.paint.mode); if (i < 0) return null;
  const m = P.masks[i]; m.raster = new Uint8Array(m.raster); uploaded[i] = null; syncMasks(S.cur, P); S.sel = i; S.paintOv = true;
  const s = scr2src(x, y); paintStamp(m, i, s, pressureOf(e)); invalidate(1); return { kind: 'paint', m, i, last: s, trail: [[x, y, performance.now()]] };
}
function paintMove(g, x, y, e) {
  const s = scr2src(x, y), l = g.last, rp = S.paint.size / 100 * Math.max(S.cur.w, S.cur.h) * 0.25, dx = (s[0] - l[0]) * S.cur.w, dy = (s[1] - l[1]) * S.cur.h, dist = Math.hypot(dx, dy), st = Math.max(1, rp * 0.25);
  g.trail.push([x, y, performance.now()]); if (g.trail.length > 60) g.trail.shift(); hover = [x, y];
  if (dist < st) { schedule(); return; } const n = Math.floor(dist / st), pr = pressureOf(e);
  for (let k = 1; k <= n; k++) { const t = k * st / dist; paintStamp(g.m, g.i, [l[0] + (s[0] - l[0]) * t, l[1] + (s[1] - l[1]) * t], pr); }
  g.last = [l[0] + (s[0] - l[0]) * n * st / dist, l[1] + (s[1] - l[1]) * n * st / dist]; invalidate(1);
}
function paintEnd(g) { S.paintOv = false; g.fade = performance.now(); S.trail = g; invalidate(1); commit(S.paint.erase ? 'Paint erased' : S.paint.mode === 'light' ? 'Painted light' : 'Painted shadow'); }

// ---- 100% loupe ------------------------------------------------------------------------------------------
const loupePipe = GL ? E.pipe() : null; let loupeCv = null;
function loupeAt(x, y) {
  if (!GL || !S.cur) return; const o = scr2out(x, y); if (o[0] < 0 || o[0] > 1 || o[1] < 0 || o[1] > 1) { S.loupe = null; return; }
  const R = Math.round(84 * DPR()) * 2, c = P.geo.crop, [fw, fh] = frameSize(S.cur, P.geo), fx = c[0] + o[0] * c[2], fy = c[1] + o[1] * c[3];
  const hw = R / 2 / fw, hh = R / 2 / fh, Pl = Object.assign({}, P, { geo: Object.assign({}, P.geo, { crop: [fx - hw, fy - hh, hw * 2, hh * 2] }), vignette: 0 });
  // longPx: the whole frame's long edge at this scale, so passes that reach a share of the frame (debanding) reach as far as in the view
  syncMasks(S.cur, P); renderWith(loupePipe, S.cur, Pl, R, R, 0, { scale: 1, sel: -1, seed: 0, longPx: Math.max(fw, fh) });
  const px = E.readFinal(loupePipe); lastPipeKey = ''; lutKey = '';
  if (!loupeCv) loupeCv = document.createElement('canvas'); loupeCv.width = R; loupeCv.height = R; const id = new ImageData(new Uint8ClampedArray(px.buffer), R, R); for (let i = 3; i < px.length; i += 4) px[i] = 255;
  loupeCv.getContext('2d').putImageData(id, 0, 0); S.loupe = { x, y }; invalidate(1);
}
// ---- light-up and shimmer -------------------------------------------------------------------------------
function lightUp() { if (reduceMotion) return; S.devIn = { t0: 0 }; schedule(); }
function shimmer() { if (reduceMotion) return; S.shim = { t0: 0 }; schedule(); }
function edgeGlow(maskIx, ms) { if (reduceMotion) return; S.glowSel = S.sel; S.sel = maskIx; S.glow = { t0: 0, ms: ms || 250 }; invalidate(1); }
// cubic-bezier(x1,y1,x2,y2) at time t, solved for x by Newton steps
function bez(x1, y1, x2, y2, t) { const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx, cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by; let u = t;
  for (let i = 0; i < 6; i++) { const x = ((ax * u + bx) * u + cx) * u - t, d = (3 * ax * u + 2 * bx) * u + cx; if (Math.abs(d) < 1e-6) break; u = clamp(u - x / d, 0, 1); } return ((ay * u + by) * u + cy) * u; }
function stepFx(ts) { // returns uniforms for the view pass and whether to keep animating
  const o = { again: false };
  // light-up: 700 ms, ease-in-out-quart; the frame brightens from black, highlights first and shadows last (the shader staggers by tone)
  if (S.devIn) { if (!S.devIn.t0) S.devIn.t0 = ts; const t = (ts - S.devIn.t0) / 700; if (t >= 1) S.devIn = null; else { o.devIn = t < 0.5 ? 8 * t ** 4 : 1 - Math.pow(-2 * t + 2, 4) / 2; o.again = true; } }
  // shimmer when a look lands: 380 ms, cubic-bezier(.2,.7,.2,1), with a 1.2 % "breath" of the print
  if (S.shim) { if (!S.shim.t0) S.shim.t0 = ts; const t = (ts - S.shim.t0) / 380; if (t >= 1) S.shim = null; else { const e = bez(0.2, 0.7, 0.2, 1, t); o.shim = -0.5 + e * 2.1; o.breath = 1 + 0.012 * Math.sin(Math.PI * Math.min(1, t * 1.1)); o.again = true; } }
  // edge glow of a mask that was just found: 250 ms of white along its outline
  if (S.glow) { if (!S.glow.t0) S.glow.t0 = ts; const t = (ts - S.glow.t0) / (S.glow.ms || 250); if (t >= 1) { S.glow = null; S.sel = S.glowSel == null ? S.sel : S.glowSel; } else { o.glow = Math.sin(Math.PI * t); o.again = true; } }
  return o;
}
// ---- pan and zoom inertia -----------------------------------------------------------------------------------
S.panV = null;
function stepInertia(dt) {
  const v = S.panV; if (!v || S.zoom == null) { S.panV = null; return false; }
  S.pan[0] += v[0] * dt * 1000; S.pan[1] += v[1] * dt * 1000; clampPan(); const k = Math.exp(-dt / 0.28); v[0] *= k; v[1] *= k;
  if (Math.hypot(v[0], v[1]) < 0.02) { S.panV = null; return false; } invalidate(2); return true;
}
function badge(t, ms) { const b = $('#badge'); b.textContent = t; b.classList.add('show'); clearTimeout(badge.t); badge.t = setTimeout(() => b.classList.remove('show'), ms || 700); }

// ---- drawn on the overlay ---------------------------------------------------------------------------------
function drawDirect() {
  const x = ovx, d = DPR(); x.save(); x.setTransform(d, 0, 0, d, 0, 0);
  drawFrameOverlay(x);
  const g = S.touch;
  if (g) {
    if (g.mode === 'color' && g.ov) { const r = viewRect(), pulse = 0.42 + 0.18 * Math.sin(performance.now() / 180); x.save(); x.globalAlpha = pulse; x.imageSmoothingEnabled = true; x.drawImage(g.ov, r[0], r[1], r[2], r[3]); x.restore(); }
    const t = performance.now(), rr = 30 + 6 * Math.sin(t / 220);
    x.lineWidth = 3; x.strokeStyle = 'rgba(0,0,0,.45)'; x.beginPath(); x.arc(g.x0, g.y0, rr, 0, 7); x.stroke();
    x.lineWidth = 1.5; x.strokeStyle = '#fff'; x.beginPath(); x.arc(g.x0, g.y0, rr, 0, 7); x.stroke();
    x.fillStyle = '#fff'; x.beginPath(); x.arc(g.x0, g.y0, 2.5, 0, 7); x.fill();
    if (g.moved) { x.setLineDash([3, 4]); x.strokeStyle = 'rgba(255,255,255,.7)'; x.lineWidth = 1; x.beginPath(); x.moveTo(g.x0, g.y0); x.lineTo(g.x, g.y); x.stroke(); x.setLineDash([]); x.beginPath(); x.arc(g.x, g.y, 5, 0, 7); x.stroke(); }
    readoutFor(g); schedule();
  }
  if (S.tool === 'paint' && hover && !(gest && gest.kind === 'paint' && coarse)) { const rp = S.paint.size / 100 * Math.max(S.cur.w, S.cur.h) * 0.25, r = viewRect();
    const R = Math.max(3, rp * r[2] / fullOut()[0]); x.strokeStyle = 'rgba(0,0,0,.55)'; x.lineWidth = 3; x.beginPath(); x.arc(hover[0], hover[1], R, 0, 7); x.stroke();
    x.strokeStyle = S.paint.mode === 'light' ? '#fff3dc' : '#bcd0ff'; x.lineWidth = 1.2; x.beginPath(); x.arc(hover[0], hover[1], R, 0, 7); x.stroke(); }
  const tr = S.trail || (gest && gest.kind === 'paint' ? gest : null);
  if (tr && tr.trail && tr.trail.length > 1) { const now = performance.now(), fade = tr.fade ? clamp(1 - (now - tr.fade) / 500, 0, 1) : 1;
    if (fade <= 0) S.trail = null; else { x.save(); x.globalCompositeOperation = 'lighter'; x.lineCap = 'round'; x.lineJoin = 'round';
      for (let i = 1; i < tr.trail.length; i++) { const a = tr.trail[i - 1], b = tr.trail[i], age = clamp(1 - (now - b[2]) / 700, 0, 1) * fade; if (age <= 0) continue;
        x.strokeStyle = S.paint.mode === 'light' ? 'rgba(255,226,170,' + (0.5 * age).toFixed(3) + ')' : 'rgba(120,160,255,' + (0.45 * age).toFixed(3) + ')'; x.lineWidth = 2 + 6 * age; x.beginPath(); x.moveTo(a[0], a[1]); x.lineTo(b[0], b[1]); x.stroke(); }
      x.restore(); schedule(); } }
  if (S.loupe && loupeCv) { const R = 84, lx = clamp(S.loupe.x - 70, R + 6, viewSize()[0] - R - 6), ly = clamp(S.loupe.y - 110, R + 6, viewSize()[1] - R - 6);
    x.save(); x.shadowColor = 'rgba(0,0,0,.6)'; x.shadowBlur = 18; x.fillStyle = '#000'; x.beginPath(); x.arc(lx, ly, R + 2, 0, 7); x.fill(); x.restore();
    x.save(); x.beginPath(); x.arc(lx, ly, R, 0, 7); x.clip(); x.imageSmoothingEnabled = false; x.drawImage(loupeCv, lx - R, ly - R, R * 2, R * 2); x.restore();
    x.strokeStyle = '#fff'; x.lineWidth = 2; x.beginPath(); x.arc(lx, ly, R, 0, 7); x.stroke();
    x.font = '600 10px ' + MONO_STACK; x.fillStyle = 'rgba(0,0,0,.65)'; x.fillRect(lx - 18, ly + R - 22, 36, 15); x.fillStyle = '#fff'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('100%', lx, ly + R - 14.5); }
  drawTiltGuide(x); drawSteer(x);
  x.restore();
}
function drawTiltGuide(x) {
  if (!(S.stool === 'fx' && S.sctl.fx === 'tilt' && P.tilt > 0)) return; const r = viewRect(), cy = r[1] + r[3] * P.tiltPos / 100, a = P.tiltAngle * Math.PI / 180, half = (0.04 + P.tiltWidth / 100 * 0.6) / 2 * r[3];
  x.save(); x.translate(r[0] + r[2] / 2, cy); x.rotate(a); x.setLineDash([6, 5]); x.strokeStyle = 'rgba(255,255,255,.7)'; x.lineWidth = 1;
  for (const s of [-1, 1]) { x.beginPath(); x.moveTo(-r[2], s * half); x.lineTo(r[2], s * half); x.stroke(); } x.setLineDash([]); x.fillStyle = '#fff'; x.beginPath(); x.arc(0, 0, 5, 0, 7); x.fill(); x.restore();
}

// ---- gesture dispatch, called from the photo's pointer handlers --------------------------------------
function directDown(e, x, y) {
  const simple = appEl.dataset.mode === 'simple';
  if (S.tool === 'layer') return layerDown(x, y);
  if (S.tool === 'target') { if (!GL) return { kind: 'none' }; return targetStart(x, y) || { kind: 'none' }; }
  if (S.tool === 'paint') return paintStart(x, y, e) || { kind: 'none' };
  if (S.tool === 'object') { const r = viewRect(), u = (x - r[0]) / r[2], v = (y - r[1]) / r[3]; if (u >= 0 && u <= 1 && v >= 0 && v <= 1) objectAt(u, v); return { kind: 'none' }; }
  if (S.tool === 'frame') { const h = [...textHits].reverse().find(t => x >= t.r[0] && x <= t.r[0] + t.r[2] && y >= t.r[1] && y <= t.r[1] + t.r[3]);
    if (h) { const f = frameOnScreen(), o = f ? f.o : viewRect(); S.textSel = h.i; S.fsub = 'text'; S.syncFrameSub && S.syncFrameSub(); syncAll(); return { kind: 'text', i: h.i, x0: x, y0: y, p0: [P.text[h.i].x, P.text[h.i].y], o, moved: false }; }
    if (S.textSel >= 0 && S.fsub === 'text') { S.textSel = -1; S.fsub = 'style'; S.syncFrameSub && S.syncFrameSub(); syncAll(); schedule(); } }
  if (S.tool === 'view' || S.tool === 'frame') {
    if (simple && S.stool === 'fx' && S.sctl.fx === 'tilt' && P.tilt > 0) return { kind: 'tilt', y0: y, x0: x, p0: P.tiltPos, moved: false };
    // a look is on: a drag steers it (sideways strength, up and down its mood); a still hold of 180 ms still compares
    if (simple && S.zoom == null && S.stool === 'looks' && P.look !== 'none' && !(S.cur && S.cur.kind === 'demo' && S.intro)) { const g = { kind: 'steerwait', x0: x, y0: y, x, y, t0: performance.now() }; g.t = setTimeout(() => { if (gest === g && Math.hypot(g.x - g.x0, g.y - g.y0) <= 8) { g.kind = 'wipe'; wipeStart(g.x, g.y); } }, 180); return g; }
    if (simple && S.zoom == null) { const g = { kind: 'wipewait', x0: x, y0: y, x, y }; g.t = setTimeout(() => { if (gest === g) { g.kind = 'wipe'; wipeStart(g.x, g.y); } }, 180); return g; }
    if (!simple && S.zoom == null && S.tool === 'view' && GL) { const g = { kind: 'hold', x0: x, y0: y, loupe: false }; g.t = setTimeout(() => { if (gest === g) { g.loupe = true; loupeAt(g.x0, g.y0); } }, 380); return g; }
  }
  return null;
}
function directMove(g, x, y, e) {
  if (!g) return false;
  if (g.kind === 'layer') { layerMove(g, x, y, e); return true; }
  switch (g.kind) {
    case 'wipe': wipeMove(x, y); return true;
    case 'wipewait': g.x = x; g.y = y; if (Math.hypot(x - g.x0, y - g.y0) > 10) { clearTimeout(g.t); g.kind = 'none'; } return true;
    case 'steerwait': g.x = x; g.y = y; if (Math.hypot(x - g.x0, y - g.y0) > 8) { clearTimeout(g.t); steerBegin(g); steerMove(g, x, y); } return true;
    case 'steer': steerMove(g, x, y); return true;
    case 'wipe2': return true;
    case 'target': targetMove(g, x, y); return true;
    case 'paint': paintMove(g, x, y, e); return true;
    case 'none': return true;
    case 'text': { const t = P.text[g.i]; if (!t) return true; g.moved = true; t.x = clamp(g.p0[0] + (x - g.x0) / g.o[2], 0.02, 0.98); t.y = clamp(g.p0[1] + (y - g.y0) / g.o[3], 0.03, 0.97);
      if (Math.abs(t.x - 0.5) < 0.012) t.x = 0.5; schedule(); return true; }
    case 'tilt': { const r = viewRect(); g.moved = true; P.tiltPos = clamp(Math.round(g.p0 + (y - g.y0) / r[3] * 100), 0, 100); invalidate(2); syncAll(); return true; }
    case 'hold': if (g.loupe) { loupeAt(x, y); g.x0 = x; g.y0 = y; } else if (Math.hypot(x - g.x0, y - g.y0) > 6) { clearTimeout(g.t); g.kind = 'none'; } return true;
  }
  return false;
}
function directUp(g) {
  if (!g) return false;
  if (g.kind === 'layer') { if (g.moved) commit('Layer ' + ({ move: 'moved', scale: 'scaled', rot: 'turned' })[g.h] + ': ' + g.L.name); return true; }
  switch (g.kind) {
    case 'wipe': case 'wipe2': wipeEnd(); return true;
    case 'wipewait': clearTimeout(g.t); return true;
    case 'steerwait': clearTimeout(g.t); steerTap(g); return true;
    case 'steer': steerEnd(g); return true;
    case 'target': targetEnd(g); return true;
    case 'paint': paintEnd(g); return true;
    case 'text': if (g.moved) commit('Text moved'); return true;
    case 'tilt': if (g.moved) commit('Focus line moved'); return true;
    case 'hold': clearTimeout(g.t); if (g.loupe) { S.loupe = null; invalidate(1); } return true;
    case 'none': return true;
  }
  return false;
}
// ============================================================================
// S1. Steerable looks. With a look on, a drag on the photo steers it: sideways is the strength, up and down is the
// look's mood (a second axis per family, MOODS in the model). A small pad follows the finger; a double tap resets.
// A still hold (180 ms) still compares with the original, and two fingers still pinch. The values are P.lookAmt and
// P.lookMood, so they travel in the recipe, share links and presets.
// ============================================================================
function steerBegin(g) {
  const [vw, vh] = viewSize(); g.kind = 'steer'; g.a0 = P.lookAmt; g.m0 = P.lookMood || 0; g.sx = Math.max(220, vw * 0.7); g.sy = Math.max(200, vh * 0.55);
  g.x0 = g.x; g.y0 = g.y;   // no jump: start from where the drag was recognised
  S.steer = { x: g.x, y: g.y, show: 1 }; cancelTweens && cancelTweens();
}
function steerMove(g, x, y) {
  const dx = x - g.x0, dy = y - g.y0;
  const a = clamp(Math.round(g.a0 + dx / g.sx * 100), 0, 100), m = clamp(Math.round(g.m0 - dy / g.sy * 200), -100, 100);
  // a soft detent at 70% strength and at mood 0
  P.lookAmt = Math.abs(a - LOOK_AMT0) <= 2 ? LOOK_AMT0 : a; P.lookMood = Math.abs(m) <= 4 ? 0 : m;
  S.steer = { x, y, show: 1 }; invalidate(1); syncAll(); schedule();
}
function steerEnd(g) {
  S.steer = null; schedule();
  if (P.lookAmt !== g.a0 || (P.lookMood || 0) !== g.m0) commit('Steer ' + lookById(P.look).name + ': ' + P.lookAmt + '%, ' + moodWord());
}
function moodWord() { const M = moodOf(lookById(P.look)), m = P.lookMood || 0; return m === 0 ? 'mood 0' : (m > 0 ? M.up : M.down).toLowerCase() + ' ' + Math.abs(m); }
function steerable() { return appEl.dataset.mode === 'simple' && S.zoom == null && S.stool === 'looks' && P.look !== 'none' && S.tool === 'view'; }
// a double tap on a steered look resets strength and mood (on an unsteered look it still zooms, as everywhere else)
function steerResetTap() {
  if (!steerable() || (P.lookAmt === LOOK_AMT0 && !P.lookMood)) return false;
  P.lookAmt = LOOK_AMT0; P.lookMood = 0; invalidate(1); syncAll(); commit('Steer reset'); hint('Back to ' + LOOK_AMT0 + '%, mood 0', 1200); return true;
}
function steerTap(g) {}
function topClear() { const t = $('#top'), v = viewEl.getBoundingClientRect(); if (!t) return 0; const r = t.getBoundingClientRect(); return Math.max(0, r.bottom - v.top); }
function drawSteer(x) {
  const st = S.steer; if (!st) return; const L = lookById(P.look), M = moodOf(L), [vw, vh] = viewSize();
  const W = 136, H = 140, top = topClear() + 8, px = clamp(st.x - W / 2, 8, vw - W - 8);
  let py = st.y - H - 26 - 46; if (py < top) py = st.y + 46; py = clamp(py, top, vh - H - 34);   // above the finger, or below it near the top bar
  x.save(); x.shadowColor = 'rgba(0,0,0,.45)'; x.shadowBlur = 18; x.fillStyle = 'rgba(14,14,14,.74)'; x.beginPath(); rrect(x, px, py, W, H + 26, 16); x.fill(); x.restore();
  x.save(); x.strokeStyle = 'rgba(255,255,255,.14)'; x.lineWidth = 1; const ix = px + 14, iy = py + 20, iw = W - 28, ih = H - 40;
  x.beginPath(); x.moveTo(ix + iw * LOOK_AMT0 / 100 + .5, iy); x.lineTo(ix + iw * LOOK_AMT0 / 100 + .5, iy + ih); x.moveTo(ix, iy + ih / 2 + .5); x.lineTo(ix + iw, iy + ih / 2 + .5); x.stroke();
  x.strokeStyle = 'rgba(255,255,255,.3)'; x.beginPath(); rrect(x, ix, iy, iw, ih, 8); x.stroke();
  const dx = ix + iw * P.lookAmt / 100, dy = iy + ih * (0.5 - (P.lookMood || 0) / 200);
  const gr = x.createRadialGradient(dx, dy, 0, dx, dy, 22); gr.addColorStop(0, 'rgba(255,255,255,.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = gr; x.beginPath(); x.arc(dx, dy, 22, 0, 7); x.fill();
  x.fillStyle = '#fff'; x.beginPath(); x.arc(dx, dy, 6, 0, 7); x.fill();
  x.font = '500 10px Inter, system-ui, sans-serif'; x.fillStyle = 'rgba(255,255,255,.62)'; x.textAlign = 'center'; x.textBaseline = 'top';
  x.fillText(M.up, px + W / 2, py + 5); x.fillText(M.down, px + W / 2, iy + ih + 5);
  x.font = '600 12px Inter, system-ui, sans-serif'; x.fillStyle = '#fff'; x.textBaseline = 'middle'; x.fillText(L.name + '  ' + P.lookAmt + '%', px + W / 2, py + H + 12);
  x.restore();
}
// the first time a look is on in Simple, say once that the photo itself steers it
syncers.push(() => { if (P.look !== 'none' && appEl.dataset.mode === 'simple' && S.stool === 'looks' && !S.intro && !$('#invite:not([hidden])') && !store.get('steerHint', false)) { store.set('steerHint', true); setTimeout(() => hint('Drag on the photo to steer the look: sideways strength, up and down ' + moodOf(lookById(P.look)).up.toLowerCase() + ' or ' + moodOf(lookById(P.look)).down.toLowerCase(), 3600), 900); } });
// ============================================================================
// Claude where a human editor would want a second pair of eyes, and the
// classical machinery under it that works without Claude:
//  - growRegion: edge-aware selection grown from seed points (geodesic
//    distance in OKLab, guided-filter edges). Claude supplies the seeds from a
//    small rendition ("the red car"), or you tap the object yourself.
//  - lookTransfer: the grade of a reference photo, measured statistically and
//    written into the recipe (curve, grading wheels, colour mixer, grain).
//  - critique cards, culling, alt text and captions, preset names.
// Every call: an explicit tap, said on screen when an image goes, no retries.
// ============================================================================
const CL = { cool: 0, busy: false };
const claudeOK = () => !!S.sample;
function syncClaudeUI() { document.querySelectorAll('[data-claude]').forEach(e => { e.hidden = !S.sample; });
  const b = $('#b-claude'); if (b) { b.querySelector('span').textContent = S.sample ? 'Claude' : 'Fix it'; b.title = S.sample ? 'Claude: fix it, versions, ideas, or ask (/)' : 'Fix it: an automatic edit worked out here, without Claude'; b.setAttribute('aria-label', S.sample ? 'Claude' : 'Fix it (automatic, without Claude)'); } }
const CL_ERR = {
  rate_limited: 'Claude is busy for this view. Give it a moment, then try again.',
  refused: 'Claude would not do that one.',
  prompt_too_large: 'That was too much to send in one go.',
  image_rejected: 'That image could not be sent.',
  images_unavailable: 'This view cannot send images to Claude.',
  invalid_json: 'Claude’s answer was not usable. Try again.',
  session_expired: 'Your Claude session has expired. Reload to sign in again.',
  empty_completion: 'Claude sent an empty answer. Try again.',
  upstream_error: 'Claude is not answering right now. Try again in a moment.'
};
// one guarded call: limits check for images, a cool-down after rate limits, absence handled once
async function claudeJSON(prompt, o) {
  o = o || {}; if (!S.sample) throw { code: 'not_granted' };
  if (Date.now() < CL.cool) throw { code: 'rate_limited', soft: true };
  const sample = S.sample, opts = { signal: o.signal };
  if (o.tier) opts.modelTier = o.tier;
  if (o.images) {
    let lim = null; try { lim = await sample.limits(); } catch (e) {}
    if (!lim || !lim.images) throw { code: 'images_unavailable' };
    const n = Math.max(1, lim.images.maxCount || 1); opts.images = Array.isArray(o.images) ? o.images.slice(0, n) : o.images;
  }
  if (o.onText) opts.onText = o.onText;
  try { return await sample.json(prompt, opts); }
  catch (e) {
    const code = e && e.code;
    if (['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'].includes(code)) { S.sample = null; showAsk(false); syncClaudeUI(); toast('Claude is not available here. Everything else still works.', 3400); }
    if (code === 'rate_limited') CL.cool = Date.now() + 20000;
    throw e;
  }
}
const clMsg = e => (e && e.code === 'cancelled') ? 'Stopped.' : (CL_ERR[e && e.code] || CL_ERR.upstream_error);
const sendNote = long => 'A ' + long + ' px copy of this photo is sent to Claude. The original stays on this device.';
const P1000 = v => clamp(Number(v) / 1000, 0, 1);

// ---- edge-aware region growing ---------------------------------------------------------------------
function sourcePixels(img, long) {
  const s = long / Math.max(img.w, img.h), w = Math.max(16, Math.round(img.w * s)), h = Math.max(16, Math.round(img.h * s));
  if (GL && img.src) return { px: E.readSource(img.src, w, h), w, h };
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img.bitmap, 0, 0, w, h);
  return { px: x.getImageData(0, 0, w, h).data, w, h };
}
// output uv (what you see) -> source uv (what the mask grid covers)
function outToSrc(u, v) { const M = geoMatrix(S.cur, P.geo); const s = m3ap(M, u, v); return [clamp(s[0], 0, 1), clamp(s[1], 0, 1)]; }
function geodesic(cost, w, h, seeds, block) {
  // Dijkstra with an indexed binary heap (decrease-key), so the heap never holds more than one entry per pixel
  const n = w * h, D = new Float32Array(n).fill(1e9), H = new Int32Array(n), pos = new Int32Array(n).fill(-1); let hn = 0;
  const sw = (a, b) => { const t = H[a]; H[a] = H[b]; H[b] = t; pos[H[a]] = a; pos[H[b]] = b; };
  const up = k => { while (k > 0) { const p = (k - 1) >> 1; if (D[H[p]] <= D[H[k]]) break; sw(p, k); k = p; } };
  const down = k => { for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < hn && D[H[l]] < D[H[m]]) m = l; if (r < hn && D[H[r]] < D[H[m]]) m = r; if (m === k) break; sw(m, k); k = m; } };
  const set = (i, d) => { D[i] = d; if (pos[i] < 0) { H[hn] = i; pos[i] = hn; up(hn++); } else up(pos[i]); };
  for (const i of seeds) if (i >= 0 && i < n && !(block && block[i]) && D[i] > 0) set(i, 0);
  while (hn > 0) {
    const i = H[0]; hn--; pos[i] = -2; if (hn > 0) { H[0] = H[hn]; pos[H[0]] = 0; down(0); }
    const d = D[i], x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i + w < n ? i + w : -1]) {
      if (j < 0 || pos[j] === -2 || (block && block[j])) continue; const nd = d + 0.5 * (cost[i] + cost[j]); if (nd < D[j]) set(j, nd);
    }
  }
  return D;
}
// fg / bg: [[u,v]] source uv; boxes: [[u0,v0,u1,v1]] source uv. Returns {q (soft 0..1 grid), Df, w, h, cover}
function growRegion(img, fg, bg, boxes) {
  const { px, w, h } = sourcePixels(img, 420), n = w * h;
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n), Y = new Float32Array(n);
  for (let i = 0; i < n; i++) { const r = toLin(px[i * 4] / 255), g = toLin(px[i * 4 + 1] / 255), b = toLin(px[i * 4 + 2] / 255), o = oklab(r, g, b); L[i] = o[0]; A[i] = o[1] * 1.6; B[i] = o[2] * 1.6; Y[i] = px[i * 4 + 1] / 255; }
  // a local edge strength per pixel: big colour steps are expensive to cross
  const cost = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, r = x < w - 1 ? i + 1 : i, d = y < h - 1 ? i + w : i;
    const g1 = Math.hypot(L[r] - L[i], A[r] - A[i], B[r] - B[i]), g2 = Math.hypot(L[d] - L[i], A[d] - A[i], B[d] - B[i]), g = Math.max(g1, g2);
    cost[i] = 0.004 + g * 1.2 + g * g * 60;
  }
  const idx = ([u, v]) => clamp(Math.round(v * (h - 1)), 0, h - 1) * w + clamp(Math.round(u * (w - 1)), 0, w - 1);
  let block = null;
  const fgS = fg.map(idx), bgS = bg.map(idx);
  if (boxes && boxes.length) {
    // everything well outside the boxes is background; the ring just outside them seeds it
    block = new Uint8Array(n).fill(1);
    for (const [u0, v0, u1, v1] of boxes) { const mx = (u1 - u0) * 0.06 + 0.01, my = (v1 - v0) * 0.06 + 0.01, x0 = clamp(Math.floor((u0 - mx) * w), 0, w - 1), x1 = clamp(Math.ceil((u1 + mx) * w), 0, w - 1), y0 = clamp(Math.floor((v0 - my) * h), 0, h - 1), y1 = clamp(Math.ceil((v1 + my) * h), 0, h - 1);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) block[y * w + x] = 0;
      for (const [cu, cv] of [[(u0 + u1) / 2, (v0 + v1) / 2], [u0 + (u1 - u0) * 0.35, (v0 + v1) / 2], [u0 + (u1 - u0) * 0.65, (v0 + v1) / 2], [(u0 + u1) / 2, v0 + (v1 - v0) * 0.35], [(u0 + u1) / 2, v0 + (v1 - v0) * 0.65]]) if (!fg.length) fgS.push(idx([cu, cv])); }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (block[i]) continue; const edge = (x > 0 && block[i - 1]) || (x < w - 1 && block[i + 1]) || (y > 0 && block[i - w]) || (y < h - 1 && block[i + w]) || x === 0 || y === 0 || x === w - 1 || y === h - 1; if (edge) bgS.push(i); }
  }
  if (!bgS.length) { // no background hint: the frame's border, away from the seeds
    const far = i => fg.every(([u, v]) => Math.hypot((i % w) / w - u, Math.floor(i / w) / h - v) > 0.18);
    for (let x = 0; x < w; x += 3) { if (far(x)) bgS.push(x); if (far((h - 1) * w + x)) bgS.push((h - 1) * w + x); }
    for (let y = 0; y < h; y += 3) { if (far(y * w)) bgS.push(y * w); if (far(y * w + w - 1)) bgS.push(y * w + w - 1); }
  }
  const Df = geodesic(cost, w, h, fgS, block), Db = geodesic(cost, w, h, bgS, null);
  const g = new Float32Array(n); let cov = 0;
  for (let i = 0; i < n; i++) { const a = Df[i], b = Db[i]; const p = (block && block[i]) ? 0 : b / (a + b + 1e-6); g[i] = clamp((p - 0.42) / 0.16, 0, 1); }
  const hard = new Uint8Array(n); for (let i = 0; i < n; i++) hard[i] = g[i] > 0.5 ? 1 : 0;
  keepLargest(hard, w, h); for (let i = 0; i < n; i++) if (!hard[i]) g[i] *= 0.15;
  const q = finishMask(Y, g, w, h, { feather: 8 });
  for (let i = 0; i < n; i++) cov += q[i];
  let mx = 0; for (let i = 0; i < n; i++) if (q[i] > 0.5 && Df[i] < 1e8 && Df[i] > mx) mx = Df[i];
  return { q, Df, w, h, cover: cov / n, maxD: mx || 1 };
}
// show it growing out from the seeds, then settle; the mask is a brush mask so it can be refined by hand
function placeGrown(r, name, adj) {
  if (P.masks.length >= MAXM) { toast('A photo can carry ' + MAXM + ' masks. Delete one to add another.'); return null; }
  const m = newMask('brush', { name: String(name || 'Selection').slice(0, 40), raster: new Uint8Array(MASK_RES * MASK_RES) }); m.grown = true;
  if (adj) Object.assign(m.adj, adj);
  P.masks.push(m); const ix = P.masks.length - 1; S.sel = ix; S.overlay = true; syncAll();
  const frames = reduceMotion ? [1] : [0.12, 0.26, 0.42, 0.6, 0.8, 1], q = r.q, D = r.Df, tmp = new Float32Array(q.length);
  return new Promise(res => {
    let k = 0; const step = () => {
      const t = frames[k], lim = r.maxD * t * 1.02, soft = r.maxD * 0.08;
      for (let i = 0; i < q.length; i++) tmp[i] = t >= 1 ? q[i] : q[i] * clamp((lim - D[i]) / soft + 1, 0, 1);
      m.raster = upsampleMask(tmp, r.w, r.h); uploaded[ix] = null; invalidate(1); S.glowSel = null; S.sel = ix; S.glow = { t0: 0, ms: 520 };   // the selection grows as a glowing edge
      if (++k < frames.length) setTimeout(step, 70); else { if (GL && typeof refineRaster === 'function') { m.raster = refineRaster(S.cur, m.raster); m.base = m.raster; m.refined = true; m.edgeShift = 0; m.edgeFeather = 0; uploaded[ix] = null; invalidate(1); } commit('Select: ' + m.name); res(m); }
    };
    step();
  });
}
// tap an object (no Claude): one seed where you tap, the border as background
function objectAt(u, v) {
  if (!GL) return; const s = outToSrc(u, v), r = growRegion(S.cur, [s], [], null);
  if (r.cover < 0.004 || r.cover > 0.92) { toast('Could not find a clear object there. Try the middle of it.'); return; }
  placeGrown(r, 'Object').then(() => toast('Selected ' + Math.round(r.cover * 100) + '% of the frame. Paint or erase to refine it.', 2800));
  setTool('view');
}
// select by description: Claude looks at a 512 px rendition and returns boxes and points on it
async function selectByDescription(desc, ui) {
  desc = String(desc || '').trim().slice(0, 120); if (!desc || !S.cur || !GL) return null;
  const say = t => { if (ui) ui(t); };
  say('Looking for ' + desc + '…  ' + sendNote(512));
  let data; const [ow, oh] = outSize(S.cur, P.geo);
  try {
    const blob = await renditionBlob(512);
    data = await claudeJSON('You help a photo editor make a selection mask. The attached image is a ' + ow + ' x ' + oh + ' photo. Select: "' + desc + '".\n'
      + 'Reply with only JSON: {"found": true or false, "label": "two or three words naming what you selected", "boxes": [[x0, y0, x1, y1]], "inside": [[x, y]], "outside": [[x, y]], "polygon": [[x, y]]}. polygon is optional: an outline of the main instance, 6 to 24 points.\n'
      + 'Coordinates are 0..1000 across the width and down the height, origin top-left. boxes: a tight box around each instance (at most 4). inside: 3 to 8 points clearly on the thing, spread over its parts. outside: 2 to 6 points just beside it that are NOT part of it. If it is not in the photo, found is false and the lists are empty.', { images: blob });
  } catch (e) { say(clMsg(e)); return null; }
  if (!data || typeof data !== 'object' || data.found === false) { say('Claude did not find ' + desc + ' in this photo.'); return null; }
  const pts = a => (Array.isArray(a) ? a : []).filter(p => Array.isArray(p) && p.length >= 2 && p.every(v => Number.isFinite(Number(v)))).slice(0, 10).map(p => outToSrc(P1000(p[0]), P1000(p[1])));
  const boxes = (Array.isArray(data.boxes) ? data.boxes : []).filter(b => Array.isArray(b) && b.length >= 4 && b.every(v => Number.isFinite(Number(v)))).slice(0, 4).map(b => {
    const a = outToSrc(P1000(Math.min(b[0], b[2])), P1000(Math.min(b[1], b[3]))), c = outToSrc(P1000(Math.max(b[0], b[2])), P1000(Math.max(b[1], b[3])));
    return [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.max(a[0], c[0]), Math.max(a[1], c[1])]; }).filter(b => b[2] - b[0] > 0.004 && b[3] - b[1] > 0.004);
  const fg = pts(data.inside), bg = pts(data.outside);
  // an outline, when given: its box bounds the growth and points well inside it seed it
  const poly = (Array.isArray(data.polygon) ? data.polygon : []).filter(p => Array.isArray(p) && p.length >= 2 && p.every(v => Number.isFinite(Number(v)))).slice(0, 40).map(p => outToSrc(P1000(p[0]), P1000(p[1])));
  if (poly.length >= 3) {
    const xs = poly.map(p => p[0]), ys = poly.map(p => p[1]), bx = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; if (bx[2] - bx[0] > 0.004 && bx[3] - bx[1] > 0.004 && boxes.length < 4) boxes.push(bx);
    const inside = (u, v) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > v) !== (yj > v) && u < (xj - xi) * (v - yi) / (yj - yi + 1e-9) + xi) c = !c; } return c; };
    for (let k = 0; k < 64 && fg.length < 12; k++) { const u = bx[0] + (bx[2] - bx[0]) * ((k % 8) + 0.5) / 8, v = bx[1] + (bx[3] - bx[1]) * (Math.floor(k / 8) + 0.5) / 8; if (inside(u, v) && [[0.02, 0], [-0.02, 0], [0, 0.02], [0, -0.02]].every(([du, dv]) => inside(u + du, v + dv))) fg.push([u, v]); }
  }
  if (!fg.length && !boxes.length) { say('Claude’s answer had no usable points.'); return null; }
  const r = growRegion(S.cur, fg, bg, boxes);
  if (r.cover < 0.002) { say('The selection came out empty. Try describing it differently.'); return null; }
  const label = typeof data.label === 'string' && data.label.trim() ? data.label.trim().slice(0, 32) : desc.slice(0, 32);
  const m = await placeGrown(r, label.charAt(0).toUpperCase() + label.slice(1));
  say('Selected ' + label + ' (' + Math.round(r.cover * 100) + '% of the frame). Its sliders are below; paint or erase to refine.');
  __last.select = { desc, label, cover: r.cover, boxes: boxes.length, inside: fg.length, outside: bg.length, polygon: poly.length, refined: !!m && !!m.refined };
  return m;
}

// ---- look from a reference photo --------------------------------------------------------------------
function zoneStats(px, w, h) {
  const n = w * h, Ls = new Float32Array(n), As = new Float32Array(n), Bs = new Float32Array(n), Ys = new Float32Array(n); let C = 0;
  for (let i = 0; i < n; i++) { const r = toLin(px[i * 4] / 255), g = toLin(px[i * 4 + 1] / 255), b = toLin(px[i * 4 + 2] / 255), o = oklab(r, g, b); Ls[i] = o[0]; As[i] = o[1]; Bs[i] = o[2]; C += Math.hypot(o[1], o[2]); Ys[i] = (0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) / 255; }
  const ys = Float32Array.from(Ys).sort(), pc = q => ys[Math.min(n - 1, Math.floor(q * n))];
  const ls = Float32Array.from(Ls).sort(), t1 = ls[Math.floor(n / 3)], t2 = ls[Math.floor(2 * n / 3)];
  const z = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < n; i++) { const k = Ls[i] < t1 ? 0 : Ls[i] < t2 ? 1 : 2; z[k][0] += As[i]; z[k][1] += Bs[i]; z[k][2]++; }
  const zones = z.map(v => [v[0] / Math.max(1, v[2]), v[1] / Math.max(1, v[2])]);
  // hue bands: mean hue and chroma of the clearly coloured pixels in each band
  const bands = HSL_HUES.map(() => ({ x: 0, y: 0, c: 0, n: 0 }));
  for (let i = 0; i < n; i++) { const c = Math.hypot(As[i], Bs[i]); if (c < 0.035) continue; const hd = (Math.atan2(Bs[i], As[i]) * 180 / Math.PI + 360) % 360, wts = bandWeights(hd); let bi = 0; for (let k = 1; k < 8; k++) if (wts[k] > wts[bi]) bi = k; const b = bands[bi]; b.x += As[i] / c; b.y += Bs[i] / c; b.c += c; b.n++; }
  // noise: residual against a 3x3 mean on flat areas
  let ns = 0, nn = 0; for (let y = 1; y < h - 1; y += 2) for (let x = 1; x < w - 1; x += 2) { const i = y * w + x; let m = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) m += Ys[i + dy * w + dx]; m /= 9; const gx = Math.abs(Ys[i + 1] - Ys[i - 1]) + Math.abs(Ys[i + w] - Ys[i - w]); if (gx < 0.05) { ns += Math.abs(Ys[i] - m); nn++; } }
  // vignette: corners against the centre
  let cc = 0, cn = 0, ce = 0, cen = 0; for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) { const dx = (x / w - 0.5) * 2, dy = (y / h - 0.5) * 2, r = Math.hypot(dx, dy); const v = Ys[y * w + x]; if (r > 1.15) { cc += v; cn++; } else if (r < 0.5) { ce += v; cen++; } }
  return { pct: [0.01, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99].map(pc), zones, chroma: C / n, bands: bands.map(b => b.n > n * 0.015 ? { hue: (Math.atan2(b.y, b.x) * 180 / Math.PI + 360) % 360, c: b.c / b.n } : null), noise: nn ? ns / nn : 0, vig: cn && cen ? (cc / cn) / Math.max(0.02, ce / cen) : 1 };
}
async function statsOfBlob(blob, long) { const b = await createImageBitmap(blob), c = smallCanvas(b, b.width, b.height, long || 320), x = c.getContext('2d', { willReadFrequently: true }); if (b.close) b.close(); return { st: zoneStats(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height), canvas: c }; }
// turn the difference between two photos' statistics into a recipe (develop keys only)
function lookTransfer(ref, tgt) {
  const d = {}, k = 0.85, rp = ref.pct, tp = tgt.pct;
  // tone: map the photo's luminance percentiles onto the reference's
  const pts = [[0, clamp((rp[0] - tp[0]) * k, 0, 0.22)]];
  for (const j of [2, 3, 4]) { const x = clamp(tp[j], 0.06, 0.94), y = clamp(x + (rp[j] - tp[j]) * k, 0.03, 0.97); if (x - pts[pts.length - 1][0] > 0.08) pts.push([+x.toFixed(3), +y.toFixed(3)]); }
  pts.push([1, clamp(1 - (tp[6] - rp[6]) * k, 0.78, 1)]);
  for (let i = 1; i < pts.length; i++) pts[i][1] = Math.max(pts[i][1], pts[i - 1][1] + 0.02);
  d.curve = { rgb: pts.map(p => [+p[0].toFixed(3), +clamp(p[1], 0, 1).toFixed(3)]), r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] };
  // colour: per-zone shift in OKLab a/b becomes the three grading wheels
  const z = ['sh', 'mid', 'hi'], grade = { sh: [0, 0, 0], mid: [0, 0, 0], hi: [0, 0, 0], blend: 55, balance: 0 };
  z.forEach((zz, i) => { const da = ref.zones[i][0] - tgt.zones[i][0], db = ref.zones[i][1] - tgt.zones[i][1], m = Math.hypot(da, db); if (m < 0.002) return; grade[zz] = [Math.round((Math.atan2(db, da) * 180 / Math.PI + 360) % 360), Math.round(clamp(m / 0.085 * 100 * 1.25, 0, 60)), 0]; });
  d.grade = grade;
  // saturation, and full mono when the reference has no colour at all
  const ratio = ref.chroma / Math.max(0.004, tgt.chroma);
  d.saturation = ref.chroma < 0.012 ? -100 : Math.round(clamp((ratio - 1) * 70, -80, 45)); d.vibrance = 0;
  // colour mixer: where both photos have a band, bend its hue and saturation towards the reference
  d.hsl = HSL_HUES.map((_, i) => { const a = ref.bands[i], b = tgt.bands[i]; if (!a || !b || d.saturation === -100) return [0, 0, 0]; const dh = ((a.hue - b.hue + 540) % 360) - 180; return [Math.round(clamp(dh / 36 * 100 * 0.6, -45, 45)), Math.round(clamp((a.c / b.c / Math.max(0.3, ratio) - 1) * 50, -50, 40)), 0]; });
  d.grain = Math.round(clamp((ref.noise - tgt.noise - 0.004) / 0.018 * 55, 0, 60)); d.grainSize = 30; d.grainRough = 50;
  d.vignette = Math.round(clamp((ref.vig - tgt.vig) * 140, -45, 10));
  d.look = 'none'; d.lookAmt = 100;
  return d;
}
async function applyReference(file, ui) {
  const say = t => { if (ui) ui(t); };
  if (!S.cur || !S.cur.proxy && !S.cur.stats) return null;
  let ref; try { ref = await statsOfBlob(file, 360); } catch (e) { say('That file could not be read as a photo.'); return null; }
  const pr = S.cur.proxy; if (!pr) { say('Open the photo first.'); return null; }
  const tgt = zoneStats(pr.px, pr.w, pr.h), d = lookTransfer(ref.st, tgt);
  const base = {}; for (const k of DEVELOP_KEYS) base[k] = typeof DEF[k] === 'object' ? JSON.parse(JSON.stringify(DEF[k])) : DEF[k];
  cancelTweens(); const t = sanitizeRecipe(Object.assign(base, d), P); for (const k of DEVELOP_KEYS) P[k] = typeof t[k] === 'object' ? JSON.parse(JSON.stringify(t[k])) : t[k];
  syncAll(); invalidate(0); commit('Look from a reference'); shimmer();
  __last.reference = { recipe: d };
  return { recipe: d, refCanvas: ref.canvas, ref: ref.st };
}
// Claude names and describes the look (or a plain fallback name without Claude)
async function nameLook(refCanvas, d) {
  const fallback = () => { const warm = d.grade.mid[1] > 6 && (d.grade.mid[0] < 110 || d.grade.mid[0] > 320), cool = d.grade.mid[1] > 6 && d.grade.mid[0] > 160 && d.grade.mid[0] < 290, faded = d.curve.rgb[0][1] > 0.05; return { name: (d.saturation === -100 ? 'Mono' : warm ? 'Warm' : cool ? 'Cool' : 'Matched') + (faded ? ' matte' : '') + ' look', description: '' }; };
  if (!S.sample) return fallback();
  try {
    const blob = await blobOf(refCanvas, 0.85), sum = JSON.stringify({ tone_curve: d.curve.rgb, grading: d.grade, saturation: d.saturation, grain: d.grain, vignette: d.vignette });
    const r = await claudeJSON('The attached image is a reference photo whose colour grade a person wants to save as a preset. The editor measured this grade from it: ' + sum + '.\nName the look like a colour grade (2 to 3 words, evocative, no brand names, no quotes) and describe it in one sentence of at most 18 words, about light and colour, not the subject.\nReply with only JSON: {"name": "...", "description": "..."}', { images: blob, tier: 'quick' });
    const name = r && typeof r.name === 'string' ? r.name.replace(/["<>]/g, '').trim().slice(0, 32) : ''; const desc = r && typeof r.description === 'string' ? r.description.trim().slice(0, 160) : '';
    return name ? { name, description: desc, byClaude: true } : fallback();
  } catch (e) { return Object.assign(fallback(), { err: clMsg(e) }); }
}
function pickFile(cb) { const i = el('input'); i.type = 'file'; i.accept = 'image/*'; i.hidden = true; i.onchange = () => { const f = i.files && i.files[0]; i.remove(); if (f) cb(f); }; appEl.appendChild(i); i.click(); }
function openReference() {
  if (!S.cur) return;
  pickFile(async f => {
    const b = el('div', 'refd'), msg = el('p', 'note', 'Measuring the reference…'), row = el('div', 'refrow'), cvHost = el('div', 'refimg');
    const nm = el('input', 'tin'); nm.maxLength = 32; nm.placeholder = 'Name this look'; nm.id = 'ref-name';
    const desc = el('p', 'refdesc'); b.append(row, msg, nm, desc); row.append(cvHost, el('div', 'refarrow', '→'), el('div', 'refme', 'your photo, now graded the same way'));
    const ft = el('div', 'ft'), save = el('button', 'btn pri', 'Save as preset'); save.type = 'button'; save.id = 'ref-save'; save.disabled = true;
    const undoB = el('button', 'btn ln', 'Undo'); undoB.type = 'button'; ft.append(undoB, save);
    openDialog('Look from a reference', b, ft);
    const hi0 = S.cur.hi, r = await applyReference(f, t => { msg.textContent = t; });
    if (!r) return;
    r.refCanvas.style.cssText = 'width:100%;height:auto;display:block;border-radius:4px'; cvHost.appendChild(r.refCanvas);
    msg.textContent = 'Tone curve, grading wheels, colour mixer, grain and vignette were measured from the reference and set here.' + (S.sample ? ' Asking Claude to name it… (the small reference image is sent; your photo is not)' : '');
    undoB.onclick = () => { goHist(hi0); closeDialog(); };
    const n = await nameLook(r.refCanvas, r.recipe); nm.value = n.name; desc.textContent = n.description || ''; save.disabled = false;
    msg.textContent = 'Tone curve, grading wheels, colour mixer, grain and vignette were measured from the reference and set here.' + (n.byClaude ? ' Named by Claude.' : n.err ? ' ' + n.err : '');
    save.onclick = () => { const d = recipeDiff(P); delete d.geo; delete d.masks; delete d.spots; delete d.frame; delete d.text; S.presets.push({ name: nm.value.trim() || n.name, P: d, group: 'From references', note: n.description || '' }); store.set('presets', S.presets); renderPresets(); closeDialog(); toast('Saved: ' + (nm.value.trim() || n.name)); };
  });
}

// ---- critique: two or three concrete suggestions, each a one-tap card ----------------------------------
async function critique(host) {
  if (!S.sample || CL.busy) return; CL.busy = true;
  host.hidden = false; host.textContent = ''; const st = el('div', 'crit-st', 'Claude is looking…'); const pv = el('div', 'crit-pv', sendNote(640)); host.append(st, pv);
  const ctl = new AbortController(); const stop = el('button', 'chip', 'Stop'); stop.type = 'button'; stop.onclick = () => ctl.abort(); host.appendChild(stop);
  try {
    const blob = await renditionBlob(640);
    const data = await claudeJSON('You are a picky photo editor giving notes on the attached photo as it is edited now. Current settings: ' + JSON.stringify(stateForClaude()) + '.\n'
      + 'Give 2 or 3 concrete suggestions that would make it a better photograph, each one fixable with these sliders: ' + ADJ_DOC + ', plus look (one of ' + LOOKS.filter(l => !l.legacy).map(l => l.id).join(', ') + ').\n'
      + 'Reply with only JSON: [{"title": "at most 5 words", "why": "one sentence about this photo", "change": {"slider": absolute value, ...}}]. Use 1 to 4 sliders per suggestion.', { images: blob, signal: ctl.signal });
    const list = (Array.isArray(data) ? data : data && Array.isArray(data.suggestions) ? data.suggestions : []).slice(0, 3);
    host.textContent = '';
    if (!list.length) { host.appendChild(el('div', 'crit-st', 'Claude had no suggestions this time.')); }
    list.forEach((s, i) => {
      const ch = sanitizeChange(s && s.change); const keys = Object.keys(ch); if (!keys.length) return;
      const c = el('button', 'crit'); c.type = 'button'; c.dataset.i = i;
      const t = el('b', null, String(s.title || 'Suggestion').slice(0, 48)), w = el('span', null, String(s.why || '').slice(0, 180)), k = el('i', null, keys.map(x => (NAMES[x] || x) + ' ' + fmtChange(x, ch[x])).join(', '));
      c.append(t, w, k);
      c.onclick = async () => { c.disabled = true; c.classList.add('done'); const tw = {}, lk = ch.look; for (const x of keys) if (x !== 'look') tw[x] = ch[x]; if (lk) { P.look = lk; if (P.lookAmt < 30) P.lookAmt = 70; invalidate(1); } await tweenTo(tw, 520); syncAll(); commit('Suggestion: ' + t.textContent); shimmer(); };
      host.appendChild(c);
    });
    const x = el('button', 'chip', 'Close'); x.type = 'button'; x.onclick = () => { host.hidden = true; }; host.appendChild(x);
    __last.critique = list;
  } catch (e) { host.textContent = ''; host.appendChild(el('div', 'crit-st', clMsg(e))); const x = el('button', 'chip', 'Close'); x.type = 'button'; x.onclick = () => { host.hidden = true; }; host.appendChild(x); }
  CL.busy = false;
}
function sanitizeChange(c) {
  const out = {}; if (!c || typeof c !== 'object') return out;
  for (const k in c) { if (k === 'look') { if (LOOKS.some(l => l.id === c.look)) out.look = c.look; continue; } if (typeof DEF[k] !== 'number' || k === 'fxSeed') continue; const v = Number(c[k]); if (!Number.isFinite(v)) continue; const r = rangeOf(k); out[k] = clamp(v, r[0], r[1]); }
  return out;
}
const fmtChange = (k, v) => k === 'look' ? lookById(v).name : fmtVal(k, v);

// ---- culling: the page measures sharpness and exposure, Claude judges moments and composition ------------
const cullAvailable = () => !!S.sample;
async function sharpExpo(img) {
  const blob = img.lib.thumb0; if (!blob) return { sharp: 0, expo: 0 };
  const b = await createImageBitmap(blob), c = smallCanvas(b, b.width, b.height, 320), x = c.getContext('2d', { willReadFrequently: true }), w = c.width, h = c.height, d = x.getImageData(0, 0, w, h).data;
  if (b.close) b.close();
  const Y = new Float32Array(w * h); for (let i = 0; i < w * h; i++) Y[i] = (d[i * 4] * 0.2126 + d[i * 4 + 1] * 0.7152 + d[i * 4 + 2] * 0.0722) / 255;
  let s = 0, s2 = 0, n = 0, clip = 0, mean = 0;
  for (let y = 1; y < h - 1; y++) for (let xx = 1; xx < w - 1; xx++) { const i = y * w + xx, l = 4 * Y[i] - Y[i - 1] - Y[i + 1] - Y[i - w] - Y[i + w]; s += l; s2 += l * l; n++; }
  for (let i = 0; i < w * h; i++) { mean += Y[i]; if (Y[i] > 0.985 || Y[i] < 0.01) clip++; }
  const lapVar = s2 / n - (s / n) * (s / n); mean /= w * h;
  return { sharp: lapVar, expo: clamp(1 - Math.abs(mean - 0.46) * 2.2 - clip / (w * h) * 4, 0, 1) };
}
async function cullDialog(list) {
  list = list.slice(0, 12);
  const b = el('div'), msg = el('p', 'note', 'Measuring sharpness and exposure here…'), out = el('div', 'cull'); b.append(msg, out);
  const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Flag the suggested picks'); go.type = 'button'; go.id = 'cull-go'; go.disabled = true; ft.appendChild(go);
  openDialog('Suggest picks', b, ft);
  const m = []; for (const img of list) m.push(await sharpExpo(img));
  const smax = Math.max(1e-6, ...m.map(v => v.sharp));
  msg.textContent = 'Sending ' + list.length + ' tiny copies (256 px) to Claude to judge expression and composition. The originals stay on this device.';
  const blobs = []; for (const img of list) { const bm = await createImageBitmap(img.lib.thumb || img.lib.thumb0); const c = smallCanvas(bm, bm.width, bm.height, 256); if (bm.close) bm.close(); blobs.push(await blobOf(c, 0.8)); }
  let judged = null;
  try {
    let lim = null; try { lim = await S.sample.limits(); } catch (e) {}
    const maxN = lim && lim.images ? lim.images.maxCount || 1 : 0; const nSend = Math.min(blobs.length, maxN);
    if (!nSend) throw { code: 'images_unavailable' };
    judged = await claudeJSON('These ' + nSend + ' images are similar shots from one shoot, in order (image 1 is the first). Measured in the page (0..1, higher is better): ' + JSON.stringify(list.slice(0, nSend).map((img, i) => ({ image: i + 1, sharpness: +(m[i].sharp / smax).toFixed(2), exposure: +m[i].expo.toFixed(2) }))) + '.\n'
      + 'Judge each for expression, moment and composition, as a photo editor culling. Reply with only JSON: [{"image": 1, "score": 0..10, "note": "at most 8 words"}] covering every image, then nothing else.', { images: blobs.slice(0, nSend) });
  } catch (e) { msg.textContent = clMsg(e) + ' Ranking by the page’s own measurements only.'; }
  const rows = list.map((img, i) => { const j = Array.isArray(judged) ? judged.find(x => x && Number(x.image) === i + 1) : null; const cs = j ? clamp(Number(j.score) / 10, 0, 1) : null; const tech = 0.5 * (m[i].sharp / smax) + 0.5 * m[i].expo; return { img, tech, cs, note: j && typeof j.note === 'string' ? j.note.slice(0, 80) : '', score: cs == null ? tech : 0.6 * cs + 0.4 * tech }; }).sort((a, b) => b.score - a.score);
  const nPick = Math.max(1, Math.round(rows.length / 3));
  if (judged) msg.textContent = 'Ranked by Claude’s judgement (60%) and the measured sharpness and exposure (40%). The top ' + nPick + ' are suggested.';
  rows.forEach((r, i) => { const row = el('div', 'cullr' + (i < nPick ? ' pick' : '')), im = el('img'); im.alt = r.img.name; im.src = r.img.lib.url || (r.img.lib.url = URL.createObjectURL(r.img.lib.thumb || r.img.lib.thumb0)); const tx = el('div'); tx.append(el('b', null, r.img.name), el('span', null, (r.note ? r.note + '  ·  ' : '') + 'sharp ' + Math.round(r.tech * 100) + (r.cs != null ? '  ·  Claude ' + Math.round(r.cs * 10) + '/10' : ''))); row.append(el('span', 'num', String(i + 1)), im, tx); out.appendChild(row); });
  go.disabled = false; go.onclick = () => { rows.forEach((r, i) => { r.img.lib.flag = i < nPick ? 1 : r.img.lib.flag === 1 ? 0 : r.img.lib.flag; libSave(r.img); libTile(r.img); }); closeDialog(); toast('Flagged ' + nPick + ' as picks'); };
  __last.cull = rows.map(r => ({ name: r.img.name, score: +r.score.toFixed(3), claude: r.cs }));
}

// ---- alt text and a caption, for export ------------------------------------------------------------------
async function writeAlt(host, kit) { // alt text and a caption; as a post kit, also the best 4:5 crop
  if (!S.sample) return; host.textContent = ''; host.hidden = false; const st = el('p', 'note', 'Claude is writing… ' + sendNote(640)); host.appendChild(st); const I = S.cur;
  try {
    const blob = await renditionBlob(640);
    const r = await claudeJSON('Write for the attached photo: "alt": alt text for a screen reader (one sentence, at most 25 words, what is in the picture and its light, no "image of"), and "caption": a short social caption (at most 12 words, no hashtags, no emoji).' + (kit ? ' Also "crop": where the centre of the best 4:5 portrait crop for a feed post would be, as [x, y] from 0 to 1000 across and down the image.' : '') + '\nReply with only JSON: {"alt": "...", "caption": "..."' + (kit ? ', "crop": [500, 450]' : '') + '}', { images: blob, tier: 'quick' });
    host.textContent = '';
    for (const [k, label] of [['caption', 'Caption'], ['alt', 'Alt text']]) { const v = r && typeof r[k] === 'string' ? r[k].trim().slice(0, 300) : ''; if (!v) continue; const row = el('div', 'altr'), ta = el('textarea', 'tin'); ta.value = v; ta.rows = 2; ta.id = 'alt-' + k; ta.setAttribute('aria-label', label);
      const cp = el('button', 'chip', 'Copy'); cp.type = 'button'; cp.onclick = async () => { try { await navigator.clipboard.writeText(ta.value); cp.textContent = 'Copied'; } catch (e) { ta.select(); cp.textContent = 'Selected'; } };
      const hd = el('div', 'altr-h'); hd.append(el('span', null, label), cp); row.append(hd, ta); host.appendChild(row); }
    const c = r && Array.isArray(r.crop) && r.crop.length >= 2 ? r.crop.map(Number) : null;
    if (kit && c && c.every(Number.isFinite) && S.cur === I) { const b = el('button', 'chip'); b.type = 'button'; b.id = 'kit-crop'; b.append(icon('crop'), el('span', null, 'Use Claude’s 4:5 crop'));
      b.onclick = () => { const g = P.geo; g.aspect = '4:5'; S.cropManual = true; const m = maxCrop(I, g), cx = clamp(c[0] / 1000, 0, 1), cy = clamp(c[1] / 1000, 0, 1); g.crop = fitCrop(I, g, [clamp(cx - m[2] / 2, 0, 1 - m[2]), clamp(cy - m[3] / 2, 0, 1 - m[3]), m[2], m[3]]); syncAll(); invalidate(0); commit('Claude: 4:5 crop'); b.disabled = true; b.lastChild.textContent = 'Cropped to 4:5'; };
      host.appendChild(b); }
    __last.alt = r;
  } catch (e) { st.textContent = clMsg(e); }
}
// ---- a preset name from the settings alone (quick tier, text only) ---------------------------------------
async function suggestPresetName(inp) {
  if (!S.sample) return; const d = recipeDiff(P); delete d.geo; delete d.masks; delete d.spots;
  inp.placeholder = 'Claude is naming it…';
  try { const r = await claudeJSON('Name a photo editing preset with these settings (2 or 3 words, evocative, like a mood or a place, no quotes, no brand names): ' + JSON.stringify(d).slice(0, 3000) + '\nReply with only JSON: {"name": "..."}', { tier: 'quick' }); if (r && typeof r.name === 'string' && !inp.value) inp.value = r.name.replace(/["<>]/g, '').trim().slice(0, 32); }
  catch (e) { toast(clMsg(e)); }
  inp.placeholder = 'Preset name';
}
// ---- looks Claude makes for this photo: the first cells of the strip, named after what is in it ----------
function claudeLookEntry(I, i, v) {
  const base = v.base && LOOKS.find(l => l.id === v.base && !l.mine && l.id !== 'none'), adj = {};
  if (v.values && typeof v.values === 'object') for (const k in v.values) { if (typeof DEF[k] !== 'number' || k === 'fxSeed' || k === 'lookAmt') continue; const n = Number(v.values[k]); if (!Number.isFinite(n)) continue; const r = rangeOf(k); adj[k] = clamp(n, r[0], r[1]); }
  const e = { id: 'cl-' + uid() + '-' + i, fam: 'For this photo', mine: true, name: String(v.name || 'Look ' + (i + 1)).replace(/\s+/g, ' ').trim().slice(0, 18), tag: String(v.why || '').slice(0, 90), mtx: I3, sat: 0 };
  if (base) for (const k of ['mtx', 'sat', 'mono', 'cm', 'cr', 'cg', 'cb', 'ts', 'th', 'hsl']) if (base[k] != null) e[k] = base[k];
  const fx = {}, ad = {};
  for (const k in adj) (['grain', 'vignette', 'halation', 'bloom', 'glow', 'leak', 'dust', 'diffuse'].includes(k) ? fx : ad)[k] = adj[k];
  if (base && base.fx) for (const k in base.fx) if (!(k in fx)) fx[k] = base.fx[k];
  e.adj = ad; e.fx = fx; return e;
}
function registerClaudeLooks(I) { for (const L of (I && I.claudeLooks) || []) if (!LOOKS.includes(L)) LOOKS.push(L); }
async function claudeLooks() {
  if (!S.sample || CL.busy || !S.cur) return; CL.busy = true; const I = S.cur, ctl = new AbortController(); CL.lookCtl = ctl;
  const b = $('#chip-ideas') || $('#b-claude'); b.classList.add('busy'); endIntro(); hideInvite(true); if (S.stool !== 'looks') setSTool('looks');
  cap('Claude is looking at this photo…');
  try {
    const blob = await renditionBlob(640);
    const data = await claudeJSON('You are the colourist inside ' + APP_NAME + ', a photo editor. The attached image is the photo as it is now. Make three looks for this particular photo, each named after something in it (two or three words, like "Harbour Dusk" or "Her Red Coat"), each clearly different in mood.\n'
      + 'A look is a base look plus absolute slider values that finish it. Base looks: ' + LOOKS.filter(l => !l.legacy && !l.mine && l.id !== 'none').map(l => l.id + ' (' + l.tag + ')').join(', ') + '.\nSliders: ' + ADJ_DOC + '.\n'
      + 'Keep skin natural. Reply with only JSON: {"looks":[{"name":"...","why":"one short sentence","base":"pacific","values":{"exposure":0.2,"temp":8}}, ... three in all]}', { images: blob, signal: ctl.signal });
    const arr = (data && Array.isArray(data.looks) ? data.looks : Array.isArray(data) ? data : []).slice(0, 3).filter(v => v && typeof v === 'object');
    if (S.cur !== I) return;
    if (!arr.length) { cap('Claude had no looks for this one.', null, true); return; }
    for (const L of I.claudeLooks || []) { const k = LOOKS.indexOf(L); if (k > 0 && P.look !== L.id) { LOOKS.splice(k, 1); dbDel('looks', L.id); } }
    I.claudeLooks = arr.map((v, i) => claudeLookEntry(I, i, v)); registerClaudeLooks(I); persistPhotoLooks(I);   // kept in IndexedDB with the photo
    __last.claudeLooks = I.claudeLooks.map(l => l.name);
    buildCells(); for (const L of I.claudeLooks) thumbJobs.push({ kind: 'look', look: L.id }); schedule();
    glideTo(1, false);
    cap('Three looks made for this photo', 'They are first in the strip. Tap one to try it.', true);
  } catch (e) { if (S.cur === I) cap(clMsg(e), null, true); }
  finally { CL.busy = false; b.classList.remove('busy'); }
}

// ---- point and say: tap the photo, then ask ("this, but warmer"); the tapped thing becomes a mask Claude can edit ----
function armPoint() { if (!S.sample || !S.cur || !GL) return; S.pointArm = !S.pointArm; $('#ask-point').classList.toggle('on', S.pointArm); if (S.pointArm) hint(isPhone() ? 'Tap the part of the photo you mean' : 'Click the part of the photo you mean', 3000); }
viewEl.addEventListener('pointerdown', async e => {
  if (!S.pointArm || e.button || e.target.closest('#ask,#toolbar2,#b-claude,#ghosttip,#crit,#cap')) return; e.stopImmediatePropagation(); e.preventDefault();
  S.pointArm = false; $('#ask-point').classList.remove('on');
  const r0 = viewEl.getBoundingClientRect(), s = scr2src(e.clientX - r0.left, e.clientY - r0.top); if (s[0] < 0 || s[0] > 1 || s[1] < 0 || s[1] > 1) return;
  const I = S.cur, d = 0.03, fg = [s, [s[0] + d * 0.5, s[1]], [s[0] - d * 0.5, s[1]], [s[0], s[1] + d * 0.5], [s[0], s[1] - d * 0.5]];
  const g = growRegion(I, fg, [], []); if (!g || g.cover < 0.002) { toast('Could not find a clear shape there. Try the middle of it.'); return; }
  const old = S.pointMask && P.masks.indexOf(S.pointMask); if (old >= 0 && !Object.values(S.pointMask.adj).some(v => v)) { P.masks.splice(old, 1); uploaded = []; }
  const m = await placeGrown(g, 'Where you pointed'); if (!m || S.cur !== I) return; S.pointMask = m;
  cap('Got it. Now say what to do with it', 'For example: "this, but warmer" or "make it pop".', true);
  const ai = $('#ask-in'); ai.placeholder = 'What should change there?'; ai.focus();
}, true);
function pointNote() { // for the prompt
  const m = S.pointMask, i = m ? P.masks.indexOf(m) : -1; if (i < 0) return '';
  return '\nThe viewer pointed at something in the photo before asking. Mask index ' + i + ' ("Where you pointed") now covers it, with no adjustments yet. When the request says "this", "here" or "it", it means that thing: edit it with update_mask on index ' + i + ' rather than global sliders.\n';
}
function pointDone() { const m = S.pointMask; S.pointMask = null; $('#ask-in').placeholder = 'Ask Claude to retouch this photo'; if (!m) return; const i = P.masks.indexOf(m); if (i >= 0 && !Object.values(m.adj).some(v => v)) { P.masks.splice(i, 1); uploaded = []; S.sel = Math.min(S.sel, P.masks.length - 1); syncAll(); invalidate(1); } }
// ---- one gentle suggestion when nothing has happened for a while (rule-based: it never calls Claude by itself) ----
let ghostT = 0;
function ghostClear() { clearTimeout(ghostT); const g = $('#ghosttip'); if (g) { g.hidden = true; g.classList.remove('out'); } const d = document.querySelector('#b-claude .gdot'); if (d) d.hidden = true; }
// the suggestion sits on the Claude button: a small dot, and one line just above it that fades after 8 s
function ghostArm() { ghostClear(); if (!S.cur || appEl.dataset.mode !== 'simple') return; const I = S.cur; if (I.ghosted || I.kind === 'demo') return;
  ghostT = setTimeout(() => { if (S.cur !== I || I.hi > 0 || appEl.dataset.mode !== 'simple' || S.stool !== 'looks' || showBusy || askBusy || S.claudeOpen || !$('#invite').hidden || document.hidden) return; I.ghosted = true;
    const sc = sceneGuess(I.stats), id = sc.night ? 'neon' : sc.backlit ? 'pacific' : I.stats.chroma > 0.06 ? 'goldenhr' : 'verde', L = lookById(id);
    const g = $('#ghosttip'), d = document.querySelector('#b-claude .gdot'); g.textContent = 'Try ' + L.name + ': ' + (sc.night ? 'made for night light' : sc.backlit ? 'soft on backlit skin' : 'suits this light'); g.hidden = false; g.classList.remove('out'); if (d) d.hidden = false; placeFix();
    g.onclick = e => { e.stopPropagation(); ghostClear(); const i = SL.looks.findIndex(x => x.id === id); if (i >= 0) glideTo(i, true); };
    setTimeout(() => { if (!g.hidden) { g.classList.add('out'); setTimeout(() => { g.hidden = true; g.classList.remove('out'); }, 300); } }, 8000);
  }, 10000); }
// ============================================================================
// S2. Match a vibe: any reference picture (a film still, a feed screenshot) becomes a look tile you keep.
// The page measures the reference (tone percentiles, per-zone colour, chroma, per-band hue, grain, vignette) and
// builds a look from it; with Claude, Claude sees the reference and the photo, refines the look with validated
// slider deltas and names it. Looks you keep, and Claude's looks for a photo, live in IndexedDB (store "looks").
// ============================================================================
const MY_FAM = 'Yours';
function vibeName(d) { const g = d.grade.mid[1] ? d.grade.mid : d.grade.hi, warm = g[1] > 6 && (g[0] < 110 || g[0] > 320), cool = g[1] > 6 && g[0] > 160 && g[0] < 290, faded = d.curve.rgb[0][1] > 0.05;
  return (d.saturation === -100 ? 'Mono' : warm ? 'Warm' : cool ? 'Cool' : 'Matched') + (faded ? ' matte' : ' vibe'); }
// a look definition from a measured recipe (lookTransfer): curve -> look tone curve, grading -> split tone,
// saturation -> look saturation (or mono), colour mixer -> look bands, grain and vignette -> effects
function lookFromRecipe(d, id, name, tag) {
  const gz = z => { const h = z[0] * Math.PI / 180, s = z[1] / 100 * 0.085; return [+(s * Math.cos(h)).toFixed(4), +(s * Math.sin(h)).toFixed(4)]; };
  const mid = d.grade.mid || [0, 0, 0], sh = d.grade.sh[1] ? d.grade.sh : mid, hi = d.grade.hi[1] ? d.grade.hi : mid;
  const L = { id, fam: MY_FAM, mine: true, saved: true, name, tag: tag || 'matched', mtx: I3, adj: {}, fx: {} };
  L.cm = d.curve.rgb.map(p => [p[0], p[1]]);
  const a = gz(sh), b = gz(hi); L.ts = a; L.th = b;
  if (d.saturation === -100) L.mono = [0.3, 0.59, 0.11]; else L.sat = +clamp(d.saturation / 100 * 0.6, -0.5, 0.3).toFixed(3);
  L.hsl = (d.hsl || []).map(b => [b[0], b[1], b[2]]); if (L.hsl.length !== 8) delete L.hsl;
  if (d.grain) { L.fx.grain = d.grain; L.fx.grainSize = 30; L.fx.grainRough = 50; } if (d.vignette) L.fx.vignette = d.vignette;
  return L;
}
// Claude's refinement: slider deltas only, each validated against its range and capped, merged into the look
function refineLook(L, r) {
  const out = { applied: [] }; if (!r || typeof r !== 'object') return out;
  const v = r.values && typeof r.values === 'object' ? r.values : {};
  for (const k in v) { if (typeof DEF[k] !== 'number' || k === 'fxSeed' || k === 'lookAmt' || k === 'lookMood' || k === 'leakType') continue; const n = Number(v[k]); if (!Number.isFinite(n)) continue;
    const rg = rangeOf(k), cap = k === 'exposure' ? 1 : Math.min(40, (rg[1] - rg[0]) / 4), dv = clamp(n, -cap, cap);
    const fxk = ['grain', 'vignette', 'halation', 'bloom', 'glow', 'diffuse'].includes(k); const tgt = fxk ? L.fx : L.adj;
    tgt[k] = clamp((tgt[k] || 0) + dv, rg[0], rg[1]); out.applied.push(k); }
  if (typeof r.name === 'string' && r.name.trim()) L.name = r.name.replace(/["<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
  if (typeof r.description === 'string') L.tag = r.description.replace(/\s+/g, ' ').trim().slice(0, 90);
  return out;
}
const lookRec = L => ({ id: L.id, v: 1, L: JSON.parse(JSON.stringify(L)), forImg: L.forImg || null, added: L.added || Date.now(), thumb: L.thumb || null });
async function saveLook(L) { L.added = L.added || Date.now(); return dbPut('looks', lookRec(L)); }
async function deleteLook(id) { await dbDel('looks', id); const k = LOOKS.findIndex(l => l.id === id); if (k > 0) LOOKS.splice(k, 1); }
function lookFromRec(r) { // validate a stored look before it joins LOOKS
  if (!r || !r.L || typeof r.L.id !== 'string') return null; const s = r.L, L = { id: s.id.slice(0, 60), fam: s.forImg ? 'For this photo' : MY_FAM, mine: true, saved: true, name: String(s.name || 'Look').slice(0, 24), tag: String(s.tag || '').slice(0, 90), mtx: Array.isArray(s.mtx) && s.mtx.length === 9 ? s.mtx.map(Number) : I3, adj: {}, fx: {} };
  for (const g of ['adj', 'fx']) if (s[g] && typeof s[g] === 'object') for (const k in s[g]) if (typeof DEF[k] === 'number') { const n = Number(s[g][k]); if (Number.isFinite(n)) { const rg = rangeOf(k); L[g][k] = clamp(n, rg[0], rg[1]); } }
  const pts = c => Array.isArray(c) && c.length >= 2 && c.length <= 12 && c.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) ? c.map(p => [clamp(p[0], 0, 1), clamp(p[1], 0, 1)]) : null;
  for (const k of ['cm', 'cr', 'cg', 'cb']) { const c = pts(s[k]); if (c) L[k] = c; }
  for (const k of ['ts', 'th']) if (Array.isArray(s[k]) && s[k].length >= 2) L[k] = [clamp(+s[k][0] || 0, -0.1, 0.1), clamp(+s[k][1] || 0, -0.1, 0.1)];
  if (Array.isArray(s.mono) && s.mono.length === 3) L.mono = s.mono.map(v => clamp(+v || 0, 0, 1)); if (Number.isFinite(+s.sat)) L.sat = clamp(+s.sat, -1, 1);
  if (Array.isArray(s.hsl) && s.hsl.length === 8) L.hsl = s.hsl.map(b => [0, 1, 2].map(j => clamp(+(b && b[j]) || 0, -100, 100)));
  L.forImg = r.forImg || null; L.added = r.added || 0; L.thumb = typeof r.thumb === 'string' && r.thumb.startsWith('data:image/') ? r.thumb : null;
  return L;
}
// at boot: the looks you kept join the strip (family "Yours"); Claude's looks wait for their photo
async function loadSavedLooks() {
  let recs = []; if (LIB.db && LIB.db.objectStoreNames.contains('looks')) { try { recs = await libTx('looks', 'readonly', st => st.getAll()) || []; } catch (e) { recs = []; } }
  for (const v of LIB.memLooks.values()) recs.push(v);
  recs.sort((a, b) => (a.added || 0) - (b.added || 0)); let n = 0;
  for (const r of recs) { const L = lookFromRec(r); if (!L || LOOKS.some(l => l.id === L.id)) continue; n++;
    if (L.forImg) (VIBE.byImg[L.forImg] = VIBE.byImg[L.forImg] || []).push(L); else { LOOKS.push(L); addProLookTile(L); } }
  attachPhotoLooks(S.cur); if (SL) buildCells(); queueLooks(); if (S.cur && /^(my|cl)-/.test(P.look)) { syncAll(); invalidate(1); } __last.savedLooks = n; return n;
}
const VIBE = { byImg: {}, busy: false };
const imgLookKey = I => I ? (I.dbid || (I.kind === 'sample' || I.kind === 'demo' ? I.kind + ':' + I.key : null)) : null;
function attachPhotoLooks(I) { const k = imgLookKey(I); if (!I || !k || I.claudeLooks || !VIBE.byImg[k]) return; I.claudeLooks = VIBE.byImg[k]; registerClaudeLooks(I); }
function persistPhotoLooks(I) { const k = imgLookKey(I); if (!k || !I.claudeLooks) return; VIBE.byImg[k] = I.claudeLooks; I.claudeLooks.forEach((L, i) => { L.forImg = k; L.added = Date.now() + i; saveLook(L); }); }
// the Pro look grid gains a tile for each kept look
function addProLookTile(L) {
  const grid = $('#look-grid'); if (!grid || grid.querySelector('[data-look="' + CSS.escape(L.id) + '"]')) return;
  const t = el('button', 'look mine'); t.type = 'button'; t.dataset.look = L.id; const cv = el('canvas'); cv.width = 168; cv.height = 112; lookCanvas[L.id] = cv;
  const sp = el('span', null, L.name); sp.appendChild(el('em', null, L.tag)); t.append(cv, sp);
  t.onclick = () => { if (P.look === L.id) return; P.look = L.id; P.lookAmt = LOOK_AMT0; P.lookMood = 0; syncAll(); invalidate(1); commit('Look: ' + L.name); };
  grid.appendChild(t);
}
// the whole flow, without UI: measure, build, refine with Claude when there is one, keep, apply
async function makeVibe(file, say) {
  say = say || (() => {});
  if (!S.cur || !S.cur.proxy) { say('Open a photo first.'); return null; }
  let ref; try { ref = await statsOfBlob(file, 360); } catch (e) { say('That file could not be read as a picture.'); return null; }
  const pr = S.cur.proxy, tgt = zoneStats(pr.px, pr.w, pr.h), d = lookTransfer(ref.st, tgt);
  const n0 = vibeName(d);
  const L = lookFromRecipe(d, 'my-' + uid(), n0, 'matched from a picture');
  // the overall cast: the mean OKLab shift of the three tone zones becomes warmth and tint, so a warm still really warms a blue sky
  { let da = 0, db = 0; for (let i = 0; i < 3; i++) { da += (ref.st.zones[i][0] - tgt.zones[i][0]) / 3; db += (ref.st.zones[i][1] - tgt.zones[i][1]) / 3; }
    const t = Math.round(clamp(db / 0.04 * 30, -45, 45)), ti = Math.round(clamp(da / 0.04 * 12, -20, 20)); if (Math.abs(t) > 2) L.adj.temp = t; if (Math.abs(ti) > 2) L.adj.tint = ti; }
  try { L.thumb = ref.canvas.toDataURL('image/jpeg', 0.7); } catch (e) {}
  let by = 'page', err = null, applied = [];
  if (S.sample) {
    say('Claude is looking at the reference and your photo…');
    try {
      const refBlob = await blobOf(ref.canvas, 0.85), me = await renditionBlob(512);
      const r = await claudeJSON('Image 1 is a reference picture whose colour and mood a person wants. Image 2 is their photo. The editor measured the reference and built a look from it: '
        + JSON.stringify({ tone_curve: d.curve.rgb, split_tone_shadows: d.grade.sh, split_tone_highlights: d.grade.hi, saturation: d.saturation, grain: d.grain, vignette: d.vignette })
        + '.\nRefine it so the photo really feels like the reference: give slider deltas added on top (small, each within about plus or minus 30; exposure within plus or minus 0.6). Sliders: ' + ADJ_DOC
        + '.\nKeep skin natural. Name the look (2 or 3 words, evocative, about light and colour, no brand or film names, no quotes) and describe it in one short sentence.\nReply with only JSON: {"name":"...","description":"...","values":{"contrast":6,"temp":-4}}',
        { images: [refBlob, me] });
      const out = refineLook(L, r); applied = out.applied; by = 'claude';
    } catch (e) { err = clMsg(e); }
  }
  LOOKS.push(L); await saveLook(L); addProLookTile(L);
  cancelTweens(); P.look = L.id; P.lookAmt = LOOK_AMT0; P.lookMood = 0; syncAll(); invalidate(1); commit('Vibe: ' + L.name); shimmer();
  if (SL) { buildCells(); const i = SL.looks.findIndex(x => x.id === L.id); if (i >= 0) { SL.pos = i; layoutStrip(); } }
  thumbJobs.push({ kind: 'look', look: L.id }); schedule();
  __last.vibe = { id: L.id, name: L.name, by, err, applied, recipe: d };
  return { L, by, err, applied, refCanvas: ref.canvas };
}
function openVibe(file) {
  if (!S.cur) return;
  const go = async f => {
    const b = el('div', 'refd'), msg = el('p', 'note', 'Measuring the picture…'), row = el('div', 'refrow'), cvHost = el('div', 'refimg');
    const nm = el('input', 'tin'); nm.maxLength = 24; nm.placeholder = 'Name this look'; nm.id = 'vibe-name'; const desc = el('p', 'refdesc');
    b.append(row, msg, nm, desc); row.append(cvHost, el('div', 'refarrow', '→'), el('div', 'refme', 'a look tile you keep, now on your photo'));
    const ft = el('div', 'ft'), keep = el('button', 'btn pri', 'Keep'), drop = el('button', 'btn ln', 'Discard'); keep.type = drop.type = 'button'; keep.id = 'vibe-keep'; drop.id = 'vibe-drop'; keep.disabled = drop.disabled = true; ft.append(drop, keep);
    openDialog('Match a vibe', b, ft);
    const hi0 = S.cur.hi, r = await makeVibe(f, t => { msg.textContent = t; }); if (!r) return;
    r.refCanvas.style.cssText = 'width:100%;height:auto;display:block;border-radius:4px'; cvHost.appendChild(r.refCanvas);
    nm.value = r.L.name; desc.textContent = r.L.tag || ''; keep.disabled = drop.disabled = false;
    msg.textContent = 'Tone, split tone, saturation, colour bands, grain and vignette were measured from the picture.' + (r.by === 'claude' ? ' Claude saw both pictures, refined ' + (r.applied.length ? r.applied.join(', ') : 'nothing') + ' and named it.' : r.err ? ' ' + r.err : S.sample ? '' : ' (Without Claude the look is measured only.)') + ' It is saved in this browser.';
    const rename = () => { const v = nm.value.trim(); if (v && v !== r.L.name) { r.L.name = v.slice(0, 24); saveLook(r.L); if (SL) buildCells(); const t = document.querySelector('#look-grid [data-look="' + CSS.escape(r.L.id) + '"] span'); if (t) t.firstChild.textContent = r.L.name; } };
    keep.onclick = () => { rename(); closeDialog(); toast('Kept: ' + r.L.name + ' (in Looks, under ' + MY_FAM + ')'); };
    drop.onclick = async () => { goHist(hi0); await deleteLook(r.L.id); const t = document.querySelector('#look-grid [data-look="' + CSS.escape(r.L.id) + '"]'); if (t) t.remove(); if (SL) buildCells(); closeDialog(); };
  };
  if (file) go(file); else pickFile(go);
}
// drop a picture on the look strip (or the Pro look grid) to match its vibe
function wireVibeDrop(host) {
  if (!host) return;
  host.addEventListener('dragover', e => { if (e.dataTransfer && [...e.dataTransfer.items || []].some(i => i.kind === 'file')) { e.preventDefault(); e.stopPropagation(); host.classList.add('vdrop'); } });
  host.addEventListener('dragleave', () => host.classList.remove('vdrop'));
  host.addEventListener('drop', e => { host.classList.remove('vdrop'); const f = e.dataTransfer && [...e.dataTransfer.files].find(f => /^image\//.test(f.type)); if (!f) return; e.preventDefault(); e.stopPropagation(); openVibe(f); });
}
// ---- edit a set: five to ten photos made to sit together as one carousel ----------------------------------
// The page balances each photo on its own (exposure, white balance, tones), puts the hero's look on all of them and
// pulls their palette (warmth, colourfulness) towards the hero or towards the set's median. Claude, when present,
// sees a numbered contact sheet and proposes the order, the cover and small per-photo touches; it is labelled as such.
const SET_MAX = 10, SET_WK = 0.012;                       // 100 of temp ~ 1.2 log2 units of blue/red
const warmOf = st => Math.log2(Math.max(1e-4, st.mean[2])) - Math.log2(Math.max(1e-4, st.mean[0]));
const median = a => { const s = a.slice().sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };
const curP = img => img === S.cur ? P : img.P;
const cloneV = v => typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v;
// where a recipe really lands: mean luminance and warmth (r - b) of a small render, in 0..255 sRGB
async function setMeasure(img, p) {
  const c = await libCanvas(img, p, 96); if (!c) return [128, 0];
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let y = 0, w = 0, n = 0;
  for (let k = 0; k < d.length; k += 4) { y += 0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]; w += d[k] - d[k + 2]; n++; }
  return [y / n, w / n];
}
function setMedoid(feats) {
  let best = 0, bd = Infinity;
  feats.forEach((f, i) => { let d = 0; feats.forEach(g => { d += Math.hypot(f[0] - g[0], f[1] - g[1], f[2] - g[2]); }); if (d < bd) { bd = d; best = i; } });
  return best;
}
// the rule plan: a recipe per photo, an order and a cover. hero = null means "match to the set's median"
async function setPlanRule(list, hero) {
  const items = [];
  for (const img of list) { const st = await libStats(img); if (st) items.push({ img, st, a: autoParams(st), warm: warmOf(st) }); }
  if (items.length < 2) return null;
  const feats = items.map(o => [o.st.p50 * 4, o.warm, o.st.chroma * 20]);
  const H = hero ? items.find(o => o.img === hero) || items[0] : items[setMedoid(feats)], hp = curP(H.img);
  // where each photo lands after its own balance, and the palette target
  const afterWarm = (o, temp) => o.warm - temp * SET_WK;
  const cAfter = (o, p) => o.st.chroma * (1 + ((p.vibrance || 0) + (p.saturation || 0)) / 200);
  const tWarm = hero ? afterWarm(H, hp.temp) : median(items.map(o => afterWarm(o, o.a.temp)));
  const tChroma = hero ? cAfter(H, hp) : median(items.map(o => cAfter(o, o.a)));
  for (const o of items) {
    const p = cloneP(curP(o.img));
    if (o !== H) {
      for (const k of DEVELOP_KEYS) p[k] = cloneV(hp[k]);
      const off = k => hero ? hp[k] - H.a[k] : 0;      // a chosen hero carries its own edits; the median carries none
      for (const k of ['exposure', 'temp', 'tint']) p[k] = clamp(Math.round((o.a[k] + off(k)) * 100) / 100, rangeOf(k)[0], rangeOf(k)[1]);
      for (const k of ['whites', 'blacks', 'shadows', 'highlights']) p[k] = clamp(Math.round(o.a[k] + off(k)), rangeOf(k)[0], rangeOf(k)[1]);
    } else if (!hero) Object.assign(p, o.a);           // in median mode the hero is balanced like the others
    // palette: most of the remaining warmth gap, and colourfulness by vibrance
    const gap = afterWarm(o, p.temp) - tWarm; p.temp = clamp(Math.round(p.temp + clamp(gap * 0.6 / SET_WK, -25, 25)), rangeOf('temp')[0], rangeOf('temp')[1]);
    const f = tChroma / Math.max(1e-3, o.st.chroma); p.vibrance = clamp(Math.round(((f - 1) * 200 - (p.saturation || 0)) * 0.7 + (p.vibrance || 0) * 0.3), -40, 40);
    if (o === H && hero) { p.temp = hp.temp; p.vibrance = hp.vibrance; }   // a chosen hero stays exactly as it is
    o.p = p;
  }
  // close the loop: render each photo small, measure where it really lands, and walk exposure and warmth to the target
  for (const o of items) o.m = await setMeasure(o.img, o.p);
  const tY = hero ? H.m[0] : median(items.map(o => o.m[0])), tW = hero ? H.m[1] : median(items.map(o => o.m[1]));
  for (const o of items) {
    if (hero && o === H) continue;
    let kT = 0.9;                                          // temp units per unit of (r - b), refined by the secant
    for (let it = 0; it < 4; it++) {
      const [y, w] = o.m, dEv = clamp(Math.log2(toLin(clamp(tY, 3, 252) / 255) / toLin(clamp(y, 3, 252) / 255)), -1.2, 1.2), dW = tW - w;
      if (Math.abs(dEv) < 0.04 && Math.abs(dW) < 2) break;
      const rgE = rangeOf('exposure'), rgT = rangeOf('temp'), t0 = o.p.temp;
      o.p.exposure = clamp(Math.round((o.p.exposure + dEv * 0.85) * 100) / 100, Math.max(rgE[0], -2.5), Math.min(rgE[1], 2.5));
      o.p.temp = clamp(Math.round(o.p.temp + clamp(dW * kT, -40, 40)), rgT[0], rgT[1]);
      const m = await setMeasure(o.img, o.p);
      if (o.p.temp !== t0 && Math.abs(m[1] - w) > 0.5) kT = clamp((o.p.temp - t0) / (m[1] - w), 0.2, 4);
      o.m = m;
    }
  }
  // order: by capture time when every photo has one, else light to dark like a day; the cover leads
  const tech = []; for (const o of items) tech.push(await sharpExpo(o.img));
  const smax = Math.max(1e-6, ...tech.map(t => t.sharp)); items.forEach((o, i) => { o.tech = 0.5 * tech[i].sharp / smax + 0.5 * tech[i].expo; });
  const timed = items.every(o => o.img.exif && o.img.exif.taken);
  const cover = hero ? H : items.reduce((b, o) => o.tech > b.tech ? o : b, items[0]);
  const rest = items.filter(o => o !== cover).sort((x, y) => timed ? String(x.img.exif.taken).localeCompare(String(y.img.exif.taken)) : y.st.p50 - x.st.p50);
  return { items: [cover].concat(rest), hero: H.img, cover: cover.img, mode: hero ? 'hero' : 'median', by: 'page', why: timed ? 'by time taken' : 'light to dark' };
}
// a numbered contact sheet: one image, whatever Claude's image count
async function setSheet(items) {
  const n = items.length, cols = n <= 4 ? 2 : n <= 9 ? 3 : 4, rows = Math.ceil(n / cols), cw = 300, ch = 220, c = document.createElement('canvas'); c.width = cols * cw; c.height = rows * ch;
  const x = c.getContext('2d'); x.fillStyle = '#111'; x.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < n; i++) {
    const o = items[i], cv = o.after || await libCanvas(o.img, o.p, 300); if (!cv) continue;
    const s = Math.min((cw - 12) / cv.width, (ch - 12) / cv.height), w = cv.width * s, h = cv.height * s, X = (i % cols) * cw + (cw - w) / 2, Y = Math.floor(i / cols) * ch + (ch - h) / 2;
    x.drawImage(cv, X, Y, w, h); x.fillStyle = 'rgba(0,0,0,.7)'; x.fillRect(X, Y, 34, 30); x.fillStyle = '#fff'; x.font = 'bold 20px sans-serif'; x.fillText(String(i + 1), X + 8, Y + 22);
  }
  return blobOf(c, 0.85);
}
// Claude: order, cover and small touches, validated and capped
async function setPlanClaude(plan) {
  const n = plan.items.length, sheet = await setSheet(plan.items);
  const r = await claudeJSON('The contact sheet shows ' + n + ' photos, numbered 1 to ' + n + ', that will be posted together as one swipeable carousel. The page has already balanced them to sit together (same look, matched exposure, white balance and colour). '
    + 'As a photo editor: choose the cover (the strongest opening image), the order that tells the best story, and any small corrections a photo still needs to match the others. '
    + 'Reply with only JSON: {"title": "2 to 4 words", "cover": 1, "order": [1, 2, ...], "notes": [{"n": 1, "note": "at most 10 words"}], "per": [{"n": 1, "values": {"exposure": 0.1, "temp": -3}}]}. '
    + 'values are small changes on top of what is there (exposure within 0.5, others within 15) using these names only: exposure, contrast, highlights, shadows, whites, blacks, temp, tint, vibrance, saturation, clarity, dehaze. Leave a photo out of per if it needs nothing.', { images: [sheet] });
  if (!r || typeof r !== 'object') throw { code: 'invalid_json' };
  const idx = v => { const k = Math.round(Number(v)); return k >= 1 && k <= n ? k - 1 : -1; };
  const applied = [];
  if (Array.isArray(r.per)) for (const e of r.per) {
    const i = idx(e && e.n); if (i < 0 || !e.values || typeof e.values !== 'object') continue; const p = plan.items[i].p;
    for (const k of ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'temp', 'tint', 'vibrance', 'saturation', 'clarity', 'dehaze']) {
      if (!(k in e.values)) continue; const v = Number(e.values[k]); if (!Number.isFinite(v)) continue; const rg = rangeOf(k), cap = k === 'exposure' ? 0.5 : 15;
      p[k] = clamp(Math.round((p[k] + clamp(v, -cap, cap)) * 100) / 100, rg[0], rg[1]); applied.push((i + 1) + ':' + k);
    }
  }
  const notes = {}; if (Array.isArray(r.notes)) for (const e of r.notes) { const i = idx(e && e.n); if (i >= 0 && typeof e.note === 'string') notes[i] = e.note.replace(/\s+/g, ' ').trim().slice(0, 80); }
  plan.items.forEach((o, i) => { o.note = notes[i] || ''; });
  const seen = new Set(), ord = []; if (Array.isArray(r.order)) for (const v of r.order) { const i = idx(v); if (i >= 0 && !seen.has(i)) { seen.add(i); ord.push(i); } }
  for (let i = 0; i < n; i++) if (!seen.has(i)) ord.push(i);
  const c = idx(r.cover); if (c >= 0) { ord.splice(ord.indexOf(c), 1); ord.unshift(c); }
  plan.items = ord.map(i => plan.items[i]); plan.cover = plan.items[0].img; plan.by = 'claude';
  plan.title = typeof r.title === 'string' ? r.title.replace(/\s+/g, ' ').trim().slice(0, 40) : ''; plan.applied = applied; plan.why = 'Claude’s order';
  return plan;
}
function setAccept(plan, which) {
  let n = 0;
  for (const o of plan.items) { if (which && !which.has(o)) continue; libQuick([o.img], t => { for (const k of DEVELOP_KEYS) t[k] = cloneV(o.p[k]); }, 'Edited as a set'); n++; }
  return n;
}
async function setExport(plan, which, host) {
  const files = [], list = plan.items.filter(o => !which || which.has(o));
  for (let i = 0; i < list.length; i++) {
    const o = list[i], t = curP(o.img), keep = {}; for (const k of DEVELOP_KEYS) keep[k] = cloneV(t[k]);
    let r = null;
    try { r = await withPhoto(o.img, () => { const q = curP(o.img); for (const k of DEVELOP_KEYS) q[k] = cloneV(o.p[k]); return renderExport({ target: 'post', fmt: 'jpg', q: 90, sharp: 1 }); }); }
    finally { const q = curP(o.img); for (const k of DEVELOP_KEYS) q[k] = keep[k]; invalidate(0); }
    if (!r) continue; const base = o.img.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'photo';
    files.push({ name: String(i + 1).padStart(2, '0') + '-' + base + '.jpg', data: new Uint8Array(await r.blob.arrayBuffer()), w: r.w, h: r.h });
  }
  const zip = makeZip(files); __last.setZip = { name: APP_SLUG + '-carousel-' + files.length + '.zip', size: zip.size, files: files.map(f => f.name), dims: files.map(f => f.w + 'x' + f.h) };
  return deliver(zip, __last.setZip.name, host);
}
// the dialog: pick a reference, see every slide before and after, keep what works
async function openSet(list) {
  list = list.slice(0, SET_MAX); if (list.length < 2) { toast('Select 2 to 10 photos'); return; }
  const b = el('div', 'setd'), msg = el('span', 'msg'), head = el('div', 'set-h'), car = el('div', 'set-car'); car.id = 'set-car';
  let hero = null, plan = null, use = new Set(), gen = 0;
  const pick = el('div', 'lrefs set-refs');
  const refBtn = (label, img) => { const x = el('button', 'lref' + (img === hero ? ' on' : '')); x.type = 'button'; x.title = label; x.setAttribute('aria-label', 'Match to ' + label);
    if (img) { const im = el('img'); im.alt = ''; im.src = img.lib.url || (img.lib.url = URL.createObjectURL(img.lib.thumb || img.lib.thumb0)); x.appendChild(im); } else { x.classList.add('med'); x.textContent = 'Set median'; x.id = 'set-median'; }
    x.onclick = () => { hero = img; pick.querySelectorAll('.lref').forEach(e => e.classList.toggle('on', e === x)); build(); }; return x; };
  pick.appendChild(refBtn('Set median', null)); list.forEach(img => pick.appendChild(refBtn(img.name, img)));
  head.append(el('p', 'note', 'Every photo is balanced on its own, then given the same look and pulled towards one palette. Match to:'), pick);
  const say = el('p', 'note set-say'); say.hidden = true;
  b.append(head, car, say);
  const ft = el('div', 'ft'), ask = el('button', 'btn', 'Ask Claude for order and cover'), ex = el('button', 'btn', 'Export carousel'), go = el('button', 'btn pri', 'Accept');
  ask.type = ex.type = go.type = 'button'; ask.id = 'set-claude'; ex.id = 'set-export'; go.id = 'set-accept'; ask.hidden = !S.sample;
  ft.append(msg, ask, ex, go);
  openDialog('Edit ' + list.length + ' photos as a set', b, ft); dlgEl.querySelector('.box').classList.add('wide2');
  const count = () => { go.textContent = use.size === (plan ? plan.items.length : 0) ? 'Accept all' : 'Accept ' + use.size; go.disabled = !use.size; ex.disabled = !use.size; };
  async function slides() {
    const g = gen; car.textContent = '';
    plan.items.forEach((o, i) => {
      const s = el('div', 'set-s' + (use.has(o) ? '' : ' off')), fr = el('div', 'set-fr'), cv = el('canvas'), tag = el('span', 'set-tag', i === 0 ? 'Cover' : String(i + 1));
      fr.append(cv, tag); s.appendChild(fr);
      const bar = el('div', 'set-bar'), cb = el('label', 'set-use'), inp = el('input'); inp.type = 'checkbox'; inp.checked = use.has(o); inp.setAttribute('aria-label', 'Use the set edit on ' + o.img.name);
      inp.onchange = () => { inp.checked ? use.add(o) : use.delete(o); s.classList.toggle('off', !inp.checked); count(); }; cb.append(inp, el('span', null, 'Use'));
      const bf = el('button', 'chip set-bf', 'Before'); bf.type = 'button'; bf.setAttribute('aria-pressed', 'false');
      const show = on => { const c = on ? o.before : o.after; if (!c) return; cv.width = c.width; cv.height = c.height; cv.getContext('2d').drawImage(c, 0, 0); bf.setAttribute('aria-pressed', on ? 'true' : 'false'); bf.classList.toggle('on', on); s.classList.toggle('before', on); };
      bf.onclick = () => show(bf.getAttribute('aria-pressed') !== 'true');
      const mv = (d, ic, lab) => { const m = ibtn(ic, lab, () => { const j = i + d; if (j < 0 || j >= plan.items.length) return; plan.items.splice(i, 1); plan.items.splice(j, 0, o); plan.cover = plan.items[0].img; slides(); }); m.disabled = (i + d < 0 || i + d >= plan.items.length); return m; };
      bar.append(cb, bf, mv(-1, 'back', 'Move earlier'), mv(1, 'fwd', 'Move later'));
      s.append(bar, el('span', 'set-nm', o.img.name));
      if (o.note) s.appendChild(el('span', 'set-note', o.note));
      o.show = show; car.appendChild(s);
    });
    for (const o of plan.items) { if (g !== gen) return; if (!o.after) o.after = await libCanvas(o.img, o.p, 420); if (!o.before) o.before = await libCanvas(o.img, curP(o.img), 420); if (g !== gen) return; o.show && o.show(false); await new Promise(r => setTimeout(r, 0)); }
  }
  async function build() {
    const g = ++gen; msg.textContent = 'Balancing ' + list.length + ' photos…'; say.hidden = true;
    plan = await setPlanRule(list, hero); if (g !== gen || !dlgEl) return;
    if (!plan) { msg.textContent = 'These photos could not be measured.'; return; }
    use = new Set(plan.items); count(); __last.set = { by: 'page', mode: plan.mode, hero: plan.hero.name, cover: plan.cover.name, order: plan.items.map(o => o.img.name) };
    msg.textContent = (plan.mode === 'hero' ? 'Matched to ' + plan.hero.name : 'Matched to the set’s median (' + plan.hero.name + ' leads the look)') + ', ordered ' + plan.why + '.';
    await slides();
  }
  ask.onclick = async () => {
    if (!plan) return; ask.disabled = true; const g = gen; msg.textContent = 'Sending one 900 px contact sheet to Claude. The originals stay on this device…';
    try { await setPlanClaude(plan); if (g !== gen) return; plan.items.forEach(o => { o.after = null; }); use = new Set(plan.items); count();
      say.hidden = false; say.textContent = 'Claude’s opinion' + (plan.title ? ', “' + plan.title + '”' : '') + ': cover ' + plan.cover.name + ', order as shown' + (plan.applied.length ? ', with ' + plan.applied.length + ' small corrections.' : '.') + ' Move slides or untick any you disagree with.';
      msg.textContent = ''; __last.set = { by: 'claude', mode: plan.mode, hero: plan.hero.name, cover: plan.cover.name, order: plan.items.map(o => o.img.name), applied: plan.applied, title: plan.title };
      await slides(); }
    catch (e) { msg.textContent = clMsg(e) + ' The page’s own plan stays.'; }
    ask.disabled = false;
  };
  go.onclick = () => { const n = setAccept(plan, use); closeDialog(); renderLibrary(); toast('Edited ' + n + (n === 1 ? ' photo' : ' photos') + ' as a set. Undo is in each photo’s history.', 3000); };
  ex.onclick = async () => { ex.disabled = go.disabled = true; msg.textContent = 'Rendering ' + use.size + ' slides at 1080 × 1350…'; msg.textContent = await setExport(plan, use, b); ex.disabled = go.disabled = false; };
  await build();
}
// ============================================================================
// Templates for posting: a story of 2 to 4 photos, and a panorama carousel
// (one wide photo cut into 3 to 10 slides that line up when swiped).
// Everything is rendered through the full pipeline, then laid out here.
// ============================================================================
const STORY = { W: 1080, H: 1920 };
const STORY_PAPERS = [['#f4f1ea', 'Paper'], ['#0d0d0d', 'Black'], ['#ffffff', 'White'], ['#d9cfc0', 'Sand']];
// cells in a 1080x1920 frame for n photos, with a margin m and gap g
function storyCells(n, style, m, g) {
  const W = STORY.W, H = STORY.H, iw = W - 2 * m, ih = H - 2 * m;
  if (style === 'film') { const ch = (ih - g * (n - 1)) / n; return Array.from({ length: n }, (_, i) => [m, m + i * (ch + g), iw, ch]); }
  if (n === 2) { const ch = (ih - g) / 2; return [[m, m, iw, ch], [m, m + ch + g, iw, ch]]; }
  if (n === 3) { const top = ih * 0.56, bh = ih - top - g, bw = (iw - g) / 2; return [[m, m, iw, top], [m, m + top + g, bw, bh], [m + bw + g, m + top + g, bw, bh]]; }
  const cw = (iw - g) / 2, ch = (ih - g) / 2; return [[m, m, cw, ch], [m + cw + g, m, cw, ch], [m, m + ch + g, cw, ch], [m + cw + g, m + ch + g, cw, ch]];
}
function drawCover(x, img, cx, cy, cw, ch, r) {
  const s = Math.max(cw / img.width, ch / img.height), w = img.width * s, h = img.height * s;
  x.save(); x.beginPath(); rrect(x, cx, cy, cw, ch, r || 0); x.clip(); x.drawImage(img, cx + (cw - w) / 2, cy + (ch - h) / 2, w, h); x.restore();
}
async function renderPhotoCanvas(img, long) {
  return withPhoto(img, async () => { const [ow, oh] = outSize(img, P.geo), full = Math.max(ow, oh), l = Math.min(long, full), s = l / full; return renderCanvas(P, Math.max(8, Math.round(ow * s)), Math.max(8, Math.round(oh * s)), s, 1); });
}
async function composeStory(canvases, o) {
  const cv = document.createElement('canvas'); cv.width = STORY.W; cv.height = STORY.H; const x = cv.getContext('2d');
  x.fillStyle = o.paper; x.fillRect(0, 0, cv.width, cv.height);
  const cells = storyCells(canvases.length, o.style, o.margin, o.gap);
  cells.forEach((c, i) => drawCover(x, canvases[i], c[0], c[1], c[2], c[3], o.round ? 18 : 0));
  if (o.caption) { await loadFonts({ text: [{ font: 'serif' }] }); x.fillStyle = o.paper === '#0d0d0d' ? '#efefef' : '#1d1d1d'; x.font = 'italic 46px "Playfair Display", Georgia, serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(o.caption.slice(0, 60), STORY.W / 2, STORY.H - o.margin / 2); }
  return cv;
}
function storyPool() { // your photos first, newest library photos next; the sample only if there is nothing else
  const pool = []; const add = i => { if (i && i.kind === 'user' && pool.indexOf(i) < 0) pool.push(i); }; add(S.cur); S.imgs.forEach(add); S.lib.slice().sort((a, b) => ((b.lib && b.lib.added) || 0) - ((a.lib && a.lib.added) || 0)).forEach(add);
  if (pool.length < 2) S.imgs.filter(i => i.kind === 'sample' || i.kind === 'demo').forEach(i => { if (pool.indexOf(i) < 0) pool.push(i); }); return pool; }
async function openStory(preset) {
  const pool = storyPool(); let chosen = (preset && preset.length ? preset : pool).slice(0, 4); if (chosen.length < 2) chosen = pool.slice(0, Math.min(4, pool.length));
  if (chosen.length < 2) { toast('A story needs at least two photos. Open or import another.'); return; }
  const o = { style: 'grid', paper: STORY_PAPERS[0][0], margin: 64, gap: 24, round: false, caption: '' };
  const b = el('div', 'story'), prev = el('canvas'); prev.id = 'story-prev'; prev.width = 270; prev.height = 480;
  const side = el('div', 'story-side'), pick = el('div', 'story-pick'), msg = el('span', 'msg');
  const row = (label, c) => { const r = el('div', 'frow sm'); r.append(el('span', null, label), c); side.appendChild(r); return r; };
  side.appendChild(el('p', 'note', 'Tap photos to choose 2 to 4. They are laid out on a 1080 × 1920 story.'));
  side.appendChild(pick);
  pool.slice(0, 16).forEach(img => { const t = el('button', 'lref' + (chosen.indexOf(img) >= 0 ? ' on' : '')); t.type = 'button'; t.title = img.name; const c = el('canvas'); c.width = 84; c.height = 60; const src = img.thumb && img.thumb.width ? img.thumb : null; if (src) drawCover(c.getContext('2d'), src, 0, 0, 84, 60); else if (img.lib && (img.lib.thumb || img.lib.thumb0)) createImageBitmap(img.lib.thumb || img.lib.thumb0).then(bm => drawCover(c.getContext('2d'), bm, 0, 0, 84, 60)); t.appendChild(c);
    t.onclick = () => { const k = chosen.indexOf(img); if (k >= 0) { if (chosen.length > 2) chosen.splice(k, 1); } else if (chosen.length < 4) chosen.push(img); else { chosen.shift(); chosen.push(img); } pick.querySelectorAll('.lref').forEach((q, j) => q.classList.toggle('on', chosen.indexOf(pool[j]) >= 0)); redraw(); }; pick.appendChild(t); });
  row('Layout', seg([['grid', 'Grid'], ['film', 'Strip']], () => o.style, v => { o.style = v; redraw(); }));
  const pp = el('div', 'srow pro'); STORY_PAPERS.forEach(([c, n]) => { const s = el('button', 'sw'); s.type = 'button'; s.style.background = c; s.title = n; s.setAttribute('aria-label', 'Paper ' + n); s.onclick = () => { o.paper = c; pp.querySelectorAll('.sw').forEach(q => q.classList.toggle('on', q === s)); redraw(); }; if (c === o.paper) s.classList.add('on'); pp.appendChild(s); }); row('Paper', pp);
  row('Margin', seg([[24, 'Thin'], [64, 'Gallery'], [120, 'Wide']], () => o.margin, v => { o.margin = v; o.gap = Math.round(v * 0.38); redraw(); }));
  row('Corners', seg([[false, 'Square'], [true, 'Rounded']], () => o.round, v => { o.round = v; redraw(); }));
  const cap = el('input', 'tin'); cap.placeholder = 'A line under the photos (optional)'; cap.maxLength = 60; cap.oninput = () => { o.caption = cap.value; redraw(); }; cap.onkeydown = e => e.stopPropagation(); row('Caption', cap);
  b.append(prev, side);
  const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Export story'); go.type = 'button'; go.id = 'story-go'; ft.append(msg, go);
  openDialog('Story', b, ft); dlgEl.querySelector('.box').classList.add('wide2');
  const cache = new Map(); let seq = 0;
  async function canvasesFor(long) { const out = []; for (const img of chosen) { const k = img.id + ':' + long; if (!cache.has(k)) cache.set(k, await renderPhotoCanvas(img, long)); out.push(cache.get(k)); } return out; }
  async function redraw() {
    const my = ++seq; msg.textContent = 'Laying out…';
    const cs = await canvasesFor(720); if (my !== seq || cs.some(c => !c)) return;
    const cv = await composeStory(cs, o); const x = prev.getContext('2d'); x.clearRect(0, 0, prev.width, prev.height); x.drawImage(cv, 0, 0, prev.width, prev.height); msg.textContent = chosen.length + ' photos';
  }
  go.onclick = async () => {
    go.disabled = true; msg.textContent = 'Rendering at full quality…'; await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
    const cs = await canvasesFor(1920); const cv = await composeStory(cs, o); const blob = await canvasBlob(cv, 'image/jpeg', 0.92);
    __last.story = { w: cv.width, h: cv.height, n: chosen.length, size: blob.size };
    msg.textContent = await deliver(blob, APP_SLUG + '-story.jpg', b); go.disabled = false;
  };
  redraw();
}
// panorama carousel: one photo, cut into N slides of 4:5 (or 1:1) that join seamlessly
function carouselSlices(src, n, aspect) {
  const sh = aspect === '1:1' ? 1080 : 1350, sw = 1080, W = sw * n, s = Math.max(W / src.width, sh / src.height), dw = src.width * s, dh = src.height * s, ox = (W - dw) / 2, oy = (sh - dh) / 2, out = [];
  for (let i = 0; i < n; i++) { const c = document.createElement('canvas'); c.width = sw; c.height = sh; const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(src, ox - i * sw, oy, dw, dh); out.push(c); }
  return out;
}
async function openCarousel() {
  if (!S.cur) return; const [ow, oh] = outSize(S.cur, P.geo);
  const o = { n: clamp(Math.round(ow / oh * 1.25), 3, 10), aspect: '4:5' };
  const b = el('div', 'carousel'), strip = el('div', 'car-strip'); strip.id = 'car-strip';
  const msg = el('span', 'msg'), side = el('div');
  const row = (label, c) => { const r = el('div', 'frow sm'); r.append(el('span', null, label), c); side.appendChild(r); return r; };
  const nr = el('div', 'car-n'); const nv = el('span', 'num'); const minus = ibtn('minus', 'Fewer slides', () => { o.n = Math.max(3, o.n - 1); redraw(); }), plus = ibtn('plus', 'More slides', () => { o.n = Math.min(10, o.n + 1); redraw(); }); nr.append(minus, nv, plus); row('Slides', nr);
  row('Format', seg([['4:5', '4:5 portrait'], ['1:1', 'Square']], () => o.aspect, v => { o.aspect = v; redraw(); }));
  side.appendChild(el('p', 'note', 'Swiping through the slides pans across the whole picture. Exported as a zip of numbered 1080 px JPEGs.'));
  b.append(strip, side);
  const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Export slides'); go.type = 'button'; go.id = 'car-go'; ft.append(msg, go);
  openDialog('Panorama carousel', b, ft); dlgEl.querySelector('.box').classList.add('wide2');
  let src = null;
  async function redraw() {
    nv.textContent = String(o.n); if (!src) { msg.textContent = 'Rendering…'; src = await renderPhotoCanvas(S.cur, 2400); }
    const sl = carouselSlices(src, o.n, o.aspect); strip.textContent = '';
    sl.forEach((c, i) => { const w = el('div', 'car-s'); const pv = el('canvas'); pv.width = 108; pv.height = Math.round(108 * c.height / c.width); pv.getContext('2d').drawImage(c, 0, 0, pv.width, pv.height); w.append(pv, el('span', 'num', String(i + 1))); w.style.animationDelay = (i * 30) + 'ms'; strip.appendChild(w); });
    msg.textContent = o.n + ' slides, 1080 × ' + (o.aspect === '1:1' ? 1080 : 1350);
  }
  go.onclick = async () => {
    go.disabled = true; msg.textContent = 'Rendering…'; const big = await renderPhotoCanvas(S.cur, Math.min(E.maxTex || 4096, 1080 * o.n));
    const sl = carouselSlices(big, o.n, o.aspect), files = [];
    for (let i = 0; i < sl.length; i++) { const bl = await canvasBlob(sl[i], 'image/jpeg', 0.92); files.push({ name: fileBase() + '-' + String(i + 1).padStart(2, '0') + '.jpg', data: new Uint8Array(await bl.arrayBuffer()) }); }
    const zip = makeZip(files); __last.carousel = { n: files.length, w: sl[0].width, h: sl[0].height, size: zip.size, names: files.map(f => f.name) };
    msg.textContent = await deliver(zip, fileBase() + '-carousel.zip', b); go.disabled = false;
  };
  redraw();
}
// ---- Pro: link a folder ------------------------------------------------------------------------------------------
// Live: a folder handle (showDirectoryPicker) kept in IndexedDB, permission asked again after a reload, Rescan, and
// optional sidecar files next to the photos. Snapshot: a folder chosen with <input webkitdirectory> or dropped; this view
// cannot keep a live link to it, so it says so and offers Re-link. Either way: list first, thumbnails in a queue,
// originals decoded only when a photo is opened; thousands of files without freezing; RAW listed as unsupported.
const FOLD = { roots: [], files: new Map(), handles: new Map(), q: [], pumping: false, sideT: new Map() };
const IMG_EXT = /\.(jpe?g|png|webp|gif|bmp|avif|tiff?|heic|heif|hif|svg)$/i, RAW_EXT = RAW_RX, SIDE_EXT = '.' + APP_SLUG + '.json', OLD_SIDES = ['.brightloom.json', '.lumens.json'];   // sidecars written under the old names are still read
const fkey = (root, path) => root + '/' + path;
// what this view can do: the live link needs showDirectoryPicker and a top-level (or permitted) frame
function folderSupport() {
  const live = typeof window.showDirectoryPicker === 'function', framed = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
  const inp = document.createElement('input'), dir = 'webkitdirectory' in inp, drop = typeof DataTransferItem !== 'undefined' && 'webkitGetAsEntry' in DataTransferItem.prototype;
  const r = { live, framed, fallback: dir, drop, path: live && !framed ? 'live' : live ? 'live, if this frame allows it (else the fallback)' : dir ? 'fallback (choose again to refresh)' : 'none' };
  __last.folderSupport = r; return r;
}
// ---- listing ----------------------------------------------------------------------------------------------------
const yieldNow = () => new Promise(r => setTimeout(r, 0));
async function listHandle(dir, prefix, out, st) {
  for await (const h of dir.values()) {
    const path = prefix ? prefix + '/' + h.name : h.name;
    if (h.kind === 'directory') { if (!h.name.startsWith('.')) await listHandle(h, path, out, st); continue; }
    out.push({ path, name: h.name, h }); if (++st.n % 200 === 0) { st.tick && st.tick(st.n); await yieldNow(); }
  }
  return out;
}
async function listEntries(entry, prefix, out, st) {   // a dropped folder: FileSystemDirectoryEntry, read in batches
  if (entry.isFile) { const f = await new Promise((res, rej) => entry.file(res, rej)).catch(() => null); if (f) { out.push({ path: prefix ? prefix + '/' + entry.name : entry.name, name: entry.name, file: f }); if (++st.n % 200 === 0) { st.tick && st.tick(st.n); await yieldNow(); } } return out; }
  if (!entry.isDirectory || entry.name.startsWith('.')) return out;
  const rd = entry.createReader(), path = prefix == null ? '' : prefix ? prefix + '/' + entry.name : entry.name;
  for (;;) { const batch = await new Promise((res, rej) => rd.readEntries(res, rej)).catch(() => []); if (!batch.length) break; for (const e of batch) await listEntries(e, path, out, st); }
  return out;
}
// ---- a root and its records --------------------------------------------------------------------------------------
function folderTree(paths) {
  const root = { name: '', path: '', n: 0, kids: new Map() };
  for (const p of paths) { const parts = p.split('/'); parts.pop(); let node = root; root.n++;
    for (let i = 0; i < parts.length; i++) { const sub = parts.slice(0, i + 1).join('/'); if (!node.kids.has(parts[i])) node.kids.set(parts[i], { name: parts[i], path: sub, n: 0, kids: new Map() }); node = node.kids.get(parts[i]); node.n++; } }
  return root;
}
async function syncRoot(root, list, o) {
  o = o || {}; const T = performance.now(), byPath = new Map(), seen = new Set(), imgs = [], raw = [], side = new Map(); let skipped = 0;
  for (const img of S.lib) if (img.lib.fsrc && img.lib.fsrc.root === root.id) byPath.set(img.lib.fsrc.path, img);
  for (const e of list) { if (e.name.endsWith(SIDE_EXT)) side.set(e.path.slice(0, -SIDE_EXT.length), e); else if (OLD_SIDES.some(x => e.name.endsWith(x))) { const x = OLD_SIDES.find(x => e.name.endsWith(x)), k = e.path.slice(0, -x.length); if (!side.has(k)) side.set(k, e); } else if (IMG_EXT.test(e.name)) imgs.push(e); else if (RAW_EXT.test(e.name)) { raw.push(e.path); imgs.push(e); } else skipped++; }
  // a camera shooting RAW + JPEG writes two files per photo: show the RAW, and keep the JPEG twin only if it was already in the library
  let twins = 0; if (raw.length) { const rawBase = new Set(raw.map(p => p.replace(/\.[^./]+$/, '').toLowerCase()));
    for (let i = imgs.length - 1; i >= 0; i--) { const e = imgs[i]; if (/\.jpe?g$/i.test(e.name) && rawBase.has(e.path.replace(/\.[^./]+$/, '').toLowerCase()) && !byPath.has(e.path)) { imgs.splice(i, 1); twins++; } } }
  let added = 0, k = 0;
  for (const e of imgs) {
    seen.add(e.path); if (e.file) FOLD.files.set(fkey(root.id, e.path), e.file); if (e.h) FOLD.handles.set(fkey(root.id, e.path), e.h);
    let img = byPath.get(e.path);
    if (!img) {
      img = makeImage({ name: e.name.replace(/\.[^.]+$/, '').slice(0, 80), kind: 'user', w: 1500, h: 1000 }); img.dbid = uid();
      img.lib = libMeta({ fsrc: { root: root.id, path: e.path }, blob: null, pending: true, added: Date.now() - k }); img.hist = [{ label: 'From folder ' + root.name, P: cloneP(img.P), t: Date.now() }]; img.hi = 0;
      if (side.has(e.path)) img.lib.sidecar = side.get(e.path);
      S.lib.push(img); added++; FOLD.q.push(img);
    } else { if (img.lib.missing) { img.lib.missing = false; libTile(img); } if (!img.lib.thumb0) FOLD.q.push(img); }
    if (++k % 400 === 0) await yieldNow();
  }
  // a photo gone from the server's photos folder leaves the library; elsewhere it is kept, marked missing, in case the folder comes back
  let missing = 0; const gone = new Set(); for (const [p, img] of byPath) if (!seen.has(p)) { if (root.mode === 'server') gone.add(img); else { img.lib.missing = true; missing++; } }
  if (gone.size) { await dropImages(gone); renderStrip(); syncLibButton(); }
  Object.assign(root, { count: imgs.length, raw: [], rawN: raw.length, twins, skipped, missing, tree: folderTree(imgs.map(e => e.path)), scanned: Date.now() });
  saveRoot(root); renderLibrary(); folderPump(); syncFolders();
  __last.folderScan = { root: root.name, mode: root.mode, images: imgs.length, added, raw: raw.length, twins, skipped, missing, removed: gone.size, sidecars: side.size, ms: Math.round(performance.now() - T) };
  return __last.folderScan;
}
function saveRoot(root) {
  const rec = { id: root.id, name: root.name, mode: root.mode, created: root.created, count: root.count, rawN: root.rawN, twins: root.twins || 0, skipped: root.skipped, missing: root.missing, scanned: root.scanned, sidecars: !!root.sidecars };
  dbPut('folders', rec);
  // the handle in a record of its own: if this browser cannot store it, the folder is still listed, as a snapshot
  if (root.handle && LIB.db) libTx('folders', 'readwrite', st => st.put({ id: root.id + ':h', handle: root.handle })).then(() => { root.kept = true; }, () => { root.kept = false; syncFolders(); });
}
function newRoot(name, mode, handle) { const r = { id: 'f' + uid(), name: String(name || 'Folder').slice(0, 60), mode, handle: handle || null, created: Date.now(), count: 0, rawN: 0, skipped: 0, missing: 0, tree: null, sidecars: false }; FOLD.roots.push(r); return r; }
// ---- the three ways in -------------------------------------------------------------------------------------------
async function addFolder() {
  const sup = folderSupport();
  if (sup.live) {
    try { const h = await window.showDirectoryPicker({ id: STORE_SLUG, mode: 'read' }); return linkHandle(h); }
    catch (e) { if (e && e.name === 'AbortError') return null; __last.folderLiveError = e && (e.name || String(e)); }   // a frame that may not show pickers: fall back
  }
  if (sup.fallback) return pickFolderInput();
  toast('This browser cannot open a folder here. Select the photos instead.'); return null;
}
async function linkHandle(h, existing) {
  const root = existing || newRoot(h.name, 'live', h); root.handle = h; root.mode = 'live'; root.perm = 'granted';
  busyFolder(root, 'Listing ' + root.name + '…'); const st = { n: 0, tick: n => busyFolder(root, 'Listing ' + root.name + '… ' + n + ' files') };
  const list = await listHandle(h, '', [], st); busyFolder(root, null); return syncRoot(root, list);
}
function pickFolderInput(relink) {
  return new Promise(res => {
    const inp = el('input'); inp.type = 'file'; inp.multiple = true; inp.setAttribute('webkitdirectory', ''); inp.hidden = true; inp.id = 'folder-input'; appEl.appendChild(inp);
    inp.onchange = async () => { const files = [...inp.files]; inp.remove(); if (!files.length) { res(null); return; } res(await linkFiles(files, relink)); };
    inp.addEventListener('cancel', () => { inp.remove(); res(null); }); inp.click();
  });
}
async function linkFiles(files, relink) {
  const top = (files[0].webkitRelativePath || files[0].name).split('/')[0] || 'Folder';
  const root = relink || FOLD.roots.find(r => r.mode === 'snapshot' && r.name === top) || newRoot(top, 'snapshot'); root.mode = 'snapshot';
  const list = []; for (let i = 0; i < files.length; i++) { const f = files[i], rp = f.webkitRelativePath || f.name, path = rp.split('/').slice(1).join('/') || f.name; list.push({ path, name: f.name, file: f }); if (i % 2000 === 1999) await yieldNow(); }
  return syncRoot(root, list);
}
async function linkDropped(entries) {
  const out = []; for (const en of entries) {
    const root = FOLD.roots.find(r => r.mode === 'snapshot' && r.name === en.name) || newRoot(en.name, 'snapshot'); root.mode = 'snapshot';
    busyFolder(root, 'Listing ' + root.name + '…'); const list = await listEntries(en, null, [], { n: 0 }); busyFolder(root, null); out.push(await syncRoot(root, list));
  }
  return out;
}
async function rescanRoot(root) {
  if (root.mode === 'server') return linkServer();
  if (root.mode !== 'live' || !root.handle) { pickFolderInput(root); return null; }
  if (!(await ensurePerm(root, 'read'))) return null; return linkHandle(root.handle, root);
}
async function ensurePerm(root, mode, quiet) {   // quiet: only look (a background job has no click to ask with)
  const h = root.handle; if (!h || !h.queryPermission) return false;
  try { let p = await h.queryPermission({ mode }); if (p !== 'granted' && !quiet) p = await h.requestPermission({ mode }); root.perm = p; syncFolders(); return p === 'granted'; } catch (e) { root.perm = 'denied'; syncFolders(); return false; }
}
// ---- originals, thumbnails, sidecars ------------------------------------------------------------------------------
async function folderFile(fs, quiet) {
  const k = fkey(fs.root, fs.path); if (FOLD.files.has(k)) return FOLD.files.get(k);
  const root = FOLD.roots.find(r => r.id === fs.root); if (root && root.mode === 'server') return serverFile(fs.path);
  if (!root || !root.handle) return null;
  if (root.perm !== 'granted' && !(await ensurePerm(root, 'read', quiet))) return null;
  try { let h = FOLD.handles.get(k); if (!h) { let d = root.handle; const parts = fs.path.split('/'), name = parts.pop(); for (const p of parts) d = await d.getDirectoryHandle(p); h = await d.getFileHandle(name); FOLD.handles.set(k, h); } return await h.getFile(); }
  catch (e) { return null; }
}
async function libOriginal(img) {
  if (img.lib.fsrc) { const f = await folderFile(img.lib.fsrc); if (!f) { const r = FOLD.roots.find(x => x.id === img.lib.fsrc.root); toast(r && r.mode === 'snapshot' ? 'This folder was linked as a snapshot: choose it again (Re-link) to open the original.' : r && r.mode === 'server' ? 'The original is not reachable: is the local server (node serve.mjs) still running?' : 'The original is not reachable: reconnect the folder in the library.', 3600); } return f; }
  return dbGet('blobs', img.lib.blob);
}
function folderPump() {
  if (FOLD.pumping) return; FOLD.pumping = true;
  const step = async () => {
    const img = FOLD.q.shift(); if (!img) { FOLD.pumping = false; syncFolders(); return; }
    try { await folderThumb(img); } catch (e) { console.warn('folder thumb', e); }
    if (FOLD.q.length % 40 === 0) syncFolders();
    setTimeout(step, 0);
  };
  step();
}
async function folderThumb(img) {
  if (S.lib.indexOf(img) < 0 || img.lib.thumb0) return; const f = await folderFile(img.lib.fsrc, true); if (!f) return;
  const isRaw = RAW_EXT.test(f.name); let b, dec = null;
  try { if (isRaw || TIFF_RX.test(f.name) || HEIF_RX.test(f.name) || SVG_RX.test(f.name)) { dec = await decodeOriginal(f, 360, { thumb: true }); b = dec.bmp; } else b = await createImageBitmap(f, { imageOrientation: 'from-image' }); } catch (e) { img.lib.bad = true; img.lib.pending = false; libTile(img); return; }
  // a RAW's size is its developed size, not its preview's
  const big = dec && dec.size; img.w = img.origW = big ? big[0] : b.width; img.h = img.origH = big ? big[1] : b.height; const c = smallCanvas(b, b.width, b.height, 360); if (b.close) b.close();
  img.lib.thumb0 = await blobOf(c, 0.84); img.lib.pending = false; img.lib.stale = false;
  if (dec && dec.exif) img.exif = dec.exif; else if (/\.jpe?g$/i.test(f.name)) { try { img.exif = readExif(await f.slice(0, 393216).arrayBuffer()); } catch (e) {} }
  if (img.lib.sidecar) { await readSidecar(img); delete img.lib.sidecar; }
  libSave(img); libTile(img);
}
async function readSidecar(img) {
  try { const e = img.lib.sidecar, f = e.file || (e.h && await e.h.getFile()); if (!f) return; const j = JSON.parse(await f.text()); if (!j || typeof j !== 'object') return;
    if (j.recipe && typeof j.recipe === 'object') { img.P = sanitizeRecipe(j.recipe); img.hist.push({ label: 'From sidecar', P: cloneP(img.P), t: Date.now() }); img.hi = img.hist.length - 1; img.lib.stale = true; libDirty(img); }
    if (Number.isFinite(j.rating)) img.lib.rating = clamp(Math.round(j.rating), 0, 5); if (j.flag === 1 || j.flag === -1 || j.flag === 0) img.lib.flag = j.flag; if (typeof j.label === 'string' && LABELS.some(l => l[0] === j.label)) img.lib.label = j.label;
    __last.sidecarRead = (__last.sidecarRead || 0) + 1; } catch (e) {}
}
function sidecarQueue(img) {
  const fs = img.lib.fsrc, root = fs && FOLD.roots.find(r => r.id === fs.root); if (!root || !root.sidecars || root.mode !== 'live' || !root.handle) return;
  clearTimeout(FOLD.sideT.get(img.dbid)); FOLD.sideT.set(img.dbid, setTimeout(() => writeSidecar(img, root), 900));
}
async function writeSidecar(img, root) {
  try {
    if (root.wperm !== 'granted') { const p = await root.handle.queryPermission({ mode: 'readwrite' }); root.wperm = p; if (p !== 'granted') return; }
    let d = root.handle; const parts = img.lib.fsrc.path.split('/'), name = parts.pop(); for (const p of parts) d = await d.getDirectoryHandle(p);
    const fh = await d.getFileHandle(name + SIDE_EXT, { create: true }), w = await fh.createWritable();
    await w.write(JSON.stringify({ app: APP_NAME, v: 1, recipe: recipeDiff(curP(img)), rating: img.lib.rating, flag: img.lib.flag, label: img.lib.label, saved: new Date().toISOString() }, null, 1)); await w.close();
    __last.sidecarWrote = (__last.sidecarWrote || 0) + 1;
  } catch (e) { __last.sidecarError = e && (e.name || String(e)); }
}
function sidecarDialog(root) {
  if (root.sidecars) { root.sidecars = false; saveRoot(root); syncFolders(); toast('Sidecar files off. Files already written stay in the folder.'); return; }
  const b = el('div'); b.append(el('p', null, APP_NAME + ' can write a small text file next to each photo you edit in ' + root.name + ', named like photo.jpg' + SIDE_EXT + ', holding the recipe, the stars and the flag.'),
    el('p', 'note', 'Your photos are never changed. Another computer that links this folder reads the edits back. The browser will ask to allow changes in this folder.'));
  const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Write sidecars'); go.type = 'button'; go.id = 'side-go'; ft.appendChild(go);
  go.onclick = async () => { go.disabled = true; let ok = false; try { const p = await root.handle.requestPermission({ mode: 'readwrite' }); root.wperm = p; ok = p === 'granted'; } catch (e) {} closeDialog();
    if (!ok) { toast('Not allowed: sidecar files stay off.'); return; } root.sidecars = true; saveRoot(root); syncFolders(); toast('Edits in ' + root.name + ' are now written next to the photos.'); for (const img of S.lib) if (img.lib.fsrc && img.lib.fsrc.root === root.id && Object.keys(recipeDiff(curP(img))).length) sidecarQueue(img); };
  openDialog('Write sidecar files?', b, ft); go.focus();
}
function unlinkDialog(root) {
  const n = S.lib.filter(i => i.lib.fsrc && i.lib.fsrc.root === root.id).length;
  const b = el('div'); b.append(el('p', null, 'The ' + n.toLocaleString('en-US') + (n === 1 ? ' photo' : ' photos') + ' from ' + root.name + ' leave the library, with the edits made here' + (root.sidecars ? ' (sidecar files already written stay next to the photos)' : '') + '.'), el('p', 'note', 'The files in the folder are not touched.'));
  const ft = el('div', 'ft'), go = el('button', 'btn pri danger', 'Unlink'); go.type = 'button'; go.id = 'unlink-go'; ft.appendChild(go);
  go.onclick = async () => { go.disabled = true; await removeRoot(root); closeDialog(); };
  openDialog('Unlink ' + root.name + '?', b, ft);
}
// take photos out of the library (not the files): their records, thumbnails and open tabs
async function dropImages(gone) {
  for (const img of gone) { clearTimeout(LIB.saveT.get(img.dbid)); clearTimeout(FOLD.sideT.get(img.dbid)); LIB.memRecs.delete(img.dbid); if (img.lib.url) URL.revokeObjectURL(img.lib.url); if (img.lib.url0) URL.revokeObjectURL(img.lib.url0); }
  const keep = S.lib.filter(i => !gone.has(i)); S.lib.length = 0; for (const i of keep) S.lib.push(i); FOLD.q = FOLD.q.filter(i => !gone.has(i)); LIB.jobs = LIB.jobs.filter(i => !gone.has(i));
  if (LIB.db) { try { await libTx('photos', 'readwrite', st => { for (const img of gone) st.delete(img.dbid); }); } catch (e) {} }
  for (const img of [...S.imgs]) if (gone.has(img)) { if (S.cur === img) { const o = S.imgs.find(q => !gone.has(q)); libUnload(img); if (o) selectImage(o); } else libUnload(img); }
}
async function removeRoot(root) {
  // one pass and one transaction, so unlinking thousands of photos is quick
  await dropImages(new Set(S.lib.filter(i => i.lib.fsrc && i.lib.fsrc.root === root.id)));
  for (const k of [...FOLD.files.keys()]) if (k.startsWith(root.id + '/')) FOLD.files.delete(k);
  for (const k of [...FOLD.handles.keys()]) if (k.startsWith(root.id + '/')) FOLD.handles.delete(k);
  if (root.mode === 'server') store.set('serverFolderOff', true);
  FOLD.roots.splice(FOLD.roots.indexOf(root), 1); dbDel('folders', root.id); dbDel('folders', root.id + ':h'); if (LV.folder && LV.folder.root === root.id) LV.folder = null;
  renderStrip(); syncLibButton(); renderLibrary(); syncFolders();
  toast('Unlinked ' + root.name + '. The files in the folder are untouched.');
}
// ---- boot: bring the folders back ---------------------------------------------------------------------------------
async function loadFolders() {
  let recs = [];
  if (LIB.db) { try { recs = await libTx('folders', 'readonly', st => st.getAll()); } catch (e) { recs = []; } } else recs = [...LIB.memFolders.values()];
  const hs = new Map(); for (const r of recs || []) if (r && /:h$/.test(r.id)) hs.set(r.id.slice(0, -2), r.handle);
  for (const r of recs || []) { if (!r || /:h$/.test(r.id)) continue; const root = Object.assign({ handle: hs.get(r.id) || null, tree: null }, r); root.kept = !!root.handle;
    if (root.mode === 'live' && root.handle) { try { root.perm = await root.handle.queryPermission({ mode: 'read' }); } catch (e) { root.perm = 'prompt'; } } else root.perm = 'none';
    root.tree = folderTree(S.lib.filter(i => i.lib.fsrc && i.lib.fsrc.root === root.id).map(i => i.lib.fsrc.path)); FOLD.roots.push(root);
    if (root.mode === 'server') { root.perm = 'offline'; continue; }   // linkServer() below rescans it
    if (root.perm === 'granted') rescanRoot(root); }
  syncFolders(); linkServer();
}
// ---- the photos folder that serve.mjs shares --------------------------------------------------------------------------
// Served from this machine by serve.mjs, the library lists its photos folder (./photos, or --photos) as a folder of its
// own, rescanned on every load and whenever the tab comes back into view, so photos dropped into it just appear, and
// photos removed from it leave the library on the next scan (other folders keep them, marked missing).
// Files are read through the server (read only); Unlink hides it until "Show the photos folder" is pressed.
const SERVER_ROOT = 'fserver';
const onLocalServer = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && /^https?:$/.test(location.protocol);
const serverUrl = path => new URL('photos/' + path.split('/').map(encodeURIComponent).join('/'), location.href);
async function serverFile(path) {
  try { const r = await fetch(serverUrl(path), { cache: 'no-store' }); if (!r.ok) return null; const b = await r.blob(); return new File([b], path.split('/').pop(), { type: b.type || '' }); }
  catch (e) { return null; }
}
async function linkServer() {
  if (!onLocalServer() || store.get('serverFolderOff', false)) return null;
  if (FOLD.serverScan) return FOLD.serverScan;   // one scan at a time, so a photo is never added twice
  const run = (async () => {
    let j = null; try { const r = await fetch(new URL('api/photos', location.href), { cache: 'no-store' }); if (r.ok) j = await r.json(); } catch (e) {}
    let root = FOLD.roots.find(r => r.id === SERVER_ROOT);
    if (!j || !Array.isArray(j.photos)) { if (root) { root.perm = 'offline'; syncFolders(); } return null; }   // opened from another server, or serve.mjs stopped
    const name = String(j.folder || 'photos').split(/[\\/]/).filter(Boolean).pop() || 'photos';
    if (!root) { root = { id: SERVER_ROOT, name, mode: 'server', handle: null, created: Date.now(), count: 0, rawN: 0, skipped: 0, missing: 0, tree: null, sidecars: false }; FOLD.roots.unshift(root); }
    Object.assign(root, { name: name.slice(0, 60), mode: 'server', perm: 'granted' });
    const list = j.photos.filter(p => p && typeof p.path === 'string').map(p => ({ path: p.path, name: p.path.split('/').pop() }));
    return syncRoot(root, list);
  })();
  FOLD.serverScan = run; try { return await run; } finally { FOLD.serverScan = null; }
}
function showServerFolder() { store.del('serverFolderOff'); return linkServer(); }
{ let t = 0; const again = () => { if (document.hidden || !FOLD.roots.some(r => r.id === SERVER_ROOT) || Date.now() - t < 1500) return; t = Date.now(); linkServer(); };
  window.addEventListener('focus', again); document.addEventListener('visibilitychange', again); }
// ---- the sidebar ----------------------------------------------------------------------------------------------------
function busyFolder(root, txt) { root.busy = txt; syncFolders(); }
function buildFolderSide(L) {
  const side = el('aside', 'lside'); side.id = 'lib-side'; side.setAttribute('aria-label', 'Folders'); LIB.side = side;
  L.classList.add('has-side'); L.insertBefore(side, L.querySelector('.lgrid')); syncFolders();
}
function syncFolders() {
  const s = LIB.side; if (!s) return; s.textContent = ''; const pro = appEl.dataset.mode === 'pro'; s.hidden = !pro && !FOLD.roots.length; LIB.el.classList.toggle('side-on', !s.hidden);
  const lh = LIB.el.querySelector('.lhd'); if (lh && lh.offsetHeight) LIB.el.style.setProperty('--sidetop', lh.offsetHeight + 'px');
  const hd = el('div', 'ls-h'); hd.append(el('b', null, 'Folders'));
  const add = el('button', 'btn ln sm'); add.type = 'button'; add.id = 'folder-add'; add.append(icon('folder'), el('span', null, 'Add folder')); add.onclick = addFolder; hd.appendChild(add); s.appendChild(hd);
  const all = el('button', 'ls-i' + (!LV.folder ? ' on' : '')); all.type = 'button'; all.append(el('span', null, 'All photos'), el('i', null, String(S.lib.length))); all.onclick = () => { LV.folder = null; renderLibrary(); syncFolders(); }; s.appendChild(all);
  for (const r of FOLD.roots) {
    const box = el('div', 'ls-root'); box.dataset.root = r.id;
    const head = el('button', 'ls-i root' + (LV.folder && LV.folder.root === r.id && !LV.folder.path ? ' on' : '')); head.type = 'button'; head.append(icon('folder'), el('span', null, r.name), el('i', null, String(r.count || 0)));
    head.onclick = () => { LV.folder = { root: r.id, path: '' }; renderLibrary(); syncFolders(); }; box.appendChild(head);
    const st = el('div', 'ls-st');
    st.textContent = (r.mode === 'server' ? (r.perm === 'granted' ? 'Shared by the local server' : 'Local server not reachable') : r.mode === 'live' ? (r.perm === 'granted' ? 'Live link' : 'Live link, needs your OK again') : 'Snapshot') + (r.rawN ? ' · ' + r.rawN + ' RAW' : '') + (r.twins ? ' (' + r.twins + ' JPEG twins hidden)' : '') + (r.skipped ? ' · ' + r.skipped + ' other files skipped' : '') + (r.missing ? ' · ' + r.missing + ' missing' : '') + (FOLD.q.length && FOLD.pumping ? ' · thumbnails ' + FOLD.q.length + ' to go' : '');
    if (r.busy) st.textContent = r.busy; box.appendChild(st);
    if (r.mode === 'snapshot') box.appendChild(el('p', 'ls-note', 'This browser view cannot keep a live link; choose the folder again to refresh.'));
    if (r.mode === 'live' && r.kept === false) box.appendChild(el('p', 'ls-note', 'This browser could not keep the link: after a reload it will need choosing again.'));
    const acts = el('div', 'ls-acts');
    const btn = (label, fn, id) => { const b = el('button', 'chip', label); b.type = 'button'; if (id) b.id = id + '-' + r.id; b.onclick = fn; acts.appendChild(b); return b; };
    if (r.mode === 'server') btn('Rescan', () => rescanRoot(r), 'folder-rescan');
    else if (r.mode === 'live' && r.perm !== 'granted') btn('Reconnect', () => rescanRoot(r), 'folder-reconnect');
    else if (r.mode === 'live') btn('Rescan', () => rescanRoot(r), 'folder-rescan');
    else btn('Re-link', () => pickFolderInput(r), 'folder-relink');
    if (r.mode === 'live') { const sc = btn(r.sidecars ? 'Sidecars on' : 'Sidecars', () => sidecarDialog(r), 'folder-side'); sc.classList.toggle('on', !!r.sidecars); sc.title = 'Write edits next to the photos (photo.jpg' + SIDE_EXT + ')'; }
    btn('Unlink', () => unlinkDialog(r), 'folder-unlink');
    box.appendChild(acts);
    // RAW files are ordinary photos now (developed by the RAW engine); nothing to explain here
    // the tree, two levels open, with counts
    const tree = el('div', 'ls-tree'); const walk = (node, depth) => { for (const k of [...node.kids.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      const it = el('button', 'ls-i ls-sub' + (LV.folder && LV.folder.root === r.id && LV.folder.path === k.path ? ' on' : '')); it.type = 'button'; it.style.paddingLeft = (14 + depth * 12) + 'px'; it.append(el('span', null, k.name), el('i', null, String(k.n)));
      it.onclick = () => { LV.folder = { root: r.id, path: k.path }; renderLibrary(); syncFolders(); }; tree.appendChild(it); if (depth < 6) walk(k, depth + 1); } };
    if (r.tree) walk(r.tree, 0); box.appendChild(tree); s.appendChild(box);
  }
  if (onLocalServer() && store.get('serverFolderOff', false)) { const b = el('button', 'chip', 'Show the photos folder'); b.type = 'button'; b.id = 'folder-server-show'; b.onclick = showServerFolder; s.appendChild(b); }
  const sup = folderSupport(); const ft = el('p', 'ls-sup'); ft.id = 'folder-support';
  ft.textContent = 'Folder access here: ' + (sup.live ? (sup.framed ? 'live link if this frame allows it, otherwise choose-again' : 'live link') : sup.fallback ? 'choose again to refresh (no live link in this view)' : 'not available') + '.';
  s.appendChild(ft);
}
const inFolder = img => { const f = LV.folder; if (!f) return true; const s = img.lib.fsrc; return !!s && s.root === f.root && (!f.path || s.path === f.path || s.path.startsWith(f.path + '/')); };
// registered after 86-keys has defined the command list
setTimeout(() => CMD_EXTRA.push(() => libVisible() ? [{ g: 'Library', name: 'Add folder…', keys: '', run: addFolder }, { g: 'Library', name: 'Test folder access', keys: '', run: () => { const r = folderSupport(); toast('Folder access: ' + r.path + '. Live picker ' + (r.live ? 'present' : 'absent') + (r.framed ? ', in a frame' : '') + '.', 4200); } }] : []), 0);
// ============================================================================
// Actions: Auto, copy/paste, share link, export, dialogs, Claude as retoucher
// ============================================================================
function runAuto() {
  if (!S.cur || !S.cur.stats) return; endIntro();
  const t = autoParams(S.cur.stats);
  const I = S.cur, sc = sceneGuess(I.stats), pr = printRange(I.stats), print = !!pr; if (print) sc.backlit = false;
  // the source clean-ups (descreen, impulse noise, stripes) are worked out once per setting: set them at once, not tweened
  const got = {}; for (const k of AUTO_INSTANT) if (k in t) { P[k] = got[k] = t[k]; delete t[k]; }
  const lev = autoTilt(I, P.geo); if (lev != null) { P.geo.angle = lev; refitCrop(); }
  tweenTo(t, 650).then(() => {
    // backlit: global sliders cannot lift a face against a window without blowing the window, so Auto adds a subject lift
    if (GL && sc.backlit && S.cur === I && !P.masks.some(m => m.type === 'subject') && P.masks.length < MAXM) { const r = subjectMask(I); if (r.cover > 0.06 && r.cover < 0.6) { const m = newMask('subject', { raster: r.raster }); Object.assign(m.adj, subjectLift(r, sc)); m.name = 'Subject (Auto)'; P.masks.push(m); syncAll(); invalidate(0); } }
    commit('Auto tone'); });
  const fx = [got.descreen > 0 && 'halftone screen', got.impulse > 0 && 'impulse noise', got.stripes > 0 && 'stripes', lev != null && 'levelled ' + Math.abs(lev).toFixed(1) + '°'].filter(Boolean);
  toast((print ? 'Auto: a print or document, so the paper is set to white and the ink ' + (printTone(pr).black ? 'to black' : 'as dark as Blacks goes') : sc.backlit ? 'Auto: tones from the histogram, and the subject lifted against the bright background' : 'Auto: set from this photo’s histogram and colour statistics') + (fx.length ? '. Also fixed: ' + fx.join(', ') : ''), fx.length ? 3200 : 2400);
}
const AUTO_INSTANT = ['impulse', 'impulseWin', 'stripes', 'stripeDir', 'descreen'];
// Auto's straightening: only a clear, small tilt (0.3° to 5°: more is likely meant), on a frame not yet rotated,
// flipped or levelled by hand, and only when the winning line is plainly stronger than level. Null to leave it.
function autoTilt(I, g) {
  if (!I || !I.proxy || g.rot || g.flipH || g.flipV || g.angle || g.perspV || g.perspH) return null;
  const info = {}, a = findHorizon(I, info);
  return a == null || info.conf < 1.15 || Math.abs(a) < 0.3 || Math.abs(a) > 5 ? null : Math.round(a * 10) / 10;
}

// ---- dialogs --------------------------------------------------------------------------------
let dlgEl = null, dlgReturn = null;
function openDialog(title, body, foot) {
  closeDialog(); dlgReturn = document.activeElement;
  const d = el('div', 'dlg'), box = el('div', 'box'), h = el('h2', null, title), bd = el('div', 'bd');
  box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', title);
  const x = ibtn('x', 'Close', closeDialog); h.appendChild(x); bd.appendChild(body); box.append(h, bd); if (foot) box.appendChild(foot);
  d.appendChild(box); d.addEventListener('pointerdown', e => { if (e.target === d) closeDialog(); });
  appEl.appendChild(d); dlgEl = d; x.focus(); return d;
}
function closeDialog() { if (dlgEl) { if (dlgEl.classList.contains('ask-d') && askShown()) { clearTimeout(askUI.t); askUI.t = setTimeout(askDismiss, 6000); } dlgEl.remove(); dlgEl = null; if (expUrl) { URL.revokeObjectURL(expUrl); expUrl = null; } if (dlgReturn && dlgReturn.focus) dlgReturn.focus(); } }
function openAbout() {
  const b = el('div');
  const p = (t) => { const e = el('p'); e.textContent = t; b.appendChild(e); return e; };
  const hb = (t, rest) => { const e = el('p'), s = el('b', null, t); e.append(s, document.createTextNode(' ' + rest)); b.appendChild(e); };
  hb('What is real.', GL ? 'Every slider drives a GPU pipeline that runs in this page: ' + (E.float ? '16-bit half-float' : '8-bit (this GPU cannot render to float)') + ' linear-light buffers, a filmic shoulder, OKLab colour work, a three-band detail pyramid, dark-channel dehaze, bilateral noise reduction, bloom and halation, and up to ' + MAXM + ' local masks that can be added, subtracted or intersected. Sky and Subject masks are computed from the picture in JavaScript. EXIF is read from the JPEG bytes here, and its orientation is honoured. Edits are a recipe; the pixels of your photo are never changed.' : 'This browser has no WebGL2, so the page is running a reduced canvas pipeline: tone, white balance, curves, looks, saturation, vignette, grain and crop. Masks, the colour mixer, detail and optics need WebGL2.');
  hb('What is simplified.', 'Photos open as 8-bit sRGB and are worked on at up to ' + SRC_MAX + ' px on the long edge; camera RAW files (Canon, Nikon, Sony, Fujifilm, Panasonic, OM System and Olympus, Pentax, Leica, Hasselblad, Phase One, Samsung, Sigma and DNG) are developed with the camera\'s white balance by FlashRaw, an open-source RAW decoder (MIT licence) that loads only when you open one. Where the GPU renders in float, a RAW is developed in half-float: the camera-style base curve is fitted to the decoder\'s own look for each file and keeps rising past display white, so Highlights, Whites and Exposure can bring back what the camera rendering blew out, and shadows lifted far keep their smooth gradations. A file whose look the fit cannot match closely, and every RAW on a GPU without float, is edited as an 8-bit rendering. There is no colour management beyond sRGB. Looks are original recipes with invented names, not copies of any product. Subject selection is a saliency estimate, not a trained segmenter. The three sample photographs are ordinary 8-bit JPEGs embedded in this page; procedural shader scenes stand in only when they cannot be decoded. Heal blends a source patch into up to ' + MAX_SPOTS + ' spots, and Clone copies one exactly; neither synthesises texture. Exports of your own photos are rendered in tiles at the original size. Lens blur uses the Subject mask as its only depth. Soft proof imitates a matte paper; it is not a measured printer profile. Auto level looks for one long horizontal edge. The edit replay is a WebM recorded from a canvas in this page.');
  hb('Privacy.', 'A photo you open stays in this page. Nothing is uploaded. If Claude is available and you ask it to retouch, one small rendition (768 px) of the current edit goes to Claude with your request, and the page says so at that moment. Share links carry the recipe only. If an agent is connected through the agent relay (More > Agent relay), what it asks for, such as a preview or an export, goes through that relay to the agent. On a site that has its own relay, this tab keeps a connection to it, with nothing sent until an agent you signed in with the code asks; Turn off there stops it.');
  hb('Storage.', 'Photos you open are kept in this browser\u2019s own storage (IndexedDB) for the Library: the original file, a small thumbnail and the edit recipe, so they are there next time. They never leave this device. Delete a photo in the Library to remove its copy; clearing this site\u2019s data in the browser removes them all. Presets, snapshots and edits to the built-in photo are kept here too.' + (!LIB.db || LIB.full ? ' Right now this browser is not letting the page store photos, so the Library lasts only until the page closes.' : ''));
  p('One file, written by Claude.').style.color = 'var(--t1)';
  openDialog('About ' + APP_NAME, b);
}

// ---- agent relay: lets remote agents use the editor's tools through a hosted relay (relay/server.mjs) ----
// On a deployment that names its relay (relay.json), the tab has a private session with no setup: the dialog shows the
// address to add in Claude and the code to confirm with. A relay of your own (address and token) can be set below.
function openRelay() {
  const b = el('div'), saved = store.get('agentRelay', null) || {};
  const R = () => window.__vignetteRelay;
  const intro = el('p', 'note');
  // the deployment's relay: address to add, pairing code, on/off
  const auto = el('div'); auto.id = 'relay-auto';
  auto.appendChild(el('p', 'note', 'In Claude (web, desktop or mobile: Settings > Connectors > Add custom connector, or Claude Code: claude mcp add --transport http), add this address:'));
  const addr = el('div', 'field'), ai = el('input', 'tin'); ai.id = 'relay-mcp-url'; ai.readOnly = true; ai.spellcheck = false;
  const cp = el('button', 'btn ln', 'Copy'); cp.type = 'button'; cp.onclick = () => { navigator.clipboard && navigator.clipboard.writeText(ai.value).then(() => toast('Address copied'), () => { ai.select(); }); };
  addr.append(ai, cp);
  auto.appendChild(addr);
  auto.appendChild(el('p', 'note', 'When it asks for a code, enter this one. Each code works once, for this browser only.'));
  const code = el('div'); code.id = 'relay-code'; code.style.cssText = 'font:600 26px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.12em;margin:4px 0 10px;user-select:all';
  auto.appendChild(code);
  const arow = el('div', 'field'), onb = el('button', 'btn ln'), nb = el('button', 'btn ln', 'Sign agents out');
  onb.type = nb.type = 'button'; onb.id = 'relay-toggle'; nb.id = 'relay-new-session';
  nb.title = 'Starts a new private session: agents connected before can no longer use this editor until they sign in again';
  onb.onclick = () => { const s = R().status(); R().setAuto(s.autoOff); show(); };
  nb.onclick = () => { R().newSession(); toast('Agents signed out. Connect again with the new code.'); };
  arow.append(onb, nb); auto.appendChild(arow);
  // a relay of your own
  const own = el('details'); own.id = 'relay-own';
  own.appendChild(el('summary', null, 'Your own relay'));
  own.appendChild(el('p', 'note', 'Paste the address and token of a relay you run (see AGENTS.md). Agents then use the relay’s token, or sign in with it.'));
  const f1 = el('div', 'field'), u = el('input', 'tin'); u.type = 'url'; u.id = 'relay-url'; u.placeholder = 'https://your-relay.onrender.com'; u.value = saved.url || ''; u.spellcheck = false; u.autocomplete = 'off'; f1.appendChild(u);
  const f2 = el('div', 'field'), t = el('input', 'tin'); t.type = 'password'; t.id = 'relay-token'; t.placeholder = 'Relay token'; t.value = saved.token || ''; t.autocomplete = 'off'; f2.appendChild(t);
  for (const i of [u, t]) i.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') go(); });
  const row = el('div', 'field'), cb = el('button', 'btn ln', 'Connect'), db = el('button', 'btn ln', 'Disconnect and forget');
  cb.type = db.type = 'button'; cb.id = 'relay-connect'; db.id = 'relay-forget';
  row.append(cb, db); own.append(f1, f2, row);
  const st = el('p', 'note'); st.id = 'relay-status'; st.setAttribute('aria-live', 'polite');
  const words = { off: 'Not connected.', connecting: 'Connecting…', waiting: 'Waiting for the relay…', connected: 'Connected. Agents you sign in can use this editor while this tab is open.', error: 'Not connected.' };
  const show = () => {
    const s = R() ? R().status() : { state: 'off' };
    st.textContent = (words[s.state] || '') + (s.message && s.state !== 'connecting' ? ' ' + s.message : ''); st.dataset.state = s.state;
    intro.textContent = 'Lets an AI agent that is not on this computer, such as Claude on the web, use this editor. Keep this tab open while it works; the photo stays here and only what the agent asks for (a preview, an export) goes to it.';
    const showAuto = !!s.auto && !s.manual;
    auto.hidden = !showAuto;
    ai.value = s.mcpUrl || (s.auto ? s.auto.replace(/\/+$/, '') + '/mcp' : '');
    code.textContent = s.code || (s.autoOff ? 'Off' : '…');
    onb.textContent = s.autoOff ? 'Turn on' : 'Turn off';
    nb.disabled = !!s.autoOff;
    // a relay of your own: the address to add, and the code also signs in to it
    if (s.manual && s.mcpUrl) { own.open = true; }
    if (!s.auto) own.open = true;
  };
  const go = () => {
    const url = u.value.trim(), token = t.value.trim();
    if (!url || !token) { toast('Enter the relay address and its token'); return; }
    store.set('agentRelay', { url, token }); if (R()) R().apply(); show();
  };
  cb.onclick = go; db.onclick = () => { store.del('agentRelay'); u.value = ''; t.value = ''; if (R()) { if (R().status().auto) R().apply(); else R().disconnect(); } show(); };
  b.append(intro, auto, own, st);
  const d = openDialog('Agent relay', b); show();
  const on = () => { if (!d.isConnected) { window.removeEventListener('vignette-relay', on); return; } show(); };
  window.addEventListener('vignette-relay', on);
}
window.addEventListener('vignette-relay', e => { if (e.detail && e.detail.notice) toast(e.detail.notice, 4000); });

// ---- share link ----------------------------------------------------------------------------------
function recipeCode() { const I = S.cur; const idx = I.kind === 'demo' ? DEMO_ORDER.indexOf(I.key) : I.kind === 'sample' ? 5 + SAMPLE_ORDER.indexOf(I.key) : 'u'; return 'r' + idx + '-' + encodeRecipe(P); }
function applyCode(code, quiet) {
  const m = /^#?r([0-9u])-([0-9A-Za-z]+)$/.exec(String(code).trim()); if (!m) return false;
  const d = decodeRecipe(m[2]); if (!d || typeof d !== 'object') return false;
  let img = S.cur; if (m[1] !== 'u') { img = S.imgs.find(i => i.key === (+m[1] >= 5 ? SAMPLE_ORDER[+m[1] - 5] : DEMO_ORDER[+m[1]])) || S.cur; }
  if (!img) return false;
  if (img !== S.cur) selectImage(img);
  cancelTweens(); setP(sanitizeRecipe(d)); commit('Recipe from link');
  if (!quiet) toast('Recipe applied');
  return true;
}
function openShare() {
  const code = recipeCode(); try { history.replaceState(null, '', '#' + code); } catch (e) { try { location.hash = code; } catch (e2) {} }
  const b = el('div'), p1 = el('p'); p1.textContent = 'The edit recipe is now in this page’s address. Copy the page link (your browser’s address bar, or Share) and it reopens with this edit applied.'; b.appendChild(p1);
  const f = el('div', 'field'), inp = el('input'); inp.type = 'text'; inp.readOnly = true; inp.id = 'share-code'; inp.value = '#' + code; inp.setAttribute('aria-label', 'Recipe code');
  const cp = el('button', 'btn pri', 'Copy code'); cp.type = 'button';
  cp.onclick = () => { const done = () => { cp.textContent = 'Copied'; setTimeout(() => { cp.textContent = 'Copy code'; }, 1400); }; try { navigator.clipboard.writeText(inp.value).then(done, () => { inp.select(); }); } catch (e) { inp.select(); } };
  f.append(inp, cp); b.appendChild(f);
  const hasBrush = P.masks.some(m => m.type === 'brush');
  const n = el('p', 'note'); n.textContent = code.length + ' characters. It holds the sliders, curves, look, crop and computed masks' + (hasBrush ? '; painted brush masks are too large for a link and are left out' : '') + '. The photo itself is never in the link' + (S.cur.kind === 'user' ? ', so on another device the recipe opens on a built-in photo and can be pasted onto any picture.' : '.'); b.appendChild(n);
  const f2 = el('div', 'field'), in2 = el('input'); in2.type = 'text'; in2.id = 'share-in'; in2.placeholder = 'Paste a recipe code to apply it here';
  const ap = el('button', 'btn ln', 'Apply'); ap.type = 'button'; ap.onclick = () => { if (applyCode(in2.value)) closeDialog(); else toast('That is not a ' + APP_NAME + ' recipe code'); };
  in2.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') ap.onclick(); });
  f2.append(in2, ap); b.appendChild(f2);
  openDialog('Share this edit', b);
}

// ---- export ----------------------------------------------------------------------------------------
let expUrl = null;
const canvasBlob = (cv, type, q) => new Promise(res => cv.toBlob(res, type, q));
function renderCanvas(p, w, h, s, sharp) { // one recipe, rendered through the pipeline to a 2-D canvas
  const img = S.cur;
  if (!GL) return cpuRender(img, p, w, h, false).after;
  const pipe = E.pipe(); syncMasks(img, p);
  renderWith(pipe, img, p, w, h, 0, { scale: s, sel: -1, outSharp: [0, 0.4, 0.8, 1.3][sharp || 0], seed: 0 });
  const px = E.readFinal(pipe); E.freePipe(pipe); lastPipeKey = ''; lutKey = '';
  for (let i = 3; i < px.length; i += 4) px[i] = 255;
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.buffer), w, h), 0, 0);
  return cv;
}
function rawOf(p) { const r = newP(); r.geo = JSON.parse(JSON.stringify(p.geo)); r.spots = JSON.parse(JSON.stringify(p.spots || [])); return r; }
function cornerMark(x, W, H) { const fs = Math.max(11, Math.round(Math.min(W, H) * 0.022)); x.save(); x.font = '500 ' + fs + 'px Inter, system-ui, sans-serif'; x.textAlign = 'right'; x.textBaseline = 'alphabetic'; x.shadowColor = 'rgba(0,0,0,.6)'; x.shadowBlur = fs * 0.5; x.fillStyle = 'rgba(255,255,255,.86)'; x.fillText('edited in ' + APP_NAME, W - fs * 0.9, H - fs * 0.8); x.restore(); }
function composePair(after, before, layout, mark) {
  const w = after.width, h = after.height, cv = document.createElement('canvas'), fs = Math.max(10, Math.round(Math.min(w, h) * 0.02));
  const tag = (x, t, px, py) => { x.save(); x.font = '600 ' + fs + 'px Inter, system-ui, sans-serif'; x.textBaseline = 'top'; const tw = x.measureText(t).width; x.fillStyle = 'rgba(0,0,0,.55)'; x.fillRect(px, py, tw + fs * 1.2, fs * 1.9); x.fillStyle = '#fff'; x.fillText(t, px + fs * 0.6, py + fs * 0.45); x.restore(); };
  let x;
  if (layout === 'pair') { const tall = h > w * 1.05 || true, gap = Math.max(2, Math.round(w * 0.012)); cv.width = w * 2 + gap; cv.height = h; x = cv.getContext('2d'); x.fillStyle = '#0c0c0c'; x.fillRect(0, 0, cv.width, cv.height); x.drawImage(before, 0, 0); x.drawImage(after, w + gap, 0); tag(x, 'BEFORE', fs, fs); tag(x, 'AFTER', w + gap + fs, fs); }
  else { cv.width = w; cv.height = h; x = cv.getContext('2d'); x.drawImage(after, 0, 0); x.drawImage(before, 0, 0, w >> 1, h, 0, 0, w >> 1, h); x.fillStyle = '#fff'; x.fillRect((w >> 1) - 1, 0, Math.max(2, Math.round(w / 600)), h); tag(x, 'BEFORE', fs, fs); tag(x, 'AFTER', (w >> 1) + fs, fs); }
  if (mark) cornerMark(x, cv.width, cv.height);
  return cv;
}
const fileBase = () => S.cur.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'photo';
const fmtBytes = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
// ---- Claude as retoucher -----------------------------------------------------------------------------
const __last = { export: null, ask: null };
const ASK_SUG = ['Faded 70s postcard', 'Moody blue hour', 'Clean and bright', 'Surprise me'];
const ASK_SUG_FOR = { portrait: ['Soft, warm skin', 'Quiet, soft portrait', 'Let the red blouse sing', 'Surprise me'], skyline: ['Make the yellow cab pop', 'Golden afternoon light', 'Moody city film', 'Surprise me'],
  waterfall: ['Richer greens, hold the water', 'Moody rainforest', 'Bright and airy', 'Surprise me'],
  beach: ['Warm late-afternoon light', 'Deeper turquoise sea', 'Faded summer postcard', 'Surprise me'],
  camera: ['Moody black and white', 'Warm skin, cool shadows', 'Grainy flash film', 'Surprise me'] };
let askCtl = null, askBusy = false, askRepairs = 0, askCool = 0, askNoImg = false, askNoTools = false, askLastText = '';
// the Claude panel: one button on the photo opens and closes it; closed by default, remembered per viewer
S.claudeOpen = store.get('claudeOpen', false) === true;
function syncAskPanel() {
  const a = $('#ask'), b = $('#b-claude'); if (!a) return;
  // on a phone a finished reply stands alone (the field comes back when it is dismissed), so together they never sit on the photo
  const open = !!S.sample && S.claudeOpen && !S.cull && !(isPhone() && askShown()), mini = !open && !!S.sample && !$('#ask-st').hidden;
  a.hidden = !(open || mini); a.classList.toggle('mini', mini);
  if (b) { b.setAttribute('aria-expanded', open ? 'true' : 'false'); }
  placeFix();
}
function toggleClaude(force) {
  if (force == null && isPhone() && askShown() && S.claudeOpen) { askDismiss(); setTimeout(() => $('#ask-in').focus(), 30); return; }   // the reply is in the way of the field: put it away first
  if (!S.sample) { developShow(); return; }   // without Claude the one button is the rule-based Fix it, and says so
  const was = S.claudeOpen; S.claudeOpen = force == null ? !S.claudeOpen : !!force; store.set('claudeOpen', S.claudeOpen);
  ghostClear(); syncAskPanel();
  const a = $('#ask');
  if (S.claudeOpen && !was) { if (!reduceMotion) { a.classList.remove('opening'); void a.offsetWidth; a.classList.add('opening'); setTimeout(() => a.classList.remove('opening'), 260); } if (!coarse) setTimeout(() => $('#ask-in').focus(), 30); }
  if (!S.claudeOpen && document.activeElement === $('#ask-in')) $('#ask-in').blur();
}
function showAsk(on) {
  const a = $('#ask'); syncClaudeUI(); if (!on) { a.hidden = true; placeFix(); return; } a.classList.add('has-hint'); hint(null);
  const sg = $('#ask-sug'); sg.textContent = ''; sg.hidden = false; ctaChips(sg); syncCta(); (ASK_SUG_FOR[S.cur && S.cur.key] || ASK_SUG).forEach(t => { const c = el('button', 'chip', t); c.type = 'button'; c.onpointerdown = e => e.preventDefault(); c.onclick = () => { $('#ask-in').value = t; askClaude(t); }; sg.appendChild(c); });
  syncAskPanel(); requestAnimationFrame(placeFix);
}
function askUI(o) { // o: {busy, text, steps, btn:[label, fn], priv}
  const a = $('#ask'), st = $('#ask-st'), simple = appEl.dataset.mode === 'simple'; st.hidden = !(o.busy || o.text); $('#ask-pulse').style.display = o.busy ? '' : 'none';
  // the work happens on the photo: the caption at the top says what is going on; the panel is a one-line pill in both modes,
  // and a finished reply is one line docked at the bottom edge (Undo, Details, close) that hides itself after 6 s
  a.classList.add('pill'); a.classList.toggle('working', !!o.busy); st.classList.remove('open'); clearTimeout(askUI.t);
  const res = !o.busy && !!o.text; a.classList.toggle('res', res);
  $('#ask-tx').textContent = o.busy ? (simple ? 'Claude is working' + (o.steps ? '' : '…') : lastLine(o.text) || 'Working…') : o.text || ''; if (o.steps != null) $('#ask-steps').textContent = o.steps;
  if (res) { askUI.full = { text: o.text, steps: o.steps != null ? o.steps : $('#ask-steps').textContent }; $('#ask-head').textContent = headline(o.text); }
  $('#ask-more').hidden = !res || (headline(o.text) === String(o.text).trim() && !(askUI.full && askUI.full.steps)); $('#ask-x').hidden = !res;
  const btn = $('#ask-btn'); if (o.btn) { btn.hidden = false; btn.textContent = res && o.btn[0] === 'Undo all' ? 'Undo' : o.btn[0]; btn.onclick = e => { e.stopPropagation(); o.btn[1](); }; } else btn.hidden = true;
  const pv = $('#ask-priv'); if (o.priv != null) { pv.textContent = o.priv; pv.hidden = !o.priv || simple; }
  const go = $('#ask-go'); go.textContent = ''; go.appendChild(icon(o.busy ? 'stop' : 'send')); go.setAttribute('aria-label', o.busy ? 'Stop' : 'Send');
  if (res) askUI.t = setTimeout(() => { if (!document.querySelector('.dlg.ask-d')) askDismiss(); }, 6000);
  syncAskPanel();
}
// the first sentence, short enough for one line
function headline(t) { t = String(t || '').replace(/\s+/g, ' ').trim(); const m = /^(.{12,}?[.!?])(\s|$)/.exec(t); let h = m ? m[1] : t; if (h.length > 72) h = h.slice(0, 70).replace(/\s+\S*$/, '') + '…'; return h; }
function lastLine(t) { t = String(t || '').replace(/\s+/g, ' ').trim(); const p = t.split(/(?<=[.!?])\s+/); return p[p.length - 1].slice(-90); }
const askShown = () => { const a = $('#ask'); return !!a && a.classList.contains('res') && !$('#ask-st').hidden; };
function askDismiss() {
  const a = $('#ask'); clearTimeout(askUI.t); $('#ask-st').hidden = true; a.classList.remove('res'); __last.askDismissed = Date.now(); syncAskPanel();
}
function askDetails() {
  const f = askUI.full; if (!f) return; clearTimeout(askUI.t);
  const b = el('div', 'ask-sheet'); String(f.text || '').split(/\n+/).filter(Boolean).forEach(p => b.appendChild(el('p', null, p)));
  const parts = String(f.steps || '').split(/\s{2}·\s{2}/), tail = /\s{3}\(([^)]*)\)$/.exec(parts[parts.length - 1] || '');
  if (tail) parts[parts.length - 1] = parts[parts.length - 1].slice(0, tail.index);
  const ch = parts.map(x => x.trim()).filter(Boolean); if (ch.length) { b.appendChild(el('b', null, 'Changes')); const ul = el('ul'); ch.forEach(c => ul.appendChild(el('li', null, c))); b.appendChild(ul); }
  if (tail) b.appendChild(el('p', 'meta', tail[1]));
  openDialog('Claude', b); dlgEl.classList.add('ask-d');
}
// Fix it and Ideas always sit above the ask bar, whatever its height, so the bar never swallows their taps
function placeFix() {
  const a = $('#ask'), f = $('#b-claude'); if (!a || !f) return;
  const h = a.hidden ? 0 : a.offsetHeight + (isPhone() ? 8 : 14);
  const base = isPhone() ? 10 : 12, b = h ? h + 8 : base; f.style.bottom = b + 'px';
  const g = $('#ghosttip'); if (g) g.style.bottom = (b + 52) + 'px';
  const c = $('#crit'); if (c) c.style.bottom = (b + 56) + 'px';
}
async function renditionBlob(long) {
  if (!GL) { const r = cpuRender(S.cur, P, ...fitWH(long), false); return canvasBlob(r.after, 'image/jpeg', 0.86); }
  const img = S.cur, [ow, oh] = outSize(img, P.geo), s = Math.min(1, long / Math.max(ow, oh)), w = Math.round(ow * s), h = Math.round(oh * s);
  await impulseReady(img, P); await layersReady(P);
  const pipe = E.pipe(); syncMasks(img, P); renderWith(pipe, img, P, w, h, 0, { scale: s, sel: -1 });
  const px = E.readFinal(pipe); E.freePipe(pipe); for (let i = 3; i < px.length; i += 4) px[i] = 255;
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.buffer), w, h), 0, 0);
  return canvasBlob(cv, 'image/jpeg', 0.86);
}
const fitWH = long => { const [ow, oh] = outSize(S.cur, P.geo), s = Math.min(1, long / Math.max(ow, oh)); return [Math.round(ow * s), Math.round(oh * s)]; };
function renderedStats() { // tonal facts about the current result, for Claude to check its own work
  const d = scopeFresh(); if (!d) return null; const { px } = d, h = new Uint32Array(256); let n = 0, r = 0, g = 0, b = 0, ch = 0, cl = 0;
  for (let i = 0; i < px.length; i += 4) { const y = (px[i] * 54 + px[i + 1] * 183 + px[i + 2] * 19) >> 8; h[y]++; n++; r += px[i]; g += px[i + 1]; b += px[i + 2]; if (px[i] >= 254 || px[i + 1] >= 254 || px[i + 2] >= 254) ch++; if (px[i] <= 1 && px[i + 1] <= 1 && px[i + 2] <= 1) cl++; }
  const pct = p => { let a = 0; for (let i = 0; i < 256; i++) { a += h[i]; if (a >= n * p) return Math.round(i / 2.55); } return 100; };
  return { luminance_percentiles_0_100: { p1: pct(0.01), p10: pct(0.1), p50: pct(0.5), p90: pct(0.9), p99: pct(0.99) }, mean_rgb_0_100: [r, g, b].map(v => Math.round(v / n / 2.55)), clipped_highlights_percent: +(ch / n * 100).toFixed(2), clipped_shadows_percent: +(cl / n * 100).toFixed(2) };
}
function stateForClaude() {
  const d = recipeDiff(P), o = {}; for (const k in d) if (k !== 'masks' && k !== 'geo') o[k] = d[k];
  return { settings_changed_from_neutral: o, crop_aspect: P.geo.aspect, straighten_degrees: P.geo.angle, masks: P.masks.map((m, i) => ({ index: i, type: m.type, name: m.name, on: m.on, invert: m.invert, ...(m.layer != null ? { shapes_layer: P.layers.findIndex(l => l.id === m.layer) } : { adjustments: Object.fromEntries(Object.entries(m.adj).filter(([k, v]) => v !== 0)) }) })),
    layers: P.layers.map((L, i) => { const h = layerMaskHead(L); return { index: i, name: L.name, visible: L.on, blend: L.blend, opacity: L.opacity, center: [+L.x.toFixed(3), +L.y.toFixed(3)], scale: +L.scale.toFixed(3), rotation: L.rot, flip: L.flipH, exposure: L.exposure, contrast: L.contrast, saturation: L.saturation, mask: h >= 0 ? { type: P.masks[h].type, index: h, invert: P.masks[h].invert } : null }; }),
    rendered_result: renderedStats() };
}
const ADJ_DOC = 'exposure (-5..5 stops), contrast, highlights, shadows, whites, blacks, temp (+ warmer, - cooler), tint (+ magenta, - green), vibrance, saturation, texture, clarity, dehaze (all -100..100), sharpen (0..150), sharpMask (0..100), nr and nrColor (noise reduction 0..100), impulse (0..100 salt-and-pepper / impulse noise removal; remove_impulse_noise reports what it did), moire (0..100 colour moiré removal), stripes (0..100 row and column stripe removal; remove_stripe_noise reports what it did), deband (0..100 smooths posterised steps in smooth gradients such as skies; remove_banding), descreen (0..100 removes the halftone dot screen of a scanned printed picture and its moiré; remove_halftone reports what it found), hdr (0..100 HDR look: local tone mapping that pulls detail out of blown highlights and blocked shadows), hdrDetail, hdrBright, hdrContrast, hdrColor (-100..100, its detail and S-curves; apply_hdr_look sets them together), vignette (-100 darkens the corners), grain (0..100), grainSize, grainRough (0..100), halation (0..100, red glow around lights), bloom (0..100), ca (-100..100 colour fringing), lookAmt (0..100 strength of the film look)';
// the editor's own functions, offered to Claude. Every call is validated, animated and lands in History.
function makeTools(log) {
  let chain = Promise.resolve();
  const q = fn => (input, ctx) => { const run = chain.then(async () => { if (ctx && ctx.signal && ctx.signal.aborted) throw new Error('stopped'); return fn(input || {}); }); chain = run.catch(() => {}); return run; };
  const done = async (label, target, ms) => { log(label); if (target) await tweenTo(target, ms || 520); syncAll(); invalidate(0); commit('Claude: ' + label); };
  const adjIn = (src, lim) => { const out = {}; for (const k in src) { if (!(k in lim)) continue; const v = Number(src[k]); if (!Number.isFinite(v)) continue; out[k] = clamp(v, lim[k][0], lim[k][1]); } return out; };
  const scal = {}; for (const k in DEF) if (typeof DEF[k] === 'number') scal[k] = rangeOf(k);
  const madj = {}; MASK_ADJ.forEach(k => { madj[k] = k === 'exposure' ? [-4, 4] : k === 'moire' || k === 'noise' || k === 'blur' ? [0, 100] : [-100, 100]; });
  const num = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? clamp(v, lo, hi) : d; };
  const short = o => Object.entries(o).slice(0, 5).map(([k, v]) => (NAMES[k] || k) + ' ' + (v > 0 ? '+' : '') + (Math.abs(v) < 10 && v % 1 ? v.toFixed(2) : Math.round(v))).join(', ') + (Object.keys(o).length > 5 ? ' …' : '');
  return [
    { name: 'get_photo_state', description: 'Returns the current settings, the list of masks and tonal statistics of the rendered result (luminance percentiles, mean colour, clipping). Use it to check your work after changes.', inputSchema: { type: 'object', properties: {} },
      execute: q(async () => { await new Promise(r => setTimeout(r, 260)); return stateForClaude(); }) },
    { name: 'set_adjustments', description: 'Sets global sliders. Pass only the ones you want to change, as absolute values. Returns the values applied. Sliders: ' + ADJ_DOC + '.', inputSchema: { type: 'object', properties: { values: { type: 'object', description: 'slider name to number', additionalProperties: { type: 'number' } } }, required: ['values'] },
      execute: q(async i => { const v = adjIn(i.values && typeof i.values === 'object' ? i.values : i, scal); if (!Object.keys(v).length) throw new Error('no known slider names in values'); await done(short(v), v); return { applied: v }; }) },
    { name: 'remove_impulse_noise', description: 'Removes impulse noise: salt-and-pepper specks, dead or hot pixels, isolated random-valued pixels. Each pixel is compared with the median and median absolute deviation (MAD) of its window and only outliers are replaced, by the median of their clean neighbours, so detail elsewhere is untouched. strength 0..100 (0 turns it off; 50 is a sound start; higher catches fainter specks but may take fine points like stars), window 3 (default, keeps finer detail) or 5 (denser noise). Returns how many pixels were restored.', inputSchema: { type: 'object', properties: { strength: { type: 'number' }, window: { type: 'number', enum: [3, 5] } }, required: ['strength'] },
      execute: q(async i => {
        const s = num(i.strength, 0, 100, 50), win = Number(i.window) === 5 ? 5 : Number(i.window) === 3 ? 3 : P.impulseWin;
        P.impulse = Math.round(s); P.impulseWin = win;
        const r = await impulseReady(S.cur, P);
        await done(s > 0 ? 'Impulse noise ' + P.impulse + ', ' + win + '×' + win : 'Impulse noise off');
        if (!(s > 0)) return { applied: { strength: 0 } };
        if (!r) return { applied: { strength: P.impulse, window: win }, note: GL ? 'set; this photo (camera RAW, float source) is not cleaned by this tool' : 'needs WebGL2' };
        return { applied: { strength: P.impulse, window: win }, pixels_restored: r.n, percent_of_pixels: +(r.n / (r.w * r.h) * 100).toFixed(3), size: [r.w, r.h], ms: r.ms };
      }) },
    { name: 'remove_moire', description: 'Removes colour moiré: rainbow bands, waves and blotches of false colour where a fine pattern (fabric, a screen, a fence, feathers) beats against the sensor. Colour is refitted to follow lightness, so colour that swings without a matching change in lightness is replaced; lightness and detail are untouched. strength 0..100 (0 turns it off; 40 to 60 suits most moiré; high values also flatten fine colour texture). Moiré is usually local: for one area, add a mask (add_mask or select_region) with adjustments { moire: 80 } instead, which works at full strength inside the mask.', inputSchema: { type: 'object', properties: { strength: { type: 'number' } }, required: ['strength'] },
      execute: q(async i => { const s = Math.round(num(i.strength, 0, 100, 50)); await done(s > 0 ? 'Moiré ' + s : 'Moiré off', { moire: s }); return { applied: { strength: s }, note: s > 0 ? 'check with get_preview, zoomed into the patterned area (crop or a large long_edge)' : undefined }; }) },
    { name: 'remove_banding', description: 'Removes gradient banding (posterisation): the visible steps of colour or brightness in smooth gradients such as skies, walls, studio backdrops and vignettes, left by 8-bit JPEGs, heavy compression or strong edits. Each pixel in a smooth place takes the mean of point pairs mirrored around it, which follows a ramp exactly, so the steps become a smooth ramp; edges, wires, texture and noise are left alone. strength 0..100 (0 turns it off; 40 to 60 suits most skies; higher reaches wider and accepts steps of several levels). Not for fine horizontal or vertical sensor lines: that is remove_stripe_noise.', inputSchema: { type: 'object', properties: { strength: { type: 'number' } }, required: ['strength'] },
      execute: q(async i => { const s = Math.round(num(i.strength, 0, 100, 50)); await done(s > 0 ? 'Gradient debanding ' + s : 'Gradient debanding off', { deband: s }); return { applied: { strength: s }, note: GL ? (s > 0 ? 'check with get_preview' : undefined) : 'needs WebGL2' }; }) },
    { name: 'remove_stripe_noise', description: 'Removes stripe and banding noise: fine horizontal and/or vertical lines (fixed-pattern noise) that show in dark, high-ISO or long-exposure shots once they are brightened. Each row (or column) offset is estimated robustly from the pixels beside it, ignoring edges and texture, then subtracted; the estimate is shrunk by its own uncertainty, so a clean photo is left as it is. strength 0..100 (0 turns it off; 50 is a sound start; higher accepts stronger lines and more textured areas as evidence), direction both (default), rows (horizontal lines) or columns (vertical lines). Returns the offsets found, in 8-bit levels.', inputSchema: { type: 'object', properties: { strength: { type: 'number' }, direction: { type: 'string', enum: ['both', 'rows', 'columns'] } }, required: ['strength'] },
      execute: q(async i => {
        const s = Math.round(num(i.strength, 0, 100, 50)), dir = i.direction === 'rows' ? 1 : i.direction === 'columns' ? 2 : i.direction === 'both' ? 0 : P.stripeDir;
        P.stripes = s; P.stripeDir = dir; const dname = ['both', 'rows', 'columns'][dir];
        if (s > 0) { await impulseReady(S.cur, P); deblockSrc(S.cur, P); }
        await done(s > 0 ? 'Stripes ' + s + ', ' + dname : 'Stripes off');
        if (!(s > 0)) return { applied: { strength: 0 } };
        const st = S.cur.stp;
        if (!st || !st.out.stats) return { applied: { strength: s, direction: dname }, note: GL ? 'set; needs float render targets, which this browser lacks' : 'needs WebGL2' };
        return Object.assign({ applied: { strength: s, direction: dname }, size: [st.out.w, st.out.h], ms: st.ms }, st.out.stats);
      }) },
    { name: 'apply_hdr_look', description: 'Gives one photo an HDR look: local tone mapping with the fast local Laplacian filter, which compresses the range between large bright and dark areas (a bright sky and a shaded foreground) while keeping, or boosting, the detail inside each, without the halos of a plain local contrast boost. Use it for a single exposure with blown-looking highlights and blocked shadows. strength 0..100 (0 turns it off; 40 is natural, 65 the one-click look, 90 strong); detail -100..100 (positive boosts fine detail, negative smooths it); brightness, contrast and colour -100..100 are S-curves applied after the mapping (brightness lifts the midtones, contrast steepens the middle of the tonal range, colour sets how much colour the remapped tones keep). Omitted values keep their current setting. Returns the values applied and how long the mapping took.', inputSchema: { type: 'object', properties: { strength: { type: 'number' }, detail: { type: 'number' }, brightness: { type: 'number' }, contrast: { type: 'number' }, colour: { type: 'number' } }, required: ['strength'] },
      execute: q(async i => {
        const v = { hdr: Math.round(num(i.strength, 0, 100, 65)), hdrDetail: Math.round(num(i.detail, -100, 100, P.hdrDetail)), hdrBright: Math.round(num(i.brightness, -100, 100, P.hdrBright)), hdrContrast: Math.round(num(i.contrast, -100, 100, P.hdrContrast)), hdrColor: Math.round(num(i.colour != null ? i.colour : i.color, -100, 100, P.hdrColor)) };
        Object.assign(P, v);   // a source pass, made once per setting: set at once, not tweened
        if (S.cur) await impulseReady(S.cur, P);   // map the cleaned source, not the one it replaces
        const out = GL && E.float && S.cur && hdrOpts(P) ? sourceFor(S.cur, P) : null;
        await done(v.hdr > 0 ? 'HDR look ' + v.hdr : 'HDR look off');
        const applied = { strength: v.hdr, detail: v.hdrDetail, brightness: v.hdrBright, contrast: v.hdrContrast, colour: v.hdrColor };
        if (!out || !S.cur.tmo || out !== S.cur.tmo.out || !out.stats) return { applied, note: v.hdr > 0 ? (GL ? 'set; needs float render targets, which this browser lacks' : 'needs WebGL2') : undefined };
        return { applied, size: [out.w, out.h], pyramid_levels: out.stats.levels, ms: out.stats.ms, note: 'check with get_preview' };
      }) },
    { name: 'remove_halftone', description: 'Descreens a scan of a printed picture (a magazine, book or newspaper page, a printed photo cut from one): removes the halftone dot screen and the moiré it makes. The screen is found from the regular peaks it leaves in the frequency domain, and only those (and, above the screen frequency, where a halftone holds no picture, a smooth roll-off) are removed, only where the screen is, so type, line art and the rest of the page stay sharp. A scan made smaller after scanning folds the screen back as a coarser moiré; that is found and reduced too, though less completely (most where a plain resize kept every dot edge). A photo print, a screen grab or an ordinary photo has no screen and is left as it is. strength 0..100 (0 turns it off; 60 suits most scans; higher removes more of the dots, lower keeps more fine texture). Returns whether a screen was found, its pitch in pixels and whether the pixels undersample it (then the pitch is where it folds to). Auto turns it on when it finds a screen.', inputSchema: { type: 'object', properties: { strength: { type: 'number' } }, required: ['strength'] },
      execute: q(async i => {
        const s = Math.round(num(i.strength, 0, 100, 60)); P.descreen = s;
        const r = await impulseReady(S.cur, P);
        await done(s > 0 ? 'Descreen ' + s : 'Descreen off');
        if (!(s > 0)) return { applied: { strength: 0 } };
        if (!r || !r.ds) return { applied: { strength: s }, note: GL ? 'set; this photo (camera RAW, float source) is not descreened by this tool' : 'needs WebGL2' };
        if (r.ds.none) return { applied: { strength: s }, screen_found: false, note: 'no halftone screen found in this photo, so nothing was changed' };
        return { applied: { strength: s }, screen_found: true, screen_pitch_px: r.ds.pitch, undersampled: r.ds.pitch < 2.6, screens: r.ds.screens, tiles_changed: r.ds.tiles, size: [r.w, r.h], ms: r.ds.ms, note: 'check with get_preview, zoomed into a picture on the page (crop or a large long_edge)' };
      }) },
    { name: 'set_tone_curve', description: 'Sets the tone curve for one channel as 2 to 8 points [input, output], each 0..1, input ascending. channel is rgb, r, g or b. A matte look lifts the first point, e.g. [[0,0.08],[0.5,0.5],[1,0.96]].', inputSchema: { type: 'object', properties: { channel: { type: 'string', enum: ['rgb', 'r', 'g', 'b'] }, points: { type: 'array', items: { type: 'array', items: { type: 'number' } } } }, required: ['channel', 'points'] },
      execute: q(async i => { const ch = ['rgb', 'r', 'g', 'b'].includes(i.channel) ? i.channel : 'rgb'; const t = sanitizeRecipe({ curve: { [ch]: i.points } }); if (isIdentCurve(t.curve[ch]) && !(Array.isArray(i.points) && i.points.length === 2)) throw new Error('points must be 2..8 pairs of numbers in 0..1'); P.curve[ch] = t.curve[ch]; S.curveCh = ch; await done('Tone curve ' + ch.toUpperCase()); return { applied: P.curve[ch] }; }) },
    { name: 'set_color_mixer', description: 'Adjusts one colour band: hue shift, saturation and luminance, each -100..100. band is one of red, orange, yellow, green, aqua, blue, purple, magenta. Skin lives mostly in orange.', inputSchema: { type: 'object', properties: { band: { type: 'string' }, hue: { type: 'number' }, saturation: { type: 'number' }, luminance: { type: 'number' } }, required: ['band'] },
      execute: q(async i => { const bi = HSL_BANDS.findIndex(b => b.toLowerCase() === String(i.band).toLowerCase()); if (bi < 0) throw new Error('unknown band'); const cur = P.hsl[bi], v = [num(i.hue, -100, 100, cur[0]), num(i.saturation, -100, 100, cur[1]), num(i.luminance, -100, 100, cur[2])]; const hs = P.hsl.map(b => b.slice()); hs[bi] = v; await done(HSL_BANDS[bi] + ' H' + Math.round(v[0]) + ' S' + Math.round(v[1]) + ' L' + Math.round(v[2]), { hsl: hs }); return { applied: v }; }) },
    { name: 'set_color_grading', description: 'Tints the shadows, midtones and highlights. Each zone takes hue (degrees: 30 red, 60 orange, 100 yellow, 142 green, 196 aqua, 256 blue, 304 purple, 340 magenta), saturation 0..100 (20 is already clear) and luminance -100..100. blending 0..100, balance -100..100.', inputSchema: { type: 'object', properties: { shadows: { type: 'object' }, midtones: { type: 'object' }, highlights: { type: 'object' }, blending: { type: 'number' }, balance: { type: 'number' } } },
      execute: q(async i => { const g = JSON.parse(JSON.stringify(P.grade)); for (const [a, z] of [['shadows', 'sh'], ['midtones', 'mid'], ['highlights', 'hi']]) if (i[a] && typeof i[a] === 'object') g[z] = [((num(i[a].hue, -720, 720, g[z][0]) % 360) + 360) % 360, num(i[a].saturation, 0, 100, g[z][1]), num(i[a].luminance, -100, 100, g[z][2])]; g.blend = num(i.blending, 0, 100, g.blend); g.balance = num(i.balance, -100, 100, g.balance); await done('Colour grading', { grade: g }); return { applied: g }; }) },
    { name: 'apply_look', description: 'Applies a look (a recipe plus colour response) at a strength 0..100. Looks: ' + LOOKS.filter(l => !l.legacy).map(l => l.id + (l.tag ? ' (' + l.tag + ')' : '')).join(', ') + '.', inputSchema: { type: 'object', properties: { look: { type: 'string' }, strength: { type: 'number' } }, required: ['look'] },
      execute: q(async i => { const L = LOOKS.find(l => l.id === String(i.look).toLowerCase() || l.name.toLowerCase() === String(i.look).toLowerCase()); if (!L) throw new Error('unknown look; use one of ' + LOOKS.filter(l => !l.legacy).map(l => l.id).join(', ')); P.look = L.id; const a = num(i.strength, 0, 100, 100); await done('Look ' + L.name + ' ' + Math.round(a) + '%', { lookAmt: a }); return { applied: { look: L.id, strength: a } }; }) },
    { name: 'add_mask', description: 'Adds a local mask with its own adjustments and returns its index and how much of the frame it covers. type: sky, subject (both computed from the photo), linear (from: [x,y] full effect, to: [x,y] no effect, in 0..1 image coordinates with y down), radial (center [x,y], radius [rx,ry] as fractions of image height, feather 0..100), luminance (range_from, range_to 0..100), color (color "#rrggbb", tolerance 1..100). invert flips it. adjustments: exposure (-4..4), contrast, highlights, shadows, temp, tint, saturation, clarity, dehaze, sharpen (-100..100), noise (0..100 local noise reduction), moire (0..100 local colour moiré removal: paint it over the fabric or screen that shows it).',
      inputSchema: { type: 'object', properties: { type: { type: 'string', enum: ['sky', 'subject', 'linear', 'radial', 'luminance', 'color'] }, name: { type: 'string' }, from: { type: 'array', items: { type: 'number' } }, to: { type: 'array', items: { type: 'number' } }, center: { type: 'array', items: { type: 'number' } }, radius: { type: 'array', items: { type: 'number' } }, feather: { type: 'number' }, range_from: { type: 'number' }, range_to: { type: 'number' }, color: { type: 'string' }, tolerance: { type: 'number' }, invert: { type: 'boolean' }, adjustments: { type: 'object', additionalProperties: { type: 'number' } } }, required: ['type'] },
      execute: q(async i => {
        if (!GL) throw new Error('masks are unavailable in this browser');
        if (P.masks.length >= MAXM) throw new Error('this photo already has ' + MAXM + ' masks; update or remove one');
        const type = { luminance: 'lum', colour: 'color' }[i.type] || i.type; if (!MASK_TYPES[type] || type === 'brush') throw new Error('unknown mask type');
        const spec = { type, name: typeof i.name === 'string' ? i.name : undefined, invert: !!i.invert, p0: i.from, p1: i.to, c: i.center, r: i.radius, feather: i.feather, lo: i.range_from, hi: i.range_to, tol: i.tolerance, adj: adjIn(i.adjustments || {}, madj) };
        if (type === 'color') { const m = /^#?([0-9a-f]{6})$/i.exec(String(i.color || '')); if (!m) throw new Error('color must be "#rrggbb"'); const n = parseInt(m[1], 16); spec.lab = oklab(toLin((n >> 16) / 255), toLin((n >> 8 & 255) / 255), toLin((n & 255) / 255)); }
        const m = sanitizeMask(spec); let cover = null;
        if (type === 'sky' || type === 'subject') { const r = type === 'sky' ? skyMask(S.cur) : subjectMask(S.cur); if (r.cover < 0.01) throw new Error('no ' + type + ' found in this photo'); m.raster = r.raster; cover = Math.round(r.cover * 100); }
        const adj = m.adj; m.adj = newAdj(); P.masks.push(m); S.sel = P.masks.length - 1; syncAll(); invalidate(1);
        log('Mask: ' + m.name); await new Promise(r => setTimeout(r, reduceMotion ? 0 : 450));
        const items = {}; for (const k in adj) items[k] = adj[k];
        cancelTweens(true); await tweenMask(m, items, 520); commit('Claude: mask ' + m.name);
        return { index: P.masks.length - 1, coverage_percent: cover, applied: adj };
      }) },
    { name: 'select_region', description: 'Selects one thing you can see in the photo (a person, the red car, a lamp) as a mask with its own adjustments: you give where it is, the page grows an edge-aware selection from your points. Coordinates are 0..1000 across the width and down the height of the image you were shown, origin top-left. boxes: tight boxes around it [[x0,y0,x1,y1]]; inside: 3 to 8 points on it; outside: 2 to 6 points just beside it. adjustments: same names as add_mask. Returns the coverage.',
      inputSchema: { type: 'object', properties: { name: { type: 'string' }, boxes: { type: 'array', items: { type: 'array', items: { type: 'number' } } }, inside: { type: 'array', items: { type: 'array', items: { type: 'number' } } }, outside: { type: 'array', items: { type: 'array', items: { type: 'number' } } }, adjustments: { type: 'object' } }, required: ['name'] },
      execute: q(async i => {
        if (!GL) throw new Error('masks are unavailable in this browser'); if (P.masks.length >= MAXM) throw new Error('this photo already has ' + MAXM + ' masks');
        const pts = a => (Array.isArray(a) ? a : []).filter(p => Array.isArray(p) && p.length >= 2).slice(0, 10).map(p => outToSrc(P1000(p[0]), P1000(p[1])));
        const boxes = (Array.isArray(i.boxes) ? i.boxes : []).filter(b => Array.isArray(b) && b.length >= 4).slice(0, 4).map(b => { const a = outToSrc(P1000(Math.min(b[0], b[2])), P1000(Math.min(b[1], b[3]))), c = outToSrc(P1000(Math.max(b[0], b[2])), P1000(Math.max(b[1], b[3]))); return [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.max(a[0], c[0]), Math.max(a[1], c[1])]; });
        const fg = pts(i.inside), bg = pts(i.outside); if (!fg.length && !boxes.length) throw new Error('give inside points or a box');
        const r = growRegion(S.cur, fg, bg, boxes); if (r.cover < 0.002) throw new Error('the selection came out empty; give points closer to the middle of it');
        log('Select: ' + String(i.name).slice(0, 30)); const m = await placeGrown(r, String(i.name || 'Selection')); if (!m) throw new Error('no room for another mask');
        const adj = adjIn(i.adjustments || {}, madj); if (Object.keys(adj).length) { cancelTweens(true); await tweenMask(m, adj, 520); commit('Claude: ' + m.name); }
        return { index: P.masks.indexOf(m), coverage_percent: Math.round(r.cover * 100), applied: adj };
      }) },
    { name: 'update_mask', description: 'Changes an existing mask by index: adjustments (same names as add_mask), amount 0..100, invert, or remove: true.', inputSchema: { type: 'object', properties: { index: { type: 'number' }, adjustments: { type: 'object', additionalProperties: { type: 'number' } }, amount: { type: 'number' }, invert: { type: 'boolean' }, remove: { type: 'boolean' } }, required: ['index'] },
      execute: q(async i => { const ix = Math.round(Number(i.index)), m = P.masks[ix]; if (!m) throw new Error('no mask at that index'); if (i.remove) { P.masks.splice(ix, 1); uploaded = []; S.sel = Math.min(S.sel, P.masks.length - 1); await done('Remove mask ' + m.name); return { removed: true }; } if (typeof i.invert === 'boolean') m.invert = i.invert; if (i.amount != null) m.opacity = num(i.amount, 0, 100, m.opacity); S.sel = ix; const a = adjIn(i.adjustments || {}, madj); log('Mask ' + m.name + ': ' + (short(a) || 'updated')); await tweenMask(m, a, 480); syncAll(); commit('Claude: mask ' + m.name); return { applied: a }; }) },
    { name: 'update_layer', description: 'Changes an image layer (a picture over the photo; get_photo_state lists them, bottom first) by index. blend: ' + VL.BLENDS.map(b => b[0]).join(', ') + '. opacity 0..100, visible, center [x,y] in 0..1 photo coordinates (y down, before the crop), scale (1 covers the photo; "fit" fits it inside), rotation degrees -180..180, flip, exposure -3..3, contrast and saturation -100..100 (of the layer alone). mask: none, subject, sky, linear, radial, luminance, color (a new mask the layer shows through; refine it with update_mask on its index), mask_invert. preset: ' + VL.PRESETS.map(p => p.id + ' (' + p.name + ')').join(', ') + '. order: up, down, top, bottom. remove: true deletes it.',
      inputSchema: { type: 'object', properties: { index: { type: 'number' }, blend: { type: 'string', enum: VL.BLENDS.map(b => b[0]) }, opacity: { type: 'number' }, visible: { type: 'boolean' }, center: { type: 'array', items: { type: 'number' } }, scale: {}, rotation: { type: 'number' }, flip: { type: 'boolean' }, exposure: { type: 'number' }, contrast: { type: 'number' }, saturation: { type: 'number' }, mask: { type: 'string', enum: ['none', 'subject', 'sky', 'linear', 'radial', 'luminance', 'color'] }, mask_invert: { type: 'boolean' }, preset: { type: 'string', enum: VL.PRESETS.map(p => p.id) }, order: { type: 'string', enum: ['up', 'down', 'top', 'bottom'] }, remove: { type: 'boolean' } }, required: ['index'] },
      execute: q(async i => {
        const ix = Math.round(Number(i.index)), L = P.layers[ix]; if (!L) throw new Error('no image layer at that index (' + P.layers.length + ' layers)');
        if (i.remove) { removeLayer(L); await done('Remove layer ' + L.name); return { removed: true }; }
        S.layerSel = L.id; const notes = [];
        if (i.preset != null && !applyLayerPreset(L, i.preset)) throw new Error('unknown preset');
        if (i.blend != null) { if (!VL.BLENDS.some(b => b[0] === i.blend)) throw new Error('unknown blend'); L.blend = i.blend; }
        if (i.opacity != null) L.opacity = num(i.opacity, 0, 100, L.opacity); if (typeof i.visible === 'boolean') L.on = i.visible; if (typeof i.flip === 'boolean') L.flipH = i.flip;
        if (Array.isArray(i.center)) { L.x = num(i.center[0], -1, 2, L.x); L.y = num(i.center[1], -1, 2, L.y); }
        if (i.scale === 'fit') L.scale = VL.fitScale(L, S.cur.w / S.cur.h); else if (i.scale != null) L.scale = num(i.scale, 0.05, 8, L.scale);
        if (i.rotation != null) L.rot = num(i.rotation, -180, 180, L.rot);
        for (const k of ['exposure', 'contrast', 'saturation']) if (i[k] != null) L[k] = k === 'exposure' ? num(i[k], -3, 3, L[k]) : num(i[k], -100, 100, L[k]);
        if (i.mask != null && !setLayerMask(L, i.mask)) notes.push('the ' + i.mask + ' mask could not be made (none found, or no room for another mask); the layer keeps no mask');
        if (typeof i.mask_invert === 'boolean') { const h = layerMaskHead(L); if (h >= 0) P.masks[h].invert = i.mask_invert; else notes.push('mask_invert ignored: the layer has no mask'); }
        if (i.order) moveLayer(L, ({ up: ix + 1, down: ix - 1, top: P.layers.length - 1, bottom: 0 })[i.order]);
        await done('Layer ' + L.name);
        const st = stateForClaude().layers.find(l => l.index === P.layers.indexOf(L));
        return Object.assign({ applied: st }, notes.length ? { note: notes.join('; ') } : {});
      }) },
    { name: 'set_geometry', description: 'Straightens or reframes. straighten: degrees -45..45 (positive rotates the picture clockwise). aspect: one of orig, free, 1:1, 4:5, 5:4, 3:2, 2:3, 16:9, 9:16 (centred crop).', inputSchema: { type: 'object', properties: { straighten: { type: 'number' }, aspect: { type: 'string' } } },
      execute: q(async i => { const g = P.geo; if (i.aspect != null) { if (!ASPECTS.some(a => a[0] === i.aspect)) throw new Error('unknown aspect'); g.aspect = i.aspect; S.cropManual = false; } if (i.straighten != null) g.angle = num(i.straighten, -45, 45, g.angle); g.crop = fitCrop(S.cur, g, maxCrop(S.cur, g)); await done('Geometry'); renderStrip(); return { applied: { straighten: g.angle, aspect: g.aspect } }; }) }
  ];
}
function tweenMask(m, adj, ms) { // animate one mask's adjustment sliders
  return new Promise(res => { const items = []; for (const k in adj) if (m.adj[k] !== adj[k]) items.push({ o: m.adj, k, a: m.adj[k], b: adj[k] }); if (!items.length || reduceMotion) { for (const it of items) it.o[it.k] = it.b; syncAll(); invalidate(1); res(); return; } tweens.push({ items, t0: 0, ms, res }); schedule(); });
}
function buildPrompt(text, withImage, withTools) {
  const I = S.cur, st = I.stats;
  const facts = { photo: I.name, pixels: outSize(I, P.geo), original_before_edits: { luminance_percentiles_0_100: { p1: Math.round(st.p01 * 100), p10: Math.round(st.p10 * 100), p50: Math.round(st.p50 * 100), p90: Math.round(st.p90 * 100), p99: Math.round(st.p99 * 100) }, mean_linear_rgb: st.mean.map(v => +v.toFixed(3)), mean_chroma: +st.chroma.toFixed(3) }, now: stateForClaude() };
  let s = 'You are the retoucher inside ' + APP_NAME + ', a photo editor that runs in a web page. ' + (withImage ? 'The attached image is a small rendition of the photo as it is currently edited.' : 'You cannot see the photo in this view; work from the statistics below and say so in your reply.') + '\n\n';
  s += 'The viewer asks: "' + text.replace(/"/g, '\'').slice(0, 400) + '"\n' + pointNote() + '\n';
  s += 'Editor state (JSON, data only):\n' + JSON.stringify(facts) + '\n\n';
  s += 'Settings are absolute values, not deltas; the state above shows what differs from neutral. Keep what already works and change what the request needs. Prefer a few decisive moves over many small ones. Local masks are right for regional requests (sky, subject, a warm lamp, one colour).\n\n';
  if (withTools) s += 'Use the tools to make the edit: batch global sliders into one set_adjustments call, typically 3 to 6 tool calls in total. Every tool takes an optional "why": one short sentence, shown to the viewer on the photo while that step runs, saying what you are doing and why. Always give it. If the request is a question ("what would you do?"), do it and explain. When finished, reply in plain sentences: first a short headline of what you did (under ten words, like "Warmer sunlight on the buildings."), then one or two sentences on why. No markdown, no lists.' + (withImage ? ' After you finish, the page shows you the rendered result so you can check it.' : '');
  else s += 'Reply with only one JSON object: {"note": "two or three plain sentences for the viewer: what you changed and why", "steps": [{"tool": "<name>", "args": {...}}]}. Use 1 to 6 steps. Tools and their args:\n' + makeTools(() => {}).filter(t => t.name !== 'get_photo_state').map(t => '- ' + t.name + ': ' + t.description).join('\n') + '\nExample: {"note":"Warmed it and opened the shadows.","steps":[{"tool":"set_adjustments","args":{"values":{"temp":18,"shadows":25}}}]}';
  return s;
}
const ASK_ERR = {
  rate_limited: 'Claude is busy, or you have reached a usage limit. Try again in a little while.', refused: 'Claude declined that request. Try wording it differently.', session_expired: 'Your Claude session has expired. Sign in again, then retry.',
  image_rejected: 'Claude could not read the rendition of this photo.', empty_completion: 'Claude returned nothing. Try a simpler request.', prompt_too_large: 'That request is too long. Shorten it and try again.', upstream_error: 'The connection to Claude dropped before it finished.'
};
async function askClaude(text) {
  text = String(text || '').trim(); if (!text || !S.sample) return;
  if (askBusy) return; const now = Date.now();
  if (now < askCool) { askUI({ text: 'Give it ' + Math.ceil((askCool - now) / 1000) + ' more seconds before asking again.' }); return; }
  endIntro(); if (S.tool !== 'view') setTool('view');
  askBusy = true; askLastText = text; askCtl = new AbortController(); const ctl = askCtl, sample = S.sample;
  const steps = [], t0 = Date.now(), hi0 = S.cur.hi, img0 = S.cur;
  const log = s => { steps.push(s); askUI({ busy: true, text: stream || 'Working…', steps: steps.join('  ·  '), btn: ['Stop', () => ctl.abort()] }); };
  let stream = '';
  $('#ask-sug').hidden = true; syncCta();
  askUI({ busy: true, text: 'Thinking…', steps: '', btn: ['Stop', () => ctl.abort()], priv: '' });
  const rec = __last.ask = { text, steps, outcome: 'running', mode: null, reply: null, code: null };
  try {
    let lim = null; try { lim = await sample.limits(); } catch (e) {}
    const canImg = !!(lim && lim.images) && (!Array.isArray(lim.images.mediaTypes) || lim.images.mediaTypes.includes('image/jpeg')) && !askNoImg, canTools = !!(lim && lim.tools) && !askNoTools;
    askUI({ busy: true, text: 'Thinking…', btn: ['Stop', () => ctl.abort()], priv: canImg ? 'A 768 px copy of this edit is being sent to Claude with your request. The full-size photo stays in this page.' : 'No image is sent in this view: Claude gets your request and numbers describing the photo (histogram, average colour).' });
    let blob = null; if (canImg) blob = await renditionBlob(768);
    if (ctl.signal.aborted) throw { code: 'cancelled' };
    const prompt = buildPrompt(text, !!blob, canTools), opts = { signal: ctl.signal }; if (blob) opts.images = blob;
    let reply;
    if (canTools) {
      rec.mode = 'tools'; let tools = showTools(makeTools(log)); const mx = lim.tools.maxCount; if (mx && tools.length > mx) tools = tools.slice(0, mx);
      opts.tools = tools; opts.onText = ({ text: t }) => { stream = t; askUI({ busy: true, text: t, btn: ['Stop', () => ctl.abort()] }); };
      const res = await sample(prompt, opts); reply = res.text + (res.truncated ? ' (cut short)' : '');
      // look at the result: a second, short round with the rendered edit, so Claude can check its work and correct it
      if (blob && S.cur === img0 && S.cur.hi > hi0 && !ctl.signal.aborted) {
        askUI({ busy: true, text: 'Checking the result…', steps: steps.join('  ·  '), btn: ['Stop', () => ctl.abort()] }); cap('Claude is checking the result');
        try {
          const b2 = await renditionBlob(768), fix = tools.filter(t => t.name !== 'get_photo_state');
          const p2 = '[check] You are the retoucher inside ' + APP_NAME + '. The viewer asked: "' + text.replace(/"/g, '\'').slice(0, 400) + '". You made these changes: ' + steps.join('; ').slice(0, 1200) + '. The attached image is the result as it renders now. Editor state (JSON, data only): ' + JSON.stringify(stateForClaude()).slice(0, 6000) + '\n\nCheck it against the request: too strong or too weak, a colour cast, clipped highlights or shadows, a mask that spills. If it is right, change nothing. If not, correct it with at most three tool calls. Then reply with one short plain sentence saying what you checked or corrected.';
          const r2 = await sample(p2, { signal: ctl.signal, images: b2, tools: fix }); rec.checked = true;
          if (r2 && r2.text && r2.text.trim()) reply = reply.trim() + '\n' + r2.text.trim();
        } catch (e) { if (e && e.code === 'cancelled') throw e; rec.checkError = (e && e.code) || 'error'; }
      }
    } else {
      rec.mode = 'json'; opts.cache = false; opts.onText = () => askUI({ busy: true, text: 'Writing the recipe…', btn: ['Stop', () => ctl.abort()] });
      const data = await sample.json(prompt, opts);
      if (!data || typeof data !== 'object' || !Array.isArray(data.steps)) throw { code: 'invalid_json', text: JSON.stringify(data).slice(0, 200) };
      const tools = showTools(makeTools(log)); let ok = 0, bad = 0;
      for (const st of data.steps.slice(0, 8)) { if (ctl.signal.aborted) throw { code: 'cancelled' }; const t = st && tools.find(x => x.name === st.tool); if (!t || t.name === 'get_photo_state') { bad++; continue; } try { await t.execute(st.args || {}, { signal: ctl.signal }); ok++; } catch (e) { bad++; } }
      if (!ok) throw { code: 'invalid_json', text: 'no usable steps' };
      reply = (typeof data.note === 'string' ? data.note : 'Done.') + (bad ? ' (' + bad + ' step' + (bad > 1 ? 's' : '') + ' could not be applied.)' : '');
    }
    askRepairs = 0; rec.outcome = 'done'; rec.reply = reply;
    const n = S.cur === img0 ? S.cur.hi - hi0 : 0;
    askUI({ text: reply, steps: steps.length ? steps.join('  ·  ') + '   (' + Math.round((Date.now() - t0) / 1000) + ' s, ' + n + ' history step' + (n === 1 ? '' : 's') + ')' : 'No changes were needed.', btn: n ? ['Undo all', () => { if (S.cur === img0) { goHist(hi0); askUI({ text: 'Reverted to how it was before you asked.', steps: '' }); } }] : null, priv: '' });
    $('#ask-in').value = '';
  } catch (e) {
    const code = (e && e.code) || 'upstream_error'; rec.outcome = 'error'; rec.code = code;
    const kept = steps.length ? steps.join('  ·  ') : '';
    const retry = ['Try again', () => askClaude(askLastText)];
    if (code === 'cancelled') askUI({ text: steps.length ? 'Stopped. What Claude had already changed is in History.' : 'Stopped.', steps: kept, priv: '' });
    else if (['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'].includes(code)) { S.sample = null; showAsk(false); toast('Claude is not available here. Auto and the looks do the same job by hand.', 3600); }
    else if (code === 'images_unavailable') { askNoImg = true; askUI({ text: 'This view cannot send images to Claude. Ask again and it will work from the numbers instead.', steps: kept, btn: retry, priv: '' }); }
    else if (code === 'tools_unavailable') { askNoTools = true; askUI({ text: 'This view cannot let Claude drive the sliders directly. Ask again and it will send a recipe instead.', steps: kept, btn: retry, priv: '' }); }
    else if (code === 'invalid_json') { askRepairs++; askUI({ text: askRepairs < 3 ? 'Claude’s answer was not a usable recipe.' : 'Still not a usable recipe. Try a simpler request.', steps: kept, btn: askRepairs < 3 ? retry : null, priv: '' }); }
    else if (code === 'rate_limited') { askCool = Date.now() + 20000; askUI({ text: ASK_ERR.rate_limited, steps: kept, priv: '' }); }
    else if (code === 'refused') askUI({ text: ASK_ERR.refused, steps: kept, priv: '' });
    else askUI({ text: (ASK_ERR[code] || ASK_ERR.upstream_error) + (steps.length ? ' The steps listed were applied and are in History.' : ''), steps: kept, btn: code === 'upstream_error' || !ASK_ERR[code] ? retry : null, priv: '' });
  }
  pointDone(); askBusy = false; askCtl = null; $('#ask-sug').hidden = false;   // the chips belong to the panel: back as soon as the run ends
  cap(null); S.flash = false; invalidate(1); syncCta();
}
// A test double for the `sample` capability. Inert unless a test calls __app.mock().
// a reply as long as the real ones: a headline, then several sentences (used by the round-6 tests)
const MOCK_LONG = 'Warmer sunlight on the street. I raised the colour temperature and added a touch of magenta so the brick and the glass tower pick up a late-afternoon glow, lifted the shadows under the overpass, and pulled the highlights back so the pale clouds keep their detail. A sky mask cools and deepens the sky slightly so the warmth reads on the buildings rather than everywhere, and a linear gradient darkens the road a little to hold the eye on the tower. If it feels too orange, lowering Temp is the quickest fix.';
function mockSample(spec) {
  const rec = { calls: [], results: [] };
  const run = (json, input, opts) => new Promise((res, rej) => {
    opts = opts || {}; const isCheck = typeof input === 'string' && input.startsWith('[check]'); rec.calls.push({ check: isCheck, json, input, hasImage: !!opts.images, nImages: Array.isArray(opts.images) ? opts.images.length : opts.images ? 1 : 0, tier: opts.modelTier || null, cache: opts.cache, tools: (opts.tools || []).map(t => t.name) });
    const sig = opts.signal; let acc = '', dead = false;
    const fail = (code, text) => { if (dead) return; dead = true; const e = { code, message: 'mock ' + code }; if (text) e.text = text; rej(e); };
    if (sig) { if (sig.aborted) return fail('cancelled'); sig.addEventListener('abort', () => fail('cancelled', acc)); }
    const wait = ms => new Promise(r => setTimeout(r, ms));
    (async () => {
      await wait(spec.delay == null ? 40 : spec.delay); if (dead) return;
      if (spec.fail && !spec.failAfter) return fail(spec.fail);
      if (opts.images && spec.images === false) return fail('images_unavailable');
      if (opts.tools && spec.tools === false) return fail('tools_unavailable');
      const script = isCheck ? spec.checkScript : spec.script;
      if (!json && opts.tools && script) {
        let n = 0;
        for (const st of script) {
          if (dead) return; const t = opts.tools.find(x => x.name === st.tool); let r;
          try { r = t ? await t.execute(st.args || {}, { signal: sig || new AbortController().signal }) : 'Error: no such tool'; } catch (e) { r = 'Error: ' + (e && e.message); }
          rec.results.push(r); n++; if (spec.fail && spec.failAfter === n) return fail(spec.fail, acc); await wait(spec.stepDelay == null ? 30 : spec.stepDelay);
        }
      }
      const jv = json && typeof spec.json === 'function' ? spec.json(typeof input === 'string' ? input : JSON.stringify(input), opts) : spec.json;
      const text = json ? (spec.badJson ? 'Here is what I would do: brighten it.' : JSON.stringify(jv)) : isCheck ? (spec.checkText || 'Checked the result: it does what you asked.') : spec.long ? MOCK_LONG : (spec.text || 'Done.');
      for (const part of text.match(/[\s\S]{1,14}/g) || []) { if (dead) return; acc += part; try { opts.onText && opts.onText({ text: acc, delta: part }); } catch (e) {} await wait(spec.charDelay == null ? 4 : spec.charDelay); }
      if (dead) return; dead = true;
      if (json) { if (spec.badJson) return rej({ code: 'invalid_json', message: 'mock', text }); res(JSON.parse(text)); }
      else res({ text: acc, truncated: !!spec.truncated, modelTierApplied: 'default' });
    })();
  });
  const f = (i, o) => run(false, i, o); f.json = (i, o) => run(true, i, o);
  f.limits = async () => { const l = { maxPromptBytes: 262144 }; if (spec.images !== false || spec.limitsLie) l.images = { maxCount: 4, maxInputBytes: 2e7, mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] }; if (spec.tools !== false || spec.limitsLie) l.tools = { maxCount: spec.maxTools || 16 }; if (spec.noLimits) throw { code: 'upstream_error' }; return l; };
  f.rec = rec; return f;
}
// ============================================================================
// Export. The edit is made on a working copy (at most SRC_MAX px); an export
// renders the original file at its own size, in tiles, so a 24 MP photo comes
// out at 24 MP. Camera metadata is written back into the JPEG. The dialog
// leads with three destinations (Post, Story, Carousel) and keeps the file
// settings under More.
// ============================================================================
let EXPORT_TILE = 1536;
// the size the edit renders at when nothing limits it: the original's pixels through the crop
function fullOutSize(img, p) { const [ow, oh] = outSize(img, (p || P).geo), k = img.origW && img.origW > img.w ? img.origW / img.w : 1; return [Math.round(ow * k), Math.round(oh * k)]; }
// decode the original file at full size for this export (library photos keep it in IndexedDB)
async function originalSource(img) {
  if (!GL || !img.dbid || !(img.origW > img.w)) return null;
  const blob = img.lib ? await libOriginal(img) : null; if (!blob) return null;
  let bmp, dec; try { dec = await decodeOriginal(blob, E.maxTex || 4096, svgOpts(img)); bmp = dec.bmp; } catch (e) { return null; }
  const fsrc = sourceOfDecoded(dec, E.maxTex || 4096); if (fsrc) { if (bmp.close) bmp.close(); return fsrc.src; }
  let w = bmp.width, h = bmp.height, src = bmp; const lim = E.maxTex || 4096;
  if (Math.max(w, h) > lim) { const k = lim / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); src = smallCanvas(bmp, bmp.width, bmp.height, Math.max(w, h)); }
  const t = E.sourceFrom(src, w, h); if (bmp.close) bmp.close();
  return t;
}
// render p at w x h through the full pipeline, in overlapping tiles; returns a 2-D canvas
async function renderTiled(img, p, w, h, sharp, onProgress) {
  if (!GL) return cpuRender(img, p, w, h, false).after;
  const [ow] = outSize(img, p.geo), long = Math.max(w, h);
  const s = w / ow;                    // output px per working-copy px, what the pipeline calls scale
  const big = s > 1.001 ? await originalSource(img) : null;   // more pixels than the working copy has: read the original
  // the full-size copy gets its own cleaned sources, so the working copy's are neither used nor freed here
  const srcImg = big ? Object.assign({}, img, { src: big, trans: img.trans, dbk: null, stp: null, imp: null, impQ: null, tmo: null }) : img;
  await impulseReady(srcImg, p); await layersReady(p);
  const sharpL = await svgLayersAt(img, p, s), lt = sharpL.size ? L => sharpL.get(L.src) || layerTex(L) : undefined;
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const x = cv.getContext('2d');
  if (!x) throw new Error('canvas');
  syncMasks(img, p);
  // the margin covers what the passes reach; debanding reaches 1% to 4% of the long edge, past 512 px on a very large export
  const db = (p.deband || 0) / 100, T = EXPORT_TILE, M = Math.max(Math.min(512, Math.max(48, Math.round(long * 0.06))), db > 0 ? Math.ceil(long * (0.01 + 0.03 * db)) + 8 : 0), pipe = E.pipe();
  const one = w <= T + 2 * M && h <= T + 2 * M;
  const nx = one ? 1 : Math.ceil(w / T), ny = one ? 1 : Math.ceil(h / T); let done = 0;
  try {
    for (let ty = 0; ty < ny; ty++) for (let tx = 0; tx < nx; tx++) {
      const x0 = one ? 0 : tx * T, y0 = one ? 0 : ty * T, tw = one ? w : Math.min(T, w - x0), th = one ? h : Math.min(T, h - y0);
      const rx = Math.max(0, x0 - M), ry = Math.max(0, y0 - M), rw = Math.min(w, x0 + tw + M) - rx, rh = Math.min(h, y0 + th + M) - ry;
      renderWith(pipe, srcImg, p, rw, rh, 0, { scale: s, sel: -1, outSharp: [0, 0.4, 0.8, 1.3][sharp || 0], seed: 0, tile: [rx / w, ry / h, rw / w, rh / h], longPx: long, layerTex: lt });
      const px = E.readFinal(pipe); for (let i = 3; i < px.length; i += 4) px[i] = 255;
      x.putImageData(new ImageData(new Uint8ClampedArray(px.buffer), rw, rh), rx, ry, x0 - rx, y0 - ry, tw, th);
      done++; if (onProgress) onProgress(done / (nx * ny));
      if (nx * ny > 1) await new Promise(r => setTimeout(r, 0));   // keep the page responsive between tiles
    }
  } finally { E.freePipe(pipe); for (const t of sharpL.values()) E.freeTex(t.tex); if (big) { freeDeblock(srcImg); freeStripes(srcImg); freeImpulse(srcImg); freeTone(srcImg); E.freeTex(big.tex); } lastPipeKey = ''; lutKey = ''; }
  return cv;
}

// one small tile, synchronously (the first-screen hero prints)
function renderTiledSync(img, p, w, h) {
  if (!GL || Math.max(w, h) > EXPORT_TILE) return null;
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const x = cv.getContext('2d'); if (!x) return null;
  const [ow] = outSize(img, p.geo), pipe = E.pipe(); syncMasks(img, p);
  try { renderWith(pipe, img, p, w, h, 0, { scale: w / ow, sel: -1, outSharp: 0.4, seed: 0, longPx: Math.max(w, h) }); const px = E.readFinal(pipe); for (let i = 3; i < px.length; i += 4) px[i] = 255; x.putImageData(new ImageData(new Uint8ClampedArray(px.buffer), w, h), 0, 0); }
  finally { E.freePipe(pipe); lastPipeKey = ''; lutKey = ''; }
  return cv;
}
// ---- EXIF: a fresh little-endian APP1 with the camera fields we read, orientation reset, and your credit ----
function exifSegment(x, o) {
  x = x || {}; o = o || {};
  const asc = s => { const b = [...new TextEncoder().encode(String(s).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 120))]; b.push(0); return b; };   // UTF-8, as most writers do, so © survives
  const rat = (v, den) => { den = den || 10000; return [Math.round(v * den), den]; };
  const ifd0 = [], exif = [];
  const add = (list, tag, type, val) => list.push({ tag, type, val });
  if (x.make) add(ifd0, 0x010F, 2, asc(x.make)); if (x.model) add(ifd0, 0x0110, 2, asc(x.model));
  add(ifd0, 0x0112, 3, [1]);
  add(ifd0, 0x0131, 2, asc(APP_NAME));
  if (o.artist) add(ifd0, 0x013B, 2, asc(o.artist));
  if (o.copyright) add(ifd0, 0x8298, 2, asc(o.copyright));
  if (x.exposureTime) add(exif, 0x829A, 5, [rat(x.exposureTime, x.exposureTime < 1 ? 1000000 : 100)]);
  if (x.fNumber) add(exif, 0x829D, 5, [rat(x.fNumber, 100)]);
  if (x.iso) add(exif, 0x8827, 3, [Math.min(65535, Math.round(x.iso))]);
  if (x.taken) add(exif, 0x9003, 2, asc(x.taken));
  if (x.bias) add(exif, 0x9204, 10, [rat(x.bias, 100)]);
  if (x.focalLength) add(exif, 0x920A, 5, [rat(x.focalLength, 100)]);
  if (o.w) add(exif, 0xA002, 4, [o.w]); if (o.h) add(exif, 0xA003, 4, [o.h]);
  if (x.focal35) add(exif, 0xA405, 3, [Math.round(x.focal35)]);
  if (x.lens) add(exif, 0xA434, 2, asc(x.lens));
  add(ifd0, 0x8769, 4, [0]);   // pointer, patched below
  ifd0.sort((a, b) => a.tag - b.tag); exif.sort((a, b) => a.tag - b.tag);
  const size = e => e.type === 2 ? e.val.length : e.type === 3 ? 2 * e.val.length : e.type === 4 ? 4 * e.val.length : 8 * e.val.length;
  const ifdLen = l => 2 + l.length * 12 + 4 + l.reduce((a, e) => a + (size(e) > 4 ? size(e) + (size(e) & 1) : 0), 0);
  const off0 = 8, offE = off0 + ifdLen(ifd0), total = offE + ifdLen(exif);
  const buf = new ArrayBuffer(total), v = new DataView(buf), u8 = new Uint8Array(buf);
  v.setUint16(0, 0x4949); v.setUint16(2, 42, true); v.setUint32(4, off0, true);
  ifd0.find(e => e.tag === 0x8769).val = [offE];
  const write = (list, at) => {
    v.setUint16(at, list.length, true); let data = at + 2 + list.length * 12 + 4;
    list.forEach((e, i) => { const p = at + 2 + i * 12, n = e.type === 2 ? e.val.length : e.val.length, sz = size(e);
      v.setUint16(p, e.tag, true); v.setUint16(p + 2, e.type, true); v.setUint32(p + 4, n, true);
      const put = (q) => { if (e.type === 2) e.val.forEach((c, k) => { u8[q + k] = c; }); else if (e.type === 3) e.val.forEach((c, k) => v.setUint16(q + k * 2, c, true)); else if (e.type === 4) e.val.forEach((c, k) => v.setUint32(q + k * 4, c, true)); else e.val.forEach((r, k) => { if (e.type === 10) { v.setInt32(q + k * 8, r[0], true); v.setInt32(q + k * 8 + 4, r[1], true); } else { v.setUint32(q + k * 8, Math.max(0, r[0]), true); v.setUint32(q + k * 8 + 4, r[1], true); } }); };
      if (sz <= 4) put(p + 8); else { v.setUint32(p + 8, data, true); put(data); data += sz + (sz & 1); } });
    v.setUint32(at + 2 + list.length * 12, 0, true);
  };
  write(ifd0, off0); write(exif, offE);
  const seg = new Uint8Array(4 + 6 + total); seg[0] = 0xFF; seg[1] = 0xE1; const L = 2 + 6 + total; seg[2] = L >> 8; seg[3] = L & 255;
  seg.set([0x45, 0x78, 0x69, 0x66, 0, 0], 4); seg.set(u8, 10); return seg;
}
// metadata for an export, in JPEG (an APP1 segment), PNG (an eXIf chunk, plus tEXt for the copyright and author) and WebP
// (an EXIF chunk in a VP8X container). o: {camera, artist, copyright, w, h}; without camera, only the copyright, author
// and software are written, never the camera, lens, exposure or date.
async function withExif(blob, img, o) {
  if (!blob) return blob; o = o || {};
  const a = new Uint8Array(await blob.arrayBuffer()), seg = exifSegment(o.camera === false ? null : img.exif, o), tiff = seg.subarray(10);
  try {
    if (blob.type === 'image/jpeg' && a[0] === 0xFF && a[1] === 0xD8) {   // after the JFIF APP0 where there is one: Firefox's createImageBitmap refuses an APP1 before it
      const at = a[2] === 0xFF && a[3] === 0xE0 ? 4 + (a[4] << 8 | a[5]) : 2; return new Blob([a.subarray(0, at), seg, a.subarray(at)], { type: 'image/jpeg' }); }
    if (blob.type === 'image/png' && a[1] === 0x50 && a[12] === 0x49 && a[15] === 0x52) {   // after IHDR, which is always first
      const latin = s => Uint8Array.from(String(s).slice(0, 200), c => { const n = c.charCodeAt(0); return n >= 32 && n < 256 && n !== 127 ? n : 63; });
      const chunk = (type, data) => { const out = new Uint8Array(12 + data.length), v = new DataView(out.buffer); v.setUint32(0, data.length); for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i); out.set(data, 8); v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length))); return out; };
      const text = (k, val) => { const kk = latin(k), vv = latin(val), d = new Uint8Array(kk.length + 1 + vv.length); d.set(kk); d.set(vv, kk.length + 1); return chunk('tEXt', d); };
      const parts = [a.subarray(0, 33), chunk('eXIf', tiff)]; if (o.copyright) parts.push(text('Copyright', o.copyright)); if (o.artist) parts.push(text('Author', o.artist)); parts.push(text('Software', APP_NAME));
      return new Blob([...parts, a.subarray(33)], { type: 'image/png' });
    }
    if (blob.type === 'image/webp' && String.fromCharCode(...a.subarray(8, 12)) === 'WEBP') {
      const v = new DataView(a.buffer), id = String.fromCharCode(...a.subarray(12, 16)), body = a.subarray(12), pad = tiff.length & 1;
      const ex = new Uint8Array(8 + tiff.length + pad); ex.set([0x45, 0x58, 0x49, 0x46]); new DataView(ex.buffer).setUint32(4, tiff.length, true); ex.set(tiff, 8);
      let head;
      if (id === 'VP8X') { head = new Uint8Array(0); a[20] |= 0x08; }   // a container already: flag the EXIF chunk
      else {   // a simple file: wrap it in VP8X, with the canvas size from the bitstream
        let w, h, alpha = 0; const d = 20;
        if (id === 'VP8 ') { w = v.getUint16(d + 6, true) & 0x3FFF; h = v.getUint16(d + 8, true) & 0x3FFF; }
        else if (id === 'VP8L') { const bits = v.getUint32(d + 1, true); w = (bits & 0x3FFF) + 1; h = ((bits >>> 14) & 0x3FFF) + 1; alpha = (bits >>> 28) & 1; }
        else return blob;
        head = new Uint8Array(18); const hv = new DataView(head.buffer); head.set([0x56, 0x50, 0x38, 0x58]); hv.setUint32(4, 10, true); head[8] = 0x08 | (alpha ? 0x10 : 0);
        head[12] = (w - 1) & 255; head[13] = (w - 1) >> 8 & 255; head[14] = (w - 1) >> 16; head[15] = (h - 1) & 255; head[16] = (h - 1) >> 8 & 255; head[17] = (h - 1) >> 16;
      }
      const size = 4 + head.length + body.length + ex.length, riff = new Uint8Array(12); riff.set(a.subarray(0, 12)); new DataView(riff.buffer).setUint32(4, size, true);
      return new Blob([riff, head, body, ex], { type: 'image/webp' });
    }
  } catch (e) { console.warn('export metadata', e); }
  return blob;
}

// ---- sizing ------------------------------------------------------------------------------------------
// EXP.size: {mode: 'full' | 'long' | 'mp' | 'bytes', long, mp, mb}
function exportDims(img, p, o) {
  const [fw, fh] = fullOutSize(img, p), full = Math.max(fw, fh); let long = full;
  const sz = o.size || { mode: o.long ? 'long' : 'full', long: o.long };
  if (sz.mode === 'long' && sz.long) long = Math.min(full, sz.long);
  if (sz.mode === 'mp' && sz.mp) long = Math.min(full, Math.round(Math.sqrt(sz.mp * 1e6 * Math.max(fw, fh) / Math.min(fw, fh))));
  long = Math.min(long, GL ? 16384 : 4096); const s = long / full;
  return [Math.max(8, Math.round(fw * s)), Math.max(8, Math.round(fh * s))];
}
// the size of the file that comes out, frame and destination included
function exportOutDims(img, p, o) {
  if (o.target === 'post') return [1080, 1350]; if (o.target === 'story') return [1080, 1920];
  const [w, h] = exportDims(img, p, o); if (o.layout === 'pair') return [w * 2 + Math.max(2, Math.round(w * 0.012)), h];
  if (o.frame === false || o.layout === 'split') return [w, h];
  const L = frameLayout(w, h, p.frame); return L ? [Math.round(L.W), Math.round(L.H)] : [w, h];
}
async function encodeTo(cv, fmt, q, maxBytes) {
  const type = fmt === 'png' ? 'image/png' : fmt === 'webp' ? 'image/webp' : 'image/jpeg';
  if (!maxBytes || fmt === 'png') return canvasBlob(cv, type, fmt === 'png' ? undefined : (q || 90) / 100);
  let lo = 0.35, hi = Math.min(0.98, (q || 92) / 100), best = null;   // a few rounds of bisection on quality
  let b = await canvasBlob(cv, type, hi); if (b && b.size <= maxBytes) return b;
  for (let i = 0; i < 6; i++) { const m = (lo + hi) / 2; b = await canvasBlob(cv, type, m); if (!b) break; if (b.size <= maxBytes) { best = b; lo = m; } else hi = m; }
  if (best) return best;
  const c2 = document.createElement('canvas'), k = Math.sqrt(maxBytes / Math.max(1, (b && b.size) || maxBytes * 2)) * 0.95; c2.width = Math.max(64, Math.round(cv.width * k)); c2.height = Math.max(64, Math.round(cv.height * k));
  const x = c2.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(cv, 0, 0, c2.width, c2.height); return canvasBlob(c2, type, 0.8);
}
function coverInto(src, W, H, fill) {
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const x = cv.getContext('2d'); x.imageSmoothingQuality = 'high';
  if (fill === 'blur') { const s = Math.max(W / src.width, H / src.height) * 1.15; x.filter = 'blur(' + Math.round(W * 0.04) + 'px) brightness(.72) saturate(1.1)'; x.drawImage(src, (W - src.width * s) / 2, (H - src.height * s) / 2, src.width * s, src.height * s); x.filter = 'none';
    const k = Math.min(W * 0.9 / src.width, H * 0.8 / src.height), w = src.width * k, h = src.height * k; x.shadowColor = 'rgba(0,0,0,.45)'; x.shadowBlur = W * 0.03; x.shadowOffsetY = W * 0.01; x.drawImage(src, (W - w) / 2, (H - h) / 2, w, h); return cv; }
  if (fill && fill[0] === '#') { x.fillStyle = fill; x.fillRect(0, 0, W, H); const k = Math.min(W * 0.92 / src.width, H * 0.92 / src.height), w = src.width * k, h = src.height * k; x.drawImage(src, (W - w) / 2, (H - h) / 2, w, h); return cv; }
  const s = Math.max(W / src.width, H / src.height); x.drawImage(src, (W - src.width * s) / 2, (H - src.height * s) * 0.42, src.width * s, src.height * s); return cv;
}
// o: {size | long, fmt, q, sharp, layout, mark, frame, target, fill, exif, maxBytes, onProgress} -> {blob, w, h, fmt}
async function renderExport(o) {
  o = o || {}; const img = S.cur, pair = o.layout === 'pair' || o.layout === 'split';
  let [w, h] = exportDims(img, P, o);
  if (o.target) { // just enough pixels to fill the destination
    const W = 1080, H = o.target === 'post' ? 1350 : 1920, [fw, fh] = fullOutSize(img, P), s = Math.min(1, Math.max(W / fw, H / fh) * 1.02);
    w = Math.max(8, Math.round(fw * s)); h = Math.max(8, Math.round(fh * s)); }
  if (pair) { const lim = Math.min(E.maxTex || 4096, 4096) / Math.max(w, h); if (lim < 1) { w = Math.round(w * lim); h = Math.round(h * lim); } }
  let cv = await renderTiled(img, P, w, h, o.sharp, o.onProgress);
  if (o.target === 'post' || o.target === 'story') {
    const W = 1080, H = o.target === 'post' ? 1350 : 1920;
    if (P.frame.style !== 'none' && o.frame !== false) { const F = Object.assign({}, P.frame, { aspect: o.target === 'post' ? '4:5' : '9:16' }); cv = await composeFrame(cv, Object.assign({}, P, { frame: F }), img); cv = coverInto(cv, W, H, null); }
    else { if (o.frame !== false && (P.frame.date || P.text.length)) cv = await composeFrame(cv, P, img); cv = coverInto(cv, W, H, o.fill || (o.target === 'story' ? 'blur' : null)); }
  } else if (o.frame !== false && !pair) cv = await composeFrame(cv, P, img);
  if (pair) cv = composePair(cv, await renderTiled(img, rawOf(P), w, h, 0), o.layout, o.mark === true);
  else if (o.mark === true) cornerMark(cv.getContext('2d'), cv.width, cv.height);
  let fmt = o.fmt || 'jpg', blob = await encodeTo(cv, fmt, o.q, o.maxBytes);
  const type = fmt === 'png' ? 'image/png' : fmt === 'webp' ? 'image/webp' : 'image/jpeg';
  if (!blob || (blob.type && blob.type !== type)) { blob = await canvasBlob(cv, 'image/png'); fmt = 'png'; }
  blob = await withExif(blob, img, { camera: o.exif !== false, artist: o.artist, copyright: o.copyright, w: cv.width, h: cv.height });
  return { blob, w: cv.width, h: cv.height, fmt, canvas: o.keepCanvas ? cv : null };
}
// file names from a template: {name} {date} {n} {w} {h} {look}
let expSeq = store.get('expSeq', 0);
function exportName(tpl, r, img, extra) {
  const d = new Date(), pad = n => String(n).padStart(2, '0');
  const t = (tpl || '{name}-' + APP_SLUG).replace(/\{(\w+)\}/g, (m, k) => k === 'name' ? fileBase() : k === 'date' ? d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) : k === 'n' ? String(expSeq).padStart(3, '0') : k === 'w' ? r.w : k === 'h' ? r.h : k === 'look' ? (P.look === 'none' ? 'original' : P.look) : m);
  return (t.replace(/[^\w\- .]+/g, '').trim().replace(/\s+/g, '-') || 'photo') + (extra || '') + '.' + r.fmt;
}

// ---- the dialog -----------------------------------------------------------------------------------------
const EXP = Object.assign({ fmt: 'jpg', q: 90, sharp: 1, layout: 'edit', mark: false, size: { mode: 'full', long: 2048, mp: 12, mb: 2 }, tpl: '{name}-' + APP_SLUG, exif: true, artist: '', copyright: '', target: 'post' }, store.get('export2', {}));
if (typeof EXP.tpl === 'string') EXP.tpl = EXP.tpl.replace(/\b(safelight|lumens|brightloom)\b/gi, APP_SLUG);   // a template saved under the old name follows the rename
if (!EXP.size || typeof EXP.size !== 'object') EXP.size = { mode: 'full', long: 2048, mp: 12, mb: 2 };
function openExport() {
  if (!S.cur) return; if (S.tool === 'crop') setTool('view');
  const img = S.cur, b = el('div', 'expd'), msg = el('span', 'msg');
  const save = () => store.set('export2', EXP);
  // the three destinations
  const tg = el('div', 'etargets');
  const T = [['post', 'Post', '4:5  ·  1080 × 1350', 'r45'], ['story', 'Story', '9:16  ·  1080 × 1920', 'r916'], ['carousel', 'Carousel', 'a wide photo in 3–10 slides', 'rcar'], ['file', 'Custom', '', 'rfull']];   // your own size, format and layout: its size line follows the settings under More
  const tiles = {};
  T.forEach(([id, name, sub, cls]) => { const t = el('button', 'etg ' + cls); t.type = 'button'; t.id = 'exp-t-' + id; const fr = el('i', 'shape'); t.append(fr, el('b', null, name), el('span', 'num', sub)); tiles[id] = t;
    t.onclick = () => { if (id === 'carousel') { openCarousel(); return; } EXP.target = id; save(); upd(); }; tg.appendChild(t); });
  b.appendChild(tg);
  // story with several photos, from the library
  const multi = el('button', 'linkb'); multi.type = 'button'; multi.id = 'exp-story'; multi.textContent = 'Story with 2 to 4 photos'; multi.onclick = () => openStory();
  const dims = el('span', 'num edims'); dims.id = 'exp-dims';
  const sumRow = el('div', 'esum'); sumRow.append(dims, el('span', 'sp'), multi); b.appendChild(sumRow);
  // More: the file settings
  const more = el('details', 'emore'); more.id = 'exp-more'; const sm = el('summary', null, 'More settings'); more.appendChild(sm); b.appendChild(more);
  const row = (label, c) => { const r = el('div', 'frow'); r.append(el('span', null, label), c); more.appendChild(r); return r; };
  row('Format', seg([['jpg', 'JPEG'], ['png', 'PNG'], ['webp', 'WebP']], () => EXP.fmt, v => { EXP.fmt = v; upd(); }));
  const qs = slider({ id: 'exp-q', label: 'Quality', min: 30, max: 100, def: -1, get: () => EXP.q, set: v => { EXP.q = v; save(); } }); qs.style.gridTemplateColumns = '0 minmax(0,1fr) 40px'; qs.sync();
  const qrow = row('Quality', qs);
  const szw = el('div', 'esz'), szIn = el('input', 'tin num'); szIn.type = 'number'; szIn.id = 'exp-size-v'; szIn.onkeydown = e => e.stopPropagation();
  const szSeg = seg([['full', 'Original'], ['long', 'Long edge'], ['mp', 'Megapixels'], ['bytes', 'File size']], () => EXP.size.mode, v => { EXP.size.mode = v; upd(); });
  szw.append(szSeg, szIn); const szRow = row('Size', szw);
  szIn.oninput = () => { const v = +szIn.value; if (!(v > 0)) return; if (EXP.size.mode === 'long') EXP.size.long = Math.round(clamp(v, 64, 16384)); else if (EXP.size.mode === 'mp') EXP.size.mp = clamp(v, 0.1, 200); else if (EXP.size.mode === 'bytes') EXP.size.mb = clamp(v, 0.05, 100); updDims(); save(); };
  row('Output sharpening', seg([[0, 'Off'], [1, 'Low'], [2, 'Standard'], [3, 'High']], () => EXP.sharp, v => { EXP.sharp = v; upd(); }));
  row('Layout', seg([['edit', 'Edited'], ['pair', 'Before + after'], ['split', 'Split']], () => EXP.layout || 'edit', v => { EXP.layout = v; upd(); }));
  const mk = row('Corner mark', seg([[false, 'Off'], [true, 'On']], () => EXP.mark === true, v => { EXP.mark = v; upd(); }));
  const metaRow = row('Camera details', seg([[true, 'Keep'], [false, 'Strip']], () => EXP.exif !== false, v => { EXP.exif = v; upd(); }));
  const cr = el('input', 'tin'); cr.id = 'exp-copy'; cr.placeholder = '© Your name'; cr.value = EXP.copyright || ''; cr.maxLength = 80; cr.onkeydown = e => e.stopPropagation(); cr.oninput = () => { EXP.copyright = cr.value; EXP.artist = cr.value.replace(/^\s*(©|\(c\))\s*\d*\s*/i, ''); save(); }; row('Copyright', cr);
  const fn = el('input', 'tin'); fn.id = 'exp-name'; fn.value = EXP.tpl; fn.maxLength = 80; fn.onkeydown = e => e.stopPropagation(); fn.oninput = () => { EXP.tpl = fn.value; save(); updName(); }; const fnr = row('File name', fn);
  const fnHelp = el('p', 'note'); fnHelp.id = 'exp-name-ex'; more.appendChild(fnHelp);
  if (S.sample) { const ah = el('div', 'alth'); ah.hidden = true; const ab = el('button', 'chip'); ab.type = 'button'; ab.id = 'exp-alt'; ab.append(icon('sparkle'), el('span', null, 'Write alt text and a caption')); ab.onclick = () => { ab.disabled = true; writeAlt(ah).then(() => { ab.disabled = false; }); }; const ar = row('Words', ab); ar.dataset.claude = '1'; more.appendChild(ah); }
  const note = el('p', 'note'); note.textContent = 'Rendered here, on this device, from the original file' + (img.origW > img.w ? ' (' + img.origW + ' px; you edit a ' + Math.max(img.w, img.h) + ' px working copy)' : '') + '. Nothing is uploaded.'; more.appendChild(note);
  const prev = el('img'); prev.id = 'exp-prev'; prev.hidden = true; prev.alt = 'Exported image'; b.appendChild(prev);
  const bar = el('div', 'eprog'); bar.hidden = true; const bb = el('b'); bar.appendChild(bb); b.appendChild(bar);
  const ft = el('div', 'ft'), go = el('button', 'btn pri big', 'Save'); go.type = 'button'; go.id = 'exp-go'; ft.append(msg);
  if (canReplay()) { const rp = el('button', 'btn ln', 'Replay video'); rp.type = 'button'; rp.id = 'exp-replay'; rp.title = 'A short WebM of this edit building up, step by step'; rp.onclick = () => exportReplay(rp, msg, b); ft.appendChild(rp); }
  ft.appendChild(go);
  const opts = () => ({ fmt: EXP.fmt, q: EXP.q, sharp: EXP.sharp, layout: EXP.target === 'file' ? EXP.layout : 'edit', mark: EXP.mark === true, size: EXP.target === 'file' ? EXP.size : { mode: 'full' }, target: EXP.target === 'file' ? null : EXP.target, exif: EXP.exif !== false, copyright: EXP.copyright, artist: EXP.artist, maxBytes: EXP.target === 'file' && EXP.size.mode === 'bytes' ? EXP.size.mb * 1048576 : 0 });
  function updName() { fnHelp.textContent = 'Saves as ' + exportName(EXP.tpl, { w: 0, h: 0, fmt: EXP.fmt === 'jpg' ? 'jpg' : EXP.fmt }, img).replace(/-?0x0|0-0/, '') + '.  Tokens: {name} {date} {n} {w} {h} {look}'; }
  function updDims() { try { const [cw, ch] = exportOutDims(img, P, Object.assign(opts(), { size: EXP.size, layout: EXP.layout, target: null })); tiles.file.lastChild.textContent = cw + ' × ' + ch; } catch (e) {}
    const o = opts(), [w, h] = exportOutDims(img, P, o); dims.textContent = w + ' × ' + h + ' px' + (EXP.target === 'file' && EXP.size.mode === 'bytes' ? ', at most ' + EXP.size.mb + ' MB' : '') + (EXP.target === 'file' && P.frame.style !== 'none' ? ', frame included' : ''); __last.exportDims = [w, h]; }
  function upd() {
    for (const id in tiles) tiles[id].classList.toggle('on', EXP.target === id);
    const file = EXP.target === 'file'; szRow.style.display = file ? '' : 'none'; mk.style.display = file && (EXP.layout === 'pair' || EXP.layout === 'split') ? '' : 'none';
    more.querySelectorAll('.frow').forEach(r => { if (r.firstChild && r.firstChild.textContent === 'Layout') r.style.display = file ? '' : 'none'; });
    qrow.style.display = EXP.fmt === 'png' ? 'none' : '';
    const m = EXP.size.mode; szIn.style.display = m === 'full' ? 'none' : ''; szIn.value = m === 'long' ? EXP.size.long : m === 'mp' ? EXP.size.mp : EXP.size.mb; szIn.step = m === 'long' ? 1 : 0.1; szIn.setAttribute('aria-label', m === 'long' ? 'Long edge in pixels' : m === 'mp' ? 'Megapixels' : 'Largest file size in MB');
    go.textContent = EXP.target === 'post' ? 'Save post' : EXP.target === 'story' ? 'Save story' : 'Save photo';
    updDims(); updName(); save();
  }
  go.onclick = async () => {
    go.disabled = true; msg.textContent = 'Rendering…'; bar.hidden = false; bb.style.width = '4%';
    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
    try {
      const o = opts(); o.onProgress = f => { bb.style.width = Math.round(4 + f * 90) + '%'; }; o.keepCanvas = true;
      const r = await renderExport(o); invalidate(0); bb.style.width = '100%';
      expSeq++; store.set('expSeq', expSeq);
      const name = exportName(EXP.tpl, r, img, EXP.target === 'post' ? '-post' : EXP.target === 'story' ? '-story' : (o.layout === 'pair' || o.layout === 'split' ? '-before-after' : ''));
      const info = r.w + ' × ' + r.h + ', ' + fmtBytes(r.blob.size) + (r.fmt !== EXP.fmt ? ' (PNG: this browser cannot encode ' + EXP.fmt.toUpperCase() + ')' : '');
      __last.export = { name, w: r.w, h: r.h, size: r.blob.size, type: r.blob.type, target: EXP.target };
      const showInline = why => { if (expUrl) URL.revokeObjectURL(expUrl); expUrl = URL.createObjectURL(r.blob); prev.src = expUrl; prev.hidden = false; msg.textContent = why + ' ' + (coarse ? 'Touch and hold the picture to save it.' : 'Right-click the picture to save it.') + ' ' + info; };
      if (S.downloads) {
        try { const res = await S.downloads.save({ filename: name, data: r.blob }); msg.textContent = ''; exportReward(r, name, info, res && res.status === 'delivered'); }
        catch (e) {
          const c = e && e.code;
          if (c === 'declined') msg.textContent = 'Not saved. ' + info;
          else if (c === 'rate_limited') msg.textContent = 'Another save is still open. Finish it, then export again.';
          else if (c === 'too_large') msg.textContent = 'That file is too large for this destination. Choose a smaller size under More.';
          else showInline('Saving is not available in this view.');
        }
      } else showInline('Rendered.');
    } catch (e) { console.warn(e); msg.textContent = 'Export failed. Try a smaller size under More.'; }
    bar.hidden = true; go.disabled = false;
  };
  openDialog('Export', b, ft); dlgEl.querySelector('.box').classList.add('expbox'); upd();
}
// the reward: the print flies out of the photo into a card, the photo shimmers, and the next step is offered
function exportReward(r, name, info, delivered) {
  const src = r.canvas; closeDialog(); shimmer();
  const card = el('div', 'reward'); card.id = 'reward'; card.setAttribute('role', 'status');
  const th = el('canvas'); const k = Math.min(1, 220 / Math.max(src.width, src.height)); th.width = Math.round(src.width * k); th.height = Math.round(src.height * k); th.getContext('2d').drawImage(src, 0, 0, th.width, th.height);
  const tx = el('div', 'rtx'); tx.append(el('b', null, delivered ? 'Sent' : 'Saved'), el('span', null, name), el('span', 'num', info));
  const acts = el('div', 'racts');
  if (S.sample && claudeOK()) { const cap = el('button', 'btn pri'); cap.type = 'button'; cap.id = 'reward-cap'; cap.append(icon('sparkle'), el('span', null, 'Post kit')); cap.title = 'Claude writes a caption and alt text, and finds the best 4:5 crop'; const out = el('div', 'rcap'); out.hidden = true;
    cap.onclick = () => { cap.disabled = true; writeAlt(out, true).then(() => { cap.hidden = true; }); }; acts.appendChild(cap); card.appendChild(out); }
  const again = el('button', 'btn ln', 'Another size'); again.type = 'button'; again.onclick = () => { card.remove(); openExport(); };
  const x = ibtn('x', 'Close', () => card.remove()); x.classList.add('rx');
  acts.appendChild(again); card.prepend(th, tx, acts, x);
  const old = $('#reward'); if (old) old.remove(); $('#view').appendChild(card);
  // the print shrinks from the photo's place into the card
  if (!reduceMotion) { const vr = viewRect(), vb = $('#view').getBoundingClientRect(), cb = th.getBoundingClientRect();
    const sx = (vr[2]) / Math.max(1, cb.width), dx = vb.left + vr[0] + vr[2] / 2 - (cb.left + cb.width / 2), dy = vb.top + vr[1] + vr[3] / 2 - (cb.top + cb.height / 2);
    th.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + sx.toFixed(3) + ')', opacity: 0.9 }, { transform: 'none', opacity: 1 }], { duration: 520, easing: 'cubic-bezier(.2,.8,.2,1)' }); }
  sfx('shutter', 0.6);
  clearTimeout(exportReward.t); exportReward.t = setTimeout(() => { if (card.isConnected && !card.querySelector('.rcap:not([hidden])')) card.classList.add('out'); setTimeout(() => { if (card.classList.contains('out')) card.remove(); }, 400); }, 9000);
}
// ============================================================================
// The first thirty seconds, and the parts people share: captions on the photo, "Develop it for me",
// three versions, the edit replay, heal spots, auto level, soft proof, photo info.
// ============================================================================
const wait = ms => new Promise(r => setTimeout(r, reduceMotion ? Math.min(ms, 60) : ms));
function cap(text, why, done) { // a quiet line on the photo saying what is happening
  const c = $('#cap'); clearTimeout(cap.t); if (!text) { c.hidden = true; return; }
  c.textContent = String(text).slice(0, 90); if (why) { const s = document.createElement('small'); s.textContent = String(why).slice(0, 160); c.appendChild(s); }
  c.classList.toggle('done', !!done); c.hidden = false; if (done) cap.t = setTimeout(() => { c.hidden = true; }, 3200);
}
let showBusy = false, showStop = false;
function ctaChips(host) { // the two performing buttons, as chips in the ask bar
  const mk = (label, fn, id) => { const c = el('button', 'chip on', label); c.type = 'button'; c.id = id; c.onpointerdown = e => e.preventDefault(); c.onclick = fn; host.appendChild(c); };
  mk('Fix it', developShow, 'chip-develop'); mk('Three versions', threeVersions, 'chip-three'); mk('Ideas', ideas, 'chip-ideas');
}
function ideas() { if (appEl.dataset.mode === 'simple') { claudeLooks(); return; } const c = $('#crit'); if (!c.hidden && !CL.busy) { c.hidden = true; return; } critique(c); }
function syncCta() {
  const c = $('#cta'); if (!c) return; c.hidden = true; c.textContent = ''; return;   // retired in round 5: everything Claude offers is behind the one Claude button
  const askOn = !$('#ask').hidden, show = !askOn && !S.intro && !showBusy && S.tool === 'view' && !S.ctaOff && !!S.cur && appEl.dataset.mode !== 'simple' && $('#invite').hidden && !(S.cur.kind === 'user' && S.cur.hi > 0) && !S.cull && !$('#reward');   // once your own photo has an edit, the prompts get out of the way
  if (show && !c.firstChild) {
    const b = (cls, label, fn, id) => { const x = el('button', 'btn ' + cls, label); x.type = 'button'; x.id = id; x.onclick = fn; c.appendChild(x); return x; };
    if (!isPhone()) b('pri', 'Open your photo', () => $('#file').click(), 'cta-open');
    b(isPhone() ? 'pri' : 'ln', 'Develop it for me', developShow, 'cta-develop'); b('ln', isPhone() ? '3 versions' : 'Three versions', threeVersions, 'cta-three');
    const x = ibtn('x', 'Hide', () => { S.ctaOff = true; syncCta(); }); c.appendChild(x);
  }
  c.hidden = !show;
}
syncers.push(syncCta);
['#cta', '#cap'].forEach(q => $(q).addEventListener('pointerdown', e => e.stopPropagation()));
const pick = (o, keys) => { const r = {}; for (const k of keys) if (k in o && typeof o[k] === 'number') r[k] = o[k]; return r; };
// what the rule-based engine thinks this picture is, from its statistics
function sceneGuess(st) {
  const backlit = (st.p99 > 0.85 && st.p50 < 0.3 && st.p10 < 0.1) || ((st.fracClip || 0) > 0.06 && st.p50 < 0.45 && st.p10 < 0.3), night = st.p50 < 0.13 && st.p90 < 0.5, hazy = st.p99 - st.p01 < 0.6;
  return { backlit, night, hazy };
}
// "Fix it" / "Develop it for me": the whole edit worked out at once, revealed by one before/after sweep,
// any mask shown by a brief edge glow, one caption saying what changed. Under two seconds.
async function developShow() {
  if (!S.cur) return;
  if (showBusy) { showStop = true; if (!S.sample) return; await new Promise(r => { const t = () => showBusy ? setTimeout(t, 30) : r(); t(); }); }
  try { await developShow2(); } catch (e) { console.error('develop', e && e.stack || e); showBusy = false; S.show = false; }
}
function sweepSplit(ms) { // after wipes in over before, right to left
  return new Promise(res => { const t0 = performance.now(); S.splitOn = true; S.split = 1; schedule();
    const step = ts => { const t = clamp((ts - t0) / ms, 0, 1); S.split = 1 - bez(.65, 0, .35, 1, t); schedule(); if (t < 1 && !showStop) requestAnimationFrame(step); else { S.splitOn = false; S.split = 0.5; schedule(); res(); } };
    requestAnimationFrame(step); });
}
// the subject is lifted toward a mid-tone (about 0.45 display luminance on a backlit face), never by less than a visible amount
function subjectLift(r, sc) {
  const ym = clamp(r.ym || 0.4, 0.02, 0.95), tgt = sc.backlit ? 0.52 : 0.5;
  const ev = clamp(Math.log2(toLin(tgt) / toLin(ym)), sc.backlit ? 0.6 : 0.15, sc.backlit ? 1.5 : 0.6);
  return sc.backlit ? { exposure: Math.round(ev * 20) / 20, shadows: 22, contrast: 8 } : { exposure: Math.round(ev * 20) / 20, contrast: 6, clarity: 6 };
}
// mean absolute luminance difference (0-255) between two small renders
function smallLuma() { renderMain(0); const s = E.readSmall(mainPipe), n = s.w * s.h, y = new Float32Array(n); for (let i = 0; i < n; i++) y[i] = 0.2126 * s.px[i * 4] + 0.7152 * s.px[i * 4 + 1] + 0.0722 * s.px[i * 4 + 2]; return y; }
function smallLumaP(I, p) { // the same measure from a 128 px render of a recipe on the thumbnail pipe: no full-size render needed
  const [ow, oh] = outSize(I, p.geo), s = 128 / Math.max(ow, oh), w = Math.max(8, Math.round(ow * s)), h = Math.max(8, Math.round(oh * s));
  syncMasks(I, p); renderWith(thumbPipe, I, p, w, h, 0, { scale: s, sel: -1 }); const px = E.readFinal(thumbPipe); lutKey = '';
  const n = w * h, y = new Float32Array(n); for (let i = 0; i < n; i++) y[i] = 0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]; return y; }
function meanDiff(a, b) { let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]); return d / a.length; }
function fixRecipe(I) { // the rule engine's finished edit for this photo
  const st = I.stats, sc = sceneGuess(st), t = autoParams(st), p = rawOf(P);
  Object.assign(p, pick(t, ['exposure', 'whites', 'blacks', 'contrast', 'vibrance', 'clarity', 'texture', 'dehaze']));
  p.temp = clamp(t.temp || 0, -30, 30); p.tint = clamp(t.tint || 0, -12, 12);
  p.highlights = Math.min(t.highlights || 0, st.p99 > 0.92 ? -45 : -15); p.shadows = Math.max(t.shadows || 0, sc.backlit ? 45 : st.p10 < 0.08 ? 25 : 10);
  p.vignette = -10; p.masks = [];
  // a print gets Auto's full range and its clean-up as they are: no highlight or shadow recovery, vignette, masks or
  // look, which would grey the paper, lift the ink or tint the page
  const prt = printRange(st);
  if (prt) { Object.assign(p, { highlights: 0, shadows: 0, vignette: 0, look: 'none', temp: t.temp || 0, tint: t.tint || 0 }, pick(t, ['nr', 'nrColor', 'deblock', 'impulse', 'impulseWin', 'stripes', 'stripeDir', 'descreen', 'sharpen', 'sharpMask']));
    const lev = autoTilt(I, p.geo); if (lev != null) { p.geo.angle = lev; p.geo.crop = fitCrop(I, p.geo, maxCrop(I, p.geo)); }
    return { p, print: true, caption: 'A print: paper set to white, ink ' + (printTone(prt).black ? 'to black' : 'as dark as Blacks goes') + (p.descreen > 0 ? ', halftone screen removed' : '') + (lev != null ? ', levelled' : '') + '.', maskIx: -1 }; }
  let sky = null, subj = null;
  // what the masks would hold: a sky has to look like sky (not warmer than it is blue: a cream wall is not a sky)
  const meanIn = ras => { const pr = I.proxy; if (!pr || !ras) return null; let r = 0, g = 0, b = 0, n = 0; const R = Math.sqrt(ras.length) | 0;
    for (let y = 0; y < R; y += 2) for (let x = 0; x < R; x += 2) { const w = ras[y * R + x] / 255; if (w < 0.5) continue; const i = (Math.floor(y / R * pr.h) * pr.w + Math.floor(x / R * pr.w)) * 4; r += pr.px[i] * w; g += pr.px[i + 1] * w; b += pr.px[i + 2] * w; n += w; }
    return n ? [r / n, g / n, b / n] : null; };
  if (GL) { const r = skyMask(I), m = r.cover > 0.1 && r.cover < 0.72 ? meanIn(r.raster) : null; if (m && m[0] <= m[2] * 1.04) { sky = newMask('sky', { raster: r.raster }); Object.assign(sky.adj, { exposure: -0.3, dehaze: 15, saturation: 8 }); p.masks.push(sky); } }
  if (GL && (sc.backlit || !sky)) { const r = subjectMask(I); if (r.cover > 0.06 && r.cover < 0.6) { subj = newMask('subject', { raster: r.raster }); Object.assign(subj.adj, subjectLift(r, sc)); p.masks.push(subj); } }
  // the look follows the subject: a portrait look for people, a green-friendly one for foliage, a rich one for sky and city
  const pr = I.proxy; let gr = 0, nn = 0; if (pr) for (let i = 0; i < pr.px.length; i += 64) { const R = pr.px[i], G = pr.px[i + 1], B = pr.px[i + 2]; nn++; if (G > R * 1.08 && G > B * 1.05 && G > 40) gr++; }
  const green = nn ? gr / nn : 0;
  const look = sc.night ? 'lamplight' : sc.backlit || (subj && !sky) ? 'pacific' : green > 0.25 ? 'verde' : sky ? 'saturday' : 'pacific';
  // a rich slide on a blue sky is dense already: keep the blacks and the warming in check, so glass and shadows keep detail
  if (look === 'saturday') { p.blacks = Math.max(p.blacks, -12); p.whites = Math.min(p.whites, 20); if (sky) sky.adj.exposure = -0.15; }
  if (sky && p.temp > 0) p.temp = Math.round(p.temp / 2);
  p.look = look; p.lookAmt = 70;
  // the same clean-up Auto finds (noise, JPEG blocks, halftone screen, impulse noise, stripes, RAW sharpening), and its straightening
  Object.assign(p, pick(t, ['nr', 'nrColor', 'deblock', 'impulse', 'impulseWin', 'stripes', 'stripeDir', 'descreen', 'sharpen', 'sharpMask']));
  if (sc.night) { p.nr = Math.max(p.nr, 35); p.nrColor = Math.max(p.nrColor, 50); }
  const lev = autoTilt(I, p.geo); if (lev != null) { p.geo.angle = lev; p.geo.crop = fitCrop(I, p.geo, maxCrop(I, p.geo)); }
  const words = [];
  if (subj && subj.adj.exposure > 0) words.push(sc.backlit ? 'Subject lifted out of the shadow' : 'Brighter subject'); else if (p.exposure > 0.12) words.push('Brighter'); else if (p.exposure < -0.12) words.push('Richer, darker');
  if (p.shadows >= 25 && !sc.backlit) words.push('shadows opened'); else if (p.highlights <= -40 && !sky) words.push('highlights held');
  if (sky) words.push('sky held back');
  if (p.temp > 4) words.push('warmer light'); else if (p.temp < -4) words.push('cooler light');
  if (!words.length) words.push('Balanced light and colour');
  if (p.descreen > 0) words.push('halftone screen removed'); if (p.impulse > 0) words.push('specks removed'); if (p.stripes > 0) words.push('stripes removed'); if (lev != null) words.push('levelled');
  const L = lookById(look); words[0] = words[0][0].toUpperCase() + words[0].slice(1);
  return { p, caption: words.join(', ') + '. ' + L.name + ' at 70%.', maskIx: subj ? p.masks.indexOf(subj) : sky ? 0 : -1 };
}
async function developShow2() {
  if (S.sample) { $('#ask-in').value = ''; askClaude('Edit this photo for me: a finished, natural grade. Recover what is under- or over-exposed, use a sky or subject mask if one helps, and finish with a look that suits it.'); return; }
  showBusy = true; S.show = true; showStop = false; endIntro(); if (S.tool !== 'view' && appEl.dataset.mode !== 'simple') setTool('view'); syncCta(); cancelTweens();
  const I = S.cur, t0 = performance.now();
  try {
    cap('Working out the edit…');
    await new Promise(r => requestAnimationFrame(r));
    const f = fixRecipe(I); if (S.cur !== I) return;
    let dv = 0;
    // a minimum visible difference: if the edit moves the picture by less than 8 levels on average, push it harder once
    // (measured on small renders of both recipes, so the photo itself is rendered once)
    if (GL) { const y0 = smallLumaP(I, P); dv = meanDiff(y0, smallLumaP(I, f.p)); if (dv < 8 && !f.print) { const q = cloneP(f.p); q.lookAmt = 100; q.exposure = clamp(q.exposure + (I.stats.p50 < 0.5 ? 0.2 : 0), -5, 5); q.masks.forEach(m => { if (m.type === 'subject') m.adj.exposure = clamp(m.adj.exposure + 0.35, -4, 4); }); q.vibrance = clamp(q.vibrance + 10, -100, 100); f.p = q; dv = meanDiff(y0, smallLumaP(I, q)); f.caption = f.caption.replace(/ at 70%\./, ' at 100%.'); } }
    setP(f.p);
    commit('Fix it: ' + (f.print ? 'full range' : lookById(f.p.look).name));
    __last.fix = { caption: f.caption, look: f.p.look, masks: f.p.masks.map(m => m.type), subjEv: (f.p.masks.find(m => m.type === 'subject') || { adj: {} }).adj.exposure, diff: Math.round(dv * 10) / 10, ms: 0, compute: Math.round(performance.now() - t0) };
    cap(f.caption);
    await sweepSplit(reduceMotion ? 1 : 700);
    if (f.maskIx >= 0 && S.cur === I) edgeGlow(f.maskIx, 250);
    shimmer();
    __last.fix.ms = Math.round(performance.now() - t0);
    cap(f.caption, null, true);
  } finally { S.flash = false; showBusy = false; S.show = false; if (S.splitOn && !S.intro) { S.splitOn = false; schedule(); } invalidate(1); syncCta(); }
}
// Claude's tools, slowed to the pace of an eye and narrated on the photo
const TOOL_SAY = { set_adjustments: 'Moving the sliders', update_layer: 'Setting an image layer', set_tone_curve: 'Shaping the tone curve', set_color_mixer: 'Adjusting one colour', set_color_grading: 'Tinting shadows and highlights', apply_look: 'Applying a look', add_mask: 'Drawing a mask', update_mask: 'Refining a mask', set_geometry: 'Reframing' };
function showTools(tools) {
  return tools.map(t => { if (t.name === 'get_photo_state') return t;
    const schema = Object.assign({}, t.inputSchema, { properties: Object.assign({}, t.inputSchema.properties, { why: { type: 'string', description: 'One short sentence shown to the viewer while this step runs: what you are doing and why.' } }) });
    return Object.assign({}, t, { inputSchema: schema, execute: async (input, ctx) => {
      const t0 = performance.now(), mask = t.name === 'add_mask' || t.name === 'update_mask' || t.name === 'select_region';
      cap(input && typeof input.why === 'string' && input.why ? input.why : TOOL_SAY[t.name] || 'Working');
      const i2 = Object.assign({}, input); delete i2.why; const r = await t.execute(i2, ctx);
      if ((mask || t.name === 'select_region') && S.sel >= 0) edgeGlow(S.sel, 700);   // the touched area glows, briefly
      await wait(Math.max(0, 1250 - (performance.now() - t0))); return r;
    } }); });
}
// ---- three versions --------------------------------------------------------------------
function ruleVersions() {
  const st = S.cur.stats, t = autoParams(st), sc = sceneGuess(st), hs = { highlights: Math.min(t.highlights || 0, st.p99 > 0.92 ? -50 : -15), shadows: Math.max(t.shadows || 0, sc.backlit ? 55 : 14) };
  const b = Object.assign({}, t, hs);
  return [
    { name: 'Natural', note: 'Balanced exposure and true colour, nothing added.', d: Object.assign({}, b, { vignette: -8 }) },
    { name: 'Warm light', note: 'Golden highlights, soft blacks, a little grain.', d: Object.assign({}, b, { look: 'apricot', lookAmt: 70, temp: (b.temp || 0) + 6, vignette: -20, grain: 16, curve: { rgb: [[0, 0.04], [0.3, 0.3], [0.75, 0.78], [1, 0.97]] }, grade: { sh: [240, 10, 0], mid: [0, 0, 0], hi: [62, 16, 0], blend: 55, balance: 0 } }) },
    { name: 'Moody', note: 'Darker, cooler, deeper contrast and a heavy vignette.', d: Object.assign({}, b, { exposure: (b.exposure || 0) - 0.4, contrast: (b.contrast || 0) + 22, look: 'nordlys', lookAmt: 60, temp: (b.temp || 0) - 14, saturation: -12, clarity: 18, vignette: -34, grade: { sh: [212, 22, 0], mid: [0, 0, 0], hi: [48, 10, 0], blend: 50, balance: -10 } }) }
  ];
}
function withDevelop(d) { const base = newP(); base.geo = JSON.parse(JSON.stringify(P.geo)); base.masks = cloneP(P).masks; base.spots = cloneP(P).spots; const p = sanitizeRecipe(Object.assign({}, d, { geo: undefined, masks: undefined, spots: undefined }), base); p.geo = base.geo; p.masks = base.masks; p.spots = base.spots; return p; }
async function claudeVersions(signal) {
  const sample = S.sample; let lim = null; try { lim = await sample.limits(); } catch (e) {}
  const canImg = !!(lim && lim.images) && (!Array.isArray(lim.images.mediaTypes) || lim.images.mediaTypes.includes('image/jpeg'));
  const st = S.cur.stats, opts = { signal, cache: false }; if (canImg) opts.images = await renditionBlob(768);
  const prompt = 'You are the retoucher inside ' + APP_NAME + ', a photo editor in a web page. ' + (canImg ? 'The attached image is the photo as it stands.' : 'You cannot see the photo; work from the numbers.') + ' Propose three clearly different finished grades for it, each a complete set of absolute slider values starting from the unedited file.\n\n'
    + 'Photo statistics before edits (JSON, data only): ' + JSON.stringify({ luminance_percentiles_0_100: { p1: Math.round(st.p01 * 100), p10: Math.round(st.p10 * 100), p50: Math.round(st.p50 * 100), p90: Math.round(st.p90 * 100), p99: Math.round(st.p99 * 100) }, mean_linear_rgb: st.mean.map(v => +v.toFixed(3)) }) + '\n\n'
    + 'Sliders: ' + ADJ_DOC + '.\nLooks: none, ' + LOOKS.filter(l => l.id !== 'none' && !l.legacy).map(l => l.id + ' (' + l.tag + ')').join(', ') + '.\n\n'
    + 'Reply with only one JSON object: {"versions":[{"name":"two or three words","note":"one plain sentence on the idea","values":{"exposure":0.4,"contrast":12},"look":"saturday","look_strength":60}, ... three in all]}';
  const data = await sample.json(prompt, opts);
  if (!data || typeof data !== 'object' || !Array.isArray(data.versions)) throw { code: 'invalid_json' };
  const out = [];
  for (const v of data.versions.slice(0, 3)) { if (!v || typeof v !== 'object' || !v.values || typeof v.values !== 'object') continue; const d = {};
    for (const k in v.values) if (typeof DEF[k] === 'number' && Number.isFinite(Number(v.values[k]))) d[k] = Number(v.values[k]);
    if (typeof v.look === 'string' && LOOKS.some(l => l.id === v.look)) { d.look = v.look; d.lookAmt = Number.isFinite(Number(v.look_strength)) ? Number(v.look_strength) : 70; }
    if (Object.keys(d).length) out.push({ name: String(v.name || 'Version ' + (out.length + 1)).slice(0, 30), note: String(v.note || '').slice(0, 140), d }); }
  if (out.length < 2) throw { code: 'invalid_json' };
  return out;
}
async function threeVersions() {
  if (showBusy || !S.cur) return; endIntro(); if (S.tool !== 'view') setTool('view');
  const body = el('div'), note = el('p', 'note'), grid = el('div', 'vers'); body.append(grid, note);
  const d = openDialog('Three versions', body); d.querySelector('.box').classList.add('wide');
  const ctl = new AbortController(), I = S.cur; let closed = false; const obs = new MutationObserver(() => { if (!d.isConnected) { closed = true; ctl.abort(); obs.disconnect(); } }); obs.observe(appEl, { childList: true });
  let vers = null, by = 'engine';
  if (S.sample) { note.textContent = 'Asking Claude for three takes on this photo…';
    try { vers = await claudeVersions(ctl.signal); by = 'claude'; } catch (e) { if (closed) return; const c = e && e.code; if (['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'].includes(c)) { S.sample = null; showAsk(false); } } }
  if (closed || S.cur !== I) return;
  if (!vers) vers = ruleVersions();
  __last.versions = { by, names: vers.map(v => v.name) };
  note.textContent = (by === 'claude' ? 'Proposed by Claude from a small copy of the photo.' : S.sample ? 'Claude did not return usable versions, so these come from the built-in engine.' : 'Worked out here from the photo’s histogram and colour.') + ' Pick one to apply it as a single History step.';
  const [ow, oh] = outSize(I, P.geo), long = isPhone() ? 520 : 640, s = Math.min(1, long / Math.max(ow, oh)), w = Math.round(ow * s), h = Math.round(oh * s);
  for (const v of vers) { const bt = el('button', 'ver'); bt.type = 'button'; const cv = el('canvas'); cv.width = w; cv.height = h; bt.append(cv, el('b', null, v.name), el('span', null, v.note));
    bt.onclick = () => { closeDialog(); applyDevelop(v.d, 'Version: ' + v.name); }; grid.appendChild(bt); v.cv = cv; }
  for (const v of vers) { await new Promise(r => requestAnimationFrame(r)); if (closed || S.cur !== I) break; try { v.cv.getContext('2d').drawImage(renderCanvas(withDevelop(v.d), w, h, s, 0), 0, 0); } catch (e) {} }
  uploaded = []; invalidate(0);
}
// ---- edit replay: the grade building up, as a short WebM --------------------------------
function canReplay() { try { return !!(window.MediaRecorder && HTMLCanvasElement.prototype.captureStream && MediaRecorder.isTypeSupported('video/webm')); } catch (e) { return false; } }
function lerpP(a, b, t) {
  const p = cloneP(b); for (const k of DEVELOP_KEYS) if (typeof DEF[k] === 'number') p[k] = lerp(a[k], b[k], t);
  if (a.look !== b.look) p.lookAmt = b.lookAmt * t;
  for (let i = 0; i < 8; i++) for (let j = 0; j < 3; j++) p.hsl[i][j] = lerp(a.hsl[i][j], b.hsl[i][j], t);
  for (const z of ['sh', 'mid', 'hi']) { p.grade[z][1] = lerp(a.grade[z][1], b.grade[z][1], t); p.grade[z][2] = lerp(a.grade[z][2], b.grade[z][2], t); }
  p.masks.forEach(m => { const o = a.masks.find(x => x.id === m.id); for (const k in m.adj) m.adj[k] = lerp(o ? o.adj[k] || 0 : 0, m.adj[k], t); });
  return p;
}
async function exportReplay(btn, msg, body) {
  const I = S.cur; let steps = I.hist.slice(0, I.hi + 1).map(h => ({ label: h.label, P: h.P }));
  if (steps.length < 2) { msg.textContent = 'Make an edit first: the replay plays your History.'; return; }
  while (steps.length > 12) steps = steps.filter((s, i) => i === 0 || i === steps.length - 1 || i % 2 === 0);
  btn.disabled = true; msg.textContent = 'Recording the replay…';
  try {
    const [ow, oh] = outSize(I, P.geo), s = Math.min(1, 960 / Math.max(ow, oh)), w = Math.round(ow * s / 2) * 2, h = Math.round(oh * s / 2) * 2, geo = JSON.stringify(P.geo), spots = JSON.stringify(P.spots || []);
    const fix = p => { const q = cloneP(p); q.geo = JSON.parse(geo); q.spots = JSON.parse(spots); return q; };
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const x = cv.getContext('2d'), fs = Math.max(11, Math.round(Math.min(w, h) * 0.026));
    const paint = (p, label) => { x.drawImage(renderCanvas(p, w, h, s, 0), 0, 0); x.save(); x.font = '500 ' + fs + 'px Inter, system-ui, sans-serif'; x.textBaseline = 'alphabetic'; const tw = x.measureText(label).width; x.fillStyle = 'rgba(0,0,0,.55)'; x.fillRect(fs * 0.8, h - fs * 2.7, tw + fs * 1.2, fs * 1.9); x.fillStyle = '#fff'; x.fillText(label, fs * 1.4, h - fs * 1.4); x.restore(); if (EXP.mark !== false) cornerMark(x, w, h); };
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
    const stream = cv.captureStream(30), rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5e6 }), chunks = [];
    rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    const stopped = new Promise(r => { rec.onstop = r; });
    const hold = async (p, label, ms) => { const t0 = performance.now(); do { paint(p, label); await new Promise(r => setTimeout(r, 80)); } while (performance.now() - t0 < ms); };
    const raw = rawOf(P); paint(raw, 'As shot'); rec.start(); await hold(raw, 'As shot', 800);
    let prev = raw;
    for (let i = 0; i < steps.length; i++) { const cur = fix(steps[i].P), label = steps[i].label.replace(/^(Claude|Develop|Fix it): /, '');
      for (let k = 1; k <= 5; k++) { paint(lerpP(prev, cur, k / 5), label); await new Promise(r => setTimeout(r, 70)); }
      await hold(cur, label, 380); prev = cur; msg.textContent = 'Recording the replay… ' + Math.round((i + 1) / steps.length * 100) + '%'; }
    await hold(prev, 'Edited in ' + APP_NAME, 1100);
    rec.stop(); await stopped; stream.getTracks().forEach(t => t.stop());
    const blob = new Blob(chunks, { type: 'video/webm' }), name = fileBase() + '-replay.webm', info = w + ' × ' + h + ', ' + fmtBytes(blob.size);
    __last.replay = { name, size: blob.size, w, h, steps: steps.length };
    const inline = why => { let v = body.querySelector('#exp-vid'); if (!v) { v = document.createElement('video'); v.id = 'exp-vid'; v.controls = true; v.loop = true; v.muted = true; v.playsInline = true; body.appendChild(v); } if (exportReplay.url) URL.revokeObjectURL(exportReplay.url); exportReplay.url = URL.createObjectURL(blob); v.src = exportReplay.url; msg.textContent = why + ' ' + info; };
    if (S.downloads) { try { const res = await S.downloads.save({ filename: name, data: blob }); msg.textContent = (res && res.status === 'delivered' ? 'Sent: ' : 'Saved: ') + name + ', ' + info; } catch (e) { inline(e && e.code === 'declined' ? 'Not saved.' : 'Saving video is not available in this view; it plays here.'); } }
    else inline('Recorded. It plays here.');
  } catch (e) { console.warn(e); msg.textContent = 'This browser could not record the replay.'; }
  uploaded = []; lutKey = ''; invalidate(0); btn.disabled = false;
}
// ---- heal spots ----------------------------------------------------------------------------
S.healSize = 2.2; S.healMode = 'heal';
function healBar() {
  const tb = $('#toolbar2'); if (S.tool !== 'heal') { if (tb.dataset.k === 'heal') { tb.dataset.k = ''; } return; }
  if (tb.dataset.k === 'heal' && !tb.hidden) return; tb.dataset.k = 'heal'; tb.textContent = ''; tb.hidden = false;
  const md = seg([['heal', 'Heal'], ['clone', 'Clone']], () => S.healMode, v => { S.healMode = v; }); md.id = 'heal-mode';
  const sz = slider({ id: 'heal-size', label: 'Size', min: 0.6, max: 8, step: 0.1, dec: 1, def: -1, get: () => S.healSize, set: v => { S.healSize = v; schedule(); } });
  const cl = el('button', 'btn ln', 'Clear all'); cl.type = 'button'; cl.onclick = () => { if (P.spots.length) { P.spots = []; invalidate(0); commit('Heal spots cleared'); } };
  const dn = el('button', 'btn ln', 'Done'); dn.type = 'button'; dn.onclick = () => setTool('view');
  tb.append(md, sz, cl, dn); sz.sync();
}
syncers.push(healBar);
let healHover = null, healDrag = null;
viewEl.addEventListener('pointermove', e => { if (S.tool !== 'heal') return; const r = viewEl.getBoundingClientRect(); healHover = [e.clientX - r.left, e.clientY - r.top];
  if (healDrag) { const s = scr2src(healHover[0], healHover[1]), o = healDrag.o, d = [s[0] - healDrag.s0[0], s[1] - healDrag.s0[1]]; if (Math.hypot(d[0], d[1]) > 0.002) healDrag.moved = true;
    if (healDrag.what === 'src') { o.dx = clamp(healDrag.d0[0] + d[0], -0.5, 0.5); o.dy = clamp(healDrag.d0[1] + d[1], -0.5, 0.5); }
    else { o.x = clamp(healDrag.p0[0] + d[0], 0, 1); o.y = clamp(healDrag.p0[1] + d[1], 0, 1); }
    invalidate(0); }
  schedule(); });
viewEl.addEventListener('pointerleave', () => { healHover = null; schedule(); });
viewEl.addEventListener('pointerup', () => { if (!healDrag) return; const h = healDrag; healDrag = null;
  if (!h.moved && h.what === 'spot') { P.spots.splice(P.spots.indexOf(h.o), 1); invalidate(0); commit('Heal spot removed'); return; }   // a click on a spot, without moving, removes it
  if (h.moved) commit(h.what === 'src' ? 'Heal source moved' : 'Heal spot moved'); });
viewEl.addEventListener('pointerdown', e => {
  if (S.tool !== 'heal' || e.button || e.target.closest('#toolbar2,#ask,#cta,#scope')) return; e.stopImmediatePropagation(); e.preventDefault();
  const r = viewEl.getBoundingClientRect(), s = scr2src(e.clientX - r.left, e.clientY - r.top); if (s[0] < -0.2 || s[0] > 1.2 || s[1] < -0.2 || s[1] > 1.2) return;
  try { viewEl.setPointerCapture(e.pointerId); } catch (er) {}
  const asp = S.cur.w / S.cur.h, hs = P.spots.findIndex(o => Math.hypot((o.x + o.dx - s[0]) * asp, o.y + o.dy - s[1]) < o.r), hit = P.spots.findIndex(o => Math.hypot((o.x - s[0]) * asp, o.y - s[1]) < o.r);
  if (hit >= 0) { const o = P.spots[hit]; healDrag = { what: 'spot', o, s0: s, p0: [o.x, o.y] }; return; }
  if (hs >= 0) { const o = P.spots[hs]; healDrag = { what: 'src', o, s0: s, d0: [o.dx, o.dy] }; return; }
  if (s[0] < 0 || s[0] > 1 || s[1] < 0 || s[1] > 1) return;
  if (P.spots.length >= MAX_SPOTS) { toast('That is ' + MAX_SPOTS + ' spots, the limit. Remove one to add another.'); return; }
  const rr = S.healSize / 100, src = healSource(S.cur, s[0], s[1], rr), o = { x: s[0], y: s[1], r: rr, dx: src.dx, dy: src.dy, g: src.g }; if (S.healMode === 'clone') { o.c = 1; o.g = 1; }
  P.spots.push(o); invalidate(0); commit(S.healMode === 'clone' ? 'Clone spot' : 'Heal spot');
}, true);
function drawExtra() { // heal circles, drawn over the overlay canvas
  if (S.tool !== 'heal' || !S.cur) return; const x = ovc.getContext('2d'), d = DPR(); x.save(); x.setTransform(d, 0, 0, d, 0, 0);
  const vr = viewRect(), rad = r => { const a = src2scr([0.5, 0.5]), b = src2scr([0.5, 0.5 + r]); return Math.hypot(a[0] - b[0], a[1] - b[1]); };
  x.lineWidth = 1.2;
  for (const o of P.spots) { const a = src2scr([o.x, o.y]), b = src2scr([o.x + o.dx, o.y + o.dy]), R = rad(o.r);
    x.strokeStyle = 'rgba(0,0,0,.6)'; x.beginPath(); x.arc(a[0], a[1], R + 1, 0, 6.2832); x.stroke();
    x.strokeStyle = o.c ? '#ffd58a' : '#fff'; x.beginPath(); x.arc(a[0], a[1], R, 0, 6.2832); x.stroke();
    x.setLineDash([3, 3]); x.beginPath(); x.arc(b[0], b[1], R, 0, 6.2832); x.moveTo(a[0], a[1]); x.lineTo(b[0], b[1]); x.stroke(); x.setLineDash([]); }
  if (healHover) { x.strokeStyle = 'rgba(255,255,255,.85)'; x.beginPath(); x.arc(healHover[0], healHover[1], rad(S.healSize / 100), 0, 6.2832); x.stroke(); }
  x.restore();
}
// ---- lens blur behind the subject ------------------------------------------------------------
function blurBackground() {
  if (!GL || !S.cur) return; if (P.masks.length >= MAXM) { toast('A photo can carry ' + MAXM + ' masks. Delete one to add another.'); return; }
  const r = subjectMask(S.cur); if (r.cover < 0.03) { toast('No clear subject found to keep sharp'); return; }
  const m = newMask('subject', { raster: r.raster, name: 'Background blur', invert: true }); m.adj.blur = 55; P.masks.push(m); S.sel = P.masks.length - 1; S.overlay = false;
  syncAll(); invalidate(1); commit('Lens blur behind the subject'); toast('Background blurred: the subject mask is the depth. Adjust Lens blur in the mask.', 3200);
}
// ---- auto level ------------------------------------------------------------------------------
function autoLevel() {
  if (!S.cur) return; const g = P.geo; if (g.rot || g.flipH || g.flipV) { toast('Auto level works before rotating or flipping'); return; }
  const a = findHorizon(S.cur); if (a == null) { toast('No clear horizon or level line found'); return; }
  if (Math.abs(a) < 0.13) { toast('It already looks level'); return; }
  g.angle = clamp(Math.round(a * 10) / 10, -45, 45); refitCrop(); syncAll(); invalidate(0); commit('Auto level ' + (g.angle > 0 ? '+' : '') + g.angle.toFixed(1) + '°'); toast('Levelled by ' + Math.abs(g.angle).toFixed(1) + '°');
}
// ---- soft proof ------------------------------------------------------------------------------
function setProof(on) { S.proof = on; $('#b-proof').classList.toggle('on', on); schedule(); if (on) hint('Soft proof, matte paper: paper white and black, hatching on colours a print cannot hold', 4200); }
$('#b-proof').onclick = () => setProof(!S.proof);
window.addEventListener('keydown', e => { if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '') || dlgEl || libVisible()) return; const k = e.key.toLowerCase(); if (k === 'q') setTool(S.tool === 'heal' ? 'view' : 'heal'); else if (k === 'p' && GL) setProof(!S.proof); });
// ---- photo info ------------------------------------------------------------------------------
// what the original file says about itself, from its first bytes: format, bit depth, channels and any stored DPI
async function fileFacts(blob, name) {
  const f = { bytes: blob.size, ext: '', fmt: '', bits: 0, ch: 0, dpi: 0 };
  const m = /\.([a-z0-9]+)$/i.exec(name || blob.name || ''); if (m) f.ext = m[1].toLowerCase();
  const u = await headBytes(blob, 262144), n = u.length, v = new DataView(u.buffer, u.byteOffset, n), s4 = o => String.fromCharCode(...u.subarray(o, o + 4));
  // a TIFF block's first IFD: BitsPerSample, SamplesPerPixel, XResolution and ResolutionUnit (2 inch, 3 cm)
  const tiff = t => { const le = v.getUint16(t) === 0x4949, u16 = p => v.getUint16(p, le), u32 = p => v.getUint32(p, le), r = {}; let res = 0, unit = 2;
    const o = t + u32(t + 4); if (o + 2 > n) return r; const c = Math.min(u16(o), 300);
    for (let i = 0; i < c; i++) { const e = o + 2 + i * 12; if (e + 12 > n) break; const tag = u16(e), ty = u16(e + 2), cnt = u32(e + 4);
      if (tag === 258) r.bits = cnt > 2 ? (t + u32(e + 8) + 2 <= n ? u16(t + u32(e + 8)) : 0) : u16(e + 8);
      else if (tag === 277) r.ch = u16(e + 8);
      else if (tag === 282 && ty === 5) { const p = t + u32(e + 8); if (p + 8 <= n && u32(p + 4)) res = u32(p) / u32(p + 4); }
      else if (tag === 296) unit = u16(e + 8); }
    if (res > 0 && unit !== 1) r.dpi = unit === 3 ? res * 2.54 : res; return r; };
  try {
    if (u[0] === 0xFF && u[1] === 0xD8) { f.fmt = 'JPEG'; let o = 2;
      while (o + 4 <= n && u[o] === 0xFF) { const mk = u[o + 1]; if (mk === 0xFF) { o++; continue; } const len = v.getUint16(o + 2);
        if (mk === 0xE0 && s4(o + 4) === 'JFIF' && !f.dpi && o + 16 <= n) { const unit = u[o + 11], d = v.getUint16(o + 12); if (d && unit) f.dpi = unit === 2 ? d * 2.54 : d; }
        else if (mk === 0xE1 && s4(o + 4) === 'Exif') { const r = tiff(o + 10); if (r.dpi) f.dpi = r.dpi; }
        else if (mk >= 0xC0 && mk <= 0xCF && mk !== 0xC4 && mk !== 0xC8 && mk !== 0xCC) { f.bits = u[o + 4]; f.ch = u[o + 9]; break; }
        if (mk === 0xDA) break; o += 2 + len; } }
    else if (u[0] === 0x89 && s4(1).slice(0, 3) === 'PNG') { f.fmt = 'PNG'; const ct = u[25];
      f.bits = ct === 3 ? 8 : u[24]; f.ch = { 0: 1, 2: 3, 3: 3, 4: 2, 6: 4 }[ct] || 3;
      for (let o = 8; o + 12 <= n;) { const len = v.getUint32(o), ty = s4(o + 4); if (ty === 'pHYs' && o + 17 <= n) { if (u[o + 16] === 1) f.dpi = v.getUint32(o + 8) * 0.0254; break; } if (ty === 'IDAT') break; o += 12 + len; } }
    else if ((u[0] === 0x49 && u[1] === 0x49 || u[0] === 0x4D && u[1] === 0x4D) && !RAW_RX.test('.' + f.ext)) { f.fmt = 'TIFF'; Object.assign(f, tiff(0)); }
    else if (s4(0) === 'RIFF' && s4(8) === 'WEBP') { f.fmt = 'WebP'; f.bits = 8; }
    else if (s4(4) === 'ftyp') f.fmt = /avi[fs]/.test(String.fromCharCode(...u.subarray(8, 40))) ? 'AVIF' : 'HEIF';
    else if (s4(0) === 'GIF8') { f.fmt = 'GIF'; f.bits = 8; f.ch = 3; }
    else if (u[0] === 0x42 && u[1] === 0x4D) f.fmt = 'BMP';
    else if (/<svg[\s>]/i.test(new TextDecoder().decode(u.subarray(0, 4096)))) { f.fmt = 'SVG (vector)'; f.bits = 8; f.ch = 4; }
  } catch (e) {}
  if (RAW_RX.test('.' + f.ext)) { f.fmt = f.ext.toUpperCase() + ' (camera RAW)'; f.bits = 0; f.ch = 0; f.dpi = 0; }
  if (!f.fmt && f.ext) f.fmt = f.ext.toUpperCase();
  if (f.dpi) f.dpi = Math.round(f.dpi * 10) / 10;
  return f;
}
// the photo's original file, without decoding it, or null (a rendered scene has none)
async function infoFile(I) {
  try {
    if (I.kind === 'sample') { const url = sampleURL(I.key), r = await fetch(url); return r.ok ? { blob: await r.blob(), name: url.startsWith('data:') ? I.key + '.jpg' : url } : null; }
    if (I.kind !== 'user' || !I.lib) return null;
    const blob = I.lib.fsrc ? await folderFile(I.lib.fsrc, true) : await dbGet('blobs', I.lib.blob);
    return blob ? { blob, name: blob.name || (I.lib.fsrc ? I.lib.fsrc.path : '') } : null;
  } catch (e) { return null; }
}
// a rough size for an export: bytes per pixel by format and quality, for a typical photo
function estExportBytes(w, h, fmt, q) {
  if (fmt === 'png') return w * h * 1.9;
  const Q = [[30, 0.07], [50, 0.1], [70, 0.15], [80, 0.2], [90, 0.32], [95, 0.5], [100, 1.1]], t = clamp(q || 90, 30, 100); let bpp = Q[Q.length - 1][1];
  for (let i = 1; i < Q.length; i++) if (t <= Q[i][0]) { const a = Q[i - 1], b = Q[i]; bpp = a[1] + (b[1] - a[1]) * (t - a[0]) / (b[0] - a[0]); break; }
  return w * h * bpp * (fmt === 'webp' ? 0.7 : 1);
}
async function openInfo() {
  const I = S.cur; if (!I) return; const file = await infoFile(I); if (S.cur !== I) return;
  const F = file ? await fileFacts(file.blob, file.name) : null; if (S.cur !== I) return;
  const b = el('div'), kv = el('div', 'kv'); b.appendChild(kv); __last.info = {};
  const row = (k, v) => { if (v == null || v === '') return; kv.append(el('span', null, k), el('b', null, String(v))); __last.info[k] = String(v); };
  const mp = (w, h) => (w * h / 1e6).toFixed(w * h < 1e5 ? 2 : w * h < 1e7 ? 1 : 0) + ' MP', x = I.exif || {};
  const W0 = I.origW || I.w, H0 = I.origH || I.h, [cw, ch] = fullOutSize(I, P);
  const raw = !!(x.raw || F && /camera RAW/.test(F.fmt)), hdr = !!(I.src && I.src.hdr);
  row('Name', I.name);
  row('Format', F && F.fmt ? F.fmt + (F.ext ? ' (.' + F.ext + ')' : ', no file extension') : I.kind === 'demo' ? 'None: a scene rendered in this page' : '');
  row('Original', W0 + ' × ' + H0 + ' px, ' + mp(W0, H0) + (F ? ', ' + fmtBytes(F.bytes) + ' on disk' : ''));
  if (I.w < W0) row('Working size', I.w + ' × ' + I.h + ' px (the smaller copy edits are previewed on; exports use the original)');
  row('Cropped', cw + ' × ' + ch + ' px, ' + mp(cw, ch));
  const eo = { fmt: EXP.fmt, size: EXP.target === 'file' ? EXP.size : { mode: 'full' }, layout: EXP.target === 'file' ? EXP.layout : 'edit', target: EXP.target === 'file' ? null : EXP.target };
  const [ew, eh] = exportOutDims(I, P, eo), cap = EXP.target === 'file' && EXP.size.mode === 'bytes' ? EXP.size.mb * 1048576 : 0, est = estExportBytes(ew, eh, EXP.fmt, EXP.q);
  row('Export size', ew + ' × ' + eh + ' px ' + (EXP.fmt === 'png' ? 'PNG' : EXP.fmt === 'webp' ? 'WebP' : 'JPEG') + ', about ' + fmtBytes(cap ? Math.min(est, cap) : est) + (cap ? ' (at most ' + EXP.size.mb + ' MB)' : '') + (EXP.target === 'post' ? ', as a post' : EXP.target === 'story' ? ', as a story' : ''));
  row('Print size', (cw / 300).toFixed(1) + ' × ' + (ch / 300).toFixed(1) + ' in (' + (cw / 300 * 2.54).toFixed(1) + ' × ' + (ch / 300 * 2.54).toFixed(1) + ' cm) at 300 dpi');
  if (F && F.dpi) row('Stored DPI', F.dpi + ' (a print label only, it changes no pixels)');
  const bits = F && F.bits ? F.bits : raw || hdr ? 16 : 8, depth = bits > 8 ? 2 : 1, chans = F && F.ch ? F.ch : 3;
  if (I.kind !== 'demo') row('Bit depth', raw ? (hdr ? 'RAW sensor data, developed to 16-bit float' : 'RAW sensor data, developed to 8-bit') : bits + '-bit' + (bits > 8 ? (hdr ? ', edited in float' : ', edited as 8-bit') : ''));
  if (I.kind !== 'demo') row('In memory', fmtBytes(W0 * H0 * chans * depth) + ' uncompressed (' + W0 + ' × ' + H0 + ' × ' + chans + ' channel' + (chans > 1 ? 's' : '') + ' × ' + depth + ' byte' + (depth > 1 ? 's' : '') + ')');
  if (I.kind === 'sample') row('Source', sampleCredit(I.key) + ', bundled with the editor');
  if (I.kind === 'demo') { row('Source', 'Procedural scene, rendered by a shader in this page'); row('Data', GL && E.float ? 'Scene-linear, half-float: highlights are kept above white' : '8-bit'); }
  else if (Object.keys(x).length) { row('Camera', [x.make, x.model].filter(Boolean).join(' ')); row('Lens', x.lens); row('Exposure', x.exposureTime ? (x.exposureTime >= 0.4 ? +x.exposureTime.toFixed(1) : '1/' + Math.round(1 / x.exposureTime)) + ' s' : ''); row('Aperture', x.fNumber ? 'f/' + +x.fNumber.toFixed(1) : ''); row('ISO', x.iso); row('Focal length', x.focalLength ? Math.round(x.focalLength) + ' mm' + (x.focal35 ? ' (' + x.focal35 + ' mm equiv.)' : '') : ''); row('Compensation', x.bias ? (x.bias > 0 ? '+' : '') + x.bias.toFixed(1) + ' EV' : ''); row('Taken', x.taken); row('Orientation tag', x.orientation ? x.orientation + (x.orientation > 1 ? ' (applied on open)' : '') : ''); row('Software', x.software); }
  else row('EXIF', 'None in this file');
  b.appendChild(el('p', 'note', I.kind === 'demo' ? '' : 'Read from the file here in the page. Exports keep the camera, lens, exposure and date when Camera details is set to Keep; your copyright is written either way.'));
  openDialog('Photo info', b);
}
// ---- picker readout: swatch, hue/saturation/lightness and a marker on the histogram -----------
function readoutExtra(r, g, b) {
  const sw = $('#scope-sw'), mk = $('#scope-mk'), hs = $('#scope-hsl');
  if (r == null) { sw.style.background = 'transparent'; mk.hidden = true; hs.textContent = ''; return; }
  sw.style.background = 'rgb(' + r + ',' + g + ',' + b + ')';
  const mx = Math.max(r, g, b) / 255, mn = Math.min(r, g, b) / 255, l = (mx + mn) / 2, d = mx - mn; let h = 0; const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  if (d) { const R = r / 255, G = g / 255, B = b / 255; h = mx === R ? ((G - B) / d) % 6 : mx === G ? (B - R) / d + 2 : (R - G) / d + 4; h = (h * 60 + 360) % 360; }
  hs.textContent = '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('') + '   H ' + Math.round(h) + '°  S ' + Math.round(s * 100) + '  L ' + Math.round(l * 100);
  const y = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 255; mk.hidden = S.scope !== 'hist'; mk.style.left = 'calc(9px + (100% - 18px) * ' + y.toFixed(3) + ')';
}
if (isPhone()) { $('#scope').classList.add('min'); $('#scope').addEventListener('click', () => $('#scope').classList.toggle('min')); }   // on a phone the histogram starts folded so it does not sit on the photo
// ---- keyboard first: command palette, copy and paste by group, the shortcuts sheet -------------------------------
const CMD_EXTRA = [];   // other modules add their own commands: functions that return a list
const MODK = /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘' : 'Ctrl';
// every action, with where it lives and its key. when() hides what does not apply right now
function commands() {
  const has = () => !!S.cur, pro = () => appEl.dataset.mode === 'pro', lib = () => libVisible(), sel = () => lib() && LV.selecting && LV.sel.size > 0;
  const T = (id, name) => ({ g: 'Tools', sub: { view: 'Edit', crop: 'Edit', wb: 'Edit', heal: 'Edit', brush: 'Mask', linear: 'Mask', radial: 'Mask', target: 'Touch', paint: 'Touch' }[id], at: '#g-tools [data-tool="' + id + '"]', ic: { view: 'hand', crop: 'crop', wb: 'drop', heal: 'heal', brush: 'brush', linear: 'linear', radial: 'radial', target: 'target', paint: 'paint' }[id], name, keys: { view: 'V', crop: 'R', wb: 'W', heal: 'Q', brush: 'K', linear: 'M', radial: 'Shift M', target: 'T', paint: 'B' }[id], when: () => has() && !lib(), run: () => { if (!pro()) setMode('pro'); setTool(id); } });
  const out = [
    { g: 'File', name: 'Open photos…', keys: '', run: () => $('#file').click() },
    { g: 'File', name: 'Library', keys: 'G', run: () => openLibrary(), when: () => !lib() },
    { g: 'File', name: 'Back to the photo', keys: 'Esc', run: () => closeLibrary(), when: lib },
    { g: 'File', name: 'Export…', keys: 'E', run: () => openExport(), when: () => has() && !lib() },
    { g: 'File', name: 'Share recipe link…', keys: '', run: () => openShare(), when: () => has() && !lib() },
    { g: 'File', name: 'Panorama carousel…', keys: '', run: () => openCarousel(), when: () => has() && !lib() },
    { g: 'Edit', name: 'Undo', keys: MODK + ' Z', run: undo, when: () => has() && !lib() },
    { g: 'Edit', name: 'Redo', keys: MODK + ' Shift Z', run: redo, when: () => has() && !lib() },
    { g: 'Edit', name: 'Auto tone', keys: 'A', run: runAuto, when: () => has() && !lib() },
    { g: 'Edit', name: 'Copy edits…', keys: MODK + ' Shift C', run: copySettings, when: () => has() && !lib() },
    { g: 'Edit', name: 'Paste edits…', keys: MODK + ' Shift V', run: pasteSettings, when: () => has() && !lib() && !!S.clipP },
    { g: 'Edit', name: 'Reset edits', keys: '', run: () => resetEdits(), when: () => has() && !lib() },
    { g: 'File', name: 'Delete photo…', keys: '', run: () => deletePhoto(), when: () => has() && !lib() && !!S.cur.dbid },
    { g: 'Edit', name: 'Reset all develop settings', keys: '', run: () => applyDevelop({}, 'Reset develop'), when: () => has() && !lib() },
    T('view', 'Move and zoom'), T('crop', 'Crop and straighten'), T('wb', 'White balance picker'), T('heal', 'Heal dust spots'), T('brush', 'Brush mask'), T('linear', 'Linear gradient'), T('radial', 'Radial gradient'), T('target', 'Touch to adjust'), T('paint', 'Paint light and shadow'),
    { g: 'View', name: 'Before / after', keys: 'Space', run: () => setBefore(!S.before), when: () => has() && !lib() },
    { g: 'View', name: 'Before / after split', keys: 'Y', run: () => setSplit(!S.splitOn), when: () => has() && !lib() },
    { g: 'View', name: 'Compare with the base photo', run: () => compareBase(), when: () => has() && !lib() && GL && !!(S.cur.lib && S.cur.lib.base) },
    { g: 'View', name: 'Clipping warnings', keys: 'J', run: () => setClip(S.clip ? 0 : 3), when: () => has() && !lib() },
    { g: 'View', name: 'Fit or 100%', keys: 'Z', run: () => S.zoom == null ? zoom100() : zoomFit(), when: () => has() && !lib() },
    { g: 'View', name: 'Histogram or waveform', keys: 'H', run: () => setScope(S.scope === 'hist' ? 'wave' : 'hist'), when: () => has() && !lib() && pro() },
    { g: 'View', name: 'Mask overlay', keys: 'O', run: () => { S.overlay = !S.overlay; syncAll(); invalidate(1); }, when: () => has() && !lib() && pro() },
    { g: 'View', name: 'Cull: one photo at a time', keys: 'C', run: () => setCull(!S.cull), when: () => has() && !lib() },
    { g: 'View', name: 'Simple mode', keys: '', run: () => setMode('simple'), when: pro },
    { g: 'View', name: 'Pro mode', keys: '', run: () => setMode('pro'), when: () => !pro() },
    { g: 'View', name: 'Light or dark theme', keys: '', run: () => setTheme(appEl.dataset.theme === 'light' ? 'dark' : 'light') },
    { g: 'Claude', name: 'Open or close Claude', keys: '/', run: () => toggleClaude(), when: () => !!S.sample && !lib() },
    { g: 'Looks', name: 'Match a vibe from a picture…', keys: '', run: () => openVibe(), when: () => has() && !lib() },
    { g: 'Library', name: 'Select all', keys: MODK + ' A', run: libSelAll, when: lib },
    { g: 'Library', name: 'Select none', keys: MODK + ' D', run: libSelNone, when: () => lib() && LV.sel.size > 0 },
    { g: 'Library', name: 'Invert selection', keys: MODK + ' I', run: libSelInvert, when: lib },
    ...LIB_SEL_BY.map(([name, fn]) => ({ g: 'Library', name: 'Select ' + name.toLowerCase(), keys: '', run: () => libSelBy(fn), when: lib })),
    { g: 'Library', name: 'Edit as a set…', keys: '', run: () => openSet([...LV.sel]), when: () => sel() && LV.sel.size >= 2 },
    { g: 'Library', name: 'Sync settings…', keys: '', run: () => libSyncDialog([...LV.sel]), when: sel },
    { g: 'Library', name: 'Match look…', keys: '', run: () => libMatchDialog([...LV.sel]), when: () => sel() && LV.sel.size >= 2 },
    { g: 'Library', name: 'Export selected…', keys: '', run: () => libExportDialog([...LV.sel]), when: sel },
    { g: 'Help', name: 'Keyboard shortcuts', keys: '?', run: openKeys },
    { g: 'Help', name: 'About ' + APP_NAME, keys: '', run: openAbout }
  ];
  // where each lives on screen (lit while it is the highlighted result) and its icon
  const WHERE = { 'Open photos…': ['#b-open', 'open'], 'Library': ['#b-lib', 'grid'], 'Export…': ['#b-export', 'export'], 'Share recipe link…': ['#b-share', 'link'], 'Undo': ['#b-undo', 'undo'], 'Redo': ['#b-redo', 'redo'], 'Auto tone': ['#b-auto', 'wand'], 'Copy edits…': ['#b-copy', 'copy'], 'Paste edits…': ['#b-paste', 'paste'], 'Reset edits': [null, 'reset'], 'Delete photo…': [null, 'trash'],
    'Before / after': ['#b-before', 'before'], 'Before / after split': ['#b-split', 'split'], 'Clipping warnings': ['#b-clip', 'clip'], 'Fit or 100%': ['#b-one', 'one'], 'Histogram or waveform': ['#scope-mode'], 'Cull: one photo at a time': ['#b-cull', 'star'], 'Simple mode': ['#mode-seg [data-m="simple"]'], 'Pro mode': ['#mode-seg [data-m="pro"]'], 'Light or dark theme': ['#b-theme', 'contrast'], 'Open or close Claude': ['#b-claude', 'sparkle'], 'Keyboard shortcuts': ['#b-keys', 'keys'], ['About ' + APP_NAME]: ['#b-about', 'info'] };
  for (const c of out) { const w = WHERE[c.name]; if (w) { if (w[0] && !c.at) c.at = w[0]; if (w[1] && !c.ic) c.ic = w[1]; } }
  // panels: the tabs of both sides, and every section in them
  const tabName = {}; for (const [id, n] of LTABS.concat(RTABS)) tabName[id] = n;
  for (const [side, tabs] of [['l', LTABS], ['r', RTABS]]) for (const [id, n] of tabs) out.push({ g: 'Panels', name: n, sub: side === 'l' ? 'Left' : 'Right', ic: 'layout', at: '#' + side + 'tabs [data-tab="' + id + '"]', keys: '', when: () => has() && !lib(), run: () => showPanel(id) });
  for (const id in SEC) { const s = SEC[id]; if (!s.home || !s.el.isConnected || (s.glOnly && !GL)) continue; const tab = s.home.split(':')[1], h = s.el.querySelector('h3 > span'), full = (h && h.textContent) || s.title; if (full === tabName[tab]) continue;
    out.push({ g: 'Panels', name: full, sub: tabName[tab], ic: 'layout', at: () => s.el.querySelector('h3'), keys: '', when: () => has() && !lib(), run: () => showPanel(tab, id) }); }
  for (const f of CMD_EXTRA) for (const c of f()) out.push(c);
  // every look, and every slider of the Develop panel by name
  for (const L of LOOKS) if (L.id !== 'none' && !L.legacy) out.push({ g: 'Looks', name: 'Look: ' + L.name, sub: L.fam, ic: 'looks', keys: '', when: () => has() && !lib(), run: () => { P.look = L.id; if (P.lookAmt < 30) P.lookAmt = LOOK_AMT0; P.lookMood = 0; syncAll(); invalidate(0); commit('Look ' + L.name); } });
  const secOf = inp => { const e = inp.closest('.sec'); for (const id in SEC) if (SEC[id].el === e) return SEC[id].title; return ''; };
  for (const k of Object.keys(NAMES)) { const inp = typeof DEF[k] === 'number' && k !== 'fxSeed' && document.getElementById('sl-' + k); if (inp) out.push({ g: 'Sliders', name: 'Adjust ' + NAMES[k], sub: secOf(inp), ic: 'set', at: () => inp.parentElement, keys: '', when: () => has() && !lib() && pro(), run: () => focusSlider(k) }); }
  return out.filter(c => !c.when || c.when());
}
// open a panel tab (and a section in it): the right tab on a desktop, the matching tab of the drawer on a phone
function showPanel(tab, secId) {
  if (appEl.dataset.mode !== 'pro') setMode('pro');
  if (isPhone()) { if (appEl.dataset.drawer === 'min') setDrawer('mid'); setMobileTab(secId && MTABS.includes(secId) ? secId : tab === 'develop' ? 'light' : tab); }
  else {
    const left = LTABS.some(t => t[0] === tab), c = appEl.classList;
    if (left && c.contains('hide-l')) setPanels(false, c.contains('hide-r')); else if (!left && c.contains('hide-r')) setPanels(c.contains('hide-l'), false);
    const b = $('#' + (left ? 'l' : 'r') + 'tabs [data-tab="' + tab + '"]'); if (b) b.click();
  }
  const s = secId && SEC[secId]; if (!s) return;
  if (s.el.classList.contains('shut')) s.el.querySelector('h3').click();
  s.el.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
}
// light up where the highlighted result lives, when it is on screen
function palLight(c) {
  for (const e of document.querySelectorAll('.pal-hl')) e.classList.remove('pal-hl');
  if (!c || !c.at) return; let e = null; try { e = typeof c.at === 'function' ? c.at() : document.querySelector(c.at); } catch (x) {}
  if (e && e.getClientRects().length && !e.closest('[hidden]')) e.classList.add('pal-hl');
}
const PAL_RECENT = 6;
function focusSlider(k) {
  const inp = document.getElementById('sl-' + k); if (!inp) return false; const tr = inp.parentElement.querySelector('.tr');
  const sec = inp.closest('.sec'); if (sec && sec.classList.contains('shut')) sec.querySelector('h3').click();
  if (appEl.dataset.mode === 'pro' && typeof setRightTab === 'function' && !inp.offsetParent) setRightTab('develop');
  tr.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' }); tr.focus({ preventScroll: true }); return true;
}
// fuzzy match: every typed letter in order; word starts and runs score higher, shorter names win ties
function fuzzy(q, s) {
  q = q.toLowerCase().trim(); if (!q) return 1; s = s.toLowerCase(); let i = 0, score = 0, run = 0, last = -2;
  for (let j = 0; j < s.length && i < q.length; j++) {
    if (q[i] === ' ') { i++; j--; continue; }
    if (s[j] === q[i]) { const start = j === 0 || /[\s:/(-]/.test(s[j - 1]); run = j === last + 1 ? run + 1 : 0; score += 1 + (start ? 6 : 0) + run * 3; last = j; i++; }
  }
  return i < q.length ? 0 : score - s.length * 0.02;
}
function openPalette() {
  if ($('#pal')) { closePalette(); return; }
  const back = el('div', 'pal-bg'), box = el('div', 'pal'), bar = el('div', 'pal-bar'), inp = el('input', 'pal-in'), list = el('div', 'pal-l');
  back.id = 'pal'; inp.type = 'text'; inp.placeholder = 'Search commands, tools and panels…'; inp.setAttribute('aria-label', 'Search commands, tools and panels'); inp.setAttribute('role', 'combobox'); inp.setAttribute('aria-controls', 'pal-l'); inp.setAttribute('aria-expanded', 'true'); inp.autocomplete = 'off'; inp.spellcheck = false;
  bar.append(icon('loupe'), inp);
  list.id = 'pal-l'; list.setAttribute('role', 'listbox'); box.append(bar, list, el('div', 'pal-f', '↑ ↓ to move  ·  Enter to run  ·  Esc to close')); back.appendChild(box); appEl.appendChild(back);
  $('#b-search').classList.add('on');
  const all = commands(); let rows = [], at = 0; const ret = document.activeElement;
  const recent = store.get('palRecent', []).map(n => all.find(c => c.name === n)).filter(Boolean);
  const draw = () => {
    const q = inp.value.trim();
    if (q) { rows = all.map(c => ({ c, s: fuzzy(q, c.name + (c.sub ? ' ' + c.sub : '')) + (fuzzy(q, c.g) > 0 && q.length > 2 ? 0.5 : 0) })).filter(r => r.s > 0); rows.sort((a, b) => b.s - a.s); }
    else rows = recent.map(c => ({ c, g: 'Recent' })).concat(all.filter(c => recent.indexOf(c) < 0).map(c => ({ c, g: c.g })));
    rows = rows.slice(0, 60); at = clamp(at, 0, Math.max(0, rows.length - 1)); list.textContent = '';
    let g = null;
    rows.forEach((r, i) => {
      if (!q && r.g !== g) { g = r.g; list.appendChild(el('div', 'pal-g', g)); }
      const it = el('div', 'pal-i' + (i === at ? ' on' : '')); it.setAttribute('role', 'option'); it.id = 'pal-o' + i; it.setAttribute('aria-selected', i === at ? 'true' : 'false');
      const ic = el('span', 'pal-ic'); if (r.c.ic) ic.appendChild(icon(r.c.ic)); it.append(ic, el('span', 'pal-n', r.c.name), el('span', 'pal-p', r.c.g + (r.c.sub ? ' › ' + r.c.sub : '')));
      if (r.c.keys) { const k = el('span', 'pal-k'); r.c.keys.split(' ').forEach(p => k.appendChild(el('kbd', null, p))); it.appendChild(k); }
      it.onpointerdown = e => { e.preventDefault(); run(i); }; it.onpointermove = () => { if (at !== i) { at = i; mark(); } }; list.appendChild(it);
    });
    if (!rows.length) list.appendChild(el('div', 'pal-e', 'Nothing matches'));
    inp.setAttribute('aria-activedescendant', rows.length ? 'pal-o' + at : ''); palLight(rows[at] && rows[at].c);
  };
  const mark = () => { list.querySelectorAll('.pal-i').forEach((e, i) => { e.classList.toggle('on', i === at); e.setAttribute('aria-selected', i === at ? 'true' : 'false'); }); const o = list.querySelector('.pal-i.on'); if (o) o.scrollIntoView({ block: 'nearest' }); inp.setAttribute('aria-activedescendant', o ? o.id : ''); palLight(rows[at] && rows[at].c); };
  const run = i => { const r = rows[i]; closePalette(true); if (!r) return; __last.palette = r.c.name; store.set('palRecent', [r.c.name].concat(store.get('palRecent', []).filter(n => n !== r.c.name)).slice(0, PAL_RECENT)); try { r.c.run(); } catch (e) { console.warn('command', e); } };
  inp.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = clamp(at + (e.key === 'ArrowDown' ? 1 : -1), 0, rows.length - 1); mark(); }
    else if (e.key === 'Enter') { e.preventDefault(); run(at); }
    else if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) { e.preventDefault(); closePalette(); }
  });
  inp.addEventListener('input', () => { at = 0; draw(); });
  back.addEventListener('pointerdown', e => { if (e.target === back) { e.preventDefault(); closePalette(); } });
  back._ret = ret; draw(); inp.focus();
}
function closePalette(running) { const p = $('#pal'); if (!p) return; p.remove(); palLight(null); const b = $('#b-search'); if (b) b.classList.remove('on'); if (!running && p._ret && p._ret.focus) p._ret.focus(); }

// ---- copy and paste settings, by group -------------------------------------------------------------------------
const CLIP_DEFAULT = ['light', 'wb', 'color', 'curve', 'grade', 'look', 'detail', 'fx'];
function groupList(on, diff, onlyIn) {
  const grid = el('div', 'lgroups');
  for (const [id, name, keys] of SYNC_GROUPS) {
    if (onlyIn && !onlyIn.includes(id)) continue;
    const lab = el('label', 'lgrp'), cb = el('input'); cb.type = 'checkbox'; cb.checked = on.has(id); cb.dataset.g = id; cb.onchange = () => { if (cb.checked) on.add(id); else on.delete(id); };
    const used = keys.some(k => k in diff); lab.append(cb, el('span', null, name), el('i', null, used ? 'set' : 'default')); lab.classList.toggle('used', used); grid.appendChild(lab);
  }
  return grid;
}
function copySettings(groups, from) {
  const img = from && from.P ? from : S.cur; if (!img) return; const src = img === S.cur ? P : img.P;
  const done = g => { S.clipP = cloneP(src); S.clipGroups = g; S.clipFrom = img.name; S.clipboard = recipeDiff(src); store.set('clipGroups', g); $('#b-paste').disabled = false; const names = SYNC_GROUPS.filter(x => g.includes(x[0])).map(x => x[1]); toast('Copied ' + (names.length > 3 ? names.length + ' groups' : names.join(', ')) + '. Open another photo and paste.', 2600); if (LV.selecting) renderLibFoot(); };
  if (Array.isArray(groups)) { done(groups); return; }
  const on = new Set(store.get('clipGroups', CLIP_DEFAULT)), b = el('div');
  b.append(el('p', 'note', 'Choose what to copy from ' + img.name + '. Groups marked “set” have been changed on it.'), groupList(on, recipeDiff(src)));
  const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Copy'); go.type = 'button'; go.id = 'copy-go'; ft.appendChild(go);
  go.onclick = () => { closeDialog(); done([...on]); };
  openDialog('Copy edits', b, ft); go.focus();
}
function pasteGroups(groups, label) {
  const sp = S.clipP; if (!sp || !S.cur) return Promise.resolve();
  cancelTweens(); const tgt = {};
  for (const g of SYNC_GROUPS) if (groups.includes(g[0])) for (const k of g[2]) {
    if (k === 'masks') { P.masks = P.masks.filter(m => m.type === 'brush' || m.type === 'sky' || m.type === 'subject').concat(cloneP(sp).masks.filter(m => m.type === 'linear' || m.type === 'radial' || m.type === 'lum' || m.type === 'color').map(m => Object.assign(m, { id: maskSeq++ }))).slice(0, MAXM); syncMasks && syncMasks(); }
    else if (typeof sp[k] === 'number') tgt[k] = sp[k]; else P[k] = JSON.parse(JSON.stringify(sp[k]));
  }
  if (groups.includes('geo')) P.geo.crop = fitCrop(S.cur, P.geo, P.geo.crop);
  return tweenTo(tgt, 380).then(() => { syncAll(); invalidate(0); commit(label || 'Paste settings'); });
}
function pasteSettings(groups) {
  if (!S.clipP) { toast('Nothing copied yet'); return; }
  if (Array.isArray(groups)) return pasteGroups(groups);
  const on = new Set(S.clipGroups || CLIP_DEFAULT), b = el('div');
  b.append(el('p', 'note', 'Paste these groups' + (S.clipFrom ? ' from ' + S.clipFrom : '') + ' onto ' + (S.cur ? S.cur.name : 'this photo') + '. One undo step.'), groupList(on, recipeDiff(S.clipP), S.clipGroups));
  const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Paste'); go.type = 'button'; go.id = 'paste-go'; ft.appendChild(go);
  go.onclick = () => { const g = [...on]; S.clipGroups = g; closeDialog(); pasteGroups(g, 'Paste edits'); };
  openDialog('Paste edits', b, ft); go.focus();
}

// ---- reset, delete, and the same on many photos from the library ------------------------------------------------
// has this photo been touched at all? (develop, crop, masks, heal spots, frame, text)
function edited(img) { const p = img === S.cur ? P : img.P; return !!p && (Object.keys(recipeDiff(p)).length > 0 || p.masks.length > 0 || (p.spots || []).length > 0); }
// back to the photo as it came in: one undo step, so Undo brings everything back
function resetEdits() {
  if (!S.cur) return; if (!edited(S.cur)) { toast('No edits on this photo yet'); return; }
  cancelTweens(); setP(newP()); S.cropManual = false; S.textSel = -1; commit('Reset edits'); toast('Edits reset. Undo brings them back.', 2600);
}
// a library photo is deleted from this device after a confirmation; a sample is just taken out of the strip
function deletePhoto(img) {
  img = img || S.cur; if (!img) return;
  if (img.dbid && S.lib.indexOf(img) >= 0) { libDeleteDialog([img]); return; }
  if (S.imgs.length < 2) { toast('This is the only photo open'); return; }
  closeImage(img); toast('Removed ' + img.name + ' from this session');
}
function pasteMany(list) {
  if (!S.clipP) { toast('Nothing copied yet'); return; } if (!list.length) return;
  const on = new Set(S.clipGroups || CLIP_DEFAULT), b = el('div');
  b.append(el('p', 'note', 'Paste these groups' + (S.clipFrom ? ' from ' + S.clipFrom : '') + ' onto ' + (list.length === 1 ? list[0].name : list.length + ' photos') + '. Each photo keeps its own history, so Undo on a photo takes its paste back.'), groupList(on, recipeDiff(S.clipP), S.clipGroups));
  const ft = el('div', 'ft'), go = el('button', 'btn pri', list.length === 1 ? 'Paste' : 'Paste onto ' + list.length); go.type = 'button'; go.id = 'lib-paste-go'; ft.appendChild(go);
  go.onclick = () => { const g = [...on]; S.clipGroups = g; const n = applySync({ P: S.clipP, name: S.clipFrom || 'copied edits' }, list, g, 'Paste edits'); closeDialog(); renderLibrary(); toast('Pasted onto ' + n + (n === 1 ? ' photo' : ' photos')); };
  openDialog('Paste edits', b, ft); go.focus();
}
function resetMany(list) {
  const todo = list.filter(edited); if (!todo.length) { toast(list.length === 1 ? 'No edits on this photo yet' : 'No edits on these photos yet'); return; }
  const b = el('div'); b.appendChild(el('p', 'note', 'Put ' + (todo.length === 1 ? todo[0].name : todo.length + ' photos') + ' back the way ' + (todo.length === 1 ? 'it' : 'they') + ' came in: develop, crop, masks, heal spots, frame and text. Each photo keeps its history, so Undo on a photo brings its edits back.'));
  const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Reset ' + (todo.length === 1 ? 'edits' : todo.length + ' photos')); go.type = 'button'; go.id = 'lib-reset-go'; ft.appendChild(go);
  go.onclick = () => { for (const img of todo) { if (img === S.cur) { cancelTweens(); setP(newP()); S.cropManual = false; commit('Reset edits'); } else { img.P = newP(); img.hist.push({ label: 'Reset edits', P: cloneP(img.P), t: Date.now() }); img.hi = img.hist.length - 1; } libSave(img); libDirty(img); } closeDialog(); renderLibrary(); toast('Reset ' + todo.length + (todo.length === 1 ? ' photo' : ' photos')); };
  openDialog('Reset edits?', b, ft); go.focus();
}

// ---- the ⋯ on a filmstrip thumbnail or a library tile: the same edit actions for that one photo ----------------
function photoMenu(img, anchor) {
  const old = $('#menu'); const again = old && old._img === img; if (old) old.remove(); if (again || !img) return;
  const m = el('div'); m.id = 'menu'; m.classList.add('pmenu'); m._img = img; m.setAttribute('role', 'menu'); m.setAttribute('aria-label', img.name);
  const it = (ic, label, fn, id, off) => { const b = el('button'); b.type = 'button'; b.id = id; b.setAttribute('role', 'menuitem'); b.append(icon(ic), el('span', null, label)); if (off) b.disabled = true; b.onclick = e => { e.stopPropagation(); m.remove(); fn(); }; m.appendChild(b); return b; };
  m.appendChild(el('div', 'mhead', img.name));
  const isCur = img === S.cur, inLib = !!img.dbid && S.lib.indexOf(img) >= 0;
  if (!isCur) it('open', 'Open', () => inLib ? libOpen(img) : openImg(img), 'pm-open');
  it('copy', 'Copy edits', () => copySettings(null, img), 'pm-copy');
  it('paste', 'Paste edits', () => isCur ? pasteSettings() : pasteMany([img]), 'pm-paste', !S.clipP);
  it('reset', 'Reset edits', () => isCur ? resetEdits() : resetMany([img]), 'pm-reset', !edited(img));
  m.appendChild(el('div', 'msep'));
  it('trash', inLib ? 'Delete photo' : 'Remove photo', () => deletePhoto(img), 'pm-del', !inLib && S.imgs.length < 2).classList.add('danger');
  m.style.position = 'fixed'; m.style.visibility = 'hidden'; appEl.appendChild(m);
  const a = anchor.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight, W = innerWidth, H = innerHeight;
  let x = Math.min(Math.max(8, a.right - w), W - w - 8), y = a.bottom + 6; if (y + h > H - 8) y = Math.max(8, a.top - h - 6);
  m.style.left = x + 'px'; m.style.top = y + 'px'; m.style.right = 'auto'; m.style.visibility = '';
  m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); m.remove(); anchor.focus(); } });
  const f = m.querySelector('button:not(:disabled)'); if (f) f.focus({ preventScroll: true });
}
// the ⋯ button itself; pointer events stop here so a long press or a tile tap underneath does not fire
function moreBtn(img, cls) {
  const b = el('button', cls); b.type = 'button'; b.appendChild(icon('more')); b.setAttribute('aria-label', 'More for ' + img.name); b.setAttribute('aria-haspopup', 'menu');
  b.addEventListener('pointerdown', e => e.stopPropagation()); b.addEventListener('pointerup', e => e.stopPropagation());
  b.onclick = e => { e.stopPropagation(); e.preventDefault(); photoMenu(img, b); }; b.onkeydown = e => e.stopPropagation();
  return b;
}

// ---- the shortcuts sheet, grouped ------------------------------------------------------------------------------
function openKeys() {
  const b = el('div', 'keysheet');
  const G = [
    ['Anywhere', [[MODK + ' K', 'Command palette: every action'], ['?', 'This sheet'], ['/', 'Open or close Claude'], ['G', 'Library'], ['Esc', 'Close, cancel, back']]],
    ['Compare', [['Space', 'Before / after (tap toggles, hold peeks)'], ['\\', 'Hold to peek at the original'], ['Y', 'Before / after split'], ['J', 'Clipping warnings'], ['Z', 'Fit or 100%'], [MODK + ' 0  ' + MODK + ' 1', 'Fit, 100%'], ['H', 'Hold and drag to pan; tap: histogram or waveform']]],
    ['Tools (Pro)', [['V', 'Move and zoom'], ['R', 'Crop and straighten'], ['W', 'White balance picker'], ['K', 'Brush mask (K is Claude in Simple)'], ['M  Shift M', 'Linear, radial gradient'], ['T', 'Touch to adjust'], ['B', 'Paint light and shadow'], ['[  ]', 'Brush size'], ['X', 'Brush erase'], ['O', 'Mask overlay']]],
    ['Edit', [['A', 'Auto tone'], [MODK + ' Z', 'Undo'], [MODK + ' Shift Z', 'Redo'], [MODK + ' Shift C', 'Copy edits, by group'], [MODK + ' Shift V', 'Paste edits, by group'], ['E', 'Export']]],
    ['Sliders', [['Tab', 'Move between sliders'], ['← →', 'Step'], ['Shift ← →', 'Five steps'], ['Alt ← →', 'Finest step'], ['Page Up  Page Down', 'Ten steps'], ['Home', 'Back to the default'], ['Enter or a digit', 'Type a value'], ['Double-click', 'Reset']]],
    ['Rate and cull', [['C', 'Cull: one photo at a time'], ['0 – 5', 'Stars'], ['P  X  U', 'Pick, reject, clear'], ['6 – 9', 'Colour label'], ['N', 'Auto-advance'], ['← →', 'Previous, next photo']]],
    ['Library selection', [[MODK + ' A', 'Select all'], [MODK + ' D', 'Select none'], [MODK + ' I', 'Invert selection'], [MODK + ' click  Shift click', 'Add one, add a range'], ['Drag', 'Select with a box'], [MODK + ' drag  Shift drag', 'Add with a box'], ['Alt drag', 'Take away with a box']]]
  ];
  for (const [title, rows] of G) {
    const sec = el('section', 'ks'); sec.appendChild(el('h3', null, title)); const g = el('div', 'keys');
    for (const [k, t] of rows) { const kc = el('span'); k.split('  ').forEach((s, i) => { if (i) kc.appendChild(document.createTextNode(' ')); s.split(' ').forEach((p, j) => { if (j) kc.appendChild(document.createTextNode(' ')); kc.appendChild(el('kbd', null, p)); }); }); g.append(kc, el('span', null, t)); }
    sec.appendChild(g); b.appendChild(sec);
  }
  openDialog('Keyboard shortcuts', b); dlgEl.querySelector('.box').classList.add('wide2');
}
window.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopImmediatePropagation(); if (document.querySelector('.dlg')) closeDialog(); openPalette(); }
}, true);
// ---- compare and survey, for culling ----------------------------------------------------------------------------
// Compare: the select on the left, a candidate on the right, zoom and pan locked together. Survey: up to twelve tiled,
// drop the ones that lose. Both show a measured sharpness badge; Claude's view of eyes and picks is shown as its opinion.
// focus sharpness: the original decoded at 1200 px, Laplacian variance per block; the focus region is the sharpest
// eighth of the frame, so a soft background behind a sharp subject does not count against it
async function focusSharp(img) {
  if (img._sharp) return img._sharp;
  let src = null;
  try {
    const blob = img.lib ? await libOriginal(img) : null;
    if (blob && (await isSvgFile(blob) || await isRawFile(blob) || await isTiffFile(blob) || await isHeifFile(blob))) { const b = (await decodeOriginal(blob, 1200, { thumb: true })).bmp; src = smallCanvas(b, b.width, b.height, Math.min(1200, Math.max(b.width, b.height))); if (b.close) b.close(); }
    else if (blob) { const W = img.origW || img.w, H = img.origH || img.h, s = Math.min(1, 1200 / Math.max(W, H)); try { src = await createImageBitmap(blob, { resizeWidth: Math.max(16, Math.round(W * s)), resizeHeight: Math.max(16, Math.round(H * s)), resizeQuality: 'high', imageOrientation: 'from-image' }); } catch (e) { src = await createImageBitmap(blob); } }
    else if (img.bitmap) src = img.bitmap;
  } catch (e) { src = null; }
  if (!src) return { score: 0, box: null };
  const c = smallCanvas(src, src.width, src.height, 1200), x = c.getContext('2d', { willReadFrequently: true }), w = c.width, h = c.height, d = x.getImageData(0, 0, w, h).data;
  if (src !== img.bitmap && src.close) src.close();
  const Y = new Float32Array(w * h); for (let i = 0; i < w * h; i++) Y[i] = (d[i * 4] * 0.2126 + d[i * 4 + 1] * 0.7152 + d[i * 4 + 2] * 0.0722) / 255;
  const B = 8, bw = Math.floor(w / B), bh = Math.floor(h / B), blocks = [];
  for (let by = 0; by < B; by++) for (let bx = 0; bx < B; bx++) {
    let s = 0, s2 = 0, n = 0;
    for (let y = Math.max(1, by * bh); y < Math.min(h - 1, (by + 1) * bh); y++) for (let xx = Math.max(1, bx * bw); xx < Math.min(w - 1, (bx + 1) * bw); xx++) { const i = y * w + xx, l = 4 * Y[i] - Y[i - 1] - Y[i + 1] - Y[i - w] - Y[i + w]; s += l; s2 += l * l; n++; }
    blocks.push({ v: n ? s2 / n - (s / n) * (s / n) : 0, bx, by });
  }
  blocks.sort((a, b) => b.v - a.v); const top = blocks.slice(0, B * B / 8), score = top.reduce((a, b) => a + b.v, 0) / top.length * 1e4;
  const bx = top.reduce((a, b) => a + b.bx, 0) / top.length, by = top.reduce((a, b) => a + b.by, 0) / top.length;
  img._sharp = { score, box: [(bx + 0.5) / B, (by + 0.5) / B] }; return img._sharp;
}
// a burst: the photos shown together. Badges are relative to the sharpest of them
async function sharpBadges(list) {
  const m = []; for (const img of list) m.push((await focusSharp(img)).score);
  const mx = Math.max(1e-6, ...m), best = m.indexOf(mx);
  const out = new Map(); list.forEach((img, i) => out.set(img, { rel: Math.round(Math.sqrt(m[i] / mx) * 100), raw: m[i], best: i === best && list.length > 1 }));
  __last.sharp = list.map(img => ({ name: img.name, rel: out.get(img).rel, best: out.get(img).best })); return out;
}
function sharpBadge(b) { const e = el('span', 'cbadge' + (b.best ? ' best' : b.rel < 70 ? ' soft' : ''), b.best ? 'Sharpest' : 'Sharp ' + b.rel); e.title = 'Measured focus sharpness, relative to the sharpest photo here'; return e; }
// rendered preview of a library photo through its own recipe
async function cmpRender(img, long) {
  const key = long + ':' + JSON.stringify(recipeDiff(curP(img))).length + ':' + (img.hi || 0);
  if (img._cmp && img._cmp.key === key) return img._cmp.cv;
  const cv = img === S.cur ? await libCanvas(img, P, long) : await withPhoto(img, () => libCanvas(img, img.P, long));
  if (cv) img._cmp = { key, cv }; return cv;
}
// Claude: closed eyes and picks, from one contact sheet
async function claudeCull(list) {
  const items = []; for (const img of list) items.push({ img, after: await cmpRender(img, 300) });
  const sheet = await setSheet(items);
  const r = await claudeJSON('The contact sheet shows ' + list.length + ' photos from one shoot, numbered 1 to ' + list.length + '. For each: are the eyes of the main person closed or half closed (mid-blink)? And which are the keepers a photo editor would pick? '
    + 'Reply with only JSON: [{"n": 1, "eyes": "open" | "closed" | "none", "pick": true | false, "note": "at most 8 words"}], one entry per photo. Use "none" when no face is visible.', { images: [sheet] });
  const out = new Map(); if (!Array.isArray(r)) throw { code: 'invalid_json' };
  for (const e of r) { const k = Math.round(Number(e && e.n)); if (!(k >= 1 && k <= list.length)) continue; out.set(list[k - 1], { eyes: ['open', 'closed', 'none'].includes(e.eyes) ? e.eyes : 'none', pick: e.pick === true, note: typeof e.note === 'string' ? e.note.replace(/\s+/g, ' ').trim().slice(0, 60) : '' }); }
  __last.claudeCull = list.map(img => Object.assign({ name: img.name }, out.get(img) || {})); return out;
}
function claudeBadges(host, o) {
  if (!o) return;
  if (o.eyes === 'closed') host.appendChild(Object.assign(el('span', 'cbadge cl warn', 'Eyes closed?'), { title: 'Claude’s opinion' }));
  if (o.pick) host.appendChild(Object.assign(el('span', 'cbadge cl pick', 'Claude’s pick'), { title: 'Claude’s opinion' }));
}
// ---- the overlay shared by both views ------------------------------------------------------------------------------
let CV = null;
function cmpShell(title) {
  closeCmp(); const v = el('div', 'cmpv'), bar = el('div', 'cmp-bar'), body = el('div', 'cmp-body'), foot = el('div', 'cmp-foot');
  v.id = 'cmpv'; v.setAttribute('role', 'dialog'); v.setAttribute('aria-label', title);
  bar.append(el('b', null, title), el('span', 'cmp-hint')); const x = ibtn('x', 'Close  Esc', closeCmp); x.classList.add('cmp-x'); bar.appendChild(x);
  v.append(bar, body, foot); appEl.appendChild(v); return { v, bar, body, foot, hint: bar.querySelector('.cmp-hint') };
}
function closeCmp() { if (!CV) { const o = $('#cmpv'); if (o) o.remove(); return; } CV.v.remove(); window.removeEventListener('keydown', CV.key, true); const back = CV.back; CV = null; if (libVisible()) renderLibrary(); if (back && back.focus) back.focus(); }
function flagOf(img, f) { img.lib.flag = img.lib.flag === f ? 0 : f; libSave(img); libTile(img); toast(img.name + ': ' + (img.lib.flag === 1 ? 'picked' : img.lib.flag === -1 ? 'rejected' : 'flag cleared')); }
// ---- compare -------------------------------------------------------------------------------------------------------
async function openCompare(list) {
  list = list.filter(i => i.lib); if (list.length < 2) { toast('Select two or more photos to compare'); return; }
  const sh = cmpShell('Compare'), st = { list, sel: list[0], cand: list[1], z: 1, c: [0.5, 0.5], badges: null, claude: null };
  CV = Object.assign(sh, { kind: 'compare', st, back: document.activeElement });
  sh.v.classList.add('compare'); sh.hint.textContent = '← →  next candidate  ·  ↑  make it the select  ·  P / X  pick or reject the select  ·  Z  zoom';
  const pane = role => { const p = el('div', 'cmp-pane ' + role), cv = el('canvas'), lab = el('div', 'cmp-lab'), bad = el('div', 'cmp-badges'); p.append(cv, lab, bad); sh.body.appendChild(p); return { p, cv, lab, bad }; };
  const A = pane('sel'), B = pane('cand');
  const swap = el('button', 'btn', 'Swap'), next = el('button', 'btn', 'Next candidate'), pick = el('button', 'btn pri', 'Pick the select'), ask = el('button', 'btn', 'Ask Claude: eyes and picks'), zb = el('button', 'btn', 'Zoom');
  [swap, next, pick, ask, zb].forEach(b => { b.type = 'button'; }); swap.id = 'cmp-swap'; next.id = 'cmp-next'; pick.id = 'cmp-pick'; ask.id = 'cmp-claude'; zb.id = 'cmp-zoom'; ask.hidden = !S.sample;
  const say = el('span', 'msg'); sh.foot.append(say, zb, ask, swap, next, pick);
  const srcs = new Map();
  const draw = () => {
    for (const [P_, img] of [[A, st.sel], [B, st.cand]]) {
      const cv = P_.cv, r = P_.p.getBoundingClientRect(), dpr = DPR(), W = Math.max(8, Math.round(r.width * dpr)), H = Math.max(8, Math.round(r.height * dpr)); if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
      const x = cv.getContext('2d'); x.fillStyle = '#0b0b0b'; x.fillRect(0, 0, W, H); const s = srcs.get(img); if (!s) continue;
      const fit = Math.min(W / s.width, H / s.height) * 0.96, k = fit * st.z, dw = s.width * k, dh = s.height * k;
      const ox = st.z === 1 ? (W - dw) / 2 : W / 2 - st.c[0] * dw, oy = st.z === 1 ? (H - dh) / 2 : H / 2 - st.c[1] * dh;
      x.imageSmoothingQuality = 'high'; x.drawImage(s, ox, oy, dw, dh);
    }
  };
  const labels = () => {
    for (const [P_, img, role] of [[A, st.sel, 'Select'], [B, st.cand, 'Candidate']]) {
      P_.lab.textContent = ''; P_.lab.append(el('b', null, role), el('span', null, img.name + (img.lib.flag === 1 ? '  ·  picked' : img.lib.flag === -1 ? '  ·  rejected' : '')));
      P_.bad.textContent = ''; if (st.badges && st.badges.get(img)) P_.bad.appendChild(sharpBadge(st.badges.get(img))); claudeBadges(P_.bad, st.claude && st.claude.get(img));
    }
    __last.compare = { sel: st.sel.name, cand: st.cand.name, z: st.z, c: st.c.slice() };
  };
  const load = async () => { labels(); draw(); for (const img of [st.sel, st.cand]) if (!srcs.has(img)) { const cv = await cmpRender(img, 1600); if (cv) srcs.set(img, cv); if (!CV) return; draw(); } };
  const others = () => st.list.filter(i => i !== st.sel);
  const step = d => { const o = others(), i = o.indexOf(st.cand); st.cand = o[(i + d + o.length) % o.length]; load(); };
  const doSwap = () => { const t = st.sel; st.sel = st.cand; st.cand = t; load(); };
  const zoomTo = (z, at) => { if (at) st.c = at; st.z = z; zb.textContent = z === 1 ? 'Zoom' : 'Fit'; draw(); labels(); };
  swap.onclick = doSwap; next.onclick = () => step(1); pick.onclick = () => { flagOf(st.sel, 1); labels(); }; zb.onclick = () => zoomTo(st.z === 1 ? 3 : 1, st.z === 1 ? (st.badges && st.badges.get(st.sel) && st.sel._sharp.box) || [0.5, 0.5] : null);
  // drag in either pane pans both; the wheel zooms both about the pointer
  for (const P_ of [A, B]) {
    let dr = null;
    P_.p.addEventListener('pointerdown', e => { if (st.z === 1) return; dr = { x: e.clientX, y: e.clientY, c: st.c.slice() }; P_.p.setPointerCapture(e.pointerId); });
    P_.p.addEventListener('pointermove', e => { if (!dr) return; const s = srcs.get(P_ === A ? st.sel : st.cand); if (!s) return; const r = P_.p.getBoundingClientRect(), k = Math.min(r.width / s.width, r.height / s.height) * 0.96 * st.z;
      st.c = [clamp(dr.c[0] - (e.clientX - dr.x) / (s.width * k), 0, 1), clamp(dr.c[1] - (e.clientY - dr.y) / (s.height * k), 0, 1)]; draw(); });
    P_.p.addEventListener('pointerup', () => { if (dr) labels(); dr = null; });
    P_.p.addEventListener('dblclick', e => { const s = srcs.get(P_ === A ? st.sel : st.cand); if (!s) return; const r = P_.p.getBoundingClientRect(), k = Math.min(r.width / s.width, r.height / s.height) * 0.96, dw = s.width * k, dh = s.height * k;
      zoomTo(st.z === 1 ? 3 : 1, [clamp((e.clientX - r.left - (r.width - dw) / 2) / dw, 0, 1), clamp((e.clientY - r.top - (r.height - dh) / 2) / dh, 0, 1)]); });
    P_.p.addEventListener('wheel', e => { e.preventDefault(); zoomTo(clamp(Math.round(st.z * (e.deltaY < 0 ? 1.25 : 0.8) * 100) / 100, 1, 8)); }, { passive: false });
  }
  ask.onclick = async () => { ask.disabled = true; say.textContent = 'Sending one small contact sheet to Claude…'; try { st.claude = await claudeCull(st.list); say.textContent = 'Badges marked Claude are Claude’s opinion, not a measurement.'; labels(); } catch (e) { say.textContent = clMsg(e); } ask.disabled = false; };
  CV.key = e => {
    if (!CV || CV.kind !== 'compare' || document.querySelector('.dlg,#pal')) return; const k = e.key;
    const map = { ArrowRight: () => step(1), ArrowLeft: () => step(-1), ArrowUp: doSwap, ArrowDown: doSwap, p: () => { flagOf(st.sel, 1); labels(); }, x: () => { flagOf(st.sel, -1); labels(); }, z: () => zb.onclick(), Escape: closeCmp };
    const f = map[k.length === 1 ? k.toLowerCase() : k]; if (f) { e.preventDefault(); e.stopImmediatePropagation(); f(); }
  };
  window.addEventListener('keydown', CV.key, true); CV.draw = draw; CV.st = st; CV.zoomTo = zoomTo; CV.swap = doSwap; CV.step = step;
  new ResizeObserver(() => CV && draw()).observe(sh.body);
  await load(); st.badges = await sharpBadges(st.list); if (CV) labels();
}
// ---- survey ---------------------------------------------------------------------------------------------------------
async function openSurvey(list) {
  list = list.filter(i => i.lib).slice(0, 12); if (list.length < 2) { toast('Select two or more photos to survey'); return; }
  const sh = cmpShell('Survey'), st = { list: list.slice(), badges: null, claude: null };
  CV = Object.assign(sh, { kind: 'survey', st, back: document.activeElement }); sh.v.classList.add('survey');
  sh.hint.textContent = 'Drop the ones that lose: × or Delete on a focused photo  ·  P pick  ·  Enter compare the last two';
  const say = el('span', 'msg'), ask = el('button', 'btn', 'Ask Claude: eyes and picks'), pickAll = el('button', 'btn pri', 'Pick the remaining'); ask.type = pickAll.type = 'button'; ask.id = 'srv-claude'; pickAll.id = 'srv-pick'; ask.hidden = !S.sample;
  sh.foot.append(say, ask, pickAll);
  const tiles = new Map();
  const grid = () => { // the column count that makes the tiles largest
    const r = sh.body.getBoundingClientRect(), n = st.list.length, ar = st.list.reduce((a, i) => a + (i.origW || i.w) / (i.origH || i.h), 0) / n; let best = 1, bs = 0;
    for (let c = 1; c <= n; c++) { const rows = Math.ceil(n / c), w = r.width / c, h = r.height / rows - 30, s = Math.min(w, h * ar); if (s > bs) { bs = s; best = c; } }
    sh.body.style.gridTemplateColumns = 'repeat(' + best + ', minmax(0, 1fr))'; sh.body.style.gridTemplateRows = 'repeat(' + Math.ceil(n / best) + ', minmax(0, 1fr))';
  };
  const drop = img => { const i = st.list.indexOf(img); if (i < 0 || st.list.length <= 1) return; st.list.splice(i, 1); const t = tiles.get(img); tiles.delete(img); t.classList.add('gone'); setTimeout(() => { t.remove(); grid(); }, reduceMotion ? 0 : 180); __last.survey = st.list.map(i => i.name); say.textContent = st.list.length + ' left'; if (st.list.length >= 2) refreshBadges(); };
  const badgeOf = img => { const t = tiles.get(img); if (!t) return; const b = t.querySelector('.cmp-badges'); b.textContent = ''; if (st.badges && st.badges.get(img)) b.appendChild(sharpBadge(st.badges.get(img))); claudeBadges(b, st.claude && st.claude.get(img)); };
  const refreshBadges = async () => { st.badges = await sharpBadges(st.list); st.list.forEach(badgeOf); };
  for (const img of st.list) {
    const t = el('div', 'srv-t'), fr = el('div', 'srv-fr'), im = el('img'), bad = el('div', 'cmp-badges'), x = ibtn('x', 'Drop ' + img.name, () => drop(img));
    t.tabIndex = 0; t.setAttribute('aria-label', img.name); im.alt = img.name; im.src = img.lib.url || (img.lib.url = URL.createObjectURL(img.lib.thumb || img.lib.thumb0)); x.classList.add('srv-x');
    const cap = el('div', 'srv-cap'); cap.append(el('span', 'srv-nm', img.name), bad); fr.append(im); t.append(fr, cap, x); sh.body.appendChild(t); tiles.set(img, t);
    t.onkeydown = e => { if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); const i = st.list.indexOf(img); drop(img); const n = st.list[Math.min(i, st.list.length - 1)]; n && tiles.get(n) && tiles.get(n).focus(); } else if (e.key === 'p' || e.key === 'P') { e.stopPropagation(); flagOf(img, 1); } };
  }
  grid(); new ResizeObserver(() => CV && grid()).observe(sh.body);
  // sharper previews replace the thumbnails as they render
  (async () => { for (const img of st.list.slice()) { const cv = await cmpRender(img, 900); if (!CV || !tiles.get(img) || !cv) continue; const im = tiles.get(img).querySelector('img'); im.src = cv.toDataURL('image/jpeg', 0.88); } })();
  ask.onclick = async () => { ask.disabled = true; say.textContent = 'Sending one small contact sheet to Claude…'; try { st.claude = await claudeCull(st.list); say.textContent = 'Badges marked Claude are Claude’s opinion, not a measurement.'; st.list.forEach(badgeOf); } catch (e) { say.textContent = clMsg(e); } ask.disabled = false; };
  pickAll.onclick = () => { for (const img of st.list) { img.lib.flag = 1; libSave(img); libTile(img); } toast('Picked ' + st.list.length); closeCmp(); };
  CV.key = e => { if (!CV || CV.kind !== 'survey' || document.querySelector('.dlg,#pal')) return; if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeCmp(); } else if (e.key === 'Enter' && st.list.length >= 2) { e.preventDefault(); e.stopImmediatePropagation(); const l = st.list.slice(-2); openCompare(l); } };
  window.addEventListener('keydown', CV.key, true); CV.drop = drop;
  __last.survey = st.list.map(i => i.name); await refreshBadges();
}
CMD_EXTRA.push(() => {
  const sel = libVisible() && LV.selecting && LV.sel.size >= 2;
  return sel ? [{ g: 'Library', name: 'Compare selected', keys: '', run: () => openCompare([...LV.sel]) }, { g: 'Library', name: 'Survey selected', keys: '', run: () => openSurvey([...LV.sel]) }] : [];
});
// ---- conversational batch editing in the library -------------------------------------------------------------------
// "warm up everything from the beach by a touch", "make the indoor ones match the third", "export the 4-star ones at
// 2048". Claude sees a numbered contact sheet and the metadata and answers with a plan of operations over the photo
// numbers; without Claude a small phrase reader handles the simple cases. The plan is shown, per photo, before and
// after; nothing changes until Apply, and the whole batch is one undo.
const BATCH_MAX = 40, BATCH_OPS = ['adjust', 'set', 'look', 'match', 'auto', 'rate', 'flag', 'album', 'export'];
const BATCH_KEYS = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'temp', 'tint', 'vibrance', 'saturation', 'texture', 'clarity', 'dehaze', 'vignette', 'grain', 'lookAmt', 'lookMood', 'sharpen', 'nr'];
const LIBU = [];   // the library's own undo: one entry per applied batch
function batchScope() { const a = LV.selecting && LV.sel.size ? libFiltered().filter(i => LV.sel.has(i)) : libFiltered(); return a.slice(0, BATCH_MAX); }
async function batchMeta(list) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const img = list[i], m = img.lib, st = await libStats(img), x = img.exif || {};
    out.push({ n: i + 1, name: img.name, rating: m.rating, flag: m.flag === 1 ? 'pick' : m.flag === -1 ? 'reject' : '', label: m.label || '', albums: m.albums, taken: x.taken || '', camera: [x.make, x.model].filter(Boolean).join(' '),
      size: [img.origW || img.w, img.origH || img.h], look: curP(img).look === 'none' ? '' : lookById(curP(img).look).name, edited: Object.keys(recipeDiff(curP(img))).length > 0,
      brightness: st ? +st.p50.toFixed(2) : null, warmth: st ? +(-warmOf(st)).toFixed(2) : null });
  }
  return out;
}
async function batchSheet(list) {
  const n = list.length, cols = Math.ceil(Math.sqrt(n * 1.4)), rows = Math.ceil(n / cols), cw = Math.min(220, Math.floor(1100 / cols)), ch = Math.round(cw * 0.75);
  const c = document.createElement('canvas'); c.width = cols * cw; c.height = rows * ch; const x = c.getContext('2d'); x.fillStyle = '#111'; x.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < n; i++) {
    const blob = list[i].lib.thumb || list[i].lib.thumb0; if (!blob) continue; const b = await createImageBitmap(blob);
    const s = Math.min((cw - 8) / b.width, (ch - 8) / b.height), w = b.width * s, h = b.height * s, X = (i % cols) * cw + (cw - w) / 2, Y = Math.floor(i / cols) * ch + (ch - h) / 2;
    x.drawImage(b, X, Y, w, h); if (b.close) b.close(); x.fillStyle = 'rgba(0,0,0,.72)'; x.fillRect(X, Y, 30, 24); x.fillStyle = '#fff'; x.font = 'bold 16px sans-serif'; x.fillText(String(i + 1), X + 6, Y + 18);
  }
  return blobOf(c, 0.85);
}
// validate whatever came back into a plan the page understands
function batchValidate(r, n) {
  const ids = a => Array.isArray(a) ? [...new Set(a.map(v => Math.round(Number(v))).filter(k => k >= 1 && k <= n))] : [];
  const vals = (v, rel) => { const o = {}; if (!v || typeof v !== 'object') return o; for (const k of BATCH_KEYS) { if (!(k in v)) continue; const x = Number(v[k]); if (!Number.isFinite(x)) continue; const rg = rangeOf(k); o[k] = rel ? clamp(x, k === 'exposure' ? -2 : -(rg[1] - rg[0]) / 4, k === 'exposure' ? 2 : (rg[1] - rg[0]) / 4) : clamp(x, rg[0], rg[1]); } return o; };
  const ops = [];
  for (const o of (r && Array.isArray(r.ops) ? r.ops : []).slice(0, 20)) {
    if (!o || !BATCH_OPS.includes(o.op)) continue; const ph = ids(o.photos); if (!ph.length) continue; const e = { op: o.op, photos: ph };
    if (o.op === 'adjust' || o.op === 'set') { e.values = vals(o.values, o.op === 'adjust'); if (!Object.keys(e.values).length) continue; }
    else if (o.op === 'look') { const L = LOOKS.find(l => l.id === o.look) || LOOKS.find(l => l.name.toLowerCase() === String(o.look || '').toLowerCase()); if (!L) continue; e.look = L.id; e.amount = clamp(Math.round(Number(o.amount) || LOOK_AMT0), 0, 100); }
    else if (o.op === 'match') { const t = Math.round(Number(o.to)); if (!(t >= 1 && t <= n)) continue; e.to = t; e.photos = ph.filter(k => k !== t); if (!e.photos.length) continue; }
    else if (o.op === 'rate') { e.rating = clamp(Math.round(Number(o.rating)), 0, 5); if (!Number.isFinite(e.rating)) continue; }
    else if (o.op === 'flag') { e.flag = o.flag === 'pick' ? 1 : o.flag === 'reject' ? -1 : 0; }
    else if (o.op === 'album') { e.album = String(o.album || '').replace(/\s+/g, ' ').trim().slice(0, 40); if (!e.album) continue; }
    else if (o.op === 'export') { const L = Math.round(Number(o.long)); e.long = Number.isFinite(L) && L > 0 ? clamp(L, 256, 8000) : 0; e.fmt = ['jpg', 'png', 'webp'].includes(o.fmt) ? o.fmt : 'jpg'; }
    ops.push(e);
  }
  return { summary: typeof (r && r.summary) === 'string' ? r.summary.replace(/\s+/g, ' ').trim().slice(0, 200) : '', ops };
}
// without Claude: a few plain phrases
const ORD = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, last: -1 };
function batchRules(text, list) {
  const t = ' ' + String(text).toLowerCase().replace(/[’']/g, '') + ' ', n = list.length; let ph = list.map((_, i) => i + 1);
  const st = /(\d)[ -]?stars?/.exec(t); if (st && !/\b(rate|give)\b/.test(t)) { const k = +st[1], more = /(or more|and up|\+|at least)/.test(t); ph = ph.filter(i => more ? list[i - 1].lib.rating >= k : list[i - 1].lib.rating === k); }
  // a linked folder named in the request ("the Saturday ones", "everything in Day two") narrows it to that folder
  const fold = []; for (const img of list) { const f = img.lib.fsrc; if (f) f.path.split('/').slice(0, -1).forEach(seg => { const k = seg.toLowerCase(); if (k.length > 2 && fold.indexOf(k) < 0) fold.push(k); }); }
  const named = fold.filter(k => t.indexOf(' ' + k.replace(/[’']/g, '') + ' ') >= 0 || t.indexOf(' ' + k.replace(/[’']/g, '') + 's ') >= 0).sort((a, b) => b.length - a.length)[0];
  if (named) ph = ph.filter(i => { const f = list[i - 1].lib.fsrc; return !!f && f.path.toLowerCase().split('/').slice(0, -1).indexOf(named) >= 0; });
  if (/\b(picks|picked)\b/.test(t)) ph = ph.filter(i => list[i - 1].lib.flag === 1);
  if (/\b(unedited|untouched)\b/.test(t)) ph = ph.filter(i => !Object.keys(recipeDiff(curP(list[i - 1]))).length);
  const amt = /(a touch|a little|slightly|a bit|a tad)/.test(t) ? 0.5 : /(a lot|much|really|very)/.test(t) ? 2 : 1, ops = [], adj = {};
  const add = (k, v) => { adj[k] = Math.round(((adj[k] || 0) + v * amt) * 100) / 100; };
  if (/\bwarm(er|th| up| them)?\b/.test(t)) add('temp', 10); if (/\bcool(er| down| them)?\b|\bcolder\b/.test(t)) add('temp', -10);
  if (/\b(brighter|brighten|lighter|lift)\b/.test(t)) add('exposure', 0.35); if (/\b(darker|darken|dimmer)\b/.test(t)) add('exposure', -0.35);
  if (/more contrast|punch|punchier/.test(t)) add('contrast', 14); if (/less contrast|flatter|softer/.test(t)) add('contrast', -14);
  if (/more (colou?r|saturat|vibran)|more vivid|richer/.test(t)) add('vibrance', 14); if (/less (colou?r|saturat|vibran)|muted/.test(t)) add('vibrance', -14);
  if (Object.keys(adj).length && ph.length) ops.push({ op: 'adjust', photos: ph, values: adj });
  const mt = /match (?:the )?(\w+)(?: one| photo)?|match (?:photo |number )?(\d+)/.exec(t);
  if (mt) { let k = mt[2] ? +mt[2] : ORD[mt[1]] || +mt[1]; if (k === -1) k = n; if (k >= 1 && k <= n) ops.push({ op: 'match', photos: ph.filter(i => i !== k), to: k }); }
  if (/\bauto\b/.test(t)) ops.push({ op: 'auto', photos: ph });
  for (const L of LOOKS) if (L.id !== 'none' && !L.legacy && (t.indexOf(' ' + L.name.toLowerCase() + ' ') >= 0 || (/\blook\b/.test(t) && t.indexOf(' ' + L.name.toLowerCase().replace(/ \d+$/, '') + ' ') >= 0))) { ops.push({ op: 'look', photos: ph, look: L.id, amount: LOOK_AMT0 }); break; }
  if (/black and white|\bmono\b|monochrome/.test(t) && !ops.some(o => o.op === 'look')) ops.push({ op: 'look', photos: ph, look: 'ashgrove', amount: 80 });
  const rt = /\b(?:rate|give)(?: them| these| it)? (\d) ?stars?/.exec(t); if (rt) ops.push({ op: 'rate', photos: ph, rating: +rt[1] });
  if (/\b(pick|flag) them\b|\bmark .* picks?\b/.test(t)) ops.push({ op: 'flag', photos: ph, flag: 'pick' });
  const ex = /\bexport\b/.test(t); if (ex) { const L = /(\d{3,4}) ?(px|pixels)?(?: long edge| long| wide)?/.exec(t.replace(/(\d)[ -]?stars?/, '')); ops.push({ op: 'export', photos: ph, long: L ? +L[1] : 0, fmt: /\bpng\b/.test(t) ? 'png' : /\bwebp\b/.test(t) ? 'webp' : 'jpg' }); }
  return batchValidate({ summary: '', ops }, n);
}
async function batchPlanClaude(text, list) {
  const meta = await batchMeta(list), sheet = await batchSheet(list), looks = LOOKS.filter(l => l.id !== 'none' && !l.legacy).map(l => l.id + ' (' + l.name + ', ' + l.fam + ')').join('; ');
  const r = await claudeJSON('You are editing a photo library. The contact sheet shows ' + list.length + ' photos numbered 1 to ' + list.length + '. Their metadata: ' + JSON.stringify(meta) + '\n'
    + 'The request: "' + String(text).slice(0, 400) + '"\n'
    + 'Answer with a plan of operations over the photo numbers. Judge content (indoor, beach, people, night...) from the contact sheet. Operations:\n'
    + '{"op":"adjust","photos":[n],"values":{"temp":6}} relative changes (exposure in stops; others in slider units, a touch is about 5);\n'
    + '{"op":"set","photos":[n],"values":{...}} absolute values; {"op":"look","photos":[n],"look":"id","amount":70} with look ids: ' + looks + ';\n'
    + '{"op":"match","photos":[n],"to":n} make photos match another; {"op":"auto","photos":[n]}; {"op":"rate","photos":[n],"rating":0-5}; {"op":"flag","photos":[n],"flag":"pick"|"reject"|"none"};\n'
    + '{"op":"album","photos":[n],"album":"name"}; {"op":"export","photos":[n],"long":2048,"fmt":"jpg"|"png"|"webp"} (long 0 = full size).\n'
    + 'Value names: ' + BATCH_KEYS.join(', ') + '. Only include photos the request is about.\n'
    + 'Reply with only JSON: {"summary": "one sentence saying what you will do", "ops": [...]}', { images: [sheet] });
  return batchValidate(r, list.length);
}
// what the plan does to each photo, without touching anything
async function batchPreview(plan, list) {
  const per = new Map(), get = img => { if (!per.has(img)) per.set(img, { img, p: cloneP(curP(img)), meta: { rating: img.lib.rating, flag: img.lib.flag, albums: img.lib.albums.slice() }, notes: [], dev: false, exp: null }); return per.get(img); };
  for (const o of plan.ops) {
    const imgs = o.photos.map(k => list[k - 1]);
    if (o.op === 'adjust' || o.op === 'set') for (const img of imgs) { const e = get(img); for (const k in o.values) { const rg = rangeOf(k); e.p[k] = clamp(Math.round(((o.op === 'adjust' ? e.p[k] : 0) + o.values[k]) * 100) / 100, rg[0], rg[1]); } e.dev = true; e.notes.push(Object.keys(o.values).map(k => NAMES[k] + ' ' + ((f => o.op === 'adjust' && o.values[k] > 0 && f[0] !== '+' ? '+' + f : f)(fmtVal(k, o.values[k])))).join(', ')); }
    else if (o.op === 'look') for (const img of imgs) { const e = get(img); e.p.look = o.look; e.p.lookAmt = o.amount; e.p.lookMood = 0; e.dev = true; e.notes.push('Look ' + lookById(o.look).name + ' ' + o.amount + '%'); }
    else if (o.op === 'auto') for (const img of imgs) { const st = await libStats(img); if (!st) continue; const e = get(img); Object.assign(e.p, autoParams(st)); e.dev = true; e.notes.push('Auto tone'); }
    else if (o.op === 'match') {
      const src = list[o.to - 1], ss = await libStats(src); if (!ss) continue; const a0 = autoParams(ss), sp = per.has(src) ? per.get(src).p : curP(src);
      for (const img of imgs) { const st = await libStats(img); if (!st) continue; const a1 = autoParams(st), e = get(img);
        for (const k of DEVELOP_KEYS) e.p[k] = cloneV(sp[k]);
        for (const k of ['exposure', 'temp', 'tint']) e.p[k] = clamp(Math.round((a1[k] + (sp[k] - a0[k])) * 100) / 100, rangeOf(k)[0], rangeOf(k)[1]);
        for (const k of ['whites', 'blacks', 'shadows', 'highlights']) e.p[k] = clamp(Math.round(a1[k] + (sp[k] - a0[k])), rangeOf(k)[0], rangeOf(k)[1]);
        e.dev = true; e.notes.push('Match ' + src.name); }
    }
    else if (o.op === 'rate') for (const img of imgs) { const e = get(img); e.meta.rating = o.rating; e.notes.push(o.rating ? o.rating + (o.rating === 1 ? ' star' : ' stars') : 'No stars'); }
    else if (o.op === 'flag') for (const img of imgs) { const e = get(img); e.meta.flag = o.flag; e.notes.push(o.flag === 1 ? 'Pick' : o.flag === -1 ? 'Reject' : 'Clear flag'); }
    else if (o.op === 'album') for (const img of imgs) { const e = get(img); if (!e.meta.albums.includes(o.album)) e.meta.albums.push(o.album); e.notes.push('Album ' + o.album); }
    else if (o.op === 'export') for (const img of imgs) { const e = get(img); e.exp = { long: o.long, fmt: o.fmt }; e.notes.push('Export ' + (o.long ? o.long + ' px' : 'full size') + ' ' + o.fmt.toUpperCase()); }
  }
  return [...per.values()];
}
async function batchApply(rows, label) {
  const undo = { label, items: [] };
  for (const e of rows) {
    const img = e.img, t = curP(img); undo.items.push({ img, P: cloneP(t), meta: { rating: img.lib.rating, flag: img.lib.flag, albums: img.lib.albums.slice() }, hl: img.hist.length, hi: img.hi, dev: e.dev });
    if (e.dev) { for (const k of DEVELOP_KEYS) t[k] = cloneV(e.p[k]); if (img === S.cur) { syncAll(); invalidate(0); commit(label); } else { img.hist.push({ label, P: cloneP(img.P), t: Date.now() }); img.hi = img.hist.length - 1; } libDirty(img); }
    img.lib.rating = e.meta.rating; img.lib.flag = e.meta.flag; img.lib.albums = e.meta.albums.slice(); libSave(img); libTile(img);
  }
  LIBU.push(undo); syncLibUndo();
  const ex = rows.filter(e => e.exp); let msg = '';
  if (ex.length) {
    const files = [], names = new Set();
    for (const e of ex) { const r = await withPhoto(e.img, () => renderExport({ long: e.exp.long, fmt: e.exp.fmt, q: 88, sharp: 1, layout: 'edit' })); if (!r) continue;
      let base = e.img.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'photo', nm = base, k = 2; while (names.has(nm)) nm = base + '-' + k++; names.add(nm); files.push({ name: nm + '.' + r.fmt, data: new Uint8Array(await r.blob.arrayBuffer()), w: r.w, h: r.h }); }
    const zip = makeZip(files); __last.batchZip = { name: APP_SLUG + '-' + files.length + '-photos.zip', files: files.map(f => f.name), dims: files.map(f => f.w + 'x' + f.h) };
    msg = await deliver(zip, __last.batchZip.name, null);
  }
  renderLibrary(); return msg;
}
function batchUndo() {
  const u = LIBU.pop(); if (!u) return false;
  for (const it of u.items) {
    const img = it.img; img.lib.rating = it.meta.rating; img.lib.flag = it.meta.flag; img.lib.albums = it.meta.albums;
    if (it.dev) { img.hist.length = Math.min(img.hist.length, it.hl); img.hi = Math.min(it.hi, img.hist.length - 1); if (img === S.cur) { setP(cloneP(it.P)); afterChange && afterChange(); } else img.P = cloneP(it.P); libDirty(img); }
    libSave(img); libTile(img);
  }
  syncLibUndo(); renderLibrary(); toast('Undone: ' + u.label, 2400); return true;
}
function syncLibUndo() { const b = $('#lib-undo'); if (!b) return; b.hidden = !LIBU.length; if (LIBU.length) b.title = 'Undo: ' + LIBU[LIBU.length - 1].label + '  ' + MODK + ' Z'; }
// the ask box in the library, and the review
function buildLibAsk(host) {
  const f = el('form', 'lask'); f.id = 'lib-ask'; const inp = el('input', 'tin'); inp.id = 'lib-ask-in'; inp.maxLength = 300; inp.autocomplete = 'off';
  const go = el('button', 'btn'); go.type = 'submit'; go.id = 'lib-ask-go'; go.append(icon('sparkle'), el('span', null, 'Plan'));
  const un = el('button', 'btn ln'); un.type = 'button'; un.id = 'lib-undo'; un.hidden = true; un.append(icon('undo'), el('span', null, 'Undo batch')); un.onclick = batchUndo;
  const sync = () => { inp.placeholder = S.sample ? 'Ask for a change to these photos: “warm up the beach ones a touch”' : 'Type a change: “warmer”, “match the third one”, “export the 4-star ones at 2048”'; inp.setAttribute('aria-label', inp.placeholder); };
  sync(); syncers.push(sync);
  inp.addEventListener('keydown', e => e.stopPropagation());
  f.onsubmit = e => { e.preventDefault(); const v = inp.value.trim(); if (v) openBatch(v); };
  f.append(inp, go, un); host.appendChild(f); return f;
}
async function openBatch(text) {
  const list = batchScope(); if (!list.length) { toast('No photos here to change'); return; }
  const b = el('div', 'batch'), say = el('p', 'note'), opsEl = el('div', 'b-ops'), rowsEl = el('div', 'b-rows'); b.append(say, opsEl, rowsEl);
  const ft = el('div', 'ft'), msg = el('span', 'msg'), go = el('button', 'btn pri', 'Apply'); go.type = 'button'; go.id = 'batch-go'; go.disabled = true; ft.append(msg, go);
  openDialog('“' + text.slice(0, 60) + (text.length > 60 ? '…' : '') + '”', b, ft); dlgEl.querySelector('.box').classList.add('wide2');
  say.textContent = S.sample ? 'Sending one contact sheet of ' + list.length + ' small thumbnails and their details to Claude. The originals stay on this device…' : 'Reading the request…';
  let plan = null, by = 'page';
  if (S.sample) { try { plan = await batchPlanClaude(text, list); by = 'claude'; } catch (e) { say.textContent = clMsg(e) + ' Trying the simple phrase reader instead.'; } }
  if (!plan || !plan.ops.length) { const r = batchRules(text, list); if (r.ops.length) { plan = r; by = 'page'; } }
  if (!dlgEl) return;
  if (!plan || !plan.ops.length) { say.textContent = (by === 'claude' ? 'Claude did not find anything to change for that.' : 'Without Claude only simple requests work: warmer or cooler, brighter or darker, more or less contrast or colour, a look name, auto, match the third one, rate them 4 stars, export at 2048.') + ' Nothing was changed.'; __last.batch = { by, ops: [] }; return; }
  const rows = await batchPreview(plan, list); if (!dlgEl) return;
  say.textContent = (by === 'claude' ? 'Claude’s plan: ' + (plan.summary || 'as below').replace(/[.\s]+$/, '') : 'Read as: ' + plan.ops.map(o => o.op).join(', ')) + '. Untick any photo to leave it out; nothing changes until Apply.';
  for (const o of plan.ops) opsEl.appendChild(el('span', 'lchip', o.op[0].toUpperCase() + o.op.slice(1) + ' · ' + o.photos.length + (o.photos.length === 1 ? ' photo' : ' photos')));
  const use = new Set(rows);
  const cnt = () => { go.textContent = 'Apply to ' + use.size + (use.size === 1 ? ' photo' : ' photos'); go.disabled = !use.size; };
  for (const e of rows) {
    const r = el('label', 'b-row'), cb = el('input'); cb.type = 'checkbox'; cb.checked = true; cb.onchange = () => { cb.checked ? use.add(e) : use.delete(e); r.classList.toggle('off', !cb.checked); cnt(); };
    const bi = el('img'); bi.alt = 'Before'; bi.src = e.img.lib.url || (e.img.lib.url = URL.createObjectURL(e.img.lib.thumb || e.img.lib.thumb0));
    const ai = el('canvas', 'b-after'); ai.setAttribute('aria-label', 'After'); const tx = el('div'); tx.append(el('b', null, e.img.name), el('span', null, e.notes.join('  ·  ')));
    r.append(cb, bi, el('span', 'b-arr', '→'), ai, tx); rowsEl.appendChild(r); e.row = r; e.cv = ai;
  }
  cnt(); __last.batch = { by, summary: plan.summary, ops: plan.ops.map(o => Object.assign({}, o)), rows: rows.map(e => ({ name: e.img.name, notes: e.notes })) };
  go.onclick = async () => { go.disabled = true; msg.textContent = 'Applying…'; const label = 'Batch: ' + (plan.summary || text).slice(0, 48); const m = await batchApply(rows.filter(e => use.has(e)), label); closeDialog(); toast('Applied to ' + use.size + (use.size === 1 ? ' photo' : ' photos') + '. ' + (m ? m + '. ' : '') + 'Undo batch is beside the box.', 3600); };
  for (const e of rows) { if (!dlgEl) return; const cv = e.dev ? await libCanvas(e.img, e.p, 160) : null; const src = cv || (await createImageBitmap(e.img.lib.thumb || e.img.lib.thumb0)); e.cv.width = src.width; e.cv.height = src.height; e.cv.getContext('2d').drawImage(src, 0, 0); if (!cv && src.close) src.close(); }
}
CMD_EXTRA.push(() => libVisible() ? [{ g: 'Library', name: 'Undo the last batch', keys: MODK + ' Z', run: batchUndo, when: () => LIBU.length > 0 }].filter(c => c.when()) : []);
// ---- masks, refined: edges against the full-resolution picture, feather and edge shift, a refine brush that snaps,
// overlay modes, and a skin detector. A rough mask (Claude's boxes and points grown in the page, a detector, a brush)
// becomes a mask whose edge follows the hair, the leaves and the roofline.
const REFINE_LONG = 1280;      // the guide is read from the full-resolution source at this long edge (the raster is 768^2)
function refinePlanes(img) {
  if (img._rp && img._rp.src === img.src && img._rp.w) return img._rp;
  const { px, w, h } = sourcePixels(img, Math.min(REFINE_LONG, Math.max(img.w, img.h))), n = w * h, R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0; i < n; i++) { R[i] = px[i * 4] / 255; G[i] = px[i * 4 + 1] / 255; B[i] = px[i * 4 + 2] / 255; }
  img._rp = { src: img.src, R, G, B, w, h }; return img._rp;
}
// colour guided filter (He, Sun, Tang): the output is locally a linear function of the RGB guide, so the mask takes
// the guide's edges. Solves a 3x3 system per pixel.
function guidedRGB(R, G, B, p, w, h, r, eps) {
  const n = w * h, bb = a => boxBlur(a, w, h, r), mul = (a, b) => { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = a[i] * b[i]; return o; };
  const mR = bb(R), mG = bb(G), mB = bb(B), mp = bb(p), mRp = bb(mul(R, p)), mGp = bb(mul(G, p)), mBp = bb(mul(B, p));
  const vRR = bb(mul(R, R)), vRG = bb(mul(R, G)), vRB = bb(mul(R, B)), vGG = bb(mul(G, G)), vGB = bb(mul(G, B)), vBB = bb(mul(B, B));
  const aR = new Float32Array(n), aG = new Float32Array(n), aB = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const rr = vRR[i] - mR[i] * mR[i] + eps, rg = vRG[i] - mR[i] * mG[i], rb = vRB[i] - mR[i] * mB[i], gg = vGG[i] - mG[i] * mG[i] + eps, gb = vGB[i] - mG[i] * mB[i], bb2 = vBB[i] - mB[i] * mB[i] + eps;
    const cR = mRp[i] - mR[i] * mp[i], cG = mGp[i] - mG[i] * mp[i], cB = mBp[i] - mB[i] * mp[i];
    const i00 = gg * bb2 - gb * gb, i01 = gb * rb - rg * bb2, i02 = rg * gb - gg * rb, i11 = rr * bb2 - rb * rb, i12 = rb * rg - rr * gb, i22 = rr * gg - rg * rg, det = rr * i00 + rg * i01 + rb * i02;
    const k = Math.abs(det) > 1e-12 ? 1 / det : 0;
    aR[i] = (i00 * cR + i01 * cG + i02 * cB) * k; aG[i] = (i01 * cR + i11 * cG + i12 * cB) * k; aB[i] = (i02 * cR + i12 * cG + i22 * cB) * k;
    b[i] = mp[i] - aR[i] * mR[i] - aG[i] * mG[i] - aB[i] * mB[i];
  }
  const maR = bb(aR), maG = bb(aG), maB = bb(aB), mb = bb(b), q = new Float32Array(n);
  for (let i = 0; i < n; i++) q[i] = clamp(maR[i] * R[i] + maG[i] * G[i] + maB[i] * B[i] + mb[i], 0, 1);
  return q;
}
// a MASK_RES raster <-> a float grid of any size
function rasterToGrid(ras, w, h) {
  const q = new Float32Array(w * h), M = MASK_RES;
  for (let y = 0; y < h; y++) { const fy = (y + 0.5) / h * M - 0.5, y0 = clamp(Math.floor(fy), 0, M - 1), y1 = Math.min(M - 1, y0 + 1), ty = clamp(fy - y0, 0, 1);
    for (let x = 0; x < w; x++) { const fx = (x + 0.5) / w * M - 0.5, x0 = clamp(Math.floor(fx), 0, M - 1), x1 = Math.min(M - 1, x0 + 1), tx = clamp(fx - x0, 0, 1);
      q[y * w + x] = ((ras[y0 * M + x0] * (1 - tx) + ras[y0 * M + x1] * tx) * (1 - ty) + (ras[y1 * M + x0] * (1 - tx) + ras[y1 * M + x1] * tx) * ty) / 255; } }
  return q;
}
function gridToRaster(q, w, h) {   // area average when the grid is finer than the raster, bilinear when coarser
  if (w <= MASK_RES && h <= MASK_RES) return upsampleMask(q, w, h);
  const M = MASK_RES, out = new Uint8Array(M * M), sx = w / M, sy = h / M;
  for (let y = 0; y < M; y++) { const ya = Math.floor(y * sy), yb = Math.max(ya + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < M; x++) { const xa = Math.floor(x * sx), xb = Math.max(xa + 1, Math.floor((x + 1) * sx)); let s = 0, c = 0;
      for (let yy = ya; yy < Math.min(h, yb); yy++) for (let xx = xa; xx < Math.min(w, xb); xx++) { s += q[yy * w + xx]; c++; }
      out[y * M + x] = Math.round(clamp(c ? s / c : 0, 0, 1) * 255); } }
  return out;
}
// refine a rough raster: only the band around its edge is re-solved, against the full-resolution colours
// a wide band: re-decide every pixel near the edge by which side reaches it more cheaply, travel being dear across
// the picture's edges (a roofline, a sleeve); fixes a rough mask that is tens of pixels out, not just its anti-aliasing
function bandSolve(R, G, B, w, h, hard, W) {
  const n = w * h, near = boxBlur(hard, w, h, W), band = new Uint8Array(n), cost = new Float32Array(n), fgS = [], bgS = [], block = new Uint8Array(n).fill(1);
  for (let i = 0; i < n; i++) band[i] = near[i] > 0.002 && near[i] < 0.998 ? 1 : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (band[i]) { block[i] = 0; continue; }
    const nb = (x > 0 && band[i - 1]) || (x < w - 1 && band[i + 1]) || (y > 0 && band[i - w]) || (y < h - 1 && band[i + w]); if (nb) { block[i] = 0; (hard[i] ? fgS : bgS).push(i); } }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (block[i]) continue; const r = x < w - 1 ? i + 1 : i, d = y < h - 1 ? i + w : i;
    const g = Math.max(Math.abs(R[r] - R[i]) + Math.abs(G[r] - G[i]) + Math.abs(B[r] - B[i]), Math.abs(R[d] - R[i]) + Math.abs(G[d] - G[i]) + Math.abs(B[d] - B[i])) * 0.6;
    cost[i] = 0.004 + g * 1.2 + g * g * 60; }
  if (!fgS.length || !bgS.length) return hard;
  const Df = geodesic(cost, w, h, fgS, block), Db = geodesic(cost, w, h, bgS, block), out = hard.slice();
  for (let i = 0; i < n; i++) if (band[i]) out[i] = Df[i] < Db[i] ? 1 : 0;
  return out;
}
function refineRaster(img, ras, o) {
  o = o || {}; const T = performance.now(), { R, G, B, w, h } = refinePlanes(img), n = w * h, m = rasterToGrid(ras, w, h);
  let hard = new Float32Array(n); for (let i = 0; i < n; i++) hard[i] = m[i] > 0.5 ? 1 : 0;
  if (o.wide) hard = bandSolve(R, G, B, w, h, hard, Math.max(3, Math.round(o.wide * Math.max(w, h))));
  const band = Math.max(2, Math.round((o.band || 1) * Math.max(w, h) / 160)), near = boxBlur(hard, w, h, band);
  const q = guidedRGB(R, G, B, hard, w, h, Math.max(2, Math.round(Math.max(w, h) / 320)), o.eps || 0.0012);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const edge = near[i] > 0.01 && near[i] < 0.99;
    out[i] = edge ? clamp((q[i] - 0.5) * 1.8 + 0.5, 0, 1) : hard[i];
  }
  __last.refine = { w, h, band, wide: o.wide || 0, ms: Math.round(performance.now() - T) };
  return gridToRaster(out, w, h);
}
// feather and edge shift, always from the mask's refined base so they can be moved back and forth
function applyEdge(m) {
  if (!m.base) m.base = m.raster; const M = MASK_RES, n = M * M, s = m.edgeShift || 0, f = m.edgeFeather || 0;
  if (!s && !f) { m.raster = m.base; uploaded = []; return; }
  let g = new Float32Array(n); for (let i = 0; i < n; i++) g[i] = m.base[i] / 255;
  if (s) { const r = Math.max(1, Math.round(Math.abs(s) / 50 * M / 48)); g = boxBlur(g, M, M, r); const t = 0.5 - s / 100 * 0.9, k = 1 / 0.18; for (let i = 0; i < n; i++) g[i] = clamp((g[i] - t) * k + 0.5, 0, 1); }
  if (f) { const r = Math.max(1, Math.round(f / 100 * M / 30)); g = boxBlur(boxBlur(g, M, M, r), M, M, r); }
  const out = new Uint8Array(n); for (let i = 0; i < n; i++) out[i] = Math.round(g[i] * 255); m.raster = out; uploaded = [];
}
function refineSel() {
  const m = selMask(); if (!m || !m.raster || !GL) return false;
  busy(true, 'Refining the edge', 0.5);
  try { m.base = refineRaster(S.cur, m.base || m.raster); applyEdge(m); m.refined = true; } finally { busy(false); }
  invalidate(1); syncAll(); commit('Refine edge: ' + m.name); return true;
}
// a rough mask becomes a refined, editable mask
function placeRefined(ras, name, adj) {
  if (P.masks.length >= MAXM) { toast('A photo can carry ' + MAXM + ' masks. Delete one to add another.'); return null; }
  const m = newMask('brush', { name: String(name || 'Selection').slice(0, 40), raster: ras }); m.base = ras; m.refined = true; m.edgeShift = 0; m.edgeFeather = 0; if (adj) Object.assign(m.adj, adj);
  P.masks.push(m); S.sel = P.masks.length - 1; S.overlay = true; uploaded = []; showMasksPanel(); syncAll(); invalidate(1); commit('Select: ' + m.name); return m;
}
// ---- skin: warm, low-chroma, smooth tones, soft membership, then refined ----------------------------------------
function skinMask(img) {
  const { Y, L, A, B, w, h } = proxyPlanes(img), n = w * h, s = new Float32Array(n);
  const tri = (v, a, b, c, d) => v <= a || v >= d ? 0 : v < b ? (v - a) / (b - a) : v <= c ? 1 : (d - v) / (d - c);
  for (let i = 0; i < n; i++) { const C = Math.hypot(A[i], B[i]); let hd = Math.atan2(B[i], A[i]) * 180 / Math.PI; if (hd < 0) hd += 360;
    s[i] = tri(hd, 28, 34, 50, 56) * tri(C, 0.025, 0.04, 0.1, 0.125) * tri(L[i], 0.5, 0.62, 0.92, 0.97); }
  // second pass: learn this person's skin from the surest pixels (a, b mean and spread), and keep what is close to it
  let sw = 0, ma = 0, mb = 0; for (let i = 0; i < n; i++) if (s[i] > 0.8) { sw += s[i]; ma += A[i] * s[i]; mb += B[i] * s[i]; }
  if (sw > n * 0.002) { ma /= sw; mb /= sw; let vaa = 0, vab = 0, vbb = 0; for (let i = 0; i < n; i++) if (s[i] > 0.8) { const da = A[i] - ma, db = B[i] - mb; vaa += da * da * s[i]; vab += da * db * s[i]; vbb += db * db * s[i]; }
    vaa = vaa / sw + 2e-5; vab /= sw; vbb = vbb / sw + 2e-5; const det = vaa * vbb - vab * vab, k2 = 2.4 * 2.4;
    for (let i = 0; i < n; i++) { if (!s[i]) continue; const da = A[i] - ma, db = B[i] - mb, d2 = (vbb * da * da - 2 * vab * da * db + vaa * db * db) / det; s[i] *= Math.exp(-0.5 * d2 / k2) > 0.35 ? 1 : 0; }
    __last.skinModel = { a: +ma.toFixed(3), b: +mb.toFixed(3), sa: +Math.sqrt(vaa).toFixed(4), sb: +Math.sqrt(vbb).toFixed(4) }; }
  const sm = boxBlur(s, w, h, 1), bin = new Uint8Array(n); for (let i = 0; i < n; i++) bin[i] = sm[i] > 0.4 ? 1 : 0;
  // smooth areas only: skin has little fine texture at this scale
  const grad = new Float32Array(n); for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; grad[i] = Math.abs(Y[i + 1] - Y[i - 1]) + Math.abs(Y[i + w] - Y[i - w]); }
  const tex = boxBlur(grad, w, h, 2); for (let i = 0; i < n; i++) if (tex[i] > 0.35) bin[i] = 0;
  // keep the blobs that matter (a face and hands): at least a sixth of the biggest, and not specks
  const lab = new Int32Array(n), sizes = [0], q = new Int32Array(n); let Ln = 0;
  for (let st = 0; st < n; st++) { if (!bin[st] || lab[st]) continue; Ln++; let qh = 0, qt = 0, c = 0; q[qt++] = st; lab[st] = Ln;
    while (qh < qt) { const i = q[qh++], x = i % w; c++; for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < n && bin[j] && !lab[j]) { lab[j] = Ln; q[qt++] = j; } }
    sizes.push(c); }
  const mx = Math.max(1, ...sizes), g = new Float32Array(n); let cover = 0;
  for (let i = 0; i < n; i++) { g[i] = bin[i] && sizes[lab[i]] >= Math.max(mx / 14, n * 0.0008) ? 1 : 0; cover += g[i]; }
  const fill = boxBlur(boxBlur(g, w, h, 2), w, h, 2); for (let i = 0; i < n; i++) g[i] = fill[i] > 0.42 ? 1 : 0;   // close small holes (eyes, lips stay out only if large)
  return { raster: upsampleMask(g, w, h), cover: cover / n };
}
function addDetected(kind) {
  if (!S.cur || !GL) return null; let r = null, name = kind;
  if (kind === 'skin') { r = skinMask(S.cur); name = 'Skin'; if (r.cover < 0.003) { toast('No skin tones found in this photo'); return null; } }
  else if (kind === 'sky') { r = skyMask(S.cur); name = 'Sky'; if (r.cover < 0.01) { toast('No sky found in this photo'); return null; } }
  else if (kind === 'subject') { r = subjectMask(S.cur); name = 'Subject'; if (r.cover < 0.01) { toast('No clear subject found'); return null; } }
  busy(true, 'Refining the edge', 0.5); let ras; try { ras = refineRaster(S.cur, r.raster, { wide: kind === 'skin' ? 0 : 0.01 }); } finally { busy(false); }
  const m = placeRefined(ras, name); if (m) toast(name + ': ' + Math.round(maskCover(ras) * 100) + '% of the frame, edges refined. ' + (isPhone() ? 'Paint or Erase to fix it.' : 'Paint to add, Alt-paint to remove.'), 2800); return m;
}
const maskCover = ras => { let s = 0; for (let i = 0; i < ras.length; i++) s += ras[i]; return s / ras.length / 255; };
// ---- the refine brush: paint roughly, the stroke's area snaps to the picture's edges when you lift ----------------
function snapStroke(m, pre, path) {
  if (!m || !pre || !m.raster || !GL) return;
  const M = MASK_RES, cur = m.raster; let x0 = M, y0 = M, x1 = -1, y1 = -1, any = 0;
  for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) { const i = y * M + x; if (Math.abs(cur[i] - pre[i]) > 8) { any++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
  if (!any) return;
  // work in the stroke's box: the brush path is the seed, travel is cheap in smooth tones and dear across an edge,
  // and what the stroke covered beyond a real edge is given back
  x0 = Math.max(0, x0 - 2); y0 = Math.max(0, y0 - 2); x1 = Math.min(M - 1, x1 + 2); y1 = Math.min(M - 1, y1 + 2);
  const w = x1 - x0 + 1, h = y1 - y0 + 1, n = w * h, { R, G, B, w: pw, h: ph } = refinePlanes(S.cur), col = new Float32Array(n * 3), foot = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const sx = Math.min(pw - 1, Math.floor((x + x0 + 0.5) / M * pw)), sy = Math.min(ph - 1, Math.floor((y + y0 + 0.5) / M * ph)), j = sy * pw + sx, i = y * w + x;
    col[i * 3] = R[j]; col[i * 3 + 1] = G[j]; col[i * 3 + 2] = B[j]; foot[i] = Math.abs(cur[(y + y0) * M + x + x0] - pre[(y + y0) * M + x + x0]) > 8 ? 1 : 0; }
  const cost = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x, r = x < w - 1 ? i + 1 : i, d = y < h - 1 ? i + w : i;
    const g = Math.max(Math.hypot(col[r * 3] - col[i * 3], col[r * 3 + 1] - col[i * 3 + 1], col[r * 3 + 2] - col[i * 3 + 2]), Math.hypot(col[d * 3] - col[i * 3], col[d * 3 + 1] - col[i * 3 + 1], col[d * 3 + 2] - col[i * 3 + 2]));
    cost[i] = 0.004 + g * 1.2 + g * g * 60; }
  const seeds = []; for (const [u, v] of (path || [])) { const x = Math.round(u * M) - x0, y = Math.round(v * M) - y0; if (x >= 0 && y >= 0 && x < w && y < h && foot[y * w + x]) seeds.push(y * w + x); }
  if (!seeds.length) for (let i = 0; i < n; i += 7) if (foot[i]) seeds.push(i);
  const block = new Uint8Array(n); for (let i = 0; i < n; i++) block[i] = foot[i] ? 0 : 1;
  const D = geodesic(cost, w, h, seeds, block), T = 0.5, out = new Uint8Array(cur);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (!foot[i]) continue; const k = clamp((T * 1.4 - D[i]) / (T * 0.8), 0, 1), j = (y + y0) * M + x + x0; out[j] = Math.round(pre[j] + (cur[j] - pre[j]) * k); }
  // and a light guided pass along what is left, so the new edge is smooth
  const ref = refineRaster(S.cur, out, { band: 0.8 });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const j = (y + y0) * M + x + x0; if (foot[y * w + x]) out[j] = ref[j]; }
  m.raster = out; m.base = out; m.edgeShift = 0; m.edgeFeather = 0; uploaded = []; invalidate(1);
  __last.snap = { changed: any, box: [w, h], seeds: seeds.length };
}
// ---- overlay modes ----------------------------------------------------------------------------------------------
const OV_MODES = [['red', 'Red'], ['bw', 'Mask'], ['edge', 'Edge']];
function showMasksPanel() { if (appEl.dataset.mode !== 'pro') return; if (isPhone()) { if (mtab !== 'masks') setMobileTab('masks'); } else if (rtab !== 'masks') setRightTab('masks'); }
function setOvMode(v) { S.ovMode = v; store.set('ovMode', v); S.overlay = true; showMasksPanel(); syncAll(); invalidate(1); schedule(); }
// the editor rows for raster masks: refine, feather, shift; the overlay modes for every mask
function buildMaskEdge(ed) {
  const wrap = el('div', 'medge'); wrap.id = 'mask-edge';
  const r1 = el('div', 'row'); r1.style.cssText = 'margin:6px 0 4px;flex-wrap:wrap;gap:6px';
  const rf = el('button', 'chip'); rf.type = 'button'; rf.id = 'mask-refine'; rf.append(icon('wand'), el('span', null, 'Refine edge')); rf.title = 'Snap the edge to the picture, using the full-resolution colours'; rf.onclick = refineSel;
  const sn = el('button', 'chip'); sn.type = 'button'; sn.id = 'mask-snap'; sn.append(icon('snap'), el('span', null, 'Snap strokes')); sn.title = 'Brush strokes snap to edges when you lift'; sn.onclick = () => { S.brush.snap = !S.brush.snap; store.set('brushSnap', S.brush.snap); syncAll(); };
  syncers.push(() => sn.classList.toggle('on', !!S.brush.snap));
  r1.append(rf, sn); wrap.appendChild(r1);
  const es = (k, label, min, max) => slider({ id: 'mask-' + k, label, name: 'Mask ' + label.toLowerCase(), min, max, def: 0, get: () => selMask() ? selMask()[k] || 0 : 0, set: v => { const m = selMask(); if (!m || !m.raster) return; m[k] = v; applyEdge(m); invalidate(1); } });
  wrap.append(es('edgeFeather', 'Feather', 0, 100), es('edgeShift', 'Shift edge', -50, 50));
  ed.insertBefore(wrap, ed.querySelector('#mask-op') ? ed.querySelector('#mask-op').nextSibling : ed.firstChild);
  const ov = el('div', 'frow sm'); ov.id = 'ov-mode'; ov.append(el('span', null, 'Overlay'), seg(OV_MODES, () => S.ovMode || 'red', setOvMode)); ed.insertBefore(ov, wrap);
  syncers.push(() => { const m = selMask(); wrap.hidden = !(m && m.type === 'brush' && m.raster); });
}
CMD_EXTRA.push(() => S.cur && !libVisible() && appEl.dataset.mode === 'pro' && GL ? [
  { g: 'Masks', name: 'Select skin', keys: '', run: () => { addDetected('skin'); } },
  { g: 'Masks', name: 'Select sky (refined)', keys: '', run: () => { addDetected('sky'); } },
  { g: 'Masks', name: 'Select subject (refined)', keys: '', run: () => { addDetected('subject'); } },
  { g: 'Masks', name: 'Refine mask edge', keys: '', run: refineSel, when: () => !!(selMask() && selMask().raster) },
  { g: 'Masks', name: 'Overlay: red', keys: '', run: () => setOvMode('red') }, { g: 'Masks', name: 'Overlay: white on black', keys: '', run: () => setOvMode('bw') }, { g: 'Masks', name: 'Overlay: marching edge', keys: '', run: () => setOvMode('edge') }
].filter(c => !c.when || c.when()) : []);
// ============================================================================
// Canvas-2D fallback (no WebGL2): a reduced pipeline, honest about what is missing
// ============================================================================
function paintDemo2D(key, w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, h * 0.72); g.addColorStop(0, '#39486a'); g.addColorStop(0.6, '#8f8c98'); g.addColorStop(1, '#c9a78c'); x.fillStyle = g; x.fillRect(0, 0, w, h);
  const sg = x.createRadialGradient(w * 0.63, h * 0.26, 0, w * 0.63, h * 0.26, h * 0.5); sg.addColorStop(0, 'rgba(255,236,200,.95)'); sg.addColorStop(0.06, 'rgba(255,215,160,.55)'); sg.addColorStop(1, 'rgba(255,200,150,0)'); x.fillStyle = sg; x.fillRect(0, 0, w, h);
  const hz = h * 0.715;
  for (let i = 0; i < 7; i++) { const t = i / 6, base = hz - h * (0.30 - 0.27 * t), amp = h * (0.16 - 0.1 * t), v = Math.round(lerp(150, 28, Math.pow(t, 0.6)));
    x.fillStyle = 'rgb(' + Math.round(v * 0.92) + ',' + Math.round(v * 0.97) + ',' + Math.round(v * 1.08 + 8) + ')'; x.beginPath(); x.moveTo(0, hz);
    for (let px = 0; px <= w; px += 3) { const u = px / w * (2 + i * 1.3) + i * 7.1; const y = Math.abs(Math.sin(u * 1.7) * 0.5 + Math.sin(u * 4.3 + 1) * 0.28 + Math.sin(u * 9.1 + 2) * 0.12 + Math.sin(u * 23 + i) * 0.04); x.lineTo(px, base - y * amp); }
    x.lineTo(w, hz); x.fill(); }
  x.save(); x.translate(0, hz * 2); x.scale(1, -1); x.globalAlpha = 0.8; x.drawImage(c, 0, hz - (h - hz), w, h - hz, 0, hz - (h - hz), w, h - hz); x.restore();
  x.fillStyle = 'rgba(40,50,62,.35)'; x.fillRect(0, hz, w, h - hz);
  const id = x.getImageData(0, 0, w, h), d = id.data; for (let i = 0; i < d.length; i += 4) { const n = (Math.random() - 0.5) * 9; d[i] = d[i] * 0.72 + 14 + n; d[i + 1] = d[i + 1] * 0.72 + 15 + n; d[i + 2] = d[i + 2] * 0.74 + 18 + n; } x.putImageData(id, 0, 0);
  return c;
}
function geo2D(img, geo, w, h, full) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'), [fw, fh] = frameSize(img, geo), cr = full ? [0, 0, 1, 1] : geo.crop, s = w / (cr[2] * fw);
  x.imageSmoothingQuality = 'high'; x.scale(s, s); x.translate(-cr[0] * fw, -cr[1] * fh); x.translate(fw / 2, fh / 2); x.rotate(-geo.angle * Math.PI / 180); x.scale(geo.flipH ? -1 : 1, geo.flipV ? -1 : 1); x.rotate(geo.rot * Math.PI / 2);
  x.drawImage(img.bitmap, -img.w / 2, -img.h / 2, img.w, img.h); return c;
}
const LIN8 = new Float32Array(256); for (let i = 0; i < 256; i++) LIN8[i] = toLin(i / 255);
function cpuRender(img, p, w, h, full) {
  const before = geo2D(img, p.geo, w, h, full), after = document.createElement('canvas'); after.width = w; after.height = h;
  const x = before.getContext('2d', { willReadFrequently: true }), id = x.getImageData(0, 0, w, h), d = id.data;
  const e = effective(p), L = e._look, a = e._a;
  if (devIdentity(p, e)) { after.getContext('2d').drawImage(before, 0, 0); return { before: geo2D(img, p.geo, w, h, full), after }; }   // nothing to develop: the same pixels as Before
  lutKey = ''; const lut = buildLut(p, e);
  const wb = wbGain(e.temp / 100, e.tint / 100), ev = Math.pow(2, e.exposure), ce = Math.pow(2, e.contrast / 100 * 0.72), hi = e.highlights / 100, sh = e.shadows / 100;
  const M = L.mtx || I3, mono = L.mono, sat = (1 + e.saturation / 100) * (1 + (L.sat || 0) * a), vib = e.vibrance / 100, vg = e.vignette / 100, vmid = 0.15 + e.vigMid / 100 * 0.7, vf = 0.04 + e.vigFeather / 100 * 0.5, gr = e.grain / 100 * 0.2;
  const lutAt = (v, row, c) => lut[(row * LUT_N + Math.round(clamp(v, 0, 1) * (LUT_N - 1))) * 4 + c];
  const LP = Math.log2(PIVOT);
  for (let y = 0, i = 0; y < h; y++) for (let xx = 0; xx < w; xx++, i += 4) {
    let r = invFilm(LIN8[d[i]]) * wb[0] * ev, g = invFilm(LIN8[d[i + 1]]) * wb[1] * ev, b = invFilm(LIN8[d[i + 2]]) * wb[2] * ev;
    const Lb = Math.log2(0.2126 * r + 0.7152 * g + 0.0722 * b + 1e-3) - LP;
    const wS = (1 - clamp((Lb + 5) / 5.6, 0, 1)) * clamp((Lb + 12) / 4.5, 0, 1), wH = clamp((Lb + 0.4) / 4, 0, 1);
    const k = Math.pow(2, sh * 1.7 * wS + hi * 0.7 * wH * Math.max(4.52 - Lb, 0) + Math.min(hi, 0) * 0.9 * Math.max(Lb - 4.52, 0));
    r = PIVOT * Math.pow(Math.max(r * k, 0) / PIVOT, ce); g = PIVOT * Math.pow(Math.max(g * k, 0) / PIVOT, ce); b = PIVOT * Math.pow(Math.max(b * k, 0) / PIVOT, ce);
    if (a > 0) { const r2 = M[0] * r + M[1] * g + M[2] * b, g2 = M[3] * r + M[4] * g + M[5] * b, b2 = M[6] * r + M[7] * g + M[8] * b; r += (Math.max(r2, 0) - r) * a; g += (Math.max(g2, 0) - g) * a; b += (Math.max(b2, 0) - b) * a; }
    let R = lutAt(toSRGB(film(r)), 0, 0), G = lutAt(toSRGB(film(g)), 0, 1), B = lutAt(toSRGB(film(b)), 0, 2);
    if (a > 0) { R += (lutAt(R, 1, 0) - R) * a; G += (lutAt(G, 1, 1) - G) * a; B += (lutAt(B, 1, 2) - B) * a; }
    let Y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    if (mono && a > 0) { const ym = mono[0] * R + mono[1] * G + mono[2] * B; R += (ym - R) * a; G += (ym - G) * a; B += (ym - B) * a; Y = ym; }
    const ch = Math.max(R, G, B) - Math.min(R, G, B), s2 = sat * (1 + vib * (1 - clamp(ch / 0.5, 0, 1)));
    R = Y + (R - Y) * s2; G = Y + (G - Y) * s2; B = Y + (B - Y) * s2;
    if (vg) { const qx = (xx / w - 0.5) * 2, qy = (y / h - 0.5) * 2, dist = Math.hypot(qx, qy) / 1.4142, t = clamp((dist - vmid + vf) / (2 * vf), 0, 1), v = t * t * (3 - 2 * t), m = vg < 0 ? Math.pow(2, vg * 1.3 * v) : 1 + vg * 0.6 * v; R *= m; G *= m; B *= m; }
    if (gr) { const n = (Math.random() + Math.random() + Math.random() - 1.5) * gr; R += n; G += n; B += n; }
    d[i] = clamp(R, 0, 1) * 255 + 0.5; d[i + 1] = clamp(G, 0, 1) * 255 + 0.5; d[i + 2] = clamp(B, 0, 1) * 255 + 0.5;
  }
  after.getContext('2d').putImageData(id, 0, 0);
  return { before: geo2D(img, p.geo, w, h, full), after };
}
let r2d = null, x2d = null;
function render2D() { const [ow, oh] = fullOut(), s = Math.min(1, 900 / Math.max(ow, oh)); r2d = cpuRender(S.cur, P, Math.round(ow * s), Math.round(oh * s), cropMode()); }
function view2D(r, split) {
  if (!x2d) x2d = glc.getContext('2d'); const d = DPR(), x = x2d; x.setTransform(d, 0, 0, d, 0, 0); x.fillStyle = '#101010'; x.fillRect(0, 0, glc.width, glc.height); if (!r2d) return;
  x.imageSmoothingQuality = 'high'; x.drawImage(r2d.after, r[0], r[1], r[2], r[3]);
  if (split > 0) { const sw = Math.min(1, split) * r[2]; x.save(); x.beginPath(); x.rect(r[0], r[1], sw, r[3]); x.clip(); x.drawImage(r2d.before, r[0], r[1], r[2], r[3]); x.restore(); }
  const zt = S.zoom == null ? 'Fit' : Math.round(curZoom() * DPR() * 100) + '%'; $('#zoomv').textContent = zt;
}
function small2D() { if (!r2d) return null; const c = small2D.c || (small2D.c = document.createElement('canvas')); c.width = 320; c.height = 214; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(r2d.after, 0, 0, 320, 214); return { px: x.getImageData(0, 0, 320, 214).data, w: 320, h: 214 }; }

// ============================================================================
// Wiring and boot
// ============================================================================
function wire() {
  $('#b-open').onclick = () => $('#file').click();
  $('#file').addEventListener('change', e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) openFiles(f, { ask: true }); });
  appEl.querySelectorAll('#g-tools [data-tool]').forEach(b => { b.onclick = () => setTool(S.tool === b.dataset.tool ? 'view' : b.dataset.tool); });
  syncers.push(() => appEl.querySelectorAll('#g-tools [data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === S.tool)));
  $('#b-split').onclick = () => setSplit(!S.splitOn); $('#b-clip').onclick = () => setClip(S.clip ? 0 : 3);
  $('#clip-l').onclick = () => setClip((S.clip || 0) ^ 2); $('#clip-h').onclick = () => setClip((S.clip || 0) ^ 1);   // each triangle toggles its own warning, as in Lightroom
  for (const id of ['#b-before', '#b-before-m']) { const b = $(id); b.addEventListener('pointerdown', e => { e.preventDefault(); b.setPointerCapture(e.pointerId); setBefore(true); }); const up = () => setBefore(false); b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') setBefore(true); }); b.addEventListener('keyup', up); b.addEventListener('contextmenu', e => e.preventDefault()); }
  $('#b-cull').onclick = () => setCull(!S.cull); $('#b-fit').onclick = zoomFit; $('#b-one').onclick = () => S.zoom == null ? zoom100() : zoomFit(); $('#zoomv').onclick = () => S.zoom == null ? zoom100() : zoomFit();
  $('#b-auto').onclick = runAuto; $('#b-undo').onclick = undo; $('#b-redo').onclick = redo;
  $('#b-copy').onclick = copySettings; $('#b-paste').onclick = pasteSettings; $('#b-paste').disabled = true;
  $('#b-share').onclick = openShare; $('#b-keys').onclick = openKeys; $('#b-search').onclick = () => openPalette(); $('#b-search').dataset.tip = 'Search commands, tools and panels  ' + MODK + ' K'; $('#b-about').onclick = openAbout; $('#b-export').onclick = openExport;
  $('#b-more').onclick = e => { e.stopPropagation(); openMenu(); };
  $('#b-mode').onclick = () => setMode(appEl.dataset.mode === 'simple' ? 'pro' : 'simple');
  $('#mode-seg').querySelectorAll('button').forEach(b => { b.onclick = () => setMode(b.dataset.m); });
  $('#b-claude').onclick = e => { e.stopPropagation(); toggleClaude(); };
  $('#ask-st').addEventListener('click', e => { if (e.target.closest('button')) return; if (askShown()) askDetails(); });
  $('#ask-more').onclick = e => { e.stopPropagation(); askDetails(); }; $('#ask-x').onclick = e => { e.stopPropagation(); askDismiss(); };
  { let y0 = null; const st = $('#ask-st'); st.addEventListener('pointerdown', e => { y0 = askShown() ? e.clientY : null; }); let yl = 0; st.addEventListener('pointermove', e => { if (y0 == null) return; yl = e.clientY; if (yl - y0 > 18) { y0 = null; askDismiss(); } }); st.addEventListener('pointerup', () => { y0 = null; }); st.addEventListener('pointercancel', () => { if (y0 != null && yl - y0 > 8) askDismiss(); y0 = null; }); }
  // a tap anywhere else puts the reply away
  document.addEventListener('pointerdown', e => { if (askShown() && !e.target.closest('#ask,.dlg,#b-claude,#toast')) askDismiss(); }, true);
  if (window.ResizeObserver) new ResizeObserver(() => placeFix()).observe($('#ask'));
  for (const id of ['#b-claude', '#ghosttip', '#crit']) { $(id).addEventListener('pointerdown', e => e.stopPropagation()); }
  $('#b-theme').onclick = () => setTheme(appEl.dataset.theme === 'light' ? 'dark' : 'light');
  $('#b-lib').onclick = () => openLibrary(); $('#b-sound').onclick = () => setSound(!SFX.on); setSound(SFX.on);
  ['#invite', '#readout'].forEach(q => $(q).addEventListener('pointerdown', e => e.stopPropagation()));
  $('#scope-mode').querySelectorAll('button').forEach(b => { b.onclick = () => setScope(b.dataset.m); });
  $('#scope-c').addEventListener('click', () => { if (isPhone()) setScope(S.scope === 'hist' ? 'wave' : 'hist'); });
  // drag-drop and paste
  let dragN = 0;
  window.addEventListener('dragenter', e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { dragN++; $('#drop').hidden = false; e.preventDefault(); } });
  window.addEventListener('dragover', e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  window.addEventListener('dragleave', () => { dragN = Math.max(0, dragN - 1); if (!dragN) $('#drop').hidden = true; });
  window.addEventListener('drop', e => { e.preventDefault(); dragN = 0; $('#drop').hidden = true; const dt = e.dataTransfer; if (!dt) return;
    // a dropped folder: read its entries now (they are only valid during the event), then walk them
    const dirs = [], loose = []; try { for (const it of [...(dt.items || [])]) { if (it.kind !== 'file') continue; const en = it.webkitGetAsEntry && it.webkitGetAsEntry(); if (en && en.isDirectory) dirs.push(en); else { const f = it.getAsFile && it.getAsFile(); if (f) loose.push(f); } } } catch (err) {}
    if (dirs.length) { if (!libVisible()) openLibrary(); linkDropped(dirs); if (loose.length) openFiles(loose, { ask: true }); return; }
    const f = loose.length ? loose : [...(dt.files || [])]; if (f.length) openFiles(f, { ask: true }); });
  window.addEventListener('paste', e => { const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) { const tx = e.clipboardData && e.clipboardData.getData('text'); if (tx) return; } const fs = e.clipboardData ? [...e.clipboardData.files].filter(f => /^image\//.test(f.type)) : []; if (fs.length) { e.preventDefault(); openFiles(fs, { ask: true }); } });
  // ask box
  const ai = $('#ask-in');
  ai.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); askClaude(ai.value); } if (e.key === 'Escape') { ai.blur(); if (S.claudeOpen) toggleClaude(false); } });
  ai.addEventListener('focus', () => { if (!askBusy) { $('#ask-sug').hidden = false; placeFix(); $('#ask-priv').hidden = false; $('#ask-priv').textContent = 'Asking sends your request and a small (768 px) copy of this edit to Claude. The full-size photo stays in this page.'; } });
  ai.addEventListener('blur', () => { setTimeout(() => { if (document.activeElement !== ai) { if (!askBusy) $('#ask-priv').hidden = true; } }, 120); });
  $('#ask-point').onclick = () => armPoint();
  document.addEventListener('pointerdown', e => { if ($('#ghosttip').hidden && ghostT) ghostArm(); }, true);   // any touch restarts the idle clock
  $('#ask-go').onclick = () => { if (askBusy && askCtl) askCtl.abort(); else askClaude(ai.value); };
  // layout changes
  const onResize = () => { layout(); S.pan = [0, 0]; if (S.zoom != null) clampPan(); invalidate(2); };
  if (window.ResizeObserver) new ResizeObserver(() => { invalidate(2); }).observe(viewEl);
  window.addEventListener('resize', onResize); phoneMQ.addEventListener ? phoneMQ.addEventListener('change', onResize) : phoneMQ.addListener(onResize);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(); });
  document.addEventListener('pointerdown', e => { const m = $('#menu'); if (m && !m.contains(e.target)) m.remove(); });
  if (GL) {
    E.onlost = () => { busy(true, 'The graphics context was lost. Restoring…', 0); };
    E.onrestored = () => {
      drawView.key = ''; for (const p of [mainPipe, thumbPipe]) { p.L0 = p.L1 = p.LDb = p.L2 = p.LMo = p.LMl = p.LB = p.bfin = p.before = p.S1 = p.S2 = p.dev = p.fin = null; p.G = []; p.D = []; p.B = []; p.Uc = []; p.w = p.h = 0; }
      uploaded = []; lutKey = ''; lastPipeKey = '';
      for (const img of S.imgs) { img.dbk = img.stp = img.imp = img.tmo = null; if (img.kind === 'demo') { const d = DEMO[img.key], s = 384 / Math.max(d.w, d.h); img.src = E.renderScene(img.key, d.fs, Math.round(d.w * s), Math.round(d.h * s), true); img.full = false; img.upgrading = false; } else img.src = E.sourceFrom(img.bitmap, img.w, img.h); }
      busy(false); invalidate(0); if (S.cur.kind === 'demo') upgradeDemo(S.cur);
    };
  }
}
function openMenu() {
  const old = $('#menu'); if (old) { old.remove(); return; }
  const m = el('div'); m.id = 'menu'; m.style.right = 'max(8px, env(safe-area-inset-right, 0px))'; m.style.top = '50px';
  const it = (ic, label, fn, id, off) => { const b = el('button'); b.type = 'button'; if (id) b.id = id; b.append(icon(ic), el('span', null, label)); if (off) b.disabled = true; b.onclick = () => { m.remove(); fn(); }; m.appendChild(b); return b; };
  const sep = () => m.appendChild(el('div', 'msep'));
  const ph = isPhone(), K = (b, k) => { if (!ph && b) b.appendChild(el('kbd', null, k)); };
  if (ph) it('export', 'Export', openExport);
  // the edits on this photo: copy, paste, reset, and the photo itself
  K(it('copy', 'Copy edits', () => copySettings(), 'm-copy', !S.cur), MODK + ' Shift C');
  K(it('paste', 'Paste edits', () => pasteSettings(), 'm-paste', !S.clipP || !S.cur), MODK + ' Shift V');
  it('reset', 'Reset edits', resetEdits, 'm-reset', !S.cur || !edited(S.cur));
  const del = it('trash', S.cur && S.cur.dbid ? 'Delete photo' : 'Remove photo', () => deletePhoto(), 'm-del', !S.cur || (!S.cur.dbid && S.imgs.length < 2)); del.classList.add('danger');
  sep();
  if (ph) {
    it('split', S.splitOn ? 'Hide before / after split' : 'Before / after split', () => setSplit(!S.splitOn)); it('clip', S.clip ? 'Hide clipping warnings' : 'Clipping warnings', () => setClip(S.clip ? 0 : 3));
    it('one', S.zoom == null ? 'Zoom to 100%' : 'Zoom to fit', () => S.zoom == null ? zoom100() : zoomFit());
  }
  it('sound', SFX.on ? 'Sound off' : 'Sound on', () => setSound(!SFX.on));
  it('contrast', appEl.dataset.theme === 'light' ? 'Dark theme' : 'Light theme', () => setTheme(appEl.dataset.theme === 'light' ? 'dark' : 'light'));
  it('link', 'Share the recipe', openShare); if (window.__vignetteRelay) it('sparkle', 'Agent relay', openRelay, 'm-relay'); if (!ph) it('keys', 'Keyboard shortcuts', openKeys); it('info', 'About', openAbout);
  appEl.appendChild(m);
}
function setTheme(t) { appEl.dataset.theme = t === 'light' ? 'light' : 'dark'; store.set('theme', appEl.dataset.theme); const b = $('#b-theme'); if (b) b.classList.toggle('on', t === 'light'); document.querySelectorAll('#simple .dialw').forEach(d => d.draw && d.draw()); schedule(); }
function boot() {
  setTheme(store.get('theme', 'dark'));
  buildLeft(); buildDevelop(); buildMasks(); buildLayers(); buildGeo(); buildFrameSection(); buildTabs(); buildSimple(); wire();
  setMode(store.get('mode', isPhone() ? 'simple' : 'pro'), true);
  if (!GL) { document.querySelectorAll('[data-gl]').forEach(e => { e.hidden = true; }); appEl.querySelectorAll('#g-tools [data-tool="brush"],#g-tools [data-tool="linear"],#g-tools [data-tool="radial"],#b-clip,#b-one').forEach(b => { b.hidden = true; }); }
  const tb = performance.now();
  // the three sample photographs decode first (a few tens of ms); the procedural scenes are only a fallback and a test fixture
  let fromHash = false; const h = location.hash;
  layout(); renderPresets();
  const ready = addSamples().then(n => { if (!n) addDemo('ridge', false); }, () => addDemo('ridge', false)).then(() => {
    const first = S.imgs.find(i => i.key === (isPhone() ? 'portrait' : 'skyline')) || S.imgs[0];
    selectImage(first); renderStrip();
    if (h && /^#r[0-9u]-/.test(h)) fromHash = applyCode(h, true);
    if (h && /^#p-/.test(h)) { importPresetCode(h); fromHash = true; }
    if (fromHash && !/^#p-/.test(h)) hint('Opened from a shared recipe', 4000);
    else if (S.cur && S.cur.kind === 'demo') startIntro();
    $('#b-claude').hidden = false; syncClaudeUI();
    return libBoot().then(n => { if (!n && !S.lib.length && !store.get('inviteOff', false) && !fromHash && S.cur && (S.cur.kind === 'sample' || S.cur.kind === 'demo')) showInvite(); }, e => { console.warn(e); });
  });
  LIB.ready = ready;
  if (!GL) toast('This browser has no WebGL2: running the reduced canvas pipeline', 4200);
  // capabilities arrive later, or never; the page is complete without them
  const cl = window.claude;
  if (cl && typeof cl.use === 'function') {
    try { cl.use('sample').then(s => { if (s && !S.sample) { S.sample = s; showAsk(true); } }, () => {}); } catch (e) {}
    try { cl.use('downloads').then(d => { if (d && !S.downloads) S.downloads = d; }, () => {}); } catch (e) {}
  }
}
boot();
window.__bootMs = performance.now();
// ---- test hooks: inert unless a test calls them -----------------------------------------------------------------
window.__app = {
  openInfo, fileFacts, exifSegment, printRange, printPeaks, printLevels, printTone, fixRecipe, screenEst, screenFor, descreenRows, autoParams, developShow, threeVersions, findHorizon, healSource, readExif, autoLevel, blurBackground, exportReplay, canReplay, composePair, ruleVersions,
  S, get P() { return P; }, E, last: __last, DEF, subjectMask, skinMask, refineRaster, MASK_RES,
  lib: () => S.lib, libReady: () => LIB.ready, openLibrary, closeLibrary, libOpen, libSetMeta, applySync, matchLook, makeZip, crc32, libVisible, LV, LIB, renderLibFoot, setLibSelecting, presetCode, importPresetCode, openCarousel, openStory, syncClaudeUI, selectByDescription, growRegion, lookTransfer, critique, applyReference, zoneStats,
  LOOKS, DEVELOP_KEYS, MOODS, openVibe, makeVibe, loadSavedLooks, claudeLooks, skyMaskRaw: () => skyMask(S.cur), skyMaskOf: o => skyMask(o), sourcePixels, refineRaster, skinMask, addDetected, applyEdge, refineSel, snapStroke, setOvMode, maskCover, placeRefined, rasterToGrid, selMask: () => selMask(), renderLibrary, libSave, folderSupport, addFolder, linkHandle, linkFiles, linkDropped, rescanRoot, syncRoot, FOLD, loadFolders, sidecarDialog, writeSidecar, listEntries, libOriginal, removeRoot, syncFolders, LV, openBatch, batchRules, batchValidate, batchPreview, batchApply, batchUndo, batchScope, LIBU, openCompare, openSurvey, focusSharp, sharpBadges, claudeCull, closeCmp, CVs: () => CV, openPalette, commands, fuzzy, copySettings, pasteSettings, pasteGroups, photoMenu, swapSample: async (key, b64) => { SAMPLE_SWAP[key] = b64; const i = S.imgs.findIndex(x => x.key === key), img = await addSample(key); if (i >= 0) { const was = S.imgs[i]; S.imgs[i] = img; if (S.cur === was) selectImage(img); } renderStrip(); return img.name; }, resetEdits, deletePhoto, pasteMany, resetMany, edited, setLibSelecting, renderLibFoot, focusSlider, openKeys, openSet, setPlanRule, setPlanClaude, setAccept, setExport, libCanvas, hideInvite, showInvite, setMode, setSTool, glideTo: i => glideTo(i, true), stripLooks, LOOK_AMT0, subjProbe: () => { const r = subjectMask(S.cur); const { w, h } = S.cur.proxy; return { cover: r.cover, ym: r.ym, w, h }; }, wipeStart, wipeEnd, targetStart, shimmer, lightUp, developIn: lightUp, frameLayout, composeFrame, addText, dial,
  mock(spec) { S.sample = mockSample(spec || {}); showAsk(true); if (!(spec && spec.closed)) { S.claudeOpen = true; syncAskPanel(); } askNoImg = askNoTools = false; askCool = 0; askRepairs = 0; return S.sample.rec; },
  mockDownloads(spec) { const saved = []; S.downloads = { save: async req => { if (spec && spec.fail) throw { code: spec.fail, message: 'mock' }; saved.push({ filename: req.filename, size: req.data.size, type: req.data.type }); return { status: 'saved' }; } }; return saved; },
  setDrawerState: setDrawer, ask: t => askClaude(t), toggleClaude, syncAskPanel, stop: () => askCtl && askCtl.abort(), askBusy: () => askBusy,
  set(k, v) { P[k] = v; syncAll(); invalidate(0); commit(k + ' ' + v); }, commit, setTool, addMask, undo, redo, runAuto, applyCode, recipeCode, selectImage: i => selectImage(S.imgs[i]),
  renderExport, openFiles, raw: () => RAW, formats: () => FMT, decodeOriginal, decodeRaw, embeddedJpegs, readSource: (img, w, h) => E.readSource(img.src, w, h), fitRawCurve, rawSrcRead: (H, w, h) => { const s = E.sourceFromRaw(H.data, H.w, H.h, H.curve, H.range, w, h, H.orient); const px = E.readSource(s, w, h); E.freeTex(s.tex); return px; }, autoParams, skyMask, subjectMask, viewRect, previewSize: () => previewSize(), setZoom, zoom100, zoomFit,
  pixel(u, v) { if (!GL) { if (!r2d) return null; const c = r2d.after; return [...c.getContext('2d', { willReadFrequently: true }).getImageData(Math.floor(u * (c.width - 1)), Math.floor(v * (c.height - 1)), 1, 1).data]; } const p = mainPipe, gl = E.gl, px = new Uint8Array(4); E.bind(p.fin); gl.readPixels(Math.floor(u * (p.w - 1)), Math.floor(v * (p.h - 1)), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return [...px]; },
  idle() { return new Promise(res => { const t = () => { if (dirtyStage >= 3 && !tweens.length && !thumbJobs.length && !S.cur.upgrading && !raf) res(true); else setTimeout(t, 60); }; t(); }); },
  intro() { startIntro(); },
  force(m) { if (m) store.set('force', m); else store.del('force'); },
  exportTile(n) { EXPORT_TILE = n; },
  compareBase, splitFrames: () => snapPipe && snapPipe.fin && mainPipe.fin ? { w: mainPipe.w, h: mainPipe.h, left: E.readFinal(snapPipe), right: E.readFinal(mainPipe), lw: snapPipe.w, lh: snapPipe.h } : null,
  openExport, applyTemplate, TPL, claudeLooks,
  addDemos() { if (!GL) return; for (const k of DEMO_ORDER) if (!S.imgs.some(i => i.key === k)) addDemo(k, true); renderStrip(); }
};
// ---- agent hooks: what agent/vignette-webmcp.js needs to offer the editor's tools to any AI agent over WebMCP ------
window.__vignetteAgent = {
  tools: log => showTools(makeTools(log || (() => {}))),   // the same tools the in-app Claude uses
  state: () => stateForClaude(),
  current: () => S.cur ? { name: S.cur.name, width: S.cur.w, height: S.cur.h, history_step: S.cur.hi, webgl2: !!GL } : null,
  open: files => openFiles(files).then(() => {}),
  // files: File or Blob objects, or { name, get: async () => blob } to read each original only when it is decoded
  stack: (files, o) => stackPhotos([...files].map(f => typeof f.get === 'function' ? { name: String(f.name || 'Photo').replace(/\.[a-z0-9]+$/i, ''), get: f.get } : { name: String(f.name || 'Photo').replace(/\.[a-z0-9]+$/i, ''), blob: f }), o),   // the stacked photo opens; resolves { report, skipped, photo }
  // a picture as a new image layer over the current photo; o: { preset, blend, opacity, mask, name }. Resolves the layer's state
  layerPresets: () => VL.PRESETS.map(p => ({ id: p.id, name: p.name, tip: p.tip })), layerBlends: () => VL.BLENDS.map(b => b[0]),
  addLayer: (file, o) => addLayer(file, o).then(L => L ? stateForClaude().layers.find(l => l.index === P.layers.indexOf(L)) : null),
  preview: long => renditionBlob(long),
  render: o => renderExport(o),
  ready: () => LIB.ready,
  setInstant(on) { reduceMotion = !!on || REDUCE_MOTION0; },
  // the Before and After frames of the view as rendered (RGBA, w x h), for tests
  beforeAfter() { if (!GL || !mainPipe.fin) return null; renderMain(0); return { w: mainPipe.w, h: mainPipe.h, before: E.readBefore(mainPipe), after: E.readFinal(mainPipe) }; },
  // the snapshot compared in the split (its frame as rendered) and the current frame, for tests
  snapCompare() { if (!GL || !mainPipe.fin || !cmpSnapP()) return null; snapKey = ''; renderMain(0); return { w: mainPipe.w, h: mainPipe.h, snap: E.readFinal(snapPipe), after: E.readFinal(mainPipe), name: S.cmpSnap.snap.name }; }
};
})();
