window.__ModuleLoader__.load({
  id: 'dsh-local-session-delete',
  factory(require) {
    const { createElement: h, useState, useSyncExternalStore } = require('react');
    const { Button, IconTrashOutlineRegular, Modal } = require('@deepseek-ai/dsh-client-ui-primitives');

    const copy = {
      zh: {
        action: '删除对话',
        question: '永久删除这条对话？',
        description: '对话记录将从本机永久删除，无法撤销。',
        close: '关闭',
        cancel: '取消',
        confirm: '永久删除',
        deleting: '正在删除…',
        deleted: '对话已永久删除。',
        untitled: '未命名对话',
        active: '这条对话还有正在运行的任务或提醒。请先结束活动，再重试。',
        busy: '这条对话正在处理中，请稍后重试。',
        open: '这条对话目前由 DSH 占用。请关闭占用它的 DSH 实例，重新打开后重试。',
        missing: '这条对话记录已不存在。',
        storage: '无法验证这条对话的存储位置或身份，删除已中止。',
        pending: '对话已移出会话库，仍有数据待清理。重启 DSH 后会继续清理。',
        failed: '删除失败，请查看 DSH 日志后重试。',
        offline: '暂时无法连接 DSH。请检查连接后重试。',
      },
      en: {
        action: 'Delete conversation',
        question: 'Permanently delete this conversation?',
        description: 'This removes the local conversation history and cannot be undone.',
        close: 'Close',
        cancel: 'Cancel',
        confirm: 'Delete permanently',
        deleting: 'Deleting…',
        deleted: 'Conversation permanently deleted.',
        untitled: 'Untitled conversation',
        active: 'This conversation has active work or reminders. Finish that activity before trying again.',
        busy: 'This conversation is currently busy. Please try again in a moment.',
        open: 'A DSH instance currently owns this conversation. Close that instance, reopen DSH, and try again.',
        missing: 'This conversation no longer exists.',
        storage: 'DSH could not verify the storage location or identity of this conversation.',
        pending: 'The conversation has been removed from the list. Cleanup will resume after DSH restarts.',
        failed: 'Deletion failed. Check the DSH log and try again.',
        offline: 'Unable to reach DSH. Check the connection and try again.',
      },
    };

    const ENDPOINT = 'api/local-session-delete.confirm';

    async function deleteConversation(sessionId) {
      const send = globalThis.__DSH_TRANSPORT__?.fetch ?? globalThis.fetch;
      const targetUrl = typeof document === 'undefined'
        ? ENDPOINT
        : new URL(ENDPOINT, document.baseURI).href;
      let response;
      try {
        response = await send(targetUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId, confirmed: true }),
        });
      } catch {
        return 'offline';
      }
      const result = await response.json().catch(() => ({}));
      return response.ok && result.deleted === true ? null : result.code ?? 'failed';
    }

    function ConfirmDelete({ target, close, onDeleted, text }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);
      const cancel = () => { if (!busy) close(); };
      const confirm = async () => {
        setBusy(true);
        setError(null);
        const failure = await deleteConversation(target.sessionId);
        if (failure === null) {
          close();
          onDeleted(text.deleted);
          return;
        }
        setError(text[failure] ?? text.failed);
        setBusy(false);
      };
      return h(Modal, {
        open: true,
        tone: 'warning',
        onClose: cancel,
        closeLabel: text.close,
        title: text.question,
        description: text.description,
        footer: [
          h(Button, { key: 'cancel', variant: 'outline', disabled: busy, onClick: cancel }, text.cancel),
          h(Button, {
            key: 'delete',
            variant: 'outline',
            disabled: busy,
            onClick: confirm,
            style: busy ? undefined : { color: 'var(--dsw-alias-state-error-primary, #c53030)' },
          }, busy ? text.deleting : text.confirm),
        ],
      }, [
        h('p', {
          key: 'title',
          style: {
            margin: '0 0 6px',
            overflowWrap: 'anywhere',
            color: 'var(--dsw-alias-label-primary, inherit)',
          },
        }, h('strong', null, target.displayTitle || text.untitled)),
        h('code', {
          key: 'id',
          style: {
            display: 'block',
            fontSize: '12px',
            lineHeight: '18px',
            overflowWrap: 'anywhere',
            userSelect: 'text',
            color: 'var(--dsw-alias-label-secondary, inherit)',
          },
        }, target.sessionId),
        error && h('p', {
          key: 'error',
          role: 'alert',
          style: {
            margin: '8px 0 0',
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-state-error-primary, #c53030)',
          },
        }, error),
      ]);
    }

    function apply(ctx) {
      const locale = ctx.locale;
      const menus = ctx.contextMenus;
      const access = ctx.remoteAccess;
      const slots = ctx.slots;
      const listeners = new Set();
      let target = null;
      const select = (next) => {
        target = next;
        for (const listener of listeners) listener();
      };
      const subscribe = (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      };
      const getTarget = () => target;
      const textFor = (active) => active?.toLowerCase().startsWith('zh') ? copy.zh : copy.en;
      const permit = (sessionId) => access.source('session', sessionId, 'local-session-delete/confirm');

      ctx.effect(() => menus.register({
        id: 'local-session-delete',
        target: 'session',
        order: 700,
        observe: ({ sessionId }) => [locale, permit(sessionId)],
        resolve: (row) => {
          if (!permit(row.sessionId).getSnapshot()) return [];
          return [{
            id: 'delete-conversation',
            label: textFor(locale.getSnapshot().active).action,
            icon: { key: 'local-session-delete' },
            separatorBefore: true,
            afterContent: true,
            danger: true,
            run: () => { if (target === null) select(row); },
          }];
        },
      }), 'local-session-delete: menu');

      slots.inject('contextMenu.icon', () => slots.register({
        name: 'contextMenu.icon',
        key: 'local-session-delete',
      }, IconTrashOutlineRegular));

      slots.inject('shell.overlay', () => slots.register({
        name: 'shell.overlay',
        id: 'local-session-delete',
      }, function DeleteOverlay() {
        const row = useSyncExternalStore(subscribe, getTarget);
        const current = useSyncExternalStore(
          (fn) => locale.subscribe(fn),
          () => locale.getSnapshot(),
        );
        return row && h(ConfirmDelete, {
          key: row.sessionId,
          target: row,
          close: () => select(null),
          onDeleted: (message) => menus.notify(message, true),
          text: textFor(current.active),
        });
      }));
    }

    return { apply, inject: ['contextMenus', 'locale', 'remoteAccess', 'slots'] };
  },
});
