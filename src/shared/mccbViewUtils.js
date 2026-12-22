// MCCB 一覧表示用の派生データを作る共有 utility。
export const REQUEST_ID_PREFIX = "REQ-";
const DUMMY_LABEL = "ダミー";

export const isDummyMccb = (mccb) =>
  mccb?.isDummy || mccb?.name?.includes(DUMMY_LABEL);

export const matchesMccbSearch = (mccb, query) =>
  mccb.name?.toLowerCase().includes(query) ||
  mccb.room?.toLowerCase().includes(query);

export const formatWorkerName = (workerName) => workerName || "未入力";
export const formatWorkContent = (workContent) =>
  workContent || "作業内容未入力";

export const countBorrowedCards = (mccb) =>
  mccb?.childCards?.reduce(
    (count, card) => count + (card.isBorrowed ? 1 : 0),
    0,
  ) || 0;

// 設備更新APIで画面から変更できる項目。停電状態は札チェック付きの /power だけで変える。
const MCCB_EDITABLE_FIELDS = ["room", "category", "name", "isFavorite", "location"];

// 送られてきた変更項目だけを最新の設備データへ重ねる。子札は指定の1枚だけを差し替え、
// 古い画面の丸ごと上書きで他端末の貸出状態を消さないようにする。
export const applyMccbChanges = (mccb, changes = {}) => {
  const next = { ...mccb };
  for (const field of MCCB_EDITABLE_FIELDS) {
    if (Object.hasOwn(changes, field)) next[field] = changes[field];
  }

  const card = changes.childCard;
  if (card) {
    next.childCards = (mccb.childCards || []).map((current) =>
      current.id === card.id
        ? {
            ...current,
            isBorrowed: !!card.isBorrowed,
            workerName: card.isBorrowed ? String(card.workerName || "") : "",
          }
        : current,
    );
  }
  return next;
};

// 札が足りずダミー札へ退避した設備ごとに、まだ返っていないダミーの子札を集める。
// 元の設備の子札が全部戻っていても、この札が残っていれば作業中なので送電してはいけない。
export const createDummyCardMap = (requests = [], mccbList = []) => {
  const mccbById = new Map(mccbList.map((mccb) => [mccb.id, mccb]));
  const cardMap = new Map();
  requests.forEach((request) => {
    Object.entries(request.reservedCards || {}).forEach(([targetId, reserveInfo]) => {
      // ダミーの直接指定は代替名が実設備なので、指定したダミー自身の作業とは数えない。
      if (reserveInfo?.actualMccbId === targetId || isDummyMccb(mccbById.get(targetId))) return;

      const actualMccb = mccbById.get(reserveInfo?.actualMccbId);
      const card = actualMccb?.childCards?.find((item) => item.id === reserveInfo.cardNo);
      if (!card?.isBorrowed || card.workerName !== (request.workerName || "")) return;

      const cards = cardMap.get(targetId) || [];
      cards.push({ ...card, id: `${card.id} (${actualMccb.name})` });
      cardMap.set(targetId, cards);
    });
  });
  return cardMap;
};

export const createBorrowedCountMap = (mccbList = [], requests = []) => {
  // 一覧の各カードが同じ配列を繰り返し走査しないよう、ID単位で集計する。
  const dummyCardMap = createDummyCardMap(requests, mccbList);
  const map = {};
  mccbList.forEach((mccb) => {
    map[mccb.id] = countBorrowedCards(mccb) + (dummyCardMap.get(mccb.id)?.length || 0);
  });
  return map;
};

// ダミーを直接指定した依頼は入力された用途名が実体を表すので、補足表示はそれを優先する。
export const resolveRequestSourceName = (originalMccb, cardInfo) =>
  (isDummyMccb(originalMccb) && cardInfo?.customDummyName) ||
  originalMccb?.name ||
  "";

export const createRequestNameOverlayMap = (requests = [], mccbList = []) => {
  // 依頼中だけ必要な代替設備名をマスター自体を書き換えずに保持する。
  const nameOverlayMap = new Map();
  const mccbById = new Map(mccbList.map((mccb) => [mccb.id, mccb]));

  requests.forEach((request) => {
    if (!request.reservedCards) return;

    Object.entries(request.reservedCards).forEach(([originalId, reserveInfo]) => {
      if (!reserveInfo || !reserveInfo.actualMccbId) return;

      if (originalId !== reserveInfo.actualMccbId) {
        // ダミーへ振り替えた場合は、実札側に元設備名を補足する。
        const sourceName = resolveRequestSourceName(
          mccbById.get(originalId),
          reserveInfo,
        );
        if (sourceName) {
          nameOverlayMap.set(reserveInfo.actualMccbId, ` (${sourceName})`);
        }
        return;
      }

      if (reserveInfo.customDummyName) {
        // ダミーを直接選択した場合は、依頼時に入力した用途名を補足する。
        nameOverlayMap.set(
          reserveInfo.actualMccbId,
          ` (${reserveInfo.customDummyName})`,
        );
      }
    });
  });

  return nameOverlayMap;
};

// 発行中の依頼がどのダミー札をどの設備に掛けているかを集計する（依頼発行画面の注記用）。
export const createActiveDummyUsageMap = (requests = [], mccbList = []) => {
  const mccbById = new Map(mccbList.map((mccb) => [mccb.id, mccb]));
  const deviceNamesByDummy = new Map();
  const sharableNameByDummy = new Map();

  requests.forEach((request) => {
    Object.entries(request.reservedCards || {}).forEach(([targetId, reserveInfo]) => {
      const dummyId = reserveInfo?.actualMccbId;
      if (!dummyId || !isDummyMccb(mccbById.get(dummyId))) return;

      const originalMccb = mccbById.get(targetId);
      // 元がダミーなら直接指定。別ダミーへ振り替えられていても実設備は入力された代替名。
      const isDirectSelection = isDummyMccb(originalMccb);
      const deviceName = isDirectSelection
        ? reserveInfo.customDummyName || ""
        : originalMccb?.name || "";

      // 代替名が未入力でも札は使用中なので、設備名なしで登録して注記自体は残す。
      const deviceNames = deviceNamesByDummy.get(dummyId) || [];
      if (deviceName && !deviceNames.includes(deviceName)) {
        deviceNames.push(deviceName);
      }
      deviceNamesByDummy.set(dummyId, deviceNames);
      // 代替名を手入力した依頼だけは、同じ名称を引き継げば同じ親札の子札を確保できる。
      if (isDirectSelection && deviceName && !sharableNameByDummy.has(dummyId)) {
        sharableNameByDummy.set(dummyId, deviceName);
      }
    });
  });

  return new Map(
    [...deviceNamesByDummy].map(([dummyId, deviceNames]) => [
      dummyId,
      {
        label: deviceNames.join("、") || "名称未入力",
        sharableName: sharableNameByDummy.get(dummyId) || "",
      },
    ]),
  );
};

export const applyNameOverlaysToMccbs = (mccbList = [], nameOverlayMap) =>
  mccbList.map((mccb) => {
    // 補足がない要素は同じ参照を返し、React の不要な再描画を避ける。
    const suffix = nameOverlayMap.get(mccb.id);
    return suffix ? { ...mccb, name: `${mccb.name}${suffix}` } : mccb;
  });

// 電気室マップで登録した場所(location: { floor, panelId, section })を表示用に整形する。
export const formatMccbLocation = (location) =>
  location?.panelId
    ? `${location.floor} ${location.panelId}${location.section ? ` ${location.section}` : ""}`
    : "";
