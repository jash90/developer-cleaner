import { useState } from 'react';
import { groups, toolGroups, type Group, type ToolInventory } from '../../hooks/useToolInventory';
import { CATEGORIES, shortenHome } from '../../utils/categories';
import { formatSize } from '../../utils/formatSize';
import { Checkbox } from '../ui';
import { PageHeader } from './PageHeader';

export function ToolsPage({ tools, disabled }: { tools: ToolInventory; disabled: boolean }) {
  const [filter, setFilter] = useState<Group | ''>('');
  const items = tools.rows.filter(item => !filter || item.group === filter);
  return (
    <>
      <PageHeader title={CATEGORIES.tools.label} color={CATEGORIES.tools.color}
        total={null} description="Sizes show space on disk. Tools may keep shared files or move items to Trash. Check the commands in Review and Remove."
        controls={<select aria-label="Tool group" className="p-2 rounded-md border border-slate-200 bg-white"
          value={filter} onChange={event => setFilter(event.target.value as Group | '')}>
          <option value="">All groups ({tools.rows.length})</option>
          {groups.map(key => <option key={key} value={key}>{toolGroups[key]} ({tools.results[key]?.items.length ?? '…'})</option>)}
        </select>} />
      <div className="flex-1 overflow-auto bg-white px-6">
        {tools.pending > 0 && <p role="status" className="py-2">Scanning tools · {groups.length - tools.pending}/{groups.length}</p>}
        {tools.errors.map(key => <p key={key} className="py-2 text-amber-800 break-words">
          {toolGroups[key]} · {tools.results[key]?.error} <button disabled={disabled} className="underline" onClick={() => tools.refresh(key)}>Retry</button>
        </p>)}
        {!tools.pending && !items.length && <p className="py-5">No tools detected in this group.</p>}
        {items.map(item => (
          <div key={item.id} className="flex gap-3 items-start border-b border-slate-100 py-3">
            <Checkbox label={'Select ' + item.label} checked={tools.selectedIds.has(item.id)}
              disabled={disabled || !item.action} onChange={() => tools.toggle(item.id)} />
            <div className="flex-1 min-w-0">
              <strong className="break-all">{item.label}</strong>
              <span className="ml-3 text-xs text-slate-500">{toolGroups[item.group]}</span>
              {item.path && <p className="break-all text-xs text-slate-500">{shortenHome(item.path)}</p>}
              <p className="mt-1 text-slate-600">{item.note}</p>
            </div>
            {!item.action && <span className="text-slate-500">Info only</span>}
            <span className="tabular-nums text-right w-24">{item.bytes === null ? '—' : formatSize(item.bytes)}</span>
          </div>
        ))}
      </div>
    </>
  );
}
