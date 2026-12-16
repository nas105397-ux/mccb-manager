// 画面ルーティングと共通レイアウトを担当する最上位コンポーネント。
import { useMemo, useState } from "react";
import { useAppController } from "./hooks/useAppController";
import Header from "./components/Header";
import AdminPanel from "./components/AdminPanel";

import ControlModal from "./components/ControlModal";
import RequestFormPanel from "./components/RequestFormPanel";
import RequestListPanel from "./components/RequestListPanel";
import DashboardView from "./components/DashboardView";
import OperationGuideSidebar from "./components/OperationGuideSidebar";
import VirtualizedMccbGrid from "./components/VirtualizedMccbGrid";
import {
  HashRouter as Router,
  Routes,
  Route,
  Navigate,
} from "react-router-dom";

function AppContent() {
  // 処理ロジックは useAppController に集約し、ここではUIレンダリングに専念する
  const controller = useAppController();
  // 操作説明は既定で表示する。画面の狭い端末では内容を覆ってしまうため閉じた状態で始める。
  const [isGuideShown, setIsGuideShown] = useState(
    () => window.innerWidth >= 1024,
  );
  const isOperationScreen = controller.activeTab === "/";
  const isFixedOperationScreen = isOperationScreen;
  const guideType = useMemo(() => {
    if (controller.activeTab === "/request") return "request";
    if (controller.activeTab === "/request-list") return "requestList";
    if (controller.activeTab === "/admin" && controller.isAdmin) return "admin";
    if (controller.activeTab === "/") return "operation";
    return null;
  }, [controller.activeTab, controller.isAdmin]);
  const isGuideAvailable = Boolean(guideType);
  const isGuideOpen = isGuideAvailable && isGuideShown;

  const adminPanel = (
    <AdminPanel
      onImportCSV={controller.importFromCSV}
      onSaveEntry={controller.saveMccbEntry}
      mccbList={controller.mccbList}
      rooms={controller.rooms}
      categories={controller.categories}
      categoryColors={controller.categoryColors}
      addRoom={controller.addRoom}
      updateRoom={controller.updateRoom}
      deleteRoom={controller.deleteRoom}
      addCategory={controller.addCategory}
      updateCategory={controller.updateCategory}
      deleteCategory={controller.deleteCategory}
      updateCategoryColor={controller.updateCategoryColor}
      logs={controller.pagedLogs}
      logPageInfo={controller.logPageInfo}
      logSettings={controller.logSettings}
      onChangeMaxLogSize={controller.changeMaxLogSize}
      onClearAllLogs={controller.clearAllLogs}
      onChangeLogPage={controller.fetchLogsPage}
      deviceGroups={controller.deviceGroups}
      addDeviceGroup={controller.addDeviceGroup}
      updateDeviceGroup={controller.updateDeviceGroup}
      deleteDeviceGroup={controller.deleteDeviceGroup}
      workerNames={controller.workerNames}
      saveWorkerNames={controller.saveWorkerNames}
      historySettings={controller.historySettings}
      onClearRequestHistory={controller.clearRequestHistory}
      onChangeMaxHistorySize={controller.changeMaxHistorySize}
      databaseBackups={controller.databaseBackups}
      onCreateDatabaseBackup={controller.createDatabaseBackup}
      onRestoreDatabaseBackup={controller.restoreDatabaseBackup}
      requestPrintMode={controller.requestPrintMode}
      onChangeRequestPrintMode={controller.setRequestPrintMode}
      kioskSleepSettings={controller.kioskSleepSettings}
      onSaveKioskSleepSettings={controller.saveKioskSleepSettings}
    />
  );

  // 特殊画面（フル画面モニターモード）の早期リターン
  if (controller.activeTab === "/monitor") {
    return <DashboardView onClose={() => controller.goTo("/")} />;
  }

  // 通常アプリケーション画面のレンダリング
  return (
    <div
      translate="no"
      className={`box-border bg-gray-50 text-gray-900 p-2 sm:p-4 font-sans print:p-0 print:bg-white ${
        isFixedOperationScreen ? "h-svh overflow-hidden" : "min-h-svh"
      }`}
    >
      <div
        className={`max-w-7xl mx-auto print:space-y-0 ${
          isFixedOperationScreen ? "h-full min-h-0 flex flex-col gap-2 sm:gap-4" : "space-y-2 sm:space-y-4"
        }`}
      >
        {/* 上部共通ヘッダー・ナビゲーションバー（スマホではモニター/管理者切替を隠しユーザー操作に集中させる） */}
        <div className="flex justify-between items-center bg-white p-2 rounded-xl border border-gray-200 shadow-sm print:hidden">
          <div className="flex flex-wrap gap-2">
            {/* 重複していたタブボタンをループ展開に変更しスッキリ整頓 */}
            {controller.navItems.map((item) => (
              <button
                key={item.path}
                onClick={() => controller.goTo(item.path)}
                className={`px-3 py-2 sm:px-4 rounded-lg text-xs font-black transition-all cursor-pointer ${
                  controller.activeTab === item.path
                    ? "bg-blue-600 text-white shadow-md"
                    : "text-gray-500 hover:bg-gray-100"
                }`}
              >
                {item.label}
              </button>
            ))}
            {/* モニターボタンはダッシュボード用のためモバイルでは非表示 */}
            <button
              onClick={() => controller.goTo("/monitor")}
              className="hidden sm:flex px-4 py-2 rounded-lg text-xs font-black text-teal-600 border border-teal-200 bg-teal-50 hover:bg-teal-100 transition-all cursor-pointer shadow-sm items-center gap-1"
            >
              🖥️ 電気室モニター
            </button>
            {isGuideAvailable && (
              <button
                type="button"
                onClick={() => setIsGuideShown((shown) => !shown)}
                className={`px-3 py-2 sm:px-4 rounded-lg text-xs font-black border transition-all cursor-pointer shadow-sm flex items-center gap-1 ${
                  isGuideOpen
                    ? "bg-blue-600 text-white border-blue-600"
                    : "bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100"
                }`}
                aria-pressed={isGuideOpen}
              >
                {isGuideOpen ? "操作説明を閉じる" : "操作説明"}
              </button>
            )}
          </div>

          {/* 管理者切替はモバイルの主要導線ではないため sm 以上のみ表示 */}
          <button
            onClick={controller.handleToggleAdmin}
            className={`hidden sm:inline-block px-3 py-1.5 rounded-lg text-[11px] font-black tracking-wide border cursor-pointer shadow-sm transition-all whitespace-nowrap mr-1
                      ${controller.isAdmin ? "bg-amber-50 border-amber-300 text-amber-700 hover:bg-amber-100" : "bg-gray-50 border-gray-300 text-gray-500 hover:bg-gray-100"}`}
          >
            {controller.isAdmin
              ? "🔓 モード: 管理者"
              : "🔒 モード: ユーザー"}
          </button>
        </div>

        {/* ルーティング定義および各機能コンテンツパネル */}
        <Routes>
          <Route
            path="/"
            element={
              <div
                className={
                  isFixedOperationScreen
                    ? "flex-1 min-h-0 flex flex-col overflow-hidden"
                    : ""
                }
              >
                <div
                  className={
                    isFixedOperationScreen
                      ? "flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden"
                      : ""
                  }
                >
                  <Header
                    searchTerm={controller.searchTerm}
                    setSearchTerm={controller.setSearchTerm}
                    selectedRooms={controller.selectedRooms}
                    setSelectedRooms={controller.setSelectedRooms}
                    statusSortOrder={controller.statusSortOrder}
                    setStatusSortOrder={controller.setStatusSortOrder}
                    totalCount={controller.totalCount}
                    offCount={controller.offCount}
                    onCount={controller.onCount}
                    isAdmin={controller.isAdmin}
                    setIsAdmin={controller.setIsAdmin}
                    rooms={controller.rooms}
                  />

                  <div className={isFixedOperationScreen ? "flex-1 min-h-0" : "mt-4"}>
                    <VirtualizedMccbGrid
                      items={controller.filteredMccbList}
                      borrowedCountMap={controller.borrowedCountMap}
                      onSelect={controller.handleSelect}
                      onToggleFavorite={controller.handleToggleFavorite}
                      activeMccbIds={controller.activeMccbIds}
                      categoryColors={controller.categoryColors}
                    />
                  </div>
                </div>

                {controller.currentMccb && (
                  <ControlModal
                    key={controller.currentMccb.id}
                    mccb={controller.currentMccb}
                    borrowedCount={
                      controller.borrowedCountMap[controller.currentMccb.id] ??
                      0
                    }
                    requests={controller.requests}
                    onClose={controller.handleCloseModal}
                    onUpdate={controller.updateMccb}
                    onUpdatePower={controller.updateMccbPower}
                    onUpdateRequestTargetCard={controller.updateRequestTargetCard}
                    onDelete={controller.deleteMccb}
                    isAdmin={controller.isAdmin}
                    rooms={controller.rooms}
                    categories={controller.categories}
                    categoryColors={controller.categoryColors}
                  />
                )}
              </div>
            }
          />

          <Route
            path="/request"
            element={
              <RequestFormPanel
                mccbList={controller.mccbList}
                onAddRequest={controller.addRequest}
                onAddDraftRequest={controller.addDraftRequest}
                requests={controller.requests}
                deviceGroups={controller.deviceGroups}
                workerNames={controller.workerNames}
                requestPrintMode={controller.requestPrintMode}
              />
            }
          />
          <Route
            path="/request-list"
            element={
              <RequestListPanel
                requests={controller.requests}
                draftRequests={controller.draftRequests}
                requestHistory={controller.pagedRequestHistory}
                historyPageInfo={controller.historyPageInfo}
                mccbList={controller.mccbList}
                onDeleteRequest={controller.deleteRequest}
                onIssueDraftRequest={controller.issueDraftRequest}
                onDeleteDraftRequest={controller.deleteDraftRequest}
                onUpdateDraftRequest={controller.updateDraftRequest}
                onUpdateRequest={controller.updateRequest}
                onAddTargetsToRequest={controller.addTargetsToRequest}
                onReturnRequestTargets={controller.returnRequestTargets}
                onUpdateRequestTargetCard={controller.updateRequestTargetCard}
                onChangeHistoryPage={controller.fetchRequestHistoryPage}
                requestPrintMode={controller.requestPrintMode}
              />
            }
          />
          <Route
            path="/admin"
            element={controller.isAdmin ? adminPanel : <Navigate to="/" replace />}
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </div>

      {isGuideAvailable && (
        <OperationGuideSidebar
          isOpen={isGuideOpen}
          onClose={() => setIsGuideShown(false)}
          guideType={guideType}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <Router>
      <AppContent />
    </Router>
  );
}
