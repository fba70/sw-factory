# Archive

These documents are history. They record how the factory was planned and what the spikes measured. Do not follow them as instructions. The code and the living docs in [`docs/`](..) win wherever they disagree.

| File | What it was |
|---|---|
| [phase-2-contract.md](phase-2-contract.md) | Phase 2 plan: the pure decision function and the PR, merge and stop loop. Its invariants were partly replaced by Phase 3. |
| [phase-3-contract.md](phase-3-contract.md) | Phase 3 plan: retry, takeover, hand back, dismiss, `Lens` and the Command box. |
| [phase-4-contract.md](phase-4-contract.md) | Phase 4 plan: the harness registry, the Connect screen and sealed credentials. |
| [v1-port-map.md](v1-port-map.md) | What V2 copied, adapted or rewrote from V1 and from Render's template. |
| [spikes/](spikes) | Desk research and live measurements on Render (S1 to S6), the Codex, Cursor and Grok ACP spikes, and the agent browser spike. |
| [spikes/07-pstack-in-sandboxes.md](spikes/07-pstack-in-sandboxes.md) | Spike 07: how to pin pstack in the base image, how each harness finds skills and what the catalog costs per turn, and a draft `factory` skill that shrinks `PREAMBLE`. |

Read one when you need the reasoning behind a decision, for example the operator decisions in a phase contract or the measurement behind a constraint in [architecture.md](../architecture.md). All phases are merged, so none of these describe work that is still to do.
