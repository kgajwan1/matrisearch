# Cairn Matchmaker

Cairn is a local candidate-review prototype built in the [Rowboat Electron workspace](apps/x). The dashboard, feedback, preference preview, comparison, and intake screens use fictional profiles. Gemma inference, platform imports, scoring, and saving are simulated; there is no business database to configure.

## Run the desktop app

```sh
cd apps/harbor && pnpm install && pnpm -r build
cd ../x && pnpm install && npm run dev
```

Use **Demo screen** to explore the eleven scenarios. See the [Matchmaker implementation plan](apps/x/docs/matchmaker-plan.md) for the intended product and the [monorepo guide](AGENTS.md) for workspace conventions.
