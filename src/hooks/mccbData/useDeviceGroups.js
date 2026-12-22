// 一括設備グループマスターの状態と操作。
import { useCallback, useState } from "react";
import { LOG_TYPES } from "../../shared/appConstants";

export function useDeviceGroups({ runSyncTask, applyVersion, applyLogs }) {
  const [deviceGroups, setDeviceGroups] = useState([]);

  // 一覧全体を置き換えて保存する（追加・変更・削除すべてこれで行う）。
  const saveDeviceGroups = useCallback(
    (nextGroups, logType, logMessage) => {
      setDeviceGroups(nextGroups);
      runSyncTask(async () => {
        const res = await fetch("/api/admin/device-groups", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ deviceGroups: nextGroups, logType, logMessage }),
        });
        if (!res.ok) throw new Error(`設備グループの保存に失敗しました (${res.status})`);
        const result = await res.json();
        if (Array.isArray(result.deviceGroups)) setDeviceGroups(result.deviceGroups);
        if (Array.isArray(result.logs)) applyLogs(result.logs);
        applyVersion(result.version);
      });
    },
    [applyLogs, applyVersion, runSyncTask],
  );

  const addDeviceGroup = (name) =>
    saveDeviceGroups(
      [...deviceGroups, { id: `GROUP-${Date.now()}`, name, mccbIds: [] }],
      LOG_TYPES.MASTER_CREATE,
      `設備グループ「${name}」を新規作成しました。`,
    );

  const updateDeviceGroup = (id, updatedGroup, { logMessage } = {}) =>
    saveDeviceGroups(
      deviceGroups.map((g) => (g.id === id ? updatedGroup : g)),
      LOG_TYPES.MASTER_UPDATE,
      logMessage,
    );

  const deleteDeviceGroup = (id) =>
    saveDeviceGroups(
      deviceGroups.filter((g) => g.id !== id),
      LOG_TYPES.MASTER_DELETE,
      `設備グループ「${deviceGroups.find((g) => g.id === id)?.name}」を削除しました。`,
    );

  return {
    deviceGroups,
    setDeviceGroups,
    addDeviceGroup,
    updateDeviceGroup,
    deleteDeviceGroup,
  };
}
