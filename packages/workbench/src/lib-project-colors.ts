import { useEffect, useMemo } from 'react';

type Tone = [string, string];
const STORAGE_KEY = 'crossnode.project-avatar-colors.v1';
const tones: Tone[] = [
  ['#3f8a7e', '#2d6a60'], ['#e0603c', '#b4472a'],
  ['#8b5ba4', '#6a4181'], ['#e3a53b', '#ad7a1d'],
  ['#5f8d48', '#466f37'], ['#c98257', '#9f633d'],
  ['#c25c80', '#963e60'], ['#6385ac', '#476484'],
  ['#a16a48', '#7d4d31'], ['#8c8b3f', '#68682c'],
  ['#a85a51', '#7c3f39'], ['#5d8c9d', '#426a79'],
];

function readAssignments(): Record<string, number> {
  const result: Record<string, number> = Object.create(null);
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
    const used = new Set<number>();
    for (const [id, index] of Object.entries(value)) {
      if (typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 && index < 100000 && !used.has(index)) {
        result[id] = index;
        used.add(index);
      }
    }
  } catch { /* Storage may be unavailable; colors remain stable while the list is unchanged. */ }
  return result;
}

function tone(index: number): Tone {
  if (index < tones.length) return tones[index];
  const hue = Math.round(((index - tones.length) * 137.508 + 17) % 360);
  return [`hsl(${hue} 48% 53%)`, `hsl(${hue} 48% 36%)`];
}

/** Keep a project's color when the project is renamed, reordered, or reopened. */
export function useProjectColors(projects: ReadonlyArray<{ id: string }>): Record<string, Tone> {
  const ids = JSON.stringify([...new Set(projects.map(project => project.id))].sort());
  const assignments = useMemo(() => {
    const result = readAssignments();
    const used = new Set(Object.values(result));
    for (const id of JSON.parse(ids) as string[]) {
      if (Object.hasOwn(result, id)) continue;
      let index = 0;
      while (used.has(index)) index++;
      result[id] = index;
      used.add(index);
    }
    return result;
  }, [ids]);
  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(assignments)); } catch { /* Optional persistence. */ }
  }, [assignments]);
  return Object.fromEntries(Object.entries(assignments).map(([id, index]) => [id, tone(index)]));
}
