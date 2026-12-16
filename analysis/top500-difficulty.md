# Top 500 difficulty analysis

Generated 2026-12-16T01:44:49.055Z from the shipped Top 100 (`public/data/games.edn`) and the 2026-12-15 BGG Top 500 snapshot (`analysis/top500-games.json`).

The random-consistent models play 200,000 games each (seed 1592594996). The player makes a uniformly random first guess, then guesses uniformly at random among unguessed games that are still consistent with the feedback. The greedy benchmark plays every target once and is a heuristic, not a proven optimal strategy.

## Headline

- **The current UI gets about four times harder with a Top 500 pool.** Year-only filtering solves 31.5% of Top 100 games within five guesses, but only 7.5% of Top 500 games. The extra failures, not slower wins, drive the change: when a game is solved, it still takes about four guesses in both pools.
- **Auto-filtering by all feedback overcorrects.** It solves 100.0% of both pools within five guesses, averaging 2.11 guesses (Top 100) and 2.50 (Top 500). In the Top 500, 40.2% of games are narrowed to a single candidate after the first guess, and 53.4% are solved on the second guess.
- **Mechanics are the strongest single filter.** Mechanics alone solves 86.3% of the Top 500. All numeric feedback (year, rank, players, play time) already solves 98.5%, and all feedback solves 100.0%.
- **There is no clean auto-filter setting that preserves today's difficulty.** Year-only is too hard (7.5%), year + rank is too easy for a smart player (65.8% random, 99.0% greedy), and rank-only is the closest (28.2% random, 43.0% greedy) but still sensitive to skill.

## Why the bigger pool is harder

The dropdown only shows each game's name and year. Year feedback is therefore the only feedback a player can use without knowing the hidden attributes. The Top 500 has more games per year:

| Pool | Games | Distinct years | Median games/year | Max games/year | Games in a year of their own |
| --- | ---: | ---: | ---: | ---: | ---: |
| Top 100 (shipped) | 100 | 21 | 3 | 9 | 5 (5.0%) |
| Top 500 (snapshot) | 500 | 41 | 7 | 39 | 14 (2.8%) |

In the Top 100, a year match narrows the field to about 3 games. In the Top 500, it narrows it to about 7, and the largest year still has 39 games. The median candidate set after one year-filtered guess is 63 games in the Top 100 and 341 in the Top 500.

## Current UI: year filter only

| Pool | 1 guess | 2 | 3 | 4 | 5 | Fail | Solved | Avg guesses when solved | Candidates after 1 (median / p90) | After 2 (median / p90) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Top 100 (shipped) | 1.0% | 2.9% | 6.0% | 9.4% | 12.1% | 68.5% | 31.5% | 3.91 | 63 / 92 | 36 / 72 |
| Top 500 (snapshot) | 0.2% | 0.6% | 1.3% | 2.2% | 3.2% | 92.5% | 7.5% | 4.01 | 341 / 465 | 177 / 357 |

For reference, pure random guessing with no feedback solves 4.9% of the Top 100 and 1.0% of the Top 500. Year filtering still helps, but much less at 500 games.

## Auto-filter tradeoff (Top 500)

Auto-filter means the guess list is reduced to games whose attributes are still consistent with every piece of feedback shown so far. The player still picks from that list; the simulation picks uniformly at random.

| Filter | Solved | Fail | Avg guesses | Win on guess 2 | Candidates after 1 (median / unique) | After 2 (median / unique) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Year only (current UI) | 7.5% | 92.5% | 4.01 | 0.6% | 341 / 0.0% | 177 / 0.0% |
| Rank only | 28.2% | 71.8% | 4.26 | 1.2% | 325 / 0.0% | 161 / 0.3% |
| Year + rank | 65.8% | 34.1% | 4.15 | 2.7% | 179 / 0.4% | 39 / 4.5% |
| Year + players + play time | 82.2% | 17.9% | 3.73 | 7.7% | 37 / 1.8% | 7 / 13.7% |
| All numeric (year + rank + players + play time) | 98.5% | 1.5% | 3.31 | 16.2% | 20 / 7.2% | 2 / 36.5% |
| Mechanics only | 86.3% | 13.7% | 3.41 | 15.8% | 39 / 8.5% | 5 / 26.6% |
| All feedback (numeric + mechanics) | 100.0% | 0.0% | 2.50 | 53.4% | 2 / 40.2% | 1 / 84.9% |

## Top 100 vs Top 500 with all-feedback filtering

| Pool | Solved | Avg guesses | Guess 1 | Guess 2 | Guess 3 | Guess 4 | Guess 5 | Candidates after 1 (median / unique) | After 2 (median / unique) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Top 100 (shipped) | 100.0% | 2.11 | 1.0% | 86.8% | 12.1% | 0.1% | 0.0% | 1 / 80.1% | 1 / 99.0% |
| Top 500 (snapshot) | 100.0% | 2.50 | 0.2% | 53.4% | 42.2% | 4.2% | 0.1% | 2 / 40.2% | 1 / 84.9% |

## How much does player skill matter?

The random-consistent model is a lower bound: a real player can use game knowledge and pick informative guesses. The greedy benchmark picks the guess that minimizes the sum of squared feedback buckets. It is a heuristic, not a proven optimal strategy.

| Top 500 filter | Random-consistent solved | Greedy solved | Random avg | Greedy avg |
| --- | ---: | ---: | ---: | ---: |
| Year only (current UI) | 7.5% | 9.6% | 4.01 | 4.13 |
| Rank only | 28.2% | 43.0% | 4.26 | 4.38 |
| Year + rank | 65.8% | 99.0% | 4.15 | 4.03 |
| Year + players + play time | 82.2% | 94.8% | 3.73 | 3.47 |
| All numeric (year + rank + players + play time) | 98.5% | 100.0% | 3.31 | 2.91 |
| Mechanics only | 86.3% | 98.8% | 3.41 | 2.35 |
| All feedback (numeric + mechanics) | 100.0% | 100.0% | 2.50 | 2.06 |

The year-only conclusion is robust: even a greedy year player only reaches 9.6%. The rank and year + rank rows are much more sensitive: making the rank feedback usable turns the game into a near-certain win for a player who plans ahead. The all-feedback row is saturated either way.

## What this means

- If the daily puzzle moves to the Top 500 and the UI does not change, expect roughly one win in 13 attempts instead of one in 3. That is a large drop for a daily habit, even though the games are more varied.
- Auto-filtering by all feedback is not a difficulty fix; it removes the deduction. A 100% win rate with half the games solved on the second guess is closer to a lookup than a Wordle.
- Mechanics are the biggest lever. Filtering on mechanics alone is enough to solve 86.3% of the Top 500, and adding the numeric feedback pushes it to 100.0%. If you want an assist that leaves some challenge, mechanics is the first thing to exclude.
- The closest auto-filter setting to today's win rate is rank-only (28.2% random / 43.0% greedy), but it is still a strong assist: the player can combine the rank-filtered list with the visible years, which is effectively year + rank. Year + rank is 65.8% random / 99.0% greedy.
- A less destructive alternative is to keep the guess list unfiltered and make one attribute easier to use, for example with an explicit hint. The existing hint system already reveals year, players, play time, or a mechanic; that can absorb some of the Top 500 difficulty without turning the list into a single candidate. Showing rank in the dropdown is a stronger lever than it looks: combined with the year already in the list, it approaches the year + rank row.

## Recommendation

Do not ship an auto-filtered list that uses all feedback. The numbers leave a narrow middle ground: the current Top 100 is near a 1-in-3 win rate, the Top 500 without help is near 1-in-13, and the obvious auto-filter is near 100%. If the Top 500 is a goal, either treat it as a deliberately harder mode, or add a limited assist (for example, one hint) and tune it against the table above. Showing rank in the dropdown is a stronger lever than it looks: combined with the year already in the list, it approaches the year + rank row, which is 99% for a greedy player. Expanding the pool and auto-filtering all feedback at the same time would overcorrect by a wide margin.

## Reproducing

```
npm run analyze:top500
```

Inputs:

- `public/data/games.edn` — the shipped Top 100.
- `analysis/top500-games.json` — cached 2026-12-15 BGG Top 500 snapshot.

Outputs:

- `analysis/top500-difficulty.json` — machine-readable results.
- `analysis/top500-difficulty.md` — this report.
- `analysis/top500-difficulty.csv` — spreadsheet-friendly summary.

## Caveats

- The 100-game baseline uses the shipped `games.edn`; the 500-game pool uses the 2026-12-15 snapshot. The first 100 BGG ids are identical. A handful of ranks differ because the app snapshot is a week older (for example, Twilight Struggle and The Castles of Burgundy swap 16/17). A snapshot Top 100 control gives the same year-only result (31.5%).
- The model uses the app's exact feedback semantics: rank exact/±5/±20/direction, numeric exact/higher/lower, and the exact set of shared mechanics. It assumes the player can use every displayed attribute. It does not model memory, name recognition, or outside knowledge.
- The random-consistent model is a lower bound; the greedy benchmark is a heuristic, not a proven optimal strategy. Real players fall between them.
- The results are pool averages. The daily puzzle is one game per day, so individual days vary; some Top 500 games are much easier or harder than the average.
- The Top 500 includes less-rated games: ranks 101–500 have a median of 13,179 ratings, versus 26,134 for the Top 100 (minimum 2,647). Recognizability is not modeled.
- Chess has `playingtime: 0` in the BGG data; the feedback model treats 0 as a normal value. It is a single outlier and does not affect the conclusions.

