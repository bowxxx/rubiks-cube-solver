# rubiks-cube-solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/bowxxx/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/bowxxx/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver in pure TypeScript (Node 22, stdlib only), built for the
[make.fun bounty "Build the best Rubik's Cube solver, 29 November 2026"](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129).
One run answers a set of 10 scrambled cubes in under 60 seconds, writing
`/output/<id>/solution.txt` for each — a move string in the half-turn metric
(`U`, `U2`, `U'`, …) that solves the cube as shortly as the search can manage.

## How it works

Herbert Kociemba's two-phase algorithm, implemented from scratch in `main.ts`:

- **Cube model** — cubie representation (corner/edge permutation + orientation)
  decoded from the 54-letter facelet string (Kociemba order U, R, F, D, L, B).
- **Coordinates** — twist (2,187), flip (2,048), slice-edge permutation
  (11,880), corner/edge permutation coordinates (20,160 / 1,320), and corner
  parity. Every move table and pruning table is generated in memory at startup
  from the code — no lookup data is shipped, so the whole repository stays
  far under the 1 MiB cap.
- **Search** — phase 1 drives the cube into the subgroup
  `<U, D, R2, F2, L2, B2>` by iterative deepening with pruning-table bounds;
  phase 2 finishes inside the subgroup the same way. Per cube, a fast first
  pass finds any solution of at most 22 moves, then a fixed **node budget**
  (13,333,333 search nodes) hunts for shorter ones on each of three axes —
  U/D, F/B and R/L as the phase-1 axis, reached by whole-cube rotations —
  keeping the shortest solution found. The budget is counted in nodes, never
  in wall-clock time, so two runs on the same set write byte-identical answers.

## Practice-set score

Run on the kit's practice set (10 cubes, scrambles of 16–18 moves, par 14–16):

| instance | moves | par | points |
|----------|------:|----:|-------:|
| i001 | 16 | 14 | 812,500 |
| i002 | 19 | 15 | 698,615 |
| i003 | 16 | 14 | 812,500 |
| i004 | 20 | 14 | 592,000 |
| i005 | 17 | 16 | 908,651 |
| i006 | 20 | 14 | 592,000 |
| i007 | 20 | 14 | 592,000 |
| i008 | 19 | 15 | 698,615 |
| i009 | 20 | 16 | 712,000 |
| i010 | 20 | 15 | 650,000 |

**Total practice score: 706,888 / 1,000,000** (mean 706.9 points per cube).
The house baseline (make.fun's own two-phase 1.0.0, first solution ≤ 22 moves)
scores **564,967** on the same set — this entry beats it by **141,921**.

## Run it

```sh
# On the kit's practice set:
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts

# Score the answers with the kit's scorer:
MAKEFUN_OUTPUT_DIR=out MAKEFUN_REFERENCE_DIR=practice/reference \
  MAKEFUN_SCORES_DIR=scores node program/scorer/score.ts
```

In the grading sandbox it runs as `node /bot/main.ts`, reading `/input/<id>/cube.txt`
and writing `/output/<id>/solution.txt`. Node 22 strips the TypeScript types
natively — nothing to install, no network, deterministic output.

## Layout

- `main.ts` — the whole solver: cube model, coordinates, tables, search, driver.
- `LICENSE` — MIT.

## License

MIT — see [LICENSE](LICENSE).
