import { SOURCE_ORDER } from './types.js';
import type { RawEvent, TimelineEvent } from './types.js';

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();
const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Merge, sort, dedupe and number the events. Authors become participant-N (in order of first
 * appearance on the sorted timeline), and their `@mentions` and exact logins inside text are
 * replaced too, so the draft stays blameless and logins never reach the model.
 */
export function buildTimeline(events: RawEvent[]): TimelineEvent[] {
  const sorted = [...events]
    .map((e) => ({ ...e, text: collapse(e.text) }))
    .sort(
      (a, b) =>
        Date.parse(a.at) - Date.parse(b.at) ||
        SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source) ||
        a.text.localeCompare(b.text) ||
        (a.actor ?? '').localeCompare(b.actor ?? ''),
    );

  const seen = new Set<string>();
  const unique = sorted.filter((e) => {
    const key = [e.at, e.source, e.actor ?? '', e.text].join('\u0000');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // Logins are case-insensitive, so one author is one participant whatever the case. In text,
  // `@login` matches in any case, but a bare login only in a spelling seen as an author: a login
  // `claude` must not turn "Claude API" into "participant-N API".
  const pseudonyms = new Map<string, string>();
  const spellings = new Set<string>();
  for (const e of unique) {
    const name = e.actor?.trim();
    if (!name) continue;
    spellings.add(name);
    const key = name.toLowerCase();
    if (!pseudonyms.has(key)) pseudonyms.set(key, `participant-${pseudonyms.size + 1}`);
  }
  const alternation = (names: Iterable<string>): string =>
    [...names]
      .sort((a, b) => b.length - a.length)
      .map(escapeRegex)
      .join('|');
  const bare = [...spellings].filter((n) => n.length >= 3);
  const mention = pseudonyms.size
    ? new RegExp(`(?<![\\w-])@(${alternation(pseudonyms.keys())})(?![\\w-])`, 'gi')
    : null;
  const word = bare.length
    ? new RegExp(`(?<![\\w@-])(${alternation(bare)})(?![\\w@-])`, 'g')
    : null;
  const pseudonym = (name: string): string => pseudonyms.get(name.toLowerCase()) as string;
  const replaceNames = (text: string): string => {
    const mentioned = mention ? text.replace(mention, (_, n: string) => `@${pseudonym(n)}`) : text;
    return word ? mentioned.replace(word, pseudonym) : mentioned;
  };

  const width = Math.max(2, String(unique.length).length);
  return unique.map((e, i) => {
    const { actor, ...rest } = e;
    return {
      ...rest,
      ...(actor ? { actor: pseudonym(actor.trim()) } : {}),
      text: replaceNames(e.text),
      id: `E${String(i + 1).padStart(width, '0')}`,
    };
  });
}
