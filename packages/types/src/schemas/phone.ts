import { z } from "zod";

/**
 * Turns the ways people actually write a Nigerian number into E.164.
 *
 *   08012345678     → +2348012345678
 *   234 801 234 5678 → +2348012345678
 *   8012345678      → +2348012345678
 *   +447911123456   → unchanged
 *
 * Anything already carrying a "+" is left alone, so numbers outside Nigeria
 * still work as long as they are written in full international form.
 * Unrecognised input is returned as typed and left for the validator to
 * reject, rather than being silently mangled into a wrong number.
 */
export function normalizePhone(input: string): string {
  const cleaned = (input ?? "").replace(/[\s\-().]/g, "");

  if (cleaned.startsWith("+")) return cleaned;

  // Local form with the trunk prefix: 0 followed by 10 digits.
  const local = cleaned.match(/^0(\d{10})$/);
  if (local) return `+234${local[1]}`;

  // Country code typed without the plus.
  const noPlus = cleaned.match(/^234(\d{10})$/);
  if (noPlus) return `+234${noPlus[1]}`;

  // Trunk prefix omitted entirely. Nigerian mobile numbers start 7, 8 or 9,
  // so this is narrow enough not to swallow a foreign number by accident.
  const bare = cleaned.match(/^([789]\d{9})$/);
  if (bare) return `+234${bare[1]}`;

  return cleaned;
}

/**
 * Accepts local or international input and stores E.164. The transform runs
 * before validation, so the message only fires on genuinely unusable input.
 */
export const phoneSchema = z
  .string()
  .min(1, "Phone number is required")
  .transform(normalizePhone)
  .refine((value) => /^\+\d{10,15}$/.test(value), {
    message: "Enter a valid phone number, e.g. 08012345678",
  });
