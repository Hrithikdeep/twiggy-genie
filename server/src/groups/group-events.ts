// Live updates for group order pages, in this process. A change only says
// "group X is now at version N". Each page then fetches its own view with its
// own login, so nobody is ever pushed data they may not see.
export type GroupListener = {
  memberId: number | null; // null = the host's page
  changed: (version: number) => void;
  removed: () => void; // this person was removed: the page must stop
};

const listeners = new Map<string, Set<GroupListener>>();

export function subscribeToGroup(groupId: string, listener: GroupListener): () => void {
  let set = listeners.get(groupId);
  if (!set) {
    set = new Set();
    listeners.set(groupId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(groupId);
  };
}

// Open pages of one person in one group (memberId null = the host).
export function groupStreamCount(groupId: string, memberId: number | null): number {
  return [...(listeners.get(groupId) ?? [])].filter((listener) => listener.memberId === memberId).length;
}

export function hasGroupListeners(): boolean {
  return listeners.size > 0;
}

// Call only AFTER the change was committed.
export function publishGroup(groupId: string, version: number): void {
  for (const listener of [...(listeners.get(groupId) ?? [])]) listener.changed(version);
}

// A removed person's open pages are told, then closed.
export function closeMemberStreams(groupId: string, memberId: number): void {
  for (const listener of [...(listeners.get(groupId) ?? [])]) {
    if (listener.memberId === memberId) listener.removed();
  }
}
