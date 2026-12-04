<p align="center">
  <img src="public/logo.jpg" alt="Adentra" width="120" />
</p>

<h1 align="center">Adentra — AI Core (Preview)</h1>

<p align="center">
  <strong>The autonomous reasoning engine behind <a href="https://adentra.xyz">adentra.xyz</a>.</strong><br />
  No-code Web3 AI agents on Elysium — this repository is a preview of the brain only.
</p>

<p align="center">
  <a href="https://adentra.xyz">Live app — adentra.xyz</a> ·
  <a href="https://x.com/adentra_xyz">X — @adentra_xyz</a> ·
  <a href="https://github.com/Adentra-Agent/adentra">GitHub — Adentra-Agent/adentra</a>
</p>

## What this is

Adentra is a non-custodial, no-code AI agent platform for **trading automation**, **on-chain market research**, and **autonomous Web3 workflows** on Elysium (Chain ID `4663`). Every user keeps full custody of their wallet and signing keys at all times.

This repository contains a **preview of the AI core only** — the two functions that do the thinking and the proving. The web frontend and the backend setup are intentionally not included.

## What is inside

```text
functions/
  agent-runner/index.ts       # The brain: autonomous evaluation engine
  seal-hourly-log/index.ts    # Hourly SHA-256 Merkle seals
public/
  logo.jpg                    # Adentra logo
LICENSE                       # MIT
```

## How the brain works

`functions/agent-runner/index.ts` runs one evaluation cycle:

1. **Load the agent** — instructions, category, and workflow guardrails.
2. **Read the chain** — live Elysium block number and gas price.
3. **Reason** — the agent's instructions and the chain snapshot are sent to a reasoning model (DeepSeek), which returns a structured decision:

   ```json
   {"action": "propose_swap" | "research_note" | "claim_fees" | "hold",
    "summary": "...", "rationale": "...",
    "amountUsd": 0, "estimatedSlippageBps": 0, "riskScore": 0,
    "targetToken": "..."}
   ```

4. **Enforce guardrails** — the decision is checked against hard ceilings before anything is recorded:
   - amount above `max_spend_usd` or slippage above `max_slippage_bps` → `blocked`
   - swaps or fee claims above `require_approval_above_usd` → `pending_approval` (a human must approve)
   - otherwise → `simulated` (recorded, never executed by the model itself)
5. **Record the run** — the decision and its reasoning are stored as an agent run.

The model never executes anything by itself. It proposes; guardrails and humans decide.

## Hourly seals

`functions/seal-hourly-log/index.ts` folds every agent run of the past hour into a verifiable SHA-256 Merkle root (`hourly_seals`). Anyone can verify continuous safe execution against the recorded seal.

## What is not here

- The web frontend (Agent Studio, Launch, Inbox, Explore, Docs) — live at [adentra.xyz](https://adentra.xyz).
- The backend setup (database schema, project configuration, environment) — not published in this preview.

To run these functions you need your own reasoning-model API key and database; deployment details are intentionally not part of this preview.

## Links

- Live app: https://adentra.xyz
- X: https://x.com/adentra_xyz
- Elysium: https://elysium.kinetiq.xyz
- Elysium Explorer: https://robin.etherscan.io

## License

MIT — see [LICENSE](LICENSE).
