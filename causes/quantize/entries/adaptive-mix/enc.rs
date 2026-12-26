// Encoder: reads the blob of entry 24, writes the new one. See README.md.
#[path="codec.rs"] mod codec; use codec::*;
struct Enc { a: u32, b: u32, out: Vec<u8> }
impl Io for Enc { fn code(&mut self, bit: u32, p: u32) -> u32 {
  let m = self.a + (((self.b - self.a) as u64 * p as u64) >> 16) as u32;
  if bit != 0 { self.b = m } else { self.a = m + 1 }
  while (self.a ^ self.b) >> 24 == 0 { self.out.push((self.b >> 24) as u8); self.a <<= 8; self.b = self.b << 8 | 255; }
  bit } }
// Own reader of the published blob layout.
fn read(b: &[u8]) -> ([u32;16], [u32;COLS], Vec<i32>) {
  let u = |o: usize| b[o] as u32 | (b[o+1] as u32) << 8;
  let mut cent=[0;16]; for i in 1..16 { cent[i]=u(2*i-2) }
  let mut sc=[0;COLS]; for j in 0..COLS { sc[j]=u(30+2*j) }
  let mut o=30+2048;
  let band=|r:usize| (b[2078+r/4]>>(2*(r%4))&3) as usize; o+=768;
  let cl=|j:usize| { let bit=5*j; let p=2846+bit/8; ((b[p] as usize | (b[p+1] as usize)<<8)>>(bit%8))&31 }; o+=640;
  let map=o; o+=128;
  let mut cdf=vec![[0u32;33];48];
  for t in cdf.iter_mut() { for s in 0..32 { let mut f=b[o] as u32; o+=1; if f>=128 { f=(f&127)<<8|b[o] as u32; o+=1 } t[s+1]=t[s]+f } }
  println!("tables {} stream {}", o-map-128, b.len()-o);
  let (mut range, mut code)=(u32::MAX,0u32); let mut nx=||{let v=*b.get(o).unwrap_or(&0);o+=1;v as u32};
  for _ in 0..4 { code=code<<8|nx() }
  let mut q=vec![0i32;ROWS*COLS];
  let mut esc=0;
  for j in 0..COLS { let mut st=0usize; for r in 0..ROWS {
    let p=st&1; let t=&cdf[b[map+cl(j)*4+band(r)] as usize*2+p];
    let mut get=|t:Option<&[u32;33]>, tot:u32| -> u32 {
      let rr=range/tot; let v=(code/rr).min(tot-1);
      let (s,lo,hi)=match t {Some(t)=>{let s=(0..32).find(|&s|t[s+1]>v).unwrap();(s as u32,t[s],t[s+1])},None=>(v,v,v+1)};
      code-=lo*rr; let last=if t.is_some(){s==31}else{hi==tot}; range=if last{range-lo*rr}else{(hi-lo)*rr};
      while range<1<<24 {range<<=8;code=code<<8|nx()} s };
    let mut s=get(Some(t),4096); if s==31 { esc+=1; s=get(None,256); if s==255 {s=255+get(None,4096)} }
    let k=(s>>1) as i32 ^ -((s&1) as i32); q[r*COLS+j]=2*k+p as i32;
    st=(st>>1)^(if p!=0{0o515>>1}else{0})^(if k&1!=0{0o362>>1}else{0});
  }}
  println!("escapes {esc} max {}", q.iter().map(|x|x.abs()).max().unwrap());
  (cent,sc,q)
}
fn main(){ std::thread::Builder::new().stack_size(64<<20).spawn(||{
  let a:Vec<String>=std::env::args().collect(); let drop:u32=a[3].parse().unwrap();
  let (mut cent,sc,q)=read(&std::fs::read(&a[1]).unwrap());
  let mut s2=[0u32;COLS]; for j in 0..COLS { s2[j]=((sc[j]+(1<<drop>>1))>>drop).min((1<<(16-drop))-1) }
  let mut m=Box::new(Model::ZERO); let mut e=Enc{a:0,b:u32::MAX,out:vec![]};
  m.run(&mut e,&mut cent,&mut s2,&mut |r,j,_| q[r*COLS+j],drop);
  e.out.extend_from_slice(&e.b.to_be_bytes()[..1]); 
  // the decoder reads zeros after the end, so close with a value inside [a,b]
  e.out.pop(); for n in 1..=4 { let v=if n==4{e.b}else{e.b>>(32-8*n)<<(32-8*n)}; if v>=e.a { e.out.extend_from_slice(&v.to_be_bytes()[..n]); break } }
  println!("blob {}", e.out.len()); std::fs::write(&a[2],e.out).unwrap();
}).unwrap().join().unwrap(); }
