# Matrisearch

Matrisearch is a personal, local-first project for deciding which matrimonial profiles to review next. The goal is to compare profiles against my own criteria and understand why one ranks above another, not to predict mutual interest.

**Available today:** Cairn, the desktop prototype in the [Rowboat Electron workspace](apps/x), has eleven clickable scenarios with fictional profiles. Live profile intake, local Gemma inference, photo ratings, ranking, and persistent storage are planned, not implemented.

## How I want to use it

1. **Select a profile.** In Cairn, choose **Open Shaadi.com** or **Open Jeevansathi.com** to open the live site in Rowboat's browser. Sign in directly on the site. Choose **Back to dashboard** in the Cairn header to return to the ranked dashboard, or **Close browser** to resume the previous demo screen. Signing in does not import anything. A future agent would import only what the platform permits; otherwise I would enter permitted details manually.
2. **Review the evidence.** A local agent would extract stated facts and link each one to its source excerpt so I can check or correct it. If a profile doesn't say whether someone wants to relocate, that criterion stays unanswered rather than counting as a conflict.
3. **Add my own attraction rating.** I could attach a photo I have permission to use and record my personal reaction. For example, I might rate a photo **4/5** and choose to give attraction **20%** of my ranking. Earlier ratings would help me use my scale consistently; the agent would not grade faces or guess a missing rating.
4. **Compare eligible profiles.** A confirmed deal-breaker would take precedence over weighted criteria. For the remaining profiles, the dashboard would show the overall fit, the contribution of my rating, and how many criteria are documented. An unrated photo would be marked unknown, not scored as zero. Feedback could prompt a proposed weight change, but only my approval would apply it.

## Run the desktop app

```sh
cd apps/harbor && pnpm install && pnpm -r build
cd ../x && pnpm install && npm run dev
```

Use **Demo screen** to explore the eleven scenarios. See the [product constitution](CONSTITUTION.md) for the rules governing profile review, the [Matchmaker implementation plan](apps/x/docs/matchmaker-plan.md) for build order, and the [monorepo guide](AGENTS.md) for workspace conventions.
