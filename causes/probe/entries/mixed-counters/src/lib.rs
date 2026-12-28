//! Baseline decoder of the probe tasks: an adaptive binary range decoder driven by model.rs.
//! The first byte of the blob is the step: every decoded number is multiplied by it.
#![no_std]
use core::ptr::addr_of_mut;

mod model;
use model::{CHANNELS, FEATURES, HEADER};

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const MAX_BLOB: usize = 8 << 20;
const MAX_OUT: usize = 15_000 * CHANNELS;
static mut INPUT: [u8; MAX_BLOB] = [0; MAX_BLOB];
static mut OUTPUT: [i16; MAX_OUT] = [0; MAX_OUT];
static mut WEIGHTS: [i16; CHANNELS * FEATURES] = [0; CHANNELS * FEATURES];
static mut BIAS: [i32; CHANNELS] = [0; CHANNELS];
static mut STATE: model::State = model::State::NEW;

struct Decoder<'a> {
    input: &'a [u8],
    pos: usize,
    range: u32,
    code: u32,
}

impl Decoder<'_> {
    fn byte(&mut self) -> u32 {
        let b = self.input.get(self.pos).copied().unwrap_or(0);
        self.pos += 1;
        b as u32
    }
}

impl model::Coder for Decoder<'_> {
    fn bit(&mut self, p: u32, _: u32) -> u32 {
        let bound = (self.range >> 16) * p;
        let bit = (self.code < bound) as u32;
        if bit == 1 {
            self.range = bound;
        } else {
            self.code -= bound;
            self.range -= bound;
        }
        while self.range < 1 << 24 {
            self.range <<= 8;
            self.code = self.code << 8 | self.byte();
        }
        bit
    }
}

#[no_mangle]
pub extern "C" fn alloc(_blob_len: usize) -> *mut u8 {
    addr_of_mut!(INPUT) as *mut u8
}

/// # Safety
/// The host passes the address from `alloc`, and calls this once.
#[no_mangle]
pub unsafe extern "C" fn decode(blob: *const u8, blob_len: usize, out_len: usize) -> *mut u8 {
    let out = addr_of_mut!(OUTPUT) as *mut u8;
    let input = core::slice::from_raw_parts(blob, blob_len.min(MAX_BLOB));
    if input.len() < HEADER {
        return out;
    }
    let w = &mut *addr_of_mut!(WEIGHTS);
    let bias = &mut *addr_of_mut!(BIAS);
    let mut at = 1;
    for x in w.iter_mut() {
        *x = i16::from_le_bytes([input[at], input[at + 1]]);
        at += 2;
    }
    for x in bias.iter_mut() {
        *x = i32::from_le_bytes([input[at], input[at + 1], input[at + 2], input[at + 3]]);
        at += 4;
    }
    let mut d = Decoder { input, pos: HEADER + 1, range: u32::MAX, code: 0 }; // the coder's first byte is always 0
    for _ in 0..4 {
        d.code = d.code << 8 | d.byte();
    }
    let rows = (out_len / 2).min(MAX_OUT) / CHANNELS;
    let data = &mut (&mut *addr_of_mut!(OUTPUT))[..rows * CHANNELS];
    model::run(&mut *addr_of_mut!(STATE), &mut d, w, bias, data, true);
    let step = input[0] as i16;
    for x in data.iter_mut() {
        *x = x.wrapping_mul(step);
    }
    out
}
