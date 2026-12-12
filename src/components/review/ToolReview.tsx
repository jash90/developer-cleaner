import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { ToolTarget } from '../../hooks/useToolInventory';
import { shortenHome } from '../../utils/categories';
import { formatSize } from '../../utils/formatSize';

export function ToolReview({ item, project, confirmed, onConfirm, onUntick }: {
  item: ToolTarget;
  project: string | null;
  confirmed: boolean;
  onConfirm: (checked: boolean) => void;
  onUntick: () => void;
}) {
  const [previewed, setPreviewed] = useState(false);
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);

  async function preview() {
    setBusy(true);
    onConfirm(false);
    setPreviewed(false);
    setOutput('');
    try {
      const result = await invoke<string>('tool_action', {
        group: item.group, id: item.id, project, preview: true,
      });
      setOutput(result || 'Preview complete.');
      setPreviewed(true);
    } catch (error) {
      setOutput(String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-2 py-4 border-b border-slate-200 break-words">
      <label className="flex items-start gap-2 font-semibold">
        <input type="checkbox" checked onChange={onUntick} disabled={busy} className="mt-1" />
        <span className="flex-1 min-w-0">{item.label}</span>
        {item.bytes !== null && <span className="text-xs font-normal">{formatSize(item.bytes)} on disk</span>}
      </label>
      {item.path && <p className="font-mono text-xs break-all">{shortenHome(item.path)}</p>}
      <p className="text-amber-800">{item.note}</p>
      {(item.group === 'android' || item.group === 'rust') && <p>Check CI and projects outside the scanned folders.</p>}
      {item.preview && <button className="block text-left text-blue-700 break-all" type="button"
        disabled={busy} onClick={() => void preview()}>{busy ? 'Inspecting…' : 'Preview · ' + item.preview}</button>}
      {output && <pre role="status" className="whitespace-pre-wrap break-all text-xs max-h-40 overflow-auto">{output}</pre>}
      <code className="block break-all text-xs">{item.action}</code>
      <label className="flex gap-2">
        <input type="checkbox" checked={confirmed} disabled={busy || (!!item.preview && !previewed)}
          onChange={event => onConfirm(event.target.checked)} />
        {item.preview && !previewed ? 'Run the preview first' : 'I checked the scope and stopped affected processes'}
      </label>
    </section>
  );
}
