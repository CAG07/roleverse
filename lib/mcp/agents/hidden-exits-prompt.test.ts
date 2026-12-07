// lib/mcp/agents/hidden-exits-prompt.test.ts
// The Game Master keeps secret doors hidden until found: the rules and the
// recording tool must stay in its prompt and tool list. Reads the source, like
// prompt-injection-framing.test.ts (the module needs live model env vars).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const source = readFileSync(path.resolve(import.meta.dirname, 'game-master.ts'), 'utf-8');

describe('hidden exits rules', () => {
  it('tells the Game Master to describe hidden exits as what hides them until found', () => {
    expect(source).toContain('Hidden exits rules.');
    expect(source).toContain('never name, hint at, count or list the hidden');
    expect(source).toMatch(/passive chance/);
  });

  it('gives the Game Master the tool to record a find', () => {
    expect(source).toContain("name: 'recordHiddenExitFound'");
    expect(source).toMatch(/RECORD_HIDDEN_EXIT_TOOL,\s*\n\s*FLAG_HP_CHANGE_TOOL/);
    expect(source).toContain("block.name === 'recordHiddenExitFound'");
  });
});
