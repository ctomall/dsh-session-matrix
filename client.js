(() => {
  window.__ModuleLoader__.load({
    id: "@local/dsh-session-matrix",
    factory(require2) {
      const React = require2("react");
      const { useState, useEffect, useRef, useMemo, useCallback } = React;
      function uid(prefix) {
        const raw = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        return `${prefix}_${raw.replaceAll("-", "").slice(0, 28)}`;
      }
      const CLIENT_INSTANCE = uid("client");
      const HOT_UPDATE_KEY = "session-matrix-hot-update";
      function readHotUpdateMarker() {
        try {
          return JSON.parse(window.sessionStorage.getItem(HOT_UPDATE_KEY) || "null");
        } catch {
          return null;
        }
      }
      function writeHotUpdateMarker(marker) {
        try {
          if (marker) window.sessionStorage.setItem(HOT_UPDATE_KEY, JSON.stringify(marker));
          else window.sessionStorage.removeItem(HOT_UPDATE_KEY);
        } catch {
        }
      }
      function apiBase() {
        const page = new URL("./", window.location.href);
        return new URL("session-matrix/api/v1", page).href.replace(/\/$/, "");
      }
      function wsUrl() {
        const url = new URL("stream", `${apiBase()}/`);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        return url.href;
      }
      async function request(path, init = {}) {
        const response = await fetch(`${apiBase()}${path}`, { credentials: "same-origin", ...init });
        let body = null;
        try {
          body = await response.json();
        } catch {
        }
        if (!response.ok || !body?.ok) {
          const error = new Error(body?.error?.message ?? `\u8BF7\u6C42\u5931\u8D25\uFF08${response.status}\uFF09`);
          error.code = body?.error?.code;
          error.details = body?.error?.details;
          error.status = response.status;
          throw error;
        }
        return body;
      }
      const GROUP_STORAGE_KEY = "session-matrix-group-id";
      const NAVIGATION_KEY = "session-matrix-navigation";
      function readStoredGroupId() {
        try {
          return window.localStorage?.getItem(GROUP_STORAGE_KEY) || null;
        } catch {
          return null;
        }
      }
      function storeGroupId(groupId) {
        try {
          if (groupId) window.localStorage?.setItem(GROUP_STORAGE_KEY, groupId);
          else window.localStorage?.removeItem(GROUP_STORAGE_KEY);
        } catch {
        }
      }
      function writeNavigationMarker(marker) {
        try {
          if (marker) window.sessionStorage.setItem(NAVIGATION_KEY, JSON.stringify(marker));
          else window.sessionStorage.removeItem(NAVIGATION_KEY);
        } catch {
        }
      }
      function takeNavigationMarker() {
        try {
          const raw = window.sessionStorage.getItem(NAVIGATION_KEY);
          window.sessionStorage.removeItem(NAVIGATION_KEY);
          return raw ? JSON.parse(raw) : null;
        } catch {
          return null;
        }
      }
      function navigateToMatrix(ctx, options = {}) {
        const tab = ["monitor", "tasks", "docs", "graph", "config"].includes(options.tab) ? options.tab : "monitor";
        if (options.groupId) storeGroupId(options.groupId);
        else if (options.clearGroup) storeGroupId(null);
        writeNavigationMarker({
          tab,
          openGroupCreate: !!options.openGroupCreate,
          projectPath: options.projectPath ?? null,
          groupId: options.groupId ?? null
        });
        try {
          ctx.layout?.selectPanel?.("session-matrix");
        } catch {
        }
      }
      function bootstrapPath(groupId, includePanes = true, compact = true) {
        const params = new URLSearchParams();
        if (groupId) params.set("groupId", groupId);
        if (includePanes === false) params.set("panes", "0");
        if (compact) params.set("compact", "1");
        const query = params.toString();
        return query ? `/bootstrap?${query}` : "/bootstrap";
      }
      function errorText(error) {
        if (error?.name === "TimeoutError" || error?.name === "AbortError") return "\u8BF7\u6C42\u8D85\u65F6\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002";
        return error?.code ? `${error.code}: ${error.message}` : error?.message ?? "\u672A\u77E5\u9519\u8BEF";
      }
      function shortId(value) {
        return value ? String(value).replace(/^(matrix|seat|binding|msg|del|task|doc|chain)_/, "").slice(0, 10) : "\u2014";
      }
      function shortSessionId(value) {
        if (!value) return "\u2014";
        return `\u2026${String(value).slice(-8)}`;
      }
      function fmtTime(value) {
        if (!value) return "\u2014";
        const date = value instanceof Date ? value : new Date(value);
        if (Number.isNaN(date.getTime())) return "\u2014";
        return date.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
      }
      function fmtDateTime(value) {
        if (!value) return "\u2014";
        const date = value instanceof Date ? value : new Date(value);
        if (Number.isNaN(date.getTime())) return "\u2014";
        return date.toLocaleString("zh-CN", {
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false
        });
      }
      function fmtShortDateTime(value) {
        if (!value) return "\u2014";
        const date = value instanceof Date ? value : new Date(value);
        if (Number.isNaN(date.getTime())) return "\u2014";
        return date.toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false
        });
      }
      function fmtTokens(value) {
        const number = Number(value);
        if (!Number.isFinite(number) || number <= 0) return "0";
        if (number >= 1e9) return `${(number / 1e9).toFixed(1)}B`;
        if (number >= 1e6) return `${(number / 1e6).toFixed(1)}M`;
        if (number >= 1e3) return `${(number / 1e3).toFixed(1)}k`;
        return String(Math.round(number));
      }
      function tokenTotal(usage) {
        if (!usage) return 0;
        return ["uncachedInputTokens", "cacheReadTokens", "cacheWriteTokens", "outputTokens"].reduce((sum, key) => sum + (Number.isFinite(Number(usage[key])) ? Number(usage[key]) : 0), 0);
      }
      function eventKindOf(message, primarySeatId) {
        if (message.origin === "agent" && primarySeatId && message.originSeatId === primarySeatId && message.targetSeatId !== primarySeatId) return "delegate";
        if (message.origin === "agent" && primarySeatId && message.targetSeatId === primarySeatId) return "report";
        return "message";
      }
      function eventKindLabel(kind) {
        return { message: "\u6D88\u606F", report: "\u56DE\u62A5", delegate: "\u59D4\u6D3E" }[kind] ?? "\u6D88\u606F";
      }
      function eventKindTone(kind) {
        return { message: "neutral", report: "good", delegate: "brand" }[kind] ?? "neutral";
      }
      function messageLabel(origin) {
        return origin === "human" ? "\u4EBA\u5DE5" : "\u4F1A\u8BDD";
      }
      function statusLabel(status) {
        return {
          dispatching: "\u51C6\u5907\u53D1\u9001",
          accepted: "\u5DF2\u4EA4\u7ED9 DSH",
          inbox: "\u5DF2\u5165\u6536\u4EF6\u7BB1",
          claimed: "\u5DF2\u88AB\u53D6\u8D70",
          committed: "\u5DF2\u5199\u5165\u4F1A\u8BDD",
          ended: "\u8F6E\u6B21\u7ED3\u675F",
          ended_before_admission: "\u672A\u5199\u5165\u65E5\u5FD7\uFF0C\u8F6E\u6B21\u7ED3\u675F",
          replied: "\u5DF2\u56DE\u590D",
          cancelled: "\u5DF2\u53D6\u6D88",
          failed: "\u5931\u8D25",
          uncertain: "\u5F85\u6838\u5BF9",
          closed_unknown: "\u5DF2\u5173\u95ED\uFF08\u4E0D\u660E\uFF09",
          held: "\u5F85\u653E\u884C",
          queued: "\u6392\u961F\u4E2D"
        }[status] ?? status;
      }
      function taskLabel(status) {
        return { open: "\u5F85\u5904\u7406", in_progress: "\u8FDB\u884C\u4E2D", blocked: "\u963B\u585E", review: "\u5F85\u590D\u6838", done: "\u5B8C\u6210", cancelled: "\u53D6\u6D88", superseded: "\u88AB\u53D6\u4EE3" }[status] ?? status;
      }
      function taskStatusTone(status) {
        return {
          open: "neutral",
          in_progress: "brand",
          blocked: "warn",
          review: "warn",
          done: "good",
          cancelled: "neutral",
          superseded: "neutral"
        }[status] ?? "neutral";
      }
      function acceptanceLabel(value) {
        return { pending: "\u5F85\u9A8C\u6536", accepted: "\u5DF2\u9A8C\u6536", returned: "\u5DF2\u9000\u56DE" }[value] ?? value;
      }
      function timelineTaskStatusLabel(status) {
        return {
          pending: "\u5F85\u5904\u7406",
          active: "\u8FDB\u884C\u4E2D",
          paused: "\u5DF2\u6682\u505C",
          blocked: "\u963B\u585E",
          done: "\u5B8C\u6210",
          retired: "\u5DF2\u79FB\u9664"
        }[status] ?? (status ?? "\u672A\u77E5");
      }
      function externalRefReasonLabel(reason) {
        return {
          session_not_bound: "\u5F15\u7528\u4F1A\u8BDD\u672A\u7ED1\u5B9A\u5F53\u524D\u56E2\u4F53",
          session_not_found: "\u5F15\u7528\u4F1A\u8BDD\u4E0D\u5B58\u5728",
          timeline_unavailable: "DSH Timeline \u4E0D\u53EF\u7528",
          projection_migration_required: "Timeline \u6295\u5F71\u6B63\u5728\u8FC1\u79FB",
          tree_not_found: "Timeline \u4EFB\u52A1\u6811\u4E0D\u5B58\u5728",
          task_not_found: "Timeline \u4EFB\u52A1\u4E0D\u5B58\u5728",
          read_failed: "Timeline \u8BFB\u53D6\u5931\u8D25"
        }[reason] ?? (reason ?? "\u672A\u89E3\u6790");
      }
      const CONFIG_GROUPS = [
        { key: "auto", title: "\u81EA\u52A8\u8C03\u5EA6", hint: "\u63A7\u5236\u81EA\u52A8\u9886\u53D6\u3001\u81EA\u52A8\u8BC4\u5BA1\u3001\u8D85\u65F6\u544A\u8B66\uFF0C\u4EE5\u53CA\u5E76\u53D1\u548C\u961F\u5217\u4E0A\u9650\u3002\u4FDD\u5B58\u540E\u4E0B\u4E00\u6B21\u626B\u63CF\u6216\u53D1\u9001\u4F7F\u7528\u65B0\u503C\u3002" },
        { key: "chain", title: "\u81EA\u52A8\u94FE\u9884\u7B97", hint: "\u81EA\u52A8\u94FE\u521B\u5EFA\u65F6\u56FA\u5316\u7684\u7A97\u53E3\u4E0E\u9884\u7B97\uFF1B\u4FEE\u6539\u53EA\u5F71\u54CD\u540E\u7EED\u65B0\u5EFA\u81EA\u52A8\u94FE\u3002" },
        { key: "content", title: "\u5185\u5BB9\u4E0E\u9644\u4EF6", hint: "\u9650\u5236 Matrix \u6D88\u606F\u3001\u6587\u672C\u8D44\u6599\u3001\u9644\u4EF6\u548C\u6E05\u961F\u786E\u8BA4\u3002" },
        { key: "timeout", title: "\u8D85\u65F6\u544A\u8B66", hint: "\u4EFB\u52A1\u5165\u961F\u3001\u5F00\u59CB\u6216\u6267\u884C\u8D85\u8FC7\u9608\u503C\u65F6\u53EA\u4EA7\u751F\u544A\u8B66\uFF0C\u4E0D\u81EA\u52A8\u53D6\u6D88\u3001\u91CD\u6D3E\u6216\u4EE3\u66FF\u9A8C\u6536\uFF1B0 \u79D2\u8868\u793A\u8BE5\u9636\u6BB5\u7ACB\u5373\u544A\u8B66\u3002" }
      ];
      const CONFIG_FIELDS = [
        { key: "autoClaimEnabled", group: "auto", type: "toggle", label: "\u7A7A\u95F2\u6210\u5458\u81EA\u52A8\u9886\u53D6", default: true, hint: "\u5173\u95ED\u540E\u4E0D\u81EA\u52A8\u628A\u672A\u5206\u6D3E\u4EFB\u52A1\u4EA4\u7ED9\u6210\u5458\uFF1B\u624B\u52A8\u9886\u53D6\u3001\u5206\u6D3E\u548C\u9A8C\u6536\u4ECD\u53EF\u4F7F\u7528\u3002" },
        { key: "autoReviewEnabled", group: "auto", type: "toggle", label: "\u81EA\u52A8\u8BC4\u5BA1\u901A\u77E5", default: true, hint: "\u5173\u95ED\u540E\u4EFB\u52A1\u8FDB\u5165\u5F85\u590D\u6838\u4E0D\u4F1A\u81EA\u52A8\u901A\u77E5\u8BC4\u5BA1\u5E2D\uFF1Bowner \u4ECD\u53EF\u4EBA\u5DE5\u9A8C\u6536\u3002" },
        { key: "taskTimeoutAlertsEnabled", group: "auto", type: "toggle", label: "\u4EFB\u52A1\u8D85\u65F6\u544A\u8B66", default: true, hint: "\u5173\u95ED\u540E\u4E0D\u4EA7\u751F\u65B0\u7684\u5165\u961F/\u5F00\u59CB/\u6267\u884C\u544A\u8B66\uFF1B\u5DF2\u6709\u544A\u8B66\u4FDD\u7559\u3002" },
        { key: "staleTaskMs", group: "auto", type: "number", label: "\u4EFB\u52A1\u9648\u65E7\u9608\u503C", unit: "seconds", unitLabel: "\u79D2", min: 60, max: 604800, step: 1, default: 432e5, hint: "\u6709\u6D3B\u8DC3\u6307\u6D3E\u7684\u4EFB\u52A1\u8D85\u8FC7\u6B64\u65F6\u95F4\u65E0\u62A5\u544A/\u8FDB\u5C55\u65F6\u4EA7\u751F\u6D3E\u751F\u5065\u5EB7\u544A\u8B66\uFF1B\u4E0D\u81EA\u52A8\u5173\u4EFB\u52A1\u3002" },
        { key: "maxAutoConcurrent", group: "auto", type: "number", label: "\u81EA\u52A8\u5E76\u53D1\u4E0A\u9650", unit: "raw", unitLabel: "\u5E76\u53D1", min: 1, max: 100, step: 1, default: 2, hint: "\u6BCF\u4E2A\u56E2\u4F53\u540C\u65F6\u6D3B\u52A8\u7684\u81EA\u52A8\u6D88\u606F\u4E0A\u9650\u3002" },
        { key: "maxAutoPendingPerTarget", group: "auto", type: "number", label: "\u6BCF\u76EE\u6807\u6D3B\u52A8\u81EA\u52A8\u6D88\u606F", unit: "raw", unitLabel: "\u6761", min: 1, max: 10, step: 1, default: 1, hint: "\u540C\u4E00\u76EE\u6807\u540C\u65F6\u6700\u591A\u4FDD\u7559\u7684\u6D3B\u52A8\u81EA\u52A8\u6D88\u606F\u6570\u3002" },
        { key: "maxAutoQueuePerTarget", group: "auto", type: "number", label: "\u6BCF\u76EE\u6807\u81EA\u52A8\u961F\u5217\u4E0A\u9650", unit: "raw", unitLabel: "\u6761", min: 1, max: 100, step: 1, default: 8, hint: "\u540C\u4E00\u76EE\u6807\u7684\u6301\u4E45\u5316\u81EA\u52A8\u7B49\u5F85\u961F\u5217\u4E0A\u9650\u3002" },
        { key: "maxAutoQueueTotal", group: "auto", type: "number", label: "\u81EA\u52A8\u961F\u5217\u603B\u4E0A\u9650", unit: "raw", unitLabel: "\u6761", min: 1, max: 1e3, step: 1, default: 32, hint: "\u6574\u4E2A\u56E2\u4F53\u7684\u81EA\u52A8\u7B49\u5F85\u961F\u5217\u603B\u4E0A\u9650\u3002" },
        { key: "autoWindowMs", group: "chain", type: "number", label: "\u5524\u9192\u7A97\u53E3\u957F\u5EA6", unit: "seconds", unitLabel: "\u79D2", min: 60, max: 86400, step: 1, default: 600, hint: "\u6EDA\u52A8\u5524\u9192\u9884\u7B97\u7A97\u53E3\uFF1B\u5DF2\u6709\u81EA\u52A8\u94FE\u4FDD\u7559\u521B\u5EFA\u65F6\u7684\u503C\u3002" },
        { key: "maxAutoWakesPerWindow", group: "chain", type: "number", label: "\u7A97\u53E3\u5185\u5524\u9192\u914D\u989D", unit: "raw", unitLabel: "\u6B21", min: 1, max: 1e3, step: 1, default: 12, hint: "\u7A97\u53E3\u5185\u6700\u591A\u9884\u7559\u7684\u81EA\u52A8\u5524\u9192\u6B21\u6570\uFF1B\u5DF2\u6709\u81EA\u52A8\u94FE\u4FDD\u7559\u521B\u5EFA\u65F6\u7684\u503C\u3002" },
        { key: "maxHop", group: "chain", type: "number", label: "\u81EA\u52A8\u94FE\u6700\u5927\u8DF3\u6570", unit: "raw", unitLabel: "\u8DF3", min: 1, max: 64, step: 1, default: 6, hint: "\u65B0\u5EFA\u81EA\u52A8\u94FE\u7684\u6700\u5927\u8DF3\u6570\uFF1B\u5DF2\u6709\u94FE\u4FDD\u7559\u539F\u9884\u7B97\u3002" },
        { key: "maxAutoMessages", group: "chain", type: "number", label: "\u5355\u94FE\u6700\u5927\u6D88\u606F\u6570", unit: "raw", unitLabel: "\u6761", min: 1, max: 1e3, step: 1, default: 24, hint: "\u65B0\u5EFA\u81EA\u52A8\u94FE\u7684\u6700\u5927\u6D88\u606F\u6570\uFF1B\u5DF2\u6709\u94FE\u4FDD\u7559\u539F\u9884\u7B97\u3002" },
        { key: "maxAutoTurns", group: "chain", type: "number", label: "\u5355\u94FE\u6700\u5927\u8F6E\u6B21", unit: "raw", unitLabel: "\u8F6E", min: 1, max: 1e3, step: 1, default: 12, hint: "\u65B0\u5EFA\u81EA\u52A8\u94FE\u7684\u6700\u5927\u8F6E\u6B21\u6570\uFF1B\u5DF2\u6709\u94FE\u4FDD\u7559\u539F\u9884\u7B97\u3002" },
        { key: "repeatedEdgeLimit", group: "chain", type: "number", label: "\u91CD\u590D\u6D88\u606F\u7194\u65AD\u9608\u503C", unit: "raw", unitLabel: "\u6B21", min: 2, max: 50, step: 1, default: 3, hint: "\u540C\u4E00\u65B9\u5411\u3001\u540C\u4E00\u6587\u672C\u7684\u91CD\u590D\u81EA\u52A8\u6D88\u606F\u8FBE\u5230\u9608\u503C\u540E\u7194\u65AD\u3002" },
        { key: "maxMessageChars", group: "content", type: "number", label: "\u5355\u6761\u6D88\u606F\u6700\u5927\u5B57\u7B26", unit: "raw", unitLabel: "\u5B57\u7B26", min: 100, max: 2e5, step: 1, default: 16e3, hint: "\u5355\u6761\u6D88\u606F\u4F1A\u6309\u6B64\u4E0A\u9650\u622A\u65AD\u6216\u62D2\u7EDD\u3002" },
        { key: "maxDocChars", group: "content", type: "number", label: "\u6587\u672C\u8D44\u6599\u6700\u5927\u5B57\u7B26", unit: "raw", unitLabel: "\u5B57\u7B26", min: 100, max: 1e7, step: 1, default: 262144, hint: "\u6587\u672C\u8D44\u6599\u5355\u4E2A\u4FEE\u8BA2\u7684\u6700\u5927\u5B57\u7B26\u6570\u3002" },
        { key: "maxAttachmentBytes", group: "content", type: "number", label: "\u5355\u4E2A\u9644\u4EF6\u4E0A\u9650", unit: "mb", unitLabel: "MB", min: 0.1, max: 100, step: 0.1, default: 20, hint: "\u4E0A\u4F20\u9644\u4EF6\u7684\u5355\u6587\u4EF6\u5927\u5C0F\u4E0A\u9650\u3002" },
        { key: "maxAttachmentReadBytes", group: "content", type: "number", label: "\u5355\u6B21\u9644\u4EF6\u8BFB\u53D6\u4E0A\u9650", unit: "kb", unitLabel: "KB", min: 1, max: 10240, step: 1, default: 64, hint: "matrix_doc \u8BFB\u53D6\u6587\u672C\u9644\u4EF6\u65F6\u5355\u6B21\u6700\u5927\u8BFB\u53D6\u91CF\u3002" },
        { key: "clearConfirmationTtlMs", group: "content", type: "number", label: "\u6E05\u961F\u786E\u8BA4\u6709\u6548\u671F", unit: "seconds", unitLabel: "\u79D2", min: 5, max: 600, step: 1, default: 60, hint: "\u670D\u52A1\u7AEF\u7B7E\u53D1\u7684\u6E05\u961F\u786E\u8BA4\u9ED8\u8BA4\u6709\u6548\u671F\u3002" },
        { key: "queuedMs", group: "timeout", type: "number", label: "\u5165\u961F\u8D85\u65F6", unit: "seconds", unitLabel: "\u79D2", min: 0, max: 604800, step: 1, default: 300, hint: "\u81EA\u52A8\u6D88\u606F\u5165\u961F\u540E\u8D85\u8FC7\u6B64\u65F6\u95F4\u4EA7\u751F\u5165\u961F\u544A\u8B66\u3002" },
        { key: "startedMs", group: "timeout", type: "number", label: "\u5F00\u59CB\u8D85\u65F6", unit: "seconds", unitLabel: "\u79D2", min: 0, max: 604800, step: 1, default: 120, hint: "\u6D88\u606F\u5DF2\u5F00\u59CB\u4F46\u672A\u8FDB\u5165\u6267\u884C\u65F6\u8D85\u8FC7\u6B64\u65F6\u95F4\u4EA7\u751F\u5F00\u59CB\u544A\u8B66\u3002" },
        { key: "executingMs", group: "timeout", type: "number", label: "\u6267\u884C\u8D85\u65F6", unit: "seconds", unitLabel: "\u79D2", min: 0, max: 604800, step: 1, default: 1800, hint: "\u6267\u884C\u4E2D\u8D85\u8FC7\u6B64\u65F6\u95F4\u4EA7\u751F\u6267\u884C\u544A\u8B66\u3002" }
      ];
      function configRawValue(limits, field) {
        const source = field.group === "timeout" ? limits?.taskTimeouts ?? {} : limits ?? {};
        return source[field.key] ?? field.default;
      }
      function configDisplayValue(limits, field) {
        const raw = configRawValue(limits, field);
        if (field.type === "toggle") return !!raw;
        const number = Number(raw);
        if (!Number.isFinite(number)) return "";
        if (field.unit === "seconds") return String(Number((number / 1e3).toFixed(3)));
        if (field.unit === "mb") return String(Number((number / 1048576).toFixed(3)));
        if (field.unit === "kb") return String(Number((number / 1024).toFixed(3)));
        return String(number);
      }
      function configDraftFromLimits(limits) {
        return Object.fromEntries(CONFIG_FIELDS.map((field) => [field.key, configDisplayValue(limits, field)]));
      }
      function statusTone(status) {
        if (["ended", "replied", "committed"].includes(status)) return "good";
        if (["accepted", "inbox", "claimed", "dispatching"].includes(status)) return "brand";
        if (["uncertain", "queued", "held"].includes(status)) return "warn";
        if (["failed", "cancelled", "closed_unknown"].includes(status)) return "error";
        return "neutral";
      }
      function statusSentence(status) {
        return {
          dispatching: "\u51C6\u5907\u53D1\u9001\u3002",
          accepted: "\u5DF2\u4EA4\u7ED9 DSH\uFF0C\u7B49\u5F85\u76EE\u6807\u4F1A\u8BDD\u63A5\u6536\u3002",
          inbox: "\u5DF2\u8FDB\u5165\u76EE\u6807\u6536\u4EF6\u7BB1\uFF0C\u7B49\u5F85\u53D6\u8D70\u3002",
          claimed: "\u76EE\u6807\u4F1A\u8BDD\u5DF2\u53D6\u8D70\u6D88\u606F\u3002",
          committed: "\u6D88\u606F\u5DF2\u5199\u5165\u76EE\u6807\u4F1A\u8BDD\u3002",
          ended: "\u8F6E\u6B21\u7ED3\u675F\uFF0C\u7B49\u5F85\u4E0B\u4E00\u6B65\u6307\u4EE4\u3002",
          ended_before_admission: "\u672A\u5199\u5165\u76EE\u6807\u4F1A\u8BDD\uFF0C\u8F6E\u6B21\u5DF2\u7ECF\u7ED3\u675F\u3002",
          replied: "\u76EE\u6807\u4F1A\u8BDD\u5DF2\u7ECF\u56DE\u590D\u3002",
          cancelled: "\u6295\u9012\u5DF2\u53D6\u6D88\u3002",
          failed: "\u6295\u9012\u5931\u8D25\u3002",
          uncertain: "\u6295\u9012\u7ED3\u679C\u4E0D\u660E\uFF0C\u9700\u8981\u4EBA\u5DE5\u6838\u5BF9\u3002",
          closed_unknown: "\u6295\u9012\u5DF2\u7531\u4EBA\u5DE5\u5173\u95ED\uFF0C\u7ED3\u679C\u4ECD\u7136\u4E0D\u660E\u3002",
          held: "\u961F\u5217\u5DF2\u51BB\u7ED3\uFF0C\u7B49\u5F85\u4EBA\u5DE5\u653E\u884C\u3002",
          queued: "\u6392\u961F\u7B49\u5F85\u76EE\u6807\u7A7A\u95F2\u3002"
        }[status] ?? (status || "\u72B6\u6001\u672A\u77E5");
      }
      function evidenceLabel(kind) {
        return {
          intent: "\u521B\u5EFA\u610F\u56FE",
          wake_reserved: "\u9884\u5360\u5524\u9192\u989D\u5EA6",
          wake_reservation_revoked: "\u64A4\u9500\u5524\u9192\u9884\u7559",
          wake_reserved_migrated: "\u8FC1\u79FB\u5524\u9192\u9884\u7559",
          accepted: "\u5DF2\u4EA4\u7ED9 DSH",
          dispatch_failed: "\u4EA4\u7ED9 DSH \u5931\u8D25",
          dispatch_persist_failed: "\u53D1\u9001\u524D\u6301\u4E45\u5316\u5931\u8D25",
          queued: "\u8FDB\u5165\u81EA\u52A8\u7B49\u5F85\u961F\u5217",
          queue_dispatching: "\u4ECE\u961F\u5217\u51C6\u5907\u53D1\u9001",
          queue_released: "\u961F\u5217\u653E\u884C",
          queue_manually_released: "\u4EBA\u5DE5\u653E\u884C\u961F\u5217\u6D88\u606F",
          queue_dispatch_persist_failed: "\u961F\u5217\u53D1\u9001\u524D\u6301\u4E45\u5316\u5931\u8D25",
          queue_frozen: "\u961F\u5217\u51BB\u7ED3",
          queue_cancelled: "\u961F\u5217\u53D6\u6D88",
          inbox_inserted: "\u5DF2\u5165\u6536\u4EF6\u7BB1",
          requeued: "\u91CD\u65B0\u6392\u961F",
          claimed: "\u5DF2\u88AB\u53D6\u8D70",
          committed: "\u5DF2\u5199\u5165\u4F1A\u8BDD",
          turn_ended: "\u8F6E\u6B21\u7ED3\u675F",
          discarded: "\u5DF2\u4E22\u5F03",
          restart_uncertain: "\u91CD\u542F\u540E\u5F85\u6838\u5BF9",
          reconciled: "\u5DF2\u6838\u5BF9\u4F1A\u8BDD\u65E5\u5FD7",
          reconcile_error: "\u6838\u5BF9\u4F1A\u8BDD\u65E5\u5FD7\u51FA\u9519",
          reconcile_failed: "\u6838\u5BF9\u672A\u901A\u8FC7",
          mark_failed: "\u4EBA\u5DE5\u6807\u8BB0\u5931\u8D25",
          close_unknown: "\u4EBA\u5DE5\u5173\u95ED\u4E0D\u660E\u6295\u9012"
        }[kind] ?? kind;
      }
      function Icon({ size = 18 }) {
        return /* @__PURE__ */ React.createElement("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.7", "aria-hidden": "true" }, /* @__PURE__ */ React.createElement("rect", { x: "3", y: "3", width: "7", height: "7", rx: "1.5" }), /* @__PURE__ */ React.createElement("rect", { x: "14", y: "3", width: "7", height: "7", rx: "1.5" }), /* @__PURE__ */ React.createElement("rect", { x: "3", y: "14", width: "7", height: "7", rx: "1.5" }), /* @__PURE__ */ React.createElement("rect", { x: "14", y: "14", width: "7", height: "7", rx: "1.5" }), /* @__PURE__ */ React.createElement("path", { d: "M10 6.5h4M10 17.5h4M6.5 10v4M17.5 10v4" }));
      }
      function PanelIcon({ kind, size = 16 }) {
        const common = { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true };
        if (kind === "network") return /* @__PURE__ */ React.createElement("svg", { ...common }, /* @__PURE__ */ React.createElement("circle", { cx: "5.5", cy: "5.5", r: "2.4" }), /* @__PURE__ */ React.createElement("circle", { cx: "18.5", cy: "5.5", r: "2.4" }), /* @__PURE__ */ React.createElement("circle", { cx: "12", cy: "18.5", r: "2.4" }), /* @__PURE__ */ React.createElement("path", { d: "M7.2 7.4l3.6 8.8M16.8 7.4l-3.6 8.8M7.9 5.5h8.2" }));
        if (kind === "collab") return /* @__PURE__ */ React.createElement("svg", { ...common }, /* @__PURE__ */ React.createElement("path", { d: "M4 7h9a5 5 0 0 1 5 5v5" }), /* @__PURE__ */ React.createElement("path", { d: "M18 17l3 3 3-3" }), /* @__PURE__ */ React.createElement("circle", { cx: "4", cy: "7", r: "1.5" }), /* @__PURE__ */ React.createElement("path", { d: "M4 17h5" }));
        if (kind === "tasks") return /* @__PURE__ */ React.createElement("svg", { ...common }, /* @__PURE__ */ React.createElement("rect", { x: "4", y: "4", width: "16", height: "16", rx: "3" }), /* @__PURE__ */ React.createElement("path", { d: "M8 12l2.6 2.6L16 9" }));
        if (kind === "queue") return /* @__PURE__ */ React.createElement("svg", { ...common }, /* @__PURE__ */ React.createElement("rect", { x: "4", y: "4", width: "16", height: "16", rx: "3" }), /* @__PURE__ */ React.createElement("path", { d: "M8 9h8M8 13h8M8 17h5" }));
        return /* @__PURE__ */ React.createElement("svg", { ...common }, /* @__PURE__ */ React.createElement("path", { d: "M3 12h4l2.2-6 3.6 12 2.2-6h6" }));
      }
      function Pill({ children, tone = "neutral", title }) {
        return /* @__PURE__ */ React.createElement("span", { className: `sm-pill ${tone}`, title }, children);
      }
      function EventDetailPanel({ message, kind, source, target, targetName }) {
        const missingEvidence = message?.evidenceTotal != null && message.evidenceTotal > (message.evidence?.length ?? 0);
        const [detail, setDetail] = useState(null);
        const [loading, setLoading] = useState(false);
        const [error, setError] = useState(null);
        useEffect(() => {
          if (!message || !missingEvidence) {
            setDetail(null);
            setLoading(false);
            setError(null);
            return void 0;
          }
          let disposed = false;
          setLoading(true);
          setError(null);
          request(`/messages/${encodeURIComponent(message.id)}`).then((body) => {
            if (disposed) return;
            setDetail(body.message ?? null);
          }).catch((err) => {
            if (!disposed) setError(errorText(err));
          }).finally(() => {
            if (!disposed) setLoading(false);
          });
          return () => {
            disposed = true;
          };
        }, [message?.id, message?.evidenceTotal, missingEvidence]);
        if (!message) return /* @__PURE__ */ React.createElement("div", { className: "sm-event-empty" }, "\u9009\u62E9\u4E8B\u4EF6\u67E5\u770B\u56DE\u6267\u94FE\u3002");
        const shown = detail ?? message;
        const evidence = Array.isArray(shown.evidence) ? shown.evidence : [];
        return /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("div", { className: "sm-event-detail-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-event-detail-type" }, /* @__PURE__ */ React.createElement("span", { className: `sm-panel-icon ${kind}` }, /* @__PURE__ */ React.createElement(PanelIcon, { kind })), /* @__PURE__ */ React.createElement("strong", null, eventKindLabel(kind)), /* @__PURE__ */ React.createElement(Pill, { tone: statusTone(shown.status) }, statusLabel(shown.status))), /* @__PURE__ */ React.createElement("div", { className: "sm-event-detail-meta" }, fmtDateTime(shown.createdAt ?? shown.queuedAt), " \xB7 \u8BB0\u5F55\u4E8E ", targetName, " \u7684\u77E9\u9635\u6295\u9012 \xB7 ", /* @__PURE__ */ React.createElement("span", { className: "sm-mono" }, shortId(shown.id))))), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-sub", style: { marginTop: 10 } }, "\u53C2\u4E0E\u8005"), /* @__PURE__ */ React.createElement("div", { className: "sm-participants", "aria-label": "\u4E8B\u4EF6\u53C2\u4E0E\u8005" }, /* @__PURE__ */ React.createElement("div", { className: "sm-participant source" }, /* @__PURE__ */ React.createElement("span", { className: `sm-participant-avatar ${source.tone}`, "aria-hidden": "true" }, source.initial), /* @__PURE__ */ React.createElement("div", { className: "sm-participant-text" }, /* @__PURE__ */ React.createElement("div", { className: "sm-participant-role" }, "\u53D1\u9001\u65B9"), /* @__PURE__ */ React.createElement("div", { className: "sm-participant-name" }, source.label), /* @__PURE__ */ React.createElement("div", { className: "sm-participant-sub" }, source.sub))), /* @__PURE__ */ React.createElement("div", { className: "sm-participant-arrow", "aria-hidden": "true" }, "\u2192"), /* @__PURE__ */ React.createElement("div", { className: "sm-participant target" }, /* @__PURE__ */ React.createElement("span", { className: `sm-participant-avatar ${target.tone}`, "aria-hidden": "true" }, target.initial), /* @__PURE__ */ React.createElement("div", { className: "sm-participant-text" }, /* @__PURE__ */ React.createElement("div", { className: "sm-participant-role" }, "\u63A5\u6536\u65B9"), /* @__PURE__ */ React.createElement("div", { className: "sm-participant-name" }, target.label), /* @__PURE__ */ React.createElement("div", { className: "sm-participant-sub" }, target.sub)))), /* @__PURE__ */ React.createElement("div", { className: "sm-event-detail-text" }, shown.text), /* @__PURE__ */ React.createElement("div", { className: "sm-event-notice" }, "\u77E9\u9635\u6295\u9012\u8BB0\u5F55\u4E0E\u76EE\u6807\u4F1A\u8BDD\u6B63\u6587\u5206\u5F00\u4FDD\u5B58\uFF1B\u8FD9\u91CC\u5C55\u793A\u6295\u9012\u72B6\u6001\u4E0E\u56DE\u6267\u94FE\uFF0C\u4E0D\u590D\u5236\u4F1A\u8BDD\u5168\u6587\u3002"), /* @__PURE__ */ React.createElement("div", { className: "sm-event-outcome" }, /* @__PURE__ */ React.createElement("span", { className: "sm-evidence-dot", "aria-hidden": "true" }), /* @__PURE__ */ React.createElement("span", null, statusSentence(shown.status))), /* @__PURE__ */ React.createElement("dl", { className: "sm-kv" }, /* @__PURE__ */ React.createElement("dt", null, "\u6D88\u606F"), /* @__PURE__ */ React.createElement("dd", { className: "sm-mono" }, shortId(shown.id)), /* @__PURE__ */ React.createElement("dt", null, "\u6295\u9012"), /* @__PURE__ */ React.createElement("dd", { className: "sm-mono" }, shortId(shown.deliveryId)), /* @__PURE__ */ React.createElement("dt", null, "\u94FE"), /* @__PURE__ */ React.createElement("dd", null, shortId(shown.chainId), " \xB7 hop ", shown.hop), /* @__PURE__ */ React.createElement("dt", null, "\u521B\u5EFA"), /* @__PURE__ */ React.createElement("dd", null, fmtDateTime(shown.createdAt ?? shown.queuedAt))), /* @__PURE__ */ React.createElement("hr", { className: "sm-divider" }), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-sub" }, "\u56DE\u6267\u94FE"), loading && /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u6B63\u5728\u52A0\u8F7D\u5B8C\u6574\u56DE\u6267\u94FE\u2026"), error && /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u5B8C\u6574\u56DE\u6267\u94FE\u52A0\u8F7D\u5931\u8D25\uFF08", error, "\uFF09\uFF0C\u4EC5\u663E\u793A\u6700\u8FD1\u56DE\u6267\u3002"), /* @__PURE__ */ React.createElement("div", { className: "sm-evidence-list" }, evidence.length === 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u6682\u65E0\u56DE\u6267\u8BC1\u636E\u3002"), evidence.map((item, index) => /* @__PURE__ */ React.createElement("div", { className: "sm-evidence-item", key: `${item.kind}-${index}` }, /* @__PURE__ */ React.createElement("span", { className: "sm-evidence-dot", "aria-hidden": "true" }), /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", null, evidenceLabel(item.kind), item.turn != null ? ` \xB7 \u8F6E\u6B21 ${item.turn}` : ""), /* @__PURE__ */ React.createElement("div", { className: "sm-evidence-meta" }, fmtTime(item.at), item.reason ? ` \xB7 ${item.reason}` : "", item.seq != null ? ` \xB7 seq ${item.seq}` : ""))))));
      }
      function Modal({ title, children, onClose }) {
        return /* @__PURE__ */ React.createElement("div", { className: "sm-modal-backdrop", role: "presentation", onMouseDown: (event) => {
          if (event.target === event.currentTarget) onClose?.();
        } }, /* @__PURE__ */ React.createElement("div", { className: "sm-modal", role: "dialog", "aria-modal": "true", "aria-label": title }, /* @__PURE__ */ React.createElement("div", { className: "sm-modal-head" }, /* @__PURE__ */ React.createElement("strong", null, title), /* @__PURE__ */ React.createElement("button", { className: "sm-icon-btn", onClick: onClose, "aria-label": "\u5173\u95ED" }, "\xD7")), children));
      }
      function Field({ label, hint, children }) {
        return /* @__PURE__ */ React.createElement("label", { className: "sm-field" }, /* @__PURE__ */ React.createElement("span", { className: "sm-field-label" }, label), children, hint && /* @__PURE__ */ React.createElement("span", { className: "sm-hint" }, hint));
      }
      function SplitTaskModal({ task, boundSeats, defaultSeatId, busy, onSubmit, onClose }) {
        const [rows, setRows] = useState(() => [{ id: 0 }, { id: 1 }]);
        const [nextRowId, setNextRowId] = useState(2);
        const [error, setError] = useState(null);
        const addRow = () => {
          if (rows.length >= 20) return;
          setRows((current) => [...current, { id: nextRowId }]);
          setNextRowId(nextRowId + 1);
        };
        const removeRow = (id) => setRows((current) => current.length <= 2 ? current : current.filter((row) => row.id !== id));
        const submit = (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          const titles = data.getAll("title");
          const descriptions = data.getAll("description");
          const seatIds = data.getAll("seatId");
          const subtasks = titles.map((title, index) => ({
            title: String(title ?? "").trim(),
            description: String(descriptions[index] ?? ""),
            seatId: String(seatIds[index] ?? "") || void 0
          }));
          if (subtasks.some((row) => !row.title)) {
            setError("\u8BF7\u4E3A\u6BCF\u4E2A\u5B50\u4EFB\u52A1\u586B\u5199\u6807\u9898\u3002");
            return;
          }
          setError(null);
          onSubmit(subtasks);
        };
        return /* @__PURE__ */ React.createElement(Modal, { title: `\u62C6\u5206\u4E3A\u5B50\u4EFB\u52A1\uFF1A${task.title}`, onClose }, /* @__PURE__ */ React.createElement("p", { className: "sm-hint" }, "\u62C6\u5206\u540E\u7236\u4EFB\u52A1\u53EA\u6C47\u603B\u8FDB\u5EA6\uFF0C\u7531\u5B50\u4EFB\u52A1\u5206\u522B\u5206\u6D3E\u3001\u6267\u884C\u548C\u9A8C\u6536\uFF1B\u5168\u90E8\u5B50\u4EFB\u52A1\u9A8C\u6536\u901A\u8FC7\u540E\u7236\u4EFB\u52A1\u81EA\u52A8\u5B8C\u6210\u3002\u5B50\u4EFB\u52A1\u4F1A\u7EE7\u627F\u7236\u4EFB\u52A1\u7684\u4F9D\u8D56\u3002\u8BF7\u81F3\u5C11\u586B\u5199 2 \u4E2A\u5B50\u4EFB\u52A1\u3002"), /* @__PURE__ */ React.createElement("form", { className: "sm-form", onSubmit: submit }, /* @__PURE__ */ React.createElement("div", { className: "sm-split-list" }, rows.map((row, index) => /* @__PURE__ */ React.createElement("div", { className: "sm-split-row", key: row.id }, /* @__PURE__ */ React.createElement("div", { className: "sm-row", style: { justifyContent: "space-between" } }, /* @__PURE__ */ React.createElement("strong", { className: "sm-split-index" }, "\u5B50\u4EFB\u52A1 ", index + 1), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", disabled: busy || rows.length <= 2, onClick: () => removeRow(row.id) }, "\u79FB\u9664")), /* @__PURE__ */ React.createElement("div", { className: "sm-row", style: { alignItems: "flex-start" } }, /* @__PURE__ */ React.createElement("div", { style: { flex: "1 1 260px" } }, /* @__PURE__ */ React.createElement(Field, { label: "\u6807\u9898" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "title", maxLength: 200, required: true }))), /* @__PURE__ */ React.createElement("div", { style: { flex: "0 1 190px" } }, /* @__PURE__ */ React.createElement(Field, { label: "\u8D1F\u8D23\u4EBA\u5E2D\u4F4D" }, /* @__PURE__ */ React.createElement("select", { className: "sm-select", name: "seatId", defaultValue: defaultSeatId || "" }, /* @__PURE__ */ React.createElement("option", { value: "" }, "\u6682\u4E0D\u5206\u6D3E"), boundSeats.map((seat) => /* @__PURE__ */ React.createElement("option", { key: seat.id, value: seat.id }, seat.label)))))), /* @__PURE__ */ React.createElement(Field, { label: "\u8BF4\u660E\uFF08\u53EF\u9009\uFF09" }, /* @__PURE__ */ React.createElement("textarea", { className: "sm-textarea", name: "description", rows: 2, maxLength: 8e3 }))))), error && /* @__PURE__ */ React.createElement("div", { className: "sm-error" }, error), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", disabled: busy || rows.length >= 20, onClick: addRow }, "\u6DFB\u52A0\u5B50\u4EFB\u52A1"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "submit", disabled: busy || rows.length < 2 }, busy ? "\u5904\u7406\u4E2D\u2026" : "\u786E\u8BA4\u62C6\u5206"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", onClick: onClose }, "\u53D6\u6D88"))));
      }
      const CSS = `
      .sm-root {
        height:100%; min-height:0; max-width:100%; overflow:auto; overflow-x:hidden; box-sizing:border-box;
        --sm-accent-purple:#a184ff; --sm-accent-blue:#62a8ff; --sm-accent-green:#54c99b;
        --sm-accent-cyan:#59c4d6; --sm-accent-orange:#e7ad60;
        padding:18px 24px 44px;
        background:
          radial-gradient(1100px 380px at 12% -10%, color-mix(in srgb, var(--dsw-alias-brand-primary) 11%, transparent), transparent 72%),
          var(--dsw-alias-bg-base);
        color:var(--dsw-alias-label-primary); font-family:inherit;
      }
      .sm-shell { width:100%; min-width:0; max-width:clamp(1500px, 90vw, 2400px); margin:0 auto; display:flex; flex-direction:column; gap:14px; }
      .sm-header { display:flex; justify-content:space-between; align-items:flex-start; gap:12px 18px; flex-wrap:wrap; }
      .sm-header-copy { display:flex; flex-direction:column; gap:4px; min-width:0; }
      .sm-title-row { display:flex; align-items:flex-start; gap:10px; min-width:0; }
      .sm-mark { flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center; width:34px; height:34px; border-radius:10px; color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 13%, var(--dsw-alias-bg-layer-1)); border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 28%, var(--dsw-alias-border-l1)); }
      .sm-eyebrow { display:inline-flex; align-items:center; gap:6px; margin-bottom:2px; font-size:10px; font-weight:650; letter-spacing:.12em; text-transform:uppercase; color:var(--dsw-alias-label-secondary); }
      .sm-eyebrow::before { content:""; width:5px; height:5px; border-radius:50%; background:var(--dsw-alias-brand-primary); box-shadow:0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent); }
      .sm-title { font-size:22px; line-height:1.2; font-weight:680; letter-spacing:.01em; }
      .sm-title-sub { font-weight:450; color:var(--dsw-alias-label-secondary); }
      .sm-header-actions { justify-content:flex-end; }
      .sm-subtle { color:var(--dsw-alias-label-secondary); font-size:13px; }
      .sm-groupbar { display:flex; align-items:center; gap:8px; flex-wrap:wrap; min-width:0; padding:9px 12px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 82%, transparent); }
      .sm-group-label { font-size:12px; font-weight:650; color:var(--dsw-alias-label-secondary); }
      .sm-group-select { width:auto; min-width:180px; max-width:min(360px, 100%); }
      .sm-group-project { flex:1 1 220px; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:12px; color:var(--dsw-alias-label-secondary); }
      .sm-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .sm-grow { flex:1 1 auto; }
      .sm-btn { border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); border-radius:8px; padding:7px 11px; font:inherit; font-size:13px; cursor:pointer; line-height:1.2; transition:background .15s ease, border-color .15s ease, color .15s ease; }
      .sm-btn:hover:not(:disabled) { background:var(--dsw-alias-bg-layer-2); }
      .sm-btn:disabled { opacity:.45; cursor:not-allowed; }
      .sm-btn.primary { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 58%, var(--dsw-alias-border-l2)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 11%, var(--dsw-alias-bg-layer-1)); font-weight:650; }
      .sm-btn.primary:hover:not(:disabled) { background:color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, var(--dsw-alias-bg-layer-2)); }
      .sm-btn.danger { color:var(--dsw-alias-state-error-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-border-l2)); }
      .sm-icon-btn { border:0; background:transparent; color:var(--dsw-alias-label-secondary); font-size:20px; line-height:1; cursor:pointer; padding:2px 5px; }
      .sm-toolbar { display:flex; align-items:stretch; justify-content:space-between; gap:10px 14px; flex-wrap:wrap; min-width:0; }
      .sm-nav { display:flex; align-items:center; min-width:0; }
      .sm-tabs { display:flex; align-items:center; gap:4px; padding:4px; border:1px solid var(--dsw-alias-border-l1); border-radius:11px; background:var(--dsw-alias-bg-layer-1); flex-wrap:wrap; }
      .sm-tab { border:0; background:transparent; color:var(--dsw-alias-label-secondary); padding:7px 12px; border-radius:8px; font:inherit; font-size:13px; font-weight:550; cursor:pointer; line-height:1.2; transition:background .15s ease, color .15s ease, box-shadow .15s ease; }
      .sm-tab:hover { color:var(--dsw-alias-label-primary); }
      .sm-tab.active { background:color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-2)); color:var(--dsw-alias-label-primary); font-weight:650; box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent); }
      .sm-metrics { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:8px; flex:1 1 560px; max-width:760px; min-width:0; }
      .sm-metric { position:relative; min-width:0; padding:10px 12px 11px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:linear-gradient(180deg, color-mix(in srgb, var(--dsw-alias-bg-layer-2) 42%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1)); overflow:hidden; }
      .sm-metric::after { content:""; position:absolute; left:12px; right:12px; bottom:0; height:2px; border-radius:2px 2px 0 0; background:var(--dsw-alias-brand-primary); opacity:.35; }
      .sm-metric-label { font-size:11px; color:var(--dsw-alias-label-secondary); letter-spacing:.02em; }
      .sm-metric-value { margin-top:3px; font-size:19px; font-weight:680; line-height:1.2; overflow-wrap:anywhere; }
      .sm-metric-hint { margin-top:2px; font-size:10px; color:var(--dsw-alias-label-secondary); line-height:1.35; }
      .sm-subnav { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
      .sm-subnav .sm-tab { border:1px solid transparent; }
      .sm-subnav .sm-tab.active { border-color:var(--dsw-alias-border-l1); box-shadow:none; background:var(--dsw-alias-bg-layer-1); }
      .sm-card { background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l1); border-radius:12px; padding:16px; min-width:0; }
      .sm-card.flat { background:var(--dsw-alias-bg-base); }
      .sm-card-head { display:flex; justify-content:space-between; gap:10px; align-items:flex-start; }
      .sm-card-title { font-size:14px; font-weight:650; }
      .sm-pill { display:inline-flex; align-items:center; border:1px solid var(--dsw-alias-border-l2); border-radius:999px; padding:2px 8px; font-size:12px; color:var(--dsw-alias-label-secondary); background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 55%, transparent); white-space:nowrap; }
      .sm-pill.warn { color:var(--dsw-alias-state-warn-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 70%, var(--dsw-alias-border-l2)); background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent); }
      .sm-pill.error { color:var(--dsw-alias-state-error-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 70%, var(--dsw-alias-border-l2)); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
      .sm-pill.good { color:var(--dsw-alias-state-success-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 70%, var(--dsw-alias-border-l2)); background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); }
      .sm-pill.brand { color:var(--dsw-alias-brand-primary); border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 70%, var(--dsw-alias-border-l2)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent); }
      .sm-panel { min-width:0; background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l1); border-radius:14px; overflow:hidden; }
      .sm-panel-head { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; padding:12px 14px 0; flex-wrap:wrap; }
      .sm-panel-title { display:flex; align-items:center; gap:7px; font-size:13px; font-weight:680; letter-spacing:.01em; }
      .sm-panel-title::before { content:""; width:6px; height:6px; flex:0 0 auto; border-radius:50%; background:var(--dsw-alias-brand-primary); box-shadow:0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); }
      .sm-panel-sub { margin-top:3px; font-size:12px; color:var(--dsw-alias-label-secondary); line-height:1.45; }
      .sm-panel-title.has-icon::before { display:none; }
      .sm-panel-title.has-icon { gap:8px; }
      .sm-panel-icon { display:inline-flex; align-items:center; justify-content:center; width:24px; height:24px; flex:0 0 auto; border-radius:8px; border:1px solid color-mix(in srgb, currentColor 25%, transparent); background:color-mix(in srgb, currentColor 10%, transparent); }
      .sm-panel-icon.network { color:var(--sm-accent-purple); }
      .sm-panel-icon.collab { color:var(--sm-accent-blue); }
      .sm-panel-icon.tasks { color:var(--sm-accent-green); }
      .sm-panel-icon.events { color:var(--sm-accent-cyan); }
      .sm-panel-icon.queue { color:var(--sm-accent-orange); }
      .sm-panel-icon.message { color:var(--sm-accent-blue); }
      .sm-panel-icon.report { color:var(--sm-accent-green); }
      .sm-panel-icon.delegate { color:var(--sm-accent-purple); }
      .sm-panel-body { padding:12px 14px 14px; min-width:0; }
      .sm-monitor-toolbar { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; flex-wrap:wrap; padding:12px 14px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 30%, transparent); }
      .sm-monitor-toolbar-copy { display:flex; flex-direction:column; gap:3px; flex:1 1 360px; min-width:0; }
      .sm-monitor-toolbar-title { font-size:16px; font-weight:680; letter-spacing:.01em; }
      .sm-monitor-toolbar-actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:8px; }
      .sm-monitor-stats { display:flex; align-items:center; flex-wrap:wrap; gap:5px 12px; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-monitor-stats span { white-space:nowrap; }
      .sm-monitor-stats strong { color:var(--dsw-alias-label-primary); font-size:13px; }
      .sm-monitor-stats span.warn strong { color:var(--dsw-alias-state-warn-primary); }
      .sm-monitor-mode-toggle { display:inline-flex; padding:2px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 35%, transparent); }
      .sm-monitor-mode-toggle button { appearance:none; border:0; border-radius:6px; padding:5px 10px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:11px; cursor:pointer; }
      .sm-monitor-mode-toggle button.active { background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); box-shadow:0 1px 2px color-mix(in srgb, var(--dsw-alias-bg-base) 30%, transparent); }
      .sm-monitor-control { display:flex; flex-direction:column; gap:10px; }
      .sm-monitor-control-head { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; flex-wrap:wrap; }
      .sm-monitor-seat-picker { display:flex; align-items:center; gap:8px 14px; flex-wrap:wrap; }
      .sm-monitor-focus-actions { align-items:center; flex-wrap:wrap; }
      .sm-dashboard-grid { display:grid; grid-template-columns:minmax(0, 1.18fr) minmax(0, .82fr); gap:12px; align-items:stretch; }
      .sm-dashboard-side { display:flex; flex-direction:column; gap:12px; min-width:0; }
      .sm-seat-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px; }
      .sm-seat-card { padding:12px; border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 28%, var(--dsw-alias-bg-layer-1)); transition:background .15s ease, border-color .15s ease; }
      .sm-seat-card:hover { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 38%, var(--dsw-alias-border-l1)); }
      .sm-seat-head { display:flex; justify-content:space-between; align-items:flex-start; gap:8px; }
      .sm-seat-identity { display:flex; align-items:flex-start; gap:9px; min-width:0; }
      .sm-seat-avatar { flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center; width:30px; height:30px; border-radius:9px; font-size:12px; font-weight:700; color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, var(--dsw-alias-bg-layer-2)); border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 25%, var(--dsw-alias-border-l1)); }
      .sm-seat-title { display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-weight:650; }
      .sm-persona { margin:8px 0 10px; padding:8px 10px; border-left:2px solid var(--dsw-alias-brand-primary); border-radius:0 8px 8px 0; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 7%, transparent); color:var(--dsw-alias-label-secondary); font-size:11px; line-height:1.5; }
      .sm-persona strong { display:block; margin-bottom:3px; font-weight:600; }
      .sm-persona-text { display:block; max-height:140px; overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; }
      .sm-seat-meta { margin-top:3px; font-size:11px; line-height:1.45; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-actions { display:flex; gap:6px; flex-wrap:wrap; margin-top:10px; }
      .sm-mono { font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:12px; }
      .sm-alert { border:1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 60%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 7%, transparent); border-radius:10px; padding:10px 12px; color:var(--dsw-alias-state-warn-primary); font-size:13px; }
      .sm-error { border:1px solid var(--dsw-alias-state-error-primary); border-radius:10px; padding:10px 12px; color:var(--dsw-alias-state-error-primary); font-size:13px; }
      .sm-success { border:1px solid var(--dsw-alias-state-success-primary); border-radius:10px; padding:10px 12px; color:var(--dsw-alias-state-success-primary); font-size:13px; }
      .sm-field { display:flex; flex-direction:column; gap:5px; min-width:0; }
      .sm-field-label { font-size:12px; color:var(--dsw-alias-label-secondary); }
      .sm-hint { font-size:12px; color:var(--dsw-alias-label-secondary); line-height:1.45; }
      .sm-input, .sm-textarea, .sm-select { box-sizing:border-box; width:100%; border:1px solid var(--dsw-alias-border-l2); border-radius:8px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:13px; padding:8px 9px; }
      .sm-textarea { resize:vertical; min-height:88px; line-height:1.5; }
      .sm-form { display:flex; flex-direction:column; gap:10px; }
      .sm-config-form { display:flex; flex-direction:column; gap:12px; }
      .sm-config-toolbar { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; padding:12px 14px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 30%, transparent); }
      .sm-config-toolbar-copy { display:flex; flex-direction:column; gap:3px; min-width:0; }
      .sm-config-toolbar-title { font-size:16px; font-weight:680; letter-spacing:.01em; }
      .sm-config-toolbar-actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:8px; }
      .sm-config-synced { font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-config-layout { display:grid; grid-template-columns:minmax(196px, 232px) minmax(0, 1fr); gap:12px; align-items:start; }
      .sm-config-side { position:sticky; top:12px; min-width:0; }
      .sm-config-side-panel { display:flex; flex-direction:column; gap:12px; padding:12px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:var(--dsw-alias-bg-layer-1); }
      .sm-config-side-head { display:flex; flex-direction:column; gap:3px; min-width:0; }
      .sm-config-side-title { font-size:11px; letter-spacing:.08em; text-transform:uppercase; color:var(--dsw-alias-label-secondary); }
      .sm-config-side-group { font-size:14px; font-weight:650; overflow-wrap:anywhere; }
      .sm-config-side-path { font-size:11px; line-height:1.4; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; margin-bottom:4px; }
      .sm-config-nav { display:flex; flex-direction:column; gap:4px; }
      .sm-config-nav-btn { display:flex; flex-direction:column; align-items:stretch; gap:3px; width:100%; padding:8px 10px; border:1px solid transparent; border-radius:8px; background:transparent; color:var(--dsw-alias-label-primary); font:inherit; text-align:left; cursor:pointer; }
      .sm-config-nav-btn:hover { background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 45%, transparent); }
      .sm-config-nav-btn.active { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent); box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary); }
      .sm-config-nav-main { display:flex; align-items:center; gap:6px; min-width:0; }
      .sm-config-nav-title { font-size:13px; font-weight:650; }
      .sm-config-nav-meta { font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-config-nav-dot { width:6px; height:6px; border-radius:50%; flex:0 0 auto; background:var(--dsw-alias-state-warn-primary); }
      .sm-config-side-foot { display:flex; flex-direction:column; gap:6px; align-items:flex-start; padding-top:10px; border-top:1px solid var(--dsw-alias-border-l1); }
      .sm-config-main-card { display:flex; flex-direction:column; gap:14px; min-width:0; padding:14px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:var(--dsw-alias-bg-layer-1); }
      .sm-config-card-head { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; }
      .sm-config-switch-list { display:flex; flex-direction:column; gap:8px; }
      .sm-config-switch-row { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; min-width:0; padding:12px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); cursor:pointer; }
      .sm-config-switch-copy { display:flex; flex-direction:column; gap:3px; min-width:0; font-size:13px; }
      .sm-switch { appearance:none; -webkit-appearance:none; position:relative; display:inline-block; flex:0 0 auto; width:40px; height:22px; margin:1px 0 0; padding:0; border:1px solid var(--dsw-alias-border-l2); border-radius:999px; background:var(--dsw-alias-bg-base); cursor:pointer; transition:background .15s ease, border-color .15s ease; }
      .sm-switch::after { content:""; position:absolute; top:2px; left:2px; width:16px; height:16px; border-radius:50%; background:var(--dsw-alias-label-secondary); transition:transform .15s ease, background .15s ease; }
      .sm-switch:checked { border-color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 82%, var(--dsw-alias-bg-base)); }
      .sm-switch:checked::after { transform:translateX(18px); background:var(--dsw-alias-bg-base); }
      .sm-switch:disabled { opacity:.45; cursor:not-allowed; }
      .sm-switch:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:2px; }
      .sm-config-subhead { margin-top:2px; padding-top:2px; border-top:1px dashed var(--dsw-alias-border-l1); font-size:11px; letter-spacing:.06em; text-transform:uppercase; color:var(--dsw-alias-label-secondary); }
      .sm-config-fields { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:12px 14px; align-items:start; }
      .sm-config-field { display:flex; flex-direction:column; gap:5px; min-width:0; }
      .sm-config-input-wrap { display:flex; align-items:center; gap:6px; min-width:0; }
      .sm-config-input-wrap .sm-input { flex:1 1 auto; min-width:0; }
      .sm-config-unit { flex:0 0 auto; min-width:26px; text-align:right; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-inline-form { display:flex; gap:8px; align-items:flex-end; flex-wrap:wrap; }
      .sm-inline-form .sm-field { flex:1 1 180px; }
      .sm-pane-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:12px; }
      .sm-pane { display:flex; flex-direction:column; gap:10px; min-height:280px; }
      .sm-pane-head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; }
      .sm-activity { display:flex; flex-direction:column; gap:7px; max-height:260px; overflow:auto; padding-right:2px; }
      .sm-activity-item { border:1px solid var(--dsw-alias-border-l1); border-radius:8px; padding:7px 8px; font-size:12px; line-height:1.5; white-space:pre-wrap; overflow-wrap:anywhere; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); }
      .sm-activity-item .meta { color:var(--dsw-alias-label-secondary); font-size:11px; margin-bottom:2px; }
      .sm-log { display:flex; flex-direction:column; gap:6px; max-height:300px; overflow:auto; }
      .sm-msg { border-left:2px solid var(--dsw-alias-border-l2); padding:3px 0 3px 8px; font-size:12px; line-height:1.5; overflow-wrap:anywhere; }
      .sm-msg.agent { border-left-color:var(--dsw-alias-brand-primary); }
      .sm-task-toolbar { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; flex-wrap:wrap; padding:12px 14px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 30%, transparent); }
      .sm-task-toolbar-copy { display:flex; flex-direction:column; gap:3px; flex:1 1 420px; min-width:0; }
      .sm-task-toolbar-title { font-size:16px; font-weight:680; letter-spacing:.01em; }
      .sm-task-toolbar-actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:8px; }
      .sm-task-view-toggle { display:inline-flex; padding:2px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 35%, transparent); }
      .sm-task-view-toggle button { appearance:none; border:0; border-radius:6px; padding:5px 10px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:11px; cursor:pointer; }
      .sm-task-view-toggle button.active { background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); box-shadow:0 1px 2px color-mix(in srgb, var(--dsw-alias-bg-base) 30%, transparent); }
      .sm-task-controls { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; }
      .sm-task-filters { display:flex; flex-wrap:wrap; gap:6px; min-width:0; }
      .sm-task-filter { display:inline-flex; align-items:center; gap:6px; padding:6px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; cursor:pointer; }
      .sm-task-filter:hover { background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 45%, transparent); }
      .sm-task-filter.active { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent); color:var(--dsw-alias-label-primary); }
      .sm-task-filter span { font-size:12px; }
      .sm-task-filter strong { min-width:18px; padding:1px 5px; border-radius:999px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 60%, transparent); font-size:11px; font-weight:650; text-align:center; color:var(--dsw-alias-label-secondary); }
      .sm-task-filter.active strong { color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
      .sm-task-page-search { flex:0 1 260px; min-width:180px; }
      .sm-task-worklist { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px; align-items:start; }
      .sm-task-create-grid { display:grid; grid-template-columns:minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1fr); gap:10px; }
      .sm-task-deps { display:flex; flex-wrap:wrap; gap:6px 12px; max-height:120px; overflow:auto; padding:8px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); }
      .sm-task-create-actions { flex-wrap:wrap; align-items:center; }
      .sm-task-empty { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px; padding:34px 16px; border:1px dashed var(--dsw-alias-border-l1); border-radius:12px; text-align:center; color:var(--dsw-alias-label-secondary); }
      .sm-task-empty-title { font-size:14px; font-weight:650; color:var(--dsw-alias-label-primary); }
      .sm-health-list { display:flex; flex-direction:column; gap:6px; }
      .sm-health-row { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; padding:8px 10px; border:1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, var(--dsw-alias-border-l1)); border-radius:9px; background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); min-width:0; }
      .sm-health-main { display:flex; flex-direction:column; gap:3px; min-width:0; }
      .sm-health-main strong { font-size:12px; overflow-wrap:anywhere; }
      .sm-health-meta { font-size:11px; line-height:1.45; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-task-health { margin-top:2px; padding:7px 8px; border:1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 32%, var(--dsw-alias-border-l1)); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); font-size:11px; line-height:1.5; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-task-superseded { margin-top:2px; padding:7px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 26%, transparent); font-size:11px; line-height:1.5; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-task-role { display:inline-flex; align-items:center; gap:4px; padding:2px 6px; border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 28%, var(--dsw-alias-border-l1)); border-radius:999px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 7%, transparent); color:var(--dsw-alias-label-secondary); font-size:11px; line-height:1.5; }
      .sm-task-role strong { color:var(--dsw-alias-label-primary); font-weight:650; }
      .sm-task-reports { display:flex; flex-direction:column; gap:6px; padding:7px 8px; border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, var(--dsw-alias-border-l1)); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 5%, transparent); }
      .sm-task-reports > summary { cursor:pointer; color:var(--dsw-alias-label-secondary); font-size:11px; font-weight:600; list-style:none; }
      .sm-task-reports > summary::-webkit-details-marker { display:none; }
      .sm-task-reports > summary::before { content:'\u25B8'; display:inline-block; margin-right:5px; transition:transform .15s ease; }
      .sm-task-reports[open] > summary::before { transform:rotate(90deg); }
      .sm-task-report-list { display:flex; flex-direction:column; gap:6px; }
      .sm-task-report { padding:6px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:7px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 70%, transparent); }
      .sm-task-report-head { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; color:var(--dsw-alias-label-secondary); font-size:10.5px; line-height:1.5; }
      .sm-task-report-head strong { color:var(--dsw-alias-label-primary); font-weight:600; }
      .sm-task-report-text { margin-top:3px; color:var(--dsw-alias-label-primary); font-size:11.5px; line-height:1.55; white-space:pre-wrap; overflow-wrap:anywhere; }
      .sm-board { display:grid; grid-template-columns:repeat(6, minmax(0, 1fr)); gap:10px; align-items:start; }
      .sm-column { display:flex; flex-direction:column; gap:8px; min-width:0; padding:10px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 16%, transparent); }
      .sm-column-head { display:flex; align-items:center; justify-content:space-between; gap:8px; }
      .sm-column-title { font-size:12px; font-weight:650; color:var(--dsw-alias-label-secondary); letter-spacing:.03em; }
      .sm-column-list { display:flex; flex-direction:column; gap:8px; }
      .sm-column-empty { padding:16px 8px; text-align:center; font-size:11px; color:var(--dsw-alias-label-secondary); border:1px dashed var(--dsw-alias-border-l1); border-radius:8px; }
      .sm-task { display:flex; flex-direction:column; gap:8px; }
      .sm-task-title { font-weight:650; font-size:13px; line-height:1.4; overflow-wrap:anywhere; }
      .sm-task-desc { font-size:12px; line-height:1.5; white-space:pre-wrap; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-subtasks { display:flex; flex-direction:column; gap:6px; margin-top:2px; padding-top:8px; border-top:1px dashed var(--dsw-alias-border-l1); }
      .sm-subtask { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; padding:7px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 28%, transparent); min-width:0; }
      .sm-subtask-main { min-width:0; display:flex; flex-direction:column; gap:3px; }
      .sm-subtask-title { font-size:12px; font-weight:650; overflow-wrap:anywhere; }
      .sm-subtask-meta { font-size:11px; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-split-list { display:flex; flex-direction:column; gap:10px; max-height:52vh; overflow:auto; padding-right:2px; }
      .sm-split-row { display:flex; flex-direction:column; gap:8px; padding:10px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 26%, transparent); }
      .sm-split-index { font-size:12px; color:var(--dsw-alias-label-secondary); }
      .sm-divider { border:0; border-top:1px solid var(--dsw-alias-border-l1); margin:4px 0; }
      .sm-graph-layout { display:grid; grid-template-columns:minmax(0, 2fr) minmax(260px, 1fr); gap:12px; align-items:start; }
      .sm-graph { width:100%; height:auto; display:block; background:var(--dsw-alias-bg-base); border:1px solid var(--dsw-alias-border-l1); border-radius:12px; }
      .sm-graph .edge { stroke:var(--dsw-alias-border-l2); stroke-width:1.5; fill:none; }
      .sm-graph .edge.auto { stroke:var(--dsw-alias-brand-primary); stroke-dasharray:5 5; }
      .sm-graph .node { cursor:pointer; }
      .sm-graph .node circle { fill:var(--dsw-alias-bg-layer-2); stroke:var(--dsw-alias-border-l2); stroke-width:1.5; }
      .sm-graph .node.primary circle { stroke:var(--dsw-alias-brand-primary); stroke-width:2.5; }
      .sm-graph .node.held circle { stroke:var(--dsw-alias-state-warn-primary); stroke-width:2; }
      .sm-graph .node.selected circle { fill:var(--dsw-alias-bg-overlay); }
      .sm-graph text { fill:var(--dsw-alias-label-primary); font-size:12px; }
      .sm-graph .node .sub { fill:var(--dsw-alias-label-secondary); font-size:10px; }
      .sm-graph .node.unbound circle { stroke-dasharray:4 4; }
      .sm-relation-toolbar { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; flex-wrap:wrap; padding:12px 14px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 30%, transparent); }
      .sm-relation-toolbar-copy { display:flex; flex-direction:column; gap:3px; flex:1 1 420px; min-width:0; }
      .sm-relation-toolbar-title { font-size:16px; font-weight:680; letter-spacing:.01em; }
      .sm-relation-toolbar-actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:8px; }
      .sm-relation-stats { display:flex; align-items:center; flex-wrap:wrap; gap:6px 12px; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-relation-stats strong { color:var(--dsw-alias-label-primary); font-size:13px; }
      .sm-relation-directory { display:flex; flex-direction:column; gap:10px; }
      .sm-relation-directory-head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .sm-relation-controls { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; }
      .sm-relation-filters { display:flex; flex-wrap:wrap; gap:6px; min-width:0; }
      .sm-relation-filter { display:inline-flex; align-items:center; gap:6px; padding:6px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; cursor:pointer; }
      .sm-relation-filter:hover { background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 45%, transparent); }
      .sm-relation-filter.active { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent); color:var(--dsw-alias-label-primary); }
      .sm-relation-filter span { font-size:12px; }
      .sm-relation-filter strong { min-width:18px; padding:1px 5px; border-radius:999px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 60%, transparent); font-size:11px; font-weight:650; text-align:center; color:var(--dsw-alias-label-secondary); }
      .sm-relation-filter.active strong { color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
      .sm-relation-search { flex:0 1 280px; min-width:180px; }
      .sm-relation-seat-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:8px; align-items:start; }
      .sm-relation-seat { display:flex; align-items:flex-start; gap:10px; width:100%; padding:10px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); color:inherit; text-align:left; font:inherit; cursor:pointer; }
      .sm-relation-seat:hover { border-color:var(--dsw-alias-border-l2); }
      .sm-relation-seat.active { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 42%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent); }
      .sm-relation-seat-avatar { display:inline-flex; align-items:center; justify-content:center; flex:0 0 auto; width:30px; height:30px; border-radius:9px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); color:var(--dsw-alias-brand-primary); font-size:13px; font-weight:700; }
      .sm-relation-seat-avatar.held { background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent); color:var(--dsw-alias-state-warn-primary); }
      .sm-relation-seat-main { display:flex; flex-direction:column; gap:4px; flex:1 1 auto; min-width:0; }
      .sm-relation-seat-title { font-size:13px; font-weight:650; line-height:1.35; overflow-wrap:anywhere; }
      .sm-relation-seat-pills { display:flex; align-items:center; gap:4px; flex-wrap:wrap; }
      .sm-relation-seat-meta { font-size:11px; line-height:1.45; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-relation-seat-persona { font-size:11px; line-height:1.45; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }
      .sm-relation-empty { display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:14px 10px; border:1px dashed var(--dsw-alias-border-l1); border-radius:10px; color:var(--dsw-alias-label-secondary); font-size:12px; }
      .sm-relation-layout { display:grid; grid-template-columns:minmax(0, 2fr) minmax(260px, 1fr); gap:12px; align-items:start; }
      .sm-relation-graph-panel, .sm-relation-inspector { min-width:0; }
      .sm-relation-graph-scroll { overflow:auto; }
      .sm-relation-graph-scroll .sm-graph { min-width:0; }
      .sm-relation-legend { display:flex; align-items:center; justify-content:flex-end; gap:6px 10px; flex-wrap:wrap; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-relation-legend-item { display:inline-flex; align-items:center; gap:5px; white-space:nowrap; }
      .sm-relation-legend-dot { width:9px; height:9px; border-radius:50%; border:2px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); }
      .sm-relation-legend-dot.primary { border-color:var(--dsw-alias-brand-primary); }
      .sm-relation-legend-dot.member { border-color:var(--dsw-alias-border-l2); }
      .sm-relation-legend-dot.unbound { border-style:dashed; }
      .sm-relation-legend-dot.held { border-color:var(--dsw-alias-state-warn-primary); }
      .sm-relation-inspector-pills { display:flex; align-items:center; gap:5px; flex-wrap:wrap; justify-content:flex-end; }
      .sm-relation-facts { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:8px; }
      .sm-relation-fact { display:flex; flex-direction:column; gap:3px; padding:8px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:9px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); min-width:0; }
      .sm-relation-fact span { font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-relation-fact strong { font-size:12px; font-weight:650; overflow-wrap:anywhere; }
      .sm-relation-persona, .sm-relation-binding { display:flex; flex-direction:column; gap:5px; margin-top:10px; }
      .sm-relation-persona-text { font-size:12px; line-height:1.55; white-space:pre-wrap; overflow-wrap:anywhere; padding:8px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:9px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 18%, transparent); }
      .sm-relation-session { font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:11px; line-height:1.45; overflow-wrap:anywhere; padding:7px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 18%, transparent); }
      .sm-relation-messages { margin-top:8px; }
      .sm-relation-message-empty { padding:12px 0; text-align:center; color:var(--dsw-alias-label-secondary); font-size:12px; }
      .sm-modal-backdrop { position:fixed; inset:0; z-index:1000; display:flex; align-items:center; justify-content:center; padding:24px; background:color-mix(in srgb, var(--dsw-alias-bg-base) 55%, transparent); }
      .sm-modal { width:min(620px, 100%); max-height:min(760px, 90vh); overflow:auto; background:var(--dsw-alias-bg-overlay); border:1px solid var(--dsw-alias-border-l2); border-radius:14px; padding:18px; display:flex; flex-direction:column; gap:12px; }
      .sm-modal-head { display:flex; align-items:center; justify-content:space-between; gap:10px; }
      .sm-upgrade-body { display:flex; flex-direction:column; gap:10px; min-width:0; }
      .sm-upgrade-sha { word-break:break-all; }
      .sm-upgrade-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .sm-upgrade-progress { display:flex; align-items:flex-start; gap:10px; border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1)); border-radius:10px; padding:10px 12px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 7%, var(--dsw-alias-bg-layer-1)); }
      .sm-upgrade-progress .sm-hint { margin-top:3px; }
      .sm-upgrade-spinner { width:16px; height:16px; margin-top:2px; flex:0 0 auto; border-radius:50%; border:2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 20%, transparent); border-top-color:var(--dsw-alias-brand-primary); animation:sm-upgrade-spin .8s linear infinite; }
      @keyframes sm-upgrade-spin { to { transform:rotate(360deg); } }
      .sm-doc { display:flex; flex-direction:column; gap:8px; }
      .sm-doc-list { display:flex; flex-direction:column; gap:8px; }
      .sm-doc-rev { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:5px 0; border-top:1px solid var(--dsw-alias-border-l1); font-size:12px; }
      .sm-docs-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:12px; align-items:start; }
      .sm-doc-toolbar { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; flex-wrap:wrap; padding:12px 14px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 30%, transparent); }
      .sm-doc-toolbar-copy { display:flex; flex-direction:column; gap:3px; flex:1 1 420px; min-width:0; }
      .sm-doc-toolbar-title { font-size:16px; font-weight:680; letter-spacing:.01em; }
      .sm-doc-toolbar-actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:8px; }
      .sm-doc-publish-tabs { display:inline-flex; flex-wrap:wrap; padding:2px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 35%, transparent); margin-bottom:10px; }
      .sm-doc-publish-tabs button { appearance:none; border:0; border-radius:6px; padding:5px 10px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:11px; cursor:pointer; }
      .sm-doc-publish-tabs button.active { background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); box-shadow:0 1px 2px color-mix(in srgb, var(--dsw-alias-bg-base) 30%, transparent); }
      .sm-doc-publish-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:10px; }
      .sm-doc-controls { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; }
      .sm-doc-filters { display:flex; flex-wrap:wrap; gap:6px; min-width:0; }
      .sm-doc-filter { display:inline-flex; align-items:center; gap:6px; padding:6px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; cursor:pointer; }
      .sm-doc-filter:hover { background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 45%, transparent); }
      .sm-doc-filter.active { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent); color:var(--dsw-alias-label-primary); }
      .sm-doc-filter span { font-size:12px; }
      .sm-doc-filter strong { min-width:18px; padding:1px 5px; border-radius:999px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 60%, transparent); font-size:11px; font-weight:650; text-align:center; color:var(--dsw-alias-label-secondary); }
      .sm-doc-filter.active strong { color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
      .sm-doc-search { flex:0 1 280px; min-width:180px; }
      .sm-doc-layout { display:grid; grid-template-columns:minmax(280px, .75fr) minmax(0, 1.4fr); gap:12px; align-items:start; }
      .sm-doc-library, .sm-doc-detail { min-width:0; }
      .sm-doc-library-head { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:10px; }
      .sm-doc-item { display:flex; align-items:flex-start; gap:10px; width:100%; padding:10px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); color:inherit; text-align:left; font:inherit; cursor:pointer; }
      .sm-doc-item:hover { border-color:var(--dsw-alias-border-l2); }
      .sm-doc-item.active { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 42%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent); }
      .sm-doc-icon { display:inline-flex; align-items:center; justify-content:center; flex:0 0 auto; width:28px; height:28px; border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); color:var(--dsw-alias-brand-primary); font-size:12px; font-weight:700; }
      .sm-doc-icon.withdrawn { background:color-mix(in srgb, var(--dsw-alias-label-secondary) 12%, transparent); color:var(--dsw-alias-label-secondary); }
      .sm-doc-item-main { display:flex; flex-direction:column; gap:3px; flex:1 1 auto; min-width:0; }
      .sm-doc-item-title { font-size:13px; font-weight:650; line-height:1.4; overflow-wrap:anywhere; }
      .sm-doc-item-meta { font-size:11px; line-height:1.45; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-doc-detail-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; flex-wrap:wrap; }
      .sm-doc-detail-title-wrap { display:flex; flex-direction:column; gap:6px; flex:1 1 320px; min-width:0; }
      .sm-doc-detail-title { font-size:18px; font-weight:680; line-height:1.35; overflow-wrap:anywhere; }
      .sm-doc-detail-meta { display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:12px; color:var(--dsw-alias-label-secondary); }
      .sm-doc-detail-actions { display:flex; align-items:center; justify-content:flex-end; gap:8px; flex-wrap:wrap; }
      .sm-doc-withdrawn-note { margin-top:12px; padding:8px 10px; border-left:2px solid color-mix(in srgb, var(--sm-accent-orange) 70%, var(--dsw-alias-border-l2)); border-radius:0 8px 8px 0; background:color-mix(in srgb, var(--sm-accent-orange) 7%, transparent); color:var(--dsw-alias-label-secondary); font-size:12px; line-height:1.45; }
      .sm-doc-revisions-head { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:14px; padding-top:12px; border-top:1px solid var(--dsw-alias-border-l1); }
      .sm-doc-revisions { display:flex; flex-direction:column; }
      .sm-doc-rev-main { display:flex; align-items:center; gap:8px; min-width:0; }
      .sm-doc-version { flex:0 0 auto; padding:2px 6px; border-radius:6px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 55%, transparent); font-size:11px; font-weight:650; color:var(--dsw-alias-label-secondary); }
      .sm-doc-rev-copy { color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-doc-rev-actions { display:flex; align-items:center; gap:6px; flex-wrap:wrap; flex:0 0 auto; }
      .sm-doc-rev.is-withdrawn { opacity:.62; }
      .sm-doc-empty { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px; padding:34px 16px; border:1px dashed var(--dsw-alias-border-l1); border-radius:12px; text-align:center; color:var(--dsw-alias-label-secondary); }
      .sm-doc-empty-title { font-size:14px; font-weight:650; color:var(--dsw-alias-label-primary); }
      .sm-toast { position:fixed; right:24px; bottom:24px; z-index:1100; max-width:min(480px, 90vw); }
      .sm-empty { padding:26px 16px; text-align:center; color:var(--dsw-alias-label-secondary); font-size:13px; }
      .sm-check-label { display:flex; gap:6px; align-items:center; font-size:12px; color:var(--dsw-alias-label-secondary); }
      .sm-kv { display:grid; grid-template-columns:minmax(80px, 0.5fr) minmax(0, 1fr); gap:5px 10px; font-size:12px; }
      .sm-kv dt { color:var(--dsw-alias-label-secondary); }
      .sm-kv dd { margin:0; overflow-wrap:anywhere; }
      .sm-collab-list { display:flex; flex-direction:column; gap:8px; }
      .sm-collab-item { border:1px solid var(--dsw-alias-border-l1); border-radius:10px; padding:9px 10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 24%, transparent); min-width:0; }
      .sm-collab-route { display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:12px; font-weight:600; }
      .sm-collab-text { margin-top:5px; font-size:12px; line-height:1.45; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-collab-meta { margin-top:5px; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-task-counts { display:grid; grid-template-columns:repeat(5, minmax(0, 1fr)); gap:6px; }
      .sm-task-count { display:flex; flex-direction:column; gap:2px; padding:8px 7px; border:1px solid var(--dsw-alias-border-l1); border-radius:9px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); min-width:0; }
      .sm-task-count strong { font-size:16px; line-height:1.1; }
      .sm-task-count span { font-size:10px; color:var(--dsw-alias-label-secondary); white-space:nowrap; }
      .sm-mini-tasks { display:flex; flex-direction:column; gap:6px; margin-top:8px; }
      .sm-mini-task { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:7px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; font-size:12px; min-width:0; }
      .sm-mini-task > span:first-child { overflow-wrap:anywhere; }
      .sm-event-toolbar { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .sm-event-search { width:min(240px, 100%); }
      .sm-event-count { font-size:12px; color:var(--dsw-alias-label-secondary); white-space:nowrap; }
      .sm-filter-tabs { display:flex; flex-wrap:wrap; gap:3px; padding:3px; border:1px solid var(--dsw-alias-border-l1); border-radius:9px; background:var(--dsw-alias-bg-base); }
      .sm-filter-tab { border:0; background:transparent; color:var(--dsw-alias-label-secondary); padding:5px 9px; border-radius:6px; font:inherit; font-size:12px; cursor:pointer; }
      .sm-filter-tab.active { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); font-weight:650; }
      .sm-event-layout { display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1.15fr); gap:12px; margin-top:10px; min-width:0; }
      .sm-event-list { display:flex; flex-direction:column; gap:4px; max-height:460px; overflow:auto; padding-right:3px; }
      .sm-event-item { box-sizing:border-box; display:flex; flex-direction:column; gap:4px; width:100%; min-width:0; border:1px solid transparent; border-bottom-color:var(--dsw-alias-border-l1); background:transparent; color:inherit; font:inherit; text-align:left; border-radius:8px; padding:8px; cursor:pointer; }
      .sm-event-item:hover { background:var(--dsw-alias-bg-layer-2); }
      .sm-event-item.selected { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, var(--dsw-alias-bg-layer-2)); }
      .sm-event-route { display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:12px; font-weight:600; }
      .sm-event-text { font-size:12px; line-height:1.45; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
      .sm-event-meta { display:flex; justify-content:space-between; gap:8px; font-size:11px; color:var(--dsw-alias-label-secondary); flex-wrap:wrap; }
      .sm-event-detail { border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 36%, var(--dsw-alias-bg-layer-1)); padding:12px; min-height:220px; max-height:460px; overflow:auto; min-width:0; }
      .sm-event-detail-text { margin:10px 0; font-size:12px; line-height:1.55; white-space:pre-wrap; overflow-wrap:anywhere; }
      .sm-evidence-list { display:flex; flex-direction:column; gap:6px; margin-top:8px; }
      .sm-evidence-item { display:flex; align-items:flex-start; gap:8px; font-size:12px; line-height:1.45; }
      .sm-evidence-dot { flex:0 0 auto; width:6px; height:6px; margin-top:5px; border-radius:50%; background:var(--dsw-alias-brand-primary); box-shadow:0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 15%, transparent); }
      .sm-evidence-meta { color:var(--dsw-alias-label-secondary); font-size:11px; }
      .sm-event-empty { min-height:180px; display:flex; align-items:center; justify-content:center; text-align:center; color:var(--dsw-alias-label-secondary); font-size:13px; border:1px dashed var(--dsw-alias-border-l1); border-radius:10px; padding:16px; }
      .sm-network-summary { display:flex; flex-wrap:wrap; align-items:center; gap:5px 9px; margin-bottom:10px; font-size:11px; line-height:1.5; color:var(--dsw-alias-label-secondary); }
      .sm-network-summary b { color:var(--dsw-alias-label-primary); font-weight:650; }
      .sm-network-summary .sep { color:var(--dsw-alias-border-l2); }
      .sm-network { position:relative; display:flex; flex-direction:column; align-items:stretch; min-width:0; padding:2px 0 4px; }
      .sm-network-root { display:flex; justify-content:center; }
      .sm-network-root > .sm-node, .sm-network-root > .sm-node-placeholder { width:min(360px, 100%); }
      .sm-network-trunk { width:2px; height:18px; margin:0 auto; border-radius:2px; background:linear-gradient(180deg, color-mix(in srgb, var(--sm-accent-purple) 45%, var(--dsw-alias-border-l2)), var(--dsw-alias-border-l2)); }
      .sm-network-members { position:relative; display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:10px; padding-top:16px; }
      .sm-network-members::before { content:""; position:absolute; top:7px; left:9%; right:9%; height:1px; background:var(--dsw-alias-border-l2); opacity:.65; }
      .sm-network-members > .sm-node::before { content:""; position:absolute; top:-9px; left:50%; width:1px; height:9px; background:var(--dsw-alias-border-l2); opacity:.7; }
      .sm-node { position:relative; box-sizing:border-box; display:flex; flex-direction:column; gap:6px; width:100%; min-width:0; padding:10px 11px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 36%, var(--dsw-alias-bg-layer-1)); color:inherit; font:inherit; text-align:left; cursor:pointer; transition:border-color .15s ease, background .15s ease, box-shadow .15s ease; }
      .sm-node:hover { border-color:color-mix(in srgb, var(--sm-accent-purple) 28%, var(--dsw-alias-border-l2)); background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 58%, var(--dsw-alias-bg-layer-1)); }
      .sm-node.primary { border-color:color-mix(in srgb, var(--sm-accent-purple) 34%, var(--dsw-alias-border-l1)); }
      .sm-node.selected { border-color:color-mix(in srgb, var(--sm-accent-purple) 62%, var(--dsw-alias-border-l2)); box-shadow:0 0 0 1px color-mix(in srgb, var(--sm-accent-purple) 32%, transparent), 0 0 20px color-mix(in srgb, var(--sm-accent-purple) 9%, transparent); background:linear-gradient(180deg, color-mix(in srgb, var(--sm-accent-purple) 7%, var(--dsw-alias-bg-layer-1)), color-mix(in srgb, var(--dsw-alias-bg-layer-2) 42%, var(--dsw-alias-bg-layer-1))); }
      .sm-node.unbound { border-style:dashed; }
      .sm-node-placeholder { box-sizing:border-box; display:flex; flex-direction:column; gap:4px; padding:10px 11px; border:1px dashed var(--dsw-alias-border-l2); border-radius:12px; background:transparent; color:var(--dsw-alias-label-secondary); font-size:12px; }
      .sm-node-placeholder strong { color:var(--dsw-alias-label-primary); font-size:13px; }
      .sm-node-head { display:flex; align-items:center; gap:6px; min-width:0; }
      .sm-node-avatar, .sm-lane-avatar, .sm-event-avatar, .sm-participant-avatar, .sm-agent-avatar { flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center; border-radius:50%; font-weight:700; color:var(--sm-accent-purple); background:color-mix(in srgb, var(--sm-accent-purple) 13%, var(--dsw-alias-bg-layer-2)); border:1px solid color-mix(in srgb, var(--sm-accent-purple) 30%, var(--dsw-alias-border-l1)); }
      .sm-node-avatar { width:26px; height:26px; font-size:11px; }
      .sm-lane-avatar { width:24px; height:24px; font-size:10px; }
      .sm-event-avatar { width:24px; height:24px; font-size:10px; }
      .sm-participant-avatar { width:32px; height:32px; font-size:12px; }
      .sm-agent-avatar { width:32px; height:32px; font-size:12px; }
      .sm-avatar-blue { color:var(--sm-accent-blue); background:color-mix(in srgb, var(--sm-accent-blue) 13%, var(--dsw-alias-bg-layer-2)); border-color:color-mix(in srgb, var(--sm-accent-blue) 30%, var(--dsw-alias-border-l1)); }
      .sm-avatar-green { color:var(--sm-accent-green); background:color-mix(in srgb, var(--sm-accent-green) 13%, var(--dsw-alias-bg-layer-2)); border-color:color-mix(in srgb, var(--sm-accent-green) 30%, var(--dsw-alias-border-l1)); }
      .sm-avatar-cyan { color:var(--sm-accent-cyan); background:color-mix(in srgb, var(--sm-accent-cyan) 13%, var(--dsw-alias-bg-layer-2)); border-color:color-mix(in srgb, var(--sm-accent-cyan) 30%, var(--dsw-alias-border-l1)); }
      .sm-avatar-orange { color:var(--sm-accent-orange); background:color-mix(in srgb, var(--sm-accent-orange) 13%, var(--dsw-alias-bg-layer-2)); border-color:color-mix(in srgb, var(--sm-accent-orange) 30%, var(--dsw-alias-border-l1)); }
      .sm-node-name { min-width:0; font-size:12px; font-weight:670; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .sm-node-tag { margin-left:auto; flex:0 0 auto; }
      .sm-node-state { display:inline-flex; align-items:center; gap:4px; flex:0 0 auto; font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-node-state i { width:6px; height:6px; border-radius:50%; background:var(--dsw-alias-border-l2); }
      .sm-node-state.live i { background:var(--sm-accent-green); box-shadow:0 0 0 3px color-mix(in srgb, var(--sm-accent-green) 16%, transparent); }
      .sm-node-sub { display:flex; justify-content:space-between; gap:6px; flex-wrap:wrap; font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-node-sub .sm-mono { font-size:10px; }
      .sm-node-usage { display:flex; height:5px; border-radius:999px; overflow:hidden; background:color-mix(in srgb, var(--dsw-alias-border-l2) 50%, transparent); }
      .sm-node-usage > span { display:block; min-width:0; height:100%; }
      .sm-node-usage .uncached { background:var(--sm-accent-purple); }
      .sm-node-usage .cache-read { background:var(--sm-accent-blue); }
      .sm-node-usage .cache-write { background:var(--sm-accent-green); }
      .sm-node-usage .output { background:var(--sm-accent-orange); }
      .sm-node-foot { display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap; font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-node-foot strong { color:var(--dsw-alias-label-primary); font-weight:650; }
      .sm-usage-legend { display:flex; flex-wrap:wrap; align-items:center; gap:4px 10px; margin-top:10px; font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-usage-legend span { display:inline-flex; align-items:center; gap:4px; }
      .sm-usage-legend i { display:inline-block; width:7px; height:7px; border-radius:50%; }
      .sm-usage-legend .uncached { background:var(--sm-accent-purple); }
      .sm-usage-legend .cache-read { background:var(--sm-accent-blue); }
      .sm-usage-legend .cache-write { background:var(--sm-accent-green); }
      .sm-usage-legend .output { background:var(--sm-accent-orange); }
      .sm-agent-detail { margin-top:12px; padding-top:11px; border-top:1px solid var(--dsw-alias-border-l1); display:flex; flex-direction:column; gap:8px; min-width:0; }
      .sm-agent-detail-head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .sm-agent-detail-id { display:flex; align-items:center; gap:8px; min-width:0; }
      .sm-agent-detail-name { font-size:13px; font-weight:670; display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
      .sm-agent-detail-meta { font-size:11px; line-height:1.45; color:var(--dsw-alias-label-secondary); }
      .sm-agent-detail .sm-actions { margin-top:0; }
      .sm-timeline-toolbar { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:8px; }
      .sm-timeline-search { width:min(210px, 100%); }
      .sm-timeline-toggle { display:flex; gap:2px; padding:2px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-base); }
      .sm-timeline-toggle button { border:0; background:transparent; color:var(--dsw-alias-label-secondary); padding:4px 8px; border-radius:6px; font:inherit; font-size:11px; cursor:pointer; }
      .sm-timeline-toggle button.active { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); font-weight:650; }
      .sm-timeline { display:flex; flex-direction:column; gap:0; min-width:0; }
      .sm-timeline-grid { display:grid; grid-template-columns:minmax(108px, .42fr) minmax(0, 1fr); column-gap:8px; row-gap:0; align-items:stretch; min-width:0; }
      .sm-timeline-axis { display:flex; justify-content:space-between; gap:8px; padding:0 2px 5px; font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-timeline-axis-label { padding:0 0 5px; }
      .sm-lane-label { display:flex; align-items:center; gap:7px; min-width:0; padding:6px 2px; border-top:1px solid var(--dsw-alias-border-l1); }
      .sm-lane-text { min-width:0; display:flex; flex-direction:column; gap:2px; }
      .sm-lane-name { font-size:12px; font-weight:650; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; display:flex; align-items:center; gap:5px; }
      .sm-lane-name .sm-pill { padding:1px 5px; font-size:10px; }
      .sm-lane-sub { font-size:10px; color:var(--dsw-alias-label-secondary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .sm-lane-track { position:relative; min-height:46px; border-top:1px solid var(--dsw-alias-border-l1); background-image:linear-gradient(to right, color-mix(in srgb, var(--dsw-alias-border-l1) 75%, transparent) 1px, transparent 1px); background-size:25% 100%; }
      .sm-timeline-marker { --marker-color:var(--sm-accent-blue); position:absolute; top:50%; transform:translate(-50%, -50%); width:11px; height:11px; padding:0; border-radius:4px; border:2px solid var(--marker-color); background:var(--marker-color); cursor:pointer; z-index:1; box-sizing:border-box; transition:transform .12s ease, box-shadow .12s ease; }
      .sm-timeline-marker.source { background:var(--marker-color); }
      .sm-timeline-marker.target { background:var(--dsw-alias-bg-layer-1); }
      .sm-timeline-marker[data-kind="delegate"] { --marker-color:var(--sm-accent-purple); }
      .sm-timeline-marker[data-kind="report"] { --marker-color:var(--sm-accent-green); }
      .sm-timeline-marker[data-kind="message"] { --marker-color:var(--sm-accent-blue); }
      .sm-timeline-marker:hover { transform:translate(-50%, -50%) scale(1.25); z-index:2; }
      .sm-timeline-marker.selected { box-shadow:0 0 0 3px color-mix(in srgb, var(--marker-color) 28%, transparent); }
      .sm-timeline-legend { display:flex; flex-wrap:wrap; gap:4px 10px; margin-top:8px; font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-timeline-legend span { display:inline-flex; align-items:center; gap:4px; }
      .sm-timeline-legend i { width:8px; height:8px; border-radius:2px; border:2px solid var(--sm-accent-blue); background:var(--sm-accent-blue); }
      .sm-timeline-legend .delegate { border-color:var(--sm-accent-purple); background:var(--sm-accent-purple); }
      .sm-timeline-legend .report { border-color:var(--sm-accent-green); background:var(--sm-accent-green); }
      .sm-timeline-empty { padding:20px 8px; text-align:center; color:var(--dsw-alias-label-secondary); font-size:12px; border:1px dashed var(--dsw-alias-border-l1); border-radius:10px; }
      .sm-task-panel-toolbar { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:8px; }
      .sm-task-search { width:min(190px, 100%); }
      .sm-task-list { display:flex; flex-direction:column; gap:6px; }
      .sm-task-row { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:8px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:9px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); min-width:0; }
      .sm-task-row-main { min-width:0; display:flex; flex-direction:column; gap:3px; }
      .sm-task-row-title { font-size:12px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .sm-task-row-meta { font-size:10px; color:var(--dsw-alias-label-secondary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .sm-task-row-pills { display:flex; gap:4px; flex-wrap:wrap; justify-content:flex-end; flex:0 0 auto; }
      .sm-task-panel-empty { padding:18px 10px; text-align:center; color:var(--dsw-alias-label-secondary); font-size:12px; border:1px dashed var(--dsw-alias-border-l1); border-radius:10px; }
      .sm-event-secondary { display:flex; align-items:center; gap:6px; flex:0 0 auto; flex-wrap:nowrap; }
      .sm-event-source { width:auto; min-width:86px; padding:6px 8px; font-size:12px; }
      .sm-event-secondary .sm-event-search { flex:0 1 230px; width:230px; max-width:100%; }
      .sm-event-item-head { display:flex; align-items:center; gap:6px; min-width:0; }
      .sm-event-item-head .sm-event-route { flex:1 1 auto; }
      .sm-event-item-head .sm-pill { flex:0 0 auto; }
      .sm-event-detail-head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; }
      .sm-event-detail-type { display:flex; align-items:center; gap:7px; flex-wrap:wrap; }
      .sm-event-detail-meta { margin-top:4px; font-size:11px; color:var(--dsw-alias-label-secondary); line-height:1.4; overflow-wrap:anywhere; }
      .sm-participants { display:grid; grid-template-columns:minmax(0, 1fr) auto minmax(0, 1fr); gap:8px; align-items:center; margin-top:10px; }
      .sm-participant { display:flex; align-items:center; gap:8px; min-width:0; padding:9px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); }
      .sm-participant.source { border-color:color-mix(in srgb, var(--sm-accent-green) 38%, var(--dsw-alias-border-l1)); }
      .sm-participant.target { border-color:color-mix(in srgb, var(--sm-accent-blue) 38%, var(--dsw-alias-border-l1)); }
      .sm-participant-text { min-width:0; }
      .sm-participant-role { font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-participant-name { font-size:12px; font-weight:650; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .sm-participant-sub { font-size:10px; color:var(--dsw-alias-label-secondary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .sm-participant-arrow { color:var(--dsw-alias-label-secondary); font-size:15px; }
      .sm-event-notice { margin-top:10px; border-left:2px solid color-mix(in srgb, var(--sm-accent-orange) 70%, var(--dsw-alias-border-l2)); border-radius:0 8px 8px 0; padding:7px 9px; background:color-mix(in srgb, var(--sm-accent-orange) 7%, transparent); color:var(--dsw-alias-label-secondary); font-size:11px; line-height:1.45; }
      .sm-event-outcome { display:flex; align-items:center; gap:7px; margin-top:10px; font-size:12px; }
      .sm-event-outcome .sm-evidence-dot { margin-top:0; }
      .sm-event-id { font-size:11px; color:var(--dsw-alias-label-secondary); white-space:nowrap; }
      .sm-attention { display:flex; flex-direction:column; gap:10px; }
      .sm-queue-stats { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:6px; }
      .sm-queue-body { display:flex; flex-direction:column; gap:10px; }
      .sm-queue-groups { display:flex; flex-direction:column; gap:10px; min-width:0; }
      .sm-queue-group { min-width:0; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 18%, transparent); overflow:hidden; }
      .sm-queue-group-head { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding:9px 11px; border-bottom:1px solid var(--dsw-alias-border-l1); }
      .sm-queue-target { display:flex; align-items:center; gap:9px; min-width:0; }
      .sm-queue-target-name { display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:12px; font-weight:650; }
      .sm-queue-target-sub { margin-top:2px; font-size:11px; color:var(--dsw-alias-label-secondary); line-height:1.4; overflow-wrap:anywhere; }
      .sm-queue-items { display:flex; flex-direction:column; min-width:0; }
      .sm-queue-item { display:flex; gap:10px; min-width:0; padding:10px 11px; }
      .sm-queue-item + .sm-queue-item { border-top:1px dashed var(--dsw-alias-border-l1); }
      .sm-queue-item-rail { flex:0 0 auto; padding-top:1px; }
      .sm-queue-order { display:inline-flex; align-items:center; justify-content:center; min-width:28px; padding:2px 6px; border:1px solid var(--dsw-alias-border-l2); border-radius:999px; background:var(--dsw-alias-bg-layer-1); font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-queue-item.frozen .sm-queue-order { border-color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, var(--dsw-alias-border-l2)); color:var(--dsw-alias-state-warn-primary); }
      .sm-queue-item-main { flex:1 1 auto; min-width:0; display:flex; flex-direction:column; gap:7px; }
      .sm-queue-item-head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .sm-queue-item-meta { display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-queue-dot { opacity:.6; }
      .sm-queue-item-pills { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
      .sm-queue-item-pills .sm-pill { font-size:11px; padding:1px 7px; }
      .sm-queue-release { padding:5px 10px; font-size:12px; }
      .sm-queue-text { font-size:12px; line-height:1.55; white-space:pre-wrap; overflow-wrap:anywhere; text-align:left; }
      .sm-queue-text:not(.expanded) { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:4; line-clamp:4; overflow:hidden; }
      .sm-queue-item-foot { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .sm-queue-toggle { appearance:none; border:0; background:transparent; padding:0; color:var(--dsw-alias-brand-primary); font:inherit; font-size:11px; cursor:pointer; }
      .sm-queue-toggle:hover { text-decoration:underline; }
      .sm-queue-order-note { font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-queue-more { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
      .sm-queue-note { border-left:2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-border-l1)); border-radius:0 8px 8px 0; padding:8px 10px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, transparent); font-size:11px; line-height:1.5; color:var(--dsw-alias-label-secondary); }
      .sm-queue-note.warn { border-left-color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 70%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 7%, transparent); }
      @media (max-width:1000px) {
        .sm-pane-grid, .sm-graph-layout, .sm-dashboard-grid, .sm-event-layout, .sm-docs-grid { grid-template-columns:1fr; }
        .sm-config-layout { grid-template-columns:1fr; }
        .sm-config-side { position:static; }
        .sm-config-fields { grid-template-columns:1fr; }
        .sm-board { grid-template-columns:repeat(2, minmax(0, 1fr)); }
        .sm-task-worklist { grid-template-columns:1fr; }
        .sm-doc-layout { grid-template-columns:1fr; }
        .sm-relation-layout { grid-template-columns:1fr; }
        .sm-metrics { flex-basis:100%; max-width:none; }
      }
      @media (max-width:760px) {
        .sm-root { padding:14px 10px 40px; }
        .sm-config-toolbar { flex-direction:column; }
        .sm-config-toolbar-actions { width:100%; justify-content:flex-start; }
        .sm-config-nav { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); }
        .sm-task-toolbar { flex-direction:column; }
        .sm-task-toolbar-copy { flex:0 0 auto; }
        .sm-task-toolbar-actions { width:100%; justify-content:flex-start; }
        .sm-task-create-grid { grid-template-columns:1fr; }
        .sm-task-page-search { flex:1 1 100%; min-width:0; max-width:none; }
        .sm-doc-toolbar { flex-direction:column; }
        .sm-doc-toolbar-copy { flex:0 0 auto; }
        .sm-doc-toolbar-actions { width:100%; justify-content:flex-start; }
        .sm-doc-publish-grid { grid-template-columns:1fr; }
        .sm-doc-search { flex:1 1 100%; min-width:0; max-width:none; }
        .sm-doc-detail-actions { justify-content:flex-start; }
        .sm-doc-rev { align-items:flex-start; }
        .sm-doc-rev-actions { width:100%; }
        .sm-relation-toolbar { flex-direction:column; }
        .sm-relation-toolbar-copy { flex:0 0 auto; }
        .sm-relation-toolbar-actions { width:100%; justify-content:flex-start; }
        .sm-relation-legend { justify-content:flex-start; }
        .sm-relation-search { flex:1 1 100%; min-width:0; max-width:none; }
        .sm-relation-graph-scroll .sm-graph { min-width:620px; }
        .sm-relation-facts { grid-template-columns:1fr; }
        .sm-relation-inspector-pills { justify-content:flex-start; }
        .sm-monitor-toolbar { flex-direction:column; }
        .sm-monitor-toolbar-copy { flex:0 0 auto; }
        .sm-monitor-toolbar-actions { width:100%; justify-content:flex-start; }
        .sm-monitor-mode-toggle { flex:1 1 100%; }
        .sm-monitor-mode-toggle button { flex:1 1 auto; }
        .sm-queue-stats { justify-content:flex-start; }
        .sm-queue-item { gap:8px; padding:9px; }
        .sm-shell { gap:12px; }
        .sm-card { padding:12px; border-radius:10px; }
        .sm-title { font-size:20px; }
        .sm-mark { width:30px; height:30px; }
        .sm-pane-grid { gap:10px; }
        .sm-pane { min-height:0; }
        .sm-pane-head { flex-wrap:wrap; }
        .sm-pane-head > .sm-row { width:100%; }
        .sm-activity, .sm-log { max-height:220px; }
        .sm-seat-grid, .sm-seat-grid > .sm-card { min-width:0; }
        .sm-seat-grid { grid-template-columns:1fr; }
        .sm-metrics { grid-template-columns:repeat(2, minmax(0, 1fr)); }
        .sm-btn { min-height:40px; padding:8px 10px; }
        .sm-input, .sm-textarea, .sm-select { font-size:16px; min-height:40px; }
        .sm-inline-form { align-items:stretch; }
        .sm-inline-form .sm-field { flex-basis:100%; }
        .sm-card-head { flex-wrap:wrap; }
        .sm-toolbar { align-items:stretch; }
        .sm-nav { width:100%; }
        .sm-tabs { flex:1 1 auto; }
        .sm-tab { padding:8px 10px; }
        .sm-panel-head { padding:11px 12px 0; }
        .sm-panel-body { padding:11px 12px 12px; }
        .sm-modal-backdrop { padding:10px; }
        .sm-modal { width:100%; max-height:92vh; padding:14px; border-radius:10px; }
        .sm-toast { right:10px; bottom:10px; }
        .sm-event-list, .sm-event-detail { max-height:300px; }
        .sm-event-search { width:100%; }
        .sm-network-members { grid-template-columns:1fr; }
        .sm-network-members::before, .sm-network-members > .sm-node::before { display:none; }
        .sm-network-members { padding-top:8px; }
        .sm-timeline-grid { grid-template-columns:minmax(96px, .46fr) minmax(0, 1fr); }
        .sm-event-item-head { flex-wrap:wrap; }
        .sm-task-row { align-items:flex-start; }
        .sm-event-secondary { width:100%; flex-wrap:wrap; }
        .sm-event-secondary .sm-event-search { flex:1 1 170px; width:auto; }
      }
      @media (max-width:620px) {
        .sm-board { grid-template-columns:1fr; }
        .sm-root { padding:12px 8px 36px; }
        .sm-actions .sm-btn { flex:1 1 auto; }
        .sm-tab { flex:1 1 auto; }
        .sm-doc-rev { flex-wrap:wrap; }
        .sm-metric-hint { display:none; }
        .sm-task-counts { grid-template-columns:repeat(3, minmax(0, 1fr)); }
        .sm-event-detail { min-height:160px; }
        .sm-event-empty { min-height:130px; }
        .sm-timeline-grid { grid-template-columns:minmax(82px, .5fr) minmax(0, 1fr); }
        .sm-timeline-axis { font-size:9px; }
        .sm-participants { grid-template-columns:1fr; }
        .sm-participant-arrow { display:none; }
        .sm-network-summary { gap:4px 7px; }
        .sm-agent-detail-head { flex-direction:column; }
        .sm-groupbar { padding:8px 9px; }
        .sm-group-select { flex:1 1 100%; max-width:none; min-width:0; }
        .sm-group-project { flex:1 1 100%; }
      }
    `;
      const TASK_VIEW_CSS = `
      .stv-root {
        --stv-good:#54c99b; --stv-warn:#e7ad60; --stv-danger:#e77d7d;
        --stv-blue:#62a8ff; --stv-violet:#a184ff;
        --stv-ink:var(--dsw-alias-label-primary);
        --stv-muted:var(--dsw-alias-label-secondary);
        --stv-faint:var(--dsw-alias-label-tertiary);
        --stv-line:var(--dsw-alias-border-l1);
        --stv-line-strong:var(--dsw-alias-border-l2);
        height:100%; min-height:0; overflow:auto; box-sizing:border-box;
        padding:22px clamp(14px, 3.2vw, 32px) 56px;
        color:var(--stv-ink); background:var(--dsw-alias-bg-base);
        font-family:inherit;
      }
      .stv-root *, .stv-root *::before, .stv-root *::after { box-sizing:border-box; }
      .stv-shell { width:100%; max-width:1240px; min-width:0; margin:0 auto; display:flex; flex-direction:column; gap:18px; container:stv / inline-size; }
      .stv-head { display:flex; align-items:flex-start; justify-content:space-between; gap:18px; flex-wrap:wrap; }
      .stv-head-copy { min-width:0; display:flex; flex-direction:column; gap:8px; }
      .stv-eyebrow { display:inline-flex; align-items:center; gap:6px; margin:0; font-size:10px; font-weight:650; letter-spacing:.12em; text-transform:uppercase; color:var(--stv-faint); }
      .stv-eyebrow::before { content:""; width:5px; height:5px; border-radius:50%; background:var(--dsw-alias-brand-primary); box-shadow:0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); }
      .stv-title-row { display:flex; align-items:center; gap:10px; min-width:0; }
      .stv-mark { flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center; width:32px; height:32px; border-radius:10px; color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, var(--dsw-alias-bg-layer-1)); border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 24%, var(--stv-line)); }
      .stv-title { margin:0; font-size:22px; line-height:1.25; font-weight:680; letter-spacing:.01em; overflow-wrap:anywhere; }
      .stv-context { display:flex; align-items:center; gap:6px 10px; flex-wrap:wrap; color:var(--stv-muted); font-size:12px; line-height:1.45; }
      .stv-context-item { display:inline-flex; align-items:center; gap:4px; min-width:0; }
      .stv-context-label { color:var(--stv-faint); }
      .stv-context-value { color:var(--stv-ink); font-weight:600; overflow-wrap:anywhere; }
      .stv-context-sep { width:1px; height:12px; background:var(--stv-line); }
      .stv-context-note { color:var(--stv-faint); font-size:11px; }
      .stv-head-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .stv-btn { border:1px solid var(--stv-line-strong); background:var(--dsw-alias-bg-layer-1); color:var(--stv-ink); border-radius:9px; padding:7px 12px; font:inherit; font-size:12px; font-weight:550; cursor:pointer; line-height:1.2; white-space:nowrap; transition:background .15s ease, border-color .15s ease, color .15s ease; }
      .stv-btn:hover:not(:disabled) { background:var(--dsw-alias-bg-layer-2); border-color:var(--dsw-alias-border-l3); }
      .stv-btn:focus-visible { outline:2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 70%, transparent); outline-offset:2px; }
      .stv-btn:disabled { opacity:.55; cursor:default; }
      .stv-btn.primary { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 44%, var(--stv-line-strong)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-1)); }
      .stv-pill { display:inline-flex; align-items:center; min-height:20px; padding:0 7px; border-radius:999px; border:1px solid transparent; font-size:11px; font-weight:600; line-height:1.2; white-space:nowrap; }
      .stv-pill.neutral { color:var(--stv-muted); background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 55%, transparent); border-color:var(--stv-line); }
      .stv-pill.brand { color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 27%, transparent); }
      .stv-pill.good { color:var(--stv-good); background:color-mix(in srgb, var(--stv-good) 12%, transparent); border-color:color-mix(in srgb, var(--stv-good) 28%, transparent); }
      .stv-pill.warn { color:var(--stv-warn); background:color-mix(in srgb, var(--stv-warn) 12%, transparent); border-color:color-mix(in srgb, var(--stv-warn) 28%, transparent); }
      .stv-pill.error { color:var(--stv-danger); background:color-mix(in srgb, var(--stv-danger) 12%, transparent); border-color:color-mix(in srgb, var(--stv-danger) 28%, transparent); }
      .stv-overview { display:grid; grid-template-columns:minmax(0, 1.04fr) minmax(0, .96fr); gap:12px; align-items:start; min-width:0; }
      .stv-panel { display:flex; flex-direction:column; gap:11px; min-width:0; padding:16px; border:1px solid var(--stv-line); border-radius:16px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 86%, transparent); }
      .stv-role { background:linear-gradient(180deg, color-mix(in srgb, var(--dsw-alias-bg-layer-2) 34%, var(--dsw-alias-bg-layer-1)), color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, transparent)); }
      .stv-role.unbound { border-color:color-mix(in srgb, var(--stv-warn) 35%, var(--stv-line)); }
      .stv-progress-panel { background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 78%, transparent); }
      .stv-panel-head { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .stv-section { display:flex; flex-direction:column; gap:10px; min-width:0; }
      .stv-section-head { display:flex; align-items:baseline; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .stv-section-title { display:flex; align-items:center; gap:7px; margin:0; font-size:13px; font-weight:680; letter-spacing:.02em; }
      .stv-section-note { color:var(--stv-muted); font-size:11px; line-height:1.4; }
      .stv-role-identity { display:flex; align-items:center; gap:7px; flex-wrap:wrap; min-width:0; }
      .stv-role-name { font-size:18px; font-weight:680; line-height:1.25; letter-spacing:.01em; }
      .stv-role-desc { margin:0; color:var(--stv-muted); font-size:12px; line-height:1.6; overflow-wrap:anywhere; }
      .stv-role-actions { display:flex; align-items:center; gap:7px; flex-wrap:wrap; }
      .stv-role-list { display:flex; flex-direction:column; min-width:0; border:1px solid var(--stv-line); border-radius:11px; background:color-mix(in srgb, var(--dsw-alias-bg-base) 24%, transparent); overflow:hidden; }
      .stv-role-task { display:grid; grid-template-columns:minmax(0, 1fr) auto; align-items:center; gap:4px 10px; padding:9px 11px; min-width:0; border-top:1px solid var(--stv-line); }
      .stv-role-task:first-child { border-top:0; }
      .stv-role-task-title { min-width:0; font-size:12.5px; font-weight:600; line-height:1.45; overflow-wrap:anywhere; }
      .stv-role-task-next { grid-column:1 / -1; color:var(--stv-muted); font-size:11px; line-height:1.45; overflow-wrap:anywhere; }
      .stv-stats { display:grid; grid-template-columns:repeat(5, minmax(0, 1fr)); margin:0; padding:0; }
      .stv-stat { display:flex; flex-direction:column-reverse; gap:3px; min-width:0; padding:0 10px; border-left:1px solid var(--stv-line); }
      .stv-stat:first-child { border-left:0; padding-left:0; }
      .stv-stat-label { color:var(--stv-muted); font-size:11px; line-height:1.25; white-space:nowrap; }
      .stv-stat-value { margin:0; color:var(--stv-ink); font-size:20px; font-weight:680; line-height:1.05; font-variant-numeric:tabular-nums; }
      .stv-stat.zero .stv-stat-value { color:var(--stv-faint); font-weight:600; }
      .stv-stat.warn .stv-stat-value { color:var(--stv-warn); }
      .stv-stat.danger .stv-stat-value { color:var(--stv-danger); }
      .stv-progress { display:flex; flex-direction:column; gap:10px; min-width:0; }
      .stv-progress-top { display:flex; align-items:flex-end; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .stv-progress-figure { font-size:26px; font-weight:680; line-height:1; letter-spacing:-.02em; font-variant-numeric:tabular-nums; }
      .stv-progress-figure span { margin-left:6px; color:var(--stv-muted); font-size:12px; font-weight:450; letter-spacing:0; }
      .stv-progress-note { color:var(--stv-muted); font-size:11px; line-height:1.4; text-align:right; }
      .stv-progress-track { display:flex; width:100%; height:8px; border-radius:999px; overflow:hidden; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 76%, transparent); }
      .stv-progress-seg { height:100%; min-width:0; }
      .stv-progress-seg.done { background:var(--stv-good); }
      .stv-progress-seg.review { background:var(--stv-warn); }
      .stv-progress-seg.progress { background:var(--stv-blue); }
      .stv-progress-seg.blocked { background:var(--stv-danger); }
      .stv-progress-seg.open { background:color-mix(in srgb, var(--stv-muted) 55%, transparent); }
      .stv-counts { display:flex; align-items:center; gap:5px 8px; flex-wrap:wrap; }
      .stv-count { display:inline-flex; align-items:center; gap:4px; color:var(--stv-muted); font-size:11px; line-height:1.4; }
      .stv-count::before { content:""; width:6px; height:6px; border-radius:2px; background:var(--stv-muted); }
      .stv-count.done::before { background:var(--stv-good); }
      .stv-count.review::before { background:var(--stv-warn); }
      .stv-count.progress::before { background:var(--stv-blue); }
      .stv-count.blocked::before { background:var(--stv-danger); }
      .stv-count.open::before { background:color-mix(in srgb, var(--stv-muted) 55%, transparent); }
      .stv-health { display:flex; align-items:center; gap:5px; flex-wrap:wrap; }
      .stv-flow-section { gap:12px; }
      .stv-flow { display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); align-items:stretch; min-width:0; border:1px solid var(--stv-line); border-radius:16px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 38%, transparent); overflow:hidden; }
      .stv-stage { display:flex; flex-direction:column; gap:10px; min-width:0; padding:12px; border-left:1px solid var(--stv-line); }
      .stv-stage:first-child { border-left:0; }
      .stv-stage.done { grid-column:1 / -1; border-left:0; border-top:1px solid var(--stv-line); padding-top:10px; padding-bottom:10px; background:color-mix(in srgb, var(--stv-good) 4%, transparent); }
      .stv-stage-head { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:2px 2px 10px; border-bottom:1px solid var(--stv-line); }
      .stv-stage.done .stv-stage-head { padding:0 2px; border-bottom:0; }
      .stv-stage-toggle { width:100%; border:0; background:transparent; color:inherit; font:inherit; cursor:pointer; text-align:left; }
      .stv-stage-toggle:hover:not(:disabled) .stv-stage-toggle-label { color:var(--stv-ink); }
      .stv-stage-toggle:focus-visible { outline:2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 70%, transparent); outline-offset:3px; border-radius:8px; }
      .stv-stage-toggle:disabled { cursor:default; opacity:.8; }
      .stv-stage-title { display:inline-flex; align-items:center; gap:6px; color:var(--stv-ink); font-size:12px; font-weight:650; }
      .stv-stage-dot { width:6px; height:6px; border-radius:50%; background:var(--stv-muted); flex:0 0 auto; }
      .stv-stage.open .stv-stage-dot { background:color-mix(in srgb, var(--stv-muted) 62%, transparent); }
      .stv-stage.progress .stv-stage-dot { background:var(--stv-blue); }
      .stv-stage.review .stv-stage-dot { background:var(--stv-warn); }
      .stv-stage.done .stv-stage-dot { background:var(--stv-good); }
      .stv-stage-count { display:inline-flex; align-items:center; justify-content:center; min-width:22px; height:19px; padding:0 7px; border-radius:999px; border:1px solid var(--stv-line); background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 68%, transparent); color:var(--stv-muted); font-size:11px; font-weight:550; line-height:1; font-variant-numeric:tabular-nums; }
      .stv-stage-toggle-side { display:inline-flex; align-items:center; gap:7px; color:var(--stv-muted); }
      .stv-stage-toggle-label { font-size:11px; font-weight:550; }
      .stv-chevron { width:6px; height:6px; border-right:1.5px solid currentColor; border-bottom:1.5px solid currentColor; transform:rotate(45deg) translateY(-1px); transition:transform .18s ease; }
      .stv-chevron.open { transform:rotate(225deg) translateY(-1px); }
      .stv-stage-body { display:flex; flex-direction:column; gap:9px; min-width:0; }
      .stv-stage-empty { padding:7px 2px; color:var(--stv-faint); font-size:11.5px; line-height:1.4; }
      .stv-done-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px; align-items:start; }
      .stv-terminal { display:flex; flex-direction:column; min-width:0; border:1px solid var(--stv-line); border-radius:14px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 58%, transparent); overflow:hidden; }
      .stv-fold-head { display:flex; align-items:center; justify-content:space-between; gap:10px; width:100%; padding:11px 14px; border:0; background:transparent; color:inherit; font:inherit; cursor:pointer; text-align:left; }
      .stv-fold-head:hover { background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 42%, transparent); }
      .stv-fold-head:focus-visible { outline:2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 70%, transparent); outline-offset:-2px; }
      .stv-fold-title { display:inline-flex; align-items:center; gap:7px; color:var(--stv-ink); font-size:12px; font-weight:650; }
      .stv-fold-side { display:inline-flex; align-items:center; gap:9px; color:var(--stv-muted); }
      .stv-fold-label { font-size:11px; font-weight:550; }
      .stv-terminal-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px; align-items:start; padding:0 14px 14px; }
      .stv-other-dot { width:6px; height:6px; border-radius:50%; background:color-mix(in srgb, var(--stv-muted) 65%, transparent); }
      .stv-card { display:flex; flex-direction:column; gap:6px; min-width:0; padding:11px; border:1px solid var(--stv-line); border-radius:11px; background:var(--dsw-alias-bg-layer-1); }
      .stv-card.current { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 48%, var(--stv-line-strong)); box-shadow:inset 3px 0 0 var(--dsw-alias-brand-primary); }
      .stv-card.terminal { background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 78%, transparent); }
      .stv-card-title { min-width:0; color:var(--stv-ink); font-size:13px; font-weight:600; line-height:1.45; overflow-wrap:anywhere; }
      .stv-card-tags { display:flex; align-items:center; justify-content:flex-start; gap:5px; flex-wrap:wrap; }
      .stv-card-meta { display:flex; align-items:center; gap:3px 8px; flex-wrap:wrap; color:var(--stv-muted); font-size:11px; line-height:1.4; }
      .stv-card-meta strong { color:var(--stv-ink); font-weight:550; }
      .stv-card-next { color:var(--stv-muted); font-size:11px; line-height:1.5; overflow-wrap:anywhere; }
      .stv-card-role { display:inline-flex; align-items:center; gap:4px; padding:1px 6px; border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 24%, var(--stv-line)); border-radius:999px; color:var(--stv-muted); font-size:10.5px; line-height:1.5; }
      .stv-card-role strong { color:var(--stv-ink); font-weight:600; }
      .stv-card-report { padding:6px 8px; border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, var(--stv-line)); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 5%, transparent); color:var(--stv-muted); font-size:11px; line-height:1.5; overflow-wrap:anywhere; }
      .stv-card-report-label { color:var(--stv-ink); font-weight:600; }
      .stv-card-report-text { margin-top:2px; max-height:6.6em; overflow:auto; white-space:pre-wrap; }
      .stv-card-warn { display:flex; align-items:center; gap:5px; flex-wrap:wrap; }
      .stv-empty { display:flex; flex-direction:column; align-items:flex-start; gap:10px; padding:34px 28px; border:1px dashed var(--stv-line-strong); border-radius:18px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 68%, transparent); }
      .stv-empty-icon { display:inline-flex; align-items:center; justify-content:center; width:42px; height:42px; border-radius:12px; color:var(--stv-muted); background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 68%, transparent); border:1px solid var(--stv-line); }
      .stv-empty-title { margin:0; font-size:17px; line-height:1.35; font-weight:650; }
      .stv-empty-copy { max-width:680px; margin:0; color:var(--stv-muted); font-size:12.5px; line-height:1.7; overflow-wrap:anywhere; }
      .stv-empty-actions { display:flex; align-items:center; gap:7px; flex-wrap:wrap; margin-top:2px; }
      .stv-loading { display:flex; align-items:center; gap:8px; padding:30px 4px; color:var(--stv-muted); font-size:12.5px; }
      .stv-loading-dot { width:7px; height:7px; border-radius:50%; background:var(--dsw-alias-brand-primary); animation:stv-pulse 1.4s ease-in-out infinite; }
      @keyframes stv-pulse { 0%, 100% { opacity:.35; transform:scale(.85); } 50% { opacity:1; transform:scale(1); } }
      .stv-banner { padding:8px 10px; border:1px solid color-mix(in srgb, var(--stv-warn) 32%, var(--stv-line)); border-radius:9px; color:var(--stv-muted); background:color-mix(in srgb, var(--stv-warn) 8%, transparent); font-size:12px; line-height:1.5; }
      .stv-banner.error { border-color:color-mix(in srgb, var(--stv-danger) 35%, var(--stv-line)); background:color-mix(in srgb, var(--stv-danger) 8%, transparent); }
      @container stv (max-width:900px) {
        .stv-overview { grid-template-columns:1fr; }
      }
      @container stv (max-width:820px) {
        .stv-flow { grid-template-columns:1fr; }
        .stv-stage { border-left:0; border-top:1px solid var(--stv-line); }
        .stv-stage:first-child { border-top:0; }
        .stv-stage.done { border-top:1px solid var(--stv-line); }
      }
      @container stv (max-width:760px) {
        .stv-done-grid, .stv-terminal-grid { grid-template-columns:1fr; }
      }
      @media (max-width:640px) {
        .stv-root { padding:16px 12px 40px; }
        .stv-title { font-size:19px; }
        .stv-stats { grid-template-columns:repeat(3, minmax(0, 1fr)); row-gap:12px; }
        .stv-stat { padding:0 10px; }
        .stv-stat:nth-child(3n+1) { border-left:0; padding-left:0; }
        .stv-progress-note { text-align:left; }
        .stv-head-actions { width:100%; }
        .stv-role-task { grid-template-columns:1fr; }
        .stv-role-task .stv-pill { justify-self:flex-start; }
        .stv-empty { padding:26px 18px; }
        .stv-context { font-size:11.5px; }
      }
    `;
      function Page({ ctx }) {
        const [navigation] = useState(() => takeNavigationMarker());
        const [snapshot, setSnapshot] = useState(null);
        const [loading, setLoading] = useState(true);
        const [error, setError] = useState(null);
        const [toast, setToast] = useState(null);
        const [busy, setBusy] = useState(null);
        const [wsState, setWsState] = useState("connecting");
        const [tab, setTab] = useState(() => {
          if (navigation?.tab && ["monitor", "tasks", "docs", "graph", "config"].includes(navigation.tab)) return navigation.tab;
          const marker = readHotUpdateMarker();
          return marker?.reopenPanel && ["monitor", "tasks", "docs", "graph", "config"].includes(marker.tab) ? marker.tab : "monitor";
        });
        const [monitorMode, setMonitorMode] = useState(() => {
          const marker = readHotUpdateMarker();
          return marker?.reopenPanel && ["overview", "split", "focus"].includes(marker.monitorMode) ? marker.monitorMode : "overview";
        });
        const [selectedSeatId, setSelectedSeatId] = useState(null);
        const [splitSeatIds, setSplitSeatIds] = useState(null);
        const [modal, setModal] = useState(() => navigation?.openGroupCreate ? { type: "group-create", projectPath: navigation.projectPath ?? "" } : null);
        const [docView, setDocView] = useState(null);
        const [selectedDocId, setSelectedDocId] = useState(null);
        const [showDocPublish, setShowDocPublish] = useState(false);
        const [docPublishMode, setDocPublishMode] = useState("text");
        const [docQuery, setDocQuery] = useState("");
        const [docStatusFilter, setDocStatusFilter] = useState("all");
        const [relationQuery, setRelationQuery] = useState("");
        const [relationFilter, setRelationFilter] = useState("all");
        const [showCreate, setShowCreate] = useState(false);
        const [eventType, setEventType] = useState("all");
        const [eventSource, setEventSource] = useState("all");
        const [eventSearch, setEventSearch] = useState("");
        const [eventSelectedId, setEventSelectedId] = useState(null);
        const [expandedQueueIds, setExpandedQueueIds] = useState(() => /* @__PURE__ */ new Set());
        const [queueShowAll, setQueueShowAll] = useState(false);
        const [collabSearch, setCollabSearch] = useState("");
        const [collabOrder, setCollabOrder] = useState("latest");
        const [taskFilter, setTaskFilter] = useState("all");
        const [taskSearch, setTaskSearch] = useState("");
        const [taskView, setTaskView] = useState("list");
        const [taskStatusFilter, setTaskStatusFilter] = useState("all");
        const [taskQuery, setTaskQuery] = useState("");
        const [showTaskCreate, setShowTaskCreate] = useState(false);
        const [upgradeOpen, setUpgradeOpen] = useState(false);
        const [upgradeCheckBusy, setUpgradeCheckBusy] = useState(false);
        const [upgradeStarting, setUpgradeStarting] = useState(false);
        const [upgradeTargetVersion, setUpgradeTargetVersion] = useState(null);
        const [upgradeError, setUpgradeError] = useState(null);
        const [configDraft, setConfigDraft] = useState(null);
        const [configSourceGroup, setConfigSourceGroup] = useState(null);
        const [configSection, setConfigSection] = useState("auto");
        const [groupId, setGroupId] = useState(() => readStoredGroupId());
        const [refreshing, setRefreshing] = useState(false);
        const [hotSwapWaitTarget, setHotSwapWaitTarget] = useState(null);
        const [hotUpdateNeedsReload, setHotUpdateNeedsReload] = useState(false);
        const refreshTimer = useRef(null);
        const groupIdRef = useRef(groupId);
        const tabRef = useRef(tab);
        const monitorModeRef = useRef(monitorMode);
        const refreshState = useRef({ running: false, pending: null, promise: null });
        tabRef.current = tab;
        monitorModeRef.current = monitorMode;
        const hotUpdateMarker = (targetVersion) => ({
          targetVersion,
          ownerInstance: CLIENT_INSTANCE,
          startedAt: Date.now(),
          reopenPanel: true,
          tab: tabRef.current,
          monitorMode: monitorModeRef.current
        });
        const refresh = useCallback((requestedGroupId, options = {}) => {
          const state = refreshState.current;
          state.pending = { requestedGroupId, options };
          if (state.running) return state.promise;
          state.running = true;
          setRefreshing(true);
          state.promise = (async () => {
            try {
              while (state.pending) {
                const job = state.pending;
                state.pending = null;
                const selected = job.requestedGroupId ?? groupIdRef.current;
                const includePanes = job.options?.includePanes ?? (tabRef.current === "monitor" && monitorModeRef.current !== "overview");
                const timeout = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(3e4) : void 0;
                const init = timeout ? { signal: timeout } : void 0;
                try {
                  let body;
                  try {
                    body = await request(bootstrapPath(selected, includePanes), init);
                  } catch (err) {
                    if (err?.code !== "group_not_found" || !selected) throw err;
                    groupIdRef.current = null;
                    setGroupId(null);
                    storeGroupId(null);
                    body = await request(bootstrapPath(null, includePanes), init);
                  }
                  if (selected && groupIdRef.current !== selected) continue;
                  const resolvedGroupId = body.snapshot?.groupId ?? body.snapshot?.group?.id ?? selected ?? null;
                  groupIdRef.current = resolvedGroupId;
                  setGroupId(resolvedGroupId);
                  storeGroupId(resolvedGroupId);
                  setSnapshot(body.snapshot);
                  setError(null);
                } catch (err) {
                  if (selected && groupIdRef.current !== selected) continue;
                  setError(errorText(err));
                } finally {
                  setLoading(false);
                }
              }
            } finally {
              state.running = false;
              state.promise = null;
              setRefreshing(false);
            }
          })();
          return state.promise;
        }, []);
        useEffect(() => {
          void refresh();
        }, [refresh]);
        useEffect(() => {
          if (tab === "monitor" && monitorMode !== "overview") void refresh();
        }, [tab, monitorMode, refresh]);
        useEffect(() => {
          if (!toast) return void 0;
          const handle = setTimeout(() => setToast(null), 4500);
          return () => clearTimeout(handle);
        }, [toast]);
        useEffect(() => {
          let disposed = false;
          let socket = null;
          let retry = 0;
          let retryTimer = null;
          const connect = () => {
            if (disposed) return;
            setWsState(retry === 0 ? "connecting" : "reconnecting");
            try {
              socket = new WebSocket(wsUrl());
            } catch {
              schedule();
              return;
            }
            socket.onopen = () => {
              if (disposed) return;
              retry = 0;
              setWsState("live");
              socket.send(JSON.stringify({ op: "subscribe", protocol: 1, groupId: groupIdRef.current }));
              void refresh();
            };
            socket.onmessage = (event) => {
              if (disposed) return;
              let message;
              try {
                message = JSON.parse(event.data);
              } catch {
                return;
              }
              if (message?.type === "changed") {
                if (message.groupId && groupIdRef.current && message.groupId !== groupIdRef.current) return;
                if (refreshTimer.current) clearTimeout(refreshTimer.current);
                refreshTimer.current = setTimeout(() => {
                  void refresh();
                }, 90);
              } else if (message?.type === "pane" && message.sessionId && message.activity) {
                setSnapshot((previous) => {
                  if (!previous) return previous;
                  const seat = previous.seats.find((item) => item.binding?.sessionId === message.sessionId);
                  if (!seat?.binding) return previous;
                  const panes = [...previous.panes ?? []];
                  let index = panes.findIndex((item) => item.sessionId === message.sessionId);
                  if (index < 0) {
                    panes.push({ bindingId: seat.binding.id, bindingEpoch: seat.binding.bindingEpoch, sessionId: message.sessionId, status: "live", cursor: message.activity.seq, activities: [] });
                    index = panes.length - 1;
                  }
                  const pane = { ...panes[index], status: "live", activities: [...panes[index].activities ?? []] };
                  if (!pane.activities.some((item) => item.seq === message.activity.seq)) pane.activities.push(message.activity);
                  pane.activities = pane.activities.slice(-30);
                  pane.cursor = message.activity.seq;
                  panes[index] = pane;
                  return { ...previous, panes };
                });
              }
            };
            socket.onclose = () => {
              if (disposed) return;
              setWsState("reconnecting");
              schedule();
            };
            socket.onerror = () => {
            };
          };
          const schedule = () => {
            if (disposed) return;
            if (retryTimer) clearTimeout(retryTimer);
            const delay = Math.min(1e4, 800 * 2 ** retry++);
            retryTimer = setTimeout(connect, delay);
          };
          connect();
          return () => {
            disposed = true;
            if (retryTimer) clearTimeout(retryTimer);
            if (refreshTimer.current) clearTimeout(refreshTimer.current);
            try {
              socket?.close();
            } catch {
            }
          };
        }, [refresh]);
        useEffect(() => {
          if (!upgradeTargetVersion) return void 0;
          let disposed = false;
          let attempts = 0;
          const poll = async () => {
            if (disposed) return;
            attempts += 1;
            try {
              const includePanes = tabRef.current === "monitor" && monitorModeRef.current !== "overview";
              const body = await request(bootstrapPath(groupIdRef.current, includePanes));
              if (disposed) return;
              setSnapshot(body.snapshot);
              setError(null);
              const plugin = body.snapshot?.plugin;
              if (plugin?.currentVersion === upgradeTargetVersion) {
                const marker = readHotUpdateMarker();
                if (!marker || marker.targetVersion !== upgradeTargetVersion) {
                  writeHotUpdateMarker(hotUpdateMarker(upgradeTargetVersion));
                }
                setToast({ kind: "success", text: `\u5DF2\u68C0\u6D4B\u5230 v${upgradeTargetVersion}\uFF0C\u7B49\u5F85\u524D\u7AEF\u6A21\u5757\u70ED\u66FF\u6362\u2026` });
                setUpgradeOpen(false);
                setHotSwapWaitTarget(upgradeTargetVersion);
                setUpgradeTargetVersion(null);
                return;
              }
              const last = plugin?.upgrade?.lastUpgrade;
              if (last?.status === "failed" || last?.status === "cancelled") {
                writeHotUpdateMarker(null);
                setUpgradeError(last.error?.message ?? "\u5728\u7EBF\u70ED\u66F4\u65B0\u5931\u8D25\u3002");
                setToast({ kind: "error", text: last.error?.message ?? "\u5728\u7EBF\u70ED\u66F4\u65B0\u5931\u8D25\u3002" });
                setUpgradeTargetVersion(null);
                return;
              }
              if (last?.status === "restart-required") {
                writeHotUpdateMarker(null);
                setUpgradeError("\u5347\u7EA7\u5305\u5DF2\u5B89\u88C5\uFF0C\u4F46\u5F53\u524D DSH \u9700\u8981\u91CD\u542F\u540E\u624D\u80FD\u751F\u6548\u3002");
                setToast({ kind: "error", text: "\u5347\u7EA7\u5305\u5DF2\u5B89\u88C5\uFF0C\u4F46\u5F53\u524D DSH \u9700\u8981\u91CD\u542F\u540E\u624D\u80FD\u751F\u6548\u3002" });
                setUpgradeTargetVersion(null);
                return;
              }
            } catch {
            }
            if (attempts >= 60 && !disposed) {
              writeHotUpdateMarker(null);
              setUpgradeError("\u7B49\u5F85\u70ED\u66F4\u65B0\u8D85\u65F6\uFF0C\u8BF7\u68C0\u67E5\u670D\u52A1\u65E5\u5FD7\u6216\u7A0D\u540E\u91CD\u8BD5\u3002");
              setToast({ kind: "error", text: "\u7B49\u5F85\u70ED\u66F4\u65B0\u8D85\u65F6\uFF0C\u8BF7\u68C0\u67E5\u670D\u52A1\u65E5\u5FD7\u6216\u7A0D\u540E\u91CD\u8BD5\u3002" });
              setUpgradeTargetVersion(null);
            }
          };
          void poll();
          const timer = setInterval(() => {
            void poll();
          }, 1200);
          return () => {
            disposed = true;
            clearInterval(timer);
          };
        }, [upgradeTargetVersion]);
        useEffect(() => {
          if (!hotSwapWaitTarget) return void 0;
          const timer = setTimeout(() => setHotUpdateNeedsReload(true), 8e3);
          return () => clearTimeout(timer);
        }, [hotSwapWaitTarget]);
        useEffect(() => {
          const marker = readHotUpdateMarker();
          const current = snapshot?.plugin?.currentVersion;
          if (!marker?.targetVersion || !current) return;
          if (current === marker.targetVersion) {
            if (marker.ownerInstance === CLIENT_INSTANCE) return;
            writeHotUpdateMarker(null);
            setToast({ kind: "success", text: `\u5DF2\u66F4\u65B0\u5230 v${current}\uFF08DSH \u672A\u91CD\u542F\uFF09` });
            setUpgradeOpen(false);
            setUpgradeTargetVersion(null);
            setHotUpdateNeedsReload(false);
            return;
          }
          if (marker.startedAt && Date.now() - marker.startedAt > 10 * 60 * 1e3) writeHotUpdateMarker(null);
        }, [snapshot?.plugin?.currentVersion]);
        useEffect(() => {
          const target = snapshot?.plugin?.upgrade?.inFlight?.targetVersion;
          if (target && !upgradeTargetVersion) setUpgradeTargetVersion(target);
        }, [snapshot, upgradeTargetVersion]);
        useEffect(() => {
          if (tab !== "config" || !snapshot?.limits) return;
          const selectedGroupId = snapshot?.groupId ?? groupId ?? null;
          if (!selectedGroupId || configSourceGroup === selectedGroupId) return;
          setConfigSourceGroup(selectedGroupId);
          setConfigDraft(configDraftFromLimits(snapshot.limits));
        }, [tab, snapshot, groupId, configSourceGroup]);
        const matrix = snapshot?.matrix ?? null;
        const groups = snapshot?.groups ?? [];
        const currentGroupId = snapshot?.groupId ?? groupId ?? null;
        const currentGroup = snapshot?.group ?? groups.find((group) => group.id === currentGroupId) ?? null;
        const currentGroupArchived = !!currentGroup?.archivedAt;
        const seats = snapshot?.seats ?? [];
        const boundSeats = seats.filter((seat) => seat.binding);
        const primarySeat = seats.find((seat) => seat.id === matrix?.primarySeatId) ?? null;
        const selectedSeat = seats.find((seat) => seat.id === selectedSeatId) ?? (primarySeat?.binding ? primarySeat : null) ?? boundSeats[0] ?? seats[0] ?? null;
        const candidateSessions = snapshot?.sessions ?? [];
        const pluginInfo = snapshot?.plugin ?? null;
        const upgradeAvailable = pluginInfo?.available === true && !!pluginInfo.latest?.version;
        const upgradeInFlight = !!(pluginInfo?.upgrade?.inFlight || upgradeTargetVersion);
        const effectiveSplit = splitSeatIds ?? boundSeats.slice(0, 4).map((seat) => seat.id);
        const splitSeats = effectiveSplit.map((id) => seats.find((seat) => seat.id === id)).filter(Boolean).slice(0, 4);
        const messages = snapshot?.messages ?? [];
        const chains = snapshot?.chains ?? [];
        const tasks = snapshot?.tasks ?? [];
        const childrenByParent = /* @__PURE__ */ new Map();
        for (const task of tasks) {
          if (!task.parentTaskId) continue;
          const current = childrenByParent.get(task.parentTaskId) ?? [];
          current.push(task);
          childrenByParent.set(task.parentTaskId, current);
        }
        for (const children of childrenByParent.values()) {
          children.sort((left, right) => (left.subtaskOrder ?? 0) - (right.subtaskOrder ?? 0) || String(left.createdAt).localeCompare(String(right.createdAt)) || String(left.id).localeCompare(String(right.id)));
        }
        const hasChildren = (taskId) => (childrenByParent.get(taskId)?.length ?? 0) > 0;
        const isTerminalTask = (task) => ["done", "cancelled", "superseded"].includes(task?.status) || task?.acceptance === "accepted";
        const isActiveWorkTask = (task) => {
          if (!task || isTerminalTask(task)) return false;
          if (!["open", "in_progress", "blocked"].includes(task.status)) return false;
          if (hasChildren(task.id)) return false;
          return (task.assignments ?? []).some((assignment) => !assignment.supersededAt);
        };
        const unfinishedTasks = tasks.filter((task) => !isTerminalTask(task));
        const activeWorkTasks = tasks.filter(isActiveWorkTask);
        const pendingAcceptanceTasks = tasks.filter((task) => !isTerminalTask(task) && task.status === "review" && task.acceptance === "pending");
        const staleTasks = tasks.filter((task) => task.health?.stale);
        const possibleCoveredTasks = tasks.filter((task) => (task.health?.possibleReplacedBy?.length ?? 0) > 0);
        const canSupersedeTask = (task) => task && !task.parentTaskId && !hasChildren(task.id) && ["open", "in_progress", "blocked", "review"].includes(task.status) && task.acceptance !== "accepted";
        const taskHealthWarnings = (task) => {
          const warnings = task?.health?.warnings ?? [];
          return {
            noProgress: warnings.some((warning) => warning.code === "no_progress"),
            possibleCovered: task?.health?.possibleReplacedBy ?? []
          };
        };
        const docs = snapshot?.docs ?? [];
        const activeChains = chains.filter((chain) => chain.state === "active").length;
        const trippedChains = chains.filter((chain) => chain.state === "tripped");
        const uncertainMessages = messages.filter((message) => message.status === "uncertain");
        const queuedMessages = messages.filter((message) => message.status === "queued");
        const runningSeatCount = boundSeats.filter((seat) => candidateSessions.find((session) => session.sessionId === seat.binding?.sessionId)?.running).length;
        const usageTotal = boundSeats.reduce((sum, seat) => sum + tokenTotal(candidateSessions.find((session) => session.sessionId === seat.binding?.sessionId)?.tokenUsage), 0);
        const queueHeadByTarget = /* @__PURE__ */ new Map();
        for (const message of queuedMessages) {
          if (!queueHeadByTarget.has(message.targetSeatId)) queueHeadByTarget.set(message.targetSeatId, message.id);
        }
        const sortedMessages = [...messages].sort((left, right) => {
          const leftTime = Date.parse(left.createdAt ?? left.queuedAt ?? "") || 0;
          const rightTime = Date.parse(right.createdAt ?? right.queuedAt ?? "") || 0;
          return rightTime - leftTime;
        });
        const seatName = (id) => seats.find((seat) => seat.id === id)?.label ?? (id ? "\u5E2D\u4F4D" : "\u2014");
        const sourceName = (message) => message.origin === "human" ? "\u4EBA\u5DE5" : seatName(message.originSeatId);
        const targetName = (message) => seatName(message.targetSeatId);
        const toggleQueueExpanded = (id) => setExpandedQueueIds((current) => {
          const next = new Set(current);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
        const run = async (label, action) => {
          if (busy) return;
          setBusy(label);
          setToast(null);
          try {
            await action();
            await refresh();
          } catch (err) {
            setToast({ kind: "error", text: errorText(err) });
            await refresh();
          } finally {
            setBusy(null);
          }
        };
        const runRefresh = async () => {
          if (busy) return;
          setBusy("\u5237\u65B0");
          setToast(null);
          try {
            await refresh();
          } catch (err) {
            setToast({ kind: "error", text: errorText(err) });
          } finally {
            setBusy(null);
          }
        };
        const command = async (name, payload, expected = {}) => {
          if (!matrix && name !== "matrix.create" && !name.startsWith("group.")) throw new Error("\u8BF7\u5148\u521B\u5EFA\u77E9\u9635\u3002");
          const operationId = uid("op");
          return request("/commands", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              protocol: 1,
              operationId,
              groupId: currentGroupId ?? void 0,
              matrixId: matrix?.id,
              command: name,
              expected,
              payload
            })
          });
        };
        const createGroup = async (payload) => {
          const body = await command("group.create", payload, {});
          const nextGroupId = body.result?.groupId;
          if (nextGroupId) {
            groupIdRef.current = nextGroupId;
            setGroupId(nextGroupId);
            storeGroupId(nextGroupId);
          }
          return body;
        };
        const selectGroup = (groupIdValue) => {
          if (!groupIdValue || groupIdValue === currentGroupId) return;
          groupIdRef.current = groupIdValue;
          setGroupId(groupIdValue);
          storeGroupId(groupIdValue);
          setModal(null);
          setDocView(null);
          setSelectedSeatId(null);
          setEventSelectedId(null);
          void refresh(groupIdValue);
        };
        const doCommand = (label, name, payload, expected) => run(label, async () => {
          await command(name, payload, expected);
        });
        const updateConfigDraft = (key, value) => {
          setConfigDraft((previous) => ({ ...previous ?? {}, [key]: value }));
        };
        const reloadConfigDraft = () => {
          setConfigDraft(configDraftFromLimits(snapshot?.limits));
          setConfigSourceGroup(currentGroupId);
          setToast({ kind: "success", text: "\u5DF2\u91CD\u65B0\u8F7D\u5165\u5F53\u524D\u56E2\u4F53\u7684\u914D\u7F6E\u3002" });
        };
        const saveConfig = async (event) => {
          event.preventDefault();
          if (busy || !configDraft || !matrix || currentGroupArchived) return;
          const payload = {};
          for (const field of CONFIG_FIELDS) {
            if (field.type === "toggle") {
              payload[field.key] = !!configDraft[field.key];
              continue;
            }
            const value = Number(configDraft[field.key]);
            if (!Number.isFinite(value)) {
              setToast({ kind: "error", text: `${field.label} \u9700\u8981\u586B\u5199\u6570\u5B57\u3002` });
              return;
            }
            if (value < field.min || value > field.max) {
              setToast({ kind: "error", text: `${field.label} \u8303\u56F4\u662F ${field.min}\u2013${field.max}\u3002` });
              return;
            }
            let raw = Math.round(value);
            if (field.unit === "seconds") raw = Math.round(value * 1e3);
            else if (field.unit === "mb") raw = Math.round(value * 1048576);
            else if (field.unit === "kb") raw = Math.round(value * 1024);
            payload[field.key] = raw;
          }
          setBusy("\u4FDD\u5B58\u914D\u7F6E");
          setToast(null);
          try {
            const body = await command("limits.update", payload, { matrixRevision: matrix.revision });
            await refresh();
            if (body.result?.limits) setConfigDraft(configDraftFromLimits(body.result.limits));
            setConfigSourceGroup(currentGroupId);
            setToast({ kind: "success", text: "\u914D\u7F6E\u5DF2\u4FDD\u5B58\uFF0C\u540E\u7EED\u626B\u63CF\u548C\u65B0\u5EFA\u81EA\u52A8\u94FE\u4F1A\u4F7F\u7528\u65B0\u503C\u3002" });
          } catch (err) {
            setToast({ kind: "error", text: errorText(err) });
            await refresh();
          } finally {
            setBusy(null);
          }
        };
        const resetConfig = async () => {
          if (busy || !matrix || currentGroupArchived) return;
          setBusy("\u6062\u590D\u9ED8\u8BA4\u914D\u7F6E");
          setToast(null);
          try {
            const body = await command("limits.reset", {}, { matrixRevision: matrix.revision });
            await refresh();
            if (body.result?.limits) setConfigDraft(configDraftFromLimits(body.result.limits));
            setConfigSourceGroup(currentGroupId);
            setModal(null);
            setToast({ kind: "success", text: "\u5DF2\u6062\u590D\u5F53\u524D\u56E2\u4F53\u7684\u9ED8\u8BA4\u914D\u7F6E\u3002" });
          } catch (err) {
            setToast({ kind: "error", text: errorText(err) });
            await refresh();
          } finally {
            setBusy(null);
          }
        };
        const requestClearConfirmation = (seat) => run("\u51C6\u5907\u6E05\u961F\u786E\u8BA4", async () => {
          const response = await command("runtime.confirmClear", { seatId: seat.id }, {
            matrixRevision: matrix.revision,
            controlEpoch: matrix.controlEpoch,
            bindingEpoch: seat.bindingEpoch
          });
          setModal({ type: "clear", seatId: seat.id, confirmation: response.result });
        });
        const toggleSplit = (seatId) => {
          const current = splitSeatIds ?? boundSeats.slice(0, 4).map((seat) => seat.id);
          if (current.includes(seatId)) setSplitSeatIds(current.filter((id) => id !== seatId));
          else if (current.length >= 4) setToast({ kind: "error", text: "\u5206\u5C4F\u6700\u591A\u663E\u793A\u56DB\u4E2A\u5E2D\u4F4D\u3002" });
          else setSplitSeatIds([...current, seatId]);
        };
        const openNative = (seat) => {
          if (!seat?.binding?.sessionId) return;
          try {
            ctx.uiWorkspace?.openSession(seat.binding.sessionId);
          } catch (err) {
            setToast({ kind: "error", text: `\u65E0\u6CD5\u6253\u5F00\u539F\u751F\u4F1A\u8BDD\uFF1A${err.message}` });
          }
        };
        const viewDoc = async (docId, revision) => {
          setDocView({ docId, revision, loading: true });
          try {
            const body = await request(`/docs/${encodeURIComponent(docId)}/revisions/${revision}`);
            setDocView({ docId, revision, loading: false, data: body, error: null });
          } catch (err) {
            setDocView({ docId, revision, loading: false, error: errorText(err) });
          }
        };
        const closeModal = () => setModal(null);
        const checkUpgrade = async () => {
          if (upgradeCheckBusy) return;
          setUpgradeCheckBusy(true);
          setUpgradeError(null);
          try {
            const body = await request("/upgrade");
            if (body.upgrade?.error) setUpgradeError(body.upgrade.error.message);
            await refresh();
          } catch (err) {
            setUpgradeError(errorText(err));
          } finally {
            setUpgradeCheckBusy(false);
          }
        };
        const openUpgrade = () => {
          setModal(null);
          setDocView(null);
          setUpgradeError(null);
          setUpgradeOpen(true);
          void checkUpgrade();
        };
        const startUpgrade = async () => {
          if (upgradeStarting || upgradeInFlight) return;
          const target = snapshot?.plugin?.latest?.version;
          if (!target) {
            setUpgradeError("\u5F53\u524D\u6CA1\u6709\u53EF\u70ED\u66F4\u65B0\u7684\u65B0\u7248\u672C\u3002");
            return;
          }
          setUpgradeOpen(true);
          setUpgradeStarting(true);
          setUpgradeError(null);
          try {
            const body = await request("/upgrade", { method: "POST" });
            const targetVersion = body.upgrade?.targetVersion ?? target;
            writeHotUpdateMarker(hotUpdateMarker(targetVersion));
            setUpgradeTargetVersion(targetVersion);
            setToast({ kind: "success", text: `\u6B63\u5728\u70ED\u66F4\u65B0\u5230 v${targetVersion}\u2026` });
          } catch (err) {
            if (err?.status) {
              setUpgradeError(errorText(err));
              setToast({ kind: "error", text: errorText(err) });
            } else {
              writeHotUpdateMarker(hotUpdateMarker(target));
              setUpgradeTargetVersion(target);
              setToast({ kind: "success", text: `\u6B63\u5728\u7B49\u5F85 v${target} \u70ED\u66F4\u65B0\u2026` });
            }
          } finally {
            setUpgradeStarting(false);
          }
        };
        if (loading) {
          return /* @__PURE__ */ React.createElement("div", { className: "sm-root" }, /* @__PURE__ */ React.createElement("div", { className: "sm-shell" }, /* @__PURE__ */ React.createElement("div", { className: "sm-empty" }, "\u6B63\u5728\u52A0\u8F7D Session Matrix\u2026")));
        }
        if (!matrix) {
          return /* @__PURE__ */ React.createElement("div", { className: "sm-root" }, /* @__PURE__ */ React.createElement("div", { className: "sm-shell" }, /* @__PURE__ */ React.createElement("style", null, CSS), /* @__PURE__ */ React.createElement("div", { className: "sm-header" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-title" }, "Session Matrix ", /* @__PURE__ */ React.createElement("span", { className: "sm-title-sub" }, "\xB7 ", currentGroup?.name ?? "\u672A\u547D\u540D\u56E2\u4F53")), /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u5E73\u7EA7\u666E\u901A\u4F1A\u8BDD\u7684\u534F\u8C03\u5E73\u9762")), /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u5C1A\u672A\u521B\u5EFA\u77E9\u9635")), groups.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-groupbar" }, /* @__PURE__ */ React.createElement("span", { className: "sm-group-label" }, "\u56E2\u4F53"), /* @__PURE__ */ React.createElement(
            "select",
            {
              className: "sm-select sm-group-select",
              "aria-label": "\u9009\u62E9\u56E2\u4F53",
              value: currentGroupId ?? "",
              onChange: (event) => selectGroup(event.target.value),
              disabled: busy
            },
            groups.map((group) => /* @__PURE__ */ React.createElement("option", { key: group.id, value: group.id }, group.name, group.archivedAt ? "\uFF08\u5DF2\u5F52\u6863\uFF09" : ""))
          ), /* @__PURE__ */ React.createElement("span", { className: "sm-group-project", title: currentGroup?.projectPath ?? "\u672A\u7ED1\u5B9A\u9879\u76EE\u76EE\u5F55" }, "\u9879\u76EE\uFF1A", currentGroup?.projectPath ?? "\u672A\u7ED1\u5B9A\u9879\u76EE\u76EE\u5F55")), error && /* @__PURE__ */ React.createElement("div", { className: "sm-error" }, error), /* @__PURE__ */ React.createElement("div", { className: "sm-card" }, /* @__PURE__ */ React.createElement("div", { className: "sm-card-title" }, "\u521B\u5EFA\u77E9\u9635"), /* @__PURE__ */ React.createElement("p", { className: "sm-subtle" }, "\u77E9\u9635\u53EA\u534F\u8C03\u666E\u901A\u4F1A\u8BDD\uFF1Aowner \u53EF\u7ED1\u5B9A\u5DF2\u6709\u4F1A\u8BDD\uFF0C\u4E3B\u63A7\u4E5F\u53EF\u5728\u81EA\u52A8\u6A21\u5F0F\u4E0B\u6309\u4EFB\u52A1\u9700\u8981\u7528\u9884\u8BBE\u4EBA\u8BBE\u521B\u5EFA\u5E76\u7ED1\u5B9A\u72EC\u7ACB\u4F1A\u8BDD\u3002\u9ED8\u8BA4\u4EBA\u5DE5\u63A7\u5236\uFF0C\u5FC5\u987B\u5148\u7ED1\u5B9A\u5E2D\u4F4D\u5E76\u6307\u5B9A\u4E3B\u63A7\uFF0C\u624D\u80FD\u542F\u7528\u81EA\u52A8\u63A7\u5236\u3002"), /* @__PURE__ */ React.createElement("form", { className: "sm-inline-form", onSubmit: (event) => {
            event.preventDefault();
            const value = new FormData(event.currentTarget).get("name");
            void run("\u521B\u5EFA\u77E9\u9635", async () => {
              await command("matrix.create", { name: value }, {});
            });
          } }, /* @__PURE__ */ React.createElement(Field, { label: "\u77E9\u9635\u540D\u79F0" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "name", defaultValue: "Session Matrix", maxLength: 120 })), /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "submit", disabled: busy }, busy ? "\u521B\u5EFA\u4E2D\u2026" : "\u521B\u5EFA\u77E9\u9635"))), /* @__PURE__ */ React.createElement("div", { className: "sm-card" }, /* @__PURE__ */ React.createElement("div", { className: "sm-card-title" }, "\u65B0\u5EFA\u9879\u76EE\u56E2\u4F53"), /* @__PURE__ */ React.createElement("p", { className: "sm-subtle" }, "\u4E00\u4E2A\u56E2\u4F53\u53EA\u5904\u7406\u4E00\u4E2A\u9879\u76EE\u3002\u65B0\u56E2\u4F53\u4F7F\u7528\u72EC\u7ACB\u9879\u76EE\u76EE\u5F55\u3001\u72EC\u7ACB\u4F1A\u8BDD\u548C\u72EC\u7ACB\u4EFB\u52A1\u677F\uFF1B\u521B\u5EFA\u540E\u4F1A\u81EA\u52A8\u5207\u6362\u5230\u65B0\u56E2\u4F53\u3002"), /* @__PURE__ */ React.createElement("form", { className: "sm-inline-form", onSubmit: (event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const seatText = String(data.get("seatLabels") ?? "").trim();
            const seatLabels = seatText ? seatText.split(/[,，]/).map((item) => item.trim()).filter(Boolean) : [];
            void run("\u65B0\u5EFA\u56E2\u4F53", async () => {
              await createGroup({
                name: data.get("groupName"),
                projectPath: data.get("projectPath"),
                seatLabels,
                primaryLabel: seatLabels.length ? data.get("primaryLabel") || null : null,
                reviewerLabel: seatLabels.length ? data.get("reviewerLabel") || null : null
              });
            });
          } }, /* @__PURE__ */ React.createElement(Field, { label: "\u56E2\u4F53\u540D\u79F0" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "groupName", required: true, maxLength: 120, placeholder: "\u4F8B\u5982\uFF1AAdmin-OS \u9879\u76EE\u7EC4" })), /* @__PURE__ */ React.createElement(Field, { label: "\u9879\u76EE\u76EE\u5F55" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input sm-mono", name: "projectPath", required: true, maxLength: 500, defaultValue: navigation?.openGroupCreate ? navigation.projectPath ?? "" : "", placeholder: "\u7EDD\u5BF9\u8DEF\u5F84\uFF0C\u4F8B\u5982 /home/llama/admin-os" })), /* @__PURE__ */ React.createElement(Field, { label: "\u521D\u59CB\u5E2D\u4F4D\uFF08\u9017\u53F7\u5206\u9694\uFF09" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "seatLabels", defaultValue: "\u4E3B\u63A7,\u524D\u7AEF,\u540E\u7AEF,\u5BA1\u67E5", maxLength: 400 })), /* @__PURE__ */ React.createElement(Field, { label: "\u4E3B\u63A7\u6807\u7B7E" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "primaryLabel", defaultValue: "\u4E3B\u63A7", maxLength: 80 })), /* @__PURE__ */ React.createElement(Field, { label: "\u8BC4\u5BA1\u5E2D\u6807\u7B7E" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "reviewerLabel", defaultValue: "\u5BA1\u67E5", maxLength: 80 })), /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "submit", disabled: busy }, busy ? "\u521B\u5EFA\u4E2D\u2026" : "\u65B0\u5EFA\u56E2\u4F53"))), toast && /* @__PURE__ */ React.createElement("div", { className: `sm-toast ${toast.kind === "error" ? "sm-error" : "sm-success"}` }, toast.text)));
        }
        const headerActions = /* @__PURE__ */ React.createElement("div", { className: "sm-row sm-header-actions" }, /* @__PURE__ */ React.createElement(Pill, { tone: matrix.controlMode === "auto" ? "good" : "warn" }, matrix.controlMode === "auto" ? "\u81EA\u52A8\u534F\u8C03" : "\u4EBA\u5DE5\u63A7\u5236"), /* @__PURE__ */ React.createElement(Pill, { tone: "brand", title: "\u5F53\u524D\u4E3B\u63A7\u5E2D\u4F4D" }, "\u4E3B\u63A7\u5E2D\u4F4D ", primarySeat?.label ?? "\u672A\u6307\u5B9A"), /* @__PURE__ */ React.createElement(Pill, { tone: trippedChains.length > 0 ? "warn" : activeChains > 0 ? "good" : "neutral", title: "\u6D3B\u52A8\u81EA\u52A8\u94FE\uFF1B\u7194\u65AD\u94FE\u4E0D\u4F1A\u88AB\u81EA\u52A8\u653E\u884C" }, "\u81EA\u52A8\u94FE ", activeChains, trippedChains.length > 0 ? ` \xB7 \u7194\u65AD ${trippedChains.length}` : ""), /* @__PURE__ */ React.createElement(Pill, { tone: uncertainMessages.length > 0 ? "warn" : "neutral", title: "\u7ED3\u679C\u4E0D\u660E\u3001\u9700\u8981\u4EBA\u5DE5\u6838\u5BF9\u7684\u6295\u9012" }, "\u5F85\u6838\u5BF9 ", uncertainMessages.length), /* @__PURE__ */ React.createElement(Pill, { title: `controlEpoch ${matrix.controlEpoch}` }, "\u63A7\u5236\u7248\u672C ", matrix.controlEpoch), matrix.controlMode === "auto" ? /* @__PURE__ */ React.createElement("button", { className: "sm-btn danger", disabled: busy, onClick: () => doCommand("\u4EBA\u5DE5\u63A5\u7BA1", "control.set", { mode: "manual" }, { matrixRevision: matrix.revision, controlEpoch: matrix.controlEpoch }) }, "\u4EBA\u5DE5\u63A5\u7BA1") : /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", disabled: !!busy || !primarySeat, title: !primarySeat ? "\u5148\u6307\u5B9A\u4E3B\u63A7" : "\u6062\u590D\u81EA\u52A8\u534F\u8C03", onClick: () => doCommand("\u6062\u590D\u81EA\u52A8", "control.set", { mode: "auto" }, { matrixRevision: matrix.revision, controlEpoch: matrix.controlEpoch }) }, "\u6062\u590D\u81EA\u52A8"), pluginInfo && /* @__PURE__ */ React.createElement("button", { className: `sm-btn ${upgradeAvailable ? "primary" : ""}`, onClick: openUpgrade, title: "\u7248\u672C\u4E0E\u5728\u7EBF\u70ED\u66F4\u65B0" }, upgradeAvailable ? `\u53D1\u73B0 v${pluginInfo.latest.version}` : `\u7248\u672C v${pluginInfo.currentVersion ?? "\u2014"}`), upgradeAvailable && pluginInfo?.latest?.version && /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", disabled: !!busy || upgradeStarting || upgradeInFlight, onClick: () => {
          void startUpgrade();
        }, title: "\u4E00\u952E\u5728\u7EBF\u70ED\u66F4\u65B0\uFF1A\u7531 DSH \u70ED\u66FF\u6362\u63D2\u4EF6\uFF0C\u65E0\u9700\u91CD\u542F DSH \u6216\u5237\u65B0\u9875\u9762" }, upgradeStarting || upgradeInFlight ? "\u70ED\u66F4\u65B0\u4E2D\u2026" : "\u4E00\u952E\u70ED\u66F4\u65B0"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => {
          void runRefresh();
        } }, "\u5237\u65B0"));
        const groupBar = /* @__PURE__ */ React.createElement("div", { className: "sm-groupbar" }, /* @__PURE__ */ React.createElement("span", { className: "sm-group-label" }, "\u56E2\u4F53"), /* @__PURE__ */ React.createElement(
          "select",
          {
            className: "sm-select sm-group-select",
            "aria-label": "\u9009\u62E9\u56E2\u4F53",
            value: currentGroupId ?? "",
            onChange: (event) => selectGroup(event.target.value),
            disabled: busy || groups.length === 0
          },
          groups.length === 0 && /* @__PURE__ */ React.createElement("option", { value: "" }, "\u6682\u65E0\u56E2\u4F53"),
          groups.map((group) => /* @__PURE__ */ React.createElement("option", { key: group.id, value: group.id }, group.name, group.archivedAt ? "\uFF08\u5DF2\u5F52\u6863\uFF09" : ""))
        ), /* @__PURE__ */ React.createElement("span", { className: "sm-group-project", title: currentGroup?.projectPath ?? "\u672A\u7ED1\u5B9A\u9879\u76EE\u76EE\u5F55" }, "\u9879\u76EE\uFF1A", currentGroup?.projectPath ?? "\u672A\u7ED1\u5B9A\u9879\u76EE\u76EE\u5F55"), currentGroup && !currentGroup.archivedAt && /* @__PURE__ */ React.createElement(Pill, { tone: "neutral", title: "\u5F53\u524D\u56E2\u4F53\u7684\u4EFB\u52A1\u4E0E\u5E2D\u4F4D\u6570\u91CF" }, currentGroup.seatCount, " \u5E2D\u4F4D \xB7 ", currentGroup.taskCount, " \u4EFB\u52A1", currentGroup.staleTaskCount > 0 ? ` \xB7 ${currentGroup.staleTaskCount} \u9648\u65E7\u544A\u8B66` : ""), currentGroupArchived && /* @__PURE__ */ React.createElement(Pill, { tone: "warn" }, "\u5DF2\u5F52\u6863"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "group-create" }) }, "\u65B0\u5EFA\u56E2\u4F53"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy || !currentGroup, onClick: () => setModal({ type: "group-edit", groupId: currentGroupId }) }, "\u7F16\u8F91\u56E2\u4F53"), currentGroupArchived && /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", disabled: busy, onClick: () => doCommand("\u6062\u590D\u56E2\u4F53", "group.restore", { groupId: currentGroupId }, {}) }, "\u6062\u590D\u56E2\u4F53"));
        const tabs = /* @__PURE__ */ React.createElement("div", { className: "sm-tabs", role: "tablist" }, [["monitor", "\u76D1\u63A7"], ["tasks", "\u4EFB\u52A1"], ["docs", "\u8D44\u6599"], ["graph", "\u5173\u7CFB"], ["config", "\u914D\u7F6E"]].map(([key, label]) => /* @__PURE__ */ React.createElement("button", { key, role: "tab", "aria-selected": tab === key, className: `sm-tab ${tab === key ? "active" : ""}`, onClick: () => setTab(key) }, label)));
        const tabLabel = { monitor: "\u76D1\u63A7", tasks: "\u4EFB\u52A1", docs: "\u8D44\u6599", graph: "\u5173\u7CFB", config: "\u914D\u7F6E" }[tab];
        const renderOverview = () => {
          const queueFreezeLabel = (message) => {
            const reason = message.freezeReason;
            if (!reason) return "\u5F85\u4EBA\u5DE5\u653E\u884C";
            return {
              manual_control: "\u4EBA\u5DE5\u63A7\u5236",
              manual_control_active: "\u4EBA\u5DE5\u63A7\u5236",
              seat_held: "\u5E2D\u4F4D\u88AB\u63A5\u7BA1",
              seat_released: "\u5E2D\u4F4D\u5DF2\u6062\u590D",
              auto_mode_reenabled: "\u91CD\u65B0\u542F\u7528\u81EA\u52A8",
              primary_control_changed: "\u4E3B\u63A7\u53D8\u66F4",
              binding_changed: "\u7ED1\u5B9A\u53D8\u66F4",
              host_restart: "\u5BBF\u4E3B\u91CD\u542F",
              dispatch_save_failed: "\u6D3E\u53D1\u4FDD\u5B58\u5931\u8D25",
              wake_window: "\u5524\u9192\u7A97\u53E3\u9650\u6D41",
              control_epoch_changed: "\u63A7\u5236\u7248\u672C\u53D8\u66F4",
              chain_state: "\u81EA\u52A8\u94FE\u7194\u65AD",
              hop_budget: "\u8DF3\u6570\u9884\u7B97\u8017\u5C3D",
              message_budget: "\u6D88\u606F\u9884\u7B97\u8017\u5C3D",
              wake_budget: "\u8F6E\u6B21\u9884\u7B97\u8017\u5C3D",
              manual_release: "\u5F85\u4EBA\u5DE5\u653E\u884C"
            }[reason] ?? reason;
          };
          const queuedFrozenMessages = queuedMessages.filter((message) => message.requiresManualRelease);
          const queuedFrozenCount = queuedFrozenMessages.length;
          const queuedWaitingCount = queuedMessages.length - queuedFrozenCount;
          const queuedTargetIds = [...new Set(queuedMessages.map((message) => message.targetSeatId))];
          const queuePositionById = /* @__PURE__ */ new Map();
          const queueCountByTarget = /* @__PURE__ */ new Map();
          for (const message of queuedMessages) {
            const position = (queueCountByTarget.get(message.targetSeatId) ?? 0) + 1;
            queueCountByTarget.set(message.targetSeatId, position);
            queuePositionById.set(message.id, position);
          }
          const visibleQueuedMessages = queueShowAll ? queuedMessages : queuedMessages.slice(0, 6);
          const visibleQueuedGroups = [];
          const visibleQueueGroupIndex = /* @__PURE__ */ new Map();
          for (const message of visibleQueuedMessages) {
            if (!visibleQueueGroupIndex.has(message.targetSeatId)) {
              visibleQueueGroupIndex.set(message.targetSeatId, visibleQueuedGroups.length);
              visibleQueuedGroups.push({ targetSeatId: message.targetSeatId, messages: [] });
            }
            visibleQueuedGroups[visibleQueueGroupIndex.get(message.targetSeatId)].messages.push(message);
          }
          const search = eventSearch.trim().toLowerCase();
          const eventKinds = ["all", "message", "report", "delegate"];
          const eventTabLabel = { all: "\u5168\u90E8", message: "\u6D88\u606F", report: "\u56DE\u62A5", delegate: "\u59D4\u6D3E" };
          const kindCounts = { all: messages.length, message: 0, report: 0, delegate: 0 };
          for (const message of messages) kindCounts[eventKindOf(message, matrix.primarySeatId)] += 1;
          const filteredEvents = sortedMessages.filter((message) => {
            const kind = eventKindOf(message, matrix.primarySeatId);
            if (eventType !== "all" && kind !== eventType) return false;
            if (eventSource === "human" && message.origin !== "human") return false;
            if (eventSource === "agent" && message.origin !== "agent") return false;
            if (!search) return true;
            return [message.text, message.id, message.deliveryId, statusLabel(message.status), sourceName(message), targetName(message), eventKindLabel(kind)].filter(Boolean).join(" ").toLowerCase().includes(search);
          });
          const visibleEvents = filteredEvents.slice(0, 80);
          const selectedEvent = visibleEvents.find((message) => message.id === eventSelectedId) ?? visibleEvents[0] ?? null;
          const collabSearchText = collabSearch.trim().toLowerCase();
          const collabMessages = sortedMessages.filter((message) => {
            if (!collabSearchText) return true;
            return [message.text, message.id, sourceName(message), targetName(message), statusLabel(message.status), eventKindLabel(eventKindOf(message, matrix.primarySeatId))].filter(Boolean).join(" ").toLowerCase().includes(collabSearchText);
          });
          const messageTime = (message) => Date.parse(message.createdAt ?? message.queuedAt ?? "") || 0;
          const collabTimes = collabMessages.map(messageTime).filter((time) => time > 0);
          const minTime = collabTimes.length ? Math.min(...collabTimes) : 0;
          const maxTime = collabTimes.length ? Math.max(...collabTimes) : 0;
          const collabLatestFirst = collabOrder === "latest";
          const collabAxisStart = collabLatestFirst ? maxTime : minTime;
          const collabAxisEnd = collabLatestFirst ? minTime : maxTime;
          const axisClock = (value) => value ? fmtTime(value) : "\u2014";
          const collabPercent = (time) => {
            if (!time || minTime === maxTime) return 50;
            const ratio = (time - minTime) / (maxTime - minTime);
            return Math.max(0, Math.min(100, (collabLatestFirst ? 1 - ratio : ratio) * 100));
          };
          const laneMap = /* @__PURE__ */ new Map();
          const ensureLane = (key, kind, seat) => {
            if (!laneMap.has(key)) laneMap.set(key, { key, kind, seat });
          };
          for (const message of collabMessages) {
            if (message.origin === "human") ensureLane("human", "human", null);
            else if (message.originSeatId) ensureLane(message.originSeatId, "seat", seats.find((seat) => seat.id === message.originSeatId) ?? null);
            if (message.targetSeatId) ensureLane(message.targetSeatId, "seat", seats.find((seat) => seat.id === message.targetSeatId) ?? null);
          }
          const laneOrder = (seatId) => {
            if (seatId === matrix.primarySeatId) return -1;
            const index = seats.findIndex((seat) => seat.id === seatId);
            return index < 0 ? 999 : index;
          };
          const collabLanes = [...laneMap.values()].sort((left, right) => {
            if (left.kind === "human") return 1;
            if (right.kind === "human") return -1;
            return laneOrder(left.key) - laneOrder(right.key);
          }).map((lane) => {
            const laneSession = lane.seat?.binding ? candidateSessions.find((session) => session.sessionId === lane.seat.binding.sessionId) : null;
            const laneMessages = collabMessages.filter((message) => {
              if (lane.kind === "human") return message.origin === "human";
              return message.originSeatId === lane.key || message.targetSeatId === lane.key;
            });
            const laneTasks = lane.seat ? tasks.filter((task) => (task.assignments ?? []).some((assignment) => assignment.seatId === lane.key && !assignment.supersededAt)).length : 0;
            return {
              ...lane,
              label: lane.kind === "human" ? "\u4EBA\u5DE5" : lane.seat?.label ?? "\u5E2D\u4F4D",
              running: !!laneSession?.running,
              usage: tokenTotal(laneSession?.tokenUsage),
              messages: laneMessages,
              taskCount: laneTasks
            };
          });
          const laneInitial = (lane) => lane.kind === "human" ? "\u4EBA" : lane.label?.trim().slice(0, 1) || "\u5E2D";
          const laneTone = (lane) => lane.kind === "human" ? "sm-avatar-cyan" : lane.key === matrix.primarySeatId ? "" : "sm-avatar-blue";
          const filteredTasks = tasks.filter((task) => {
            if (taskFilter === "in_progress" && task.status !== "in_progress") return false;
            if (taskFilter === "open" && !["open", "blocked"].includes(task.status)) return false;
            if (taskFilter === "review" && task.status !== "review") return false;
            if (taskFilter === "done" && !["done", "cancelled"].includes(task.status)) return false;
            if (taskFilter === "superseded" && task.status !== "superseded") return false;
            const query = taskSearch.trim().toLowerCase();
            if (!query) return true;
            const assignees = (task.assignments ?? []).filter((item) => !item.supersededAt).map((item) => seatName(item.seatId)).join(" ");
            return [task.title, task.description, taskLabel(task.status), acceptanceLabel(task.acceptance), assignees].filter(Boolean).join(" ").toLowerCase().includes(query);
          }).sort((left, right) => (Date.parse(right.updatedAt ?? "") || 0) - (Date.parse(left.updatedAt ?? "") || 0));
          const doneTasks = tasks.filter((task) => ["done", "cancelled"].includes(task.status)).length;
          const supersededTasks = tasks.filter((task) => task.status === "superseded").length;
          const settledTasks = tasks.filter((task) => isTerminalTask(task)).length;
          const taskTabs = [
            ["all", `\u5168\u90E8 ${tasks.length}`],
            ["in_progress", `\u8FDB\u884C\u4E2D ${tasks.filter((task) => task.status === "in_progress").length}`],
            ["open", `\u5F85\u5904\u7406 ${tasks.filter((task) => ["open", "blocked"].includes(task.status)).length}`],
            ["review", `\u5F85\u590D\u6838 ${tasks.filter((task) => task.status === "review").length}`],
            ["done", `\u5DF2\u5B8C\u6210 ${doneTasks}`],
            ["superseded", `\u88AB\u53D6\u4EE3 ${supersededTasks}`]
          ];
          const seatMessages = (seat) => messages.filter((message) => message.originSeatId === seat.id || message.targetSeatId === seat.id).length;
          const seatTasks = (seat) => tasks.filter((task) => (task.assignments ?? []).some((assignment) => assignment.seatId === seat.id && !assignment.supersededAt)).length;
          const openEvent = (message) => {
            setEventType("all");
            setEventSource("all");
            setEventSearch("");
            setEventSelectedId(message.id);
            globalThis.requestAnimationFrame?.(() => {
              document.querySelector(".sm-event-panel")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
            });
          };
          const usageBar = (session) => {
            const usage = session?.tokenUsage;
            const total = tokenTotal(usage);
            return /* @__PURE__ */ React.createElement("span", { className: "sm-node-usage", "aria-label": "\u4F1A\u8BDD token \u7528\u91CF\u6784\u6210" }, usage?.uncachedInputTokens > 0 && /* @__PURE__ */ React.createElement("span", { className: "uncached", style: { width: `${usage.uncachedInputTokens / total * 100}%` } }), usage?.cacheReadTokens > 0 && /* @__PURE__ */ React.createElement("span", { className: "cache-read", style: { width: `${usage.cacheReadTokens / total * 100}%` } }), usage?.cacheWriteTokens > 0 && /* @__PURE__ */ React.createElement("span", { className: "cache-write", style: { width: `${usage.cacheWriteTokens / total * 100}%` } }), usage?.outputTokens > 0 && /* @__PURE__ */ React.createElement("span", { className: "output", style: { width: `${usage.outputTokens / total * 100}%` } }));
          };
          const renderNode = (seat) => {
            const binding = seat.binding;
            const isPrimary = matrix.primarySeatId === seat.id;
            const isSelected = selectedSeat?.id === seat.id;
            const session = candidateSessions.find((item) => item.sessionId === binding?.sessionId);
            const usage = tokenTotal(session?.tokenUsage);
            return /* @__PURE__ */ React.createElement("button", { type: "button", key: seat.id, className: `sm-node ${isPrimary ? "primary" : ""} ${isSelected ? "selected" : ""} ${binding ? "" : "unbound"}`, onClick: () => setSelectedSeatId(seat.id), "aria-pressed": isSelected, title: `${seat.label}${isPrimary ? "\uFF08\u4E3B\u63A7\uFF09" : ""} \xB7 ${binding ? session?.running ? "\u8FD0\u884C\u4E2D" : "\u4F11\u7720" : "\u672A\u7ED1\u5B9A"}` }, /* @__PURE__ */ React.createElement("div", { className: "sm-node-head" }, /* @__PURE__ */ React.createElement("span", { className: `sm-node-avatar ${isPrimary ? "" : binding ? "sm-avatar-blue" : "sm-avatar-orange"}`, "aria-hidden": "true" }, seat.label?.trim().slice(0, 1) || "\u5E2D"), /* @__PURE__ */ React.createElement("span", { className: "sm-node-name" }, seat.label), isPrimary && /* @__PURE__ */ React.createElement("span", { className: "sm-node-tag" }, /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u4E3B\u63A7")), isSelected && /* @__PURE__ */ React.createElement("span", { className: "sm-node-tag" }, /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u5F53\u524D")), /* @__PURE__ */ React.createElement("span", { className: `sm-node-state ${session?.running && binding ? "live" : ""}` }, /* @__PURE__ */ React.createElement("i", null), binding ? session?.running ? "\u8FD0\u884C\u4E2D" : "\u4F11\u7720" : "\u672A\u7ED1\u5B9A")), /* @__PURE__ */ React.createElement("div", { className: "sm-node-sub" }, /* @__PURE__ */ React.createElement("span", null, binding ? /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("span", { className: "sm-mono", title: binding.sessionId }, shortSessionId(binding.sessionId)), " \xB7 \u7B2C ", binding.bindingEpoch, " \u7248") : "\u7ED1\u5B9A\u4E00\u4E2A\u5DF2\u6709\u666E\u901A\u4F1A\u8BDD"), seat.held && /* @__PURE__ */ React.createElement(Pill, { tone: "warn" }, "\u4EBA\u5DE5\u63A5\u7BA1")), binding && usageBar(session), /* @__PURE__ */ React.createElement("div", { className: "sm-node-foot" }, /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("strong", null, usage > 0 ? fmtTokens(usage) : "0"), " Token"), /* @__PURE__ */ React.createElement("span", null, seatMessages(seat), " \u6761\u4E8B\u4EF6 \xB7 ", seatTasks(seat), " \u4E2A\u4EFB\u52A1")));
          };
          const memberSeats = primarySeat ? seats.filter((seat) => seat.id !== primarySeat.id) : seats;
          const selectedSession = selectedSeat?.binding ? candidateSessions.find((session) => session.sessionId === selectedSeat.binding.sessionId) : null;
          const selectedUsage = tokenTotal(selectedSession?.tokenUsage);
          const selectedIsPrimary = selectedSeat?.id === matrix.primarySeatId;
          const sourceParticipant = (message) => {
            if (message.origin === "human") return { label: "\u4EBA\u5DE5", sub: "\u4EBA\u5DE5\u8F93\u5165", initial: "\u4EBA", tone: "sm-avatar-cyan" };
            const seat = seats.find((item) => item.id === message.originSeatId);
            return {
              label: seat?.label ?? "\u5E2D\u4F4D",
              sub: `${message.originSeatId === matrix.primarySeatId ? "\u4E3B\u63A7" : "\u6210\u5458"}${seat?.binding ? ` \xB7 \u4F1A\u8BDD ${shortSessionId(seat.binding.sessionId)}` : ""}`,
              initial: seat?.label?.trim().slice(0, 1) || "\u5E2D",
              tone: message.originSeatId === matrix.primarySeatId ? "" : "sm-avatar-blue"
            };
          };
          const targetParticipant = (message) => {
            const seat = seats.find((item) => item.id === message.targetSeatId);
            return {
              label: seat?.label ?? "\u5E2D\u4F4D",
              sub: `${message.targetSeatId === matrix.primarySeatId ? "\u4E3B\u63A7" : "\u6210\u5458"}${seat?.binding ? ` \xB7 \u4F1A\u8BDD ${shortSessionId(seat.binding.sessionId)}` : ""}`,
              initial: seat?.label?.trim().slice(0, 1) || "\u5E2D",
              tone: message.targetSeatId === matrix.primarySeatId ? "" : "sm-avatar-blue"
            };
          };
          return /* @__PURE__ */ React.createElement("div", { className: "sm-shell", style: { gap: 12 } }, (trippedChains.length > 0 || uncertainMessages.length > 0 || queuedMessages.length > 0) && /* @__PURE__ */ React.createElement("div", { className: "sm-attention" }, trippedChains.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-alert" }, "\u6709 ", trippedChains.length, " \u6761\u81EA\u52A8\u94FE\u5DF2\u88AB\u7194\u65AD\uFF0C\u8BF7\u67E5\u770B\u94FE\u5E76\u5728\u4EBA\u5DE5\u6838\u5BF9\u540E\u5173\u95ED\u6216\u91CD\u65B0\u6388\u6743\u3002"), uncertainMessages.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-alert" }, "\u6709 ", uncertainMessages.length, " \u6761\u6295\u9012\u5904\u4E8E\u201C\u5F85\u6838\u5BF9\u201D\u3002\u7CFB\u7EDF\u4E0D\u4F1A\u81EA\u52A8\u91CD\u53D1\uFF0C\u8BF7\u6838\u5BF9\u76EE\u6807\u4F1A\u8BDD\u540E\u518D\u51B3\u5B9A\u5173\u95ED\u6216\u660E\u786E\u5931\u8D25\u3002"), uncertainMessages.map((message) => /* @__PURE__ */ React.createElement("div", { className: "sm-card", key: message.id }, /* @__PURE__ */ React.createElement("div", { className: "sm-row", style: { justifyContent: "space-between" } }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("strong", null, "\u5F85\u6838\u5BF9\u6295\u9012"), " ", /* @__PURE__ */ React.createElement("span", { className: "sm-mono" }, shortId(message.id))), /* @__PURE__ */ React.createElement(Pill, { tone: "warn" }, "\u4E0D\u4F1A\u81EA\u52A8\u91CD\u53D1")), /* @__PURE__ */ React.createElement("div", { className: "sm-task-desc", style: { marginTop: 6 } }, message.text), /* @__PURE__ */ React.createElement("div", { className: "sm-actions" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => doCommand("\u6838\u5BF9\u6295\u9012", "message.reconcile", { messageId: message.id }, {}) }, "\u6838\u5BF9\u76EE\u6807\u65E5\u5FD7"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => doCommand("\u6807\u8BB0\u4E3A\u5931\u8D25", "message.resolve", { messageId: message.id, decision: "mark_failed", reason: "owner marked failed after restart" }, {}) }, "\u6807\u8BB0\u5931\u8D25"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn danger", disabled: busy, onClick: () => doCommand("\u5173\u95ED\u4E0D\u660E\u6295\u9012", "message.resolve", { messageId: message.id, decision: "close_unknown", reason: "owner closed unknown delivery" }, {}) }, "\u5173\u95ED\u4E0D\u660E")))), queuedMessages.length > 0 && /* @__PURE__ */ React.createElement("section", { className: "sm-panel sm-queue-panel" }, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-title has-icon" }, /* @__PURE__ */ React.createElement("span", { className: "sm-panel-icon queue" }, /* @__PURE__ */ React.createElement(PanelIcon, { kind: "queue" })), "\u81EA\u52A8\u7B49\u5F85\u961F\u5217"), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-sub" }, "\u6309\u76EE\u6807 FIFO \u6392\u961F\uFF1B\u63A5\u7BA1\u51BB\u7ED3\uFF0C\u6362\u7ED1\u4E0D\u4F1A\u6539\u6295\u3002\u6062\u590D\u81EA\u52A8\u4E0D\u4F1A\u81EA\u52A8\u653E\u884C\u65E7\u961F\u5217\u3002")), /* @__PURE__ */ React.createElement("div", { className: "sm-queue-stats" }, /* @__PURE__ */ React.createElement(Pill, null, "\u5171 ", queuedMessages.length, " \u6761"), queuedFrozenCount > 0 && /* @__PURE__ */ React.createElement(Pill, { tone: "warn" }, "\u5DF2\u51BB\u7ED3 ", queuedFrozenCount), queuedWaitingCount > 0 && /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u7B49\u5F85\u7A7A\u95F2 ", queuedWaitingCount), /* @__PURE__ */ React.createElement(Pill, null, queuedTargetIds.length, " \u4E2A\u76EE\u6807"), /* @__PURE__ */ React.createElement(Pill, { tone: matrix.controlMode === "auto" ? "good" : "neutral" }, matrix.controlMode === "auto" ? "\u81EA\u52A8\u534F\u8C03" : "\u4EBA\u5DE5\u63A7\u5236"))), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-body sm-queue-body" }, /* @__PURE__ */ React.createElement("div", { className: "sm-queue-groups" }, visibleQueuedGroups.map((group) => {
            const targetSeat = seats.find((seat) => seat.id === group.targetSeatId);
            const targetIsPrimary = group.targetSeatId === matrix.primarySeatId;
            const headId = queueHeadByTarget.get(group.targetSeatId);
            return /* @__PURE__ */ React.createElement("div", { className: "sm-queue-group", key: group.targetSeatId }, /* @__PURE__ */ React.createElement("div", { className: "sm-queue-group-head" }, /* @__PURE__ */ React.createElement("div", { className: "sm-queue-target" }, /* @__PURE__ */ React.createElement("span", { className: `sm-agent-avatar ${targetIsPrimary ? "" : "sm-avatar-blue"}`, "aria-hidden": "true" }, targetSeat?.label?.trim().slice(0, 1) || "\u5E2D"), /* @__PURE__ */ React.createElement("div", { style: { minWidth: 0 } }, /* @__PURE__ */ React.createElement("div", { className: "sm-queue-target-name" }, targetSeat?.label ?? "\u5E2D\u4F4D", " ", targetIsPrimary && /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u4E3B\u63A7")), /* @__PURE__ */ React.createElement("div", { className: "sm-queue-target-sub" }, queueCountByTarget.get(group.targetSeatId) ?? group.messages.length, " \u6761\u6309 FIFO \u6392\u961F \xB7 \u76EE\u6807\u4F1A\u8BDD ", targetSeat?.binding ? shortSessionId(targetSeat.binding.sessionId) : "\u672A\u7ED1\u5B9A"))), /* @__PURE__ */ React.createElement(Pill, null, group.messages.length, " \u6761")), /* @__PURE__ */ React.createElement("div", { className: "sm-queue-items" }, group.messages.map((message) => {
              const expanded = expandedQueueIds.has(message.id);
              const isLongText = message.text.length > 180 || (message.text.match(/\n/g)?.length ?? 0) >= 3;
              const isHead = headId === message.id;
              const releasable = matrix.controlMode === "auto" && isHead && message.requiresManualRelease;
              const textId = `sm-queue-text-${message.id}`;
              return /* @__PURE__ */ React.createElement("article", { className: `sm-queue-item ${message.requiresManualRelease ? "frozen" : "waiting"}`, key: message.id }, /* @__PURE__ */ React.createElement("div", { className: "sm-queue-item-rail", "aria-hidden": "true" }, /* @__PURE__ */ React.createElement("span", { className: "sm-queue-order" }, "#", queuePositionById.get(message.id) ?? 1)), /* @__PURE__ */ React.createElement("div", { className: "sm-queue-item-main" }, /* @__PURE__ */ React.createElement("div", { className: "sm-queue-item-head" }, /* @__PURE__ */ React.createElement("div", { className: "sm-queue-item-meta" }, /* @__PURE__ */ React.createElement("span", { className: "sm-mono", title: message.id }, shortId(message.id)), /* @__PURE__ */ React.createElement("span", { className: "sm-queue-dot", "aria-hidden": "true" }, "\xB7"), /* @__PURE__ */ React.createElement("span", null, fmtTime(message.queuedAt))), /* @__PURE__ */ React.createElement("div", { className: "sm-queue-item-pills" }, message.requiresManualRelease ? /* @__PURE__ */ React.createElement(Pill, { tone: "warn", title: message.freezeReason ? `\u51BB\u7ED3\u539F\u56E0\uFF1A${message.freezeReason}` : "\u9700\u4EBA\u5DE5\u653E\u884C" }, "\u5DF2\u51BB\u7ED3 \xB7 ", queueFreezeLabel(message)) : /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u7B49\u5F85\u76EE\u6807\u7A7A\u95F2"), releasable && /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary sm-queue-release", disabled: busy, onClick: () => doCommand("\u4EBA\u5DE5\u653E\u884C\u961F\u5217\u6D88\u606F", "queue.release", { messageId: message.id }, { controlEpoch: matrix.controlEpoch }) }, "\u4EBA\u5DE5\u653E\u884C"))), /* @__PURE__ */ React.createElement("div", { className: `sm-queue-text ${expanded ? "expanded" : ""}`, id: textId }, message.text), /* @__PURE__ */ React.createElement("div", { className: "sm-queue-item-foot" }, isLongText ? /* @__PURE__ */ React.createElement("button", { className: "sm-queue-toggle", type: "button", "aria-expanded": expanded, "aria-controls": textId, onClick: () => toggleQueueExpanded(message.id) }, expanded ? "\u6536\u8D77" : "\u5C55\u5F00\u5168\u6587") : /* @__PURE__ */ React.createElement("span", null), /* @__PURE__ */ React.createElement("span", { className: "sm-queue-order-note" }, !isHead ? "\u6392\u961F\u4E2D \xB7 \u7B49\u5F85\u961F\u9996" : message.requiresManualRelease ? "\u961F\u9996 \xB7 \u9700\u4EBA\u5DE5\u653E\u884C" : "\u961F\u9996 \xB7 \u76EE\u6807\u7A7A\u95F2\u540E\u81EA\u52A8\u6295\u9012"))));
            })));
          })), queuedMessages.length > 6 && /* @__PURE__ */ React.createElement("div", { className: "sm-queue-more" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", onClick: () => setQueueShowAll((value) => !value) }, queueShowAll ? "\u6536\u8D77\uFF0C\u4EC5\u663E\u793A\u524D 6 \u6761" : `\u663E\u793A\u5168\u90E8 ${queuedMessages.length} \u6761`), !queueShowAll && /* @__PURE__ */ React.createElement("span", { className: "sm-hint" }, "\u5F53\u524D\u6309\u76EE\u6807\u5206\u7EC4\u663E\u793A\u524D 6 \u6761\u3002")), matrix.controlMode !== "auto" ? /* @__PURE__ */ React.createElement("div", { className: "sm-queue-note warn" }, "\u5F53\u524D\u4EBA\u5DE5\u63A7\u5236\u3002\u6062\u590D\u81EA\u52A8\u540E\u4ECD\u4E0D\u4F1A\u91CA\u653E\u5DF2\u51BB\u7ED3\u7684\u65E7\u961F\u5217\uFF1B\u9700\u9010\u6761\u4EBA\u5DE5\u653E\u884C\u3002") : /* @__PURE__ */ React.createElement("div", { className: "sm-queue-note" }, "\u6BCF\u76EE\u6807\u53EA\u6709\u961F\u9996\u53EF\u653E\u884C\u3002\u653E\u884C\u524D\u4F1A\u91CD\u65B0\u590D\u6838\u53CC\u65B9\u7ED1\u5B9A\u3001\u7248\u672C\u3001\u4E3B\u63A7\u89D2\u8272\u3001\u63A5\u7BA1\u3001\u63A7\u5236\u7248\u672C\u3001\u94FE\u9884\u7B97\u4E0E\u5E76\u53D1\u3002")))), /* @__PURE__ */ React.createElement("section", { className: "sm-panel sm-health-panel" }, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-title has-icon" }, /* @__PURE__ */ React.createElement("span", { className: "sm-panel-icon tasks" }, /* @__PURE__ */ React.createElement(PanelIcon, { kind: "tasks" })), "\u4EFB\u52A1\u5065\u5EB7"), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-sub" }, "\u6D3E\u751F\u544A\u8B66\u53EA\u8BFB\uFF0C\u4E0D\u4F1A\u81EA\u52A8\u5173\u95ED\u3001\u91CD\u6D3E\u6216\u9A8C\u6536\u4EFB\u52A1\u3002\u9648\u65E7\u4EFB\u52A1\u9700\u7531\u4E3B\u63A7\u6216\u4EBA\u5DE5\u660E\u786E\u201C\u6807\u8BB0\u88AB\u53D6\u4EE3\u201D\u3002")), /* @__PURE__ */ React.createElement("div", { className: "sm-row", style: { gap: 6, flexWrap: "wrap" } }, /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u672A\u5B8C\u6210 ", unfinishedTasks.length), /* @__PURE__ */ React.createElement(Pill, { tone: activeWorkTasks.length ? "brand" : "neutral" }, "\u5728\u529E\u5360\u7528 ", activeWorkTasks.length), /* @__PURE__ */ React.createElement(Pill, { tone: pendingAcceptanceTasks.length ? "warn" : "neutral" }, "\u5F85\u9A8C\u6536 ", pendingAcceptanceTasks.length), /* @__PURE__ */ React.createElement(Pill, { tone: staleTasks.length ? "warn" : "good" }, "\u9648\u65E7\u544A\u8B66 ", staleTasks.length), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setTab("tasks") }, "\u67E5\u770B\u4EFB\u52A1\u9875"))), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-body" }, staleTasks.length === 0 ? /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u5F53\u524D\u6CA1\u6709\u9648\u65E7\u4EFB\u52A1\u544A\u8B66\u3002", possibleCoveredTasks.length > 0 ? `\u53E6\u6709 ${possibleCoveredTasks.length} \u4E2A\u4EFB\u52A1\u7591\u4F3C\u5DF2\u88AB\u540E\u7EED\u4EFB\u52A1\u8986\u76D6\u3002` : "") : /* @__PURE__ */ React.createElement("div", { className: "sm-health-list" }, staleTasks.slice(0, 5).map((task) => {
            const warnings = taskHealthWarnings(task);
            return /* @__PURE__ */ React.createElement("div", { className: "sm-health-row", key: task.id }, /* @__PURE__ */ React.createElement("div", { className: "sm-health-main" }, /* @__PURE__ */ React.createElement("strong", null, task.title), /* @__PURE__ */ React.createElement("span", { className: "sm-health-meta" }, warnings.noProgress && `\u957F\u671F\u65E0\u8FDB\u5C55\uFF08\u6700\u8FD1 ${fmtTime(task.health?.lastProgressAt)}\uFF09`, warnings.noProgress && warnings.possibleCovered.length > 0 && " \xB7 ", warnings.possibleCovered.length > 0 && `\u7591\u4F3C\u5DF2\u88AB\u540E\u7EED\u4EFB\u52A1\u8986\u76D6\uFF1A${warnings.possibleCovered.map((item) => item.title).join("\uFF1B")}`)), canSupersedeTask(task) && /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "supersede", taskId: task.id }) }, "\u6807\u8BB0\u88AB\u53D6\u4EE3"));
          }), staleTasks.length > 5 && /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u8FD8\u6709 ", staleTasks.length - 5, " \u4E2A\u9648\u65E7\u4EFB\u52A1\uFF0C\u67E5\u770B\u4EFB\u52A1\u9875\u83B7\u53D6\u5B8C\u6574\u5217\u8868\u3002")))), /* @__PURE__ */ React.createElement("div", { className: "sm-dashboard-grid" }, /* @__PURE__ */ React.createElement("section", { className: "sm-panel" }, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-title has-icon" }, /* @__PURE__ */ React.createElement("span", { className: "sm-panel-icon network" }, /* @__PURE__ */ React.createElement(PanelIcon, { kind: "network" })), "Agent \u7F51\u7EDC"), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-sub" }, "\u5F53\u524D Agent \u4E0E\u7ED1\u5B9A\u5E2D\u4F4D\u7684\u5B9E\u65F6\u72B6\u6001 \xB7 \u70B9\u51FB\u8282\u70B9\u9AD8\u4EAE\uFF0C\u4E0B\u65B9\u64CD\u4F5C\u680F\u968F\u4E4B\u5207\u6362\u3002")), /* @__PURE__ */ React.createElement("div", { className: "sm-row", style: { gap: 6 } }, /* @__PURE__ */ React.createElement(Pill, null, "\u5168\u90E8 ", seats.length), /* @__PURE__ */ React.createElement(Pill, { tone: runningSeatCount > 0 ? "good" : "neutral" }, "\u8FD0\u884C\u4E2D ", runningSeatCount), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setShowCreate((value) => !value) }, showCreate ? "\u6536\u8D77" : "\u65B0\u589E\u5E2D\u4F4D"))), showCreate && /* @__PURE__ */ React.createElement("form", { className: "sm-inline-form", style: { padding: "12px 14px 0" }, onSubmit: (event) => {
            event.preventDefault();
            const label = new FormData(event.currentTarget).get("label");
            event.currentTarget.reset();
            void doCommand("\u65B0\u589E\u5E2D\u4F4D", "seat.create", { label }, { matrixRevision: matrix.revision });
          } }, /* @__PURE__ */ React.createElement(Field, { label: "\u5E2D\u4F4D\u540D\u79F0" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "label", required: true, maxLength: 80, placeholder: "\u4F8B\u5982\uFF1A\u7814\u7A76" })), /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "submit", disabled: busy }, "\u521B\u5EFA\u5E2D\u4F4D")), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-body" }, /* @__PURE__ */ React.createElement("div", { className: "sm-network-summary", title: "\u7528\u91CF\u6765\u81EA DSH \u4F1A\u8BDD\u5217\u8868\u7684 tokenUsage \u6295\u5F71\uFF1A\u7D2F\u8BA1\u8F93\u5165\u3001\u7F13\u5B58\u4E0E\u8F93\u51FA\uFF0C\u4E0D\u662F\u5355\u6B21\u4E0A\u4E0B\u6587\u5360\u7528\u3002" }, /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("b", null, boundSeats.length), " \u4E2A Agent"), /* @__PURE__ */ React.createElement("span", { className: "sep" }, "|"), /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("b", null, runningSeatCount), " \u4E2A\u8FD0\u884C\u4E2D"), /* @__PURE__ */ React.createElement("span", { className: "sep" }, "|"), /* @__PURE__ */ React.createElement("span", null, "\u4F1A\u8BDD\u7528\u91CF ", /* @__PURE__ */ React.createElement("b", null, fmtTokens(usageTotal))), /* @__PURE__ */ React.createElement("span", { className: "sep" }, "|"), /* @__PURE__ */ React.createElement("span", null, "\u56E2\u961F \xB7 ", seats.length, " \u6210\u5458 \xB7 ", tasks.length, " \u4EFB\u52A1")), /* @__PURE__ */ React.createElement("div", { className: "sm-network" }, /* @__PURE__ */ React.createElement("div", { className: "sm-network-root" }, primarySeat ? renderNode(primarySeat) : /* @__PURE__ */ React.createElement("div", { className: "sm-node-placeholder" }, /* @__PURE__ */ React.createElement("strong", null, "\u5C1A\u672A\u6307\u5B9A\u4E3B\u63A7"), /* @__PURE__ */ React.createElement("span", null, "\u4ECE\u4E0B\u65B9\u9009\u62E9\u5E2D\u4F4D\uFF0C\u5728\u64CD\u4F5C\u680F\u4E2D\u8BBE\u4E3A\u4E3B\u63A7\u540E\u624D\u4F1A\u51FA\u73B0\u534F\u8C03\u8FB9\u3002"))), /* @__PURE__ */ React.createElement("div", { className: "sm-network-trunk", "aria-hidden": "true" }), memberSeats.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-network-members" }, memberSeats.map((seat) => renderNode(seat)))), /* @__PURE__ */ React.createElement("div", { className: "sm-usage-legend", "aria-label": "Token \u7528\u91CF\u6784\u6210" }, /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("i", { className: "uncached" }), "\u672A\u7F13\u5B58\u8F93\u5165"), /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("i", { className: "cache-read" }), "\u7F13\u5B58\u8BFB\u53D6"), /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("i", { className: "cache-write" }), "\u7F13\u5B58\u5199\u5165"), /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("i", { className: "output" }), "\u8F93\u51FA")), selectedSeat ? /* @__PURE__ */ React.createElement("div", { className: "sm-agent-detail" }, /* @__PURE__ */ React.createElement("div", { className: "sm-agent-detail-head" }, /* @__PURE__ */ React.createElement("div", { className: "sm-agent-detail-id" }, /* @__PURE__ */ React.createElement("span", { className: `sm-agent-avatar ${selectedIsPrimary ? "" : selectedSeat.binding ? "sm-avatar-blue" : "sm-avatar-orange"}`, "aria-hidden": "true" }, selectedSeat.label?.trim().slice(0, 1) || "\u5E2D"), /* @__PURE__ */ React.createElement("div", { style: { minWidth: 0 } }, /* @__PURE__ */ React.createElement("div", { className: "sm-agent-detail-name sm-seat-title" }, selectedSeat.label, " ", selectedIsPrimary && /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u4E3B\u63A7"), " ", selectedSeat.createdBy === "agent" && /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u4E3B\u63A7\u521B\u5EFA"), " ", selectedSeat.held && /* @__PURE__ */ React.createElement(Pill, { tone: "warn" }, "\u4EBA\u5DE5\u63A5\u7BA1")), /* @__PURE__ */ React.createElement("div", { className: "sm-agent-detail-meta" }, selectedSeat.binding ? /* @__PURE__ */ React.createElement(React.Fragment, null, "\u4F1A\u8BDD ", /* @__PURE__ */ React.createElement("span", { className: "sm-mono", title: selectedSeat.binding.sessionId }, shortSessionId(selectedSeat.binding.sessionId)), " \xB7 \u7B2C ", selectedSeat.binding.bindingEpoch, " \u7248 \xB7 ", selectedSession?.running ? "\u8FD0\u884C\u4E2D" : "\u4F11\u7720", " \xB7 ", selectedUsage > 0 ? `${fmtTokens(selectedUsage)} Token` : "\u6682\u65E0\u7528\u91CF\u6295\u5F71") : "\u5C1A\u672A\u7ED1\u5B9A\u3002\u7ED1\u5B9A\u4E0D\u4F1A\u5524\u9192\u4F1A\u8BDD\u3002"))), /* @__PURE__ */ React.createElement("label", { className: "sm-check-label" }, /* @__PURE__ */ React.createElement("input", { type: "checkbox", checked: effectiveSplit.includes(selectedSeat.id), onChange: () => toggleSplit(selectedSeat.id) }), "\u5206\u5C4F")), selectedSeat.persona && /* @__PURE__ */ React.createElement("div", { className: "sm-persona", title: "\u9884\u8BBE\u4EBA\u8BBE" }, /* @__PURE__ */ React.createElement("strong", null, "\u9884\u8BBE\u4EBA\u8BBE"), /* @__PURE__ */ React.createElement("span", { className: "sm-persona-text" }, selectedSeat.persona)), /* @__PURE__ */ React.createElement("div", { className: "sm-actions" }, selectedSeat.binding ? /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => {
            setSelectedSeatId(selectedSeat.id);
            setMonitorMode("focus");
            setTab("monitor");
          } }, "\u4E13\u6CE8"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => openNative(selectedSeat) }, "\u6253\u5F00\u4F1A\u8BDD"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "send", seatId: selectedSeat.id }) }, "\u53D1\u6D88\u606F"), !currentGroupArchived && /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "persona", seatId: selectedSeat.id }) }, "\u7F16\u8F91\u4EBA\u8BBE"), !selectedIsPrimary && /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => doCommand("\u6307\u5B9A\u4E3B\u63A7", "primary.set", { seatId: selectedSeat.id }, { matrixRevision: matrix.revision, controlEpoch: matrix.controlEpoch }) }, "\u8BBE\u4E3A\u4E3B\u63A7"), selectedIsPrimary && /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => doCommand("\u53D6\u6D88\u4E3B\u63A7", "primary.set", { seatId: null }, { matrixRevision: matrix.revision, controlEpoch: matrix.controlEpoch }) }, "\u53D6\u6D88\u4E3B\u63A7"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => doCommand(selectedSeat.held ? "\u6062\u590D\u5E2D\u4F4D" : "\u63A5\u7BA1\u5E2D\u4F4D", selectedSeat.held ? "seat.release" : "seat.hold", { seatId: selectedSeat.id }, { matrixRevision: matrix.revision, controlEpoch: matrix.controlEpoch, bindingEpoch: selectedSeat.bindingEpoch }) }, selectedSeat.held ? "\u6062\u590D\u5E2D\u4F4D" : "\u63A5\u7BA1\u5E2D\u4F4D"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "bind", seatId: selectedSeat.id }) }, "\u6362\u7ED1"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn danger", disabled: busy, onClick: () => {
            if (window.confirm(`\u89E3\u7ED1\u300C${selectedSeat.label}\u300D\uFF1F
\u5DF2\u8FDB\u5165\u4F1A\u8BDD\u7684\u6D88\u606F\u4E0D\u4F1A\u88AB\u64A4\u56DE\uFF0C\u672A\u4EA4\u7ED9 DSH \u7684\u6D88\u606F\u4F1A\u53D6\u6D88\u3002`)) void doCommand("\u89E3\u7ED1", "binding.unbind", { seatId: selectedSeat.id }, { matrixRevision: matrix.revision, bindingEpoch: selectedSeat.bindingEpoch });
          } }, "\u89E3\u7ED1")) : /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", disabled: busy, onClick: () => setModal({ type: "bind", seatId: selectedSeat.id }) }, "\u6309 ID \u7ED1\u5B9A"))) : /* @__PURE__ */ React.createElement("div", { className: "sm-empty" }, "\u8FD8\u6CA1\u6709\u5E2D\u4F4D\u3002\u5148\u65B0\u589E\u5E2D\u4F4D\uFF0C\u518D\u6309 ID \u7ED1\u5B9A\u4E00\u4E2A\u5DF2\u6709\u7684\u666E\u901A\u4F1A\u8BDD\u3002"))), /* @__PURE__ */ React.createElement("div", { className: "sm-dashboard-side" }, /* @__PURE__ */ React.createElement("section", { className: "sm-panel" }, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-title has-icon" }, /* @__PURE__ */ React.createElement("span", { className: "sm-panel-icon collab" }, /* @__PURE__ */ React.createElement(PanelIcon, { kind: "collab" })), "\u8DE8 Agent \u534F\u4F5C"), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-sub" }, "\u70B9\u51FB\u6CF3\u9053\u6807\u8BB0\u53EF\u8054\u52A8\u4E8B\u4EF6\u8BE6\u60C5\uFF1B\u53EA\u8BFB\uFF0C\u4E0D\u53D1\u9001\u6D88\u606F\u3002")), /* @__PURE__ */ React.createElement(Pill, { title: "\u5339\u914D\u7684\u6D88\u606F / \u5168\u90E8\u6D88\u606F\uFF0C\u4EE5\u53CA\u53C2\u4E0E\u6CF3\u9053\u6570" }, collabMessages.length, "/", messages.length, " \u6761\u8BB0\u5F55 \xB7 ", collabLanes.length, " \u6761\u6CF3\u9053")), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-body" }, /* @__PURE__ */ React.createElement("div", { className: "sm-timeline-toolbar" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input sm-timeline-search", value: collabSearch, onChange: (event) => setCollabSearch(event.target.value), placeholder: "\u641C\u7D22\u534F\u4F5C\u8BB0\u5F55\u2026", "aria-label": "\u641C\u7D22\u534F\u4F5C\u8BB0\u5F55" }), /* @__PURE__ */ React.createElement("div", { className: "sm-timeline-toggle", role: "group", "aria-label": "\u534F\u4F5C\u65F6\u95F4\u65B9\u5411" }, [["latest", "\u6700\u65B0"], ["earliest", "\u6700\u65E9"]].map(([key, label]) => /* @__PURE__ */ React.createElement("button", { key, type: "button", className: collabOrder === key ? "active" : "", "aria-pressed": collabOrder === key, onClick: () => setCollabOrder(key) }, label)))), collabLanes.length === 0 ? /* @__PURE__ */ React.createElement("div", { className: "sm-timeline-empty" }, messages.length === 0 ? "\u8FD8\u6CA1\u6709\u7ECF\u8FC7\u672C\u77E9\u9635\u7684\u534F\u4F5C\u6D88\u606F\u3002" : "\u6CA1\u6709\u7B26\u5408\u641C\u7D22\u6761\u4EF6\u7684\u534F\u4F5C\u8BB0\u5F55\u3002") : /* @__PURE__ */ React.createElement("div", { className: "sm-timeline" }, /* @__PURE__ */ React.createElement("div", { className: "sm-timeline-grid" }, /* @__PURE__ */ React.createElement("div", { className: "sm-timeline-axis-label" }), /* @__PURE__ */ React.createElement("div", { className: "sm-timeline-axis", "aria-hidden": "true" }, /* @__PURE__ */ React.createElement("span", null, axisClock(collabAxisStart)), /* @__PURE__ */ React.createElement("span", null, axisClock((collabAxisStart + collabAxisEnd) / 2)), /* @__PURE__ */ React.createElement("span", null, axisClock(collabAxisEnd))), collabLanes.map((lane) => /* @__PURE__ */ React.createElement(React.Fragment, { key: lane.key }, /* @__PURE__ */ React.createElement("div", { className: "sm-lane-label" }, /* @__PURE__ */ React.createElement("span", { className: `sm-lane-avatar ${laneTone(lane)}`, "aria-hidden": "true" }, laneInitial(lane)), /* @__PURE__ */ React.createElement("div", { className: "sm-lane-text" }, /* @__PURE__ */ React.createElement("div", { className: "sm-lane-name" }, lane.label, lane.seat && lane.key === matrix.primarySeatId && /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u4E3B\u63A7")), /* @__PURE__ */ React.createElement("div", { className: "sm-lane-sub", title: `${lane.kind === "human" ? "\u5916\u90E8\u8F93\u5165" : `${lane.usage > 0 ? `${fmtTokens(lane.usage)} Token \xB7 ` : ""}${lane.running ? "\u8FD0\u884C\u4E2D" : "\u4F11\u7720"}`} \xB7 ${lane.taskCount} \u4E2A\u4EFB\u52A1 \xB7 ${lane.messages.length} \u4E2A\u4E8B\u4EF6` }, lane.kind === "human" ? `\u5916\u90E8\u8F93\u5165 \xB7 ${lane.messages.length} \u4E2A\u4E8B\u4EF6` : `${lane.taskCount} \u4E2A\u4EFB\u52A1 \xB7 ${lane.messages.length} \u4E2A\u4E8B\u4EF6`))), /* @__PURE__ */ React.createElement("div", { className: "sm-lane-track" }, lane.messages.map((message) => {
            const time = messageTime(message);
            const isSource = lane.kind === "human" ? message.origin === "human" : message.originSeatId === lane.key;
            const isTarget = lane.kind === "seat" && message.targetSeatId === lane.key;
            if (!isSource && !isTarget) return null;
            const kind = eventKindOf(message, matrix.primarySeatId);
            return /* @__PURE__ */ React.createElement("button", { key: `${lane.key}-${message.id}`, type: "button", className: `sm-timeline-marker ${isSource ? "source" : "target"} ${eventSelectedId === message.id ? "selected" : ""}`, style: { left: `${collabPercent(time)}%` }, "data-kind": kind, "aria-label": `${fmtTime(time)} ${sourceName(message)} \u5230 ${targetName(message)}\uFF0C${eventKindLabel(kind)}`, title: `${fmtTime(time)} ${sourceName(message)} \u2192 ${targetName(message)} \xB7 ${eventKindLabel(kind)} \xB7 ${statusLabel(message.status)}
${message.text}`, onClick: () => openEvent(message) });
          })))))), /* @__PURE__ */ React.createElement("div", { className: "sm-timeline-legend" }, /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("i", { className: "delegate" }), "\u59D4\u6D3E"), /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("i", { className: "report" }), "\u56DE\u62A5"), /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("i", { className: "message" }), "\u6D88\u606F"), /* @__PURE__ */ React.createElement("span", { className: "sm-subtle" }, "\u5B9E\u5FC3=\u6765\u6E90 \xB7 \u7A7A\u5FC3=\u63A5\u6536")))), /* @__PURE__ */ React.createElement("section", { className: "sm-panel" }, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-title has-icon" }, /* @__PURE__ */ React.createElement("span", { className: "sm-panel-icon tasks" }, /* @__PURE__ */ React.createElement(PanelIcon, { kind: "tasks" })), "\u534F\u4F5C\u4EFB\u52A1"), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-sub" }, "\u9A8C\u6536\u901A\u8FC7\u540E\u81EA\u52A8\u5B8C\u6210\uFF1B\u70B9\u51FB\u67E5\u770B\u5168\u90E8\u8FDB\u5165\u4EFB\u52A1\u9875\u3002")), /* @__PURE__ */ React.createElement("div", { className: "sm-row", style: { gap: 6 } }, /* @__PURE__ */ React.createElement(Pill, { title: "\u5DF2\u4E86\u7ED3\uFF08\u5B8C\u6210/\u53D6\u6D88/\u88AB\u53D6\u4EE3\uFF09/ \u5168\u90E8\u5DE5\u4F5C\u9879" }, settledTasks, "/", tasks.length, " \u4E2A\u5DE5\u4F5C\u9879"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setTab("tasks") }, "\u67E5\u770B\u5168\u90E8"))), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-body" }, /* @__PURE__ */ React.createElement("div", { className: "sm-task-panel-toolbar" }, /* @__PURE__ */ React.createElement("div", { className: "sm-filter-tabs", role: "group", "aria-label": "\u4EFB\u52A1\u72B6\u6001\u7B5B\u9009" }, taskTabs.map(([key, label]) => /* @__PURE__ */ React.createElement("button", { key, type: "button", className: `sm-filter-tab ${taskFilter === key ? "active" : ""}`, "aria-pressed": taskFilter === key, onClick: () => setTaskFilter(key) }, label))), /* @__PURE__ */ React.createElement("input", { className: "sm-input sm-task-search", value: taskSearch, onChange: (event) => setTaskSearch(event.target.value), placeholder: "\u641C\u7D22\u5DE5\u4F5C\u9879\u2026", "aria-label": "\u641C\u7D22\u5DE5\u4F5C\u9879" })), filteredTasks.length === 0 ? /* @__PURE__ */ React.createElement("div", { className: "sm-task-panel-empty" }, tasks.length === 0 ? "\u6682\u65E0\u4EFB\u52A1\u2014\u2014\u56E2\u961F\u4EFB\u52A1\u4E0E\u4EBA\u5DE5\u9A8C\u6536\u4F1A\u5728\u8FD9\u91CC\u51FA\u73B0\u3002" : "\u6CA1\u6709\u7B26\u5408\u7B5B\u9009\u6761\u4EF6\u7684\u5DE5\u4F5C\u9879\u3002") : /* @__PURE__ */ React.createElement("div", { className: "sm-task-list" }, filteredTasks.slice(0, 6).map((task) => /* @__PURE__ */ React.createElement("div", { className: "sm-task-row", key: task.id }, /* @__PURE__ */ React.createElement("div", { className: "sm-task-row-main" }, /* @__PURE__ */ React.createElement("div", { className: "sm-task-row-title", title: task.title }, task.title), /* @__PURE__ */ React.createElement("div", { className: "sm-task-row-meta" }, [...new Set((task.assignments ?? []).filter((a) => !a.supersededAt).map((a) => seatName(a.seatId)))].join("\u3001") || "\u672A\u5206\u6D3E", task.dependencies?.length ? ` \xB7 \u4F9D\u8D56 ${task.dependencies.length} \u9879` : "", " \xB7 \u66F4\u65B0 ", fmtTime(task.updatedAt))), /* @__PURE__ */ React.createElement("div", { className: "sm-task-row-pills" }, /* @__PURE__ */ React.createElement(Pill, { tone: taskStatusTone(task.status) }, taskLabel(task.status)), task.status !== "superseded" && /* @__PURE__ */ React.createElement(Pill, { tone: task.acceptance === "accepted" ? "good" : task.acceptance === "returned" ? "error" : "warn" }, acceptanceLabel(task.acceptance)), task.health?.stale && /* @__PURE__ */ React.createElement(Pill, { tone: "warn" }, "\u5065\u5EB7\u544A\u8B66")))), filteredTasks.length > 6 && /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setTab("tasks") }, "\u8FD8\u6709 ", filteredTasks.length - 6, " \u9879\uFF0C\u67E5\u770B\u5168\u90E8")))))), /* @__PURE__ */ React.createElement("section", { className: "sm-panel sm-event-panel" }, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-title has-icon" }, /* @__PURE__ */ React.createElement("span", { className: "sm-panel-icon events" }, /* @__PURE__ */ React.createElement(PanelIcon, { kind: "events" })), "\u4E8B\u4EF6\u68C0\u67E5"), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-sub" }, "\u7C7B\u578B\u6309\u65B9\u5411\u6D3E\u751F\uFF1A\u6210\u5458\u2192\u4E3B\u63A7\u4E3A\u56DE\u62A5\uFF0C\u4E3B\u63A7\u2192\u6210\u5458\u4E3A\u59D4\u6D3E\uFF0C\u5176\u4F59\u4E3A\u6D88\u606F\uFF1B\u70B9\u51FB\u4E8B\u4EF6\u67E5\u770B\u56DE\u6267\u4E0E\u53C2\u4E0E\u8005\u3002")), /* @__PURE__ */ React.createElement("span", { className: "sm-event-count" }, "\u663E\u793A ", visibleEvents.length, " / ", filteredEvents.length)), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-body" }, /* @__PURE__ */ React.createElement("div", { className: "sm-event-toolbar" }, /* @__PURE__ */ React.createElement("div", { className: "sm-filter-tabs", role: "group", "aria-label": "\u4E8B\u4EF6\u7C7B\u578B\u7B5B\u9009" }, eventKinds.map((key) => /* @__PURE__ */ React.createElement("button", { key, type: "button", className: `sm-filter-tab ${eventType === key ? "active" : ""}`, "aria-pressed": eventType === key, onClick: () => setEventType(key) }, eventTabLabel[key], " ", kindCounts[key]))), /* @__PURE__ */ React.createElement("div", { className: "sm-event-secondary" }, /* @__PURE__ */ React.createElement("select", { className: "sm-select sm-event-source", value: eventSource, onChange: (event) => setEventSource(event.target.value), "aria-label": "\u4E8B\u4EF6\u6765\u6E90\u7B5B\u9009" }, /* @__PURE__ */ React.createElement("option", { value: "all" }, "\u5168\u90E8\u6765\u6E90"), /* @__PURE__ */ React.createElement("option", { value: "human" }, "\u4EBA\u5DE5"), /* @__PURE__ */ React.createElement("option", { value: "agent" }, "\u4F1A\u8BDD")), /* @__PURE__ */ React.createElement("input", { className: "sm-input sm-event-search", value: eventSearch, onChange: (event) => setEventSearch(event.target.value), placeholder: "\u641C\u7D22\u6D88\u606F\u3001\u5E2D\u4F4D\u6216\u72B6\u6001\u2026", "aria-label": "\u641C\u7D22\u4E8B\u4EF6" }))), /* @__PURE__ */ React.createElement("div", { className: "sm-event-layout" }, /* @__PURE__ */ React.createElement("div", { className: "sm-event-list" }, visibleEvents.length === 0 ? /* @__PURE__ */ React.createElement("div", { className: "sm-event-empty" }, messages.length === 0 ? "\u8FD9\u4E2A\u77E9\u9635\u8FD8\u6CA1\u6709\u7ECF\u8FC7\u7684\u6D88\u606F\u3002" : "\u6CA1\u6709\u7B26\u5408\u7B5B\u9009\u6761\u4EF6\u7684\u4E8B\u4EF6\u3002") : visibleEvents.map((message) => {
            const kind = eventKindOf(message, matrix.primarySeatId);
            const source = sourceParticipant(message);
            return /* @__PURE__ */ React.createElement("button", { type: "button", className: `sm-event-item ${selectedEvent?.id === message.id ? "selected" : ""}`, key: message.id, onClick: () => setEventSelectedId(message.id) }, /* @__PURE__ */ React.createElement("div", { className: "sm-event-item-head" }, /* @__PURE__ */ React.createElement("span", { className: `sm-event-avatar ${source.tone}`, "aria-hidden": "true" }, source.initial), /* @__PURE__ */ React.createElement("span", { className: "sm-event-route" }, /* @__PURE__ */ React.createElement("span", null, sourceName(message)), /* @__PURE__ */ React.createElement("span", { className: "sm-subtle" }, "\u2192"), /* @__PURE__ */ React.createElement("span", null, targetName(message))), /* @__PURE__ */ React.createElement(Pill, { tone: eventKindTone(kind) }, eventKindLabel(kind))), /* @__PURE__ */ React.createElement("div", { className: "sm-event-text" }, message.text), /* @__PURE__ */ React.createElement("div", { className: "sm-event-meta" }, /* @__PURE__ */ React.createElement("span", null, fmtTime(message.createdAt ?? message.queuedAt)), /* @__PURE__ */ React.createElement("span", { className: "sm-mono" }, shortId(message.id), " \xB7 hop ", message.hop, " \xB7 ", statusLabel(message.status))));
          })), /* @__PURE__ */ React.createElement("div", { className: "sm-event-detail" }, selectedEvent ? /* @__PURE__ */ React.createElement(
            EventDetailPanel,
            {
              key: selectedEvent.id,
              message: selectedEvent,
              kind: eventKindOf(selectedEvent, matrix.primarySeatId),
              source: sourceParticipant(selectedEvent),
              target: targetParticipant(selectedEvent),
              targetName: targetName(selectedEvent)
            }
          ) : /* @__PURE__ */ React.createElement("div", { className: "sm-event-empty" }, "\u9009\u62E9\u4E8B\u4EF6\u67E5\u770B\u56DE\u6267\u94FE\u3002"))))));
        };
        const renderPane = (seat, large = false) => {
          const binding = seat?.binding;
          if (!seat || !binding) return /* @__PURE__ */ React.createElement("div", { className: "sm-card" }, /* @__PURE__ */ React.createElement("div", { className: "sm-empty" }, "\u8BE5\u5E2D\u4F4D\u5C1A\u672A\u7ED1\u5B9A\u4F1A\u8BDD\u3002"));
          const pane = (snapshot.panes ?? []).find((item) => item.sessionId === binding.sessionId);
          const session = candidateSessions.find((item) => item.sessionId === binding.sessionId);
          const related = (snapshot.messages ?? []).filter((message) => message.originSeatId === seat.id || message.targetSeatId === seat.id).slice(-8);
          const activities = pane?.activities ?? [];
          const live = wsState === "live";
          return /* @__PURE__ */ React.createElement("div", { className: `sm-card sm-pane`, key: seat.id }, /* @__PURE__ */ React.createElement("div", { className: "sm-pane-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-seat-title" }, seat.label, " ", matrix.primarySeatId === seat.id && /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u4E3B\u63A7"), " ", seat.createdBy === "agent" && /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u4E3B\u63A7\u521B\u5EFA"), " ", seat.held && /* @__PURE__ */ React.createElement(Pill, { tone: "warn" }, "\u4EBA\u5DE5\u63A5\u7BA1")), /* @__PURE__ */ React.createElement("div", { className: "sm-subtle", style: { marginTop: 4 } }, session?.running ? "\u8FD0\u884C\u4E2D" : "\u4F11\u7720\u6216\u672A\u542F\u52A8", " \xB7 ", shortId(seat.id), " \xB7 \u7ED1\u5B9A ", binding.bindingEpoch)), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement(Pill, { tone: live ? "good" : pane?.status === "degraded" ? "error" : "neutral" }, live ? "\u5B9E\u65F6\u4E8B\u4EF6" : pane?.status === "degraded" ? "\u8BFB\u53D6\u964D\u7EA7" : "\u53EA\u8BFB\u5FEB\u7167"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", onClick: () => {
            setSelectedSeatId(seat.id);
            setMonitorMode("focus");
          } }, "\u4E13\u6CE8"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", onClick: () => openNative(seat) }, "\u6253\u5F00\u4F1A\u8BDD"))), seat.persona && /* @__PURE__ */ React.createElement("div", { className: "sm-persona", title: "\u9884\u8BBE\u4EBA\u8BBE" }, /* @__PURE__ */ React.createElement("strong", null, "\u9884\u8BBE\u4EBA\u8BBE"), /* @__PURE__ */ React.createElement("span", { className: "sm-persona-text" }, seat.persona)), /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-subtle", style: { marginBottom: 6 } }, "\u4F1A\u8BDD\u516C\u5F00\u6D3B\u52A8\uFF08", activities.length, "\uFF09"), /* @__PURE__ */ React.createElement("div", { className: "sm-activity" }, activities.length === 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u6CA1\u6709\u53EF\u8BFB\u53D6\u7684\u4F1A\u8BDD\u6D3B\u52A8\u3002\u6253\u5F00\u672C\u7A97\u53E3\u4E0D\u4F1A\u5524\u9192\u4F1A\u8BDD\u3002"), activities.slice(-(large ? 30 : 12)).map((activity, index) => /* @__PURE__ */ React.createElement("div", { className: "sm-activity-item", key: `${activity.seq}-${index}` }, /* @__PURE__ */ React.createElement("div", { className: "meta" }, fmtTime(activity.time), " \xB7 ", activity.kind === "user" ? "\u7528\u6237\u6D88\u606F" : activity.kind === "assistant" ? "\u52A9\u624B\u6D88\u606F" : activity.kind === "turn-start" ? `\u8F6E\u6B21 ${activity.turn} \u5F00\u59CB` : activity.kind === "turn-end" ? `\u8F6E\u6B21 ${activity.turn} \u7ED3\u675F\uFF1A${activity.reason}` : activity.kind === "tool-call" ? `\u5DE5\u5177 ${activity.name ?? ""}` : "\u5DE5\u5177\u7ED3\u679C"), activity.text ?? (activity.reason ? `${activity.reason}` : ""))))), /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-subtle", style: { marginBottom: 6 } }, "Matrix \u5B9A\u5411\u6D88\u606F"), /* @__PURE__ */ React.createElement("div", { className: "sm-log" }, related.length === 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u8FD8\u6CA1\u6709\u7ECF\u8FC7\u672C\u77E9\u9635\u7684\u6D88\u606F\u3002"), related.map((message) => /* @__PURE__ */ React.createElement("div", { className: `sm-msg ${message.origin === "agent" ? "agent" : ""}`, key: message.id }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("strong", null, message.origin === "human" ? "\u4EBA\u5DE5" : seats.find((item) => item.id === message.originSeatId)?.label ?? "\u4F1A\u8BDD", " \u2192 ", seats.find((item) => item.id === message.targetSeatId)?.label ?? "\u5E2D\u4F4D"), " \xB7 ", statusLabel(message.status)), /* @__PURE__ */ React.createElement("div", null, message.text))))), large && /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-subtle", style: { marginBottom: 6 } }, "\u8FD1\u671F\u6295\u9012\u8BC1\u636E"), /* @__PURE__ */ React.createElement("div", { className: "sm-log" }, related.slice(-4).reverse().map((message) => /* @__PURE__ */ React.createElement("div", { className: "sm-activity-item", key: `${message.id}-ev` }, /* @__PURE__ */ React.createElement("div", { className: "meta" }, shortId(message.id), " \xB7 ", statusLabel(message.status), " \xB7 hop ", message.hop), (message.evidence ?? []).slice(-4).map((evidence, index) => /* @__PURE__ */ React.createElement("div", { key: index }, fmtTime(evidence.at), " \xB7 ", evidence.kind, evidence.turn != null ? ` \xB7 \u8F6E\u6B21 ${evidence.turn}` : "")))))));
        };
        const renderMonitor = () => {
          if (monitorMode === "overview") return renderOverview();
          if (monitorMode === "split") {
            return /* @__PURE__ */ React.createElement("div", { className: "sm-shell", style: { gap: 12 } }, /* @__PURE__ */ React.createElement("div", { className: "sm-card flat sm-monitor-control" }, /* @__PURE__ */ React.createElement("div", { className: "sm-monitor-control-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("strong", null, "\u5206\u5C4F\u5E2D\u4F4D"), /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u6700\u591A\u56DB\u7A97\uFF0C\u53EA\u8BFB\uFF1B\u8FDE\u63A5\u4E2D\u65AD\u65F6\u4FDD\u7559\u6700\u540E\u5FEB\u7167\u5E76\u660E\u786E\u6807\u8BB0\u3002")), /* @__PURE__ */ React.createElement(Pill, { tone: effectiveSplit.length > 0 ? "brand" : "neutral" }, effectiveSplit.length, " / 4 \u7A97")), /* @__PURE__ */ React.createElement("div", { className: "sm-monitor-seat-picker" }, boundSeats.length === 0 && /* @__PURE__ */ React.createElement("span", { className: "sm-subtle" }, "\u8BF7\u5148\u7ED1\u5B9A\u81F3\u5C11\u4E00\u4E2A\u5E2D\u4F4D\u3002"), boundSeats.map((seat) => /* @__PURE__ */ React.createElement("label", { className: "sm-check-label", key: seat.id }, /* @__PURE__ */ React.createElement("input", { type: "checkbox", checked: effectiveSplit.includes(seat.id), onChange: () => toggleSplit(seat.id) }), seat.label)))), /* @__PURE__ */ React.createElement("div", { className: "sm-pane-grid" }, splitSeats.length === 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-card" }, /* @__PURE__ */ React.createElement("div", { className: "sm-empty" }, "\u8FD8\u6CA1\u6709\u53EF\u663E\u793A\u7684\u5DF2\u7ED1\u5B9A\u5E2D\u4F4D\u3002")), splitSeats.map((seat) => renderPane(seat, false))));
          }
          return /* @__PURE__ */ React.createElement("div", { className: "sm-shell", style: { gap: 12 } }, /* @__PURE__ */ React.createElement("div", { className: "sm-card flat sm-monitor-control" }, /* @__PURE__ */ React.createElement("div", { className: "sm-monitor-control-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("strong", null, "\u4E13\u6CE8\u5E2D\u4F4D"), /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u5728\u5355\u4E2A\u5927\u7A97\u53E3\u4E2D\u67E5\u770B\u516C\u5F00\u6D3B\u52A8\u4E0E\u77E9\u9635\u6D88\u606F\uFF1B\u53EA\u8BFB\uFF0C\u4E0D\u4F1A\u5524\u9192\u4F1A\u8BDD\u3002")), selectedSeat && /* @__PURE__ */ React.createElement(Pill, { tone: selectedSeat.binding ? selectedSeat.held ? "warn" : "brand" : "neutral" }, selectedSeat.binding ? selectedSeat.held ? "\u4EBA\u5DE5\u63A5\u7BA1" : matrix.primarySeatId === selectedSeat.id ? "\u4E3B\u63A7" : "\u5DF2\u7ED1\u5B9A" : "\u672A\u7ED1\u5B9A")), /* @__PURE__ */ React.createElement("div", { className: "sm-row sm-monitor-focus-actions" }, /* @__PURE__ */ React.createElement("select", { className: "sm-select", style: { width: "auto", minWidth: 160 }, value: selectedSeat?.id ?? "", onChange: (event) => setSelectedSeatId(event.target.value) }, seats.map((seat) => /* @__PURE__ */ React.createElement("option", { key: seat.id, value: seat.id }, seat.label))), selectedSeat && matrix.primarySeatId !== selectedSeat.id && /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => doCommand("\u6307\u5B9A\u4E3B\u63A7", "primary.set", { seatId: selectedSeat.id }, { matrixRevision: matrix.revision, controlEpoch: matrix.controlEpoch }) }, "\u8BBE\u4E3A\u4E3B\u63A7"), selectedSeat?.binding && /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "send", seatId: selectedSeat.id }) }, "\u53D1\u6D88\u606F"), selectedSeat?.binding && /* @__PURE__ */ React.createElement("button", { className: "sm-btn danger", disabled: busy, onClick: () => doCommand("\u505C\u6B62\u5F53\u524D\u8F6E", "runtime.stop", { seatId: selectedSeat.id }, { matrixRevision: matrix.revision, controlEpoch: matrix.controlEpoch, bindingEpoch: selectedSeat.bindingEpoch }) }, "\u505C\u6B62\u5F53\u524D\u8F6E\uFF08\u4FDD\u7559\u961F\u5217\uFF09"), selectedSeat?.binding && /* @__PURE__ */ React.createElement("button", { className: "sm-btn danger", disabled: busy, onClick: () => requestClearConfirmation(selectedSeat) }, "\u6E05\u961F\u5E76\u505C\u6B62"))), selectedSeat ? renderPane(selectedSeat, true) : /* @__PURE__ */ React.createElement("div", { className: "sm-card" }, /* @__PURE__ */ React.createElement("div", { className: "sm-empty" }, "\u6CA1\u6709\u5E2D\u4F4D\u3002")));
        };
        const renderGraph = () => {
          const relationQueryValue = relationQuery.trim().toLowerCase();
          const matchesRelationSearch = (seat) => {
            if (!relationQueryValue) return true;
            const values = [
              seat.id,
              seat.label,
              seat.persona,
              seat.agentPreset,
              seat.binding?.sessionId,
              seat.createdBy === "agent" ? "\u4E3B\u63A7\u521B\u5EFA" : "\u4EBA\u5DE5\u521B\u5EFA",
              seat.held ? "\u4EBA\u5DE5\u63A5\u7BA1" : "\u6B63\u5E38",
              seat.binding ? "\u5DF2\u7ED1\u5B9A" : "\u672A\u7ED1\u5B9A"
            ];
            return values.some((value) => String(value ?? "").toLowerCase().includes(relationQueryValue));
          };
          const searchedSeats = seats.filter(matchesRelationSearch);
          const seatFilterDefs = [
            ["all", "\u5168\u90E8", searchedSeats.length],
            ["bound", "\u5DF2\u7ED1\u5B9A", searchedSeats.filter((seat) => seat.binding).length],
            ["unbound", "\u672A\u7ED1\u5B9A", searchedSeats.filter((seat) => !seat.binding).length],
            ["primary", "\u4E3B\u63A7", searchedSeats.filter((seat) => matrix.primarySeatId === seat.id).length],
            ["held", "\u63A5\u7BA1", searchedSeats.filter((seat) => seat.held).length]
          ];
          const filteredSeats = searchedSeats.filter((seat) => {
            if (relationFilter === "bound") return !!seat.binding;
            if (relationFilter === "unbound") return !seat.binding;
            if (relationFilter === "primary") return matrix.primarySeatId === seat.id;
            if (relationFilter === "held") return !!seat.held;
            return true;
          });
          const relationSelectedSeat = filteredSeats.find((seat) => seat.id === selectedSeat?.id) ?? filteredSeats[0] ?? null;
          const boundCount = seats.filter((seat) => seat.binding).length;
          const heldCount = seats.filter((seat) => seat.held).length;
          const agentCreatedCount = seats.filter((seat) => seat.createdBy === "agent").length;
          const visiblePrimary = primarySeat && filteredSeats.some((seat) => seat.id === primarySeat.id) ? primarySeat : null;
          const centerX = 380, centerY = 230;
          const relationNodes = filteredSeats.map((seat, index) => {
            if (visiblePrimary && seat.id === visiblePrimary.id) return { ...seat, x: centerX, y: centerY };
            const others = filteredSeats.filter((item) => !visiblePrimary || item.id !== visiblePrimary.id);
            const position = others.findIndex((item) => item.id === seat.id);
            const angle = -Math.PI / 2 + Math.PI * 2 * position / Math.max(others.length, 1);
            return {
              ...seat,
              x: visiblePrimary ? centerX + Math.cos(angle) * 190 : 130 + index * 140,
              y: visiblePrimary ? centerY + Math.sin(angle) * 160 : 200
            };
          });
          const clearRelationFilters = () => {
            setRelationFilter("all");
            setRelationQuery("");
          };
          const selectedMessages = relationSelectedSeat ? (snapshot.messages ?? []).filter((message) => message.originSeatId === relationSelectedSeat.id || message.targetSeatId === relationSelectedSeat.id) : [];
          return /* @__PURE__ */ React.createElement("div", { className: "sm-shell", style: { gap: 12 } }, /* @__PURE__ */ React.createElement("div", { className: "sm-relation-toolbar" }, /* @__PURE__ */ React.createElement("div", { className: "sm-relation-toolbar-copy" }, /* @__PURE__ */ React.createElement("div", { className: "sm-eyebrow" }, "SESSION MATRIX / \u5173\u7CFB"), /* @__PURE__ */ React.createElement("div", { className: "sm-relation-toolbar-title" }, "\u5173\u7CFB\u4E2D\u5FC3"), /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u8FB9\u53EA\u8868\u793A\u663E\u5F0F\u7684\u4E3B\u63A7/\u6210\u5458\u534F\u8C03\u5173\u7CFB\uFF1B\u4E0D\u63A8\u65AD DSH \u7236\u5B50\u5173\u7CFB\uFF0C\u4E0D\u590D\u5236\u4F1A\u8BDD\u5386\u53F2\u3002")), /* @__PURE__ */ React.createElement("div", { className: "sm-relation-toolbar-actions" }, /* @__PURE__ */ React.createElement(Pill, { tone: primarySeat?.binding ? "brand" : "warn" }, "\u4E3B\u63A7\uFF1A", primarySeat?.label ?? "\u672A\u6307\u5B9A"), /* @__PURE__ */ React.createElement("div", { className: "sm-relation-stats" }, /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("strong", null, seats.length), " \u5E2D\u4F4D"), /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("strong", null, boundCount), " \u5DF2\u7ED1\u5B9A"), /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("strong", null, heldCount), " \u63A5\u7BA1"), /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("strong", null, agentCreatedCount), " \u4E3B\u63A7\u521B\u5EFA")))), /* @__PURE__ */ React.createElement("section", { className: "sm-card sm-relation-directory" }, /* @__PURE__ */ React.createElement("div", { className: "sm-relation-directory-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-card-title" }, "\u5E2D\u4F4D\u76EE\u5F55"), /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u9009\u62E9\u5E2D\u4F4D\u540E\uFF0C\u5173\u7CFB\u56FE\u548C\u53F3\u4FA7\u8BE6\u60C5\u540C\u6B65\u5207\u6362\u3002")), /* @__PURE__ */ React.createElement("span", { className: "sm-subtle" }, "\u663E\u793A ", filteredSeats.length, " / ", seats.length)), /* @__PURE__ */ React.createElement("div", { className: "sm-relation-controls" }, /* @__PURE__ */ React.createElement("div", { className: "sm-relation-filters", role: "group", "aria-label": "\u5E2D\u4F4D\u7B5B\u9009" }, seatFilterDefs.map(([key, label, count]) => /* @__PURE__ */ React.createElement("button", { type: "button", key, className: `sm-relation-filter ${relationFilter === key ? "active" : ""}`, "aria-pressed": relationFilter === key, onClick: () => setRelationFilter(key) }, /* @__PURE__ */ React.createElement("span", null, label), /* @__PURE__ */ React.createElement("strong", null, count)))), /* @__PURE__ */ React.createElement("input", { className: "sm-input sm-relation-search", value: relationQuery, onChange: (event) => setRelationQuery(event.target.value), placeholder: "\u641C\u7D22\u5E2D\u4F4D\u3001\u4F1A\u8BDD\u6216\u4EBA\u8BBE\u2026", "aria-label": "\u641C\u7D22\u5E2D\u4F4D" })), seats.length === 0 ? /* @__PURE__ */ React.createElement("div", { className: "sm-relation-empty" }, "\u8FD8\u6CA1\u6709\u5E2D\u4F4D\u3002\u8BF7\u5148\u5728\u76D1\u63A7\u9875\u65B0\u589E\u5E2D\u4F4D\u5E76\u7ED1\u5B9A\u666E\u901A\u4F1A\u8BDD\u3002") : filteredSeats.length === 0 ? /* @__PURE__ */ React.createElement("div", { className: "sm-relation-empty" }, /* @__PURE__ */ React.createElement("div", null, "\u6CA1\u6709\u7B26\u5408\u6761\u4EF6\u7684\u5E2D\u4F4D\u3002"), /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", onClick: clearRelationFilters }, "\u6E05\u9664\u7B5B\u9009")) : /* @__PURE__ */ React.createElement("div", { className: "sm-relation-seat-grid" }, filteredSeats.map((seat) => {
            const isPrimary = matrix.primarySeatId === seat.id;
            return /* @__PURE__ */ React.createElement("button", { type: "button", key: seat.id, className: `sm-relation-seat ${relationSelectedSeat?.id === seat.id ? "active" : ""}`, "aria-pressed": relationSelectedSeat?.id === seat.id, onClick: () => setSelectedSeatId(seat.id) }, /* @__PURE__ */ React.createElement("span", { className: `sm-relation-seat-avatar ${seat.held ? "held" : ""}` }, seat.label.slice(0, 1)), /* @__PURE__ */ React.createElement("span", { className: "sm-relation-seat-main" }, /* @__PURE__ */ React.createElement("span", { className: "sm-relation-seat-title" }, seat.label), /* @__PURE__ */ React.createElement("span", { className: "sm-relation-seat-pills" }, isPrimary ? /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u4E3B\u63A7") : seat.binding ? /* @__PURE__ */ React.createElement(Pill, null, "\u6210\u5458") : /* @__PURE__ */ React.createElement(Pill, { tone: "neutral" }, "\u672A\u7ED1\u5B9A"), seat.createdBy === "agent" && /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u4E3B\u63A7\u521B\u5EFA"), seat.held && /* @__PURE__ */ React.createElement(Pill, { tone: "warn" }, "\u4EBA\u5DE5\u63A5\u7BA1")), /* @__PURE__ */ React.createElement("span", { className: "sm-relation-seat-meta" }, seat.binding ? `\u4F1A\u8BDD ${shortSessionId(seat.binding.sessionId)}` : "\u672A\u7ED1\u5B9A\u4F1A\u8BDD", seat.agentPreset ? ` \xB7 ${seat.agentPreset}` : ""), seat.persona && /* @__PURE__ */ React.createElement("span", { className: "sm-relation-seat-persona" }, seat.persona)));
          }))), /* @__PURE__ */ React.createElement("div", { className: "sm-relation-layout" }, /* @__PURE__ */ React.createElement("section", { className: "sm-panel sm-relation-graph-panel" }, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-title" }, "\u5E2D\u4F4D\u5173\u7CFB\u56FE"), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-sub" }, "\u9009\u62E9\u8282\u70B9\u540C\u6B65\u53F3\u4FA7\u5E2D\u4F4D\u8BE6\u60C5\uFF1B\u8FB9\u53EA\u6709\u5728\u4E3B\u63A7\u548C\u5DF2\u7ED1\u5B9A\u6210\u5458\u90FD\u53EF\u89C1\u65F6\u663E\u793A\u3002")), /* @__PURE__ */ React.createElement("div", { className: "sm-relation-legend" }, /* @__PURE__ */ React.createElement("span", { className: "sm-relation-legend-item" }, /* @__PURE__ */ React.createElement("i", { className: "sm-relation-legend-dot primary" }), "\u4E3B\u63A7"), /* @__PURE__ */ React.createElement("span", { className: "sm-relation-legend-item" }, /* @__PURE__ */ React.createElement("i", { className: "sm-relation-legend-dot member" }), "\u5DF2\u7ED1\u5B9A\u6210\u5458"), /* @__PURE__ */ React.createElement("span", { className: "sm-relation-legend-item" }, /* @__PURE__ */ React.createElement("i", { className: "sm-relation-legend-dot unbound" }), "\u672A\u7ED1\u5B9A"), /* @__PURE__ */ React.createElement("span", { className: "sm-relation-legend-item" }, /* @__PURE__ */ React.createElement("i", { className: "sm-relation-legend-dot held" }), "\u4EBA\u5DE5\u63A5\u7BA1"))), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-body" }, /* @__PURE__ */ React.createElement("div", { className: "sm-relation-graph-scroll" }, /* @__PURE__ */ React.createElement("svg", { className: "sm-graph", viewBox: "0 0 760 460", role: "img", "aria-label": "Session Matrix \u5173\u7CFB\u56FE" }, visiblePrimary && relationNodes.filter((node) => node.id !== visiblePrimary.id && node.binding).map((node) => /* @__PURE__ */ React.createElement("line", { key: `edge-${node.id}`, className: "edge", x1: centerX, y1: centerY, x2: node.x, y2: node.y })), relationNodes.map((node) => /* @__PURE__ */ React.createElement("g", { key: node.id, className: `node ${matrix.primarySeatId === node.id ? "primary" : ""} ${node.held ? "held" : ""} ${relationSelectedSeat?.id === node.id ? "selected" : ""} ${!node.binding ? "unbound" : ""}`, onClick: () => setSelectedSeatId(node.id) }, /* @__PURE__ */ React.createElement("circle", { cx: node.x, cy: node.y, r: 34 }), /* @__PURE__ */ React.createElement("text", { textAnchor: "middle", x: node.x, y: node.y + 4 }, node.label.slice(0, 8)), /* @__PURE__ */ React.createElement("text", { className: "sub", textAnchor: "middle", x: node.x, y: node.y + 55 }, node.binding ? matrix.primarySeatId === node.id ? "\u4E3B\u63A7" : "\u6210\u5458" : "\u672A\u7ED1\u5B9A"))), relationNodes.length === 0 && /* @__PURE__ */ React.createElement("text", { textAnchor: "middle", x: centerX, y: 230 }, "\u6CA1\u6709\u7B26\u5408\u7B5B\u9009\u7684\u5E2D\u4F4D"), !visiblePrimary && relationNodes.length > 0 && /* @__PURE__ */ React.createElement("text", { textAnchor: "middle", x: centerX, y: 40 }, "\u5C1A\u672A\u6307\u5B9A\u4E3B\u63A7\uFF1B\u5F53\u524D\u6CA1\u6709\u534F\u8C03\u8FB9"))))), /* @__PURE__ */ React.createElement("section", { className: "sm-panel sm-relation-inspector" }, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-title" }, "\u9009\u4E2D\u5E2D\u4F4D"), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-sub" }, relationSelectedSeat ? relationSelectedSeat.label : "\u5728\u5E2D\u4F4D\u76EE\u5F55\u6216\u5173\u7CFB\u56FE\u4E0A\u9009\u62E9\u4E00\u4E2A\u5E2D\u4F4D")), relationSelectedSeat && /* @__PURE__ */ React.createElement("div", { className: "sm-relation-inspector-pills" }, matrix.primarySeatId === relationSelectedSeat.id ? /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u4E3B\u63A7") : relationSelectedSeat.binding ? /* @__PURE__ */ React.createElement(Pill, null, "\u6210\u5458") : /* @__PURE__ */ React.createElement(Pill, { tone: "neutral" }, "\u672A\u7ED1\u5B9A"), relationSelectedSeat.held && /* @__PURE__ */ React.createElement(Pill, { tone: "warn" }, "\u4EBA\u5DE5\u63A5\u7BA1"))), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-body" }, relationSelectedSeat ? /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("div", { className: "sm-relation-facts" }, /* @__PURE__ */ React.createElement("div", { className: "sm-relation-fact" }, /* @__PURE__ */ React.createElement("span", null, "\u89D2\u8272"), /* @__PURE__ */ React.createElement("strong", null, matrix.primarySeatId === relationSelectedSeat.id ? "\u4E3B\u63A7" : "\u6210\u5458")), /* @__PURE__ */ React.createElement("div", { className: "sm-relation-fact" }, /* @__PURE__ */ React.createElement("span", null, "\u521B\u5EFA\u6765\u6E90"), /* @__PURE__ */ React.createElement("strong", null, relationSelectedSeat.createdBy === "agent" ? "\u4E3B\u63A7\u521B\u5EFA" : "\u4EBA\u5DE5\u521B\u5EFA")), /* @__PURE__ */ React.createElement("div", { className: "sm-relation-fact" }, /* @__PURE__ */ React.createElement("span", null, "\u63A5\u7BA1"), /* @__PURE__ */ React.createElement("strong", null, relationSelectedSeat.held ? "\u4EBA\u5DE5\u63A5\u7BA1" : "\u6B63\u5E38")), /* @__PURE__ */ React.createElement("div", { className: "sm-relation-fact" }, /* @__PURE__ */ React.createElement("span", null, "Agent \u9884\u8BBE"), /* @__PURE__ */ React.createElement("strong", null, relationSelectedSeat.agentPreset ?? "DSH \u9ED8\u8BA4"))), /* @__PURE__ */ React.createElement("div", { className: "sm-relation-persona" }, /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u4EBA\u8BBE"), /* @__PURE__ */ React.createElement("div", { className: "sm-relation-persona-text" }, relationSelectedSeat.persona || "\u672A\u8BBE\u7F6E")), /* @__PURE__ */ React.createElement("div", { className: "sm-relation-binding" }, /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u7ED1\u5B9A\u4F1A\u8BDD"), /* @__PURE__ */ React.createElement("div", { className: "sm-relation-session" }, relationSelectedSeat.binding ? relationSelectedSeat.binding.sessionId : "\u672A\u7ED1\u5B9A")), /* @__PURE__ */ React.createElement("div", { className: "sm-actions" }, relationSelectedSeat.binding && /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", onClick: () => {
            setMonitorMode("focus");
            setTab("monitor");
          } }, "\u6253\u5F00\u4E13\u6CE8"), relationSelectedSeat.binding && /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", onClick: () => openNative(relationSelectedSeat) }, "\u539F\u751F\u4F1A\u8BDD"), relationSelectedSeat.binding && /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "send", seatId: relationSelectedSeat.id }) }, "\u53D1\u6D88\u606F"), !currentGroupArchived && /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "persona", seatId: relationSelectedSeat.id }) }, "\u7F16\u8F91\u4EBA\u8BBE")), /* @__PURE__ */ React.createElement("hr", { className: "sm-divider" }), /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u6700\u8FD1\u5B9A\u5411\u6D88\u606F"), /* @__PURE__ */ React.createElement("div", { className: "sm-log sm-relation-messages" }, selectedMessages.slice(-5).reverse().map((message) => /* @__PURE__ */ React.createElement("div", { className: "sm-msg", key: message.id }, /* @__PURE__ */ React.createElement("strong", null, seats.find((item) => item.id === message.originSeatId)?.label ?? "\u4EBA\u5DE5", " \u2192 ", seats.find((item) => item.id === message.targetSeatId)?.label ?? "\u5E2D\u4F4D"), " \xB7 ", statusLabel(message.status), /* @__PURE__ */ React.createElement("div", null, message.text))), selectedMessages.length === 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-relation-message-empty" }, "\u6682\u65E0\u5B9A\u5411\u6D88\u606F\u3002"))) : /* @__PURE__ */ React.createElement("div", { className: "sm-empty" }, "\u9009\u62E9\u4E00\u4E2A\u5E2D\u4F4D\u67E5\u770B\u8BE6\u60C5\u3002")))));
        };
        const renderConfig = () => {
          if (!configDraft) return /* @__PURE__ */ React.createElement("div", { className: "sm-shell" }, /* @__PURE__ */ React.createElement("div", { className: "sm-panel" }, /* @__PURE__ */ React.createElement("div", { className: "sm-empty" }, "\u6B63\u5728\u8F7D\u5165\u914D\u7F6E\u2026")));
          const readOnly = currentGroupArchived || busy !== null;
          const scanEnvironment = snapshot.scanEnvironment ?? {};
          const envDisabled = scanEnvironment.autoClaimDisabledByEnv || scanEnvironment.autoReviewDisabledByEnv;
          const savedDraft = configDraftFromLimits(snapshot?.limits);
          const changedFields = CONFIG_FIELDS.filter((field) => String(configDraft[field.key]) !== String(savedDraft[field.key]));
          const changedKeys = new Set(changedFields.map((field) => field.key));
          const activeGroup = CONFIG_GROUPS.find((group) => group.key === configSection) ?? CONFIG_GROUPS[0];
          const activeFields = CONFIG_FIELDS.filter((field) => field.group === activeGroup.key);
          const toggleFields = activeFields.filter((field) => field.type === "toggle");
          const numberFields = activeFields.filter((field) => field.type === "number");
          const hasChanges = changedFields.length > 0;
          return /* @__PURE__ */ React.createElement("div", { className: "sm-shell", style: { gap: 12 } }, /* @__PURE__ */ React.createElement("form", { className: "sm-config-form", onSubmit: saveConfig }, /* @__PURE__ */ React.createElement("div", { className: "sm-config-toolbar" }, /* @__PURE__ */ React.createElement("div", { className: "sm-config-toolbar-copy" }, /* @__PURE__ */ React.createElement("div", { className: "sm-eyebrow" }, "SESSION MATRIX / \u914D\u7F6E"), /* @__PURE__ */ React.createElement("div", { className: "sm-config-toolbar-title" }, "\u914D\u7F6E\u4E2D\u5FC3"), /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u4EC5\u4FEE\u6539\u5F53\u524D\u56E2\u4F53\uFF1B\u4FDD\u5B58\u5728 Matrix \u6570\u636E\u4E2D\uFF0C\u4E0D\u91CD\u542F DSH\u3001\u4E0D\u6539\u53D8\u63A7\u5236\u6A21\u5F0F\u3002\u5DF2\u6709\u81EA\u52A8\u94FE\u4FDD\u7559\u521B\u5EFA\u65F6\u7684\u8DF3\u6570/\u6D88\u606F/\u8F6E\u6B21/\u7A97\u53E3\u9884\u7B97\u3002")), /* @__PURE__ */ React.createElement("div", { className: "sm-config-toolbar-actions" }, hasChanges ? /* @__PURE__ */ React.createElement(Pill, { tone: "warn" }, "\u672A\u4FDD\u5B58 ", changedFields.length, " \u9879") : /* @__PURE__ */ React.createElement("span", { className: "sm-config-synced" }, "\u5DF2\u540C\u6B65"), /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", disabled: busy, title: "\u653E\u5F03\u672A\u4FDD\u5B58\u4FEE\u6539\u5E76\u91CD\u65B0\u8BFB\u53D6\u5F53\u524D\u56E2\u4F53\u914D\u7F6E", onClick: reloadConfigDraft }, "\u91CD\u65B0\u8F7D\u5165"), /* @__PURE__ */ React.createElement("button", { type: "submit", className: "sm-btn primary", disabled: readOnly || !hasChanges }, busy === "\u4FDD\u5B58\u914D\u7F6E" ? "\u4FDD\u5B58\u4E2D\u2026" : "\u4FDD\u5B58\u914D\u7F6E"))), currentGroupArchived && /* @__PURE__ */ React.createElement("div", { className: "sm-alert" }, "\u5F53\u524D\u56E2\u4F53\u5DF2\u5F52\u6863\uFF0C\u53EA\u8BFB\u3002\u6062\u590D\u56E2\u4F53\u540E\u624D\u80FD\u4FDD\u5B58\u914D\u7F6E\u3002"), envDisabled && /* @__PURE__ */ React.createElement("div", { className: "sm-alert" }, "\u5F53\u524D Host \u901A\u8FC7\u73AF\u5883\u53D8\u91CF\u7981\u7528\u4E86", scanEnvironment.autoClaimDisabledByEnv ? "\u81EA\u52A8\u9886\u53D6" : "", scanEnvironment.autoClaimDisabledByEnv && scanEnvironment.autoReviewDisabledByEnv ? "\u548C" : "", scanEnvironment.autoReviewDisabledByEnv ? "\u81EA\u52A8\u8BC4\u5BA1" : "", "\u3002\u9875\u9762\u4E2D\u7684\u5BF9\u5E94\u5F00\u5173\u4E0D\u4F1A\u6062\u590D\u626B\u63CF\uFF1B\u8BF7\u5148\u79FB\u9664\u73AF\u5883\u53D8\u91CF\u5E76\u91CD\u542F Host\u3002"), /* @__PURE__ */ React.createElement("div", { className: "sm-config-layout" }, /* @__PURE__ */ React.createElement("aside", { className: "sm-config-side" }, /* @__PURE__ */ React.createElement("div", { className: "sm-config-side-panel" }, /* @__PURE__ */ React.createElement("div", { className: "sm-config-side-head" }, /* @__PURE__ */ React.createElement("div", { className: "sm-config-side-title" }, "\u5F53\u524D\u56E2\u4F53\u914D\u7F6E"), /* @__PURE__ */ React.createElement("div", { className: "sm-config-side-group" }, currentGroup?.name ?? "\u5F53\u524D\u56E2\u4F53"), /* @__PURE__ */ React.createElement("div", { className: "sm-config-side-path" }, currentGroup?.projectPath ?? "\u672A\u7ED1\u5B9A\u9879\u76EE\u76EE\u5F55"), /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u4EC5\u5F71\u54CD\u5F53\u524D\u56E2\u4F53")), /* @__PURE__ */ React.createElement("nav", { className: "sm-config-nav", "aria-label": "\u914D\u7F6E\u5206\u7EC4" }, CONFIG_GROUPS.map((group) => {
            const groupFields = CONFIG_FIELDS.filter((field) => field.group === group.key);
            const dirtyCount = groupFields.filter((field) => changedKeys.has(field.key)).length;
            const active = group.key === activeGroup.key;
            return /* @__PURE__ */ React.createElement(
              "button",
              {
                key: group.key,
                type: "button",
                className: `sm-config-nav-btn ${active ? "active" : ""}`,
                "aria-current": active ? "page" : void 0,
                onClick: () => setConfigSection(group.key)
              },
              /* @__PURE__ */ React.createElement("span", { className: "sm-config-nav-main" }, /* @__PURE__ */ React.createElement("span", { className: "sm-config-nav-title" }, group.title), dirtyCount > 0 && /* @__PURE__ */ React.createElement("span", { className: "sm-config-nav-dot", title: `\u672A\u4FDD\u5B58 ${dirtyCount} \u9879` })),
              /* @__PURE__ */ React.createElement("span", { className: "sm-config-nav-meta" }, groupFields.length, " \u9879", active ? " \xB7 \u5F53\u524D" : "")
            );
          })), /* @__PURE__ */ React.createElement("div", { className: "sm-config-side-foot" }, /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", disabled: readOnly, onClick: () => setModal({ type: "config-reset" }) }, "\u6062\u590D\u9ED8\u8BA4"), /* @__PURE__ */ React.createElement("span", { className: "sm-hint" }, "\u6062\u590D\u4F1A\u8986\u76D6\u5F53\u524D\u56E2\u4F53\u7684\u5168\u90E8\u914D\u7F6E\uFF0C\u4E0D\u5F71\u54CD\u5176\u4ED6\u56E2\u4F53\u3002")))), /* @__PURE__ */ React.createElement("section", { className: "sm-config-main-card" }, /* @__PURE__ */ React.createElement("div", { className: "sm-config-card-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-title" }, activeGroup.title), /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, activeGroup.hint)), /* @__PURE__ */ React.createElement(Pill, { tone: "neutral" }, activeFields.length, " \u9879")), toggleFields.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-config-switch-list" }, toggleFields.map((field) => /* @__PURE__ */ React.createElement("label", { className: "sm-config-switch-row", key: field.key }, /* @__PURE__ */ React.createElement("span", { className: "sm-config-switch-copy" }, /* @__PURE__ */ React.createElement("strong", null, field.label), /* @__PURE__ */ React.createElement("span", { className: "sm-hint" }, field.hint)), /* @__PURE__ */ React.createElement(
            "input",
            {
              className: "sm-switch",
              type: "checkbox",
              role: "switch",
              name: field.key,
              checked: !!configDraft[field.key],
              disabled: readOnly,
              onChange: (event) => updateConfigDraft(field.key, event.target.checked)
            }
          )))), toggleFields.length > 0 && numberFields.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-config-subhead" }, "\u5E76\u53D1\u4E0E\u961F\u5217"), numberFields.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-config-fields" }, numberFields.map((field) => /* @__PURE__ */ React.createElement("label", { className: "sm-config-field", key: field.key }, /* @__PURE__ */ React.createElement("span", { className: "sm-field-label" }, field.label), /* @__PURE__ */ React.createElement("span", { className: "sm-config-input-wrap" }, /* @__PURE__ */ React.createElement(
            "input",
            {
              className: "sm-input",
              name: field.key,
              type: "number",
              inputMode: "decimal",
              value: configDraft[field.key] ?? "",
              min: field.min,
              max: field.max,
              step: field.step,
              disabled: readOnly,
              onChange: (event) => updateConfigDraft(field.key, event.target.value)
            }
          ), field.unitLabel && /* @__PURE__ */ React.createElement("span", { className: "sm-config-unit" }, field.unitLabel)), /* @__PURE__ */ React.createElement("span", { className: "sm-hint" }, field.hint))))))));
        };
        const renderTasks = () => {
          const tasks2 = snapshot.tasks ?? [];
          const taskColumns = [
            ["open", "\u5F85\u5904\u7406"],
            ["in_progress", "\u8FDB\u884C\u4E2D"],
            ["blocked", "\u963B\u585E"],
            ["review", "\u5F85\u590D\u6838"],
            ["done", "\u5B8C\u6210"],
            ["superseded", "\u88AB\u53D6\u4EE3"]
          ];
          const effectiveReviewer = seats.find((seat) => seat.id === (matrix?.effectiveReviewerSeatId ?? matrix?.reviewerSeatId)) ?? null;
          const query = taskQuery.trim().toLowerCase();
          const matchesTaskSearch = (task) => {
            if (!query) return true;
            const assignees = [...new Set((task.assignments ?? []).filter((assignment) => !assignment.supersededAt).map((assignment) => seats.find((seat) => seat.id === assignment.seatId)?.label ?? ""))].join(" ");
            const dependencies = (task.dependencies ?? []).map((depId) => tasks2.find((item) => item.id === depId)?.title ?? "").join(" ");
            const children = (childrenByParent.get(task.id) ?? []).map((child) => child.title).join(" ");
            return [task.id, task.title, task.description, taskLabel(task.status), assignees, dependencies, children].some((value) => String(value ?? "").toLowerCase().includes(query));
          };
          const inStatus = (task, status) => status === "done" ? task.status === "done" || task.status === "cancelled" : task.status === status;
          const searchedTasks = tasks2.filter(matchesTaskSearch);
          const filteredTasks = searchedTasks.filter((task) => taskStatusFilter === "all" || inStatus(task, taskStatusFilter));
          const summary = [
            ["all", "\u5168\u90E8", searchedTasks.length],
            ...taskColumns.map(([key, label]) => [key, label, searchedTasks.filter((task) => inStatus(task, key)).length])
          ];
          const visibleColumns = taskStatusFilter === "all" ? taskColumns : taskColumns.filter(([key]) => key === taskStatusFilter);
          const clearTaskFilters = () => {
            setTaskStatusFilter("all");
            setTaskQuery("");
          };
          const submitTask = (form, withDispatch) => {
            if (busy) return;
            if (!form.reportValidity()) return;
            const data = new FormData(form);
            const title = data.get("title");
            const description = data.get("description");
            const dependencies = data.getAll("deps");
            const seatId = String(data.get("seatId") ?? "");
            const requiredRole = String(data.get("requiredRole") ?? "").trim() || void 0;
            if (withDispatch && !seatId) {
              setToast({ kind: "error", text: "\u8BF7\u9009\u62E9\u8981\u5206\u6D3E\u7684\u8D1F\u8D23\u4EBA\u5E2D\u4F4D\u3002" });
              return;
            }
            const target = withDispatch ? seats.find((seat) => seat.id === seatId && seat.binding) : null;
            if (withDispatch && !target) {
              setToast({ kind: "error", text: "\u6240\u9009\u5E2D\u4F4D\u4E0D\u53EF\u7528\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5\u3002" });
              return;
            }
            void run(withDispatch ? "\u521B\u5EFA\u5E76\u5206\u6D3E" : "\u521B\u5EFA\u4EFB\u52A1", async () => {
              if (withDispatch) {
                await command("task.create", { title, description, dependencies, requiredRole, seatId: target.id }, {
                  matrixRevision: matrix.revision,
                  bindingEpoch: target.bindingEpoch
                });
              } else {
                await command("task.create", { title, description, dependencies, requiredRole }, { matrixRevision: matrix.revision });
              }
              form.reset();
              setShowTaskCreate(false);
            });
          };
          const renderTaskCard = (task) => {
            const docs2 = snapshot.docs ?? [];
            const assignments = task.assignments ?? [];
            const activeAssignments = assignments.filter((assignment) => !assignment.supersededAt);
            const children = childrenByParent.get(task.id) ?? [];
            const isParent = children.length > 0;
            const parentTask = task.parentTaskId ? tasks2.find((item) => item.id === task.parentTaskId) : null;
            const settledChildren = children.filter((child) => child.acceptance === "accepted" || child.status === "done" || child.status === "superseded").length;
            const superseded = task.status === "superseded";
            const warnings = taskHealthWarnings(task);
            const supersededByLabel = task.supersededBy === "owner" ? "\u4EBA\u5DE5" : task.supersededBySeatId ? seatName(task.supersededBySeatId) : "\u4E3B\u63A7";
            const replacement = task.replacedBy ? tasks2.find((item) => item.id === task.replacedBy) : null;
            const claimSourceText = [...new Set(activeAssignments.map((assignment) => assignment.claimedBy).filter(Boolean))].map((value) => value === "auto" ? "\u81EA\u52A8\u9886\u53D6" : value === "member" ? "\u6210\u5458\u9886\u53D6" : "").filter(Boolean).join(" / ");
            return /* @__PURE__ */ React.createElement("div", { className: "sm-card sm-task", key: task.id }, /* @__PURE__ */ React.createElement("div", { className: "sm-row", style: { justifyContent: "space-between", alignItems: "flex-start" } }, /* @__PURE__ */ React.createElement("div", { className: "sm-row", style: { gap: 6, flexWrap: "wrap" } }, /* @__PURE__ */ React.createElement(Pill, { tone: taskStatusTone(task.status) }, taskLabel(task.status)), task.parentTaskId && /* @__PURE__ */ React.createElement(Pill, null, "\u5B50\u4EFB\u52A1"), isParent && /* @__PURE__ */ React.createElement(Pill, { tone: "brand" }, "\u5DF2\u62C6\u5206"), /* @__PURE__ */ React.createElement("div", { className: "sm-task-title" }, task.title)), !superseded && /* @__PURE__ */ React.createElement(Pill, { tone: task.acceptance === "accepted" ? "good" : task.acceptance === "returned" ? "error" : "warn" }, acceptanceLabel(task.acceptance))), task.description && /* @__PURE__ */ React.createElement("div", { className: "sm-task-desc" }, task.description), !isParent && task.requiredRole && /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("span", { className: "sm-task-role" }, "\u8D1F\u8D23\u804C\u52A1 ", /* @__PURE__ */ React.createElement("strong", null, task.requiredRole))), isParent && /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u5B50\u4EFB\u52A1\u8FDB\u5EA6\uFF1A", settledChildren, " / ", children.length, " \u5DF2\u5B8C\u6210\u3001\u9A8C\u6536\u6216\u53D6\u4EE3 \xB7 \u7236\u4EFB\u52A1\u72B6\u6001\u4E0E\u9A8C\u6536\u7531\u5B50\u4EFB\u52A1\u81EA\u52A8\u6C47\u603B"), parentTask && /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u7236\u4EFB\u52A1\uFF1A", parentTask.title), isParent ? /* @__PURE__ */ React.createElement("div", { className: "sm-subtasks" }, children.map((child) => {
              const childAssignees = [...new Set((child.assignments ?? []).filter((assignment) => !assignment.supersededAt).map((assignment) => seats.find((seat) => seat.id === assignment.seatId)?.label ?? shortId(assignment.seatId)))].join("\u3001");
              return /* @__PURE__ */ React.createElement("div", { className: "sm-subtask", key: child.id }, /* @__PURE__ */ React.createElement("div", { className: "sm-subtask-main" }, /* @__PURE__ */ React.createElement("div", { className: "sm-subtask-title" }, child.subtaskOrder ? `${child.subtaskOrder}. ` : "", child.title), /* @__PURE__ */ React.createElement("div", { className: "sm-subtask-meta" }, taskLabel(child.status), " \xB7 ", childAssignees || "\u672A\u5206\u6D3E")), child.status !== "superseded" && /* @__PURE__ */ React.createElement(Pill, { tone: child.acceptance === "accepted" ? "good" : child.acceptance === "returned" ? "error" : "warn" }, acceptanceLabel(child.acceptance)));
            })) : superseded ? /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement(Pill, { tone: "neutral" }, "\u5DF2\u53D6\u4EE3"), /* @__PURE__ */ React.createElement("span", { className: "sm-subtle" }, "\u7EC8\u6001\uFF1B\u4E0D\u8BA1\u5728\u529E\uFF0C\u4E0D\u963B\u585E\u9886\u53D6\uFF0C\u4F9D\u8D56\u6309\u5DF2\u4E86\u7ED3\u5904\u7406\u3002")) : /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("select", { className: "sm-select", style: { width: "auto", fontSize: 12 }, value: task.status, disabled: busy || task.acceptance === "accepted", onChange: (event) => doCommand("\u66F4\u65B0\u4EFB\u52A1", "task.update", { taskId: task.id, status: event.target.value, version: task.version }, {}) }, ["open", "in_progress", "blocked", "review", "done", "cancelled"].map((value) => /* @__PURE__ */ React.createElement("option", { value, key: value }, taskLabel(value)))), task.acceptance !== "accepted" && /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => doCommand("\u9A8C\u6536\u4EFB\u52A1", "task.accept", { taskId: task.id, version: task.version }, {}) }, "\u4EBA\u5DE5\u9A8C\u6536"), task.acceptance === "accepted" && /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => doCommand("\u9000\u56DE\u4EFB\u52A1", "task.update", { taskId: task.id, version: task.version, acceptance: "returned", status: "in_progress" }, {}) }, "\u9000\u56DE"), !task.parentTaskId && !["done", "cancelled", "review", "superseded"].includes(task.status) && task.acceptance !== "accepted" && /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "split", taskId: task.id }) }, "\u62C6\u5206\u4E3A\u5B50\u4EFB\u52A1")), superseded && /* @__PURE__ */ React.createElement("div", { className: "sm-task-superseded" }, "\u88AB\u53D6\u4EE3\uFF1A", task.supersededReason || "\u672A\u586B\u5199\u539F\u56E0", " \xB7 \u64CD\u4F5C\u8005\uFF1A", supersededByLabel, " \xB7 ", fmtTime(task.supersededAt), task.replacedBy ? ` \xB7 \u66FF\u4EE3\u4EFB\u52A1\uFF1A${replacement?.title ?? shortId(task.replacedBy)}` : ""), task.health?.stale && /* @__PURE__ */ React.createElement("div", { className: "sm-task-health" }, /* @__PURE__ */ React.createElement("strong", null, "\u5065\u5EB7\u544A\u8B66\uFF08\u4EC5\u544A\u8B66\uFF0C\u4E0D\u81EA\u52A8\u5173\u4EFB\u52A1\uFF09\uFF1A"), warnings.noProgress && /* @__PURE__ */ React.createElement("span", null, "\u957F\u671F\u65E0\u62A5\u544A/\u8FDB\u5C55\uFF08\u6700\u8FD1 ", fmtTime(task.health.lastProgressAt), "\uFF0C\u9608\u503C ", Math.round((task.health.thresholdMs ?? 0) / 6e4), " \u5206\u949F\uFF09"), warnings.noProgress && warnings.possibleCovered.length > 0 && "\uFF1B", warnings.possibleCovered.length > 0 && /* @__PURE__ */ React.createElement("span", null, "\u7591\u4F3C\u5DF2\u88AB\u540E\u7EED\u4EFB\u52A1\u8986\u76D6\uFF1A", warnings.possibleCovered.map((item) => `${item.title}\uFF08${taskLabel(item.status)}\uFF09`).join("\uFF1B"))), task.acceptance === "accepted" && task.acceptedBy === "reviewer" && /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u9A8C\u6536\uFF1A\u8BC4\u5BA1\u5E2D\u81EA\u52A8\u9A8C\u6536"), task.acceptance === "accepted" && task.acceptedBy === "subtasks" && /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u9A8C\u6536\uFF1A\u5B50\u4EFB\u52A1\u5168\u90E8\u5B8C\u6210\u6216\u9A8C\u6536"), task.alerts?.length > 0 && task.acceptance !== "accepted" && !["done", "cancelled", "superseded"].includes(task.status) && /* @__PURE__ */ React.createElement("div", { className: "sm-alert", style: { padding: "6px 8px", fontSize: 12 } }, "\u8D85\u65F6\u544A\u8B66\uFF08\u4EC5\u544A\u8B66\uFF0C\u4E0D\u81EA\u52A8\u91CD\u6D3E\uFF09\uFF1A", task.alerts.slice(-3).map((alert) => `${alert.kind === "queued" ? "\u5165\u961F" : alert.kind === "started" ? "\u5F00\u59CB" : "\u6267\u884C"} ${fmtTime(alert.at)}`).join("\uFF1B")), Array.isArray(task.reports) && task.reports.length > 0 && /* @__PURE__ */ React.createElement("details", { className: "sm-task-reports", open: true }, /* @__PURE__ */ React.createElement("summary", null, "\u6210\u5458\u6C47\u62A5\uFF08", task.reports.length, "\uFF09\xB7 \u6700\u65B0\uFF1A", task.latestReport?.seatLabel ?? seatName(task.latestReport?.seatId), " \xB7 ", fmtTime(task.latestReport?.at)), /* @__PURE__ */ React.createElement("div", { className: "sm-task-report-list" }, [...task.reports].reverse().map((report) => /* @__PURE__ */ React.createElement("div", { className: "sm-task-report", key: report.id ?? `${report.at}-${report.seatId}` }, /* @__PURE__ */ React.createElement("div", { className: "sm-task-report-head" }, /* @__PURE__ */ React.createElement("strong", null, report.seatLabel ?? seatName(report.seatId) ?? "\u6210\u5458"), /* @__PURE__ */ React.createElement("span", null, taskLabel(report.status), " \xB7 ", fmtTime(report.at))), /* @__PURE__ */ React.createElement("div", { className: "sm-task-report-text" }, report.text || "\uFF08\u672A\u586B\u5199\u6C47\u62A5\u6B63\u6587\uFF09"))))), task.dependencies?.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u4F9D\u8D56\uFF1A", task.dependencies.map((depId) => tasks2.find((item) => item.id === depId)?.title ?? shortId(depId)).join("\u3001")), !isParent && activeAssignments.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u8D1F\u8D23\u4EBA\uFF1A", [...new Set(activeAssignments.map((a) => seats.find((seat) => seat.id === a.seatId)?.label ?? shortId(a.seatId)))].join("\u3001"), claimSourceText ? ` \xB7 ${claimSourceText}` : ""), !isParent && assignments.slice(-3).map((assignment) => {
              const msg = (snapshot.messages ?? []).find((message) => message.id === assignment.messageId);
              const source = msg ? statusLabel(msg.status) : assignment.messageId ? "\u672A\u627E\u5230\u6D88\u606F" : "\u6210\u5458\u81EA\u4E3B\u9886\u53D6";
              return /* @__PURE__ */ React.createElement("div", { className: "sm-subtle", key: assignment.id }, seats.find((seat) => seat.id === assignment.seatId)?.label ?? shortId(assignment.seatId), " \xB7 ", source);
            }), task.artifactRefs?.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u6210\u679C\uFF1A", task.artifactRefs.map((ref) => ref.docId ? `${snapshot.docs.find((doc) => doc.id === ref.docId)?.title ?? shortId(ref.docId)}@${ref.revision}` : ref.kind === "file" ? `\u6587\u4EF6 ${ref.path} \xB7 sha256 ${String(ref.sha256 ?? "").slice(0, 12)} \xB7 ${ref.bytes ?? 0} B` : ref.messageId ? `\u6D88\u606F ${shortId(ref.messageId)}` : JSON.stringify(ref)).join("\uFF1B")), task.externalRefs?.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "DSH Timeline\uFF1A", task.externalRefs.map((ref) => ref.resolved?.status === "resolved" ? `${ref.resolved.treeTitle || "\u672A\u547D\u540D\u6811"} / ${ref.resolved.taskTitle || "\u672A\u547D\u540D\u4EFB\u52A1"} \xB7 ${timelineTaskStatusLabel(ref.resolved.taskStatus)}` : `\u672A\u89E3\u6790\uFF08${externalRefReasonLabel(ref.resolved?.reason)}\uFF09`).join("\uFF1B"), " \xB7 \u53EA\u8BFB\uFF0C\u4E0D\u53CD\u5199\u6216\u81EA\u52A8\u9A8C\u6536"), !isParent && !superseded && /* @__PURE__ */ React.createElement("div", { className: "sm-actions" }, activeAssignments.length === 0 ? /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "dispatch", taskId: task.id, reassign: false }) }, "\u5206\u6D3E") : /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "dispatch", taskId: task.id, reassign: true }) }, "\u91CD\u6D3E"), docs2.length > 0 && /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "artifact", taskId: task.id }) }, "\u6DFB\u52A0\u6210\u679C"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "role", taskId: task.id }) }, "\u8BBE\u7F6E\u804C\u52A1"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "timeline", taskId: task.id }) }, "\u5173\u8054 Timeline"), canSupersedeTask(task) && /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "supersede", taskId: task.id }) }, "\u6807\u8BB0\u88AB\u53D6\u4EE3")));
          };
          const emptyState = tasks2.length === 0 ? /* @__PURE__ */ React.createElement("div", { className: "sm-task-empty" }, /* @__PURE__ */ React.createElement("div", { className: "sm-task-empty-title" }, "\u8FD8\u6CA1\u6709\u4EFB\u52A1"), /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u521B\u5EFA\u7B2C\u4E00\u4E2A\u4EFB\u52A1\uFF0C\u518D\u51B3\u5B9A\u7ACB\u5373\u5206\u6D3E\u8FD8\u662F\u4EA4\u7ED9\u81EA\u52A8\u9886\u53D6\u3002"), /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn primary", onClick: () => setShowTaskCreate(true) }, "\u521B\u5EFA\u7B2C\u4E00\u4E2A\u4EFB\u52A1")) : /* @__PURE__ */ React.createElement("div", { className: "sm-task-empty" }, /* @__PURE__ */ React.createElement("div", { className: "sm-task-empty-title" }, "\u6CA1\u6709\u7B26\u5408\u6761\u4EF6\u7684\u4EFB\u52A1"), /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u53EF\u4EE5\u8C03\u6574\u72B6\u6001\u7B5B\u9009\u6216\u641C\u7D22\u5173\u952E\u8BCD\u3002"), /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", onClick: clearTaskFilters }, "\u6E05\u9664\u7B5B\u9009"));
          return /* @__PURE__ */ React.createElement("div", { className: "sm-shell", style: { gap: 12 } }, /* @__PURE__ */ React.createElement("div", { className: "sm-task-toolbar" }, /* @__PURE__ */ React.createElement("div", { className: "sm-task-toolbar-copy" }, /* @__PURE__ */ React.createElement("div", { className: "sm-eyebrow" }, "SESSION MATRIX / \u4EFB\u52A1"), /* @__PURE__ */ React.createElement("div", { className: "sm-task-toolbar-title" }, "\u4EFB\u52A1\u4E2D\u5FC3"), /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u9A8C\u6536\u901A\u8FC7\u540E\u81EA\u52A8\u5B8C\u6210\uFF1B\u81EA\u52A8\u6A21\u5F0F\u4E0B\u672A\u5206\u6D3E\u4EFB\u52A1\u7531\u7A7A\u95F2\u6210\u5458\u81EA\u52A8\u9886\u53D6\uFF0C\u4EFB\u52A1\u8FDB\u5165\u5F85\u590D\u6838\u540E\u4F1A\u901A\u77E5\u8BC4\u5BA1\u5E2D\uFF0C\u8BC4\u5BA1\u5E2D\u786E\u8BA4\u540E\u81EA\u52A8\u9A8C\u6536\u5E76\u5B8C\u6210\u3002")), /* @__PURE__ */ React.createElement("div", { className: "sm-task-toolbar-actions" }, /* @__PURE__ */ React.createElement(Pill, { tone: "neutral" }, "\u672A\u5B8C\u6210 ", unfinishedTasks.length), /* @__PURE__ */ React.createElement(Pill, { tone: activeWorkTasks.length ? "brand" : "neutral" }, "\u5728\u529E ", activeWorkTasks.length), /* @__PURE__ */ React.createElement(Pill, { tone: pendingAcceptanceTasks.length ? "warn" : "neutral" }, "\u5F85\u9A8C\u6536 ", pendingAcceptanceTasks.length), /* @__PURE__ */ React.createElement(Pill, { tone: staleTasks.length ? "warn" : "good" }, "\u9648\u65E7 ", staleTasks.length), /* @__PURE__ */ React.createElement(Pill, { tone: effectiveReviewer ? "brand" : "warn", title: "\u7531\u5E2D\u4F4D\u6807\u7B7E\u201C\u5BA1\u67E5\u201D\u81EA\u52A8\u8BC6\u522B\uFF1Bowner \u53EF\u7528 reviewer.set \u6307\u5B9A\u6216\u6E05\u9664" }, "\u81EA\u52A8\u8BC4\u5BA1\u5E2D\uFF1A", effectiveReviewer ? effectiveReviewer.label : "\u672A\u8BC6\u522B"), /* @__PURE__ */ React.createElement("div", { className: "sm-task-view-toggle", role: "group", "aria-label": "\u4EFB\u52A1\u89C6\u56FE" }, /* @__PURE__ */ React.createElement("button", { type: "button", className: taskView === "list" ? "active" : "", "aria-pressed": taskView === "list", onClick: () => setTaskView("list") }, "\u5217\u8868"), /* @__PURE__ */ React.createElement("button", { type: "button", className: taskView === "board" ? "active" : "", "aria-pressed": taskView === "board", onClick: () => setTaskView("board") }, "\u770B\u677F")), /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn primary", onClick: () => setShowTaskCreate((value) => !value) }, showTaskCreate ? "\u6536\u8D77\u65B0\u5EFA" : "\u65B0\u5EFA\u4EFB\u52A1"))), staleTasks.length > 0 && /* @__PURE__ */ React.createElement("section", { className: "sm-panel" }, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-title" }, "\u9648\u65E7\u4EFB\u52A1\u544A\u8B66"), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-sub" }, "\u4EE5\u4E0B\u4E3A\u6D3E\u751F\u544A\u8B66\uFF1A\u4E0D\u4F1A\u81EA\u52A8\u5173\u95ED\u4EFB\u52A1\uFF1B\u8BF7\u786E\u8BA4\u5DE5\u4F5C\u662F\u5426\u5DF2\u88AB\u540E\u7EED\u4EFB\u52A1\u8986\u76D6\uFF0C\u518D\u7531\u4E3B\u63A7\u6216\u4EBA\u5DE5\u201C\u6807\u8BB0\u88AB\u53D6\u4EE3\u201D\u3002")), /* @__PURE__ */ React.createElement(Pill, { tone: "warn" }, staleTasks.length, " \u4E2A")), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-body" }, /* @__PURE__ */ React.createElement("div", { className: "sm-health-list" }, staleTasks.slice(0, 12).map((task) => {
            const warnings = taskHealthWarnings(task);
            return /* @__PURE__ */ React.createElement("div", { className: "sm-health-row", key: task.id }, /* @__PURE__ */ React.createElement("div", { className: "sm-health-main" }, /* @__PURE__ */ React.createElement("strong", null, task.title), /* @__PURE__ */ React.createElement("span", { className: "sm-health-meta" }, warnings.noProgress && `\u957F\u671F\u65E0\u62A5\u544A/\u8FDB\u5C55\uFF08\u6700\u8FD1 ${fmtTime(task.health?.lastProgressAt)}\uFF0C\u9608\u503C ${Math.round((task.health?.thresholdMs ?? 0) / 6e4)} \u5206\u949F\uFF09`, warnings.noProgress && warnings.possibleCovered.length > 0 && " \xB7 ", warnings.possibleCovered.length > 0 && `\u7591\u4F3C\u5DF2\u88AB\u540E\u7EED\u4EFB\u52A1\u8986\u76D6\uFF1A${warnings.possibleCovered.map((item) => item.title).join("\uFF1B")}`)), canSupersedeTask(task) && /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: busy, onClick: () => setModal({ type: "supersede", taskId: task.id }) }, "\u6807\u8BB0\u88AB\u53D6\u4EE3"));
          })), staleTasks.length > 12 && /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u8FD8\u6709 ", staleTasks.length - 12, " \u4E2A\u9648\u65E7\u4EFB\u52A1\uFF0C\u8BF7\u5728\u4E0B\u65B9\u5217\u8868\u6216\u4F7F\u7528\u4E3B\u63A7 matrix_board \u7B5B\u9009\u5B9A\u4F4D\u3002"))), showTaskCreate && /* @__PURE__ */ React.createElement("section", { className: "sm-panel sm-task-create-panel" }, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-title" }, "\u65B0\u5EFA\u4EFB\u52A1"), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-sub" }, "\u5206\u6D3E\u4F1A\u7ACB\u5373\u53D1\u9001 Matrix \u6D88\u606F\uFF1B\u4EC5\u521B\u5EFA\u7559\u4F5C\u672A\u5206\u6D3E\uFF0C\u81EA\u52A8\u6A21\u5F0F\u4E0B\u7A7A\u95F2\u6210\u5458\u53EF\u9886\u53D6\u3002")), /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", onClick: () => setShowTaskCreate(false) }, "\u6536\u8D77")), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-body" }, /* @__PURE__ */ React.createElement("form", { className: "sm-form", onSubmit: (event) => {
            event.preventDefault();
            submitTask(event.currentTarget, false);
          } }, /* @__PURE__ */ React.createElement("div", { className: "sm-task-create-grid" }, /* @__PURE__ */ React.createElement(Field, { label: "\u6807\u9898" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "title", required: true, maxLength: 200 })), /* @__PURE__ */ React.createElement(Field, { label: "\u8D1F\u8D23\u804C\u52A1\uFF08\u53EF\u9009\uFF09", hint: "\u4E0E\u5E2D\u4F4D\u6807\u7B7E\u4E00\u81F4\uFF1B\u5339\u914D\u8BE5\u804C\u52A1\u7684\u6210\u5458\u53EF\u81EA\u884C\u9886\u53D6" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "requiredRole", list: "sm-role-candidates", maxLength: 80, placeholder: "\u4F8B\u5982\uFF1A\u524D\u7AEF\u3001\u540E\u7AEF" })), /* @__PURE__ */ React.createElement(Field, { label: "\u8D1F\u8D23\u4EBA\u5E2D\u4F4D" }, /* @__PURE__ */ React.createElement("select", { className: "sm-select", name: "seatId", defaultValue: "" }, /* @__PURE__ */ React.createElement("option", { value: "" }, "\u6682\u4E0D\u5206\u6D3E"), boundSeats.map((seat) => /* @__PURE__ */ React.createElement("option", { key: seat.id, value: seat.id }, seat.label))))), /* @__PURE__ */ React.createElement("datalist", { id: "sm-role-candidates" }, seats.map((seat) => /* @__PURE__ */ React.createElement("option", { key: seat.id, value: seat.label }))), /* @__PURE__ */ React.createElement(Field, { label: "\u8BF4\u660E" }, /* @__PURE__ */ React.createElement("textarea", { className: "sm-textarea", name: "description", rows: 2, maxLength: 8e3 })), tasks2.length > 0 && /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-field-label" }, "\u4F9D\u8D56"), /* @__PURE__ */ React.createElement("div", { className: "sm-task-deps" }, tasks2.map((task) => /* @__PURE__ */ React.createElement("label", { className: "sm-check-label", key: task.id }, /* @__PURE__ */ React.createElement("input", { type: "checkbox", name: "deps", value: task.id }), task.title)))), /* @__PURE__ */ React.createElement("div", { className: "sm-row sm-task-create-actions" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "submit", disabled: busy }, "\u4EC5\u521B\u5EFA"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "button", disabled: busy || boundSeats.length === 0, onClick: (event) => {
            event.preventDefault();
            submitTask(event.currentTarget.form, true);
          } }, "\u521B\u5EFA\u5E76\u5206\u6D3E"), /* @__PURE__ */ React.createElement("span", { className: "sm-hint" }, "\u5206\u6D3E\u4F1A\u7ACB\u5373\u53D1\u9001 Matrix \u6D88\u606F\uFF1B\u4EC5\u521B\u5EFA\u7559\u4F5C\u672A\u5206\u6D3E\uFF0C\u81EA\u52A8\u6A21\u5F0F\u4E0B\u7531\u7A7A\u95F2\u6210\u5458\u9886\u53D6\u3002")), /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u81EA\u52A8\u8BC4\u5BA1\u5E2D\uFF1A", effectiveReviewer ? effectiveReviewer.label : "\u672A\u8BC6\u522B", " \xB7 \u7531\u5E2D\u4F4D\u6807\u7B7E\u201C\u5BA1\u67E5\u201D\u81EA\u52A8\u8BC6\u522B\uFF1Bowner \u53EF\u7528 reviewer.set \u6307\u5B9A\u6216\u6E05\u9664")))), /* @__PURE__ */ React.createElement("div", { className: "sm-task-controls" }, /* @__PURE__ */ React.createElement("div", { className: "sm-task-filters", role: "group", "aria-label": "\u4EFB\u52A1\u72B6\u6001\u7B5B\u9009" }, summary.map(([key, label, count]) => /* @__PURE__ */ React.createElement("button", { type: "button", key, className: `sm-task-filter ${taskStatusFilter === key ? "active" : ""}`, "aria-pressed": taskStatusFilter === key, onClick: () => setTaskStatusFilter(key) }, /* @__PURE__ */ React.createElement("span", null, label), /* @__PURE__ */ React.createElement("strong", null, count)))), /* @__PURE__ */ React.createElement("input", { className: "sm-input sm-task-page-search", value: taskQuery, onChange: (event) => setTaskQuery(event.target.value), placeholder: "\u641C\u7D22\u4EFB\u52A1\u3001\u8BF4\u660E\u6216\u8D1F\u8D23\u4EBA\u2026", "aria-label": "\u641C\u7D22\u4EFB\u52A1" })), tasks2.length === 0 || searchedTasks.length === 0 ? emptyState : taskView === "list" ? filteredTasks.length === 0 ? /* @__PURE__ */ React.createElement("div", { className: "sm-task-empty" }, /* @__PURE__ */ React.createElement("div", { className: "sm-task-empty-title" }, "\u8BE5\u72B6\u6001\u4E0B\u6CA1\u6709\u4EFB\u52A1"), /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u5207\u6362\u5230\u201C\u5168\u90E8\u201D\u67E5\u770B\u5176\u4ED6\u4EFB\u52A1\u3002"), /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", onClick: () => setTaskStatusFilter("all") }, "\u67E5\u770B\u5168\u90E8")) : /* @__PURE__ */ React.createElement("div", { className: "sm-task-worklist" }, filteredTasks.map(renderTaskCard)) : /* @__PURE__ */ React.createElement("div", { className: "sm-board", style: visibleColumns.length === 1 ? { gridTemplateColumns: "1fr" } : void 0 }, visibleColumns.map(([status, label]) => {
            const items = searchedTasks.filter((task) => inStatus(task, status));
            return /* @__PURE__ */ React.createElement("div", { className: "sm-column", key: status }, /* @__PURE__ */ React.createElement("div", { className: "sm-column-head" }, /* @__PURE__ */ React.createElement("div", { className: "sm-column-title" }, label), /* @__PURE__ */ React.createElement(Pill, null, items.length)), /* @__PURE__ */ React.createElement("div", { className: "sm-column-list" }, items.map(renderTaskCard), items.length === 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-column-empty" }, "\u6CA1\u6709\u4EFB\u52A1")));
          })));
        };
        const renderDocs = () => {
          const docs2 = snapshot.docs ?? [];
          const docQueryValue = docQuery.trim().toLowerCase();
          const docsWithMeta = docs2.map((doc) => {
            const revisions = (doc.revisions ?? []).slice().sort((left, right) => (right.n ?? 0) - (left.n ?? 0));
            const current = revisions.find((rev) => rev.n === doc.currentRevision) ?? revisions[0] ?? null;
            const kindLabel = current ? current.kind === "text" ? "\u6587\u672C" : current.name || "\u9644\u4EF6" : "\u8D44\u6599";
            return {
              ...doc,
              revisions,
              current,
              kindLabel,
              updatedAt: revisions[0]?.createdAt ?? null,
              revisionCount: revisions.length
            };
          });
          const matchesDocSearch = (doc) => {
            if (!docQueryValue) return true;
            const revisionText = doc.revisions.map((rev) => `${rev.kind === "text" ? "\u6587\u672C" : rev.name || "\u9644\u4EF6"} v${rev.n}`).join(" ");
            return [doc.id, doc.title, doc.kindLabel, revisionText].some((value) => String(value ?? "").toLowerCase().includes(docQueryValue));
          };
          const searchedDocs = docsWithMeta.filter(matchesDocSearch);
          const filteredDocs = searchedDocs.filter((doc) => {
            const status = doc.withdrawnAt ? "withdrawn" : "active";
            return docStatusFilter === "all" || docStatusFilter === status;
          });
          const selectedDoc = filteredDocs.find((doc) => doc.id === selectedDocId) ?? filteredDocs[0] ?? null;
          const activeCount = searchedDocs.filter((doc) => !doc.withdrawnAt).length;
          const withdrawnCount = searchedDocs.length - activeCount;
          const revisionCount = docsWithMeta.reduce((sum, doc) => sum + doc.revisionCount, 0);
          const summary = [
            ["all", "\u5168\u90E8", searchedDocs.length],
            ["active", "\u53EF\u7528", activeCount],
            ["withdrawn", "\u5DF2\u64A4\u56DE", withdrawnCount]
          ];
          const clearDocFilters = () => {
            setDocStatusFilter("all");
            setDocQuery("");
          };
          const publishText = (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            const title = data.get("title");
            const text = data.get("text");
            const docId = data.get("docId") || void 0;
            const existing = docs2.find((doc) => doc.id === docId);
            void run("\u53D1\u5E03\u6587\u672C", async () => {
              await command("doc.publishText", { docId, title, text, revision: existing?.currentRevision }, {});
              form.reset();
              setShowDocPublish(false);
            });
          };
          const publishFile = (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            const file = data.get("file");
            const title = data.get("title") || file?.name;
            const docId = data.get("docId") || void 0;
            if (!file || !file.size) {
              setToast({ kind: "error", text: "\u8BF7\u9009\u62E9\u6587\u4EF6\u3002" });
              return;
            }
            const existing = docs2.find((doc) => doc.id === docId);
            const uploadId = uid("upl");
            const operationId = uid("op");
            void run("\u4E0A\u4F20\u6587\u4EF6", async () => {
              const upload = await fetch(`${apiBase()}/uploads/${uploadId}`, {
                method: "PUT",
                credentials: "same-origin",
                headers: {
                  "content-type": file.type || "application/octet-stream",
                  "x-file-name": encodeURIComponent(file.name),
                  "x-matrix-operation-id": operationId,
                  "x-matrix-matrix-id": matrix.id
                },
                body: file
              });
              const uploaded = await upload.json();
              if (!upload.ok || !uploaded.ok) throw new Error(uploaded?.error?.message ?? "\u4E0A\u4F20\u5931\u8D25");
              await command("doc.publishAttachment", { uploadId, title, docId, revision: existing?.currentRevision }, {});
              form.reset();
              setShowDocPublish(false);
            });
          };
          const renderDocRevision = (doc, rev) => {
            const denied = !!(rev.withdrawnAt || doc.withdrawnAt);
            return /* @__PURE__ */ React.createElement("div", { className: `sm-doc-rev ${denied ? "is-withdrawn" : ""}`, key: rev.n }, /* @__PURE__ */ React.createElement("div", { className: "sm-doc-rev-main" }, /* @__PURE__ */ React.createElement("span", { className: "sm-doc-version" }, "v", rev.n), /* @__PURE__ */ React.createElement("span", { className: "sm-doc-rev-copy" }, rev.kind === "text" ? "\u6587\u672C" : rev.name || "\u9644\u4EF6", " \xB7 ", rev.bytes ?? 0, " \u5B57\u8282", rev.createdAt ? ` \xB7 ${fmtTime(rev.createdAt)}` : "", denied ? " \xB7 \u5DF2\u64A4\u56DE" : "")), /* @__PURE__ */ React.createElement("div", { className: "sm-doc-rev-actions" }, /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", disabled: denied, onClick: () => void viewDoc(doc.id, rev.n) }, "\u67E5\u770B"), rev.kind === "attachment" && !denied && /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", onClick: () => window.open(`${apiBase()}/docs/${encodeURIComponent(doc.id)}/revisions/${rev.n}/file`, "_blank", "noopener") }, "\u4E0B\u8F7D"), !denied && /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", disabled: !!busy, onClick: () => doCommand("\u64A4\u56DE\u4FEE\u8BA2", "doc.withdraw", { docId: doc.id, revision: rev.n }, {}) }, "\u64A4\u56DE\u6B64\u4FEE\u8BA2")));
          };
          return /* @__PURE__ */ React.createElement("div", { className: "sm-shell", style: { gap: 12 } }, /* @__PURE__ */ React.createElement("div", { className: "sm-doc-toolbar" }, /* @__PURE__ */ React.createElement("div", { className: "sm-doc-toolbar-copy" }, /* @__PURE__ */ React.createElement("div", { className: "sm-eyebrow" }, "SESSION MATRIX / \u8D44\u6599"), /* @__PURE__ */ React.createElement("div", { className: "sm-doc-toolbar-title" }, "\u8D44\u6599\u4E2D\u5FC3"), /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u8D44\u6599\u6309\u4FEE\u8BA2\u56FA\u5B9A\uFF1B\u6D88\u606F\u5F15\u7528\u5177\u4F53\u7248\u672C\u3002\u64A4\u56DE\u4E0D\u4F1A\u5220\u9664\u5DF2\u7ECF\u8FDB\u5165\u4F1A\u8BDD\u7684\u5185\u5BB9\u3002")), /* @__PURE__ */ React.createElement("div", { className: "sm-doc-toolbar-actions" }, /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn primary", onClick: () => setShowDocPublish((value) => !value) }, showDocPublish ? "\u6536\u8D77\u53D1\u5E03" : "\u53D1\u5E03\u8D44\u6599"))), showDocPublish && /* @__PURE__ */ React.createElement("section", { className: "sm-panel sm-doc-publish-panel" }, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-head" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("div", { className: "sm-panel-title" }, "\u53D1\u5E03\u8D44\u6599"), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-sub" }, "\u53D1\u5E03\u6587\u672C\u4FEE\u8BA2\u6216\u4E0A\u4F20\u9644\u4EF6\uFF1B\u53EF\u4EE5\u9009\u62E9\u8FFD\u52A0\u5230\u5DF2\u6709\u8D44\u6599\u3002")), /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", onClick: () => setShowDocPublish(false) }, "\u6536\u8D77")), /* @__PURE__ */ React.createElement("div", { className: "sm-panel-body" }, /* @__PURE__ */ React.createElement("div", { className: "sm-doc-publish-tabs", role: "group", "aria-label": "\u53D1\u5E03\u8D44\u6599\u7C7B\u578B" }, /* @__PURE__ */ React.createElement("button", { type: "button", className: docPublishMode === "text" ? "active" : "", "aria-pressed": docPublishMode === "text", onClick: () => setDocPublishMode("text") }, "\u53D1\u5E03\u5171\u4EAB\u6587\u672C"), /* @__PURE__ */ React.createElement("button", { type: "button", className: docPublishMode === "file" ? "active" : "", "aria-pressed": docPublishMode === "file", onClick: () => setDocPublishMode("file") }, "\u4E0A\u4F20\u6587\u4EF6")), docPublishMode === "text" ? /* @__PURE__ */ React.createElement("form", { className: "sm-form", onSubmit: publishText }, /* @__PURE__ */ React.createElement("div", { className: "sm-doc-publish-grid" }, /* @__PURE__ */ React.createElement(Field, { label: "\u6807\u9898" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "title", required: true, maxLength: 200, placeholder: "\u8D44\u6599\u6807\u9898" })), /* @__PURE__ */ React.createElement(Field, { label: "\u8FFD\u52A0\u5230\u5DF2\u6709\u8D44\u6599\uFF08\u53EF\u9009\uFF09" }, /* @__PURE__ */ React.createElement("select", { className: "sm-select", name: "docId" }, /* @__PURE__ */ React.createElement("option", { value: "" }, "\u65B0\u5EFA\u8D44\u6599"), docs2.filter((doc) => !doc.withdrawnAt).map((doc) => /* @__PURE__ */ React.createElement("option", { key: doc.id, value: doc.id }, doc.title))))), /* @__PURE__ */ React.createElement(Field, { label: "\u6B63\u6587" }, /* @__PURE__ */ React.createElement("textarea", { className: "sm-textarea", name: "text", required: true, rows: 6, maxLength: 262144 })), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "submit", disabled: busy }, "\u53D1\u5E03\u6587\u672C\u4FEE\u8BA2"), /* @__PURE__ */ React.createElement("span", { className: "sm-hint" }, "\u65B0\u7248\u672C\u4F1A\u751F\u6210\u72EC\u7ACB\u4FEE\u8BA2\uFF0C\u65E7\u4FEE\u8BA2\u4ECD\u53EF\u67E5\u9605\u3002"))) : /* @__PURE__ */ React.createElement("form", { className: "sm-form", onSubmit: publishFile }, /* @__PURE__ */ React.createElement("div", { className: "sm-doc-publish-grid" }, /* @__PURE__ */ React.createElement(Field, { label: "\u6587\u4EF6" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", type: "file", name: "file", required: true })), /* @__PURE__ */ React.createElement(Field, { label: "\u6807\u9898" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "title", maxLength: 200, placeholder: "\u9ED8\u8BA4\u4F7F\u7528\u6587\u4EF6\u540D" })), /* @__PURE__ */ React.createElement(Field, { label: "\u8FFD\u52A0\u5230\uFF08\u53EF\u9009\uFF09" }, /* @__PURE__ */ React.createElement("select", { className: "sm-select", name: "docId" }, /* @__PURE__ */ React.createElement("option", { value: "" }, "\u65B0\u5EFA\u8D44\u6599"), docs2.filter((doc) => !doc.withdrawnAt).map((doc) => /* @__PURE__ */ React.createElement("option", { key: doc.id, value: doc.id }, doc.title))))), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "submit", disabled: busy }, "\u4E0A\u4F20\u5E76\u53D1\u5E03"), /* @__PURE__ */ React.createElement("span", { className: "sm-hint" }, "\u9644\u4EF6\u4F1A\u4EE5\u5F53\u524D\u4E0A\u4F20\u6587\u4EF6\u53D1\u5E03\u4E3A\u72EC\u7ACB\u4FEE\u8BA2\u3002"))))), /* @__PURE__ */ React.createElement("div", { className: "sm-doc-controls" }, /* @__PURE__ */ React.createElement("div", { className: "sm-doc-filters", role: "group", "aria-label": "\u8D44\u6599\u72B6\u6001\u7B5B\u9009" }, summary.map(([key, label, count]) => /* @__PURE__ */ React.createElement("button", { type: "button", key, className: `sm-doc-filter ${docStatusFilter === key ? "active" : ""}`, "aria-pressed": docStatusFilter === key, onClick: () => setDocStatusFilter(key) }, /* @__PURE__ */ React.createElement("span", null, label), /* @__PURE__ */ React.createElement("strong", null, count)))), /* @__PURE__ */ React.createElement("input", { className: "sm-input sm-doc-search", value: docQuery, onChange: (event) => setDocQuery(event.target.value), placeholder: "\u641C\u7D22\u8D44\u6599\u6807\u9898\u3001\u4FEE\u8BA2\u6216\u9644\u4EF6\u540D\u2026", "aria-label": "\u641C\u7D22\u8D44\u6599" })), docs2.length === 0 ? /* @__PURE__ */ React.createElement("div", { className: "sm-doc-empty" }, /* @__PURE__ */ React.createElement("div", { className: "sm-doc-empty-title" }, "\u8FD8\u6CA1\u6709\u5171\u4EAB\u8D44\u6599"), /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u53D1\u5E03\u7B2C\u4E00\u4EFD\u5171\u4EAB\u6587\u672C\u6216\u9644\u4EF6\uFF0C\u4E4B\u540E\u53EF\u6309\u4FEE\u8BA2\u56FA\u5B9A\u5F15\u7528\u3002"), /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn primary", onClick: () => setShowDocPublish(true) }, "\u53D1\u5E03\u7B2C\u4E00\u4E2A\u8D44\u6599")) : filteredDocs.length === 0 ? /* @__PURE__ */ React.createElement("div", { className: "sm-doc-empty" }, /* @__PURE__ */ React.createElement("div", { className: "sm-doc-empty-title" }, "\u6CA1\u6709\u7B26\u5408\u6761\u4EF6\u7684\u8D44\u6599"), /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u53EF\u4EE5\u8C03\u6574\u72B6\u6001\u7B5B\u9009\u6216\u641C\u7D22\u5173\u952E\u8BCD\u3002"), /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", onClick: clearDocFilters }, "\u6E05\u9664\u7B5B\u9009")) : /* @__PURE__ */ React.createElement("div", { className: "sm-doc-layout" }, /* @__PURE__ */ React.createElement("section", { className: "sm-card sm-doc-library" }, /* @__PURE__ */ React.createElement("div", { className: "sm-doc-library-head" }, /* @__PURE__ */ React.createElement("div", { className: "sm-card-title" }, "\u5171\u4EAB\u8D44\u6599"), /* @__PURE__ */ React.createElement("span", { className: "sm-subtle" }, "\u663E\u793A ", filteredDocs.length, " / ", searchedDocs.length, " \xB7 \u5171 ", revisionCount, " \u4E2A\u4FEE\u8BA2")), /* @__PURE__ */ React.createElement("div", { className: "sm-doc-list" }, filteredDocs.map((doc) => /* @__PURE__ */ React.createElement("button", { type: "button", key: doc.id, className: `sm-doc-item ${selectedDoc?.id === doc.id ? "active" : ""}`, "aria-pressed": selectedDoc?.id === doc.id, onClick: () => setSelectedDocId(doc.id) }, /* @__PURE__ */ React.createElement("span", { className: `sm-doc-icon ${doc.withdrawnAt ? "withdrawn" : ""}` }, doc.current?.kind === "attachment" ? "\u9644" : "\u6587"), /* @__PURE__ */ React.createElement("span", { className: "sm-doc-item-main" }, /* @__PURE__ */ React.createElement("span", { className: "sm-doc-item-title" }, doc.title), /* @__PURE__ */ React.createElement("span", { className: "sm-doc-item-meta" }, "\u5F53\u524D v", doc.currentRevision, " \xB7 ", doc.kindLabel, " \xB7 ", doc.revisionCount, " \u4E2A\u4FEE\u8BA2"), /* @__PURE__ */ React.createElement("span", { className: "sm-doc-item-meta" }, doc.updatedAt ? `\u66F4\u65B0 ${fmtTime(doc.updatedAt)}` : "\u65E0\u66F4\u65B0\u65F6\u95F4")), doc.withdrawnAt && /* @__PURE__ */ React.createElement(Pill, { tone: "neutral" }, "\u5DF2\u64A4\u56DE"))))), /* @__PURE__ */ React.createElement("section", { className: "sm-card sm-doc-detail" }, !selectedDoc ? /* @__PURE__ */ React.createElement("div", { className: "sm-empty" }, "\u9009\u62E9\u5DE6\u4FA7\u8D44\u6599\u67E5\u770B\u4FEE\u8BA2\u5386\u53F2\u3002") : /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("div", { className: "sm-doc-detail-head" }, /* @__PURE__ */ React.createElement("div", { className: "sm-doc-detail-title-wrap" }, /* @__PURE__ */ React.createElement("div", { className: "sm-doc-detail-title" }, selectedDoc.title), /* @__PURE__ */ React.createElement("div", { className: "sm-doc-detail-meta" }, /* @__PURE__ */ React.createElement(Pill, { tone: selectedDoc.withdrawnAt ? "neutral" : "good" }, selectedDoc.withdrawnAt ? "\u5DF2\u64A4\u56DE" : "\u53EF\u7528"), /* @__PURE__ */ React.createElement("span", null, "\u5F53\u524D v", selectedDoc.currentRevision), /* @__PURE__ */ React.createElement("span", null, "\xB7 ", selectedDoc.kindLabel), /* @__PURE__ */ React.createElement("span", null, "\xB7 ", selectedDoc.current?.bytes ?? 0, " \u5B57\u8282"), /* @__PURE__ */ React.createElement("span", null, "\xB7 ", selectedDoc.revisionCount, " \u4E2A\u4FEE\u8BA2"))), /* @__PURE__ */ React.createElement("div", { className: "sm-doc-detail-actions" }, /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", disabled: !!(selectedDoc.withdrawnAt || selectedDoc.current?.withdrawnAt), onClick: () => void viewDoc(selectedDoc.id, selectedDoc.currentRevision) }, "\u67E5\u770B\u5F53\u524D\u4FEE\u8BA2"), !selectedDoc.withdrawnAt && /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn danger", disabled: !!busy, onClick: () => {
            if (window.confirm(`\u64A4\u56DE\u300C${selectedDoc.title}\u300D\uFF1F\u4E4B\u540E\u65E0\u6CD5\u8BFB\u53D6\uFF0C\u4F46\u5DF2\u7ECF\u8FDB\u5165\u4F1A\u8BDD\u7684\u5185\u5BB9\u4E0D\u80FD\u88AB\u6536\u56DE\u3002`)) void doCommand("\u64A4\u56DE\u8D44\u6599", "doc.withdraw", { docId: selectedDoc.id }, {});
          } }, "\u64A4\u56DE\u6587\u6863"))), selectedDoc.withdrawnAt && /* @__PURE__ */ React.createElement("div", { className: "sm-doc-withdrawn-note" }, "\u8BE5\u8D44\u6599\u5DF2\u64A4\u56DE\uFF1B\u5386\u53F2\u4FEE\u8BA2\u4ECD\u4FDD\u7559\u8BB0\u5F55\uFF0C\u4F46\u4E0D\u80FD\u7EE7\u7EED\u8BFB\u53D6\u6216\u65B0\u589E\u4FEE\u8BA2\u3002"), /* @__PURE__ */ React.createElement("div", { className: "sm-doc-revisions-head" }, /* @__PURE__ */ React.createElement("div", { className: "sm-card-title" }, "\u4FEE\u8BA2\u5386\u53F2"), /* @__PURE__ */ React.createElement("span", { className: "sm-subtle" }, "\u6309\u7248\u672C\u5012\u5E8F")), /* @__PURE__ */ React.createElement("div", { className: "sm-doc-revisions" }, selectedDoc.revisions.map((rev) => renderDocRevision(selectedDoc, rev)))))));
        };
        const renderModal = () => {
          if (!modal) return null;
          if (modal.type === "config-reset") {
            return /* @__PURE__ */ React.createElement(Modal, { title: "\u6062\u590D\u5F53\u524D\u56E2\u4F53\u9ED8\u8BA4\u914D\u7F6E", onClose: closeModal }, /* @__PURE__ */ React.createElement("p", { className: "sm-hint" }, "\u8FD9\u4F1A\u628A\u5F53\u524D\u56E2\u4F53\u7684\u81EA\u52A8\u9886\u53D6\u3001\u81EA\u52A8\u8BC4\u5BA1\u3001\u5E76\u53D1\u3001\u961F\u5217\u3001\u6D88\u606F\u3001\u8D44\u6599\u3001\u9644\u4EF6\u548C\u8D85\u65F6\u53C2\u6570\u6062\u590D\u4E3A\u9ED8\u8BA4\u503C\u3002\u5DF2\u7ECF\u521B\u5EFA\u7684\u81EA\u52A8\u94FE\u4ECD\u4FDD\u7559\u521B\u5EFA\u65F6\u7684\u8DF3\u6570/\u6D88\u606F/\u8F6E\u6B21/\u7A97\u53E3\u9884\u7B97\u3002"), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn danger", type: "button", disabled: busy, onClick: () => {
              void resetConfig();
            } }, busy === "\u6062\u590D\u9ED8\u8BA4\u914D\u7F6E" ? "\u6062\u590D\u4E2D\u2026" : "\u6062\u590D\u9ED8\u8BA4"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", disabled: busy, onClick: closeModal }, "\u53D6\u6D88")));
          }
          if (modal.type === "supersede") {
            const task = tasks.find((item) => item.id === modal.taskId);
            if (!task) return null;
            const candidates = tasks.filter((item) => item.id !== task.id);
            return /* @__PURE__ */ React.createElement(Modal, { title: `\u6807\u8BB0\u88AB\u53D6\u4EE3\uFF1A${task.title}`, onClose: closeModal }, /* @__PURE__ */ React.createElement("p", { className: "sm-hint" }, "\u201C\u88AB\u53D6\u4EE3\u201D\u662F\u7EC8\u6001\uFF1A\u4E0D\u8BA1\u5165\u5728\u529E\u5DE5\u4F5C\u3001\u4E0D\u963B\u585E\u81EA\u52A8\u9886\u53D6\u3001\u4F9D\u8D56\u6309\u5DF2\u4E86\u7ED3\u5904\u7406\uFF1B\u4E0D\u4F1A\u4EE3\u66FF\u8BC4\u5BA1\u5E2D/owner \u9A8C\u6536\u3002\u8BF7\u586B\u5199\u53EF\u590D\u6838\u7684\u539F\u56E0\uFF0C\u53EF\u9009\u5173\u8054\u66FF\u4EE3\u4EFB\u52A1\u3002"), /* @__PURE__ */ React.createElement("form", { className: "sm-form", onSubmit: (event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const reason = String(data.get("reason") ?? "");
              const replacedBy = String(data.get("replacedBy") ?? "");
              void run("\u6807\u8BB0\u88AB\u53D6\u4EE3", async () => {
                await command("task.supersede", {
                  taskId: task.id,
                  reason,
                  ...replacedBy ? { replacedBy } : {},
                  version: task.version
                }, { matrixRevision: matrix.revision });
                closeModal();
              });
            } }, /* @__PURE__ */ React.createElement(Field, { label: "\u88AB\u53D6\u4EE3\u539F\u56E0\uFF08\u5FC5\u586B\uFF09", hint: "\u4F8B\u5982\uFF1A\u5DF2\u88AB\u540E\u7EED\u4EFB\u52A1\u8986\u76D6\uFF0C\u4E14\u5BF9\u5E94\u4EE3\u7801/\u6D4B\u8BD5\u5DF2\u9A8C\u8BC1\u3002" }, /* @__PURE__ */ React.createElement("textarea", { className: "sm-textarea", name: "reason", required: true, rows: 3, maxLength: 1e3 })), /* @__PURE__ */ React.createElement(Field, { label: "\u66FF\u4EE3\u4EFB\u52A1\uFF08\u53EF\u9009\uFF09", hint: "\u53EA\u8BB0\u5F55\u5F53\u524D\u56E2\u4F53\u4E2D\u7684\u4EFB\u52A1\uFF1B\u4E0D\u4F1A\u5220\u9664\u3001\u6539\u5199\u6216\u9A8C\u6536\u4EFB\u4F55\u4EFB\u52A1\u3002" }, /* @__PURE__ */ React.createElement("select", { className: "sm-select", name: "replacedBy" }, /* @__PURE__ */ React.createElement("option", { value: "" }, "\u4E0D\u6307\u5B9A"), candidates.map((item) => /* @__PURE__ */ React.createElement("option", { key: item.id, value: item.id }, item.title, "\uFF08", taskLabel(item.status), "\uFF09")))), /* @__PURE__ */ React.createElement("div", { className: "sm-alert" }, "\u4EC5\u5141\u8BB8\u672A\u5B8C\u6210\u7684\u53F6\u5B50\u4EFB\u52A1\u8FDB\u5165\u201C\u88AB\u53D6\u4EE3\u201D\uFF1B\u5DF2\u5B8C\u6210\u3001\u5DF2\u53D6\u6D88\u3001\u5DF2\u9A8C\u6536\u6216\u5DF2\u62C6\u5206\u7684\u7236\u4EFB\u52A1\u4E0D\u80FD\u8FD9\u6837\u5904\u7406\u3002"), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "submit", disabled: busy }, "\u786E\u8BA4\u6807\u8BB0\u88AB\u53D6\u4EE3"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", onClick: closeModal }, "\u53D6\u6D88"))));
          }
          if (modal.type === "timeline") {
            const task = (snapshot.tasks ?? []).find((item) => item.id === modal.taskId);
            if (!task) return null;
            const refs = task.externalRefs ?? [];
            const canonical = (ref) => ({ system: ref.system, sessionId: ref.sessionId, treeId: ref.treeId, taskId: ref.taskId });
            return /* @__PURE__ */ React.createElement(Modal, { title: `\u5173\u8054 DSH Timeline\uFF1A${task.title}`, onClose: closeModal }, /* @__PURE__ */ React.createElement("p", { className: "sm-hint" }, "\u53EA\u4FDD\u5B58\u5F15\u7528\uFF0C\u4E0D\u5199\u5165 Timeline\uFF1B\u6807\u9898\u548C\u72B6\u6001\u7531 Host \u901A\u8FC7\u5F53\u524D\u56E2\u4F53\u5DF2\u7ED1\u5B9A\u4F1A\u8BDD\u7684\u53EA\u8BFB\u6295\u5F71\u56DE\u8BFB\u3002Timeline \u4EFB\u52A1\u5B8C\u6210\u4E0D\u4F1A\u81EA\u52A8\u9A8C\u6536\u6216\u5173\u95ED Matrix \u4EFB\u52A1\u3002"), refs.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-form" }, refs.map((ref, index) => /* @__PURE__ */ React.createElement("div", { className: "sm-row", key: `${ref.sessionId}-${ref.treeId}-${ref.taskId}`, style: { justifyContent: "space-between" } }, /* @__PURE__ */ React.createElement("span", { className: "sm-subtle sm-mono" }, ref.resolved?.status === "resolved" ? `${ref.resolved.treeTitle} / ${ref.resolved.taskTitle} \xB7 ${timelineTaskStatusLabel(ref.resolved.taskStatus)}` : `\u672A\u89E3\u6790\uFF08${externalRefReasonLabel(ref.resolved?.reason)}\uFF09`, " \xB7 ", shortId(ref.sessionId), " / ", ref.treeId, " / ", ref.taskId), /* @__PURE__ */ React.createElement("button", { type: "button", className: "sm-btn", disabled: busy, onClick: () => {
              void run("\u79FB\u9664 Timeline \u5173\u8054", async () => {
                await command("task.setExternalRefs", {
                  taskId: task.id,
                  version: task.version,
                  externalRefs: refs.filter((_, itemIndex) => itemIndex !== index).map(canonical)
                }, {});
                closeModal();
              });
            } }, "\u79FB\u9664")))), refs.length >= 8 ? /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u6BCF\u4E2A\u4EFB\u52A1\u6700\u591A\u4FDD\u7559 8 \u4E2A\u5916\u90E8\u5F15\u7528\u3002") : /* @__PURE__ */ React.createElement("form", { className: "sm-form", onSubmit: (event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const sessionId = String(data.get("sessionId") ?? "");
              const treeId = String(data.get("treeId") ?? "").trim();
              const timelineTaskId = String(data.get("taskId") ?? "").trim();
              if (!sessionId || !treeId || !timelineTaskId) {
                setToast({ kind: "error", text: "\u8BF7\u9009\u62E9\u5DF2\u7ED1\u5B9A\u4F1A\u8BDD\uFF0C\u5E76\u586B\u5199 Timeline \u4EFB\u52A1\u6811\u4E0E\u4EFB\u52A1 ID\u3002" });
                return;
              }
              void run("\u5173\u8054 Timeline", async () => {
                await command("task.setExternalRefs", {
                  taskId: task.id,
                  version: task.version,
                  externalRefs: [...refs.map(canonical), { system: "dsh-timeline", sessionId, treeId, taskId: timelineTaskId }]
                }, {});
                closeModal();
              });
            } }, /* @__PURE__ */ React.createElement(Field, { label: "\u5F15\u7528\u4F1A\u8BDD\uFF08\u5F53\u524D\u56E2\u4F53\u5DF2\u7ED1\u5B9A\u5E2D\u4F4D\uFF09", hint: "Host \u53EA\u8BFB\u53D6\u8BE5\u4F1A\u8BDD\u7684 DSH Timeline \u6295\u5F71\uFF0C\u4E0D\u6FC0\u6D3B\u3001\u4E0D\u6062\u590D\u3001\u4E0D\u4FEE\u6539\u4F1A\u8BDD\u3002" }, /* @__PURE__ */ React.createElement("select", { className: "sm-select", name: "sessionId", required: true, disabled: boundSeats.length === 0 }, boundSeats.length === 0 && /* @__PURE__ */ React.createElement("option", { value: "" }, "\u5F53\u524D\u56E2\u4F53\u6CA1\u6709\u5DF2\u7ED1\u5B9A\u5E2D\u4F4D"), boundSeats.map((seat) => /* @__PURE__ */ React.createElement("option", { key: seat.id, value: seat.binding.sessionId }, seat.label, " \xB7 ", shortId(seat.binding.sessionId))))), /* @__PURE__ */ React.createElement(Field, { label: "Timeline \u4EFB\u52A1\u6811 ID", hint: "\u53EF\u5728 DSH Timeline \u4EFB\u52A1\u6811\u83DC\u5355\u6216\u5BFC\u51FA\u6587\u4EF6\u4E2D\u67E5\u770B\uFF1B\u53EA\u4F5C\u4E3A\u5F15\u7528\u6807\u8BC6\u4FDD\u5B58\u3002" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input sm-mono", name: "treeId", required: true, maxLength: 80, placeholder: "tree-\u2026" })), /* @__PURE__ */ React.createElement(Field, { label: "Timeline \u4EFB\u52A1 ID", hint: "\u4EFB\u52A1\u6811\u5185\u7684\u4EFB\u52A1 ID\uFF1B\u540C\u4E00 Timeline \u4EFB\u52A1\u53EA\u80FD\u5173\u8054\u4E00\u4E2A Matrix \u4EFB\u52A1\u3002" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input sm-mono", name: "taskId", required: true, maxLength: 80, placeholder: "task-id" })), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "submit", disabled: busy || boundSeats.length === 0 }, "\u6DFB\u52A0\u5173\u8054"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", onClick: closeModal }, "\u5173\u95ED"))));
          }
          if (modal.type === "persona") {
            const seat = seats.find((item) => item.id === modal.seatId);
            if (!seat) return null;
            return /* @__PURE__ */ React.createElement(Modal, { title: `\u7F16\u8F91\u4EBA\u8BBE\uFF1A${seat.label}`, onClose: closeModal }, /* @__PURE__ */ React.createElement("p", { className: "sm-hint" }, seat.binding ? "\u4F1A\u5411\u8FD9\u4E2A\u5DF2\u7ED1\u5B9A\u4F1A\u8BDD\u8FFD\u52A0\u4E00\u6761 matrix-persona developer message\uFF0C\u5E76\u66F4\u65B0\u5E2D\u4F4D\u5143\u6570\u636E\uFF1B\u4E0D\u4F1A\u521B\u5EFA\u3001\u91CD\u5EFA\u6216\u91CD\u542F\u4F1A\u8BDD\u3002" : "\u8BE5\u5E2D\u4F4D\u5C1A\u672A\u7ED1\u5B9A\uFF0C\u53EA\u66F4\u65B0\u5E2D\u4F4D\u5143\u6570\u636E\uFF1B\u4E4B\u540E\u7ED1\u5B9A\u4F1A\u8BDD\u65F6\u4E0D\u4F1A\u81EA\u52A8\u8865\u5199\u5386\u53F2\u3002"), /* @__PURE__ */ React.createElement("form", { className: "sm-form", onSubmit: (event) => {
              event.preventDefault();
              const persona = String(new FormData(event.currentTarget).get("persona") ?? "");
              void run("\u7F16\u8F91\u4EBA\u8BBE", async () => {
                await command("seat.persona", { seatId: seat.id, persona }, {
                  matrixRevision: matrix.revision,
                  bindingEpoch: seat.bindingEpoch
                });
                closeModal();
              });
            } }, /* @__PURE__ */ React.createElement(Field, { label: "\u9884\u8BBE\u4EBA\u8BBE", hint: "\u5FC5\u987B\u975E\u7A7A\uFF0C\u6700\u591A 8000 \u5B57\u7B26\u3002" }, /* @__PURE__ */ React.createElement("textarea", { className: "sm-textarea", name: "persona", required: true, rows: 6, maxLength: 8e3, defaultValue: seat.persona ?? "" })), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "submit", disabled: busy }, "\u4FDD\u5B58\u4EBA\u8BBE"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", onClick: closeModal }, "\u53D6\u6D88"))));
          }
          if (modal.type === "group-create" || modal.type === "group-edit") {
            const editing = modal.type === "group-edit";
            const group = editing ? groups.find((item) => item.id === modal.groupId) ?? currentGroup : null;
            if (editing && !group) return null;
            return /* @__PURE__ */ React.createElement(Modal, { title: editing ? `\u7F16\u8F91\u56E2\u4F53\uFF1A${group.name}` : "\u65B0\u5EFA\u9879\u76EE\u56E2\u4F53", onClose: closeModal }, /* @__PURE__ */ React.createElement("p", { className: "sm-hint" }, editing ? "\u6BCF\u4E2A\u56E2\u4F53\u53EA\u5904\u7406\u4E00\u4E2A\u9879\u76EE\u3002\u4FEE\u6539\u9879\u76EE\u76EE\u5F55\u65F6\uFF0C\u5F53\u524D\u56E2\u4F53\u7684\u6D3B\u52A8\u5E2D\u4F4D\u4F1A\u8BDD\u5FC5\u987B\u5168\u90E8\u4F4D\u4E8E\u65B0\u76EE\u5F55\u5185\u3002" : "\u65B0\u56E2\u4F53\u4F7F\u7528\u72EC\u7ACB\u9879\u76EE\u76EE\u5F55\u3001\u72EC\u7ACB\u4F1A\u8BDD\u3001\u72EC\u7ACB\u4EFB\u52A1\u548C\u8D44\u6599\u3002\u521B\u5EFA\u540E\u53EF\u5206\u522B\u7ED1\u5B9A\u8BE5\u76EE\u5F55\u4E0B\u7684\u666E\u901A\u4F1A\u8BDD\u3002"), /* @__PURE__ */ React.createElement("form", { className: "sm-form", onSubmit: (event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              if (editing) {
                void run("\u4FDD\u5B58\u56E2\u4F53", async () => {
                  await command("group.update", {
                    groupId: group.id,
                    name: data.get("name"),
                    projectPath: data.get("projectPath")
                  }, {});
                  closeModal();
                });
                return;
              }
              const seatText = String(data.get("seatLabels") ?? "").trim();
              const seatLabels = seatText ? seatText.split(/[,，]/).map((item) => item.trim()).filter(Boolean) : [];
              void run("\u65B0\u5EFA\u56E2\u4F53", async () => {
                await createGroup({
                  name: data.get("name"),
                  projectPath: data.get("projectPath"),
                  seatLabels,
                  primaryLabel: seatLabels.length ? data.get("primaryLabel") || null : null,
                  reviewerLabel: seatLabels.length ? data.get("reviewerLabel") || null : null
                });
                closeModal();
              });
            } }, /* @__PURE__ */ React.createElement(Field, { label: "\u56E2\u4F53\u540D\u79F0" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "name", required: true, maxLength: 120, defaultValue: editing ? group.name : "", placeholder: "\u4F8B\u5982\uFF1AAdmin-OS \u9879\u76EE\u7EC4" })), /* @__PURE__ */ React.createElement(Field, { label: "\u9879\u76EE\u76EE\u5F55", hint: "\u5FC5\u987B\u662F\u4E00\u4E2A\u5DF2\u5B58\u5728\u7684\u7EDD\u5BF9\u76EE\u5F55\uFF1B\u8BE5\u56E2\u4F53\u7684\u5E2D\u4F4D\u53EA\u80FD\u7ED1\u5B9A\u6B64\u76EE\u5F55\u4E0B\u7684\u666E\u901A\u4F1A\u8BDD\u3002" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input sm-mono", name: "projectPath", required: true, maxLength: 500, defaultValue: editing ? group.projectPath ?? "" : modal.projectPath ?? "", placeholder: "/home/llama/admin-os" })), !editing && /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement(Field, { label: "\u521D\u59CB\u5E2D\u4F4D\uFF08\u9017\u53F7\u5206\u9694\uFF0C\u53EF\u7559\u7A7A\uFF09", hint: "\u9ED8\u8BA4\u521B\u5EFA\u4E3B\u63A7\u3001\u524D\u7AEF\u3001\u540E\u7AEF\u3001\u5BA1\u67E5\uFF1B\u7559\u7A7A\u5219\u7A0D\u540E\u5728\u5173\u7CFB\u9875\u9010\u4E2A\u589E\u52A0\u3002" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "seatLabels", defaultValue: "\u4E3B\u63A7,\u524D\u7AEF,\u540E\u7AEF,\u5BA1\u67E5", maxLength: 400 })), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("div", { style: { flex: 1 } }, /* @__PURE__ */ React.createElement(Field, { label: "\u4E3B\u63A7\u5E2D\u4F4D\u6807\u7B7E" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "primaryLabel", defaultValue: "\u4E3B\u63A7", maxLength: 80 }))), /* @__PURE__ */ React.createElement("div", { style: { flex: 1 } }, /* @__PURE__ */ React.createElement(Field, { label: "\u8BC4\u5BA1\u5E2D\u6807\u7B7E" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "reviewerLabel", defaultValue: "\u5BA1\u67E5", maxLength: 80 }))))), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "submit", disabled: busy }, busy ? "\u5904\u7406\u4E2D\u2026" : editing ? "\u4FDD\u5B58\u56E2\u4F53" : "\u65B0\u5EFA\u56E2\u4F53"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", onClick: closeModal }, "\u53D6\u6D88"))), editing && /* @__PURE__ */ React.createElement("div", { className: "sm-row", style: { justifyContent: "space-between", marginTop: 8 } }, /* @__PURE__ */ React.createElement("span", { className: "sm-subtle" }, "\u5F52\u6863\u4F1A\u4FDD\u7559\u4EFB\u52A1\u548C\u8D44\u6599\uFF0C\u5E76\u8BA9\u8BE5\u56E2\u4F53\u8FDB\u5165\u53EA\u8BFB\u3002"), !group.archivedAt ? /* @__PURE__ */ React.createElement("button", { className: "sm-btn danger", disabled: busy, onClick: () => {
              if (!window.confirm(`\u5F52\u6863\u56E2\u4F53\u300C${group.name}\u300D\uFF1F\u5F52\u6863\u540E\u53EA\u8BFB\uFF0C\u4EFB\u52A1\u548C\u8D44\u6599\u4F1A\u4FDD\u7559\u3002`)) return;
              void run("\u5F52\u6863\u56E2\u4F53", async () => {
                await command("group.archive", { groupId: group.id }, {});
                closeModal();
              });
            } }, "\u5F52\u6863\u56E2\u4F53") : /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", disabled: busy, onClick: () => {
              void run("\u6062\u590D\u56E2\u4F53", async () => {
                await command("group.restore", { groupId: group.id }, {});
                closeModal();
              });
            } }, "\u6062\u590D\u56E2\u4F53")));
          }
          if (modal.type === "bind") {
            const seat = seats.find((item) => item.id === modal.seatId);
            const boundIds = new Set(boundSeats.map((item) => item.binding?.sessionId).filter(Boolean));
            const candidates = candidateSessions.filter((item) => !item.parentSessionId && !item.origin && !boundIds.has(item.sessionId));
            return /* @__PURE__ */ React.createElement(Modal, { title: `${seat?.binding ? "\u6362\u7ED1" : "\u7ED1\u5B9A"}\uFF1A${seat?.label ?? ""}`, onClose: closeModal }, /* @__PURE__ */ React.createElement("p", { className: "sm-hint" }, "\u8FD9\u91CC\u53EA\u7ED1\u5B9A\u5DF2\u6709\u666E\u901A\u4F1A\u8BDD\uFF0C\u4E0D\u521B\u5EFA\u4F1A\u8BDD\uFF0C\u4E5F\u4E0D\u4F1A\u5524\u9192\u4F1A\u8BDD\u3002\u6362\u7ED1\u4E0D\u4F1A\u628A\u65E7\u5F85\u53D1\u6D88\u606F\u8F6C\u7ED9\u65B0\u4F1A\u8BDD\u3002"), candidates.length === 0 && /* @__PURE__ */ React.createElement("div", { className: "sm-alert" }, "\u6CA1\u6709\u53EF\u7ED1\u5B9A\u7684\u666E\u901A\u4F1A\u8BDD\u3002\u8BF7\u5148\u5728 DSH \u4E2D\u521B\u5EFA\u4E00\u4E2A\u666E\u901A\u4F1A\u8BDD\uFF0C\u518D\u56DE\u5230\u8FD9\u91CC\u6309 ID \u7ED1\u5B9A\u3002"), /* @__PURE__ */ React.createElement("form", { className: "sm-form", onSubmit: (event) => {
              event.preventDefault();
              const sessionId = new FormData(event.currentTarget).get("sessionId");
              void run(seat?.binding ? "\u6362\u7ED1" : "\u7ED1\u5B9A", async () => {
                await command(seat?.binding ? "binding.rebind" : "binding.bind", { seatId: seat.id, sessionId }, { matrixRevision: matrix.revision, bindingEpoch: seat.bindingEpoch });
                closeModal();
              });
            } }, /* @__PURE__ */ React.createElement(Field, { label: "\u4F1A\u8BDD ID", hint: candidates.length ? `\u4F8B\u5982 ${candidates[0].sessionId}` : void 0 }, /* @__PURE__ */ React.createElement("input", { className: "sm-input sm-mono", name: "sessionId", required: true, list: "sm-session-candidates", placeholder: "\u7C98\u8D34\u5DF2\u6709\u666E\u901A\u4F1A\u8BDD\u7684\u5B8C\u6574 ID" })), /* @__PURE__ */ React.createElement("datalist", { id: "sm-session-candidates" }, candidates.map((candidate) => /* @__PURE__ */ React.createElement("option", { key: candidate.sessionId, value: candidate.sessionId }))), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "submit", disabled: busy }, busy ? "\u5904\u7406\u4E2D\u2026" : seat?.binding ? "\u786E\u8BA4\u6362\u7ED1" : "\u7ED1\u5B9A"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", onClick: closeModal }, "\u53D6\u6D88"))));
          }
          if (modal.type === "send") {
            const seat = seats.find((item) => item.id === modal.seatId);
            return /* @__PURE__ */ React.createElement(Modal, { title: `\u5411\u300C${seat?.label ?? ""}\u300D\u53D1\u9001\u4EBA\u5DE5\u6D88\u606F`, onClose: closeModal }, /* @__PURE__ */ React.createElement("p", { className: "sm-hint" }, "\u8FD9\u662F\u4EBA\u5DE5\u901A\u8FC7 Matrix \u53D1\u51FA\u7684\u6D88\u606F\uFF0C\u4F1A\u5524\u9192\u4F11\u7720\u4F1A\u8BDD\uFF1B\u6765\u6E90\u4E0D\u4F1A\u4F2A\u88C5\u6210\u81EA\u52A8\u6D88\u606F\u3002"), /* @__PURE__ */ React.createElement("form", { className: "sm-form", onSubmit: (event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const text = form.get("text");
              const taskId = form.get("taskId") || void 0;
              const docId = form.get("docId") || void 0;
              const doc = (snapshot.docs ?? []).find((item) => item.id === docId);
              const docRefs = doc ? [{ docId: doc.id, revision: doc.currentRevision }] : [];
              void run("\u53D1\u9001\u6D88\u606F", async () => {
                await command("message.send", { seatId: seat.id, text, taskId, docRefs }, { controlEpoch: matrix.controlEpoch, bindingEpoch: seat.bindingEpoch });
                closeModal();
              });
            } }, /* @__PURE__ */ React.createElement(Field, { label: "\u6D88\u606F" }, /* @__PURE__ */ React.createElement("textarea", { className: "sm-textarea", name: "text", required: true, rows: 4, maxLength: 16e3 })), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("div", { style: { flex: 1 } }, /* @__PURE__ */ React.createElement(Field, { label: "\u5173\u8054\u4EFB\u52A1\uFF08\u53EF\u9009\uFF09" }, /* @__PURE__ */ React.createElement("select", { className: "sm-select", name: "taskId" }, /* @__PURE__ */ React.createElement("option", { value: "" }, "\u4E0D\u5173\u8054"), (snapshot.tasks ?? []).filter((task) => !["cancelled", "superseded"].includes(task.status) && !hasChildren(task.id)).map((task) => /* @__PURE__ */ React.createElement("option", { key: task.id, value: task.id }, task.title))))), /* @__PURE__ */ React.createElement("div", { style: { flex: 1 } }, /* @__PURE__ */ React.createElement(Field, { label: "\u5F15\u7528\u8D44\u6599\uFF08\u53EF\u9009\uFF09" }, /* @__PURE__ */ React.createElement("select", { className: "sm-select", name: "docId" }, /* @__PURE__ */ React.createElement("option", { value: "" }, "\u4E0D\u5F15\u7528"), (snapshot.docs ?? []).filter((doc) => !doc.withdrawnAt).map((doc) => /* @__PURE__ */ React.createElement("option", { key: doc.id, value: doc.id }, doc.title, "@v", doc.currentRevision)))))), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "submit", disabled: busy }, "\u53D1\u9001"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", onClick: closeModal }, "\u53D6\u6D88"))));
          }
          if (modal.type === "clear") {
            const seat = seats.find((item) => item.id === modal.seatId);
            const confirmation = modal.confirmation;
            const snap = confirmation?.snapshot ?? {};
            return /* @__PURE__ */ React.createElement(Modal, { title: `\u6E05\u961F\u5E76\u505C\u6B62\uFF1A${seat?.label ?? ""}`, onClose: closeModal }, /* @__PURE__ */ React.createElement("p", { className: "sm-hint" }, "\u786E\u8BA4\u7531\u670D\u52A1\u5668\u7B7E\u53D1\u5E76\u7ED1\u5B9A\u5F53\u524D\u8F6E\u6B21\u3001\u7ED1\u5B9A\u7248\u672C\u4E0E\u961F\u5217\u5FEB\u7167\u3002\u8F6E\u6B21\u3001\u7ED1\u5B9A\u6216\u961F\u5217\u53D8\u5316\u540E\u65E7\u786E\u8BA4\u7ACB\u5373\u5931\u6548\uFF1B\u672C\u6B21\u786E\u8BA4\u53EA\u80FD\u4F7F\u7528\u4E00\u6B21\uFF0C\u4E14\u9650\u65F6\u6709\u6548\u3002"), /* @__PURE__ */ React.createElement("dl", { className: "sm-kv" }, /* @__PURE__ */ React.createElement("dt", null, "\u5F53\u524D\u8F6E\u6B21"), /* @__PURE__ */ React.createElement("dd", null, snap.turn ?? "\u65E0\u6D3B\u52A8\u8F6E\u6B21"), /* @__PURE__ */ React.createElement("dt", null, "DSH \u961F\u5217"), /* @__PURE__ */ React.createElement("dd", null, "\u4E0B\u4E00\u8F6E ", snap.nextTurn ?? 0, " \xB7 \u4E0B\u4E00\u6B65 ", snap.nextStep ?? 0), /* @__PURE__ */ React.createElement("dt", null, "Matrix \u81EA\u52A8\u961F\u5217"), /* @__PURE__ */ React.createElement("dd", null, snap.matrixQueued ?? 0), /* @__PURE__ */ React.createElement("dt", null, "\u786E\u8BA4\u5230\u671F"), /* @__PURE__ */ React.createElement("dd", null, fmtTime(confirmation?.expiresAt))), /* @__PURE__ */ React.createElement("div", { className: "sm-alert" }, "\u8FD9\u4F1A\u4E2D\u6B62\u5F53\u524D\u8F6E\uFF0C\u5E76\u4E22\u5F03\u8BE5\u5E2D\u4F4D\u5F53\u524D\u961F\u5217\u4E2D\u7684\u8F93\u5165\u3002\u666E\u901A\u201C\u505C\u6B62\u5F53\u524D\u8F6E\u201D\u4E0D\u4F1A\u4E22\u5F03\u961F\u5217\u3002"), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn danger", disabled: busy, onClick: () => {
              void run("\u6E05\u961F\u505C\u6B62", async () => {
                await command("runtime.stopAndClear", {
                  seatId: modal.seatId,
                  confirmationId: confirmation.confirmationId
                }, { bindingEpoch: seat?.bindingEpoch });
                closeModal();
              });
            } }, busy === "\u6E05\u961F\u505C\u6B62" ? "\u5904\u7406\u4E2D\u2026" : "\u4F7F\u7528\u6B64\u786E\u8BA4\u6E05\u961F"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", onClick: closeModal }, "\u53D6\u6D88")));
          }
          if (modal.type === "split") {
            const task = (snapshot.tasks ?? []).find((item) => item.id === modal.taskId);
            if (!task) return null;
            const activeSeatId = (task.assignments ?? []).find((assignment) => !assignment.supersededAt)?.seatId;
            const preferredSeatId = activeSeatId ?? task.claimSeatId ?? "";
            const defaultSeatId = boundSeats.some((seat) => seat.id === preferredSeatId) ? preferredSeatId : "";
            return /* @__PURE__ */ React.createElement(
              SplitTaskModal,
              {
                task,
                boundSeats,
                defaultSeatId,
                busy,
                onClose: closeModal,
                onSubmit: (subtasks) => {
                  void run("\u62C6\u5206\u4EFB\u52A1", async () => {
                    const body = await command("task.split", { taskId: task.id, subtasks, version: task.version }, { taskVersion: task.version });
                    const result = body?.result ?? {};
                    const warnings = [];
                    if (result.supersededAssignments?.length) warnings.push(`\u539F\u6709 ${result.supersededAssignments.length} \u6761\u5206\u6D3E\u5DF2\u88AB\u66FF\u6362`);
                    if (result.uncancelledMessages?.length) warnings.push(`${result.uncancelledMessages.length} \u6761\u5DF2\u53D1\u51FA\u7684\u539F\u5206\u6D3E\u6D88\u606F\u65E0\u6CD5\u64A4\u56DE\uFF0C\u539F\u8D1F\u8D23\u4EBA\u9700\u505C\u6B62\u5904\u7406\u7236\u4EFB\u52A1`);
                    closeModal();
                    setToast({
                      kind: result.uncancelledMessages?.length ? "error" : "success",
                      text: `\u5DF2\u62C6\u5206\u4E3A ${result.subtasks?.length ?? subtasks.length} \u4E2A\u5B50\u4EFB\u52A1${warnings.length ? `\uFF1B${warnings.join("\uFF1B")}` : ""}`
                    });
                  });
                }
              }
            );
          }
          if (modal.type === "role") {
            const task = (snapshot.tasks ?? []).find((item) => item.id === modal.taskId);
            if (!task) return null;
            return /* @__PURE__ */ React.createElement(Modal, { title: `\u8BBE\u7F6E\u8D1F\u8D23\u804C\u52A1\uFF1A${task.title}`, onClose: closeModal }, /* @__PURE__ */ React.createElement("p", { className: "sm-hint" }, "\u7559\u7A7A\u8868\u793A\u4E0D\u9650\u804C\u52A1\u3002\u6210\u5458\u53EA\u80FD\u9886\u53D6\u4E0E\u8BE5\u804C\u52A1\u5339\u914D\u6216\u663E\u5F0F\u5206\u6D3E\u7ED9\u672C\u5E2D\u4F4D\u7684\u4EFB\u52A1\uFF1B\u5DF2\u5206\u6D3E\u7684\u4EFB\u52A1\u4E0D\u53D7\u5F71\u54CD\u3002"), /* @__PURE__ */ React.createElement("form", { className: "sm-form", onSubmit: (event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const requiredRole = String(form.get("requiredRole") ?? "").trim();
              void run("\u8BBE\u7F6E\u804C\u52A1", async () => {
                await command("task.update", {
                  taskId: task.id,
                  version: task.version,
                  requiredRole: requiredRole || null
                }, {});
                closeModal();
              });
            } }, /* @__PURE__ */ React.createElement(Field, { label: "\u8D1F\u8D23\u804C\u52A1" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input", name: "requiredRole", list: "sm-role-edit-candidates", defaultValue: task.requiredRole ?? "", maxLength: 80, placeholder: "\u7559\u7A7A\u8868\u793A\u4E0D\u9650\u804C\u52A1" })), /* @__PURE__ */ React.createElement("datalist", { id: "sm-role-edit-candidates" }, seats.map((seat) => /* @__PURE__ */ React.createElement("option", { key: seat.id, value: seat.label }))), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "submit", disabled: busy }, "\u4FDD\u5B58"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", onClick: closeModal }, "\u53D6\u6D88"))));
          }
          if (modal.type === "dispatch" || modal.type === "artifact") {
            const task = (snapshot.tasks ?? []).find((item) => item.id === modal.taskId);
            if (!task) return null;
            if (modal.type === "artifact") {
              return /* @__PURE__ */ React.createElement(Modal, { title: `\u6DFB\u52A0\u6210\u679C\u5F15\u7528\uFF1A${task.title}`, onClose: closeModal }, /* @__PURE__ */ React.createElement("p", { className: "sm-hint" }, "\u6210\u679C\u5F15\u7528\u56FA\u5B9A\u6587\u6863\u4FEE\u8BA2\u6216\u8BB0\u5F55\u5DE5\u4F5C\u533A\u6587\u4EF6\u7684 SHA-256\u3002\u4EBA\u5DE5\u9A8C\u6536\u65F6\u4FDD\u7559\u5F53\u65F6\u7684\u5F15\u7528\uFF0C\u540E\u7EED\u65B0\u7248\u672C\u4E0D\u4F1A\u6539\u5199\u65E7\u8BC1\u636E\u3002"), /* @__PURE__ */ React.createElement("form", { className: "sm-form", onSubmit: (event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                const docValue = String(form.get("doc") ?? "");
                const [docId, revision] = docValue.split("@");
                const docs2 = snapshot.docs ?? [];
                const doc = docs2.find((item) => item.id === docId);
                const filePath = String(form.get("filePath") ?? "").trim();
                const refs = [];
                if (doc) refs.push({ docId: doc.id, revision: Number(revision) });
                if (filePath) refs.push({ kind: "file", path: filePath });
                if (refs.length === 0) {
                  setToast({ kind: "error", text: "\u8BF7\u9009\u62E9\u8D44\u6599\u4FEE\u8BA2\uFF0C\u6216\u586B\u5199\u5DE5\u4F5C\u533A\u6587\u4EF6\u76F8\u5BF9\u8DEF\u5F84\u3002" });
                  return;
                }
                void run("\u6DFB\u52A0\u6210\u679C", async () => {
                  await command("task.addArtifact", { taskId: task.id, version: task.version, artifactRefs: refs }, {});
                  closeModal();
                });
              } }, /* @__PURE__ */ React.createElement(Field, { label: "\u8D44\u6599\u4FEE\u8BA2\uFF08\u53EF\u9009\uFF09" }, /* @__PURE__ */ React.createElement("select", { className: "sm-select", name: "doc" }, /* @__PURE__ */ React.createElement("option", { value: "" }, "\u4E0D\u6DFB\u52A0\u8D44\u6599\u4FEE\u8BA2"), (snapshot.docs ?? []).filter((doc) => !doc.withdrawnAt).flatMap((doc) => doc.revisions.filter((rev) => !rev.withdrawnAt).map((rev) => /* @__PURE__ */ React.createElement("option", { key: `${doc.id}@${rev.n}`, value: `${doc.id}@${rev.n}` }, doc.title, " \xB7 v", rev.n))))), /* @__PURE__ */ React.createElement(Field, { label: "\u5DE5\u4F5C\u533A\u6587\u4EF6\uFF08\u53EF\u9009\uFF0C\u76F8\u5BF9\u9879\u76EE\u76EE\u5F55\uFF09", hint: "\u670D\u52A1\u7AEF\u8BFB\u53D6\u5F53\u524D\u56E2\u4F53\u9879\u76EE\u76EE\u5F55\u5185\u7684\u666E\u901A\u6587\u4EF6\u5E76\u8BB0\u5F55\u8DEF\u5F84\u3001\u5B57\u8282\u6570\u548C SHA-256\uFF1B\u4E0D\u590D\u5236\u6587\u4EF6\u5185\u5BB9\uFF0C\u62D2\u7EDD\u7EDD\u5BF9\u8DEF\u5F84\u548C\u76EE\u5F55\u9003\u9038\u3002" }, /* @__PURE__ */ React.createElement("input", { className: "sm-input sm-mono", name: "filePath", maxLength: 500, placeholder: "\u4F8B\u5982 phase1/docs/report.md" })), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "submit", disabled: busy }, "\u6DFB\u52A0"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", onClick: closeModal }, "\u53D6\u6D88"))));
            }
            return /* @__PURE__ */ React.createElement(Modal, { title: `${modal.reassign ? "\u91CD\u6D3E" : "\u5206\u6D3E"}\u4EFB\u52A1\uFF1A${task.title}`, onClose: closeModal }, /* @__PURE__ */ React.createElement("p", { className: "sm-hint" }, "\u5206\u6D3E\u4F1A\u53D1\u9001\u4E00\u6761\u6765\u81EA\u4EBA\u5DE5\u7684 Matrix \u6D88\u606F\u3002\u91CD\u6D3E\u4E0D\u4F1A\u81EA\u52A8\u53D6\u6D88\u6216\u64A4\u56DE\u65E7\u8D1F\u8D23\u4EBA\u7684\u6D88\u606F\u4E0E\u8F6E\u6B21\uFF0C\u670D\u52A1\u5668\u4ECD\u4F1A\u4FDD\u7559\u65E7\u7684\u6307\u6D3E\u8BB0\u5F55\u3002"), /* @__PURE__ */ React.createElement("form", { className: "sm-form", onSubmit: (event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const seatId = form.get("seatId");
              const text = form.get("text");
              const target = seats.find((item) => item.id === seatId);
              void run(modal.reassign ? "\u91CD\u6D3E\u4EFB\u52A1" : "\u5206\u6D3E\u4EFB\u52A1", async () => {
                const expected = { controlEpoch: matrix.controlEpoch, bindingEpoch: target.bindingEpoch, taskVersion: task.version };
                if (modal.reassign) await command("task.reassign", { taskId: task.id, seatId, text }, expected);
                else await command("task.dispatch", { taskId: task.id, seatId, text }, expected);
                closeModal();
              });
            } }, /* @__PURE__ */ React.createElement(Field, { label: "\u8D1F\u8D23\u4EBA\u5E2D\u4F4D" }, /* @__PURE__ */ React.createElement("select", { className: "sm-select", name: "seatId", required: true }, boundSeats.map((seat) => /* @__PURE__ */ React.createElement("option", { key: seat.id, value: seat.id }, seat.label)))), /* @__PURE__ */ React.createElement(Field, { label: "\u4EFB\u52A1\u6D88\u606F" }, /* @__PURE__ */ React.createElement("textarea", { className: "sm-textarea", name: "text", required: true, rows: 4, defaultValue: `\u8BF7\u5904\u7406\u4EFB\u52A1\uFF1A${task.title}` })), /* @__PURE__ */ React.createElement("div", { className: "sm-row" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", type: "submit", disabled: busy }, modal.reassign ? "\u91CD\u6D3E" : "\u5206\u6D3E"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", onClick: closeModal }, "\u53D6\u6D88"))));
          }
          return null;
        };
        const renderUpgradeModal = () => {
          if (!upgradeOpen) return null;
          const plugin = pluginInfo;
          const latest = plugin?.latest ?? null;
          const runningTarget = upgradeTargetVersion ?? plugin?.upgrade?.inFlight?.targetVersion ?? null;
          const last = plugin?.upgrade?.lastUpgrade ?? null;
          const sourceLabel = plugin?.source?.label ?? (plugin?.source?.kind === "local" ? "\u672C\u5730\u53D1\u5E03\u76EE\u5F55" : plugin?.source?.kind === "registry" ? "\u63D2\u4EF6\u4ED3\u5E93" : "\u2014");
          const checkRequired = plugin?.checkRequired === true;
          const canUpgrade = upgradeAvailable && !upgradeInFlight && !upgradeStarting;
          return /* @__PURE__ */ React.createElement(Modal, { title: "\u7248\u672C\u4E0E\u5728\u7EBF\u70ED\u66F4\u65B0", onClose: () => setUpgradeOpen(false) }, /* @__PURE__ */ React.createElement("div", { className: "sm-upgrade-body" }, /* @__PURE__ */ React.createElement("dl", { className: "sm-kv" }, /* @__PURE__ */ React.createElement("dt", null, "\u5F53\u524D\u7248\u672C"), /* @__PURE__ */ React.createElement("dd", null, plugin?.currentVersion ? `v${plugin.currentVersion}` : "\u672A\u77E5"), /* @__PURE__ */ React.createElement("dt", null, "\u5347\u7EA7\u901A\u9053"), /* @__PURE__ */ React.createElement("dd", null, sourceLabel), /* @__PURE__ */ React.createElement("dt", null, "\u6700\u65B0\u7248\u672C"), /* @__PURE__ */ React.createElement("dd", null, latest?.version ? `v${latest.version}` : checkRequired ? "\u9700\u8981\u68C0\u67E5" : "\u2014"), latest?.tarball && /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("dt", null, "\u5B89\u88C5\u5305"), /* @__PURE__ */ React.createElement("dd", { className: "sm-mono" }, latest.tarball)), latest?.sha256 && /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("dt", null, "SHA-256"), /* @__PURE__ */ React.createElement("dd", { className: "sm-mono sm-upgrade-sha", title: latest.sha256 }, latest.sha256)), latest?.publishedAt && /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("dt", null, "\u53D1\u5E03\u65F6\u95F4"), /* @__PURE__ */ React.createElement("dd", null, fmtDateTime(latest.publishedAt)))), plugin?.error && /* @__PURE__ */ React.createElement("div", { className: "sm-alert" }, "\u5347\u7EA7\u68C0\u67E5\u5931\u8D25\uFF1A", plugin.error.message), upgradeError && /* @__PURE__ */ React.createElement("div", { className: "sm-error" }, upgradeError), last && ["failed", "cancelled"].includes(last.status) && !runningTarget && /* @__PURE__ */ React.createElement("div", { className: "sm-error" }, last.error?.message ?? "\u4E0A\u6B21\u70ED\u66F4\u65B0\u5931\u8D25\u3002"), last?.status === "restart-required" && !runningTarget && /* @__PURE__ */ React.createElement("div", { className: "sm-alert" }, "\u5347\u7EA7\u5305\u5DF2\u5B89\u88C5\uFF0C\u4F46\u5F53\u524D DSH \u9700\u8981\u91CD\u542F\u540E\u624D\u80FD\u751F\u6548\u3002"), runningTarget ? /* @__PURE__ */ React.createElement("div", { className: "sm-upgrade-progress", role: "status" }, /* @__PURE__ */ React.createElement("span", { className: "sm-upgrade-spinner", "aria-hidden": "true" }), /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("strong", null, "\u6B63\u5728\u70ED\u66F4\u65B0\u5230 v", runningTarget, "\u2026"), /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u5B89\u88C5\u5B8C\u6210\u540E DSH \u4F1A\u70ED\u66FF\u6362 Session Matrix \u63D2\u4EF6\uFF0C\u65E0\u9700\u91CD\u542F DSH \u6216\u5237\u65B0\u9875\u9762\uFF1B\u8BF7\u4FDD\u6301\u672C\u9875\u6253\u5F00\u3002"))) : /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, upgradeAvailable ? `\u5C06\u5B89\u88C5 v${latest.version} \u5E76\u7531 DSH \u70ED\u66FF\u6362\u63D2\u4EF6\uFF1B\u65E0\u9700\u91CD\u542F DSH \u6216\u6574\u9875\u5237\u65B0\uFF0CDSH \u4F1A\u8BDD\u4E0E\u77E9\u9635\u6570\u636E\u4FDD\u7559\uFF1B\u5EFA\u8BAE\u5728\u81EA\u52A8\u8C03\u5EA6\u7A7A\u95F2\u65F6\u6267\u884C\u3002` : checkRequired ? "\u5C1A\u672A\u68C0\u67E5\u63D2\u4EF6\u4ED3\u5E93\u3002\u70B9\u51FB\u201C\u68C0\u67E5\u66F4\u65B0\u201D\u83B7\u53D6\u53EF\u7528\u7248\u672C\u3002" : "\u5F53\u524D\u6CA1\u6709\u53EF\u5B89\u88C5\u7684\u65B0\u7248\u672C\u3002"), /* @__PURE__ */ React.createElement("div", { className: "sm-upgrade-actions" }, /* @__PURE__ */ React.createElement("button", { className: "sm-btn", disabled: upgradeCheckBusy || !!runningTarget, onClick: () => {
            void checkUpgrade();
          } }, upgradeCheckBusy ? "\u68C0\u67E5\u4E2D\u2026" : "\u68C0\u67E5\u66F4\u65B0"), upgradeAvailable && !runningTarget && /* @__PURE__ */ React.createElement("button", { className: "sm-btn primary", disabled: !canUpgrade, onClick: () => {
            void startUpgrade();
          } }, upgradeStarting ? "\u6B63\u5728\u51C6\u5907\u2026" : `\u4E00\u952E\u70ED\u66F4\u65B0\u5230 v${latest.version}`), runningTarget && /* @__PURE__ */ React.createElement("span", { className: "sm-hint" }, "\u5347\u7EA7\u8FDB\u884C\u4E2D\u2026")), /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u70ED\u66F4\u65B0\u524D\u4F1A\u6821\u9A8C\u53D1\u5E03\u6E05\u5355\u7684\u5305\u540D\u3001\u7248\u672C\u548C SHA-256\uFF1B\u5B89\u88C5\u5305\u7531 DSH pluginManager \u5B89\u88C5\uFF0C\u5931\u8D25\u65F6\u4FDD\u7559\u5F53\u524D\u53D1\u5E03\u5305\u4EE5\u4FBF\u91CD\u8BD5\u3002")));
        };
        const content = tab === "monitor" ? /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("div", { className: "sm-monitor-toolbar" }, /* @__PURE__ */ React.createElement("div", { className: "sm-monitor-toolbar-copy" }, /* @__PURE__ */ React.createElement("div", { className: "sm-eyebrow" }, "SESSION MATRIX / \u76D1\u63A7"), /* @__PURE__ */ React.createElement("div", { className: "sm-monitor-toolbar-title" }, "\u76D1\u63A7\u4E2D\u5FC3"), /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u53EA\u8BFB\u76D1\u63A7\u5E2D\u4F4D\u3001\u534F\u4F5C\u94FE\u548C\u6295\u9012\u4E8B\u4EF6\uFF1B\u67E5\u770B\u5FEB\u7167\u4E0D\u4F1A\u5524\u9192\u4F1A\u8BDD\u3002")), /* @__PURE__ */ React.createElement("div", { className: "sm-monitor-toolbar-actions" }, /* @__PURE__ */ React.createElement("div", { className: "sm-monitor-stats" }, /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("strong", null, seats.length), " \u5E2D\u4F4D"), /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("strong", null, runningSeatCount), " \u8FD0\u884C\u4E2D"), /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("strong", null, fmtTokens(usageTotal)), " \u4F1A\u8BDD\u7528\u91CF"), /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("strong", null, messages.length), " \u4E8B\u4EF6"), /* @__PURE__ */ React.createElement("span", null, /* @__PURE__ */ React.createElement("strong", null, tasks.length), " \u4EFB\u52A1"), /* @__PURE__ */ React.createElement("span", { className: queuedMessages.length + uncertainMessages.length > 0 ? "warn" : "" }, /* @__PURE__ */ React.createElement("strong", null, queuedMessages.length), " \u961F\u5217")), /* @__PURE__ */ React.createElement("div", { className: "sm-monitor-mode-toggle", role: "group", "aria-label": "\u76D1\u63A7\u89C6\u56FE" }, [["overview", "\u6982\u89C8"], ["split", "\u5B9E\u65F6\u5206\u5C4F"], ["focus", "\u4E13\u6CE8"]].map(([key, label]) => /* @__PURE__ */ React.createElement("button", { key, type: "button", className: monitorMode === key ? "active" : "", "aria-pressed": monitorMode === key, onClick: () => setMonitorMode(key) }, label))))), renderMonitor()) : tab === "tasks" ? renderTasks() : tab === "docs" ? renderDocs() : tab === "graph" ? renderGraph() : renderConfig();
        return /* @__PURE__ */ React.createElement("div", { className: "sm-root" }, /* @__PURE__ */ React.createElement("style", null, CSS), /* @__PURE__ */ React.createElement("div", { className: "sm-shell" }, /* @__PURE__ */ React.createElement("div", { className: "sm-header" }, /* @__PURE__ */ React.createElement("div", { className: "sm-header-copy" }, /* @__PURE__ */ React.createElement("div", { className: "sm-eyebrow" }, "SESSION MATRIX / ", tabLabel), /* @__PURE__ */ React.createElement("div", { className: "sm-title-row" }, /* @__PURE__ */ React.createElement("span", { className: "sm-mark" }, /* @__PURE__ */ React.createElement(Icon, { size: 19 })), /* @__PURE__ */ React.createElement("div", { style: { minWidth: 0 } }, /* @__PURE__ */ React.createElement("div", { className: "sm-title" }, "Session Matrix ", /* @__PURE__ */ React.createElement("span", { className: "sm-title-sub" }, "\xB7 ", currentGroup?.name ?? matrix.name)), /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u5E73\u7EA7\u666E\u901A\u4F1A\u8BDD\u534F\u8C03 \xB7 \u4E00\u9879\u76EE\u4E00\u56E2\u4F53 \xB7 ", wsState === "live" ? "\u72B6\u6001\u5B9E\u65F6" : "\u8FDE\u63A5\u4E2D\u65AD\uFF0C\u4F7F\u7528\u6700\u540E\u5FEB\u7167", refreshing ? " \xB7 \u540C\u6B65\u4E2D\u2026" : "", " \xB7 \u4FEE\u8BA2 ", matrix.revision)))), headerActions), groupBar, currentGroupArchived && /* @__PURE__ */ React.createElement("div", { className: "sm-alert" }, "\u5F53\u524D\u56E2\u4F53\u5DF2\u5F52\u6863\uFF0C\u53EA\u8BFB\u3002\u6062\u590D\u56E2\u4F53\u540E\u624D\u80FD\u7EE7\u7EED\u6D3E\u53D1\u3001\u6267\u884C\u548C\u9A8C\u6536\u3002"), error && /* @__PURE__ */ React.createElement("div", { className: "sm-error" }, error), hotUpdateNeedsReload && /* @__PURE__ */ React.createElement("div", { className: "sm-alert" }, /* @__PURE__ */ React.createElement("div", { className: "sm-row", style: { justifyContent: "space-between" } }, /* @__PURE__ */ React.createElement("span", null, "\u65B0\u7248\u672C\u5DF2\u751F\u6548\uFF0C\u4F46\u524D\u7AEF\u6A21\u5757\u672A\u81EA\u52A8\u70ED\u66FF\u6362\u3002"), /* @__PURE__ */ React.createElement("button", { className: "sm-btn", type: "button", onClick: () => window.location.reload() }, "\u5237\u65B0\u9875\u9762"))), wsState !== "live" && /* @__PURE__ */ React.createElement("div", { className: "sm-alert" }, "\u5B9E\u65F6\u8FDE\u63A5\u672A\u5EFA\u7ACB\u3002\u9875\u9762\u4ECD\u53EF\u53D1\u9001\u660E\u786E\u547D\u4EE4\uFF0C\u4F46\u76D1\u63A7\u53EA\u663E\u793A\u6700\u540E\u6210\u529F\u8BFB\u53D6\u7684\u5FEB\u7167\uFF1B\u4E0D\u4F1A\u628A\u65E7\u72B6\u6001\u663E\u793A\u4E3A\u5B9E\u65F6\u3002"), /* @__PURE__ */ React.createElement("div", { className: "sm-toolbar" }, /* @__PURE__ */ React.createElement("div", { className: "sm-nav" }, tabs)), busy && /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u6B63\u5728\u5904\u7406\uFF1A", busy, "\u2026"), content), renderModal(), renderUpgradeModal(), docView && /* @__PURE__ */ React.createElement(Modal, { title: docView.data?.title ? `${docView.data.title} \xB7 v${docView.revision}` : "\u5171\u4EAB\u8D44\u6599", onClose: () => setDocView(null) }, docView.loading && /* @__PURE__ */ React.createElement("div", { className: "sm-subtle" }, "\u6B63\u5728\u8BFB\u53D6\u2026"), docView.error && /* @__PURE__ */ React.createElement("div", { className: "sm-error" }, docView.error), docView.data?.kind === "text" && /* @__PURE__ */ React.createElement("div", { className: "sm-activity-item", style: { maxHeight: "55vh", overflow: "auto" } }, docView.data.text), docView.data?.kind === "attachment" && /* @__PURE__ */ React.createElement("div", { className: "sm-hint" }, "\u9644\u4EF6\uFF1A", docView.data.name, "\uFF08", docView.data.bytes, " \u5B57\u8282\uFF09\u3002", /* @__PURE__ */ React.createElement("button", { className: "sm-btn", onClick: () => window.open(`${apiBase()}/docs/${encodeURIComponent(docView.docId)}/revisions/${docView.revision}/file`, "_blank", "noopener") }, "\u4E0B\u8F7D"))), toast && /* @__PURE__ */ React.createElement("div", { className: `sm-toast ${toast.kind === "error" ? "sm-error" : "sm-success"}`, role: "status" }, toast.text));
      }
      function TaskPill({ tone = "neutral", children, title }) {
        return /* @__PURE__ */ React.createElement("span", { className: `stv-pill ${tone}`, title }, children);
      }
      function taskStageOf(task) {
        if (task.status === "open") return "open";
        if (task.status === "in_progress" || task.status === "blocked") return "progress";
        if (task.status === "review") return "review";
        if (task.status === "done") return "done";
        return "other";
      }
      function taskAssigneeNames(task) {
        return [...new Set((task.assignees ?? []).map((item) => item?.label).filter(Boolean))];
      }
      function taskHealthBadges(task) {
        const badges = [];
        const warnings = task.health?.warnings ?? [];
        if (warnings.some((warning) => warning.code === "no_progress")) badges.push("\u9648\u65E7");
        if ((task.health?.possibleReplacedBy?.length ?? 0) > 0) badges.push("\u7591\u4F3C\u88AB\u8986\u76D6");
        return badges;
      }
      function taskPendingDependencies(task, byId) {
        return (task.dependencies ?? []).filter((dependencyId) => {
          const dependency = byId.get(dependencyId);
          return !dependency || !dependency.terminal;
        }).length;
      }
      function isAssignedToViewer(task, viewer) {
        return !!viewer?.seatId && !task.terminal && (task.assigneeSeatIds ?? []).includes(viewer.seatId);
      }
      function isPendingReview(task) {
        return task.status === "review" && task.acceptance === "pending";
      }
      function taskRoleMatchesViewer(task, viewer) {
        if (!task.requiredRole) return true;
        const required = String(task.requiredRole).trim().toLowerCase();
        const own = String(viewer?.seatLabel ?? "").trim().toLowerCase();
        return !!required && !!own && required === own;
      }
      function isClaimableForViewer(task, viewer, byId) {
        if (!viewer || viewer.role === "unbound" || viewer.role === "primary" || viewer.held) return false;
        if (task.status !== "open" || task.terminal || task.unassigned !== true) return false;
        if ((task.dependencies ?? []).some((dependencyId) => !byId.get(dependencyId)?.terminal)) return false;
        return taskRoleMatchesViewer(task, viewer);
      }
      function isResponsibleTask(task, viewer) {
        if (!viewer || viewer.role === "unbound") return false;
        if (viewer.role === "primary") return false;
        if (viewer.role === "reviewer") return isPendingReview(task) || isAssignedToViewer(task, viewer);
        return isAssignedToViewer(task, viewer);
      }
      function sortTasksForViewer(tasks, viewer) {
        return [...tasks].sort((left, right) => {
          const leftCurrent = isResponsibleTask(left, viewer) ? 0 : 1;
          const rightCurrent = isResponsibleTask(right, viewer) ? 0 : 1;
          if (leftCurrent !== rightCurrent) return leftCurrent - rightCurrent;
          const leftWarning = (left.health?.warnings?.length ?? 0) > 0 ? 0 : 1;
          const rightWarning = (right.health?.warnings?.length ?? 0) > 0 ? 0 : 1;
          if (leftWarning !== rightWarning) return leftWarning - rightWarning;
          return String(right.updatedAt ?? "").localeCompare(String(left.updatedAt ?? "")) || String(left.taskId).localeCompare(String(right.taskId));
        });
      }
      function taskNextStep(task, view, viewer, byId) {
        if (task.status === "done") return "\u5DF2\u5B8C\u6210";
        if (task.status === "cancelled") return "\u5DF2\u53D6\u6D88";
        if (task.status === "superseded") return "\u5DF2\u88AB\u53D6\u4EE3";
        if (task.status === "blocked") return "\u9700\u8981\u89E3\u9664\u963B\u585E";
        const responsible = isResponsibleTask(task, viewer);
        if (task.status === "review") {
          if (viewer?.role === "reviewer" && responsible) return "\u7B49\u5F85\u5F53\u524D\u4F1A\u8BDD\u590D\u6838";
          const reviewerLabel = view?.seats?.find((seat) => seat.id === view?.matrix?.effectiveReviewerSeatId)?.label;
          return reviewerLabel ? `\u7B49\u5F85 ${reviewerLabel} \u590D\u6838` : "\u7B49\u5F85\u8BC4\u5BA1\u5E2D\u6216 owner \u9A8C\u6536";
        }
        const pending = taskPendingDependencies(task, byId);
        if (pending > 0) return `\u7B49\u5F85\u4F9D\u8D56\u4EFB\u52A1\u5B8C\u6210\uFF08\u8FD8\u5269 ${pending} \u9879\uFF09`;
        const assignees = taskAssigneeNames(task);
        if (task.status === "open") {
          if (isClaimableForViewer(task, viewer, byId)) return "\u804C\u52A1\u5339\u914D\uFF0C\u7B49\u5F85\u5F53\u524D\u4F1A\u8BDD\u9886\u53D6";
          if (isAssignedToViewer(task, viewer)) return "\u7B49\u5F85\u5F53\u524D\u4F1A\u8BDD\u5F00\u59CB";
          return assignees.length ? `\u7B49\u5F85 ${assignees.join("\u3001")} \u5F00\u59CB` : "\u7B49\u5F85\u4E3B\u63A7\u5206\u6D3E\u6216\u6210\u5458\u9886\u53D6";
        }
        if (task.status === "in_progress") {
          if (isAssignedToViewer(task, viewer)) return "\u7B49\u5F85\u5F53\u524D\u4F1A\u8BDD\u63D0\u4EA4\u4EFB\u52A1\u62A5\u544A";
          return assignees.length ? `\u7B49\u5F85 ${assignees.join("\u3001")} \u63D0\u4EA4\u4EFB\u52A1\u62A5\u544A` : "\u7B49\u5F85\u6210\u5458\u63D0\u4EA4\u4EFB\u52A1\u62A5\u544A";
        }
        return "\u7B49\u5F85\u4E0B\u4E00\u6B65";
      }
      function TaskCard({ task, view, viewer, byId, showStatus = false }) {
        const responsible = isResponsibleTask(task, viewer);
        const health = taskHealthBadges(task);
        const assignees = taskAssigneeNames(task);
        const progress = task.subtaskProgress;
        const terminal = ["done", "cancelled", "superseded"].includes(task.status);
        const tags = [];
        if (responsible) tags.push(/* @__PURE__ */ React.createElement(TaskPill, { key: "current", tone: "brand" }, "\u5F53\u524D\u4F1A\u8BDD"));
        if (showStatus) tags.push(/* @__PURE__ */ React.createElement(TaskPill, { key: "status", tone: taskStatusTone(task.status) }, taskLabel(task.status)));
        if (task.status === "blocked" && !showStatus) tags.push(/* @__PURE__ */ React.createElement(TaskPill, { key: "blocked", tone: "error" }, "\u963B\u585E"));
        if (task.status === "review" && task.acceptance === "pending") tags.push(/* @__PURE__ */ React.createElement(TaskPill, { key: "acceptance", tone: "warn" }, acceptanceLabel(task.acceptance)));
        if (task.acceptance === "returned") tags.push(/* @__PURE__ */ React.createElement(TaskPill, { key: "acceptance", tone: "error" }, acceptanceLabel(task.acceptance)));
        if (task.status === "done" && task.acceptance === "accepted") tags.push(/* @__PURE__ */ React.createElement(TaskPill, { key: "accepted", tone: "good" }, "\u5DF2\u9A8C\u6536"));
        return /* @__PURE__ */ React.createElement("article", { className: `stv-card ${responsible ? "current" : ""} ${terminal ? "terminal" : ""}`, "data-task-id": task.taskId }, /* @__PURE__ */ React.createElement("div", { className: "stv-card-title" }, task.title), tags.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "stv-card-tags" }, tags), /* @__PURE__ */ React.createElement("div", { className: "stv-card-meta" }, /* @__PURE__ */ React.createElement("span", null, assignees.length ? /* @__PURE__ */ React.createElement(React.Fragment, null, "\u6307\u6D3E\uFF1A", /* @__PURE__ */ React.createElement("strong", null, assignees.join("\u3001"))) : "\u672A\u5206\u6D3E"), task.requiredRole && /* @__PURE__ */ React.createElement("span", { className: "stv-card-role" }, "\u8D1F\u8D23\u804C\u52A1 ", /* @__PURE__ */ React.createElement("strong", null, task.requiredRole)), progress && /* @__PURE__ */ React.createElement("span", null, "\u5B50\u4EFB\u52A1 ", progress.settled, "/", progress.total), /* @__PURE__ */ React.createElement("span", { title: fmtDateTime(task.updatedAt) }, "\u66F4\u65B0 ", fmtShortDateTime(task.updatedAt))), health.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "stv-card-warn" }, health.map((label) => /* @__PURE__ */ React.createElement(TaskPill, { key: label, tone: "warn" }, label))), task.latestReport && /* @__PURE__ */ React.createElement("div", { className: "stv-card-report" }, /* @__PURE__ */ React.createElement("div", { className: "stv-card-report-label" }, "\u6700\u65B0\u6210\u5458\u6C47\u62A5 \xB7 ", task.latestReport.seatLabel ?? "\u6210\u5458", " \xB7 ", fmtShortDateTime(task.latestReport.at)), /* @__PURE__ */ React.createElement("div", { className: "stv-card-report-text" }, task.latestReport.text || "\uFF08\u672A\u586B\u5199\u6C47\u62A5\u6B63\u6587\uFF09")), !terminal && /* @__PURE__ */ React.createElement("div", { className: "stv-card-next" }, "\u4E0B\u4E00\u6B65\uFF1A", taskNextStep(task, view, viewer, byId)));
      }
      function SessionTaskView({ sessionId, ctx }) {
        const [view, setView] = useState(null);
        const [loading, setLoading] = useState(true);
        const [refreshing, setRefreshing] = useState(false);
        const [error, setError] = useState(null);
        const [showDone, setShowDone] = useState(false);
        const [showOther, setShowOther] = useState(false);
        const viewRef = useRef(null);
        const loadRef = useRef(null);
        const loadSeq = useRef(0);
        useEffect(() => {
          let disposed = false;
          let socket = null;
          let reconnectTimer = null;
          let refreshTimer = null;
          let retry = 0;
          setView(null);
          viewRef.current = null;
          setError(null);
          setLoading(true);
          setRefreshing(false);
          setShowDone(false);
          setShowOther(false);
          const scheduleRefresh = () => {
            if (disposed || refreshTimer) return;
            refreshTimer = setTimeout(() => {
              refreshTimer = null;
              void loadRef.current?.();
            }, 90);
          };
          const refresh = async () => {
            if (disposed) return;
            if (!sessionId) {
              setError("\u5F53\u524D\u4F1A\u8BDD ID \u4E0D\u53EF\u7528\u3002");
              setLoading(false);
              return;
            }
            const seq = ++loadSeq.current;
            if (!viewRef.current) setLoading(true);
            setRefreshing(true);
            const init = typeof AbortSignal?.timeout === "function" ? { signal: AbortSignal.timeout(15e3) } : void 0;
            try {
              const body = await request(`/session-tasks?sessionId=${encodeURIComponent(sessionId)}`, init);
              if (disposed || seq !== loadSeq.current) return;
              if (!body?.view || body.view.sessionId !== sessionId) {
                throw new Error("\u4EFB\u52A1\u5165\u53E3\u8FD4\u56DE\u4E86\u4E0D\u5339\u914D\u7684\u4F1A\u8BDD\u3002");
              }
              viewRef.current = body.view;
              setView(body.view);
              setError(null);
            } catch (err) {
              if (disposed || seq !== loadSeq.current) return;
              setError(errorText(err));
            } finally {
              if (!disposed && seq === loadSeq.current) {
                setLoading(false);
                setRefreshing(false);
              }
            }
          };
          loadRef.current = refresh;
          const connect = () => {
            if (disposed || typeof WebSocket === "undefined") return;
            try {
              socket = new WebSocket(wsUrl());
            } catch {
              reconnectTimer = setTimeout(connect, 2e3);
              return;
            }
            socket.onopen = () => {
              if (disposed) return;
              retry = 0;
              try {
                socket.send(JSON.stringify({ op: "subscribe", protocol: 1, groupId: viewRef.current?.group?.id ?? null }));
              } catch {
              }
            };
            socket.onmessage = (event) => {
              if (disposed) return;
              let message;
              try {
                message = JSON.parse(event.data);
              } catch {
                return;
              }
              if (message?.type !== "changed") return;
              const current = viewRef.current;
              if (!current) return scheduleRefresh();
              if (current.group?.id && message.groupId && message.groupId !== current.group.id) return;
              scheduleRefresh();
            };
            socket.onclose = () => {
              if (disposed) return;
              retry += 1;
              reconnectTimer = setTimeout(connect, Math.min(15e3, 1e3 * 2 ** Math.min(4, retry - 1)));
            };
            socket.onerror = () => {
            };
          };
          void refresh();
          connect();
          return () => {
            disposed = true;
            loadSeq.current += 1;
            if (refreshTimer) clearTimeout(refreshTimer);
            if (reconnectTimer) clearTimeout(reconnectTimer);
            try {
              socket?.close();
            } catch {
            }
            if (loadRef.current === refresh) loadRef.current = null;
          };
        }, [sessionId]);
        const reload = () => {
          void loadRef.current?.();
        };
        const workspace = view?.workspace ?? null;
        const group = view?.group ?? null;
        const matrix = view?.matrix ?? null;
        const viewer = view?.viewer ?? { role: "unbound", seatId: null, seatLabel: null, held: false };
        const tasks = Array.isArray(view?.tasks) ? view.tasks : [];
        const summary = view?.board?.summary ?? null;
        const byId = new Map(tasks.map((task) => [task.taskId, task]));
        const mode = matrix?.controlMode ?? group?.controlMode ?? null;
        const role = viewer.role ?? "unbound";
        const roleName = { primary: "\u4E3B\u63A7", reviewer: "\u8BC4\u5BA1\u5E2D", member: "\u6210\u5458", unbound: "\u672A\u7ED1\u5B9A" }[role] ?? role;
        const responsibleTasks = sortTasksForViewer(tasks.filter((task) => isResponsibleTask(task, viewer)), viewer);
        const claimableForViewer = sortTasksForViewer(tasks.filter((task) => isClaimableForViewer(task, viewer, byId)), viewer);
        const pendingReviewTasks = tasks.filter(isPendingReview);
        const assignedToViewer = tasks.filter((task) => isAssignedToViewer(task, viewer));
        const assignedNonReview = assignedToViewer.filter((task) => !isPendingReview(task));
        const activeTasks = tasks.filter((task) => taskStageOf(task) !== "other");
        const openTasks = sortTasksForViewer(activeTasks.filter((task) => task.status === "open"), viewer);
        const progressTasks = sortTasksForViewer(activeTasks.filter((task) => task.status === "in_progress" || task.status === "blocked"), viewer);
        const reviewTasks = sortTasksForViewer(activeTasks.filter((task) => task.status === "review"), viewer);
        const doneTasks = sortTasksForViewer(activeTasks.filter((task) => task.status === "done"), viewer);
        const otherTasks = sortTasksForViewer(tasks.filter((task) => taskStageOf(task) === "other"), viewer);
        const stages = [
          { key: "open", title: "\u5F85\u5904\u7406", cls: "open", tasks: openTasks },
          { key: "progress", title: "\u8FDB\u884C\u4E2D", cls: "progress", tasks: progressTasks },
          { key: "review", title: "\u5F85\u590D\u6838", cls: "review", tasks: reviewTasks },
          { key: "done", title: "\u5B8C\u6210", cls: "done", tasks: doneTasks }
        ];
        const statusCounts = summary?.byStatus ?? {};
        const doneCount = statusCounts.done ?? 0;
        const cancelledCount = statusCounts.cancelled ?? 0;
        const supersededCount = statusCounts.superseded ?? 0;
        const effectiveTotal = Math.max(0, (summary?.total ?? 0) - cancelledCount - supersededCount);
        const progressSegments = effectiveTotal > 0 ? [
          { key: "done", count: doneCount },
          { key: "review", count: statusCounts.review ?? 0 },
          { key: "progress", count: statusCounts.in_progress ?? 0 },
          { key: "blocked", count: statusCounts.blocked ?? 0 },
          { key: "open", count: statusCounts.open ?? 0 }
        ] : [];
        const openMatrix = (tab, options = {}) => {
          navigateToMatrix(ctx, { tab, groupId: group?.id ?? null, ...options });
        };
        const openRelation = () => navigateToMatrix(ctx, { tab: "graph", groupId: group?.id ?? null });
        const renderEmpty = ({ icon, title, copy, actions = [] }) => /* @__PURE__ */ React.createElement("div", { className: "stv-empty" }, /* @__PURE__ */ React.createElement("div", { className: "stv-empty-icon" }, icon ?? /* @__PURE__ */ React.createElement(Icon, { size: 18 })), /* @__PURE__ */ React.createElement("h2", { className: "stv-empty-title" }, title), /* @__PURE__ */ React.createElement("p", { className: "stv-empty-copy" }, copy), actions.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "stv-empty-actions" }, actions.map((action, index) => /* @__PURE__ */ React.createElement("button", { key: action.label, className: `stv-btn ${index === 0 ? "primary" : ""}`, type: "button", disabled: action.disabled, onClick: action.onClick }, action.label))));
        const renderRole = () => {
          if (role === "unbound") {
            return /* @__PURE__ */ React.createElement("section", { className: "stv-panel stv-role unbound", "aria-label": "\u5F53\u524D\u4F1A\u8BDD\u8D1F\u8D23" }, /* @__PURE__ */ React.createElement("div", { className: "stv-panel-head" }, /* @__PURE__ */ React.createElement("div", { className: "stv-role-identity" }, /* @__PURE__ */ React.createElement("h2", { className: "stv-section-title" }, "\u5F53\u524D\u4F1A\u8BDD\u8D1F\u8D23"), /* @__PURE__ */ React.createElement("span", { className: "stv-role-name" }, "\u672A\u7ED1\u5B9A")), /* @__PURE__ */ React.createElement("span", { className: "stv-section-note" }, "\u4E0D\u4F1A\u53D1\u9001\u6D88\u606F\u6216\u5524\u9192\u4F1A\u8BDD")), /* @__PURE__ */ React.createElement("p", { className: "stv-role-desc" }, "\u5F53\u524D\u4F1A\u8BDD\u672A\u7ED1\u5B9A\uFF1A\u5F53\u524D\u4F1A\u8BDD\u4E0D\u662F\u8FD9\u4E2A\u56E2\u4F53\u7684\u6210\u5458\u3002\u4E0B\u65B9\u4ECD\u663E\u793A\u5F53\u524D\u5DE5\u4F5C\u533A\u56E2\u4F53\u7684\u4EFB\u52A1\uFF1B\u8981\u663E\u793A\u201C\u5F53\u524D\u4F1A\u8BDD\u8D1F\u8D23\u4EC0\u4E48\u201D\uFF0C\u8BF7\u5148\u628A\u5F53\u524D\u4F1A\u8BDD\u7ED1\u5B9A\u4E3A\u5E2D\u4F4D\u3002"), /* @__PURE__ */ React.createElement("div", { className: "stv-role-actions" }, /* @__PURE__ */ React.createElement("button", { className: "stv-btn", type: "button", onClick: openRelation }, "\u6253\u5F00\u5173\u7CFB\u9875")));
          }
          const stats = [
            { label: "\u672A\u5B8C\u6210", value: summary?.unfinished ?? 0, tone: "" },
            { label: "\u5F85\u5206\u6D3E", value: summary?.unassigned ?? 0, tone: "" },
            { label: "\u963B\u585E", value: statusCounts.blocked ?? 0, tone: "danger" },
            { label: "\u5F85\u590D\u6838", value: summary?.pendingAcceptance ?? 0, tone: "warn" },
            { label: "\u9648\u65E7", value: summary?.stale ?? 0, tone: "warn" }
          ];
          return /* @__PURE__ */ React.createElement("section", { className: "stv-panel stv-role", "aria-label": "\u5F53\u524D\u4F1A\u8BDD\u8D1F\u8D23" }, /* @__PURE__ */ React.createElement("div", { className: "stv-panel-head" }, /* @__PURE__ */ React.createElement("div", { className: "stv-role-identity" }, /* @__PURE__ */ React.createElement("h2", { className: "stv-section-title" }, "\u5F53\u524D\u4F1A\u8BDD\u8D1F\u8D23"), /* @__PURE__ */ React.createElement("span", { className: "stv-role-name" }, roleName), viewer.seatLabel && viewer.seatLabel !== roleName && /* @__PURE__ */ React.createElement("span", { className: "stv-section-note" }, viewer.seatLabel), viewer.held && /* @__PURE__ */ React.createElement(TaskPill, { tone: "warn" }, "\u4EBA\u5DE5\u63A5\u7BA1")), /* @__PURE__ */ React.createElement("span", { className: "stv-section-note" }, "\u4E0D\u4F1A\u53D1\u9001\u6D88\u606F\u6216\u5524\u9192\u4F1A\u8BDD")), role === "primary" && /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("p", { className: "stv-role-desc" }, "\u7EDF\u7B79\u672C\u7EC4\u7684\u6D3E\u5355\u3001\u8DDF\u8E2A\u4E0E\u6536\u5C3E\uFF1B\u4E0B\u9762\u5217\u51FA\u9700\u8981\u4E3B\u63A7\u5173\u6CE8\u7684\u4E8B\u9879\u6570\u91CF\u3002"), /* @__PURE__ */ React.createElement("dl", { className: "stv-stats" }, stats.map((item) => {
            const className = item.value === 0 ? "stv-stat zero" : item.tone ? `stv-stat ${item.tone}` : "stv-stat";
            return /* @__PURE__ */ React.createElement("div", { className, key: item.label }, /* @__PURE__ */ React.createElement("dt", { className: "stv-stat-label" }, item.label), /* @__PURE__ */ React.createElement("dd", { className: "stv-stat-value" }, item.value));
          }))), role === "member" && /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("p", { className: "stv-role-desc" }, responsibleTasks.length > 0 ? `\u8D1F\u8D23 ${responsibleTasks.length} \u9879\u672A\u5B8C\u6210\u4EFB\u52A1\u3002` : "\u5F53\u524D\u4F1A\u8BDD\u6682\u65E0\u5F85\u5904\u7406\u4EFB\u52A1\u3002", responsibleTasks.length === 0 && (summary?.unfinished ?? 0) > 0 ? ` \u672C\u7EC4\u8FD8\u6709 ${summary.unfinished} \u9879\u672A\u5B8C\u6210\u4EFB\u52A1\u3002` : ""), claimableForViewer.length > 0 && /* @__PURE__ */ React.createElement("p", { className: "stv-role-desc" }, "\u804C\u52A1\u5339\u914D\u3001\u53EF\u9886\u53D6 ", claimableForViewer.length, " \u9879\uFF1A", claimableForViewer.slice(0, 3).map((task) => task.title).join("\u3001"), claimableForViewer.length > 3 ? " \u7B49" : "", "\u3002\u8BF7\u5728\u5F53\u524D\u4F1A\u8BDD\u8BA9 Agent \u8C03\u7528 matrix_task action=claim \u9886\u53D6\u3002"), responsibleTasks.length > 0 && renderResponsibleList()), role === "reviewer" && /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("p", { className: "stv-role-desc" }, pendingReviewTasks.length > 0 ? `\u8D1F\u8D23\u590D\u6838 ${pendingReviewTasks.length} \u9879\u5F85\u590D\u6838\u4EFB\u52A1\u3002` : "\u5F53\u524D\u6CA1\u6709\u5F85\u590D\u6838\u4EFB\u52A1\u3002", assignedNonReview.length > 0 ? ` \u53E6\u6709 ${assignedNonReview.length} \u9879\u6307\u6D3E\u4EFB\u52A1\u3002` : ""), responsibleTasks.length > 0 && renderResponsibleList()));
        };
        const renderResponsibleList = () => /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("div", { className: "stv-role-list" }, responsibleTasks.slice(0, 4).map((task) => /* @__PURE__ */ React.createElement("div", { className: "stv-role-task", key: task.taskId }, /* @__PURE__ */ React.createElement("div", { className: "stv-role-task-title" }, task.title), /* @__PURE__ */ React.createElement(TaskPill, { tone: taskStatusTone(task.status) }, taskLabel(task.status)), /* @__PURE__ */ React.createElement("div", { className: "stv-role-task-next" }, "\u4E0B\u4E00\u6B65\uFF1A", taskNextStep(task, view, viewer, byId))))), responsibleTasks.length > 4 && /* @__PURE__ */ React.createElement("p", { className: "stv-section-note" }, "\u53E6\u6709 ", responsibleTasks.length - 4, " \u9879\uFF0C\u89C1\u4E0B\u65B9\u6D41\u7A0B\u3002"));
        const renderProgress = () => {
          if (!summary) return null;
          return /* @__PURE__ */ React.createElement("section", { className: "stv-panel stv-progress-panel", "aria-label": "\u672C\u7EC4\u8FDB\u5EA6" }, /* @__PURE__ */ React.createElement("div", { className: "stv-panel-head" }, /* @__PURE__ */ React.createElement("h2", { className: "stv-section-title" }, "\u672C\u7EC4\u8FDB\u5EA6"), /* @__PURE__ */ React.createElement("span", { className: "stv-section-note" }, "\u4E0E\u770B\u677F\u540C\u53E3\u5F84")), /* @__PURE__ */ React.createElement("div", { className: "stv-progress" }, /* @__PURE__ */ React.createElement("div", { className: "stv-progress-top" }, /* @__PURE__ */ React.createElement("div", { className: "stv-progress-figure" }, doneCount, /* @__PURE__ */ React.createElement("span", null, "/ ", effectiveTotal, " \u5DF2\u5B8C\u6210")), /* @__PURE__ */ React.createElement("div", { className: "stv-progress-note" }, "\u5171 ", summary.total ?? 0, " \u9879", cancelledCount + supersededCount > 0 ? `\uFF08\u5DF2\u53D6\u6D88 ${cancelledCount}\u3001\u88AB\u53D6\u4EE3 ${supersededCount} \u53E6\u8BA1\uFF09` : "")), effectiveTotal > 0 ? /* @__PURE__ */ React.createElement("div", { className: "stv-progress-track", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": effectiveTotal, "aria-valuenow": doneCount, "aria-label": `\u5B8C\u6210 ${doneCount} \u9879\uFF0C\u5171 ${effectiveTotal} \u9879` }, progressSegments.map((segment) => segment.count > 0 && /* @__PURE__ */ React.createElement("span", { key: segment.key, className: `stv-progress-seg ${segment.key}`, style: { width: `${segment.count / effectiveTotal * 100}%` } }))) : /* @__PURE__ */ React.createElement("div", { className: "stv-progress-track", "aria-hidden": "true" }), /* @__PURE__ */ React.createElement("div", { className: "stv-counts" }, /* @__PURE__ */ React.createElement("span", { className: "stv-count done" }, "\u5B8C\u6210 ", doneCount), /* @__PURE__ */ React.createElement("span", { className: "stv-count open" }, "\u5F85\u5904\u7406 ", statusCounts.open ?? 0), /* @__PURE__ */ React.createElement("span", { className: "stv-count progress" }, "\u8FDB\u884C\u4E2D ", statusCounts.in_progress ?? 0), /* @__PURE__ */ React.createElement("span", { className: "stv-count blocked" }, "\u963B\u585E ", statusCounts.blocked ?? 0), /* @__PURE__ */ React.createElement("span", { className: "stv-count review" }, "\u5F85\u590D\u6838 ", statusCounts.review ?? 0)), ((summary.stale ?? 0) > 0 || (summary.possibleCovered ?? 0) > 0) && /* @__PURE__ */ React.createElement("div", { className: "stv-health" }, (summary.stale ?? 0) > 0 && /* @__PURE__ */ React.createElement(TaskPill, { tone: "warn" }, "\u9648\u65E7 ", summary.stale), (summary.possibleCovered ?? 0) > 0 && /* @__PURE__ */ React.createElement(TaskPill, { tone: "warn" }, "\u7591\u4F3C\u88AB\u8986\u76D6 ", summary.possibleCovered), /* @__PURE__ */ React.createElement("span", { className: "stv-section-note" }, "\u4EC5\u63D0\u793A\uFF0C\u4E0D\u4F1A\u81EA\u52A8\u5173\u95ED\u6216\u53D6\u4EE3\u4EFB\u52A1\u3002"))));
        };
        const renderStageBody = (stage) => {
          if (stage.tasks.length === 0) return /* @__PURE__ */ React.createElement("div", { className: "stv-stage-empty" }, "\u6682\u65E0");
          return stage.tasks.map((task) => /* @__PURE__ */ React.createElement(TaskCard, { key: task.taskId, task, view, viewer, byId }));
        };
        const renderFlow = () => {
          const activeStages = stages.filter((stage) => stage.key !== "done");
          const doneStage = stages.find((stage) => stage.key === "done");
          const doneTasks2 = doneStage?.tasks ?? [];
          return /* @__PURE__ */ React.createElement("section", { className: "stv-section stv-flow-section", "aria-label": "\u4EFB\u52A1\u6D41\u7A0B" }, /* @__PURE__ */ React.createElement("div", { className: "stv-section-head" }, /* @__PURE__ */ React.createElement("h2", { className: "stv-section-title" }, "\u4EFB\u52A1\u6D41\u7A0B"), /* @__PURE__ */ React.createElement("span", { className: "stv-section-note" }, "\u5F53\u524D\u4F1A\u8BDD\u4EFB\u52A1\u4F18\u5148")), /* @__PURE__ */ React.createElement("div", { className: "stv-flow" }, activeStages.map((stage) => /* @__PURE__ */ React.createElement("div", { className: `stv-stage ${stage.cls}`, key: stage.key, role: "group", "aria-label": `${stage.title}\u4EFB\u52A1` }, /* @__PURE__ */ React.createElement("div", { className: "stv-stage-head" }, /* @__PURE__ */ React.createElement("div", { className: "stv-stage-title" }, /* @__PURE__ */ React.createElement("span", { className: "stv-stage-dot" }), stage.title), /* @__PURE__ */ React.createElement("span", { className: "stv-stage-count" }, stage.tasks.length)), /* @__PURE__ */ React.createElement("div", { className: "stv-stage-body" }, renderStageBody(stage)))), /* @__PURE__ */ React.createElement("div", { className: "stv-stage done", role: "group", "aria-label": "\u5DF2\u5B8C\u6210\u4EFB\u52A1" }, /* @__PURE__ */ React.createElement(
            "button",
            {
              className: "stv-stage-head stv-stage-toggle",
              type: "button",
              "aria-expanded": showDone,
              "aria-label": showDone ? `\u6536\u8D77\u5DF2\u5B8C\u6210 ${doneTasks2.length} \u9879` : `\u5C55\u5F00\u5DF2\u5B8C\u6210 ${doneTasks2.length} \u9879`,
              disabled: doneTasks2.length === 0,
              onClick: () => setShowDone((value) => !value)
            },
            /* @__PURE__ */ React.createElement("span", { className: "stv-stage-title" }, /* @__PURE__ */ React.createElement("span", { className: "stv-stage-dot" }), "\u5B8C\u6210"),
            /* @__PURE__ */ React.createElement("span", { className: "stv-stage-toggle-side" }, /* @__PURE__ */ React.createElement("span", { className: "stv-stage-count" }, doneTasks2.length), doneTasks2.length > 0 && /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("span", { className: "stv-stage-toggle-label" }, showDone ? "\u6536\u8D77" : "\u5C55\u5F00"), /* @__PURE__ */ React.createElement("span", { className: `stv-chevron ${showDone ? "open" : ""}`, "aria-hidden": "true" })))
          ), showDone && doneTasks2.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "stv-stage-body stv-done-grid" }, doneTasks2.map((task) => /* @__PURE__ */ React.createElement(TaskCard, { key: task.taskId, task, view, viewer, byId }))), !showDone && doneTasks2.length === 0 && /* @__PURE__ */ React.createElement("div", { className: "stv-stage-empty" }, "\u6682\u65E0"))), otherTasks.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "stv-terminal" }, /* @__PURE__ */ React.createElement("button", { className: "stv-fold-head", type: "button", "aria-expanded": showOther, onClick: () => setShowOther((value) => !value) }, /* @__PURE__ */ React.createElement("span", { className: "stv-fold-title" }, /* @__PURE__ */ React.createElement("span", { className: "stv-other-dot" }), "\u5DF2\u53D6\u6D88 / \u5DF2\u88AB\u53D6\u4EE3", /* @__PURE__ */ React.createElement("span", { className: "stv-stage-count" }, otherTasks.length)), /* @__PURE__ */ React.createElement("span", { className: "stv-fold-side" }, /* @__PURE__ */ React.createElement("span", { className: "stv-section-note" }, "\u4E0D\u8BA1\u5165\u5B8C\u6210\u8FDB\u5EA6"), /* @__PURE__ */ React.createElement("span", { className: "stv-fold-label" }, showOther ? "\u6536\u8D77" : "\u5C55\u5F00"), /* @__PURE__ */ React.createElement("span", { className: `stv-chevron ${showOther ? "open" : ""}`, "aria-hidden": "true" }))), showOther && /* @__PURE__ */ React.createElement("div", { className: "stv-terminal-grid" }, otherTasks.map((task) => /* @__PURE__ */ React.createElement(TaskCard, { key: task.taskId, task, view, viewer, byId, showStatus: true })))));
        };
        const renderReady = () => /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("div", { className: "stv-overview" }, renderRole(), renderProgress()), renderFlow());
        const showFullPanelButton = !!view && view.state === "ready" && tasks.length > 0;
        return /* @__PURE__ */ React.createElement("div", { className: "stv-root", "data-session-matrix-task-view": "true" }, /* @__PURE__ */ React.createElement("style", null, TASK_VIEW_CSS), /* @__PURE__ */ React.createElement("div", { className: "stv-shell" }, /* @__PURE__ */ React.createElement("div", { className: "stv-head" }, /* @__PURE__ */ React.createElement("div", { className: "stv-head-copy" }, /* @__PURE__ */ React.createElement("div", { className: "stv-eyebrow" }, "SESSION MATRIX / \u4EFB\u52A1"), /* @__PURE__ */ React.createElement("div", { className: "stv-title-row" }, /* @__PURE__ */ React.createElement("span", { className: "stv-mark" }, /* @__PURE__ */ React.createElement(Icon, { size: 18 })), /* @__PURE__ */ React.createElement("h1", { className: "stv-title" }, group?.name ?? "\u5F53\u524D\u5DE5\u4F5C\u533A\u4EFB\u52A1")), view && /* @__PURE__ */ React.createElement("div", { className: "stv-context" }, workspace ? /* @__PURE__ */ React.createElement("span", { className: "stv-context-item" }, /* @__PURE__ */ React.createElement("span", { className: "stv-context-label" }, "\u5DE5\u4F5C\u533A"), /* @__PURE__ */ React.createElement("span", { className: "stv-context-value", title: workspace.path ?? "" }, workspace.title ?? workspace.path)) : /* @__PURE__ */ React.createElement("span", { className: "stv-context-item" }, /* @__PURE__ */ React.createElement("span", { className: "stv-context-value" }, "\u5F53\u524D\u4F1A\u8BDD\u5C1A\u672A\u5F52\u5165\u5DE5\u4F5C\u533A")), group && /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("span", { className: "stv-context-sep" }), /* @__PURE__ */ React.createElement("span", { className: "stv-context-item" }, /* @__PURE__ */ React.createElement("span", { className: "stv-context-label" }, "\u56E2\u4F53"), /* @__PURE__ */ React.createElement("span", { className: "stv-context-value" }, group.name))), mode && /* @__PURE__ */ React.createElement(TaskPill, { tone: mode === "auto" ? "brand" : "neutral" }, mode === "auto" ? "\u81EA\u52A8\u8C03\u5EA6" : "\u4EBA\u5DE5\u63A7\u5236"), /* @__PURE__ */ React.createElement("span", { className: "stv-context-sep" }), /* @__PURE__ */ React.createElement(TaskPill, { tone: "neutral", title: "\u53EA\u8BFB\uFF1A\u4E0D\u5199\u4EFB\u52A1\u3001\u4E0D\u53D1\u9001\u6D88\u606F\u3001\u4E0D\u5524\u9192\u4F1A\u8BDD" }, "\u53EA\u8BFB"), /* @__PURE__ */ React.createElement("span", { className: "stv-context-note" }, "\u4EC5\u5F53\u524D\u5DE5\u4F5C\u533A"))), /* @__PURE__ */ React.createElement("div", { className: "stv-head-actions" }, /* @__PURE__ */ React.createElement("button", { className: "stv-btn", type: "button", disabled: refreshing, onClick: reload }, refreshing ? "\u5237\u65B0\u4E2D\u2026" : "\u5237\u65B0"), showFullPanelButton && /* @__PURE__ */ React.createElement("button", { className: "stv-btn primary", type: "button", onClick: () => openMatrix("tasks") }, "\u6253\u5F00\u5B8C\u6574 Session Matrix"))), error && view && /* @__PURE__ */ React.createElement("div", { className: "stv-banner error" }, "\u5237\u65B0\u5931\u8D25\uFF1A", error, "\u3002\u5F53\u524D\u4ECD\u663E\u793A\u4E0A\u4E00\u6B21\u8BFB\u53D6\u7684\u72B6\u6001\u3002"), loading && !view && /* @__PURE__ */ React.createElement("div", { className: "stv-loading" }, /* @__PURE__ */ React.createElement("span", { className: "stv-loading-dot" }), "\u6B63\u5728\u8BFB\u53D6\u5F53\u524D\u5DE5\u4F5C\u533A\u7684\u4EFB\u52A1\u2026"), !loading && !view && /* @__PURE__ */ React.createElement("div", { className: "stv-banner error" }, error ?? "\u8BFB\u53D6\u4EFB\u52A1\u5165\u53E3\u5931\u8D25\u3002"), !loading && !view && /* @__PURE__ */ React.createElement("div", { className: "stv-section" }, /* @__PURE__ */ React.createElement("button", { className: "stv-btn", type: "button", disabled: refreshing, onClick: reload }, refreshing ? "\u91CD\u8BD5\u4E2D\u2026" : "\u91CD\u8BD5")), view && view.state === "no_workspace" && renderEmpty({
          title: "\u5F53\u524D\u4F1A\u8BDD\u5C1A\u672A\u52A0\u5165\u5DE5\u4F5C\u533A",
          copy: "\u628A\u5B83\u653E\u5165 DSH \u5DE5\u4F5C\u533A\u540E\uFF0C\u8FD9\u91CC\u4F1A\u663E\u793A\u8BE5\u5DE5\u4F5C\u533A\u7684 Session Matrix \u56E2\u4F53\u4EFB\u52A1\u3002"
        }), view && view.state === "no_group" && renderEmpty({
          title: "\u5F53\u524D\u5DE5\u4F5C\u533A\u8FD8\u6CA1\u6709 Session Matrix \u56E2\u4F53",
          copy: `\u8FD9\u4E2A\u5165\u53E3\u53EA\u663E\u793A\u7ED1\u5B9A\u5230\u5F53\u524D\u5DE5\u4F5C\u533A\u7684\u56E2\u4F53\u4EFB\u52A1\u3002\u4E3A\u300C${workspace?.title ?? workspace?.path ?? "\u5F53\u524D\u5DE5\u4F5C\u533A"}\u300D\u521B\u5EFA\u56E2\u4F53\u540E\uFF0C\u4EFB\u52A1\u4F1A\u51FA\u73B0\u5728\u8FD9\u91CC\uFF1B\u5176\u4ED6\u5DE5\u4F5C\u533A\u7684\u56E2\u4F53\u4E0D\u4F1A\u6DF7\u5165\u3002`,
          actions: [
            { label: "\u521B\u5EFA\u56E2\u4F53", onClick: () => openMatrix("monitor", { clearGroup: true, openGroupCreate: true, projectPath: workspace?.path ?? null }) }
          ]
        }), view && view.state === "archived" && renderEmpty({
          title: "\u8BE5\u5DE5\u4F5C\u533A\u7684\u56E2\u4F53\u5DF2\u5F52\u6863",
          copy: `\u56E2\u4F53\u300C${group?.name ?? "\u672A\u547D\u540D\u56E2\u4F53"}\u300D\u5DF2\u5F52\u6863\u3002\u6062\u590D\u56E2\u4F53\u540E\u4EFB\u52A1\u4F1A\u91CD\u65B0\u663E\u793A\uFF1B\u5F52\u6863\u671F\u95F4\u4E0D\u53C2\u4E0E\u81EA\u52A8\u6D41\u7A0B\u3002`,
          actions: [{ label: "\u6253\u5F00 Session Matrix", onClick: () => openMatrix("tasks") }]
        }), view && view.state === "ready" && tasks.length === 0 && renderEmpty({
          title: "\u5F53\u524D\u5DE5\u4F5C\u533A\u8FD8\u6CA1\u6709\u4EFB\u52A1",
          copy: `\u56E2\u4F53\u300C${group?.name ?? "\u672A\u547D\u540D\u56E2\u4F53"}\u300D\u5DF2\u521B\u5EFA\uFF0C\u4F46\u8FD8\u6CA1\u6709\u4EFB\u52A1\u3002\u4E3B\u63A7\u521B\u5EFA\u5E76\u6D3E\u5355\uFF0C\u6216 owner \u5728\u4EFB\u52A1\u9875\u521B\u5EFA\u4EFB\u52A1\u540E\uFF0C\u8FD9\u91CC\u4F1A\u663E\u793A\u5F53\u524D\u4F1A\u8BDD\u8D1F\u8D23\u7684\u5DE5\u4F5C\u3001\u8FDB\u5EA6\u548C\u6D41\u7A0B\u3002`,
          actions: [{ label: "\u6253\u5F00 Session Matrix", onClick: () => openMatrix("tasks") }]
        }), view && view.state === "ready" && tasks.length > 0 && renderReady()));
      }
      return {
        inject: ["slots", "layout", "uiWorkspace"],
        apply(ctx) {
          const Wrapped = () => /* @__PURE__ */ React.createElement(Page, { ctx });
          const TasksView = (props) => /* @__PURE__ */ React.createElement(SessionTaskView, { ...props, ctx });
          ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "session-matrix" }, Wrapped));
          ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
            name: "sidebar.panellist",
            id: "session-matrix",
            order: 20,
            label: () => "Session Matrix"
          }, Icon));
          ctx.slots.inject("conversation.view", () => ctx.slots.register({
            name: "conversation.view",
            id: "session-matrix-tasks",
            order: 50,
            label: () => "\u4EFB\u52A1"
          }, TasksView));
          if (readHotUpdateMarker()?.reopenPanel) {
            let attempts = 0;
            const reopen = () => {
              if (!readHotUpdateMarker()?.reopenPanel) return;
              try {
                ctx.layout.selectPanel("session-matrix");
                return;
              } catch {
              }
              attempts += 1;
              if (attempts < 40) setTimeout(reopen, 50);
            };
            setTimeout(reopen, 0);
          }
        }
      };
    }
  });
})();
