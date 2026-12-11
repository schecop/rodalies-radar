import { describe, expect, it } from 'vitest';
import { ES_TEXTS, MCP_TOOLS, MCP_TOOLS_ES } from '../src/index.ts';

describe('MCP tools in Spanish', () => {
  it('every tool and parameter has a Spanish text, and nothing else changes', () => {
    expect(MCP_TOOLS_ES.map((t) => t.name)).toEqual(MCP_TOOLS.map((t) => t.name));
    MCP_TOOLS_ES.forEach((es, i) => {
      const en = MCP_TOOLS[i]!;
      expect(es.description).toBe(ES_TEXTS[en.name]!.description);
      expect(es.run).toBe(en.run);
      const strip = (schema: Record<string, unknown>) =>
        JSON.parse(JSON.stringify(schema, (k, v) => (k === 'description' ? undefined : v)));
      expect(strip(es.inputSchema)).toEqual(strip(en.inputSchema));
      const props = (en.inputSchema as { properties: Record<string, unknown> }).properties;
      expect(Object.keys(ES_TEXTS[en.name]!.params).sort()).toEqual(Object.keys(props).sort());
    });
  });

  it('leaves the English tools untouched for the bot', () => {
    expect(MCP_TOOLS[0]!.description).toMatch(/^Find Rodalies stations/);
  });
});
