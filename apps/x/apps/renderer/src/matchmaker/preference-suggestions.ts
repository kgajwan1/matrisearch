export const PREFERENCE_IMPORTANCE = [
  { value: 1, label: 'Low importance' },
  { value: 2, label: 'Somewhat important' },
  { value: 3, label: 'Moderately important' },
  { value: 4, label: 'Very important' },
  { value: 5, label: 'Highest importance' },
] as const;

export function preferenceImportanceLabel(weight: number): string {
  return PREFERENCE_IMPORTANCE.find((item) => item.value === weight)?.label ?? `Invalid importance (${weight})`;
}

export const PREFERENCE_SUGGESTIONS = [
  {
    group: 'Relationship and family',
    examples: [
      'Seeks a long-term relationship',
      'Wants to get married',
      'Wants to have children',
      'Does not want to have children',
      'Is open to a partner who already has children',
      'Values time with family',
      'Is open to supporting aging parents',
      'Wants to share parenting responsibilities',
    ],
  },
  {
    group: 'Lifestyle and interests',
    examples: [
      'Does not smoke',
      'Does not drink alcohol',
      'Follows a vegetarian diet',
      'Enjoys cooking',
      'Exercises regularly',
      'Enjoys outdoor activities',
      'Enjoys traveling',
      'Enjoys quiet evenings at home',
      'Enjoys social gatherings',
      'Likes pets',
    ],
  },
  {
    group: 'Values and communication',
    examples: [
      'Values kindness',
      'Values honesty',
      'Values open communication',
      'Respects personal boundaries',
      'Values resolving disagreements constructively',
      'Values emotional support',
      'Values personal independence',
      'Values shared decision-making',
      'Is willing to share household responsibilities',
      'Values a sense of humor',
      'Enjoys learning new things',
      'Values cultural traditions',
    ],
  },
  {
    group: 'Location, work and finances',
    examples: [
      'Is willing to relocate',
      'Is open to living abroad',
      'Values financial planning',
      'Values career growth',
      'Supports a partner’s career',
      'Values work-life balance',
    ],
  },
] as const;
