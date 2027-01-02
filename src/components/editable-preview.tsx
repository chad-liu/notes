"use client";

import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { flushSync } from "react-dom";
import Markdown from "./markdown";
import { useAttachmentUpload } from "./use-attachment-upload";
import { useWikiAutocomplete } from "./use-wiki-autocomplete";
import WikiSuggestions from "./wiki-suggestions";

type Range = { start: number; end: number; added: boolean };

/** 把編輯中、又留空的區塊拿掉，前後內容用一個空行接起來 */
function dropEmptyBlock(content: string, { start, end }: Range) {
  const before = content.slice(0, start).replace(/\s+$/, "");
  const after = content.slice(end).replace(/^\s+/, "");
  return before && after ? `${before}\n\n${after}` : before + after;
}

/** 前後空一行，讓附件自成一段 */
function padBlock(before: string, text: string, after: string) {
  const prefix = !before || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const suffix = !after || after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
  return { head: before + prefix + text + suffix, tail: after, prefix, suffix };
}

const filesFrom = (list: FileList | null | undefined) => Array.from(list ?? []);
/** 跟 Markdown 一樣：點這些元素不會進入編輯 */
const INTERACTIVE = "a, button, input, textarea, select, label, iframe, summary, video, audio";

/**
 * 可以直接編輯的預覽：點一下段落、標題、清單等區塊，那個區塊就變成輸入框（顯示它的 Markdown），
 * 其他部分照常顯示；點別處或按 Esc 就回到預覽。打字時內容直接更新（照常自動儲存）。
 * 輸入框裡打 [[ 會跳出筆記清單；圖片和檔案可以貼上或拖曳進來（沒在編輯時拖進預覽就加在最後面）。
 */
export default function EditablePreview({
  content,
  onChange,
  links,
  onToggleTask,
  noteId,
  userId,
}: {
  content: string;
  onChange: (next: string) => void;
  links?: Record<string, string>;
  onToggleTask?: (line: number, checked: boolean) => void;
  noteId: string;
  userId: string;
}) {
  const [editing, setEditing] = useState<Range | null>(null);
  const [dragging, setDragging] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // 插入佔位文字時補的換行；上傳失敗時連同它們一起拿掉，內容恢復原狀
  const padding = useRef(new Map<string, { prefix: string; suffix: string }>());

  // 上傳和自動完成是非同步的，用 ref 取得最新的內容與編輯範圍
  const latest = useRef({ content, editing });
  useLayoutEffect(() => {
    latest.current = { content, editing };
  });

  /** 換掉編輯中區塊的內容（同步更新範圍，呼叫端可以立刻放游標） */
  const setBlock = useCallback(
    (next: string) => {
      const { content: full, editing: range } = latest.current;
      if (!range) return;
      const updated = full.slice(0, range.start) + next + full.slice(range.end);
      const nextRange = { ...range, end: range.start + next.length };
      latest.current = { content: updated, editing: nextRange };
      setEditing(nextRange);
      onChange(updated);
    },
    [onChange],
  );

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

  const wiki = useWikiAutocomplete({
    textareaRef,
    noteId,
    getContent: () => {
      const { content: full, editing: range } = latest.current;
      return range ? full.slice(range.start, range.end) : "";
    },
    setContent: setBlock,
  });

  /** 上傳的佔位文字：編輯中就插在游標位置，否則加在最後面 */
  const insertText = useCallback(
    (text: string) => {
      const { content: full, editing: range } = latest.current;
      const ta = textareaRef.current;
      if (range && ta) {
        const block = full.slice(range.start, range.end);
        const { head, tail, prefix, suffix } = padBlock(
          block.slice(0, ta.selectionEnd),
          text,
          block.slice(ta.selectionEnd),
        );
        padding.current.set(text, { prefix, suffix });
        flushSync(() => setBlock(head + tail));
        ta.setSelectionRange(head.length, head.length);
        return;
      }
      const base = full.replace(/\s+$/, "");
      padding.current.set(text, { prefix: base ? "\n\n" : "", suffix: "" });
      const next = (base ? `${base}\n\n` : "") + text;
      latest.current = { content: next, editing: range };
      onChange(next);
    },
    [onChange, setBlock],
  );

  /** 上傳完成：佔位文字換成連結，並依位置調整編輯中區塊的範圍與游標 */
  const replaceText = useCallback(
    (from: string, to: string) => {
      const { content: full, editing: range } = latest.current;
      const pad = padding.current.get(from);
      padding.current.delete(from);
      let at = full.indexOf(from);
      if (at < 0) return;
      let end = at + from.length;
      if (!to && pad) {
        // 上傳失敗：連同插入時補的換行一起拿掉
        if (full.slice(at - pad.prefix.length, at) === pad.prefix) at -= pad.prefix.length;
        if (full.slice(end, end + pad.suffix.length) === pad.suffix) end += pad.suffix.length;
      }
      const updated = full.slice(0, at) + to + full.slice(end);
      const delta = updated.length - full.length;

      let nextRange = range;
      if (range) {
        if (end <= range.start) nextRange = { ...range, start: range.start + delta, end: range.end + delta };
        else if (at >= range.start && at < range.end)
          nextRange = { ...range, end: end <= range.end ? range.end + delta : at + to.length };
        else if (at < range.start) nextRange = null; // 跨到區塊裡（不太可能），直接結束編輯
      }
      const ta = textareaRef.current;
      const caret = ta && range && nextRange ? ta.selectionEnd : null;
      latest.current = { content: updated, editing: nextRange };
      flushSync(() => {
        setEditing(nextRange);
        onChange(updated);
      });
      // 佔位文字在游標前面時，游標跟著移動
      if (ta && caret !== null && nextRange) {
        const pos = range!.start + caret > at ? Math.max(0, caret + delta) : caret;
        ta.setSelectionRange(pos, pos);
      }
    },
    [onChange],
  );

  const attachments = useAttachmentUpload({
    userId,
    noteId,
    getContent: () => latest.current.content,
    setContent: onChange,
    textareaRef,
    insertText,
    replaceText,
  });

  const open = (start: number, end: number, added = false) => {
    wiki.close();
    // 直接從另一個區塊切換過來：原本的區塊留空就拿掉，後面的位置跟著移動
    if (editing && !content.slice(editing.start, editing.end).trim()) {
      const next = dropEmptyBlock(content, editing);
      if (start >= editing.end) {
        const delta = next.length - content.length;
        start += delta;
        end += delta;
      }
      if (next !== content) onChange(next);
      latest.current = { content: next, editing: { start, end, added } };
    } else latest.current = { content, editing: { start, end, added } };
    setEditing({ start, end, added });
    setOpened((n) => n + 1);
  };

  const close = () => {
    wiki.close();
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
    if (wiki.onKeyDown(e)) return; // 筆記清單打開時，方向鍵、Enter、Esc 給清單用
    if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      close();
    }
  };

  const dropHandlers = {
    // 編輯中點另一個區塊：不讓輸入框先失焦（失焦會收起輸入框、版面往上移，點擊就落空），交給 click 直接切換
    onMouseDown: (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!editing || target.closest(INTERACTIVE) || !target.closest("[data-source-start]")) return;
      e.preventDefault();
    },
    onDragOver: (e: DragEvent) => {
      if (e.dataTransfer.types.includes("Files")) {
        e.preventDefault();
        setDragging(true);
      }
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      setDragging(false);
      const files = filesFrom(e.dataTransfer.files);
      if (files.length) {
        e.preventDefault();
        void attachments.upload(files);
      }
    },
  };

  const status = (attachments.uploading > 0 || attachments.error) && (
    <p
      role={attachments.error ? "alert" : "status"}
      className={`mb-3 flex items-center gap-2 rounded-lg px-3 py-2 text-sm ${
        attachments.error ? "bg-red-50 text-red-600" : "bg-stone-100 text-stone-500"
      }`}
    >
      {attachments.error ?? `上傳中（${attachments.uploading}）…`}
      {attachments.error && (
        <button onClick={attachments.clearError} className="ml-auto" aria-label="關閉">
          ✕
        </button>
      )}
    </p>
  );

  const wrapperClass = `min-h-full rounded-lg ${dragging ? "ring-4 ring-brand-100" : ""}`;

  if (!editing) {
    return (
      <div {...dropHandlers} className={wrapperClass}>
        {status}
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
      </div>
    );
  }

  const before = content.slice(0, editing.start);
  const block = content.slice(editing.start, editing.end);
  const after = content.slice(editing.end);

  return (
    <div {...dropHandlers} className={wrapperClass}>
      {status}
      {before.trim() && (
        <Markdown links={links} onToggleTask={onToggleTask} onEditBlock={(s, e) => open(s, e)}>
          {before}
        </Markdown>
      )}
      <div className="relative my-3">
        <textarea
          ref={textareaRef}
          value={block}
          onChange={(e) => {
            setBlock(e.target.value);
            wiki.update();
          }}
          onKeyDown={onKeyDown}
          onKeyUp={(e) => {
            if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) wiki.update();
          }}
          onClick={() => wiki.update()}
          onBlur={close}
          onPaste={(e) => {
            const files = filesFrom(e.clipboardData?.files);
            if (files.length) {
              e.preventDefault();
              void attachments.upload(files);
            }
          }}
          aria-label="編輯這個區塊（Markdown）"
          placeholder="輸入內容（支援 Markdown）… 打 [[ 連結筆記，圖片可以直接貼上。按 Esc 或點其他地方完成"
          rows={1}
          className="block w-full resize-none overflow-hidden rounded-lg border border-brand-500 bg-surface px-3 py-2 font-mono text-sm leading-relaxed outline-none"
        />
        <WikiSuggestions state={wiki.state} choose={wiki.choose} setIndex={wiki.setIndex} />
      </div>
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
    </div>
  );
}
