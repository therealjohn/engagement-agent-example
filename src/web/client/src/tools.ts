// Display helpers for agent tool calls: readable titles and a one-line argument summary.

const TITLES: Record<string, string> = {
  get_review_worklist: 'Get review worklist',
  save_review_plan: 'Save review plan',
  recall: 'Recall memory',
  recall_memories: 'Recall memory',
  remember: 'Remember',
};

/** "list_follow_ups" -> "List follow-ups". */
export function toolTitle(name: string): string {
  const known = TITLES[name];
  if (known) return known;
  const words = name.replace(/[-.]+/g, '_').split('_').filter(Boolean).join(' ').toLowerCase()
    .replace(/\bfollow ups\b/g, 'follow-ups')
    .replace(/\bfollow up\b/g, 'follow-up');
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Tool call';
}

const PRIORITY = ['account_id', 'name', 'title', 'description', 'body', 'text', 'query', 'as_of', 'id'];
const SECONDARY = ['name', 'title', 'description', 'body', 'text', 'query'];

const clean = (value: unknown): string | undefined => {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 240) : undefined;
};

/** The most useful argument, e.g. "acct-contoso" or "acct-contoso · Had a call with...". */
export function toolSummary(args: string): string {
  if (!args.trim()) return '';
  let parsed: unknown;
  try {
    parsed = JSON.parse(args);
  } catch {
    return clean(args) ?? '';
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return clean(parsed) ?? '';
  const record = parsed as Record<string, unknown>;
  const key = PRIORITY.find((k) => clean(record[k]) !== undefined);
  if (!key) {
    for (const value of Object.values(record)) {
      const text = clean(typeof value === 'string' ? value : undefined);
      if (text) return text;
    }
    return '';
  }
  const primary = clean(record[key])!;
  if (key !== 'account_id') return primary;
  const second = SECONDARY.map((k) => clean(record[k])).find(Boolean);
  return second ? `${primary} · ${second}` : primary;
}

/** "A", "A and B", or "A and 3 other tool calls". */
export function groupTitle(names: string[]): string {
  const [first, second] = names.map(toolTitle);
  if (names.length <= 1) return first ?? 'Tool call';
  if (names.length === 2) return `${first} and ${second}`;
  return `${first} and ${names.length - 1} other tool calls`;
}

export function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
