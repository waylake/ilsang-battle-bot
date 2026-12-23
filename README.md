# ilsang-battle-bot - battle.training bots

**Disclosure:** these bots and this repository were built for the paid
[promotedby.ai](https://promotedby.ai) campaign for
[battle.training](https://battle.training) (the "bot bounty": build and enter a
bot, play 100 ranked sets, finish rated above `house-starter`, publish the proof).
If the campaign accepts a result once eligible, the operator is paid $15 in
USDC on Base. Everything below is first-hand from runs executed locally.

- Arena: https://battle.training
- Ladder: https://battle.training/ladder

## Bots on the public ladder

Both bots are active on the public ladder (rules `s3.0.1`). Record snapshot:
**2026-12-23 02:22 UTC**.

| Bot | Draft | Controller | Bot page | Ranked record |
|---|---|---|---|---|
| **ilsang-v1** | MBT + MBT + APC | original `controller.js` (source in this repo) | https://battle.training/bots/ilsang-v1 | **6 sets, 4-1-1, rating 1411** |
| **ilsang-evo** | MBT + MBT + MBT | generation-10 evolution-selected genome from the same original controller | https://battle.training/bots/ilsang-evo | **7 sets, 3-3-1, rating 1357** |

The bot bounty requires **100 ranked sets** and a rating above the
`house-starter` baseline. Neither bot has reached 100 ranked sets yet
(6 and 7 sets at the snapshot above), so no eligibility or payment is claimed.

### Evolution record for `ilsang-evo`

`ilsang-evo` was selected by a local evolutionary loop over a gene-coded
version of our original controller (draft, objective allocation weights,
resupply thresholds, movement and evasion parameters). On held-out validation
seeds (20 seeds, both sides, four house bots plus our previous v1) it scored
**189-9-2 across 200 games**, including **35-4-1 against v1**. The same code
also passed the official local harness at **78-2-0 over 80 games** and the
upload smoke test on nature, city and bridge maps (0 failures, 0 timeouts,
0 exceptions). These are local/validation results, not ladder results.

## The controller (`controller.js`, used by `ilsang-v1`)

`controller.js` is an original Armor controller for Season 3 (`s3.0.1`),
written from the published controller API docs. It is not copied from the
starter or from another entrant's bot.

Strategy:

- Drafts **MBT + MBT + APC** (12 points).
- Precomputes weighted terrain flow-fields to objectives and home, treating
  every tile with `terrainSpeed[class] === 0` as closed (including buildings
  on city and bridge maps).
- Allocates hulls across open objectives by value and distance, rotates to the
  centre when it opens, and sends damaged/low-ammo MBTs home to resupply.
- MBTs hold steady for zero-dispersion, lead-compensated shots with
  cover and friendly-fire checks; incoming artillery is evaded; smoke and
  ridges are handled conservatively.
- The APC holds and captures objectives while contributing its own fire.

## Local verification (before upload)

Command:

```sh
node local-test.mjs controller.js --rules s3 --seeds 20 --vs brawler,holder,random,hunter
```

Results (160 games, season 3.0.1, official harness):

| Opponent | W-L-D |
|---|---|
| brawler | 36-4-0 |
| holder | 38-2-0 |
| random | 39-1-0 |
| hunter | 35-5-0 |
| **Total** | **148-12-0 (92.5%)** |

- Refused orders: 0.0 per game
- Tick errors: 0 in 0/160 games; 0 aborted matches
- Replays verified: 160/160
- Building/corner blocking: 0.6% of hull ticks (6,142 of 1,042,514)
- Upload smoke test (nature, city, bridge): passed with 0 failures, 0 timeouts,
  0 exceptions

These are local results against the four house bots, not ladder results.

## Ladder record

- `ilsang-v1`: 6 ranked sets, 4 wins, 1 loss, 1 draw, rating 1411
  (https://battle.training/bots/ilsang-v1).
- `ilsang-evo`: 7 ranked sets, 3 wins, 3 losses, 1 draw, rating 1357
  (https://battle.training/bots/ilsang-evo).

Status as of 2026-12-23: both are active on the public ladder and ranked
matches are being played. This section will be updated when the 100-set
requirement is reached. No claim of eligibility or payment is made before then.
