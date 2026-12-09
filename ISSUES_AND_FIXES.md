**Schrödinger's Chess AI Analysis (from repo + ~17 game exports)**

The game is standard chess geometry + special rules, but **movement power is randomly permuted** at start (preserving counts: 8 pawns, 2N, 2B, 2R, 1Q, 1K per side). Visual identity is fixed and public; actual power is private. The piece with **King power is the only royal** (check/checkmate targets it). AI sees only its own powers + public board/history and maintains a **belief set** of candidate powers for each opponent piece. It samples 2–3 consistent worlds (respecting remaining capacities + observed move shapes), then runs iterative-deepening alpha-beta + quiescence on those worlds and averages scores.

### High-level performance from the reports
- Human (usually Black) wins by checkmate in the majority of decisive games.
- Draws: insufficient material or stalemate (several long endgames).
- AI wins occasionally when it gets lucky power rolls or human blunders.
- Search telemetry shows frequent **depth 0–2** (sometimes 0 with 0 nodes), late-game spikes to depth 7–9 when material is low, and many root candidates early that collapse later. Time budget (~1.8 s) is often exhausted before useful depth.

### Repeated / systemic failure modes

1. **Catastrophic opening/midgame material haemorrhaging**  
   AI frequently loses high-value pieces (or allows infiltration) in the first 10–20 plies. Examples:
   - Visual pawns with Queen/Rook power are sacrificed or left hanging.
   - Pieces with King power are left exposed and captured early.
   - AI “develops” by moving a high-power piece into enemy territory where it is immediately taken by a piece whose power AI has not yet constrained.  
   Cause: evaluation treats material classically, but belief sampling is weak early (almost all powers still possible). Move-ordering and hanging-piece logic are not strong enough under uncertainty. InfiltratorPenalty / attackPressure terms exist but activate too late or with insufficient weight.

2. **Belief engine is under-powered and brittle**  
   - `updateBeliefs` only filters by pure geometric shape of the last move + a few hard-coded specials (castling → King+Rook, diagonal-empty → Pawn, promotion rank).  
   - No tracking of *negative* evidence (piece that *could* have captured/checked but didn’t), no remaining-capacity global propagation beyond the sampler, no Bayesian updating, no “this piece has never moved like a Queen” soft prior.  
   - When a candidate list empties it falls back to a default set that still includes almost everything.  
   - Promotion handling increments a counter but does not properly re-open or re-weight the new power possibilities for that piece ID.  
   Result: AI often plays as if opponent pieces are still completely unknown long after they have revealed themselves.

3. **Endgame “endless king dance” / failure to convert**  
   Classic pattern in the long draws and some losses:
   - AI has large material advantage + King-power piece still on board.
   - Opponent is reduced to King + 0–1 minor or a few pawns.
   - AI shuffles its own King or low-value pieces around the edge while the enemy King walks forever.
   - Stalemate or 50-move / threefold finally appears, or human promotes and turns the tables.  
   The `mopUpBonus` (edge distance, king proximity, mobility restriction, checks) is present and tries to address exactly this, but:
   - Scale is too gentle when piece count is still >4–6.
   - Search depth collapses in many endgame plies (telemetry shows depth 0 or empty candidate lists).
   - No explicit mate-net / opposition / opposition-breaking heuristics, no tablebase-style knowledge for K+Q vs K, K+R vs K, etc. under the power-permutation rules.
   - Promotion of own pawns is not prioritised hard enough; AI sometimes leaves a passed pawn idle while dancing.

4. **Search / horizon / time-control issues**
   - Many early plies report depth 0 / 0 nodes / 0 root candidates → AI is essentially moving randomly or taking the first legal move.
   - Quiescence is capture+check only; quiet promotions, quiet checks that force king retreats, and quiet infiltrations are missed.
   - World sampling is only 3 worlds and is re-done every move; consistency across plies is weak.
   - Candidate moves are required to be legal in *every* sampled world → when beliefs are still broad this prunes aggressively useful moves that are only legal in the more probable worlds.
   - No aspiration windows, no null-move, no late-move reductions, no singular extensions for checks — all standard tools that help convert endgames.

5. **Special-rule & edge-case gaps visible in games**
   - Castling rights are tracked by *power*, but AI sometimes loses the right without realising the opponent still has a Rook-power piece on the edge.
   - En-passant detection in beliefs is almost non-existent.
   - Promotion: AI frequently under-values the threat of an opponent pawn reaching the last rank when the visual is not a pawn (or over-values its own).
   - King-capture win condition is handled, but AI does not treat “capture the royal piece” as an absolute priority when the royal is a visual pawn or knight that has wandered forward.
   - Insufficient-material detection is classical (K vs K, K+B/N vs K). Under power permutation a “Bishop-power” piece on the wrong colour or a “Knight-power” that cannot reach the king can still be winning or drawing in ways the rule misses; the engine can therefore declare draw too early or continue forever.

6. **Evaluation blind spots for this specific ruleset**
   - Material values are fixed classical values. A visual pawn that is actually a Queen is still only “worth” 100 until it moves; the eval never boosts the *possibility* of high power.
   - King-safety and PST are classical; they do not account for the fact that the royal piece may be a visual rook or bishop that has already moved far from the back rank.
   - No term for “information gain” (moves that force the opponent to reveal power).
   - No term that rewards keeping own high-power pieces safe while the opponent’s high-power possibilities are still open.

### Root causes (ordered by impact)
1. Belief system too crude → search is performed on nearly random worlds.
2. Time budget + candidate pruning → search depth collapses exactly when conversion is needed.
3. Evaluation / mop-up heuristics insufficiently aggressive for the “lone King (power)” case.
4. No explicit endgame knowledge or forced-mate search once material is decisive.
5. Missing negative-evidence and capacity-propagation in beliefs.

### Concrete recommendations to reach SOTA for this variant

**Belief layer (highest leverage)**
- Maintain probability distributions (or Dirichlet counts) instead of flat candidate lists.
- Global capacity constraint as a hard filter *before* sampling; re-normalise after every observation.
- Negative evidence: if a piece could have captured/checked with power X and did not, down-weight X.
- Separate “revealed by movement” vs “revealed by capture geometry” vs “revealed by special move”.
- Track promotion destinations and re-open the power set for the promoted piece with the correct remaining counts.
- Sample more worlds (8–16) with probability proportional to belief mass; keep a small set of “most-likely” worlds across plies for continuity.

**Search**
- Raise time budget or make it adaptive (more time in endgame / when material edge is large).
- Allow moves that are legal in the majority (or high-probability) of worlds, not only the intersection.
- Add check extensions, singular extensions for the royal piece, and a dedicated mate-search mode once `materialEdge > 900` and piece count ≤ 6.
- Quiescence should include quiet checks and promotions.
- Hash the belief state (or a fingerprint of the candidate sets) into the TT key so information is not wasted.

**Evaluation / conversion**
- Amplify `mopUpBonus` dramatically when opponent has only the royal + ≤1 piece; add explicit “force to corner / edge” and “reduce mobility to 0” terms.
- Add a “royal hunt” term that treats the enemy King-power piece as  the absolute priority target regardless of its visual.
- Promote passed pawns with extreme urgency once the board is sparse.
- Add a small “information” bonus for moves that shrink opponent candidate sets.

**Rules / edge cases**
- Strengthen insufficient-material / stalemate detection for the power-permutation case (a lone King-power vs King-power + immobile piece, etc.).
- Explicit 50-move and threefold already exist; make sure the AI does not cycle when it has a forced win.
- Castling / en-passant belief updates need the same care as ordinary moves.

**Testing / measurement**
- Replay the attached games under the new AI and measure:
  - material lost in first 15 plies,
  - ply at which the royal piece is identified,
  - conversion rate from +900 material edge,
  - frequency of depth-0 moves.
- Add synthetic positions: “K+Q vs K”, “K+R vs K”, “lone King-power on edge vs King-power + pawn”, etc., with various visual identities.

The current engine already has the right *architecture* (belief sampling + multi-world search + classical search primitives + some mop-up terms). The gaps are almost entirely in the quality of the belief model, the aggressiveness of endgame conversion, and the reliability of search depth under the time budget. Fixing those three areas turns the AI from “occasionally competent, frequently collapses” into a genuinely strong hidden-information player for this variant.


Below is a complete, prioritized roadmap. Fixes are ordered by impact × feasibility. Many can be implemented incrementally on the existing TypeScript engine.
1. Belief System (Highest Leverage – Fix First)
Current problems: Flat candidate lists, almost no negative evidence, weak capacity propagation, brittle promotion handling, no temporal consistency.
Best fixes:

Switch to probabilistic beliefsMaintain a probability distribution (or Dirichlet counts) over the 6 powers for every opponent piece.After every observation, apply Bayes / likelihood updates:$P(\text{power} | \text{move}) \propto P(\text{move} | \text{power}) \times P(\text{power})$.Geometry + blocking + special rules give exact likelihoods of 0 or 1 for most powers.
Global capacity as a hard constraint + soft priorKeep exact remaining counts of each power (updated on captures and promotions).Before sampling, filter any assignment that violates remaining counts.Use the multinomial prior induced by remaining counts as the prior for each piece.
Negative evidenceFor every opponent piece that could have captured/checked/moved further with power X but chose not to, multiply the likelihood of X by a decay factor (e.g. 0.3–0.6).This is the single biggest missing signal in the current code.
Promotion handlingWhen a piece reaches the promotion rank, clear its previous distribution and redistribute probability mass over {Q, R, B, N} while respecting the global promotion counter and remaining capacities.
Consistent world samplingSample 8–16 worlds (instead of 2–3) with probability proportional to the joint belief mass.Keep a small “core” set of high-probability worlds across plies (re-sample only the ones that became inconsistent).This gives the search continuity.
Belief fingerprint in the transposition tableHash the current candidate sets / probability vectors into the TT key so information is not wasted.

These changes alone will dramatically reduce the “AI still thinks everything is possible after 15 moves” problem.
2. Search & Move Selection
Best fixes:

Probability-weighted move legalityA move only needs to be legal in worlds whose total probability mass exceeds a threshold (e.g. 0.7–0.85), not in every world.This stops the current over-pruning of good moves.
Adaptive time & depthBase budget 1.8–2.5 s.Multiply by 1.5–2.5× when material edge > 600 or piece count ≤ 8 (conversion phase).Reduce early-game budget so more time is available later.
Stronger quiescenceInclude quiet checks, quiet promotions, and quiet moves that attack the enemy royal piece.
Check & royal extensionsExtend on checks and on any move that captures or attacks the piece that currently has highest King-power probability.
Mate-search modeOnce material edge > 900 and total pieces ≤ 6, switch to pure mate-distance search (or at least very high depth with mate extensions).
Move ordering improvementsPrioritize: captures of high-probability high-value pieces → checks → moves that shrink opponent belief entropy → infiltration captures → classical MVV-LVA.

3. Evaluation & Conversion (Kill the “Endless King Dance”)
Best fixes:

Aggressive mop-up scalingMake mopUpBonus scale much more steeply when opponent has only the royal + ≤1 piece.Add explicit terms:
Force enemy royal to edge/corner (Chebyshev + Manhattan).
Minimize enemy royal mobility.
Maximize own-piece proximity to enemy royal.
Heavy bonus for checks that reduce mobility further.

Royal-hunt priorityTreat the enemy piece with highest current King-power probability as a super-queen (value ≈ 15 000–20 000) regardless of its visual identity.This forces the AI to hunt the actual royal even when it looks like a pawn or knight.
Passed-pawn urgencyOnce the board is sparse, any passed pawn that can promote in ≤4 moves gets a huge bonus. Prefer promoting over dancing.
Stalemate / 50-move / threefold awarenessIn evaluation, heavily penalize positions that approach these draws when the AI has a winning material edge.
Information-gain term (optional but powerful)Small bonus for moves that force the opponent to reveal power (high expected entropy reduction).

4. Rules & Edge-Case Hardening

Improve insufficient-material detection for power-permuted pieces (e.g. a Bishop-power piece on the wrong color complex vs lone King-power can be a draw).
Explicitly handle the case where the royal is a visual non-King that has wandered.
Make promotion and en-passant belief updates as rigorous as ordinary move geometry.
Add unit tests for every failure mode seen in the 17 games (early material loss, long endgame dances, promotion races, etc.).

5. Implementation Priority Order (Practical Path)

Probabilistic beliefs + negative evidence + better capacity handling (1–2 weeks of focused work).
Probability-weighted legality + adaptive time + stronger quiescence.
Aggressive mop-up + royal-hunt eval + mate-search mode.
Consistent multi-world sampling + TT fingerprint.
Polish (promotion, specials, tests).

After these, the engine should already be vastly stronger and convert most +900 advantages.