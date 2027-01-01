import Link from "next/link";
import { Children, cloneElement, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { remarkWikiLinks } from "@/lib/wikilinks";
import { remarkYouTube } from "@/lib/youtube";

// 瀏覽器解析 HTML 時會丟掉表格內的空白文字節點，
// 若保留會造成 hydration mismatch，所以先移除
const stripWhitespace = (children: ReactNode) =>
  Children.toArray(children).filter((c) => !(typeof c === "string" && c.trim() === ""));

function tableTag(tag: "table" | "thead" | "tbody" | "tr") {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  function TableTag({ node, children, ...props }: { node?: unknown; children?: ReactNode }) {
    return createElement(tag, props, ...stripWhitespace(children));
  }
  return TableTag;
}

const components: Components = {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  a: ({ node, href = "", ...props }) =>
    // 站內頁面（例如 [[筆記連結]]）在原分頁開啟；外部網址和附件開新分頁
    href.startsWith("/") && !href.startsWith("/files/") ? (
      <Link href={href} {...props} />
    ) : (
      <a href={href} {...props} target="_blank" rel="noopener noreferrer" />
    ),
  table: tableTag("table"),
  thead: tableTag("thead"),
  tbody: tableTag("tbody"),
  tr: tableTag("tr"),
};

/**
 * 分享頁（沒登入的人看）：附件改走 /s/<token>/files/…（用分享 token 驗證），
 * 其他站內連結（例如 [[筆記連結]]）對方打不開，改成純文字。
 */
function sharedComponents(token: string): Components {
  const fileHref = (href: string) => `/s/${encodeURIComponent(token)}${href}`;
  return {
    ...components,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    a: ({ node, href = "", children, ...props }) =>
      href.startsWith("/files/") ? (
        <a href={fileHref(href)} {...props} target="_blank" rel="noopener noreferrer">
          {children}
        </a>
      ) : href.startsWith("/") ? (
        <span className="font-medium">{children}</span>
      ) : (
        <a href={href} {...props} target="_blank" rel="noopener noreferrer">
          {children}
        </a>
      ),
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    img: ({ node, src, alt, ...props }) => (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={typeof src === "string" && src.startsWith("/files/") ? fileHref(src) : src}
        alt={alt ?? ""}
        {...props}
      />
    ),
  };
}

type ToggleTask = (line: number, checked: boolean) => void;

/** 把待辦項目裡的 checkbox 變成可以點（鬆散清單的 checkbox 會包在 <p> 裡，所以往下找一層） */
function enableCheckboxes(children: ReactNode, onChange: (checked: boolean) => void, depth = 0): ReactNode {
  return Children.map(children, (child) => {
    if (!isValidElement(child)) return child;
    const el = child as ReactElement<{ type?: string; children?: ReactNode }>;
    if (el.type === "input" && el.props.type === "checkbox") {
      return cloneElement(el as ReactElement<Record<string, unknown>>, {
        disabled: false,
        className: "cursor-pointer",
        "aria-label": "完成",
        onChange: (e: { target: { checked: boolean } }) => onChange(e.target.checked),
      });
    }
    if (depth < 1 && el.type === "p") {
      return cloneElement(el, {}, enableCheckboxes(el.props.children, onChange, depth + 1));
    }
    return child;
  });
}

function withTaskToggle(onToggleTask: ToggleTask, lineOffset: number): Components {
  return {
    ...components,
    li: ({ node, children, ...props }) => {
      const line = node?.position?.start.line;
      if (!props.className?.includes("task-list-item") || !line) return <li {...props}>{children}</li>;
      return (
        <li {...props}>{enableCheckboxes(children, (checked) => onToggleTask(lineOffset + line - 1, checked))}</li>
      );
    },
  };
}

type HastNode = {
  type: string;
  properties?: Record<string, unknown>;
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: HastNode[];
};

/** rehype 外掛：在最外層的每個區塊標上它在原始 Markdown 的範圍（字元位置），讓預覽可以點區塊編輯 */
function rehypeSourceRange({ offset = 0 }: { offset?: number }) {
  return (tree: HastNode) => {
    for (const node of tree.children ?? []) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (node.type !== "element" || start === undefined || end === undefined) continue;
      node.properties = { ...node.properties, dataSourceStart: offset + start, dataSourceEnd: offset + end };
    }
  };
}

/** 點到這些元素時照原本的行為（開連結、勾待辦、播影片），不進入編輯 */
const INTERACTIVE = "a, button, input, textarea, select, label, iframe, summary, video, audio";

/**
 * links：[[筆記連結]] 的標題（titleKey）→ 筆記 id。
 * 有提供時，找不到的標題會標成「還不存在」。
 * onToggleTask：提供時待辦的 checkbox 可以勾選（line 是原始內容的第幾行，從 0 開始）。
 */
export default function Markdown({
  children,
  links,
  onToggleTask,
  shareToken,
  onEditBlock,
  sourceOffset = 0,
  lineOffset = 0,
}: {
  children: string;
  links?: Record<string, string>;
  onToggleTask?: ToggleTask;
  /** 在分享頁顯示時的分享 token */
  shareToken?: string;
  /** 提供時可以點區塊編輯：回傳該區塊在原始內容的 [start, end)（已加上 sourceOffset） */
  onEditBlock?: (start: number, end: number) => void;
  /** children 是完整內容的一段時，這段在完整內容中的起始字元位置與行號（從 0 開始） */
  sourceOffset?: number;
  lineOffset?: number;
}) {
  return (
    <div
      className={`prose prose-stone dark:prose-invert max-w-none prose-a:text-accent prose-img:rounded-lg ${
        onEditBlock ? "editable-preview" : ""
      }`}
      onClick={
        onEditBlock &&
        ((e) => {
          const target = e.target as HTMLElement;
          // 正在選取文字（例如要複製）時不要切換成編輯
          if (target.closest(INTERACTIVE) || window.getSelection()?.toString()) return;
          const block = target.closest<HTMLElement>("[data-source-start]");
          if (!block || block.parentElement !== e.currentTarget) return;
          onEditBlock(Number(block.dataset.sourceStart), Number(block.dataset.sourceEnd));
        })
      }
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks, [remarkWikiLinks, { links }], remarkYouTube]}
        rehypePlugins={onEditBlock ? [[rehypeSourceRange, { offset: sourceOffset }]] : []}
        components={
          shareToken
            ? sharedComponents(shareToken)
            : onToggleTask
              ? withTaskToggle(onToggleTask, lineOffset)
              : components
        }
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
