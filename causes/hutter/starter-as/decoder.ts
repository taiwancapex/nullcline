// Decoder of a warm-up, in AssemblyScript (TypeScript syntax, compiled to WebAssembly).
// As it is, the blob is the output itself, which is far too large: store less in encode.mjs
// and undo that here. Only the decoder and the blob count, not the encoder.

// The judge asks where to put the blob.
export function alloc(blobLen: i32): usize {
  return heap.alloc(blobLen);
}

// Returns the address of outLen bytes, equal to the target. load<u8> and store<u8> read and
// write one byte; memory.data<u8>([..]) holds a table.
export function decode(blob: usize, blobLen: i32, outLen: i32): usize {
  const out = heap.alloc(outLen);
  for (let i = 0; i < outLen; i++) {
    store<u8>(out + i, load<u8>(blob + i));
  }
  return out;
}
