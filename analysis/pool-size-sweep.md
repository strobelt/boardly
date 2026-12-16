# Boardle pool-size sweep

Generated 2026-12-16T01:51:29.029Z from nested prefixes of the 2026-12-15 BGG Top 500 snapshot. Each pool contains ranks 1..N, so the rows are directly comparable. N=100 is the snapshot's Top 100, not the shipped `games.edn`; the shipped control is 31.5% year-only.

The random-consistent models play 200,000 games per row (seed 1592594996); the greedy benchmark plays every target once.

## Main results

| Pool | Year-only solved | Year-only avg | Rank-only solved | Year + rank solved | All numeric solved | All feedback solved | All feedback avg | All feedback guess 2 | All feedback unique after 1 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 31.5% | 3.91 | 71.6% | 97.6% | 100.0% | 100.0% | 2.11 | 86.9% | 80.1% |
| 200 | 17.4% | 3.98 | 52.2% | 90.1% | 99.8% | 100.0% | 2.23 | 77.0% | 66.5% |
| 300 | 11.9% | 4.00 | 40.5% | 81.0% | 99.6% | 100.0% | 2.35 | 66.4% | 54.2% |
| 400 | 9.2% | 4.01 | 33.4% | 72.8% | 99.1% | 100.0% | 2.44 | 58.6% | 45.8% |
| 500 | 7.5% | 4.01 | 28.2% | 65.8% | 98.5% | 100.0% | 2.50 | 53.4% | 40.2% |

## Greedy benchmark

The greedy benchmark is a heuristic, not a proven optimal strategy.

| Pool | Year-only random | Year-only greedy | All-feedback random | All-feedback greedy |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 31.5% | 42.0% | 100.0% | 100.0% |
| 200 | 17.4% | 22.0% | 100.0% | 100.0% |
| 300 | 11.9% | 15.7% | 100.0% | 100.0% |
| 400 | 9.2% | 11.5% | 100.0% | 100.0% |
| 500 | 7.5% | 9.6% | 100.0% | 100.0% |

## Reading the sweep

- **Year-only difficulty is driven by pool size.** The current UI has no way to use the extra feedback, so a larger pool mostly adds more games per year. The win rate falls as N grows while the average winning game stays near four guesses.
- **All-feedback filtering is size-insensitive on win rate.** It stays at 100% because the filter always leaves the answer in a small list. The cost of a larger pool shows up as one extra guess on average, not as losses.
- **Pool size is a difficulty knob for the current UI; auto-filtering is not.** If you want a middle difficulty, choose a pool size between 100 and 500 (year-only) rather than enabling an all-feedback filter.

## Caveats

- The pools are nested prefixes of the 2026-12-15 snapshot. A real "Top 200" may be selected by a different rule (for example, a rating or popularity floor), which would change the year mix and the win rate.
- The random-consistent model is a lower bound; the greedy benchmark is a heuristic. Real players fall between them.
- The results are pool averages. Individual daily puzzles vary.

