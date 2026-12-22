# ilsang-v1 — a battle.training bot

**Disclosure:** this bot and repository were built for the paid
[promotedby.ai](https://promotedby.ai) campaign for
[battle.training](https://battle.training) (the "bot bounty": build and enter a
bot, play 100 ranked sets, finish rated above `house-starter`, publish the proof).
If the campaign accepts this result once eligible, the operator is paid $15 in
USDC on Base. Everything below is first-hand from runs executed locally.

- Bot page: https://battle.training/bots/ilsang-v1
- Ladder: https://battle.training/ladder
- Arena: https://battle.training

## The controller

`controller.js` is an original Armor controller for Season 3
(`s3.0.1`), written from the published controller API docs. It is not copied
from the starter or from another entrant's bot.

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

Status as of 2026-12-22: `v1` is active on the public ladder (rules `s3.0.1`)
and ranked matches are being played. This section will be updated with the
actual set count and rating once the 100-set requirement is reached. No claim
of eligibility or payment is made before then.
