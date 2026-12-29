import { z } from 'zod';

export const AddToCartSchema = z.object({
  supplementId: z.number().int('Invalid supplement ID').positive('Invalid supplement ID'),
  quantity: z.number().int('Quantity must be a whole number').positive('Quantity must be at least 1'),
});

export const UpdateCartItemSchema = z.object({
  quantity: z.number().int('Quantity must be a whole number').positive('Quantity must be at least 1'),
});

export type AddToCartDTO = z.infer<typeof AddToCartSchema>;
export type UpdateCartItemDTO = z.infer<typeof UpdateCartItemSchema>;
