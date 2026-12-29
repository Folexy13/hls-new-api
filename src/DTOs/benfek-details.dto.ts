import { z } from 'zod';

const numberBetween = (required: string, min: number, max: number, message: string, whole = false) =>
  z.string().trim().min(1, required).refine((value) => {
    if (!value) return true; // already reported as missing
    return (whole ? /^\d+$/ : /^\d+(\.\d+)?$/).test(value) && Number(value) >= min && Number(value) <= max;
  }, message);

/** Limits for a Benfek's details. They drive supplement selection. Keep in step with fe/src/utils/benfekCsv.ts. */
export const benfekNameField = z.string().trim().min(2, 'Benfek name must be at least 2 characters');
export const benfekPhoneField = z.string().trim().min(1, 'Benfek phone is required')
  .refine((value) => !value || (/^\+?[\d\s()-]+$/.test(value) && /^\d{10,15}$/.test(value.replace(/\D/g, ''))), 'Enter a valid phone number with 10 to 15 digits');
export const benfekAgeField = numberBetween('Benfek age is required', 1, 120, 'Age must be a whole number from 1 to 120', true);
export const benfekWeightField = numberBetween('Benfek weight is required', 1, 500, 'Weight must be a number from 1 to 500 kg');
export const benfekHeightField = numberBetween('Benfek height is required', 30, 280, 'Height must be a number from 30 to 280 cm');
