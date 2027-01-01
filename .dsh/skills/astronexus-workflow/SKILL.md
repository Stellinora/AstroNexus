---
name: astronexus-workflow
description: Standing workflow for every AstroNexus turn. Load at the start of each user request, before searching or editing.
whenToUse: Every AstroNexus user request, at the start of the turn.
---

# AstroNexus standing workflow

1. **Read-only first.** When the user raises a problem, only search, read, or reproduce. Do not edit, commit, push, install, or add files until the user approves.
2. **Report short.** Return 3–5 lines: finding, evidence, proposed next step. No long reports.
3. **Wait for approval.** Implement only after the user confirms the report.
4. **No unauthorized additions.** Never add docs, skills, mockups, tests, files, or commits beyond the explicit request. Ask first.
5. **Use subagents.** For independent research or checks, fan out in parallel; use serial subagents when one result feeds the next. Do not do everything alone.
6. **Scope.** Windows work stays under `D:\Projects\AstroNexus`; use `D:\Projects\AstroNexus\.tmp` for scratch and clean it. WSL work stays in `/home/polaris/Projects/AstroNexus`.
7. **No large rewrites** (for example Flutter) until the user confirms scope and location.
8. If the user says “search first”, follow steps 1–3 exactly.
