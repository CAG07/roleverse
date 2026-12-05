// lib/sessions/agent-label.ts
// Agents see the conversation history with each reply prefixed by its agent's
// label ("[Game Master] …"), and a model sometimes starts its own reply the same
// way. Labels must never reach the chat or the stored transcript, so a reply's
// opening label is removed as it streams: the first few characters are held
// back only until it's clear whether they are a label.

const LABELS = ['[Game Master]', '[Rules Arbiter]', '[Lore Keeper]'];

/** Whether the start of a reply could still turn into an agent label. */
function couldBeLabel(text: string): boolean {
  const start = text.trimStart();
  return start === '' || LABELS.some((label) => label.startsWith(start) || start.startsWith(label));
}

/** A leading agent label (and the whitespace after it) at the start of the text, or null. */
function leadingLabel(text: string): string | null {
  const start = text.trimStart();
  const label = LABELS.find((l) => start.startsWith(l));
  return label ? text.slice(0, text.length - start.length + label.length) : null;
}

export interface LabelStripper {
  /** Takes the next streamed piece; returns the text to show now (maybe empty). */
  push(text: string): string;
  /** At the end of the reply: whatever is still held back. */
  flush(): string;
}

/** Removes an agent label from the start of a streamed reply. */
export function createLabelStripper(): LabelStripper {
  let held = '';
  let decided = false;
  let trimNext = false;

  const release = (text: string): string => {
    if (!trimNext) return text;
    const trimmed = text.trimStart();
    if (trimmed) trimNext = false;
    return trimmed;
  };

  return {
    push(text) {
      if (decided) return release(text);
      held += text;
      const label = leadingLabel(held);
      if (label) {
        decided = true;
        trimNext = true;
        const rest = held.slice(label.length);
        held = '';
        return release(rest);
      }
      if (couldBeLabel(held)) return '';
      decided = true;
      const out = held;
      held = '';
      return out;
    },
    flush() {
      if (decided) return '';
      decided = true;
      const out = held;
      held = '';
      return out;
    },
  };
}

/** A whole reply without a leading agent label. */
export function stripAgentLabel(text: string): string {
  const stripper = createLabelStripper();
  return stripper.push(text) + stripper.flush();
}
