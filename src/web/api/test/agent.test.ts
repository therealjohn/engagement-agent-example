import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { displayCard, itemsToMessages, mapStream, splitToolOutput, type AgentEvent } from '../src/agent.js';

async function collect(events: Record<string, unknown>[]): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  async function* source() {
    yield* events;
  }
  for await (const event of mapStream(source())) out.push(event);
  return out;
}

describe('mapStream', () => {
  it('maps text deltas, tool calls with their outputs, and completion', async () => {
    const events = await collect([
      { type: 'response.created' },
      { type: 'response.output_item.added', item: { type: 'function_call', call_id: 'c1', name: 'get_review_worklist', arguments: '' } },
      { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c1', name: 'get_review_worklist', arguments: '{"date":"2025-06-15"}' } },
      { type: 'response.output_item.done', item: { type: 'function_call_output', call_id: 'c1', output: '{"items":[]}' } },
      { type: 'response.output_item.added', item: { type: 'message' } },
      { type: 'response.output_text.delta', delta: 'All ' },
      { type: 'response.output_text.delta', delta: 'clear.' },
      { type: 'response.completed', response: { id: 'resp_1' } },
    ]);
    expect(events).toEqual([
      { type: 'tool', id: 'c1', name: 'get_review_worklist', arguments: '', status: 'running' },
      { type: 'tool', id: 'c1', name: 'get_review_worklist', arguments: '{"date":"2025-06-15"}', status: 'running' },
      { type: 'tool', id: 'c1', name: 'get_review_worklist', arguments: '', status: 'completed', output: '{"items":[]}' },
      { type: 'delta', text: 'All ' },
      { type: 'delta', text: 'clear.' },
      { type: 'done', responseId: 'resp_1' },
    ]);
  });

  it('separates consecutive assistant messages and reports failures', async () => {
    const events = await collect([
      { type: 'response.output_item.added', item: { type: 'message' } },
      { type: 'response.output_text.delta', delta: 'One' },
      { type: 'response.output_item.added', item: { type: 'message' } },
      { type: 'response.output_text.delta', delta: 'Two' },
      { type: 'response.failed', response: { error: { message: 'Rate limited' } } },
    ]);
    expect(events).toEqual([
      { type: 'delta', text: 'One' },
      { type: 'delta', text: '\n\n' },
      { type: 'delta', text: 'Two' },
      { type: 'error', message: 'Rate limited' },
    ]);
  });
});

describe('itemsToMessages', () => {
  it('attaches tool calls to the assistant reply that follows them', () => {
    const messages = itemsToMessages([
      { id: 'm1', type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Run the review' }] },
      { id: 'r1', type: 'reasoning' },
      { id: 'f1', type: 'function_call', call_id: 'c1', name: 'get_review_worklist', arguments: '{}' },
      { id: 'o1', type: 'function_call_output', call_id: 'c1', output: '[]' },
      { id: 'm2', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Nothing due.' }] },
    ]);
    expect(messages).toEqual([
      { id: 'm1', role: 'user', text: 'Run the review' },
      {
        id: 'm2', role: 'assistant', text: 'Nothing due.',
        toolCalls: [{ id: 'c1', name: 'get_review_worklist', arguments: '{}', status: 'completed', output: '[]' }],
      },
    ]);
  });
});

describe('delete approval cards', () => {
  it('accepts the agent card in a stream and rejects different decision IDs', async () => {
    const card = JSON.parse(readFileSync(new URL('../../../engagement-agent/cards/approval.json', import.meta.url), 'utf8'));
    for (const action of card.actions) action.data.actionId = 'act-0123456789abcdef01234567';
    const output = JSON.stringify({ message: 'Waiting for your approval.', adaptive_card: card });
    expect(await collect([
      { type: 'response.output_item.done', item: { type: 'function_call_output', call_id: 'c1', output } },
    ])).toContainEqual(expect.objectContaining({ card, output: 'Waiting for your approval.' }));

    const mismatched = structuredClone(card);
    mismatched.actions[1].data.actionId = 'act-000000000000000000000000';
    expect(displayCard(mismatched)).toBeUndefined();
  });
});

describe('meeting proposal cards', () => {
  const requestId = 'meeting-0123456789abcdef01234567';
  const card = {
    type: 'AdaptiveCard', version: '1.4',
    body: [{ type: 'FactSet', facts: [{ title: 'Customer', value: 'Contoso' }] }],
    actions: [
      { type: 'Action.OpenUrl', title: 'Schedule in Teams', url: 'https://teams.microsoft.com/l/meeting/new?subject=Sync' },
      {
        type: 'Action.Execute', title: 'Dismiss', verb: 'dismissMeetingRequest', data: { requestId },
        fallback: { type: 'Action.Submit', title: 'Dismiss', data: { action: 'dismissMeetingRequest', requestId } },
      },
    ],
  };
  const envelope = (adaptive_card: unknown) => JSON.stringify({ message: 'Sent a proposal card.', adaptive_card });
  const history = (output: string) => itemsToMessages([
    { id: 'f1', type: 'function_call', call_id: 'c1', name: 'propose_meeting', arguments: '{}' },
    { id: 'o1', type: 'function_call_output', call_id: 'c1', output },
    { id: 'm1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Sent.' }] },
  ])[0]!.toolCalls![0]!;

  it('moves a valid card out of the visible tool output', async () => {
    const call = history(envelope(card));
    expect(call.output).toBe('Sent a proposal card.');
    expect(call.card).toEqual(card);
    const [event] = await collect([{ type: 'response.output_item.done', item: { type: 'function_call_output', call_id: 'c1', output: envelope(card) } }]);
    expect(event).toMatchObject({ output: 'Sent a proposal card.', card });
  });

  describe('email and status cards', () => {
    const template = (name: string) => JSON.parse(readFileSync(
      new URL(`../../../engagement-agent/cards/${name}.json`, import.meta.url), 'utf8',
    ).replaceAll('{{draft_id}}', 'draft-0123456789ab'));

    it.each(['email-draft', 'status-update'])('accepts the real %s template in history and streaming', async name => {
      const card = template(name);
      const output = JSON.stringify({ message: 'Ready.', adaptive_card: card });
      expect(splitToolOutput(output)).toEqual({ output: 'Ready.', card });
      const calls = itemsToMessages([
        { type: 'function_call', call_id: 'c1', name: 'show_status_update', arguments: '{}' },
        { type: 'function_call_output', call_id: 'c1', output },
      ])[0]!.toolCalls!;
      expect(calls[0]!.card).toEqual(card);
      expect(await collect([
        { type: 'response.output_item.done', item: { type: 'function_call_output', call_id: 'c1', output } },
      ])).toContainEqual(expect.objectContaining({ type: 'tool', card, output: 'Ready.' }));
    });

    it('rejects invalid draft ids, malformed status columns, and unknown cards', () => {
      const email = template('email-draft');
      email.actions[0].data.draftId = 'email-drafts';
      const status = template('status-update');
      status.body[2].items[0].columns = [];
      const wrongSummary = template('status-update');
      wrongSummary.body[2].items[0].columns[1].items[1] = { type: 'TextBlock', text: 'Not a rich text block' };
      for (const bad of [email, status, wrongSummary, { type: 'AdaptiveCard', id: 'unknown', body: [] }]) {
        expect(displayCard(bad)).toBeUndefined();
      }
    });
  });

  it('drops malformed or unsafe cards and leaves other outputs alone', () => {
    const offsite = { ...card, actions: [{ ...card.actions[0], url: 'https://example.com/' }, card.actions[1]] };
    for (const bad of [null, 'card', { type: 'AdaptiveCard' }, offsite]) {
      const call = history(envelope(bad));
      expect(call.output).toBe('Sent a proposal card.');
      expect(call.card).toBeUndefined();
    }
    for (const plain of ['Nothing was scheduled.', '{"adaptive_card":', '{"items":[]}']) {
      expect(history(plain)).toMatchObject({ output: plain });
      expect(history(plain).card).toBeUndefined();
    }
  });
});
