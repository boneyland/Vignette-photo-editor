// GLSL sources for the GPU engine (docs/es-modules-migration.md, step 1.3). Pure data.
import { MAXM, LUT_N, FILM_W, PIVOT } from '../core/constants.js';

export const GLSL_COMMON = `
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
export const VS = `#version 300 es
layout(location=0) in vec2 aPos; out vec2 vUv;
void main(){vUv=aPos*.5+.5;gl_Position=vec4(aPos,0.,1.);}`;
export const VS_VIEW = `#version 300 es
layout(location=0) in vec2 aPos; out vec2 vUv;
void main(){vec2 q=aPos*.5+.5;vUv=vec2(q.x,1.-q.y);gl_Position=vec4(aPos,0.,1.);}`;

export const FS_GEOM = `
uniform sampler2D uSrc,uAlpha; uniform float uHasA; uniform mat3 uH; uniform float uCA; uniform vec4 uTile; uniform vec4 uLens; uniform float uOutAsp;
uniform int uNS; uniform vec4 uSP[48],uSS[48]; uniform float uSA;
vec2 suv(vec2 uv){vec3 p=uH*vec3(uv,1.);return p.xy/p.z;}
// heal spots: inside a spot the pixels come from a nearby patch, tone-matched, with a soft edge
vec3 src(vec2 s){ vec3 c=texture(uSrc,s).rgb;
  for(int i=0;i<48;i++){ if(i>=uNS)break; vec4 a=uSP[i]; float d=length((s-a.xy)*vec2(uSA,1.))/a.z;
    if(d<1.){ vec3 q=texture(uSrc,s+uSS[i].xy).rgb; c=uSS[i].z>.5 ? mix(c,q,smoothstep(1.,.78,d)) : mix(c,q*a.w,smoothstep(1.,.45,d)); } }   // clone copies as is, with a firm edge; heal matches tone
  return c; }
// lens: x = distortion (+ barrel correction / - pincushion), y = vignette correction, z = purple defringe, w = green defringe
vec2 lensUv(vec2 t){ if(uLens.x==0.) return t; vec2 g=uTile.xy+t*uTile.zw; vec2 d=(g-.5)*vec2(uOutAsp,1.); float r2=dot(d,d)/(.25*(uOutAsp*uOutAsp+1.));
  if(uLens.x>0.) r2=min(r2,1./(.54*uLens.x));   // the frame ends at 1; far outside a crop (E.lift) the curve would turn back there and mirror the photo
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
  o=vec4(ST(c*inside),inside*(uHasA>.5?texture(uAlpha,s).r:1.));   // alpha: how much of the picture covers this pixel (a transparent original)
}`;
// edge-preserving denoise: joint bilateral on luma, wider chroma smoothing
export const FS_NR = `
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
export const FS_DEBAND = `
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
export const FS_CNR = `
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
export const FS_DEBLOCK = `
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
export const FS_SRCFIX = `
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
export const FS_MOIRE = `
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
export const GLSL_ENCU = `
vec3 encU(vec3 c){c=max(c,0.);return mix(c*12.92,1.055*pow(c,vec3(1./2.4))-0.055,step(0.0031308,c));}
vec3 decU(vec3 c){return mix(c/12.92,pow((max(c,0.)+0.055)/1.055,vec3(2.4)),step(0.04045,c));}
`;
export const STRIPE_TILE = 512;
export const FS_STRIPE_EST =
  GLSL_ENCU +
  `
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
export const FS_STRIPE_APPLY =
  GLSL_ENCU +
  `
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
export const LLF_K = 12;
export const GLSL_LLF = `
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
export const FS_LLF_DOWN0 =
  GLSL_LLF +
  `
uniform sampler2D uSrc; uniform ivec2 uS; uniform int uMode,uJ0;
void main(){ ivec2 c=ivec2(gl_FragCoord.xy)*2; float g=0.; vec4 r=vec4(0.);
  for(int y=-1;y<=2;y++) for(int x=-1;x<=2;x++){ float w=wd(x)*wd(y)/64., n=nrm(tf(uSrc,c+ivec2(x,y),uS).rgb); g+=w*n;
    if(uMode==1) r+=w*vec4(rmp(n,lev(uJ0)),rmp(n,lev(uJ0+1)),rmp(n,lev(uJ0+2)),rmp(n,lev(uJ0+3))); }
  o=uMode==1?r-g:vec4(g,0.,0.,1.); }`;
// the next level down of any pyramid (the R pyramids reduce like the input's: G[I] is linear in I)
export const FS_LLF_DOWN =
  GLSL_LLF +
  `
uniform sampler2D uT; uniform ivec2 uS;
void main(){ ivec2 c=ivec2(gl_FragCoord.xy)*2; vec4 s=vec4(0.);
  for(int y=-1;y<=2;y++) for(int x=-1;x<=2;x++) s+=wd(x)*wd(y)*tf(uT,c+ivec2(x,y),uS);
  o=s/64.; }`;
// the coarsest level: the residual, its spread around the mean compressed by uBres
export const FS_LLF_TOP =
  GLSL_LLF +
  `
uniform sampler2D uG; uniform float uBres,uMean;
void main(){ o=vec4((uBres-1.)*(texelFetch(uG,ivec2(gl_FragCoord.xy),0).r-uMean),0.,0.,1.); }`;
// one level of the collapse: D = up(D coarser) + the interpolated Laplacian coefficient of the remapped levels
export const FS_LLF_COLLAPSE =
  GLSL_LLF +
  `
uniform sampler2D uR0,uR1,uR2,uQ0,uQ1,uQ2,uG,uD; uniform ivec2 uS,uSc;
void main(){ ivec2 p=ivec2(gl_FragCoord.xy); vec2 pf=vec2(p); float t=texelFetch(uG,p,0).r*float(K-1);
  vec4 j=vec4(0.,1.,2.,3.), w0=max(1.-abs(t-j),0.), w1=max(1.-abs(t-j-4.),0.), w2=max(1.-abs(t-j-8.),0.);
  float c=dot(w0,texelFetch(uR0,p,0)-upc(uQ0,uSc,pf))+dot(w1,texelFetch(uR1,p,0)-upc(uQ1,uSc,pf))+dot(w2,texelFetch(uR2,p,0)-upc(uQ2,uSc,pf));
  o=vec4(upc(uD,uSc,pf).r+c,0.,0.,1.); }`;
// full size: the finest coefficients from the pixel itself, then the S-curves and colour
export const FS_LLF_OUT =
  GLSL_LLF +
  `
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
export const FS_GAUSS = `
uniform sampler2D uT; uniform vec2 uDir; uniform float uSig; uniform float uFirst;
void main(){
  float acc=0., ws=0.; int R=int(min(ceil(uSig*2.6),18.)); float k=-.5/(uSig*uSig);
  for(int i=-18;i<=18;i++){ if(i<-R||i>R) continue; float fi=float(i); float w=exp(fi*fi*k); vec4 v=rd(uT,vUv+uDir*fi); acc+=(uFirst>.5?luma(v.rgb):v.r)*w; ws+=w; }
  float y=acc/ws; o=vec4(ST(vec3(y)),1.);
}`;
export const FS_DOWN = `
uniform sampler2D uT; uniform vec2 uPx;
void main(){
  vec3 s=rd(uT,vUv).rgb*4.;
  s+=rd(uT,vUv+uPx).rgb+rd(uT,vUv-uPx).rgb+rd(uT,vUv+vec2(uPx.x,-uPx.y)).rgb+rd(uT,vUv+vec2(-uPx.x,uPx.y)).rgb;
  o=vec4(ST(s/8.),1.);
}`;
export const FS_BRIGHT = `
uniform sampler2D uT; uniform vec2 uPx;
void main(){
  vec3 s=rd(uT,vUv+uPx*.5).rgb+rd(uT,vUv-uPx*.5).rgb+rd(uT,vUv+vec2(uPx.x,-uPx.y)*.5).rgb+rd(uT,vUv+vec2(-uPx.x,uPx.y)*.5).rgb;
  s*=.25; float l=max(s.r,max(s.g,s.b));
  float k=smoothstep(0.55,1.0,l);
  o=vec4(ST(s*k*k),1.);
}`;
export const FS_UP = `
uniform sampler2D uT; uniform sampler2D uAdd; uniform vec2 uPx; uniform float uMix;
void main(){ vec3 a=tent(uT,vUv,uPx); vec3 b=rd(uAdd,vUv).rgb; o=vec4(ST(mix(b,a,uMix)),1.); }`;

// shared by the develop pass and the cut-out pass: a colour in OKLab, and one mask's weight at a source position
// (uniforms uMaskTex, uAreaTex, uSrcAspect, uMA, uMB, uMC)
const GLSL_OKLAB = `vec3 oklab(vec3 c){
  float l=0.4122214708*c.r+0.5363325363*c.g+0.0514459929*c.b;
  float m=0.2119034982*c.r+0.6806995451*c.g+0.1073969566*c.b;
  float s=0.0883024619*c.r+0.2817188376*c.g+0.6299787005*c.b;
  l=pow(max(l,0.),1./3.);m=pow(max(m,0.),1./3.);s=pow(max(s,0.),1./3.);
  return vec3(0.2104542553*l+0.7936177850*m-0.0040720468*s,1.9779984951*l-2.4285922050*m+0.4505937099*s,0.0259040371*l+0.7827717662*m-0.8086757660*s);
}
`;
const GLSL_MASKW = `float maskW(int i,vec2 s,vec3 lab,float lg){
  vec4 a=uMA[i],b=uMB[i],c=uMC[i]; int ty=int(a.x+.5); float w=0.; vec2 asp=vec2(uSrcAspect,1.); vec2 p=s*asp;
  if(ty==1){ w=texture(uMaskTex,vec3(s,a.y)).r; w*=step(0.,s.x)*step(s.x,1.)*step(0.,s.y)*step(s.y,1.); }
  else if(ty==2){ vec2 p0=b.xy*asp,p1=b.zw*asp; vec2 d=p1-p0; float t=dot(p-p0,d)/max(dot(d,d),1e-7); w=1.-smoothstep(0.,1.,t); }
  else if(ty==3){ vec2 q=p-b.xy*asp; float cs=cos(c.x),sn=sin(c.x); q=vec2(cs*q.x+sn*q.y,-sn*q.x+cs*q.y)/max(b.zw,vec2(1e-4)); w=1.-smoothstep(1.-clamp(c.y,0.01,1.),1.,length(q)); }
  else if(ty==4){ w=smoothstep(b.x-b.z-1e-4,b.x,lg)*(1.-smoothstep(b.y,b.y+b.z+1e-4,lg)); }
  else if(ty==5){ float d=length((lab-b.xyz)*vec3(.6,1.,1.)); w=1.-smoothstep(c.x*.55,c.x,d); }
  else if(ty==6){ w=texture(uAreaTex,vec3(vUv,a.y)).r; w*=step(0.,s.x)*step(s.x,1.)*step(0.,s.y)*step(s.y,1.); }   // a drawn selection, made for this very frame (gpu/area.js)
  if(a.z>.5) w=1.-w;
  return w*a.w;
}
`;

// "Make transparent": the geometry pass again, its alpha less what the mask groups marked for it (uM5.y of a group's first
// mask) select. The colours stay whole, straight rather than matted on black: the layers and the develop see the photo as
// it was, so no dark or light rim forms along the cut, and the finish pass mats the finished colours by this alpha.
// A group marked 2 is being copied to a layer (E.lift): only what it selects is left, of what the other groups leave.
// The unlocked Background is here too: its tone (uTone, a layer's arithmetic in js/layers.js, but up to uTop, so a RAW keeps what is
// above white) and its opacity. The masks measure the photo without them
export const FS_CUT = `
uniform sampler2D uBase,uBf; uniform sampler2DArray uMaskTex,uAreaTex; uniform vec2 uPxF; uniform mat3 uH; uniform float uSrcAspect,uHasA,uOpac,uTop; uniform vec3 uTone;
uniform int uNM; uniform vec4 uMA[${MAXM}],uMB[${MAXM}],uMC[${MAXM}],uM5[${MAXM}];
vec2 suv(vec2 uv){vec3 p=uH*vec3(uv,1.);return p.xy/p.z;}
${GLSL_OKLAB}${GLSL_MASKW}vec3 enc(vec3 c){return mix(c*12.92,1.055*pow(c,vec3(1./2.4))-.055,step(.0031308,c));}   // toSRGB(), past white as well
vec3 tone(vec3 c){ vec3 S=enc(clamp(c*exp2(uTone.x),0.,uTop)); float top=enc(vec3(uTop)).x;
  S=clamp((S-.5)*(1.+uTone.y)+.5,0.,top); return toLin(clamp(mix(vec3(dot(S,vec3(.3,.59,.11))),S,1.+uTone.z),0.,top)); }
void main(){
  vec4 b=texture(uBase,vUv); vec3 bf=tent(uBf,vUv,uPxF); vec2 s=suv(vUv);
  vec3 lab=oklab(bf); float lg=pow(max(luma(bf),0.),1./2.2);
  float keep=1.,lift=1.,gw=0.,on=0.;   // the groups as in the develop pass; each one cuts from what the ones before it left
  for(int i=0;i<${MAXM};i++){ if(i>=uNM)break; float w=maskW(i,s,lab,lg); int op=int(uMC[i].w+.5);
    if(op==0||i==0){ if(on>1.5) lift=gw; else keep*=1.-gw*on; gw=w; on=uM5[i].y; }
    else if(op==1) gw=max(gw,w); else if(op==2) gw*=1.-w; else gw*=w; }
  if(on>1.5) lift=gw; else keep*=1.-gw*on;
  if(uHasA>.5&&b.a>0.&&b.a<1.) b.rgb=ST(toLin(min(toSRGB(LD(b.rgb))/b.a,1.)));   // a transparent original comes matted on black; at most white, as a lens or heal shift can put a bright colour on a nearly clear pixel
  if(uTone!=vec3(0.)) b.rgb=ST(tone(LD(b.rgb)));
  o=vec4(b.rgb,b.a*clamp(keep,0.,1.)*clamp(lift,0.,1.)*uOpac);
}`;

export const FS_DEV = `
uniform sampler2D uBase,uBf,uBm,uBc,uLut,uSharpB,uTrans,uMoT; uniform sampler2DArray uMaskTex,uAreaTex; uniform vec2 uSharpD; uniform float uHasT,uCut;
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
${GLSL_OKLAB}vec3 unoklab(vec3 c){
  float l=c.x+0.3963377774*c.y+0.2158037573*c.z;
  float m=c.x-0.1055613458*c.y-0.0638541728*c.z;
  float s=c.x-0.0894841775*c.y-1.2914855480*c.z;
  l=l*l*l;m=m*m*m;s=s*s*s;
  return vec3(4.0767416621*l-3.3077115913*m+0.2309699292*s,-1.2684380046*l+2.6097574011*m-0.3413193965*s,-0.0041960863*l-0.7034186147*m+1.7076147010*s);
}
vec3 wbGain(float t,float ti){vec3 g=vec3(exp2(.5*t),exp2(-.5*ti),exp2(-.7*t));return g/dot(g,LW);}
vec2 suv(vec2 uv){vec3 p=uH*vec3(uv,1.);return p.xy/p.z;}
${GLSL_MASKW}const float HC[8]=float[8](28.,58.,100.,142.,196.,256.,304.,340.);
void main(){
  vec4 base=rd(uBase,vUv); vec3 c=base.rgb;
  if(base.a<=0.&&uCut<.5){o=vec4(0.);return;}   // outside the picture, or fully transparent; a faint pixel is developed like any other, and so is one a mask made transparent (its neighbours may blur or sharpen against it)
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

export const FS_FIN = `
uniform sampler2D uDev,uBloom,uHal,uG0,uG1,uG2,uG3,uG4; uniform vec2 uPxD,uPxH; uniform vec2 uPG[5];
uniform vec4 uVig; uniform float uAspect; uniform vec3 uGrain; uniform vec2 uFull; uniform float uScale;
uniform vec2 uGlow; uniform float uOutSharp; uniform float uSeed; uniform float uDither; uniform vec4 uTile;
uniform sampler2D uCov; uniform float uCut; uniform vec4 uDust; uniform vec4 uLeak; uniform vec2 uDiff; uniform vec4 uTilt; uniform vec2 uMotion; uniform float uFxSeed;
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
  if(uCut>.5) g=clamp(g,0.,1.)*texture(uCov,vUv).a;   // a mask made part of it transparent: matted on black here, as a transparent original already is
  o=vec4(clamp(g,0.,1.),dv.a);
}`;

export const FS_VIEW = `
uniform sampler2D uAfter,uBefore,uAfter2,uLeft; uniform float uSplit; uniform float uClip; uniform float uOverlay; uniform float uDim; uniform float uProof;
uniform float uMixB; uniform vec4 uWipe; uniform float uAsp; uniform vec2 uDevIn; uniform float uShim; uniform vec3 uOvCol; uniform float uOvMode; uniform float uOvT;
uniform sampler2D uCovA,uCovB,uCovL; uniform vec3 uHasA;   // the coverage of After, Before and the left of the split; uHasA: which of them are transparent
// a transparent picture over grey checks, as image editors show it; its colours are matted on black, so they are divided back out
vec3 checks(vec3 c,float a){ vec3 k=vec3(mod(floor(gl_FragCoord.x/8.)+floor(gl_FragCoord.y/8.),2.)<1.?.8:.6);
  return mix(k,clamp(c/max(a,.004),0.,1.),a); }
void main(){
  vec2 uv=vUv; float dt=uDevIn.x;
  if(dt<1.){ float k=1.-dt; uv=.5+(uv-.5)*(1.-.012*k*k); }   // a slight settle of scale as the light comes up
  vec4 a=texture(uAfter,uv); vec3 c=a.rgb;
  if(uMixB>0.) c=mix(c,texture(uAfter2,uv).rgb,uMixB);
  if(uHasA.x>.5) c=checks(c,texture(uCovA,uv).a);
  bool isB=uv.x<uSplit;
  float wb=0., rim=0.; vec2 wn=vec2(0.);
  if(uWipe.z>0.){ vec2 d=(uv-uWipe.xy)*vec2(uAsp,1.); float r=length(d), an=atan(d.y,d.x);
    float e=uWipe.z*(1.+.055*sin(an*5.+uWipe.w*2.6)+.035*sin(an*9.-uWipe.w*3.9)+.02*sin(an*14.+uWipe.w*5.3));
    wb=1.-smoothstep(e-.003,e+.003,r); rim=exp(-pow((r-e)/.02,2.)); wn=r>0.?d/r:vec2(0.); }
  if(isB){ c=texture(uLeft,uv).rgb; if(uHasA.z>.5) c=checks(c,texture(uCovL,uv).a); }   // the left of the split: the Before frame, or a snapshot being compared
  else {
    if(wb>0.||rim>.01){ vec2 bu=uv-wn*rim*.012/vec2(uAsp,1.); vec3 bc=texture(uBefore,bu).rgb; if(uHasA.y>.5) bc=checks(bc,texture(uCovB,bu).a); c=mix(c,bc,wb); c*=1.-rim*.07; }   // a faint darkening at the edge of the pool, not a bright line across a face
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
export const FS_RAWDEV = `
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
export const FS_SRCDELTA = `
uniform sampler2D uSrc; uniform sampler2D uA; uniform sampler2D uB;
void main(){ ivec2 p=ivec2(gl_FragCoord.xy); o=vec4(ST(LD(texelFetch(uSrc,p,0).rgb)+texelFetch(uB,p,0).rgb-texelFetch(uA,p,0).rgb),1.); }`;
export const FS_COVA = `
uniform sampler2D uT;
void main(){ float a=texelFetch(uT,ivec2(gl_FragCoord.xy),0).a; o=vec4(a,a,a,1.); }`;
// a picture's straight colours times its alpha, in linear light: what a filtered layer texture must hold (E.premul)
export const FS_PREMUL = `
uniform sampler2D uT;
void main(){ vec4 c=texelFetch(uT,ivec2(gl_FragCoord.xy),0); o=vec4(c.rgb*c.a,c.a); }`;
export const FS_COPY = `
uniform sampler2D uT; uniform float uEnc; uniform sampler2D uCov; uniform float uHasA;
void main(){ vec4 c=texture(uT,vUv); if(uEnc>.5) c.rgb=toSRGB(c.rgb); else if(uEnc<-.5) c.rgb=toSRGB(LD(c.rgb));
  float a=1.; if(uHasA>.5){ a=texture(uCov,vUv).a; c.rgb=min(c.rgb/max(a,.004),1.); }   // the scopes: straight colours and the coverage
  o=vec4(c.rgb,a); }`;
