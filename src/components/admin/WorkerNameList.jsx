import { UI_STYLES } from "./adminStyles";

// 作業者名ショートカット（停電依頼フォームでワンタッチ入力する名前）の一覧・追加・編集・削除。
export default function WorkerNameList({
  workerNames,
  newWorkerName,
  setNewWorkerName,
  handleAddWorkerName,
  handleEditWorkerNamePrompt,
  handleDeleteWorkerName,
}) {
  return (
    <div className={UI_STYLES.subsectionContainer}>
      <h3 className={UI_STYLES.labelSubsection}>
        👷 作業者名一覧 ({workerNames.length})
      </h3>
      <div className={UI_STYLES.listContainer}>
        {workerNames.length === 0 ? (
          <div className="text-xs text-gray-400 text-center py-4">
            作業者名がありません
          </div>
        ) : (
          workerNames.map((n) => (
            <div key={n} className={UI_STYLES.listItem}>
              <span className={UI_STYLES.listItemText}>{n}</span>
              <div className="flex gap-1">
                <button
                  onClick={() => handleEditWorkerNamePrompt(n)}
                  className={UI_STYLES.btnTextSmall}
                >
                  編集
                </button>
                <button
                  onClick={() => handleDeleteWorkerName(n)}
                  className={UI_STYLES.btnDangerSmall}
                >
                  削除
                </button>
              </div>
            </div>
          ))
        )}
      </div>
      <div className={UI_STYLES.formRow}>
        <input
          type="text"
          value={newWorkerName}
          onChange={(e) => setNewWorkerName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && handleAddWorkerName()}
          placeholder="新しい作業者名 (例: 山田 太郎)"
          className={UI_STYLES.inputSmall}
        />
        <button onClick={handleAddWorkerName} className={UI_STYLES.btnSecondary}>
          ＋ 追加
        </button>
      </div>
    </div>
  );
}
