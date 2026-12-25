import { describe, expect, it } from 'vitest';
import { matchmakerCandidateNameFromText, matchmakerProfileTextFromOcr, type MatchmakerOcrLine } from './matchmaker-ocr.js';

// Real Apple Vision output for a full-page Shaadi.com capture (2026-12-24),
// including the sidebar of other people that OCR also reads.
const nikita: MatchmakerOcrLine[] = [
  { x: 4059, y: 112, text: "Help ~ fat" },
  { x: 3465, y: 134, text: "Upgrade Now" },
  { x: 647, y: 636, text: "& Plus" },
  { x: 2234, y: 781, text: "Preferred" },
  { x: 1820, y: 789, text: "Nikita R \u0110" },
  { x: 4020, y: 885, text: "Upgrade to" },
  { x: 2611, y: 920, text: "11 You & Her" },
  { x: 3343, y: 920, text: "\u2022 Astro" },
  { x: 1836, y: 927, text: "\u2022 Online 2d ago" },
  { x: 3942, y: 956, text: "Contact her directly" },
  { x: 4070, y: 1112, text: "& Call" },
  { x: 2746, y: 1151, text: "Never Married" },
  { x: 1814, y: 1155, text: "29 yrs, 5' 2\", Taurus" },
  { x: 1814, y: 1258, text: "Sindhi" },
  { x: 2746, y: 1260, text: "New Jersey" },
  { x: 725, y: 1283, text: "Visible to Premium Members" },
  { x: 3992, y: 1308, text: "\u2022 WhatsApp" },
  { x: 1814, y: 1371, text: "Hindu, Sindhi-Sakkhar" },
  { x: 2746, y: 1371, text: "Banking Professional" },
  { x: 996, y: 1375, text: "View Plans \u203a" },
  { x: 2746, y: 1475, text: "Grew up in USA" },
  { x: 1814, y: 1478, text: "Bachelors degree in Arts / Design" },
  { x: 3977, y: 1496, text: "\u2022 Shaadi Chat" },
  { x: 1814, y: 1575, text: "Invitation sent on 25 Nov 2026, was Viewed on 22 Dec 2026 and she chose" },
  { x: 1807, y: 1642, text: "to respond later." },
  { x: 1885, y: 1922, text: "Detailed Profile" },
  { x: 2455, y: 1926, text: "Partner Preferences" },
  { x: 2113, y: 2232, text: "About Nikita R" },
  { x: 696, y: 2351, text: "Verified profile" },
  { x: 2170, y: 2367, text: "ID: SH22464352" },
  { x: 2768, y: 2370, text: "Profile Managed by Parent" },
  { x: 2106, y: 2516, text: "I am looking for a suitable partner for my daughter." },
  { x: 526, y: 2520, text: "Selfie verified with Profile Photo" },
  { x: 2113, y: 2609, text: "She is currently living in Hudson County, USA. As parents, we have taught our daughter to" },
  { x: 526, y: 2644, text: "Mobile no. is verified" },
  { x: 2113, y: 2710, text: "respect others and live life with a positive & progressive outlook. We would prefer a qualified" },
  { x: 2120, y: 2800, text: "professional with a promising career." },
  { x: 533, y: 2875, text: "Similar Profiles" },
  { x: 533, y: 2882, text: "Similar Profiles" },
  { x: 824, y: 3033, text: "Akanksha K" },
  { x: 2113, y: 3088, text: "Contact Details" },
  { x: 825, y: 3120, text: "29, 5 4, Hindu, Sindhi-S..." },
  { x: 832, y: 3173, text: "Research Assistant" },
  { x: 832, y: 3244, text: "Boston, Massachusetts" },
  { x: 2262, y: 3340, text: "Contact Number" },
  { x: 832, y: 3408, text: "Roma P" },
  { x: 2270, y: 3418, text: "+1 7279X XXXXX" },
  { x: 811, y: 3496, text: "29, 5' 2\u1ed3i Hindu, Sindhi-S..." },
  { x: 3173, y: 3510, text: "Upgrade Now to view details" },
  { x: 831, y: 3556, text: "Sr. Manager / Manager" },
  { x: 2176, y: 3587, text: "\u2022 Email ID" },
  { x: 823, y: 3626, text: "Fairfax, Virginia" },
  { x: 2270, y: 3671, text: "XXXXXXXXXX@gmail.com" },
  { x: 825, y: 3788, text: "Kanika G" },
  { x: 825, y: 3873, text: "29, 54\u1eca\u1ecb Hindu, Sindhi-S..." },
  { x: 825, y: 3937, text: "Not specified" },
  { x: 832, y: 4001, text: "New York, New York" },
  { x: 2113, y: 4019, text: "Lifestyle" },
  { x: 533, y: 4264, text: "New Matches" },
  { x: 832, y: 4410, text: "Simren N" },
  { x: 818, y: 4499, text: "27, 5i 5\u1ed3i, Hindu, Brahmi..." },
  { x: 825, y: 4559, text: "Science Professional (O..." },
  { x: 2212, y: 4571, text: "Non-Vegetarian" },
  { x: 824, y: 4628, text: "Atlanta, Georgia" },
  { x: 825, y: 4790, text: "Vidhi T" },
  { x: 2112, y: 4858, text: "Background" },
  { x: 825, y: 4876, text: "29, 5' 7\", Hindu, Brahmi..." },
  { x: 832, y: 4936, text: "Finance Professional" },
  { x: 825, y: 5007, text: "Calgary, Canada" },
  { x: 2212, y: 5048, text: "Hindu, Sindhi" },
  { x: 2134, y: 5167, text: "\u2022 Sindhi-Sakkhar" },
  { x: 825, y: 5174, text: "Kiya M" },
  { x: 825, y: 5259, text: "28, 54\u1ecai Hindu, Rajput" },
  { x: 2170, y: 5296, text: "Lives in New Jersey, USA (Citizen)" },
  { x: 832, y: 5313, text: "Research Scholar" },
  { x: 825, y: 5384, text: "Miami, Florida" },
  { x: 2198, y: 5419, text: "Grew up in USA, India ethnic origin" },
  { x: 539, y: 5632, text: "Success Stories" },
  { x: 2113, y: 5739, text: "Horoscope Details" },
  { x: 2113, y: 5746, text: "Horoscope Details" },
  { x: 2220, y: 5927, text: "Born in Tampa on **/**/**** at approximately 7:30 pm." },
  { x: 2198, y: 6055, text: "Non-Manglik" },
  { x: 2113, y: 6368, text: "Education & Career" },
  { x: 2213, y: 6556, text: "B.A - Bachelor of Arts" },
  { x: 533, y: 6677, text: "Indhu & Anandhakumar" },
  { x: 2205, y: 6679, text: "Arts / Design" },
  { x: 540, y: 6769, text: "They say love happens when you least epect it, and" },
  { x: 2198, y: 6805, text: "Banking Professional" },
  { x: 533, y: 6834, text: "that's eactly how it felt with Anandha... Read full" },
  { x: 533, y: 6904, text: "story \u2022" },
  { x: 2206, y: 6933, text: "Doesn't wish to specify her income" },
  { x: 2113, y: 7246, text: "What She Is Looking For" },
  { x: 2803, y: 7630, text: "You match 6/8 of her Preferences" },
  { x: 2113, y: 7921, text: "Her Preferences" },
  { x: 4020, y: 7921, text: "You match" },
  { x: 2113, y: 8109, text: "Age" },
  { x: 2106, y: 8195, text: "28 to 32" },
  { x: 2106, y: 8337, text: "Height" },
  { x: 2106, y: 8429, text: "5 4(162cm) to 6 0i(182cm)" },
  { x: 2113, y: 8561, text: "Marital Status" },
  { x: 2113, y: 8657, text: "Never Married" },
  { x: 2113, y: 8663, text: "Never Married" },
  { x: 2099, y: 8806, text: "Religion / Community" },
  { x: 2099, y: 8902, text: "Hindu: Sindhi, Hindu: Sindhi-Amil, Hindu: Sindhi-Baibhand, H... more \u2022" },
  { x: 2097, y: 9037, text: "Mother Tongue" },
  { x: 2106, y: 9126, text: "Sindhi" },
  { x: 2112, y: 9270, text: "Country Living in" },
  { x: 2106, y: 9357, text: "USA" },
  { x: 2106, y: 9499, text: "Residency Status" },
  { x: 2106, y: 9592, text: "Citizen / Permanent Resident" },
  { x: 2113, y: 9738, text: "Country Grew up in" },
  { x: 2113, y: 9827, text: "USA" },
  { x: 4056, y: 10122, text: "Back to Top +" },
  { x: 3308, y: 10431, text: "Work with us" },
  { x: 2874, y: 10435, text: "Shaadi Live" },
  { x: 732, y: 10435, text: "VIP Shaadi" },
  { x: 1110, y: 10438, text: "Shaadi Blog" },
  { x: 397, y: 10438, text: "About us" },
  { x: 2482, y: 10438, text: "Contact Us" },
  { x: 2013, y: 10438, text: "Shaadi Centres" },
  { x: 1515, y: 10439, text: "Success Stories" },
  { x: 3892, y: 10442, text: "Download the App \uf8ff" },
  { x: 3714, y: 10595, text: "Passionately created by People Group" },
  { x: 348, y: 10616, text: "Be Safe Online" },
  { x: 1465, y: 10620, text: "Privacy Policy" },
  { x: 2348, y: 10620, text: "Offer Terms" },
  { x: 804, y: 10620, text: "Grievance Officer details" },
  { x: 1914, y: 10623, text: "Terms of Use" },
  { x: 3195, y: 10649, text: "\u00a9 1996-2026 Shaadi.com - The World's No.1 Matchmaking Service \u2122" }
];

describe('matchmakerProfileTextFromOcr', () => {
  const text = matchmakerProfileTextFromOcr(nikita);

  it('keeps the candidate\'s own details, joining header-card columns on one row', () => {
    expect(text).toContain("29 yrs, 5' 2\", Taurus | Never Married");
    expect(text).toContain('ID: SH22464352');
    expect(text).toContain('She is currently living in Hudson County, USA.');
  });

  it('drops the sidebar of other people, site header and footer', () => {
    for (const other of ['Akanksha K', 'Roma P', 'Kanika G', 'Simren N', 'Similar Profiles', 'New Matches', 'Privacy Policy', 'Upgrade Now']) {
      expect(text).not.toContain(other);
    }
  });

  it('drops button labels even when OCR prefixes the icon as a symbol', () => {
    for (const ui of ['WhatsApp', 'Shaadi Chat', 'Call']) expect(text).not.toMatch(new RegExp(`^[^A-Za-z0-9]*${ui}$`, 'm'));
  });

  it('keeps the verification badges from the photo column', () => {
    expect(text).toContain('Selfie verified with Profile Photo');
    expect(text).toContain('Mobile no. is verified');
  });

  it('survives a layout shifted left, where the sidebar sits at a different x', () => {
    const shifted = nikita.map((line) => ({ ...line, x: Math.max(0, line.x - 440) }));
    const shiftedText = matchmakerProfileTextFromOcr(shifted);
    expect(shiftedText).toContain('ID: SH22464352');
    expect(shiftedText).not.toContain('Akanksha K');
  });

  it('keeps everything but header and footer when the layout is not recognised', () => {
    const unknown = [
      { x: 10, y: 100, text: 'Help' },
      { x: 300, y: 600, text: 'Name: Priya' },
      { x: 300, y: 700, text: 'Age: 27' },
      { x: 300, y: 5000, text: 'Back to Top' },
      { x: 300, y: 5200, text: 'Privacy Policy' },
    ];
    expect(matchmakerProfileTextFromOcr(unknown)).toBe('Name: Priya\nAge: 27');
  });

  it('merges an identical line read in two overlapping tiles', () => {
    const twice = [
      { x: 2000, y: 1000, text: 'Detailed Profile' },
      { x: 500, y: 900, text: 'Similar Profiles' },
      { x: 2100, y: 1500, text: 'Brahmin - Gour', tile: 0 },
      { x: 2105, y: 1508, text: 'Brahmin - Gour', tile: 1 },
    ];
    expect(matchmakerProfileTextFromOcr(twice)).toBe('Detailed Profile\nBrahmin - Gour');
  });

  it('keeps both readings when overlapping tiles disagree', () => {
    const text = matchmakerProfileTextFromOcr([
      { x: 2000, y: 1000, text: 'Detailed Profile' },
      { x: 2100, y: 1500, text: 'Speaks Hindi', tile: 0 },
      { x: 2100, y: 1519, text: 'Speaks Sindhi', tile: 1 },
    ]);
    expect(text).toContain('Speaks Hindi');
    expect(text).toContain('Speaks Sindhi');
  });

  it('reads the name from the "About <Name>" heading of a real capture', () => {
    expect(matchmakerCandidateNameFromText(matchmakerProfileTextFromOcr(nikita))).toBe('Nikita R');
  });

  it('works on a viewport-only capture, where the page chrome is still in the text', () => {
    const text = ['Back to My Matches', 'My Premium Matches', 'Aayushi G Đ | Preferred', 'About Aayushi G', 'ID: SH21851909'].join('\n');
    expect(matchmakerCandidateNameFromText(text)).toBe('Aayushi G');
  });

  it('falls back to the header row above "Online" when there is no About heading', () => {
    expect(matchmakerCandidateNameFromText('Shubhangini S\n• Online 1h ago | You & Her')).toBe('Shubhangini S');
    expect(matchmakerCandidateNameFromText('Gunjan S B\n> Online now')).toBe('Gunjan S');
    expect(matchmakerCandidateNameFromText('Nikita R Đ | Preferred\n• Online 2d ago')).toBe('Nikita R');
  });

  it('reads the name from a Jeevansathi Matches card header', () => {
    expect(matchmakerCandidateNameFromText('Last seen at 7:44 PM.\nAastha Sharma, 27\nID - SZVW1335\nProfile managed by Self')).toBe('Aastha Sharma');
    expect(matchmakerCandidateNameFromText('Some text, 27\nnot an id row')).toBeNull();
  });

  it('falls back to the profile ID when the site hides the name', () => {
    expect(matchmakerCandidateNameFromText('SH76587985 | Online 10h ago\nAbout SH76587985')).toBe('SH76587985');
  });

  it('reads "Name:" lines from manual or older entries and ignores empty ones', () => {
    expect(matchmakerCandidateNameFromText('Name: Aditi Agrawal\nAge: 27')).toBe('Aditi Agrawal');
    expect(matchmakerCandidateNameFromText('Name: \nExperience:...')).toBeNull();
    expect(matchmakerCandidateNameFromText('{"name": "Srinija", "age": "24"}')).toBeNull();
    expect(matchmakerCandidateNameFromText('test')).toBeNull();
  });

  it('keeps different facts that sit close together', () => {
    const text = matchmakerProfileTextFromOcr([
      { x: 700, y: 300, text: 'Detailed Profile' },
      { x: 700, y: 400, text: '28 yrs, 5\' 4"' },
      { x: 700, y: 419, text: 'Marketing Professional' },
      { x: 700, y: 438, text: 'Lives in Alabama' },
    ]);
    expect(text).toContain('28 yrs');
    expect(text).toContain('Marketing Professional');
    expect(text).toContain('Lives in Alabama');
  });
});

describe('OCR line merging keeps facts', () => {
  it('keeps values that differ only by punctuation', () => {
    const text = matchmakerProfileTextFromOcr([
      { x: 700, y: 300, text: 'Detailed Profile' },
      { x: 700, y: 400, text: 'Income: 1–2 lakh', tile: 0 },
      { x: 700, y: 419, text: 'Income: 12 lakh', tile: 1 },
    ]);
    expect(text).toContain('Income: 1–2 lakh');
    expect(text).toContain('Income: 12 lakh');
  });

  it('keeps "Age: 29" next to "Preferred age: 29–35", even from different tiles', () => {
    for (const tiles of [[0, 0], [0, 1]]) {
      const text = matchmakerProfileTextFromOcr([
        { x: 700, y: 300, text: 'Detailed Profile' },
        { x: 700, y: 400, text: 'Age: 29', tile: tiles[0] },
        { x: 700, y: 419, text: 'Preferred age: 29–35', tile: tiles[1] },
      ]);
      expect(text).toContain('Age: 29');
      expect(text).toContain('Preferred age: 29–35');
    }
  });

  it('does not merge near-identical lines that carry no tile', () => {
    const text = matchmakerProfileTextFromOcr([
      { x: 700, y: 300, text: 'Detailed Profile' },
      { x: 700, y: 400, text: 'Lives in Alabama' },
      { x: 700, y: 410, text: 'Lives in Alabama' },
    ]);
    expect(text.match(/Lives in Alabama/g)).toHaveLength(2);
  });
});
