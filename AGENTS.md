# AstroNexus workspace rules

- **Windows work area**: all AstroNexus work on Windows must stay inside `D:\Projects\AstroNexus`. Do not create files, temp directories, logs, caches, AVDs, or build output under `C:\temp`, `C:\Users\...`, or any other Windows path.
- Use `D:\Projects\AstroNexus\.tmp\` for Windows scratch files and clean it up when done; never commit it.
- **WSL work area**: `/home/polaris/Projects/AstroNexus`.
- **UI references**: Gemini/ChatGPT screenshots live in `D:\Projects\AstroNexus`; observations are recorded in [docs/61 · UI 风格参考](docs/61-ui-style-reference.md). Use them as style references, not as brand assets to copy.
- **Standing workflow**: at the start of every turn, load the `astronexus-workflow` skill from `.dsh/skills/astronexus-workflow/SKILL.md` before any tool call. It requires read-only search first, a short report, then waiting for approval before edits.
