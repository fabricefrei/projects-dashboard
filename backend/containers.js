// Reads what collector.js wrote. An old file says nothing about now, so it counts as no answer.
import { readFileSync } from 'node:fs';

export function readContainers(file, maxAge = 90_000) {
  if (!file) return null;
  try {
    const { at, stacks } = JSON.parse(readFileSync(file, 'utf8'));
    return Date.now() - at < maxAge ? stacks : null;
  } catch { return null; }
}
