import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { IconButton } from '../../components/ui/IconButton';
import {
  HistoryIcon,
  NewChatIcon,
} from '../../components/ui/icons';
import type {
  ChatCapabilityContext,
  ChatConversationSettings,
  ChatConversationUiState,
  ChatReference,
} from '../../services/capabilities';
import type {
  ChatConversationState,
  ChatLoadStatus,
  ChatProjectState,
} from './chat-state';
import {
  activeChatConversation,
  activeRunForConversation,
  latestRunForConversation,
  unsettledRunForConversation,
  messageLayout,
} from './chat-state';
import { ChatComposer } from './ChatComposer';
import {
  ChatMessageView,
  PendingAgent,
} from './ChatMessage';
import './chat.css';

export interface ChatPanelProps {
  available: boolean;
  projectId: string;
  /** null means the folder is open but not yet bound to a toolbox. */
  toolboxName: string | null;
  chat: ChatProjectState;
  context: ChatCapabilityContext | null;
  contextStatus: ChatLoadStatus;
  contextError: string;
  pendingApprovals: readonly import('../../services/capabilities').ChatApproval[];
  onNewConversation: () => void;
  onSelectConversation: (conversationId: string) => void;
  onRetryList: () => void;
  onRetryConversation: (conversationId: string) => void;
  onDraftChange: (draft: string) => void;
  onReferencesChange: (references: readonly ChatReference[]) => void;
  onSettingsChange: (settings: ChatConversationSettings) => void;
  onSwitchService: (serviceId: string, modelId: string) => void;
  onUiChange: (patch: Partial<ChatConversationUiState>) => void;
  onAddAttachment: (
    kind: 'file' | 'image' | 'screenshot',
  ) => void;
  onSend: () => void;
  onStop: () => void;
  onChooseToolbox: () => void;
  onOpenApprovals: () => void;
  onCopyText: (text: string) => void;
  onOpenLink: (projectId: string, href: string) => void;
}

function formatConversationTime(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return `${String(date.getHours()).padStart(2, '0')}:${String(
      date.getMinutes(),
    ).padStart(2, '0')}`;
  }
  const yesterday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1,
  );
  if (date.toDateString() === yesterday.toDateString()) return '昨天';
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

function historyStatus(
  conversation: ChatConversationState,
): { label: string; key: string } | null {
  const status = conversation.summary.status;
  if (status === 'running') return { label: '运行中', key: 'running' };
  if (status === 'failed') return { label: '已失败', key: 'failed' };
  if (status === 'stopped') return { label: '已停止', key: 'stopped' };
  if (status === 'unknown') {
    return { label: '待核实', key: 'stopped' };
  }
  return null;
}

function historySnippet(conversation: ChatConversationState): string {
  const draft = conversation.draft.trim();
  if (draft) return draft;
  if (conversation.references.length) {
    return conversation.references
      .map((reference) => reference.name)
      .join('、');
  }
  return (
    conversation.summary.messagePreview
      ?.replace(/[#>*_`~[\]()|]/g, '')
      .replace(/\s+/g, ' ')
      .trim() ?? ''
  );
}

function LegacyChatPanel() {
  return (
    <>
      <div className="panel-label chat-label">
        <h2 className="panel-title chat-title" id="chat-title">
          <span className="chat-title-label">对话</span>
          <span className="chat-title-sep" aria-hidden="true">
            ·
          </span>
          <span className="chat-title-name">新对话</span>
        </h2>
        <div className="chat-label-actions">
          <IconButton compact label="新建对话" disabled>
            <NewChatIcon />
          </IconButton>
          <IconButton compact label="历史对话" disabled>
            <HistoryIcon />
          </IconButton>
        </div>
      </div>
      <div className="chat-scroll">
        <div className="chat-log" role="log" aria-label="消息区">
          <p className="chat-unavailable">
            当前环境无法发送消息。
          </p>
        </div>
      </div>
    </>
  );
}

export function ChatPanel({
  available,
  projectId,
  toolboxName,
  chat,
  context,
  contextStatus,
  contextError,
  pendingApprovals,
  onNewConversation,
  onSelectConversation,
  onRetryList,
  onRetryConversation,
  onDraftChange,
  onReferencesChange,
  onSettingsChange,
  onSwitchService,
  onUiChange,
  onAddAttachment,
  onSend,
  onStop,
  onChooseToolbox,
  onOpenApprovals,
  onCopyText,
  onOpenLink,
}: ChatPanelProps) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const historyRef = useRef<HTMLDivElement>(null);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollFrameRef = useRef(0);
  const followLatestRef = useRef(true);
  const conversationKeyRef = useRef('');
  const conversation = activeChatConversation(chat);
  const messages = conversation?.messages;
  const welcome = conversation?.welcomeMessage;
  const runs = conversation?.runs;
  const expandedIds = conversation?.ui.expandedRunIds;
  // Keep event handlers current without invalidating every historical row.
  const actions = useRef({ onUiChange, onOpenLink, onCopyText, expandedIds });
  useLayoutEffect(() => {
    actions.current = { onUiChange, onOpenLink, onCopyText, expandedIds };
  }, [onUiChange, onOpenLink, onCopyText, expandedIds]);
  const handlers = useMemo(() => ({
    onOpenLink: (href: string) => actions.current.onOpenLink(projectId, href),
    onCopy: (text: string) => actions.current.onCopyText(text),
    onToggleRun: (id: string) => {
      const { expandedIds: ids, onUiChange: update } = actions.current;
      if (!ids) return;
      update({
        expandedRunIds: ids.includes(id)
          ? ids.filter((value) => value !== id)
          : [...ids, id],
      });
    },
  }), [projectId]);
  const activeRun = activeRunForConversation(conversation);
  const latestRun = latestRunForConversation(conversation);
  const pendingRun = activeRun ?? latestRun;
  const conversationKey = conversation
    ? `${projectId}:${conversation.summary.id}`
    : '';
  const layout = messageLayout(messages);
  const count = messages?.length ?? 0;
  const windowed = count > 96;
  const [viewport, setViewport] = useState({ key: '', start: 0, count: 0, before: 0, after: 0 });
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const heights = useRef(new Map<string, number>());
  // When an existing short conversation grows past the cutoff, keep its
  // first rows mounted for one layout pass. Measure them before replacing
  // anything above the reader with a spacer.
  const sameView = viewport.key === conversationKey;
  const entering = windowed && sameView && viewport.count === 0 && !conversation?.ui.followLatest;
  const initialized = windowed && sameView && viewport.count > 0;
  const savedAnchor = !conversation?.ui.followLatest ? conversation?.ui.readingAnchor : undefined;
  const restoreIndex = windowed && !initialized && savedAnchor
    ? messages!.findIndex(message => message.id === savedAnchor.messageId) : -1;
  const start = !windowed || entering ? 0 : initialized
    ? Math.min(viewport.start, count - 64)
    : conversation?.ui.followLatest ? count - 64
    : Math.min(count - 64, Math.max(0, (restoreIndex >= 0 ? restoreIndex : Math.floor((conversation?.ui.scrollTop ?? 0) / 128)) - 20));
  const end = entering ? 96 : windowed ? start + 64 : count;
  const before = initialized ? viewport.before : start * 128;
  const after = initialized ? Math.max(0, viewport.after + (count - viewport.count) * 128)
    : (count - end) * 128;
  const title = conversation?.summary.title ?? '新对话';
  const pendingRunApprovals = useMemo(
    () => pendingApprovals.filter((approval) => approval.status === 'pending'),
    [pendingApprovals],
  );
  const pendingApprovalRunIds = useMemo(
    () => new Set(pendingRunApprovals.map((approval) => approval.runId)),
    [pendingRunApprovals],
  );
  const { first, last, seen, finals } = useMemo(() => {
    const first = new Map<string, string>();
    const last = new Map<string, string>();
    const seen = new Set<string>();
    const finals = new Map<string, string>();
    for (const message of layout ?? []) {
      if (!message.runId) continue;
      seen.add(message.runId);
      if (message.role !== 'assistant') continue;
      if (!first.has(message.runId)) first.set(message.runId, message.id);
      last.set(message.runId, message.id);
      if (message.phase === 'final_answer' && message.text) finals.set(message.runId, message.id);
    }
    return { first, last, seen, finals };
  }, [layout]);
  const messageRows = useMemo(() => {
    if (!messages || !runs) return null;
    const slice = windowed ? messages.slice(start, end) : messages;
    const displayed = welcome && start === 0 ? [welcome, ...slice] : slice;
    const expanded = new Set(expandedIds);
    return displayed.map((message) => {
      const id = message.runId;
      const run = id ? runs[id] ?? null : null;
      return (
        <ChatMessageView
          key={message.id}
          message={message}
          run={run}
          expanded={!!run && expanded.has(run.id)}
          waitingApproval={!!run && pendingApprovalRunIds.has(run.id)}
          showCopy={message.phase !== 'commentary' && (!id ||
            (run?.status === 'completed' && (finals.get(id) ?? last.get(id)) === message.id))}
          showRunTrace={!id || first.get(id) === message.id}
          showRunStatus={!id || last.get(id) === message.id}
          {...handlers}
        />
      );
    });
  }, [messages, runs, welcome, start, end, windowed, expandedIds, pendingApprovalRunIds, first, last, finals, handlers]);
  const canCreate =
    available &&
    contextStatus === 'ready' &&
    (context?.services?.some(
      (service) => service.connection === 'connected',
    ) ||
      (!!context?.serviceId && context.connection === 'connected')) &&
    !chat.creating;
  const historyDisabled =
    !available || chat.listStatus === 'loading' || chat.creating;

  useEffect(() => {
    if (!historyOpen) return;
    function close(event: PointerEvent) {
      const target = event.target as Node;
      if (historyRef.current?.contains(target)) return;
      if (historyButtonRef.current?.contains(target)) return;
      setHistoryOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setHistoryOpen(false);
      historyButtonRef.current?.focus();
    }
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      document.removeEventListener('keydown', escape);
    };
  }, [historyOpen]);

  useEffect(() => {
    setHistoryOpen(false);
  }, [conversation?.summary.id]);

  useLayoutEffect(() => {
    return () => {
      if (scrollFrameRef.current) {
        window.cancelAnimationFrame(scrollFrameRef.current);
        scrollFrameRef.current = 0;
      }
    };
  }, [conversationKey]);

  // Measure only mounted rows. When shifting the window, replace removed
  // rows with their actual heights and compensate estimates above the reader.
  function shiftWindow(log: HTMLDivElement, latest = false) {
    if (!windowed || !messages || !log.clientHeight || (latest && end === count)) return;
    const rows = Array.from(log.querySelectorAll<HTMLElement>(':scope > [data-chat-row]'));
    if (rows.length !== end - start) return;
    const top = log.getBoundingClientRect().top;
    const first = rows[0].getBoundingClientRect().top - top;
    const last = rows.at(-1)!.getBoundingClientRect().bottom - top;
    if (!entering && !latest && (start === 0 || first < -1200) &&
        (end === count || last > log.clientHeight + 1200)) return;
    const cache = heights.current;
    for (const row of rows) {
      cache.set(row.dataset.chatRow!, row.getBoundingClientRect().height + parseFloat(getComputedStyle(row).marginBottom));
    }
    const height = (i: number) => cache.get(messages[i].id) ?? 128;
    let next = start;
    let offset = first;
    while (next > 0 && offset > 0) offset -= height(--next);
    while (next < count - 1 && offset + height(next) <= 0) offset += height(next++);
    const visible = next;
    next = latest ? count - 64 : Math.min(count - 64, Math.max(0, visible - 20));
    if (!entering && next === start) return;
    if (!latest && log.scrollTop > 0 && (next !== 0 || visible >= start)) {
      anchor.current = { id: messages[visible].id, top: offset };
    }
    // Update only the rows crossing a boundary during ordinary scrolling.
    const distance = (from: number, to: number) => {
      let pixels = 0;
      for (let i = Math.min(from, to); i < Math.max(from, to); i++) pixels += height(i);
      return from < to ? pixels : -pixels;
    };
    setViewport({
      key: conversationKey, start: next, count,
      before: next === 0 ? 0 : Math.max(0, before + distance(start, next)),
      after: next + 64 === count ? 0 : Math.max(0, after - distance(end, next + 64)),
    });
  }

  const saveScrollPosition = useCallback((log: HTMLDivElement) => {
    if (scrollFrameRef.current) return;
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = 0;
      const { top, bottom } = log.getBoundingClientRect();
      const row = !followLatestRef.current && log.scrollTop > 0
        ? Array.from(log.querySelectorAll<HTMLElement>(':scope > [data-chat-row]'))
            .find(item => {
              const bounds = item.getBoundingClientRect();
              return bounds.bottom > top && bounds.top < bottom;
            })
        : undefined;
      actions.current.onUiChange({
        scrollTop: log.scrollTop,
        followLatest: followLatestRef.current,
        readingAnchor: row ? { messageId: row.dataset.chatRow!, offset: row.getBoundingClientRect().top - top } : undefined,
      });
    });
  }, []);

  useLayoutEffect(() => {
    const target = anchor.current;
    const log = scrollRef.current;
    anchor.current = null;
    if (!log || followLatestRef.current || conversationKeyRef.current !== conversationKey) return;
    if (target) {
      const row = Array.from(log.querySelectorAll<HTMLElement>(':scope > [data-chat-row]'))
        .find(item => item.dataset.chatRow === target.id);
      if (row) {
        const delta = row.getBoundingClientRect().top - log.getBoundingClientRect().top - target.top;
        if (Math.abs(delta) > 1) log.scrollTop += delta;
      }
    }
    // A scrollbar drag can skip every mounted row. Record the visible row
    // once React has replaced the spacer with the destination messages.
    saveScrollPosition(log);
  }, [start, conversationKey, entering, saveScrollPosition]);

  function scrollToLatest(behavior: ScrollBehavior = 'auto') {
    const log = scrollRef.current;
    if (!log) return;
    shiftWindow(log, true);
    log.scrollTo({ top: log.scrollHeight, behavior });
    followLatestRef.current = true;
    setAtBottom(true);
    actions.current.onUiChange({ followLatest: true, readingAnchor: undefined });
  }

  useLayoutEffect(() => {
    const log = scrollRef.current;
    if (!log || !conversation || conversation.loadStatus !== 'ready') {
      return;
    }
    if (conversationKeyRef.current === conversationKey) return;
    heights.current.clear();
    conversationKeyRef.current = conversationKey;
    followLatestRef.current = conversation.ui.followLatest;
    setAtBottom(conversation.ui.followLatest);
    // Pixel offsets alone depend on which rows have been measured. The
    // saved row is already mounted in the initial slice, even after restart.
    const row = savedAnchor && Array.from(log.querySelectorAll<HTMLElement>(':scope > [data-chat-row]'))
      .find(item => item.dataset.chatRow === savedAnchor.messageId);
    log.scrollTop = conversation.ui.followLatest
      ? log.scrollHeight
      : row && savedAnchor
        ? log.scrollTop + row.getBoundingClientRect().top - log.getBoundingClientRect().top - savedAnchor.offset
        : conversation.ui.scrollTop;
    if (!conversation.ui.followLatest) {
      const bottom =
        log.scrollHeight - log.scrollTop - log.clientHeight <= 24;
      setAtBottom(bottom);
    }
    // Restoring is tied to the active conversation only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationKey, conversation?.loadStatus]);

  useLayoutEffect(() => {
    const log = scrollRef.current;
    if (!log || !conversation || conversation.loadStatus !== 'ready') {
      return;
    }
    if (entering && log.clientHeight) {
      shiftWindow(log, followLatestRef.current);
      return;
    }
    if (!windowed && (!sameView || viewport.count > 0)) {
      setViewport({ key: conversationKey, start: 0, count: 0, before: 0, after: 0 });
    } else if (windowed && !initialized && !entering) {
      // Freeze the initial slice before onScroll updates the saved pixel offset.
      setViewport({ key: conversationKey, start, count, before, after });
    }
    if (followLatestRef.current) {
      shiftWindow(log, true);
      log.scrollTop = log.scrollHeight;
      setAtBottom(true);
    } else {
      setAtBottom(
        log.scrollHeight - log.scrollTop - log.clientHeight <= 24,
      );
    }
    // Keep the reading position unless the user is following new content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    messages,
    start,
    entering,
    runs,
    expandedIds,
    conversationKey,
    conversation?.loadStatus,
  ]);

  function handleScroll() {
    const log = scrollRef.current;
    if (!log || conversation?.loadStatus !== 'ready') return;
    const bottom =
      log.scrollHeight - log.scrollTop - log.clientHeight <= 24;
    shiftWindow(log, bottom);
    if (bottom !== atBottom) setAtBottom(bottom);
    followLatestRef.current = bottom;
    // Following new output restores at the bottom regardless of pixel offset.
    if (bottom && conversation.ui.followLatest) return;
    saveScrollPosition(log);
  }

  function handleSend() {
    if (chat.creating) return;
    scrollToLatest('auto');
    onSend();
  }

  if (!available) {
    return (
      <section
        className="panel panel--chat"
        id="chat-panel"
        aria-labelledby="chat-title"
      >
        <LegacyChatPanel />
      </section>
    );
  }

  return (
    <section
      className="panel panel--chat"
      id="chat-panel"
      aria-labelledby="chat-title"
    >
      <div className="panel-label chat-label">
        <h2 className="panel-title chat-title" id="chat-title">
          <span className="chat-title-label">对话</span>
          <span className="chat-title-sep" aria-hidden="true">
            ·
          </span>
          <span className="chat-title-name" title={title}>
            {title}
          </span>
        </h2>
        <div className="chat-label-actions">
          <IconButton
            compact
            label={chat.creating ? '正在新建对话' : '新建对话'}
            disabled={!canCreate}
            onClick={onNewConversation}
          >
            <NewChatIcon />
          </IconButton>
          <div className="chat-history-anchor">
            <IconButton
              ref={historyButtonRef}
              compact
              label="历史对话"
              aria-haspopup="dialog"
              aria-expanded={historyOpen}
              disabled={historyDisabled}
              onClick={() => setHistoryOpen((open) => !open)}
            >
              <HistoryIcon />
            </IconButton>
          </div>
        </div>
      </div>

      {historyOpen ? (
        <div
          ref={historyRef}
          className="chat-history"
          role="dialog"
          aria-label="历史对话"
        >
          <p className="chat-history-heading">历史对话</p>
          {chat.listStatus === 'loading' ? (
            <p className="chat-history-hint" role="status">
              正在加载历史对话…
            </p>
          ) : null}
          {chat.listStatus === 'error' ? (
            <div className="chat-history-hint">
              <p className="chat-inline-error" role="alert">
                {chat.listError || '历史对话加载失败。'}
              </p>
              <button
                type="button"
                className="chat-text-action"
                onClick={onRetryList}
              >
                重试
              </button>
            </div>
          ) : null}
          {chat.listStatus === 'ready' && chat.order.length === 0 ? (
            <p className="chat-history-hint">暂无历史对话</p>
          ) : null}
          {chat.order.length > 0 ? (
            <ul className="chat-history-list">
              {chat.order.map((id) => {
                const item = chat.conversations[id];
                if (!item) return null;
                const status = historyStatus(item);
                const active = chat.activeId === id;
                const snippet = historySnippet(item);
                return (
                  <li key={id}>
                    <button
                      type="button"
                      className={`chat-history-item${
                        active ? ' is-active' : ''
                      }`}
                      aria-current={active ? 'true' : undefined}
                      title={item.summary.title}
                      onClick={() => {
                        setHistoryOpen(false);
                        onSelectConversation(id);
                      }}
                    >
                      <span className="chat-history-main">
                        <span className="chat-history-title">
                          {item.summary.title}
                        </span>
                        {snippet ? (
                          <span className="chat-history-snippet">
                            {snippet}
                          </span>
                        ) : null}
                      </span>
                      <span className="chat-history-side">
                        <span className="chat-history-time">
                          {formatConversationTime(
                            item.summary.updatedAt,
                          )}
                        </span>
                        {status ? (
                          <span
                            className={`chat-history-status is-${status.key}`}
                          >
                            {status.label}
                          </span>
                        ) : null}
                        {item.summary.hasDraft ||
                        item.draft.trim().length > 0 ||
                        item.references.length > 0 ? (
                          <span className="chat-history-status is-draft">
                            草稿
                          </span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}

      {chat.createError ? (
        <p className="chat-inline-error chat-create-error" role="alert">
          {chat.createError}
        </p>
      ) : null}

      <div className="chat-scroll">
        <div
          ref={scrollRef}
          className="chat-log"
          style={windowed ? { overflowAnchor: 'none' } : undefined}
          role="log"
          aria-label="消息区"
          aria-busy={
            conversation?.sendStatus === 'sending' ||
            Boolean(activeRun)
              ? 'true'
              : undefined
          }
          onScroll={handleScroll}
        >
          {!conversation ? (
            <div className="chat-empty">
              <p className="chat-empty-title">开始一段新对话</p>
              {contextStatus === 'ready' &&
              !context?.services?.some(
                (service) => service.connection === 'connected',
              ) &&
              context?.connection !== 'connected' ? (
                <p className="chat-inline-error" role="status">
                  {context?.connectionMessage ??
                    context?.services?.find(
                      (service) => service.connectionMessage,
                    )?.connectionMessage ??
                    '暂无可用模型服务，请检查依赖设置。'}
                </p>
              ) : null}
              <button
                type="button"
                className="chat-primary-action"
                disabled={!canCreate}
                onClick={onNewConversation}
              >
                {chat.creating ? '正在新建…' : '新建对话'}
              </button>
            </div>
          ) : conversation.loadStatus === 'loading' ? (
            <div className="chat-loading" role="status">
              <span className="chat-loading-spinner" aria-hidden="true" />
              正在加载对话…
            </div>
          ) : conversation.loadStatus === 'error' ? (
            <div className="chat-empty">
              <p className="chat-inline-error" role="alert">
                {conversation.loadError || '对话加载失败。'}
              </p>
              <button
                type="button"
                className="chat-text-action"
                onClick={() =>
                  onRetryConversation(conversation.summary.id)
                }
              >
                重试
              </button>
            </div>
          ) : (
            <>
              {conversation.historyWarning ? (
                <p className="chat-inline-error" role="status">
                  {conversation.historyWarning}
                </p>
              ) : null}
              {before > 0 && <div aria-hidden="true" style={{ flex: `0 0 ${before}px` }} />}
              {messageRows}
              {after > 0 && <div aria-hidden="true" style={{ flex: `0 0 ${after}px` }} />}
              {unsettledRunForConversation(conversation)?.status === 'unknown' &&
                !conversation.pendingSubmission ? (
                <button type="button" className="chat-text-action"
                  onClick={() => onRetryConversation(conversation.summary.id)}>
                  重新核实运行状态
                </button>
              ) : null}
              {latestRun?.summary && !seen.has(latestRun.id) ? (
                <p className="chat-inline-error" role="alert">
                  {latestRun.summary}
                </p>
              ) : null}
              {pendingRun && !first.has(pendingRun.id) ? (
                <PendingAgent
                  run={pendingRun}
                  expanded={conversation.ui.expandedRunIds.includes(
                    pendingRun.id,
                  )}
                  waitingApproval={pendingApprovalRunIds.has(
                    pendingRun.id,
                  )}
                  onToggle={() => handlers.onToggleRun(pendingRun.id)}
                />
              ) : null}
            </>
          )}
        </div>
        {!atBottom && conversation?.loadStatus === 'ready' ? (
          <button
            type="button"
            className="chat-jump"
            onClick={() => scrollToLatest('smooth')}
          >
            回到最新
          </button>
        ) : null}
      </div>

      {toolboxName === null ? (
        <div className="chat-unbound" role="status">
          <span className="chat-unbound-text">
            未绑定工具箱
          </span>
          <button
            type="button"
            className="chat-text-action"
            onClick={onChooseToolbox}
            data-testid="choose-toolbox"
          >
            选择工具箱
          </button>
        </div>
      ) : null}

      {pendingRunApprovals.length > 0 ? (
        <div className="chat-approval-bar" role="status">
          <span className="chat-approval-bar-text">
            等待审批 · {pendingRunApprovals.length} 个请求
          </span>
          <button
            type="button"
            className="chat-text-action"
            onClick={onOpenApprovals}
            data-testid="open-approvals"
          >
            查看审批
          </button>
        </div>
      ) : null}

      <ChatComposer
        conversation={conversation}
        context={context}
        contextStatus={contextStatus}
        contextError={contextError}
        creating={chat.creating}
        onDraftChange={onDraftChange}
        onReferencesChange={onReferencesChange}
        onSettingsChange={onSettingsChange}
        onSwitchService={onSwitchService}
        onAddAttachment={onAddAttachment}
        onSend={handleSend}
        onStop={onStop}
      />
    </section>
  );
}
