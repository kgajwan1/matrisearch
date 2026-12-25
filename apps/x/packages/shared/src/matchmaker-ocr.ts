// 2026-12-24: turns raw OCR lines from a full-page profile screenshot into the
// candidate's profile text. OCR reads everything on the page, including the
// sidebar of other people ("Similar Profiles", "New Matches", "Success
// Stories"), the site header and footer; none of that belongs to the candidate.
// The layout shifts between captures (the sidebar was at x=533 in one and x=99
// in another), so we anchor on landmarks rather than fixed pixel positions.

// `tile` is the OCR tile a line was read from; only the same printed line read in two overlapping tiles may be merged.
export interface MatchmakerOcrLine { x: number; y: number; text: string; tile?: number }

const SIDEBAR_HEADING = /^(similar profiles|new matches|recently viewed|success stories|more matches)$/i;
const PROFILE_TAB = /^detailed profile$/i;
const FOOTER_START = /^back to top\b/i;
// Site chrome that sits inside the profile area but says nothing about the person.
const SITE_UI = /^(upgrade( now( to view details)?| to connect| to)?|contact (her|him) directly|call|whatsapp|shaadi chat|like this profile\??|connect now|help\b.*|view plans\b.*|visible to premium members)$/i;
const KEEP_LEFT_COLUMN = /verified|verification/i;
const HEADER_HEIGHT = 250;
const ROW_TOLERANCE = 25;

// Two readings of the same printed line. Only an identical reading counts (exact text: punctuation and case can change a value, e.g. "1–2 lakh" vs "12 lakh"):
// "Speaks Hindi" and "Speaks Sindhi" are one letter apart but different facts, and
// when two readings disagree it is safer to keep both than to guess which is right.
function sameLineText(a: string, b: string): boolean {
  return a.trim() === b.trim();
}

function dedupe(lines: MatchmakerOcrLine[]): MatchmakerOcrLine[] {
  // A line inside two overlapping OCR tiles is read twice, so an identical
  // reading in the other tile is dropped. 2026-12-24 (review): being
  // close is not enough — age, job and city sit ~19 px apart and are different
  // facts, and "Age: 29" is a substring of "Preferred age: 29–35" — so a twin must
  // come from a different tile and read identically. Lines with no
  // tile are never merged: a duplicate line is harmless, a lost fact is not.
  const kept: MatchmakerOcrLine[] = [];
  for (const line of lines) {
    const twin = kept.findIndex((other) => Math.abs(other.y - line.y) <= 20 && Math.abs(other.x - line.x) <= 60 && other.tile !== undefined && line.tile !== undefined && other.tile !== line.tile && sameLineText(other.text, line.text));
    if (twin === -1) kept.push(line);
    else if (line.text.length > kept[twin].text.length) kept[twin] = line;
  }
  return kept;
}

export function matchmakerProfileTextFromOcr(rawLines: MatchmakerOcrLine[]): string {
  const lines = dedupe(rawLines
    .map((line) => ({ ...line, text: line.text.trim() }))
    .filter((line) => line.text.length > 0)
    .sort((a, b) => a.y - b.y || a.x - b.x));

  const footer = lines.find((line) => FOOTER_START.test(line.text));
  const body = lines.filter((line) => line.y >= HEADER_HEIGHT && (!footer || line.y < footer.y));

  const tab = body.find((line) => PROFILE_TAB.test(line.text));
  const sidebarHeadings = body.filter((line) => SIDEBAR_HEADING.test(line.text) && (!tab || line.x < tab.x - 150));
  // Without a recognisable layout (another site, or a redesign) do not guess:
  // keep everything except header and footer.
  if (!tab || sidebarHeadings.length === 0) return rows(body).join('\n');

  const sidebarTop = Math.min(...sidebarHeadings.map((line) => line.y));
  const mainLeft = tab.x - 150;
  // OCR reads button icons as leading symbols ("• WhatsApp", "& Call").
  const isSiteUi = (text: string) => SITE_UI.test(text.replace(/^[^A-Za-z0-9]+/, ''));
  const main = body.filter((line) => line.x >= mainLeft && !isSiteUi(line.text));
  // Left column above the sidebar is the photo card; only its verification
  // badges describe the person.
  const verification = body.filter((line) => line.x < mainLeft && line.y < sidebarTop && KEEP_LEFT_COLUMN.test(line.text));
  return [...rows(main), ...(verification.length ? ['', ...rows(verification)] : [])].join('\n').trim();
}

// Lines on the same visual row (the two-column header card) become one line
// "a | b", so facts stay attached to their neighbours.
function rows(lines: MatchmakerOcrLine[]): string[] {
  const out: string[] = [];
  let current: MatchmakerOcrLine[] = [];
  const flush = () => {
    if (current.length) out.push(current.sort((a, b) => a.x - b.x).map((line) => line.text).join(' | '));
    current = [];
  };
  for (const line of lines) {
    if (current.length && line.y - current[0].y > ROW_TOLERANCE) flush();
    current.push(line);
  }
  flush();
  return out;
}

// 2026-12-24: a short display name for a candidate card. Older candidates hold
// inconsistent text (JSON, "Name:" with nothing after it), so the name is
// derived on its own and stored separately; the original text is never edited.
// Shaadi titles the profile body "About <Name>" (first name + last initial, or
// the profile ID when the name is hidden), which OCR reads cleanly, unlike the
// name above the photo where the lock icon is read as a stray letter.
const NAME_SHAPE = /^[A-Za-z][A-Za-z.'-]*(?: [A-Za-z][A-Za-z.'-]*){0,3}$|^[A-Za-z0-9]{6,}$/;
const NOT_A_NAME = /^(profile|details?|candidate|experience|name|about|detailed profile|partner preferences)$/i;

function cleanName(raw: string): string | null {
  const name = raw.replace(/[\s|•·]+$/g, '').replace(/^[\s|•·]+/g, '').trim();
  if (name.length < 2 || name.length > 40 || !NAME_SHAPE.test(name) || NOT_A_NAME.test(name)) return null;
  return name;
}

export function matchmakerCandidateNameFromText(text: string): string | null {
  const about = /^About\s+(.+)$/m.exec(text);
  if (about) {
    const name = cleanName(about[1]);
    if (name) return name;
  }
  const labelled = /^Name:[ \t]*(.+)$/im.exec(text);
  if (labelled) {
    const name = cleanName(labelled[1]);
    if (name) return name;
  }
  // 2026-12-24: a Jeevansathi Matches card prints "Name, age" on the row right
  // above "ID - XXXX" (seen in a live capture: "Aastha Sharma, 27").
  const lines = text.split('\n');
  for (let i = 0; i < lines.length - 1; i++) {
    if (!/^ID\s*-\s*[A-Za-z0-9]+$/.test(lines[i + 1].trim())) continue;
    const match = /^([A-Za-z][A-Za-z.' -]*?),\s*\d{2}\b/.exec(lines[i].trim());
    const name = match ? cleanName(match[1]) : null;
    if (name) return name;
  }
  // Last resort: the header row that sits just above "Online …" (viewport-only
  // captures have no "About" heading). OCR reads the lock icon as stray letters
  // after the name ("Gunjan S B", "Nikita R Đ"), so keep real name tokens and,
  // when the second token is an initial, stop there.
  const rows = text.split('\n');
  for (let i = 0; i < rows.length - 1; i++) {
    if (!/^[•>\s]*online\b/i.test(rows[i + 1])) continue;
    const tokens = rows[i].split('|')[0].trim().split(/\s+/).filter((t) => /^[A-Za-z.'-]+$/.test(t));
    const name = cleanName((tokens[1]?.length === 1 ? tokens.slice(0, 2) : tokens.slice(0, 3)).join(' '));
    if (name) return name;
  }
  return null;
}
