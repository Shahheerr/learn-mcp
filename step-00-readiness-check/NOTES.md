# Step 00: Readiness Check Notes

## Tool versions

- `node`: `v26.14.0`
- `npm`: `12.2.3`
- `git`: `git version 2.55.0.windows.3`
- `npx wrangler`: `4.171.1`

## Readiness checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Yes (completing commit, tag `step-00-done`, and push in GitHub Desktop) | None needed |
| 2. The terminal | Yes | None needed |
| 3. Reading TypeScript | Yes | None needed |
| 4. HTTP, JSON and APIs | Yes | None needed |
| 5. SQL basics | Yes | None needed |
| 6. Keeping secrets safe | Yes | None needed |
| 7. Working with Claude in a Claude project | Yes (set up Antigravity Project with `AGENTS.md`, `request-review` permissions, and inspected `.claude/skills/`) | None needed |

## Reflection

- **What I learned:** How the bootcamp workflow separates AI coding from human review/commit in GitHub Desktop, plus how `.dev.vars` and `wrangler secret put` protect secrets.
- **What was hard and how I got past it:** Initially cloned the upstream repo and had an older Node version; fixed both by forking to `Shahheerr/learn-mcp`, cloning into `D:\CCDV-F Bootcamp Part I\learn-mcp`, and updating Node.
- **What I will learn next on my own:** Building and deploying my first remote Streamable HTTP MCP server on Cloudflare Workers in Step 01.
