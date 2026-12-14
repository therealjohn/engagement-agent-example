// Everything that talks to the Foundry hosted agent lives here.
//
// Hosted agents only accept calls on their own endpoint:
//   {project}/agents/{agentName}/endpoint/protocols/openai
// AIProjectClient.getOpenAIClient({ azureConfig: { agentName, allowPreview: true } }) returns an
// OpenAI client with that base URL and an Entra token for https://ai.azure.com/.default.
// Conversations are created and read through the same client.

import { AIProjectClient } from '@azure/ai-projects';
import type { TokenCredential } from '@azure/identity';
import type OpenAI from 'openai';
import { z } from 'zod';

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
  status: 'running' | 'completed' | 'failed';
  output?: string;
  /** A recognized, validated Adaptive Card from the tool output. */
  card?: AdaptiveCardPayload;
}

export type AdaptiveCardPayload = Record<string, unknown> & { type: 'AdaptiveCard' };

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  toolCalls?: ToolCall[];
}

export type AgentEvent =
  | { type: 'delta'; text: string }
  | ({ type: 'tool' } & ToolCall)
  | { type: 'done'; responseId?: string }
  | { type: 'error'; message: string };

export interface AgentClient {
  createConversation(): Promise<string>;
  deleteConversation(id: string): Promise<void>;
  listMessages(id: string): Promise<ChatMessage[]>;
  send(conversationId: string, text: string, signal?: AbortSignal): AsyncIterable<AgentEvent>;
}

type Item = Record<string, any>;

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part: Item) => (typeof part?.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n\n');
}

function stringify(value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

// Matches meeting_card.SCHEDULE_URL, DISMISS_VERB and the request IDs in the Python agent.
const SCHEDULE_URL = 'https://teams.microsoft.com/l/meeting/new?';
const DISMISS_VERB = 'dismissMeetingRequest';
export const MEETING_REQUEST_ID = /^meeting-[0-9a-f]{24}$/;
export const EMAIL_DRAFT_ID = /^draft-[0-9a-f]{12}$/;
export const ACTION_ID = /^act-[0-9a-f]{24}$/;

const textRun = z.object({ type: z.literal('TextRun'), text: z.string() });
const richText = z.object({ type: z.literal('RichTextBlock'), inlines: z.array(textRun).min(1) });
const textBlock = z.object({ type: z.literal('TextBlock'), text: z.string() });
const customerColumn = z.object({ type: z.literal('Column'), items: z.tuple([richText, textBlock]) });
const summaryColumn = z.object({ type: z.literal('Column'), items: z.tuple([richText, richText]) });
const statusSchema = z.object({
  type: z.literal('AdaptiveCard'), id: z.literal('status-update'),
  body: z.tuple([textBlock, textBlock]).rest(z.object({
    type: z.literal('Container'), style: z.enum(['emphasis', 'attention', 'good']),
    items: z.tuple([z.object({ type: z.literal('ColumnSet'), columns: z.tuple([customerColumn, summaryColumn]) })]),
  })),
});
const emailSchema = z.object({
  type: z.literal('AdaptiveCard'), id: z.literal('email-draft'),
  body: z.tuple([
    textBlock,
    z.object({ type: z.literal('FactSet'), facts: z.tuple([
      z.object({ title: z.literal('To'), value: z.string() }),
      z.object({ title: z.literal('Subject'), value: z.string() }),
    ]) }),
    richText,
    textBlock,
  ]),
  actions: z.tuple([z.object({
    type: z.literal('Action.Execute'), verb: z.literal('editEmailDraft'),
    data: z.object({ draftId: z.string().regex(EMAIL_DRAFT_ID) }),
  })]),
});
const approvalButton = (verb: 'approveAction' | 'rejectAction') => z.object({
  type: z.literal('Action.Execute'), verb: z.literal(verb),
  data: z.object({ actionId: z.string().regex(ACTION_ID) }),
});
const approvalSchema = z.object({
  type: z.literal('AdaptiveCard'), id: z.literal('delete-approval'),
  body: z.tuple([textBlock, richText, textBlock]),
  actions: z.tuple([approvalButton('approveAction'), approvalButton('rejectAction')]),
}).refine(({ actions: [approve, reject] }) => approve.data.actionId === reject.data.actionId);

export function displayCard(value: unknown): AdaptiveCardPayload | undefined {
  if (!isObject(value)) return undefined;
  // These cards are rendered as plain text in React, not interpreted as arbitrary card actions.
  if (value.id === 'email-draft') return emailSchema.safeParse(value).success ? value as AdaptiveCardPayload : undefined;
  if (value.id === 'status-update') return statusSchema.safeParse(value).success ? value as AdaptiveCardPayload : undefined;
  if (value.id === 'delete-approval') return approvalSchema.safeParse(value).success ? value as AdaptiveCardPayload : undefined;
  return proposalCard(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The proposal card if it has exactly the shape the agent renders: a Teams link and a dismiss action. */
export function proposalCard(value: unknown): AdaptiveCardPayload | undefined {
  if (!isObject(value) || value.type !== 'AdaptiveCard' || !Array.isArray(value.body) || !Array.isArray(value.actions)) return undefined;
  const [open, dismiss, ...rest] = value.actions as unknown[];
  if (rest.length || !isObject(open) || !isObject(dismiss)) return undefined;
  if (open.type !== 'Action.OpenUrl' || typeof open.url !== 'string' || !open.url.startsWith(SCHEDULE_URL)) return undefined;
  if (dismiss.type !== 'Action.Execute' || dismiss.verb !== DISMISS_VERB || !isObject(dismiss.data)) return undefined;
  if (typeof dismiss.data.requestId !== 'string' || !MEETING_REQUEST_ID.test(dismiss.data.requestId)) return undefined;
  return value as AdaptiveCardPayload;
}

/**
 * Split a tool output into the text to show and a recognized card. A card arrives as
 * {"message": ..., "adaptive_card": {...}}; the card JSON is never shown as text. Anything else
 * is returned unchanged.
 */
export function splitToolOutput(raw: unknown): { output: string; card?: AdaptiveCardPayload } {
  const output = stringify(raw);
  if (!output.startsWith('{') || !output.includes('"adaptive_card"')) return { output };
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return { output };
  }
  if (!isObject(parsed) || typeof parsed.message !== 'string' || !('adaptive_card' in parsed)) return { output };
  const card = displayCard(parsed.adaptive_card);
  return card ? { output: parsed.message, card } : { output: parsed.message };
}

/** Map conversation items to chat messages. Tool calls attach to the assistant reply that follows them. */
export function itemsToMessages(items: Item[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  let pending: ToolCall[] = [];
  const byCallId = new Map<string, ToolCall>();
  for (const item of items) {
    switch (item.type) {
      case 'message': {
        if (item.role !== 'user' && item.role !== 'assistant') break;
        const text = textOf(item.content);
        if (item.role === 'user') {
          if (pending.length) messages.push({ id: `${item.id}-tools`, role: 'assistant', text: '', toolCalls: pending });
          pending = [];
          messages.push({ id: item.id, role: 'user', text });
        } else {
          messages.push({ id: item.id, role: 'assistant', text, ...(pending.length ? { toolCalls: pending } : {}) });
          pending = [];
        }
        break;
      }
      case 'function_call': {
        const call: ToolCall = { id: item.call_id ?? item.id, name: item.name, arguments: stringify(item.arguments), status: 'running' };
        byCallId.set(call.id, call);
        pending.push(call);
        break;
      }
      case 'function_call_output': {
        const call = byCallId.get(item.call_id);
        if (call) {
          Object.assign(call, splitToolOutput(item.output));
          call.status = 'completed';
        }
        break;
      }
      case 'mcp_call': {
        pending.push({
          id: item.id, name: item.name, arguments: stringify(item.arguments), output: stringify(item.output ?? item.error),
          status: item.error ? 'failed' : 'completed',
        });
        break;
      }
      default:
        break;
    }
  }
  if (pending.length) messages.push({ id: 'pending-tools', role: 'assistant', text: '', toolCalls: pending });
  return messages;
}

/** Translate Responses API stream events into the app's SSE events. */
export async function* mapStream(stream: AsyncIterable<Item>): AsyncGenerator<AgentEvent> {
  const names = new Map<string, string>();
  let wroteText = false;
  let pendingBreak = false;
  for await (const event of stream) {
    switch (event.type) {
      case 'response.output_text.delta':
        if (pendingBreak && wroteText) yield { type: 'delta', text: '\n\n' };
        pendingBreak = false;
        wroteText = true;
        yield { type: 'delta', text: event.delta };
        break;
      case 'response.output_item.added':
      case 'response.output_item.done': {
        const item: Item = event.item ?? {};
        const done = event.type === 'response.output_item.done';
        if (item.type === 'message' && !done) pendingBreak = true;
        if (item.type === 'function_call') {
          const id = item.call_id ?? item.id;
          names.set(id, item.name);
          yield { type: 'tool', id, name: item.name, arguments: stringify(item.arguments), status: 'running' };
        } else if (item.type === 'function_call_output' && done) {
          yield {
            type: 'tool', id: item.call_id, name: names.get(item.call_id) ?? 'tool', arguments: '',
            status: 'completed', ...splitToolOutput(item.output),
          };
        } else if (item.type === 'mcp_call') {
          yield {
            type: 'tool', id: item.id, name: item.name, arguments: stringify(item.arguments),
            status: !done ? 'running' : item.error ? 'failed' : 'completed',
            ...(done ? { output: stringify(item.output ?? item.error) } : {}),
          };
        }
        break;
      }
      case 'response.completed':
        yield { type: 'done', responseId: event.response?.id };
        return;
      case 'response.failed':
      case 'response.incomplete':
        yield { type: 'error', message: event.response?.error?.message ?? event.response?.incomplete_details?.reason ?? 'The agent did not finish its reply.' };
        return;
      case 'error':
        yield { type: 'error', message: event.message ?? 'The agent returned an error.' };
        return;
      default:
        break;
    }
  }
  yield { type: 'done' };
}

export function foundryAgentClient(endpoint: string, agentName: string, credential: TokenCredential): AgentClient {
  const project = new AIProjectClient(endpoint, credential);
  let client: OpenAI | undefined;
  const openai = () => (client ??= project.getOpenAIClient({ azureConfig: { agentName, allowPreview: true } }));

  return {
    async createConversation() {
      const conversation = await openai().conversations.create({});
      return conversation.id;
    },
    async deleteConversation(id) {
      try {
        await openai().conversations.delete(id);
      } catch (error) {
        if ((error as { status?: number }).status !== 404) throw error;
      }
    },
    async listMessages(id) {
      const items: Item[] = [];
      for await (const item of openai().conversations.items.list(id, { order: 'asc', limit: 100 })) items.push(item as Item);
      return itemsToMessages(items);
    },
    async *send(conversationId, text, signal) {
      const stream = await openai().responses.create({ input: text, conversation: conversationId, stream: true }, { signal });
      yield* mapStream(stream as AsyncIterable<Item>);
    },
  };
}

/** Used when FOUNDRY_PROJECT_ENDPOINT isn't set, so the rest of the app still runs. */
export function unconfiguredAgentClient(): AgentClient {
  const fail = () => Promise.reject(new Error('FOUNDRY_PROJECT_ENDPOINT and AGENT_NAME are not set.'));
  return {
    createConversation: fail,
    deleteConversation: async () => {},
    listMessages: fail,
    async *send() {
      yield { type: 'error', message: 'FOUNDRY_PROJECT_ENDPOINT and AGENT_NAME are not set.' };
    },
  };
}
