import { z } from 'zod';
import { HttpError } from './errors.js';

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data ?? {});
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    throw new HttpError(400, `${where}${issue?.message ?? 'Invalid request.'}`);
  }
  return result.data;
}

const text = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) => text(max).nullable().optional();
export const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date.');
const optionalDate = z.union([date, z.literal('')]).nullable().optional().transform((v) => (v === '' ? null : v));

export const owner = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('me') }),
  z.object({ kind: z.literal('contact'), contactId: z.string().min(1).max(200) }),
  z.object({ kind: z.literal('person'), name: text(120).min(1) }),
]);
export const owners = z.array(owner).max(12);

export const idParam = z.object({ id: z.string().min(1).max(200) });

export const customerStatus = z.enum(['active', 'on-hold', 'archived']);

const customerFields = {
  owner: optionalText(120),
  goal: optionalText(2000),
  lastEngagement: optionalDate,
  nextEngagement: optionalDate,
  status: customerStatus.optional(),
  milestone: optionalText(200),
  targetProductionOn: optionalDate,
  website: z.union([z.url(), z.literal('')]).nullable().optional().transform((v) => (v === '' ? null : v)),
  industrySummary: optionalText(4000),
  summary: optionalText(8000),
  industryLabelId: optionalText(200),
};
export const customerCreate = z.object({ name: text(200).min(1), ...customerFields });
export const customerPatch = z.object({ name: text(200).min(1).optional(), ...customerFields });

const contactFields = {
  role: optionalText(200),
  email: z.union([z.email(), z.literal('')]).nullable().optional().transform((v) => (v === '' ? null : v)),
  topics: optionalText(1000),
};
export const contactCreate = z.object({ accountId: z.string().min(1), name: text(200).min(1), ...contactFields });
export const contactPatch = z.object({ name: text(200).min(1).optional(), ...contactFields });

export const noteCreate = z.object({
  kind: z.enum(['note', 'update']).default('note'),
  body: text(20000).min(1),
  occurredOn: date.optional(),
});
export const notePatch = z.object({
  kind: z.enum(['note', 'update']).optional(),
  body: text(20000).min(1).optional(),
  occurredOn: date.optional(),
});

export const blockerCreate = z.object({
  title: text(300).min(1),
  details: optionalText(4000),
  ask: optionalText(2000),
  owners: owners.optional(),
});
export const blockerPatch = z.object({
  title: text(300).min(1).optional(),
  details: optionalText(4000),
  ask: optionalText(2000),
  owners: owners.optional(),
  status: z.enum(['open', 'resolved']).optional(),
});

export const followUpCreate = z.object({
  description: text(300).min(1),
  details: optionalText(4000),
  owners: owners.optional(),
  due: optionalDate,
  sourceNoteId: optionalText(200),
});
export const followUpPatch = z.object({
  description: text(300).min(1).optional(),
  details: optionalText(4000),
  owners: owners.optional(),
  due: optionalDate,
  status: z.enum(['open', 'done', 'closed']).optional(),
});
export const followUpQuery = z.object({
  status: z.enum(['open', 'resolved', 'all']).default('open'),
  owner: z.enum(['mine', 'waiting', 'unassigned']).optional(),
});

export const stepCreate = z.object({ text: text(500).min(1) });
export const stepPatch = z.object({ text: text(500).min(1).optional(), done: z.boolean().optional(), position: z.number().int().min(0).optional() });
export const followUpNoteCreate = z.object({ body: text(8000).min(1) });

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a #rrggbb color.');
export const labelCreate = z.object({ name: text(80).min(1), description: optionalText(500), color: color.default('#303f83') });
export const labelPatch = z.object({ name: text(80).min(1).optional(), description: optionalText(500), color: color.optional() });

export const linkCreate = z.object({ name: text(200).min(1), url: z.url() });

export const threadCreate = z.object({ title: text(200).optional(), accountId: z.string().min(1).max(200).optional() });
export const threadPatch = z.object({ title: text(200).min(1) });
export const messageCreate = z.object({ text: text(20000).min(1) });
