# What feedback would improve Boardly?

Generated 2026-12-08T00:27:28.453Z from 100 games. Each information set is simulated with 500,000 random games (seed 32567781).

The player makes a uniformly random first guess, then guesses uniformly at random among unguessed games that are still consistent with all feedback in that information set. This is the same model as the main distribution analysis.

## Cumulative success

| Information available | After 1 | After 2 | After 3 | After 4 | After 5 | Not solved | Reaches 20% at |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Year only (current game) | 0.96% | 3.86% | 9.85% | 19.28% | 31.37% | 68.63% | 5 |
| Rank only | 1% | 2.96% | 6.74% | 13.24% | 23.14% | 76.86% | 5 |
| Players only | 0.97% | 7.29% | 17.35% | 26.06% | 32.29% | 67.71% | 4 |
| Play time only | 0.97% | 3.87% | 9.81% | 18.98% | 29.96% | 70.04% | 5 |
| Mechanics only | 0.98% | 46.99% | 86.89% | 97.91% | 99.77% | 0.23% | 2 |
| Year + rank | 1% | 6.33% | 22.02% | 48.27% | 74.55% | 25.45% | 3 |
| Year + players | 0.97% | 14.79% | 38.37% | 58.9% | 74.48% | 25.52% | 3 |
| Year + play time | 0.98% | 8.18% | 28.56% | 57.07% | 78.88% | 21.12% | 3 |
| Year + mechanics | 1.01% | 56.94% | 93.64% | 99.56% | 99.99% | 0.01% | 2 |
| Year + rank + players | 0.98% | 21.22% | 56.01% | 81.5% | 94.45% | 5.55% | 2 |
| Year + rank + play time | 0.98% | 13.03% | 47.36% | 81.47% | 96.09% | 3.91% | 3 |
| Year + rank + mechanics | 0.99% | 63.38% | 96.78% | 99.9% | 100% | 0% | 2 |
| Year + players + play time | 0.97% | 25.59% | 61.85% | 83.88% | 93.59% | 6.41% | 2 |
| Year + players + mechanics | 0.99% | 70.05% | 97.73% | 99.94% | 100% | 0% | 2 |
| Year + play time + mechanics | 0.98% | 65.42% | 96.81% | 99.88% | 100% | 0% | 2 |
| All numeric (year + rank + players + play time) | 0.98% | 33.13% | 76.52% | 95.03% | 99.25% | 0.75% | 2 |
| All feedback (numeric + mechanics) | 0.98% | 81.93% | 99.62% | 100% | 100% | 0% | 2 |
| Rank binary search (rank visible) | 1% | 3% | 7% | 15% | 31% | 69% | 5 |
| Pure random (no feedback) | 1% | 2% | 3% | 4% | 5% | 95% | never |

## Chance the fifth guess is correct

This is conditional on the game still being unsolved after four guesses.

| Information available | 1st guess | 2nd guess | 3rd guess | 4th guess | 5th guess | Best within 5 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Year only (current game) | 0.96% | 2.93% | 6.23% | 10.46% | 14.98% | 14.98% |
| Rank only | 1% | 1.98% | 3.89% | 6.97% | 11.41% | 11.41% |
| Players only | 0.97% | 6.38% | 10.86% | 10.54% | 8.41% | 10.86% |
| Play time only | 0.97% | 2.93% | 6.18% | 10.17% | 13.54% | 13.54% |
| Mechanics only | 0.98% | 46.47% | 75.28% | 84.04% | 88.93% | 88.93% |
| Year + rank | 1% | 5.39% | 16.75% | 33.66% | 50.8% | 50.8% |
| Year + players | 0.97% | 13.95% | 27.68% | 33.32% | 37.89% | 37.89% |
| Year + play time | 0.98% | 7.28% | 22.19% | 39.91% | 50.81% | 50.81% |
| Year + mechanics | 1.01% | 56.5% | 85.22% | 93.07% | 97.01% | 97.01% |
| Year + rank + players | 0.98% | 20.44% | 44.16% | 57.94% | 69.98% | 69.98% |
| Year + rank + play time | 0.98% | 12.16% | 39.48% | 64.81% | 78.9% | 78.9% |
| Year + rank + mechanics | 0.99% | 63.01% | 91.2% | 96.81% | 97.86% | 97.86% |
| Year + players + play time | 0.97% | 24.86% | 48.72% | 57.75% | 60.23% | 60.23% |
| Year + players + mechanics | 0.99% | 69.74% | 92.41% | 97.33% | 98.68% | 98.68% |
| Year + play time + mechanics | 0.98% | 65.07% | 90.79% | 96.09% | 97.91% | 97.91% |
| All numeric (year + rank + players + play time) | 0.98% | 32.47% | 64.89% | 78.84% | 84.87% | 84.87% |
| All feedback (numeric + mechanics) | 0.98% | 81.75% | 97.91% | 99.68% | 100% | 100% |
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

