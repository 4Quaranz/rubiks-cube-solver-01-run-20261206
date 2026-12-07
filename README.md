# Rubik's Cube Solver — Two-Phase, Short Solutions

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/4Quaranz/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/4Quaranz/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A from-scratch two-phase Rubik's Cube solver (Kociemba's idea, implemented here from first principles). Phase 1 drives the cube into the subgroup where every corner and edge is oriented and the middle-slice edges sit in their slice; phase 2 finishes inside that subgroup. Both phases are iterative-deepening searches over coordinates, pruned by breadth-first tables built at startup (flip×slice, twist×slice for phase 1; corner×slice-permutation and edge×slice-permutation for phase 2). Phase 1 is enumerated once per opening move so the subgroup states it reaches actually differ, every arrival gets a phase-2 attempt capped so one bad state cannot eat the budget, and the shortest total found wins. Every solution is replayed on the cube and only written when it provably solves it.

Practice set (official scorer): **624,043 / 1,000,000** — the house baseline (two-phase 1.0.0) scores 564,967 on the same set, so this entry is **+59,076 (+10.5%) above the baseline**. Solutions average 20.0 moves on the practice set (baseline 21.8). Over 30 random 16–18-move scrambles: 30/30 solved, 19.57 moves on average, worst 21.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22, no dependencies, no network, deterministic: fixed node budgets, no clock, no randomness — two runs write the same bytes. Whole-set runtime is about 13 seconds locally, inside the 60-second wall.

<sub>Entered on [make.fun](https://make.fun/?ref=scveefga&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards</sub>
