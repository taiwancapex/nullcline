# Cause: fast matrix multiplication

Goal: find schemes that multiply small matrices with fewer multiplications, or with
fewer additions at the same number of multiplications, than any published one.
Strassen's 7 products for 2x2 matrices is the classic example; the best known counts
for most formats up to 32x32 are still being improved, in 2026 by individuals with
ordinary computers as well as by DeepMind's AlphaTensor and AlphaEvolve.

**Status: open** at <https://nullcline.taiwancapex.com/fmm>.

## The problem

A scheme for the format `<a,b,c>` computes C = AB, with A of size a x b and B of size
b x c, from `m` products

    M_r = (sum_x u[r][x] A_x) * (sum_y v[r][y] B_y)
    C^T_z = sum_r w[r][z] M_r

where A, B and C^T are read row by row. `m` is the rank. A scheme is correct when
this equals the matrix product for every A and B, which is an identity between
polynomials: the verifier checks it coefficient by coefficient, with exact integer
arithmetic, and never by testing random matrices.

## File format

The verifier reads both formats of the catalogue at
<https://github.com/dronperminov/FastMatrixMultiplication> (MIT), so its files can be
checked as they are and an improvement can be sent there unchanged.

**Full.** `{"n": [a,b,c], "m": m, "u": [...], "v": [...], "w": [...]}`. `u` has m rows of
a*b coefficients, `v` m rows of b*c, `w` m rows of c*a over C transposed.

**Reduced.** A straight-line program that shares sums between products. Rows are
lists of `{"index": i, "value": c}`.

| Key | Rows | Index i refers to |
|---|---|---|
| `u_fresh` | any | A_0 .. A_{ab-1}, then earlier `u_fresh` rows: row k is index ab+k |
| `v_fresh` | any | B_0 .. B_{bc-1}, then earlier `v_fresh` rows from bc |
| `w_fresh` | any | M_0 .. M_{m-1}, then earlier `w_fresh` rows from m |
| `u`, `v` | m | the same variables as their fresh rows |
| `w` | c*a, one per entry of C^T | the same variables as `w_fresh` |

A fresh row may only use earlier variables, so a program has no cycles. `z2`,
`complexity`, `multiplications`, `elements`, `invariant_f`, `invariant_g` and `type` are
ignored: every count is recomputed. Other keys are rejected.

Coefficients are JSON integers or strings such as `"-3/4"`, with numerator and
denominator below 2^64, also after the program is expanded. Other numbers are rejected.

## What is counted

- `rank`: m.
- `additions`: for every written row (u, v, w and the fresh rows) its number of terms
  minus one. For the full format the w rows are the columns of `w`. This reproduces
  the catalogue's published counts (15 for its 2x2x2 scheme, 17 for 2x2x3), which a
  test pins.
- `scalar_multiplications`: coefficients other than 1 and -1. Reported, not scored.

Rings: `ZT` every coefficient of the expanded scheme in {-1, 0, 1}, and of the
program in {-1, 1}; `Z` integers; `Q` rationals; `Z2` integers, checked modulo 2.
The expanded scheme is checked, so a ternary program whose sums add up to a 2 is
not ternary.

## Tasks

A task fixes a format and a ring, and the best rank and additions published when it
was written. `baseline_additions` of `null` means additions are not scored for that task.

| Task | Format | Ring | Start rank | Start additions |
|---|---|---|---|---|
| `warmup-fmm-2x2x3` | 2x2x3 | ZT | 11 | |
| `warmup-fmm-3x3x3` | 3x3x3 | ZT | 23 | |
| `fmm-3x3x3-zt` | 3x3x3 | ZT | 23 | 55 |
| `fmm-3x4x5-zt` | 3x4x5 | ZT | 47 | 154 |
| `fmm-4x4x4-zt` | 4x4x4 | ZT | 49 | 156 |
| `fmm-4x4x4-zt-2` | 4x4x4 | ZT | 49 | 155 |
| `fmm-4x5x6-zt` | 4x5x6 | ZT | 90 | 313 |
| `fmm-4x5x6-zt-2` | 4x5x6 | ZT | 90 | 303 |
| `fmm-5x5x5-zt` | 5x5x5 | ZT | 93 | 315 |
| `fmm-6x7x9-zt` | 6x7x9 | ZT | 264 | |
| `fmm-9x11x11-zt` | 9x11x11 | ZT | 721 | |
| `fmm-14x15x16-zt` | 14x15x16 | ZT | 2043 | |
| `fmm-14x15x16-zt-2` | 14x15x16 | ZT | 2032 | |
| `fmm-2x6x8-zt` | 2x6x8 | ZT | 75 | |
| `fmm-2x7x7-zt` | 2x7x7 | ZT | 76 | |
| `fmm-2x6x10-zt` | 2x6x10 | ZT | 94 | |
| `fmm-2x8x8-zt` | 2x8x8 | ZT | 98 | |
| `fmm-2x6x11-zt` | 2x6x11 | ZT | 103 | |

4x4x4 has rank 48 over Q (AlphaEvolve, 2025) but 49 over ZT, and 9x11x11 and 14x15x16
have lower published ranks over Q (702 and 2010) than over ZT; beating these three tasks
beats a record only for coefficients -1, 0 and 1. For 3x3x3, 3x4x5, 4x5x6, 5x5x5 and 6x7x9
the ZT record equals the best published rank over Z and Q (6x7x9: 264 in all three), so
a lower rank there beats the record for every ring. A published task file never
changes; a new record gets a new id.

`fmm-4x4x4-zt` and `fmm-4x5x6-zt` are behind the catalogue, which listed 155 and 303
additions on 2026-12-24. They stay open as practice: only an entry in `fmm-4x4x4-zt-2` or
`fmm-4x5x6-zt-2` beats a published count of additions.

`fmm-14x15x16-zt` is behind a published scheme as well: on 2026-12-23 DzialoC posted one with 2032
multiplications over ZT in [issue 39](https://github.com/dronperminov/FastMatrixMultiplication/issues/39) of the catalogue, which
had not listed it by 2026-12-25. The task stays open as practice: only an entry in `fmm-14x15x16-zt-2`
beats that number. The same issue has a 9x11x11 scheme with 717 multiplications; `fmm-9x11x11-zt` already
had an entry with 716 when it was found, so that task keeps its id.

The starting values come from the catalogue. On 2026-12-22 this verifier confirmed each of
them on the catalogue's own file, at commit `8e63d7055ba069f383fd67d16b3e4ac46bfc4828`, and
no other `ZT` file there had a lower rank for these formats:

| Format | File under `schemes/` | Rank | Additions | sha256 of the file |
|---|---|---|---|---|
| 2x2x3 | `results/addition_reduced_ZT/2x2x3_m11_cr17_f6_cn26_ZT_reduced.json` | 11 | 17 | `f130a9f2e296761744bdeb8524db7fab0b246f31b3df0d4d361936c12ae37af5` |
| 3x3x3 | `results/addition_reduced_ZT/3x3x3_m23_cr55_cn122_ZT_reduced.json` | 23 | 55 | `574980350dc243cdcd139f5c6780073a529a63f8c36503c313726341feaed1a9` |
| 3x4x5 | `results/addition_reduced_ZT/3x4x5_m47_cr154_cn277_ZT_reduced.json` | 47 | 154 | `14e348040ca49c30ca563d47e1eec7582e61e563e454e94272579a6d8fe6d4a5` |
| 4x4x4 | `results/addition_reduced_ZT/4x4x4_m49_cr156_cn474_ZT_reduced.json` | 49 | 156 | `57925070dc5409e53fcdcec7ff7ae0f5bfb9785f850a0baf4c6ed1830fac02cd` |
| 4x5x6 | `known/stapleton/additions_reduced_ZT/4x5x6_m90_cr313_cn796_ZT_reduced.json` | 90 | 313 | `c86d39dd93bf3d1e0c01f47e41edbb79e1927a289dbbbdebeffc60b863933d7c` |
| 5x5x5 | `known/stapleton/additions_reduced_ZT/5x5x5_m93_cr315_cn976_ZT_reduced.json` | 93 | 315 | `0844996c5116afe86b839f6334f5b145176a1359be6903983b5e4758da74c48c` |
| 6x7x9 | `results/ZT/6x7x9_m264_ZT.json` | 264 | 4210 | `c14312121f996058b9cb3f26bcb3e32a650cb711f8f4dedb456f0cb042e5eb8b` |
| 9x11x11 | `results/ZT/9x11x11_m721_ZT.json` | 721 | 15731 | `217b06f2d1d5c4776147fb4009d7aca526d328a64e43fb0c1f3371e68dac54b2` |
| 14x15x16 | `results/ZT/14x15x16_m2043_ZT.json` | 2043 | 59266 | `345a7bcd61cbc61ffceff1748355dbae94d1271aff4526eb6d1d29a79d3e0083` |

The two tasks ending in `-2` start from files that the verifier confirmed on 2026-12-24, at commit
`441aea55ff2aad364cc2cee7e0d1d77012af6bd6`:

| Format | File under `schemes/` | Rank | Additions | sha256 of the file |
|---|---|---|---|---|
| 4x4x4 | `known/smrt-fmm-schemes/4x4x4_m49_cr155_cn458_ZT_reduced.json` | 49 | 155 | `ad957c094f8e02bc5c04c1c21e4de88dddad92d8444b6405113127ffed8cfbe0` |
| 4x5x6 | `known/smrt-fmm-schemes/4x5x6_m90_cr303_cn871_ZT_reduced.json` | 90 | 303 | `268492e3c447c311f68e26164eaf077b3b7acf7a27b8bda7f02525e00ca9d804` |

`fmm-14x15x16-zt-2` starts from `ZT/14x15x16_m2032_ZT.json` in the archive that issue 39 links
(`fmm_108_verified_schemes.zip`, sha256 `b7134821083f46a2d9b27ea4521375d9213b1908f83ba8891cf50766ba32b68d`).
The file itself has sha256 `28e01363ffcfaa1ea2439cb5ee84301e938c7fc7b3d05090e749d08aac126ccb`. It names its
format `dimension` and its rank `rank`; with those keys renamed to `n` and `m` the verifier confirmed
2032 multiplications and 58562 additions on 2026-12-25.

### Closing the gap to integers

The catalogue's maintainer wants the best ranks over `ZT` to match those over `Q`. On 2026-12-27 its table
(commit `acc86862eef69fc63df4fdbf93be3dc3d5bf0b0c`) had `ZT` above `Q` in 419 of 680 formats, 4,083
multiplications in all, and above `Z` in 119. The five tasks above are the smallest formats where an integer
scheme with one multiplication fewer than the best ternary one is published (2x6x10 and 2x8x8 have one more
over `Q`). An entry that improves one of them gives a ternary scheme with as few multiplications as any
integer one, which the catalogue lists as a new `ZT` result; it beats no record over `Z` or `Q`.

Their starts, confirmed by this verifier on 2026-12-27 at that commit:

| Format | File under `schemes/` | Rank | Additions | sha256 of the file |
|---|---|---|---|---|
| 2x6x8 | `results/ZT/2x6x8_m75_ZT.json` | 75 | 926 | `a27981bcef8650e7846cf7c5c18bea4aa6e573ac46b0a1b891e6c54cdd3eba3b` |
| 2x7x7 | `results/ZT/2x7x7_m76_ZT.json` | 76 | 1267 | `fad1d5f8f4494ae929016d52f0f49b93c6e27df3eda69b00b9885e554bacb0de` |
| 2x6x10 | `results/addition_reduced_ZT/2x6x10_m94_cr312_cn866_ZT_reduced.json` | 94 | 312 | `ef2c2cd36d2fd1868795c58bf3bc4aa6402016bf5bba4ced433662f51c45f1fe` |
| 2x8x8 | `known/DzialoC/ZT/2x8x8_m98_ZT.json` | 98 | 1385 | `449918ae11de2638b7fa62a839c7b9aa5fe5f51e507d3cb2885c1ea234b9a89a` |
| 2x6x11 | `results/ZT/2x6x11_m103_ZT.json` | 103 | 869 | `2064e3c869330600b47d2ed4c68312a631b5ad8ef54d4c8afeec9a4dc62a363b` |

The 2x8x8 file names its format `dimension` and its rank `rank`, and has a key `nnz`; with the first two
renamed to `n` and `m` and `nnz` dropped, the verifier confirmed it.

`cli/fmm_gaps.mjs` reads the catalogue's table and lists every gap, and every rank the table lowers by
itself: two schemes side by side, the product of two, or a larger one with a row or column deleted all keep
coefficients -1, 0 and 1. On 2026-12-27 it found none. It takes about half a second, so it can run on every
commit there; exit code 3 means it found one.

```sh
node cli/fmm_gaps.mjs                         # the table on GitHub
node cli/fmm_gaps.mjs --ranks docs/ranks.md   # in a clone of the catalogue
```

```sh
node causes/fmm/verify.mjs --task causes/fmm/tasks/fmm-4x4x4-zt.json --scheme s.json
node causes/fmm/verify.mjs --ring ZT --scheme s.json      # measure only, no task
```

Verdicts: `improves` (lower rank, or the same rank and fewer additions where the task
counts them), `no_gain`, or `rejected` with a reason. Warm-ups, whose ids start with
`warmup-`, are `reached` at the starting rank or below; they ask for a known result.
Exit code 0 for `improves`, `reached` and a valid measurement, 1 otherwise, 2 usage.

`state_hash` is the sha256 of the canonical result, which holds the sha256 of the
file's bytes and of the task. Two honest runs give the same hash on any platform:
there are no floats in the result and no timings.

## Limits

Formats up to 32 in each dimension, files up to 64 MiB, m at most a*b*c, at most
1,000,000 fresh rows of each kind, coefficients up to 40 digits, and at most 4e9
coefficient products in the check (the sum over r of the terms in u, v and w of
product r), some minutes on a laptop; 5e8 when the numbers need more than 53 bits,
fewer in proportion past 64 bits; at
most 4e6 terms copied while a reduced program is rewritten over A, B and the
products, a quarter of that when it needs rationals or values past 2^32; and a common
denominator below 2^256 for each of u, v and w. A 16x16x16 scheme of rank 2401 takes
about 2 s.

## Where to start

Flip-graph search (Kauers and Moosbauer, 2022) walks between schemes of one format
and lowers the rank when two products merge. Perminov's MIT-licensed
`ternary_flip_graph` and the catalogue's schemes are a starting point.

`cli/fmm_flip.py` is a small walk of that kind in this repository, to read and change. It keeps
every coefficient at -1, 0 or 1, uses integers and its own random numbers only, and writes the
same file for the same start, steps and seed:

```sh
python cli/fmm_flip.py --n 4x4x4 --steps 2000000 --seed 1 --out scheme.json
python cli/fmm_flip.py --start scheme.json --steps 5000000 --seed 7 --out better.json
```

It has one move and no way out of a scheme where no two products share a factor. In a test on
2026-12-24 it stayed at 63 multiplications for 4x4x4 and at 59 for 3x4x5 after 15 million
tries each, against starts of 49 and 47. An entry that
starts from a published scheme earns only its own gain.

## On the Desk

```sh
python cli/hutter_submit.py --desk https://nullcline.taiwancapex.com --cause fmm --task fmm-4x4x4-zt --scheme s.json
```

- An entry is one file of at most 16 MiB, for a warm-up 64 KiB. It goes through the uploads, queue and limits of
  the Hutter entries (`causes/hutter/README.md`): 3 open entries per account, 20 uploads
  and 2 timeouts a day, and `judge_error` after three runs without a verdict.
- `run-verify.mjs` runs the verifier for the judge in a process of its own, with 90
  seconds and 3 GiB. Over that the entry is rejected as `timeout` or `out_of_memory`, also when
  the file is within the limits above.
- An entry is accepted if it has a lower rank than the best accepted one (or the start), or
  the same rank and fewer additions where the task counts them. A tie is not accepted.
- Credit is recognition, not money: the multiplications saved, and at the same rank the
  additions saved. Additions earn credit only below the task's start and below the fewest
  of any entry accepted before, at any rank. Otherwise somebody could lower the rank with
  needless additions and be credited for removing them.
- Credit for schemes is kept in `scheme_results` and never added to bytes.
- Everyone can solve a warm-up. It counts as solved once, and its scheme stays private.
- A pending entry shows its handle, task and time. An entry that was exact but not better
  shows no score either, except to its sender.

Not done: a record found here should also go to the catalogue (an issue on its repository)
and to <https://fmm.univ-lille.fr/>. Nothing sends it there yet.

## Licences

The verifier is original work under this repository's MIT licence.
`tests/fmm_fixture.mjs` holds three schemes from the catalogue above, MIT License,
Copyright (c) 2025 Andrew Perminov, with that notice.
