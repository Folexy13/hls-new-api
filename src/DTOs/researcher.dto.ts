import { z } from 'zod';

const WholesalerDetailSchema = z.object({
  name: z.string().min(2, 'Wholesaler name is required').transform((value) => value.trim()),
  price: z.number().nonnegative('Wholesale price cannot be negative'),
  contact: z.string().min(2, 'Wholesaler contact is required').transform((value) => value.trim()),
  address: z.string().min(2, 'Wholesaler address is required').transform((value) => value.trim()),
});

const OptionalDateSchema = z.preprocess((value) => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string' || value instanceof Date) return new Date(value);
  return value;
}, z.date().nullable()).optional();

const OptionalRatingSchema = z.preprocess((value) => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string') return Number(value.replace(/%/g, '').trim());
  return value;
}, z.number().min(0, 'Rating cannot be negative').max(100, 'Rating cannot exceed 100').nullable()).optional();

export const ResearcherSupplementSchema = z.object({
  name: z.string().min(2, 'Name is required').transform((value) => value.trim()),
  description: z.string().min(2, 'Description is required').transform((value) => value.trim()),
  rating: OptionalRatingSchema,
  price: z.number().nonnegative('Price cannot be negative'),
  stock: z.number().int().nonnegative('Stock cannot be negative').optional().default(0),
  imageUrl: z.string().optional().nullable(),
  sourceImageSupplementId: z.number().int().positive().optional().nullable(),
  category: z.string().optional().nullable(),
  manufacturer: z.string().optional().nullable(),
  strength: z.string().optional().nullable(),
  dosageForm: z.string().optional().nullable(),
  budgetRange: z.string().optional().nullable(),
  expiryDate: OptionalDateSchema,
  tags: z.record(z.array(z.string())).optional().default({}),
  status: z.string().optional().default('in_stock'),
  wholesalers: z.array(WholesalerDetailSchema).optional().default([]),
});

export const UpdateResearcherSupplementSchema = ResearcherSupplementSchema.partial();

export const VerifyBenfekCodeSchema = z.object({
  code: z.string().min(1, 'Benfek code is required').transform((value) => value.trim().toUpperCase()),
});

export const DispatchPackSchema = z.object({
  code: z.string().min(1, 'Benfek code is required').transform((value) => value.trim().toUpperCase()),
  packId: z.string().min(1, 'Pack ID is required'),
  packName: z.string().min(1, 'Pack name is required'),
  rationale: z.string().optional().nullable().transform((value) => (value ? value.trim() : null)),
  budgetOverrideReason: z.string().max(500).optional().nullable().transform((value) => (value ? value.trim() : null)),
  supplementIds: z.array(z.number().int().positive()).min(1, 'Select at least one supplement').optional(),
  items: z.array(
    z.object({
      id: z.coerce.number().int().positive('Supplement ID must be valid'),
      quantity: z.coerce.number().int().positive('Quantity must be at least 1').default(1),
      doseAmount: z.string().max(100).optional().nullable(),
      doseFrequency: z.string().max(100).optional().nullable(),
      doseTiming: z.string().max(120).optional().nullable(),
      durationDays: z.coerce.number().int().min(1).max(365).optional().nullable(),
      dosingNotes: z.string().max(500).optional().nullable(),
      selectedWholesalerName: z.string().optional().nullable(),
      selectedWholesalerPrice: z.coerce.number().nonnegative().optional().nullable(),
      selectedWholesalerContact: z.string().optional().nullable(),
      selectedWholesalerAddress: z.string().optional().nullable(),
      forceDispatchWithoutWholesaler: z.boolean().optional().default(false),
      rationale: z.string().optional().nullable().transform((value) => (value ? value.trim() : null)),
    })
  ).min(1, 'Select at least one supplement').optional(),
  status: z.string().optional().default('dispatched'),
}).superRefine((data, ctx) => {
  if ((!data.supplementIds || data.supplementIds.length === 0) && (!data.items || data.items.length === 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['supplementIds'],
      message: 'Required',
    });
  }
});

export const CreateOperationalPaymentSchema = z.object({
  type: z.enum(['wholesaler', 'delivery']),
  amount: z.number().positive('Amount must be greater than 0'),
  payeeName: z.string().min(2, 'Payee name is required').transform((v) => v.trim()),
  payeeContact: z.string().optional().nullable().transform((v) => (v ? v.trim() : null)),
  payeeAddress: z.string().optional().nullable().transform((v) => (v ? v.trim() : null)),
  note: z.string().optional().nullable().transform((v) => (v ? v.trim() : null)),
  quizCode: z.string().optional().nullable().transform((v) => (v ? v.trim().toUpperCase() : null)),
  packId: z.string().optional().nullable().transform((v) => (v ? v.trim() : null)),
});

export type ResearcherSupplementDTO = z.infer<typeof ResearcherSupplementSchema>;
export type UpdateResearcherSupplementDTO = z.infer<typeof UpdateResearcherSupplementSchema>;
export type VerifyBenfekCodeDTO = z.infer<typeof VerifyBenfekCodeSchema>;
export type DispatchPackDTO = z.infer<typeof DispatchPackSchema>;
export type CreateOperationalPaymentDTO = z.infer<typeof CreateOperationalPaymentSchema>;
