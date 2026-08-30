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

/**
 * Dial code → ISO 3166-1 alpha-2, longest prefix wins.
 *
 * Not every country on earth — the ones a GoShats account plausibly belongs
 * to, which is Nigeria, the rest of West and East Africa, and the main
 * diaspora destinations. Anything unlisted falls back to NG, which is the
 * right guess for this app and no worse than the hardcoded value it replaces.
 */
const DIAL_CODES: Record<string, string> = {
  "234": "NG",
  "233": "GH",
  "254": "KE",
  "255": "TZ",
  "256": "UG",
  "250": "RW",
  "251": "ET",
  "260": "ZM",
  "263": "ZW",
  "265": "MW",
  "267": "BW",
  "27": "ZA",
  "20": "EG",
  "212": "MA",
  "213": "DZ",
  "216": "TN",
  "218": "LY",
  "220": "GM",
  "221": "SN",
  "223": "ML",
  "225": "CI",
  "226": "BF",
  "227": "NE",
  "228": "TG",
  "229": "BJ",
  "231": "LR",
  "232": "SL",
  "237": "CM",
  "1": "US",
  "44": "GB",
  "353": "IE",
  "33": "FR",
  "49": "DE",
  "39": "IT",
  "34": "ES",
  "31": "NL",
  "32": "BE",
  "41": "CH",
  "43": "AT",
  "46": "SE",
  "47": "NO",
  "45": "DK",
  "351": "PT",
  "48": "PL",
  "40": "RO",
  "30": "GR",
  "90": "TR",
  "7": "RU",
  "86": "CN",
  "91": "IN",
  "92": "PK",
  "81": "JP",
  "82": "KR",
  "60": "MY",
  "62": "ID",
  "63": "PH",
  "65": "SG",
  "66": "TH",
  "61": "AU",
  "64": "NZ",
  "55": "BR",
  "52": "MX",
  "54": "AR",
  "56": "CL",
  "57": "CO",
  "971": "AE",
  "966": "SA",
  "974": "QA",
  "965": "KW",
  "968": "OM",
  "973": "BH",
  "972": "IL",
  "962": "JO",
  "961": "LB",
};

/** Longest dial code that DIAL_CODES knows about. */
const MAX_DIAL_LENGTH = 3;

/**
 * Derives the ISO country for a number already in E.164. Returns "NG" for
 * anything it cannot place, including an empty phone — a social sign-in
 * carries no number at all, so there is nothing better to infer from.
 */
export function countryFromPhone(phone: string): string {
  const normalized = normalizePhone(phone);
  if (!normalized.startsWith("+")) return "NG";

  const digits = normalized.slice(1);
  // Longest prefix first, so +234 beats +23 and +1 never shadows +12x.
  for (let length = MAX_DIAL_LENGTH; length >= 1; length--) {
    const match = DIAL_CODES[digits.slice(0, length)];
    if (match) return match;
  }
  return "NG";
}
