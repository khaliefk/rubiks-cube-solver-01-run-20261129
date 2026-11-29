# Cube Solver — a two-phase Rubik's cube solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/khaliefk/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/khaliefk/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

One program answers all 10 cubes of a set. It reads each `cube.txt`
(Kociemba facelet string, 54 letters), solves it, and writes the moves to
`solution.txt`. Nothing to install, no network, no clock reads: every
search budget is counted in nodes, so two runs write the same bytes.

## How it solves

It is a two-phase solver in the style of Kociemba's algorithm, written from
scratch in TypeScript. Phase 1 orients every cubie and puts the middle
slice back in place. Phase 2 finishes the cube inside that subgroup.
Pruning tables for both phases are built at startup by breadth-first
search from the solved state.

For each cube it gathers a bunch of distinct phase-1 states, ranks them by
phase-1 length plus the phase-2 lower bound, then runs an optimal
phase-2 search on the most promising ones and keeps the shortest total.
If nothing comes out of that within budget, it spends a large budget on
the single best state, so every cube still gets a solution.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22 or later. On the practice set it scores 594,476 of 1,000,000
(17 to 24 moves a cube), against the house baseline's 564,967.

## Layout

- `main.ts` — the whole solver: cube model, coordinates, move and pruning
  tables, both searches, and the input/output loop.
- `LICENSE` — MIT.
