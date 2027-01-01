"use client";

import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import Markdown from "./markdown";

type Range = { start: number; end: number; added: boolean };

/** 把編輯中、又留空的區塊拿掉，前後內容用一個空行接起來 */
function dropEmptyBlock(content: string, { start, end }: Range) {
  const before = content.slice(0, start).replace(/\s+$/, "");
  const after = content.slice(end).replace(/^\s+/, "");
  return before && after ? `${before}\n\n${after}` : before + after;
}

/**
 * 可以直接編輯的預覽：點一下段落、標題、清單等區塊，那個區塊就變成輸入框（顯示它的 Markdown），
 * 其他部分照常顯示；點別處或按 Esc 就回到預覽。打字時內容直接更新（照常自動儲存）。
 */
export default function EditablePreview({
  content,
  onChange,
  links,
  onToggleTask,
}: {
  content: string;
  onChange: (next: string) => void;
  links?: Record<string, string>;
  onToggleTask?: (line: number, checked: boolean) => void;
}) {
  const [editing, setEditing] = useState<Range | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 輸入框高度跟著內容長
  useLayoutEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${ta.scrollHeight + 2}px`;
  });

  // 每次打開區塊時同步聚焦、游標放最後（不能等下一個 frame，否則期間按的鍵會落空）
  const [opened, setOpened] = useState(0);
  useLayoutEffect(() => {
    const ta = textareaRef.current;
    if (!opened || !ta) return;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }, [opened]);

  const open = (start: number, end: number, added = false) => {
    setEditing({ start, end, added });
    setOpened((n) => n + 1);
  };

  const close = () => {
    if (!editing) return;
    // 區塊被清空（或新增的段落什麼都沒打）就整個拿掉
    if (!content.slice(editing.start, editing.end).trim()) {
      const next = dropEmptyBlock(content, editing);
      if (next !== content) onChange(next);
    }
    setEditing(null);
  };

  /** 在最後面新增一段 */
  const addBlock = () => {
    const base = content.replace(/\s+$/, "");
    const next = base ? `${base}\n\n` : "";
    if (next !== content) onChange(next);
    open(next.length, next.length, true);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // 注音、拼音選字中
    if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      close();
    }
  };

  if (!editing) {
    return (
      <>
        {content.trim() ? (
          <Markdown links={links} onToggleTask={onToggleTask} onEditBlock={(s, e) => open(s, e)}>
            {content}
          </Markdown>
        ) : (
          <button onClick={addBlock} className="text-stone-400 hover:text-accent">
            （空白筆記，點這裡開始寫）
          </button>
        )}
        {content.trim() && (
          <button
            onClick={addBlock}
            className="mt-4 rounded-md px-2 py-1 text-sm text-stone-400 hover:bg-stone-100 hover:text-accent"
          >
            ＋ 新增段落
          </button>
        )}
      </>
    );
  }

  const before = content.slice(0, editing.start);
  const block = content.slice(editing.start, editing.end);
  const after = content.slice(editing.end);

  return (
    <>
      {before.trim() && (
        <Markdown links={links} onToggleTask={onToggleTask} onEditBlock={(s, e) => open(s, e)}>
          {before}
        </Markdown>
      )}
      <textarea
        ref={textareaRef}
        value={block}
        onChange={(e) => {
          const value = e.target.value;
          setEditing({ ...editing, end: editing.start + value.length });
          onChange(before + value + after);
        }}
        onKeyDown={onKeyDown}
        onBlur={close}
        aria-label="編輯這個區塊（Markdown）"
        placeholder="輸入內容（支援 Markdown）… 按 Esc 或點其他地方完成"
        rows={1}
        className="my-3 block w-full resize-none overflow-hidden rounded-lg border border-brand-500 bg-surface px-3 py-2 font-mono text-sm leading-relaxed outline-none"
      />
      {after.trim() && (
        <Markdown
          links={links}
          onToggleTask={onToggleTask}
          onEditBlock={(s, e) => open(s, e)}
          sourceOffset={editing.end}
          lineOffset={(before + block).split("\n").length - 1}
        >
          {after}
        </Markdown>
      )}
    </>
  );
}
