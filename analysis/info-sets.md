# What feedback would improve Boardly?

Generated 2026-12-07T03:37:57.804Z from 100 games. Each information set is simulated with 500,000 random games (seed 32567781).

The player makes a uniformly random first guess, then guesses uniformly at random among unguessed games that are still consistent with all feedback in that information set. This is the same model as the main distribution analysis.

## Cumulative success

| Information available | After 1 | After 2 | After 3 | After 4 | After 5 | Not solved | Reaches 20% at |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Year only (current game) | 0.99% | 3.9% | 9.87% | 19.35% | 31.42% | 68.58% | 5 |
| Rank only | 1% | 2.96% | 6.74% | 13.24% | 23.14% | 76.86% | 5 |
| Players only | 0.98% | 7.29% | 17.36% | 26.11% | 32.33% | 67.67% | 4 |
| Play time only | 1% | 3.91% | 9.87% | 19.03% | 29.92% | 70.08% | 5 |
| Mechanics only | 0.98% | 47.04% | 86.92% | 97.91% | 99.77% | 0.24% | 2 |
| Year + rank | 1% | 6.33% | 21.96% | 48.3% | 74.56% | 25.44% | 3 |
| Year + players | 0.97% | 14.79% | 38.43% | 58.95% | 74.57% | 25.43% | 3 |
| Year + play time | 0.98% | 8.22% | 28.57% | 56.99% | 78.85% | 21.15% | 3 |
| Year + mechanics | 1% | 56.93% | 93.62% | 99.56% | 99.99% | 0.01% | 2 |
| Year + rank + players | 0.97% | 21.27% | 55.98% | 81.57% | 94.46% | 5.54% | 2 |
| Year + rank + play time | 0.99% | 12.97% | 47.3% | 81.46% | 96.08% | 3.92% | 3 |
| Year + rank + mechanics | 0.99% | 63.39% | 96.79% | 99.9% | 100% | 0% | 2 |
| Year + players + play time | 0.97% | 25.55% | 61.76% | 83.84% | 93.55% | 6.45% | 2 |
| Year + players + mechanics | 0.99% | 70.07% | 97.74% | 99.94% | 100% | 0% | 2 |
| Year + play time + mechanics | 0.99% | 65.51% | 96.83% | 99.87% | 100% | 0% | 2 |
| All numeric (year + rank + players + play time) | 0.98% | 33.09% | 76.48% | 95% | 99.23% | 0.77% | 2 |
| All feedback (numeric + mechanics) | 0.98% | 81.9% | 99.62% | 100% | 100% | 0% | 2 |
| Rank binary search (rank visible) | 1% | 3% | 7% | 15% | 31% | 69% | 5 |
| Pure random (no feedback) | 1% | 2% | 3% | 4% | 5% | 95% | never |

## Chance the fifth guess is correct

This is conditional on the game still being unsolved after four guesses.

| Information available | 1st guess | 2nd guess | 3rd guess | 4th guess | 5th guess | Best within 5 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Year only (current game) | 0.99% | 2.94% | 6.22% | 10.52% | 14.96% | 14.96% |
| Rank only | 1% | 1.98% | 3.89% | 6.97% | 11.41% | 11.41% |
| Players only | 0.98% | 6.37% | 10.86% | 10.58% | 8.42% | 10.86% |
| Play time only | 1% | 2.94% | 6.2% | 10.17% | 13.45% | 13.45% |
| Mechanics only | 0.98% | 46.52% | 75.31% | 84.01% | 88.76% | 88.76% |
| Year + rank | 1% | 5.38% | 16.69% | 33.76% | 50.79% | 50.79% |
| Year + players | 0.97% | 13.96% | 27.74% | 33.34% | 38.04% | 38.04% |
| Year + play time | 0.98% | 7.31% | 22.18% | 39.79% | 50.82% | 50.82% |
| Year + mechanics | 1% | 56.5% | 85.19% | 93.05% | 96.93% | 96.93% |
| Year + rank + players | 0.97% | 20.49% | 44.1% | 58.13% | 69.92% | 69.92% |
| Year + rank + play time | 0.99% | 12.1% | 39.45% | 64.83% | 78.87% | 78.87% |
| Year + rank + mechanics | 0.99% | 63.03% | 91.22% | 96.75% | 98.28% | 98.28% |
| Year + players + play time | 0.97% | 24.82% | 48.64% | 57.74% | 60.11% | 60.11% |
| Year + players + mechanics | 0.99% | 69.77% | 92.43% | 97.39% | 98.98% | 98.98% |
| Year + play time + mechanics | 0.99% | 65.17% | 90.79% | 95.89% | 97.7% | 97.7% |
| All numeric (year + rank + players + play time) | 0.98% | 32.43% | 64.84% | 78.73% | 84.62% | 84.62% |
| All feedback (numeric + mechanics) | 0.98% | 81.72% | 97.89% | 99.58% | 100% | 100% |
| Rank binary search (rank visible) | 1% | 2.02% | 4.12% | 8.6% | 18.82% | 18.82% |
| Pure random (no feedback) | 1% | 1.01% | 1.02% | 1.03% | 1.04% | 1.04% |

## Notes

- **Year only** is the current game: the dropdown shows only name and year, so the year comparison is the only feedback that can filter the options.
- **Rank only** uses random guessing among rank-consistent games, so it is a lower bound. A rank-aware player can binary-search and cover 31 of the 100 ranks in five guesses (see `guess-distribution.md`).
- **Mechanics** feedback is the intersection of the guessed game's mechanics with the hidden game's mechanics. The player can filter to games that share exactly the matched subset of the guessed game's mechanics.
- Adding information helps because it shrinks the candidate set, not because it changes the first guess: the first guess is always random.
- The year-only row uses 500,000 trials; the main distribution analysis uses 5,000,000, so the two differ slightly.

## Files

Machine-readable results are in `analysis/info-sets.json`.

