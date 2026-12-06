import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureFolderExpanded,
  isFolderExpanded,
  toggleFolderExpanded,
} from '../packages/workbench/src/lib-conversation-tree.ts';

test('opening a project persists its expanded state so switching to another project keeps it open', () => {
  // Fresh restart: current project A is not yet stored in localStorage.
  let stored: Record<string, boolean> = {};
  assert.equal(isFolderExpanded(stored, 'proj-a', 'proj-a'), true);

  // Mounting ConversationsView for proj-a persists proj-a as explicitly expanded.
  stored = ensureFolderExpanded(stored, 'proj-a');
  assert.equal(stored['proj-a'], true);

  // User expands proj-b and clicks a conversation in proj-b, switching currentProjectId to proj-b.
  stored = toggleFolderExpanded(stored, 'proj-b', 'proj-a');
  assert.equal(stored['proj-b'], true);
  stored = ensureFolderExpanded(stored, 'proj-b');

  // Switching currentProjectId to proj-b must NOT collapse proj-a.
  assert.equal(isFolderExpanded(stored, 'proj-a', 'proj-b'), true);
  assert.equal(isFolderExpanded(stored, 'proj-b', 'proj-b'), true);
});

test('user-collapsed folder stays collapsed until explicitly toggled or revisited', () => {
  let stored = ensureFolderExpanded({}, 'proj-a');
  stored = toggleFolderExpanded(stored, 'proj-a', 'proj-a');
  assert.equal(stored['proj-a'], false);
  assert.equal(isFolderExpanded(stored, 'proj-a', 'proj-a'), false);
  assert.equal(isFolderExpanded(stored, 'proj-a', 'proj-b'), false);

  // Switching back to proj-a re-expands it.
  stored = ensureFolderExpanded(stored, 'proj-a');
  assert.equal(isFolderExpanded(stored, 'proj-a', 'proj-a'), true);
});
