# Entry: baseline predictor + mixed adaptive coder

Source of entries for `probe-exact-1` and `probe-near-1`. One decoder of 3,953 bytes for both.

| Task | Blob | Total | Baseline | Saved |
|---|---|---|---|---|
| `probe-exact-1` | 2,939,231 B | **2,943,184 B** | 2,985,533 B | 42,349 B |
| `probe-near-1` | 1,405,789 B | **1,409,742 B** | 1,431,569 B | 21,827 B |

Decoding takes about 2 seconds in Node (limit 60 s, 64 MiB).

## Method

The predictor is the baseline's, unchanged: fitted weights over 8 lags, the six nearest channels
one instant earlier and nearby channels at the same instant, in four passes. Only the coding of
the leftovers changed. The static entropy of the baseline's leftovers is about 2,907,000 bytes
against its blob of 2,982,875, while a linear predictor with 46 features lowered that entropy by
only about 20,000 bytes, so the coder was the target.

1. Every bit of a leftover is coded with an adaptive chance: the length in unary as before, the
   first three bits below the top one by their prefix, the rest by their position. The baseline
   coded all bits after the second at one half.
2. The activity class of a channel (its decaying sum of recent leftovers) has two steps per
   octave instead of one: 32 classes.
3. Each bit has three pairs of counters (fast, rate 1/16, and slow, 1/128): one by activity class,
   one by channel, both by bit position. An integer logistic mixer (paq's squash and stretch, 12-bit)
   combines their six stretched chances and a bias; its weights are chosen by class, by the kind
   of bit and by bit position, and learn at a rate of 2^-13.

What did not help: the leftovers of neighbouring channels at the same instant, as a coding context
or as more counters in the mixer; the leftover of the channel one instant earlier as more counters;
the ratio of a fast to a slow activity window as context.

For `probe-near-1` the encoder rounds to multiples of 5 as the baseline does.

## Build and verify

```sh
cargo build --release --lib --target wasm32-unknown-unknown
cargo build --release --bin encode
node ../../rebuild.mjs target.bin
./target/release/encode target.bin exact.bin
./target/release/encode target.bin within-2.bin 2
node ../../../hutter/verify.mjs --task ../../tasks/probe-exact-1.json --decoder target/wasm32-unknown-unknown/release/decoder.wasm --blob exact.bin
node ../../verify.mjs --task ../../tasks/probe-near-1.json --decoder target/wasm32-unknown-unknown/release/decoder.wasm --blob within-2.bin
```

MIT licence, as the repository. The blobs encode a CC BY 4.0 recording; see `../../README.md`.
