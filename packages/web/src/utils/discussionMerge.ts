import type {
  DiscussionMessage,
  DiscussionRoom,
  DiscussionRoomSummary,
} from '@agent-relay/shared';

export function getDiscussionRevision(
  room?: Pick<DiscussionRoomSummary, 'revision'> | null,
): number {
  return typeof room?.revision === 'number' && Number.isFinite(room.revision) ? room.revision : 0;
}

export function toDiscussionSummary(room: DiscussionRoom): DiscussionRoomSummary {
  const { messages: _messages, ...summary } = room;
  return summary;
}

function normalizePath(value?: string | null): string {
  return value ? value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : '';
}

function isStaleUpdate(
  prev: Pick<DiscussionRoomSummary, 'revision' | 'updatedAt' | 'messageCount'>,
  incoming: Pick<DiscussionRoomSummary, 'revision' | 'updatedAt' | 'messageCount'>,
): boolean {
  const prevRev = getDiscussionRevision(prev);
  const inRev = getDiscussionRevision(incoming);
  if (inRev !== prevRev) return inRev < prevRev;
  if (incoming.updatedAt !== prev.updatedAt) return incoming.updatedAt < prev.updatedAt;
  return incoming.messageCount < prev.messageCount;
}

export function mergeDiscussionMessages(
  base: DiscussionMessage[],
  overlay: DiscussionMessage[],
): DiscussionMessage[] {
  const byId = new Map<string, DiscussionMessage>();
  for (const msg of base) byId.set(msg.id, msg);
  for (const msg of overlay) byId.set(msg.id, msg);
  return [...byId.values()].sort(
    (a, b) => a.seq - b.seq || a.timestamp.localeCompare(b.timestamp),
  );
}

export function mergeDiscussionSummary(
  prev: DiscussionRoomSummary | undefined,
  incoming: DiscussionRoomSummary,
): DiscussionRoomSummary {
  if (!prev || prev.id !== incoming.id) return incoming;
  if (isStaleUpdate(prev, incoming)) return prev;
  return incoming;
}

export function upsertDiscussionSummary(
  list: DiscussionRoomSummary[],
  incoming: DiscussionRoomSummary,
): DiscussionRoomSummary[] {
  const existing = list.find((item) => item.id === incoming.id);
  const merged = mergeDiscussionSummary(existing, incoming);
  if (existing && merged === existing) return list;
  const next = list.filter((item) => item.id !== incoming.id);
  next.push(merged);
  return next.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function mergeDiscussionSummaryList(
  prevList: DiscussionRoomSummary[],
  incomingList: DiscussionRoomSummary[],
): DiscussionRoomSummary[] {
  const prevById = new Map(prevList.map((item) => [item.id, item]));
  return incomingList
    .map((item) => {
      const existing = prevById.get(item.id);
      if (
        existing &&
        normalizePath(existing.workspacePath) === normalizePath(item.workspacePath)
      ) {
        return mergeDiscussionSummary(existing, item);
      }
      return item;
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function mergeDiscussionRoom(
  prev: DiscussionRoom | null,
  incoming: DiscussionRoom,
): DiscussionRoom {
  if (!prev || prev.id !== incoming.id) return incoming;
  const prevRev = getDiscussionRevision(prev);
  const inRev = getDiscussionRevision(incoming);
  const stale =
    inRev < prevRev || (inRev === prevRev && incoming.updatedAt < prev.updatedAt);

  if (stale) {
    const merged = mergeDiscussionMessages(incoming.messages, prev.messages);
    if (merged.length === prev.messages.length) return prev;
    return {
      ...prev,
      messages: merged,
      messageCount: Math.max(prev.messageCount, merged.length),
    };
  }

  const merged = mergeDiscussionMessages(prev.messages, incoming.messages);
  return {
    ...incoming,
    messages: merged,
    messageCount: Math.max(incoming.messageCount, merged.length),
  };
}

export function mergeDiscussionSummaryIntoRoom(
  prev: DiscussionRoom | null,
  summary: DiscussionRoomSummary,
): DiscussionRoom | null {
  if (!prev || prev.id !== summary.id) return prev;
  const prevRev = getDiscussionRevision(prev);
  const inRev = getDiscussionRevision(summary);
  if (inRev < prevRev) return prev;
  if (inRev === prevRev && summary.updatedAt < prev.updatedAt) return prev;
  return {
    ...prev,
    ...summary,
    messages: prev.messages,
    messageCount: Math.max(summary.messageCount, prev.messages.length),
  };
}

export function mergeDiscussionMessageIntoRoom(
  prev: DiscussionRoom | null,
  msg: DiscussionMessage & { roomRevision?: number },
): DiscussionRoom | null {
  if (!prev || prev.id !== msg.roomId) return prev;
  if (msg.roomRevision !== undefined && msg.roomRevision < getDiscussionRevision(prev) &&
      prev.messages.some(m => m.id === msg.id)) return prev;
  const nextMessages = mergeDiscussionMessages(prev.messages, [msg]);
  const latest = nextMessages[nextMessages.length - 1];
  return {
    ...prev,
    messages: nextMessages,
    messageCount: Math.max(prev.messageCount, nextMessages.length),
    lastMessagePreview: latest
      ? latest.content.replace(/\s+/g, ' ').slice(0, 80)
      : prev.lastMessagePreview,
  };
}
