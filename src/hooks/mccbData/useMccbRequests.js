// 停電作業依頼・仮発行依頼（自動スライド札割り当てシミュレーション）の状態と操作。
import { useCallback, useState } from "react";

export function useMccbRequests({
  runSyncTask,
  applyVersion,
  applyLogs,
  applyChangedMccbs,
  applyRequestHistory,
}) {
  const [requests, setRequests] = useState([]);
  const [draftRequests, setDraftRequests] = useState([]);

  const addRequest = useCallback(
    async (newRequest) => {
      let createdRequest = null;
      await runSyncTask(async () => {
        const res = await fetch("/api/requests", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ request: newRequest }),
        });

        const result = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            result?.error || `停電作業依頼の発行に失敗しました (${res.status})`,
          );
        }

        // 印刷用の割当表示はサーバーの発行結果から受け取り、プレビューの古い割当を使わない。
        createdRequest = result.request
          ? { ...result.request, previewItems: result.previewItems || null }
          : null;
        applyChangedMccbs(result.changedMccbs);
        if (Array.isArray(result.requests)) {
          setRequests(result.requests);
        }
        if (Array.isArray(result.logs)) applyLogs(result.logs);
        applyVersion(result.version);
      }, { throwOnError: true });

      if (!createdRequest) {
        throw new Error("停電作業依頼の発行結果を取得できませんでした。");
      }

      return createdRequest;
    },
    [applyChangedMccbs, applyLogs, applyVersion, runSyncTask],
  );

  const addDraftRequest = useCallback(
    async (newRequest) => {
      let createdDraft = null;
      await runSyncTask(async () => {
        const res = await fetch("/api/draft-requests", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ request: newRequest }),
        });

        const result = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            result?.error || `停電作業依頼の仮発行に失敗しました (${res.status})`,
          );
        }

        createdDraft = result.draftRequest || null;
        if (Array.isArray(result.draftRequests)) {
          setDraftRequests(result.draftRequests);
        }
        if (Array.isArray(result.logs)) applyLogs(result.logs);
        applyVersion(result.version);
      }, { throwOnError: true });

      if (!createdDraft) {
        throw new Error("停電作業依頼の仮発行結果を取得できませんでした。");
      }

      return createdDraft;
    },
    [applyLogs, applyVersion, runSyncTask],
  );

  const updateDraftRequest = useCallback(
    async (draftRequestId, updates) => {
      await runSyncTask(async () => {
        const res = await fetch(
          `/api/draft-requests/${encodeURIComponent(draftRequestId)}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(updates),
          },
        );

        const result = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            result?.error || `仮発行依頼の編集に失敗しました (${res.status})`,
          );
        }

        if (Array.isArray(result.draftRequests)) {
          setDraftRequests(result.draftRequests);
        }
        if (Array.isArray(result.logs)) applyLogs(result.logs);
        applyVersion(result.version);
      }, { throwOnError: true });
    },
    [applyLogs, applyVersion, runSyncTask],
  );

  const issueDraftRequest = useCallback(
    async (draftRequestId) => {
      let createdRequest = null;
      await runSyncTask(async () => {
        const res = await fetch(
          `/api/draft-requests/${encodeURIComponent(draftRequestId)}/issue`,
          { method: "POST" },
        );

        const result = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            result?.error || `仮発行依頼の本発行に失敗しました (${res.status})`,
          );
        }

        createdRequest = result.request || null;
        applyChangedMccbs(result.changedMccbs);
        if (Array.isArray(result.requests)) {
          setRequests(result.requests);
        }
        if (Array.isArray(result.draftRequests)) {
          setDraftRequests(result.draftRequests);
        }
        if (Array.isArray(result.logs)) applyLogs(result.logs);
        applyVersion(result.version);
      }, { throwOnError: true });

      if (!createdRequest) {
        throw new Error("仮発行依頼の本発行結果を取得できませんでした。");
      }

      return createdRequest;
    },
    [applyChangedMccbs, applyLogs, applyVersion, runSyncTask],
  );

  const deleteDraftRequest = useCallback(
    (draftRequestId) => {
      runSyncTask(async () => {
        const res = await fetch(
          `/api/draft-requests/${encodeURIComponent(draftRequestId)}`,
          { method: "DELETE" },
        );

        const result = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            result?.error || `仮発行依頼の削除に失敗しました (${res.status})`,
          );
        }

        if (Array.isArray(result.draftRequests)) {
          setDraftRequests(result.draftRequests);
        }
        if (Array.isArray(result.logs)) applyLogs(result.logs);
        applyVersion(result.version);
      });
    },
    [applyLogs, applyVersion, runSyncTask],
  );

  /** 発行中依頼の作業者・作業内容を編集（確保済みの札の作業者名も追従する） */
  const updateRequest = useCallback(
    async (requestId, updates) => {
      await runSyncTask(async () => {
        const res = await fetch(`/api/requests/${encodeURIComponent(requestId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(updates),
        });

        const result = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            result?.error || `停電作業依頼の編集に失敗しました (${res.status})`,
          );
        }

        applyChangedMccbs(result.changedMccbs);
        if (Array.isArray(result.requests)) {
          setRequests(result.requests);
        }
        if (Array.isArray(result.logs)) applyLogs(result.logs);
        applyVersion(result.version);
      }, { throwOnError: true });
    },
    [applyChangedMccbs, applyLogs, applyVersion, runSyncTask],
  );

  const addTargetsToRequest = useCallback(
    async (requestId, targetMccbIds, dummyNames = {}) => {
      await runSyncTask(async () => {
        const res = await fetch(
          `/api/requests/${encodeURIComponent(requestId)}/targets`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ targetMccbIds, dummyNames }),
          },
        );

        const result = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            result?.error || `停電作業依頼への設備追加に失敗しました (${res.status})`,
          );
        }

        applyChangedMccbs(result.changedMccbs);
        if (Array.isArray(result.requests)) {
          setRequests(result.requests);
        }
        if (Array.isArray(result.logs)) applyLogs(result.logs);
        applyVersion(result.version);
      }, { throwOnError: true });
    },
    [applyChangedMccbs, applyLogs, applyVersion, runSyncTask],
  );

  /** 発行中依頼の対象設備を一部返却（子札を解放し、依頼自体は継続） */
  const returnRequestTargets = useCallback(
    async (requestId, targetMccbIds) => {
      let updatedRequest = null;

      await runSyncTask(async () => {
        const res = await fetch(
          `/api/requests/${encodeURIComponent(requestId)}/targets/return`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ targetMccbIds }),
          },
        );

        const result = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            result?.error || `停電作業依頼の設備返却に失敗しました (${res.status})`,
          );
        }

        updatedRequest = result.request || null;
        applyChangedMccbs(result.changedMccbs);
        if (Array.isArray(result.requests)) {
          setRequests(result.requests);
        }
        if (Array.isArray(result.logs)) applyLogs(result.logs);
        applyVersion(result.version);
      }, { throwOnError: true });

      if (!updatedRequest) {
        throw new Error("停電作業依頼の設備返却結果を取得できませんでした。");
      }

      return updatedRequest;
    },
    [applyChangedMccbs, applyLogs, applyVersion, runSyncTask],
  );

  const updateRequestTargetCard = useCallback(
    (requestId, targetId, action) =>
      runSyncTask(async () => {
        const res = await fetch(
          `/api/requests/${encodeURIComponent(requestId)}/targets/${encodeURIComponent(targetId)}/card`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action }),
          },
        );

        const result = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            result?.error || `停電作業依頼の子札操作に失敗しました (${res.status})`,
          );
        }

        applyChangedMccbs(result.changedMccbs);
        if (Array.isArray(result.requests)) {
          setRequests(result.requests);
        }
        if (Array.isArray(result.logs)) applyLogs(result.logs);
        applyVersion(result.version);
      }),
    [applyChangedMccbs, applyLogs, applyVersion, runSyncTask],
  );

  /** 停電作業依頼の解約・完了処理（使用札の解放） */
  const deleteRequest = useCallback(
    (id) => {
      runSyncTask(async () => {
        const res = await fetch(`/api/requests/${encodeURIComponent(id)}`, {
          method: "DELETE",
        });

        const result = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            result?.error || `停電作業依頼の完了処理に失敗しました (${res.status})`,
          );
        }

        applyChangedMccbs(result.changedMccbs);
        if (Array.isArray(result.requests)) {
          setRequests(result.requests);
        }
        if (Array.isArray(result.requestHistory)) {
          applyRequestHistory(result.requestHistory);
        }
        if (Array.isArray(result.logs)) applyLogs(result.logs);
        applyVersion(result.version);
      });
    },
    [applyChangedMccbs, applyLogs, applyRequestHistory, applyVersion, runSyncTask],
  );

  return {
    requests,
    setRequests,
    draftRequests,
    setDraftRequests,
    addRequest,
    addDraftRequest,
    updateDraftRequest,
    issueDraftRequest,
    deleteDraftRequest,
    updateRequest,
    addTargetsToRequest,
    returnRequestTargets,
    updateRequestTargetCard,
    deleteRequest,
  };
}
