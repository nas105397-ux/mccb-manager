// 停電依頼の作成画面。対象設備選択、プレビュー、仮発行/本発行を担当する。
import React, { useEffect, useMemo, useRef, useState } from "react";
import DummyNameInput from "./DummyNameInput";
import PrintPreviewForm from "./PrintPreviewForm";
import StatusMessageRail from "./StatusMessageRail";
import { useRequestFormController } from "../hooks/useRequestFormController";
import { usePrintPreviewController } from "../hooks/usePrintPreviewController";
import { useResizeObserverEffect } from "../hooks/useResizeObserverEffect";
import { VariableSizeList as List } from "react-window";
import { REQUEST_PRINT_MODES } from "../shared/printSettings";
import {
  createActiveDummyUsageMap,
  isDummyMccb,
} from "../shared/mccbViewUtils";

// ==========================================
// 定数定義
// ==========================================

/** 基本テキスト入力クラス */
const INPUT_CLASS =
  "border p-2 rounded text-sm w-full bg-gray-50 focus:bg-white focus:outline-none";
/** 検索入力クラス */
const INPUT_SEARCH_CLASS =
  "border p-2 rounded text-xs w-full focus:outline-none mb-2 focus:border-blue-500";
/** 設備行：選択中クラス */
const ROW_SELECTED_CLASS =
  "rounded border bg-blue-50/30 border-blue-200 text-blue-900";
/** 設備行：通常クラス */
const ROW_DEFAULT_CLASS =
  "rounded border bg-white border-gray-200 text-gray-700 hover:bg-gray-50";
/** グループボタン共通ベース */
const BTN_GROUP_BASE =
  "px-2.5 py-2 rounded text-[11px] font-black border cursor-pointer text-left";
// 1900px 以上（1920x1080 の全画面）では max-w-7xl 本体の左余白(約300px)に収まる固定サイドバーにする。
const SHORTCUT_PANEL_CLASS =
  "space-y-4 min-[1900px]:fixed min-[1900px]:left-3 min-[1900px]:top-4 min-[1900px]:bottom-4 min-[1900px]:w-[280px] min-[1900px]:overflow-y-auto min-[1900px]:bg-white min-[1900px]:p-4 min-[1900px]:rounded-xl min-[1900px]:border min-[1900px]:border-gray-200";
const SHORTCUT_BUTTONS_CLASS = "flex flex-wrap gap-1.5 min-[1900px]:flex-col";

// 仮想リストの行高さ/ギャップ（px）
const ROW_HEIGHT_COLLAPSED = 35;
const ROW_HEIGHT_SELECTED = 35;
const ROW_HEIGHT_SELECTED_DUMMY = 84;
const ROW_GAP = 1; // 行間の余白（上下）
const LIST_MIN_HEIGHT = 320;
// 一覧以外（ヘッダー・入力欄・発行ボタン）が使う高さ。残りを一覧に割り当てる。
const LIST_RESERVED_HEIGHT = 610;

const getListHeight = () =>
  Math.max(LIST_MIN_HEIGHT, window.innerHeight - LIST_RESERVED_HEIGHT);

// ==========================================
// RequestMccbRow: 1行単位の軽量コンポーネント（独立隔離）
// ==========================================
const RequestMccbRow = React.memo(
  ({
    mccb,
    isSelected,
    onToggle,
    dummyName,
    onDummyNameChange,
    dummyUsageLabel = "",
    dummyUsageSharableName = "",
  }) => {
    const isDummy = isDummyMccb(mccb);

    return (
      <div
        title={
          dummyUsageLabel
            ? `禁止札名: ${mccb.name}／発行中: ${dummyUsageLabel}`
            : mccb.name
              ? `禁止札名: ${mccb.name}`
              : "禁止札名: 未設定"
        }
        className={isSelected ? ROW_SELECTED_CLASS : ROW_DEFAULT_CLASS}
      >
        <label className="flex items-center gap-2 px-2 py-1 cursor-pointer text-xs font-bold select-none">
          <input
            type="checkbox"
            checked={isSelected}
            onChange={() =>
              onToggle(mccb.id, isSelected ? "" : dummyUsageSharableName)
            }
            className="rounded text-blue-600 focus:ring-blue-500 cursor-pointer"
          />
          <div className="flex-1 min-w-0 flex items-center gap-1.5">
            <span className="text-[9px] bg-gray-100 px-1.5 py-0.5 rounded text-gray-400 border shrink-0">
              {mccb.room}
            </span>
            <span className="truncate">{mccb.name}</span>
            {dummyUsageLabel && (
              // 使用中の設備名は札名より優先して見せたいので、truncate 側から外して残す。
              <span className="text-[9px] bg-amber-50 text-amber-700 border border-amber-200 px-1.5 py-0.5 rounded font-black shrink-0 max-w-[55%] truncate">
                🏷️ {dummyUsageLabel} で発行中
              </span>
            )}
          </div>
        </label>

        {isSelected && isDummy && (
          <div className="mt-1.5 pl-8 pr-2">
            <DummyNameInput
              key={mccb.id}
              mccbId={mccb.id}
              value={dummyName}
              onChange={onDummyNameChange}
            />
          </div>
        )}
      </div>
    );
  },
  (prev, next) =>
    prev.isSelected === next.isSelected &&
    prev.dummyName === next.dummyName &&
    prev.dummyUsageLabel === next.dummyUsageLabel &&
    prev.dummyUsageSharableName === next.dummyUsageSharableName &&
    prev.mccb.id === next.mccb.id &&
    prev.mccb.name === next.mccb.name &&
    prev.mccb.room === next.mccb.room,
);

// ==========================================
// RequestFormPanel: メインコンポーネント
// ==========================================
export default function RequestFormPanel({
  mccbList,
  onAddRequest,
  onAddDraftRequest,
  requests = [],
  deviceGroups = [],
  workerNames = [],
  requestPrintMode = REQUEST_PRINT_MODES.NONE,
}) {
  const [previewRefreshNonce, setPreviewRefreshNonce] = useState(0);
  // ブラウザ印刷は発行結果の割当を刷る。プレビュー取得後に他依頼が発行されてもずれないようにする。
  const [issuedPreviewItems, setIssuedPreviewItems] = useState(null);
  const printPreviewStatusRef = useRef({
    isReady: false,
    isLoading: false,
    error: "",
    previewKey: "",
  });
  const {
    workerName,
    setWorkerName,
    workContent,
    setWorkContent,
    selectedMccbIds,
    searchQuery,
    setSearchQuery,
    dummyNames,
    selectedMccbIdSet,
    filteredMccbList,
    formMessage,
    setFormMessage,
    requestId,
    handleToggleMccb,
    handleDummyNameChange,
    handleSelectGroup,
    handlePrint,
    handleSaveDraft,
    isIssuingRequest,
    isSavingDraft,
  } = useRequestFormController({
    mccbList,
    onAddRequest,
    onAddDraftRequest,
    getPrintPreviewStatus: () => printPreviewStatusRef.current,
    onBeforeBrowserPrint: (createdRequest) =>
      setIssuedPreviewItems(createdRequest?.previewItems || null),
    onAfterPrint: () => {
      setIssuedPreviewItems(null);
      setPreviewRefreshNonce((prev) => prev + 1);
    },
    requestPrintMode,
  });
  const {
    now,
    previewRequestKey,
    selectedMccbsWithAssignedCards,
    isPreviewLoading,
    previewError,
  } = usePrintPreviewController({
    selectedMccbIds,
    dummyNames,
    previewRefreshNonce,
  });

  const [listHeight, setListHeight] = useState(getListHeight);
  useResizeObserverEffect([], () => setListHeight(getListHeight()));
  const [openGroupId, setOpenGroupId] = useState(null);
  const mccbById = useMemo(
    () => new Map(mccbList.map((mccb) => [mccb.id, mccb])),
    [mccbList],
  );

  const listRef = useRef(null);
  const previousSelectedSetRef = useRef(selectedMccbIdSet);
  const previousFilteredLengthRef = useRef(filteredMccbList.length);
  const activeDummyUsageMap = useMemo(
    () => createActiveDummyUsageMap(requests, mccbList),
    [requests, mccbList],
  );
  const filteredIndexById = useMemo(() => {
    const indexById = new Map();
    filteredMccbList.forEach((mccb, index) => {
      indexById.set(mccb.id, index);
    });
    return indexById;
  }, [filteredMccbList]);

  const isPrintPreviewReady =
    selectedMccbIds.length > 0 &&
    !isPreviewLoading &&
    !previewError &&
    selectedMccbsWithAssignedCards.length > 0;
  const requiresBrowserPrintPreview = requestPrintMode === REQUEST_PRINT_MODES.BROWSER;
  const issueButtonLabel = isIssuingRequest
    ? requestPrintMode === REQUEST_PRINT_MODES.STAR_RECEIPT
      ? "🖨️ 印刷中..."
      : "処理中..."
    : requestPrintMode === REQUEST_PRINT_MODES.STAR_RECEIPT
      ? "🖨️ 停電依頼を発行してレシート印刷"
      : requiresBrowserPrintPreview
        ? "🖨️ 停電依頼を発行して印刷"
        : "✅ 停電依頼を発行";

  useEffect(() => {
    printPreviewStatusRef.current = {
      isReady: isPrintPreviewReady,
      isLoading: isPreviewLoading,
      error: previewError,
      previewKey: previewRequestKey,
    };
  }, [isPrintPreviewReady, isPreviewLoading, previewError, previewRequestKey]);

  useEffect(() => {
    // 選択状態や絞り込みが変わったら、必要な位置から行高さを再計測する。
    // 代替名称の入力値は高さに影響しないため、入力中のフォーカス維持を優先する。
    if (!listRef.current || typeof listRef.current.resetAfterIndex !== "function") {
      previousSelectedSetRef.current = selectedMccbIdSet;
      previousFilteredLengthRef.current = filteredMccbList.length;
      return;
    }

    let resetIndex = Infinity;

    if (previousFilteredLengthRef.current !== filteredMccbList.length) {
      resetIndex = 0;
    } else {
      const previousSet = previousSelectedSetRef.current;
      selectedMccbIdSet.forEach((id) => {
        if (!previousSet.has(id) && filteredIndexById.has(id)) {
          resetIndex = Math.min(resetIndex, filteredIndexById.get(id));
        }
      });
      previousSet.forEach((id) => {
        if (!selectedMccbIdSet.has(id) && filteredIndexById.has(id)) {
          resetIndex = Math.min(resetIndex, filteredIndexById.get(id));
        }
      });
    }

    if (Number.isFinite(resetIndex)) {
      listRef.current.resetAfterIndex(resetIndex, true);
    }

    previousSelectedSetRef.current = selectedMccbIdSet;
    previousFilteredLengthRef.current = filteredMccbList.length;
  }, [selectedMccbIdSet, filteredMccbList.length, filteredIndexById]);

  // --- 画面レンダリング ---
  return (
    <div className="flex flex-col lg:flex-row gap-4 sm:gap-6 items-start print:block print:space-y-0 print:p-0">
      {/* 左側：入力設定フォームパネル (印刷時は非表示) */}
      <div className="w-full lg:w-1/3 bg-white p-4 sm:p-6 rounded-xl border border-gray-200 space-y-4 print:hidden shrink-0 lg:sticky lg:top-4">
        <h2 className="text-sm font-black text-gray-700 border-b pb-2">
          📝 停電依頼書の作成・発行用フォーム
        </h2>

        {/* 基本情報入力 */}
        <div className="space-y-3">
          <div>
            <label className="block text-xs text-gray-500 font-bold mb-1">
              作業責任者名 <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              value={workerName}
              onChange={(e) => setWorkerName(e.target.value)}
              placeholder="例: 山田 太郎"
              className={INPUT_CLASS}
            />
          </div>
          <div>
            <label className="block text-xs text-gray-500 font-bold mb-1">
              作業内容・目的 <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              value={workContent}
              onChange={(e) => setWorkContent(e.target.value)}
              placeholder="例: ○○ポンプ定期点検作業"
              className={INPUT_CLASS}
            />
          </div>
        </div>

        {/* ショートカット一覧。1920幅では中央寄せの本体の左が空くので、そこへ固定表示する。 */}
        {(workerNames.length > 0 || deviceGroups.length > 0) && (
          <div className={SHORTCUT_PANEL_CLASS}>
            {workerNames.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <label className="block text-[11px] text-gray-400 font-bold">
                  👷 作業者名ショートカット
                </label>
                <div className={SHORTCUT_BUTTONS_CLASS}>
                  {workerNames.map((name) => {
                    const isActive = workerName === name;
                    return (
                      <button
                        key={name}
                        type="button"
                        onClick={() => setWorkerName(name)}
                        className={`${BTN_GROUP_BASE} ${
                          isActive
                            ? "bg-blue-600 border-blue-700 text-white"
                            : "bg-white border-gray-300 text-gray-600 hover:bg-gray-50"
                        }`}
                      >
                        {isActive ? "✓ " : ""}
                        {name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* グループ選択ショートカットボタン */}
            {deviceGroups.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <label className="block text-[11px] text-gray-400 font-bold">
                  👥 グループ一括選択ショートカット
                </label>
                <div className={SHORTCUT_BUTTONS_CLASS}>
                  {deviceGroups.map((group) => {
                    const groupIds = group.mccbIds || [];
                    const selectedCount = groupIds.filter((id) =>
                      selectedMccbIdSet.has(id),
                    ).length;
                    const isActive =
                      groupIds.length > 0 && selectedCount === groupIds.length;
                    const isOpen = openGroupId === group.id;
                    return (
                      <div key={group.id} className={isOpen ? "w-full" : ""}>
                        <div className="flex">
                          <button
                            type="button"
                            onClick={() => handleSelectGroup(groupIds)}
                            className={`${BTN_GROUP_BASE} flex-1 rounded-r-none ${
                              isActive
                                ? "bg-blue-600 border-blue-700 text-white"
                                : selectedCount > 0
                                  ? "bg-blue-50 border-blue-300 text-blue-800 hover:bg-blue-100"
                                  : "bg-white border-gray-300 text-gray-600 hover:bg-gray-50"
                            }`}
                          >
                            {isActive ? "✓ " : "➕ "}
                            {group.name}
                            {selectedCount > 0 && ` (${selectedCount}/${groupIds.length})`}
                          </button>
                          <button
                            type="button"
                            onClick={() => setOpenGroupId(isOpen ? null : group.id)}
                            aria-expanded={isOpen}
                            aria-label={`${group.name}の詳細`}
                            className={`${BTN_GROUP_BASE} shrink-0 rounded-l-none border-l-0 bg-white border-gray-300 text-gray-600 hover:bg-gray-50`}
                          >
                            詳細 {isOpen ? "▲" : "▼"}
                          </button>
                        </div>
                        {isOpen && (
                          <div className="mt-1 border border-gray-200 rounded bg-gray-50 p-1 text-left">
                            {groupIds.length === 0 && (
                              <p className="p-2 text-xs text-gray-500">
                                設備が登録されていません。
                              </p>
                            )}
                            {groupIds.map((id) => {
                              const mccb = mccbById.get(id);
                              if (!mccb) return null;
                              const isSelected = selectedMccbIdSet.has(id);
                              return (
                                <label
                                  key={id}
                                  className="flex items-center gap-2 px-1.5 py-2 rounded text-xs font-bold text-gray-700 hover:bg-white cursor-pointer select-none"
                                >
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    onChange={() =>
                                      handleToggleMccb(
                                        id,
                                        isSelected
                                          ? ""
                                          : activeDummyUsageMap.get(id)?.sharableName,
                                      )
                                    }
                                    className="shrink-0 rounded text-blue-600 focus:ring-blue-500 cursor-pointer"
                                  />
                                  <span className="min-w-0 break-words">
                                    {mccb.name}
                                    <span className="block text-[10px] font-normal text-gray-500">
                                      {mccb.room}
                                    </span>
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 設備検索 & 選択リスト */}
        <div className="space-y-2 pt-1">
          <label className="block text-xs text-gray-500 font-bold">
            対象設備の選択（複数選択可）
          </label>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="🔍 設備名や電気室で絞り込み..."
            className={INPUT_SEARCH_CLASS}
          />

          <div className="border rounded-lg p-2 bg-gray-50 text-left">
            <List
              ref={listRef}
              height={listHeight}
              itemCount={filteredMccbList.length}
              itemKey={(index) => filteredMccbList[index]?.id || index}
              itemSize={(index) => {
                const mccb = filteredMccbList[index];
                if (!mccb) return ROW_HEIGHT_COLLAPSED + ROW_GAP;
                const isSelected = selectedMccbIdSet.has(mccb.id);
                const isDummy = isDummyMccb(mccb);
                if (!isSelected) return ROW_HEIGHT_COLLAPSED + ROW_GAP; // 標準行高さ + ギャップ
                const base = isDummy
                  ? ROW_HEIGHT_SELECTED_DUMMY
                  : ROW_HEIGHT_SELECTED;
                return base + ROW_GAP; // 選択時高さ + ギャップ
              }}
              width={"100%"}
              overscanCount={6}
            >
              {({ index, style }) => {
                const mccb = filteredMccbList[index];
                const dummyUsage = activeDummyUsageMap.get(mccb?.id);
                return (
                  <div style={style} key={mccb?.id || index}>
                    <div
                      style={{
                        height: `calc(100% - ${ROW_GAP}px)`,
                        boxSizing: "border-box",
                      }}
                    >
                      <RequestMccbRow
                        mccb={mccb}
                        isSelected={selectedMccbIdSet.has(mccb.id)}
                        onToggle={handleToggleMccb}
                        dummyName={dummyNames[mccb.id]}
                        onDummyNameChange={handleDummyNameChange}
                        dummyUsageLabel={dummyUsage?.label}
                        dummyUsageSharableName={dummyUsage?.sharableName}
                      />
                    </div>
                  </div>
                );
              }}
            </List>
          </div>
        </div>

        {/* 発行ボタン */}
        <div className="pt-2">
          <button
            onClick={handlePrint}
            disabled={isIssuingRequest || isSavingDraft || (requiresBrowserPrintPreview && selectedMccbIds.length > 0 && !isPrintPreviewReady)}
            className="bg-blue-600 hover:bg-blue-700 text-white font-black px-6 py-2.5 rounded-lg text-sm cursor-pointer w-full disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {issueButtonLabel}
          </button>
          <button
            type="button"
            onClick={handleSaveDraft}
            disabled={isIssuingRequest || isSavingDraft}
            className="mt-2 bg-amber-500 hover:bg-amber-600 text-white font-black px-6 py-2.5 rounded-lg text-sm cursor-pointer w-full disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isSavingDraft ? "仮発行中..." : "仮発行として保存"}
          </button>
        </div>

        <StatusMessageRail
          message={formMessage}
          onClose={() => setFormMessage(null)}
        />
      </div>

      {/* 右側：印刷プレビューコンポーネント */}
      <PrintPreviewForm
        workerName={workerName}
        workContent={workContent}
        now={now}
        requestId={requestId}
        selectedMccbsWithAssignedCards={issuedPreviewItems || selectedMccbsWithAssignedCards}
        isPreviewLoading={!issuedPreviewItems && isPreviewLoading}
        previewError={issuedPreviewItems ? "" : previewError}
      />
    </div>
  );
}
