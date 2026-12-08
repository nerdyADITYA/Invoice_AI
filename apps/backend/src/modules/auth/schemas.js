// Aditya: shared request-validation rules for emails, passwords, names and company details.
import { z } from 'zod';
import { isValidGstin } from '../../utils/gstin.js';

export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const passwordSchema = z.string().min(10, 'Password must be at least 10 characters').max(200);
export const nameSchema = z.string().trim().min(1).max(200);

export const companySchema = z.object({
  name: nameSchema,
  gstin: z.string().trim().toUpperCase().refine(isValidGstin, 'Invalid GSTIN').nullable().optional(),
});

// GSTIN digits 1–2 are the state code.
export const companyRow = ({ name, gstin }) => ({ name, gstin: gstin ?? null, state_code: gstin ? gstin.slice(0, 2) : null });
