// 手動操作とポーリング巡回の衝突を避ける、サーバー書き込み用の直列実行キュー。
import { useCallback, useRef } from "react";
import { MANUAL_ACTION_PAUSE_MS, SYNC_COMPLETE_PAUSE_MS } from "./constants";

export function useSyncEngine() {
  const syncQueue = useRef(Promise.resolve());
  const pauseTimer = useRef(0);
  const syncInProgress = useRef(false);
  const lastVersion = useRef(0);

  /**
   * 非同期サーバー書き込み処理をキューイングし、自動ポーリングと衝突させない制御ラッパー。
   * 失敗したら警告を出して false を返す。throwOnError なら警告せず、呼び出し元へ例外を渡す。
   */
  const runSyncTask = useCallback((taskFn, { throwOnError = false } = {}) => {
    pauseTimer.current = Date.now() + MANUAL_ACTION_PAUSE_MS;
    const task = syncQueue.current.then(async () => {
      syncInProgress.current = true;
      try {
        await taskFn();
        return true;
      } catch (e) {
        console.error("サーバー同期エラー:", e);
        // 画面だけ先に変わっている場合があるため、次の巡回で全体を取り直す。
        lastVersion.current = 0;
        // fetch は通信できないと TypeError（英語の文面）を投げる。
        const error =
          e instanceof TypeError
            ? new Error("サーバーと通信できませんでした。通信状態を確認してください。", { cause: e })
            : e;
        if (throwOnError) throw error;
        alert(`❌ ${error.message}`);
        return false;
      } finally {
        syncInProgress.current = false;
        pauseTimer.current = Date.now() + SYNC_COMPLETE_PAUSE_MS;
      }
    });
    // 1件の失敗で、後ろに並んだ処理まで止めない。
    syncQueue.current = task.catch(() => {});
    return task;
  }, []);

  const applyVersion = useCallback((version, { isFullSync = false } = {}) => {
    // 0 は全体の取り直し待ち。個別操作の応答で解除すると、ずれた表示が残ってしまう。
    if (version && (isFullSync || lastVersion.current !== 0)) {
      lastVersion.current = Number(version);
    }
  }, []);

  const getLastVersion = useCallback(() => lastVersion.current, []);

  // 手動更新の応答をポーリング結果が上書きしないよう、競合中は巡回を見送る。
  const shouldSkipPoll = useCallback(
    () => Date.now() < pauseTimer.current || syncInProgress.current,
    [],
  );

  return { runSyncTask, applyVersion, getLastVersion, shouldSkipPoll };
}
