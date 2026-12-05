// lib/sessions/agent-label.ts
// Agents see the conversation history with each reply prefixed by its agent's
// label ("[Game Master] …"), and a model sometimes starts its own reply the same
// way. Labels must never reach the chat or the stored transcript, so a reply's
// opening label is removed as it streams: the first few characters are held
// back only until it's clear whether they are a label. The Game Master strips
// at the start of each model call (a reply can continue after a tool call),
// and the message route strips the start of every reply.
//
// Matched without case, bare or in bold ("**[Game Master]**", "__[Lore
// Keeper]__"), with any colon after it ("[Game Master]: The cave…").

const LABEL_FORMS = ['[game master]', '[rules arbiter]', '[lore keeper]'].flatMap((label) => [
  label,
  `**${label}**`,
  `__${label}__`,
  `*${label}*`,
]);

/** Whether the start of a reply could still turn into an agent label. */
function couldBeLabel(text: string): boolean {
  const start = text.trimStart().toLowerCase();
  return start === '' || LABEL_FORMS.some((form) => form.startsWith(start));
}

/** A leading agent label (with any whitespace before it) at the start of the text, or null. */
function leadingLabel(text: string): string | null {
  const start = text.trimStart();
  const lower = start.toLowerCase();
  // The longest form first, so "**[Game Master]**" isn't cut after "*".
  const form = [...LABEL_FORMS].sort((a, b) => b.length - a.length).find((f) => lower.startsWith(f));
  if (!form) return null;
  // A bold form needs its closing marks before it counts as complete.
  return text.slice(0, text.length - start.length + form.length);
}

export interface LabelStripper {
  /** Takes the next streamed piece; returns the text to show now (maybe empty). */
  push(text: string): string;
  /** At the end of the reply: whatever is still held back. */
  flush(): string;
}

/** Removes an agent label (and a colon after it) from the start of a streamed reply. */
export function createLabelStripper(): LabelStripper {
  let held = '';
  let decided = false;
  let trimNext = false;

  // After a label: drop the colon and spaces that follow it, wherever the stream splits them.
  const release = (text: string): string => {
    if (!trimNext) return text;
    const trimmed = text.replace(/^[\s:]+/, '');
    if (trimmed) trimNext = false;
    return trimmed;
  };

  return {
    push(text) {
      if (decided) return release(text);
      held += text;
      // A bare "[game master]" might still grow into its bold form: wait while it could.
      const label = leadingLabel(held);
      const longer = LABEL_FORMS.some((form) => {
        const start = held.trimStart().toLowerCase();
        return form.length > start.length && form.startsWith(start);
      });
      if (label && !longer) {
        decided = true;
        trimNext = true;
        const rest = held.slice(label.length);
        held = '';
        return release(rest);
      }
      if (couldBeLabel(held)) return '';
      if (label) {
        // It stopped short of a longer form: the shorter label it holds is the label.
        decided = true;
        trimNext = true;
        const rest = held.slice(label.length);
        held = '';
        return release(rest);
      }
      decided = true;
      const out = held;
      held = '';
      return out;
    },
    flush() {
      if (decided) return '';
      decided = true;
      const label = leadingLabel(held);
      const out = label ? held.slice(label.length).replace(/^[\s:]+/, '') : held;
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
