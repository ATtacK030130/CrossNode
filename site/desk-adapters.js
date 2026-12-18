// The published page uses the same presentation components as the desktop,
// with local demo data instead of the account store or a connection to a host.
import { createContext, useContext } from 'react';
import { Portrait } from './cards-3d.js';
import { t, members } from './i18n.js';

export const DemoSeat = createContext(null);
export function Avatar({ provider, state }) {
  const { open, frozen } = useContext(DemoSeat);
  const index = members.findIndex((member) => member.id === provider);
  const member = members[index];
  const portrait = (
    <Portrait
      member={member}
      frozen={frozen}
      state={state === 'completed' ? 'milestone-a' : 'working'}
    />
  );
  return member.motif ? (
    <button
      type="button"
      className="member-portrait"
      aria-label={t('查看 {0} 的档案卡', 'View {0} card', [member.name])}
      onClick={() => open(index)}
    >
      {portrait}
    </button>
  ) : (
    portrait
  );
}

// The strip gets its activity from the tour. It has no wall-clock idle timer.
export function useNow() {
  return 0;
}

const fixtures = {
  claude: {
    loading: false,
    data: {
      status: 'available',
      source: 'claude_auth_status',
      email: 'dev@linux-us.test',
      subscription: 'max',
    },
  },
  codex: {
    loading: false,
    data: {
      status: 'available',
      source: 'codex_account_read',
      email: 'dev@win-local.test',
      subscription: 'team',
      workspace_name: 'Studio',
    },
  },
};
const listeners = new Set();
export const claudeAccountSnapshots = {
  snapshot(id) {
    return fixtures[id];
  },
  subscribe(id, fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  async read(id) {
    const original = fixtures[id];
    if (original.loading) return;
    fixtures[id] = { ...original, loading: true };
    listeners.forEach((fn) => fn());
    await new Promise((resolve) => setTimeout(resolve, 520));
    fixtures[id] = original;
    listeners.forEach((fn) => fn());
  },
};
