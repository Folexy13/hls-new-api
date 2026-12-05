import { z } from 'zod';

export const MediaKind = z.enum(['image', 'video', 'audio', 'document', 'sticker']);
export const ReplySchema = z.object({
  requestId: z.string().uuid(),
  kind: z.enum(['text', 'image', 'video', 'audio', 'document', 'sticker', 'template', 'location', 'contacts']),
  text: z.string().trim().max(4096).optional(),
  attachmentId: z.string().uuid().optional(),
  replyToId: z.number().int().positive().optional(),
  template: z.object({ name: z.string().min(1).max(512), language: z.string().min(1).max(32),
    bodyValues: z.array(z.string().min(1).max(1024)).max(30).default([]),
    headerValues: z.array(z.string().min(1).max(60)).max(1).default([]),
    buttonValues: z.record(z.string().max(2000)).default({}),
  }).strict().optional(),
  location: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
    name: z.string().max(1000).optional(), address: z.string().max(1000).optional() }).strict().optional(),
  contacts: z.array(z.object({ name: z.object({ formatted_name: z.string().min(1).max(200), first_name: z.string().min(1).max(100) }),
    phones: z.array(z.object({ phone: z.string().regex(/^\+?[0-9 ()-]{5,32}$/), type: z.enum(['CELL', 'WORK', 'HOME']).default('CELL') })).min(1).max(10),
    emails: z.array(z.object({ email: z.string().email(), type: z.enum(['WORK', 'HOME']).default('WORK') })).max(5).optional(),
  }).strict()).min(1).max(10).optional(),
}).strict().superRefine((value, ctx) => {
  const media = ['image', 'video', 'audio', 'document', 'sticker'].includes(value.kind);
  if ((media && !value.attachmentId) || (!media && value.kind !== 'template' && value.attachmentId))
    ctx.addIssue({ code: 'custom', message: 'Choose one valid attachment for a media message', path: ['attachmentId'] });
  if (value.kind === 'text' && !value.text) ctx.addIssue({ code: 'custom', message: 'Message text is required', path: ['text'] });
  for (const kind of ['template', 'location', 'contacts'] as const) {
    if ((value.kind === kind) !== Boolean(value[kind])) ctx.addIssue({ code: 'custom', message: `Invalid ${kind} content`, path: [kind] });
  }
  if (media && value.text && (['audio', 'sticker'].includes(value.kind) || value.text.length > 1024))
    ctx.addIssue({ code: 'custom', message: 'Captions are limited to 1024 characters on images, videos and documents', path: ['text'] });
});

export const UploadSchema = z.object({ kind: MediaKind, recording: z.enum(['true', 'false']).default('false') });
export type InboxReply = z.infer<typeof ReplySchema>;
