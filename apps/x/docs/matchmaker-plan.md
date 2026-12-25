# Matchmaker implementation plan

Build a local-first work surface in Rowboat's Electron app that helps one person decide which candidate profiles to review next. A compatibility score measures fit against that person's stated criteria, not mutual interest or predicted chemistry. Reviewing a candidate and changing the criteria are separate decisions.

Create a file called progress report tracker (and if it exists update it) which tracks the updates and progress made on matchmaker, DON'T PUSH WITHOUT PERMISSION. The file should be a part of the repo

## Implementation order

The Electron main window opens directly to the local Matchmaker workspace, with no FinGage navigation, business screens, or fictional candidate dashboard. Candidate profiles, source screenshots, and extracted facts come from the local candidate store. Ranking and compatibility scores are not connected yet; the steps below describe the remaining product work.

1. **Build the Preference Engine.** Keep **Your Profile** (facts about you) separate from **Preferences** (what you seek). Record deal-breakers, weighted preferences, and areas of flexibility explicitly. Weighted criteria use a 1–5 weight; flexible criteria state the flexibility. A profile fact does not become a partner requirement by default. Save proposals against the approved version they started from; approval appends a new immutable version, and only the latest approved version is active for all three agents. Stale proposals cannot replace newer approved criteria.
2. **Define the shared candidate store.** Keep the original profile and its source, extracted facts with supporting excerpts, corrections, and unanswered questions. Save each scored assessment with its candidate evidence revision and approved preference version. Store review decisions and optional feedback separately so rescoring cannot undo a pass.
3. **Build three agents on the Rowboat runtime.** Use local Gemma through Ollama for interpretation, not score generation. Give each agent a distinct responsibility:
   - **Preference Analyst:** clarify your ideal partner model and propose specific criteria changes for approval.
   - **Candidate Analyst:** turn candidate material into a structured assessment of alignment, possible friction, and missing information. Cite evidence; do not infer an answer from silence.
   - **Matchmaking Strategist:** use Compatibility Engine results to compare candidates, explain who merits attention next, and revisit assessments when evidence or approved criteria change.
   - **Status: Complete.** The agent services, live UI, and local Gemma validation are in place. Connecting the Strategist to Compatibility Engine results is part of step 6.
4. **Create the Matchmaker work surface.** Start in the desktop app with profile and preference editors, manual candidate entry, and a candidate detail view where you can inspect and correct evidence. If Ollama is unavailable, preserve the input locally and offer a retry rather than presenting an empty assessment as complete. **Status: Complete.** The live workspace saves profile facts separately, creates approval-gated criteria proposals, supports manual candidate entry and evidence corrections, and retains saved input for retry after analysis failures.
5. **Integrate intake from Jeevansathi and Shaadi.com.** Map supported imports into the shared candidate schema and retain their source. Automated outreach is out of scope. **Status: Opt-in browser screenshot intake.** After enabling **Auto-import profiles** in the embedded browser, supported profile pages visited there are captured and read with on-device OCR; the extracted profile text, source URL, and original PNG are saved locally with the candidate. Text is read with on-device OCR (Apple Vision), not Gemma, which invented a different person's profile from a tall full-page capture; the profile's gallery photos are saved with it too. This uses rendered browser screenshots rather than platform APIs or hidden-DOM extraction, and does not automate login, search, or outreach. The user authorized screenshot automation; no per-page permission prompt is required. Manual paste remains available if a page is unsupported or parsing fails. **Capture results** (2026-12-24) goes further: from a results page you opened and logged into yourself, it visits each listed profile, waits 4–9 seconds between pages, and saves one whole-page PNG per profile (scrolled to load lazy sections, popups hidden) to `~/Downloads/Matchmaker` (skipping profiles already saved, at most 25 per run); each captured profile is also read with OCR and saved as a candidate during the run. The local workspace can also import selected PNGs from that folder, read them locally, and retain each original screenshot for reviewing profile photos. Capture stops at a captcha, login or rate-limit page and never sends interests, messages or shortlist actions. Both sites' terms likely prohibit automated access and Jeevansathi's robots.txt disallows some profile and search paths; the risk is account suspension, and that is accepted for personal use.
6. **Connect ranking, comparison, and feedback.** The Compatibility Engine checks deal-breakers first: a contradiction is a mismatch; missing evidence needs clarification. Rank eligible candidates against weighted preferences and display evidence coverage alongside the score. The dashboard should show why one candidate ranks above another and support Shortlist, Pass, and Revisit. Reuse stored facts when only preferences change.

The Preference Engine persists profile facts, proposals, and approved versions in the local Rowboat work directory. Callers capture the active version ID when starting a proposal and pass that same ID when saving it, even if another proposal was approved in the meantime. The dashboard examples are not connected to this store; editors are part of step 4.

## Feedback loop: passing on a 92/100 match

Save the pass immediately. Offer an optional prompt: **“This profile ranked highly on your current criteria. What did the assessment miss?”** The answer determines what happens next:

| Feedback | Action | Effect on rankings |
| --- | --- | --- |
| “I just wasn't interested.” | Keep a private note on this review. | No change to anyone's score. |
| “It misread their location.” | Show the source excerpt and let the user correct the candidate fact. | Reassess that candidate only. |
| “Living nearby matters more than I thought.” | Preview the proposed weight change and which candidates would move. The user can edit, approve, or dismiss it. | Only approval creates a new preference version and updates saved rankings. |

Keep the original assessment available to explain why the candidate scored 92 at the time. Neither a new score nor repeated passes should silently change criteria or reopen a review decision.

## First end-to-end acceptance test

Use one profile, one deal-breaker, two weighted preferences, and three manually entered candidates. One candidate satisfies the deal-breaker, one contradicts it, and one provides no evidence either way. Verify they appear as eligible, mismatch, and needs clarification, respectively. Trace the eligible candidate's assessment to its source excerpt.

Pass on the eligible candidate and verify the scores and approved criteria do not change. Preview and dismiss a proposed weight change; verify nothing changes. Then approve a weight change and verify the new assessment explains the score difference without rerunning extraction. Restart the app and confirm the pass, the original assessment, and the new preference version are still available.
