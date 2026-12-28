// Shared by the decoder and the encoder, so that both make the same predictions.
// Integer arithmetic only.
//
// A sample is predicted from the 8 samples before it on its own channel, from the six nearest
// channels one sample earlier, and from nearby channels at the same instant where those are
// already known: the channels are coded in four passes, so that three in four have such
// neighbours on both sides. What is left is coded bit by bit with adaptive chances that depend
// on how large the channel's recent leftovers were.

pub const CHANNELS: usize = 384;
pub const LAGS: usize = 8;
pub const FEATURES: usize = 18;
pub const SHIFT: u32 = 12;
pub const HEADER: usize = 1 + CHANNELS * (FEATURES * 2 + 4);
const MIXES: usize = 32 * 2 * 20;
const NONE: u16 = CHANNELS as u16;
const CLASSES: usize = 32;
const LENGTHS: usize = 20;

pub trait Coder {
    /// Codes one bit that is 1 with probability `p` / 65536.
    /// An encoder writes `bit` and returns it, a decoder ignores it and returns what it reads.
    fn bit(&mut self, p: u32, bit: u32) -> u32;
}

/// Channel and delay of every feature of channel `c`; a channel off the probe is `NONE`.
pub fn features(c: usize) -> [(u16, u8); FEATURES] {
    let mut f = [(NONE, 1u8); FEATURES];
    let at = |o: i32| {
        let x = c as i32 + o;
        if x >= 0 && x < CHANNELS as i32 { x as u16 } else { NONE }
    };
    for l in 0..LAGS {
        f[l] = (c as u16, l as u8 + 1);
    }
    for (i, o) in [-3, -2, -1, 1, 2, 3].into_iter().enumerate() {
        f[LAGS + i] = (at(o), 1);
    }
    let same: &[i32] = match pass(c) {
        0 => &[],
        1 => &[-4, 4],
        2 => &[-2, 2, -6, 6],
        _ => &[-1, 1, -3, 3],
    };
    for (i, &o) in same.iter().enumerate() {
        f[LAGS + 6 + i] = (at(o), 0);
    }
    f
}

pub fn pass(c: usize) -> usize {
    if c % 8 == 0 { 0 } else if c % 8 == 4 { 1 } else if c % 2 == 0 { 2 } else { 3 }
}

const SQ: [i32; 33] = [1, 2, 3, 6, 10, 16, 27, 45, 73, 120, 194, 310, 488, 747, 1101, 1546, 2047, 2549, 2994,
    3348, 3607, 3785, 3901, 3975, 4022, 4050, 4068, 4079, 4085, 4089, 4092, 4093, 4094];

fn squash(d: i32) -> i32 {
    if d > 2047 { return 4095; }
    if d < -2047 { return 1; }
    let w = d & 127;
    let i = ((d >> 7) + 16) as usize;
    (SQ[i] * (128 - w) + SQ[i + 1] * w + 64) >> 7
}

pub struct State {
    st: [i16; 4096],
    mix: [[i32; 5]; MIXES],
    chl: [[(u16, u16); LENGTHS]; CHANNELS],
    chm: [[(u16, u16); 28]; CHANNELS * LENGTHS],
    feat: [[(u16, u8); FEATURES]; CHANNELS],
    order: [u16; CHANNELS],
    size: [u32; CHANNELS],
    length: [[(u16, u16); LENGTHS]; CLASSES],
    top: [[(u16, u16); 28]; LENGTHS * CLASSES],
}

impl State {
    pub const NEW: State = State {
        st: [0; 4096],
        mix: [[0; 5]; MIXES],
        chl: [[(0, 0); LENGTHS]; CHANNELS],
        chm: [[(0, 0); 28]; CHANNELS * LENGTHS],
        feat: [[(0, 0); FEATURES]; CHANNELS],
        order: [0; CHANNELS],
        size: [0; CHANNELS],
        length: [[(0, 0); LENGTHS]; CLASSES],
        top: [[(0, 0); 28]; LENGTHS * CLASSES],
    }; // all zeros, so that it takes no room in the decoder's file
}

fn upd(p: &mut (u16, u16), bit: u32) {
    if bit == 1 {
        p.0 += ((65536 - p.0 as u32) >> 4) as u16;
        p.1 += ((65536 - p.1 as u32) >> 7) as u16;
    } else {
        p.0 -= p.0 >> 4;
        p.1 -= p.1 >> 7;
    }
}

fn code(c: &mut impl Coder, st: &[i16; 4096], m: &mut [i32; 5], p: &mut (u16, u16), r: &mut (u16, u16), bit: u32) -> u32 {
    let x = [st[(p.0 >> 4) as usize] as i32, st[(p.1 >> 4) as usize] as i32,
        st[(r.0 >> 4) as usize] as i32, st[(r.1 >> 4) as usize] as i32, 256];
    let mut dot = 0i64;
    for i in 0..5 {
        dot += m[i] as i64 * x[i] as i64;
    }
    let q = squash((dot >> 16) as i32);
    let bit = c.bit(((q << 4) as u32).clamp(64, 65472), bit);
    let err = ((bit as i32) << 12) - q;
    for i in 0..5 {
        m[i] += (x[i] * err) >> 13;
    }
    upd(p, bit);
    upd(r, bit);
    bit
}

/// `w` has FEATURES weights per channel and `bias` one offset, both in units of 2^-SHIFT.
/// `data` holds one row of CHANNELS numbers per instant.
pub fn run(s: &mut State, c: &mut impl Coder, w: &[i16], bias: &[i32], data: &mut [i16], decoding: bool) {
    let mut n = 0;
    let mut pi = 0usize;
    for x in -2047..=2047i32 {
        let v = squash(x) as usize;
        while pi <= v {
            s.st[pi] = x as i16;
            pi += 1;
        }
    }
    while pi < 4096 {
        s.st[pi] = 2047;
        pi += 1;
    }
    for m in s.mix.iter_mut() {
        *m = [24576, 24576, 8192, 8192, 0];
    }
    for p in s.length.iter_mut().flatten().chain(s.top.iter_mut().flatten()).chain(s.chl.iter_mut().flatten()).chain(s.chm.iter_mut().flatten()) {
        *p = (32768, 32768);
    }
    for p in 0..4 {
        for ch in 0..CHANNELS {
            if pass(ch) == p {
                s.order[n] = ch as u16;
                n += 1;
            }
            s.feat[ch] = features(ch);
        }
    }
    for t in 0..data.len() / CHANNELS {
        for i in 0..CHANNELS {
            let ch = s.order[i] as usize;
            let mut sum = bias[ch] as i64 + (1 << (SHIFT - 1));
            for (j, &(from, lag)) in s.feat[ch].iter().enumerate() {
                if from != NONE && t >= lag as usize {
                    sum += w[ch * FEATURES + j] as i64 * data[(t - lag as usize) * CHANNELS + from as usize] as i64;
                }
            }
            let guess = (sum >> SHIFT).clamp(-32768, 32767) as i32;
            let at = t * CHANNELS + ch;
            let sz = s.size[ch];
            let lz = (32 - sz.leading_zeros()) as usize;
            let half = if lz >= 2 { ((sz >> (lz - 2)) & 1) as usize } else { 0 };
            let class = (lz * 2 + half).min(CLASSES - 1);
            // The leftover as 1, 2, 3, ...: 0, -1, 1, -2, 2, ...
            let left = data[at] as i32 - guess;
            let v = if decoding { 0 } else { ((left << 1) ^ (left >> 31)) as u32 + 1 };
            let mut len = if decoding { 0 } else { 31 - v.leading_zeros() as usize };
            let mut k = 0;
            while k < LENGTHS - 1 && code(c, &s.st, &mut s.mix[(class.min(31) * 2) * 20 + k], &mut s.length[class][k], &mut s.chl[ch][k], (k < len) as u32) == 1 {
                k += 1;
            }
            len = k;
            let mut out = 1u32;
            for b in (0..len).rev() {
                let bit = (v >> b) & 1;
                let first = len - 1 - b;
                let node = if first < 3 { (out as usize) - (1 << first) + (1 << first) - 1 } else { 7 + first };
                let bit = code(c, &s.st, &mut s.mix[(class.min(31) * 2 + 1) * 20 + len], &mut s.top[class * LENGTHS + len][node.min(27)], &mut s.chm[ch * LENGTHS + len][node.min(27)], bit);
                out = out << 1 | bit;
            }
            let z = out - 1;
            let left = (z >> 1) as i32 ^ -((z & 1) as i32);
            if decoding {
                data[at] = (guess + left) as i16;
            }
            s.size[ch] = s.size[ch] - (s.size[ch] >> 3) + 2 * left.unsigned_abs().min(1 << 20);
        }
    }
}
