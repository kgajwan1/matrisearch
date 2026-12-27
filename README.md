# Matrisearch

Matrisearch is a personal, local-first project for deciding which matrimonial profiles to review next. The goal is to compare profiles against my own criteria and understand why one ranks above another, not to predict mutual interest.

The desktop app in the [Rowboat Electron workspace](apps/x) saves profiles, displays evidence for review, and calculates compatibility rankings.

## How it works

1. **Set preferences.** Record your profile separately from your partner criteria. Preference changes require your approval.
2. **Add and review profiles.** Paste profile text, import supported links or screenshots, or opt in to browser auto-import. Profile text and screenshots are saved locally. Local Gemma via Ollama analyzes evidence, which you can inspect and correct. Screenshot text recognition uses macOS Apple Vision.
3. **Compare candidates.** Rankings use approved criteria and show evidence coverage. A confirmed deal-breaker takes precedence; missing information is not treated as a contradiction. Unknown weighted preferences count as unmet. Scores are provisional until every saved profile has been analyzed against the current weighted preferences.
4. **Rate photos separately.** In **Photo ratings**, score clear profile photos or added photos of adults from 1 to 10. After rating at least 30 photos of at least five people, **Train and score** fits a local model to your ratings. Photos and ratings stay on your computer; the CLIP model is downloaded on first use. Predicted photo scores do not affect compatibility rankings.

Add photos of the same person together so evaluation can hold them out as a group. Separately added photos or a duplicate saved profile may represent the same person without being grouped, making the reported error look better than it is.

Compatibility rankings are recalculated rather than saved as assessment history. Shortlist, Pass, and Revisit actions, ranking-impact previews, and the Strategist comparison workflow are not available in the workspace.

Sign in to Shaadi.com or Jeevansathi.com yourself in the embedded browser. Import and capture are opt-in; site terms may prohibit automated access and accounts may be suspended. A connection request is sent only after confirmation. See the [Matchmaker implementation plan](apps/x/docs/matchmaker-plan.md) for import behavior and limitations.

## Install and run the desktop app

### Prerequisites

- **Node.js 22 or later.**
- **pnpm 10**, the version CI uses: `npm install -g pnpm@10`.
- **[Ollama](https://ollama.com)** with a Gemma model, for analysis. For example: `ollama pull gemma4:12b` (about 8 GB).
- **macOS with the Xcode Command Line Tools** (`xcode-select --install`), for reading text from screenshots. Without them, screenshot import is disabled.

### Install

From a clone of this repository:

```sh
cd apps/harbor
pnpm install
pnpm -r build

cd ../x
pnpm install
```

Build Harbor first: the desktop workspace links to its packages.

### Run

With Ollama running, from `apps/x`:

```sh
npm run dev
```

This builds the libraries, starts the renderer on `localhost:5173`, and opens the desktop app. Stop it with `Ctrl+C`.

### Connect the model

1. Open **Preferences** or **Candidate review** and select **Configure Ollama Gemma**.
2. In the model settings, connect Ollama and choose your Gemma model as the **Assistant model**.
3. Select **Refresh model configuration**.

Ollama must run on this computer; Matchmaker does not send candidate data to a remote endpoint.

The app keeps its data in `~/.rowboat`. Set `ROWBOAT_WORKDIR` to use another folder.

See the [product constitution](CONSTITUTION.md) for the rules governing profile review and the [monorepo guide](AGENTS.md) for workspace conventions.
