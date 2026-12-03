// lib/sessions/chronicle.test.ts
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import { formatChronicle } from './chronicle';
import { SUMMARY_PLACEHOLDER } from './summary-placeholder';

const sessions = [
  { started_at: '2026-10-01T20:00:00Z', summary: 'The party met in Hommlet.' },
  { started_at: '2026-10-08T20:00:00Z', summary: SUMMARY_PLACEHOLDER },
  { started_at: '2026-10-15T20:00:00Z', summary: null },
  { started_at: '2026-10-22T20:00:00Z', summary: 'They cleared the moathouse.' },
];

describe('formatChronicle', () => {
  it('lists real summaries oldest first with dates', () => {
    expect(formatChronicle(sessions)).toBe(
      '### Session of Oct 1, 2026\nThe party met in Hommlet.\n\n### Session of Oct 22, 2026\nThey cleared the moathouse.'
    );
  });

  it('leaves out summaries the caller already shows', () => {
    expect(formatChronicle(sessions, (s) => s.includes('moathouse'))).toBe(
      '### Session of Oct 1, 2026\nThe party met in Hommlet.'
    );
  });

  it('keeps the newest summaries when over budget', () => {
    const out = formatChronicle(sessions, undefined, 60);
    expect(out).toContain('moathouse');
    expect(out).not.toContain('Hommlet');
  });

  it('returns an empty string when there is nothing to show', () => {
    expect(formatChronicle([])).toBe('');
  });
});
