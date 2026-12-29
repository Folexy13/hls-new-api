import { z } from 'zod';
import { benfekAgeField, benfekHeightField, benfekNameField, benfekPhoneField, benfekWeightField } from './benfek-details.dto';
import { CreatePrincipalProfileSchema, UpdatePrincipalProfileSchema } from './profiles.dto';

const optionalMultiValueField = z
  .union([z.array(z.string()), z.string(), z.undefined()])
  .transform((value) => {
    if (Array.isArray(value)) {
      const normalized = value.map((item) => item.trim()).filter(Boolean);
      return normalized.length ? normalized : undefined;
    }

    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) return undefined;
      return trimmed
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
    }

    return undefined;
  });

const PasswordSchema = z
  .string()
  .transform(val => val.trim())
  .refine(val => val.length >= 8, 'Password must be at least 8 characters')
  .refine(
    val => /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*(),.?":{}|<>])/.test(val),
    'Password must contain at least one uppercase letter, one lowercase letter, one number, and one special character'
  );

export const CreatePrincipalUserSchema = CreatePrincipalProfileSchema.extend({
  password: PasswordSchema,
});

export const UpdatePrincipalUserSchema = UpdatePrincipalProfileSchema.extend({
  currentPassword: z.string().min(1, 'Current password is required').optional(),
  password: PasswordSchema.optional(),
}).refine((data) => !data.password || data.password !== data.currentPassword, {
  message: 'New password must be different from your current password',
  path: ['password'],
});

export const CreateBenfekUserSchema = CreatePrincipalProfileSchema.extend({
  password: PasswordSchema,
});

export const CreateBenfekRecordSchema = z.object({
  notificationRemindersEnabled: z.boolean().optional().default(false),
  benfekName: benfekNameField,
  benfekEmail: z.string().email('Invalid email format').transform(val => val.trim()),
  benfekPhone: benfekPhoneField,
  benfekAge: benfekAgeField,
  benfekGender: z.string().min(1, "Gender is required"),
  benfekWeight: benfekWeightField,
  benfekHeight: benfekHeightField,
  allergies: optionalMultiValueField,
  scares: optionalMultiValueField,
  familyCondition: optionalMultiValueField,
  medications: optionalMultiValueField,
  currentConditions: optionalMultiValueField,
  hasCurrentCondition: z.boolean().default(false),
});

export type CreateBenfekRecordDTO = z.infer<typeof CreateBenfekRecordSchema>;
export type CreatePrincipalUserDTO = z.infer<typeof CreatePrincipalUserSchema>;
export type UpdatePrincipalUserDTO = z.infer<typeof UpdatePrincipalUserSchema>;
export type CreateBenfekUserDTO = z.infer<typeof CreateBenfekUserSchema>;
