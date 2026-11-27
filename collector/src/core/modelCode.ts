// Model code extraction, normalisation, and deterministic product ID generation.

const FALSE_POSITIVE_PATTERNS: readonly RegExp[] = [
  // Years (e.g. 2020-2039)
  /^20[2-3]\d$/,
  // Pure digits
  /^\d+$/,
  // Storage / memory capacities (e.g. 256GB, 1TB, 16GB)
  /^\d+(?:\.\d+)?(?:GB|TB|MB|KB|G)$/i,
  // Screen sizes, refresh rates, resolutions, dimensions, power, speeds, audio channels
  /^\d+(?:\.\d+)?(?:IN|INCH|INCHES|HZ|KHZ|MHZ|GHZ|MM|CM|KG|LB|OZ|MAH|WH|DPI|FPS|NITS|MS|DB|MP|CH|K|P|W|V|A|X)$/i,
  // Ordinal generations (e.g. 2ND-GEN, 3RD-GEN, GEN4)
  /^(?:\d+(?:ST|ND|RD|TH)[-/]?GEN|GEN[-/]?\d+)$/i,
  // Networking / cellular / connectivity / tech standards
  /^(?:5G|4G|3G|LTE|WIFI|WIFI5|WIFI6|WIFI6E|WIFI7|USB|USB2|USB3|USB4|USBC|HDMI|HDMI2|HDMI21|HDR|HDR10|HDR400|HDR600|HDR1000|OLED|QLED|AMOLED|MINILED|IPS|LED|LCD|UHD|FHD|QHD|WQHD|ANC|RGB|NFC|GPS|BT|BT5|DDR4|DDR5|LPDDR4|LPDDR5|LPDDR5X|GDDR6|GDDR6X|PCIE4|PCIE5|NVME|SATA|GEN1|GEN2|GEN3|GEN4|GEN5|M1|M2|M3|M4|PRO|MAX|PLUS|MINI|AIR|LITE|ULTRA)$/i,
];

const GENERIC_HYPHENATED_TOKENS = new Set([
  'WI-FI',
  'USB-C',
  'USB-A',
  'IN-EAR',
  'ON-EAR',
  'OVER-EAR',
  'MINI-LED',
  'MICRO-LED',
  'ULTRA-HD',
  'FULL-HD',
  'QUAD-HD',
  'TRUE-WIRELESS',
  'NOISE-CANCELLING',
  'NOISE-CANCELING',
  'MULTI-DEVICE',
  'ALL-NEW',
  'PRE-ORDER',
  'BUILT-IN',
  'HIGH-SPEED',
  'ULTRA-WIDE',
  'HDR-10',
  '2-IN-1',
  '3-IN-1',
]);

// Common 2-letter/short non-model prefixes that appear in hyphenated descriptors.
const DESCRIPTOR_SEGMENTS = new Set([
  'WI', 'FI', 'IN', 'ON', 'AT', 'BY', 'TO', 'OF', 'OR', 'AND', 'THE', 'FOR',
  'USB', 'LED', 'LCD', 'IPS', 'HDR', 'UHD', 'FHD', 'QHD', 'RGB', 'ANC',
  'PRO', 'MAX', 'MIN', 'ALL', 'NEW', 'PRE', 'SUB', 'OLD', 'BIG', 'TOP',
  'AU', 'UK', 'US', 'EU', 'NZ', 'AC', 'DC', 'HD', '4K', '8K', '5G', '4G',
  'TV', 'PC', 'OS', 'UI', 'AI', 'VR', 'AR', 'BT', 'RF', 'IR', 'FM', 'AM',
  'CD', 'SD', 'CF', 'EAR', 'AIR', 'GEN', 'VER', 'MK',
]);

// Multi-word electronics model patterns that include spaces (e.g. "MX Master 3S").
const MULTI_WORD_MODEL_PATTERNS: readonly RegExp[] = [
  /\b(MX\s+(?:Master|Vertical|Anywhere|Keys|Mechanical|Ergo)(?:\s+\d+[A-Za-z0-9]*|[A-Za-z0-9]+)?)\b/i,
];

/** Normalises a model code to an uppercase alphanumeric comparison key. */
export function normalizeModelKey(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function isFalsePositiveToken(token: string): boolean {
  const upper = token.toUpperCase();
  if (GENERIC_HYPHENATED_TOKENS.has(upper)) return true;
  if (FALSE_POSITIVE_PATTERNS.some((re) => re.test(upper))) return true;
  // Also reject pure alphanumeric forms of generic hyphenated descriptors (e.g. "1000X").
  const key = normalizeModelKey(upper);
  if (key.length < 4) return true;
  return false;
}

function isLikelyModelToken(token: string): boolean {
  const cleaned = token.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
  if (!cleaned || isFalsePositiveToken(cleaned)) return false;

  const upper = cleaned.toUpperCase();
  const hasLetter = /[A-Z]/.test(upper);
  const hasDigit = /\d/.test(upper);

  if (hasLetter && hasDigit) {
    // Reject obvious measurement/spec compounds like 27-INCH, 65-IN, 100-WATT, 120-HZ.
    if (/^\d+[-/]?(?:IN|INCH|INCHES|HZ|KHZ|MHZ|GHZ|GB|TB|MB|W|WATT|WATTS|MM|CM|KG|MAH|GEN|MP)$/i.test(upper)) {
      return false;
    }
    // Require at least 4 alphanumeric characters (e.g. S90D, A2836, G502X).
    return normalizeModelKey(upper).length >= 4;
  }

  // Allow hyphenated letter-only model codes such as QC-ULTRA when at least one
  // segment looks like a model prefix rather than a generic English/spec word.
  if (upper.includes('-') && hasLetter && !hasDigit) {
    const parts = upper.split('-').filter(Boolean);
    if (parts.length < 2 || parts.length > 3) return false;
    return parts.some((part) => part.length >= 2 && part.length <= 5 && !DESCRIPTOR_SEGMENTS.has(part));
  }

  return false;
}

function scoreCandidate(token: string, inBrackets: boolean): number {
  const key = normalizeModelKey(token);
  let score = key.length;
  if (token.includes('-')) score += 4;
  if (inBrackets) score += 6;
  if (/[A-Z]/.test(token) && /\d/.test(token)) score += 5;
  // Prefer codes that start with letters (e.g. WH-1000XM5, OLED65C4PSA, A2836)
  // over digit-leading codes unless long.
  if (/^[A-Z]/.test(token)) score += 3;
  return score;
}

/**
 * Extracts a canonical uppercase model code from an explicit value or product title.
 */
export function extractModelCode(
  title: string,
  explicitModel?: string | null,
): string | null {
  if (explicitModel) {
    const trimmed = explicitModel.trim().replace(/\s+/g, ' ').toUpperCase();
    const key = normalizeModelKey(trimmed);
    if (
      trimmed &&
      !/^(?:N\/?A|NONE|NULL|UNKNOWN|-+)$/i.test(trimmed) &&
      key.length >= 3 &&
      !FALSE_POSITIVE_PATTERNS.some((re) => re.test(trimmed))
    ) {
      return trimmed;
    }
  }

  if (!title) return null;

  // Check multi-word models first (e.g. "MX Master 3S").
  for (const pattern of MULTI_WORD_MODEL_PATTERNS) {
    const match = title.match(pattern);
    if (match?.[1]) {
      return match[1].trim().replace(/\s+/g, ' ').toUpperCase();
    }
  }

  const candidates: Array<{ code: string; score: number }> = [];

  // Track segments inside parentheses/brackets as higher-confidence model placements.
  const bracketedSegments = new Set<string>();
  const bracketRegex = /[(\[]([^)\]]+)[)\]]/g;
  let bracketMatch: RegExpExecArray | null;
  while ((bracketMatch = bracketRegex.exec(title)) !== null) {
    for (const part of bracketMatch[1].split(/\s+/)) {
      const cleaned = part.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
      if (cleaned) bracketedSegments.add(cleaned.toUpperCase());
    }
  }

  const rawTokens = title.split(/\s+/);
  for (const rawToken of rawTokens) {
    const cleaned = rawToken.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
    if (!cleaned || !isLikelyModelToken(cleaned)) continue;

    const upper = cleaned.toUpperCase();
    const inBrackets = bracketedSegments.has(upper);
    candidates.push({ code: upper, score: scoreCandidate(upper, inBrackets) });
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].code;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Builds a deterministic, filename-safe lowercase product ID (max 80 chars).
 */
export function buildProductId(
  brand: string,
  modelCode: string | null,
  fallbackSku: string,
): string {
  const brandSlug = slugify(brand);
  const identifierSlug = modelCode
    ? normalizeModelKey(modelCode).toLowerCase()
    : slugify(fallbackSku);

  const combined = [brandSlug, identifierSlug].filter(Boolean).join('-') || 'item';
  return combined.slice(0, 80).replace(/-+$/g, '') || 'item';
}
