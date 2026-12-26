# Entry: the weights of entry 24 in an adaptive mixing coder

Source of an entry for `quantize-up-13`: 2,872 bytes of decoder and 829,793 bytes of blob,
**832,665 bytes** in all, 8,189 fewer than entry 24 (`../ectcq256-rowband`).
Errors: A `0.018593`, B `0.020992` (bound `0.021`).

The quantized integers, the 256-state trellis and the 15 reconstruction levels are those of
entry 24. New is how they are stored:

- One adaptive binary coder replaces the frequency tables, row bands, column clusters and
  range coder. It asks "is the magnitude larger than k?" in steps of 2, because the trellis
  state gives the parity. A sign costs one bit.
- Seven predictions per question, with contexts from running averages of the magnitude per
  row and per column, their product, and the two neighbours. They are mixed in the logistic
  domain with weights that are learned on the way.
- The column scales keep 5 of their 11 mantissa bits.

Only additions, multiplications and divisions of `f32` are used, so that the native encoder
and the WebAssembly decoder compute the same probabilities.

## Build

`ENTRY24.blob` is the bundle of entry 24 without its first 2,626 bytes (the decoder).

```sh
rustc -O --edition 2021 enc.rs -o enc
./enc ENTRY24.blob new.blob 6
rustc --edition 2021 --target wasm32-unknown-unknown --crate-type cdylib -C opt-level=z \
  -C lto=fat -C codegen-units=1 -C panic=abort -C strip=symbols \
  -C link-arg=--initial-memory=16777216 -C link-arg=--max-memory=33554432 dec.rs -o decoder.wasm
```

The last argument of `enc` is the number of bits dropped from each scale; `drop.txt` tells the
decoder the same number.
