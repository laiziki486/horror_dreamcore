// Offline GI light baker for the building modules.
// usage: bake scene.bin out.raw spp
#include <cstdio>
#include <cstdlib>
#include <cmath>
#include <cstring>
#include <vector>
#include <thread>
#include <atomic>
#include <algorithm>
#include <cstdint>
struct V{float x,y,z;};
static inline V operator+(V a,V b){return{a.x+b.x,a.y+b.y,a.z+b.z};}
static inline V operator-(V a,V b){return{a.x-b.x,a.y-b.y,a.z-b.z};}
static inline V operator*(V a,float s){return{a.x*s,a.y*s,a.z*s};}
static inline float dot(V a,V b){return a.x*b.x+a.y*b.y+a.z*b.z;}
static inline V cross(V a,V b){return{a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x};}
static inline float len(V a){return sqrtf(dot(a,a));}
static inline V norm(V a){return a*(1.f/len(a));}
struct Quad{V o,u,v,n;float iu,iv,alb;V mn,mx,c;};
struct Light{V a,b;};
struct Node{V mn,mx;int l,r,first,count;};
struct Rng{uint64_t s;Rng(uint64_t k){s=k*0x9E3779B97F4A7C15ull+0x1234567;next();next();}uint32_t next(){s^=s<<13;s^=s>>7;s^=s<<17;return (uint32_t)(s>>32);}float f(){return (next()>>8)*(1.f/16777216.f);}};
struct Rect{float o[3],u[3],v[3];int x,y,w,h,corr;};
struct Scene{std::vector<Quad>q;std::vector<int>id;std::vector<Node>n;std::vector<Light>room,corr;std::vector<Rect>r;float x0,x1;int fade;};
static void bounds(Scene&s,int f,int c,V&mn,V&mx){mn={1e9,1e9,1e9};mx={-1e9,-1e9,-1e9};for(int i=f;i<f+c;i++){Quad&q=s.q[s.id[i]];mn.x=std::min(mn.x,q.mn.x);mn.y=std::min(mn.y,q.mn.y);mn.z=std::min(mn.z,q.mn.z);mx.x=std::max(mx.x,q.mx.x);mx.y=std::max(mx.y,q.mx.y);mx.z=std::max(mx.z,q.mx.z);}}
static float area(V a,V b){V d=b-a;return d.x*d.y+d.y*d.z+d.z*d.x;}
static float comp(V a,int k){return k==0?a.x:k==1?a.y:a.z;}
static int build(Scene&s,int f,int c){Node nd;bounds(s,f,c,nd.mn,nd.mx);nd.l=nd.r=-1;nd.first=f;nd.count=c;int me=s.n.size();s.n.push_back(nd);if(c<=3)return me;
 float best=1e30;int bax=-1,bpos=0;std::vector<float>R(c);
 for(int ax=0;ax<3;ax++){std::sort(s.id.begin()+f,s.id.begin()+f+c,[&](int a,int b){return comp(s.q[a].c,ax)<comp(s.q[b].c,ax);});
  V mn={1e9,1e9,1e9},mx={-1e9,-1e9,-1e9};auto gr=[&](Quad&q){mn.x=std::min(mn.x,q.mn.x);mn.y=std::min(mn.y,q.mn.y);mn.z=std::min(mn.z,q.mn.z);mx.x=std::max(mx.x,q.mx.x);mx.y=std::max(mx.y,q.mx.y);mx.z=std::max(mx.z,q.mx.z);};
  for(int i=c-1;i>0;i--){gr(s.q[s.id[f+i]]);R[i]=area(mn,mx)*(c-i);}
  mn={1e9,1e9,1e9};mx={-1e9,-1e9,-1e9};for(int i=1;i<c;i++){gr(s.q[s.id[f+i-1]]);float k=area(mn,mx)*i+R[i];if(k<best){best=k;bax=ax;bpos=i;}}}
 if(best>=area(nd.mn,nd.mx)*c*1.0f&&c<=6)return me;
 std::sort(s.id.begin()+f,s.id.begin()+f+c,[&](int a,int b){return comp(s.q[a].c,bax)<comp(s.q[b].c,bax);});
 int l=build(s,f,bpos),r=build(s,f+bpos,c-bpos);s.n[me].l=l;s.n[me].r=r;s.n[me].count=0;return me;}
static inline bool hitQ(const Quad&q,V o,V d,float&t){float dn=dot(q.n,d);if(fabsf(dn)<1e-7f)return false;float k=dot(q.o-o,q.n)/dn;if(k<=1e-4f||k>=t)return false;V p=o+d*k-q.o;float a=dot(p,q.u)*q.iu;if(a<0||a>1)return false;float b=dot(p,q.v)*q.iv;if(b<0||b>1)return false;t=k;return true;}
static int trace(const Scene&s,V o,V d,float&t,bool any){V inv={1.f/d.x,1.f/d.y,1.f/d.z};int st[64],sp=0;st[sp++]=0;int hit=-1;while(sp){const Node&n=s.n[st[--sp]];float ax=(n.mn.x-o.x)*inv.x,bx=(n.mx.x-o.x)*inv.x,ay=(n.mn.y-o.y)*inv.y,by=(n.mx.y-o.y)*inv.y,az=(n.mn.z-o.z)*inv.z,bz=(n.mx.z-o.z)*inv.z;float t0=std::max(std::max(std::min(ax,bx),std::min(ay,by)),std::min(az,bz)),t1=std::min(std::min(std::max(ax,bx),std::max(ay,by)),std::max(az,bz));if(!(t1>=std::max(t0-1e-5f,0.f)&&t0<t))continue;
  if(n.l<0){for(int i=n.first;i<n.first+n.count;i++)if(hitQ(s.q[s.id[i]],o,d,t)){hit=s.id[i];if(any)return hit;}}
  else{const Node&L=s.n[n.l];float cl=0,cr=0;V cL=(L.mn+L.mx)*.5f-o,cR=(s.n[n.r].mn+s.n[n.r].mx)*.5f-o;cl=dot(cL,d);cr=dot(cR,d);if(cl<cr){st[sp++]=n.r;st[sp++]=n.l;}else{st[sp++]=n.l;st[sp++]=n.r;}}}
 return hit;}
static float nee(const Scene&s,const std::vector<Light>&L,V p,V n,Rng&g){int m=L.size();if(!m)return 0;float w[16],W=0;for(int i=0;i<m;i++){V c=(L[i].a+L[i].b)*.5f-p;w[i]=1.f/(0.15f+dot(c,c));W+=w[i];}float r=g.f()*W;int k=0;while(k<m-1&&r>w[k]){r-=w[k];k++;}float pk=w[k]/W;V e=L[k].b-L[k].a;float l=len(e);V x=L[k].a+e*g.f();
  // small radial jitter for the tube thickness
  x.y+=(g.f()-.5f)*.024f;x.z+=(g.f()-.5f)*.024f;V d=x-p;float d2=dot(d,d),dl=sqrtf(d2);d=d*(1.f/dl);float cs=dot(n,d);if(cs<=0)return 0;float ca=dot(d,e)/l;float sn=sqrtf(std::max(0.f,1-ca*ca));float t=dl-0.004f;if(trace(s,p,d,t,true)>=0)return 0;return l*sn*cs/std::max(d2,1e-3f)/pk;}
static V cosdir(V n,Rng&g){float a=6.2831853f*g.f(),u=g.f(),r=sqrtf(u);V t=fabsf(n.y)<.9f?norm(cross({0,1,0},n)):norm(cross({1,0,0},n)),b=cross(n,t);return norm(t*(r*cosf(a))+b*(r*sinf(a))+n*sqrtf(std::max(1e-6f,1-u)));}
int main(int c,char**v){FILE*f=fopen(v[1],"rb");int spp=atoi(v[3]);int hdr[2];fread(hdr,4,2,f);int NM=hdr[0],SZ=hdr[1];FILE*out=fopen(v[2],"wb");
 for(int m=0;m<NM;m++){Scene s;int h[5];fread(h,4,5,f);float xr[2];fread(xr,4,2,f);s.x0=xr[0];s.x1=xr[1];s.fade=h[4];
  for(int i=0;i<h[0];i++){float a[10];fread(a,4,10,f);Quad q;q.o={a[0],a[1],a[2]};q.u={a[3],a[4],a[5]};q.v={a[6],a[7],a[8]};q.alb=a[9];q.n=norm(cross(q.u,q.v));q.iu=1.f/dot(q.u,q.u);q.iv=1.f/dot(q.v,q.v);V p[4]={q.o,q.o+q.u,q.o+q.v,q.o+q.u+q.v};q.mn=q.mx=p[0];for(V k:p){q.mn={std::min(q.mn.x,k.x),std::min(q.mn.y,k.y),std::min(q.mn.z,k.z)};q.mx={std::max(q.mx.x,k.x),std::max(q.mx.y,k.y),std::max(q.mx.z,k.z)};}q.mn=q.mn-V{1e-4,1e-4,1e-4};q.mx=q.mx+V{1e-4,1e-4,1e-4};q.c=(q.mn+q.mx)*.5f;s.q.push_back(q);s.id.push_back(i);}
  auto rl=[&](int n,std::vector<Light>&L){for(int i=0;i<n;i++){float a[6];fread(a,4,6,f);L.push_back({{a[0],a[1],a[2]},{a[3],a[4],a[5]}});}};rl(h[1],s.room);rl(h[2],s.corr);
  for(int i=0;i<h[3];i++){Rect r;fread(&r,sizeof(Rect),1,f);s.r.push_back(r);}
  build(s,0,s.q.size());
  std::vector<float>img(SZ*SZ*4,0.f);std::vector<uint8_t>ok(SZ*SZ,0);
  struct J{int r,j;};std::vector<J>jobs;for(int i=0;i<(int)s.r.size();i++)for(int j=0;j<s.r[i].h;j++)jobs.push_back({i,j});std::atomic<int>nx(0);
  auto work=[&](){for(;;){int k=nx++;if(k>=(int)jobs.size())break;Rect&r=s.r[jobs[k].r];int j=jobs[k].j;V o={r.o[0],r.o[1],r.o[2]},u={r.u[0],r.u[1],r.u[2]},w={r.v[0],r.v[1],r.v[2]};V n=norm(cross(u,w));
    for(int i=0;i<r.w;i++){Rng g((uint64_t)(m+1)*1000003ull+(uint64_t)(r.y+j)*SZ+r.x+i);double d=0,in=0,co=0,ao=0;int bad=0;int N=spp;
     for(int q=0;q<N;q++){V p=o+u*((i+g.f())/r.w)+w*((j+g.f())/r.h)+n*0.0006f;d+=nee(s,s.room,p,n,g);co+=nee(s,s.corr,p,n,g);float T=1;V pp=p,nn=n;
      for(int b=0;b<8;b++){V dir=cosdir(nn,g);float t=1e9;int hq=trace(s,pp,dir,t,false);if(b==0)ao+=hq<0?1:std::min(1.f,t/0.55f);if(hq<0)break;const Quad&Q=s.q[hq];if(dot(Q.n,dir)>0){if(b==0)bad++;break;}T*=Q.alb;if(b>2){if(g.f()>.7f)break;T/=.7f;}pp=pp+dir*t+Q.n*0.0006f;nn=Q.n;in+=T*std::min(3.5f,nee(s,s.room,pp,nn,g));co+=T*std::min(3.5f,nee(s,s.corr,pp,nn,g));}}
     int id=((r.y+j)*SZ+r.x+i);float*O=&img[id*4];float fd=1;if(r.corr&&s.fade){float x=o.x+u.x*((i+.5f)/r.w)+w.x*((j+.5f)/r.h);float e=std::min(x-s.x0,s.x1-x)/0.7f;e=std::min(1.f,std::max(0.f,e));fd=e*e*(3-2*e);}
     int good=N-bad;if(bad<N*0.45){ok[id]=1;float sc=1.f/N;O[0]=d*sc*fd;O[1]=in/std::max(1,good)*fd;O[2]=co*sc;O[3]=ao*sc;}}}};
  std::thread A(work),B(work);A.join();B.join();
  // fill invalid texels inside each rect, light denoise, then pad
  std::vector<int>own(SZ*SZ,-1);for(int i=0;i<(int)s.r.size();i++){Rect&r=s.r[i];for(int y=0;y<r.h;y++)for(int x=0;x<r.w;x++)own[(r.y+y)*SZ+r.x+x]=i;}
  for(int it=0;it<64;it++){int ch=0;auto ok2=ok;for(int y=0;y<SZ;y++)for(int x=0;x<SZ;x++){int id=y*SZ+x;if(own[id]<0||ok[id])continue;float a[4]={0,0,0,0};int cn=0;const int dx[4]={1,-1,0,0},dy[4]={0,0,1,-1};for(int k=0;k<4;k++){int X=x+dx[k],Y=y+dy[k];if(X<0||Y<0||X>=SZ||Y>=SZ)continue;int j=Y*SZ+X;if(own[j]==own[id]&&ok[j]){for(int q=0;q<4;q++)a[q]+=img[j*4+q];cn++;}}if(cn){for(int q=0;q<4;q++)img[id*4+q]=a[q]/cn;ok2[id]=1;ch=1;}}ok=ok2;if(!ch)break;}
  // 3x3 median rejects the last fireflies of the indirect channels
  {auto src=img;for(int y=1;y<SZ-1;y++)for(int x=1;x<SZ-1;x++){int id=y*SZ+x;if(own[id]<0)continue;for(int q=1;q<3;q++){float a[9];int n=0;for(int b=-1;b<=1;b++)for(int c=-1;c<=1;c++){int j=id+b*SZ+c;if(own[j]==own[id])a[n++]=src[j*4+q];}std::sort(a,a+n);float m=a[n/2],v=src[id*4+q];if(v>m*1.18f+0.002f)img[id*4+q]=m;}}}
  for(int pass=0;pass<4;pass++){auto src=img;for(int y=0;y<SZ;y++)for(int x=0;x<SZ;x++){int id=y*SZ+x;if(own[id]<0)continue;for(int q=0;q<4;q++){float c0=src[id*4+q],S=0,W=0;for(int b=-2;b<=2;b++)for(int a=-2;a<=2;a++){int X=x+a,Y=y+b;if(X<0||Y<0||X>=SZ||Y>=SZ)continue;int j=Y*SZ+X;if(own[j]!=own[id])continue;float vv=src[j*4+q];float rel=(vv-c0)/((q==0?0.05f:0.10f)*(c0+vv)+0.004f);float wt=expf(-(a*a+b*b)*.3f-rel*rel*.5f);S+=wt*vv;W+=wt;}img[id*4+q]=S/W;}}}
  for(int it=0;it<2;it++){auto src=img;auto o2=own;for(int y=0;y<SZ;y++)for(int x=0;x<SZ;x++){int id=y*SZ+x;if(own[id]>=0)continue;for(int k=0;k<8;k++){static const int dx[8]={1,-1,0,0,1,1,-1,-1},dy[8]={0,0,1,-1,1,-1,1,-1};int X=x+dx[k],Y=y+dy[k];if(X<0||Y<0||X>=SZ||Y>=SZ)continue;int j=Y*SZ+X;if(own[j]>=0){for(int q=0;q<4;q++)img[id*4+q]=src[j*4+q];o2[id]=own[j];break;}}}own=o2;}
  const float MX[4]={4.f,2.f,3.f,1.f};Rng g(77+m);std::vector<uint8_t>u8(SZ*SZ*4);for(int i=0;i<SZ*SZ;i++)for(int q=0;q<4;q++){float e=sqrtf(std::min(1.f,std::max(0.f,img[i*4+q]/MX[q])))*255.f;u8[i*4+q]=(uint8_t)std::min(255.f,own[i]<0?0.f:floorf(e+g.f()));}
  fwrite(u8.data(),1,u8.size(),out);fflush(out);
  double mr=0,mi=0,mc=0;int cn=0;for(int i=0;i<SZ*SZ;i++)if(own[i]>=0){mr+=img[i*4];mi+=img[i*4+1];mc+=img[i*4+2];cn++;}printf("module %d quads %zu rects %zu fill %.2f  mean direct %.3f indirect %.3f corr %.3f\n",m,s.q.size(),s.r.size(),cn/(float)(SZ*SZ),mr/cn,mi/cn,mc/cn);fflush(stdout);}
 fclose(out);}
