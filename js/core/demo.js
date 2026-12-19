// Built-in photographs (docs/es-modules-migration.md, step 1.4). No dependencies.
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
export const DEMO = {};
// --- 1. Ridge at first light ------------------------------------------------
DEMO.ridge = {
  name: 'Lake, first light',
  w: 2400,
  h: 1600,
  cost: 30,
  fs:
    DEMO_COMMON +
    `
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
}`,
};

// --- 2. Shop mannequin by a window --------------------------------------------
DEMO.bust = {
  name: 'Mannequin, against the window',
  w: 1600,
  h: 2000,
  cost: 14,
  fs:
    DEMO_COMMON +
    `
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
}`,
};

// --- 4. Citrus, north light ----------------------------------------------------
DEMO.still = {
  name: 'Citrus, north light',
  w: 2100,
  h: 1500,
  cost: 18,
  fs:
    DEMO_COMMON +
    `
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
}`,
};
export const DEMO_ORDER = ['ridge', 'bust', 'still'];
