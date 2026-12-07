# Boardly guess distribution

Generated 2026-12-07T03:23:46.976Z from 100 games.

The current game only exposes each game's **name and year** in the dropdown. The first guess is random, and later guesses are random among unguessed games whose year is still consistent with the feedback (exact / later / earlier).

The current-game percentages come from 5,000,000 simulated games. The BGG rank comparison is calculated exactly: the player can see ranks and binary-searches the target rank with at most five guesses.

## Distribution

| Strategy | 1 guess | 2 guesses | 3 guesses | 4 guesses | 5 guesses | Not solved |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Current game (name/year only) | 1% | 2.92% | 5.98% | 9.49% | 12.13% | 68.49% |
| BGG rank order (rank visible) | 1% | 2% | 4% | 8% | 16% | 69% |
| Pure random (no feedback) | 1% | 1% | 1% | 1% | 1% | 95% |

Percentages are rounded and may not sum to exactly 100%.

## Summary

- **Current game (name/year only)**: 31.51% solved within 5 guesses; average 3.915 guesses when solved.
- **BGG rank order (rank visible)**: 31% solved within 5 guesses; average 4.161 guesses when solved.
- **Pure random (no feedback)**: 5% solved within 5 guesses; average 3 guesses when solved.

## What this means

- **Current game:** the dropdown only shows name and year, so the year comparison is the only feedback that can narrow the options. With random guessing inside the discovered year range, the player solves the game about one third of the time.
- **BGG rank order:** this hypothetical assumes the player knows every BGG rank (ranks are not in the dropdown) and uses rank feedback to binary-search. It covers at most 31 of the 100 ranks within five guesses.
- **Pure random:** without year filtering or rank access, five guesses only cover 5% of the games.

## Notes

- A game is counted as *not solved* when it is still not identified after five guesses.
- The current-game simulation never guesses the same game twice and uses exact year matches to lock onto the target's year.
- The rank comparison uses rank feedback only; it does not use year, players, playtime, or mechanics.

## Files

Machine-readable results are in `analysis/guess-distribution.json` and `analysis/guess-distribution.csv`.

