import type { AgentId } from '@agent-relay/shared';

export interface ParsedProtocol {
  done: boolean;
  lgtm: boolean;
  changesRequested: boolean;
  intent?: string;
  didWhat?: string;
  decisions: string[];
  rejected: string[];
  verifications: string[];
  handoff?: {
    targetAgentId: AgentId;
    reason: string;
  };
  needHuman?: string;
  publicNotes: string[];
  rawMatches: string[];
}

export interface FluffDetectionResult {
  isFluff: boolean;
  matchedPhrases: string[];
  hasActionableDetails: boolean;
}

const INTENT_RE = /\[INTENT\s*[:：]\s*([^\]]+)\]/gi;
const DID_RE = /\[DID\s*[:：]\s*([^\]]+)\]/gi;
const DECISION_RE = /\[DECISION\s*[:：]\s*([^\]]+)\]/gi;
const REJECTED_RE = /\[REJECTED\s*[:：]\s*([^\]]+)\]/gi;
const VERIFIED_RE = /\[VERIFIED\s*[:：]\s*([^\]]+)\]/gi;
const HANDOFF_RE = /\[HANDOFF\s+@([a-zA-Z0-9_-]+)(?:\s*[:：]\s*([^\]]+))?\]/i;
const NEED_HUMAN_RE = /\[NEED_HUMAN(?:\s*[:：]\s*([^\]]+))?\]/i;
const PUBLIC_NOTE_RE = /\[PUBLIC_NOTE\s*[:：]\s*([^\]]+)\]/gi;

export function parseProtocolTags(output: string): ParsedProtocol {
  const rawMatches: string[] = [];

  const done = /\[DONE\]/i.test(output);
  if (done) rawMatches.push('[DONE]');

  const lgtm = /\[LGTM\]/i.test(output);
  if (lgtm) rawMatches.push('[LGTM]');

  const changesRequested = /\[CHANGES_REQUESTED\]/i.test(output);
  if (changesRequested) rawMatches.push('[CHANGES_REQUESTED]');

  const intents: string[] = [];
  for (const match of output.matchAll(INTENT_RE)) {
    rawMatches.push(match[0]);
    const val = match[1]?.trim();
    if (val) intents.push(val);
  }
  const intent = intents.length > 0 ? intents.join('；') : undefined;

  const didItems: string[] = [];
  for (const match of output.matchAll(DID_RE)) {
    rawMatches.push(match[0]);
    const val = match[1]?.trim();
    if (val) didItems.push(val);
  }
  const didWhat = didItems.length > 0 ? didItems.join('；') : undefined;

  const decisions: string[] = [];
  for (const match of output.matchAll(DECISION_RE)) {
    rawMatches.push(match[0]);
    const val = match[1]?.trim();
    if (val) decisions.push(val);
  }

  const rejected: string[] = [];
  for (const match of output.matchAll(REJECTED_RE)) {
    rawMatches.push(match[0]);
    const val = match[1]?.trim();
    if (val) rejected.push(val);
  }

  const verifications: string[] = [];
  for (const match of output.matchAll(VERIFIED_RE)) {
    rawMatches.push(match[0]);
    const val = match[1]?.trim();
    if (val) verifications.push(val);
  }

  let handoff: ParsedProtocol['handoff'];
  const handoffMatch = output.match(HANDOFF_RE);
  if (handoffMatch) {
    rawMatches.push(handoffMatch[0]);
    handoff = {
      targetAgentId: handoffMatch[1].trim(),
      reason: (handoffMatch[2] ?? '交由下一位专家继续处理').trim(),
    };
  }

  let needHuman: string | undefined;
  const needHumanMatch = output.match(NEED_HUMAN_RE);
  if (needHumanMatch) {
    rawMatches.push(needHumanMatch[0]);
    needHuman = (needHumanMatch[1] ?? '需要人工确认后继续执行').trim();
  }

  const publicNotes: string[] = [];
  for (const match of output.matchAll(PUBLIC_NOTE_RE)) {
    rawMatches.push(match[0]);
    const note = match[1]?.trim();
    if (note) {
      publicNotes.push(note);
    }
  }

  return {
    done,
    lgtm,
    changesRequested,
    intent,
    didWhat,
    decisions,
    rejected,
    verifications,
    handoff,
    needHuman,
    publicNotes,
    rawMatches,
  };
}

/** Decisions belong in the final reply, after prose and any code examples. */
export function parseTurnOutcome(output: string): ParsedProtocol {
  const trailingTags = output.match(
    /(?:\[(?:DONE|LGTM|CHANGES_REQUESTED|HANDOFF\s+@[^\[\]\r\n]+|NEED_HUMAN(?:\s*[:：][^\[\]\r\n]+)?|(?:INTENT|DID|DECISION|REJECTED|VERIFIED|PUBLIC_NOTE)\s*[:：][^\[\]\r\n]+)\]\s*)+$/i,
  );
  return parseProtocolTags(trailingTags?.[0] ?? '');
}

const GENERIC_FLUFF_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: '泛泛安全提示', regex: /请注意(?:潜在)?安全风险|确保(?:系统)?安全|注意数据安全/ },
  { label: '最佳实践空话', regex: /建议遵循(?:安全)?最佳实践|best practices/i },
  { label: '免责评估套话', regex: /具体请结合(?:实际)?业务场景评估|请自行评估风险|无法保证绝对安全/ },
  { label: '空洞输入校验', regex: /建议加强输入校验|注意权限控制|ensure proper input validation/i },
  { label: 'AI 推脱免责', regex: /出于安全考虑|as an ai|cannot provide specific/i },
];

const ACTIONABLE_EVIDENCE_PATTERNS: RegExp[] = [
  /```(?:diff|ts|tsx|js|jsx|json|bash|sh|sql)/i,
  /(?:^|\s)[+-]{1,3}\s+\S+/m, // unified diff lines
  /\b[\w./\\-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|py|go|rs)\b/,
  /(?:第\s*\d+\s*行|line\s+\d+|L\d+)/i,
  /`[a-zA-Z_][a-zA-Z0-9_]*\([^)]*\)`/,
];

export function detectGenericSafetyFluff(text: string): FluffDetectionResult {
  const matchedPhrases: string[] = [];
  for (const item of GENERIC_FLUFF_PATTERNS) {
    if (item.regex.test(text)) {
      matchedPhrases.push(item.label);
    }
  }

  const hasActionableDetails = ACTIONABLE_EVIDENCE_PATTERNS.some((re) => re.test(text));
  const isFluff = matchedPhrases.length > 0 && !hasActionableDetails;

  return {
    isFluff,
    matchedPhrases,
    hasActionableDetails,
  };
}

const MODEL_TEST_CLAIM_PATTERNS: RegExp[] = [
  /测试(?:已|全部|均已)?通过/,
  /单测(?:已|全部)?通过/,
  /门禁(?:已)?通过/,
  /构建(?:与测试)?(?:已|全部)?通过/,
  /\ball\s+tests?\s+pass(?:ed|ing)?\b/i,
  /\btests?\s+pass(?:ed|ing)?\b/i,
  /\btest\s+suite\s+pass(?:ed)?\b/i,
  /\bbuild\s+(?:and\s+tests?\s+)?pass(?:ed)?\b/i,
];

/**
 * Extract model self-reported test/verification claims from reply prose or [VERIFIED: ...] tags.
 * These are explicitly labeled as model self-reports and NEVER satisfy a required gate command.
 */
export function detectModelTestClaims(text: string): string[] {
  const claims: string[] = [];
  const seen = new Set<string>();
  const parsed = parseProtocolTags(text);
  for (const v of parsed.verifications) {
    const clean = v.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      claims.push(clean);
    }
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('[VERIFIED')) continue;
    if (MODEL_TEST_CLAIM_PATTERNS.some((re) => re.test(line))) {
      const compact = line.slice(0, 140);
      if (!seen.has(compact)) {
        seen.add(compact);
        claims.push(compact);
      }
    }
  }
  return claims.slice(0, 5);
}
