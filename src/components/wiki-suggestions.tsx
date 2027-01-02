"use client";

import type { WikiAutocompleteState, WikiOption } from "./use-wiki-autocomplete";

/** 打 [[ 時跳出的筆記清單（編輯器和可編輯的預覽共用）；放在 relative 的容器裡，位置相對於 textarea */
export default function WikiSuggestions({
  state,
  choose,
  setIndex,
}: {
  state: WikiAutocompleteState | null;
  choose: (option: WikiOption) => void;
  setIndex: (index: number) => void;
}) {
  if (!state) return null;
  return (
    <ul
      role="listbox"
      aria-label="連結到筆記"
      style={{ top: state.top, left: Math.min(state.left, 9999) }}
      className="absolute z-10 w-72 max-w-[calc(100%-1rem)] overflow-hidden rounded-lg border border-stone-200 bg-surface py-1 text-sm shadow-lg"
    >
      {state.options.length === 0 ? (
        <li className="px-3 py-1.5 text-stone-400">輸入筆記標題…</li>
      ) : (
        state.options.map((o, i) => (
          <li
            key={o.id || `new-${o.title}`}
            role="option"
            aria-selected={i === state.index}
            // mousedown 先阻止 textarea 失焦，才點得到
            onMouseDown={(e) => {
              e.preventDefault();
              choose(o);
            }}
            onMouseEnter={() => setIndex(i)}
            className={`cursor-pointer truncate px-3 py-1.5 ${i === state.index ? "bg-brand-100 text-accent" : ""}`}
          >
            {o.isNew ? <>＋ 建立連結「{o.title}」</> : <>📄 {o.title}</>}
          </li>
        ))
      )}
    </ul>
  );
}
