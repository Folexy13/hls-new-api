import { AppError } from './errors';

type DateValue = Date | string | null | undefined;

const toTime = (value: DateValue): number | null => {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
};

export const isExpired = (expiryDate: DateValue, now = Date.now()): boolean => {
  const time = toTime(expiryDate);
  return time !== null && time <= now;
};

/** Prisma filter for products that have not expired. Products with no expiry date are kept. */
export const notExpiredWhere = (now = new Date()) => ({
  OR: [{ expiryDate: null }, { expiryDate: { gt: now } }],
});

/**
 * Refuses an expiry date that is not in the future. An unchanged date is allowed on an edit,
 * so the owner of an expired product can still correct its stock or other details.
 */
export const assertFutureExpiry = (next: DateValue, current?: DateValue): void => {
  if (!next) return;
  if (toTime(next) === null) throw new AppError('Enter a valid expiry date', 400, 'INVALID_EXPIRY');
  if (isExpired(next) && toTime(next) !== toTime(current)) {
    throw new AppError('Expiry date must be in the future', 400, 'INVALID_EXPIRY');
  }
};

/** Says why a product cannot be sent to a Benfek, or null when it can. */
export const unavailableReason = (
  product: { name: string; stock: number; status?: string | null; expiryDate?: DateValue } | undefined,
  quantity: number,
): string | null => {
  if (!product) return 'A selected product is no longer in the gallery';
  if (isExpired(product.expiryDate)) return `${product.name} has expired`;
  if (String(product.status || '').toLowerCase() === 'inactive') return `${product.name} is inactive`;
  if (product.stock <= 0) return `${product.name} is out of stock`;
  if (product.stock < quantity) return `${product.name} has only ${product.stock} in stock`;
  return null;
};
