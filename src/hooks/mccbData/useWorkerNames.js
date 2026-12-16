// 作業者名ショートカットマスターの状態と保存。
import { useCallback, useState } from "react";

export function useWorkerNames({ runSyncTask, applyVersion, applyLogs }) {
  const [workerNames, setWorkerNames] = useState([]);

  // 一覧全体を置き換えて保存する（追加・名称変更・削除すべてこれで行う）。
  const saveWorkerNames = useCallback(
    (nextNames, logMessage) => {
      setWorkerNames(nextNames);
      runSyncTask(async () => {
        const res = await fetch("/api/admin/worker-names", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workerNames: nextNames, logMessage }),
        });
        if (!res.ok) throw new Error(`作業者名の保存に失敗しました (${res.status})`);
        const result = await res.json();
        if (Array.isArray(result.workerNames)) setWorkerNames(result.workerNames);
        if (Array.isArray(result.logs)) applyLogs(result.logs);
        applyVersion(result.version);
      });
    },
    [applyLogs, applyVersion, runSyncTask],
  );

  return { workerNames, setWorkerNames, saveWorkerNames };
}
