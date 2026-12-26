// Adaptive binary coder of the weights, shared by encoder and decoder.
pub const ROWS: usize = 3072;
pub const COLS: usize = 1024;
const NI: usize = 7;
pub trait Io { fn code(&mut self, bit: u32, p: u32) -> u32; }
pub struct Dec { pub ptr: *const u8, pub end: *const u8, pub a: u32, pub b: u32, pub x: u32 }
impl Dec {
    pub fn byte(&mut self) -> u32 {
        if self.ptr < self.end { unsafe { let v = *self.ptr; self.ptr = self.ptr.add(1); v as u32 } } else { 0 }
    }
}
impl Io for Dec {
    fn code(&mut self, _: u32, p: u32) -> u32 {
        let m = self.a + (((self.b - self.a) as u64 * p as u64) >> 16) as u32;
        let bit = (self.x <= m) as u32;
        if bit != 0 { self.b = m } else { self.a = m + 1 }
        while (self.a ^ self.b) >> 24 == 0 {
            self.a <<= 8; self.b = self.b << 8 | 255; self.x = self.x << 8 | self.byte();
        }
        bit
    }
}
#[inline(always)]
fn log2(x: f32) -> f32 {
    let b = x.to_bits();
    let e = (b >> 23) as i32 - 127;
    let m = f32::from_bits(b & 0x7fffff | 0x3f800000);
    e as f32 + (-2.153620718 + m * (3.047884161 + m * (-1.051875031 + m * 0.158248734)))
}
#[inline(always)]
fn exp2(x: f32) -> f32 {
    let y = x + 64.0;
    let i = y as i32;
    let f = y - i as f32;
    let m = 1.0 + f * (0.695139 + f * (0.227646 + f * 0.077215));
    f32::from_bits(((i + 63) << 23) as u32) * m
}
pub struct Model {
    cell: [[f32; 2]; NI << 14],
    w: [[f32; NI]; 16],
    row: [f32; ROWS], fast: [f32; ROWS], prev: [i32; ROWS],
    tree: [f32; 256],
}
impl Model {
    pub const ZERO: Model = Model { cell: [[0.0; 2]; NI << 14], w: [[0.0; NI]; 16], row: [0.0; ROWS],
        fast: [0.0; ROWS], prev: [0; ROWS], tree: [0.0; 256] };
    #[inline(always)]
    fn bit<I: Io>(&mut self, io: &mut I, ctx: &[usize; NI], d: usize, bit: u32) -> u32 { unsafe {
        let mut st = [0f32; NI];
        let w = self.w.get_unchecked_mut(d);
        let mut dot = 0f32;
        for i in 0..NI {
            let p = self.cell.get_unchecked(i << 14 | ctx.get_unchecked(i) << 4 | d)[0] + 0.5;
            let s = log2(p) - log2(1.0 - p);
            *st.get_unchecked_mut(i) = s;
            dot += s * *w.get_unchecked(i);
        }
        if dot > 11.0 { dot = 11.0 } if dot < -11.0 { dot = -11.0 }
        let e = exp2(dot);
        let p = e / (1.0 + e);
        let b = io.code(bit, (p * 65536.0) as u32);
        let t = b as f32;
        let g = (t - p) * LR;
        for i in 0..NI {
            *w.get_unchecked_mut(i) += g * *st.get_unchecked(i);
            let c = self.cell.get_unchecked_mut(i << 14 | ctx.get_unchecked(i) << 4 | d);
            c[0] += (t - 0.5 - c[0]) / (c[1] + 1.6);
            if c[1] < LIM { c[1] += 1.0 }
        }
        b
    } }
    /// Codes everything: `scales` (12 significant bits) and `q`.
    pub fn run<I: Io>(&mut self, io: &mut I, cent: &mut [u32; 16], scales: &mut [u32; COLS], q: &mut dyn FnMut(usize, usize, i32) -> i32, drop: u32) { unsafe {
        for w in self.w.iter_mut() { for x in w.iter_mut() { *x = 0.25 } }
        for r in 0..ROWS { self.row[r] = 1.5; self.fast[r] = 1.5 }
        for c in cent.iter_mut() { let v = *c; *c = 0; for k in (0..16).rev() { *c = *c << 1 | io.code(v >> k & 1, 32768); } }
        let n = 16 - drop;
        for c in scales.iter_mut() {
            let v = *c; let mut t = 1u32;
            for k in (0..n).rev() {
                let b = v >> k & 1;
                t = t << 1 | if t < 256 {
                    let e = self.tree.get_unchecked_mut(t as usize);
                    let b = io.code(b, ((*e + 0.5) * 65536.0) as u32);
                    *e += (b as f32 - 0.5 - *e) * 0.06; b
                } else { io.code(b, 32768) };
            }
            *c = t - (1 << n);
        }
        let mut mean = 1.5f32;
        for j in 0..COLS {
            let mut col = mean; let mut cn = 6.0f32;
            let mut state = 0usize; let mut up = 0i32; let mut sum = 0f32;
            for r in 0..ROWS {
                let rr = *self.row.get_unchecked(r); let ff = *self.fast.get_unchecked(r);
                let pv = *self.prev.get_unchecked(r);
                let m = rr * col / mean;
                let l = log2(m) + 6.0;
                let lb = |x: f32, k: f32| { let v = (x * k) as i32; (if v < 0 { 0 } else if v > 255 { 255 } else { v }) as usize };
                let cap = |x: i32, k: i32| (if x > k { k } else { x }) as usize;
                let co = lb(l, 3.0) & 31;
                let ctx = [lb(l, 16.0), lb(log2(rr) + 6.0, 16.0), lb(log2(col) + 6.0, 16.0),
                    cap(up, 7) << 3 | cap(pv, 7), co << 3 | cap(up, 7), co << 5 | lb(log2(ff) + 6.0, 4.0) & 31, lb(l, 6.0) << 2 | cap(j as i32 >> 5, 3)];
                let par = (state & 1) as i32;
                let v = q(r, j, 0);
                let mut a = v.abs(); let mut neg = (v < 0) as u32;
                let mut k = par; let mut d = (par as usize) << 3;
                while self.bit(io, &ctx, d, (a > k) as u32) != 0 { k += 2; if d & 7 != 7 { d += 1 } }
                a = k;
                if a != 0 { neg = io.code(neg, 32768); }
                let v = if neg != 0 { -a } else { a };
                q(r, j, v);
                let kk = (v - par) >> 1;
                state = (state >> 1) ^ (if par != 0 { 0o515 >> 1 } else { 0 }) ^ (if kk & 1 != 0 { 0o362 >> 1 } else { 0 });
                let af = a as f32 + 0.02;
                let rj = if j < 1000 { j as f32 } else { 1000.0 };
                *self.row.get_unchecked_mut(r) = rr + (af * mean / col - rr) / (rj + 4.0);
                *self.fast.get_unchecked_mut(r) = ff + (af - ff) * 0.05;
                *self.prev.get_unchecked_mut(r) = a; up = a;
                cn += 1.0; col += (af * mean / rr - col) / cn; sum += af;
            }
            let _ = sum;
            let mut t = 0f32; for r in 0..ROWS { t += self.row.get_unchecked(r) } mean = t / ROWS as f32;
        }
    } }
}
pub const LR: f32 = 0.0005;
pub const LIM: f32 = 1000.0;
pub fn scale(h: u32) -> f32 { if h == 0 { 0.0 } else { f32::from_bits(((h >> 11) + 99) << 23 | (h & 0x7ff) << 12) } }
pub fn bf16(x: f32) -> u16 { let b = x.to_bits(); ((b + 0x7fff + (b >> 16 & 1)) >> 16) as u16 }
