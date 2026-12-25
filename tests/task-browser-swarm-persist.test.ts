import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultTaskBrowserPreference,
  followedTaskBrowserTool,
  isActiveSwarmStatus,
  parseTaskBrowserPreference,
  resolveInitialTaskBrowserState,
  shouldAutoOpenOverview,
  shouldAutoRestoreSwarmPanel,
  taskBrowserToolToSave,
  type TaskBrowserTool,
} from '../packages/workbench/src/lib-task-browser-pref.ts';

test('parseTaskBrowserPreference whitelists swarm and stays backward compatible', () => {
  const swarmPref = parseTaskBrowserPreference(
    JSON.stringify({ open: true, tool: 'swarm', width: 540, autoOpenSuppressed: false, manualTool: true }),
  );
  assert.deepEqual(swarmPref, {
    open: true,
    tool: 'swarm',
    hasSavedTool: true,
    autoOpenSuppressed: false,
    manualTool: true,
    selected: '',
    width: 540,
    revealed: [],
  });

  // Legacy preference without manualTool defaults manualTool to false
  const legacyOverview = parseTaskBrowserPreference(
    JSON.stringify({ open: true, tool: 'overview', width: 480 }),
  );
  assert.equal(legacyOverview.tool, 'overview');
  assert.equal(legacyOverview.hasSavedTool, true);
  assert.equal(legacyOverview.manualTool, false);
  assert.equal(legacyOverview.autoOpenSuppressed, false);

  // All known tools are accepted
  const allTools: TaskBrowserTool[] = [
    'overview',
    'terminal',
    'browser',
    'files',
    'changes',
    'side_questions',
    'swarm',
  ];
  for (const tool of allTools) {
    const parsed = parseTaskBrowserPreference(JSON.stringify({ tool, open: true }));
    assert.equal(parsed.tool, tool);
    assert.equal(parsed.hasSavedTool, true);
  }

  // Corrupt / non-object / unknown tool inputs fall back cleanly
  assert.deepEqual(parseTaskBrowserPreference(null), defaultTaskBrowserPreference());
  assert.deepEqual(parseTaskBrowserPreference('{bad json'), defaultTaskBrowserPreference());
  assert.deepEqual(parseTaskBrowserPreference('[]'), defaultTaskBrowserPreference());
  const unknown = parseTaskBrowserPreference(JSON.stringify({ tool: 'unknown_tool', open: true }));
  assert.equal(unknown.tool, 'browser');
  assert.equal(unknown.hasSavedTool, false);
  assert.equal(unknown.open, true);
});

test('a plugin panel stays open while another window shows the same conversation', () => {
  const plugin = JSON.stringify({ open: true, tool: 'plugin:later:main', manualTool: true });
  // Never restored on load, but a window already open follows it like any built-in panel.
  assert.equal(parseTaskBrowserPreference(plugin).hasSavedTool, false);
  assert.equal(followedTaskBrowserTool(plugin, false), 'plugin:later:main');
  assert.equal(followedTaskBrowserTool(JSON.stringify({ tool: 'files' }), false), 'files');
  assert.equal(followedTaskBrowserTool(null, false), 'browser');
  for (const tool of ['plugin:later:main', 'swarm', 'subagents'])
    assert.equal(followedTaskBrowserTool(JSON.stringify({ tool }), true), null, 'a detached viewer has no such panel');
  assert.equal(followedTaskBrowserTool(JSON.stringify({ tool: 'terminal' }), true), 'terminal');

  // A window that has just opened holds only a fallback, which must not replace the panel.
  const idle = { changed: false, showing: false, auto: false };
  assert.equal(taskBrowserToolToSave(plugin, 'browser', idle), 'plugin:later:main');
  assert.equal(taskBrowserToolToSave(JSON.stringify({ tool: 'overview' }), 'browser', idle), 'overview');
  assert.equal(taskBrowserToolToSave('{bad json', 'browser', idle), 'browser');
  assert.equal(taskBrowserToolToSave(null, 'browser', idle), 'browser');
  // What a window shows or switched to is saved.
  assert.equal(taskBrowserToolToSave(plugin, 'browser', { ...idle, showing: true }), 'browser');
  assert.equal(taskBrowserToolToSave(plugin, 'files', { ...idle, changed: true }), 'files');
});

test('an Overview that opens by itself stays in its own window, and a picked one is followed', () => {
  for (const tool of ['plugin:later:main', 'files', 'browser']) {
    const saved = JSON.stringify({ open: true, tool, width: 480 });
    assert.equal(taskBrowserToolToSave(saved, 'overview', { changed: true, showing: true, auto: true }), tool);
    // Another window dragging its divider rewrites the entry but picks nothing.
    assert.equal(followedTaskBrowserTool(JSON.stringify({ open: true, tool, width: 600 }), false, saved), null);
  }
  const files = JSON.stringify({ open: true, tool: 'files' });
  const picked = JSON.stringify({ open: true, tool: taskBrowserToolToSave(files, 'overview', { changed: true, showing: true, auto: false }) });
  assert.equal(followedTaskBrowserTool(picked, false, files), 'overview');
  assert.equal(followedTaskBrowserTool(files, false, picked), 'files');
  assert.equal(followedTaskBrowserTool(files, false, null), 'files');
});

test('Scenario 1: switching back to a Swarm conversation with Swarm open restores immediately with zero flicker', () => {
  const saved = parseTaskBrowserPreference(
    JSON.stringify({ open: true, tool: 'swarm', autoOpenSuppressed: false, manualTool: true }),
  );

  // Immediately opens Swarm on remount before swarmHost registers asynchronously
  const initial = resolveInitialTaskBrowserState({
    saved,
    initiallyOpen: false,
    viewer: false,
    hasChangesScope: true,
  });
  assert.deepEqual(initial, { open: true, tool: 'swarm' });

  // Overview auto-open must NOT steal the tab once overviewHost registers
  assert.equal(
    shouldAutoOpenOverview({
      viewer: false,
      initiallyOpen: false,
      canShowOverview: true,
      open: initial.open,
      autoOpenSuppressed: saved.autoOpenSuppressed,
      overviewDefaultOpen: true,
    }),
    false,
  );

  // Once swarmHost arrives, panel is already open on swarm (no redundant switch)
  assert.equal(
    shouldAutoRestoreSwarmPanel({
      viewer: false,
      initiallyOpen: false,
      swarmStatus: 'active',
      open: initial.open,
      tool: initial.tool,
      autoOpenSuppressed: saved.autoOpenSuppressed,
      manualTool: saved.manualTool,
    }),
    false,
  );

  // Even a completed/paused Swarm stays open on Swarm if the user left it open
  const completedInitial = resolveInitialTaskBrowserState({
    saved,
    initiallyOpen: false,
    viewer: false,
    hasChangesScope: true,
  });
  assert.deepEqual(completedInitial, { open: true, tool: 'swarm' });
});

test('Scenario 1 invariants: non-swarm/non-browser saved tools never auto-open; browser restores open; viewer/initiallyOpen keep browser fallback', () => {
  for (const tool of ['terminal', 'files', 'changes', 'overview', 'side_questions'] as const) {
    const saved = parseTaskBrowserPreference(JSON.stringify({ open: true, tool, manualTool: true }));
    const state = resolveInitialTaskBrowserState({
      saved,
      initiallyOpen: false,
      viewer: false,
      hasChangesScope: true,
    });
    assert.equal(state.open, false, `saved ${tool} must not auto-open on remount`);
  }

  // An explicitly saved open sidebar browser restores immediately on returning to the conversation.
  const openBrowserSaved = parseTaskBrowserPreference(
    JSON.stringify({ open: true, tool: 'browser', manualTool: true }),
  );
  assert.deepEqual(
    resolveInitialTaskBrowserState({
      saved: openBrowserSaved,
      initiallyOpen: false,
      viewer: false,
      hasChangesScope: true,
    }),
    { open: true, tool: 'browser' },
  );

  // A collapsed sidebar browser stays closed on return.
  const closedBrowserSaved = parseTaskBrowserPreference(
    JSON.stringify({ open: false, tool: 'browser', autoOpenSuppressed: true, manualTool: true }),
  );
  assert.deepEqual(
    resolveInitialTaskBrowserState({
      saved: closedBrowserSaved,
      initiallyOpen: false,
      viewer: false,
      hasChangesScope: true,
    }),
    { open: false, tool: 'browser' },
  );

  // An unknown/corrupt tool that falls back to `browser` (hasSavedTool: false) must NOT auto-open.
  const unknownToolSaved = parseTaskBrowserPreference(JSON.stringify({ open: true, tool: 'unknown_tool' }));
  assert.equal(unknownToolSaved.hasSavedTool, false);
  assert.deepEqual(
    resolveInitialTaskBrowserState({
      saved: unknownToolSaved,
      initiallyOpen: false,
      viewer: false,
      hasChangesScope: true,
    }),
    { open: false, tool: 'browser' },
  );

  // Detached viewer maps swarm -> browser because viewer has no conversation host
  const swarmSaved = parseTaskBrowserPreference(JSON.stringify({ open: true, tool: 'swarm' }));
  assert.deepEqual(
    resolveInitialTaskBrowserState({
      saved: swarmSaved,
      initiallyOpen: false,
      viewer: true,
      hasChangesScope: false,
    }),
    { open: true, tool: 'browser' },
  );

  // initiallyOpen always opens browser
  assert.deepEqual(
    resolveInitialTaskBrowserState({
      saved: swarmSaved,
      initiallyOpen: true,
      viewer: false,
      hasChangesScope: true,
    }),
    { open: true, tool: 'browser' },
  );
});

test('Scenario 2: manually closed Swarm panel stays closed on switch away and back', () => {
  const saved = parseTaskBrowserPreference(
    JSON.stringify({ open: false, tool: 'swarm', autoOpenSuppressed: true, manualTool: true }),
  );

  const initial = resolveInitialTaskBrowserState({
    saved,
    initiallyOpen: false,
    viewer: false,
    hasChangesScope: true,
  });
  assert.deepEqual(initial, { open: false, tool: 'swarm' });

  // Overview auto-open must respect per-conversation autoOpenSuppressed even on wide desktop
  assert.equal(
    shouldAutoOpenOverview({
      viewer: false,
      initiallyOpen: false,
      canShowOverview: true,
      open: initial.open,
      autoOpenSuppressed: saved.autoOpenSuppressed,
      overviewDefaultOpen: true,
    }),
    false,
  );

  // Active Swarm arriving asynchronously must NOT reopen a manually closed Swarm panel
  for (const status of ['active', 'needs_attention']) {
    assert.equal(
      shouldAutoRestoreSwarmPanel({
        viewer: false,
        initiallyOpen: false,
        swarmStatus: status,
        open: initial.open,
        tool: initial.tool,
        autoOpenSuppressed: saved.autoOpenSuppressed,
        manualTool: saved.manualTool,
      }),
      false,
    );
  }
});

test('Scenario 3: manual switch to another tool is respected, while legacy/auto-opened Overview upgrades to active Swarm', () => {
  // User manually selected Changes / Files / Terminal / Overview -> Swarm must NOT hijack
  for (const tool of ['changes', 'files', 'terminal', 'overview'] as const) {
    const saved = parseTaskBrowserPreference(
      JSON.stringify({ open: true, tool, autoOpenSuppressed: false, manualTool: true }),
    );
    const initial = resolveInitialTaskBrowserState({
      saved,
      initiallyOpen: false,
      viewer: false,
      hasChangesScope: true,
    });
    // Even if Overview auto-opened on desktop while returning to the conversation, manualTool remains true
    const currentTool: TaskBrowserTool = shouldAutoOpenOverview({
      viewer: false,
      initiallyOpen: false,
      canShowOverview: true,
      open: initial.open,
      autoOpenSuppressed: saved.autoOpenSuppressed,
      overviewDefaultOpen: true,
    })
      ? 'overview'
      : initial.tool;

    assert.equal(
      shouldAutoRestoreSwarmPanel({
        viewer: false,
        initiallyOpen: false,
        swarmStatus: 'active',
        open: true,
        tool: currentTool,
        autoOpenSuppressed: saved.autoOpenSuppressed,
        manualTool: saved.manualTool,
      }),
      false,
      `manual selection of ${tool} must not be hijacked by Swarm`,
    );
  }

  // Legacy bug preference `{ open: true, tool: 'overview' }` (no manualTool) or brand-new empty pref:
  // Active / needs_attention Swarm upgrades straight into the Swarm panel!
  for (const raw of [
    JSON.stringify({ open: true, tool: 'overview', autoOpenSuppressed: false }),
    JSON.stringify({ open: false, tool: 'browser', autoOpenSuppressed: false }),
    null,
  ]) {
    const saved = parseTaskBrowserPreference(raw);
    assert.equal(saved.manualTool, false);
    for (const status of ['active', 'needs_attention']) {
      assert.equal(isActiveSwarmStatus(status), true);
      assert.equal(
        shouldAutoRestoreSwarmPanel({
          viewer: false,
          initiallyOpen: false,
          swarmStatus: status,
          open: true,
          tool: 'overview',
          autoOpenSuppressed: saved.autoOpenSuppressed,
          manualTool: saved.manualTool,
        }),
        true,
      );
    }
    // Inactive Swarms (paused / completed / cancelled / failed) do NOT auto-takeover Overview
    for (const status of ['paused', 'completed', 'cancelled', 'failed', null, undefined]) {
      assert.equal(isActiveSwarmStatus(status), false);
      assert.equal(
        shouldAutoRestoreSwarmPanel({
          viewer: false,
          initiallyOpen: false,
          swarmStatus: status,
          open: true,
          tool: 'overview',
          autoOpenSuppressed: saved.autoOpenSuppressed,
          manualTool: saved.manualTool,
        }),
        false,
      );
    }
  }
});

test('Scenario 4: non-Swarm conversation keeps existing desktop Overview auto-open behavior', () => {
  const saved = parseTaskBrowserPreference(null);
  const initial = resolveInitialTaskBrowserState({
    saved,
    initiallyOpen: false,
    viewer: false,
    hasChangesScope: true,
  });
  assert.deepEqual(initial, { open: false, tool: 'browser' });

  assert.equal(
    shouldAutoOpenOverview({
      viewer: false,
      initiallyOpen: false,
      canShowOverview: true,
      open: initial.open,
      autoOpenSuppressed: saved.autoOpenSuppressed,
      overviewDefaultOpen: true,
    }),
    true,
  );

  assert.equal(
    shouldAutoOpenOverview({
      viewer: false,
      initiallyOpen: false,
      canShowOverview: true,
      open: initial.open,
      autoOpenSuppressed: saved.autoOpenSuppressed,
      overviewDefaultOpen: false,
    }),
    false,
  );

  // A brand-new conversation waits for its first message before the Overview pops out.
  assert.equal(
    shouldAutoOpenOverview({
      viewer: false,
      initiallyOpen: false,
      canShowOverview: true,
      open: initial.open,
      autoOpenSuppressed: saved.autoOpenSuppressed,
      overviewDefaultOpen: true,
      started: false,
    }),
    false,
  );
  assert.equal(
    shouldAutoOpenOverview({
      viewer: false,
      initiallyOpen: false,
      canShowOverview: true,
      open: initial.open,
      autoOpenSuppressed: saved.autoOpenSuppressed,
      overviewDefaultOpen: true,
      started: true,
    }),
    true,
  );

  assert.equal(
    shouldAutoRestoreSwarmPanel({
      viewer: false,
      initiallyOpen: false,
      swarmStatus: null,
      open: true,
      tool: 'overview',
      autoOpenSuppressed: false,
      manualTool: false,
    }),
    false,
  );
});

test('End-to-end remount simulation: A (Swarm) -> B (normal) -> A preserves open, closed, reopened, and legacy states', () => {
  const storage = new Map<string, string>();
  const keyA = 'crossnode.task-browser.v1.proj.conversation.convA';
  const keyB = 'crossnode.task-browser.v1.proj.conversation.convB';

  function mountWorkspace(key: string, swarmStatus: string | null, overviewDefaultOpen = true) {
    const saved = parseTaskBrowserPreference(storage.get(key));
    const initial = resolveInitialTaskBrowserState({
      saved,
      initiallyOpen: false,
      viewer: false,
      hasChangesScope: true,
    });
    let open = initial.open;
    let tool: TaskBrowserTool = initial.tool;
    let autoOpenSuppressed = saved.autoOpenSuppressed;
    let manualTool = saved.manualTool;

    const persist = () => {
      storage.set(
        key,
        JSON.stringify({
          ...parseTaskBrowserPreference(storage.get(key)),
          open,
          tool,
          autoOpenSuppressed,
          manualTool,
        }),
      );
    };
    persist();

    // Sync overviewHost registration
    if (
      shouldAutoOpenOverview({
        viewer: false,
        initiallyOpen: false,
        canShowOverview: true,
        open,
        autoOpenSuppressed,
        overviewDefaultOpen,
      })
    ) {
      tool = 'overview';
      open = true;
      persist();
    }

    // Async swarmHost registration (~10-50ms later)
    if (
      swarmStatus &&
      shouldAutoRestoreSwarmPanel({
        viewer: false,
        initiallyOpen: false,
        swarmStatus,
        open,
        tool,
        autoOpenSuppressed,
        manualTool,
      })
    ) {
      tool = 'swarm';
      open = true;
      persist();
    }

    return {
      get state() {
        return { open, tool, autoOpenSuppressed, manualTool };
      },
      selectTool(next: TaskBrowserTool, show = true) {
        tool = next;
        manualTool = true;
        if ((next === 'swarm' || next === 'overview') && show) autoOpenSuppressed = false;
        if (show) open = true;
        persist();
      },
      collapsePanel() {
        autoOpenSuppressed = true;
        open = false;
        persist();
      },
    };
  }

  // 1. User opens Swarm in convA, switches to convB, returns to convA -> immediately Swarm open
  const a1 = mountWorkspace(keyA, 'active');
  a1.selectTool('swarm', true);
  assert.deepEqual(a1.state, { open: true, tool: 'swarm', autoOpenSuppressed: false, manualTool: true });

  const b1 = mountWorkspace(keyB, null);
  assert.deepEqual(b1.state, { open: true, tool: 'overview', autoOpenSuppressed: false, manualTool: false });

  const a2 = mountWorkspace(keyA, 'active');
  assert.deepEqual(a2.state, { open: true, tool: 'swarm', autoOpenSuppressed: false, manualTool: true });

  // 2. User closes Swarm in convA, switches to convB, returns to convA -> stays closed
  a2.collapsePanel();
  mountWorkspace(keyB, null);
  const a3 = mountWorkspace(keyA, 'active');
  assert.deepEqual(a3.state, { open: false, tool: 'swarm', autoOpenSuppressed: true, manualTool: true });

  // 3. User reopens Swarm in convA -> clears suppression -> returns to convA open on Swarm
  a3.selectTool('swarm', true);
  mountWorkspace(keyB, null);
  const a4 = mountWorkspace(keyA, 'active');
  assert.deepEqual(a4.state, { open: true, tool: 'swarm', autoOpenSuppressed: false, manualTool: true });

  // 4. User manually switches to Overview in convA -> returning to convA respects Overview
  a4.selectTool('overview', true);
  mountWorkspace(keyB, null);
  const a5 = mountWorkspace(keyA, 'active');
  assert.deepEqual(a5.state, { open: true, tool: 'overview', autoOpenSuppressed: false, manualTool: true });

  // 5. Legacy broken localStorage `{ open: true, tool: 'overview' }` auto-heals into Swarm on return
  storage.set(keyA, JSON.stringify({ open: true, tool: 'overview', autoOpenSuppressed: false }));
  const a6 = mountWorkspace(keyA, 'needs_attention');
  assert.deepEqual(a6.state, { open: true, tool: 'swarm', autoOpenSuppressed: false, manualTool: false });

  // 6. Sidebar browser open in convA -> switch to convB -> return to convA stays open on browser (not collapsed / not stolen by Overview)
  const keyBrowser = 'crossnode.task-browser.v1.proj.conversation.convBrowser';
  const br1 = mountWorkspace(keyBrowser, null);
  br1.selectTool('browser', true);
  assert.deepEqual(br1.state, { open: true, tool: 'browser', autoOpenSuppressed: false, manualTool: true });
  mountWorkspace(keyB, null);
  const br2 = mountWorkspace(keyBrowser, null);
  assert.deepEqual(br2.state, { open: true, tool: 'browser', autoOpenSuppressed: false, manualTool: true });

  // Collapsing the browser stays collapsed on switch away and back; reopening stays open again.
  br2.collapsePanel();
  mountWorkspace(keyB, null);
  const br3 = mountWorkspace(keyBrowser, null);
  assert.deepEqual(br3.state, { open: false, tool: 'browser', autoOpenSuppressed: true, manualTool: true });
  br3.selectTool('browser', true);
  mountWorkspace(keyB, null);
  const br4 = mountWorkspace(keyBrowser, null);
  assert.deepEqual(br4.state, { open: true, tool: 'browser', autoOpenSuppressed: true, manualTool: true });
});
