import { z } from 'zod';
export const followingRoutine = 'x.following';
export const handle = z
  .string()
  .trim()
  .regex(/^@?[A-Za-z0-9_]{1,15}$/)
  .transform((s) => s.replace(/^@/, '').toLowerCase());
export const followingSettings = z
  .object({
    strategy: z.string().trim().max(12000).default(''),
    cleanup: z.string().trim().max(12000).default(''),
    consider: z.array(handle).max(100).default([]),
    pins: z.array(handle).max(100).default([]),
    target: z.number().int().min(1).max(100000).default(400),
    cap: z.number().int().min(1).max(100000).default(500),
  })
  .refine((s) => s.target <= s.cap, 'Target must be within the cap.');
