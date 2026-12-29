import React, { useState } from 'react';
import { ToolTrace } from '../types';

const TOOL_LABELS: Record<string, string> = {
  search_restaurants: 'Finding nearby restaurants',
  get_menu: 'Checking restaurant menus',
  add_to_cart: 'Adding your dish',
  view_cart: 'Reviewing your basket',
  preview_order: 'Preparing your order preview',
  place_order: 'Placing your order',
  track_order: 'Checking order status',
  cancel_order: 'Updating your order',
};

export const ToolTraceCard: React.FC<{ tool: ToolTrace }> = ({ tool }) => {
  const [expanded, setExpanded] = useState(false);
  const label = TOOL_LABELS[tool.name] || 'Checking food options';
  const statusLabel =
    tool.status === 'running' ? 'In progress' : tool.status === 'error' ? 'Needs attention' : 'Done';

  return (
    <div className="my-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between px-3 py-2 text-left font-mono text-slate-700 hover:bg-slate-100"
      >
        <span className="flex items-center gap-2">
          <span
            className={`h-2 w-2 rounded-full ${
              tool.status === 'running'
                ? 'animate-pulse bg-amber-500'
                : tool.status === 'error'
                ? 'bg-red-500'
                : 'bg-emerald-500'
            }`}
          />
          <span className="font-sans font-semibold text-slate-900">{label}</span>
        </span>
        <span className="text-[11px] text-slate-500">{statusLabel} · {expanded ? 'Hide details' : 'Details'}</span>
      </button>

      {expanded && (
        <div className="space-y-2 border-t border-slate-200 bg-white p-2.5 font-mono text-[11px]">
          <div>
            <div className="font-semibold text-slate-500">Arguments:</div>
            <pre className="overflow-x-auto text-slate-800">
              {JSON.stringify(tool.args, null, 2)}
            </pre>
          </div>
          {tool.result !== undefined && (
            <div>
              <div className="font-semibold text-slate-500">Sanitized Result:</div>
              <pre className="max-h-40 overflow-auto text-slate-800">
                {JSON.stringify(tool.result, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
