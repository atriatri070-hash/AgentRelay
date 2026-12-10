import React, { useId } from 'react';
import type { AgentConfig, AgentId } from '@agent-relay/shared';
import { getAgentVisual } from '../../utils/agentStyle';

export type AgentAvatarSize = 'xs' | 'sm' | 'md' | 'lg';

interface AgentAvatarProps {
  agentId: AgentId | 'human' | 'system';
  agents?: AgentConfig[];
  size?: AgentAvatarSize;
  className?: string;
}

const SIZE_CLASSES: Record<AgentAvatarSize, { box: string; icon: string; text: string }> = {
  xs: { box: 'h-4 w-4 rounded-[5px]', icon: 'h-3 w-3', text: 'text-[8px]' },
  sm: { box: 'h-5 w-5 rounded-[6px]', icon: 'h-3.5 w-3.5', text: 'text-[9px]' },
  md: { box: 'h-7 w-7 rounded-lg', icon: 'h-5 w-5', text: 'text-[11px]' },
  lg: { box: 'h-9 w-9 rounded-xl', icon: 'h-6 w-6', text: 'text-xs' },
};

type BrandKey = 'antigravity' | 'claude' | 'codex' | 'deepseek';

function resolveBrandKey(agentId: string, agents?: AgentConfig[]): BrandKey | null {
  if (agentId === 'antigravity' || agentId === 'claude' || agentId === 'codex' || agentId === 'deepseek') {
    return agentId;
  }
  const matched = agents?.find((a) => a.id === agentId);
  if (matched?.builtin) {
    if (matched.driver === 'antigravity-cli') return 'antigravity';
    if (matched.driver === 'claude-cli') return 'claude';
    if (matched.driver === 'codex-cli') return 'codex';
    if (matched.driver === 'deepseek-cli') return 'deepseek';
  }
  return null;
}

const OpenAiMark: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z" />
  </svg>
);

const ClaudeMark: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z" />
  </svg>
);

const AntigravityMark: React.FC<{ className?: string }> = ({ className }) => {
  const uid = useId().replace(/:/g, '');
  const clipId = `agy-clip-${uid}`;
  const greenId = `agy-g-${uid}`;
  const redId = `agy-r-${uid}`;
  const yellowId = `agy-y-${uid}`;
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <defs>
        <clipPath id={clipId}>
          <path d="M12 2.8C9.3 2.8 7.8 6.4 6.5 11.4C5.5 15.3 4.5 18.2 3.2 19.6C2.4 20.4 3.1 21.4 4.3 21.1C5.9 20.7 7.1 19.1 8.4 16.9C9.5 15.1 10.6 13.7 12 13.7C13.4 13.7 14.5 15.1 15.6 16.9C16.9 19.1 18.1 20.7 19.7 21.1C20.9 21.4 21.6 20.4 20.8 19.6C19.5 18.2 18.5 15.3 17.5 11.4C16.2 6.4 14.7 2.8 12 2.8Z" />
        </clipPath>
        <radialGradient id={greenId} cx="32%" cy="32%" r="48%">
          <stop offset="0%" stopColor="#34A853" />
          <stop offset="100%" stopColor="#34A853" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={redId} cx="68%" cy="30%" r="46%">
          <stop offset="0%" stopColor="#EA4335" />
          <stop offset="100%" stopColor="#EA4335" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={yellowId} cx="50%" cy="15%" r="34%">
          <stop offset="0%" stopColor="#FBBC04" />
          <stop offset="100%" stopColor="#FBBC04" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <rect x="0" y="0" width="24" height="24" fill="#3B82F6" />
        <rect x="0" y="0" width="24" height="24" fill={`url(#${greenId})`} />
        <rect x="0" y="0" width="24" height="24" fill={`url(#${redId})`} />
        <rect x="0" y="0" width="24" height="24" fill={`url(#${yellowId})`} />
      </g>
    </svg>
  );
};

const DeepSeekMark: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
    <path
      fill="#2B3544"
      d="M3.1 12.1C3.1 7.6 6.8 4.8 11.4 5.3C12.9 5.5 13.9 6.3 14.4 7.2C15.5 7.4 16.8 6.8 17.7 5.5C18.3 4.6 19.3 4.8 19.4 5.8C19.5 6.9 18.8 8.0 18.2 8.8C19.5 8.6 20.8 8.1 21.4 8.8C21.9 9.4 21.1 10.9 19.6 11.7C18.7 12.2 18.3 13.8 17.2 15.5C15.4 18.4 12.1 19.7 8.5 19.2C5.0 18.7 3.1 15.9 3.1 12.1Z"
    />
    <path
      fill="#FFFFFF"
      d="M4.6 12.3C4.4 15.3 6.7 17.7 10.3 17.7C12.3 17.7 13.9 16.8 14.8 15.4C13.4 15.7 12.0 15.2 11.1 14.2C10.3 13.3 9.7 12.3 8.4 12.0C7.0 11.7 5.5 11.9 4.6 12.3Z"
    />
    <ellipse cx="12.7" cy="11.5" rx="0.95" ry="0.85" fill="#FFFFFF" />
  </svg>
);

export const AgentAvatar: React.FC<AgentAvatarProps> = ({
  agentId,
  agents,
  size = 'sm',
  className = '',
}) => {
  const brand = resolveBrandKey(agentId, agents);
  const sizing = SIZE_CLASSES[size];

  if (brand === 'codex') {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center bg-white text-[#111111] shadow-xs ring-1 ring-inset ring-black/10 ${sizing.box} ${className}`}
      >
        <OpenAiMark className={sizing.icon} />
      </span>
    );
  }

  if (brand === 'claude') {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center bg-[#D97757] text-white shadow-xs ${sizing.box} ${className}`}
      >
        <ClaudeMark className={sizing.icon} />
      </span>
    );
  }

  if (brand === 'antigravity') {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center bg-white shadow-xs ring-1 ring-inset ring-black/10 ${sizing.box} ${className}`}
      >
        <AntigravityMark className={sizing.icon} />
      </span>
    );
  }

  if (brand === 'deepseek') {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center bg-white shadow-xs ring-1 ring-inset ring-black/10 ${sizing.box} ${className}`}
      >
        <DeepSeekMark className={sizing.icon} />
      </span>
    );
  }

  const visual = getAgentVisual(agentId, agents);
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center font-bold text-white ${sizing.box} ${sizing.text} ${className}`}
      style={{ backgroundColor: visual.color }}
    >
      {visual.short}
    </span>
  );
};
