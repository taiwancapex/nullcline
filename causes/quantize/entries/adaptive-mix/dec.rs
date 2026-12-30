// Decoder without imports: alloc and decode, over the shared model in codec.rs.
#![no_std]
#[path="codec.rs"] mod codec; use codec::*; use core::ptr::addr_of_mut;
#[panic_handler] fn panic(_:&core::panic::PanicInfo)->!{core::arch::wasm32::unreachable()}
static mut IN:[u8;1<<20]=[0;1<<20]; static mut OUT:[u16;ROWS*COLS]=[0;ROWS*COLS]; static mut M:Model=Model::ZERO;
#[no_mangle] pub extern "C" fn alloc(_:usize)->*mut u8 { addr_of_mut!(IN) as *mut u8 }
#[no_mangle] pub unsafe extern "C" fn decode(p:*const u8,n:usize,_o:usize)->*mut u8 {
  let mut d=Dec{ptr:p,end:p.add(n),a:0,b:u32::MAX,x:0}; for _ in 0..4 {d.x=d.x<<8|d.byte()}
  static mut C:[u32;16]=[0;16]; static mut S:[u32;COLS]=[0;COLS];
  let c=addr_of_mut!(C); let s=addr_of_mut!(S); let out=addr_of_mut!(OUT) as *mut u16;
  (*addr_of_mut!(M)).run(&mut d,&mut *c,&mut *s,&mut |r,j,v| { 
    let a=v.unsigned_abs() as usize; let m=if a<16 {*(c as *const u32).add(a) as f32/4096.0} else {a as f32};
    *out.add(r*COLS+j)=bf16((if v<0{-m}else{m})*scale(*(s as *const u32).add(j)<<DROP)); 0 },DROP);
  out as *mut u8 }
const DROP:u32=include!("drop.txt");
