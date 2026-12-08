import React from 'react';
import {
  Code2,
  Cog,
  FileText,
  FlaskConical,
  Layers,
  MessageSquare,
  Palette,
  Rocket,
  Scissors,
  Search,
  ShieldCheck,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';

export type RoleIconKey =
  | 'sparkles'
  | 'message'
  | 'layers'
  | 'cog'
  | 'palette'
  | 'code'
  | 'scissors'
  | 'shield'
  | 'flask'
  | 'rocket'
  | 'search'
  | 'file';

export interface RoleIconOption {
  key: RoleIconKey;
  label: string;
  Icon: LucideIcon;
}

export const ROLE_ICON_OPTIONS: RoleIconOption[] = [
  { key: 'sparkles', label: '通用', Icon: Sparkles },
  { key: 'message', label: '沟通 / 翻译', Icon: MessageSquare },
  { key: 'layers', label: '架构 / 分层', Icon: Layers },
  { key: 'cog', label: '后端 / 系统', Icon: Cog },
  { key: 'palette', label: '前端 / 审美', Icon: Palette },
  { key: 'code', label: '编码 / 开发', Icon: Code2 },
  { key: 'scissors', label: '审查 / 精简', Icon: Scissors },
  { key: 'shield', label: '安全 / 审计', Icon: ShieldCheck },
  { key: 'flask', label: '测试 / 实验', Icon: FlaskConical },
  { key: 'rocket', label: '发布 / 提速', Icon: Rocket },
  { key: 'search', label: '调研 / 检索', Icon: Search },
  { key: 'file', label: '文档 / 规范', Icon: FileText },
];

const ICON_BY_KEY: Record<RoleIconKey, LucideIcon> = {
  sparkles: Sparkles,
  message: MessageSquare,
  layers: Layers,
  cog: Cog,
  palette: Palette,
  code: Code2,
  scissors: Scissors,
  shield: ShieldCheck,
  flask: FlaskConical,
  rocket: Rocket,
  search: Search,
  file: FileText,
};

const LEGACY_EMOJI_TO_KEY: Record<string, RoleIconKey> = {
  '🎭': 'sparkles',
  '🗣️': 'message',
  '🗣': 'message',
  '🏗️': 'layers',
  '🏗': 'layers',
  '⚙️': 'cog',
  '⚙': 'cog',
  '🎨': 'palette',
  '💻': 'code',
  '✂️': 'scissors',
  '✂': 'scissors',
  '🛡️': 'shield',
  '🛡': 'shield',
  '🧪': 'flask',
  '🚀': 'rocket',
  '🔍': 'search',
  '📝': 'file',
};

const ROLE_ID_TO_KEY: Record<string, RoleIconKey> = {
  translator: 'message',
  architect: 'layers',
  backend: 'cog',
  'frontend-aesthetic': 'palette',
  'fullstack-coder': 'code',
  'pragmatic-reviewer': 'scissors',
  'security-auditor': 'shield',
  'test-refactor': 'flask',
};

export function normalizeRoleIconKey(icon?: string, roleId?: string): RoleIconKey {
  const trimmed = icon?.trim();
  if (trimmed) {
    if (trimmed in ICON_BY_KEY) {
      return trimmed as RoleIconKey;
    }
    if (trimmed in LEGACY_EMOJI_TO_KEY) {
      return LEGACY_EMOJI_TO_KEY[trimmed];
    }
  }
  if (roleId && roleId in ROLE_ID_TO_KEY) {
    return ROLE_ID_TO_KEY[roleId];
  }
  return 'sparkles';
}

interface RoleIconProps {
  icon?: string;
  roleId?: string;
  className?: string;
  strokeWidth?: number;
}

export const RoleIcon: React.FC<RoleIconProps> = ({
  icon,
  roleId,
  className = 'h-3.5 w-3.5',
  strokeWidth = 1.65,
}) => {
  const key = normalizeRoleIconKey(icon, roleId);
  const Icon = ICON_BY_KEY[key];
  return <Icon className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
};
