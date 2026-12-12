import type { ToolTarget } from '../hooks/useToolInventory';
import type { Suggestion } from './suggestions';

export function overlaps(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
}

// Never present an uninstall, simulator or symbol deletion as routine cleanup.
// Keep one suggestion per tool group so individual pods cannot fill the list.
export function toolSuggestions(rows: ToolTarget[]): Suggestion[] {
  const seen = new Set<string>();
  const suggestions: Suggestion[] = [];
  for (const row of rows) {
    if (!row.action || !row.bytes || seen.has(row.group)) continue;
    if (!/^(Xcode · |CocoaPods |Cargo downloads · |SwiftPM · |Go · (Build cache|Test results)|pip downloads|Conda archives|NuGet · http-cache)/.test(row.label)) continue;
    seen.add(row.group);
    suggestions.push({
      id: `tool-${row.id}`, category: 'tools', title: row.label,
      why: row.note, size: row.bytes, isEstimate: false, count: 1,
      action: { type: 'tool', id: row.id },
    });
  }
  return suggestions;
}

export function toolConflict(items: ToolTarget[], paths: string[]): string | null {
  const seen = [...paths];
  for (const item of items) {
    if (seen.some(path => overlaps(path, item.path))) {
      return `${item.label} overlaps another selected location. Untick one before removing.`;
    }
    seen.push(item.path);
  }
  return null;
}
