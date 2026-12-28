//! Writes the blob: encode TARGET BLOB [MAX_ERROR]
//! With MAX_ERROR e, every number is first moved to the nearest multiple of 2e + 1.
#[path = "../model.rs"]
mod model;
use model::{CHANNELS, FEATURES, SHIFT};

struct Encoder {
    low: u64,
    range: u32,
    cache: u8,
    pending: u64,
    out: Vec<u8>,
}

impl Encoder {
    fn shift(&mut self) {
        if self.low < 0xff00_0000 || self.low > 0xffff_ffff {
            let carry = (self.low >> 32) as u8;
            if self.pending > 0 {
                self.out.push(self.cache.wrapping_add(carry));
                for _ in 1..self.pending {
                    self.out.push(0xffu8.wrapping_add(carry));
                }
            }
            self.pending = 0;
            self.cache = (self.low >> 24) as u8;
        }
        self.pending += 1;
        self.low = (self.low & 0x00ff_ffff) << 8;
    }
}

impl model::Coder for Encoder {
    fn bit(&mut self, p: u32, bit: u32) -> u32 {
        let bound = (self.range >> 16) * p;
        if bit == 1 {
            self.range = bound;
        } else {
            self.low += bound as u64;
            self.range -= bound;
        }
        while self.range < 1 << 24 {
            self.range <<= 8;
            self.shift();
        }
        bit
    }
}

/// Least squares for one channel: weights and offset that predict it from its features.
fn fit(data: &[i16], c: usize) -> ([i16; FEATURES], i32) {
    const N: usize = FEATURES + 1;
    let f = model::features(c);
    let rows = data.len() / CHANNELS;
    let mut a = [[0f64; N + 1]; N];
    let mut x = [0f64; N];
    for t in 0..rows {
        for (j, &(from, lag)) in f.iter().enumerate() {
            x[j] = if (from as usize) < CHANNELS && t >= lag as usize {
                data[(t - lag as usize) * CHANNELS + from as usize] as f64
            } else {
                0.0
            };
        }
        x[FEATURES] = 1.0;
        let y = data[t * CHANNELS + c] as f64;
        for i in 0..N {
            for j in i..N {
                a[i][j] += x[i] * x[j];
            }
            a[i][N] += x[i] * y;
        }
    }
    let ridge = 1e-6 * (0..N).map(|i| a[i][i]).sum::<f64>() / N as f64 + 1e-9;
    for i in 0..N {
        for j in 0..i {
            a[i][j] = a[j][i];
        }
        a[i][i] += ridge;
    }
    for i in 0..N {
        let p = (i..N).max_by(|&p, &q| a[p][i].abs().total_cmp(&a[q][i].abs())).unwrap();
        a.swap(i, p);
        for r in 0..N {
            if r != i {
                let m = a[r][i] / a[i][i];
                for j in i..=N {
                    a[r][j] -= m * a[i][j];
                }
            }
        }
    }
    let scale = (1u32 << SHIFT) as f64;
    let mut w = [0i16; FEATURES];
    for j in 0..FEATURES {
        w[j] = (a[j][N] / a[j][j] * scale).round().clamp(-32768.0, 32767.0) as i16;
    }
    (w, (a[FEATURES][N] / a[FEATURES][FEATURES] * scale).round().clamp(-2e9, 2e9) as i32)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 3 && args.len() != 4 {
        eprintln!("usage: encode TARGET BLOB [MAX_ERROR]");
        std::process::exit(2);
    }
    let bytes = std::fs::read(&args[1]).unwrap();
    let step = 2 * args.get(3).map_or(0, |e| e.parse::<i32>().unwrap()) + 1;
    if bytes.len() % (2 * CHANNELS) != 0 || !(1..=255).contains(&step) {
        eprintln!("the target has to be rows of {CHANNELS} 16-bit numbers, and the error at most 127");
        std::process::exit(2);
    }
    let mut data: Vec<i16> = bytes
        .chunks(2)
        .map(|b| {
            let x = i16::from_le_bytes([b[0], b[1]]) as i32;
            (x + step / 2).div_euclid(step) as i16
        })
        .collect();
    let mut w = vec![0i16; CHANNELS * FEATURES];
    let mut bias = vec![0i32; CHANNELS];
    for c in 0..CHANNELS {
        let (wc, b) = fit(&data, c);
        w[c * FEATURES..(c + 1) * FEATURES].copy_from_slice(&wc);
        bias[c] = b;
    }
    let mut e = Encoder { low: 0, range: u32::MAX, cache: 0, pending: 1, out: Vec::new() };
    let mut state = Box::new(model::State::NEW);
    model::run(&mut state, &mut e, &w, &bias, &mut data, false);
    for _ in 0..5 {
        e.shift();
    }
    let mut blob = vec![step as u8];
    blob.extend(w.iter().flat_map(|x| x.to_le_bytes()));
    blob.extend(bias.iter().flat_map(|x| x.to_le_bytes()));
    assert_eq!(blob.len(), model::HEADER);
    blob.extend(&e.out);
    std::fs::write(&args[2], &blob).unwrap();
    println!("{} bytes", blob.len());
}
